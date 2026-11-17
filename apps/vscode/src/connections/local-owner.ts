import { createServer, createConnection, type Server } from 'node:net';
import { mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import type { Pairing } from '../../../desktop/src/remote/bridge.js';

export interface ConnectionTransfer { token: string; pairing?: Pairing; offset?: number; bot?: string }
type Owner = { pid: number; auth: string; label: string };
/** Local-only single owner and explicit handoff. Credentials travel through an authenticated OS socket, never a state file. */
export class LocalConnectionOwner {
  private server: Server | undefined;
  private closing: Promise<void> = Promise.resolve();
  private transferring = false;
  readonly directory: string;
  constructor(private readonly host: { label: string; busy(): boolean; snapshot(): Promise<ConnectionTransfer>; yield(): Promise<void> },
    directory = join(homedir(), '.jarvis', 'connections', 'telegram')) { this.directory = directory; }
  private get lock() { return join(this.directory, 'owner'); }
  private get endpoint() {
    const name = `jarvis-${createHash('sha256').update(this.directory).digest('hex').slice(0, 24)}`;
    // Linux filesystem sockets have a 107-byte path limit. VS Code profiles can exceed it.
    // An abstract socket has a fixed short name; the private owner file supplies its authentication secret.
    return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : process.platform === 'linux' ? `\0${name}` : join(this.lock, 'bridge.sock');
  }
  get owned() { return !!this.server; }
  private owner(): Owner | undefined { try { const value = JSON.parse(readFileSync(join(this.lock, 'owner.json'), 'utf8')); return Number.isInteger(value.pid) && value.pid > 0 && typeof value.auth === 'string' && typeof value.label === 'string' ? value : undefined; } catch { return undefined; } }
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
          let request: { auth?: string; action?: string; fingerprint?: string };
          try { request = JSON.parse(input.split('\n')[0]!); } catch { socket.end('{"error":"Invalid request"}\n'); return; }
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
