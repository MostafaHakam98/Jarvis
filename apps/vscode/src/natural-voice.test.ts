import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { NaturalVoice } from './natural-voice.js';
function fixture() {
  const workers: ChildProcessWithoutNullStreams[] = []; let killed = 0;
  const voice = new NaturalVoice('/unused', '/unused', { environment: async () => '/python', readyMs: 25, renderMs: 25,
    launch: () => { const child = new EventEmitter() as ChildProcessWithoutNullStreams;
      Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() { killed++; return true; } }); workers.push(child); return child; } });
  const line = (worker: ChildProcessWithoutNullStreams, value: unknown) => worker.stdout.emit('data', Buffer.from(JSON.stringify(value)+'\n'));
  return { voice, workers, line, get killed() { return killed; } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
test('a silent voice worker has a readiness deadline and can be restarted', async () => {
  const f = fixture(); await assert.rejects(f.voice.prepare(), /did not become ready/); assert.equal(f.killed, 1);
  const next = f.voice.prepare(); await tick(); f.line(f.workers[1]!, { ready: true }); await next;
  assert.equal(f.voice.ready, true); f.voice.dispose();
});
test('synthesis timeout rejects the whole queue and ignores late results from the old worker', async () => {
  const f = fixture(); const preparing = f.voice.prepare(); await tick(); f.line(f.workers[0]!, { ready: true }); await preparing;
  const first = f.voice.synthesize('first', 'en'); const second = f.voice.synthesize('second', 'en');
  await Promise.all([assert.rejects(first, /took too long/), assert.rejects(second, /took too long/)]);
  const next = f.voice.prepare(); await tick(); f.line(f.workers[1]!, { ready: true }); await next;
  f.line(f.workers[0]!, { wav: Buffer.from('stale').toString('base64') });
  const rendered = f.voice.synthesize('fresh', 'en'); await tick(); f.line(f.workers[1]!, { wav: Buffer.from('fresh').toString('base64') });
  assert.equal((await rendered).toString(), 'fresh'); f.voice.dispose();
});
test('disposing during startup rejects immediately even when the child emits no exit', async () => {
  const f = fixture(); const preparing = f.voice.prepare(); await tick(); f.voice.dispose(); await assert.rejects(preparing, /closed/);
});
test('diagnostic JSON cannot consume a pending synthesis response or clear its watchdog', async () => {
  const f = fixture(); const preparing = f.voice.prepare(); await tick(); f.line(f.workers[0]!, { ready: true }); await preparing;
  const rendered = f.voice.synthesize('hello', 'en'); await tick();
  for (const diagnostic of [null, {}, { log: 'warming' }, { wav: 12 }, { wav: '' }]) f.line(f.workers[0]!, diagnostic);
  f.line(f.workers[0]!, { wav: Buffer.from('hello').toString('base64') });
  assert.equal((await rendered).toString(), 'hello');
  const silent = f.voice.synthesize('silent', 'en'); await tick(); f.line(f.workers[0]!, { log: 'still working' });
  await assert.rejects(silent, /took too long/); f.voice.dispose();
});
test('an empty worker error rejects instead of silently consuming a reply', async () => {
  const f = fixture(); const preparing = f.voice.prepare(); await tick(); f.line(f.workers[0]!, { ready: true }); await preparing;
  const rendered = f.voice.synthesize('hello', 'en'); await tick(); f.line(f.workers[0]!, { error: '' });
  await assert.rejects(rendered, /could not render/); f.voice.dispose();
});
