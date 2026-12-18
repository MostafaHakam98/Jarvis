import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Secrets } from '../../../vscode/src/platform.js';
import type { DesktopState } from '../platform.js';
import { DesktopSettings } from '../settings.js';
import { JsonFile } from '../store.js';
import type { AutopilotRequest } from '../../../vscode/src/protocol.js';
import { DEFAULT_ANSWER_HOURS, DEFAULT_LIMITS, presetRules } from './autopilot-policy.js';
import { RemoteControl, TELEGRAM_TOKEN_ENV, TELEGRAM_TOKEN_KEY, type RemoteControlOptions } from './controller.js';
import { TELEGRAM_CAPABILITIES, TelegramError } from './telegram.js';
import type { Inbound, Outbound } from './types.js';
import type { TurnContext } from '../../../vscode/src/chat.js';
import type { RemoteWorkspace } from './bridge.js';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function fixture(env: NodeJS.ProcessEnv = {}, overrides: Partial<RemoteControlOptions> = {}) {
  const userData = await mkdtemp(join(tmpdir(), 'jarvis-remote-'));
  const settings = new DesktopSettings(new JsonFile<Record<string, unknown>>(join(userData, 'settings.json'), {}));
  const state = new JsonFile<DesktopState>(join(userData, 'state.json'), { global: {}, folders: {} });
  const stored = new Map<string, string>();
  const secrets: Secrets = { get: async key => stored.get(key), store: async (key, value) => { stored.set(key, value); }, delete: async key => { stored.delete(key); }, onDidChange: () => ({ dispose() {} }) };
  const started: { token: string; signal: AbortSignal; deliver: (event: Inbound) => Promise<void> | void; fail: (error: unknown) => void; offset: { get(): number | undefined; set(value: number): void }; health: (online: boolean) => void }[] = [];
  const changes: boolean[] = [];
  const sent: Outbound[] = [];
  const control = new RemoteControl({ settings, secrets, state, userData, env, changed: paired => changes.push(paired),
    adapter: (token, offset, health) => ({
      channel: 'telegram', capabilities: TELEGRAM_CAPABILITIES, send: async (_to, message) => { sent.push(message); },
      call: async <T>() => ({ username: 'jarvis_bot' }) as T,
      start: (deliver, signal) => new Promise<void>((resolve, reject) => { started.push({ token, signal, deliver, fail: reject, offset, health }); signal.addEventListener('abort', () => resolve(), { once: true }); }),
    }), ...overrides });
  return { sent, control, settings, state, secrets, stored, started, changes, userData };
}

test('Autopilot chat action binds live context to the current approved repository without starting work', async () => {
  const f = await fixture();
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
  f.control.attach(undefined, f.userData); await f.control.allowCurrentFolder();
  const repository = f.control.repositories.list()[0]!.name;
  const autopilot = await f.control.autopilots.define({ name: 'forms', repository, endpoint: 'Forms work locally', acceptance: [],
    roadmap: '- [ ] Forms', playbook: '', agent: 'claude', fallbacks: [], mode: 'ask', rules: presetRules('balanced'),
    answerWithinHours: 0, whileWaiting: 'hold', digestHours: 0, destinations: ['telegram'], commit: false, limits: { ...DEFAULT_LIMITS } }, f.userData);
  autopilot.state = 'running';
  let read!: (id?: string) => Promise<TurnContext | undefined>;
  const drafts: { title: string; text: string; context: string }[] = [];
  const workspace: RemoteWorkspace = { chats: () => [], create: () => undefined, send: async () => { assert.fail('Opening a chat must not send a request'); }, handle: async () => {},
    setContext: reader => { read = reader; }, compose: (title, text, context) => { drafts.push({ title, text, context }); return 'chat1'; } };
  f.control.attach(workspace, f.userData);
  assert.match((await read())!.label, /forms \(running\)/);
  const result = await f.control.autopilotAction({ action: 'chat', name: 'forms' });
  assert.equal(result.done, 'chat');
  assert.deepEqual(drafts, [{ title: 'Autopilot: forms', text: '', context: autopilot.id }]);
  assert.equal(autopilot.state, 'running');
  assert.equal(f.control.missions.list().length, 0);
  f.control.attach({ ...workspace, compose: () => undefined }, f.userData);
  await assert.rejects(f.control.autopilotAction({ action: 'chat', name: 'forms' }), /chat limit/);
  f.control.attach(workspace, '/somewhere-else');
  assert.equal(await read(), undefined);
  await assert.rejects(f.control.autopilotAction({ action: 'chat', name: 'forms' }), /Open the Autopilot repository/);
  f.control.attach(workspace, f.userData);
  await f.control.repositories.remove(repository);
  await assert.rejects(read(autopilot.id), /approved|repository/i);
  assert.equal(drafts.length, 1);
});

test('the remote polls only while it is on and has a token, and restarts when the token changes', async () => {
  const f = await fixture();
  await f.control.refresh();
  assert.equal(f.started.length, 0, 'off by default');
  await f.settings.update('remoteEnabled', true); await f.control.refresh();
  assert.equal(f.started.length, 0, 'no token yet');
  assert.equal((await f.control.sheet()).token, 'none');
  await f.control.saveToken('123:abc');
  assert.equal(f.stored.get(TELEGRAM_TOKEN_KEY), '123:abc', 'kept in the encrypted secrets, not in settings');
  assert.deepEqual(f.started.map(item => item.token), ['123:abc']);
  await tick();
  assert.deepEqual(await f.control.sheet(), { token: 'saved', on: true, connected: true, status: 'Connected as @jarvis_bot.' });
  await f.control.saveToken('456:def');
  assert.ok(f.started[0]!.signal.aborted, 'the old poller stops');
  assert.deepEqual(f.started.map(item => item.token), ['123:abc', '456:def']);
  await f.settings.update('remoteEnabled', false); await f.control.refresh();
  assert.ok(f.started[1]!.signal.aborted);
  assert.equal(f.control.running, false);
  assert.match((await f.control.sheet()).status, /Turn on "Phone remote/);
  assert.ok(!JSON.stringify(f.settings.fields()).includes('456:def'), 'the token never appears in settings');
});

test('a token from the environment wins, a rejected token is reported, and pairing turns the remote on', async () => {
  const f = await fixture({ [TELEGRAM_TOKEN_ENV]: 'env:token' });
  assert.equal((await f.control.sheet()).token, 'environment');
  await f.control.pair();
  assert.equal(f.settings.get('remoteEnabled', false), true, 'asking for a code switches the remote on');
  assert.deepEqual(f.started.map(item => item.token), ['env:token']);
  const sheet = await f.control.sheet();
  assert.match(sheet.code!, /^\d{6}$/);
  await f.started[0]!.deliver({ kind: 'command', from: { channel: 'telegram', userId: '9', chatId: '9', name: '@me' }, name: 'start', args: sheet.code! });
  assert.deepEqual(f.state.data.global.remotePairing && Object.keys(f.state.data.global.remotePairing as object).sort(), ['chatId', 'name', 'pairedAt', 'userId']);
  assert.equal((await f.control.sheet()).paired, '@me');
  assert.ok(f.changes.includes(true), 'a new pairing is announced');
  const secret = 'Deploy the payroll fix to staging';
  const sent: string[] = [];
  f.control.attach({ chats: () => [], create: () => 'phone', send: async (_pane, text) => { sent.push(text); }, handle: async () => {} }, '/work/shop');
  await f.started[0]!.deliver({ kind: 'text', from: { channel: 'telegram', userId: '9', chatId: '9', name: '@me' }, text: secret });
  assert.deepEqual(sent, [secret], 'the paired phone reaches the workspace');
  f.started[0]!.fail(new TelegramError(401, 'Telegram getUpdates: Unauthorized'));
  await tick();
  assert.equal(f.control.running, false);
  assert.match((await f.control.sheet()).status, /rejected the bot token/);
  await f.control.unpair();
  assert.equal(f.state.data.global.remotePairing, undefined);
  // Audit lines are appended without blocking the bridge, so wait briefly for the last one under a loaded test run.
  let log: { event: string }[] = [];
  for (let attempt = 0; attempt < 50 && log.length < 4; attempt++) {
    log = (await readFile(join(f.userData, 'remote.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { event: string });
    if (log.length < 4) await new Promise(resolve => setTimeout(resolve, 20));
  }
  // Independent appendFile operations can finish in a different order; verify every event exactly once.
  assert.deepEqual(log.map(entry => entry.event).sort(), ['pairing', 'paired', 'request', 'unpaired'].sort());
  assert.equal((log.find(entry => entry.event === 'request') as { length?: number } | undefined)?.length, secret.length, 'requests are logged by length');
  const raw = await readFile(join(f.userData, 'remote.log'), 'utf8');
  assert.ok(!raw.includes(sheet.code!) && !raw.includes(secret) && !raw.includes('Deploy'), 'the audit log has metadata only');
});

test('offsets survive restarts of the same bot and reset when the bot token changes', async () => {
  const f = await fixture();
  await f.settings.update('remoteEnabled', true);
  await f.control.saveToken('one:token');
  f.started[0]!.offset.set(1234);
  f.control.stop(); await f.control.refresh();
  assert.equal(f.started[1]!.offset.get(), 1234);
  await f.control.saveToken('two:token');
  assert.equal(f.started[2]!.offset.get(), undefined);
  assert.ok(!JSON.stringify(f.state.data).includes('two:token'));
  f.control.stop();
});

test('unpairing stops polling, invalidates old inbound callbacks and cancels an unused code', async () => {
  const f = await fixture({ [TELEGRAM_TOKEN_ENV]: 'env:token' });
  await f.control.pair();
  const code = (await f.control.sheet()).code!;
  await f.control.unpair();
  assert.equal(f.control.running, false);
  assert.equal(f.control.enabled, false);
  assert.ok(f.started[0]!.signal.aborted);
  await f.started[0]!.deliver({ kind: 'command', from: { channel: 'telegram', userId: '9', chatId: '9' }, name: 'start', args: code });
  assert.equal(f.control.bridge.pairing, undefined);
  assert.equal(f.control.bridge.pairingCode, undefined);
  const none = await fixture();
  await assert.rejects(none.control.pair(), /Save a Telegram bot token/);
  assert.equal(none.control.enabled, false);
});

test('the indicator turns red while Telegram cannot be reached, green when it answers again, and ignores a stopped poller', async () => {
  const f = await fixture();
  let changes = 0;
  const reports: ((online: boolean) => void)[] = [];
  // getMe never answers here, so only the polling loop reports the connection.
  const control = new RemoteControl({ settings: f.settings, secrets: { get: async () => '123:abc', store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) },
    state: f.state, userData: f.userData, env: {}, changed: () => { changes++; },
    adapter: (_token, _offset, health) => ({ channel: 'telegram', capabilities: TELEGRAM_CAPABILITIES, send: async () => {}, call: () => new Promise<never>(() => {}),
      start: (_deliver, signal) => new Promise<void>(resolve => { reports.push(health); signal.addEventListener('abort', () => resolve(), { once: true }); }) }) });
  await f.settings.update('remoteEnabled', true); await control.refresh();
  assert.deepEqual([control.connected, (await control.sheet()).status], [false, 'Connecting…'], 'unknown until Telegram answers');
  reports[0]!(true);
  assert.deepEqual([control.connected, (await control.sheet()).status], [true, 'Connected.']);
  const before = changes;
  reports[0]!(true);
  assert.equal(changes, before, 'only changes are announced');
  reports[0]!(false);
  assert.deepEqual(await control.sheet(), { token: 'saved', on: true, connected: false, status: 'Cannot reach Telegram; retrying.' });
  assert.equal(changes, before + 1);
  await f.settings.update('remoteEnabled', false); await control.refresh();
  reports[0]!(true);
  assert.deepEqual([control.connected, (await control.sheet()).on], [false, false], 'a stopped poller cannot turn the indicator green');
});

test('a late getMe response cannot turn an offline poller green', async () => {
  const f = await fixture();
  let health!: (online: boolean) => void;
  let identify!: (value: { username: string }) => void;
  const control = new RemoteControl({ settings: f.settings, secrets: { get: async () => 'token', store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) },
    state: f.state, userData: f.userData, env: {}, changed() {},
    adapter: (_token, _offset, report) => ({ channel: 'telegram', capabilities: TELEGRAM_CAPABILITIES, send: async () => {},
      call: <T>() => new Promise<T>(resolve => { identify = value => resolve(value as T); }),
      start: (_deliver, signal) => new Promise<void>(resolve => { health = report; signal.addEventListener('abort', () => resolve(), { once: true }); }) }) });
  await f.settings.update('remoteEnabled', true); await control.refresh();
  health(false); identify({ username: 'bot' }); await tick();
  assert.equal(control.connected, false);
  assert.match((await control.sheet()).status, /Cannot reach Telegram/);
  control.stop();
});

test('the desktop network transport reaches polling and is cancelled when Remote stops', async () => {
  const f = await fixture();
  const methods: string[] = [];
  let polling!: AbortSignal;
  const control = new RemoteControl({ settings: f.settings, secrets: { get: async () => 'token', store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) },
    state: f.state, userData: f.userData, env: {}, changed() {},
    fetch: (async (url: string | URL, options?: RequestInit) => {
      const method = String(url).split('/').at(-1)!; methods.push(method);
      if (method === 'getUpdates') {
        polling = options!.signal!;
        return new Promise<Response>((_resolve, reject) => polling.addEventListener('abort', () => reject(polling.reason), { once: true }));
      }
      return new Response(JSON.stringify({ ok: true, result: method === 'getMe' ? { username: 'bot' } : true }));
    }) as typeof fetch });
  await f.settings.update('remoteEnabled', true); await control.refresh(); await tick();
  assert.ok(methods.includes('getMe') && methods.includes('deleteWebhook') && methods.includes('getUpdates'));
  control.stop();
  assert.equal(polling.aborted, true);
});

test('Telegram routines use approved folders, route approvals to their own session, and stop on unpairing', async () => {
  const f = await fixture();
  const phone = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
  f.stored.set(TELEGRAM_TOKEN_KEY, 'saved-token');
  const messages: import('./types.js').Outbound[] = [];
  let deliver!: (event: Inbound) => Promise<void> | void;
  let finish!: (text: string) => void;
  const answers: unknown[] = [];
  let selectedMode = '';
  const control = new RemoteControl({ settings: f.settings, secrets: f.secrets, state: f.state, userData: f.userData, env: {}, changed() {}, openRepository: () => {},
    adapter: () => ({ channel: 'telegram', capabilities: TELEGRAM_CAPABILITIES,
      call: async <T>() => ({ username: 'bot' }) as T,
      send: async (_to, message) => { messages.push(message); },
      start: (receive, signal) => new Promise<void>(resolve => { deliver = receive; signal.addEventListener('abort', () => resolve(), { once: true }); }),
    }),
    routineSession: task => {
      selectedMode = task.mode;
      const listeners = new Set<(event: import('../turns.js').TurnEvent) => void>();
      const turn = { paneId: `r-${task.id}`, userId: 'request', text: task.prompt, via: 'telegram', title: task.name, startedAt: 0 };
      const emit = (event: import('../turns.js').TurnEvent) => { for (const listener of listeners) listener(event); };
      return {
        workspace: { chats: () => [{ id: turn.paneId, title: task.name, busy: true, waiting: true, queued: 0 }], create: () => turn.paneId,
          send: async () => {}, handle: async (_id, message) => {
            if (message.type === 'answer') {
              answers.push(message.answer); emit({ type: 'askResolved', turn, id: 'permission', state: 'answered', answer: message.answer });
              emit({ type: 'finished', turn, outcome: 'done', replies: ['Updates checked.'] }); finish('Updates checked.');
            }
          } },
        observe(listener) { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
        run: async () => { emit({ type: 'started', turn }); emit({ type: 'ask', turn, id: 'permission', ask: { kind: 'permission', title: 'Inspect repository', canAlways: true } }); return new Promise<string>(resolve => { finish = resolve; }); },
        dispose() {},
      };
    },
  });
  control.attach(undefined, f.userData); await control.allowCurrentFolder();
  const repository = control.repositories.list()[0]!;
  await f.settings.update('remoteEnabled', true); await control.refresh(); await tick();
  await deliver({ kind: 'command', from: phone, name: 'routine', args: `create hourly 1h ${repository.name} -- Check repository updates without changing files.` });
  assert.equal(control.routines.list().length, 1);
  await control.routines.configure('hourly', { mode: 'auto' });
  const work = control.routines.tick(); await tick();
  assert.equal(selectedMode, 'ask', 'the current desktop ceiling still applies to saved routine definitions');
  const ask = messages.find(message => message.kind === 'ask') as Extract<import('./types.js').Outbound, { kind: 'ask' }>;
  assert.ok(ask); assert.deepEqual(ask.choices.map(choice => choice.label), ['Allow', 'Deny']);
  await deliver({ kind: 'choice', from: { ...phone, userId: '7', chatId: '7' }, token: ask.choices[0]!.token, id: 'stranger' });
  assert.equal(answers.length, 0);
  await deliver({ kind: 'choice', from: phone, token: ask.choices[0]!.token, id: 'owner' }); await work;
  assert.deepEqual(answers, [{ kind: 'permission', decision: 'allow' }]);
  assert.ok(messages.some(message => message.kind === 'text' && /Routine hourly.*Updates checked/s.test(message.text)));
  assert.ok(messages.some(message => message.kind === 'resolve'), 'routine buttons are resolved before the session is disposed');
  await control.unpair();
  assert.equal(control.routines.list().length, 0); assert.equal(control.running, false);
  const saved = f.state.data.global.remoteRoutines as { enabled: boolean }[];
  assert.equal(saved[0]!.enabled, false, 'unpairing persists paused schedules');
});

test('the Routines dialog shares the /routine store, owner, approved folders and permission ceiling', async () => {
  const pushed: import('../../../vscode/src/protocol.js').RoutinesSnapshot[] = [];
  const f = await fixture({}, { openRepository: () => {}, routinesChanged: snapshot => pushed.push(snapshot) });
  const empty = await f.control.routineAction({ action: 'status' });
  assert.deepEqual({ paired: empty.paired, repositories: empty.repositories, routines: empty.routines, autoAllowed: empty.autoAllowed, defaults: empty.defaults },
    { paired: false, repositories: [], routines: [], autoAllowed: false, defaults: { agent: 'codex', mode: 'ask' } });
  const fields = { name: 'hourly', every: '1h', prompt: 'Check recent commits without changing files.' };
  await assert.rejects(f.control.routineAction({ action: 'create', ...fields, repository: 'missing' }), /approved|repository/i);
  f.control.attach(undefined, f.userData); await f.control.allowCurrentFolder();
  const repository = f.control.repositories.list()[0]!.name;
  await assert.rejects(f.control.routineAction({ action: 'create', ...fields, repository }), /Pair your phone/, 'routines report to the paired Telegram owner');
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
  await assert.rejects(f.control.routineAction({ action: 'create', ...fields, repository, mode: 'auto' }), /ceiling/);
  await assert.rejects(f.control.routineAction({ action: 'create', ...fields, every: '45d', repository }), /interval/);
  const created = await f.control.routineAction({ action: 'create', ...fields, repository, agent: 'claude', mode: 'plan' });
  assert.equal(created.currentRepository, repository);
  assert.deepEqual(created.routines.map(task => [task.name, task.repository, task.every, task.agent, task.mode, task.enabled, task.status]),
    [['hourly', repository, '1h', 'claude', 'plan', true, 'not run']]);
  assert.ok(pushed.at(-1)?.routines.some(task => task.name === 'hourly'), 'an open dialog is told about the new routine');
  const edited = await f.control.routineAction({ action: 'edit', name: 'hourly', every: '30m', prompt: 'Summarize open branches.', agent: 'antigravity', mode: 'ask' });
  assert.deepEqual(edited.routines.map(task => [task.every, task.prompt, task.agent, task.mode]), [['30m', 'Summarize open branches.', 'antigravity', 'ask']]);
  await assert.rejects(f.control.routineAction({ action: 'edit', name: 'hourly', mode: 'auto' }), /ceiling/);
  assert.equal((await f.control.routineAction({ action: 'pause', name: 'hourly' })).routines[0]!.enabled, false);
  assert.equal((await f.control.routineAction({ action: 'resume', name: 'hourly' })).routines[0]!.enabled, true);
  await f.control.routineAction({ action: 'run', name: 'hourly' });
  await assert.rejects(f.control.routineAction({ action: 'run', name: 'hourly' }), /already running or queued/);
  await f.settings.update('remoteModeCeiling', 'auto');
  assert.equal((await f.control.routineAction({ action: 'edit', name: 'hourly', mode: 'auto' })).routines[0]!.mode, 'auto');
  assert.deepEqual((await f.control.routineAction({ action: 'remove', name: 'hourly' })).routines, []);
  await assert.rejects(f.control.routineAction({ action: 'pause', name: 'hourly' }), /No such routine/);
  f.state.data.global.remotePairing = { userId: '7', chatId: '7', pairedAt: 0 };
  assert.equal((await f.control.routineAction({ action: 'status' })).routines.length, 0, 'another Telegram owner never sees these routines');
});

test('Away commands require the paired sender, summarize work, replay local approvals and leave permissions/settings intact', async t => {
  const power: boolean[] = [];
  const f = await fixture({ [TELEGRAM_TOKEN_ENV]: '123:fixture' }, {
    awayHost: { label: 'Fixture', inspect: async () => [{ id: 'power', label: 'Power', level: 'ok', detail: 'Connected' }],
      keepAwake: enabled => { power.push(enabled); }, lifecycle: () => ({ id: 'lifetime', label: 'Host', level: 'ok', detail: 'Running' }) },
  });
  t.after(() => f.control.stop());
  const user = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 1 };
  f.state.data.folders[f.userData] = { 'jarvis.remotePane': 'main' };
  const handled: unknown[] = [];
  const turn = { paneId: 'main', userId: 'local-turn', title: 'Local tests', text: '', startedAt: 1 };
  f.control.attach({
    chats: () => [{ id: 'main', title: 'Local tests', busy: true, waiting: true, queued: 0, agent: 'codex', mode: 'ask' }],
    providers: async () => [{ id: 'provider:codex', label: 'Codex', level: 'ok', detail: 'Account verified' }],
    pendingLocal: () => [{ type: 'started', turn }, { type: 'ask', turn, id: 'approval', ask: { kind: 'permission', title: 'Run tests', canAlways: false } }],
    create: () => undefined, send: async () => {}, handle: async (_pane, message) => { handled.push(message); },
  }, f.userData);
  await f.settings.update('remoteEnabled', true); await f.control.refresh(); await tick();
  const poll = f.started[0]!; poll.health(true);
  await poll.deliver({ kind: 'command', name: 'away', args: 'on', from: { ...user, userId: 'stranger', chatId: 'stranger' } });
  assert.equal(f.control.away.enabled, false); assert.equal(f.sent.length, 0);
  await poll.deliver({ kind: 'command', name: 'away', args: 'on', from: user });
  await f.control.bridge.flush();
  assert.equal(f.control.away.enabled, true); assert.deepEqual(power, [true]);
  assert.ok(f.sent.some(message => message.kind === 'text' && message.text.includes('Needs your attention: Local tests')));
  const approval = f.sent.find(message => message.kind === 'ask');
  assert.ok(approval && approval.kind === 'ask');
  const token = approval.choices[0]!.token;
  await poll.deliver({ kind: 'choice', token, id: 'away-approval', from: user });
  await f.control.bridge.flush(); assert.ok(handled.some(message => (message as { type: string }).type === 'answer'));
  assert.equal(f.settings.get('remoteNotifyLocal', true), false, 'Away notification opt-in is session-scoped');
  assert.equal(f.settings.get('remoteModeCeiling', ''), 'ask');
  f.control.turn({ type: 'finished', turn, outcome: 'done', replies: ['private answer'] });
  await f.control.away.publish();
  const text = f.sent.filter(message => message.kind === 'text').map(message => message.text).join('\n');
  assert.match(text, /Local tests: done/); assert.doesNotMatch(text, /private answer/);
  await poll.deliver({ kind: 'command', name: 'away', args: 'off', from: user });
  assert.equal(f.control.away.enabled, false); assert.deepEqual(power, [true, false]);
});

test('Away ends on project changes/disconnect and requires rechecking the new project', async t => {
  const f = await fixture({ [TELEGRAM_TOKEN_ENV]: '123:fixture' });
  t.after(() => f.control.stop());
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 1 };
  const workspace = { chats: () => [{ id: 'main', title: 'Tests', busy: false, waiting: false, queued: 0, agent: 'codex' as const, mode: 'ask' as const }],
    create: () => undefined, send: async () => {}, handle: async () => {},
    providers: async () => [{ id: 'provider', label: 'Codex', level: 'ok' as const, detail: 'Signed in' }] };
  f.state.data.folders[f.userData] = { 'jarvis.remotePane': 'main' };
  f.control.attach(workspace, f.userData);
  await f.settings.update('remoteEnabled', true); await f.control.refresh(); await tick(); f.started[0]!.health(true);
  await f.control.awayAction('start', true); assert.equal(f.control.away.enabled, true);
  f.control.attach(workspace, f.userData + '/missing');
  assert.equal(f.control.away.enabled, false); assert.equal(f.control.away.snapshot().recent.length, 0);
  await assert.rejects(f.control.awayAction('start', true), /blocked/);
  f.control.stop(); assert.equal(f.control.away.enabled, false);
});

test('calendar routines, the agenda and a full mission run through Telegram with one-tap decisions and verified evidence', async () => {
  const replies = [
    'Plan ready.\n```json\n{"steps":[{"title":"Write the fix","instructions":"Fix the bound.","verify":"node -e \\"process.exit(0)\\""}],"finalVerify":"node -e \\"0\\""}\n```',
    'Fixed the bound.\nSTEP RESULT: done',
  ];
  const prompts: string[] = [];
  const f = await fixture({}, { openRepository: () => {}, routineSession: task => ({
    workspace: { chats: () => [], create: () => undefined, send: async () => {}, handle: async () => {} },
    observe: () => ({ dispose() {} }), dispose() {},
    run: async () => { prompts.push(task.prompt); const reply = replies.shift(); if (!reply) throw new Error('no reply'); return reply; },
  }) });
  const phone = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
  f.stored.set(TELEGRAM_TOKEN_KEY, 'saved-token');
  f.control.attach(undefined, f.userData); await f.control.allowCurrentFolder();
  const repository = f.control.repositories.list()[0]!.name;
  await f.settings.update('remoteEnabled', true); await f.control.refresh(); await tick(); await tick();
  assert.equal(f.control.connected, true);
  const deliver = (name: string, args: string) => f.started.at(-1)!.deliver({ kind: 'command', from: phone, name, args });
  const last = () => { const message = f.sent.filter(item => item.kind === 'text').at(-1); return message && 'text' in message ? message.text : ''; };

  await deliver('routine', `create brief weekdays@08:00@UTC ${repository} -- Summarize yesterday's commits. Make no changes.`);
  assert.match(last(), /Created brief: weekdays 08:00 UTC; first run/);
  await deliver('routine', 'notify brief changes'); assert.match(last(), /only meaningful changes/);
  await deliver('agenda', '168'); assert.match(last(), /Agenda for the next 168h[\s\S]*brief \(/);
  await deliver('email', ''); assert.match(last(), /not set up/);
  await deliver('routine', 'deliver brief telegram,email'); assert.match(last(), /No verified email address/);

  await deliver('mission', `new fix ${repository} -- Fix the pagination bug.\n- Tests pass`);
  assert.match(last(), /Mission fix created/);
  await f.control.missions.tick(); await tick();
  assert.match(prompts[0]!, /Planning is read-only/);
  const ask = f.sent.filter(item => item.kind === 'ask').at(-1) as Extract<Outbound, { kind: 'ask' }>;
  assert.match(ask.text, /Mission fix needs you \(plan[\s\S]*Verify: `node -e "process.exit\(0\)"`/);
  assert.deepEqual(ask.choices.map(choice => choice.label), ['Approve plan', 'Re-plan', 'Abort']);
  await f.started.at(-1)!.deliver({ kind: 'choice', from: { ...phone, userId: '7', chatId: '7' }, token: ask.choices[0]!.token, id: 'stranger' });
  assert.equal(f.control.missions.find('fix').state, 'awaiting', 'a stranger cannot approve');
  await f.started.at(-1)!.deliver({ kind: 'choice', from: phone, token: ask.choices[0]!.token, id: 'owner' });
  const resolved = f.sent.filter(item => item.kind === 'resolve').at(-1) as Extract<Outbound, { kind: 'resolve' }>;
  assert.match(resolved.text, /plan approved/);
  await f.control.missions.tick(); await f.control.missions.tick(); await tick();
  assert.match(prompts[1]!, /Current step 1: Write the fix/);
  const mission = f.control.missions.find('fix');
  assert.equal(mission.state, 'done'); assert.equal(mission.verdict, 'verified');
  assert.ok(f.sent.some(item => item.kind === 'text' && /Mission fix: done \(verified\)[\s\S]*✓ 1\. Write the fix: verified/.test(item.text)), 'the outcome report reaches Telegram');
  await deliver('decisions', ''); assert.match(last(), /Nothing is waiting/);
  const snapshot = f.control.routinesSnapshot();
  assert.equal(snapshot.missions![0]!.verdict, 'verified'); assert.equal(snapshot.routines[0]!.every, 'weekdays 08:00 UTC'); assert.equal(snapshot.routines[0]!.notify, 'changes');
  f.control.stop();
});

test('the session workdir: a mission runs in the branch worktree it names, and a folder outside the repository is refused before any session', async context => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-session-workdir-'))); context.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'); const worktree = join(repo, '.tmp', 'branch'); const away = join(root, 'away'); const outside = join(root, 'outside');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test');
  await writeFile(join(repo, 'README.md'), 'base\n'); git('add', '-A'); git('-c', 'core.hooksPath=.no-hooks', 'commit', '-q', '-m', 'base');
  git('worktree', 'add', '-q', '-b', 'FT-x-HA', worktree); git('worktree', 'add', '-q', '-b', 'FT-away-HA', away); execFileSync('git', ['init', '-q', outside]);
  const sessions: string[] = [];
  const f = await fixture({}, { openRepository: () => {}, routineSession: (task, path) => (sessions.push(path), {
    workspace: { chats: () => [], create: () => undefined, send: async () => {}, handle: async () => {} },
    observe: () => ({ dispose() {} }), dispose() {}, run: async () => `No plan for ${task.name}.`,
  }) });
  context.after(() => f.control.stop());
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
  f.stored.set(TELEGRAM_TOKEN_KEY, 'saved-token');
  f.control.attach(undefined, repo); await f.control.allowCurrentFolder();
  const repository = f.control.repositories.list()[0]!;
  await f.settings.update('remoteEnabled', true); await f.control.refresh(); await tick(); await tick();
  const mission = (name: string, workdir: string) => f.control.missions.create({ name, repository: repository.name, repositoryPath: repository.path,
    objective: 'Inspect the README.', agent: 'codex', mode: 'ask', workdir });

  await mission('inside', worktree); await f.control.missions.tick();
  assert.deepEqual(sessions, [worktree], 'the turn runs in the branch worktree, not the approved root');
  await f.control.missions.abort('inside');

  await mission('outside', outside); await f.control.missions.tick();
  assert.deepEqual(sessions, [worktree], 'no session is created for a folder outside the repository');
  assert.match(f.control.missions.find('outside').decision?.text ?? '', /The worktree is not part of the approved repository/);

  await mission('away', away); await f.control.missions.tick();
  assert.deepEqual(sessions, [worktree], 'a registered worktree outside the approved folder gets no session either');
  assert.match(f.control.missions.find('away').decision?.text ?? '', /The worktree is not part of the approved repository/);
});

test('a background turn\'s usage and time join the outcome ledger of the Autopilot item whose mission ran it; the report goes to the phone and the pane', async context => {
  const copied: string[] = []; let chosen: string | undefined;
  const elsewhere = await mkdtemp(join(tmpdir(), 'jarvis-report-')); context.after(() => rm(elsewhere, { recursive: true, force: true }));
  const f = await fixture({}, { openRepository: () => {}, reportExport: { copy: async text => { copied.push(text); }, savePath: async () => chosen }, routineSession: () => ({
    workspace: { chats: () => [], create: () => undefined, send: async () => {}, handle: async () => {} },
    observe: () => ({ dispose() {} }), dispose() {}, run: async () => 'No plan this time.', usage: () => ({ inputTokens: 300, outputTokens: 40, windows: [{ label: '5h', usedPercent: 10 }] }),
  }) });
  context.after(() => f.control.stop());
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
  f.stored.set(TELEGRAM_TOKEN_KEY, 'saved-token');
  f.control.attach(undefined, f.userData); await f.control.allowCurrentFolder();
  const repository = f.control.repositories.list()[0]!;
  await f.settings.update('remoteEnabled', true); await f.control.refresh(); await tick(); await tick();
  const autopilot = await f.control.autopilots.define({ name: 'forms', repository: repository.name, endpoint: 'Forms work locally', acceptance: [],
    roadmap: '- [ ] Forms', playbook: '', agent: 'claude', fallbacks: [], mode: 'ask', rules: presetRules('balanced'),
    answerWithinHours: 0, whileWaiting: 'hold', digestHours: 0, destinations: ['telegram'], commit: false, limits: { ...DEFAULT_LIMITS } }, repository.path);
  const mission = await f.control.missions.create({ name: 'forms-1', repository: repository.name, repositoryPath: repository.path, objective: 'Build the forms.', agent: 'claude', mode: 'ask' });
  autopilot.items[0]!.mission = mission.id;
  await f.control.missions.tick();
  const plan = f.control.autopilots.find('forms').items[0]!.ledger?.steps.plan;
  assert.equal(plan?.turns, 1); assert.equal(plan?.inputTokens, 300); assert.equal(plan?.outputTokens, 40); assert.deepEqual(plan?.agents, ['claude']);
  assert.ok(plan!.ms >= 0);
  // The pane card shows the item's cost and the Autopilot total.
  const view = f.control.autopilotSnapshot().autopilots.find(item => item.name === 'forms')!;
  assert.match(view.items[0]!.cost ?? '', /^340 tokens · 1 turn · (<1|\d+) min agent time$/);
  assert.match(view.cost ?? '', /^340 tokens · 1 turn · /);

  // /autopilot report: the outcome report as Markdown on the phone.
  const phone = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  await f.started.at(-1)!.deliver({ kind: 'command', from: phone, name: 'autopilot', args: 'report forms' }); await tick();
  const sent = f.sent.filter(item => item.kind === 'text') as Extract<Outbound, { kind: 'text' }>[];
  const report = sent.find(item => item.format === 'markdown' && item.text.startsWith('# Autopilot forms: outcome report'));
  assert.ok(report, 'the report is sent as Markdown');
  assert.match(report!.text, /## Still open \(1\)\n- \*\*Forms\*\*: 340 tokens \(in 300 \/ out 40\) · 1 turn/);
  assert.match(report!.text, /waiting for you: 0 min/);
  assert.match(sent.at(-1)!.text, /^forms: outcome report sent\./);
  // The pane copies it, or saves it where you choose, but never inside the repository.
  const copiedReply = await f.control.autopilotAction({ action: 'report', name: 'forms', deliver: 'copy' });
  assert.equal(copiedReply.notice, 'Copied the outcome report of forms as Markdown.');
  assert.equal(copied[0], f.control.autopilots.outcome(f.control.autopilots.find('forms')));
  chosen = join(repository.path, 'docs', 'report.md');
  await assert.rejects(f.control.autopilotAction({ action: 'report', name: 'forms', deliver: 'save' }), /outside the repository/);
  assert.ok(!existsSync(chosen), 'nothing is written into the repository');
  chosen = undefined;
  assert.equal((await f.control.autopilotAction({ action: 'report', name: 'forms', deliver: 'save' })).notice, undefined, 'a cancelled dialog saves nothing');
  chosen = join(elsewhere, 'forms.md');
  assert.equal((await f.control.autopilotAction({ action: 'report', name: 'forms', deliver: 'save' })).notice, `Saved the outcome report of forms to ${chosen}.`);
  assert.match(await readFile(chosen, 'utf8'), /^# Autopilot forms: outcome report\n/);
});

/**
 * A real repository whose main checkout is dirty and on another branch than the Autopilot's: one commit (with a .gitignore),
 * the main checkout on feature/main, and an uncommitted change to README.md. The remote runs and is paired, so the owner
 * check passes; every agent turn is scripted, so no provider is reached. Cleanup stops the remote, then removes the folders.
 */
async function dirtyCheckout(context: { after(action: () => Promise<void>): void }, options: { gitignore?: string; tmp?: 'symlink' } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-autopilot-worktree-')));
  let stop = () => {};
  context.after(async () => { stop(); await rm(root, { recursive: true, force: true }); });
  const repo = join(root, 'repo'); const outside = join(root, 'outside');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const main = (...args: string[]) => git(repo, ...args);
  execFileSync('git', ['init', '-q', '-b', 'feature/main', repo]); main('config', 'user.email', 'test@example.com'); main('config', 'user.name', 'Test');
  // A missing hooks folder keeps your global Git hooks (post-checkout runs on worktree add) out of the test.
  main('config', 'core.hooksPath', join(root, '.no-hooks'));
  await writeFile(join(repo, '.gitignore'), options.gitignore ?? '.tmp/\n'); await writeFile(join(repo, 'README.md'), 'base\n');
  main('add', '-A'); main('commit', '-q', '-m', 'base');
  if (options.tmp === 'symlink') { await mkdir(outside); await symlink(outside, join(repo, '.tmp')); }
  await writeFile(join(repo, 'README.md'), 'base\nyour unfinished change\n');
  const sessions: string[] = [];
  const f = await fixture({}, { openRepository: () => {}, routineSession: (task, path) => (sessions.push(path), {
    workspace: { chats: () => [], create: () => undefined, send: async () => {}, handle: async () => {} },
    observe: () => ({ dispose() {} }), dispose() {}, run: async () => `No plan for ${task.name}.`,
  }) });
  stop = () => f.control.stop();
  const phone = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
  f.stored.set(TELEGRAM_TOKEN_KEY, 'saved-token');
  f.control.attach(undefined, repo); await f.control.allowCurrentFolder();
  const repository = f.control.repositories.list()[0]!.name;
  await f.settings.update('remoteEnabled', true); await f.control.refresh(); await tick(); await tick();
  const spec = (branch: string): NonNullable<AutopilotRequest['spec']> => ({ name: 'wt', repository, endpoint: 'The README describes the project.', acceptance: [],
    roadmap: '- [ ] Describe the project in the README', playbook: '', agent: 'codex', fallbacks: [], mode: 'ask', rules: presetRules('balanced'),
    answerWithinHours: DEFAULT_ANSWER_HOURS, whileWaiting: 'hold', digestHours: 6, destinations: ['telegram'], commit: true, branch, limits: { ...DEFAULT_LIMITS } });
  const before = { status: main('status', '--porcelain'), readme: await readFile(join(repo, 'README.md')) };
  /** The main checkout is exactly as you left it: same branch, same status byte for byte, nothing stashed, your change in place. */
  const unchanged = async () => {
    assert.equal(main('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature/main', 'the main checkout stays on its branch');
    assert.equal(main('status', '--porcelain'), before.status, 'the main checkout\'s status is byte-identical');
    assert.equal(main('stash', 'list'), '', 'nothing was stashed');
    assert.deepEqual(await readFile(join(repo, 'README.md')), before.readme, 'your uncommitted change is untouched');
  };
  const worktrees = () => main('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length));
  const branchExists = (branch: string) => { try { main('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`); return true; } catch { return false; } };
  const deliver = async (name: string, args: string) => { await f.started.at(-1)!.deliver({ kind: 'command', from: phone, name, args }); await f.control.bridge.flush(); };
  const texts = () => f.sent.flatMap(message => message.kind === 'text' ? [message.text] : []);
  return { f, repo, outside, git, main, spec, unchanged, worktrees, branchExists, deliver, texts, sessions, target: join(repo, '.tmp/autopilot-wt') };
}

test('Autopilot startWorktree: the sent settings are saved first, the run starts in a new worktree on its branch, and the dirty main checkout is untouched', async context => {
  const d = await dirtyCheckout(context);
  await d.f.control.autopilotAction({ action: 'save', spec: d.spec('FT-old-HA') });
  assert.equal(d.f.control.autopilots.find('wt').branch, 'FT-old-HA');
  const result = await d.f.control.autopilotAction({ action: 'startWorktree', name: 'wt', spec: d.spec('FT-x-HA') });
  assert.equal(result.problem, undefined);
  const autopilot = d.f.control.autopilots.find('wt');
  assert.equal(autopilot.branch, 'FT-x-HA', 'the sent settings were saved before starting, replacing the saved branch');
  assert.ok(existsSync(d.target), 'the worktree folder exists');
  assert.deepEqual(d.worktrees(), [d.repo, d.target]);
  assert.equal(d.git(d.target, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'FT-x-HA', 'the worktree is on the Autopilot\'s branch');
  assert.ok(!d.branchExists('FT-old-HA'), 'nothing was made from the replaced settings');
  assert.equal(autopilot.workdir, d.target, 'the run is bound to the new worktree');
  assert.equal(autopilot.state, 'running');
  assert.equal(result.notice, 'wt started in the worktree .tmp/autopilot-wt. Your main checkout is untouched. Jarvis reports on your channel.');
  assert.equal(result.checks?.name, 'wt');
  await d.unchanged();
  await d.f.control.autopilots.stop('wt');
  for (const path of d.sessions) assert.equal(path, d.target, 'any agent turn ran in the worktree');
});

test('Autopilot startWorktree refused (.tmp/ is not ignored): a problem and the readiness checks come back, no worktree is added, and the Autopilot stays a draft', async context => {
  const d = await dirtyCheckout(context, { gitignore: 'node_modules/\n' });
  const result = await d.f.control.autopilotAction({ action: 'startWorktree', name: 'wt', spec: d.spec('FT-x-HA') });
  assert.match(result.problem ?? '', /Add \.tmp\/ to \.gitignore first/);
  assert.equal(result.notice, undefined);
  assert.equal(result.checks?.name, 'wt');
  assert.equal(result.checks?.items.find(check => check.id === 'worktree')?.level, 'blocked', 'the checks still show the way out');
  assert.deepEqual(d.worktrees(), [d.repo], 'no worktree was added');
  assert.ok(!existsSync(join(d.repo, '.tmp')));
  assert.ok(!d.branchExists('FT-x-HA'), 'no branch was created');
  const autopilot = d.f.control.autopilots.find('wt');
  assert.equal(autopilot.state, 'draft'); assert.equal(autopilot.workdir, undefined);
  assert.deepEqual(d.sessions, [], 'no agent turn started');
  await d.unchanged();
});

test('Autopilot startWorktree refused (.tmp is a symlink out of the repository): nothing is created there and the main checkout is untouched', async context => {
  const d = await dirtyCheckout(context, { tmp: 'symlink' });
  const result = await d.f.control.autopilotAction({ action: 'startWorktree', name: 'wt', spec: d.spec('FT-x-HA') });
  assert.match(result.problem ?? '', /\.tmp\/autopilot-wt does not resolve inside the repository/);
  assert.deepEqual(d.worktrees(), [d.repo], 'no worktree was added');
  assert.ok(!existsSync(join(d.outside, 'autopilot-wt')), 'nothing was created in the folder the symlink points to');
  assert.ok(!d.branchExists('FT-x-HA'), 'no branch was created');
  assert.equal(d.f.control.autopilots.find('wt').state, 'draft');
  await d.unchanged();
});

test('/autopilot: start on a dirty main checkout points at /autopilot worktree, which starts in a new worktree and leaves the main checkout alone', async context => {
  const d = await dirtyCheckout(context);
  await d.f.control.autopilotAction({ action: 'save', spec: d.spec('FT-x-HA') });
  await d.deliver('autopilot', 'start wt');
  const refusal = d.texts().find(text => text.includes('Not ready')) ?? '';
  assert.match(refusal, /Working folder: 1 uncommitted change\(s\) in the main checkout, which is on feature\/main, not FT-x-HA/);
  assert.ok(refusal.includes('/autopilot worktree wt'), `the refusal names the way out: ${refusal}`);
  assert.equal(d.f.control.autopilots.find('wt').state, 'draft');
  assert.deepEqual(d.worktrees(), [d.repo]);
  await d.unchanged();

  await d.deliver('autopilot', 'worktree wt');
  const started = d.texts().find(text => text.startsWith('wt started in the worktree')) ?? '';
  assert.match(started, /^wt started in the worktree \.tmp\/autopilot-wt\. Your main checkout and its changes are untouched\./);
  const autopilot = d.f.control.autopilots.find('wt');
  assert.equal(autopilot.state, 'running'); assert.equal(autopilot.workdir, d.target);
  assert.deepEqual(d.worktrees(), [d.repo, d.target]);
  assert.equal(d.git(d.target, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'FT-x-HA');
  await d.unchanged();
  await d.f.control.autopilots.stop('wt');
});

test('a moved approved repository: the phone stays refused and cannot re-approve; the desktop re-approves it when its identity matches, and old jobs still refuse', async context => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-moved-approval-'))); context.after(() => rm(root, { recursive: true, force: true }));
  const remote = 'https://example.invalid/team/shop.git';
  const repository = async (folder: string, content: string) => {
    const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.no-hooks', ...args], { stdio: 'pipe' });
    execFileSync('git', ['init', '-q', '-b', 'main', folder], { stdio: 'pipe' });
    await writeFile(join(folder, 'README.md'), content); git('add', '-A'); git('commit', '-q', '-m', 'first'); git('remote', 'add', 'origin', remote);
  };
  const original = join(root, 'shop'); const moved = join(root, 'shop-moved'); const impostor = join(root, 'impostor');
  await repository(original, 'shop\n');
  // Same remote, another first commit: a different repository.
  await repository(impostor, 'another project\n');
  const opened: string[] = []; const sessions: string[] = [];
  const f = await fixture({}, { openRepository: path => { opened.push(path); }, routineSession: (task, path) => (sessions.push(path), {
    workspace: { chats: () => [], create: () => undefined, send: async () => {}, handle: async () => {} },
    observe: () => ({ dispose() {} }), dispose() {}, run: async () => `Ran ${task.name}.`,
  }) });
  context.after(() => f.control.stop());
  const phone = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
  f.stored.set(TELEGRAM_TOKEN_KEY, 'saved-token');
  await f.settings.update('remoteEnabled', true); await f.control.refresh(); await tick(); await tick();
  assert.equal(f.control.connected, true);
  const deliver = async (name: string, args: string) => { await f.started.at(-1)!.deliver({ kind: 'command', from: phone, name, args }); await f.control.bridge.flush(); };
  const last = () => { const message = f.sent.filter(item => item.kind === 'text').at(-1); return message && 'text' in message ? message.text : ''; };

  f.control.attach(undefined, original); await f.control.allowCurrentFolder();
  const approved = structuredClone(f.control.repositories.list()[0]);
  assert.ok(approved && approved.path === original && approved.identity, 'the approval records the Git identity');
  const name = approved.name;
  // An approval made before identities existed learns its identity when its folder is attached.
  delete (f.state.data.global.remoteRepositories as { identity?: string }[])[0]!.identity;
  f.control.attach(undefined, original); await f.control.repositoriesSettled();
  assert.equal(f.control.repositories.list()[0]!.identity, approved.identity, 'the identity is backfilled through the serialized queue');
  await f.control.routineAction({ action: 'create', name: 'nightly', every: '1d', prompt: 'Summarize the repository.', repository: name, agent: 'codex', mode: 'ask' });
  assert.equal(f.control.routines.find('nightly').repositoryPath, original);

  await rename(original, moved);

  // A different repository with the same remote gets no offer and cannot take the approval.
  f.control.attach(undefined, impostor);
  assert.equal((await f.control.sheet()).movedRepository, undefined);
  await assert.rejects(f.control.reapproveCurrentFolder(name), /Cannot re-approve/);

  f.control.attach(undefined, moved);
  const before = await f.control.sheet();
  assert.equal(before.currentRepository, '');
  assert.deepEqual(before.movedRepository, { name, from: original, to: moved }, 'the desktop sheet offers re-approval');
  await deliver('open', name); assert.match(last(), /moved or changed/); assert.deepEqual(opened, []);
  await deliver('mission', `new fix ${name} -- Fix the bug.`); assert.match(last(), /moved or changed/);
  assert.deepEqual(f.control.missions.list(), [], 'no mission is created for the moved repository');

  // Nothing from the phone can approve or re-approve a path.
  const unchanged = structuredClone(f.state.data.global.remoteRepositories);
  for (const [command, args] of [['reapprove', name], ['allow', ''], ['folders', ''], ['open', name]] as const) {
    await deliver(command, args);
    await f.control.repositoriesSettled();
    assert.deepEqual(f.state.data.global.remoteRepositories, unchanged, `/${command} changes no approval`);
  }

  await f.control.reapproveCurrentFolder(name);
  const after = await f.control.sheet();
  assert.equal(after.currentRepository, name);
  assert.equal(after.movedRepository, undefined, 'the offer is one-time');
  assert.deepEqual(f.control.repositories.list(), [{ ...approved, path: moved }], 'only the path changed');
  await deliver('open', name); assert.equal(last(), `Opened ${name}.`); assert.deepEqual(opened, [moved]);

  // A job recorded at the old path still refuses: it must be recreated for the re-approved folder.
  await f.control.routines.change('nightly', 'run'); await f.control.routines.tick();
  const run = f.control.routines.find('nightly').runs?.[0];
  assert.equal(run?.status, 'failed');
  assert.match(run?.summary ?? '', /approval changed/);
  assert.deepEqual(sessions, [], 'no agent session ran');
});

test('approval changes are serialized: a later revocation wins over a pending Allow, and a later Allow wins over a revocation', async context => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-revoke-order-'))); context.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'shop');
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.no-hooks', ...args], { stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '-b', 'main', folder], { stdio: 'pipe' });
  await writeFile(join(folder, 'README.md'), 'shop\n'); git('add', '-A'); git('commit', '-q', '-m', 'first'); git('remote', 'add', 'origin', 'https://example.invalid/team/shop.git');
  const f = await fixture({}, { openRepository: () => {} });
  context.after(() => f.control.stop());
  const approvedHere = () => f.control.repositories.list().filter(repo => repo.path === folder);

  f.control.attach(undefined, folder); await f.control.allowCurrentFolder();
  const name = approvedHere()[0]?.name;
  assert.ok(name && approvedHere()[0]!.identity, 'the folder is approved with its Git identity');

  // Allow is still awaiting Git when Revoke arrives: the later revocation must not be undone.
  const allowing = f.control.allowCurrentFolder();
  const revoking = f.control.revokeRepository(name);
  await Promise.all([allowing, revoking]); await f.control.repositoriesSettled();
  assert.deepEqual(approvedHere(), [], 'the later revocation wins');
  assert.equal(f.control.repositories.list().some(repo => repo.name === name), false);

  // The converse: a revocation followed by an Allow leaves the folder approved.
  await f.control.allowCurrentFolder();
  const again = approvedHere()[0]!.name;
  const revokingFirst = f.control.revokeRepository(again);
  const allowingLater = f.control.allowCurrentFolder();
  await Promise.all([revokingFirst, allowingLater]); await f.control.repositoriesSettled();
  assert.equal(approvedHere().length, 1, 'the later Allow wins');
  assert.ok(approvedHere()[0]!.identity);
});

test('an answer from the Yonder bridge takes the Telegram button path: the same record change, retired buttons, and repeats, other owners and phone checks refused', async () => {
  const phone = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  const gate = 'Gate: Review the J7 commits and answer one real gate from your phone';
  const host = async () => {
    const f = await fixture();
    f.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
    f.state.data.global.autopilots = [{ id: 'a1', name: 'j7', repository: 'jarvis', repositoryPath: f.userData, endpoint: 'Ship J7', acceptance: [], playbook: '', agent: 'claude', fallbacks: [], mode: 'auto',
      rules: presetRules('balanced'), answerWithinHours: 0, whileWaiting: 'hold', digestHours: 0, destinations: ['telegram'], commit: false, limits: { ...DEFAULT_LIMITS },
      owner: { userId: '42', chatId: '42' }, state: 'paused', hold: `Waiting for you: ${gate}`, seq: 1, endpointRounds: 0, usedMs: 0, createdAt: 1, updatedAt: 1, changes: 0, log: [], escalated: [],
      items: [{ id: 'i1', text: gate, kind: 'gate', state: 'waiting', source: 'roadmap', passes: 0, retries: 0, extended: 0 }],
      decisions: [{ id: 'd1', kind: 'gate', item: 'i1', text: gate, options: ['done', 'skip'], createdAt: 1, stop: true }] }];
    f.stored.set(TELEGRAM_TOKEN_KEY, 'saved-token');
    await f.settings.update('remoteEnabled', true); await f.control.refresh(); await tick(); await tick();
    assert.equal(f.control.connected, true);
    const ask = f.sent.find(item => item.kind === 'ask' && item.key === 'autopilot:d1') as Extract<Outbound, { kind: 'ask' }>;
    assert.deepEqual(ask.choices.map(choice => choice.label), ['Done, continue', 'Skip'], 'Telegram sent the gate with its buttons');
    return { ...f, ask, tap: (token: string, id: string) => f.started.at(-1)!.deliver({ kind: 'choice', from: phone, token, id }) };
  };
  // Timestamps and each fixture's own folder aside, the Autopilot record must end up exactly as a button tap leaves it.
  const record = (f: { state: JsonFile<DesktopState> }) => JSON.stringify(f.state.data.global.autopilots, (key, value) => ['at', 'endedAt', 'updatedAt', 'repositoryPath'].includes(key) ? undefined : value);

  const button = await host(); const bridge = await host();
  try {
    await button.tap(button.ask.choices[0]!.token, 'tap'); await tick();
    assert.match((button.sent.filter(item => item.kind === 'resolve').at(-1) as Extract<Outbound, { kind: 'resolve' }>).text, /gate passed/);
    assert.equal(await bridge.control.decideFromBridge('d1', 'DONE'), 'j7: gate passed; continuing.');
    await tick();
    assert.equal(record(bridge), record(button), 'the bridge answer changes the record exactly as the button did');
    const autopilot = (bridge.state.data.global.autopilots as { decisions: unknown[]; hold?: string; items: { state: string; note?: string }[]; log: { text: string }[] }[])[0]!;
    assert.deepEqual([autopilot.decisions, autopilot.hold, autopilot.items[0]!.state, autopilot.items[0]!.note], [[], undefined, 'done', 'Opened by you.']);
    assert.match(autopilot.log.at(-1)!.text, /^You chose "Done, continue" for: Gate: Review/);
    // The question's message on the phone shows the outcome and its buttons are retired, as after a tap.
    assert.deepEqual(bridge.sent.filter(item => item.kind === 'resolve'), [{ kind: 'resolve', key: 'autopilot:d1', text: 'j7: gate passed; continuing.\n(Answered from the Yonder bridge.)' }]);
    await bridge.tap(bridge.ask.choices[1]!.token, 'late-tap');
    // A retired button is refused as Telegram refuses one after a tap; nothing is answered again.
    assert.deepEqual(bridge.sent.at(-1), { kind: 'ack', id: 'late-tap', text: 'This request is no longer waiting.' });

    const before = record(bridge);
    await assert.rejects(bridge.control.decideFromBridge('d1', 'skip'), /^Error: No Autopilot decision d1 is waiting: it was answered already/, 'a repeated answer is refused');
    await assert.rejects(button.control.decideFromBridge('d1', 'done'), /No Autopilot decision d1 is waiting/, 'an answer after a tap is refused');
    await assert.rejects(bridge.control.decideFromBridge('ffffffff', 'done'), /No Autopilot decision ffffffff is waiting/);
    assert.equal(record(bridge), before, 'a refused answer changes nothing');
  } finally { button.control.stop(); bridge.control.stop(); }

  const other = await host();
  try {
    await assert.rejects(other.control.decideFromBridge('d1', 'finish'), /Choose one of: done, skip\./, 'an option the gate does not offer');
    other.state.data.global.remotePairing = { userId: '7', chatId: '7', pairedAt: 0 };
    await assert.rejects(other.control.decideFromBridge('d1', 'done'), /it is not yours/, 'only the paired owner of the Autopilot answers');
    other.state.data.global.remotePairing = { userId: '42', chatId: '42', pairedAt: 0 };
    await other.control.autopilotAction({ action: 'ping' });
    const ping = (other.control as unknown as { phone: { id: string } }).phone.id;
    await assert.rejects(other.control.decideFromBridge(ping, 'continue'), /No Autopilot decision ping-/, 'a phone check is answered only on the phone');
    assert.equal(other.control.autopilotSnapshot().phone?.answeredAt, undefined);
    assert.equal((other.state.data.global.autopilots as { decisions: unknown[] }[])[0]!.decisions.length, 1, 'refused answers leave the gate waiting');
    await other.tap(other.ask.choices[0]!.token, 'tap');
    assert.match((other.sent.filter(item => item.kind === 'resolve').at(-1) as Extract<Outbound, { kind: 'resolve' }>).text, /gate passed/, 'its Telegram buttons still work');
  } finally { other.control.stop(); }
});
