import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SleepInhibitor } from './sleep-inhibitor.js';

test('the sleep inhibitor holds one logind lock tied to this process, and releases it', () => {
  const calls: { binary: string; args: string[] }[] = []; const children: (EventEmitter & { exitCode: number | null; killed: boolean; kill(): void })[] = [];
  const spawn = ((binary: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, killed: false, kill() { child.killed = true; child.emit('exit', 0); } });
    calls.push({ binary, args }); children.push(child); return child;
  }) as never;
  const inhibitor = new SleepInhibitor({ platform: 'linux', exists: () => true, pid: 4242, spawn });
  inhibitor.set(true); inhibitor.set(true);
  assert.equal(calls.length, 1, 'one lock at a time');
  assert.deepEqual(calls[0]!.args, ['--what=idle:sleep', '--who=Jarvis', '--why=Jarvis Autopilot is working', '--mode=block', 'tail', '--pid=4242', '-f', '/dev/null']);
  assert.ok(inhibitor.active);
  inhibitor.set(false);
  assert.ok(children[0]!.killed); assert.ok(!inhibitor.active);
  children.length = 0; inhibitor.set(true); children[0]!.emit('exit', 1);
  assert.ok(!inhibitor.active, 'a lock that ended by itself is not reported as held');
  assert.ok(!new SleepInhibitor({ platform: 'darwin', exists: () => true }).available);
});
