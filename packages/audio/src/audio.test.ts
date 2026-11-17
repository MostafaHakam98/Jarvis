import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MicrophoneRecorder, captureErrorReason } from './index.js';
test('capture errors distinguish webview denial from missing or busy devices', () => {
  assert.equal(captureErrorReason(new DOMException('secret detail', 'NotAllowedError')), 'denied');
  assert.equal(captureErrorReason(new DOMException('secret detail', 'NotFoundError')), 'unavailable');
  assert.equal(captureErrorReason(new DOMException('secret detail', 'NotReadableError')), 'device');
});

function replaceGlobal(name: string, value: unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => { if (original) Object.defineProperty(globalThis, name, original); else Reflect.deleteProperty(globalThis, name); };
}
test('stopping capture returns final audio and immediately releases the device', async () => {
  let released = 0;
  const stream = { getTracks: () => [{ stop: () => { released++; } }] };
  class FakeRecorder {
    static isTypeSupported() { return true; }
    state = 'inactive'; ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null; onerror: (() => void) | null = null;
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(['audio']) }); this.onstop?.(); }); }
  }
  const restoreNavigator = replaceGlobal('navigator', { mediaDevices: { getUserMedia: async () => stream } });
  const restoreRecorder = replaceGlobal('MediaRecorder', FakeRecorder);
  const recorder = new MicrophoneRecorder();
  try {
    await recorder.start(); const blob = await recorder.stop(); assert.equal(await blob.text(), 'audio'); assert.equal(released, 1);
    await assert.rejects(recorder.stop(), /No active/);
  } finally { recorder.cancel(); restoreNavigator(); restoreRecorder(); }
});
test('cancellation while the OS permission request is pending releases a late microphone stream', async () => {
  let release!: (stream: unknown) => void; let stopped = false;
  const restoreNavigator = replaceGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise(resolve => { release = resolve; }) } });
  const restoreRecorder = replaceGlobal('MediaRecorder', class {});
  const recorder = new MicrophoneRecorder();
  try {
    const task = recorder.start(); recorder.cancel();
    release({ getTracks: () => [{ stop: () => { stopped = true; } }] });
    await assert.rejects(task, /cancelled/); assert.equal(stopped, true);
  } finally { recorder.cancel(); restoreNavigator(); restoreRecorder(); }
});
