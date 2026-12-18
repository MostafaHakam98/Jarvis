import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TelegramConnection } from './telegram.js';
import { LocalConnectionOwner, answerAutopilotDecision, readAutopilotStatus } from './local-owner.js';
import { JsonFile } from '../../../desktop/src/store.js';
import type { DesktopState } from '../../../desktop/src/platform.js';
import { DesktopSettings } from '../../../desktop/src/settings.js';
import { TELEGRAM_TOKEN_KEY } from '../../../desktop/src/remote/controller.js';
import { TELEGRAM_CAPABILITIES } from '../../../desktop/src/remote/telegram.js';
import type { Inbound } from '../../../desktop/src/remote/types.js';
import { presetRules } from '../../../desktop/src/remote/autopilot-policy.js';

async function host(directory: string, name: string, token?: string) {
  const root = await mkdtemp(join(tmpdir(), 'j-host-'));
  const state = new JsonFile<DesktopState>(join(root, 'state.json'), { global: {}, folders: {} });
  const settings = new DesktopSettings(new JsonFile<Record<string, unknown>>(join(root, 'settings.json'), {}));
  const secrets = new Map(token ? [[TELEGRAM_TOKEN_KEY, token]] : []);
  const starts: { signal: AbortSignal; deliver(event: Inbound): Promise<void> | void; offset: { get(): number | undefined; set(n: number): void } }[] = [];
  const sent: { pane: string; text: string }[] = [];
  let busy = false;
  const connection = new TelegramConnection({ state, settings, env: {}, userData: root, changed: () => {},
    secrets: { get: async key => secrets.get(key), store: async (key, value) => { secrets.set(key, value); }, delete: async key => { secrets.delete(key); }, onDidChange: () => ({ dispose() {} }) },
    adapter: (_token, offset, health) => ({ channel: 'telegram', capabilities: TELEGRAM_CAPABILITIES, send: async () => {}, call: async <T>() => ({ username: 'fixture' }) as T,
      start: (deliver, signal) => new Promise(resolve => { starts.push({ deliver, signal, offset }); health(true); signal.addEventListener('abort', () => resolve(), { once: true }); }) }),
  }, { label: name, directory, busy: () => busy });
  connection.control.attach({ chats: () => ['one', 'two'].map(id => ({ id, title: id, busy, waiting: false, queued: 0 })), create: () => 'phone',
    send: async (pane, text) => { sent.push({ pane, text }); }, handle: async () => {} }, '/fixture');
  return { connection, starts, sent, state, settings, secrets, setBusy(value: boolean) { busy = value; } };
}

test('one click hands the bot and pairing from desktop to the selected VS Code chat with a single poller', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-owner-'));
  const desktop = await host(directory, 'Desktop', '123:secret'); const editor = await host(directory, 'VS Code');
  t.after(async () => { desktop.connection.dispose(); editor.connection.dispose(); await Promise.all([desktop.connection.owner.disposed(), editor.connection.owner.disposed()]); });
  desktop.state.data.global.remotePairing = { userId: '9', chatId: '9', name: 'Fixture', pairedAt: 1 };
  await desktop.connection.connect('one'); desktop.starts[0]!.offset.set(83);
  await editor.connection.connect('two');
  assert.equal(desktop.starts[0]!.signal.aborted, true);
  assert.equal(desktop.settings.get('remoteEnabled', true), false);
  assert.equal(editor.starts.length, 1);
  assert.equal(editor.starts[0]!.offset.get(), 83);
  assert.equal((await editor.connection.control.sheet()).paired, 'Fixture');
  assert.equal(editor.secrets.get(TELEGRAM_TOKEN_KEY), '123:secret', 'kept in the receiving secret store');
  await editor.starts[0]!.deliver({ kind: 'text', from: { channel: 'telegram', userId: '9', chatId: '9' }, text: 'Continue the existing chat' });
  assert.deepEqual(editor.sent, [{ pane: 'two', text: 'Continue the existing chat' }]);
  await editor.connection.connect('one');
  assert.equal(editor.starts.length, 1, 'changing the selected session does not restart polling');
  await editor.starts[0]!.deliver({ kind: 'text', from: { channel: 'telegram', userId: '9', chatId: '9' }, text: 'Another task' });
  assert.equal(editor.sent.at(-1)?.pane, 'one');
  editor.starts[0]!.offset.set(94);
  await desktop.connection.connect('two');
  assert.equal(editor.starts[0]!.signal.aborted, true, 'handoff works in both directions');
  assert.equal(desktop.starts.at(-1)!.offset.get(), 94);
  const metadata = await readFile(join(directory, 'session.json'), 'utf8');
  assert.equal(metadata.includes('123:secret'), false, 'shared state contains no bot credential');
  if (process.platform !== 'win32') assert.equal((await stat(join(directory, 'session.json'))).mode & 0o777, 0o600);
});

test('automatic startup does not steal a live connection and explicit handoff refuses active work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-owner-'));
  const desktop = await host(directory, 'Desktop', '123:secret'); const editor = await host(directory, 'VS Code', '123:secret');
  t.after(async () => { desktop.connection.dispose(); editor.connection.dispose(); await Promise.all([desktop.connection.owner.disposed(), editor.connection.owner.disposed()]); });
  await desktop.connection.connect('one');
  await editor.settings.update('remoteEnabled', true); await editor.connection.control.refresh();
  assert.equal(editor.starts.length, 0);
  assert.match((await editor.connection.control.sheet()).status, /another Jarvis session/);
  desktop.setBusy(true);
  await assert.rejects(editor.connection.connect('two'), /active or queued work/);
  assert.equal(desktop.starts[0]!.signal.aborted, false);
  desktop.setBusy(false); await editor.connection.connect('two');
  assert.equal(desktop.starts[0]!.signal.aborted, true);
});

test('revoked pairing stays revoked when a saved connection is resumed in another host', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-owner-'));
  const desktop = await host(directory, 'Desktop', '123:secret'); const editor = await host(directory, 'VS Code', '123:secret');
  t.after(async () => { desktop.connection.dispose(); editor.connection.dispose(); await Promise.all([desktop.connection.owner.disposed(), editor.connection.owner.disposed()]); });
  desktop.state.data.global.remotePairing = { userId: '9', chatId: '9', pairedAt: 1 };
  editor.state.data.global.remotePairing = { userId: '9', chatId: '9', pairedAt: 1 };
  await desktop.connection.connect('one'); await desktop.connection.unpair();
  await editor.connection.connect('two');
  assert.equal(editor.connection.control.bridge.pairing, undefined);
  assert.match((await editor.connection.control.sheet()).code!, /^\d{6}$/);
});

test('a dead process lock is recovered and saved metadata is scoped to its bot', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-owner-'));
  await mkdir(join(directory, 'owner')); await writeFile(join(directory, 'owner', 'owner.json'), JSON.stringify({ pid: 2147483647, auth: 'stale', label: 'Dead process' }));
  const owner = new LocalConnectionOwner({ label: 'New process', busy: () => false, snapshot: async () => ({ token: 'new' }), yield: async () => {} }, directory);
  t.after(() => owner.disposed());
  assert.equal(await owner.acquire(), true);
  owner.save({ token: 'old', offset: 12 });
  assert.equal(owner.load('new'), undefined);
  assert.equal(owner.load('old')?.offset, 12);
});

test('Linux connection ownership works with VS Code profile paths longer than the Unix socket limit', { skip: process.platform !== 'linux' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'j-long-'));
  const directory = join(root, 'profile'.repeat(20));
  const owner = new LocalConnectionOwner({ label: 'Long profile', busy: () => false, snapshot: async () => ({ token: 'fixture' }), yield: async () => {} }, directory);
  t.after(() => owner.disposed());
  assert.equal(await owner.acquire(), true);
});

test('simultaneous startup claims exactly one owner and a losing host cannot remove its credentials', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-race-'));
  const create = (label: string) => new LocalConnectionOwner({ label, busy: () => false, snapshot: async () => ({ token: 'fixture' }), yield: async () => {} }, directory);
  const a = create('A'); const b = create('B');
  t.after(() => Promise.all([a.disposed(), b.disposed()]));
  const results = await Promise.all([a.acquire(), b.acquire()]);
  assert.equal(results.filter(Boolean).length, 1);
  const losing = results[0] ? b : a;
  losing.release();
  const owner = JSON.parse(await readFile(join(directory, 'owner', 'owner.json'), 'utf8'));
  assert.equal(owner.label, results[0] ? 'A' : 'B');
});

test('the host that holds Telegram answers read-only Autopilot status on its owner socket', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-status-'));
  assert.deepEqual(await readAutopilotStatus(directory), { kind: 'none' }, 'a machine where no host has run');
  const desktop = await host(directory, 'Jarvis desktop', '123:secret');
  t.after(async () => { desktop.connection.dispose(); await desktop.connection.owner.disposed(); });
  desktop.state.data.global.remotePairing = { userId: '9', chatId: '9', pairedAt: 1 };
  desktop.state.data.global.autopilots = [{ id: 'a1', name: 'j7', repository: 'jarvis', repositoryPath: '/fixture', endpoint: 'Ship J7', acceptance: [], playbook: '', agent: 'claude', fallbacks: [], mode: 'auto',
    rules: presetRules('balanced'), answerWithinHours: 4, whileWaiting: 'continue', digestHours: 6, destinations: ['telegram'], commit: false, limits: { itemMinutes: 90, hours: 72, retries: 2, endpointRounds: 2, reserve: 10 },
    owner: { userId: '9', chatId: '9' }, state: 'running', seq: 1, endpointRounds: 0, usedMs: 0, createdAt: 1, updatedAt: 1, changes: 0, log: [], escalated: [],
    items: [{ id: 'i1', text: 'Show status', kind: 'task', state: 'waiting', source: 'roadmap', passes: 0, retries: 0, extended: 0 }],
    decisions: [{ id: 'd1', kind: 'gate', text: 'Merge on GitHub', options: ['done', 'skip'], createdAt: 1, stop: false }] }];
  await desktop.connection.connect('one');
  // The pane snapshot behind the status may fill in empty default lists in memory; Autopilot and mission records stay as they were.
  const records = () => JSON.stringify([desktop.state.data.global.autopilots, desktop.state.data.global.missions, desktop.state.data.global.remotePairing]);
  const before = records();
  desktop.setBusy(true);
  const reading = await readAutopilotStatus(directory);
  assert.equal(reading.kind, 'status', JSON.stringify(reading));
  if (reading.kind !== 'status') return;
  assert.equal(reading.status.host, 'Jarvis desktop');
  assert.deepEqual(reading.status.autopilots.map(item => [item.name, item.state, item.decisions.map(decision => decision.options.join('|'))]), [['j7', 'running', ['Done, continue|Skip it']]]);
  assert.equal(desktop.starts[0]!.signal.aborted, false, 'a status request never hands over Telegram, even while the host is busy');
  assert.equal(desktop.connection.owner.owned, true);
  assert.equal(records(), before, 'a status request changes no Autopilot state');

  desktop.connection.dispose(); await desktop.connection.owner.disposed();
  assert.deepEqual(await readAutopilotStatus(directory), { kind: 'none' }, 'a host that let go of Telegram removes its owner file');
});

test('Autopilot status reports a crashed owner and an older host instead of failing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-status-'));
  await mkdir(join(directory, 'owner')); await writeFile(join(directory, 'owner', 'owner.json'), JSON.stringify({ pid: 2147483647, auth: 'stale', label: 'Dead process' }));
  assert.deepEqual(await readAutopilotStatus(directory), { kind: 'none', last: 'Dead process' });
  // A host from before the status action offers handoffs only.
  const older = new LocalConnectionOwner({ label: 'Older host', busy: () => false, snapshot: async () => ({ token: 'fixture' }), yield: async () => { throw new Error('must not yield'); } }, directory);
  t.after(() => older.disposed());
  assert.equal(await older.acquire(), true);
  const reading = await readAutopilotStatus(directory);
  assert.equal(reading.kind, 'problem');
  assert.match(reading.kind === 'problem' ? reading.text : '', /Older host does not offer Autopilot status\. It may be an older Jarvis build/);
  assert.equal(older.owned, true);
});

test('the host that holds Telegram answers an Autopilot decision for the bridge on its owner socket, once, for its secret only', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-decide-'));
  assert.deepEqual(await answerAutopilotDecision('d1', 'done', directory), { kind: 'none' }, 'a machine where no host has run');
  const desktop = await host(directory, 'Jarvis desktop', '123:secret');
  t.after(async () => { desktop.connection.dispose(); await desktop.connection.owner.disposed(); });
  desktop.state.data.global.remotePairing = { userId: '9', chatId: '9', pairedAt: 1 };
  desktop.state.data.global.autopilots = [{ id: 'a1', name: 'j7', repository: 'jarvis', repositoryPath: '/fixture', endpoint: 'Ship J7', acceptance: [], playbook: '', agent: 'claude', fallbacks: [], mode: 'auto',
    rules: presetRules('balanced'), answerWithinHours: 4, whileWaiting: 'hold', digestHours: 6, destinations: ['telegram'], commit: false, limits: { itemMinutes: 90, hours: 72, retries: 2, endpointRounds: 2, reserve: 10 },
    owner: { userId: '9', chatId: '9' }, state: 'paused', seq: 1, endpointRounds: 0, usedMs: 0, createdAt: 1, updatedAt: 1, changes: 0, log: [], escalated: [],
    items: [{ id: 'i1', text: 'Merge on GitHub', kind: 'gate', state: 'waiting', source: 'roadmap', passes: 0, retries: 0, extended: 0 }],
    decisions: [{ id: 'd1', kind: 'gate', item: 'i1', text: 'Merge on GitHub', options: ['done', 'skip'], createdAt: 1, stop: false }] }];
  await desktop.connection.connect('one');
  const autopilot = () => (desktop.state.data.global.autopilots as { decisions: { id: string }[]; items: { state: string }[] }[])[0]!;
  const problem = (reading: Awaited<ReturnType<typeof answerAutopilotDecision>>) => reading.kind === 'problem' ? reading.text : `not a problem: ${JSON.stringify(reading)}`;

  // The secret comes from the private owner file; a request with another secret is denied and changes nothing.
  const ownerFile = join(directory, 'owner', 'owner.json'); const real = await readFile(ownerFile, 'utf8');
  await writeFile(ownerFile, JSON.stringify({ ...JSON.parse(real), auth: 'not-the-secret' }));
  assert.match(problem(await answerAutopilotDecision('d1', 'done', directory)), /^Jarvis desktop did not accept the answer\./);
  await writeFile(ownerFile, real);
  assert.equal(autopilot().decisions.length, 1, 'a wrong secret answers nothing');

  assert.match(problem(await answerAutopilotDecision('d1', 'finish', directory)), /^Jarvis desktop: Choose one of: done, skip\.$/);
  assert.match(problem(await answerAutopilotDecision('d 1', 'done', directory)), /single words/);
  assert.equal(autopilot().decisions.length, 1);

  desktop.setBusy(true);
  assert.deepEqual(await answerAutopilotDecision('d1', 'done', directory), { kind: 'answered', host: 'Jarvis desktop', text: 'j7: gate passed; continuing.' }, 'answered while the host is busy, like a button');
  assert.deepEqual([autopilot().decisions, autopilot().items[0]!.state], [[], 'done']);
  assert.match(problem(await answerAutopilotDecision('d1', 'skip', directory)), /^Jarvis desktop: No Autopilot decision d1 is waiting: it was answered already/, 'a repeated answer is refused');
  assert.equal(autopilot().items[0]!.state, 'done', 'and changes nothing');
  assert.equal(desktop.starts[0]!.signal.aborted, false, 'answering never hands over Telegram');
  assert.equal(desktop.connection.owner.owned, true);
});

test('an older host without answers is reported as such', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'j-decide-'));
  // A host from before answering offers handoffs and the status only.
  const older = new LocalConnectionOwner({ label: 'Older host', busy: () => false, snapshot: async () => ({ token: 'fixture' }), yield: async () => { throw new Error('must not yield'); }, status: () => ({ version: 1, autopilots: [] }) }, directory);
  t.after(() => older.disposed());
  assert.equal(await older.acquire(), true);
  const reading = await answerAutopilotDecision('d1', 'done', directory);
  assert.equal(reading.kind, 'problem');
  assert.match(reading.kind === 'problem' ? reading.text : '', /^Older host did not accept the answer\. It may be an older Jarvis build that cannot take answers from the bridge: update it and reload\.$/);
  assert.equal(older.owned, true);
});
