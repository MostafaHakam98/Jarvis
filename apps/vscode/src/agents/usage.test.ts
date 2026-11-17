import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptCache } from './usage.js';

test('prompt cache counts reads as hits, preserves known writes and accepts a real zero-hit report', () => {
  assert.deepEqual(promptCache(1000, 700, 150), { inputTokens: 1000, readTokens: 700, writeTokens: 150 });
  assert.deepEqual(promptCache(1000, 0, 1000), { inputTokens: 1000, readTokens: 0, writeTokens: 1000 });
  assert.deepEqual(promptCache(1000, 1000), { inputTokens: 1000, readTokens: 1000 });
});

test('unavailable, empty or malformed cache counts clear the previous report', () => {
  for (const value of [undefined, null, '700', NaN, Infinity, -1, 0.5, 1001, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(promptCache(1000, value), null, `read tokens: ${String(value)}`);
  }
  for (const value of [undefined, null, '1000', NaN, Infinity, -1, 0, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(promptCache(value, 0), null, `input tokens: ${String(value)}`);
  }
});

test('missing or invalid write counts do not fabricate writes or hide valid cache reads', () => {
  for (const value of [undefined, null, '150', NaN, Infinity, -1, 0.5, 301]) {
    assert.deepEqual(promptCache(1000, 700, value), { inputTokens: 1000, readTokens: 700 });
  }
});
