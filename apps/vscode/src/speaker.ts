import { spawn, type ChildProcess } from 'node:child_process';
import { ActionFailure } from '@jarvis/audio/errors';
import { locate } from './agents/locate.js';
import { NaturalVoice, KOKORO_VOICES, type ReplyVoice } from './natural-voice.js';
export { NaturalVoice, KOKORO_VOICES, type ReplyVoice } from './natural-voice.js';
import type { SystemSpeech } from './system-speech.js';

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
