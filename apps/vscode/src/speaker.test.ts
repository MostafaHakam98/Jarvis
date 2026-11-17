import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NaturalVoice, envelope, sentences } from './speaker.js';

test('panes share one voice worker and release it only after the final pane closes', async () => {
  const first = NaturalVoice.acquire('/unused/shared-voice-test', '/unused/worker');
  const second = NaturalVoice.acquire('/unused/shared-voice-test', '/unused/worker');
  assert.equal(first, second);
  first.release();
  const third = NaturalVoice.acquire('/unused/shared-voice-test', '/unused/worker');
  assert.equal(second, third);
  second.release(); third.release();
  await assert.rejects(first.prepare(), /closed/);
  const replacement = NaturalVoice.acquire('/unused/shared-voice-test', '/unused/worker');
  assert.notEqual(first, replacement); replacement.release();
});

test('replies are spoken sentence by sentence, including Arabic question marks', () => {
  assert.deepEqual(sentences('تمام، خلصت. عايز حاجة تانية؟ All tests pass!'), ['تمام، خلصت.', 'عايز حاجة تانية؟', 'All tests pass!']);
  assert.deepEqual(sentences(''), []);
});

test('the loudness envelope follows the audio, 30 values per second', () => {
  const rate = 3000; const samples = rate; // One second: quiet half, loud half.
  const wav = Buffer.alloc(44 + samples * 2);
  wav.writeUInt32LE(rate, 24);
  for (let index = 0; index < samples; index++) wav.writeInt16LE(index < samples / 2 ? 300 : 12000 * (index % 2 ? 1 : -1), 44 + index * 2);
  const levels = envelope(wav);
  assert.equal(levels.length, 30);
  assert.ok(levels[2]! < 0.1 && levels[25] === 1);
});
