import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeFrame, FrameReader } from './framing.js';
import { control, Joiner, split } from './messages.js';

test('small messages pass through unchanged, and control messages are recognized', () => {
  const message = { type: 'toast', text: 'Copied.' };
  assert.deepEqual(split(message, 1), [message]);
  assert.equal(new Joiner().accept(message), message);
  assert.equal(control({ jarvisChrome: 'hidden' }), 'hidden');
  assert.equal(control(message), undefined);
  assert.equal(control(null), undefined);
});

test('a message over Chrome\'s 1 MB host limit is split into frames under it and joined again', () => {
  // Worst cases for JSON escaping and UTF-8 size: control characters, quotes, surrogate pairs and non-Latin text.
  const text = '\u0001"\\😀ل'.repeat(200_000);
  const message = { type: 'state', text };
  const parts = split(message, 7);
  assert.ok(parts.length > 1);
  for (const part of parts) assert.ok(encodeFrame(part).length < 1024 * 1024, 'every frame stays under 1 MB');
  const joiner = new Joiner();
  const results = parts.map(part => joiner.accept(part));
  assert.deepEqual(results.slice(0, -1), Array(parts.length - 1).fill(undefined));
  assert.deepEqual(results.at(-1), message);
});

test('a piece out of order drops its message without blocking the next one', () => {
  const big = { type: 'state', text: 'x'.repeat(50) };
  const [first, second, third] = split(big, 1, 20);
  const joiner = new Joiner();
  assert.equal(joiner.accept(first), undefined);
  assert.equal(joiner.accept(third), undefined);
  assert.equal(joiner.accept(second), undefined);
  const again = split(big, 2, 20);
  assert.deepEqual(again.map(part => joiner.accept(part)).at(-1), big);
  assert.equal(joiner.accept({ jarvisChunk: { id: 3, index: 0, count: 1e9 }, data: '' }), undefined);
});

test('frames are read across arbitrary chunk boundaries, and oversized frames are refused', () => {
  const received: unknown[] = [];
  const reader = new FrameReader(message => received.push(message), 1000);
  const bytes = Buffer.concat([encodeFrame({ type: 'a' }), encodeFrame({ type: 'b', text: 'é😀' }), encodeFrame({ type: 'c' })]);
  for (let at = 0; at < bytes.length; at += 3) reader.push(bytes.subarray(at, at + 3));
  assert.deepEqual(received, [{ type: 'a' }, { type: 'b', text: 'é😀' }, { type: 'c' }]);
  const header = Buffer.alloc(4); header.writeUInt32LE(5000, 0);
  assert.throws(() => reader.push(header), /Refused a 5000-byte message/);
});
