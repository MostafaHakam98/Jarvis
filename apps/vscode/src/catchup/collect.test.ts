import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS, claudeFolder, isSmoke, parseNative, receiptKey, redact, scanReceipts, withoutHandoff } from './collect.js';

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

const receiptText = (changed: string, next: string) => `Done.\n\n**Handoff · w** · ✅ Completed\n\n- **Changed:** ${changed}\n- **Checks:** b\n- **State:** c\n- **Open:** none\n- **Next:** ${next}\n- **Evidence:** d`;

test('every receipt in a conversation is kept with its time, and later prompts are counted rather than erasing it', () => {
  const tail = [
    line({ type: 'user', timestamp: '2026-11-20T08:00:00Z', message: { content: 'Build it' } }),
    line({ type: 'assistant', timestamp: '2026-11-20T09:00:00Z', message: { content: [{ type: 'text', text: receiptText('First pass', 'Review it') }] } }),
    line({ type: 'user', timestamp: '2026-11-20T10:00:00Z', message: { content: 'Polish it' } }),
    line({ type: 'assistant', timestamp: '2026-11-20T11:00:00Z', message: { content: [{ type: 'text', text: receiptText('Second pass', 'Ship it') }] } }),
    line({ type: 'user', message: { content: 'One more question' } }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Sure, here is the answer without a receipt.' }] } }),
    line({ type: 'user', message: { content: 'And another' } }),
  ].join('\n');
  const parsed = parseNative('claude', line({ type: 'user', cwd: '/w', sessionId: 's', message: { content: 'Build it' } }), tail);
  assert.deepEqual(parsed.receipts!.map(item => [item.handoff.changed, item.at]), [['First pass', Date.parse('2026-11-20T09:00:00Z')], ['Second pass', Date.parse('2026-11-20T11:00:00Z')]]);
  assert.equal(parsed.handoff!.changed, 'Second pass', 'the newest receipt survives a later reply without one');
  assert.equal(parsed.promptsAfter, 2);
  const [first] = parsed.receipts!;
  assert.equal(receiptKey('claude', 's', first!.handoff), receiptKey('claude', 's', { ...first!.handoff }), 'the same receipt keys the same in any copy');
  assert.notEqual(receiptKey('claude', 's', first!.handoff), receiptKey('claude', 'other', first!.handoff));
});

test('a receipt buried under megabytes of screenshots is still found, and prompts after it are counted', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'catchup-scan-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 's.jsonl');
  const image = line({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'image', source: { data: 'A'.repeat(400_000) } }] }] } });
  const rows = [line({ type: 'user', cwd: '/w', sessionId: 's', message: { content: 'Ship it' } }),
    line({ type: 'assistant', timestamp: '2026-11-20T20:18:00Z', message: { content: [{ type: 'text', text: receiptText('Packaged 0.13.0', 'Restart Jarvis') }] } }),
    line({ type: 'user', message: { content: 'Now improve the handoff' } }), ...Array(10).fill(image)];
  await writeFile(file, rows.join('\n') + '\n');
  const tail = rows.join('\n').slice(-LIMITS.tailBytes);
  assert.equal(parseNative('claude', rows[0]!, tail).receipts, undefined, 'the tail alone misses it (the old behavior)');
  const scanned = await scanReceipts('claude', file);
  assert.deepEqual(scanned.receipts.map(item => item.handoff.changed), ['Packaged 0.13.0']);
  assert.equal(scanned.promptsAfter, 1, 'tool results with screenshots are not prompts');
});
