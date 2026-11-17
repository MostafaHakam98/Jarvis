import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RemoteSpeech, type SpeechEngine } from './speech.js';

/** A fake worker that, like the real one, can only hold one request at a time. */
function worker() {
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  let busy = false;
  const languages: string[] = [];
  const engine: SpeechEngine = {
    installed: async () => true,
    dispose: () => {},
    transcribe: (audio, language, signal) => {
      assert.equal(busy, false, 'never two notes in the worker at once');
      busy = true;
      const name = Buffer.from(audio).toString();
      started.push(name); languages.push(language);
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => { busy = false; reject(signal.reason); }, { once: true });
        finish.set(name, () => { busy = false; resolve({ text: ` ${name} words `, language: 'en' }); });
      });
    },
  };
  return { engine, started, languages, finish: (name: string) => finish.get(name)!() };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('voice notes are transcribed one at a time, in order, with the speech language setting', async () => {
  const fake = worker();
  let language = '';
  const speech = new RemoteSpeech(fake.engine, () => language);
  const first = speech.transcribe(Buffer.from('first'), new AbortController().signal);
  language = 'ar';
  const second = speech.transcribe(Buffer.from('second'), new AbortController().signal);
  await tick();
  assert.deepEqual(fake.started, ['first'], 'the second note waits for the first');
  fake.finish('first');
  assert.equal(await first, 'first words', 'the text is trimmed');
  await tick();
  assert.deepEqual(fake.started, ['first', 'second']);
  assert.deepEqual(fake.languages, ['ar', 'ar'], 'the setting is read when each note starts');
  fake.finish('second');
  assert.equal(await second, 'second words');
});

test('a failed or cancelled note does not hold up the next one', async () => {
  const fake = worker();
  const speech = new RemoteSpeech(fake.engine, () => '');
  const abort = new AbortController();
  const cancelled = speech.transcribe(Buffer.from('cancelled'), abort.signal);
  const skipped = new AbortController(); skipped.abort();
  const never = speech.transcribe(Buffer.from('never'), skipped.signal);
  const next = speech.transcribe(Buffer.from('next'), new AbortController().signal);
  await tick();
  abort.abort();
  await assert.rejects(cancelled);
  await assert.rejects(never, 'a note cancelled while waiting never reaches the worker');
  await tick();
  assert.deepEqual(fake.started, ['cancelled', 'next']);
  fake.finish('next');
  assert.equal(await next, 'next words');
});
