import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { access, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ActionFailure } from '@jarvis/audio/errors';
import { pythonEnvironment, pythonIn } from './python-env.js';
/**
 * Whisper writes a whole recording in one script, so English words spoken inside Arabic come out spelled in
 * Arabic letters ("ربو" for "repo"). Earlier text that mixes both scripts teaches it to keep English words in English.
 */
export const MIXED_LANGUAGE_PROMPT = 'ممكن تشوف الـ repo وتقولي الـ pipeline واقف فين؟ شيل الـ duplicate code من الـ login بس متغيرش الـ public API، وشغل الـ tests. Check the README and the build.';
/** An isolated Python environment and a warm multilingual Whisper worker. No account credentials. */
export class LocalSpeech {
  private child: ChildProcessWithoutNullStreams | undefined;
  private startingChild: ChildProcessWithoutNullStreams | undefined;
  private loadedModel: string | undefined;
  private startingModel: string | undefined;
  private startupAbort: AbortController | undefined;
  private generation = 0;
  private starting: Promise<void> | undefined;
  private pending: { resolve(value: { text: string; language: string }): void; reject(error: Error): void } | undefined;
  constructor(private readonly storage: string, private readonly worker: string, private readonly model: () => string,
    private readonly environment?: (signal: AbortSignal) => Promise<string>) {}

  /** Whether the Python environment and the chosen model are already downloaded, so transcribing needs no download. */
  async installed(): Promise<boolean> {
    try {
      await access(pythonIn(join(this.storage, 'speech-env')));
      const cache = join(this.storage, 'speech-models');
      const models = (await readdir(cache)).filter(name => name.endsWith(`faster-whisper-${this.model()}`));
      for (const name of models) {
        const root = join(cache, name);
        // Hugging Face creates this folder before model.bin finishes downloading. Check the selected snapshot's files.
        const revision = await readFile(join(root, 'refs', 'main'), 'utf8').catch(() => undefined);
        const snapshots = revision ? [revision.trim()] : await readdir(join(root, 'snapshots')).catch(() => []);
        for (const snapshot of snapshots) {
          const ready = await Promise.all(['model.bin', 'config.json', 'tokenizer.json'].map(async file => {
            const info = await stat(join(root, 'snapshots', snapshot, file)).catch(() => undefined);
            return !!info?.isFile() && info.size > 0;
          }));
          if (ready.every(Boolean)) return true;
        }
      }
      return false;
    } catch { return false; }
  }
  /** Starts the worker in the background when everything is already downloaded, so the first recording is quick. */
  async warm(): Promise<void> {
    if (this.child || this.starting) return;
    const generation = this.generation;
    if (!await this.installed() || generation !== this.generation) return;
    await this.prepare(new AbortController().signal).catch(() => { /* The next recording reports problems. */ });
  }
  async prepare(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const model = this.model();
    if ((this.child && this.loadedModel !== model) || (this.starting && this.startingModel !== model)) this.dispose();
    if (this.child) return Promise.resolve();
    if (!this.starting) {
      this.startingModel = model;
      this.startupAbort = new AbortController();
      const job = this.start(AbortSignal.any([signal, this.startupAbort.signal]), model, this.generation)
        .finally(() => { if (this.starting === job) { this.starting = undefined; this.startingModel = undefined; } });
      this.starting = job;
    }
    return this.starting;
  }
  private async start(signal: AbortSignal, model: string, generation: number) {
    // Whisper 1.2.1 uses av.open(metadata_errors=...), removed by newer PyAV releases.
    const python = await (this.environment?.(signal) ?? pythonEnvironment(join(this.storage, 'speech-env'), ['faster-whisper==1.2.1', 'av==17.1.0'],
      'import faster_whisper, av, importlib.metadata; assert importlib.metadata.version("faster-whisper") == "1.2.1" and av.__version__ == "17.1.0"', signal));
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(python, [...(this.environment ? [] : ['-u']), this.worker, model, join(this.storage, 'speech-models')], {
        stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HF_HUB_DISABLE_XET: '1' },
      });
      this.startingChild = child;
      let ready = false; let detail = '';
      const lines = createInterface({ input: child.stdout });
      const fail = (error: Error) => {
        clearTimeout(timer); signal.removeEventListener('abort', abort); lines.close(); child.kill();
        const current = this.child === child;
        if (current) { this.child = undefined; this.loadedModel = undefined; }
        if (this.startingChild === child) this.startingChild = undefined;
        if (!ready) reject(error);
        if (current) { this.pending?.reject(error); this.pending = undefined; }
      };
      const abort = () => fail(new ActionFailure('Speech setup cancelled.'));
      const timer = setTimeout(() => fail(new ActionFailure('Local voice did not become ready. Try again.')), 600_000);
      signal.addEventListener('abort', abort, { once: true });
      child.stderr.on('data', (chunk: Buffer) => { detail = (detail + chunk.toString()).slice(-2000); });
      child.on('error', error => fail(error));
      child.on('exit', () => fail(new ActionFailure(`Local voice stopped. ${detail.slice(-500)}`)));
      child.stdin.on('error', () => fail(new ActionFailure('Local voice connection closed. Try again.')));
      lines.on('line', line => {
        if (this.child !== child && this.startingChild !== child) return;
        try {
          const message = JSON.parse(line) as { ready?: boolean; text?: string; language?: string; error?: string };
          if (message.ready) {
            if (signal.aborted || generation !== this.generation) { child.kill(); reject(new ActionFailure('Speech model changed. Try the note again.')); return; }
            ready = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
            this.child = child; this.startingChild = undefined; this.loadedModel = model; resolve();
          }
          else if (message.error) { this.pending?.reject(new ActionFailure(message.error)); this.pending = undefined; }
          else if (typeof message.text === 'string') { this.pending?.resolve({ text: message.text.trim(), language: message.language ?? '' }); this.pending = undefined; }
        } catch { /* Python libraries may print progress. */ }
      });
    });
  }
  async transcribe(audio: Uint8Array, language: string, signal: AbortSignal) {
    await this.prepare(signal); signal.throwIfAborted();
    return new Promise<{ text: string; language: string }>((resolve, reject) => {
      const abort = () => { this.dispose(); reject(signal.reason); };
      const finish = () => signal.removeEventListener('abort', abort);
      this.pending = { resolve: value => { finish(); resolve(value); }, reject: error => { finish(); reject(error); } };
      signal.addEventListener('abort', abort, { once: true });
      this.child!.stdin.write(`${JSON.stringify({ audio: Buffer.from(audio).toString('base64'), language: language || null, prompt: MIXED_LANGUAGE_PROMPT })}\n`);
    });
  }
  dispose() {
    this.generation++; this.startupAbort?.abort(); this.startupAbort = undefined;
    this.startingChild?.kill(); this.startingChild = undefined;
    const child = this.child; this.child = undefined; this.loadedModel = undefined;
    this.starting = undefined; this.startingModel = undefined;
    this.pending?.reject(new ActionFailure('Speech model changed or stopped. Try the note again.')); this.pending = undefined;
    child?.kill();
  }
}
