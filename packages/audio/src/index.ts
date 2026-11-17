import type { CaptureFailure } from './errors.js';
export { captureFailureText, type CaptureFailure } from './errors.js';
export function captureErrorReason(error: unknown): CaptureFailure {
  if (error instanceof Error && error.message === 'Empty recording') return 'empty';
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'denied';
    if (error.name === 'NotFoundError') return 'unavailable';
    if (error.name === 'NotReadableError') return 'device';
  }
  return typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia ? 'unavailable' : 'capture';
}

export class MicrophoneRecorder {
  constructor(private readonly failed: (message: string, reason?: CaptureFailure) => void = () => {}) {}
  private recorder: MediaRecorder | undefined;
  private stream: MediaStream | undefined;
  private chunks: Blob[] = [];
  private bytes = 0;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: { resolve: (blob: Blob) => void; reject: (error: Error) => void } | undefined;
  private result: Promise<Blob> | undefined;
  async start(): Promise<void> {
    if (this.recorder || this.pending) throw new Error('Already recording');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('Microphone is unavailable in this webview. Type your transcript.');
    const generation = ++this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: false });
    if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); throw new Error('Capture cancelled'); }
    this.stream = stream;
    try {
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('No supported audio format');
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
      this.recorder = recorder; this.chunks = []; this.bytes = 0;
      this.result = new Promise<Blob>((resolve, reject) => { this.pending = { resolve, reject }; });
      // An error can happen before Stop attaches a consumer.
      void this.result.catch(() => {});
      recorder.ondataavailable = event => {
        if (generation !== this.generation) return;
        if (event.data.size) { this.bytes += event.data.size; this.chunks.push(event.data); }
        if (this.bytes > 12_000_000) { this.pending?.reject(new Error('Recording exceeded 12 MB')); this.cancel(); this.failed('Recording exceeded 12 MB. Record a shorter task.', 'limit'); }
      };
      recorder.onerror = () => { if (generation !== this.generation) return; this.pending?.reject(new Error('Microphone recording failed')); this.cancel(); this.failed('Microphone recording failed. Check the selected device or type a transcript.', 'device'); };
      recorder.onstop = () => {
        if (generation !== this.generation) return;
        this.pending?.resolve(new Blob(this.chunks, { type: mimeType })); this.pending = undefined;
        this.release();
      };
      recorder.start(1000);
      this.timer = setTimeout(() => {
        this.pending?.reject(new Error('Recording reached the two minute limit.')); this.cancel(); this.failed('Recording reached the two minute limit. Record a shorter instruction.', 'limit');
      }, 120_000);
    } catch (error) { this.release(); throw error; }
  }
  async stop(): Promise<Blob> {
    if (!this.recorder || !this.result) throw new Error('No active microphone recording');
    if (this.recorder.state === 'recording') this.recorder.stop();
    const result = await this.result;
    this.result = undefined;
    if (!result.size) throw new Error('Empty recording');
    return result;
  }
  cancel(): void {
    ++this.generation;
    this.pending?.reject(new Error('Recording cancelled')); this.pending = undefined;
    if (this.recorder) { this.recorder.onerror = null; if (this.recorder.state !== 'inactive') { this.recorder.ondataavailable = null; this.recorder.onstop = null; this.recorder.stop(); } }
    this.result = undefined; this.release();
  }
  private release(): void {
    clearTimeout(this.timer); this.timer = undefined;
    this.stream?.getTracks().forEach(track => track.stop()); this.stream = undefined;
    this.recorder = undefined; this.chunks = []; this.bytes = 0;
  }
}
