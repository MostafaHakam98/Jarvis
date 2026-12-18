import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { AcpConnection, AntigravityAgent, antigravityFailure, antigravityQuotaReply, antigravityWindows, antigravityModels, antigravitySelection, antigravityStep } from './antigravity.js';
import { loginLink } from './auth.js';
import { UsageLimitReached, type AgentEvent, type Ask, type TurnHooks } from './types.js';

type Json = Record<string, any>;
/** The mode IDs agy acp 1.5.25 offers in session/new. */
const AGY_MODES = ['default', 'accept-edits', 'auto', 'plan'];

test('catalog refreshes release their discovery sessions without keeping a worker alive', async () => {
  let live = 0;
  const agent = new AntigravityAgent(() => process.execPath, () => '', () => {
    const f = fixture(); live++;
    f.child.kill = () => { live--; f.child.emit('exit', 0); return true; };
    return f.child;
  });
  try {
    for (let i = 0; i < 30; i++) {
      const catalog = await agent.catalog('/fixture');
      assert.deepEqual(catalog.models.map(model => model.id), ['gemini-4-neon']);
      assert.equal(catalog.defaultModel, 'gemini-4-neon');
      assert.equal(live, 0, 'catalog session must be released after discovery');
    }
  } finally { agent.dispose(); }
});

test('Antigravity releases previous conversations across all permission modes', async () => {
  let live = 0; let launched = 0;
  const agent = new AntigravityAgent(() => process.execPath, () => '', () => {
    const f = fixture(); live++; launched++;
    f.child.kill = () => { live--; f.child.emit('exit', 0); return true; };
    return f.child;
  });
  const hooks: TurnHooks = { emit() {}, ask: async () => ({ kind: 'permission', decision: 'deny' }) };
  try {
    for (const mode of ['ask', 'auto', 'full', 'plan'] as const) for (let i = 0; i < 10; i++) {
      await agent.run({ text: 'fixture', cwd: '/fixture', mode }, hooks, new AbortController().signal);
      assert.equal(live, 1);
    }
    assert.equal(launched, 40);
  } finally { agent.dispose(); }
  assert.equal(live, 0);
});
function fixture(options: { hang?: boolean; replay?: boolean; permission?: boolean; modes?: string[]; silent?: boolean; list?: boolean; reply?: string } = {}) {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdout = new PassThrough(); const stderr = new PassThrough(); const received: Json[] = [];
  const send = (message: Json) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const update = (sessionUpdate: string, extra: Json) => send({ method: 'session/update', params: { sessionId: 'A1', update: { sessionUpdate, ...extra } } });
  let held: Json | undefined;
  const answer = (message: Json, result: Json = {}) => send({ id: message.id, result });
  const complete = () => { update('agent_message_chunk', { content: { type: 'text', text: options.reply ?? 'Tests pass.' } }); if (held) answer(held, { stopReason: 'end_turn' }); };
  const stdin = new Writable({ write(chunk, _, done) {
    for (const line of String(chunk).trim().split('\n')) {
      const message: Json = JSON.parse(line); received.push(message);
      if (message.method === 'initialize') answer(message, { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: options.list ? { list: {} } : {}, auth: { logout: {} } } });
      else if (message.method === 'session/new' || message.method === 'session/load') {
        if (options.replay && message.method === 'session/load') {
          update('user_message_chunk', { content: { type: 'text', text: 'Old question' } });
          update('agent_message_chunk', { content: { type: 'text', text: 'Old ' } });
          update('agent_message_chunk', { content: { type: 'text', text: 'reply' } });
        }
        answer(message, { sessionId: 'A1', modes: { availableModes: (options.modes ?? AGY_MODES).map(id => ({ id })) },
          models: { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }, { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' }] } });
        update('available_commands_update', { availableCommands: [{ name: 'fixture', description: 'Fixture skill' }] });
      } else if (message.method === 'session/list') answer(message, { sessions: [
        { sessionId: 'A1', cwd: '/fixture', title: 'Create  File', updatedAt: '2026-12-05T16:54:21Z' },
        { sessionId: 'B2', cwd: '/elsewhere', title: 'Other folder', updatedAt: '2026-12-05T16:54:21Z' },
      ] });
      else if (message.method === 'session/prompt' && options.silent) answer(message, { stopReason: 'end_turn' });
      else if (message.method === 'session/prompt') {
        held = message;
        update('agent_thought_chunk', { content: { type: 'text', text: 'Checking.' } });
        // agy describes commands in rawInput, not in content.
        update('tool_call', { toolCallId: 'T1', title: 'npm test', kind: 'execute', status: 'in_progress', rawInput: { CommandLine: 'npm test' } });
        // agy 1.5.25 offers Allow and Deny only.
        if (options.permission) send({ id: 900, method: 'session/request_permission', params: { sessionId: 'A1', toolCall: { title: 'npm test', rawInput: { CommandLine: 'npm test' } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'deny' }] } });
        else if (!options.hang) complete();
      } else if (message.id === 900) complete();
      else if (message.method === 'session/cancel') { if (held) answer(held, { stopReason: 'cancelled' }); }
      else if (message.id !== undefined && message.method) answer(message);
    }
    done();
  } });
  Object.assign(child, { stdin, stdout, stderr, kill: () => { child.emit('exit', 0); return true; } });
  const events: AgentEvent[] = []; const asks: Ask[] = [];
  const hooks: TurnHooks = { emit: event => events.push(event), ask: async ask => { asks.push(ask); return { kind: 'permission', decision: 'deny' }; } };
  const agent = new AntigravityAgent(() => process.execPath, () => '', () => child);
  return { child, agent, received, events, hooks, asks, send, update };
}

test('Antigravity streams separate thinking/tools/text, sends images and uses unique IDs across turns', async () => {
  const f = fixture();
  try {
    const input = { text: 'Check tests', cwd: '/fixture', mode: 'ask' as const, model: 'gemini-4-neon-low', images: [{ mimeType: 'image/png' as const, base64: 'image-data' }] };
    await f.agent.run(input, f.hooks, new AbortController().signal);
    assert.ok(f.events.some(event => event.type === 'thinkingDone' && event.text === 'Checking.'));
    assert.ok(f.events.some(event => event.type === 'textDone' && event.text === 'Tests pass.'));
    assert.ok(f.events.some(event => event.type === 'tool' && event.output === 'npm test'), 'command text comes from rawInput');
    assert.ok(f.events.some(event => event.type === 'tool' && event.title === 'Run' && event.detail === 'npm test'), 'the ACP kind names the step; the raw title is its detail');
    const prompt = f.received.find(message => message.method === 'session/prompt')!;
    assert.deepEqual(prompt.params.prompt[1], { type: 'image', mimeType: 'image/png', data: 'image-data' });
    assert.equal(f.received.find(message => message.method === 'session/set_model')?.params.modelId, 'gemini-4-neon-low');
    const before = new Set(f.events.filter(event => event.type === 'textDone').map(event => event.id));
    await f.agent.run({ ...input, conversationId: 'A1' }, f.hooks, new AbortController().signal);
    const replies = f.events.filter(event => event.type === 'textDone');
    assert.equal(replies.length, 2); assert.ok(!before.has(replies[1]!.id));
    assert.equal(f.received.filter(message => message.method === 'session/new').length, 1);
  } finally { f.agent.dispose(); }
});

test('Antigravity keeps the text path: a step result schema sends nothing new and leaves its modes alone', async () => {
  const runs: Json[][] = [];
  for (const outputSchema of [undefined, { type: 'object' }]) {
    const f = fixture();
    try {
      await f.agent.run({ text: 'Step 1', mode: 'full', cwd: '/fixture', unattended: true, ...(outputSchema ? { outputSchema } : {}) }, f.hooks, new AbortController().signal);
      runs.push(f.received.map(message => ({ method: message.method, params: message.params })));
      assert.ok(f.events.some(event => event.type === 'textDone' && event.text === 'Tests pass.'), 'the reply is text, read through the markers');
    } finally { f.agent.dispose(); }
  }
  assert.deepEqual(runs[1], runs[0], 'the same requests, the same mode, with or without the schema');
  assert.doesNotMatch(JSON.stringify(runs[1]), /schema/i);
});

test('Jarvis modes map to the mode IDs agy offers', async () => {
  for (const [mode, expected] of [['ask', 'default'], ['auto', 'accept-edits'], ['full', 'auto'], ['plan', 'plan']] as const) {
    const f = fixture();
    try {
      await f.agent.run({ text: 'Go', mode, cwd: '/fixture' }, f.hooks, new AbortController().signal);
      assert.equal(f.received.find(message => message.method === 'session/set_mode')?.params.modeId, expected);
    } finally { f.agent.dispose(); }
  }
});

test('Antigravity permission denials are returned with the agent-provided option ID', async () => {
  const f = fixture({ permission: true });
  try {
    await f.agent.run({ text: 'Test', mode: 'ask', cwd: '/fixture' }, f.hooks, new AbortController().signal);
    assert.equal(f.asks[0]?.kind, 'permission');
    assert.equal(f.asks[0]?.kind === 'permission' && f.asks[0].canAlways, false);
    assert.equal(f.asks[0]?.kind === 'permission' && f.asks[0].detail, 'npm test');
    assert.deepEqual(f.received.find(message => message.id === 900)?.result, { outcome: { outcome: 'selected', optionId: 'deny' } });
  } finally { f.agent.dispose(); }
});

test('Full access honors host permission decisions instead of bypassing its policy', async () => {
  const f = fixture({ permission: true });
  try {
    await f.agent.run({ text: 'Test', mode: 'full', cwd: '/fixture' }, { ...f.hooks, ask: async () => ({ kind: 'permission', decision: 'allow' }) }, new AbortController().signal);
    assert.deepEqual(f.received.find(message => message.id === 900)?.result, { outcome: { outcome: 'selected', optionId: 'allow' } });
  } finally { f.agent.dispose(); }
  const g = fixture({ permission: true });
  try {
    await g.agent.run({ text: 'Test', mode: 'full', cwd: '/fixture' }, g.hooks, new AbortController().signal);
    assert.equal(g.asks.length, 1);
    assert.deepEqual(g.received.find(message => message.id === 900)?.result, { outcome: { outcome: 'selected', optionId: 'deny' } });
  } finally { g.agent.dispose(); }
});

test('Antigravity fails closed when plan mode is unavailable', async () => {
  const f = fixture({ modes: ['default', 'accept-edits', 'auto'] });
  try {
    await assert.rejects(f.agent.run({ text: 'Plan', mode: 'plan', cwd: '/fixture' }, f.hooks, new AbortController().signal), /does not support plan mode/);
    assert.ok(!f.received.some(message => message.method === 'session/prompt'));
  } finally { f.agent.dispose(); }
});

test('resuming an Antigravity session does not duplicate its replayed history', async () => {
  const f = fixture({ replay: true });
  try {
    await f.agent.run({ text: 'Continue', mode: 'ask', cwd: '/fixture', conversationId: 'A1' }, f.hooks, new AbortController().signal);
    assert.ok(!f.events.some(event => event.type === 'text' && event.delta.includes('Old')));
    assert.equal(f.received.filter(message => message.method === 'session/load').length, 1);
  } finally { f.agent.dispose(); }
});

test('history joins replayed chunks into whole messages', async () => {
  const f = fixture({ replay: true });
  try {
    assert.deepEqual(await f.agent.history('/fixture', 'A1'), [{ role: 'user', text: 'Old question' }, { role: 'assistant', text: 'Old reply' }]);
  } finally { f.agent.dispose(); }
});

test('native sessions are listed for this folder only, and not at all without the capability', async () => {
  const f = fixture({ list: true });
  try {
    assert.deepEqual(await f.agent.list('/fixture'), [{ id: 'A1', title: 'Create File', updatedAt: Date.parse('2026-12-05T16:54:21Z') }]);
  } finally { f.agent.dispose(); }
  const g = fixture();
  try {
    assert.deepEqual(await g.agent.list('/fixture'), []);
    assert.ok(!g.received.some(message => message.method === 'session/list'));
  } finally { g.agent.dispose(); }
});

test('Antigravity cancellation reaches ACP and never emits a successful completion', async () => {
  const f = fixture({ hang: true }); const controller = new AbortController();
  try {
    const run = f.agent.run({ text: 'Test', mode: 'ask', cwd: '/fixture' }, f.hooks, controller.signal);
    while (!f.received.some(message => message.method === 'session/prompt')) await new Promise(resolve => setImmediate(resolve));
    controller.abort(); await run;
    assert.ok(f.received.some(message => message.method === 'session/cancel'));
    assert.ok(!f.events.some(event => event.type === 'done'));
  } finally { f.agent.dispose(); }
});

test('ACP rejects pending calls on process exit instead of leaving the UI waiting', async () => {
  const f = fixture({ hang: true }); const rpc = new AcpConnection(f.child);
  const waiting = rpc.request('session/prompt', {}, 1000);
  f.child.emit('exit', 1);
  await assert.rejects(waiting, /Antigravity closed/); rpc.dispose();
});

test('sign-out uses the ACP logout the CLI advertises', async () => {
  const f = fixture();
  try {
    await f.agent.logout();
    assert.ok(f.received.some(message => message.method === 'logout'));
  } finally { f.agent.dispose(); }
});

test('sign-in output exposes only provider-owned HTTPS URLs', () => {
  assert.equal(loginLink('token SECRET https://evil.test/?token=SECRET'), undefined);
  assert.equal(loginLink('https://accounts.google.com.evil.test/oauth'), undefined);
  assert.equal(loginLink('https://user:password@auth.openai.com/oauth'), undefined);
  assert.equal(loginLink('Go to https://claude.ai/oauth/authorize?state=abc\n'), 'https://claude.ai/oauth/authorize?state=abc');
});

test('Antigravity quota errors are usage limits; other RPC errors are not', () => {
  assert.ok(antigravityFailure({ code: 429, message: 'Too many requests' }) instanceof UsageLimitReached);
  assert.ok(antigravityFailure({ code: -32603, message: 'Internal error', data: { status: 'RESOURCE_EXHAUSTED' } }) instanceof UsageLimitReached);
  assert.ok(antigravityFailure({ message: 'You have exhausted your capacity on this model.' }) instanceof UsageLimitReached);
  const other = antigravityFailure({ code: -32603, message: 'Internal error' });
  assert.ok(!(other instanceof UsageLimitReached));
  assert.equal(other.message, 'Antigravity: Internal error');
  assert.match(antigravityFailure({ code: -32000, message: 'Authentication required' }).message, /sign in from Accounts/);
});

test('a quota notice agy writes as its reply ends the turn as a usage limit with the reset time, not as "Done"', async () => {
  const notice = 'Individual quota reached for Gemini Models. Resets in 4h11m10s.';
  const f = fixture({ reply: notice });
  try {
    const before = Date.now();
    const error = await f.agent.run({ text: 'Fix it', mode: 'ask', cwd: '/fixture' }, f.hooks, new AbortController().signal).then(() => undefined, (failure: unknown) => failure);
    assert.ok(error instanceof UsageLimitReached);
    assert.equal(error.message, `Antigravity usage limit reached. ${notice}`);
    const wait = (4 * 3600 + 11 * 60 + 10) * 1000;
    assert.ok(error.resetsAt! >= before + wait && error.resetsAt! <= Date.now() + wait);
    assert.ok(!f.events.some(event => event.type === 'done'));
  } finally { f.agent.dispose(); }
});

test('only a short reply that announces a limit counts as one', () => {
  const now = 1_000_000;
  assert.equal(antigravityQuotaReply('Quota exceeded. Resets in 2 hours 30 minutes', now)?.resetsAt, now + 2.5 * 3600_000);
  assert.equal(antigravityQuotaReply('You have used your daily quota. It resets in 45m.', now)?.resetsAt, now + 45 * 60_000);
  assert.ok(antigravityQuotaReply('Individual quota reached.', now) instanceof UsageLimitReached);
  assert.equal(antigravityQuotaReply('Individual quota reached.', now)?.resetsAt, undefined);
  assert.equal(antigravityQuotaReply('Tests pass.', now), undefined);
  assert.equal(antigravityQuotaReply('I raised the quota in config.ts and the tests pass.', now), undefined);
  assert.equal(antigravityQuotaReply(`Quota reached. ${'x'.repeat(700)}`, now), undefined, 'a long answer that mentions a quota is an answer');
});

test('a generic ACP "Internal error" shows the cause the CLI attached to it', () => {
  assert.equal(antigravityFailure({ code: -32603, message: 'Internal error', data: { details: 'Invalid or unavailable mode: x' } }).message, 'Antigravity: Invalid or unavailable mode: x');
  assert.equal(antigravityFailure({ code: -32602, message: 'Session not found', data: 'A9' }).message, 'Antigravity: Session not found: A9');
});

test('Antigravity steps are named from the ACP kind, with paths from the workspace root and the full path as the tooltip', () => {
  const cwd = '/home/u/Desktop/app'; const home = '/home/u';
  assert.deepEqual(antigravityStep({ kind: 'read', title: 'File Desktop/app/src/a.ts', locations: [{ path: '/home/u/Desktop/app/src/a.ts' }] }, cwd, 'read', home),
    { title: 'Read', detail: 'File src/a.ts', fullDetail: '/home/u/Desktop/app/src/a.ts' });
  assert.deepEqual(antigravityStep({ title: 'Directory Desktop/app' }, cwd, 'read', home), { title: 'Read', detail: 'Directory .', fullDetail: 'Directory Desktop/app' }, 'without a location, the raw title is the full detail');
  assert.deepEqual(antigravityStep({ title: 'cd /home/u/Desktop/app && npm test' }, cwd, 'execute', home), { title: 'Run', detail: 'npm test', fullDetail: 'cd /home/u/Desktop/app && npm test' });
  assert.deepEqual(antigravityStep({ title: 'git status' }, cwd, 'execute', home), { title: 'Run', detail: 'git status' }, 'an unchanged detail needs no tooltip');
  assert.deepEqual(antigravityStep({ title: '"acp tool kind" on Web' }, cwd, 'fetch', home), { title: 'Fetch', detail: '"acp tool kind" on Web' });
  assert.equal(antigravityStep({ title: 'File Desktop/application/x.ts' }, cwd, 'edit', home).detail, 'File Desktop/application/x.ts', 'a sibling folder with the same prefix keeps its path');
  for (const [kind, title] of [['search', 'Search'], ['edit', 'Edit'], ['delete', 'Edit'], ['move', 'Edit'], ['think', 'Plan']]) assert.equal(antigravityStep({ title: 'x' }, cwd, kind, home).title, title);
  assert.deepEqual(antigravityStep({ title: 'Custom tool' }, cwd, 'other', home), { title: 'Custom tool' }, 'other kinds keep the raw title');
  assert.deepEqual(antigravityStep({}, cwd, 'read', home), { title: 'Read' }, 'a status-only update keeps the kind title');
  assert.deepEqual(antigravityStep({}, cwd, undefined, home), {});
});

test('quota buckets from agy usage become usage windows; unset reset times are dropped', () => {
  // Shape captured from agy usage --json 1.5.25.
  const report = { status: 'SUCCESS', command: { data: { groups: [
    { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.75, reset_time: '2999-12-12T16:54:14Z' }, { window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] },
  ] } } };
  assert.deepEqual(antigravityWindows(report), [
    { label: 'Gemini Models · weekly', usedPercent: 25, resetsAt: Math.floor(Date.parse('2999-12-12T16:54:14Z') / 1000) },
    { label: 'Gemini Models · 5 hours', usedPercent: 0 },
  ]);
  assert.deepEqual(antigravityWindows({}), []);
});

test('a turn Antigravity ends without any reply is a visible failure, not "Done"; commands may print nothing', async () => {
  const f = fixture({ silent: true });
  try {
    await assert.rejects(f.agent.run({ text: 'Hi', mode: 'ask', cwd: '/fixture' }, f.hooks, new AbortController().signal), /finished without replying.*again/);
    assert.ok(!f.events.some(event => event.type === 'done'));
    await f.agent.run({ text: '/compact', mode: 'ask', cwd: '/fixture', conversationId: 'A1' }, f.hooks, new AbortController().signal);
    assert.ok(f.events.some(event => event.type === 'done'));
  } finally { f.agent.dispose(); }
});

test('shared instructions reach an old Antigravity session once even without system-prompt support', async () => {
  const f = fixture();
  const agent = new AntigravityAgent(() => process.execPath, () => '', () => f.child);
  try {
    const input = { text: 'Continue', instructions: 'Use the task receipt.', conversationId: 'A1', cwd: '/fixture', mode: 'ask' as const };
    await agent.run(input, f.hooks, new AbortController().signal);
    await agent.run(input, f.hooks, new AbortController().signal);
    const prompts = f.received.filter(message => message.method === 'session/prompt');
    assert.match(prompts[0]!.params.prompt[0].text, /Use the task receipt/);
    assert.equal(prompts[1]!.params.prompt[0].text, 'Continue');
  } finally { agent.dispose(); }
});

test('Antigravity groups effort variants without inventing GPT models or splitting unrelated IDs', () => {
  const catalog = antigravityModels({ models: { currentModelId: 'gemini-demo-high', availableModels: [
    { modelId: 'gemini-demo-high', name: 'Gemini Demo (High)' }, { modelId: 'gemini-demo-low', name: 'Gemini Demo (Low)' },
    { modelId: 'gpt-demo-medium', name: 'GPT Demo (Medium)' }, { modelId: 'other-high', name: 'High model' },
  ] } }, [{ name: 'Gemini Models', models: ['gemini demo'] }]);
  assert.equal(catalog.models.length, 3);
  assert.deepEqual(catalog.models[0]?.efforts, ['low', 'high']);
  assert.equal(catalog.models[0]?.quota, 'Gemini Models');
  assert.equal(catalog.models[0]?.defaultEffort, 'high');
  assert.equal(catalog.models[1]?.group, 'GPT');
  assert.equal(catalog.models[2]?.id, 'other-high');
  assert.equal(catalog.defaultModel, 'gemini-demo');
  const available = ['gemini-demo-high', 'gemini-demo-low'];
  assert.deepEqual(antigravitySelection('gemini-demo', 'low', available), { modelId: 'gemini-demo-low' });
  assert.deepEqual(antigravitySelection('gemini-demo-high', 'low', available), { modelId: 'gemini-demo-low' });
  assert.deepEqual(antigravitySelection('gemini-demo', undefined, available), { base: 'gemini-demo' });
  assert.deepEqual(antigravitySelection('', 'high', available), { thought: 'high' });
  assert.equal(antigravityModels({ models: { currentModelId: 'custom-model-id', availableModels: [] } }).defaultModel, 'custom-model-id');
  assert.equal(antigravityModels({ models: { availableModels: [{ modelId: 'gemini-demo-low', name: 'Gemini Demo (Low)' }] } }).defaultModel, undefined);
});
