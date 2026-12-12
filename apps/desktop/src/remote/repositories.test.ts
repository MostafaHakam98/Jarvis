import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteRepositories } from './repositories.js';
import { JsonFile } from '../store.js';
import type { DesktopState } from '../platform.js';
import { repositoryIdentity } from '../../../vscode/src/repository-identity.js';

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

// Real-Git fixtures, in the style of apps/vscode/src/repository-identity.test.ts. Commits pass their own
// identity and disable signing and hooks, so CI without a Git identity and machines with commit.gpgsign work.
const REMOTE = 'https://example.invalid/o/r.git';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });

async function scratch(t: TestContext): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-reapprove-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** A repository at parent/name with one empty commit (its message makes the root commit unique) and, by default, the shared remote. */
async function repository(parent: string, name: string, { remote = REMOTE as string | false, commit = name as string | false } = {}): Promise<string> {
  const folder = join(parent, name);
  await mkdir(folder, { recursive: true });
  git(folder, 'init', '-q');
  if (commit !== false) git(folder, 'commit', '-q', '--no-verify', '--allow-empty', '-m', commit);
  if (remote !== false) git(folder, 'remote', 'add', 'origin', remote);
  return folder;
}

function approvals(root: string): { state: JsonFile<DesktopState>; repositories: RemoteRepositories } {
  const state = new JsonFile<DesktopState>(join(root, 'state.json'), { global: {}, folders: {} });
  return { state, repositories: new RemoteRepositories(state) };
}

async function gitKey(folder: string): Promise<string> {
  const identity = await repositoryIdentity(folder);
  assert.equal(identity.kind, 'git');
  return identity.key;
}

test('allow records a Git identity, and a folder without a remote or a commit records none', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const noRemote = await repository(root, 'no-remote', { remote: false });
  const noCommit = await repository(root, 'no-commit', { commit: false });
  const { repositories } = approvals(root);
  await repositories.allow(repo); await repositories.allow(noRemote); await repositories.allow(noCommit);
  assert.deepEqual(repositories.list(), [
    { name: 'repo', path: repo, identity: await gitKey(repo) },
    { name: 'no-remote', path: noRemote },
    { name: 'no-commit', path: noCommit },
  ]);
});

test('allow adds an identity to an approved path that has none', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const { state, repositories } = approvals(root);
  state.data.global.remoteRepositories = [{ name: 'legacy', path: repo }];
  await repositories.allow(repo);
  assert.deepEqual(repositories.list(), [{ name: 'legacy', path: repo, identity: await gitKey(repo) }]);
});

test('the backfill identifies legacy entries at their path and leaves vanished, existing and other entries alone', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const kept = await repository(root, 'kept');
  const plain = join(root, 'plain'); await mkdir(plain);
  const { state, repositories } = approvals(root);
  state.data.global.remoteRepositories = [
    { name: 'legacy', path: repo },
    { name: 'gone', path: join(root, 'gone') },
    { name: 'kept', path: kept, identity: 'git:recorded-earlier' },
    { name: 'plain', path: plain },
    { name: 'odd', path: plain, identity: 42 },
  ];
  assert.deepEqual(repositories.list().find(item => item.name === 'odd'), { name: 'odd', path: plain }, 'a non-string identity is dropped, not the entry');
  assert.equal(await repositories.recordIdentities(), true);
  assert.deepEqual(repositories.list(), [
    { name: 'legacy', path: repo, identity: await gitKey(repo) },
    { name: 'gone', path: join(root, 'gone') },
    { name: 'kept', path: kept, identity: 'git:recorded-earlier' },
    { name: 'plain', path: plain },
    { name: 'odd', path: plain },
  ]);
  assert.equal(await repositories.recordIdentities(), false, 'nothing left to record');
});

test('the backfill never identifies an entry whose path moved', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const link = join(root, 'link'); await symlink(repo, link, 'dir');
  const { state, repositories } = approvals(root);
  state.data.global.remoteRepositories = [{ name: 'moved', path: link }];
  assert.equal(await repositories.recordIdentities(), false);
  assert.deepEqual(repositories.list(), [{ name: 'moved', path: link }]);
});

test('a renamed repository is still refused, then re-approved at its new folder from the desktop', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const other = await repository(root, 'other', { remote: 'https://example.invalid/o/other.git' });
  const { repositories } = approvals(root);
  await repositories.allow(repo); await repositories.allow(other);
  const [first, second] = repositories.list();
  assert.ok(first && second && first.identity);
  const moved = join(root, 'moved');
  await rename(repo, moved);
  assert.throws(() => repositories.resolve('repo'), /moved or changed/);
  assert.deepEqual(await repositories.movedApproval(moved), { name: 'repo', from: repo, to: moved });
  await assert.rejects(repositories.reapprove('other', moved), /Cannot re-approve/);
  assert.deepEqual(await repositories.reapprove('repo', moved), { ...first, path: moved });
  assert.equal(repositories.resolve('repo').path, moved);
  assert.deepEqual(repositories.list(), [{ ...first, path: moved }, second], 'same name, identity and position; other entries unchanged');
  assert.equal(await repositories.movedApproval(moved), undefined, 'one-time: the folder is approved now');
  await assert.rejects(repositories.reapprove('repo', moved), /Cannot re-approve/);
});

test('another repository with the same remote but a different root commit is never offered', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const { state, repositories } = approvals(root);
  await repositories.allow(repo);
  await rm(repo, { recursive: true, force: true });
  const impostor = await repository(root, 'impostor', { commit: 'a different history' });
  const before = structuredClone(state.data);
  assert.equal(await repositories.movedApproval(impostor), undefined);
  await assert.rejects(repositories.reapprove('repo', impostor), /Cannot re-approve/);
  assert.deepEqual(state.data, before);
  assert.throws(() => repositories.resolve('repo'), /moved or changed/);
});

test('an old path that still holds the repository (a linked worktree or a second clone) gives no offer', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const { state, repositories } = approvals(root);
  await repositories.allow(repo);
  const linked = join(root, 'linked');
  git(repo, 'worktree', 'add', '-q', '--detach', linked);
  const clone = join(root, 'clone');
  execFileSync('git', ['clone', '-q', repo, clone], { stdio: 'pipe' });
  git(clone, 'remote', 'set-url', 'origin', REMOTE);
  const key = await gitKey(repo);
  assert.equal(await gitKey(linked), key); assert.equal(await gitKey(clone), key);
  const before = structuredClone(state.data);
  assert.equal(await repositories.movedApproval(linked), undefined);
  assert.equal(await repositories.movedApproval(clone), undefined);
  await assert.rejects(repositories.reapprove('repo', clone), /Cannot re-approve/);
  assert.deepEqual(state.data, before);
});

test('a moved legacy approval without an identity is never offered', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const { state, repositories } = approvals(root);
  state.data.global.remoteRepositories = [{ name: 'repo', path: repo }];
  const moved = join(root, 'moved');
  await rename(repo, moved);
  assert.equal(await repositories.recordIdentities(), false);
  assert.equal(await repositories.movedApproval(moved), undefined);
  await assert.rejects(repositories.reapprove('repo', moved), /Cannot re-approve/);
  assert.deepEqual(repositories.list(), [{ name: 'repo', path: repo }]);
});

test('two stale approvals with one identity are ambiguous and give no offer', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const { state, repositories } = approvals(root);
  await repositories.allow(repo);
  const key = await gitKey(repo);
  state.data.global.remoteRepositories = [...repositories.list(), { name: 'twin', path: join(root, 'twin'), identity: key }];
  const moved = join(root, 'moved');
  await rename(repo, moved);
  const before = structuredClone(state.data);
  assert.equal(await repositories.movedApproval(moved), undefined);
  await assert.rejects(repositories.reapprove('repo', moved), /Cannot re-approve/);
  assert.deepEqual(state.data, before);
});

test('an old path replaced by a symlink to the moved folder is offered and re-approved at the real path', async t => {
  const root = await scratch(t);
  const repo = await repository(root, 'repo');
  const { repositories } = approvals(root);
  await repositories.allow(repo);
  const moved = join(root, 'moved');
  await rename(repo, moved); await symlink(moved, repo, 'dir');
  assert.throws(() => repositories.resolve('repo'), /moved or changed/);
  assert.deepEqual(await repositories.movedApproval(repo), { name: 'repo', from: repo, to: moved }, 'the folder is canonicalized');
  await repositories.reapprove('repo', moved);
  assert.equal(repositories.resolve('repo').path, moved);
  assert.equal(repositories.list().length, 1);
});
