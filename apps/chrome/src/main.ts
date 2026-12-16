// The native messaging host Chrome starts for the Jarvis extension. Keep the stdio import first.
import { writeFrame } from './stdio.js';
import { lock } from 'proper-lockfile';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { shellPath } from '../../desktop/src/shell-path.js';
import { encodeFrame, FrameReader } from './framing.js';
import { split, type HostControl } from './messages.js';
import { ChromeHost, chromeData } from './host.js';

let nextChunk = 0;
const send = (message: unknown) => { for (const part of split(message, ++nextChunk)) writeFrame(encodeFrame(part)); };

async function main() {
  // Chrome starts hosts with its own environment, which may lack the PATH entries of a terminal (nvm, ~/.local/bin).
  await shellPath();
  const data = chromeData();
  let release: () => Promise<void>;
  try {
    // One host per data folder. Retries cover a host from a restarted service worker that is still shutting down.
    mkdirSync(data, { recursive: true, mode: 0o700 });
    release = await lock(data, { realpath: false, lockfilePath: join(data, 'host.lock'), stale: 15_000, update: 5_000,
      retries: { retries: 20, minTimeout: 100, maxTimeout: 500 }, onCompromised: () => {} });
  } catch {
    send({ jarvisChrome: 'fatal', text: 'Jarvis is already running for another Chrome profile. Close it there, or set JARVIS_CHROME_DATA to a separate folder.' } satisfies HostControl);
    setTimeout(() => process.exit(1), 100);
    return;
  }
  const host = new ChromeHost({ data, resources: join(__dirname, 'resources'), send, recovered: message => console.error(message) });
  const reader = new FrameReader(message => { void host.receive(message).catch(error => console.error(error)); });
  let stopping = false;
  const stop = () => {
    if (stopping) return; stopping = true;
    host.dispose();
    void release().catch(() => {}).finally(() => process.exit(0));
  };
  process.stdin.on('data', (chunk: Buffer) => {
    try { reader.push(chunk); } catch (error) { console.error(error); stop(); }
  });
  // Chrome closes stdin when the extension disconnects or the browser exits.
  process.stdin.on('end', stop);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
