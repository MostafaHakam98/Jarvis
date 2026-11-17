import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ActionFailure } from '@jarvis/audio/errors';
import { locate } from './agents/locate.js';
import { pythonEnvironment } from './python-env.js';
import type { SystemSpeech } from './system-speech.js';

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
  private readonly queue: { resolve(wav: Buffer): void; reject(error: Error): void }[] = [];
  private hd: 'off' | 'preparing' | 'ready' | 'failed' = 'off';
  /** Why Kokoro could not be set up, reported once. */
  problem: string | undefined;
  private key: string | undefined;
  constructor(private readonly storage: string, private readonly worker: string) {}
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
    pythonEnvironment(join(this.storage, 'voice-env'), KOKORO, KOKORO_CHECK, this.lifetime.signal).then(() => {
      if (!this.child) { this.hd = 'off'; return; }
      this.child.stdin.write(`${JSON.stringify({ prepare_hd: true })}\n`);
    }, (error: unknown) => { this.hd = 'failed'; this.problem = error instanceof Error ? error.message : String(error); });
  }

  prepare(): Promise<void> {
    if (this.lifetime.signal.aborted) return Promise.reject(new ActionFailure('This voice engine is closed.'));
    if (this.child) return Promise.resolve();
    this.starting ??= this.start().finally(() => { this.starting = undefined; });
    return this.starting;
  }
  private async start() {
    const python = await pythonEnvironment(join(this.storage, 'voice-env'), PIPER, PIPER_CHECK, this.lifetime.signal);
    this.lifetime.signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(python, ['-u', this.worker, join(this.storage, 'voices')], { stdio: ['pipe', 'pipe', 'pipe'] });
      this.startingChild = child;
      let ready = false; let detail = '';
      child.stderr.on('data', (chunk: Buffer) => { detail = (detail + chunk.toString()).slice(-1000); });
      child.stdin.on('error', () => {});
      const fail = (error: Error) => {
        if (this.child === child) { this.child = undefined; if (this.hd !== 'failed') this.hd = 'off'; }
        if (!ready) reject(error);
        for (const pending of this.queue.splice(0)) pending.reject(error);
      };
      child.on('error', fail);
      child.on('exit', () => fail(new ActionFailure(`The natural voice stopped. ${detail.slice(-300)}`)));
      createInterface({ input: child.stdout }).on('line', line => {
        try {
          const message = JSON.parse(line) as { ready?: boolean; wav?: string; error?: string; event?: string };
          if (message.event === 'hd') {
            if (message.ready) this.hd = 'ready'; else { this.hd = 'failed'; this.problem = message.error; }
            return;
          }
          if (message.event) return;
          if (message.ready) { ready = true; this.child = child; child.stdin.write(`${JSON.stringify({ warm: ['en', 'ar'] })}\n`); resolve(); return; }
          const pending = this.queue.shift();
          if (message.error) pending?.reject(new ActionFailure(message.error)); else if (message.wav) pending?.resolve(Buffer.from(message.wav, 'base64'));
        } catch { /* Library output. */ }
      });
    });
  }
  /** Requests are answered in order, so the next sentence can render while the current one plays. */
  async synthesize(text: string, language: string, options: { hd?: boolean; voice?: string } = {}): Promise<Buffer> {
    await this.prepare();
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.child!.stdin.write(`${JSON.stringify({ text, language, ...options })}\n`);
    });
  }
  dispose() {
    this.lifetime.abort();
    this.startingChild?.kill(); this.child?.kill(); this.child = undefined; this.startingChild = undefined;
    for (const pending of this.queue.splice(0)) pending.reject(new ActionFailure('This voice engine is closed.'));
  }
}

/** Loudness every 1/30 s of a 16-bit mono WAV, 0 to 1, so the view can animate in time with the voice. */
export function envelope(wav: Buffer, fps = 30): number[] {
  const rate = wav.readUInt32LE(24);
  const data = wav.subarray(44);
  const window = Math.max(1, Math.floor(rate / fps)) * 2;
  const levels: number[] = [];
  for (let offset = 0; offset + 1 < data.length; offset += window) {
    let sum = 0; let count = 0;
    for (let index = offset; index + 1 < Math.min(offset + window, data.length); index += 2) { const value = data.readInt16LE(index) / 32768; sum += value * value; count++; }
    levels.push(count ? Math.sqrt(sum / count) : 0);
  }
  const peak = Math.max(0.05, ...levels);
  return levels.map(level => Math.round(Math.min(1, level / peak) * 100) / 100);
}

/** Sentences of at most ~300 characters, so the first one plays quickly while the rest render. */
export function sentences(text: string): string[] {
  return text.match(/[^.!?؟。！？\n]{1,300}(?:[.!?؟。！？\n]+|$)|[^.!?؟。！？\n]{1,300}/g)?.map(part => part.trim()).filter(Boolean) ?? [];
}

export interface SpeakEvents { part(text: string, envelope: number[]): void; notice(text: string): void }
/** Chats share one set of speakers, so a new reply stops whatever another chat is reading. */
let playing: Speaker | undefined;
/**
 * Speaks replies through the computer's own audio (PipeWire, PulseAudio or ALSA). Playing on the host means
 * no browser autoplay rule can block a reply, however the conversation was started.
 */
export class Speaker {
  private generation = 0;
  private player: ChildProcess | undefined;
  private warned = false;
  private readonly playerPath = (async () => {
    for (const [name, args] of [['pw-play', ['-']], ['paplay', []], ['aplay', ['-q']]] as const) {
      const path = await locate(name, '').catch(() => undefined);
      if (path) return { path, args: [...args] };
    }
    return undefined;
  })();
  private hdWarned = false;
  constructor(private readonly natural: NaturalVoice, private readonly system: SystemSpeech, private readonly style: () => ReplyVoice, private readonly remote: boolean,
    private readonly voiceName: () => string = () => KOKORO_VOICES[0]) {}

  /** Whether replies can play on this machine. Remote workspaces play in the view instead. */
  async canPlay() { return !this.remote && !!(await this.playerPath); }
  /** Gets the natural voice ready in the background. */
  warm(): Promise<void> {
    if (this.style() === 'system') return Promise.resolve();
    return this.natural.prepare().then(() => { if (this.style() === 'natural') this.natural.upgrade(); }).catch(error => this.warn(`The natural voice is not available, so replies use the basic voice. ${error instanceof Error ? error.message : ''}`));
  }
  private warn(text: string) { if (!this.warned) { this.warned = true; this.events?.notice(text); } }

  async render(text: string, language: string): Promise<Buffer> {
    const generation = this.generation;
    const style = this.style();
    if (style !== 'system') {
      // The first reply waits briefly for a one-time setup; after that the basic voice fills in until it is ready.
      if (!this.natural.ready) await Promise.race([this.warm(), new Promise(resolve => setTimeout(resolve, 8000))]);
      if (generation !== this.generation) throw new ActionFailure('Speech stopped.');
      if (this.natural.ready) {
        if (style === 'natural') this.natural.upgrade();
        if (style === 'natural' && this.natural.problem && !this.hdWarned) {
          this.hdWarned = true; this.events?.notice(`The most natural voice could not be set up, so the standard voice reads instead. ${this.natural.problem.slice(-200)}`);
        }
        try { return await this.natural.synthesize(text, language, { hd: style === 'natural', voice: this.voiceName() }); } catch (error) { this.warn(`Using the basic voice for this reply. ${error instanceof Error ? error.message : ''}`); }
      }
    }
    if (generation !== this.generation) throw new ActionFailure('Speech stopped.');
    return Buffer.from(await this.system.speak(text, language), 'base64');
  }
  private events: SpeakEvents | undefined;

  /** Plays every sentence in order; returns when finished or stopped. */
  async speak(text: string, language: string, events: SpeakEvents): Promise<void> {
    this.stop();
    if (playing && playing !== this) playing.stop();
    playing = this;
    const generation = this.generation; this.events = events;
    const player = await this.playerPath;
    if (!player) throw new ActionFailure('No audio player found (pw-play, paplay or aplay).');
    const parts = sentences(text);
    let next = parts.length ? this.render(parts[0]!, language) : undefined;
    for (let index = 0; index < parts.length && next; index++) {
      const wav = await next;
      if (generation !== this.generation) return;
      next = index + 1 < parts.length ? this.render(parts[index + 1]!, language) : undefined;
      next?.catch(() => {});
      events.part(parts[index]!, envelope(wav));
      await this.play(player, wav);
      if (generation !== this.generation) return;
    }
  }
  /** One WAV for the view to play, used in remote workspaces. */
  async renderAll(text: string, language: string): Promise<string> { return (await this.render(text.slice(0, 4000), language)).toString('base64'); }
  private play(player: { path: string; args: string[] }, wav: Buffer) {
    return new Promise<void>(resolve => {
      const child = spawn(player.path, player.args, { stdio: ['pipe', 'ignore', 'ignore'] });
      this.player = child;
      child.on('error', () => resolve()); child.on('close', () => { if (this.player === child) this.player = undefined; resolve(); });
      child.stdin?.on('error', () => {});
      child.stdin?.end(wav);
    });
  }
  stop() { this.generation++; this.player?.kill(); this.player = undefined; this.system.stop(); if (playing === this) playing = undefined; }
  dispose() { this.stop(); this.natural.release(); }
}
