import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextPacket, fingerprint, ownerDecision, reduce, seenRecord } from './reduce.js';
import { emptyLedger } from './store.js';
import type { Handoff } from './handoff.js';
import type { Ledger, ProjectObservation, SessionEvidence } from './types.js';

const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
const NOW = Date.UTC(2026, 10, 20, 9, 0);
const options = { now: NOW, owners: ['Mostafa'], days: 14, host: 'laptop', id: '55555555-5555-4555-8555-555555555555', canOpenOther: true, today: '2026-11-20' };
const handoff = (fields: Partial<Handoff>): Handoff => ({ version: 2, project: 'x', outcome: 'completed', changed: 'Did the thing', checks: 'tests passed', state: 'main', open: 'none', next: 'none', evidence: 'none', ...fields });
let keys = 0;
const nextKey = () => (++keys).toString(16).padStart(32, '0');
/** A session whose handoff is also its only receipt, unless receipts are given. */
const session = (fields: Partial<SessionEvidence> = {}): SessionEvidence => ({ source: 'codex', provider: 'codex', id: 's1', path: '/s1.jsonl', modifiedAt: NOW - 3_600_000, aliases: [], fingerprint: 'a'.repeat(64),
  receipts: fields.handoff ? [{ handoff: fields.handoff, key: nextKey() }] : [], promptsAfter: 0, ...fields });
const observation = (id: string, fields: Partial<ProjectObservation> = {}): ProjectObservation => ({ id, path: `/p/${id.slice(0, 1)}`, problems: [], sessions: [],
  git: { branch: 'main', head: 'abcdef1234', dirty: [], commits: [] }, ...fields });
function ledger(count: number, change: (value: Ledger) => void = () => {}): Ledger {
  const value = emptyLedger();
  value.projects = ids.slice(0, count).map((id, index) => ({ id, path: `/p/${id.slice(0, 1)}`, name: `P${index + 1}`, addedAt: 0 }));
  change(value); return value;
}

test('owner decisions name the owner or ask them to choose; waiting on others is not theirs', () => {
  assert.equal(ownerDecision('Mostafa to evaluate usefulness', ['Mostafa']), true);
  assert.equal(ownerDecision('Choose sandbox or live payments', []), true);
  assert.equal(ownerDecision('You decide the default', []), true);
  assert.equal(ownerDecision('Waiting for review from Ali', ['Mostafa']), false);
  assert.equal(ownerDecision('none', ['Mostafa']), false);
});

test('labels: live waiting chat and owner decisions first, then waiting, changed and quiet', () => {
  const quiet = observation(ids[3]!);
  const state = ledger(4, value => { value.seen[ids[3]!] = seenRecord(quiet, NOW - 1); });
  const snapshot = reduce([
    observation(ids[0]!, { sessions: [session({ handoff: handoff({ open: 'Waiting on design review' }) })] }),
    observation(ids[1]!),
    observation(ids[2]!, { sessions: [session({ handoff: handoff({ open: 'Mostafa to pick the payment mode', next: 'Pick sandbox or live' }) })] }),
    quiet,
  ], state, options);
  const byName = Object.fromEntries(snapshot.cards.map(card => [card.name, card]));
  assert.equal(byName.P1!.label, 'waiting');
  assert.equal(byName.P2!.label, 'ready');
  assert.equal(byName.P3!.label, 'choice');
  assert.equal(byName.P3!.next!.confidence, 'reported');
  assert.equal(byName.P4!.label, 'quiet');
  assert.equal(byName.P4!.changed, false);
  assert.deepEqual(snapshot.cards.map(card => card.name), ['P3', 'P2', 'P1', 'P4']);
  assert.equal(snapshot.cards[snapshot.primary!]!.name, 'P3');
  assert.deepEqual(snapshot.also.map(index => snapshot.cards[index]!.name), ['P2']);
  assert.equal(snapshot.counts.choices, 1);
  const live = reduce([observation(ids[0]!, { live: { waiting: 1, busy: 0 } })], ledger(1), options);
  assert.equal(live.cards[0]!.label, 'choice');
  assert.equal(live.cards[0]!.open!.confidence, 'observed');
});

test('a pin leads; parking sets a project aside without hiding its decision from the count', () => {
  const state = ledger(3, value => {
    value.attention[ids[2]!] = { pinnedOn: '2026-11-20' };
    value.attention[ids[0]!] = { parked: { until: 'manual', at: NOW - 10, fingerprint: 'x' } };
  });
  const snapshot = reduce([observation(ids[0]!, { live: { waiting: 1, busy: 0 } }), observation(ids[1]!), observation(ids[2]!)], state, options);
  assert.deepEqual(snapshot.cards.map(card => card.name), ['P3', 'P2', 'P1']);
  assert.equal(snapshot.cards[2]!.parked?.until, 'manual');
  assert.equal(snapshot.counts.choices, 1);
  // Yesterday's pin is gone today.
  const later = reduce([observation(ids[2]!)], ledger(3, value => { value.attention[ids[2]!] = { pinnedOn: '2026-11-19' }; value.projects = value.projects.slice(2); }), options);
  assert.equal(later.cards[0]!.pinned, false);
});

test('"until something changes" ends by itself when the captured state changes', () => {
  const before = observation(ids[0]!);
  const state = ledger(1, value => { value.attention[ids[0]!] = { parked: { until: 'change', at: NOW - 10, fingerprint: fingerprint(before) } }; });
  assert.ok(reduce([before], state, options).cards[0]!.parked);
  const after = observation(ids[0]!, { git: { branch: 'main', head: 'fffffff999', dirty: [], commits: [] } });
  assert.equal(reduce([after], state, options).cards[0]!.parked, undefined);
});

test('deltas describe new commits, files edited again and new agent reports since the acknowledgement', () => {
  const old = observation(ids[0]!, { git: { branch: 'main', head: 'aaaaaaa111', dirty: [{ path: 'a.ts', status: ' M', content: '1' }, { path: 'b.ts', status: ' M', content: '1' }], commits: [] } });
  const state = ledger(1, value => { value.seen[ids[0]!] = seenRecord(old, NOW - 100); });
  const now = observation(ids[0]!, {
    git: { branch: 'main', head: 'bbbbbbb222', dirty: [{ path: 'a.ts', status: ' M', content: '2' }, { path: 'c.ts', status: '??', content: '1' }], commits: [],
      since: [{ hash: 'bbbbbbb', date: '2026-11-20', subject: 'Add checkout' }] },
    sessions: [session({ fingerprint: 'b'.repeat(64), handoff: handoff({ changed: 'Checkout works locally', checks: 'All tests passed' }) })],
  });
  const card = reduce([now], state, options).cards[0]!;
  assert.equal(card.changed, true);
  assert.equal(card.baseline, 'acknowledged');
  assert.deepEqual(card.delta, ['1 new commit: Add checkout', '1 file newly modified, 1 file edited again, 1 file no longer modified.', 'Codex reported: Checkout works locally']);
  // A receipt claiming green tests is a claim: it is labelled reported, never verified.
  const checks = card.recall.find(row => row.label === 'Verified' && row.confidence === 'reported');
  assert.match(checks!.text, /All tests passed/);
  assert.ok(card.recall.every(row => !(row.confidence === 'observed' && /tests/i.test(row.text))));
});

test('missing sources are unknown, never quiet; the same evidence acknowledged stays quiet', () => {
  const missing = { id: ids[0]!, path: '/gone', sessions: [], problems: ['The folder is not available on this computer.'] };
  const card = reduce([missing], ledger(1), options).cards[0]!;
  assert.equal(card.label, 'unknown');
  assert.equal(card.headline, 'The folder is not available on this computer.');
  const same = observation(ids[0]!, { sessions: [session()] });
  const seen = ledger(1, value => { value.seen[ids[0]!] = seenRecord(same, NOW - 5); });
  assert.equal(reduce([{ ...same, live: { waiting: 0, busy: 1 } }], seen, options).cards[0]!.label, 'quiet');
});

test('the context packet labels reported results, notes a moved HEAD and asks for a re-check', () => {
  const value = observation(ids[0]!, { sessions: [session({ ask: 'Build checkout', handoff: handoff({ next: 'Wire payments' }) })] });
  const text = contextPacket({ id: ids[0]!, path: '/p/1', name: 'Shop', addedAt: 0 }, value, NOW, 'ffffffff00');
  assert.match(text, /resuming work on Shop/);
  assert.match(text, /reported by Codex, not verified/);
  assert.match(text, /Next: Wire payments/);
  assert.match(text, /HEAD has since moved to fffffff/);
  assert.match(text, /check the current git status/);
});

test('a newer conversation without a receipt keeps the previous handoff, labelled with its age', () => {
  const decision = handoff({ open: 'You choose whether to push', next: 'Push after you confirm' });
  const older = session({ id: 'old', modifiedAt: NOW - 7_200_000, handoff: decision, promptsAfter: 1 });
  const newer = session({ id: 'new', path: '/new.jsonl', modifiedAt: NOW - 60_000, ask: 'Quick question', fingerprint: 'b'.repeat(64) });
  const card = reduce([observation(ids[0]!, { sessions: [older, newer] })], ledger(1), options).cards[0]!;
  assert.equal(card.label, 'choice', 'the decision is not lost to a newer chat');
  assert.equal(card.next?.text, 'Push after you confirm');
  assert.equal(card.next?.stale, '1 prompt since, 1 newer conversation since');
  assert.equal(card.timeline.length, 1);
  assert.equal(card.timeline[0]!.status, 'current');
});

test('marking actions done clears the decision and the next step, keeps history, and can be undone', () => {
  const receiptSession = session({ handoff: handoff({ open: 'You restart VS Code', next: 'Toggle Catch-up on' }) });
  const key = receiptSession.receipts[0]!.key;
  const base = observation(ids[0]!, { sessions: [receiptSession] });
  const seen = ledger(1, value => { value.seen[ids[0]!] = seenRecord(base, NOW - 5); });
  const before = reduce([base], seen, options).cards[0]!;
  assert.equal(before.label, 'choice');
  assert.equal(before.open?.key, `${key}:open`);
  const done = { ...seen, done: { [`${key}:open`]: { at: NOW - 10, project: ids[0]! }, [`${key}:next`]: { at: NOW - 10, project: ids[0]! } } };
  const snapshot = reduce([base], done, { ...options, dayStart: NOW - 3_600_000 });
  const after = snapshot.cards[0]!;
  assert.equal(after.label, 'quiet', 'a done decision no longer asks for you');
  assert.equal(after.next, undefined);
  assert.equal(after.doneCount, 2);
  assert.deepEqual(after.timeline[0]!.actions.map(action => [action.kind, !!action.doneAt]), [['decision', true], ['next', true]]);
  assert.deepEqual(snapshot.actions.map(action => action.doneAt !== undefined), [true, true], 'done today stays listed for undo');
});

test('history is newest first with superseded receipts; open actions follow your order, then attention order', () => {
  const two = session({ receipts: [{ handoff: handoff({ changed: 'Old', next: 'Old next' }), key: 'a'.repeat(32), at: NOW - 9_000 }, { handoff: handoff({ changed: 'New', next: 'New next' }), key: 'b'.repeat(32), at: NOW - 1_000 }],
    handoff: handoff({ changed: 'New', next: 'New next' }) });
  const other = session({ id: 's2', receipts: [{ handoff: handoff({ open: 'You pick a name', next: 'none' }), key: 'c'.repeat(32), at: NOW - 5_000 }], handoff: handoff({ open: 'You pick a name' }) });
  const state = ledger(2, value => { value.actionOrder = [`${'b'.repeat(32)}:next`]; });
  const snapshot = reduce([observation(ids[0]!, { sessions: [two] }), observation(ids[1]!, { sessions: [other] })], state, options);
  const first = snapshot.cards.find(card => card.id === ids[0])!;
  assert.deepEqual(first.timeline.map(item => [item.line, item.status]), [['New', 'current'], ['Old', 'superseded']]);
  assert.deepEqual(snapshot.actions.map(action => action.text), ['New next', 'You pick a name'], 'your dragged order wins over the decision-first default');
  assert.ok(snapshot.actions.every(action => !action.text.startsWith('Old')), 'superseded receipts do not create open actions');
});
