import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chat, type ChatMemory } from './chat.js';
import type { Agent, AgentId, TurnInput } from './agents/types.js';
import { MAX_RECOVERY_BYTES, RecoveryStore, type WorkJournal, type WorkRecovery } from './recovery.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const initial = (): WorkRecovery => ({ archiveId: '12345678-1234-4234-8234-123456789012', agent: 'codex',
  conversation: { id: 'session', title: 'Recovery fixture' }, queue: [] });
const request = (id: string, text = 'Check the files') => ({ id, text, attachments: [], voice: false, mode: 'ask' as const, options: {} });
const memory: ChatMemory = { conversation: () => undefined, remember() {} };

test('legacy Gemini work stays recoverable without carrying its session ID into Antigravity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recovery-migration-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = new RecoveryStore(root, '/repo', 'main'); store.load();
  store.save({ ...initial(), queue: [request('e1')] }); store.dispose();
  const raw = JSON.parse(await readFile(store.path, 'utf8')); raw.agent = 'gemini';
  await writeFile(store.path, JSON.stringify(raw));
  const migrated = new RecoveryStore(root, '/repo', 'main').load()!;
  assert.equal(migrated.agent, 'antigravity'); assert.equal(migrated.conversation, undefined);
  assert.equal(migrated.queue[0]!.text, 'Check the files');
  const f = harness({ load: () => migrated, save() {} }); f.complete();
  f.chat.restore({ ...f.chat.snapshot, id: migrated.archiveId, agent: 'antigravity', entries: [
    { kind: 'user', id: 'e2', text: 'Keep our earlier context', attachments: [] },
    { kind: 'assistant', id: 'e3', text: 'The earlier result' },
  ] });
  f.chat.restoreWork(migrated); await f.chat.resumeQueue();
  assert.equal(f.calls[0]!.conversationId, undefined);
  assert.match(f.calls[0]!.text, /Keep our earlier context/); assert.match(f.calls[0]!.text, /The earlier result/);
  f.chat.dispose();
  raw.agent = 'antigravity';
  await writeFile(store.path, JSON.stringify(raw));
  assert.equal(new RecoveryStore(root, '/repo', 'main').load()!.conversation?.id, 'session');
});

function harness(store: WorkJournal, ceiling?: () => 'ask' | 'auto', options: { background?: boolean } = {}) {
  const calls: TurnInput[] = [];
  let wait = true;
  let finish = () => {};
  const agent = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, dispose() {},
    async run(input, hooks, signal) {
      calls.push(input); hooks.emit({ type: 'session', id: 'session' });
      // The reply is complete; background work it started keeps the turn open.
      if (options.background) { hooks.emit({ type: 'textDone', id: 'reply', text: 'Done; tests run in the background.' }); hooks.emit({ type: 'background', tasks: [{ id: 'b1', label: 'npm test' }] }); }
      if (wait) await new Promise<void>(resolve => { finish = resolve; signal.addEventListener('abort', () => resolve(), { once: true }); });
      else hooks.emit({ type: 'done' });
    },
  });
  const chat = new Chat({ claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') }, '/repo', memory, () => {}, 'claude', 'ask', undefined, '', undefined, undefined, store, ceiling);
  return { chat, calls, complete: () => { wait = false; }, finish: () => finish() };
}

test('restart recovers active and queued work with attachments/options, paused, and requires explicit interrupted retry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recovery-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = new RecoveryStore(root, '/repo', 'main'); store.load();
  const f = harness(store);
  const running = f.chat.send('First request', false, { model: 'model-one', effort: 'high', subagents: 'off' });
  await tick();
  const image = { mimeType: 'image/png' as const, base64: Buffer.from([137,80,78,71,13,10,26,10]).toString('base64') };
  await f.chat.send('Phone follow-up', true, { model: 'model-two', provider: 'gateway', skills: [{ id: 's', name: 'skill', description: 'test' }] }, {
    via: 'telegram', modeCeiling: 'ask', attachments: [{ id: 'photo', label: 'photo.png', content: 'Reference image', image }, { id: 'notes', label: 'notes.md', content: 'Saved text reference' }],
  });
  const persisted = store.load()!;
  assert.throws(() => new RecoveryStore(root, '/repo', 'main').load(), /live execution owner/, 'a new window cannot recover work while its original owner runs');
  assert.equal(persisted.active?.text, 'First request'); assert.equal(persisted.queue.length, 1);
  assert.equal(persisted.conversation?.id, 'session');
  assert.equal(JSON.stringify(f.chat.snapshot).includes(image.base64), false, 'portable history excludes queued image payloads');
  f.chat.dispose(); await running; await tick();
  assert.equal(store.load()!.active?.text, 'First request', 'late shutdown callbacks do not erase interrupted work');

  const reopenedStore = new RecoveryStore(root, '/repo', 'main');
  const reopened = harness(reopenedStore); reopened.complete(); reopened.chat.restoreWork(reopenedStore.load()!);
  assert.equal(reopened.calls.length, 0); assert.equal(reopened.chat.state.queuePaused, true);
  const [first, second] = reopened.chat.state.queue!;
  assert.equal(first?.interrupted, true); assert.equal(second?.interrupted, undefined);
  await assert.rejects(reopened.chat.resumeQueue(), /Review interrupted/);
  await assert.rejects(reopened.chat.forceQueued(first!.id), /Review this interrupted/);
  reopened.chat.editQueued(second!.id);
  assert.deepEqual(reopened.chat.state.queue![1]!.files!.map(file => file.label), ['photo.png', 'notes.md']);
  await reopened.chat.cancelQueued(second!.id);
  reopened.chat.allowRetry(first!.id, first!.reviewKey!);
  assert.equal(reopened.calls.length, 0, 'allowing retry is separate from execution');
  await reopened.chat.resumeQueue();
  assert.equal(reopened.calls.length, 2);
  assert.match(reopened.calls[0]!.text, /Continue the in-progress task/);
  assert.equal(reopened.calls[0]!.model, 'model-one'); assert.equal(reopened.calls[0]!.effort, 'high');
  assert.equal(reopened.calls[0]!.conversationId, 'session');
  assert.equal(reopened.calls[1]!.provider, 'gateway'); assert.equal(reopened.calls[1]!.voice, true);
  assert.equal(reopened.calls[1]!.mode, 'ask'); assert.deepEqual(reopened.calls[1]!.images, [image]);
  assert.match(reopened.calls[1]!.text, /Saved text reference/);
  assert.equal(reopenedStore.load()!.active, undefined); assert.deepEqual(reopenedStore.load()!.queue, []);
  reopened.chat.dispose();
  const after = harness(new RecoveryStore(root, '/repo', 'main')); after.chat.restoreWork(new RecoveryStore(root, '/repo', 'main').load()!);
  assert.equal(after.chat.state.queue!.length, 0, 'completed work never comes back'); after.chat.dispose();
});

test('a request answered before a crash is not queued again, even while its background work kept the turn open', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recovery-answered-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = new RecoveryStore(root, '/repo', 'main'); store.load();
  const f = harness(store, undefined, { background: true });
  const running = f.chat.send('Reinstall the bridge', false, {});
  await tick();
  await f.chat.send('Then report back', false, {});
  assert.equal(store.load()!.active?.answered, true, 'the journal records that the reply was complete');
  f.chat.dispose(); await running; await tick();

  const reopenedStore = new RecoveryStore(root, '/repo', 'main');
  const reopened = harness(reopenedStore); reopened.complete(); reopened.chat.restoreWork(reopenedStore.load()!);
  assert.deepEqual(reopened.chat.state.queue!.map(item => [item.text, item.interrupted]), [['Then report back', undefined]], 'only the unsent follow-up comes back');
  assert.equal(reopened.chat.state.queuePaused, true, 'recovered work still waits for Resume');
  const notices = reopened.chat.transcript.filter(entry => entry.kind === 'notice').map(entry => entry.kind === 'notice' ? entry.text : '');
  assert.ok(notices.some(text => /answered before Jarvis closed.*Reinstall the bridge/.test(text)));
  assert.ok(!notices.some(text => /Interrupted requests may already have performed actions/.test(text)), 'no retry warning when nothing was interrupted');
  assert.equal(reopenedStore.load()!.active, undefined, 'the answered request leaves the journal');
  await reopened.chat.resumeQueue();
  assert.deepEqual(reopened.calls.map(call => call.text), ['Then report back']);
  reopened.chat.dispose();
});

test('a request that never reached the provider comes back as written; one that did still needs a reviewed retry', () => {
  const restored = (active: WorkRecovery['active']) => {
    const f = harness({ load: () => undefined, save() {} }); f.complete();
    f.chat.restoreWork({ ...initial(), ...(active ? { active } : {}), queue: [] });
    return f.chat;
  };
  const unsent = restored(request('e1', 'Stopped while enhancing'));
  assert.deepEqual(unsent.state.queue!.map(item => [item.text, item.interrupted]), [['Stopped while enhancing', undefined]]);
  assert.equal(unsent.state.queuePaused, true);
  assert.ok(unsent.transcript.some(entry => entry.kind === 'notice' && /had not reached the provider yet/.test(entry.text)));
  unsent.dispose();
  const sent = restored({ ...request('e1', 'Was running'), request: 'Was running' });
  assert.equal(sent.state.queue![0]!.interrupted, true);
  assert.ok(sent.transcript.some(entry => entry.kind === 'notice' && /Interrupted requests may already have performed actions/.test(entry.text)));
  sent.dispose();
});

test('recovery isolates workspaces/panes, detects competing writers, bounds reads and preserves damaged data', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recovery-store-')); t.after(() => rm(root, { recursive: true, force: true }));
  const a = new RecoveryStore(root, '/repo', 'one'); const b = new RecoveryStore(root, '/repo', 'one');
  a.load(); b.load(); a.save({ ...initial(), queue: [request('e1')] });
  assert.throws(() => b.save(initial()), /Another Jarvis window/);
  assert.equal(new RecoveryStore(root, '/repo', 'two').load(), undefined);
  assert.equal(new RecoveryStore(root, '/other', 'one').load(), undefined);
  if (process.platform !== 'win32') assert.equal((await stat(a.path)).mode & 0o777, 0o600);
  await writeFile(a.path, '{broken');
  const damaged = new RecoveryStore(root, '/repo', 'one');
  assert.throws(() => damaged.load(), /has been preserved/);
  assert.throws(() => damaged.save(initial()), /blocked/);
  assert.equal(await readFile(a.path, 'utf8'), '{broken');
  await truncate(a.path, MAX_RECOVERY_BYTES + 1);
  assert.throws(() => new RecoveryStore(root, '/repo', 'one').load(), /has been preserved/);
});

test('an unsavable request never reaches a provider and keeps composer attachments', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recovery-failure-')); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'file'); await writeFile(file, 'no directory');
  const f = harness(new RecoveryStore(file, '/repo', 'main'));
  f.chat.attach({ id: 'a', label: 'notes.md', content: 'Keep this text' });
  await assert.rejects(f.chat.send('Do not lose this'), /saved work|save work/i);
  assert.equal(f.calls.length, 0); assert.equal(f.chat.state.attachments[0]?.label, 'notes.md'); f.chat.dispose();
});

test('phone recovery clamps local full-access work and does not wait for the resumed provider', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recovery-phone-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = new RecoveryStore(root, '/repo', 'main'); store.load();
  store.save({ ...initial(), queue: [{ ...request('e1'), mode: 'full' }] });
  const f = harness(store); f.chat.restoreWork(store.load()!);
  await f.chat.recoverRemote('resume', undefined, 'ask'); await tick();
  assert.equal(f.calls[0]?.mode, 'ask'); assert.equal(f.chat.state.busy, true);
  f.chat.stop(); await tick(); f.chat.dispose();
});

test('restart rolls back an abandoned queue editor and stale copies cannot execute', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recovery-edit-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = new RecoveryStore(root, '/repo', 'main'); store.load();
  const edited = { ...request('e8', 'Uncommitted edit'), editing: { text: 'Last saved text', attachments: [] } };
  store.save({ ...initial(), queue: [edited] });
  const other = new RecoveryStore(root, '/repo', 'main'); const stale = harness(other); stale.chat.restoreWork(other.load()!);
  const f = harness(store); f.complete(); f.chat.restoreWork(store.load()!);
  assert.equal(f.chat.state.queue![0]!.text, 'Last saved text'); assert.equal(f.chat.state.queue![0]!.editing, undefined);
  await f.chat.resumeQueue();
  await assert.rejects(stale.chat.resumeQueue(), /Another Jarvis window/); assert.equal(stale.calls.length, 0);
  f.chat.dispose(); stale.chat.dispose();
});

test('changed attachments invalidate a retry review and a lowered phone ceiling applies to local Resume', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-recovery-review-')); t.after(() => rm(root, { recursive: true, force: true }));
  const store = new RecoveryStore(root, '/repo', 'main'); store.load();
  store.save({ ...initial(), active: { ...request('e1'), request: 'Check the files', via: 'telegram', mode: 'auto', modeCeiling: 'auto', attachments: [{ id: 'n', label: 'notes.md', content: 'Original' }] } });
  const f = harness(store, () => 'ask'); f.complete(); f.chat.restoreWork(store.load()!);
  assert.equal(f.chat.state.queue![0]!.mode, 'ask', 'current configuration tightens the saved remote authority');
  const old = f.chat.state.queue![0]!.reviewKey!;
  f.chat.editQueued('e1'); f.chat.attachQueued('e1', { id: 'n', label: 'notes.md', content: 'Changed contents with the same name' });
  await f.chat.saveQueued('e1', 'Check the files');
  assert.throws(() => f.chat.allowRetry('e1', old), /request changed/);
  assert.equal(f.calls.length, 0);
  f.chat.allowRetry('e1', f.chat.state.queue![0]!.reviewKey!); await f.chat.resumeQueue();
  assert.equal(f.calls[0]!.mode, 'ask'); assert.match(f.calls[0]!.text, /Changed contents/); f.chat.dispose();
});

test('a transient journal failure while work runs keeps later requests paused even after storage recovers', async () => {
  let fail = false;
  const store: WorkJournal = { load: () => undefined, save() { if (fail) throw new Error('Disk temporarily unavailable'); } };
  const f = harness(store);
  const running = f.chat.send('Active'); await tick();
  await f.chat.send('Remove this'); await f.chat.send('Keep this paused');
  fail = true; assert.throws(() => f.chat.removeQueued(f.chat.state.queue![0]!.id), /temporarily unavailable/);
  fail = false; f.finish(); await running;
  assert.equal(f.calls.length, 1); assert.equal(f.chat.state.queuePaused, true);
  assert.equal(f.chat.state.queue![0]!.text, 'Keep this paused');
  f.complete(); await f.chat.resumeQueue(); assert.equal(f.calls.length, 2); f.chat.dispose();
});
