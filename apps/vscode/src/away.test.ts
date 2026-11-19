import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AwayMode, awaySummary, type AwayCheck, type AwayContext, type AwaySnapshot } from './away.js';
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const check = (id: string, level: AwayCheck['level'] = 'ok'): AwayCheck => ({ id, label: id, level, detail: level === 'ok' ? 'Verified' : 'Check locally' });
function fixture() {
  const context: AwayContext = { project: 'repo', owner: 'owner-a', checks: [check('telegram'), check('project')], tasks: [], routines: [] };
  const sent: { text: string; owner: string }[] = []; const power: boolean[] = []; const snapshots: AwaySnapshot[] = [];
  const timers = new Set<() => void>(); let time = 1000; let fail = false;
  let checks = [check('provider:codex'), check('power'), check('sleep')];
  const mode = new AwayMode({ host: 'Test host', context: () => context, inspect: async () => checks,
    keepAwake: enabled => { power.push(enabled); }, changed: snapshot => snapshots.push(snapshot), now: () => time,
    send: async (text, owner) => { if (fail) throw new Error('network'); sent.push({ text, owner }); },
    schedule: task => { timers.add(task); return () => timers.delete(task); } });
  return { mode, context, sent, power, snapshots, timers, checks: (value: AwayCheck[]) => { checks = value; }, fail: (value: boolean) => { fail = value; },
    tick: async () => { time += 5000; for (const task of [...timers]) { timers.delete(task); task(); } await flush(); await flush(); } };
}
test('Away blocks missing essentials, requires explicit warning review and owns one session timer/blocker', async () => {
  const f = fixture();
  try {
    f.context.checks[0] = check('telegram', 'blocked');
    await assert.rejects(f.mode.start(true), /blocked/); assert.deepEqual(f.power, []);
    f.context.checks[0] = check('telegram');
    f.checks([check('power', 'warning')]);
    await assert.rejects(f.mode.start(), /warnings/);
    const snapshot = await f.mode.start(true); assert.equal(snapshot.enabled, true);
    assert.equal(f.timers.size, 1); assert.deepEqual(f.power, [true]);
    await f.mode.start(true); assert.equal(f.timers.size, 1); assert.deepEqual(f.power, [true]);
    f.mode.stop(); assert.equal(f.timers.size, 0); assert.deepEqual(f.power, [true, false]);
    assert.equal(f.mode.snapshot().enabled, false);
  } finally { f.mode.dispose(); }
});
test('Away summaries coalesce changes, retry network failures and hold account boundaries', async () => {
  const f = fixture(); await f.mode.start();
  try {
    await f.tick(); assert.equal(f.sent.length, 1);
    await f.tick(); assert.equal(f.sent.length, 1, 'unchanged summaries are not resent');
    f.context.tasks.push({ id: 'chat', title: 'Test task', state: 'waiting', queued: 1 });
    f.fail(true); await f.tick(); assert.equal(f.sent.length, 1); assert.match(f.mode.snapshot().deliveryProblem!, /retrying/);
    f.fail(false); await f.tick(); assert.equal(f.sent.length, 2); assert.match(f.sent[1]!.text, /Needs your attention: Test task/);
    f.context.checks[0] = check('telegram', 'blocked');
    f.context.tasks[0]!.state = 'working'; await f.tick(); assert.equal(f.sent.length, 2);
    f.context.checks[0] = check('telegram'); await f.tick(); assert.equal(f.sent.length, 3);
    f.context.owner = 'owner-b'; await f.tick(); assert.equal(f.mode.enabled, false); assert.equal(f.sent.length, 3);
    assert.deepEqual(f.power, [true, false]); assert.equal(f.timers.size, 0);
  } finally { f.mode.dispose(); }
});
test('Away tracks routine approvals and bounded outcomes without collecting answer or error bodies', async () => {
  const f = fixture(); await f.mode.start();
  const turn = { paneId: 'chat', userId: 'turn', title: 'Run tests', text: 'private prompt', startedAt: 1 };
  try {
    const routine = { id: 'r1', name: 'repo-watch', agent: 'codex' as const };
    f.mode.observe({ type: 'started', turn }, routine);
    f.mode.observe({ type: 'ask', turn, id: 'ask', ask: { kind: 'permission', title: 'private command', canAlways: false } }, routine);
    assert.equal(f.mode.snapshot().tasks[0]?.state, 'waiting');
    f.mode.observe({ type: 'ask', turn, id: 'second', ask: { kind: 'permission', title: 'Other command', canAlways: false } }, routine);
    f.mode.observe({ type: 'askResolved', turn, id: 'ask', state: 'answered' }, routine);
    assert.equal(f.mode.snapshot().tasks[0]?.state, 'waiting', 'other pending routine approvals remain visible');
    f.mode.observe({ type: 'askResolved', turn, id: 'second', state: 'answered' }, routine);
    assert.equal(f.mode.snapshot().tasks[0]?.state, 'working');
    for (let i = 0; i < 16; i++) f.mode.observe({ type: 'finished', turn: { ...turn, userId: 'turn-' + i }, outcome: 'failed', replies: ['private response'], error: 'secret failure details' }, routine);
    const snapshot = f.mode.snapshot(); assert.equal(snapshot.tasks.length, 0); assert.equal(snapshot.recent.length, 12);
    const text = awaySummary(snapshot); assert.match(text, /repo-watch: failed/);
    assert.doesNotMatch(text, /private prompt|private response|secret failure|private command/);
    f.context.owner = 'new owner'; assert.equal(f.mode.snapshot().recent.length, 0);
    assert.equal(f.snapshots.at(-1)?.recent.length, 0, 'the owner-change dashboard update is cleared before publication');
    f.mode.observe({ type: 'started', turn }, { ...routine, owner: { userId: 'old', chatId: 'old' } });
    assert.equal(f.mode.snapshot().tasks.length, 0, 'late routine activity from an old pairing stays private');
    f.context.owner = JSON.stringify(['new', 'new']);
    f.mode.observe({ type: 'started', turn }, { ...routine, owner: { userId: 'new', chatId: 'new' } });
    assert.equal(f.mode.snapshot().tasks.length, 1, 'the first routine after pairing remains visible before Away starts');
  } finally { f.mode.dispose(); }
});
test('Away cancellation during inspection cannot turn on a closed host or retain another project checks', async () => {
  let release!: () => void; let inspected = 0; const power: boolean[] = [];
  const context: AwayContext = { project: 'first', owner: 'owner', checks: [check('telegram'), check('project')], tasks: [], routines: [] };
  const mode = new AwayMode({ host: 'Test', context: () => context, inspect: async () => { inspected++; if (inspected === 1) await new Promise<void>(resolve => { release = resolve; }); return [check('provider')]; },
    keepAwake: enabled => { power.push(enabled); }, send: async () => {}, changed() {} });
  const pending = mode.start(); await flush();
  await assert.rejects(mode.start(), /already running/);
  mode.reset(); context.project = 'second'; release();
  await assert.rejects(pending, /canceled/); assert.deepEqual(power, []);
  await mode.refresh(true); assert.ok(inspected >= 2); assert.equal(mode.snapshot().project, 'second');
  mode.dispose(); await assert.rejects(mode.start(), /closed/);
});
test('Away summaries retain all sections for large dashboards and never forward raw data', () => {
  const snapshot: AwaySnapshot = { host: 'host', project: 'project', enabled: true, checkedAt: 1,
    checks: Array.from({ length: 15 }, (_, i) => ({ id: '' + i, label: 'Check', detail: 'x'.repeat(500), level: 'warning' })),
    tasks: Array.from({ length: 8 }, (_, i) => ({ id: '' + i, title: 'Task '.repeat(50), state: i % 2 ? 'working' : 'waiting', queued: 2 })),
    routines: Array.from({ length: 20 }, (_, i) => ({ name: 'r' + i, repository: 'repo'.repeat(20), enabled: true, agent: 'codex', nextAt: 1, status: 'running', reportPending: false })),
    recent: Array.from({ length: 12 }, () => ({ title: 'Done '.repeat(20), outcome: 'done', at: 1 })) };
  const text = awaySummary(snapshot); assert.ok(text.length <= 3400);
  for (const section of ['Attention:', 'Running / queued:', 'Needs your attention:', 'Routines:', 'Finished this Away session:']) assert.ok(text.includes(section), section);
});

test('Away releases its inhibitor if readiness changes during the start transition', async () => {
  let count = 0; const power: boolean[] = [];
  const mode = new AwayMode({ host: 'Test', context: () => ({ project: 'project', owner: 'owner', checks: [check('telegram')], tasks: [], routines: [] }),
    inspect: async () => [check('provider', ++count > 1 ? 'blocked' : 'ok')], keepAwake: on => { power.push(on); },
    send: async () => {}, changed() {} });
  await assert.rejects(mode.start(), /Readiness changed/);
  assert.equal(mode.enabled, false); assert.deepEqual(power, [true, false]); mode.dispose();
});
