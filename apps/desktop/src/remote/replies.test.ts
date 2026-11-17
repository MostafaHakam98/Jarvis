import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalPrompt, RemoteReplies, replySummary } from './replies.js';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('phone speech keeps short opening prose, Arabic and English, without code or tables', () => {
  assert.equal(replySummary('## Result\n\nFixed **the bug** in `src/main.ts:42`.\n\n| File | Status |\n|---|---|\n| secret.ts | pass |\n\n```js\nsecret();\n```'), 'Fixed the bug in main.ts.');
  assert.equal(replySummary('تمام، خلصت الـ tests.\n\n~~~sh\nrm private-file\n~~~'), 'تمام، خلصت الـ tests.');
  assert.equal(replySummary('```py\nprivate_code()\n```'), '');
  assert.equal(replySummary('~~~py\nprivate_code()'), '', 'an unfinished fence is still code');
  assert.equal(replySummary('    private_code()'), '', 'indented code is not read');
  assert.ok(replySummary('A very long sentence '.repeat(100)).length <= 600, 'a single sentence cannot exceed the budget');
  assert.doesNotMatch(replySummary('Read [details](https://example.com/private).'), /https/);
});

test('spoken approval prompts direct the phone to the existing buttons', () => {
  assert.match(approvalPrompt({ kind: 'permission', title: 'Run npm test', canAlways: true }), /Run npm test.*Allow or Deny/);
  assert.match(approvalPrompt({ kind: 'plan', plan: 'secret plan' }), /plan buttons/);
  assert.doesNotMatch(approvalPrompt({ kind: 'plan', plan: 'secret plan' }), /secret/);
  assert.match(approvalPrompt({ kind: 'questions', questions: [{ question: 'Which database?', options: [], multiSelect: false }] }), /Which database/);
  assert.match(approvalPrompt({ kind: 'permission', title: 'تشغيل الاختبارات', canAlways: true }), /مطلوب موافقتك.*أزرار السماح أو الرفض/);
});

test('phone replies render the summary in its language and pass the decoded WAV to the encoder', async () => {
  const rendered: string[][] = [];
  const replies = new RemoteReplies({
    renderAll: async (text, language) => { rendered.push([text, language]); return Buffer.from('WAV').toString('base64'); }, stop() {}, dispose() {},
  }, async wav => { assert.equal(Buffer.from(wav).toString(), 'WAV'); return Buffer.from('OGG'); }, () => '');
  assert.equal(Buffer.from(await replies.render('تمام، خلصت.\n\n```sh\nsecret\n```', new AbortController().signal)).toString(), 'OGG');
  assert.deepEqual(rendered, [['تمام، خلصت.', 'ar']]);
  replies.dispose();
});

test('voice rendering is serial, failures do not poison the queue, and cancelled work is never encoded', async () => {
  const started: string[] = [];
  let finish!: () => void;
  let stopped = 0;
  const replies = new RemoteReplies({ renderAll: async text => {
    started.push(text);
    if (text === 'First.') await new Promise<void>(resolve => { finish = resolve; });
    if (text === 'Fail.') throw new Error('voice unavailable');
    return Buffer.from(text).toString('base64');
  }, stop() { stopped++; }, dispose() {} }, async wav => wav, () => 'en');
  const abort = new AbortController();
  const first = replies.render('First.', abort.signal);
  const failed = replies.render('Fail.', new AbortController().signal);
  const skipped = new AbortController(); skipped.abort();
  const cancelled = replies.render('Skipped.', skipped.signal);
  const last = replies.render('Last.', new AbortController().signal);
  const checks = [assert.rejects(first), assert.rejects(failed), assert.rejects(cancelled)];
  await tick();
  assert.deepEqual(started, ['First.']);
  abort.abort(); finish();
  await Promise.all(checks);
  assert.equal(Buffer.from(await last).toString(), 'Last.');
  assert.deepEqual(started, ['First.', 'Fail.', 'Last.']);
  assert.equal(stopped, 1);
  replies.dispose();
});

test('cancelling a renderer that never returns releases later voice replies', async () => {
  let count = 0;
  const replies = new RemoteReplies({ renderAll: async () => ++count === 1 ? new Promise<string>(() => {}) : Buffer.from('next').toString('base64'), stop() {}, dispose() {} }, async wav => wav, () => 'en');
  const abort = new AbortController();
  const first = replies.render('Stuck.', abort.signal);
  const rejected = assert.rejects(first);
  await tick(); abort.abort(); await rejected;
  const next = await replies.render('Next.', new AbortController().signal);
  assert.equal(Buffer.from(next).toString(), 'next');
  replies.dispose();
});

test('a cancelled phone synthesizer is disposed and replaced without reusing its stuck worker', async () => {
  let created = 0; let disposed = 0;
  const replies = new RemoteReplies(() => {
    const id = ++created;
    return { renderAll: async () => id === 1 ? new Promise<string>(() => {}) : Buffer.from('healthy').toString('base64'), stop() {}, dispose() { disposed++; } };
  }, async wav => wav, () => 'en');
  const abort = new AbortController(); const first = replies.render('Stuck.', abort.signal); const rejection = assert.rejects(first);
  await tick(); abort.abort(); await rejection;
  assert.equal(Buffer.from(await replies.render('Next.', new AbortController().signal)).toString(), 'healthy');
  assert.equal(created, 2); assert.equal(disposed, 1); replies.dispose();
});
