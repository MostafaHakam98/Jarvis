import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalSpeech } from './local-speech.js';
import { pythonIn } from './python-env.js';

test('an incomplete Whisper download is not installed, even when its model cache folder exists', async context => {
  const storage = await mkdtemp(join(tmpdir(), 'jarvis-speech-ready-'));
  context.after(() => rm(storage, { recursive: true, force: true }));
  const python = pythonIn(join(storage, 'speech-env'));
  await mkdir(join(python, '..'), { recursive: true });
  await writeFile(python, 'python fixture');
  const model = join(storage, 'speech-models', 'models--Systran--faster-whisper-medium');
  const snapshot = join(model, 'snapshots', 'current');
  await mkdir(snapshot, { recursive: true });
  await mkdir(join(model, 'refs'), { recursive: true });
  await writeFile(join(model, 'refs', 'main'), 'current');
  await writeFile(join(snapshot, 'config.json'), '{}');
  await writeFile(join(snapshot, 'tokenizer.json'), '{}');
  const speech = new LocalSpeech(storage, 'unused.py', () => 'medium');
  assert.equal(await speech.installed(), false, 'model.bin is still downloading');
  await writeFile(join(snapshot, 'model.bin'), '');
  assert.equal(await speech.installed(), false, 'an empty model is not usable');
  await writeFile(join(snapshot, 'model.bin'), 'model fixture');
  assert.equal(await speech.installed(), true);
  await writeFile(join(model, 'refs', 'main'), 'new-incomplete-revision');
  assert.equal(await speech.installed(), false, 'a complete older snapshot does not make the selected revision ready');
});

test('a selected model change replaces the warm worker, and an old exit cannot reject its replacement', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'jarvis-model-switch-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const worker = join(folder, 'worker.cjs');
  await writeFile(worker, `const readline = require('node:readline'); console.log(JSON.stringify({ready:true})); readline.createInterface({input:process.stdin}).on('line', line => console.log(JSON.stringify({text:process.argv[2],language:'en'})));`);
  let model = 'small';
  const speech = new LocalSpeech(folder, worker, () => model, async () => process.execPath);
  context.after(() => speech.dispose());
  assert.equal((await speech.transcribe(Uint8Array.of(1), '', new AbortController().signal)).text, 'small');
  model = 'medium';
  assert.equal((await speech.transcribe(Uint8Array.of(1), '', new AbortController().signal)).text, 'medium');
  assert.equal((await speech.transcribe(Uint8Array.of(1), '', new AbortController().signal)).text, 'medium');
});

test('cancelling model setup prevents a late environment result from spawning an obsolete worker', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'jarvis-model-cancel-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const worker = join(folder, 'worker.cjs');
  await writeFile(worker, `const readline = require('node:readline'); console.log(JSON.stringify({ready:true})); readline.createInterface({input:process.stdin}).on('line', () => console.log(JSON.stringify({text:process.argv[2],language:'en'})));`);
  let release!: (python: string) => void; let attempts = 0; let model = 'medium';
  const speech = new LocalSpeech(folder, worker, () => model, async () => ++attempts === 1 ? new Promise(resolve => { release = resolve; }) : process.execPath);
  context.after(() => speech.dispose());
  const first = speech.prepare(new AbortController().signal); const cancelled = assert.rejects(first);
  speech.dispose(); model = 'small';
  const next = speech.transcribe(Uint8Array.of(1), '', new AbortController().signal);
  release(process.execPath); await cancelled;
  assert.equal((await next).text, 'small');
});
