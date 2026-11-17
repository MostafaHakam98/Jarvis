import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeechEndpoint } from './endpoint.js';
function pcm(ms: number, value: number) { const data = Buffer.alloc(ms * 32); for (let i = 0; i < data.length; i += 2) data.writeInt16LE(value, i); return data; }
test('silence alone never finalizes or executes an utterance', () => {
  const endpoint = new SpeechEndpoint(); assert.equal(endpoint.acceptPCM(pcm(5000, 0)), false);
});
test('detected speech followed by the configured silence finalizes exactly once', () => {
  const endpoint = new SpeechEndpoint(2200);
  assert.equal(endpoint.acceptPCM(pcm(500, 4000)), false);
  assert.equal(endpoint.acceptPCM(pcm(1000, 0)), false);
  assert.equal(endpoint.acceptPCM(pcm(1200, 0)), true);
  assert.equal(endpoint.acceptPCM(pcm(5000, 0)), false);
});
test('short pauses are tolerated and speech resets the silence interval', () => {
  const endpoint = new SpeechEndpoint(2200);
  endpoint.acceptPCM(pcm(500, 4000)); assert.equal(endpoint.acceptPCM(pcm(1500, 0)), false);
  endpoint.acceptPCM(pcm(500, 4000)); assert.equal(endpoint.acceptPCM(pcm(1500, 0)), false);
  assert.equal(endpoint.acceptPCM(pcm(700, 0)), true);
});
