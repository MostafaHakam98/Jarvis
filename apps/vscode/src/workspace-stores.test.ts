import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testGit } from './fixtures/git.js';
import { repositoryIdentity, type RepositoryIdentity } from './repository-identity.js';
import { HistoryStore, type HistorySnapshot } from './history.js';
import { RecoveryStore, type WorkItem } from './recovery.js';
import { JsonFile } from '../../desktop/src/store.js';
import type { DesktopState } from '../../desktop/src/platform.js';
import {
  IDENTITY_INDEX_FILE, chatStoreDirectory, declineMove, findMovedStore, moveStores, prepareWorkspaceStores, recordIdentity, telegramStoreFile, workStoreDirectory,
  type MoveAnswer, type MovedStoreQuery, type PrepareStoresOptions, type WorkspaceIdentityEntry,
} from './workspace-stores.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const REMOTE = 'https://github.com/Owner/Repo.git';
const clock = () => 1_000;

test('the key helpers reproduce the existing store locations exactly', () => {
  const storage = '/profile/storage';
  const real = '/home/me/Project';
  assert.equal(chatStoreDirectory(storage, real), join(storage, 'chats', sha256(real)));
  assert.equal(workStoreDirectory('/profile/work', real), join('/profile/work', 'work', sha256(real)));
  assert.equal(telegramStoreFile(storage, '/home/me/link'), join(storage, `telegram-${sha256('/home/me/link').slice(0, 24)}.json`));
  assert.equal(telegramStoreFile(storage, 'no-folder'), join(storage, `telegram-${sha256('no-folder').slice(0, 24)}.json`));
  // The stores themselves still write to those locations.
  const recovery = new RecoveryStore('/profile/work', real, 'main');
  assert.equal(recovery.path, join('/profile/work', 'work', sha256(real), `${sha256('main')}.json`));
});

test('chat archives are written under the helper location', async t => {
  const storage = await scratch(t);
  const store = new HistoryStore(storage, '/work');
  store.save({ format: 'jarvis-chat', version: 1, id: 'one', title: 'One', workspace: '/work', agent: 'claude', updatedAt: 1, source: 'jarvis', entries: [] });
  store.flush();
  assert.deepEqual(await readdir(chatStoreDirectory(storage, '/work')), ['one.json']);
});

// Real-Git fixtures, as in repository-identity.test.ts.
const git = (cwd: string, ...args: string[]) => testGit(['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args]);

async function scratch(t: TestContext): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-stores-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** A repository at parent/name with one empty commit (its message makes the root commit unique) and an origin. */
async function repository(parent: string, name: string, remote = REMOTE, commit = name): Promise<string> {
  const folder = join(parent, name);
  await testGit(['init', '-q', folder]);
  await git(folder, 'commit', '-q', '--no-verify', '--allow-empty', '-m', commit);
  await git(folder, 'remote', 'add', 'origin', remote);
  return folder;
}

/** Give a folder content in all three of its path-keyed stores. */
async function fillStores(storage: string, folder: string) {
  await mkdir(chatStoreDirectory(storage, folder), { recursive: true });
  await writeFile(join(chatStoreDirectory(storage, folder), 'chat.json'), '{}');
  await mkdir(workStoreDirectory(storage, folder), { recursive: true });
  await writeFile(join(workStoreDirectory(storage, folder), 'pane.json'), '{}');
  await writeFile(telegramStoreFile(storage, folder), JSON.stringify({ global: { enabled: true }, folders: {} }));
}

async function seen(storage: string, folder: string): Promise<RepositoryIdentity> {
  const identity = await repositoryIdentity(folder);
  assert.equal(identity.kind, 'git', folder);
  assert.ok(await recordIdentity(storage, identity, folder, { now: clock }));
  return identity;
}

async function index(storage: string): Promise<{ version: number; entries: Record<string, WorkspaceIdentityEntry> }> {
  return JSON.parse(await readFile(join(storage, IDENTITY_INDEX_FILE), 'utf8'));
}

function query(storage: string, identity: RepositoryIdentity, problems: string[] = []): MovedStoreQuery {
  return { storage, identity, folderPath: identity.path, now: clock, problem: text => problems.push(text) };
}

test('a git identity is recorded privately and a later path identity for the same folder never erases it', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  const folder = await repository(root, 'repo');
  const identity = await seen(storage, folder);
  const before = await index(storage);
  assert.deepEqual(Object.keys(before.entries), [folder]);
  assert.deepEqual(before.entries[folder], { path: folder, folderPath: folder, key: identity.key, rootCommits: identity.rootCommits,
    remote: 'github.com/Owner/Repo', subpath: '', seenAt: 1_000 });
  assert.equal((await stat(join(storage, IDENTITY_INDEX_FILE))).mode & 0o777, 0o600);

  // Git timed out (or the remote vanished): the folder gets a path identity for this open.
  const timedOut: RepositoryIdentity = { kind: 'path', key: `path:${sha256(folder)}`, path: folder };
  assert.equal(await recordIdentity(storage, timedOut, folder, { now: () => 2_000 }), undefined);
  assert.deepEqual(await index(storage), before);
  assert.deepEqual((await readdir(storage)).sort(), [IDENTITY_INDEX_FILE], 'no temporary or lock files are left behind');
});

test('a moved repository finds the single entry recorded at its old path', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  const old = await repository(root, 'old');
  await seen(storage, old);
  await fillStores(storage, old);
  await rename(old, join(root, 'new'));
  const moved = await repositoryIdentity(join(root, 'new'));
  const problems: string[] = [];
  const found = await findMovedStore(query(storage, moved, problems));
  assert.equal(found?.path, old);
  assert.equal(found?.folderPath, old);
  assert.equal(found?.key, moved.key);
  assert.deepEqual(problems, []);

  // An empty Telegram default and empty store directories at the new path do not block the offer.
  await writeFile(telegramStoreFile(storage, moved.path), JSON.stringify({ global: {}, folders: {} }));
  await mkdir(chatStoreDirectory(storage, moved.path), { recursive: true });
  assert.equal((await findMovedStore(query(storage, moved)))?.path, old);
  // Recording the new path does not make it a second candidate for itself.
  await seen(storage, moved.path);
  assert.equal((await findMovedStore(query(storage, moved)))?.path, old);
});

test('a different repository with the same remote but another root commit is not offered the store', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  const first = await repository(root, 'first');
  const recorded = await seen(storage, first);
  await fillStores(storage, first);
  await rm(first, { recursive: true, force: true });
  const other = await repositoryIdentity(await repository(root, 'second'));
  assert.equal(other.remote, recorded.remote);
  assert.notEqual(other.key, recorded.key);
  assert.equal(await findMovedStore(query(storage, other)), undefined);
});

test('a live linked worktree is not mistaken for a moved folder', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  const main = await repository(root, 'main');
  const recorded = await seen(storage, main);
  await fillStores(storage, main);
  const worktree = join(root, 'linked');
  await git(main, 'worktree', 'add', '-q', '-b', 'linked', worktree);
  const linked = await repositoryIdentity(worktree);
  assert.equal(linked.key, recorded.key, 'a linked worktree shares its main checkout identity');
  assert.equal(await findMovedStore(query(storage, linked)), undefined);

  // The same holds when the identity at the old path cannot be read (Git timed out there).
  let asked = '';
  const timedOut = async (path: string): Promise<RepositoryIdentity> => { asked = path; return { kind: 'path', key: `path:${sha256(path)}`, path }; };
  assert.equal(await findMovedStore({ ...query(storage, linked), identityOf: timedOut }), undefined);
  assert.equal(asked, main);
});

test('two recorded paths of the same repository are ambiguous and give no offer', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  // Opened at a, moved to b and opened there without moving the store, then moved to c.
  const a = await repository(root, 'a');
  await seen(storage, a);
  await fillStores(storage, a);
  const b = join(root, 'b');
  await rename(a, b);
  await seen(storage, b);
  await fillStores(storage, b);
  await rename(b, join(root, 'c'));
  const c = await repositoryIdentity(join(root, 'c'));
  assert.equal(await findMovedStore(query(storage, c)), undefined);
});

test('a target store with content gives no offer, so two stores are never merged', async t => {
  for (const store of ['chats', 'work', 'telegram'] as const) {
    const root = await scratch(t);
    const storage = join(root, 'storage');
    const old = await repository(root, 'old');
    await seen(storage, old);
    await fillStores(storage, old);
    await rename(old, join(root, 'new'));
    const moved = await repositoryIdentity(join(root, 'new'));
    assert.equal((await findMovedStore(query(storage, moved)))?.path, old, store);
    if (store === 'chats') { await mkdir(chatStoreDirectory(storage, moved.path), { recursive: true }); await writeFile(join(chatStoreDirectory(storage, moved.path), 'x.json'), '{}'); }
    if (store === 'work') { await mkdir(workStoreDirectory(storage, moved.path), { recursive: true }); await writeFile(join(workStoreDirectory(storage, moved.path), 'x.json'), '{}'); }
    if (store === 'telegram') await writeFile(telegramStoreFile(storage, moved.path), JSON.stringify({ global: { enabled: false }, folders: {} }));
    assert.equal(await findMovedStore(query(storage, moved)), undefined, store);
  }
});

test('a separate work storage root is checked for the target work store', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  const workStorage = join(root, 'work-storage');
  const old = await repository(root, 'old');
  await seen(storage, old);
  await rename(old, join(root, 'new'));
  const moved = await repositoryIdentity(join(root, 'new'));
  await mkdir(workStoreDirectory(workStorage, moved.path), { recursive: true });
  await writeFile(join(workStoreDirectory(workStorage, moved.path), 'x.json'), '{}');
  assert.equal((await findMovedStore(query(storage, moved)))?.path, old, 'the profile storage has no work at the new path');
  assert.equal(await findMovedStore({ ...query(storage, moved), workStorage }), undefined);
});

test('an entry already moved, or declined for this path, is not offered again; a path identity never is', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  const old = await repository(root, 'old');
  await seen(storage, old);
  await rename(old, join(root, 'new'));
  const moved = await repositoryIdentity(join(root, 'new'));
  const file = join(storage, IDENTITY_INDEX_FILE);
  const original = await index(storage);
  const entry = original.entries[old];
  assert.ok(entry);

  await writeFile(file, JSON.stringify({ ...original, entries: { [old]: { ...entry, movedTo: join(root, 'elsewhere') } } }));
  assert.equal(await findMovedStore(query(storage, moved)), undefined);
  await writeFile(file, JSON.stringify({ ...original, entries: { [old]: { ...entry, declinedFor: moved.path } } }));
  assert.equal(await findMovedStore(query(storage, moved)), undefined);
  await writeFile(file, JSON.stringify({ ...original, entries: { [old]: { ...entry, declinedFor: join(root, 'elsewhere') } } }));
  assert.equal((await findMovedStore(query(storage, moved)))?.path, old);

  assert.equal(await findMovedStore(query(storage, { kind: 'path', key: `path:${sha256(moved.path)}`, path: moved.path })), undefined);
});

test('a damaged index is preserved, reported and replaced, never overwritten silently', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  await mkdir(storage, { recursive: true });
  const file = join(storage, IDENTITY_INDEX_FILE);
  await writeFile(file, '{"version": 1, "entries": {"/a": {"path": "/b"}}}');
  const folder = await repository(root, 'repo');
  const problems: string[] = [];
  const identity = await repositoryIdentity(folder);
  assert.equal(await findMovedStore(query(storage, identity, problems)), undefined);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? '', /damaged.*preserved at .*\.corrupt-1000-/);
  const backups = (await readdir(storage)).filter(name => name.includes('.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(await readFile(join(storage, backups[0] ?? ''), 'utf8'), '{"version": 1, "entries": {"/a": {"path": "/b"}}}');
  assert.deepEqual(await index(storage), { version: 1, entries: {} });

  // The repaired index works again.
  assert.ok(await recordIdentity(storage, identity, folder, { now: clock, problem: text => problems.push(text) }));
  assert.equal(problems.length, 1);
  assert.deepEqual(Object.keys((await index(storage)).entries), [folder]);
});

// Moving the stores, proved through the stores that read them.

const chat = (id: string, workspace: string, updatedAt: number): HistorySnapshot => ({ format: 'jarvis-chat', version: 1, id, title: `Chat ${id}`, workspace,
  agent: 'claude', updatedAt, source: 'jarvis', entries: [{ kind: 'user', id: 'u1', text: `hello ${id}`, attachments: [] }, { kind: 'assistant', id: 'a1', text: 'hi' }] });
const request = (id: string): WorkItem => ({ id, text: `do ${id}`, attachments: [], voice: false, mode: 'ask', options: {} });

interface Moved { storage: string; workStorage: string; old: string; moved: RepositoryIdentity; candidate: WorkspaceIdentityEntry; before: Record<string, string> }

/** A repository with chats, saved work (in a separate work root) and a Telegram connection at `old`, then renamed on disk to `new`. */
async function movedRepository(t: TestContext): Promise<Moved> {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  const workStorage = join(root, 'work-storage');
  const old = await repository(root, 'old');
  await seen(storage, old);
  const history = new HistoryStore(storage, old);
  history.save(chat('first', old, 1)); history.save(chat('second', old, 2)); history.flush();
  const recovery = new RecoveryStore(workStorage, old, 'main');
  recovery.save({ archiveId: 'first', agent: 'claude', conversation: { id: 'c1', title: 'Conversation' }, queue: [request('r1'), request('r2')] });
  recovery.dispose();
  const telegram = new JsonFile<DesktopState>(telegramStoreFile(storage, old), { global: {}, folders: {} });
  telegram.data.global.enabled = true;
  telegram.data.folders[old] = { 'jarvis.remotePane': 'main' };
  telegram.data.folders['/some/other/folder'] = { 'jarvis.remotePane': 'other' };
  await telegram.save();
  const before = await tree(storage, workStorage);
  await rename(old, join(root, 'new'));
  const moved = await repositoryIdentity(join(root, 'new'));
  const candidate = await findMovedStore({ ...query(storage, moved), workStorage });
  assert.ok(candidate);
  assert.equal(candidate.path, old);
  return { storage, workStorage, old, moved, candidate, before };
}

/** Every file of the chat, work and Telegram stores with its bytes, so a test can prove what changed. */
async function tree(storage: string, workStorage: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const walk = async (path: string) => {
    let info;
    try { info = await stat(path); } catch { return; }
    if (info.isDirectory()) for (const name of await readdir(path)) await walk(join(path, name));
    else files[path] = (await readFile(path)).toString('base64');
  };
  await walk(join(storage, 'chats'));
  await walk(join(workStorage, 'work'));
  for (const name of await readdir(storage)) if (name.startsWith('telegram-')) await walk(join(storage, name));
  return files;
}

/** No store changed, no staging, temporary or lock file was left behind, and the index records no move. */
async function nothingWritten(m: Moved) {
  assert.deepEqual(await tree(m.storage, m.workStorage), m.before);
  assert.deepEqual((await readdir(m.storage)).filter(name => name.includes('move') || name.endsWith('.lock') || name.endsWith('.tmp')), []);
  assert.equal((await index(m.storage)).entries[m.old]?.movedTo, undefined);
}

const target = (m: Moved) => ({ identity: m.moved, folderPath: m.moved.path });

test('a confirmed move copies chats, saved work and the Telegram connection, and keeps the old stores', async t => {
  const m = await movedRepository(t);
  const { storage, workStorage, old, moved } = m;
  await writeFile(join(chatStoreDirectory(storage, old), 'broken.json'), '{');
  await writeFile(join(chatStoreDirectory(storage, old), 'first.json.1234.tmp'), '{}');
  const before = await tree(storage, workStorage);
  const problems: string[] = [];
  const result = await moveStores(m.candidate, target(m), { storage, workStorage, now: () => 5_000, problem: text => problems.push(text) });
  assert.ok(result.moved, result.moved ? '' : result.reason);
  assert.equal(result.chats, 2);
  assert.equal(result.work, 1);
  assert.equal(result.telegram, true);
  assert.equal(result.skipped.length, 2);
  assert.match(result.skipped.join('\n'), /broken\.json \(unreadable chat archive\)/);
  assert.match(result.skipped.join('\n'), /first\.json\.1234\.tmp/);
  assert.deepEqual(problems, []);

  // The stores themselves, opened at the new real path, find the old data.
  const history = new HistoryStore(storage, moved.path);
  assert.deepEqual(history.list().map(item => [item.id, item.messages]), [['second', 2], ['first', 2]]);
  assert.equal(history.get('first')?.workspace, moved.path);
  const recovered = new RecoveryStore(workStorage, moved.path, 'main');
  const loaded = recovered.load();
  assert.deepEqual(loaded?.queue.map(item => item.id), ['r1', 'r2']);
  assert.deepEqual(loaded?.conversation, { id: 'c1', title: 'Conversation' });
  recovered.dispose();
  const oldRecord = JSON.parse(await readFile(new RecoveryStore(workStorage, old, 'main').path, 'utf8'));
  assert.deepEqual(JSON.parse(await readFile(recovered.path, 'utf8')), { ...oldRecord, workspace: moved.path }, 'pane, revision and every other field are kept');
  const telegram = new JsonFile<DesktopState>(telegramStoreFile(storage, moved.path), { global: {}, folders: {} });
  assert.deepEqual(telegram.data, { global: { enabled: true }, folders: { [moved.path]: { 'jarvis.remotePane': 'main' }, '/some/other/folder': { 'jarvis.remotePane': 'other' } } });
  assert.equal((await stat(telegramStoreFile(storage, moved.path))).mode & 0o777, 0o600);

  // Every old file is still there, byte for byte; the only new files are the copies at the new path.
  const after = await tree(storage, workStorage);
  for (const [path, bytes] of Object.entries(before)) assert.equal(after[path], bytes, path);
  const added = Object.keys(after).filter(path => !(path in before)).sort();
  assert.deepEqual(added, [
    join(chatStoreDirectory(storage, moved.path), 'first.json'), join(chatStoreDirectory(storage, moved.path), 'second.json'),
    recovered.path, telegramStoreFile(storage, moved.path),
  ].sort());
  assert.deepEqual((await readdir(join(storage, 'chats'))).filter(name => name.startsWith('.')), [], 'no staging directory is left');

  // The index records the move and the new path, and nothing is offered again.
  const recorded = (await index(storage)).entries;
  assert.equal(recorded[old]?.movedTo, moved.path);
  assert.equal(recorded[old]?.movedAt, 5_000);
  assert.equal(recorded[moved.path]?.key, moved.key);
  assert.equal(await findMovedStore({ ...query(storage, moved), workStorage }), undefined);
  // Confirming the same offer again is refused and changes nothing.
  const again = await moveStores(m.candidate, target(m), { storage, workStorage });
  assert.equal(again.moved, false);
  assert.deepEqual(await tree(storage, workStorage), after);
});

test('a declined move is not offered again and leaves every store alone', async t => {
  const m = await movedRepository(t);
  assert.equal(await declineMove(m.candidate, m.moved.path, { storage: m.storage, now: clock }), true);
  assert.equal(await findMovedStore({ ...query(m.storage, m.moved), workStorage: m.workStorage }), undefined);
  assert.equal((await index(m.storage)).entries[m.old]?.declinedFor, m.moved.path);
  await nothingWritten(m);
});

test('a live execution lease on saved work refuses the whole move with nothing written', async t => {
  const m = await movedRepository(t);
  const owner = new RecoveryStore(m.workStorage, m.old, 'main');
  const saved = owner.load();
  assert.ok(saved);
  owner.save({ ...saved, queue: [request('r2')], active: request('r1') });
  m.before = await tree(m.storage, m.workStorage);
  try {
    const result = await moveStores(m.candidate, target(m), { storage: m.storage, workStorage: m.workStorage });
    assert.equal(result.moved, false);
    assert.match(result.moved ? '' : result.reason, /live execution owner/);
    await nothingWritten(m);
  } finally { owner.dispose(); }
  // Once the owner is gone, the same move succeeds.
  const result = await moveStores(m.candidate, target(m), { storage: m.storage, workStorage: m.workStorage });
  assert.equal(result.moved, true);
  assert.equal(new RecoveryStore(m.workStorage, m.moved.path, 'main').load()?.active?.id, 'r1');
});

test('a target store that gained content after the offer aborts the move, so stores are never merged', async t => {
  for (const store of ['chats', 'work', 'telegram'] as const) {
    const m = await movedRepository(t);
    const { storage, workStorage, moved } = m;
    if (store === 'chats') { const fresh = new HistoryStore(storage, moved.path); fresh.save(chat('fresh', moved.path, 9)); fresh.flush(); }
    if (store === 'work') new RecoveryStore(workStorage, moved.path, 'main').save({ archiveId: 'fresh', agent: 'claude', queue: [request('x')] });
    if (store === 'telegram') await writeFile(telegramStoreFile(storage, moved.path), JSON.stringify({ global: { enabled: false }, folders: {} }));
    m.before = await tree(storage, workStorage);
    const result = await moveStores(m.candidate, target(m), { storage, workStorage });
    assert.equal(result.moved, false, store);
    assert.match(result.moved ? '' : result.reason, /never merged/, store);
    await nothingWritten(m);
  }
});

test('a different repository with the same remote at the new path gets no candidate and no stores', async t => {
  const root = await scratch(t);
  const storage = join(root, 'storage');
  const old = await repository(root, 'old');
  await seen(storage, old);
  const history = new HistoryStore(storage, old);
  history.save(chat('first', old, 1)); history.flush();
  new RecoveryStore(storage, old, 'main').save({ archiveId: 'first', agent: 'claude', queue: [request('r1')] });
  await writeFile(telegramStoreFile(storage, old), JSON.stringify({ global: { enabled: true }, folders: { [old]: { 'jarvis.remotePane': 'main' } } }));
  await rm(old, { recursive: true, force: true });
  const other = await repositoryIdentity(await repository(root, 'new', REMOTE, 'another history'));
  const recorded = (await index(storage)).entries[old];
  assert.ok(recorded);
  assert.equal(other.remote, recorded.remote);
  assert.notEqual(other.key, recorded.key);
  assert.equal(await findMovedStore(query(storage, other)), undefined);

  // Even a caller that passes the old entry along is refused.
  const result = await moveStores(recorded, { identity: other, folderPath: other.path }, { storage });
  assert.equal(result.moved, false);
  assert.match(result.moved ? '' : result.reason, /not the repository/);
  assert.deepEqual(new HistoryStore(storage, other.path).list(), []);
  assert.equal(new RecoveryStore(storage, other.path, 'main').load(), undefined);
  await assert.rejects(stat(telegramStoreFile(storage, other.path)), { code: 'ENOENT' });
  assert.equal((await index(storage)).entries[old]?.movedTo, undefined);
});

// The decision flow a host runs before it opens the stores, with the owner's answer injected.

function asking(answer: MoveAnswer | (() => Promise<MoveAnswer>)) {
  const asked: [string, string][] = [];
  const confirm = async (oldPath: string, newPath: string) => { asked.push([oldPath, newPath]); return typeof answer === 'function' ? answer() : answer; };
  return { asked, confirm };
}

const prepare = (m: Pick<Moved, 'storage' | 'workStorage'>, identity: RepositoryIdentity, confirm: PrepareStoresOptions['confirm']) =>
  prepareWorkspaceStores({ storage: m.storage, workStorage: m.workStorage, identity, folderPath: identity.path, confirm, now: () => 7_000 });

test('confirming the offer moves the stores, records the move and asks no more', async t => {
  const m = await movedRepository(t);
  const owner = asking('move');
  const outcome = await prepare(m, m.moved, owner.confirm);
  assert.deepEqual(owner.asked, [[m.old, m.moved.path]]);
  assert.deepEqual(outcome, { kind: 'moved', from: m.old, chats: 2, work: 1, telegram: true, skipped: [] });
  assert.deepEqual(new HistoryStore(m.storage, m.moved.path).list().map(item => item.id), ['second', 'first']);
  const recorded = (await index(m.storage)).entries;
  assert.equal(recorded[m.old]?.movedTo, m.moved.path);
  assert.equal(recorded[m.moved.path]?.seenAt, 7_000);
  const again = asking('move');
  assert.deepEqual(await prepare(m, m.moved, again.confirm), { kind: 'none' });
  assert.deepEqual(again.asked, []);
});

test('dismissing the offer records no decline and changes no store, so the offer comes back', async t => {
  const m = await movedRepository(t);
  const owner = asking('dismiss');
  assert.deepEqual(await prepare(m, m.moved, owner.confirm), { kind: 'dismissed', from: m.old });
  assert.equal(owner.asked.length, 1);
  await nothingWritten(m);
  const recorded = (await index(m.storage)).entries;
  assert.equal(recorded[m.old]?.declinedFor, undefined);
  assert.equal(recorded[m.moved.path]?.key, m.moved.key, 'the new path is still recorded');
  assert.deepEqual(await prepare(m, m.moved, owner.confirm), { kind: 'dismissed', from: m.old });
  assert.equal(owner.asked.length, 2);
});

test('declining the offer is remembered for this path and changes no store', async t => {
  const m = await movedRepository(t);
  const owner = asking('decline');
  assert.deepEqual(await prepare(m, m.moved, owner.confirm), { kind: 'declined', from: m.old });
  await nothingWritten(m);
  assert.equal((await index(m.storage)).entries[m.old]?.declinedFor, m.moved.path);
  assert.deepEqual(await prepare(m, m.moved, owner.confirm), { kind: 'none' });
  assert.equal(owner.asked.length, 1);
});

test('the owner is never asked for a different repository with the same remote', async t => {
  const root = await scratch(t);
  const m = { storage: join(root, 'storage'), workStorage: join(root, 'storage') };
  const old = await repository(root, 'old');
  await seen(m.storage, old);
  await fillStores(m.storage, old);
  await rm(old, { recursive: true, force: true });
  const other = await repositoryIdentity(await repository(root, 'new', REMOTE, 'another history'));
  const owner = asking('move');
  assert.deepEqual(await prepare(m, other, owner.confirm), { kind: 'none' });
  assert.deepEqual(owner.asked, []);
  const recorded = (await index(m.storage)).entries;
  assert.equal(recorded[old]?.movedTo, undefined);
  assert.equal(recorded[other.path]?.key, other.key, 'the other repository is recorded under its own identity');
  assert.deepEqual(new HistoryStore(m.storage, other.path).list(), []);
});

test('the owner is never asked for a live linked worktree', async t => {
  const root = await scratch(t);
  const m = { storage: join(root, 'storage'), workStorage: join(root, 'storage') };
  const main = await repository(root, 'main');
  await seen(m.storage, main);
  await fillStores(m.storage, main);
  const worktree = join(root, 'linked');
  await git(main, 'worktree', 'add', '-q', '-b', 'linked', worktree);
  const owner = asking('move');
  assert.deepEqual(await prepare(m, await repositoryIdentity(worktree), owner.confirm), { kind: 'none' });
  assert.deepEqual(owner.asked, []);
  assert.equal((await index(m.storage)).entries[main]?.movedTo, undefined);
});

test('a move that fails after confirmation is reported, and a failing confirmation still records the identity', async t => {
  const m = await movedRepository(t);
  // A chat started at the new path while the offer was on screen: the stores are never merged.
  const late = asking(async () => { const fresh = new HistoryStore(m.storage, m.moved.path); fresh.save(chat('fresh', m.moved.path, 9)); fresh.flush(); return 'move'; });
  const outcome = await prepare(m, m.moved, late.confirm);
  assert.equal(outcome.kind, 'failed');
  assert.match(outcome.kind === 'failed' ? outcome.reason : '', /never merged/);
  assert.equal((await index(m.storage)).entries[m.old]?.movedTo, undefined);

  const other = await movedRepository(t);
  const broken = asking(async () => { throw new Error('dialog failed'); });
  await assert.rejects(prepare(other, other.moved, broken.confirm), /dialog failed/);
  await nothingWritten(other);
  assert.equal((await index(other.storage)).entries[other.moved.path]?.key, other.moved.key);
});
