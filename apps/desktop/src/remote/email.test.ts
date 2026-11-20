import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { message, sendMail, smtpConfig, SmtpError, validAddress } from './email.js';

/** A tiny SMTP server: offers AUTH PLAIN (and optionally STARTTLS), records the message, and can drop the connection after DATA. */
async function server(context: { after(action: () => void): void }, options: { starttls?: boolean; drop?: boolean; reject?: string; loginOnly?: boolean } = {}) {
  const received: { auth?: string; from?: string; to?: string; data: string } = { data: '' };
  const instance = createServer((socket: Socket) => {
    let inData = false; let buffer = ''; let login = 0;
    socket.write('220 test ESMTP\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString();
      let index: number;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') { inData = false; if (options.drop) { socket.destroy(); return; } socket.write('250 2.0.0 Ok: queued as ABC123\r\n'); }
          else received.data += `${line}\n`;
          continue;
        }
        if (login) { login++; socket.write(login === 2 ? '334 UGFzc3dvcmQ6\r\n' : '535 5.7.8 authentication failed\r\n'); if (login > 2) login = 0; continue; }
        const verb = line.split(' ')[0]!.toUpperCase();
        if (verb === 'EHLO') socket.write(`250-test\r\n${options.starttls ? '250-STARTTLS\r\n' : ''}250 AUTH ${options.loginOnly ? 'LOGIN' : 'PLAIN LOGIN'}\r\n`);
        else if (verb === 'AUTH' && options.loginOnly) { login = 1; socket.write('334 VXNlcm5hbWU6\r\n'); }
        else if (verb === 'AUTH') { received.auth = Buffer.from(line.split(' ')[2]!, 'base64').toString(); socket.write('235 ok\r\n'); }
        else if (verb === 'MAIL') { received.from = line; socket.write('250 ok\r\n'); }
        else if (verb === 'RCPT') { received.to = line; socket.write(options.reject ? `550 ${options.reject}\r\n` : '250 ok\r\n'); }
        else if (verb === 'DATA') { inData = true; socket.write('354 go\r\n'); }
        else if (verb === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('502 no\r\n');
      }
    });
  });
  await new Promise<void>(resolve => instance.listen(0, '127.0.0.1', resolve));
  context.after(() => instance.close());
  return { port: (instance.address() as AddressInfo).port, received };
}

test('SMTP reports authenticate, encode UTF-8 safely and return the server receipt', async context => {
  const s = await server(context);
  const config = smtpConfig(`smtp://jarvis%40example.com:s3cret@127.0.0.1:${s.port}?tls=off`, undefined)!;
  assert.equal(config.from, 'jarvis@example.com');
  const receipt = await sendMail(config, 'me@example.com', 'Daily report ✓', 'Line one\n.starts with a dot\nÜnïcode');
  assert.match(receipt, /queued as ABC123/);
  assert.equal(s.received.auth, '\0jarvis@example.com\0s3cret');
  assert.equal(s.received.to, 'RCPT TO:<me@example.com>');
  assert.match(s.received.data, /Subject: =\?UTF-8\?B\?/);
  const body = s.received.data.split('\n\n').slice(1).join('').replace(/\n/g, '');
  assert.equal(Buffer.from(body, 'base64').toString(), 'Line one\r\n.starts with a dot\r\nÜnïcode');
});

test('SMTP refuses plaintext credentials, distinguishes refusals from uncertain drops and hides the password', async context => {
  const plain = await server(context);
  await assert.rejects(sendMail(smtpConfig(`smtp://u%40example.com:pw@127.0.0.1:${plain.port}`, undefined)!, 'me@example.com', 's', 't'), /STARTTLS/);
  assert.throws(() => smtpConfig('smtp://u:p@mail.example.com:25?tls=off', 'a@example.com'), /only for a server on this machine/);
  assert.throws(() => smtpConfig('smtp://user:p@mail.example.com', undefined), /JARVIS_SMTP_FROM/);
  assert.throws(() => smtpConfig('http://mail.example.com', 'a@example.com'), /smtp/);
  const refusing = await server(context, { reject: 'mailbox unavailable' });
  await assert.rejects(sendMail(smtpConfig(`smtp://u%40example.com:topsecret@127.0.0.1:${refusing.port}?tls=off`, undefined)!, 'me@example.com', 's', 't'),
    (error: unknown) => error instanceof SmtpError && !error.uncertain && /mailbox unavailable/.test(error.message) && !error.message.includes('topsecret'));
  const dropping = await server(context, { drop: true });
  await assert.rejects(sendMail(smtpConfig(`smtp://u%40example.com:pw@127.0.0.1:${dropping.port}?tls=off`, undefined)!, 'me@example.com', 's', 't'),
    (error: unknown) => error instanceof SmtpError && error.uncertain);
});

test('addresses and headers cannot inject extra recipients or headers', () => {
  assert.equal(validAddress('me@example.com'), true);
  for (const bad of ['me@example', 'me@exa mple.com', 'a@b.com\r\nBcc: x@y.com', '<me@example.com>', 'me@@example.com']) assert.equal(validAddress(bad), false, bad);
  const text = message({ from: 'a@example.com', to: 'b@example.com', subject: 'Hi\r\nBcc: evil@example.com', text: 'x' });
  assert.doesNotMatch(text, /^Bcc:/m);
  assert.throws(() => message({ from: 'a@example.com', to: 'b@example.com\r\nX: y', subject: 's', text: 'x' }), /Invalid/);
});

test('a rejected login never echoes the password, plain or base64, and DNS names are not loopback', async context => {
  const s = await server(context, { loginOnly: true });
  const password = 'hunter2-secret';
  await assert.rejects(sendMail(smtpConfig(`smtp://u%40example.com:${password}@127.0.0.1:${s.port}?tls=off`, undefined)!, 'me@example.com', 's', 't'),
    (error: unknown) => error instanceof SmtpError && /refused AUTH/.test(error.message) && !error.message.includes(password) && !error.message.includes(Buffer.from(password).toString('base64')));
  assert.throws(() => smtpConfig('smtp://u:p@127.attacker.example:25?tls=off', 'a@example.com'), /only for a server on this machine/);
});
