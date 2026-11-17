import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAITranscriber } from './transcribe.js';

test('transcription uploads the recording with the configured model and returns trimmed text', async () => {
  let sent: FormData | undefined;
  const transcriber = new OpenAITranscriber(async () => 'sk-test', 'model-x', async (_url, init) => {
    sent = init?.body as FormData;
    return new Response(JSON.stringify({ text: '  explain this file \n' }), { status: 200 });
  });
  assert.equal(await transcriber.transcribe(new Uint8Array([1, 2]), 'audio/wav', new AbortController().signal), 'explain this file');
  assert.equal(sent?.get('model'), 'model-x');
  assert.equal((sent?.get('file') as File).name, 'recording.wav');
});
test('missing and rejected keys produce actionable messages', async () => {
  const none = new OpenAITranscriber(async () => undefined);
  await assert.rejects(none.transcribe(new Uint8Array([1]), 'audio/wav', new AbortController().signal), /Set voice key/);
  const rejected = new OpenAITranscriber(async () => 'bad', 'm', async () => new Response('{}', { status: 401 }));
  await assert.rejects(rejected.transcribe(new Uint8Array([1]), 'audio/wav', new AbortController().signal), /rejected the voice key/);
});
