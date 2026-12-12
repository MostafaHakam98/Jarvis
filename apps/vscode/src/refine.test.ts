import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRefiner, brief, cleanRefined, refineRequest, worthRefining } from './refine.js';
import type { Agent, AgentId, Completion } from './agents/types.js';

test('only real requests are enhanced', () => {
  assert.equal(worthRefining('yes'), false);
  assert.equal(worthRefining('go on then'), false);
  assert.equal(worthRefining('/review the last commit please'), false);
  assert.equal(worthRefining('بص على الـ login وشيل التكرار'), true);
});

test('wrapped replies are unwrapped and the original always travels with the prompt', () => {
  assert.equal(cleanRefined('```\nFix the bug.\n```'), 'Fix the bug.');
  assert.equal(cleanRefined('Prompt: "Fix the bug."'), 'Fix the bug.');
  assert.equal(brief('Fix it.', 'fix it'), 'Fix it.\n\n---\nOriginal request, verbatim, for reference: fix it');
  assert.equal(brief('fix it', 'fix it'), 'fix it');
});

test('the request carries mode, input kind, conversation and attachments', () => {
  const text = refineRequest({ text: 'do the same here', voice: true, executor: 'codex', mode: 'plan', cwd: '/w', workspace: 'w',
    attachments: [{ label: 'a.ts:1-3', content: 'code' }], recent: [{ role: 'user', text: 'rename foo' }] });
  assert.match(text, /User: rename foo/);
  assert.match(text, /- a\.ts:1-3\ncode/);
  assert.match(text, /plan only.*spoken/);
  assert.match(text, /<<<\ndo the same here\n>>>/);
});

test('the refiner uses the chosen agent and model, and falls back to the executor when it is unavailable', async () => {
  const calls: { id: AgentId; request: Completion }[] = [];
  const fake = (id: AgentId, ready: boolean): Agent => ({ id, label: id === 'claude' ? 'Claude' : 'Codex', async check() { if (!ready) throw new Error('missing'); },
    async list() { return []; }, async history() { return []; }, async run() {}, dispose() {},
    async complete(request) { calls.push({ id, request }); return 'Better prompt.'; } });
  const input = { text: 'make it faster please', voice: false, executor: 'codex' as const, mode: 'ask' as const, cwd: '/w', workspace: 'w', attachments: [{ label: 'image.png', content: '', image: { mimeType: 'image/png' as const, base64: 'first' } }, { label: 'image.png', content: '', image: { mimeType: 'image/png' as const, base64: 'second' } }], recent: [] };
  const refined = await new AgentRefiner({ claude: fake('claude', true), antigravity: fake('antigravity', true), codex: fake('codex', true) }, () => ({ mode: 'auto', agent: 'claude', model: '' })).refine(input, new AbortController().signal);
  assert.deepEqual(refined, { text: 'Better prompt.', by: 'Claude · sonnet' });
  assert.equal(calls[0]!.request.model, 'sonnet');
  assert.deepEqual(calls[0]!.request.images, input.attachments.map(item => item.image));
  assert.match(calls[0]!.request.prompt, /image.png/);
  assert.match(calls[0]!.request.instructions, /goes to Codex/);
  const fallback = await new AgentRefiner({ claude: fake('claude', false), antigravity: fake('antigravity', true), codex: fake('codex', true) }, () => ({ mode: 'auto', agent: 'claude', model: 'opus' })).refine(input, new AbortController().signal);
  assert.equal(fallback.by, 'Codex');
  assert.equal(calls[1]!.request.model, undefined);
  assert.deepEqual(calls[1]!.request.images, input.attachments.map(item => item.image));
});

test('enhancement uses its own explicit provider/model and labels the route separately from execution', async () => {
  let request: Completion | undefined;
  const fake = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; }, async run() {}, dispose() {},
    async complete(value) { request = value; return 'Improved request.'; } });
  const refiner = new AgentRefiner({ claude: fake('claude'), antigravity: fake('antigravity'), codex: fake('codex') }, () => ({ mode: 'auto', agent: 'codex', model: 'sonnet-on-gateway', provider: 'proxy' }));
  const result = await refiner.refine({ text: 'Improve this request please', voice: false, executor: 'claude', mode: 'ask', cwd: '/fixture', workspace: 'fixture', attachments: [], recent: [] }, new AbortController().signal);
  assert.equal(request?.provider, 'proxy'); assert.equal(request?.model, 'sonnet-on-gateway');
  assert.equal(result.by, 'codex · proxy · sonnet-on-gateway');
});
