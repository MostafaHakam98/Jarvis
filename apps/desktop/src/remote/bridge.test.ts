import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Answer } from '../../../vscode/src/agents/types.js';
import type { RemoteRequest } from '../../../vscode/src/chat.js';
import type { RemoteChat } from '../../../vscode/src/workspace.js';
import type { Turn } from '../turns.js';
import { chunks, MAX_VOICE_SECONDS, PAIRING_MS, RATE_LIMIT, RemoteBridge, STATUS_EVERY_MS, type AuditEvent, type BridgeOptions, type Pairing, type RemoteWorkspace } from './bridge.js';
import type { Inbound, Outbound, Sender } from './types.js';
import { TELEGRAM_CAPABILITIES } from './telegram.js';
import type { ReplyPolicy } from './replies.js';

const me: Sender = { channel: 'telegram', userId: '42', chatId: '42', name: '@me' };
const stranger: Sender = { channel: 'telegram', userId: '7', chatId: '7' };
const text = (value: string, from = me): Inbound => ({ kind: 'text', from, text: value });
const command = (name: string, args = '', from = me): Inbound => ({ kind: 'command', from, name, args });

test('paired phone queue recovery requires fresh, chat-bound retry confirmation and passes the current ceiling', async () => {
  const f = fixture(); f.panes.set('/work/shop', 'main');
  const items = [{ id: 'e1', text: 'Interrupted task', attachments: ['notes.md'], interrupted: true }];
  const recovered: unknown[] = [];
  f.workspace.queue = () => items;
  f.workspace.recover = async (...args) => { recovered.push(args); };
  await f.bridge.inbound(command('queue', '', stranger));
  assert.equal(f.sent.length, 0, 'unpaired users cannot read recovered prompts');
  await f.bridge.inbound(command('queue'));
  assert.match(f.texts().at(-1)!, /INTERRUPTED/);
  await f.bridge.inbound(command('queue', 'retry e1'));
  const token = /\/queue confirm ([a-f0-9]+)/.exec(f.texts().at(-1)!)![1]!;
  assert.equal(recovered.length, 0);
  await f.bridge.inbound(command('queue', `confirm ${token}`));
  assert.deepEqual(recovered, [['main', 'retry', 'e1', 'ask']]);
  await f.bridge.inbound(command('queue', `confirm ${token}`));
  assert.match(f.texts().at(-1)!, /expired/);
  await f.bridge.inbound(command('queue', 'resume'));
  assert.deepEqual(recovered.at(-1), ['main', 'resume', undefined, 'ask']);
  await f.bridge.inbound(command('queue', 'retry e1'));
  const expired = /\/queue confirm ([a-f0-9]+)/.exec(f.texts().at(-1)!)![1]!;
  f.advance(61_000);
  await f.bridge.inbound(command('queue', `confirm ${expired}`));
  assert.match(f.texts().at(-1)!, /expired/);
  await f.bridge.inbound(command('queue', 'retry e1'));
  const changed = /\/queue confirm ([a-f0-9]+)/.exec(f.texts().at(-1)!)![1]!;
  items[0]!.text = 'Changed on desktop';
  await f.bridge.inbound(command('queue', `confirm ${changed}`));
  assert.match(f.texts().at(-1)!, /request changed/);
  await f.bridge.inbound(command('queue', 'retry e1'));
  const disconnected = /\/queue confirm ([a-f0-9]+)/.exec(f.texts().at(-1)!)![1]!;
  f.bridge.attach(f.workspace, '/work/shop');
  await f.bridge.inbound(command('queue', `confirm ${disconnected}`));
  assert.match(f.texts().at(-1)!, /expired/);
  await f.bridge.inbound(command('queue', 'remove e1'));
  assert.deepEqual(recovered.at(-1), ['main', 'remove', 'e1', 'ask']);
  f.workspace.queue = () => { throw new Error('Saved work could not be read; it was preserved.'); };
  await f.bridge.inbound(command('queue'));
  assert.match(f.texts().at(-1)!, /could not be read/);
});

function fixture(options: { accounts?: BridgeOptions['accounts']; paired?: boolean; ceiling?: 'ask' | 'auto'; send?(message: Outbound): Promise<void>; speech?: BridgeOptions['speech']; confirmVoice?: boolean; replies?: BridgeOptions['replies']; replyPolicy?: () => ReplyPolicy; notifyLocal?: () => boolean; reminderMinutes?: () => number } = {}) {
  const sent: Outbound[] = [];
  const audit: AuditEvent[] = [];
  let pairing: Pairing | undefined = options.paired === false ? undefined : { userId: '42', chatId: '42', name: '@me', pairedAt: 0 };
  const panes = new Map<string, string>();
  let now = 1_000_000;
  const tasks: { at: number; run: () => void }[] = [];
  const chats: RemoteChat[] = [{ id: 'main', title: 'Chat 1', busy: false, waiting: false, queued: 0 }];
  const calls: { kind: string; paneId: string; text?: string; request?: RemoteRequest; message?: unknown }[] = [];
  let refuse: string | undefined;
  const workspace: RemoteWorkspace = {
    chats: () => chats,
    create: title => { if (chats.length >= 8) return undefined; const id = `pane${chats.length}`; chats.push({ id, title, busy: false, waiting: false, queued: 0 }); return id; },
    send: async (paneId, value, request) => { if (refuse) throw new Error(refuse); calls.push({ kind: 'send', paneId, text: value, request }); },
    handle: async (paneId, message) => { calls.push({ kind: message.type, paneId, message }); const target = chats.find(chat => chat.id === paneId); if (target && message.type === 'agent') target.agent = message.agent; if (target && message.type === 'mode') target.mode = message.mode; },
  };
  const bridge = new RemoteBridge({
    adapter: { channel: 'telegram', capabilities: TELEGRAM_CAPABILITIES, start: async () => {}, send: async (_to, message) => { await options.send?.(message); sent.push(message); } },
    store: { pairing: () => pairing, setPairing: value => { pairing = value; }, remotePane: folder => panes.get(folder), setRemotePane: (folder, id) => { if (id) panes.set(folder, id); else panes.delete(folder); } },
    ceiling: () => options.ceiling ?? 'ask', audit: event => audit.push(event), ...(options.accounts ? { accounts: options.accounts } : {}),
    ...(options.notifyLocal ? { notifyLocal: options.notifyLocal } : {}),
    ...(options.reminderMinutes ? { reminderMinutes: options.reminderMinutes } : {}),
    now: () => now, schedule: (run, ms) => { const task = { at: now + ms, run }; tasks.push(task); return () => { const index = tasks.indexOf(task); if (index >= 0) tasks.splice(index, 1); }; },
    ...(options.speech ? { speech: options.speech } : {}), confirmVoice: () => options.confirmVoice ?? false,
    ...(options.replies ? { replies: options.replies } : {}), ...(options.replyPolicy ? { replyPolicy: options.replyPolicy } : {}),
  });
  bridge.attach(workspace, '/work/shop');
  const texts = () => sent.filter(message => message.kind === 'text').map(message => (message as { text: string }).text);
  return {
    bridge, sent, audit, chats, calls, panes, texts, workspace,
    get pairing() { return pairing; },
    advance(ms: number) { now += ms; for (const task of tasks.filter(item => item.at <= now)) { tasks.splice(tasks.indexOf(task), 1); task.run(); } },
    refuse(message: string | undefined) { refuse = message; },
    turn: (paneId: string, via: string | null = 'telegram'): Turn => ({ paneId, userId: 'e1', text: 'Run the tests', title: 'Phone', startedAt: now, ...(via ? { via } : {}) }),
  };
}

test('pairing accepts only the current one-time code, from a private chat, once', async () => {
  const f = fixture({ paired: false });
  await f.bridge.inbound(command('start', '123456'));
  assert.equal(f.pairing, undefined, 'no code was asked for on the desktop');
  const code = f.bridge.startPairing().value;
  await f.bridge.inbound(command('start', code === '000000' ? '111111' : '000000'));
  await f.bridge.inbound(text(code));
  await f.bridge.inbound(command('start', code, { ...me, chatId: '-100' }));
  await f.bridge.inbound(command('start', '你好世界你好'));
  assert.equal(f.pairing, undefined, 'wrong code, plain text and group chats do not pair');
  assert.deepEqual(f.sent, [], 'and get no reply');
  await f.bridge.inbound(command('start', code));
  const paired = f.bridge.pairing;
  assert.deepEqual(paired && [paired.userId, paired.chatId, paired.name], ['42', '42', '@me']);
  assert.match(f.texts()[0]!, /^Paired with Jarvis/);
  assert.equal(f.bridge.pairingCode, undefined, 'the code is used up');
  assert.ok(f.audit.some(event => event.event === 'paired'));

  const late = fixture({ paired: false });
  const old = late.bridge.startPairing().value;
  late.advance(PAIRING_MS + 1);
  await late.bridge.inbound(command('start', old));
  assert.equal(late.pairing, undefined, 'codes expire after 10 minutes');
});

test('after pairing, strangers and ignored kinds get no reply; the paired phone is told what works', async () => {
  const f = fixture();
  await f.bridge.inbound(text('rm -rf /', stranger));
  await f.bridge.inbound(command('status', '', stranger));
  await f.bridge.inbound({ kind: 'ignored', from: stranger, reason: 'unsupported' });
  await f.bridge.inbound({ kind: 'ignored', from: me, reason: 'forward' });
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.calls, []);
  await f.bridge.inbound({ kind: 'ignored', from: me, reason: 'unsupported' });
  assert.match(f.texts()[0]!, /Send text, a voice note, a photo/);
  assert.ok(f.audit.every(event => !('text' in event)), 'the audit log never carries message text');
});

test('a request opens the Phone chat once, without full access, and later requests reuse it', async () => {
  const f = fixture({ ceiling: 'auto' });
  await f.bridge.inbound(text('Run the tests'));
  assert.deepEqual(f.calls[0], { kind: 'send', paneId: 'pane1', text: 'Run the tests', request: { via: 'telegram', modeCeiling: 'auto' } });
  assert.equal(f.chats[1]!.title, 'Phone');
  f.chats[1]!.busy = true;
  await f.bridge.inbound(text('Then lint'));
  assert.equal(f.calls[1]!.paneId, 'pane1');
  assert.match(f.texts().at(-1)!, /^Queued/);
  f.refuse('The queue is full (10 requests).');
  await f.bridge.inbound(text('One more')); await new Promise(resolve => setImmediate(resolve));
  assert.match(f.texts().at(-1)!, /queue is full/, 'a refused request is explained');
  assert.deepEqual(f.audit.filter(event => event.event === 'request').map(event => event.length), [13, 9, 8], 'only the length is logged');

  const none = fixture();
  none.bridge.attach(undefined, undefined);
  await none.bridge.inbound(text('Hello'));
  assert.match(none.texts()[0]!, /No project folder/);
  const full = fixture();
  while (full.chats.length < 8) full.chats.push({ id: `x${full.chats.length}`, title: 'Other', busy: false, waiting: false, queued: 0 });
  await full.bridge.inbound(text('Hello'));
  assert.match(full.texts()[0]!, /most chats/);
});

test('commands: help, status, chats, use, new, stop and unknown', async () => {
  const f = fixture();
  await f.bridge.inbound(command('status'));
  assert.match(f.texts().at(-1)!, /No phone chat yet/);
  await f.bridge.inbound(text('Start'));
  f.chats[1]!.waiting = true; f.chats[1]!.agent = 'codex'; f.chats[1]!.queued = 2;
  await f.bridge.inbound(command('status'));
  assert.match(f.texts().at(-1)!, /Folder: \/work\/shop\nChat: Phone \(codex\), waiting for you\nQueued requests: 2\nChanges: each change asks first/);
  await f.bridge.inbound(command('chats'));
  assert.match(f.texts().at(-1)!, /1\. Chat 1, idle\n2\. Phone, waiting for you \(phone chat\)/);
  await f.bridge.inbound(command('use', '1'));
  assert.equal(f.panes.get('/work/shop'), 'main');
  await f.bridge.inbound(command('use', '9'));
  assert.match(f.texts().at(-1)!, /Choose a number/);
  await f.bridge.inbound(command('new'));
  await f.bridge.inbound(command('stop'));
  assert.deepEqual(f.calls.slice(1).map(call => [call.kind, call.paneId]), [['newConversation', 'main'], ['stop', 'main']]);
  await f.bridge.inbound(command('help'));
  assert.match(f.texts().at(-1)!, /\/status/);
  await f.bridge.inbound(command('sudo'));
  assert.match(f.texts().at(-1)!, /Unknown command/);
});

test('only phone turns are reported: one status line, edited at most every 3 seconds, then the answer', async () => {
  const f = fixture();
  await f.bridge.turn({ type: 'started', turn: f.turn('main', null) });
  assert.equal(f.sent.length, 0, 'desktop requests are not sent to the phone');
  const turn = f.turn('pane1');
  await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'status', turn, text: 'Thinking…' });
  await f.bridge.turn({ type: 'status', turn, text: 'Running npm test…' });
  await f.bridge.turn({ type: 'status', turn, text: 'Editing login.ts…' });
  assert.deepEqual(f.sent.map(message => message.kind), ['status'], 'edits within 3 seconds wait');
  f.advance(STATUS_EVERY_MS);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.sent.at(-1), { kind: 'status', key: 'status:pane1:e1', text: 'Working: Editing login.ts…' }, 'only the latest status is sent');
  await f.bridge.turn({ type: 'notice', turn, text: 'Enhancing took too long, so your words were sent as written.', tone: 'info' });
  f.advance(5000);
  await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['All tests pass.'], summary: 'Done in 8s' });
  assert.deepEqual(f.sent.slice(-3), [
    { kind: 'text', text: 'Enhancing took too long, so your words were sent as written.' },
    { kind: 'status', key: 'status:pane1:e1', text: 'Done in 8s (chat "Phone").' },
    { kind: 'text', text: 'All tests pass.', format: 'markdown' },
  ]);
  await f.bridge.turn({ type: 'started', turn: { ...turn, userId: 'e2' } });
  await f.bridge.turn({ type: 'finished', turn: { ...turn, userId: 'e2' }, outcome: 'failed', replies: [], error: 'You hit your limit.' });
  assert.equal(f.texts().at(-1), 'Failed: You hit your limit.');
  await f.bridge.turn({ type: 'finished', turn, outcome: 'stopped', replies: [] });
  assert.match(f.texts().at(-1)!, /^Stopped/);
});

test('long answers are split at line breaks into at most three messages, longer ones arrive as answer.md', async () => {
  assert.deepEqual(chunks('short'), ['short']);
  const two = chunks(`${'a'.repeat(3000)}\n\n${'b'.repeat(3000)}`)!;
  assert.deepEqual(two.map(part => part.length), [3000, 3000]);
  assert.equal(chunks('word '.repeat(2500)), undefined, 'more than three messages');
  const f = fixture();
  const turn = f.turn('pane1');
  await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['line\n'.repeat(3000)] });
  const file = f.sent.at(-1);
  assert.ok(file?.kind === 'file' && file.name === 'answer.md' && file.bytes.length > 10_000 && /full answer is attached/.test(file.caption ?? ''));
});

test('approvals: buttons answer the chat once, the desktop answer and stale buttons are handled', async () => {
  const f = fixture();
  const turn = f.turn('pane1');
  await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'ask', turn, id: 'e5', ask: { kind: 'permission', title: 'Run npm test', detail: 'in /work/shop', canAlways: true } });
  const ask = f.sent.at(-1);
  assert.ok(ask?.kind === 'ask');
  assert.equal(ask.text, 'Approval needed\nRun npm test\nin /work/shop');
  assert.deepEqual(ask.choices.map(choice => choice.label), ['Allow', 'Deny'], 'no "Always" from the phone');
  await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[0]!.token, id: 'q1' });
  assert.deepEqual(f.sent.at(-1), { kind: 'ack', id: 'q1' });
  assert.deepEqual(f.calls.at(-1), { kind: 'answer', paneId: 'pane1', message: { type: 'answer', id: 'e5', answer: { kind: 'permission', decision: 'allow' } } });
  await f.bridge.turn({ type: 'askResolved', turn, id: 'e5', state: 'answered', answer: { kind: 'permission', decision: 'allow' } });
  assert.deepEqual(f.sent.at(-1), { kind: 'resolve', key: 'ask:pane1:e5', text: 'Approval needed\nRun npm test\nin /work/shop\n\nYour answer: Allowed' });
  await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[1]!.token, id: 'q2' });
  assert.deepEqual(f.sent.at(-1), { kind: 'ack', id: 'q2', text: 'This request is no longer waiting.' });
  assert.equal(f.calls.filter(call => call.kind === 'answer').length, 1);
  await f.bridge.inbound({ kind: 'choice', from: stranger, token: ask.choices[0]!.token, id: 'q3' });
  assert.notDeepEqual(f.sent.at(-1), { kind: 'ack', id: 'q3' }, 'strangers cannot press buttons');

  await f.bridge.turn({ type: 'ask', turn, id: 'e6', ask: { kind: 'plan', plan: 'Step 1\nStep 2' } });
  await f.bridge.turn({ type: 'askResolved', turn, id: 'e6', state: 'answered', answer: { kind: 'plan', approve: true } });
  assert.match((f.sent.at(-1) as { text: string }).text, /Answered on the desktop: Approved$/);
  await f.bridge.turn({ type: 'ask', turn, id: 'e7', ask: { kind: 'plan', plan: 'x'.repeat(5000) } });
  assert.ok(f.sent.at(-2)?.kind === 'file', 'a long plan is attached as plan.md');
  await f.bridge.turn({ type: 'askResolved', turn, id: 'e7', state: 'expired' });
  assert.match((f.sent.at(-1) as { text: string }).text, /No longer waiting/);
  await f.bridge.turn({ type: 'ask', turn: f.turn('main', null), id: 'e8', ask: { kind: 'permission', title: 'Desktop', canAlways: true } });
  assert.notEqual((f.sent.at(-1) as { text?: string }).text, 'Approval needed\nDesktop', 'asks of desktop requests stay on the desktop');
});

test('questions: single choice, multiple choice with Done, and Other typed as the next message', async () => {
  const f = fixture();
  const turn = f.turn('pane1');
  await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'ask', turn, id: 'e9', ask: { kind: 'questions', questions: [
    { question: 'Which database?', header: 'DB', options: [{ label: 'Postgres', description: 'Relational' }, { label: 'SQLite' }], multiSelect: false },
    { question: 'Which checks?', options: [{ label: 'Lint' }, { label: 'Tests' }], multiSelect: true },
    { question: 'Branch name?', options: [{ label: 'main' }], multiSelect: false },
  ] } });
  const asks = f.sent.filter(message => message.kind === 'ask') as Extract<Outbound, { kind: 'ask' }>[];
  assert.equal(asks.length, 3, 'one message per question');
  assert.equal(asks[0]!.text, 'DB: Which database?\nPostgres: Relational');
  assert.deepEqual(asks[1]!.choices.map(choice => choice.label), ['Lint', 'Tests', 'Other…', 'Done']);
  const press = (choices: { label: string; token: string }[], label: string) => f.bridge.inbound({ kind: 'choice', from: me, token: choices.find(choice => choice.label === label)!.token, id: 'x' });
  await press(asks[0]!.choices, 'SQLite');
  await press(asks[1]!.choices, 'Lint');
  await press(asks[1]!.choices, 'Tests');
  const toggled = f.sent.filter(message => message.kind === 'ask').at(-1) as Extract<Outbound, { kind: 'ask' }>;
  assert.deepEqual(toggled.choices.slice(0, 2).map(choice => choice.label), ['✓ Lint', '✓ Tests'], 'choices are ticked in place');
  await press(toggled.choices, 'Done');
  assert.equal(f.calls.filter(call => call.kind === 'answer').length, 0, 'waits for every question');
  await press(asks[2]!.choices, 'Other…');
  assert.match(f.texts().at(-1)!, /Type your answer to: Branch name\?/);
  await f.bridge.inbound(text('feature/login'));
  const answer = f.calls.at(-1)!.message as { answer: Answer };
  assert.deepEqual(answer.answer, { kind: 'questions', answers: ['SQLite', 'Lint, Tests', 'feature/login'] });
  assert.equal(f.calls.filter(call => call.kind === 'send').length, 0, 'the typed answer was not sent as a request');
});

test('more than 20 messages a minute are dropped with one warning', async () => {
  const f = fixture();
  for (let index = 0; index < RATE_LIMIT + 5; index++) await f.bridge.inbound(command('help'));
  assert.equal(f.texts().filter(value => /Too many messages/.test(value)).length, 1);
  assert.equal(f.texts().filter(value => /\/status/.test(value)).length, RATE_LIMIT);
  f.advance(60_000);
  await f.bridge.inbound(command('help'));
  assert.match(f.texts().at(-1)!, /\/status/, 'and accepted again a minute later');
});

test('fast turns preserve Telegram message order even when the first API request is slow', async () => {
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const delivering: string[] = [];
  const f = fixture({ send: async message => { delivering.push(message.kind); await slow; } });
  const turn = f.turn('pane1');
  // The production watcher emits without awaiting delivery, just like this burst.
  const burst = Promise.all([
    f.bridge.turn({ type: 'started', turn }),
    f.bridge.turn({ type: 'ask', turn, id: 'permission', ask: { kind: 'permission', title: 'Run tests', canAlways: true } }),
    f.bridge.turn({ type: 'askResolved', turn, id: 'permission', state: 'answered', answer: { kind: 'permission', decision: 'allow' } }),
    f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['Passed.'] }),
  ]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(delivering, ['status'], 'later updates wait for the first message ID');
  release(); await burst;
  assert.deepEqual(f.sent.map(message => message.kind), ['status', 'ask', 'resolve', 'status', 'text']);
  const ask = f.sent[1] as Extract<Outbound, { kind: 'ask' }>;
  await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[0]!.token, id: 'late' });
  assert.deepEqual(f.sent.at(-1), { kind: 'ack', id: 'late', text: 'This request is no longer waiting.' });
});

test('changing folders invalidates queued turn events and approval tokens', async () => {
  const f = fixture();
  const turn = f.turn('pane1');
  await f.bridge.turn({ type: 'ask', turn, id: 'p', ask: { kind: 'permission', title: 'Edit', canAlways: true } });
  const ask = f.sent.at(-1) as Extract<Outbound, { kind: 'ask' }>;
  const queued = f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['Old folder reply'] });
  f.bridge.attach(undefined, undefined);
  await queued;
  assert.ok(!f.texts().includes('Old folder reply'));
  await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[0]!.token, id: 'stale' });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.sent.at(-1), { kind: 'ack', id: 'stale', text: 'This request is no longer waiting.' });
});

test('refine buttons map to the original, enhanced and cancel answers', async () => {
  for (const [label, send] of [['Send enhanced', 'refined'], ['Send as written', 'original'], ['Cancel', 'cancel']] as const) {
    const f = fixture();
    await f.bridge.turn({ type: 'ask', turn: f.turn('pane1'), id: 'r', ask: { kind: 'refine', original: 'Fix', refined: 'Fix login', by: 'Claude' } });
    const ask = f.sent.at(-1) as Extract<Outbound, { kind: 'ask' }>;
    await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices.find(choice => choice.label === label)!.token, id: label });
    assert.deepEqual(f.calls.at(-1)?.message, { type: 'answer', id: 'r', answer: { kind: 'refine', send } });
  }
});

/** A fake speech worker: content becomes words; a gate holds a note until released. */
function speech(options: { installed?: boolean; words?: Record<string, string>; fail?: string } = {}) {
  const heard: string[] = [];
  let release: () => void = () => {};
  let gate: Promise<void> | undefined;
  const engine: NonNullable<BridgeOptions['speech']> = {
    installed: async () => options.installed ?? true,
    transcribe: async audio => {
      const content = Buffer.from(audio).toString();
      heard.push(content);
      if (gate) await gate;
      if (options.fail) throw new Error(options.fail);
      return options.words?.[content] ?? content;
    },
  };
  return { engine, heard, hold() { gate = new Promise(resolve => { release = () => { gate = undefined; resolve(); }; }); }, release: () => release() };
}
const downloads: string[] = [];
const voice = (content: string, seconds = 5, from = me, wait?: Promise<void>): Inbound => ({ kind: 'voice', from, seconds, mimeType: 'audio/ogg',
  audio: async () => { if (wait) await wait; downloads.push(content); return Buffer.from(content); } });
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

test('a voice note is heard, echoed and sent as a voice request, in arrival order, without holding up text; strangers\' notes are never fetched', async () => {
  downloads.length = 0;
  const fake = speech({ words: { first: 'Run the tests', second: 'Then lint' } });
  const f = fixture({ speech: fake.engine });
  await f.bridge.inbound(voice('stranger note', 5, stranger));
  await settle();
  assert.deepEqual([downloads, f.sent, f.calls], [[], [], []], 'nothing from anyone else is downloaded or answered');

  fake.hold();
  let slow: () => void = () => {};
  await f.bridge.inbound(voice('first', 5, me, new Promise<void>(resolve => { slow = resolve; })));
  await f.bridge.inbound(voice('second', 3));
  await f.bridge.inbound(text('Typed while it listens'));
  assert.deepEqual(f.calls.map(call => call.text), ['Typed while it listens'], 'text does not wait for voice notes');
  slow(); await settle();
  assert.deepEqual(fake.heard, ['first'], 'one note at a time');
  fake.release(); await settle();
  assert.deepEqual(f.texts().filter(line => line.startsWith('Heard')), ['Heard: "Run the tests"', 'Heard: "Then lint"']);
  assert.deepEqual(f.calls.slice(1).map(call => [call.text, call.request]), [
    ['Run the tests', { via: 'telegram', modeCeiling: 'ask', voice: true }],
    ['Then lint', { via: 'telegram', modeCeiling: 'ask', voice: true }],
  ], 'requests keep the order the notes arrived in, marked as voice');
  assert.deepEqual(f.audit.filter(event => event.event === 'voice').map(event => event.length), [5, 3], 'only the duration is logged');
  assert.ok(f.audit.every(event => !JSON.stringify(event).includes('lint')), 'never what was said');
});

test('long notes are refused before downloading; failures, silence and a missing speech engine are explained', async () => {
  downloads.length = 0;
  const f = fixture({ speech: speech().engine });
  await f.bridge.inbound(voice('long', MAX_VOICE_SECONDS + 1)); await settle();
  assert.match(f.texts().at(-1)!, /up to 2 minutes work; this one is 2m 1s/);
  assert.deepEqual(downloads, [], 'a long note is never downloaded');

  const quiet = fixture({ speech: speech({ words: { hush: '' } }).engine });
  await quiet.bridge.inbound(voice('hush')); await settle();
  assert.match(quiet.texts().at(-1)!, /No words were heard/);
  const broken = fixture({ speech: speech({ fail: 'Local voice stopped.' }).engine });
  await broken.bridge.inbound(voice('note')); await settle();
  assert.match(broken.texts().at(-1)!, /^Could not transcribe the voice note\. Local voice stopped\./);
  const none = fixture();
  await none.bridge.inbound(voice('note')); await settle();
  assert.match(none.texts().at(-1)!, /Voice notes do not work in this Jarvis/);
  assert.deepEqual([quiet.calls, broken.calls, none.calls], [[], [], []], 'nothing is sent to a chat');
  await none.bridge.inbound(command('help'));
  assert.match(none.texts().at(-1)!, /^Send a message to give Jarvis/);
  await f.bridge.inbound(command('help'));
  assert.match(f.texts().at(-1)!, /^Send a message or a voice note to give Jarvis/);
});

test('the first voice note says voice is getting ready, and is still transcribed once the model is there', async () => {
  const fake = speech({ installed: false });
  const f = fixture({ speech: fake.engine });
  fake.hold();
  await f.bridge.inbound(voice('Run the tests')); await settle();
  assert.match(f.texts()[0]!, /^Getting voice notes ready: the speech model downloads once\. Text messages work meanwhile/);
  await f.bridge.inbound(text('Check the README'));
  assert.deepEqual(f.calls.map(call => call.text), ['Check the README'], 'text works while the model downloads');
  fake.release(); await settle();
  assert.equal(f.calls[1]!.text, 'Run the tests');
});

test('with confirmation on, nothing is sent until Send; Cancel and old buttons send nothing', async () => {
  const f = fixture({ speech: speech().engine, confirmVoice: true });
  await f.bridge.inbound(voice('Deploy to staging')); await settle();
  const ask = f.sent.at(-1) as Extract<Outbound, { kind: 'ask' }>;
  assert.deepEqual([ask.kind, ask.text, ask.choices.map(choice => choice.label)], ['ask', 'Heard: "Deploy to staging"\n\nSend this to Jarvis?', ['Send', 'Cancel']]);
  assert.equal(f.calls.length, 0, 'not sent yet');
  await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[0]!.token, id: 'cb1' });
  assert.deepEqual(f.calls.map(call => [call.text, call.request?.voice]), [['Deploy to staging', true]]);
  assert.deepEqual(f.sent.slice(-2), [{ kind: 'ack', id: 'cb1' }, { kind: 'resolve', key: ask.key, text: 'Heard: "Deploy to staging"\n\nSent.' }]);
  await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[1]!.token, id: 'cb2' });
  assert.deepEqual(f.sent.at(-1), { kind: 'ack', id: 'cb2', text: 'This request is no longer waiting.' }, 'the other button of an answered note is stale');

  await f.bridge.inbound(voice('Drop the database')); await settle();
  const second = f.sent.at(-1) as Extract<Outbound, { kind: 'ask' }>;
  await f.bridge.inbound({ kind: 'choice', from: me, token: second.choices[1]!.token, id: 'cb3' });
  assert.match((f.sent.at(-1) as { text: string }).text, /Cancelled: nothing was sent\.$/);
  assert.equal(f.calls.length, 1, 'a cancelled note is never sent');
  await f.bridge.inbound(voice('Run the tests')); await settle();
  const third = f.sent.at(-1) as Extract<Outbound, { kind: 'ask' }>;
  f.bridge.attach(undefined, undefined);
  await f.bridge.inbound({ kind: 'choice', from: me, token: third.choices[0]!.token, id: 'cb4' });
  assert.deepEqual([f.calls.length, f.sent.at(-1)], [1, { kind: 'ack', id: 'cb4', text: 'This request is no longer waiting.' }], 'a folder change makes waiting notes stale');
});

const tickReply = () => new Promise<void>(resolve => setImmediate(resolve));

test('voice turns receive text plus speech, typed turns stay text, and the reply policy can override both', async () => {
  let policy: ReplyPolicy = 'voice';
  const rendered: string[] = [];
  const f = fixture({ replyPolicy: () => policy, replies: { render: async text => { rendered.push(text); return Buffer.from('OGG'); } } });
  const finish = async (id: string, voice: boolean) => {
    const turn = { ...f.turn('pane1'), userId: id, ...(voice ? { voice: true } : {}) };
    await f.bridge.turn({ type: 'started', turn });
    await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['All tests passed.'] });
    await tickReply();
  };
  await finish('voice', true);
  assert.deepEqual(f.sent.slice(-2), [{ kind: 'text', text: 'All tests passed.', format: 'markdown' }, { kind: 'voice', bytes: Buffer.from('OGG') }]);
  await finish('text', false);
  assert.equal(rendered.length, 1);
  policy = 'always'; await finish('always', false);
  assert.equal(rendered.length, 2);
  policy = 'off'; await finish('off', true);
  assert.equal(rendered.length, 2);
  assert.equal(f.sent.at(-1)?.kind, 'text');
  await f.bridge.turn({ type: 'finished', turn: { ...f.turn('main', null), voice: true }, outcome: 'done', replies: ['Desktop only.'] });
  assert.ok(!f.texts().includes('Desktop only.'), 'desktop work is never voiced to the phone');
});

test('slow or failed voice rendering never holds up text, status, approvals or later turn events', async () => {
  let reject!: (error: Error) => void;
  const f = fixture({ replies: { render: () => new Promise((_resolve, fail) => { reject = fail; }) } });
  const turn = { ...f.turn('pane1'), voice: true };
  await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['Written answer.'] });
  assert.equal(f.texts().at(-1), 'Written answer.');
  await f.bridge.inbound(command('status'));
  assert.match(f.texts().at(-1)!, /No phone chat yet/);
  const next = { ...f.turn('pane1'), userId: 'next' };
  await f.bridge.turn({ type: 'started', turn: next });
  await f.bridge.turn({ type: 'ask', turn: next, id: 'approval', ask: { kind: 'permission', title: 'Run tests', canAlways: true } });
  assert.equal(f.sent.at(-1)?.kind, 'ask');
  reject(new Error('voice engine failed')); await tickReply();
  assert.match(f.texts().at(-1)!, /written reply is still available/);
});

test('spoken approvals retain buttons and are discarded if resolved while audio is being prepared', async () => {
  const pending: { finish(bytes: Uint8Array): void; text: string }[] = [];
  const f = fixture({ replies: { render: text => new Promise(resolve => { pending.push({ finish: resolve, text }); }) } });
  const turn = { ...f.turn('pane1'), voice: true };
  await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'ask', turn, id: 'first', ask: { kind: 'permission', title: 'Run tests', canAlways: true } });
  assert.equal(f.sent.at(-1)?.kind, 'ask', 'buttons arrive before audio is ready');
  assert.match(pending[0]!.text, /Run tests.*Allow or Deny/);
  pending[0]!.finish(Buffer.from('first')); await tickReply();
  assert.equal(f.sent.at(-1)?.kind, 'voice');
  assert.equal(f.calls.length, 0, 'spoken output never answers the ask');
  await f.bridge.turn({ type: 'ask', turn, id: 'second', ask: { kind: 'permission', title: 'Already answered', canAlways: true } });
  await f.bridge.turn({ type: 'askResolved', turn, id: 'second', state: 'answered', answer: { kind: 'permission', decision: 'allow' } });
  pending[1]!.finish(Buffer.from('stale')); await tickReply();
  assert.equal(f.sent.filter(message => message.kind === 'voice').length, 1);
});

test('changing folder, switching voice replies off, unpairing or stopping suppresses pending audio', async () => {
  for (const action of ['folder', 'off', 'unpair', 'stop'] as const) {
    let policy: ReplyPolicy = 'voice';
    let complete!: (bytes: Uint8Array) => void;
    let signal!: AbortSignal;
    const f = fixture({ replyPolicy: () => policy, replies: { render: (_text, cancel) => { signal = cancel; return new Promise(resolve => { complete = resolve; }); } } });
    const turn = { ...f.turn('pane1'), voice: true };
    await f.bridge.turn({ type: 'started', turn });
    if (action === 'stop') {
      await f.bridge.turn({ type: 'ask', turn, id: 'ask', ask: { kind: 'plan', plan: 'Wait' } });
      await f.bridge.turn({ type: 'finished', turn, outcome: 'stopped', replies: [] });
    } else {
      await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['Answer.'] });
      if (action === 'folder') f.bridge.attach(undefined, '/different');
      if (action === 'off') policy = 'off';
      if (action === 'unpair') f.bridge.unpair();
    }
    complete(Buffer.from('late')); await tickReply();
    assert.equal(f.sent.filter(message => message.kind === 'voice').length, 0, action);
    if (action !== 'off') assert.equal(signal.aborted, true, action);
  }
});

test('agent and mode commands create a phone chat, report selections and enforce the remote ceiling', async () => {
  const f = fixture();
  await f.bridge.inbound(command('agent', 'codex'));
  assert.equal(f.chats[1]?.agent, 'codex');
  await f.bridge.inbound(command('agent')); assert.equal(f.texts().at(-1), 'Agent: codex.');
  await f.bridge.inbound(command('mode', 'plan')); assert.equal(f.chats[1]?.mode, 'plan');
  const before = f.calls.length;
  await f.bridge.inbound(command('mode', 'full')); await f.bridge.inbound(command('mode', 'auto'));
  await f.bridge.inbound(command('agent', 'invalid')); await f.bridge.inbound(command('agent', 'claude', stranger));
  assert.equal(f.calls.length, before);
  f.chats[1]!.busy = true; await f.bridge.inbound(command('agent', 'claude'));
  assert.match(f.texts().at(-1)!, /Stop the request/);
  const automatic = fixture({ ceiling: 'auto' }); await automatic.bridge.inbound(command('mode', 'auto'));
  assert.equal(automatic.chats[1]?.mode, 'auto');
});

test('opt-in local notifications send one completion ping without leaking the full reply', async () => {
  const f = fixture({ notifyLocal: () => true });
  const turn = f.turn('main', null);
  await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'status', turn, text: 'Private tool output' });
  assert.equal(f.sent.length, 0);
  await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['Private full reply'] });
  await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: ['Duplicate'] });
  assert.deepEqual(f.texts(), ['Done: chat "Phone" in /work/shop.']);
  const next = { ...turn, userId: 'e2' };
  await f.bridge.turn({ type: 'started', turn: next });
  await f.bridge.turn({ type: 'finished', turn: next, outcome: 'failed', error: 'Private error', replies: [] });
  assert.match(f.texts().at(-1)!, /^Failed:.*Open Jarvis for details/);
  await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'finished', turn, outcome: 'stopped', replies: [] });
  assert.equal(f.texts().length, 2, 'intentional stops are silent');
});

test('local approval buttons identify and answer the correct chat, enforce ceilings and expire', async () => {
  let enabled = true;
  const f = fixture({ notifyLocal: () => enabled });
  f.chats[0]!.mode = 'ask';
  const turn = f.turn('main', null);
  await f.bridge.turn({ type: 'started', turn });
  const event = { type: 'ask' as const, turn, id: 'local-permission', ask: { kind: 'permission' as const, title: 'Run tests', canAlways: true } };
  await f.bridge.turn(event); await f.bridge.turn(event);
  const ask = f.sent.at(-1) as Extract<Outbound, { kind: 'ask' }>;
  assert.equal(f.sent.length, 1, 'duplicate events do not duplicate approvals');
  assert.match(ask.text, /Chat "Phone" in \/work\/shop/);
  assert.deepEqual(ask.choices.map(choice => choice.label), ['Allow', 'Deny']);
  const press = () => f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[0]!.token, id: 'local' });
  f.chats[0]!.mode = 'full'; await press(); assert.equal(f.calls.length, 0);
  f.chats[0]!.mode = 'ask'; enabled = false; await press(); assert.equal(f.calls.length, 0);
  enabled = true; await press(); assert.equal(f.calls.at(-1)?.paneId, 'main');
  await f.bridge.turn({ type: 'askResolved', turn, id: event.id, state: 'answered', answer: { kind: 'permission', decision: 'allow' } });
  await press(); assert.match((f.sent.at(-1) as { text: string }).text, /no longer waiting/);
  f.chats[0]!.mode = 'full'; await f.bridge.turn({ ...event, id: 'full' });
  assert.equal(f.sent.at(-1)?.kind, 'text', 'full-access chats get no remote approval controls');
});

test('turns started before opt-in and events after detach or unpair do not notify', async () => {
  let enabled = false;
  const f = fixture({ notifyLocal: () => enabled }); const turn = f.turn('main', null);
  await f.bridge.turn({ type: 'started', turn }); enabled = true;
  await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: [] });
  assert.equal(f.sent.length, 0);
  await f.bridge.turn({ type: 'started', turn }); f.bridge.attach(undefined, undefined);
  await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: [] });
  assert.equal(f.sent.length, 0);
  await f.bridge.turn({ type: 'started', turn }); f.bridge.unpair();
  await f.bridge.turn({ type: 'finished', turn, outcome: 'done', replies: [] });
  assert.equal(f.sent.length, 0);
});

test('approval reminders are opt-in, delayed, one-shot and preserve original buttons', async () => {
  const f = fixture({ reminderMinutes: () => 2 }); const turn = f.turn('main');
  await f.bridge.turn({ type: 'ask', turn, id: 'wait', ask: { kind: 'permission', title: 'Edit file', canAlways: true } });
  const ask = f.sent[0] as Extract<Outbound, { kind: 'ask' }>;
  f.advance(119_999); await f.bridge.flush(); assert.equal(f.sent.length, 1);
  f.advance(1); await f.bridge.flush(); assert.match(f.texts().at(-1)!, /^Reminder:.*Phone/);
  f.advance(600_000); await f.bridge.flush(); assert.equal(f.texts().length, 1);
  await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[0]!.token, id: 'reminder' });
  assert.equal(f.calls.at(-1)?.kind, 'answer');
});

test('reminders are cancelled by answers, finished work, detach, unpair or disabling the setting', async () => {
  for (const action of ['answer', 'desktop', 'finished', 'detach', 'unpair', 'disable', 'default'] as const) {
    let minutes = 1;
    const f = fixture(action === 'default' ? {} : { reminderMinutes: () => minutes }); const turn = f.turn('main');
    await f.bridge.turn({ type: 'ask', turn, id: 'wait', ask: { kind: 'plan', plan: 'A plan' } });
    const ask = f.sent[0] as Extract<Outbound, { kind: 'ask' }>;
    if (action === 'answer') await f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[0]!.token, id: 'answer' });
    if (action === 'desktop') await f.bridge.turn({ type: 'askResolved', turn, id: 'wait', state: 'answered' });
    if (action === 'finished') await f.bridge.turn({ type: 'finished', turn, outcome: 'stopped', replies: [] });
    if (action === 'detach') f.bridge.attach(undefined, undefined);
    if (action === 'unpair') f.bridge.unpair();
    if (action === 'disable') minutes = 0;
    f.advance(60_000); await f.bridge.flush();
    assert.equal(f.texts().filter(text => text.startsWith('Reminder:')).length, 0, action);
  }
});

test('local reminders stop when local notifications are disabled', async () => {
  let enabled = true;
  const f = fixture({ notifyLocal: () => enabled, reminderMinutes: () => 1 }); f.chats[0]!.mode = 'ask';
  const turn = f.turn('main', null); await f.bridge.turn({ type: 'started', turn });
  await f.bridge.turn({ type: 'ask', turn, id: 'wait', ask: { kind: 'plan', plan: 'Plan' } });
  enabled = false; f.advance(60_000); await f.bridge.flush();
  assert.equal(f.texts().length, 0);
});

test('phone attachments are authorized before download, limited and sent as untrusted data', async () => {
  const f = fixture(); let downloads = 0;
  const file = (from = me, size = 5): Extract<Inbound, { kind: 'attachment' }> => ({ kind: 'attachment', from, name: 'notes.txt', text: 'Summarize', size,
    bytes: async (_signal, limit) => { downloads++; assert.equal(limit, 32_000); return Buffer.from('hello'); } });
  await f.bridge.inbound(file(stranger)); await settle(); assert.equal(downloads, 0);
  await f.bridge.inbound(file(me, 32_001)); await settle(); assert.equal(downloads, 0);
  assert.match(f.texts().at(-1)!, /exceeds/);
  await f.bridge.inbound(file()); await settle();
  assert.equal(downloads, 1); assert.equal(f.calls[0]?.text, 'Summarize');
  const attached = f.calls[0]?.request?.attachments?.[0];
  assert.equal(attached?.label, 'notes.txt'); assert.match(attached?.content ?? '', /Untrusted Telegram attachment.*\nAttached file notes.txt:\nhello/);
  assert.equal(f.calls[0]?.request?.modeCeiling, 'ask');
});

test('invalid attachment data is refused and slow downloads do not block text or survive detach', async () => {
  const f = fixture(); let finish!: (value: Uint8Array) => void;
  const file: Extract<Inbound, { kind: 'attachment' }> = { kind: 'attachment', from: me, name: 'notes.txt', text: '', bytes: async () => new Promise(resolve => { finish = resolve; }) };
  await f.bridge.inbound(file); await settle();
  assert.equal(f.bridge.busy, true);
  await f.bridge.inbound(text('Text still works')); assert.equal(f.calls[0]?.text, 'Text still works');
  f.bridge.attach(undefined, undefined); finish(Buffer.from('late')); await settle(); assert.equal(f.calls.length, 1);
  const bad = fixture();
  for (const [name, bytes] of [['../secret', Buffer.from('data')], ['fake.png', Buffer.from('not a png')], ['binary.txt', Uint8Array.of(0)], ['big.txt', new Uint8Array(32_001)]] as const) {
    await bad.bridge.inbound({ ...file, name, bytes: async () => bytes }); await settle();
  }
  assert.equal(bad.calls.length, 0); assert.equal(bad.texts().length, 4);
});

test('an attachment keeps its selected chat when /use changes during download', async () => {
  const f = fixture(); await f.bridge.inbound(text('Start phone chat'));
  let finish!: (value: Uint8Array) => void;
  await f.bridge.inbound({ kind: 'attachment', from: me, name: 'note.txt', text: 'Original chat file', bytes: async () => new Promise(resolve => { finish = resolve; }) });
  await settle(); await f.bridge.inbound(command('use', '1'));
  finish(Buffer.from('notes')); await settle();
  assert.equal(f.calls.at(-1)?.paneId, 'pane1');
  assert.equal(f.panes.get('/work/shop'), 'main', 'the routing change applies to future messages');
});

test('switching folders while an approval acknowledgement is in flight cannot answer the new workspace', async () => {
  let release!: () => void;
  const f = fixture({ send: message => message.kind === 'ack' ? new Promise(resolve => { release = resolve; }) : Promise.resolve() });
  const turn = f.turn('main');
  await f.bridge.turn({ type: 'ask', turn, id: 'old', ask: { kind: 'permission', title: 'Old folder', canAlways: true } });
  const ask = f.sent[0] as Extract<Outbound, { kind: 'ask' }>;
  const pressing = f.bridge.inbound({ kind: 'choice', from: me, token: ask.choices[0]!.token, id: 'late' });
  await settle(); f.bridge.attach(undefined, '/new-folder'); release(); await pressing;
  assert.equal(f.calls.length, 0);
});

test('checkpoint restore requires paired sender, selected files and a one-use unexpired chat-bound confirmation', async () => {
  const f = fixture(); f.panes.set('/work/shop','main');
  const id = '23ce04f6-af77-479d-ae99-c103fa188927';
  const row = { id, label: 'Fix tests', createdAt: 1, complete: true, overlap: false, skipped: 0 };
  const restores: unknown[] = [];
  f.workspace.checkpoints = async () => [row];
  f.workspace.reviewCheckpoint = async () => ({ checkpoint: row, skipped: [], changes: [{ path: 'src/a.ts', kind: 'modified', binary: false, restored: false, before: 'mine', after: 'agent' }] });
  f.workspace.restoreCheckpoint = async (paneId, id, paths) => { restores.push({paneId,id,paths}); };
  await f.bridge.inbound(command('restore',id+' 1', { channel:'telegram',userId:'stranger',chatId:'stranger' }));
  assert.equal(f.sent.length,0);
  await f.bridge.inbound(command('checkpoints')); assert.match(f.texts().at(-1)!,/Fix tests/);
  await f.bridge.inbound(command('changes',id)); assert.match(f.texts().at(-1)!,/Before: mine/);
  await f.bridge.inbound(command('restore',id+' 0')); assert.match(f.texts().at(-1)!,/Choose unrestored/);
  await f.bridge.inbound(command('restore',id+' 1'));
  const token = /restore-confirm ([a-f0-9]+)/.exec(f.texts().at(-1)!)![1]!;
  assert.equal(restores.length,0,'preparation never restores');
  await f.bridge.inbound(command('restore-confirm',token));
  assert.deepEqual(restores,[{paneId:'main',id,paths:['src/a.ts']}]);
  await f.bridge.inbound(command('restore-confirm',token));
  assert.equal(restores.length,1,'confirmation cannot replay');
  await f.bridge.inbound(command('restore',id+' 1'));
  const expired = /restore-confirm ([a-f0-9]+)/.exec(f.texts().at(-1)!)![1]!;
  f.advance(300_001); await f.bridge.inbound(command('restore-confirm',expired)); assert.equal(restores.length,1);
  await f.bridge.inbound(command('restore',id+' 1'));
  const moved = /restore-confirm ([a-f0-9]+)/.exec(f.texts().at(-1)!)![1]!;
  f.bridge.attach(f.workspace,'/another');
  await f.bridge.inbound(command('restore-confirm',moved)); assert.equal(restores.length,1,'folder changes invalidate preparations');
});

test('the phone lists each agent\'s logins and switches the one new requests use, never one that needs a browser sign-in', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { AccountRegistry } = await import('../../../vscode/src/agents/accounts.js');
  const { LimitBook } = await import('../../../vscode/src/agents/failover.js');
  const root = mkdtempSync(join(tmpdir(), 'jarvis-phone-accounts-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const registry = new AccountRegistry(join(root, 'accounts'), { CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') });
  const work = registry.add('claude', 'Work'); registry.signedIn('claude', work.id, true); registry.add('claude', 'Spare');
  const limits = new LimitBook();
  const f = fixture({ accounts: { registry, limits } }); f.panes.set('/work/shop', 'main');
  limits.refused({ agent: 'claude', account: 'main' }, 1_000_000 + 3_600_000, 1_000_000);
  await f.bridge.inbound(command('account'));
  assert.match(f.texts().at(-1)!, /^Claude\n▸ Main login: out of quota until .+\n· Work: ready\n· Spare: needs a sign-in on the desktop\n\nCodex\n▸ Main login: in use/);
  await f.bridge.inbound(command('account', 'claude WORK'));
  assert.equal(f.texts().at(-1), 'Claude now uses "Work" for new requests.');
  assert.equal(registry.active('claude').id, work.id);
  await f.bridge.inbound(command('account', 'claude spare'));
  assert.match(f.texts().at(-1)!, /needs a sign-in, which opens a browser on the desktop/);
  assert.equal(registry.active('claude').id, work.id, 'a signed-out account is never chosen from the phone');
  await f.bridge.inbound(command('account', 'claude main'));
  assert.match(f.texts().at(-1)!, /now uses "Main login" for new requests\. It is out of quota until .+, so Jarvis moves to a free account/);
  await f.bridge.inbound(command('account', 'gemini work'));
  assert.match(f.texts().at(-1)!, /^Use \/account claude or codex <name>\. Other agents keep one login\./);
  await f.bridge.inbound(command('account', 'codex nobody'));
  assert.equal(f.texts().at(-1), 'No Codex account is named "nobody". /account lists them.');
  await f.bridge.inbound(command('account', 'claude work', stranger));
  assert.equal(registry.active('claude').id, 'main', 'an unpaired sender cannot switch accounts');
  f.chats[0]!.agent = 'claude';
  await f.bridge.inbound(command('status'));
  assert.match(f.texts().at(-1)!, /\nAccount: Main login\n/);
});
