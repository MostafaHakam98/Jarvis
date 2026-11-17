import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerLanguage, readAloudText, spokenPart, spokenText } from './speech-text.js';

test('read aloud turns a whole markdown reply into clean prose', () => {
  const reply = [
    '## What changed', '', 'I updated **two files** and ran the `npm test` suite -> all green.', '',
    '- Fixed `apps/vscode/src/speaker.ts:40-52` so playback stops', '1. Added a *small* test', '- [x] Checked the snake_case_name', '',
    '```ts', 'const secret = 1;', '```', '```sh', 'npm run build', '```', '',
    '| File | Result |', '|---|:---:|', '| speaker.ts | passed |', '',
    'See [the docs](https://example.com/docs) or https://www.github.com/org/repo/issues/12.', '', '---', '> Quoted note', '![shot](https://x.io/a.png)',
  ].join('\n');
  const text = readAloudText(reply);
  assert.equal(text, [
    'What changed.', '', 'I updated two files and ran the npm test suite to all green.', '',
    'Fixed speaker.ts so playback stops.', 'Added a small test.', 'Checked the snake case name.', '',
    'The code is shown on screen.', '',
    'File, Result.', 'speaker.ts, passed.', '',
    'See the docs or github.com.', '', 'Quoted note.',
  ].join('\n'));
  assert.doesNotMatch(text, /[`*#|>\]]|https?:|secret|npm run build/);
});

test('read aloud keeps Arabic prose, uses an Arabic code note, and trims very long replies at a sentence', () => {
  assert.equal(readAloudText('تمام، **خلصت**.\n\n```js\nx()\n```', 'ar'), 'تمام، خلصت.\n\nالكود معروض على الشاشة.');
  const long = readAloudText('This is one sentence. '.repeat(400), 'en', 500);
  assert.ok(long.length <= 530);
  assert.match(long, /sentence\.\nThe rest is on screen\.$/);
});

test('read aloud picks the reply language from its letters', () => {
  assert.equal(answerLanguage('الملف ده بيحسّن الـ prompt'), 'ar');
  assert.equal(answerLanguage('The build passed.', 'ar'), 'en');
  assert.equal(answerLanguage('La compilation a réussi.', 'fr-FR'), 'fr');
  assert.equal(answerLanguage('Done.'), 'en');
});

test('spoken replies preserve multilingual prose and skip fenced code and image URLs', () => {
  const result = spokenText('## مرحباً **يا صديقي**\n[Details](https://example.com)\n```ts\nsecret();\n```\n![pic](https://example.com/image.png)');
  assert.match(result, /مرحباً يا صديقي/);
  assert.match(result, /Details/);
  assert.doesNotMatch(result, /secret|https|image.png/);
});

test('voice mode speaks the opening prose, not tables, code or paths', () => {
  const reply = 'I read the code. The short answer is **no, not noticeably**: see `apps/vscode/src/refine.ts:22-24`.\n\n## Calls per request\n\n| Call | Model |\n|---|---|\n| Enhance | sonnet |\n\nMore after the table.';
  assert.equal(spokenPart(reply), 'I read the code. The short answer is no, not noticeably: see refine.ts.');
  assert.equal(spokenPart('## Plan\n\n- one\n\nتمام، خلصت.'), 'تمام، خلصت.');
  assert.ok(spokenPart('A. '.repeat(300)).length <= 420);
  assert.equal(spokenPart('الملف ده بيحسّن الطلب.\n\n**أهم الأجزاء في `src/refine.ts`:**\n\n- one'), 'الملف ده بيحسّن الطلب.');
});
