import type { ClientMessage } from './protocol.js';
import { spokenText } from './speech-text.js';

/**
 * Speaks replies. When the host can play audio (local workspaces), it renders and plays everything, so no
 * browser autoplay rule applies. Otherwise browser voices are used, or host-rendered WAV played in the view.
 */
export class SpeechOutput {
  /** Set from the view state: the host plays replies itself. */
  host = false;
  /** Each sentence as it starts, with its loudness every 1/30 s. */
  onPart: ((text: string, envelope: number[]) => void) | undefined;
  private generation = 0;
  private sequence = 0;
  private audio: HTMLAudioElement | undefined;
  private context: AudioContext | undefined;
  private source: AudioBufferSourceNode | undefined;
  private pending: { id: string; resolve(): void; reject(error: Error): void } | undefined;
  private cancelPart: (() => void) | undefined;
  constructor(private readonly post: (message: ClientMessage) => void) {}
  /** VS Code views only play audio that a click started. Called on every click or key press in the view. */
  unlock() {
    if (this.context?.state === 'running') return;
    try { this.context ??= new AudioContext(); void this.context.resume(); } catch { /* Falls back to an audio element. */ }
  }
  stop() {
    this.generation++;
    window.speechSynthesis?.cancel(); this.releaseAudio();
    this.pending?.resolve(); this.pending = undefined;
    this.cancelPart?.(); this.cancelPart = undefined;
    this.post({ type: 'cancelSpeech' });
  }
  private releaseAudio() {
    const audio = this.audio; this.audio = undefined;
    if (audio) { audio.onended = null; audio.onerror = null; audio.pause(); audio.removeAttribute('src'); audio.load(); }
    const source = this.source; this.source = undefined;
    if (source) {
      source.onended = null;
      try { source.stop(); } catch { /* Already ended. */ }
      source.disconnect(); source.buffer = null;
    }
  }
  dispose() { this.stop(); const context = this.context; this.context = undefined; void context?.close().catch(() => {}); }
  /** prepared: the text is already plain prose (read aloud), so it is not cleaned again. */
  async speak(markdown: string, language: string, prepared = false): Promise<void> {
    this.stop();
    const generation = this.generation;
    const text = prepared ? markdown.trim() : spokenText(markdown);
    if (!text) return;
    if (this.host) return this.request(text, language);
    const parts = text.match(/[^.!?。！？\n]{1,350}(?:[.!?。！？\n]+|$)|[^.!?。！？\n]{1,350}/g) ?? [];
    for (const part of parts) {
      if (generation !== this.generation) return;
      const voices = window.speechSynthesis?.getVoices() ?? [];
      const voice = voices.find(item => item.lang.split('-')[0] === language.split('-')[0]);
      if (voice) {
        this.onPart?.(part, []);
        await new Promise<void>((resolve, reject) => {
          const utterance = new SpeechSynthesisUtterance(part);
          utterance.voice = voice; utterance.lang = voice.lang;
          this.cancelPart = resolve;
          utterance.onend = () => { this.cancelPart = undefined; resolve(); };
          utterance.onerror = event => { this.cancelPart = undefined; if (generation !== this.generation) resolve(); else reject(new Error(`Speech playback failed: ${event.error}`)); };
          window.speechSynthesis.speak(utterance);
        });
      } else await this.request(part, language);
    }
  }
  private request(text: string, language: string) {
    return new Promise<void>((resolve, reject) => {
      const id = `speech${++this.sequence}`; this.pending = { id, resolve, reject };
      this.post({ type: 'speak', id, text, language: language || 'en' });
    });
  }
  /** A sentence the host is about to play. */
  part(id: string, text: string, envelope: number[]) { if (this.pending?.id === id) this.onPart?.(text, envelope); }
  receive(id: string, base64?: string, error?: string, done?: boolean) {
    const pending = this.pending;
    if (!pending || pending.id !== id) return;
    if (done) { this.pending = undefined; pending.resolve(); return; }
    if (error || !base64) { this.pending = undefined; pending.reject(new Error(error || 'No speech audio returned.')); return; }
    this.onPart?.('', []);
    if (this.context?.state === 'running') { void this.playBuffer(pending, base64); return; }
    const audio = new Audio(`data:audio/wav;base64,${base64}`); this.audio = audio;
    const finish = () => { if (this.pending === pending) { this.releaseAudio(); this.pending = undefined; pending.resolve(); } };
    audio.onended = finish;
    audio.onerror = () => { if (this.pending === pending) { this.releaseAudio(); this.pending = undefined; pending.reject(new Error('Could not play the spoken reply.')); } };
    void audio.play().catch(() => {
      if (this.pending !== pending) return;
      this.releaseAudio();
      this.pending = undefined;
      pending.reject(new Error('Click anywhere in Jarvis once so it can play spoken replies, then try again.'));
    });
  }
  private async playBuffer(pending: NonNullable<typeof this.pending>, base64: string) {
    try {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const buffer = await this.context!.decodeAudioData(bytes.buffer);
      if (this.pending !== pending) return;
      const source = this.context!.createBufferSource();
      source.buffer = buffer; source.connect(this.context!.destination); this.source = source;
      source.onended = () => { if (this.pending === pending) { this.releaseAudio(); this.pending = undefined; pending.resolve(); } };
      source.start();
    } catch (error) {
      if (this.pending === pending) { this.releaseAudio(); this.pending = undefined; pending.reject(error instanceof Error ? error : new Error('Could not play the spoken reply.')); }
    }
  }
}
