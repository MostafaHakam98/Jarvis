import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { linkRoots, localTarget, pathForms, transcriptTexts } from './links.js';
import { testGit } from './fixtures/git.js';
import { ActionFailure } from '@jarvis/audio/errors';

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

test('repo-relative links resolve where the agent worked: a worktree, a cd target or a mentioned repository, before failing', async t => {
  const base = await mkdtemp(join(tmpdir(), 'jarvis-link-roots-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  // The chat's folder is the main checkout; the guide exists only in the worktree the agent used (the reported case).
  const main = join(base, 'HIVE'); const worktree = join(base, 'worktrees', 'hive-s3-acceptance'); const stale = join(base, 'worktrees', 'hive-s3-storage');
  const guide = join('docs', 'operations', 's3-storage-cutover.md');
  for (const root of [main, worktree, stale]) { await mkdir(join(root, 'docs', 'operations'), { recursive: true }); await mkdir(join(root, '.git'), { recursive: true }); }
  await writeFile(join(worktree, guide), '# Cutover\n'); await writeFile(join(stale, guide), '# Old cutover\n');
  await utimes(join(stale, guide), new Date('2026-01-01'), new Date('2026-01-01'));
  await writeFile(join(main, 'README.md'), '# main\n'); await writeFile(join(worktree, 'README.md'), '# worktree\n');
  await mkdir(join(main, 'packages', 'api', 'src'), { recursive: true }); await writeFile(join(main, 'packages', 'api', 'src', 'server.ts'), 'listen();\n');
  const none = async () => [] as string[];
  const open = async (raw: string, texts: string[], options: Parameters<typeof linkRoots>[3] = { worktrees: none }) =>
    localTarget(raw, main, base, 'linux', await linkRoots(raw, texts, main, options));
  const link = 'docs/operations/s3-storage-cutover.md';

  await assert.rejects(localTarget(link, main, base, 'linux'), /Could not find docs\/operations\/s3-storage-cutover\.md\. It may have been moved, or the path is relative to another folder\./, 'the folder alone cannot find it');
  // 1. The agent read or edited the file by its absolute path (tools keep paths outside the chat folder absolute).
  assert.equal((await open(link, [`${join(worktree, guide)}`])).path, join(worktree, guide));
  assert.equal((await open(`${link}:40`, [`Edited ${join(worktree, guide)}.`])).line, 40);
  // 2. It changed into the worktree in a command; 3. or any path names a file in that repository.
  assert.equal((await open(link, [`cd ${worktree} && git status`])).path, join(worktree, guide));
  assert.equal((await open(link, [`git -C "${worktree}" log -1`])).path, join(worktree, guide));
  assert.equal((await open(`./${link}`, [`${join(worktree, 'README.md')}`])).path, join(worktree, guide), 'the repository root of any mentioned path');
  // The newest evidence wins when the agent used several worktrees.
  assert.equal((await open(link, [`cd ${worktree}`, `cd ${stale}`])).path, join(worktree, guide));
  // A subfolder the agent cd'd into, relative to the chat folder.
  assert.equal((await open('src/server.ts:3', ['cd packages/api && npm test'])).path, join(main, 'packages', 'api', 'src', 'server.ts'));
  // 4. Other folders of a multi-root workspace.
  assert.equal((await open(link, [], { folders: [stale], worktrees: none })).path, join(stale, guide));
  // 5. No evidence at all: the repository's other worktrees, the most recently changed copy first.
  assert.equal((await open(link, [], { worktrees: async () => [main, stale, worktree] })).path, join(worktree, guide));
  // The chat's own folder still wins when the file is there too.
  assert.equal((await open('README.md', [`cd ${worktree}`])).path, join(main, 'README.md'));
  // A path that truly does not exist keeps the existing message.
  await assert.rejects(open('docs/operations/missing.md', [`cd ${worktree}`], { worktrees: async () => [worktree, stale] }),
    (error: unknown) => error instanceof ActionFailure && error.message === 'Could not find docs/operations/missing.md. It may have been moved, or the path is relative to another folder.');
  assert.deepEqual(await linkRoots('/abs/file.md', [`cd ${worktree}`], main), [], 'absolute links need no other roots');
  assert.deepEqual(await linkRoots('../outside.md', [`cd ${worktree}`], main), [], 'paths that climb out are not re-rooted');
});

test('real git worktrees of the chat repository are found without transcript evidence', async t => {
  const base = await mkdtemp(join(tmpdir(), 'jarvis-link-worktree-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const main = join(base, 'repo'); const other = join(base, 'repo-feature');
  const git = (...args: string[]) => testGit(['-C', main, ...args]);
  await mkdir(main); await git('init', '-q'); await git('config', 'user.email', 'test@example.com'); await git('config', 'user.name', 'Test');
  await writeFile(join(main, 'README.md'), '# repo\n'); await git('add', 'README.md'); await git('commit', '-qm', 'first');
  await git('worktree', 'add', '-q', '-b', 'feature', other);
  await mkdir(join(other, 'docs')); await writeFile(join(other, 'docs', 'plan.md'), '# Plan\n');
  const roots = await linkRoots('docs/plan.md', [], await realpath(main));
  assert.equal((await localTarget('docs/plan.md', await realpath(main), base, 'linux', roots)).path, join(await realpath(other), 'docs', 'plan.md'));
});

test('line ranges and section anchors in links still open the file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-link-forms-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'docs')); await writeFile(join(root, 'docs', 'guide.md'), '# Guide\n'); await writeFile(join(root, 'docs', 'c#.md'), '# C sharp\n');
  const at = (raw: string) => localTarget(raw, root, root, 'linux');
  assert.deepEqual(await at('docs/guide.md:12-20'), { path: join(root, 'docs', 'guide.md'), kind: 'text', launches: false, line: 12 });
  assert.equal((await at('docs/guide.md:12:3-14:1')).line, 12);
  assert.equal((await at('docs/guide.md#L12C3-L14C2')).line, 12);
  assert.deepEqual(await at('docs/guide.md#rollout-steps'), { path: join(root, 'docs', 'guide.md'), kind: 'text', launches: false }, 'a section anchor is dropped');
  assert.equal((await at('docs/c#.md')).path, join(root, 'docs', 'c#.md'), 'a # in a real file name is kept');
  assert.deepEqual(pathForms('docs/guide.md:12-20', root).map(form => [form.path, form.line]), [['docs/guide.md:12-20', undefined], ['docs/guide.md', 12]]);
  assert.deepEqual(transcriptTexts([{ kind: 'tool', detail: 'cd /w && ls', output: 'x' }, { kind: 'assistant', text: 'newest' }]), ['newest', 'cd /w && ls', 'x'], 'newest first');
});
