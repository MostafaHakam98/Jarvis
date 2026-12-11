import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { testGit } from './fixtures/git.js';
import { normalizeRemoteUrl, repositoryIdentity, sameRepository } from './repository-identity.js';

test('equivalent spellings of one GitHub remote normalize to host/path with the path case kept', () => {
  for (const url of [
    'git@github.com:Owner/Repo.git',
    'git@github.com:Owner/Repo',
    'github.com:Owner/Repo.git',
    'ssh://git@github.com/Owner/Repo',
    'ssh://git@github.com:22/Owner/Repo.git',
    'git+ssh://git@github.com/Owner/Repo.git',
    'https://user:tok@GitHub.com/Owner/Repo.git/',
    'https://github.com/Owner/Repo',
    'https://github.com:443/Owner/Repo.git',
    'HTTPS://GITHUB.COM/Owner/Repo',
    'http://github.com:80/Owner/Repo',
    'git://github.com/Owner/Repo.git',
    '  https://github.com//Owner///Repo//  ',
    'https://github.com/Owner/Repo.git?ref=main#readme',
  ]) {
    assert.equal(normalizeRemoteUrl(url), 'github.com/Owner/Repo', url);
  }
});

test('different hosts, owners or repositories stay different, and the path case is significant', () => {
  const keys = [
    'git@github.com:Owner/Repo.git',
    'git@github.com:Other/Repo.git',
    'git@github.com:Owner/Other.git',
    'git@gitlab.com:Owner/Repo.git',
    'git@github.com:owner/repo.git',
    'git@github.com:Group/Owner/Repo.git',
  ].map(normalizeRemoteUrl);
  assert.equal(keys.every(key => typeof key === 'string'), true);
  assert.equal(new Set(keys).size, keys.length, JSON.stringify(keys));
});

test('a non-default port is kept, a default port is dropped', () => {
  assert.equal(normalizeRemoteUrl('ssh://git@git.example.com:2222/team/app.git'), 'git.example.com:2222/team/app');
  assert.equal(normalizeRemoteUrl('https://git.example.com:8443/team/app.git'), 'git.example.com:8443/team/app');
  assert.equal(normalizeRemoteUrl('http://git.example.com:8080/team/app'), 'git.example.com:8080/team/app');
  assert.equal(normalizeRemoteUrl('git://git.example.com:9419/team/app'), 'git.example.com:9419/team/app');
  assert.equal(normalizeRemoteUrl('git://git.example.com:9418/team/app'), 'git.example.com/team/app');
  assert.equal(normalizeRemoteUrl('ssh://git@git.example.com:022/team/app'), 'git.example.com/team/app', 'leading zeros do not hide the default port');
  // A port that is the default of another scheme is still a different port.
  assert.equal(normalizeRemoteUrl('https://git.example.com:80/team/app'), 'git.example.com:80/team/app');
  assert.notEqual(normalizeRemoteUrl('ssh://git@git.example.com:2222/team/app'), normalizeRemoteUrl('ssh://git@git.example.com/team/app'));
});

test('IPv6 hosts keep their brackets and port', () => {
  assert.equal(normalizeRemoteUrl('ssh://git@[2001:DB8::1]:2222/team/app.git'), '[2001:db8::1]:2222/team/app');
  assert.equal(normalizeRemoteUrl('https://[::1]/team/app'), '[::1]/team/app');
  assert.equal(normalizeRemoteUrl('git@[::1]:team/app.git'), '[::1]/team/app');
});

test('user names, passwords and tokens never appear in the result', () => {
  const token = 'ghp_SECRETtoken1234567890';
  const cases = [
    `https://user:${token}@github.com/Owner/Repo.git`,
    `https://${token}@github.com/Owner/Repo.git`,
    `https://x-access-token:${token}@github.com/Owner/Repo.git`,
    `https://oauth2:${token}@gitlab.example.com:8443/Owner/Repo.git`,
    `http://user:${token}@github.com/Owner/Repo`,
    `ssh://user:${token}@github.com/Owner/Repo.git`,
    `git://user:${token}@github.com/Owner/Repo.git`,
    `user:${token}@github.com:Owner/Repo.git`,
    `https://github.com/Owner/Repo.git?private_token=${token}`,
    `https://github.com/Owner/Repo.git#${token}`,
    `https://user:p%40ss@${token}@github.com/Owner/Repo.git`,
  ];
  for (const url of cases) {
    const key = normalizeRemoteUrl(url);
    assert.ok(key, url);
    assert.equal(key.includes(token), false, `${url} -> ${key}`);
    assert.equal(key.includes('user'), false, `${url} -> ${key}`);
    assert.equal(key.includes('@'), false, `${url} -> ${key}`);
  }
  assert.equal(normalizeRemoteUrl(`https://user:${token}@github.com/Owner/Repo.git`), 'github.com/Owner/Repo');
});

test('absolute local paths and file URLs become file: plus the normalized absolute path, keeping .git', () => {
  for (const url of [
    '/srv/git/Project',
    '/srv/git/Project/',
    '/srv/git/tmp/../Project',
    'file://localhost/srv/git/Project',
    'FILE:///srv/git/Project/',
    'file:/srv/git/Project',
  ]) {
    assert.equal(normalizeRemoteUrl(url), 'file:/srv/git/Project', url);
  }
  for (const url of [
    '/srv/git/Project.git',
    '/srv/git/Project.git/',
    '//srv//git/./Project.git/',
    'file:///srv/git/Project.git',
  ]) {
    assert.equal(normalizeRemoteUrl(url), 'file:/srv/git/Project.git', url);
  }
  assert.equal(normalizeRemoteUrl('/home/me/My Repo'), 'file:/home/me/My Repo');
  assert.equal(normalizeRemoteUrl('file:///home/me/My%20Repo.git'), 'file:/home/me/My Repo.git');
  assert.equal(normalizeRemoteUrl('file:///home/me/My%20Repo'), 'file:/home/me/My Repo');
  assert.notEqual(normalizeRemoteUrl('/srv/git/Project'), normalizeRemoteUrl('/srv/git/project'));
  assert.notEqual(normalizeRemoteUrl('/srv/git/Project'), normalizeRemoteUrl('srv.example.com:git/Project'));
});

test('Windows drive paths, drive file URLs and network shares are local remotes', () => {
  for (const url of ['C:\\Users\\Me\\Repo', 'c:/Users/Me/Repo/', 'file:///c:/Users/Me/Repo']) {
    assert.equal(normalizeRemoteUrl(url), 'file:C:/Users/Me/Repo', url);
  }
  for (const url of ['C:\\Users\\Me\\Repo.git', 'c:/Users/Me/Repo.git/', 'file:///C:/Users/Me/Repo.git']) {
    assert.equal(normalizeRemoteUrl(url), 'file:C:/Users/Me/Repo.git', url);
  }
  assert.equal(normalizeRemoteUrl('\\\\Server\\Share\\Repo'), 'file://server/Share/Repo');
  assert.equal(normalizeRemoteUrl('file://Server/Share/Repo'), 'file://server/Share/Repo');
  assert.equal(normalizeRemoteUrl('\\\\Server\\Share\\Repo.git'), 'file://server/Share/Repo.git');
  assert.equal(normalizeRemoteUrl('file://Server/Share/Repo.git/'), 'file://server/Share/Repo.git');
});

test('a normalized key reads back to itself when it is a local remote', () => {
  for (const key of [
    'file:/srv/git/Project',
    'file:/srv/git/Project.git',
    'file:C:/Users/Me/Repo',
    'file:C:/Users/Me/Repo.git',
    'file://server/Share/Repo',
    'file://server/Share/Repo.git',
  ]) {
    assert.equal(normalizeRemoteUrl(key), key);
  }
});

test('a local remote with and without .git stays two remotes, a network remote does not', () => {
  const pairs: Array<[string, string]> = [
    ['/srv/git/project', '/srv/git/project.git'],
    ['file:///srv/git/project', 'file:///srv/git/project.git'],
    ['C:\\repos\\project', 'C:\\repos\\project.git'],
    ['\\\\server\\share\\project', '\\\\server\\share\\project.git'],
    ['file://server/share/project', 'file://server/share/project.git'],
  ];
  for (const [plain, suffixed] of pairs) {
    const a = normalizeRemoteUrl(plain);
    const b = normalizeRemoteUrl(suffixed);
    assert.ok(a && b, `${plain} | ${suffixed}`);
    assert.notEqual(a, b, `${plain} | ${suffixed}`);
  }
  assert.equal(normalizeRemoteUrl('https://github.com/O/R'), normalizeRemoteUrl('https://github.com/O/R.git'));
  assert.equal(normalizeRemoteUrl('git@github.com:O/R'), normalizeRemoteUrl('git@github.com:O/R.git'));
});

test('a remote helper address is normalized without its transport prefix', () => {
  assert.equal(normalizeRemoteUrl('persistent-https::https://user:tok@github.com/Owner/Repo.git'), 'github.com/Owner/Repo');
  assert.equal(normalizeRemoteUrl('ext::ssh -p 2222 host %S repo'), undefined);
});

test('empty and unparseable values give undefined', () => {
  for (const url of [
    '',
    '   ',
    '\n\t',
    'not a url',
    'Owner/Repo',
    './relative/path',
    '../relative/path',
    'relative/path.git',
    'https://',
    'https:///Owner/Repo',
    'https://github.com',
    'https://github.com/',
    'https://github.com/.git',
    'ssh://git@/Owner/Repo',
    'ssh://git@github.com:notaport/Owner/Repo',
    'ssh://git@github.com:70000/Owner/Repo',
    'ftp://github.com/Owner/Repo',
    'git@github.com:',
    ':Owner/Repo',
    'C:Repo',
    'https://github.com/Owner/Re\u0000po',
    'file:///srv/%E0%A4%A',
    'file://bad host/share',
  ]) {
    assert.equal(normalizeRemoteUrl(url), undefined, JSON.stringify(url));
  }
  assert.equal(normalizeRemoteUrl(undefined as unknown as string), undefined);
});

// Real-Git fixtures. Commits pass their own identity and disable signing and hooks, so CI
// without a Git identity and machines with commit.gpgsign or a global hooks path both work.
const git = (cwd: string, ...args: string[]) => testGit(['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args]);

async function scratch(t: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'jarvis-identity-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** A repository at parent/name with one empty commit (its message makes the root commit unique) and the given remotes. */
async function repository(parent: string, name: string, remotes: Record<string, string> = {}, commit: string | false = name): Promise<string> {
  const folder = join(parent, name);
  await testGit(['init', '-q', folder]);
  if (commit !== false) await git(folder, 'commit', '-q', '--no-verify', '--allow-empty', '-m', commit);
  for (const [remote, url] of Object.entries(remotes)) await git(folder, 'remote', 'add', remote, url);
  return folder;
}

test('a repository keeps its key after its folder moves, while its path follows the folder', async t => {
  const root = await scratch(t);
  const before = await repositoryIdentity(await repository(root, 'old', { origin: 'https://github.com/Owner/Repo.git' }));
  await rename(join(root, 'old'), join(root, 'new'));
  const after = await repositoryIdentity(join(root, 'new'));
  assert.equal(before.kind, 'git');
  assert.equal(before.remote, 'github.com/Owner/Repo');
  assert.equal(before.subpath, '');
  assert.equal(before.rootCommits?.length, 1);
  assert.equal(before.path, join(await realpath(root), 'old'));
  assert.equal(after.path, join(await realpath(root), 'new'));
  assert.equal(after.key, before.key);
  assert.ok(sameRepository(before, after));
});

test('two repositories with the same remote but different root commits are different repositories', async t => {
  const root = await scratch(t);
  const remote = { origin: 'https://github.com/Owner/Repo.git' };
  const first = await repositoryIdentity(await repository(root, 'first', remote));
  const second = await repositoryIdentity(await repository(root, 'second', remote));
  assert.equal(first.kind, 'git');
  assert.equal(second.kind, 'git');
  assert.equal(first.remote, second.remote);
  assert.notDeepEqual(first.rootCommits, second.rootCommits);
  assert.notEqual(first.key, second.key);
  assert.ok(!sameRepository(first, second));
});

test('a clone whose remote is written in another URL form is the same repository', async t => {
  const root = await scratch(t);
  const source = await repository(root, 'source', { origin: 'https://github.com/Owner/Repo.git' });
  const clone = join(root, 'clone');
  await testGit(['clone', '-q', source, clone]);
  await git(clone, 'remote', 'set-url', 'origin', 'git@github.com:Owner/Repo');
  const a = await repositoryIdentity(source);
  const b = await repositoryIdentity(clone);
  assert.equal(b.kind, 'git');
  assert.equal(b.remote, a.remote);
  assert.equal(b.key, a.key);
});

test('local remotes project and project.git sharing a root commit are different repositories', async t => {
  const root = await realpath(await scratch(t));
  const source = await repository(root, 'source');
  const plainRemote = join(root, 'remotes', 'project');
  const suffixedRemote = join(root, 'remotes', 'project.git');
  await testGit(['clone', '--bare', '-q', source, plainRemote]);
  await testGit(['clone', '--bare', '-q', source, suffixedRemote]);
  const plainClone = join(root, 'plain-clone');
  const suffixedClone = join(root, 'suffixed-clone');
  await testGit(['clone', '-q', plainRemote, plainClone]);
  await testGit(['clone', '-q', suffixedRemote, suffixedClone]);
  const plain = await repositoryIdentity(plainClone);
  const suffixed = await repositoryIdentity(suffixedClone);
  assert.equal(plain.kind, 'git');
  assert.equal(suffixed.kind, 'git');
  assert.deepEqual(plain.rootCommits, suffixed.rootCommits);
  assert.notEqual(plain.remote, suffixed.remote);
  assert.notEqual(plain.key, suffixed.key);
  assert.ok(!sameRepository(plain, suffixed));

  // The same project.git remote written as a file:// URL is still the same repository.
  const urlClone = join(root, 'url-clone');
  await testGit(['clone', '-q', suffixedRemote, urlClone]);
  await git(urlClone, 'remote', 'set-url', 'origin', pathToFileURL(suffixedRemote).href);
  const viaUrl = await repositoryIdentity(urlClone);
  assert.equal(viaUrl.kind, 'git');
  assert.equal(viaUrl.remote, suffixed.remote);
  assert.equal(viaUrl.key, suffixed.key);
  assert.ok(sameRepository(viaUrl, suffixed));
});

test('a repository without commits falls back to its path', async t => {
  const root = await scratch(t);
  const folder = await repository(root, 'empty', { origin: 'https://github.com/Owner/Repo.git' }, false);
  const identity = await repositoryIdentity(folder);
  assert.equal(identity.kind, 'path');
  assert.equal(identity.path, await realpath(folder));
  assert.match(identity.key, /^path:[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(identity).sort(), ['key', 'kind', 'path']);
});

test('a repository with commits but no remote, or no usable remote, falls back to its path', async t => {
  const root = await scratch(t);
  const local = await repositoryIdentity(await repository(root, 'local'));
  assert.equal(local.kind, 'path');
  const unusable = await repositoryIdentity(await repository(root, 'unusable', { origin: 'not a remote' }));
  assert.equal(unusable.kind, 'path');
});

test('a folder outside Git falls back to its path, which changes when it moves', async t => {
  const root = await scratch(t);
  await mkdir(join(root, 'plain'));
  const before = await repositoryIdentity(join(root, 'plain'));
  await rename(join(root, 'plain'), join(root, 'moved'));
  const after = await repositoryIdentity(join(root, 'moved'));
  assert.equal(before.kind, 'path');
  assert.equal(before.path, join(await realpath(root), 'plain'));
  assert.notEqual(after.key, before.key);
});

test('a folder that no longer exists gets the path identity of its resolved path', async t => {
  const root = await scratch(t);
  await mkdir(join(root, 'gone'));
  const before = await repositoryIdentity(join(root, 'gone'));
  await rm(join(root, 'gone'), { recursive: true });
  const after = await repositoryIdentity(join(await realpath(root), 'gone'));
  assert.equal(after.kind, 'path');
  assert.equal(after.key, before.key);
});

test('a subfolder of a repository is a different identity from its top level', async t => {
  const root = await scratch(t);
  const folder = await repository(root, 'repo', { origin: 'https://github.com/Owner/Repo.git' });
  await mkdir(join(folder, 'packages', 'core'), { recursive: true });
  const top = await repositoryIdentity(folder);
  const sub = await repositoryIdentity(join(folder, 'packages', 'core'));
  assert.equal(sub.kind, 'git');
  assert.equal(sub.subpath, 'packages/core');
  assert.deepEqual(sub.rootCommits, top.rootCommits);
  assert.notEqual(sub.key, top.key);
});

test('a remote not named origin is used: origin wins, otherwise the alphabetically first usable remote', async t => {
  const root = await scratch(t);
  const github = await repositoryIdentity(await repository(root, 'github', { github: 'git@github.com:Owner/Jarvis.git' }));
  assert.equal(github.kind, 'git');
  assert.equal(github.remote, 'github.com/Owner/Jarvis');
  const withOrigin = await repositoryIdentity(await repository(root, 'origin', { aaa: 'https://example.com/a/first', origin: 'https://example.com/o/origin' }));
  assert.equal(withOrigin.remote, 'example.com/o/origin');
  const alphabetical = await repositoryIdentity(await repository(root, 'alphabetical', { zeta: 'https://example.com/z/zeta', broken: 'not a remote', beta: 'https://example.com/b/beta' }));
  assert.equal(alphabetical.remote, 'example.com/b/beta');
});

test('a remote URL carrying credentials never reaches the identity', async t => {
  const root = await scratch(t);
  const identity = await repositoryIdentity(await repository(root, 'secret', { origin: 'https://someone:ghp_TOKEN1234567890@github.com/Owner/Repo.git' }));
  assert.equal(identity.kind, 'git');
  const json = JSON.stringify(identity);
  assert.ok(!json.includes('ghp_TOKEN1234567890'), json);
  assert.ok(!json.includes('someone'), json);
  assert.equal(identity.remote, 'github.com/Owner/Repo');
});

test('a linked worktree has the same key as its main checkout', async t => {
  const root = await scratch(t);
  const main = await repository(root, 'main', { origin: 'https://github.com/Owner/Repo.git' });
  const linked = join(root, 'linked');
  await git(main, 'worktree', 'add', '-q', '--detach', linked);
  const a = await repositoryIdentity(main);
  const b = await repositoryIdentity(linked);
  assert.equal(b.kind, 'git');
  assert.notEqual(b.path, a.path);
  assert.equal(b.key, a.key);
});

test('Git variables naming another repository do not change a folder identity', async t => {
  const root = await scratch(t);
  const other = await repository(root, 'other', { origin: 'https://github.com/Owner/Repo.git' });
  await mkdir(join(root, 'plain'));
  // GIT_DIR alone makes Git treat the current folder as the top level of that repository.
  const saved = process.env.GIT_DIR;
  t.after(() => { if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved; });
  process.env.GIT_DIR = join(other, '.git');
  assert.equal((await repositoryIdentity(join(root, 'plain'))).kind, 'path');
});
