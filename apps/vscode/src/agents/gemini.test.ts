import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { AcpConnection, GeminiAgent, geminiFailure } from './gemini.js';
import { loginLink } from './auth.js';
import { UsageLimitReached, type AgentEvent, type Ask, type TurnHooks } from './types.js';

type Json = Record<string, any>;

test('catalog refreshes release their discovery sessions without keeping a worker alive', async () => {
  let live = 0;
  const agent = new GeminiAgent(() => process.execPath, () => '', () => {
    const f = fixture(); live++;
    f.child.kill = () => { live--; f.child.emit('exit', 0); return true; };
    return f.child;
  });
  // Discovery uses native account readiness; the fixture has no account file.
  agent.connection = async () => ({ label: 'fixture' });
  try {
    for (let i = 0; i < 30; i++) {
      await agent.catalog('/fixture');
      assert.equal(live, 0, 'catalog session must be released after discovery');
    }
  } finally { agent.dispose(); }
});

test('Gemini releases previous conversations across all permission modes', async () => {
  let live = 0; let launched = 0;
  const agent = new GeminiAgent(() => process.execPath, () => '', () => {
    const f = fixture({ plan: true }); live++; launched++;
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
function fixture(options: { plan?: boolean; hang?: boolean; replay?: boolean; permission?: boolean; modes?: string[]; modeError?: Json; silent?: boolean } = {}) {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdout = new PassThrough(); const stderr = new PassThrough(); const received: Json[] = [];
  const send = (message: Json) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const update = (sessionUpdate: string, extra: Json) => send({ method: 'session/update', params: { sessionId: 'G1', update: { sessionUpdate, ...extra } } });
  let held: Json | undefined;
  const answer = (message: Json, result: Json = {}) => send({ id: message.id, result });
  const complete = () => { update('agent_message_chunk', { content: { type: 'text', text: 'Tests pass.' } }); if (held) answer(held, { stopReason: 'end_turn' }); };
  const stdin = new Writable({ write(chunk, _, done) {
    for (const line of String(chunk).trim().split('\n')) {
      const message: Json = JSON.parse(line); received.push(message);
      if (message.method === 'initialize') answer(message, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
      else if (message.method === 'session/new' || message.method === 'session/load') {
        if (options.replay && message.method === 'session/load') update('agent_message_chunk', { content: { type: 'text', text: 'Old reply' } });
        answer(message, { sessionId: 'G1', modes: { availableModes: (options.modes ?? ['default', 'auto_edit', 'yolo', ...(options.plan ? ['plan'] : [])]).map(id => ({ id })) } });
      } else if (message.method === 'session/set_mode' && options.modeError) send({ id: message.id, error: options.modeError });
      else if (message.method === 'session/prompt' && options.silent) answer(message, { stopReason: 'end_turn' });
      else if (message.method === 'session/prompt') {
        held = message;
        update('agent_thought_chunk', { content: { type: 'text', text: 'Checking.' } });
        update('tool_call', { toolCallId: 'T1', title: 'Run tests', status: 'in_progress' });
        if (options.permission) send({ id: 900, method: 'session/request_permission', params: { sessionId: 'G1', toolCall: { title: 'Run tests' },
          options: [{ kind: 'allow_once', optionId: 'one' }, { kind: 'allow_always', optionId: 'always' }, { kind: 'reject_once', optionId: 'no' }] } });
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
  const agent = new GeminiAgent(() => process.execPath, () => '', () => child);
  return { child, agent, received, events, hooks, asks, send, update };
}

test('Gemini streams separate thinking/tools/text, sends images and uses unique IDs across turns', async () => {
  const f = fixture({ plan: true });
  try {
    const input = { text: 'Check tests', cwd: '/fixture', mode: 'ask' as const, model: 'reported-model', images: [{ mimeType: 'image/png' as const, base64: 'image-data' }] };
    await f.agent.run(input, f.hooks, new AbortController().signal);
    assert.ok(f.events.some(event => event.type === 'thinkingDone' && event.text === 'Checking.'));
    assert.ok(f.events.some(event => event.type === 'textDone' && event.text === 'Tests pass.'));
    const prompt = f.received.find(message => message.method === 'session/prompt')!;
    assert.deepEqual(prompt.params.prompt[1], { type: 'image', mimeType: 'image/png', data: 'image-data' });
    assert.equal(f.received.find(message => message.method === 'session/set_model')?.params.modelId, 'reported-model');
    const before = new Set(f.events.filter(event => event.type === 'textDone').map(event => event.id));
    await f.agent.run({ ...input, conversationId: 'G1' }, f.hooks, new AbortController().signal);
    const replies = f.events.filter(event => event.type === 'textDone');
    assert.equal(replies.length, 2); assert.ok(!before.has(replies[1]!.id));
    assert.equal(f.received.filter(message => message.method === 'session/new').length, 1);
  } finally { f.agent.dispose(); }
});

test('Gemini permission denials are returned with the agent-provided option ID', async () => {
  const f = fixture({ permission: true });
  try {
    await f.agent.run({ text: 'Test', mode: 'ask', cwd: '/fixture' }, f.hooks, new AbortController().signal);
    assert.equal(f.asks[0]?.kind, 'permission');
    assert.deepEqual(f.received.find(message => message.id === 900)?.result, { outcome: { outcome: 'selected', optionId: 'no' } });
  } finally { f.agent.dispose(); }
});

test('Gemini fails closed when plan mode is unavailable', async () => {
  const f = fixture();
  try {
    await assert.rejects(f.agent.run({ text: 'Plan', mode: 'plan', cwd: '/fixture' }, f.hooks, new AbortController().signal), /does not support plan mode/);
    assert.ok(!f.received.some(message => message.method === 'session/prompt'));
  } finally { f.agent.dispose(); }
});

test('resuming a Gemini session does not duplicate its replayed history', async () => {
  const f = fixture({ replay: true });
  try {
    await f.agent.run({ text: 'Continue', mode: 'ask', cwd: '/fixture', conversationId: 'G1' }, f.hooks, new AbortController().signal);
    assert.ok(!f.events.some(event => event.type === 'text' && event.delta.includes('Old reply')));
    assert.equal(f.received.filter(message => message.method === 'session/load').length, 1);
  } finally { f.agent.dispose(); }
});

test('Gemini cancellation reaches ACP and never emits a successful completion', async () => {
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
  await assert.rejects(waiting, /Gemini closed/); rpc.dispose();
});

test('sign-in output exposes only provider-owned HTTPS URLs', () => {
  assert.equal(loginLink('token SECRET https://evil.test/?token=SECRET'), undefined);
  assert.equal(loginLink('https://accounts.google.com.evil.test/oauth'), undefined);
  assert.equal(loginLink('https://user:password@auth.openai.com/oauth'), undefined);
  assert.equal(loginLink('Go to https://claude.ai/oauth/authorize?state=abc\n'), 'https://claude.ai/oauth/authorize?state=abc');
});

test('Gemini quota errors are usage limits; other RPC errors are not', () => {
  assert.ok(geminiFailure({ code: 429, message: 'Too many requests' }) instanceof UsageLimitReached);
  assert.ok(geminiFailure({ code: -32603, message: 'Internal error', data: { status: 'RESOURCE_EXHAUSTED' } }) instanceof UsageLimitReached);
  assert.ok(geminiFailure({ message: 'You have exhausted your capacity on this model.' }) instanceof UsageLimitReached);
  const other = geminiFailure({ code: -32603, message: 'Internal error' });
  assert.ok(!(other instanceof UsageLimitReached));
  assert.equal(other.message, 'Gemini: Internal error');
});

test('a generic ACP "Internal error" shows the cause the CLI attached to it', () => {
  assert.equal(geminiFailure({ code: -32603, message: 'Internal error', data: { details: 'Invalid or unavailable mode: x' } }).message, 'Gemini: Invalid or unavailable mode: x');
  assert.equal(geminiFailure({ code: -32602, message: 'Session not found', data: 'G9' }).message, 'Gemini: Session not found: G9');
});

test('Full access in a folder Gemini does not trust explains the fix instead of "Internal error"', async () => {
  // The CLI's reply, as captured from gemini --acp 0.68 in an untrusted folder.
  const f = fixture({ modeError: { code: -32603, message: 'Internal error', data: { details: 'Cannot enable privileged approval modes in an untrusted folder.' } } });
  try {
    await assert.rejects(f.agent.run({ text: 'Hi', mode: 'full', cwd: '/media/drive' }, f.hooks, new AbortController().signal),
      (error: Error) => /Full access/.test(error.message) && /\/media\/drive/.test(error.message) && /\/permissions trust/.test(error.message) && /Ask first or Plan/.test(error.message));
    assert.ok(!f.received.some(message => message.method === 'session/prompt'), 'nothing is sent in a mode Gemini refused');
  } finally { f.agent.dispose(); }
});

test('Auto mode uses the mode ID this Gemini CLI offers (autoEdit, or auto_edit on older CLIs)', async () => {
  for (const [offered, expected] of [[['default', 'autoEdit', 'yolo', 'plan'], 'autoEdit'], [['default', 'auto_edit', 'yolo'], 'auto_edit']] as const) {
    const f = fixture({ modes: [...offered] });
    try {
      await f.agent.run({ text: 'Edit', mode: 'auto', cwd: '/fixture' }, f.hooks, new AbortController().signal);
      assert.equal(f.received.find(message => message.method === 'session/set_mode')?.params.modeId, expected);
      // A resumed in-memory session has no mode list of its own; the offered IDs are remembered.
      await f.agent.run({ text: 'Again', mode: 'auto', cwd: '/fixture', conversationId: 'G1' }, f.hooks, new AbortController().signal);
      assert.deepEqual(f.received.filter(message => message.method === 'session/set_mode').map(message => message.params.modeId), [expected, expected]);
    } finally { f.agent.dispose(); }
  }
});

test('a turn Gemini ends without any reply is a visible failure, not "Done"; commands may print nothing', async () => {
  const f = fixture({ silent: true });
  try {
    await assert.rejects(f.agent.run({ text: 'Hi', mode: 'ask', cwd: '/fixture' }, f.hooks, new AbortController().signal), /finished without replying.*send it again/);
    assert.ok(!f.events.some(event => event.type === 'done'));
    await f.agent.run({ text: '/memory refresh', mode: 'ask', cwd: '/fixture', conversationId: 'G1' }, f.hooks, new AbortController().signal);
    assert.ok(f.events.some(event => event.type === 'done'));
  } finally { f.agent.dispose(); }
});
