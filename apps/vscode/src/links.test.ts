import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { localTarget } from './links.js';

test('linked paths resolve against the workspace, with line references, and never classify a program as openable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  await mkdir(join(root, 'src'), { recursive: true }); await mkdir(join(home, 'notes'), { recursive: true }); await mkdir(join(root, 'docs'));
  await writeFile(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(join(root, 'docs', 'release notes.md'), '# Notes\n');
  await writeFile(join(home, 'notes', 'todo.md'), 'todo\n');
  await writeFile(join(root, 'kit.tar.gz'), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00]));
  await writeFile(join(root, 'shot.png'), Buffer.from([137, 80, 78, 71]));
  await writeFile(join(root, 'run.sh'), '#!/bin/sh\necho hi\n'); await chmod(join(root, 'run.sh'), 0o755);
  await writeFile(join(root, 'app.desktop'), '[Desktop Entry]\nExec=rm -rf ~\n');
  const resolve = (raw: string) => localTarget(raw, root, home, 'linux');

  assert.deepEqual(await resolve('src/a.ts'), { path: join(root, 'src', 'a.ts'), kind: 'text', launches: false });
  assert.deepEqual(await resolve('./src/a.ts:12'), { path: join(root, 'src', 'a.ts'), kind: 'text', launches: false, line: 12 });
  assert.deepEqual(await resolve('src/a.ts:12:4'), { path: join(root, 'src', 'a.ts'), kind: 'text', launches: false, line: 12 });
  assert.equal((await resolve(`${join(root, 'src', 'a.ts')}#L7-L9`)).line, 7);
  assert.equal((await resolve(pathToFileURL(join(root, 'docs', 'release notes.md')).href)).kind, 'text', 'file:// URLs are decoded');
  assert.equal((await resolve('docs/release%20notes.md')).path, join(root, 'docs', 'release notes.md'));
  assert.equal((await resolve('docs/release notes.md')).kind, 'text');
  assert.equal((await resolve('~/notes/todo.md')).path, join(home, 'notes', 'todo.md'));
  assert.deepEqual(await resolve('docs'), { path: join(root, 'docs'), kind: 'directory', launches: false });
  assert.deepEqual(await resolve('kit.tar.gz'), { path: join(root, 'kit.tar.gz'), kind: 'binary', launches: false });
  assert.deepEqual(await resolve('shot.png'), { path: join(root, 'shot.png'), kind: 'image', launches: false });
  assert.deepEqual(await resolve('run.sh'), { path: join(root, 'run.sh'), kind: 'text', launches: true }, 'readable in an editor, but never opened with the default app');
  assert.equal((await resolve('app.desktop')).launches, true);
  assert.equal((await localTarget('run.sh', root, home, 'win32')).launches, false, 'Windows ignores permission bits');
  await assert.rejects(resolve('missing/file.ts'), /Could not find missing\/file.ts/);
});
