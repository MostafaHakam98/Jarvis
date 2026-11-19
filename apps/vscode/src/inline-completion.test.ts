import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InlineCompletion, inlineEligible, inlineText, type InlineSettings } from './inline-completion.js';
import type { Completion } from './agents/types.js';
import { resolve } from 'node:path';
const cwd = resolve('/tmp/inline-fixture');
const context = { cwd, path: resolve(cwd, 'src/main.ts'), language: 'typescript', prefix: 'const value = ', suffix: ';\n' };
const signal = () => new AbortController().signal;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
test('inline completion is opt-in, manual-aware, bounded and insert-only', async () => {
  let mode: InlineSettings['mode'] = 'off'; const calls: Completion[] = [];
  const service = new InlineCompletion(async input => { calls.push(input); return '42'; }, () => ({ mode, model: 'chosen', debounceMs: 250 }));
  assert.equal(await service.suggest(context, true, signal(), () => true), undefined);
  mode = 'manual';
  assert.equal(await service.suggest(context, false, signal(), () => true), undefined);
  assert.equal(await service.suggest({ ...context, prefix: 'a'.repeat(10_000), suffix: 'b'.repeat(10_000) }, true, signal(), () => true), '42');
  assert.equal(calls.length, 1);
  const sent = JSON.parse(calls[0]!.prompt);
  assert.equal(sent.prefix.length, 3000); assert.equal(sent.suffix.length, 3000);
  assert.equal(calls[0]!.model, 'chosen'); assert.equal(sent.file, 'src/main.ts');
  service.dispose(); assert.equal(await service.suggest(context, true, signal(), () => true), undefined);
});
test('inline excludes credentials, generated and out-of-workspace paths; output is bounded', async () => {
  for (const name of ['.env', '.env.local', '.npmrc', 'secret.key', 'id_ed25519', 'credentials.json', 'node_modules/a.ts', '.git/config', '../other.ts', '.aws/config']) {
    assert.equal(inlineEligible(resolve(cwd, name), cwd), false, name);
  }
  assert.equal(inlineEligible(context.path, cwd), true);
  const fence = String.fromCharCode(96).repeat(3);
  assert.equal(inlineText(fence + 'ts\nreturn 1;\n' + fence), 'return 1;');
  assert.equal(inlineText(''), undefined); assert.equal(inlineText('x'.repeat(4001)), undefined);
  assert.equal(inlineText('x\n'.repeat(61)), undefined);
});
test('inline debounce supersedes old context, rate limits automatic calls and honors cancellation', async () => {
  let calls = 0; const service = new InlineCompletion(async () => { calls++; return 'next'; }, () => ({ mode: 'automatic', model: '', debounceMs: 250 }));
  const old = service.suggest(context, false, signal(), () => true);
  const fresh = service.suggest(context, false, signal(), () => true);
  assert.equal(await old, undefined); assert.equal(await fresh, 'next'); assert.equal(calls, 1);
  assert.equal(await service.suggest(context, false, signal(), () => true), undefined);
  const controller = new AbortController();
  const canceled = service.suggest(context, false, controller.signal, () => true); controller.abort();
  assert.equal(await canceled, undefined); assert.equal(calls, 1);
  service.dispose();
});
test('inline stale/canceled responses cannot insert and keep the provider slot until settled', async () => {
  let finish!: (text: string) => void; let calls = 0; let providerSignal: AbortSignal | undefined;
  const service = new InlineCompletion(async (_input, signal) => { calls++; providerSignal = signal; return new Promise<string>(resolve => { finish = resolve; }); },
    () => ({ mode: 'manual', model: '', debounceMs: 250 }));
  const first = service.suggest(context, true, signal(), () => true);
  await wait(0);
  assert.equal(await service.suggest(context, true, signal(), () => true), undefined);
  assert.equal(providerSignal?.aborted, true); assert.equal(calls, 1);
  finish('old'); assert.equal(await first, undefined);
  let current = true;
  const next = service.suggest(context, true, signal(), () => current);
  current = false; finish('stale'); assert.equal(await next, undefined);
  const last = service.suggest(context, true, signal(), () => true); service.dispose(); finish('disposed');
  assert.equal(await last, undefined);
});
test('inline provider failures are quiet and release the slot', async () => {
  let fail = true;
  const service = new InlineCompletion(async () => { if (fail) throw new Error('offline'); return 'ok'; }, () => ({ mode: 'manual', model: '', debounceMs: 250 }));
  assert.equal(await service.suggest(context, true, signal(), () => true), undefined);
  fail = false; assert.equal(await service.suggest(context, true, signal(), () => true), 'ok'); service.dispose();
});
