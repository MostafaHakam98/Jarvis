import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ActionFailure } from '@jarvis/audio/errors';
import { pythonEnvironment } from './python-env.js';

const PIPER = ['piper-tts==1.8.0'];
const PIPER_CHECK = 'import piper, importlib.metadata; assert importlib.metadata.version("piper-tts") == "1.8.0"';
const KOKORO = [...PIPER, 'kokoro-onnx==0.6.1'];
const KOKORO_CHECK = `${PIPER_CHECK}; import kokoro_onnx; assert importlib.metadata.version("kokoro-onnx") == "0.6.1"`;
/** Kokoro voices offered in settings (all in the pinned voices file). */
export const KOKORO_VOICES = ['af_heart', 'af_bella', 'bf_emma', 'am_michael'] as const;
export type ReplyVoice = 'natural' | 'light' | 'system';
const shared = new Map<string, { voice: NaturalVoice; users: number }>();

/**
 * Local neural voices in their own Python environment, one warm worker shared by every chat. Piper voices download once,
 * about 60 MB per language. Kokoro, which sounds much more human, is added in the background (about 115 MB once) and
 * reads English as soon as it is ready; Piper reads until then and for the other languages.
 */
export class NaturalVoice {
  private child: ChildProcessWithoutNullStreams | undefined;
  private startingChild: ChildProcessWithoutNullStreams | undefined;
  private readonly lifetime = new AbortController();
  private starting: Promise<void> | undefined;
  private readonly queue: { resolve(wav: Buffer): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }[] = [];
  private stopWorker: ((error: Error) => void) | undefined;
  private hd: 'off' | 'preparing' | 'ready' | 'failed' = 'off';
  /** Why Kokoro could not be set up, reported once. */
  problem: string | undefined;
  private key: string | undefined;
  constructor(private readonly storage: string, private readonly worker: string, private readonly options: { environment?: typeof pythonEnvironment; launch?: (python: string, args: string[]) => ChildProcessWithoutNullStreams; readyMs?: number; renderMs?: number } = {}) {}
  /** The worker for this storage folder, shared by every chat until the last one releases it. */
  static acquire(storage: string, worker: string): NaturalVoice {
    const key = `${storage}\0${worker}`;
    let item = shared.get(key);
    if (!item) { item = { voice: new NaturalVoice(storage, worker), users: 0 }; item.voice.key = key; shared.set(key, item); }
    item.users++;
    return item.voice;
  }
  release() {
    const item = this.key ? shared.get(this.key) : undefined;
    if (item && --item.users > 0) return;
    if (this.key) shared.delete(this.key);
    this.dispose();
  }
  get ready() { return !!this.child; }
  get natural() { return this.hd === 'ready'; }

  /** Installs and loads Kokoro in the background. Nothing waits for it: Piper keeps reading until it is ready. */
  upgrade(): void {
    if (this.hd !== 'off' || !this.child) return;
    this.hd = 'preparing';
    const upgrading = this.child;
    (this.options.environment ?? pythonEnvironment)(join(this.storage, 'voice-env'), KOKORO, KOKORO_CHECK, this.lifetime.signal).then(() => {
      if (this.child !== upgrading) return;
      this.child.stdin.write(`${JSON.stringify({ prepare_hd: true })}\n`);
    }, (error: unknown) => { if (this.child !== upgrading) return; this.hd = 'failed'; this.problem = error instanceof Error ? error.message : String(error); });
  }

  prepare(): Promise<void> {
    if (this.lifetime.signal.aborted) return Promise.reject(new ActionFailure('This voice engine is closed.'));
    if (this.child) return Promise.resolve();
    if (!this.starting) {
      const job = this.start().finally(() => { if (this.starting === job) this.starting = undefined; });
      this.starting = job;
    }
    return this.starting;
  }
  private async start() {
    const python = await (this.options.environment ?? pythonEnvironment)(join(this.storage, 'voice-env'), PIPER, PIPER_CHECK, this.lifetime.signal);
    this.lifetime.signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const args = ['-u', this.worker, join(this.storage, 'voices')];
      const child = this.options.launch?.(python, args) ?? spawn(python, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      this.startingChild = child;
      let ready = false; let detail = '';
      child.stderr.on('data', (chunk: Buffer) => { detail = (detail + chunk.toString()).slice(-1000); });
      child.stdin.on('error', () => fail(new ActionFailure('The voice engine connection closed. Try again.')));
      const fail = (error: Error) => {
        if (this.child !== child && this.startingChild !== child) return;
        clearTimeout(timer);
        this.child = undefined; this.startingChild = undefined; this.stopWorker = undefined; this.hd = 'off';
        if (!ready) reject(error);
        for (const pending of this.queue.splice(0)) { clearTimeout(pending.timer); pending.reject(error); }
        child.kill();
      };
      const timer = setTimeout(() => fail(new ActionFailure('The voice engine did not become ready. Try Listen again to restart it.')), this.options.readyMs ?? 120_000);
      this.stopWorker = fail;
      child.on('error', fail);
      child.on('exit', () => fail(new ActionFailure(`The natural voice stopped. ${detail.slice(-300)}`)));
      createInterface({ input: child.stdout }).on('line', line => {
        if (this.child !== child && this.startingChild !== child) return;
        try {
          const message = JSON.parse(line) as { ready?: boolean; wav?: string; error?: string; event?: string } | null;
          if (!message || typeof message !== 'object') return;
          if (message.event === 'hd') {
            if (message.ready) this.hd = 'ready'; else { this.hd = 'failed'; this.problem = message.error; }
            return;
          }
          if (message.event) return;
          if (message.ready) { ready = true; clearTimeout(timer); this.startingChild = undefined; this.child = child; child.stdin.write(`${JSON.stringify({ warm: ['en', 'ar'] })}\n`); resolve(); return; }
          if (typeof message.error !== 'string' && (typeof message.wav !== 'string' || !message.wav)) return;
          const pending = this.queue.shift(); if (pending) clearTimeout(pending.timer);
          if (typeof message.error === 'string') pending?.reject(new ActionFailure(message.error || 'The voice engine could not render this reply.')); else if (message.wav) pending?.resolve(Buffer.from(message.wav, 'base64'));
        } catch { /* Library output. */ }
      });
    });
  }
  /** Requests are answered in order, so the next sentence can render while the current one plays. */
  async synthesize(text: string, language: string, options: { hd?: boolean; voice?: string } = {}): Promise<Buffer> {
    await this.prepare();
    if (!this.child || this.lifetime.signal.aborted) throw new ActionFailure('The voice engine stopped. Try again.');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.stopWorker?.(new ActionFailure('The voice engine took too long to render. Try Listen again to restart it.')), this.options.renderMs ?? 120_000);
      this.queue.push({ resolve, reject, timer });
      this.child!.stdin.write(`${JSON.stringify({ text, language, ...options })}\n`);
    });
  }
  dispose() {
    this.lifetime.abort();
    this.stopWorker?.(new ActionFailure('This voice engine is closed.'));
    this.startingChild?.kill(); this.child?.kill(); this.child = undefined; this.startingChild = undefined;
  }
}

