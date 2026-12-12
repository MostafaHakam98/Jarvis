import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonFile } from '../store.js';
import type { DesktopState } from '../platform.js';
import { duration, interval, NO_CHANGES, Routines, type Routine } from './routines.js';
import { DeliveryError, Outbox, type Owner } from './outbox.js';
import { parseSchedule } from './schedule.js';
import type { Pairing } from './bridge.js';
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const HOUR = 3_600_000;
async function fixture(context: { after(action: () => Promise<void>): void }, start = 1_000_000) {
  const directory = await mkdtemp(join(tmpdir(), 'jarvis-routines-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'state.json');
  const state = new JsonFile<DesktopState>(path, { global: {}, folders: {} });
  let now = start; let available = true; let blocked = false;
  let pairing: Pairing | undefined = { userId: '42', chatId: '42', pairedAt: 0 };
  const runs: string[] = []; const prompts: string[] = []; const reports: { destination: string; text: string; owner: Owner }[] = [];
  let script: (task: Routine, signal: AbortSignal) => Promise<string> = async () => 'Repository checked.';
  let sending: 'ok' | 'offline' | 'refused' | 'lost' = 'ok';
  const send = async (delivery: { destination: string; owner: Owner; subject: string; text: string }) => {
    if (!pairing || pairing.userId !== delivery.owner.userId) throw new DeliveryError('Pairing changed.', 'blocked');
    if (sending === 'offline') throw new DeliveryError('Telegram is not connected.', 'blocked');
    if (sending === 'refused') throw new DeliveryError('Refused.', 'failed');
    if (sending === 'lost') throw new DeliveryError('Connection dropped.', 'uncertain');
    reports.push(delivery); return 'receipt-1';
  };
  const outbox = new Outbox({ state, now: () => now, send });
  const host = { state, outbox, now: () => now, pairing: () => pairing, available: () => available, blocked: () => blocked,
    run: async (task: Routine, signal: AbortSignal) => { runs.push(task.name); prompts.push(task.prompt); return script(task, signal); } };
  const engine = new Routines(host); context.after(async () => engine.stop());
  const create = (name = 'hourly', extra: Partial<Routine> = {}) => engine.create({ name, repository: 'repo', repositoryPath: '/repo', prompt: 'Check recent commits without changing files.', schedule: { kind: 'interval', everyMs: HOUR }, agent: 'codex', mode: 'ask', ...extra });
  return { engine, host, state, runs, prompts, reports, path, create, outbox,
    advance(ms: number) { now += ms; }, get now() { return now; }, available(value: boolean) { available = value; }, sending(value: typeof sending) { sending = value; },
    blocked(value: boolean) { blocked = value; }, pairing(value: Pairing | undefined) { pairing = value; }, script(value: typeof script) { script = value; } };
}

test('saved Gemini routines remain listed and execute with Antigravity', async context => {
  const f = await fixture(context); const task = await f.create();
  Object.assign(task, { agent: 'gemini' });
  assert.equal(f.engine.find('hourly').agent, 'antigravity');
  f.script(async routine => { assert.equal(routine.agent, 'antigravity'); return 'Checked.'; });
  await f.engine.tick(); assert.deepEqual(f.runs, ['hourly']);
});

test('routines persist schedules, run hourly, and skip accumulated intervals after sleep', async context => {
  const f = await fixture(context); const task = await f.create();
  await f.engine.tick(); assert.deepEqual(f.runs, ['hourly']); assert.match(f.reports[0]!.text, /Repository checked/);
  await f.engine.tick(); assert.equal(f.runs.length, 1);
  f.advance(8 * HOUR); await f.engine.tick(); await f.engine.tick();
  assert.equal(f.runs.length, 2, 'one check after waking, never eight missed checks');
  const latest = f.engine.find('hourly').runs![0]!;
  assert.equal(latest.trigger, 'catch-up'); assert.equal(latest.missed, 8); assert.match(latest.reason!, /asleep/);
  assert.match(f.reports[1]!.text, /Catch-up run: 8 scheduled run\(s\) missed/);
  const saved = new JsonFile<DesktopState>(f.path, { global: {}, folders: {} });
  const restored = new Routines({ ...f.host, state: saved, outbox: new Outbox({ state: saved, send: async () => undefined }) });
  assert.notEqual(restored.find('hourly').nextAt, task.nextAt - 1);
  assert.equal(restored.find('hourly').runs!.length, 2, 'run history survives restart');
  restored.stop();
  assert.equal(interval('1h'), HOUR); assert.equal(interval('30m'), 1_800_000);
  assert.equal(interval('0m'), undefined); assert.equal(interval('31d'), undefined); assert.equal(duration(HOUR), '1h');
});

test('calendar jobs wait for their local slot and skip-policy jobs record misses without running', async context => {
  const f = await fixture(context, Date.parse('2026-11-19T05:00:00Z'));
  await f.create('morning', { schedule: parseSchedule('daily 08:00', 'Africa/Cairo', f.now) });
  await f.engine.tick(); assert.equal(f.runs.length, 0, 'calendar jobs do not run at creation');
  assert.equal(new Date(f.engine.find('morning').nextAt).toISOString(), '2026-11-19T06:00:00.000Z');
  f.advance(HOUR); await f.engine.tick(); assert.deepEqual(f.runs, ['morning']);
  assert.equal(new Date(f.engine.find('morning').nextAt).toISOString(), '2026-11-20T06:00:00.000Z');
  await f.engine.configure('morning', { catchUp: 'skip' });
  f.advance(3 * 24 * HOUR); await f.engine.tick();
  assert.equal(f.runs.length, 1, 'skip policy never runs late');
  const missed = f.engine.find('morning').runs![0]!;
  assert.equal(missed.status, 'missed'); assert.equal(missed.missed, 3);
  assert.equal(new Date(f.engine.find('morning').nextAt).toISOString(), '2026-11-23T06:00:00.000Z');
  const agenda = f.engine.agenda(48);
  assert.ok(agenda.length >= 2 && agenda.every(item => item.task.name === 'morning'));
});

test('one-time jobs run once and then disable themselves', async context => {
  const f = await fixture(context, Date.parse('2026-11-19T05:00:00Z'));
  await f.create('reminder', { schedule: parseSchedule('once 2026-11-19 07:00', 'UTC', f.now) });
  f.advance(2 * HOUR); await f.engine.tick(); f.advance(24 * HOUR); await f.engine.tick();
  assert.deepEqual(f.runs, ['reminder']); assert.equal(f.engine.find('reminder').enabled, false);
  await assert.rejects(f.engine.change('reminder', 'resume'), /passed/);
});

test('change-aware jobs pass the previous report and stay quiet when nothing changed', async context => {
  const f = await fixture(context); await f.create('watch', { notify: 'changes' });
  f.script(async () => 'CI is green; 2 new commits.');
  await f.engine.tick(); assert.equal(f.reports.length, 1); assert.match(f.prompts[0]!, /first report/);
  f.script(async () => NO_CHANGES); f.advance(HOUR); await f.engine.tick();
  assert.equal(f.reports.length, 1, 'no message when the agent says nothing changed');
  assert.match(f.prompts[1]!, /Previous report:\nCI is green; 2 new commits\./);
  assert.equal(f.engine.find('watch').runs![0]!.status, 'unchanged');
  f.script(async () => 'ci is green;   2 new commits.'); f.advance(HOUR); await f.engine.tick();
  assert.equal(f.reports.length, 1, 'an identical result (ignoring case/spacing) is suppressed deterministically');
  f.script(async () => { throw new Error('Provider limit reached.'); }); f.advance(HOUR); await f.engine.tick();
  assert.equal(f.reports.length, 2); assert.match(f.reports[1]!.text, /failed.*Provider limit/s, 'failures are always reported');
});

test('failure-only jobs report only failures', async context => {
  const f = await fixture(context); await f.create('guard', { notify: 'failures' });
  await f.engine.tick(); assert.equal(f.reports.length, 0);
  f.script(async () => { throw new Error('Tests failed.'); }); f.advance(HOUR); await f.engine.tick();
  assert.equal(f.reports.length, 1);
});

test('pause, run once, resume, configure and remove work without overlapping executions', async context => {
  const f = await fixture(context); await f.create();
  await f.engine.change('hourly', 'pause'); await f.engine.tick(); assert.equal(f.runs.length, 0);
  await f.engine.change('hourly', 'run'); await f.engine.tick(); assert.equal(f.runs.length, 1); assert.equal(f.engine.find('hourly').enabled, false);
  assert.equal(f.engine.find('hourly').runs![0]!.trigger, 'manual');
  await f.engine.configure('hourly', { agent: 'antigravity', mode: 'plan' });
  await f.engine.change('hourly', 'resume'); await f.engine.tick(); assert.equal(f.runs.length, 1);
  f.advance(HOUR);
  let release!: () => void;
  f.script(async () => { await new Promise<void>(resolve => { release = resolve; }); return 'done'; });
  const work = f.engine.tick(); await tick();
  await f.engine.tick(); assert.equal(f.runs.length, 2);
  await assert.rejects(f.engine.change('hourly', 'run'), /already running/);
  await assert.rejects(f.engine.configure('hourly', { agent: 'claude' }), /Stop the routine/);
  release(); await work;
  await f.engine.change('hourly', 'remove'); assert.equal(f.engine.list().length, 0);
});

test('a running mission step holds the slot and the delay is explained', async context => {
  const f = await fixture(context); await f.create();
  f.blocked(true); f.advance(10 * 60_000); await f.engine.tick(); assert.equal(f.runs.length, 0);
  f.blocked(false); await f.engine.tick(); assert.equal(f.runs.length, 1);
  assert.match(f.engine.find('hourly').runs![0]!.reason!, /mission step/);
});

test('undelivered results survive restart, legacy reports migrate, and deliveries retry independently', async context => {
  const f = await fixture(context); await f.create(); f.sending('offline');
  await f.engine.tick(); assert.equal(f.runs.length, 1); assert.equal(f.reports.length, 0);
  assert.equal(f.outbox.list()[0]!.state, 'queued'); assert.equal(f.outbox.list()[0]!.attempts, 0, 'offline waits without spending attempts');
  // A pre-0.12 routine with an interval and an undelivered report.
  (f.state.data.global.remoteRoutines as Routine[]).push({ ...f.engine.find('hourly'), id: 'legacy', name: 'legacy', schedule: undefined as never, intervalMs: 7_200_000, pendingReport: 'Old report' });
  await f.state.save();
  const saved = new JsonFile<DesktopState>(f.path, { global: {}, folders: {} }); f.sending('ok');
  const delivered: string[] = [];
  const outbox = new Outbox({ state: saved, now: () => f.now + 120_000, send: async delivery => { delivered.push(delivery.text); return undefined; } });
  const restored = new Routines({ ...f.host, state: saved, outbox });
  assert.deepEqual(restored.find('legacy').schedule, { kind: 'interval', everyMs: 7_200_000 });
  assert.equal(restored.find('legacy').pendingReport, undefined);
  await outbox.flush(); assert.equal(delivered.length, 1, 'two due reports for one destination become a digest');
  assert.match(delivered[0]!, /Jarvis digest: 2 reports/); assert.match(delivered[0]!, /Old report/); assert.match(delivered[0]!, /Repository checked/);
  assert.ok(outbox.list().every(item => item.state === 'sent' && item.text === undefined), 'delivered text is not retained');
  restored.stop();
});

test('offline, unpaired or different accounts cannot run or receive another owner\'s routine', async context => {
  const f = await fixture(context); await f.create();
  f.available(false); await f.engine.tick(); assert.equal(f.runs.length, 0);
  f.available(true); f.pairing({ userId: '7', chatId: '7', pairedAt: 1 });
  await f.engine.tick(); assert.equal(f.engine.list().length, 0); assert.equal(f.runs.length, 0);
  assert.throws(() => f.engine.find('hourly'), /No such routine/);
  f.pairing({ userId: '42', chatId: '42', pairedAt: 0 }); await f.engine.pauseAll();
  await f.engine.tick(); assert.equal(f.runs.length, 0);
});

test('stopping a running routine cancels it and prevents its next scheduled run', async context => {
  const f = await fixture(context); await f.create();
  f.script(async (_task, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const work = f.engine.tick(); await tick(); await f.engine.change('hourly', 'stop'); await work;
  assert.equal(f.engine.find('hourly').status, 'stopped'); assert.equal(f.engine.find('hourly').enabled, false);
  f.advance(HOUR); await f.engine.tick(); assert.equal(f.runs.length, 1);
});

test('a run interrupted by a restart is recorded, reported and never rerun automatically', async context => {
  const f = await fixture(context); await f.create();
  f.script(() => new Promise(() => {})); void f.engine.tick(); await tick();
  assert.equal(f.engine.find('hourly').status, 'running');
  const saved = new JsonFile<DesktopState>(f.path, { global: {}, folders: {} });
  const outbox = new Outbox({ state: saved, now: () => f.now, send: async () => undefined });
  const restored = new Routines({ ...f.host, state: saved, outbox });
  const task = restored.find('hourly');
  assert.equal(task.status, 'interrupted'); assert.equal(task.runs![0]!.status, 'interrupted');
  assert.ok(task.nextAt > f.now, 'the next run waits for the next slot');
  assert.match(outbox.list()[0]!.text!, /interrupted.*not rerun/s);
  restored.stop();
});

test('routine edits validate schedules and persist the exact new task without enabling paused work', async context => {
  const f = await fixture(context); await f.create(); await f.engine.change('hourly', 'pause');
  await f.engine.configure('hourly', { schedule: { kind: 'interval', everyMs: 7_200_000 }, prompt: 'Inspect the README. Make no changes.' });
  const saved = f.engine.find('hourly');
  assert.deepEqual(saved.schedule, { kind: 'interval', everyMs: 7_200_000 }); assert.equal(saved.prompt, 'Inspect the README. Make no changes.'); assert.equal(saved.enabled, false);
  await assert.rejects(f.engine.configure('hourly', { schedule: { kind: 'interval', everyMs: 0 } }), /schedule/);
  await assert.rejects(f.engine.configure('hourly', { prompt: '' }), /nonempty/);
  await assert.rejects(f.engine.configure('hourly', { timeoutMinutes: 999 }), /time limit/);
});

test('changing the paired account never delivers another owner\'s saved report', async context => {
  const f = await fixture(context); await f.create('first'); await f.create('second');
  f.sending('offline'); await f.engine.tick(); f.advance(1); await f.engine.tick();
  f.sending('ok'); f.pairing({ userId: '7', chatId: '7', pairedAt: 1 });
  await f.outbox.flush();
  assert.equal(f.reports.length, 0, 'reports stay saved for their owner');
  assert.ok(f.outbox.list().every(item => item.state === 'queued'));
});

test('definite refusals back off then fail; uncertain results are retried as possible duplicates', async context => {
  const f = await fixture(context); await f.create();
  f.sending('lost'); await f.engine.tick();
  const [item] = f.outbox.list();
  assert.equal(item!.state, 'queued'); assert.equal(item!.possibleDuplicate, true); assert.equal(item!.attempts, 1);
  f.sending('ok'); f.advance(61_000); await f.outbox.flush();
  assert.match(f.reports[0]!.text, /^Possible duplicate/);
  await f.create('second'); f.sending('refused'); f.advance(HOUR);
  await f.engine.change('second', 'run');
  for (let index = 0; index < 8; index++) { await f.engine.tick(); f.advance(7 * HOUR); }
  const failed = f.outbox.list().find(entry => entry.source === 'second')!;
  assert.equal(failed.state, 'failed'); assert.equal(failed.attempts, 6);
  f.sending('ok'); await f.outbox.retry(failed.id, { userId: '42', chatId: '42' }); await f.outbox.flush();
  assert.equal(f.outbox.list().find(entry => entry.id === failed.id)!.state, 'sent');
  assert.equal(f.outbox.list().find(entry => entry.id === failed.id)!.receipt, 'receipt-1');
});

test('an idle outbox flush does not rewrite the state file', async context => {
  const f = await fixture(context); let saves = 0;
  const save = f.state.save.bind(f.state); f.state.save = () => { saves++; return save(); };
  await f.outbox.flush(); await f.outbox.flush();
  assert.equal(saves, 0);
});

test('a destination blocked for a week fails visibly, and a rejected destination fails at once', async context => {
  const f = await fixture(context);
  let kind: 'blocked' | 'rejected' = 'blocked';
  const outbox = new Outbox({ state: f.state, now: () => f.now, send: async () => { throw new DeliveryError('unavailable', kind); } });
  const [blocked] = outbox.enqueue({ source: 'job', owner: { userId: '42', chatId: '42' }, destinations: ['email:me@example.com'], subject: 's', text: 't' });
  await outbox.flush(); assert.equal(outbox.list()[0]!.state, 'queued');
  f.advance(8 * 24 * HOUR); await outbox.flush();
  assert.equal(outbox.list().find(item => item.id === blocked!.id)!.state, 'failed');
  kind = 'rejected';
  const [rejected] = outbox.enqueue({ source: 'job', owner: { userId: '42', chatId: '42' }, destinations: ['email:old@example.com'], subject: 's', text: 't' });
  await outbox.flush();
  assert.equal(outbox.list().find(item => item.id === rejected!.id)!.state, 'failed');
  assert.equal(outbox.list().find(item => item.id === rejected!.id)!.attempts, 0);
});
