import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeechOutput } from './speech-output.js';
import type { ClientMessage } from './protocol.js';

test('repeated WAV playback disconnects sources and releases decoded buffers on finish and Stop', { timeout: 2000 }, async context => {
  let disconnected = 0; let closed = 0;
  const sources: { buffer: unknown; onended: (() => void) | null; connect(): void; disconnect(): void; start(): void; stop(): void }[] = [];
  const replace = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else Reflect.deleteProperty(globalThis, name); });
  };
  replace('window', { speechSynthesis: { cancel() {}, getVoices: () => [] } });
  class FakeContext {
    state = 'running'; destination = {};
    resume() { return Promise.resolve(); }
    close() { closed++; return Promise.resolve(); }
    decodeAudioData() { return Promise.resolve({ pcm: new Uint8Array(16) }); }
    createBufferSource() {
      const source = { buffer: null as unknown, onended: null as (() => void) | null, connect() {}, disconnect() { disconnected++; }, start() {}, stop() {} };
      sources.push(source); return source;
    }
  }
  replace('AudioContext', FakeContext);
  const messages: ClientMessage[] = [];
  const speech = new SpeechOutput(message => messages.push(message)); speech.unlock();
  for (let i = 0; i < 100; i++) {
    const work = speech.speak('hello', 'en');
    const request = [...messages].reverse().find(message => message.type === 'speak')!;
    assert.equal(request.type, 'speak');
    if (request.type !== 'speak') throw new Error('missing speech request');
    speech.receive(request.id, 'YXVkaW8=');
    await Promise.resolve();
    if (i % 2) speech.stop(); else sources.at(-1)!.onended?.();
    await work;
    assert.equal(sources.at(-1)!.buffer, null);
    assert.equal(sources.at(-1)!.onended, null);
  }
  assert.equal(disconnected, 100);
  speech.dispose();
  assert.equal(closed, 1);
});
