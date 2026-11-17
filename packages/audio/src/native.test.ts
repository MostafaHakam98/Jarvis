import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { CaptureError, SystemMicrophoneRecorder, pcmToWav } from './native.js';

class RecorderProcess extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); signals: string[] = []; closed = false;
  exitCode: number | undefined;
  kill(signal: string) {
    this.signals.push(signal);
    if (!this.closed) { this.closed = true; queueMicrotask(() => this.emit('close', this.exitCode ?? null, this.exitCode === undefined ? signal : null)); }
    return true;
  }
}
function fixture(bounds = { startupMs: 1000, recordingMs: 1000, killMs: 50, maxBytes: 12_000_000 }) {
  const child = new RecorderProcess(); const errors: string[] = [];
  const recorder = new SystemMicrophoneRecorder(reason => errors.push(reason), () => child as unknown as ChildProcess, bounds);
  return { recorder, child, errors };
}
test('system capture produces a valid bounded WAV in memory and closes the recorder before returning', async () => {
  const { recorder, child, errors } = fixture();
  const started = recorder.start(); child.stdout.write(Buffer.alloc(640, 7)); await started;
  const wav = await recorder.stop();
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF'); assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 16_000); assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(40), 640); assert.equal(wav.length, 684);
  assert.equal(child.closed, true); assert.deepEqual(child.signals, ['SIGINT']); assert.deepEqual(errors, []);
});
test('cancelling system capture during startup discards audio and rejects a late startup', async () => {
  const { recorder, child } = fixture();
  const started = recorder.start(); const rejected = assert.rejects(started, { name: 'AbortError' });
  recorder.cancel(); child.stdout.write(Buffer.alloc(640)); await rejected;
  await assert.rejects(recorder.stop(), CaptureError); assert.deepEqual(child.signals, ['SIGINT']);
});
test('system recorder failures reveal only safe categories, never process details', async () => {
  const { recorder, child, errors } = fixture();
  const started = recorder.start(); child.emit('error', new Error('sk-private /private/path'));
  await assert.rejects(started, error => error instanceof CaptureError && error.reason === 'systemAccess' && !error.message.includes('private'));
  assert.deepEqual(errors, ['systemAccess']);
});
test('system recorder enforces size limits and does not return partial audio after a failure', async () => {
  const { recorder, child, errors } = fixture({ startupMs: 1000, recordingMs: 1000, killMs: 50, maxBytes: 400 });
  const started = recorder.start(); child.stdout.write(Buffer.alloc(200)); await started;
  child.stdout.write(Buffer.alloc(300));
  await assert.rejects(recorder.stop(), CaptureError); assert.deepEqual(errors, ['limit']);
});
test('system recorder bounds startup and releases a stalled input', async () => {
  const { recorder, child, errors } = fixture({ startupMs: 5, recordingMs: 1000, killMs: 50, maxBytes: 400 });
  await assert.rejects(recorder.start(), CaptureError);
  assert.equal(child.closed, true); assert.deepEqual(errors, ['systemAccess']);
});
test('PCM framing removes a trailing incomplete sample', () => {
  const wav = pcmToWav(Buffer.from([1, 2, 3])); assert.equal(wav.readUInt32LE(40), 2); assert.equal(wav.length, 46);
});
test('normal PipeWire code 1 after explicit Stop preserves captured audio', async () => {
  const { recorder, child } = fixture(); child.exitCode = 1;
  const started = recorder.start(); child.stdout.write(Buffer.alloc(640)); await started;
  assert.equal((await recorder.stop()).length, 684);
});
test('code 1 with a device diagnostic or an unexpected exit never returns partial audio', async () => {
  const { recorder, child } = fixture(); child.exitCode = 1;
  const started = recorder.start(); child.stdout.write(Buffer.alloc(640)); await started;
  child.stderr.write('device disconnected');
  await assert.rejects(recorder.stop(), CaptureError);
  const second = fixture(); const ready = second.recorder.start(); second.child.stdout.write(Buffer.alloc(640)); await ready;
  second.child.emit('close', 1, null);
  await assert.rejects(second.recorder.stop(), CaptureError);
});
