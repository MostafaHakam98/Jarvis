import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { CodexRpc } from './codex-rpc.js';
function fixture(timeout = 20) {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() { return true; } });
  const rpc = new CodexRpc(child, text => text, timeout);
  return { rpc, child, reply(value: unknown) { child.stdout.emit('data', Buffer.from(JSON.stringify(value)+'\n')); } };
}
for (const method of ['initialize', 'thread/start', 'turn/interrupt']) test(`silent ${method} is bounded and clears all pending requests`, async () => {
  const f = fixture(); const first = f.rpc.request(method, {}); const second = f.rpc.request('config/read', {});
  await Promise.all([assert.rejects(first, /did not answer/), assert.rejects(second, /did not answer/)]);
  assert.equal(f.rpc.alive, false); await assert.rejects(f.rpc.request('retry', {}), /not running/);
});
test('cancellation rejects pending RPC promptly; late replies cannot revive it', async () => {
  const f = fixture(1000); const abort = new AbortController(); const work = f.rpc.request('thread/start', {}, { signal: abort.signal });
  abort.abort(); await assert.rejects(work, /cancelled/); f.reply({ id: 1, result: {} }); assert.equal(f.rpc.alive, false);
});
test('a completed control RPC leaves a long-running turn notification stream alive', async () => {
  const f = fixture(); const events: string[] = []; f.rpc.on(method => events.push(method));
  const work = f.rpc.request('turn/start', {}); f.reply({ id: 1, result: { turn: { id: 'T' } } }); await work;
  await new Promise(resolve => setTimeout(resolve, 35)); f.reply({ method: 'turn/completed', params: {} });
  assert.equal(f.rpc.alive, true); assert.deepEqual(events, ['turn/completed']); f.rpc.dispose();
});
