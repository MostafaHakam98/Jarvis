import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeFolder, isSmoke, parseNative, redact, withoutHandoff } from './collect.js';

const line = (value: unknown) => JSON.stringify(value);

test('Claude transcripts: identity from the head, the latest real request and reply from the tail', () => {
  const head = [line({ type: 'session-owner' }), line({ type: 'user', cwd: '/w', sessionId: 's', message: { content: '<system-reminder>ignored</system-reminder>' } }),
    line({ type: 'user', cwd: '/w', sessionId: 's', message: { content: [{ type: 'text', text: 'Build checkout' }] } })].join('\n');
  const tail = [line({ type: 'user', message: { content: 'Add payments next' } }), line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Payments wired.' }] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } }), line({ type: 'user', message: { content: '[Request interrupted by user]' } }),
    line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent noise' }] } }), '{"truncated'].join('\n');
  const parsed = parseNative('claude', head, tail);
  assert.deepEqual({ cwd: parsed.cwd, id: parsed.id, title: parsed.title, ask: parsed.ask, reply: parsed.reply }, { cwd: '/w', id: 's', title: 'Build checkout', ask: 'Add payments next', reply: 'Payments wired.' });
});

test('Codex rollouts: commentary and injected instructions are not the conversation', () => {
  const head = [line({ type: 'session_meta', payload: { id: 'c1', cwd: '/w' } }), line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions' }] } }),
    line({ type: 'event_msg', payload: { type: 'user_message', message: 'Fix the flaky test' } })].join('\n');
  const tail = [line({ type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Looking…' }] } }),
    line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed.\n\n**Handoff · w** · ✅ Completed\n\n- **Changed:** a\n- **Checks:** b\n- **State:** c\n- **Open:** none\n- **Next:** none\n- **Evidence:** d' }] } })].join('\n');
  const parsed = parseNative('codex', head, tail);
  assert.equal(parsed.title, 'Fix the flaky test');
  assert.equal(parsed.reply, 'Fixed.', 'the excerpt excludes the receipt');
  assert.equal(parsed.handoff?.outcome, 'completed');
});

test('paths, smoke folders, redaction and receipt trimming', () => {
  assert.equal(claudeFolder('/home/me/My.App'), '-home-me-My-App');
  assert.equal(isSmoke('/tmp/jarvis-workspace-12/app'), true);
  assert.equal(isSmoke('/home/me/jarvis'), false);
  assert.equal(redact('token=abc123 and https://user:pw@host/x and sk-abcdefghijkl'), 'token=[redacted] and https://[redacted]@host/x and [redacted]');
  assert.equal(withoutHandoff('Text\n\n---\n\n**Handoff · w** · 🔎 Investigation\n\n- **Changed:** a\n- **Checks:** b\n- **State:** c\n- **Open:** d\n- **Next:** e\n- **Evidence:** f'), 'Text');
});
