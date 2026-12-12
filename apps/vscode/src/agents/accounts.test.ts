import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountRegistry, accountsRoot, MAIN_ACCOUNT } from './accounts.js';
import { LimitBook } from './failover.js';

/** A main Claude and Codex home with settings, instructions and sessions, and an empty accounts root. */
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'jarvis-accounts-'));
  const claude = join(base, 'claude-home'); const codex = join(base, 'codex-home');
  mkdirSync(join(claude, 'skills'), { recursive: true }); mkdirSync(join(claude, 'projects', 'repo'), { recursive: true });
  writeFileSync(join(claude, 'settings.json'), '{}'); writeFileSync(join(claude, 'CLAUDE.md'), '# rules');
  writeFileSync(join(claude, '.credentials.json'), 'main-secret'); writeFileSync(join(claude, 'projects', 'repo', 'S1.jsonl'), '{}');
  mkdirSync(join(codex, 'sessions'), { recursive: true });
  writeFileSync(join(codex, 'config.toml'), 'model = "x"'); writeFileSync(join(codex, 'auth.json'), 'main-secret');
  const env = { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex };
  const root = join(base, 'accounts');
  return { base, claude, codex, root, registry: new AccountRegistry(root, env), cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test('without added accounts, every provider uses its main CLI login and Jarvis adds nothing to its environment', t => {
  const { registry, root, cleanup } = fixture(); t.after(cleanup);
  for (const agent of ['claude', 'codex', 'antigravity'] as const) {
    assert.deepEqual(registry.list(agent).map(account => [account.id, account.active, account.signedIn]), [[MAIN_ACCOUNT, true, true]]);
    assert.deepEqual(registry.env(agent), {});
  }
  assert.equal(existsSync(root), false, 'nothing is written until an account is added');
});

test('an added account gets a private CLI home that shares settings and sessions but never the main credentials', t => {
  const { registry, claude, cleanup } = fixture(); t.after(cleanup);
  const work = registry.add('claude', '  Work  ');
  assert.equal(work.label, 'Work'); assert.equal(work.active, false); assert.equal(work.signedIn, false, 'not signed in until its first sign-in');
  const home = registry.home('claude', work.id)!;
  if (process.platform !== 'win32') assert.equal(statSync(home).mode & 0o777, 0o700, 'only the user can read the account home');
  for (const name of ['settings.json', 'CLAUDE.md', 'skills', 'projects']) {
    assert.ok(lstatSync(join(home, name)).isSymbolicLink(), `${name} is linked`);
    assert.equal(readlinkSync(join(home, name)), join(claude, name));
  }
  assert.equal(existsSync(join(home, '.credentials.json')), false, 'credentials stay with each login');
  assert.equal(existsSync(join(home, 'agents')), false, 'only what exists in the main home is linked');
  assert.deepEqual(registry.env('claude', work.id), { CLAUDE_CONFIG_DIR: home });
  assert.equal(registry.sharesSessions('claude'), true);
  assert.equal(registry.sharesSessions('codex'), false, 'Codex thread databases are never linked');
});

test('Codex accounts link configuration only; its sessions and databases stay per account', t => {
  const { registry, codex, cleanup } = fixture(); t.after(cleanup);
  const personal = registry.add('codex', 'Personal');
  const home = registry.home('codex', personal.id)!;
  assert.equal(readlinkSync(join(home, 'config.toml')), join(codex, 'config.toml'));
  assert.equal(existsSync(join(home, 'sessions')), false);
  assert.equal(existsSync(join(home, 'auth.json')), false);
  assert.deepEqual(registry.env('codex', personal.id), { CODEX_HOME: home });
});

test('switching, signing in and removing accounts; both hosts see the same choice', t => {
  const { registry, root, claude, cleanup } = fixture(); t.after(cleanup);
  const work = registry.add('claude', 'Work');
  let changes = 0; const listening = registry.onDidChange(() => changes++);
  // Signed-out accounts are not candidates for automatic switching.
  assert.deepEqual(registry.usable('claude'), [MAIN_ACCOUNT]);
  registry.signedIn('claude', work.id, true);
  assert.deepEqual(registry.usable('claude'), [MAIN_ACCOUNT, work.id]);
  registry.use('claude', work.id);
  assert.equal(registry.active('claude').id, work.id);
  assert.deepEqual(registry.usable('claude'), [work.id, MAIN_ACCOUNT], 'the active account comes first');
  assert.equal(changes, 2);
  // The other host (another process) reads the same file.
  const other = new AccountRegistry(root, { CLAUDE_CONFIG_DIR: claude });
  assert.equal(other.active('claude').label, 'Work');
  assert.deepEqual(other.env('claude'), { CLAUDE_CONFIG_DIR: registry.home('claude', work.id) });
  other.use('claude', MAIN_ACCOUNT);
  assert.equal(registry.active('claude').id, MAIN_ACCOUNT, 'a switch in the other host applies here');
  if (process.platform !== 'win32') assert.equal(statSync(join(root, 'accounts.json')).mode & 0o777, 0o600);
  // Removing deletes the account's home, but never follows its links into the main home.
  const home = registry.home('claude', work.id)!;
  registry.remove('claude', work.id);
  assert.equal(existsSync(home), false);
  assert.equal(readFileSync(join(claude, 'settings.json'), 'utf8'), '{}');
  assert.equal(existsSync(join(claude, 'projects', 'repo', 'S1.jsonl')), true);
  assert.equal(existsSync(join(claude, '.credentials.json')), true);
  assert.deepEqual(registry.list('claude').map(account => account.id), [MAIN_ACCOUNT]);
  listening.dispose();
});

test('account changes that would lose work or confuse labels are refused', t => {
  const { registry, cleanup } = fixture(); t.after(cleanup);
  const work = registry.add('claude', 'Work');
  assert.throws(() => registry.add('claude', 'work'), /already exists/);
  assert.throws(() => registry.add('claude', '   '), /1 to 40 characters/);
  assert.throws(() => registry.add('claude', 'x'.repeat(41)), /1 to 40 characters/);
  assert.throws(() => registry.add('claude', 'bad\u0007name'), /1 to 40 characters/);
  assert.throws(() => registry.add('antigravity', 'Work'), /keeps one login/);
  assert.throws(() => registry.remove('claude', MAIN_ACCOUNT), /main login belongs to the CLI/);
  registry.use('claude', work.id);
  assert.throws(() => registry.remove('claude', work.id), /Switch to another account/);
  assert.throws(() => registry.use('claude', 'deadbeef'), /no longer exists/);
  assert.throws(() => registry.home('claude', '../../etc'), /Unknown account/);
});

test('a damaged accounts file is kept aside and the main logins keep working', t => {
  const { registry, root, cleanup } = fixture(); t.after(cleanup);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'accounts.json'), '{not json');
  assert.equal(registry.active('claude').id, MAIN_ACCOUNT);
  assert.deepEqual(registry.env('claude'), {});
  // Unknown or malformed entries are dropped rather than trusted.
  writeFileSync(join(root, 'accounts.json'), JSON.stringify({ version: 1, accounts: [{ id: '../x', agent: 'claude', label: 'Bad' }, { id: 'abcdef12', agent: 'antigravity', label: 'No homes' }, { id: 'abcdef12', agent: 'claude', label: 'Ok' }], active: { claude: 'abcdef12' }, signedOut: [] }));
  assert.deepEqual(registry.list('claude').map(account => account.label), ['Main login', 'Ok']);
  assert.equal(registry.active('claude').label, 'Ok');
  assert.deepEqual(registry.list('antigravity').map(account => account.id), [MAIN_ACCOUNT]);
});

test('the accounts folder is per user and outside both hosts\' profiles', () => {
  assert.equal(accountsRoot({}, 'linux', '/home/u'), '/home/u/.local/share/jarvis/accounts');
  assert.equal(accountsRoot({ XDG_DATA_HOME: '/data' }, 'linux', '/home/u'), '/data/jarvis/accounts');
  assert.equal(accountsRoot({}, 'darwin', '/Users/u'), '/Users/u/Library/Application Support/Jarvis/accounts');
  assert.match(accountsRoot({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u'), /Jarvis[\\/]accounts$/);
  assert.equal(accountsRoot({ JARVIS_ACCOUNTS_DIR: '/tmp/x' }, 'linux', '/home/u'), '/tmp/x');
});

test('quota records live with the accounts without refreshing every chat, and leave with a removed account', t => {
  const { registry, root, claude, cleanup } = fixture(); t.after(cleanup);
  const work = registry.add('claude', 'Work');
  let changes = 0; registry.onDidChange(() => changes++);
  const book = new LimitBook(registry.limitStore());
  book.refused({ agent: 'claude', account: work.id }, Date.now() + 60_000, Date.now());
  assert.equal(changes, 0, 'a quota record does not re-check every provider');
  const other = new AccountRegistry(root, { CLAUDE_CONFIG_DIR: claude });
  assert.ok(new LimitBook(other.limitStore()).outUntil({ agent: 'claude', account: work.id }, Date.now()), 'the other host reads it');
  registry.remove('claude', work.id);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'accounts.json'), 'utf8')).limits, {});
});
