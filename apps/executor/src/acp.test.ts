import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Agent, AgentId, TurnHooks, TurnInput } from '../../vscode/src/agents/types.js';
import type { Refiner } from '../../vscode/src/refine.js';
import { JarvisAcp, promptInput } from './acp.js';
import type { SavedAutopilot } from '../../desktop/src/remote/saved-autopilots.js';
import { parseAutopilotStatus, type AutopilotAnswerReading, type AutopilotStatusReading } from '../../desktop/src/remote/autopilot-status.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function fakeAgent(id: AgentId, runs: TurnInput[], behaviour?: (input: TurnInput, hooks: TurnHooks, signal: AbortSignal) => Promise<void>): Agent {
  let running = false;
  return {
    id, label: id, async check() {}, async list() { return []; },
    async history(_cwd, conversation) { return [{ role: 'user', text: `asked in ${conversation}` }, { role: 'assistant', text: 'earlier answer' }]; },
    async run(input, hooks, signal) {
      if (running) throw new Error('This provider adapter already has a live conversation.');
      running = true;
      try {
        runs.push(input);
        if (behaviour) return await behaviour(input, hooks, signal);
        hooks.emit({ type: 'session', id: `${id}-conversation` });
        hooks.emit({ type: 'tool', id: 't1', title: 'Edit a.ts', detail: 'a.ts', status: 'running' });
        const answer = await hooks.ask({ kind: 'permission', title: 'Edit a.ts', canAlways: true }, signal);
        hooks.emit({ type: 'tool', id: 't1', status: answer.kind === 'permission' && answer.decision === 'allow' ? 'done' : 'error', output: 'ok' });
        hooks.emit({ type: 'text', id: 'm1', delta: 'Hel' }); hooks.emit({ type: 'text', id: 'm1', delta: 'lo' });
        hooks.emit({ type: 'textDone', id: 'm1', text: 'Hello' });
      } finally { running = false; }
    },
    async complete() { return 'unused'; }, dispose() {},
  };
}

function harness(store: string, runs: TurnInput[], options: { refiner?: Refiner; behaviour?: Parameters<typeof fakeAgent>[2]; autopilots?: () => Promise<AutopilotStatusReading>; decide?: (id: string, option: string) => Promise<AutopilotAnswerReading>; savedAutopilots?: () => SavedAutopilot[]; notices?: string; hold?: boolean } = {}) {
  const input = new PassThrough(); const output = new PassThrough();
  const server = new JarvisAcp({ input, output, store, agents: () => ({ claude: fakeAgent('claude', runs, options.behaviour), codex: fakeAgent('codex', runs, options.behaviour), antigravity: fakeAgent('antigravity', runs, options.behaviour) }), ...(options.refiner ? { refiner: () => options.refiner } : {}),
    ...(options.autopilots ? { autopilots: options.autopilots, now: () => 1797602400000 } : {}), ...(options.decide ? { decide: options.decide } : {}), ...(options.savedAutopilots ? { savedAutopilots: options.savedAutopilots } : {}), ...(options.notices ? { notices: options.notices } : {}) });
  const received: Json[] = []; const held: Json[] = []; const waiters: { test(message: Json): boolean; resolve(message: Json): void }[] = [];
  createInterface({ input: output }).on('line', line => {
    const message = JSON.parse(line); received.push(message);
    // The client answers permission requests: allow, unless the test holds them to answer itself.
    if (message.method === 'session/request_permission' && options.hold) held.push(message);
    else if (message.method === 'session/request_permission') {
      const allow = message.params.options.find((option: Json) => option.kind === 'allow_once');
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'selected', optionId: allow.optionId } } })}\n`);
    }
    for (const waiter of [...waiters]) if (waiter.test(message)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); }
  });
  let id = 100;
  const request = (method: string, params: Json) => {
    const requestId = ++id;
    const reply = new Promise<Json>(resolve => waiters.push({ test: message => message.id === requestId && message.method === undefined, resolve }));
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`);
    return reply;
  };
  const notify = (method: string, params: Json) => input.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  const updates = (sessionId: string) => received.filter(message => message.method === 'session/update' && message.params.sessionId === sessionId).map(message => message.params.update);
  const close = async () => { input.end(); await server.done; };
  const answer = (message: Json, optionId: string) => input.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'selected', optionId } } })}\n`);
  return { request, notify, updates, received, close, server, held, answer };
}

test('ACP prompt blocks become Jarvis text and images', () => {
  const input = promptInput([{ type: 'text', text: 'Fix it' }, { type: 'resource', resource: { uri: 'file:///a.ts', text: 'x' } }, { type: 'image', mimeType: 'image/png', data: 'AAA' }, { type: 'image', mimeType: 'image/tiff', data: 'B' }]);
  assert.equal(input.text, 'Fix it\n\nFile file:///a.ts:\nx');
  assert.deepEqual(input.images, [{ mimeType: 'image/png', base64: 'AAA' }]);
});

test('Jarvis runs an ACP thread: streams, asks without Always allow, enhances, and reopens after a restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-')); const store = join(directory, 'sessions.json');
  try {
    const runs: TurnInput[] = [];
    const refiner: Refiner = { mode: 'auto', async refine(input) { return { text: `Sharper: ${input.text}`, by: 'Claude · sonnet' }; } };
    const client = harness(store, runs, { refiner });
    const hello = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    assert.equal(hello.result.protocolVersion, 1); assert.equal(hello.result.agentCapabilities.loadSession, true);
    const created = await client.request('session/new', { cwd: '/work/repo', mcpServers: [] });
    const sessionId = created.result.sessionId;
    assert.deepEqual(created.result.modes.availableModes.map((mode: Json) => mode.id), ['ask', 'auto', 'plan']);
    assert.ok((await client.request('session/set_mode', { sessionId, modeId: 'full' })).error, 'Full access is not offered over ACP');
    await client.request('session/set_mode', { sessionId, modeId: 'auto' });

    const reply = await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Please refactor the parser module so errors are clearer' }] });
    assert.equal(reply.result.stopReason, 'end_turn');
    assert.equal(runs[0]!.mode, 'auto'); assert.equal(runs[0]!.cwd, '/work/repo');
    assert.match(runs[0]!.text, /^Sharper: Please refactor[\s\S]*Original request, verbatim, for reference: Please refactor/);
    const updates = client.updates(sessionId);
    assert.ok(updates.some(update => update.sessionUpdate === 'agent_thought_chunk' && /enhanced the request \(Claude · sonnet\)/.test(update.content.text)));
    assert.equal(updates.filter(update => update.sessionUpdate === 'agent_message_chunk').map(update => update.content.text).join(''), 'Hello', 'deltas are not repeated by textDone');
    assert.ok(updates.some(update => update.sessionUpdate === 'tool_call' && update.toolCallId === 't1' && update.status === 'in_progress'));
    assert.ok(updates.some(update => update.sessionUpdate === 'tool_call_update' && update.toolCallId === 't1' && update.status === 'completed'));
    const permission = client.received.find(message => message.method === 'session/request_permission');
    assert.deepEqual(permission.params.options.map((option: Json) => option.kind), ['allow_once', 'reject_once']);

    // The second turn continues the provider conversation, and short replies are not enhanced.
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'yes' }] });
    assert.equal(runs[1]!.conversationId, 'claude-conversation'); assert.equal(runs[1]!.text, 'yes');
    await client.close();

    const restarted = harness(store, runs);
    await restarted.request('initialize', { protocolVersion: 1 });
    const listed = await restarted.request('session/list', { cwd: '/work/repo' });
    assert.equal(listed.result.sessions[0].sessionId, sessionId);
    const loaded = await restarted.request('session/load', { sessionId, cwd: '/work/repo', mcpServers: [] });
    assert.equal(loaded.result.modes.currentModeId, 'auto');
    assert.deepEqual(restarted.updates(sessionId).filter(update => /message_chunk$/.test(update.sessionUpdate)).map(update => update.content.text), ['asked in claude-conversation', 'earlier answer']);

    await restarted.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/agent codex' }] });
    await restarted.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
    assert.equal(runs.at(-1)!.conversationId, undefined, 'a new provider starts its own conversation');
    assert.match(runs.at(-1)!.text, /^Jarvis handoff: you are taking over a conversation the user had with Claude[\s\S]*earlier answer[\s\S]*The user's new message:\n\nhi$/, 'the saved history reaches the new provider as a brief');
    assert.ok(restarted.updates(sessionId).some(update => update.sessionUpdate === 'agent_message_chunk' && /Switched to Codex.*handoff brief/.test(update.content.text)));
    await restarted.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('/agent hands the conversation over in a brief that is saved with the thread and survives failed turns', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-handoff-')); const store = join(directory, 'sessions.json');
  const runs: TurnInput[] = []; let fail = false;
  const behaviour = async (input: TurnInput, hooks: TurnHooks) => {
    if (fail) throw new Error('provider down');
    hooks.emit({ type: 'session', id: input.conversationId ?? `conversation-${runs.length}` });
    hooks.emit({ type: 'textDone', id: 'reply', text: 'done' });
  };
  const client = harness(store, runs, { behaviour });
  const say = (sessionId: string, text: string) => client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  const lastSaid = (sessionId: string) => client.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').at(-1).content.text;
  try {
    const sessionId = (await client.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    await say(sessionId, '/agent codex');
    assert.match(lastSaid(sessionId), /no earlier messages to hand over/, 'nothing to hand over in an empty thread');

    await say(sessionId, 'Fix the parser');
    await say(sessionId, '/agent claude');
    assert.match(lastSaid(sessionId), /Switched to Claude.*handoff brief.*tokens/);
    assert.match(JSON.parse(readFileSync(store, 'utf8')).sessions[0].handoff, /^Jarvis handoff: .* with Codex/, 'the pending brief is saved with the thread');

    fail = true;
    assert.ok((await say(sessionId, 'continue')).error);
    assert.match(runs.at(-1)!.text, /with Codex[\s\S]*earlier answer[\s\S]*The user's new message:\n\ncontinue$/);
    fail = false;
    await say(sessionId, 'continue');
    assert.match(runs.at(-1)!.text, /^Jarvis handoff: [\s\S]*The user's new message:\n\ncontinue$/, 'a failed turn keeps the brief for the next one');
    await say(sessionId, 'next');
    assert.equal(runs.at(-1)!.text, 'next', 'a completed turn clears the brief');

    // Switching twice before the new provider answers keeps the brief from the provider that did the work.
    await say(sessionId, '/agent antigravity');
    await say(sessionId, '/agent codex');
    assert.match(lastSaid(sessionId), /handoff brief/);
    await say(sessionId, 'go on');
    assert.match(runs.at(-1)!.text, /^Jarvis handoff: you are taking over a conversation the user had with Claude[\s\S]*go on$/);
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('session/cancel stops the running turn', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-'));
  try {
    const runs: TurnInput[] = [];
    let started!: () => void; const running = new Promise<void>(resolve => { started = resolve; });
    const client = harness(join(directory, 'sessions.json'), runs, { behaviour: (_input, _hooks, signal) => new Promise((_, reject) => { started(); signal.addEventListener('abort', () => reject(new Error('stopped'))); }) });
    await client.request('initialize', { protocolVersion: 2 });
    const { result: { sessionId } } = await client.request('session/new', { cwd: '/work/repo' });
    const reply = client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ok' }] });
    await running; client.notify('session/cancel', { sessionId });
    assert.equal((await reply).result.stopReason, 'cancelled');
    assert.equal(client.updates(sessionId).filter(update => update.sessionUpdate === 'state_update').at(-1).state, 'idle');
    assert.ok((await client.request('session/prompt', { sessionId: 'missing', prompt: [{ type: 'text', text: 'x' }] })).error);
    await client.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('concurrent threads in the same folder keep independent provider conversations', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-'));
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void; const firstStarted = new Promise<void>(resolve => { started = resolve; });
  const runs: TurnInput[] = [];
  const client = harness(join(directory, 'sessions.json'), runs, { behaviour: async (input, hooks) => {
    started(); await gate;
    hooks.emit({ type: 'session', id: input.conversationId ?? `conversation-${input.text}` });
    hooks.emit({ type: 'textDone', id: 'reply', text: input.text });
  } });
  try {
    const one = (await client.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    const two = (await client.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    const first = client.request('session/prompt', { sessionId: one, prompt: [{ type: 'text', text: 'one' }] });
    await firstStarted;
    const second = client.request('session/prompt', { sessionId: two, prompt: [{ type: 'text', text: 'two' }] });
    await new Promise<void>(resolve => setImmediate(resolve)); release();
    for (const reply of await Promise.all([first, second])) assert.equal(reply.result?.stopReason, 'end_turn', JSON.stringify(reply.error));
    assert.equal(client.updates(one).find(update => update.sessionUpdate === 'agent_message_chunk').content.text, 'one');
    assert.equal(client.updates(two).find(update => update.sessionUpdate === 'agent_message_chunk').content.text, 'two');
    await client.request('session/prompt', { sessionId: one, prompt: [{ type: 'text', text: 'again' }] });
    assert.equal(runs.at(-1)!.conversationId, 'conversation-one');
  } finally { release(); await client.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('Yonder receives turn boundaries, approval states, titles and distinct reply ids', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-'));
  const client = harness(join(directory, 'sessions.json'), []);
  try {
    const initialized = await client.request('initialize', { protocolVersion: 2 });
    assert.equal(initialized.result.protocolVersion, 1, 'standard ACP v1 remains the negotiated protocol');
    const sessionId = (await client.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
    const first = client.updates(sessionId);
    assert.deepEqual(first.filter(update => update.sessionUpdate === 'state_update').map(update => update.state), ['running', 'requires_action', 'running', 'idle']);
    assert.ok(first.some(update => update.sessionUpdate === 'session_info_update' && update.title === 'hi'));
    const firstReplyId = first.find(update => update.sessionUpdate === 'agent_message_chunk').messageId;
    assert.equal(typeof firstReplyId, 'string');
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/jarvis' }] });
    const second = client.updates(sessionId).slice(first.length);
    assert.deepEqual(second.filter(update => update.sessionUpdate === 'state_update').map(update => update.state), ['running', 'idle']);
    assert.notEqual(second.find(update => update.sessionUpdate === 'agent_message_chunk').messageId, firstReplyId);
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }
});


test('saved Gemini ACP threads reopen as Antigravity without resuming the replaced CLI session', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-migration-'));
  const store = join(directory, 'sessions.json');
  const runs: TurnInput[] = [];
  writeFileSync(store, JSON.stringify({ version: 1, sessions: [{ id: 'legacy', cwd: '/work/repo', agent: 'gemini', mode: 'plan', enhance: false, conversation: 'old-gemini-session', updatedAt: 1 }] }));
  const client = harness(store, runs);
  try {
    await client.request('initialize', { protocolVersion: 1 });
    const loaded = await client.request('session/load', { sessionId: 'legacy', cwd: '/work/repo', mcpServers: [] });
    assert.equal(loaded.result.modes.currentModeId, 'plan');
    await client.request('session/prompt', { sessionId: 'legacy', prompt: [{ type: 'text', text: '/jarvis' }] });
    assert.ok(client.updates('legacy').some(update => update.sessionUpdate === 'agent_message_chunk' && /Antigravity.*no conversation yet/.test(update.content.text)));
    await client.request('session/prompt', { sessionId: 'legacy', prompt: [{ type: 'text', text: 'hi' }] });
    assert.equal(runs[0]!.conversationId, undefined);
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('/autopilot shows read-only Autopilot status from the owning host without a provider turn', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-autopilot-')); const store = join(directory, 'sessions.json');
  const runs: TurnInput[] = []; let reads = 0;
  let reading: () => Promise<AutopilotStatusReading> = async () => parseAutopilotStatus(JSON.parse(readFileSync('apps/desktop/src/remote/fixtures/autopilot-status-v1.json', 'utf8')));
  const client = harness(store, runs, { autopilots: () => { reads++; return reading(); } });
  const reply = (sessionId: string) => client.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').at(-1).content.text;
  try {
    await client.request('initialize', { protocolVersion: 2 });
    const sessionId = (await client.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    await new Promise<void>(resolve => setImmediate(resolve));
    const advertised = client.updates(sessionId).find(update => update.sessionUpdate === 'available_commands_update').availableCommands;
    assert.ok(advertised.some((command: Json) => command.name === 'autopilot' && /decide <id> <option>/.test(command.description)));

    assert.equal((await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot' }] })).result.stopReason, 'end_turn');
    assert.match(reply(sessionId), /^Autopilots in VS Code: Jarvis, live from the host that holds Telegram:\n- j7: running, 2 of 5 done, 1 failed\. Now: .*Waiting for you: 2\.\n- docs: paused/);
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot J7' }] });
    assert.match(reply(sessionId), /^Autopilot j7 [\s\S]*Waiting for you \(2\):\n1\. Gate \(holds the whole Autopilot\)[\s\S]*Options: Done, continue \| Skip it\. Asked 2 h ago; id d-gate\. Answer: \/autopilot decide d-gate done\|skip\./);
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot show docs' }] });
    assert.match(reply(sessionId), /^Autopilot docs /);

    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot stop j7' }] });
    assert.match(reply(sessionId), /shows Autopilot status and answers decisions only\. Use Telegram \(\/autopilot stop j7\) or the Autopilot pane to stop it\./);
    assert.equal(reads, 3, 'an action is refused without asking the host');

    reading = async () => { throw new Error('socket exploded'); };
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot' }] });
    assert.equal(reply(sessionId), 'Could not read Autopilot status. socket exploded');
    reading = async () => ({ kind: 'none' });
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot' }] });
    assert.match(reply(sessionId), /^No Jarvis host on this machine holds the Telegram connection/);

    assert.equal(runs.length, 0, 'no provider turn runs for /autopilot');
    assert.deepEqual(client.updates(sessionId).filter(update => update.sessionUpdate === 'state_update').map(update => update.state).slice(-2), ['running', 'idle']);
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }

  const bareDirectory = mkdtempSync(join(tmpdir(), 'jarvis-acp-'));
  const bare = harness(join(bareDirectory, 'sessions.json'), runs);
  try {
    const sessionId = (await bare.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    await bare.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot' }] });
    assert.equal(bare.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').at(-1).content.text, 'This bridge cannot read Autopilot status.');
  } finally { await bare.close(); rmSync(bareDirectory, { recursive: true, force: true }); }
});

test('/autopilot decide answers through the owning host without a provider turn and reports refusals', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-decide-')); const store = join(directory, 'sessions.json');
  const runs: TurnInput[] = []; const asked: [string, string][] = [];
  let answer: (id: string, option: string) => Promise<AutopilotAnswerReading> = async () => ({ kind: 'answered', host: 'Jarvis desktop', text: 'j7: gate passed; continuing.' });
  const client = harness(store, runs, { autopilots: async () => ({ kind: 'none' }), decide: (id, option) => { asked.push([id, option]); return answer(id, option); } });
  const reply = (sessionId: string) => client.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').at(-1).content.text;
  const say = async (sessionId: string, text: string) => { assert.equal((await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })).result.stopReason, 'end_turn'); return reply(sessionId); };
  try {
    await client.request('initialize', { protocolVersion: 2 });
    const sessionId = (await client.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    assert.equal(await say(sessionId, '/autopilot decide d-gate Done'), 'Answered d-gate with done in Jarvis desktop: j7: gate passed; continuing.');
    answer = async () => ({ kind: 'problem', text: 'Jarvis desktop: No Autopilot decision d-gate is waiting: it was answered already, it is not yours, or the id is wrong. /autopilot <name> lists what is waiting.' });
    assert.match(await say(sessionId, '/autopilot decide d-gate done'), /^Not answered\. Jarvis desktop: No Autopilot decision d-gate is waiting: it was answered already/);
    answer = async () => ({ kind: 'problem', text: 'Older host did not accept the answer. It may be an older Jarvis build that cannot take answers from the bridge: update it and reload.' });
    assert.match(await say(sessionId, '/autopilot decide d-gate done'), /^Not answered\. Older host did not accept the answer\. It may be an older Jarvis build/);
    answer = async () => { throw new Error('socket exploded'); };
    assert.equal(await say(sessionId, '/autopilot decide d-gate done'), 'Not answered. socket exploded');
    answer = async () => ({ kind: 'none' });
    assert.match(await say(sessionId, '/autopilot decide d-gate done'), /^No Jarvis host on this machine holds the Telegram connection, so there is no Autopilot decision to answer here\.$/);
    assert.match(await say(sessionId, '/autopilot decide d-gate'), /^Use \/autopilot decide <id> <option>/);
    assert.match(await say(sessionId, '/autopilot decide d-gate done now'), /^Use \/autopilot decide <id> <option>/);
    assert.deepEqual(asked, Array.from({ length: 5 }, () => ['d-gate', 'done']), 'a malformed command never reaches the host');
    assert.equal(runs.length, 0, 'no provider turn runs for /autopilot decide');
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }

  const bareDirectory = mkdtempSync(join(tmpdir(), 'jarvis-acp-'));
  const bare = harness(join(bareDirectory, 'sessions.json'), runs);
  try {
    const sessionId = (await bare.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    await bare.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot decide d-gate done' }] });
    assert.equal(bare.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').at(-1).content.text, 'This bridge cannot answer Autopilot decisions.');
  } finally { await bare.close(); rmSync(bareDirectory, { recursive: true, force: true }); }
});

test('/autopilot shows what the hosts saved when no live host answers, and only then', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-saved-'));
  const saved: SavedAutopilot[] = [{ name: 'next-port-services', state: 'stopped', repository: '/work/hive', endpoint: 'npm test passes', done: 3, items: 5, updatedAt: 1797179135140, host: 'VS Code', decisions: [] }];
  let reading: AutopilotStatusReading = { kind: 'problem', text: 'VS Code: HIVE does not offer Autopilot status. It may be an older Jarvis build: update it and reload.' };
  const runs: TurnInput[] = [];
  const client = harness(join(directory, 'sessions.json'), runs, { autopilots: async () => reading, savedAutopilots: () => saved });
  try {
    const sessionId = (await client.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    const last = () => client.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').at(-1).content.text as string;
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot' }] });
    assert.match(last(), /older Jarvis build[\s\S]*read from disk, not live[\s\S]*next-port-services: stopped, 3 of 5 done \(VS Code/);
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot next-port-services' }] });
    assert.match(last(), /Autopilot next-port-services: Saved on this machine[\s\S]*repository \/work\/hive[\s\S]*Progress: 3 of 5 done/);
    reading = { kind: 'status', status: { version: 1, host: 'Jarvis desktop', at: 1797602400000, autopilots: [] } };
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot' }] });
    assert.doesNotMatch(last(), /read from disk/, 'a live host answers alone');
    assert.equal(runs.length, 0, 'no provider turn');
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }
});

function noticeStatus(decisions: Json[]): AutopilotStatusReading {
  return { kind: 'status', status: { version: 1, host: 'VS Code: HIVE', at: 1, autopilots: [
    { name: 'port', repository: 'hive', state: 'running', endpoint: 'npm test', progress: { done: 3, total: 19, failed: 0, waiting: 1 }, current: [], decisions },
    { name: 'old', repository: 'hive', state: 'stopped', endpoint: 'x', progress: { done: 1, total: 1, failed: 0, waiting: 0 }, current: [],
      decisions: [{ id: 'd-stopped', kind: 'gate', text: 'Never shown', options: ['Done', 'Skip'], answers: ['done', 'skip'], createdAt: 0 }] }] } };
}
const GATE = { id: 'd-gate', kind: 'gate', text: 'Gate: Merge PR #62 yourself', options: ['Done, continue', 'Skip it'], answers: ['done', 'skip'], createdAt: 1 };
const STEP = { id: 'm-step', kind: 'step-failed', mission: 'port-4', text: 'Step 2 failed', options: ['Retry', 'Skip', 'Abort'], answers: ['retry', 'skip', 'abort'], createdAt: 2 };
const REVIEW = { id: 'd-review', kind: 'review', text: 'codex asked for changes', options: ['Fix it', 'Ignore'], answers: ['fix', 'ignore'], createdAt: 3, stop: true };
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('Autopilot notices: posted in the chosen thread, two choices asked with the approval buttons and answered through the host, one at a time', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-notices-')); const notices = join(directory, 'notices.json');
  const runs: TurnInput[] = []; const decided: [string, string][] = [];
  let reading = noticeStatus([GATE, STEP, REVIEW]);
  let answer: AutopilotAnswerReading = { kind: 'answered', host: 'VS Code: HIVE', text: 'port: gate skipped.' };
  const client = harness(join(directory, 'sessions.json'), runs, { notices, hold: true, autopilots: async () => reading, decide: async (id, option) => { decided.push([id, option]); return answer; } });
  const chunks = (sessionId: string) => client.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').map(update => update.content.text as string);
  const states = (sessionId: string) => client.updates(sessionId).filter(update => update.sessionUpdate === 'state_update').map(update => update.state as string);
  try {
    await client.request('initialize', { protocolVersion: 2 });
    const other = (await client.request('session/new', { cwd: '/work/a' })).result.sessionId;
    const sessionId = (await client.request('session/new', { cwd: '/work/b' })).result.sessionId;
    await client.request('session/prompt', { sessionId: other, prompt: [{ type: 'text', text: '/autopilot notify' }] });
    assert.equal(chunks(other).at(-1), 'Autopilot notices are off. /autopilot notify here sends them to this thread.');
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot notify here' }] });
    assert.match(chunks(sessionId).at(-1)!, /^Autopilot notices come to this thread\. .*Approve once is the first choice, Reject the second\./s);
    await settle(); await client.server.checkNotices();

    // The gate is asked with the buttons; the 3-choice step is posted as text; the review waits its turn.
    assert.equal(client.held.length, 1);
    const asked = client.held[0];
    assert.equal(asked.params.sessionId, sessionId);
    assert.equal(asked.params.toolCall.title, 'answer Autopilot port: Gate');
    assert.match(asked.params.description, /Merge PR #62 yourself Approve once: Done, continue\. Reject: Skip it\.$/);
    assert.deepEqual(asked.params.options, [{ optionId: 'done', name: 'Done, continue', kind: 'allow_once' }, { optionId: 'skip', name: 'Skip it', kind: 'reject_once' }]);
    assert.ok(chunks(sessionId).some(text => /^Autopilot port needs you \(Gate\): Gate: Merge PR #62 yourself\n/.test(text)));
    assert.ok(chunks(sessionId).some(text => /^Autopilot port needs you \(Mission port-4\): Step 2 failed\n[\s\S]*Answer: \/autopilot decide m-step retry\|skip\|abort\./.test(text)));
    assert.ok(!chunks(sessionId).some(text => text.includes('codex asked for changes')), 'one question asks at a time');
    assert.ok(!client.received.some(message => JSON.stringify(message).includes('d-stopped')), 'a stopped Autopilot is not announced');
    assert.equal(chunks(other).length, 1, 'nothing goes to another thread');
    assert.equal(states(sessionId).at(-1), 'requires_action');
    assert.deepEqual(JSON.parse(readFileSync(notices, 'utf8')).told.map((item: Json) => item.id), ['m-step']);

    // Checking again posts nothing new.
    const before = chunks(sessionId).length;
    await client.server.checkNotices();
    assert.equal(chunks(sessionId).length, before); assert.equal(client.held.length, 1);

    // Reject on the phone is the second choice; it goes to the host's decide path.
    reading = noticeStatus([STEP, REVIEW]); // the host no longer lists the gate once it is answered
    client.answer(asked, 'skip'); await settle();
    assert.deepEqual(decided, [['d-gate', 'skip']]);
    assert.ok(chunks(sessionId).includes('Answered d-gate with skip in VS Code: HIVE: port: gate skipped.'));
    assert.ok(!chunks(sessionId).some(text => text.startsWith('Autopilot port: Gate (id d-gate) is no longer waiting')), 'answered here, so not marked as answered elsewhere');
    assert.equal(client.held.length, 2, 'the next two-choice decision is asked as soon as the first is answered');
    assert.deepEqual(client.held[1].params.options.map((option: Json) => option.optionId), ['fix', 'ignore']);
    assert.match(chunks(sessionId).find(text => text.includes('codex asked for changes'))!, /holds the whole Autopilot/);

    // A stale answer (Telegram won first) is refused by the host, reported, and not asked again while the host still lists it.
    answer = { kind: 'problem', text: 'VS Code: HIVE: No Autopilot decision d-review is waiting: it was answered already, it is not yours, or the id is wrong.' };
    client.answer(client.held[1], 'fix'); await settle();
    assert.match(chunks(sessionId).at(-1)!, /^Not answered\. VS Code: HIVE: No Autopilot decision d-review is waiting/);
    await client.server.checkNotices();
    assert.equal(client.held.length, 2, 'a refused answer is not asked again at every check');
    assert.deepEqual(decided, [['d-gate', 'skip'], ['d-review', 'fix']]);
    assert.equal(states(sessionId).at(-1), 'idle');
    assert.equal(runs.length, 0, 'notices and answers never start a provider turn');
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('Autopilot notices: a question answered elsewhere is withdrawn and marked, a late phone answer changes nothing, and off stops them', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-notices-')); const notices = join(directory, 'notices.json');
  const runs: TurnInput[] = []; const decided: string[] = [];
  let reading: AutopilotStatusReading = noticeStatus([GATE, STEP]);
  const client = harness(join(directory, 'sessions.json'), runs, { notices, hold: true, autopilots: async () => reading, decide: async id => { decided.push(id); return { kind: 'answered', host: 'h', text: 'ok' }; } });
  const chunks = (sessionId: string) => client.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').map(update => update.content.text as string);
  try {
    await client.request('initialize', { protocolVersion: 2 });
    const sessionId = (await client.request('session/new', { cwd: '/work/b' })).result.sessionId;
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot notify here' }] });
    await settle(); await client.server.checkNotices();
    const asked = client.held[0];

    // No host answers for a while: nothing is withdrawn or posted.
    reading = { kind: 'none', last: 'VS Code: HIVE' };
    const before = chunks(sessionId).length;
    await client.server.checkNotices();
    assert.equal(chunks(sessionId).length, before);
    assert.ok(!client.received.some(message => message.method === '$/cancel_request'));

    // Telegram answered both: the asking request is cancelled by its id, and each is marked as no longer waiting.
    reading = noticeStatus([]);
    await client.server.checkNotices();
    const cancel = client.received.find(message => message.method === '$/cancel_request');
    assert.deepEqual(cancel.params, { requestId: asked.id, sessionId });
    assert.ok(chunks(sessionId).includes('Autopilot port: Gate (id d-gate) is no longer waiting: it was answered in Telegram or the Autopilot pane, or its wait ran out.'));
    assert.ok(chunks(sessionId).includes('Autopilot port: Mission port-4 (id m-step) is no longer waiting: it was answered in Telegram or the Autopilot pane, or its wait ran out.'));
    assert.deepEqual(JSON.parse(readFileSync(notices, 'utf8')).told, []);
    client.answer(asked, 'done'); await settle();
    assert.deepEqual(decided, [], 'a late answer to a withdrawn question never reaches the host');

    // A decision answered from this thread is not reported as answered elsewhere.
    reading = noticeStatus([STEP]);
    await client.server.checkNotices();
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot decide m-step retry' }] });
    reading = noticeStatus([]);
    await settle(); await client.server.checkNotices();
    assert.equal(chunks(sessionId).filter(text => text.startsWith('Autopilot port: Mission port-4 (id m-step) is no longer waiting')).length, 1);

    // Off withdraws what is asking and stops notices.
    reading = noticeStatus([GATE]);
    await client.server.checkNotices();
    const second = client.held.at(-1);
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot notify off' }] });
    assert.equal(chunks(sessionId).at(-1), 'Autopilot notices are off. Telegram and the Autopilot pane still ask as before.');
    assert.ok(client.received.some(message => message.method === '$/cancel_request' && message.params.requestId === second.id));
    assert.throws(() => readFileSync(notices), /ENOENT/);
    reading = noticeStatus([{ ...GATE, id: 'd-new' }]);
    const heldBefore = client.held.length;
    await client.server.checkNotices();
    assert.equal(client.held.length, heldBefore);
    assert.equal(runs.length, 0);
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }

  const bareDirectory = mkdtempSync(join(tmpdir(), 'jarvis-acp-'));
  const bare = harness(join(bareDirectory, 'sessions.json'), []);
  try {
    const sessionId = (await bare.request('session/new', { cwd: '/work/repo' })).result.sessionId;
    await bare.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot notify here' }] });
    assert.equal(bare.updates(sessionId).filter(update => update.sessionUpdate === 'agent_message_chunk').at(-1).content.text, 'This bridge cannot send Autopilot notices.');
  } finally { await bare.close(); rmSync(bareDirectory, { recursive: true, force: true }); }
});

test('Autopilot notices wait while a turn runs in the notice thread and go out when it ends', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jarvis-acp-notices-'));
  let release!: () => void; const blocked = new Promise<void>(resolve => { release = resolve; });
  let reading = noticeStatus([]);
  const client = harness(join(directory, 'sessions.json'), [], { notices: join(directory, 'notices.json'), hold: true, autopilots: async () => reading, behaviour: async () => { await blocked; } });
  try {
    await client.request('initialize', { protocolVersion: 2 });
    const sessionId = (await client.request('session/new', { cwd: '/work/b' })).result.sessionId;
    await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/autopilot notify here' }] });
    await settle();
    const turn = client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'a long question' }] });
    await settle();
    reading = noticeStatus([GATE]);
    await client.server.checkNotices();
    assert.equal(client.held.length, 0, 'nothing is asked while the turn runs');
    release(); assert.equal((await turn).result.stopReason, 'end_turn');
    await settle();
    assert.equal(client.held.length, 1, 'the notice goes out when the turn ends');
    const states = client.updates(sessionId).filter(update => update.sessionUpdate === 'state_update').map(update => update.state);
    assert.equal(states.at(-1), 'requires_action');
  } finally { await client.close(); rmSync(directory, { recursive: true, force: true }); }
});
