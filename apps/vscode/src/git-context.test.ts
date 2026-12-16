import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitChanges, isRepository } from './git-context.js';
import { testGit } from './fixtures/git.js';

test('git changes attach status, the diff against HEAD and untracked names, and explain empty or missing repositories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-git-context-')); t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await isRepository(root), false);
  await assert.rejects(gitChanges(root), /not a Git repository/);
  await assert.rejects(gitChanges(''), /Open a folder/);
  const git = (...args: string[]) => testGit(['-C', root, ...args]);
  await git('init', '-q'); await git('config', 'user.email', 'test@example.com'); await git('config', 'user.name', 'Test');
  await writeFile(join(root, 'a.ts'), 'export const a = 1;\n');
  // Before the first commit there is no HEAD: staged changes still show.
  await git('add', 'a.ts');
  const initial = await gitChanges(root);
  assert.match(initial.content, /\+export const a = 1;/);
  await git('commit', '-qm', 'first');
  assert.equal(await isRepository(root), true);
  await assert.rejects(gitChanges(root), /no uncommitted changes/);
  await writeFile(join(root, 'a.ts'), 'export const a = 2;\n');
  await writeFile(join(root, 'new.md'), '# New\n');
  const changes = await gitChanges(root);
  assert.equal(changes.label, 'Git changes (2 files)');
  assert.match(changes.content, /^Uncommitted Git changes \(git status, then git diff HEAD\):\n## /);
  assert.match(changes.content, / M a\.ts/);
  assert.match(changes.content, /```diff\n[^]*-export const a = 1;\n\+export const a = 2;/);
  assert.match(changes.content, /Untracked files \(contents not included\):\n- new\.md$/);
});
