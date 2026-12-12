import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, constants, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ActionFailure } from '@jarvis/audio/errors';
import { AGENT_IDS, type AgentId } from './types.js';
import { LimitBook, type LimitRecord, type LimitStore } from './failover.js';
import type { Disposable } from '../platform.js';

/**
 * Several logins per provider, without Jarvis ever reading or storing a credential. Each extra account is a private home
 * folder for the provider's CLI, selected with the CLI's own documented variable; the CLI signs in, keeps and refreshes
 * its credentials there exactly as it does in its default home. The "main" account is the CLI's default home, untouched.
 * The registry file holds only labels, the active choice and what Jarvis last saw of each sign-in. It is shared by the
 * desktop app and the VS Code extension of the same user.
 */
export interface AccountHome {
  /** The CLI's variable that moves its whole home, credentials included. */
  variable: string;
  /** The default home, which the main account uses. */
  main(env: NodeJS.ProcessEnv): string;
  /** Linked from the main home, so every account has the same settings, instructions and skills. Never credentials. */
  shared: string[];
  /** The saved-conversation folder, linked too: a conversation then continues under any account of this provider. */
  sessions?: string;
}
/**
 * Providers whose CLI supports separate homes. Antigravity keeps its sign-in in the system keyring under one fixed name,
 * and Gemini CLI does not read its home variable consistently, so both keep their one CLI login.
 */
export const ACCOUNT_HOMES: Partial<Record<AgentId, AccountHome>> = {
  claude: { variable: 'CLAUDE_CONFIG_DIR', main: env => env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    shared: ['settings.json', 'CLAUDE.md', 'agents', 'commands', 'skills', 'plugins', 'hooks', 'output-styles'], sessions: 'projects' },
  // Codex keeps thread state in SQLite next to its sessions. Linking a live database between homes is unsafe, so a Codex
  // conversation moves to another account with a handoff summary instead.
  codex: { variable: 'CODEX_HOME', main: env => env.CODEX_HOME || join(homedir(), '.codex'),
    shared: ['config.toml', 'AGENTS.md', 'rules', 'skills', 'prompts', 'agents', 'hooks.json'] },
};
export const MAIN_ACCOUNT = 'main';
export const ACCOUNT_ID = /^(?:main|[a-f0-9]{8})$/;
const MAX_ACCOUNTS = 8;

export interface StoredAccount { id: string; agent: AgentId; label: string }
export interface AccountView { id: string; label: string; main: boolean; active: boolean; signedIn: boolean }
interface AccountData {
  version: 1; accounts: StoredAccount[]; active: Partial<Record<AgentId, string>>;
  /** "agent:id" of accounts known to be signed out: new accounts until their first sign-in, and after a sign-out. */
  signedOut: string[];
  /** "agent:id" of logins known to be out of quota, kept by the shared LimitBook. */
  limits: Record<string, LimitRecord>;
}
const empty = (): AccountData => ({ version: 1, accounts: [], active: {}, signedOut: [], limits: {} });
const status = (agent: AgentId, id: string) => `${agent}:${id}`;

/** A per-user folder outside both hosts' profiles, so the desktop app and the extension see the same accounts. */
export function accountsRoot(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  if (env.JARVIS_ACCOUNTS_DIR) return resolve(env.JARVIS_ACCOUNTS_DIR);
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Jarvis', 'accounts');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Jarvis', 'accounts');
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'jarvis', 'accounts');
}

export class AccountRegistry {
  private cache: { ino: number; mtimeMs: number; size: number; data: AccountData } | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly prepared = new Set<string>();
  constructor(readonly root: string, private readonly processEnv: NodeJS.ProcessEnv = process.env) {}

  private get file() { return join(this.root, 'accounts.json'); }
  /** Re-read when the file changed, so a switch made in the other host applies to the next turn here. Every write is a rename, so a new inode. */
  private read(): AccountData {
    let stat;
    try { stat = statSync(this.file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty(); throw error; }
    if (this.cache && this.cache.ino === stat.ino && this.cache.mtimeMs === stat.mtimeMs && this.cache.size === stat.size) return this.cache.data;
    let data: AccountData;
    try { data = sanitize(JSON.parse(readFileSync(this.file, 'utf8'))); }
    catch {
      // Keep the damaged file for inspection and carry on with the main logins only.
      const backup = `${this.file}.corrupt-${Date.now()}-${randomUUID()}.bak`;
      try { copyFileSync(this.file, backup, constants.COPYFILE_EXCL); chmodSync(backup, 0o600); } catch { /* Best effort. */ }
      data = empty();
    }
    this.cache = { ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size, data };
    return data;
  }
  /** notify: account changes refresh every chat; quota records do not, they are read when needed. */
  private write(change: (data: AccountData) => void, notify = true) {
    const data = structuredClone(this.read());
    change(data);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(temporary, this.file);
    this.cache = undefined;
    if (notify) for (const listener of [...this.listeners]) { try { listener(); } catch (error) { console.error('Jarvis: an account listener failed.', error); } }
  }

  supports(agent: AgentId): boolean { return !!ACCOUNT_HOMES[agent]; }
  list(agent: AgentId): AccountView[] {
    const data = this.read();
    const active = this.activeId(agent, data);
    const view = (id: string, label: string, main: boolean): AccountView => ({ id, label, main, active: id === active, signedIn: !data.signedOut.includes(status(agent, id)) });
    return [view(MAIN_ACCOUNT, 'Main login', true), ...data.accounts.filter(account => account.agent === agent).map(account => view(account.id, account.label, false))];
  }
  active(agent: AgentId): AccountView { return this.list(agent).find(account => account.active)!; }
  private activeId(agent: AgentId, data: AccountData): string {
    const id = data.active[agent];
    return id && data.accounts.some(account => account.agent === agent && account.id === id) ? id : MAIN_ACCOUNT;
  }
  /** Accounts automatic switching may use: signed in, the active one first. */
  usable(agent: AgentId): string[] {
    const accounts = this.list(agent).filter(account => account.signedIn);
    return [...accounts.filter(account => account.active), ...accounts.filter(account => !account.active)].map(account => account.id);
  }
  /** The private home of an added account. undefined for the main account, which is the CLI's default home. */
  home(agent: AgentId, id: string): string | undefined {
    if (id === MAIN_ACCOUNT || !this.supports(agent)) return undefined;
    if (!ACCOUNT_ID.test(id)) throw new ActionFailure('Unknown account.');
    return join(this.root, agent, id);
  }
  /** What to add to the CLI's environment for this account: nothing for the main login, its home variable otherwise. */
  env(agent: AgentId, id = this.active(agent).id): Record<string, string> {
    const spec = ACCOUNT_HOMES[agent]; const home = this.home(agent, id);
    if (!spec || !home) return {};
    if (!this.prepared.has(home)) { this.prepare(agent, home); this.prepared.add(home); }
    return { [spec.variable]: home };
  }
  /** Same sessions folder for this account and the main login, so the conversation id stays valid after a switch. */
  sharesSessions(agent: AgentId): boolean { return !!ACCOUNT_HOMES[agent]?.sessions; }

  add(agent: AgentId, label: string): AccountView {
    if (!this.supports(agent)) throw new ActionFailure('This agent keeps one login. Sign in or out with its own CLI.');
    const name = label.replace(/\s+/g, ' ').trim();
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) throw new ActionFailure('Name the account with 1 to 40 characters, for example "Work".');
    const existing = this.list(agent);
    if (existing.some(account => account.label.toLowerCase() === name.toLowerCase())) throw new ActionFailure(`An account named "${name}" already exists.`);
    if (existing.length >= MAX_ACCOUNTS) throw new ActionFailure(`Keep up to ${MAX_ACCOUNTS} accounts per agent. Remove one first.`);
    const id = randomBytes(4).toString('hex');
    this.prepare(agent, this.home(agent, id)!);
    this.write(data => { data.accounts.push({ id, agent, label: name }); data.signedOut.push(status(agent, id)); });
    return this.list(agent).find(account => account.id === id)!;
  }
  use(agent: AgentId, id: string) {
    if (!this.list(agent).some(account => account.id === id)) throw new ActionFailure('That account no longer exists.');
    if (this.active(agent).id === id) return;
    const home = this.home(agent, id);
    if (home) this.prepare(agent, home);
    this.write(data => { if (id === MAIN_ACCOUNT) delete data.active[agent]; else data.active[agent] = id; });
  }
  /** Deletes the account's home, and with it the sign-in its CLI kept there. Shared settings are links and stay intact. */
  remove(agent: AgentId, id: string) {
    if (id === MAIN_ACCOUNT) throw new ActionFailure('The main login belongs to the CLI. Sign out instead.');
    if (!this.list(agent).some(account => account.id === id)) return;
    if (this.active(agent).id === id) throw new ActionFailure('Switch to another account before removing this one.');
    const home = this.home(agent, id)!;
    // rm removes links themselves and never follows them into the main home.
    rmSync(home, { recursive: true, force: true });
    this.prepared.delete(home);
    this.write(data => {
      data.accounts = data.accounts.filter(account => !(account.agent === agent && account.id === id));
      data.signedOut = data.signedOut.filter(item => item !== status(agent, id));
      delete data.limits[status(agent, id)];
    });
  }
  /** Quota records live beside the accounts, so both hosts and the next start agree on which logins are out. */
  limitStore(): LimitStore {
    return { load: () => this.read().limits, save: records => this.write(data => { data.limits = records; }, false) };
  }
  /** What Jarvis last saw of this account's sign-in. Signed-out accounts are skipped by automatic switching. */
  signedIn(agent: AgentId, id: string, value: boolean) {
    const account = this.list(agent).find(account => account.id === id);
    if (!account || account.signedIn === value) return;
    this.write(data => { data.signedOut = value ? data.signedOut.filter(item => item !== status(agent, id)) : [...data.signedOut, status(agent, id)]; });
  }
  onDidChange(listener: () => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private prepare(agent: AgentId, home: string) {
    const spec = ACCOUNT_HOMES[agent]!;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const main = spec.main(this.processEnv);
    if (resolve(main) === resolve(home)) return;
    if (spec.sessions) mkdirSync(join(main, spec.sessions), { recursive: true });
    for (const name of [...spec.shared, ...(spec.sessions ? [spec.sessions] : [])]) {
      const link = join(home, name); const target = join(main, name);
      try { lstatSync(link); continue; } catch { /* Not linked yet. */ }
      let directory: boolean;
      try { directory = statSync(target).isDirectory(); } catch { continue; }
      // Junctions need no special rights on Windows. Where a file link is refused, this account keeps its own copy of that setting.
      try { symlinkSync(target, link, directory ? 'junction' : 'file'); } catch { /* See above. */ }
    }
  }
}

function sanitize(raw: unknown): AccountData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid accounts file');
  const value = raw as Partial<AccountData>;
  const known = (agent: unknown): agent is AgentId => (AGENT_IDS as readonly unknown[]).includes(agent) && !!ACCOUNT_HOMES[agent as AgentId];
  const accounts = (Array.isArray(value.accounts) ? value.accounts : []).filter((account): account is StoredAccount => !!account && typeof account === 'object'
    && typeof account.id === 'string' && ACCOUNT_ID.test(account.id) && account.id !== MAIN_ACCOUNT && known(account.agent) && typeof account.label === 'string')
    .map(account => ({ id: account.id, agent: account.agent, label: account.label.slice(0, 40) }));
  const active: AccountData['active'] = {};
  for (const [agent, id] of Object.entries(value.active && typeof value.active === 'object' ? value.active : {})) if (known(agent) && typeof id === 'string' && ACCOUNT_ID.test(id)) active[agent] = id;
  const signedOut = (Array.isArray(value.signedOut) ? value.signedOut : []).filter((item): item is string => typeof item === 'string' && /^[a-z]+:(?:main|[a-f0-9]{8})$/.test(item));
  const limits: Record<string, LimitRecord> = {};
  for (const [id, record] of Object.entries(value.limits && typeof value.limits === 'object' ? value.limits : {})) {
    const { until, strikes } = (record ?? {}) as Partial<LimitRecord>;
    if (/^[a-z]+:(?:main|[a-f0-9]{8})$/.test(id) && Number.isFinite(until) && Number.isSafeInteger(strikes) && strikes! >= 0) limits[id] = { until: until!, strikes: strikes! };
  }
  return { version: 1, accounts, active, signedOut, limits };
}

let shared: AccountRegistry | undefined;
/** One registry per process: every chat in this host sees the same active account. */
export function sharedAccounts(): AccountRegistry { return shared ??= new AccountRegistry(accountsRoot()); }
let limits: LimitBook | undefined;
/** One quota book per process, stored with the accounts: a login that ran out is out for every chat, in both hosts. */
export function sharedLimits(): LimitBook { return limits ??= new LimitBook(sharedAccounts().limitStore()); }
