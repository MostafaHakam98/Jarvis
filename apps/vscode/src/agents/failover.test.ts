import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoff, LimitBook, nextTarget, providerOrder, type FailoverPolicy, type Target } from './failover.js';
import type { AgentId } from './types.js';

const MINUTE = 60_000;
const accounts: Record<AgentId, string[]> = { claude: ['main', 'work'], codex: ['main'], antigravity: ['main'] };
const candidates = (agent: AgentId) => accounts[agent];
const policy = (overrides: Partial<FailoverPolicy> = {}): FailoverPolicy => ({ accounts: true, providers: ['claude', 'codex'], ...overrides });

test('a limit on one account moves to the next signed-in account of the same provider first', () => {
  assert.deepEqual(nextTarget({ agent: 'claude', account: 'main' }, candidates, policy(), () => false), { agent: 'claude', account: 'work' });
});

test('with every account of the provider out, work moves to the next provider in the configured order', () => {
  const out = new Set(['claude:main', 'claude:work']);
  const isOut = (target: Target) => out.has(`${target.agent}:${target.account}`);
  assert.deepEqual(nextTarget({ agent: 'claude', account: 'work' }, candidates, policy(), isOut), { agent: 'codex', account: 'main' });
  // Codex refused too, and gemini is not in the order: nothing is left, so the chat waits for the reset.
  out.add('codex:main');
  assert.equal(nextTarget({ agent: 'claude', account: 'work' }, candidates, policy(), isOut), undefined);
  assert.deepEqual(nextTarget({ agent: 'claude', account: 'work' }, candidates, policy({ providers: ['claude', 'codex', 'antigravity'] }), isOut), { agent: 'antigravity', account: 'main' });
});

test('switches stay within the limits the settings allow', () => {
  // Account switching off: straight to the next provider's active account.
  assert.deepEqual(nextTarget({ agent: 'claude', account: 'main' }, candidates, policy({ accounts: false }), () => false), { agent: 'codex', account: 'main' });
  // Provider switching off (routines, missions and Autopilot sessions): only other accounts of the same provider.
  assert.equal(nextTarget({ agent: 'codex', account: 'main' }, candidates, policy({ providers: [] }), () => false), undefined);
  assert.equal(nextTarget({ agent: 'claude', account: 'main' }, candidates, { accounts: false, providers: [] }, () => false), undefined);
  // From Codex, Claude's active account comes first, then its other accounts.
  assert.deepEqual(nextTarget({ agent: 'codex', account: 'main' }, candidates, policy(), () => false), { agent: 'claude', account: 'main' });
  assert.deepEqual(nextTarget({ agent: 'codex', account: 'main' }, candidates, policy(), target => target.account === 'main'), { agent: 'claude', account: 'work' });
});

test('the limit book follows reported reset times, backs off when the reset is unknown, and clears on success', () => {
  const book = new LimitBook(); const now = 1_000_000_000;
  const main = { agent: 'claude' as const, account: 'main' };
  assert.equal(book.outUntil(main, now), undefined);
  assert.equal(book.refused(main, now + 30 * MINUTE, now), now + 31 * MINUTE, 'a known reset plus a minute of grace');
  assert.equal(book.outUntil(main, now + 30 * MINUTE), now + 31 * MINUTE);
  assert.equal(book.outUntil(main, now + 32 * MINUTE), undefined, 'free again after the reset');
  // Unknown resets back off 20, 40, 80 minutes... capped at 4 hours.
  const work = { agent: 'claude' as const, account: 'work' };
  assert.equal(book.refused(work, undefined, now), now + 20 * MINUTE);
  assert.equal(book.refused(work, undefined, now), now + 40 * MINUTE);
  assert.equal(book.refused(work, now - 1, now), now + 80 * MINUTE, 'a reset in the past counts as unknown');
  assert.equal(backoff(20), 240 * MINUTE);
  book.succeeded(work);
  assert.equal(book.outUntil(work, now), undefined);
  assert.equal(book.refused(work, undefined, now), now + 20 * MINUTE, 'success resets the streak');
  book.forget(work);
  assert.equal(book.outUntil(work, now), undefined);
});

test('a plan window reported at 100% marks the login out until it resets, before any turn is refused', () => {
  const book = new LimitBook(); const now = 1_000_000_000; const codex = { agent: 'codex' as const, account: 'main' };
  book.observe(codex, { windows: [{ label: '5h', usedPercent: 99, resetsAt: now / 1000 + 600 }] }, now);
  assert.equal(book.outUntil(codex, now), undefined, 'not out until a window is full');
  book.observe(codex, { windows: [{ label: '5h', usedPercent: 100, resetsAt: now / 1000 + 600 }, { label: 'weekly', usedPercent: 100, resetsAt: now / 1000 + 3600 }] }, now);
  assert.equal(book.outUntil(codex, now), now + 3600_000 + MINUTE, 'the latest full window decides');
  book.observe(codex, { windows: [{ label: '5h', usedPercent: 100 }] }, now);
  assert.equal(book.outUntil(codex, now), now + 3600_000 + MINUTE, 'a full window without a reset time changes nothing');
  book.observe(codex, undefined, now);
  assert.equal(book.outUntil(codex, now), now + 3600_000 + MINUTE);
});

test('the provider order setting accepts known providers once each, in order', () => {
  assert.deepEqual(providerOrder('codex, claude'), ['codex', 'claude']);
  assert.deepEqual(providerOrder(' Claude,,codex claude  unknown '), ['claude', 'codex']);
  assert.deepEqual(providerOrder(''), []);
});

test('with a store, every host and the next start share which logins are out, and old records are pruned', () => {
  let saved: Record<string, import('./failover.js').LimitRecord> = {}; let saves = 0;
  const store = { load: () => saved, save: (records: typeof saved) => { saved = structuredClone(records); saves++; } };
  const desktop = new LimitBook(store); const extension = new LimitBook(store);
  const now = 1_000_000_000; const work = { agent: 'claude' as const, account: 'work' };
  desktop.refused(work, now + 10 * MINUTE, now);
  assert.equal(extension.outUntil(work, now), now + 11 * MINUTE, 'the other host sees the refusal');
  assert.equal(new LimitBook(store).outUntil(work, now), now + 11 * MINUTE, 'and so does the next start');
  const before = saves;
  extension.observe(work, { windows: [{ label: '5h', usedPercent: 100, resetsAt: (now + 5 * MINUTE) / 1000 }] }, now);
  assert.equal(saves, before, 'an earlier reset than the one recorded changes nothing and writes nothing');
  extension.succeeded(work);
  assert.equal(desktop.outUntil(work, now), undefined);
  desktop.refused(work, undefined, now);
  // A day after its reset, a record is dropped on the next write.
  desktop.refused({ agent: 'codex', account: 'main' }, undefined, now + 2 * 24 * 60 * MINUTE);
  assert.deepEqual(Object.keys(saved), ['codex:main']);
});
