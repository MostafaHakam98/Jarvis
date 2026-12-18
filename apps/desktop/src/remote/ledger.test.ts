import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Usage } from '../../../vscode/src/agents/types.js';
import type { Autopilot, AutopilotItem } from './autopilot.js';
import { costText, itemTally, outcomeReport, recordResult, recordTurn, resultsText, retries, runTally, sum, tokens, tokensText, totalText, type ItemLedger } from './ledger.js';

const at = 1_800_000_000_000;
type Recorded = { step: string; agent: 'claude' | 'codex'; usage?: Usage; ms: number; limited?: boolean };
const ledgerOf = (turns: Recorded[]) => { const ledger: ItemLedger = { steps: {} }; turns.forEach((turn, index) => recordTurn(ledger, turn.step, { ...turn, at: at + index * 60_000 })); return ledger; };
const item = (id: string, state: AutopilotItem['state'], turns: Recorded[] | undefined, extra: Partial<AutopilotItem> = {}): AutopilotItem => ({
  id, text: `Item ${id}`, kind: 'task', state, source: 'roadmap', passes: 1, retries: 0, extended: 0, ...(turns ? { mission: `m-${id}`, ledger: ledgerOf(turns) } : {}), ...extra });

test('totals equal the sum of the recorded turns, per step, per item and for the whole Autopilot', () => {
  const a: Recorded[] = [
    { step: 'plan', agent: 'claude', usage: { inputTokens: 1200, outputTokens: 300, costUsd: 0.05 }, ms: 40_000 },
    { step: 'step-1', agent: 'claude', usage: { inputTokens: 5000, outputTokens: 900, costUsd: 0.2 }, ms: 300_000 },
    { step: 'step-1', agent: 'codex', usage: { inputTokens: 4100, outputTokens: 700 }, ms: 250_000 },
    { step: 'review', agent: 'codex', usage: { inputTokens: 2000, outputTokens: 150 }, ms: 60_000 },
  ];
  const b: Recorded[] = [{ step: 'plan', agent: 'codex', usage: { inputTokens: 800, outputTokens: 100 }, ms: 30_000 }, { step: 'step-1', agent: 'codex', usage: { inputTokens: 3000, outputTokens: 450 }, ms: 200_000 }];
  const first = item('a', 'done', a); const second = item('b', 'failed', b);
  const expect = (turns: Recorded[]) => ({ turns: turns.length, ms: turns.reduce((n, turn) => n + turn.ms, 0),
    inputTokens: turns.reduce((n, turn) => n + (turn.usage?.inputTokens ?? 0), 0), outputTokens: turns.reduce((n, turn) => n + (turn.usage?.outputTokens ?? 0), 0) });
  const pick = ({ turns, ms, inputTokens, outputTokens }: ReturnType<typeof sum>) => ({ turns, ms, inputTokens, outputTokens });
  assert.deepEqual(pick(first.ledger!.steps['step-1']!), expect(a.filter(turn => turn.step === 'step-1')), 'per mission step');
  assert.deepEqual(first.ledger!.steps['step-1']!.agents, ['claude', 'codex'], 'a provider switch mid-step keeps both providers');
  assert.deepEqual(pick(itemTally(first)!), expect(a), 'per item');
  const { tally, unrecorded } = runTally([first, second]);
  assert.deepEqual(pick(tally), expect([...a, ...b]), 'the Autopilot total');
  assert.equal(unrecorded, 0);
  assert.equal(tokens(tally), [...a, ...b].reduce((n, turn) => n + turn.usage!.inputTokens! + turn.usage!.outputTokens!, 0));
  assert.equal(tally.priced, 2); assert.ok(Math.abs(tally.costUsd! - 0.25) < 1e-9, 'cost sums only the turns that reported one');
  assert.equal(totalText([first, second]), '18.7k tokens · 6 turns · 15 min agent time');
  assert.equal(costText(itemTally(first), true), '14,350 tokens (in 12,300 / out 2,050) · 4 turns · 11 min agent time · at least $0.25 reported by the provider');
  assert.equal(retries(first.ledger), 1, 'the second step-1 turn repeated the step');
});

test('usage a provider did not report is unknown, never zero, and older records without a ledger still load', () => {
  const partial = item('p', 'done', [
    { step: 'plan', agent: 'claude', usage: { inputTokens: 900, outputTokens: 100 }, ms: 60_000 },
    { step: 'step-1', agent: 'codex', usage: { windows: [{ label: '5h', usedPercent: 20 }] }, ms: 120_000 },
    { step: 'step-1', agent: 'codex', ms: 60_000 },
  ]);
  const silent = item('s', 'done', [{ step: 'plan', agent: 'codex', ms: 60_000 }, { step: 'step-1', agent: 'codex', usage: {}, ms: 60_000 }]);
  assert.equal(partial.ledger!.steps['step-1']!.inputTokens, undefined, 'a step whose turns reported nothing stores no token count');
  assert.equal(tokensText(itemTally(partial)), '1k tokens + unknown (2 of 3 turns unreported)');
  assert.equal(tokensText(itemTally(silent)), 'tokens unknown (2 turns unreported)');
  assert.doesNotMatch(costText(itemTally(silent)), /\b0 tokens/);
  // Saved before the ledger existed: it ran (it has a mission) but has no turns, so its cost is not recorded rather than zero.
  const old = JSON.parse(JSON.stringify(item('o', 'done', undefined, { mission: 'm-old', verdict: 'verified', commit: 'c9' }))) as AutopilotItem;
  assert.equal(old.ledger, undefined);
  assert.equal(itemTally(old), undefined);
  assert.equal(costText(itemTally(old)), 'usage not recorded');
  const never = item('n', 'skipped', undefined);
  assert.equal(costText(itemTally(never)), 'no agent turns', 'an item that never ran cost nothing, and says so');
  assert.equal(totalText([partial, silent, old, never]), '1k tokens + unknown (4 of 5 turns unreported) · 5 turns · 6 min agent time + 1 item with usage not recorded');
});

test('a turn a usage limit refused is counted, but is not a retry', () => {
  const ledger = ledgerOf([{ step: 'step-1', agent: 'claude', ms: 2000, limited: true }, { step: 'step-1', agent: 'codex', usage: { inputTokens: 10, outputTokens: 5 }, ms: 90_000 }]);
  assert.equal(ledger.steps['step-1']!.turns, 2); assert.equal(ledger.steps['step-1']!.refused, 1);
  assert.equal(retries(ledger), 0);
});

test('the outcome report lists accepted, set-aside and dropped items, cost per accepted item and time waiting for you', () => {
  const accepted = item('a', 'done', [{ step: 'plan', agent: 'claude', usage: { inputTokens: 1000, outputTokens: 200 }, ms: 60_000 }, { step: 'step-1', agent: 'claude', usage: { inputTokens: 3000, outputTokens: 800 }, ms: 600_000 },
    { step: 'review', agent: 'codex', usage: { inputTokens: 1000, outputTokens: 0 }, ms: 60_000 }], { text: 'Settings | page', verdict: 'verified', commit: 'c1', endedAt: at + 30 * 60_000 });
  accepted.ledger!.review = { verdict: 'approved', agent: 'codex' };
  const unknown = item('u', 'done', [{ step: 'plan', agent: 'codex', ms: 60_000 }], { text: 'Dashboard widgets', endedAt: at + 20 * 60_000 });
  const aside = item('f', 'failed', [{ step: 'plan', agent: 'claude', usage: { inputTokens: 2000, outputTokens: 0 }, ms: 60_000 }], { text: 'Flaky export', note: 'Set aside after repeated failures.' });
  const dropped = item('d', 'skipped', undefined, { text: 'Old carousel', note: 'Dropped in the roadmap file.' });
  const gate: AutopilotItem = { ...item('g', 'done', undefined), kind: 'gate', text: 'Merge on GitLab' };
  const autopilot = { name: 'hive-fe', repository: 'hive', branch: 'FT-hive-HA', endpoint: 'The HIVE roadmap is done.', state: 'done', verdict: 'partial',
    startedAt: at, finishedAt: at + 3 * 3_600_000, items: [accepted, gate, unknown, aside, dropped] } as unknown as Autopilot;
  const report = outcomeReport(autopilot, { now: at + 4 * 3_600_000, workMs: 50 * 60_000, waitedMs: 95 * 60_000 });
  assert.match(report, /^# Autopilot hive-fe: outcome report\n/);
  assert.match(report, /- Result: endpoint partly reached/);
  assert.match(report, /- Run: 2027-01-15 08:00 UTC to 2027-01-15 11:00 UTC \(3\.0 h\)/);
  assert.match(report, /- Jarvis work: 50 min · waiting for you: 95 min/);
  assert.match(report, /- Items: 2 accepted, 1 set aside, 1 dropped; 1 gate/);
  assert.match(report, /- Total: 8,000 tokens \+ unknown \(1 of 5 turns unreported\)/);
  assert.match(report, /- Cost per accepted item: at least 4,000 tokens counting all recorded work \(set-aside and dropped items included\); at least 3,000 tokens for the accepted items alone/);
  assert.match(report, /## Accepted \(2\)\n- \*\*Settings \| page\*\*: 6,000 tokens \(in 5,000 \/ out 1,000\) · 3 turns · 12 min agent time · 31 min wall time · 0 retries · claude, codex · review approved by codex · mission verified · commit c1/);
  assert.match(report, /- \*\*Dashboard widgets\*\*: tokens unknown \(1 turn unreported\)/);
  assert.match(report, /## Set aside \(1\)\n- \*\*Flaky export\*\*: 2,000 tokens .* · Set aside after repeated failures\./);
  assert.match(report, /## Dropped \(1\)\n- \*\*Old carousel\*\*: no agent turns · Dropped in the roadmap file\./);
  assert.doesNotMatch(report, /Still open/);
  assert.doesNotMatch(report, /\u2014|\u00a7/, 'no em dashes or section signs');
});

test('each step keeps how its results were read next to its turns, and totals add them up', () => {
  const ledger = ledgerOf([{ step: 'step-1', agent: 'claude', ms: 1000 }]);
  recordResult(ledger, 'step-1', 'malformed'); recordResult(ledger, 'step-1', 'structured'); recordResult(ledger, 'step-2', 'text');
  assert.deepEqual(ledger.steps['step-1']!.results, { malformed: 1, structured: 1 });
  assert.equal(ledger.steps['step-1']!.turns, 1, 'recording a result adds no turn');
  assert.deepEqual(sum(Object.values(ledger.steps)).results, { malformed: 1, structured: 1, text: 1 });
  assert.equal(resultsText(sum(Object.values(ledger.steps))), 'step results 1 JSON, 1 text, 1 unreadable');
  assert.equal(resultsText(ledgerOf([{ step: 'plan', agent: 'codex', ms: 1 }]).steps.plan), '', 'nothing recorded, nothing shown');
});
