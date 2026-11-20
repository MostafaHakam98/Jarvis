import { randomUUID } from 'node:crypto';
import { connect as netConnect, isIP, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { hostname } from 'node:os';

/**
 * A minimal SMTP submission client for job reports: implicit TLS (smtps, 465) or required STARTTLS (smtp, 587).
 * Plaintext is accepted only for a loopback server (local relays and tests). No dependency, no attachments.
 */
export const SMTP_URL_ENV = 'JARVIS_SMTP_URL';
export const SMTP_FROM_ENV = 'JARVIS_SMTP_FROM';
export const SMTP_SECRET_KEY = 'jobs.smtp';

export interface SmtpConfig { secure: boolean; host: string; port: number; user?: string; pass?: string; from: string; plaintext: boolean }
export const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const validAddress = (value: string) => value.length <= 254 && ADDRESS.test(value);
const loopback = (host: string) => host === 'localhost' || host === '::1' || (isIP(host) === 4 && /^127\./.test(host));

/** Reads `smtps://user:password@host:465` or `smtp://user:password@host:587`; the password never appears in errors. */
export function smtpConfig(url: string | undefined, from: string | undefined): SmtpConfig | undefined {
  if (!url?.trim()) return undefined;
  let parsed: URL;
  try { parsed = new URL(url.trim()); } catch { throw new Error(`${SMTP_URL_ENV} is not a valid smtp:// or smtps:// URL.`); }
  if (parsed.protocol !== 'smtp:' && parsed.protocol !== 'smtps:') throw new Error(`${SMTP_URL_ENV} must start with smtp:// or smtps://.`);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new Error(`${SMTP_URL_ENV} needs a host.`);
  const user = decodeURIComponent(parsed.username); const pass = decodeURIComponent(parsed.password);
  const sender = (from?.trim() || (validAddress(user) ? user : ''));
  if (!validAddress(sender)) throw new Error(`Set ${SMTP_FROM_ENV} to the sender address (the SMTP user is not an email address).`);
  const plaintext = parsed.searchParams.get('tls') === 'off';
  if (plaintext && !loopback(host)) throw new Error('Unencrypted SMTP is allowed only for a server on this machine.');
  return { secure: parsed.protocol === 'smtps:', host, port: Number(parsed.port) || (parsed.protocol === 'smtps:' ? 465 : 587), ...(user ? { user } : {}), ...(pass ? { pass } : {}), from: sender, plaintext };
}

/** delivered: the server may have accepted the message even though the exchange failed (the result is uncertain). */
export class SmtpError extends Error { constructor(message: string, readonly uncertain = false) { super(message); } }

const encodeHeader = (text: string) => /^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
const wrap = (text: string) => text.replace(/.{1,76}/g, '$&\r\n');
/** RFC 5322 message: UTF-8 text in base64, so no body line can start with "." or exceed line limits. */
export function message(input: { from: string; to: string; subject: string; text: string; now?: number }): string {
  if (!validAddress(input.from) || !validAddress(input.to)) throw new Error('Invalid email address.');
  const subject = input.subject.replace(/[\r\n]+/g, ' ').slice(0, 200);
  return [`From: Jarvis <${input.from}>`, `To: <${input.to}>`, `Subject: ${encodeHeader(subject)}`, `Date: ${new Date(input.now ?? Date.now()).toUTCString()}`,
    `Message-ID: <${randomUUID()}@jarvis.local>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-generated', '', wrap(Buffer.from(input.text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64'))].join('\r\n');
}

class Conversation {
  private buffer = '';
  private waiting: ((line: { code: number; text: string } | Error) => void) | undefined;
  private lines: string[] = [];
  private failure: Error | undefined;
  constructor(public socket: Socket | TLSSocket, private readonly timeoutMs: number) { this.listen(socket); }
  /** Anything the server sent before the TLS upgrade must not be read as a reply after it. */
  get leftover() { return !!this.buffer || this.lines.length > 0 || !!this.early; }
  listen(socket: Socket | TLSSocket) {
    this.socket = socket; this.buffer = ''; this.lines = []; this.early = undefined; this.failure = undefined;
    // No setEncoding: after STARTTLS the same socket carries TLS records.
    socket.on('data', (chunk: Buffer) => { this.buffer += chunk.toString('utf8'); this.drain(); });
    const fail = (error: Error) => { this.failure ??= error; const waiting = this.waiting; this.waiting = undefined; waiting?.(error); };
    socket.on('error', error => fail(error));
    socket.on('close', () => fail(new Error('The mail server closed the connection.')));
  }
  private drain() {
    let index: number;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, ''); this.buffer = this.buffer.slice(index + 1);
      if (this.buffer.length > 64_000) { this.socket.destroy(new Error('The mail server sent an oversized reply.')); return; }
      this.lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        const reply = { code: Number(line.slice(0, 3)), text: this.lines.join('\n') }; this.lines = [];
        const waiting = this.waiting; this.waiting = undefined; waiting?.(reply);
        if (!waiting) this.early = reply;
      }
    }
  }
  private early: { code: number; text: string } | undefined;
  read(): Promise<{ code: number; text: string }> {
    if (this.early) { const reply = this.early; this.early = undefined; return Promise.resolve(reply); }
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting = undefined; reject(new Error('The mail server did not answer in time.')); this.socket.destroy(); }, this.timeoutMs);
      this.waiting = reply => { clearTimeout(timer); if (reply instanceof Error) reject(reply); else resolve(reply); };
    });
  }
  /** label names the command in errors, so credential lines are never echoed. */
  async command(line: string, expect: number[], label = line.split(' ')[0]) {
    this.socket.write(`${line}\r\n`);
    const reply = await this.read();
    if (!expect.includes(reply.code)) throw new SmtpError(`Mail server refused ${label}: ${reply.text.slice(0, 200)}`);
    return reply;
  }
}

/** Sends one plain-text message. Resolves with the server's acceptance line (its queue receipt). */
export async function sendMail(config: SmtpConfig, to: string, subject: string, text: string, options: { timeoutMs?: number; connect?: typeof netConnect } = {}): Promise<string> {
  const body = message({ from: config.from, to, subject, text });
  const timeoutMs = options.timeoutMs ?? 30_000;
  const open = (): Promise<Socket | TLSSocket> => new Promise((resolve, reject) => {
    const socket = config.secure ? tlsConnect({ host: config.host, port: config.port, servername: config.host }) : (options.connect ?? netConnect)({ host: config.host, port: config.port });
    const timer = setTimeout(() => { socket.destroy(); reject(new SmtpError('Could not reach the mail server in time.')); }, timeoutMs);
    socket.once(config.secure ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('error', error => { clearTimeout(timer); reject(new SmtpError(`Could not reach the mail server (${error.message}).`)); });
  });
  const session = new Conversation(await open(), timeoutMs);
  let dataSent = false;
  try {
    const greeting = await session.read(); if (greeting.code !== 220) throw new SmtpError('The mail server did not greet Jarvis.');
    const name = hostname().replace(/[^A-Za-z0-9.-]/g, '') || 'jarvis.local';
    let ehlo = await session.command(`EHLO ${name}`, [250]);
    if (!config.secure && !config.plaintext) {
      if (!/\bSTARTTLS\b/i.test(ehlo.text)) throw new SmtpError('The mail server does not offer STARTTLS; Jarvis will not send credentials or reports unencrypted.');
      await session.command('STARTTLS', [220]);
      if (session.leftover) throw new SmtpError('The mail server sent unexpected data before TLS; Jarvis stopped.');
      const plain = session.socket;
      plain.removeAllListeners('data'); plain.removeAllListeners('close'); plain.removeAllListeners('error');
      const secured = await new Promise<TLSSocket>((resolve, reject) => {
        const socket = tlsConnect({ socket: plain, servername: config.host }, () => resolve(socket));
        socket.once('error', error => reject(new SmtpError(`TLS with the mail server failed (${error.message}).`)));
      });
      session.listen(secured);
      ehlo = await session.command(`EHLO ${name}`, [250]);
    }
    if (config.user) {
      if (/AUTH[ =][^\n]*\bPLAIN\b/i.test(ehlo.text)) await session.command(`AUTH PLAIN ${Buffer.from(`\0${config.user}\0${config.pass ?? ''}`).toString('base64')}`, [235], 'AUTH');
      else if (/AUTH[ =][^\n]*\bLOGIN\b/i.test(ehlo.text)) {
        await session.command('AUTH LOGIN', [334]);
        await session.command(Buffer.from(config.user).toString('base64'), [334], 'AUTH');
        await session.command(Buffer.from(config.pass ?? '').toString('base64'), [235], 'AUTH');
      } else throw new SmtpError('The mail server offers no supported login method (PLAIN or LOGIN).');
    }
    await session.command(`MAIL FROM:<${config.from}>`, [250]);
    await session.command(`RCPT TO:<${to}>`, [250, 251]);
    await session.command('DATA', [354]);
    dataSent = true;
    const accepted = await session.command(`${body}\r\n.`, [250]);
    void session.command('QUIT', [221]).catch(() => {});
    return accepted.text.slice(4, 200);
  } catch (error) {
    let text = error instanceof Error ? error.message : String(error);
    if (config.pass) for (const secret of [config.pass, Buffer.from(config.pass).toString('base64'), Buffer.from(`\0${config.user}\0${config.pass}`).toString('base64')]) text = text.split(secret).join('<password>');
    // After the body was sent, a dropped connection may still have delivered the message.
    throw new SmtpError(text, dataSent && !(error instanceof SmtpError));
  } finally { setTimeout(() => session.socket.destroy(), 1000).unref(); }
}
