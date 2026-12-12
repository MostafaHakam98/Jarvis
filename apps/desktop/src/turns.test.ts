import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chat } from '../../vscode/src/chat.js';
import type { Agent, AgentId, TurnHooks, TurnInput } from '../../vscode/src/agents/types.js';
import { UsageLimitReached } from '../../vscode/src/agents/types.js';
import { TurnWatcher, type TurnEvent } from './turns.js';
import { noteFor } from './notify.js';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('idle turn watchers release replies and approval IDs across turns and closed panes', () => {
  const watcher = new TurnWatcher(() => {});
  for (let i = 0; i < 100; i++) {
    const pane = `pane-${i}`;
    watcher.observe(pane, { type: 'entry', entry: { kind: 'user', id: 'u', text: 'Request', attachments: [] } });
    watcher.observe(pane, { type: 'state', state: { agent: 'claude', mode: 'ask', busy: true, attachments: [] } });
    watcher.observe(pane, { type: 'entry', entry: { kind: 'assistant', id: 'a', text: 'reply'.repeat(1000) } });
    watcher.observe(pane, { type: 'entry', entry: { kind: 'ask', id: 'k', ask: { kind: 'permission', title: 'Run', canAlways: false }, state: 'pending' } });
    watcher.observe(pane, { type: 'entry', entry: { kind: 'ask', id: 'k', ask: { kind: 'permission', title: 'Run', canAlways: false }, state: 'answered' } });
    watcher.observe(pane, { type: 'state', state: { agent: 'claude', mode: 'ask', busy: false, attachments: [] } });
  }
  assert.equal((watcher as unknown as { panes: Map<string, unknown> }).panes.size, 0);
});
class ScriptedAgent implements Agent {
  readonly label = 'Claude';
  constructor(readonly id: AgentId, public script: (hooks: TurnHooks, signal: AbortSignal) => Promise<void>) {}
  async check() {} async list() { return []; } async history() { return []; } async complete() { return ''; } dispose() {}
  async run(_input: TurnInput, hooks: TurnHooks, signal: AbortSignal) { await this.script(hooks, signal); }
}
/** A real chat whose patches feed the watcher, as `ChatWorkspace.observe` does. */
function watched(script: (hooks: TurnHooks, signal: AbortSignal) => Promise<void>) {
  const events: TurnEvent[] = [];
  const watcher = new TurnWatcher(event => events.push(event), () => 1000);
  const agent = new ScriptedAgent('claude', script);
  const chat = new Chat({ claude: agent, codex: new ScriptedAgent('codex', script), antigravity: new ScriptedAgent('antigravity', script) }, '/work',
    { conversation: () => undefined, remember() {} }, patch => watcher.observe('p1', patch), 'claude', 'ask');
  return { chat, events, watcher, types: () => events.map(event => event.type) };
}

test('a turn starts with its request, reports progress and finishes with the written answer', async () => {
  const { chat, events, types } = watched(async hooks => {
    hooks.emit({ type: 'session', id: 'S1' });
    hooks.emit({ type: 'tool', id: 't1', title: 'Run', detail: 'npm test', status: 'running' });
    hooks.emit({ type: 'text', id: 'm1', delta: 'All ' });
    hooks.emit({ type: 'text', id: 'm1', delta: 'tests pass.' });
    hooks.emit({ type: 'done', summary: '4s' });
  });
  await chat.send('Run the tests');
  assert.equal(types()[0], 'started');
  assert.equal(types().at(-1), 'finished');
  const started = events[0] as Extract<TurnEvent, { type: 'started' }>;
  assert.deepEqual([started.turn.text, started.turn.via, started.turn.paneId], ['Run the tests', undefined, 'p1']);
  assert.ok(events.some(event => event.type === 'status' && /npm test/.test(event.text)), 'tool activity is reported as status');
  const finished = events.at(-1) as Extract<TurnEvent, { type: 'finished' }>;
  assert.deepEqual([finished.outcome, finished.replies, finished.summary, finished.turn.title], ['done', ['All tests pass.'], 'Done in 4s', 'Run the tests']);
});

test('a phone request keeps its channel, and approvals are reported when asked and when answered', async () => {
  let decision: unknown;
  const { chat, events } = watched(async (hooks, signal) => { decision = await hooks.ask({ kind: 'permission', title: 'Run npm test', canAlways: true }, signal); });
  const work = chat.send('Run the tests', false, undefined, { via: 'telegram', modeCeiling: 'ask' }); await tick();
  const ask = events.find(event => event.type === 'ask') as Extract<TurnEvent, { type: 'ask' }>;
  assert.equal(ask.turn.via, 'telegram');
  assert.equal(ask.ask.kind, 'permission');
  chat.answer(ask.id, { kind: 'permission', decision: 'allow' });
  await work;
  assert.deepEqual(decision, { kind: 'permission', decision: 'allow' });
  const resolved = events.find(event => event.type === 'askResolved') as Extract<TurnEvent, { type: 'askResolved' }>;
  assert.deepEqual([resolved.id, resolved.state, resolved.answer], [ask.id, 'answered', { kind: 'permission', decision: 'allow' }]);
  assert.equal(events.filter(event => event.type === 'ask').length, 1, 'the same ask is reported once');
});

test('failures and stops are told apart, and a full transcript never starts a turn', async () => {
  const failing = watched(async () => { throw new Error('the network is down'); });
  await failing.chat.send('Deploy');
  const failed = failing.events.at(-1) as Extract<TurnEvent, { type: 'finished' }>;
  assert.equal(failed.outcome, 'failed');
  assert.match(failed.error!, /network is down/);

  const stopping = watched(async (_hooks, signal) => { await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); });
  const work = stopping.chat.send('Long job'); await tick();
  stopping.chat.stop(); await work;
  assert.equal((stopping.events.at(-1) as Extract<TurnEvent, { type: 'finished' }>).outcome, 'stopped');

  const quiet = watched(async () => {});
  quiet.watcher.observe('p1', { type: 'entries', entries: [{ kind: 'user', id: 'old', text: 'Earlier', attachments: [], history: true }, { kind: 'assistant', id: 'a', text: 'Earlier answer', history: true }] });
  assert.deepEqual(quiet.events, []);
});

test('queued phone turns retain their own voice or text origin through a real chat', async () => {
  let release!: () => void;
  let runs = 0;
  const { chat, events } = watched(async hooks => {
    if (++runs === 1) await new Promise<void>(resolve => { release = resolve; });
    hooks.emit({ type: 'text', id: `reply${runs}`, delta: 'Done.' });
  });
  const voice = chat.send('Voice request', true, undefined, { via: 'telegram', modeCeiling: 'ask' });
  await tick();
  const text = chat.send('Typed follow-up', false, undefined, { via: 'telegram', modeCeiling: 'ask' });
  release(); await Promise.all([voice, text]);
  const starts = events.filter(event => event.type === 'started');
  assert.deepEqual(starts.map(event => [event.turn.text, event.turn.via, event.turn.voice]), [
    ['Voice request', 'telegram', true], ['Typed follow-up', 'telegram', undefined],
  ]);
  assert.deepEqual(events.filter(event => event.type === 'finished').map(event => event.turn.voice), [true, undefined]);
  chat.dispose();
});

test('notifications: done and failed show the chat and a line of the result; waiting shows what is needed; stopping is silent', () => {
  const turn = { paneId: 'p1', userId: 'e1', text: 'Run the tests', title: 'Fix login', startedAt: 0 };
  assert.deepEqual(noteFor({ type: 'finished', turn, outcome: 'done', replies: ['First', '**All** tests pass.\nDetails follow'], summary: 'Done in 4s' }),
    { title: 'Jarvis: done in 4s', body: 'Fix login: All tests pass.', paneId: 'p1' });
  assert.deepEqual(noteFor({ type: 'finished', turn, outcome: 'done', replies: [] }), { title: 'Jarvis: done', body: 'Fix login: Finished.', paneId: 'p1' });
  assert.deepEqual(noteFor({ type: 'finished', turn, outcome: 'failed', replies: [], error: 'Something went wrong: offline' }),
    { title: 'Jarvis: the request failed', body: 'Fix login: Something went wrong: offline', paneId: 'p1' });
  assert.equal(noteFor({ type: 'finished', turn, outcome: 'stopped', replies: [] }), undefined);
  assert.deepEqual(noteFor({ type: 'ask', turn, id: 'e3', ask: { kind: 'permission', title: 'Run npm test', canAlways: true } }),
    { title: 'Jarvis is waiting for you', body: 'Fix login: Run npm test', paneId: 'p1' });
  assert.equal(noteFor({ type: 'ask', turn, id: 'e4', ask: { kind: 'plan', plan: 'Step 1' } })!.body, 'Fix login: A plan is ready for your approval');
  assert.equal(noteFor({ type: 'status', turn, text: 'Working…' }), undefined);
  assert.ok(noteFor({ type: 'finished', turn, outcome: 'done', replies: ['x'.repeat(400)] })!.body.length < 200, 'long replies are cut');
});

test('usage limits finish as failed, notify with the limit and keep the request queued', async () => {
  const { chat, events } = watched(async () => { throw new UsageLimitReached('You hit your usage limit.'); });
  await chat.send('Run tests', false, undefined, { via: 'telegram', modeCeiling: 'ask' });
  const finished = events.find(event => event.type === 'finished') as Extract<TurnEvent, { type: 'finished' }>;
  assert.equal(finished.outcome, 'failed');
  assert.match(finished.error!, /usage limit/);
  assert.match(noteFor(finished)!.body, /usage limit/);
  assert.equal(chat.state.queue?.length, 1);
  assert.equal(chat.state.queuePaused, true);
  chat.dispose();
});

test('worker transcripts stay out of phone replies and desktop completion notifications', async () => {
  const { chat, events } = watched(async hooks => {
    hooks.emit({ type: 'worker', id: 'worker', label: 'Review', status: 'running' });
    hooks.emit({ type: 'text', id: 'reply', delta: 'Worker details', workerId: 'worker' });
    hooks.emit({ type: 'text', id: 'reply', delta: ' appended', workerId: 'worker' });
    hooks.emit({ type: 'textDone', id: 'reply', text: 'Main answer' });
    hooks.emit({ type: 'done' });
  });
  await chat.send('Fix');
  const finished = events.at(-1) as Extract<TurnEvent, { type: 'finished' }>;
  assert.deepEqual(finished.replies, ['Main answer']);
});
