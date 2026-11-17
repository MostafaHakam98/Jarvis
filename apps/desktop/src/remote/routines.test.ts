import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonFile } from '../store.js';
import type { DesktopState } from '../platform.js';
import { duration, interval, Routines, type Routine } from './routines.js';
import type { Pairing } from './bridge.js';
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function fixture(context: { after(action: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), 'jarvis-routines-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'state.json');
  const state = new JsonFile<DesktopState>(path, { global: {}, folders: {} });
  let now = 1_000_000; let available = true;
  let pairing: Pairing | undefined = { userId: '42', chatId: '42', pairedAt: 0 };
  const runs: string[] = []; const reports: string[] = [];
  let script: (task: Routine, signal: AbortSignal) => Promise<string> = async () => 'Repository checked.';
  let sending = true;
  const host = { state, now: () => now, pairing: () => pairing, available: () => available,
    run: async (task: Routine, signal: AbortSignal) => { runs.push(task.name); return script(task, signal); },
    report: async (text: string) => { if (!sending) throw new Error('offline'); reports.push(text); } };
  const engine = new Routines(host); context.after(async () => engine.stop());
  const create = (name = 'hourly') => engine.create({ name, repository: 'repo', repositoryPath: '/repo', prompt: 'Check recent commits without changing files.', intervalMs: 3_600_000, agent: 'codex', mode: 'ask' });
  return { engine, host, state, runs, reports, path, create,
    advance(ms: number) { now += ms; }, available(value: boolean) { available = value; }, sending(value: boolean) { sending = value; },
    pairing(value: Pairing | undefined) { pairing = value; }, script(value: typeof script) { script = value; } };
}

test('routines persist schedules, run hourly, and skip accumulated intervals after sleep', async context => {
  const f = await fixture(context); const task = await f.create();
  await f.engine.tick(); assert.deepEqual(f.runs, ['hourly']); assert.match(f.reports[0]!, /Repository checked/);
  await f.engine.tick(); assert.equal(f.runs.length, 1);
  f.advance(8 * 3_600_000); await f.engine.tick(); await f.engine.tick();
  assert.equal(f.runs.length, 2, 'one check after waking, never eight missed checks');
  const saved = new JsonFile<DesktopState>(f.path, { global: {}, folders: {} });
  const restored = new Routines({ ...f.host, state: saved });
  assert.equal(restored.find('hourly').nextAt, task.nextAt);
  restored.stop();
  assert.equal(interval('1h'), 3_600_000); assert.equal(interval('30m'), 1_800_000);
  assert.equal(interval('0m'), undefined); assert.equal(interval('31d'), undefined); assert.equal(duration(3_600_000), '1h');
});

test('pause, run once, resume, configure and remove work without overlapping executions', async context => {
  const f = await fixture(context); await f.create();
  await f.engine.change('hourly', 'pause'); await f.engine.tick(); assert.equal(f.runs.length, 0);
  await f.engine.change('hourly', 'run'); await f.engine.tick(); assert.equal(f.runs.length, 1); assert.equal(f.engine.find('hourly').enabled, false);
  await f.engine.configure('hourly', { agent: 'gemini', mode: 'plan' });
  await f.engine.change('hourly', 'resume'); await f.engine.tick(); assert.equal(f.runs.length, 1);
  f.advance(3_600_000);
  let release!: () => void;
  f.script(async () => { await new Promise<void>(resolve => { release = resolve; }); return 'done'; });
  const work = f.engine.tick(); await tick();
  await f.engine.tick(); assert.equal(f.runs.length, 2);
  await assert.rejects(f.engine.change('hourly', 'run'), /already running/);
  await assert.rejects(f.engine.configure('hourly', { agent: 'claude' }), /Stop the routine/);
  release(); await work;
  await f.engine.change('hourly', 'remove'); assert.equal(f.engine.list().length, 0);
});

test('undelivered results survive restart and are delivered before running more work', async context => {
  const f = await fixture(context); await f.create(); f.sending(false);
  await f.engine.tick(); assert.ok(f.engine.find('hourly').pendingReport); assert.equal(f.runs.length, 1);
  const saved = new JsonFile<DesktopState>(f.path, { global: {}, folders: {} }); f.sending(true);
  const restored = new Routines({ ...f.host, state: saved });
  await restored.tick(); assert.equal(f.reports.length, 1); assert.equal(f.runs.length, 1);
  assert.equal(restored.find('hourly').pendingReport, undefined); restored.stop();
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
  f.advance(3_600_000); await f.engine.tick(); assert.equal(f.runs.length, 1);
});

test('routine edits validate intervals and persist the exact new task without enabling paused work', async context => {
  const f = await fixture(context); await f.create(); await f.engine.change('hourly', 'pause');
  await f.engine.configure('hourly', { intervalMs: 7_200_000, prompt: 'Inspect the README. Make no changes.' });
  const saved = f.engine.find('hourly');
  assert.equal(saved.intervalMs, 7_200_000); assert.equal(saved.prompt, 'Inspect the README. Make no changes.'); assert.equal(saved.enabled, false);
  await assert.rejects(f.engine.configure('hourly', { intervalMs: 0 }), /interval/);
  await assert.rejects(f.engine.configure('hourly', { prompt: '' }), /nonempty/);
});

test('changing the paired account while draining reports never delivers another saved report', async context => {
  const f = await fixture(context); const first = await f.create('first'); const second = await f.create('second');
  first.pendingReport = 'First private report'; second.pendingReport = 'Second private report';
  const sent: string[] = [];
  const engine = new Routines({ ...f.host, report: async text => { sent.push(text); f.pairing({ userId: '7', chatId: '7', pairedAt: 1 }); } });
  await engine.tick();
  assert.deepEqual(sent, ['First private report']);
  assert.equal(second.pendingReport, 'Second private report'); engine.stop();
});
