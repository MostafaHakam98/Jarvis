import { SystemMicrophoneRecorder, systemCaptureAvailable, CaptureError } from '@jarvis/audio/native';
import { OpenAITranscriber } from '@jarvis/audio/transcribe';
import { ActionFailure, captureFailureText, type CaptureFailure } from '@jarvis/audio/errors';
import type { VoicePhase } from './protocol.js';
import { LocalSpeech } from './local-speech.js';
import type { Secrets, Settings } from './platform.js';

/** Where the optional OpenAI voice key is kept in the app's secret storage. */
export const VOICE_KEY = 'speech.openai';
const KEY = VOICE_KEY;

/** Records on the host (Linux PipeWire) or in the view (browser microphone), then transcribes. */
export class Voice {
  phase: VoicePhase = 'idle';
  startedAt: number | undefined;
  hasKey = false;
  language = '';
  private backend: 'system' | 'browser' = 'browser';
  private generation = 0;
  private transcribing: AbortController | undefined;
  private readonly recorder = new SystemMicrophoneRecorder(reason => this.failed(reason));
  private readonly systemAvailable = systemCaptureAvailable();
  private readonly modelSubscription: { dispose(): void };

  constructor(private readonly secrets: Secrets, private readonly settings: Settings, private readonly local: LocalSpeech, private readonly events: {
    changed(): void;
    capture(action: 'start' | 'stop' | 'cancel'): void;
    transcript(text: string): void;
    problem(message: string): void;
    level(value: number): void;
    progress<T>(title: string, task: () => Promise<T>, cancel: () => void): Promise<T>;
  }) {
    this.modelSubscription = settings.onDidChange(affects => {
      if (affects('localSpeechModel')) { this.cancel(); this.local.dispose(); }
    });
    void this.refreshKey();
  }
  /** Loads the speech model in the background when it is already downloaded. */
  warm() { if (this.config().get('speechProvider', 'local') === 'local') void this.local.warm(); }
  get stopsOnSilence() { return this.backend === 'system' && this.config().get('stopOnSilence', true); }
  async refreshKey() { this.hasKey = !!(await this.secrets.get(KEY)); this.events.changed(); }

  async toggle(): Promise<void> {
    if (this.phase === 'recording') return this.stop();
    if (this.phase === 'transcribing' || this.phase === 'preparing') return;
    const generation = ++this.generation;
    if (this.config().get('speechProvider', 'local') === 'local') {
      const abort = new AbortController(); this.transcribing = abort;
      this.phase = 'preparing'; this.events.changed();
      try {
        await this.events.progress('Jarvis: getting voice ready (one-time download of the speech engine and model)', () => this.local.prepare(abort.signal), () => this.cancel());
      } catch (error) {
        if (!abort.signal.aborted) this.events.problem(`Could not prepare local voice. ${error instanceof Error ? error.message : String(error)}`);
        if (generation === this.generation) this.reset();
        return;
      } finally { if (this.transcribing === abort) this.transcribing = undefined; }
      if (generation !== this.generation) return;
    } else {
      await this.refreshKey();
      if (!this.hasKey && !process.env.OPENAI_API_KEY) throw new ActionFailure('OpenAI speech is selected. Set the speech provider to Local in Jarvis settings to use voice without a key, or set a voice key.');
    }
    const preference = this.config().get<string>('microphone', 'auto');
    this.backend = preference === 'browser' ? 'browser' : preference === 'system' || await this.systemAvailable ? 'system' : 'browser';
    if (this.backend === 'system' && !(await this.systemAvailable)) throw new ActionFailure(captureFailureText('systemUnavailable'));
    if (generation !== this.generation) return;
    this.phase = 'recording'; this.startedAt = Date.now(); this.events.changed();
    if (this.backend === 'browser') { this.events.capture('start'); return; }
    try {
      const silenceMs = Math.min(6000, Math.max(800, this.config().get('silenceMs', 1800)));
      let sent = 0;
      await this.recorder.start({
        ...(this.stopsOnSilence ? { silenceMs, onSilence: () => { if (generation === this.generation) void this.stop(); } } : {}),
        onLevel: level => { const now = Date.now(); if (now - sent >= 50) { sent = now; this.events.level(level); } },
      });
    } catch (error) {
      if (generation === this.generation && this.phase === 'recording') this.failed(error instanceof CaptureError ? error.reason : 'systemAccess');
    }
  }

  async stop(): Promise<void> {
    if (this.phase !== 'recording') return;
    if (this.backend === 'browser') { this.phase = 'transcribing'; this.events.changed(); this.events.capture('stop'); return; }
    const generation = this.generation;
    this.phase = 'transcribing'; this.events.changed();
    let audio: Buffer;
    try { audio = await this.recorder.stop(); } catch (error) {
      if (generation === this.generation) this.failed(error instanceof CaptureError ? error.reason : 'capture');
      return;
    }
    if (generation === this.generation) await this.transcribe(audio, 'audio/wav');
  }

  /** Audio recorded by the view's browser microphone. */
  async receive(audio: Buffer, mimeType: string) {
    if (this.backend !== 'browser' || this.phase !== 'transcribing') return;
    await this.transcribe(audio, mimeType);
  }

  cancel() {
    this.generation++;
    this.recorder.cancel(); this.transcribing?.abort();
    if (this.backend === 'browser' && this.phase !== 'idle') this.events.capture('cancel');
    this.reset();
  }

  failed(reason: CaptureFailure) {
    if (this.phase === 'idle') return;
    this.generation++; this.recorder.cancel(); this.reset();
    this.events.problem(captureFailureText(reason));
  }

  private async transcribe(audio: Uint8Array, mimeType: string) {
    const abort = new AbortController(); this.transcribing = abort;
    const generation = this.generation;
    try {
      let text: string;
      if (this.config().get('speechProvider', 'local') === 'local') {
        const result = await this.local.transcribe(audio, this.config().get('speechLanguage', ''), abort.signal);
        text = result.text; this.language = result.language;
      } else {
        const transcriber = new OpenAITranscriber(async () => (await this.secrets.get(KEY)) || process.env.OPENAI_API_KEY, this.config().get('transcriptionModel', '') || 'gpt-transcribe');
        text = await transcriber.transcribe(audio, mimeType, abort.signal);
      }
      if (generation !== this.generation) return;
      if (text) this.events.transcript(text); else this.events.problem('Did not catch any words. Try again a little closer to the microphone.');
    } catch (error) {
      if (!abort.signal.aborted) this.events.problem(error instanceof ActionFailure ? error.message : 'Transcription failed. Type your request instead.');
    } finally {
      if (this.transcribing === abort) { this.transcribing = undefined; if (generation === this.generation) this.reset(); }
    }
  }
  private reset() { this.phase = 'idle'; this.startedAt = undefined; this.events.changed(); }
  private config() { return this.settings; }
  dispose() { this.modelSubscription.dispose(); this.cancel(); this.local.dispose(); }
}
