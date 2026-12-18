import { createServer, createConnection, type Server } from 'node:net';
import { mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import type { Pairing } from '../../../desktop/src/remote/bridge.js';
import { parseAutopilotStatus, type AutopilotAnswerReading, type AutopilotStatusReading } from '../../../desktop/src/remote/autopilot-status.js';

export interface ConnectionTransfer { token: string; pairing?: Pairing; offset?: number; bot?: string }
type Owner = { pid: number; auth: string; label: string };
export const DEFAULT_OWNER_DIRECTORY = join(homedir(), '.jarvis', 'connections', 'telegram');
const MAX_STATUS = 512 * 1024;
/** An answer may tick and commit the roadmap file before the host replies. */
const DECIDE_MS = 60_000;
/** Decision ids and option values: short words, never free text. */
const ANSWER_WORD = /^[\w-]{1,64}$/;
const lockOf = (directory: string) => join(directory, 'owner');
function endpointOf(directory: string) {
  const name = `jarvis-${createHash('sha256').update(directory).digest('hex').slice(0, 24)}`;
  // Linux filesystem sockets have a 107-byte path limit. VS Code profiles can exceed it.
  // An abstract socket has a fixed short name; the private owner file supplies its authentication secret.
  return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : process.platform === 'linux' ? `\0${name}` : join(lockOf(directory), 'bridge.sock');
}
function ownerOf(directory: string): Owner | undefined {
  try { const value = JSON.parse(readFileSync(join(lockOf(directory), 'owner.json'), 'utf8')); return Number.isInteger(value.pid) && value.pid > 0 && typeof value.auth === 'string' && typeof value.label === 'string' ? value : undefined; } catch { return undefined; }
}
/** late: the host did not reply in time, so a request that changes something may still have taken effect. */
type OwnerReply = { kind: 'none'; last?: string } | { kind: 'problem'; text: string; late?: true } | { kind: 'reply'; label: string; result: { error?: unknown; [key: string]: unknown } };
/** One authenticated request to the host that holds Telegram. Never hands over or takes ownership. */
function askOwner(directory: string, request: Record<string, string>, timeoutMs: number, what: string): Promise<OwnerReply> {
  const owner = ownerOf(directory);
  if (!owner) return Promise.resolve({ kind: 'none' });
  return new Promise(resolve => {
    const socket = createConnection(endpointOf(directory));
    let input = ''; let settled = false;
    const finish = (reply: OwnerReply) => { if (settled) return; settled = true; socket.destroy(); resolve(reply); };
    socket.setTimeout(timeoutMs, () => finish({ kind: 'problem', text: `${owner.label} did not answer. Try again.`, late: true }));
    socket.on('connect', () => socket.write(JSON.stringify({ auth: owner.auth, ...request }) + '\n'));
    socket.on('error', error => finish(['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '') ? { kind: 'none', last: owner.label } : { kind: 'problem', text: `Could not reach ${owner.label}: ${error.message}` }));
    socket.on('data', chunk => {
      input += chunk.toString();
      if (input.length > MAX_STATUS) { finish({ kind: 'problem', text: `${owner.label} sent a larger reply than this bridge reads.` }); return; }
      if (!input.includes('\n')) return;
      let result: unknown;
      try { result = JSON.parse(input.split('\n')[0]!); } catch { finish({ kind: 'problem', text: `${owner.label} sent ${what} this bridge cannot read.` }); return; }
      finish(result && typeof result === 'object' ? { kind: 'reply', label: owner.label, result: result as Record<string, unknown> } : { kind: 'problem', text: `${owner.label} sent ${what} this bridge cannot read.` });
    });
    socket.on('end', () => finish({ kind: 'problem', text: `${owner.label} closed the connection before answering.` }));
  });
}
/**
 * Asks the host that holds Telegram for its read-only Autopilot status over the owner socket. Never hands over or takes
 * ownership. No owner file or no listener means no host holds Telegram on this machine, so no Autopilot runs here.
 */
export async function readAutopilotStatus(directory = DEFAULT_OWNER_DIRECTORY, timeoutMs = 5000): Promise<AutopilotStatusReading> {
  const reply = await askOwner(directory, { action: 'status' }, timeoutMs, 'a status');
  if (reply.kind === 'problem') return { kind: 'problem', text: reply.text };
  if (reply.kind !== 'reply') return reply;
  const { label, result } = reply;
  // Hosts from before the status action deny every action other than a handoff.
  if (result.error === 'Access denied') return { kind: 'problem', text: `${label} does not offer Autopilot status. It may be an older Jarvis build: update it and reload.` };
  if (typeof result.error === 'string') return { kind: 'problem', text: `${label}: ${result.error}` };
  return parseAutopilotStatus(result.status);
}
/**
 * Answers one waiting Autopilot decision through the host that holds Telegram, as its paired owner. The host takes the
 * answer through the same decide path as a Telegram button, with its ownership and staleness checks; a stale, repeated or
 * unknown decision, or an option the decision does not offer, comes back as a problem with the host's reason.
 */
export async function answerAutopilotDecision(id: string, option: string, directory = DEFAULT_OWNER_DIRECTORY, timeoutMs = DECIDE_MS): Promise<AutopilotAnswerReading> {
  if (!ANSWER_WORD.test(id) || !ANSWER_WORD.test(option)) return { kind: 'problem', text: 'A decision id and an option are single words, such as 1a2b3c4d done.' };
  const reply = await askOwner(directory, { action: 'decide', id, option }, timeoutMs, 'an answer');
  if (reply.kind === 'problem') return { kind: 'problem', text: reply.late ? `${reply.text.replace(/\. Try again\.$/, '')} in time; the answer may still have been taken. /autopilot <name> shows whether the decision is still waiting.` : reply.text };
  if (reply.kind !== 'reply') return reply;
  const { label, result } = reply;
  // Hosts from before answering deny every action other than a handoff and the status, as they deny a wrong secret.
  if (result.error === 'Access denied') return { kind: 'problem', text: `${label} did not accept the answer. It may be an older Jarvis build that cannot take answers from the bridge: update it and reload.` };
  if (typeof result.error === 'string') return { kind: 'problem', text: `${label}: ${result.error}` };
  if (typeof result.decided !== 'string') return { kind: 'problem', text: `${label} sent an answer this bridge cannot read.` };
  return { kind: 'answered', host: label, text: result.decided };
}
/** Local-only single owner and explicit handoff. Credentials travel through an authenticated OS socket, never a state file. */
export class LocalConnectionOwner {
  private server: Server | undefined;
  private closing: Promise<void> = Promise.resolve();
  private transferring = false;
  readonly directory: string;
  /**
   * status: read-only Autopilot status for the ACP bridge; it must not change any state.
   * decide: answers a waiting Autopilot decision for the ACP bridge through the host's own decide path, which checks the
   * owner, that the decision is still waiting and that it offers the option; it throws the reason to report otherwise.
   */
  constructor(private readonly host: { label: string; busy(): boolean; snapshot(): Promise<ConnectionTransfer>; yield(): Promise<void>; status?(): unknown; decide?(id: string, option: string): Promise<string> },
    directory = DEFAULT_OWNER_DIRECTORY) { this.directory = directory; }
  private get lock() { return lockOf(this.directory); }
  private get endpoint() { return endpointOf(this.directory); }
  get owned() { return !!this.server; }
  private owner(): Owner | undefined { return ownerOf(this.directory); }
  async acquire(): Promise<boolean> {
    await this.closing;
    if (this.server) return true;
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    // The OS listener is the lock. Binding first avoids races when two hosts recover
    // a crashed owner simultaneously; a stale PID file never permits two pollers.
    mkdirSync(this.lock, { recursive: true, mode: 0o700 });
    const auth = randomBytes(32).toString('hex');
    const server = createServer(socket => {
      socket.setTimeout(5000, () => socket.destroy());
      let input = '';
      socket.on('error', () => {});
      socket.on('data', chunk => {
        input += chunk.toString();
        if (input.length > 4096) { socket.destroy(); return; }
        if (!input.includes('\n')) return;
        socket.pause();
        void (async () => {
          let request: { auth?: string; action?: string; fingerprint?: string; id?: unknown; option?: unknown };
          try { request = JSON.parse(input.split('\n')[0]!); } catch { socket.end('{"error":"Invalid request"}\n'); return; }
          if (request.auth === auth && request.action === 'status' && this.host.status) {
            // Read-only and independent of busy work and handoffs: it never yields or transfers anything.
            try { socket.end(JSON.stringify({ status: this.host.status() }) + '\n'); } catch { socket.end('{"error":"Could not read the Autopilot status."}\n'); }
            return;
          }
          if (request.auth === auth && request.action === 'decide' && this.host.decide) {
            // Answered while the host is busy, like a Telegram button; it never yields or transfers anything.
            if (typeof request.id !== 'string' || typeof request.option !== 'string' || !ANSWER_WORD.test(request.id) || !ANSWER_WORD.test(request.option)) { socket.end('{"error":"Give a decision id and an option."}\n'); return; }
            if (this.transferring) { socket.end(JSON.stringify({ error: `${this.host.label} is handing Telegram to another Jarvis session. Try again once it has moved.` }) + '\n'); return; }
            socket.setTimeout(DECIDE_MS, () => socket.destroy());
            try { socket.end(JSON.stringify({ decided: await this.host.decide(request.id, request.option) }) + '\n'); }
            catch (error) { socket.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) + '\n'); }
            return;
          }
          if (request.auth !== auth || request.action !== 'handoff') { socket.end('{"error":"Access denied"}\n'); return; }
          if (this.transferring || this.host.busy()) { socket.end(JSON.stringify({ error: `${this.host.label} has active or queued work. Finish or stop it before moving Telegram.` }) + '\n'); return; }
          this.transferring = true;
          try {
            const initial = await this.host.snapshot();
            if (request.fingerprint && request.fingerprint !== createHash('sha256').update(initial.token).digest('hex')) { socket.end('{"error":"This session uses a different Telegram token. Remove the environment override before connecting."}\n'); return; }
            if (this.host.busy()) { socket.end('{"error":"Work started in the other session. Finish or stop it before moving Telegram."}\n'); return; }
            await this.host.yield();
            const transfer = await this.host.snapshot();
            socket.end(JSON.stringify({ transfer }) + '\n');
          } catch { socket.end('{"error":"Could not hand over Telegram. Try again."}\n'); }
          finally { this.transferring = false; }
        })();
      });
    });
    server.on('error', () => {});
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen({ path: this.endpoint, exclusive: true }, () => { server.removeListener('error', reject); resolve(); }); });
      this.server = server;
      writeFileSync(join(this.lock, 'owner.json'), JSON.stringify({ pid: process.pid, auth, label: this.host.label }), { mode: 0o600 });
      if (!['win32', 'linux'].includes(process.platform)) chmodSync(this.endpoint, 0o600);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') return false;
      this.release(); throw error;
    }
  }
  async handoff(expectedToken?: string): Promise<ConnectionTransfer | undefined> {
    await this.closing;
    if (this.server) return undefined;
    const owner = this.owner();
    if (!owner) return undefined;
    return new Promise((resolve, reject) => {
      const socket = createConnection(this.endpoint);
      let input = '';
      socket.setTimeout(7000, () => socket.destroy(new Error('The other Jarvis session did not respond. Try again.')));
      socket.on('connect', () => socket.write(JSON.stringify({ auth: owner.auth, action: 'handoff', ...(expectedToken ? { fingerprint: createHash('sha256').update(expectedToken).digest('hex') } : {}) }) + '\n'));
      socket.on('error', error => {
        if (['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) resolve(undefined); else reject(error);
      });
      socket.on('data', chunk => {
        input += chunk.toString(); if (input.length > 16384) { socket.destroy(); reject(new Error('Invalid connection response.')); return; }
        if (!input.includes('\n')) return;
        socket.end();
        try { const result = JSON.parse(input.split('\n')[0]!); if (result.error) reject(new Error(result.error)); else if (result.transfer && typeof result.transfer.token === 'string') resolve(result.transfer as ConnectionTransfer); else reject(new Error('Invalid connection response.')); }
        catch { reject(new Error('Invalid connection response.')); }
      });
      socket.on('end', () => { if (!input.includes('\n')) reject(new Error('The other Jarvis session closed before handing over Telegram.')); });
    });
  }
  /** Persist only routing metadata, never the token. */
  save(transfer: ConnectionTransfer) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const { token, ...metadata } = transfer;
    writeFileSync(join(this.directory, 'session.json'), JSON.stringify({ ...metadata, fingerprint: createHash('sha256').update(token).digest('hex') }), { mode: 0o600 });
  }
  load(token: string): Omit<ConnectionTransfer, 'token'> | undefined {
    try { const saved = JSON.parse(readFileSync(join(this.directory, 'session.json'), 'utf8')); return saved.fingerprint === createHash('sha256').update(token).digest('hex') ? saved : undefined; } catch { return undefined; }
  }
  release() {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    // close() stops accepting connections synchronously. Existing handoff replies may finish draining.
    rmSync(this.lock, { recursive: true, force: true });
    this.closing = new Promise(resolve => { server.close(() => resolve()); });
  }
  async disposed() { this.release(); await this.closing; }
}
