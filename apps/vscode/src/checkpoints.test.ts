import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Checkpoints } from './checkpoints.js';
const exec = promisify(execFile);
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'jarvis-checkpoints-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const cwd = join(base, 'repo'), storage = join(base, 'storage'), locks = join(base, 'locks');
  await mkdir(cwd); await exec('safe-git', ['init', cwd]);
  return { cwd, storage, locks, checkpoints: new Checkpoints(cwd, storage, locks),
    write: (name: string, text: string | Buffer) => writeFile(join(cwd, name), text) };
}
test('checkpoint restores selected added/deleted/modified files to the dirty baseline without changing Git history', async t => {
  const f = await fixture(t);
  await f.write('a.ts', 'original'); await f.write('deleted.ts', 'keep');
  await exec('safe-git', ['-C', f.cwd, 'add', 'a.ts', 'deleted.ts']);
  await f.write('a.ts', 'my uncommitted edit');
  const beforeIndex = await exec('safe-git', ['-C', f.cwd, 'ls-files', '--stage']);
  const run = await f.checkpoints.begin('Fix code'); assert.ok(run);
  await f.write('a.ts', 'agent edit'); await f.write('added.ts', 'new'); await rm(join(f.cwd, 'deleted.ts')); await run.finish();
  const item = (await f.checkpoints.list())[0]!;
  const review = await new Checkpoints(f.cwd, f.storage, f.locks).review(item.id);
  assert.deepEqual(review.changes.map(c => [c.path, c.kind]).sort(), [['a.ts','modified'],['added.ts','added'],['deleted.ts','deleted']]);
  await assert.rejects(f.checkpoints.restore(item.id, ['a.ts'], false), /confirm/);
  await f.checkpoints.restore(item.id, ['a.ts','deleted.ts'], true);
  assert.equal(await readFile(join(f.cwd,'a.ts'),'utf8'), 'my uncommitted edit');
  assert.equal(await readFile(join(f.cwd,'added.ts'),'utf8'), 'new', 'unselected additions remain');
  assert.equal(await readFile(join(f.cwd,'deleted.ts'),'utf8'), 'keep');
  await f.checkpoints.restore(item.id, ['added.ts'], true);
  await assert.rejects(readFile(join(f.cwd,'added.ts')), /ENOENT/);
  assert.equal((await exec('safe-git', ['-C', f.cwd, 'ls-files', '--stage'])).stdout, beforeIndex.stdout);
});
test('later edits reject the entire selection before any restore; path traversal and symlink replacements are refused', async t => {
  const f = await fixture(t); await f.write('a.ts', 'a'); await f.write('b.ts', 'b');
  const run = await f.checkpoints.begin('change'); await f.write('a.ts','changed a'); await f.write('b.ts','changed b'); await run!.finish();
  const id = (await f.checkpoints.list())[0]!.id; await f.write('b.ts','my later edit');
  await assert.rejects(f.checkpoints.restore(id,['a.ts','b.ts'],true), /changed after/);
  assert.equal(await readFile(join(f.cwd,'a.ts'),'utf8'), 'changed a');
  await assert.rejects(f.checkpoints.restore(id,['../outside'],true), /Select only/);
  await rm(join(f.cwd,'a.ts')); await symlink(join(f.cwd,'b.ts'),join(f.cwd,'a.ts'));
  await assert.rejects(f.checkpoints.restore(id,['a.ts'],true), /regular files/);
  assert.equal(await readFile(join(f.cwd,'b.ts'),'utf8'), 'my later edit');
});
test('overlapping hosts share run leases and never offer blanket restore', async t => {
  const f = await fixture(t); await f.write('a.ts','a');
  const other = new Checkpoints(f.cwd,join(f.storage,'other'),f.locks);
  const a = await f.checkpoints.begin('A'); const b = await other.begin('B');
  await f.write('a.ts','changed'); await a!.finish();
  const id = (await f.checkpoints.list())[0]!.id;
  await assert.rejects(f.checkpoints.restore(id,['a.ts'],true), /Finish or stop/);
  await b!.finish();
  assert.equal((await f.checkpoints.review(id)).checkpoint.overlap,true);
  await assert.rejects(f.checkpoints.restore(id,['a.ts'],true), /overlapping/);
});
test('ignored files, secrets, symlinks and oversized files stay excluded; large totals use visible bounded coverage', async t => {
  const f = await fixture(t);
  await f.write('.gitignore','ignored/\n'); await mkdir(join(f.cwd,'ignored')); await f.write('ignored/key','private');
  await f.write('.env','TOKEN=secret'); await f.write('large.bin',Buffer.alloc(1_000_001)); await f.write('a.ts','a');
  await symlink(join(f.cwd,'.env'),join(f.cwd,'link'));
  const run = await f.checkpoints.begin('coverage'); await run!.finish(); const id = (await f.checkpoints.list())[0]!.id;
  assert.deepEqual((await f.checkpoints.review(id)).skipped.sort(),['.env','large.bin','link']);
  for(let i=0;i<11;i++) await f.write('data'+i+'.bin',Buffer.alloc(950_000));
  const large = await f.checkpoints.begin('large workspace'); assert.ok(large);
  assert.equal(large.coverage.limited, true); assert.ok(large.coverage.excluded > 3);
  await f.write('a.ts', 'changed source'); await large.finish();
  const review = await f.checkpoints.review(large.id);
  assert.equal(review.checkpoint.limited, true);
  assert.ok(review.changes.some(change => change.path === 'a.ts'), 'source is protected ahead of binary assets');
  const saved = JSON.parse(await readFile(join(f.storage, 'checkpoints', (await import('node:crypto')).createHash('sha256').update(f.cwd).digest('hex'), large.id + '.json'), 'utf8'));
  for (const tree of [saved.before, saved.after]) {
    assert.ok(Object.keys(tree).length <= 2000);
    assert.ok(Object.values(tree).reduce((total: number, file: any) => total + Buffer.byteLength(file.bytes, 'base64'), 0) <= 10_000_000);
  }
  await f.checkpoints.restore(large.id, ['a.ts'], true); assert.equal(await readFile(join(f.cwd, 'a.ts'), 'utf8'), 'a');
});
test('non-Git folders have no automatic checkpoint rather than a misleading partial snapshot', async t => {
  const f = await fixture(t); await rm(join(f.cwd,'.git'),{recursive:true});
  assert.equal(await f.checkpoints.begin('not a repo'),undefined);
});

test('file-count capacity produces a bounded, clearly limited checkpoint instead of blocking the task', async t => {
  const f = await fixture(t);
  for (let i=0;i<2001;i++) await f.write('file-'+String(i).padStart(4,'0')+'.ts','x');
  await f.write('a-critical.ts','dirty source');
  const run=await f.checkpoints.begin('many files'); assert.ok(run);
  assert.equal(run.coverage.captured,2000); assert.equal(run.coverage.excluded,2); assert.equal(run.coverage.limited,true);
  await f.write('a-critical.ts','agent edit'); await run.finish();
  const review=await f.checkpoints.review(run.id); assert.equal(review.checkpoint.complete,true);
  assert.equal(review.skipped.length,2);
  await assert.rejects(f.checkpoints.restore(run.id,[review.skipped[0]!],true),/Select only/);
  await f.checkpoints.restore(run.id,['a-critical.ts'],true);
  assert.equal(await readFile(join(f.cwd,'a-critical.ts'),'utf8'),'dirty source');
});

test('files excluded before a task never become false additions when capacity becomes available afterward', async t => {
  const f = await fixture(t);
  for(let i=0;i<11;i++) await f.write('asset'+String(i).padStart(2,'0')+'.bin',Buffer.alloc(950_000));
  const run=await f.checkpoints.begin('limited baseline'); assert.ok(run); assert.equal(run.coverage.limited,true);
  const excluded='asset10.bin';
  for(let i=0;i<10;i++) await rm(join(f.cwd,'asset'+String(i).padStart(2,'0')+'.bin'));
  await f.write(excluded,Buffer.from('changed but originally excluded')); await run.finish();
  const review=await f.checkpoints.review(run.id);
  assert.ok(review.skipped.includes(excluded)); assert.ok(!review.changes.some(change=>change.path===excluded));
  await assert.rejects(f.checkpoints.restore(run.id,[excluded],true),/Select only/);
  assert.equal(await readFile(join(f.cwd,excluded),'utf8'),'changed but originally excluded');
});
