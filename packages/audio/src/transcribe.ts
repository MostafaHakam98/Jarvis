import { ActionFailure } from './errors.js';

export interface Transcriber { transcribe(audio: Uint8Array, mimeType: string, signal: AbortSignal): Promise<string> }

/** OpenAI speech-to-text. Only the finished recording is uploaded, after the user stops. */
export class OpenAITranscriber implements Transcriber {
  constructor(private readonly key: () => Promise<string | undefined>, private readonly model = 'gpt-transcribe', private readonly request: typeof fetch = fetch) {}
  async transcribe(audio: Uint8Array, mimeType: string, signal: AbortSignal): Promise<string> {
    const key = await this.key(); signal.throwIfAborted();
    if (!key) throw new ActionFailure('Voice needs an OpenAI API key. Run "Jarvis: Set voice key".');
    const form = new FormData();
    const extension = mimeType.includes('wav') ? 'wav' : mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : 'webm';
    form.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `recording.${extension}`);
    form.set('model', this.model);
    form.set('response_format', 'json');
    form.set('prompt', 'Preserve the spoken language, mixed-language speech, code identifiers and technical terms. Do not translate or add unspoken words.');
    let response: Response;
    try {
      response = await this.request('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal });
    } catch { signal.throwIfAborted(); throw new ActionFailure('Could not reach OpenAI to transcribe. Check your connection.'); }
    if (response.status === 401 || response.status === 403) throw new ActionFailure('OpenAI rejected the voice key. Run "Jarvis: Set voice key" to replace it.');
    if (response.status === 429) throw new ActionFailure('OpenAI rate limit or quota reached. Try again shortly, or type your request.');
    if (!response.ok) throw new ActionFailure(`Transcription failed (OpenAI ${response.status}). Check the Jarvis "transcriptionModel" setting.`);
    const result: unknown = await response.json();
    if (!result || typeof result !== 'object' || !('text' in result) || typeof result.text !== 'string') throw new ActionFailure('OpenAI returned no transcript.');
    signal.throwIfAborted();
    return result.text.trim();
  }
}
