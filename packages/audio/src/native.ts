// Local Linux capture only. This module must never be imported by a browser bundle.
import { spawn, type ChildProcess } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { ActionFailure, captureFailureText, type CaptureFailure } from './errors.js';
import { SpeechEndpoint } from './endpoint.js';

export class CaptureError extends ActionFailure {
  constructor(readonly reason: CaptureFailure) { super(captureFailureText(reason)); }
}
export async function systemCaptureAvailable(): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  try { await access('/usr/bin/pw-record', constants.X_OK); return true; } catch { return false; }
}
export function pcmToWav(pcm: Buffer): Buffer {
  const data = pcm.subarray(0, pcm.length - pcm.length % 2);
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(16_000, 24); header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
function launchRecorder(): ChildProcess {
  // No shell, credential inheritance, custom executable, raw-audio file or stderr logging.
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
  for (const key of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'LANG']) if (process.env[key]) env[key] = process.env[key];
  return spawn('/usr/bin/pw-record', ['--raw', '--format=s16', '--rate=16000', '--channels=1', '--media-role=Communication', '-'], { stdio: ['ignore', 'pipe', 'pipe'], env, shell: false });
}
interface Capture {
  process: ChildProcess; chunks: Buffer[]; bytes: number; stopping: boolean; cancelled: boolean; failed: boolean; diagnostic: boolean;
  ready(): void; reject(error: Error): void; closed: Promise<void>; close(): void;
  startup?: ReturnType<typeof setTimeout>; limit?: ReturnType<typeof setTimeout>; kill?: ReturnType<typeof setTimeout>;
}
/** Loudness of 16-bit little-endian PCM, scaled so normal speech lands around 0.3 to 0.8. */
export function pcmLevel(chunk: Buffer): number {
  let sum = 0; const samples = Math.floor(chunk.length / 2);
  for (let index = 0; index < samples; index++) { const value = chunk.readInt16LE(index * 2) / 32768; sum += value * value; }
  return samples ? Math.min(1, Math.sqrt(sum / samples) * 6) : 0;
}
export class SystemMicrophoneRecorder {
  private current: Capture | undefined;
  constructor(private readonly failed: (reason: CaptureFailure) => void = () => {},
    private readonly launch: () => ChildProcess = launchRecorder,
    private readonly bounds = { startupMs: 8000, recordingMs: 120_000, killMs: 2000, maxBytes: 12_000_000 }) {}
  /** onLevel receives how loud each chunk is (0 to 1), for visual feedback while someone talks. */
  async start(options?: { onSilence?(): void; silenceMs?: number; onLevel?(level: number): void }): Promise<void> {
    if (this.current) throw new ActionFailure('Wait for the previous microphone capture to close.');
    const child = this.launch();
    let ready!: () => void; let reject!: (error: Error) => void; let close!: () => void;
    const started = new Promise<void>((resolve, rejectStart) => { ready = resolve; reject = rejectStart; });
    const closed = new Promise<void>(resolve => { close = resolve; });
    const capture: Capture = { process: child, chunks: [], bytes: 0, stopping: false, cancelled: false, failed: false, diagnostic: false, ready, reject, closed, close };
    this.current = capture;
    const endpoint = options?.onSilence ? new SpeechEndpoint(options.silenceMs ?? 2200) : undefined;
    const fail = (reason: CaptureFailure) => {
      if (capture.failed || capture.cancelled) return;
      capture.failed = true; capture.reject(new CaptureError(reason)); this.cancel(); this.failed(reason);
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      if (capture.cancelled || capture.failed) return;
      capture.bytes += chunk.length;
      if (capture.bytes > this.bounds.maxBytes) { fail('limit'); return; }
      capture.chunks.push(Buffer.from(chunk)); clearTimeout(capture.startup); capture.ready();
      if (options?.onLevel) options.onLevel(pcmLevel(chunk));
      if (endpoint?.acceptPCM(chunk)) options?.onSilence?.();
    });
    child.once('error', () => fail('systemAccess'));
    // Keep only a boolean, never persist or forward process diagnostics.
    child.stderr?.on('data', (chunk: Buffer) => { if (chunk.toString().trim()) capture.diagnostic = true; });
    child.once('close', (code: number | null, signal: string | null) => {
      // pw-record 1.6 returns 1 on a handled SIGINT because recording never drains.
      // Accept it only after our Stop, usable PCM, and no process diagnostics.
      const normalStop = code === 0 || signal === 'SIGINT' || (code === 1 && signal === null && capture.bytes >= 320 && !capture.diagnostic);
      if (capture.stopping && !capture.cancelled && !normalStop) capture.failed = true;
      if (!capture.stopping && !capture.cancelled) fail('systemAccess');
      clearTimeout(capture.startup); clearTimeout(capture.limit); clearTimeout(capture.kill);
      if (this.current === capture) this.current = undefined;
      capture.close();
    });
    capture.startup = setTimeout(() => fail('systemAccess'), this.bounds.startupMs);
    capture.limit = setTimeout(() => fail('limit'), this.bounds.recordingMs);
    return started;
  }
  async stop(): Promise<Buffer> {
    const capture = this.current;
    if (!capture || capture.cancelled) throw new CaptureError('empty');
    capture.stopping = true; clearTimeout(capture.limit); clearTimeout(capture.startup);
    this.terminate(capture); await capture.closed;
    if (capture.cancelled || capture.failed) throw new CaptureError('capture');
    const pcm = Buffer.concat(capture.chunks); capture.chunks = [];
    if (pcm.length < 320) throw new CaptureError('empty');
    return pcmToWav(pcm);
  }
  cancel(): void {
    const capture = this.current; if (!capture || capture.cancelled) return;
    capture.cancelled = true; capture.chunks = []; capture.reject(new DOMException('Capture cancelled', 'AbortError'));
    clearTimeout(capture.startup); clearTimeout(capture.limit); this.terminate(capture);
  }
  private terminate(capture: Capture): void {
    capture.process.kill('SIGINT');
    capture.kill ??= setTimeout(() => { capture.failed = true; capture.process.kill('SIGKILL'); }, this.bounds.killMs);
  }
}
