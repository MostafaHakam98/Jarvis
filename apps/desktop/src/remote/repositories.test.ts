import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteRepositories } from './repositories.js';
import { JsonFile } from '../store.js';
import type { DesktopState } from '../platform.js';

test('only desktop-approved named repositories resolve, with stable names and revocation', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'jarvis-approved-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const repo = join(folder, 'repo'); const other = join(folder, 'other', 'repo');
  await mkdir(repo); await mkdir(other, { recursive: true });
  const state = new JsonFile<DesktopState>(join(folder, 'state.json'), { global: {}, folders: {} });
  const repositories = new RemoteRepositories(state);
  assert.throws(() => repositories.resolve(repo), /not approved/);
  await repositories.allow(repo); await repositories.allow(repo); await repositories.allow(other);
  assert.deepEqual(repositories.list().map(item => item.name), ['repo', 'repo-2']);
  assert.equal(repositories.resolve('repo').path, repo);
  await repositories.remove('repo'); assert.throws(() => repositories.resolve('repo'), /not approved/);
  await rename(other, `${other}-old`); await symlink(repo, other, 'dir');
  assert.throws(() => repositories.resolve('repo-2'), /moved or changed/);
});
