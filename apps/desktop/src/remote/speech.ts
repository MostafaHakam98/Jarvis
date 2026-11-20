import type { LocalSpeech } from '../../../vscode/src/local-speech.js';

/** What `RemoteSpeech` needs from `LocalSpeech`; tests use a fake worker. */
export type SpeechEngine = Pick<LocalSpeech, 'installed' | 'transcribe' | 'dispose'>;

/**
 * Speech recognition for phone voice notes (see docs/development/architecture.md). The bridge owns one worker, separate
 * from the chats' microphones, and transcribes one note at a time in arrival order. Nothing is downloaded or started
 * until the first voice note; that note then prepares the environment and model if they are missing.
 */
export class RemoteSpeech {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly engine: SpeechEngine, private readonly language: () => string) {}

  /** Whether transcribing can start without a download first. */
  installed(): Promise<boolean> { return this.engine.installed(); }

  /** The words in a voice note, with the "Speech language" setting (empty: detect). Waits for earlier notes first. */
  transcribe(audio: Uint8Array, signal: AbortSignal): Promise<string> {
    const run = this.queue.then(async () => {
      signal.throwIfAborted();
      return (await this.engine.transcribe(audio, this.language(), signal)).text.trim();
    });
    this.queue = run.catch(() => {});
    return run;
  }

  reset() { this.engine.dispose(); }
  dispose() { this.reset(); }
}
