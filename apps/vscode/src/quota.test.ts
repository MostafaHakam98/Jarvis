import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countdown, headroom, nextRelief, quotaTotals, tightest } from './quota.js';
import type { UsageAccount, UsageBoard, UsageBoardAgent } from './usage-board.js';
import type { AgentId } from './agents/types.js';

const now = Date.UTC(2026, 11, 17, 12);
const account = (id: string, used: number[], extra: Partial<UsageAccount> = {}): UsageAccount => ({ id, label: id, main: id === 'main', active: id === 'main', signedIn: true,
  windows: used.map((usedPercent, index) => ({ label: index ? '7d' : '5h', usedPercent, resetsAt: now / 1000 + 3600 * (index + 1) })), ...extra });
const agent = (id: AgentId, accounts: UsageAccount[], ready = true): UsageBoardAgent => ({ agent: id, ready, multiple: accounts.length > 1, accounts });
const board = (agents: UsageBoardAgent[]): UsageBoard => ({ at: now, loading: false, agents });

test('tightest picks the fullest window', () => {
  assert.equal(tightest([]), undefined);
  assert.equal(tightest(account('main', [20, 70, 40]).windows)!.usedPercent, 70);
});

test('headroom picks the usable login whose fullest window is lowest, and needs two to compare', () => {
  const two = board([agent('claude', [account('main', [30, 60])]), agent('codex', [account('main', [10, 40])])]);
  assert.deepEqual(headroom(two), { key: 'codex:main', agent: 'codex', account: 'main', label: 'Codex', worst: 40 });
  assert.equal(headroom(board([agent('claude', [account('main', [10])])])), undefined);
  const outOrBroken = board([agent('claude', [account('main', [5], { outUntil: now + 1000 })]), agent('codex', [account('main', [50])]),
    agent('antigravity', [account('main', [1], { problem: 'Needs a sign-in.' })])]);
  assert.equal(headroom(outOrBroken), undefined, 'out-of-quota and unreadable logins are not candidates');
  const named = board([agent('claude', [account('main', [90]), account('work', [5])]), agent('codex', [account('main', [50])])]);
  assert.equal(headroom(named)!.label, 'Claude (work)');
});

test('quota totals separate usable, out-of-quota and unread logins, skipping signed-out spares', () => {
  const totals = quotaTotals(board([
    agent('claude', [account('main', [20]), account('spare', [], { signedIn: false, active: false }), account('full', [100])]),
    agent('codex', [account('main', [10], { outUntil: now + 60_000 })]),
    agent('antigravity', [account('main', [])], false),
  ]), now);
  assert.deepEqual(totals, { logins: 4, usable: 1, out: 2, unread: 1 });
});

test('next relief is the soonest time a full login frees up again', () => {
  const relief = nextRelief(board([
    agent('claude', [account('main', [100, 100])]),
    agent('codex', [account('main', [40], { outUntil: now + 30 * 60_000 })]),
  ]), now);
  assert.deepEqual(relief, { at: now + 30 * 60_000, agent: 'codex', label: 'Codex' });
  assert.equal(nextRelief(board([agent('claude', [account('main', [40])])]), now), undefined);
});

test('countdown reads naturally', () => {
  assert.equal(countdown(now + 20_000, now), 'now');
  assert.equal(countdown(now + 42 * 60_000, now), 'in 42 min');
  assert.equal(countdown(now + 185 * 60_000, now), 'in 3 h 5 min');
  assert.equal(countdown(now + 120 * 60_000, now), 'in 2 h');
  assert.equal(countdown(now + 3 * 86_400_000, now), 'in 3 days');
});
