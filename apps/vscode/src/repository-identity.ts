import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

// Repository identity shared by the VS Code and desktop hosts. A repository is
// identified by its Git root commit and its normalized remote URL, with the
// folder path as the fallback when it has neither. This module stays free of
// host APIs so both hosts (and the desktop through a relative import) can use it.

/** Schemes Git accepts for a network remote, with the port each one uses by default. */
const NETWORK_DEFAULT_PORTS: Record<string, string> = {
  ssh: '22',
  'git+ssh': '22',
  'ssh+git': '22',
  git: '9418',
  http: '80',
  https: '443',
};

// A host name, or a bracketed IPv6 literal. Never whitespace, credentials or path characters.
const HOST = /^(?:\[[0-9a-f:.]+\]|[^\s@/\\:[\]?#]+)$/i;
const PORT = /^\d{1,5}$/;
// scp-like remote: [user[:password]@]host:path, the form Git uses when a colon comes before any slash.
const SCP = /^(?:[^@/]*@)?(\[[0-9a-f:.]+\]|[^\s@/\\:[\]?#]+):(.*)$/i;
const URL_FORM = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i;
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Reduce a Git remote URL to a stable, credential-free key, so that equivalent
 * spellings of one remote compare equal:
 *
 * - network remotes become `host[:port]/path` (scp form, ssh, git, http and https);
 * - local remotes (an absolute path or a file:// URL) become `file:` plus the absolute path.
 *
 * The host is lowercased, the default port of the scheme is dropped, and the path keeps
 * its case but loses trailing slashes and repeated slashes. Only a network path also loses a
 * trailing `.git`, because hosting services serve `repo` and `repo.git` as one repository. A
 * local path keeps it, because a filesystem can hold `project` and `project.git` as separate
 * repositories: splitting one remote into two keys is safe, merging two repositories is not.
 * User names, passwords, tokens, query strings and fragments never reach the result. Returns
 * undefined for an empty value or one that is not a recognizable remote.
 */
export function normalizeRemoteUrl(url: string): string | undefined {
  const value = typeof url === 'string' ? url.trim() : '';
  if (!value || CONTROL.test(value)) return undefined;

  // transport::address names a Git remote helper; the address alone identifies the repository.
  const helper = /^[a-z][a-z0-9+.-]*::(.*)$/i.exec(value);
  if (helper) return normalizeRemoteUrl(helper[1] ?? '');

  const urlForm = URL_FORM.exec(value);
  if (urlForm) {
    const [, rawScheme = '', rest = ''] = urlForm;
    const scheme = rawScheme.toLowerCase();
    if (scheme === 'file') return normalizeFileUrl(rest);
    const defaultPort = NETWORK_DEFAULT_PORTS[scheme];
    return defaultPort === undefined ? undefined : normalizeNetworkUrl(rest, defaultPort);
  }

  // Our own output for a local remote reads back to itself.
  if (/^file:(?!\/\/)/i.test(value)) return normalizeLocalPath(value.slice('file:'.length));
  if (value.startsWith('\\\\')) return normalizeShare(value.slice(2).replace(/\\/g, '/'));
  if (value.startsWith('/') || WINDOWS_DRIVE.test(value)) return normalizeLocalPath(value);

  const scp = SCP.exec(value);
  if (!scp) return undefined;
  const [, host = '', path = ''] = scp;
  // A one-letter "host" is a Windows drive letter written without a separator, not a server.
  if (/^[a-z]$/i.test(host)) return undefined;
  return joinNetwork(host, undefined, path);
}

function normalizeNetworkUrl(rest: string, defaultPort: string): string | undefined {
  const pathStart = firstIndexOf(rest, '/?#');
  const authority = pathStart < 0 ? rest : rest.slice(0, pathStart);
  // Everything up to the last "@" of the authority is user, password or token: discard it.
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  const parsed = splitHostPort(hostPort);
  if (!parsed) return undefined;
  const port = parsed.port === undefined || parsed.port === defaultPort ? undefined : parsed.port;
  const path = pathStart < 0 ? '' : stripQueryAndFragment(rest.slice(pathStart));
  return joinNetwork(parsed.host, port, path);
}

function splitHostPort(hostPort: string): { host: string; port: string | undefined } | undefined {
  let host = hostPort;
  let port: string | undefined;
  const close = hostPort.lastIndexOf(']');
  const colon = hostPort.lastIndexOf(':');
  if (colon > close) {
    host = hostPort.slice(0, colon);
    port = hostPort.slice(colon + 1);
    if (port === '') port = undefined;
    else if (!PORT.test(port)) return undefined;
    else {
      const number = Number(port);
      if (number < 1 || number > 65535) return undefined;
      port = String(number);
    }
  }
  return HOST.test(host) ? { host, port } : undefined;
}

function joinNetwork(host: string, port: string | undefined, rawPath: string): string | undefined {
  const path = normalizePath(rawPath.replace(/\\/g, '/'), { stripGitSuffix: true });
  if (!path) return undefined;
  return `${host.toLowerCase()}${port ? `:${port}` : ''}/${path}`;
}

function normalizeFileUrl(rest: string): string | undefined {
  const pathStart = rest.indexOf('/');
  const authority = (pathStart < 0 ? rest : rest.slice(0, pathStart)).toLowerCase();
  const encoded = stripQueryAndFragment(pathStart < 0 ? '/' : rest.slice(pathStart));
  let path: string;
  try {
    path = decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
  if (CONTROL.test(path)) return undefined;
  if (authority && authority !== 'localhost') {
    // file://server/share is a Windows network share.
    return normalizeShare(`${authority}${path}`);
  }
  // file:///C:/repo carries a Windows drive after the leading slash.
  return normalizeLocalPath(/^\/[a-z]:\//i.test(path) ? path.slice(1) : path);
}

function normalizeLocalPath(raw: string): string | undefined {
  const path = raw.replace(/\\/g, '/');
  const drive = /^([a-z]):\//i.exec(path);
  if (drive) {
    // Drive letters are case-insensitive and hosts disagree on their case: use upper case.
    const rest = normalizePath(path.slice(2));
    return `file:${(drive[1] ?? '').toUpperCase()}:/${rest}`;
  }
  if (!path.startsWith('/')) return undefined;
  return `file:/${normalizePath(path)}`;
}

/** A Windows network share, given as `server/share/path` with forward slashes. */
function normalizeShare(raw: string): string | undefined {
  const slash = raw.indexOf('/');
  const server = slash < 0 ? raw : raw.slice(0, slash);
  if (!HOST.test(server)) return undefined;
  const rest = normalizePath(slash < 0 ? '' : raw.slice(slash));
  return rest ? `file://${server.toLowerCase()}/${rest}` : undefined;
}

/**
 * Resolve "." and "..", collapse repeated slashes and drop trailing slashes. With
 * `stripGitSuffix` (network paths only) a trailing ".git" is dropped as well; local paths
 * keep it, since `project` and `project.git` can be separate repositories on a filesystem.
 * The result has no leading or trailing slash and keeps its case.
 */
function normalizePath(path: string, { stripGitSuffix = false }: { stripGitSuffix?: boolean } = {}): string {
  let result = posix.normalize(`/${path}`).replace(/\/+$/, '');
  if (stripGitSuffix && result.endsWith('.git')) result = result.slice(0, -'.git'.length).replace(/\/+$/, '');
  return result.replace(/^\/+/, '');
}

function stripQueryAndFragment(path: string): string {
  const end = firstIndexOf(path, '?#');
  return end < 0 ? path : path.slice(0, end);
}

function firstIndexOf(text: string, characters: string): number {
  for (let index = 0; index < text.length; index++) {
    if (characters.includes(text.charAt(index))) return index;
  }
  return -1;
}

/**
 * Who a folder is, recorded alongside where it is.
 *
 * - `kind: 'git'`: the folder is in a Git repository with at least one commit and a usable
 *   remote. The key combines the sorted root commits, the normalized remote and the folder's
 *   place inside the repository, so it survives a move of the repository folder.
 * - `kind: 'path'`: anything else (no Git, no commits, no usable remote, or Git failed or
 *   timed out). The key is a hash of the real path, so it changes when the folder moves.
 *
 * No field ever carries a credential: the remote is normalized by {@link normalizeRemoteUrl}.
 */
export interface RepositoryIdentity {
  kind: 'git' | 'path';
  /** Compare identities by this key only ({@link sameRepository}). */
  key: string;
  /** The real path of the folder, whatever the kind. */
  path: string;
  /** Sorted root commits reachable from HEAD (git kind only). */
  rootCommits?: string[];
  /** The chosen remote, normalized (git kind only). */
  remote?: string;
  /** The folder relative to the repository top level, with '/' separators; '' for the top level (git kind only). */
  subpath?: string;
}

const execGit = promisify(execFile);
const GIT_TIMEOUT_MS = 8_000;
// Variables that would point Git at another repository than the folder's own (Git sets some of them
// for hooks). Identity must come from the folder alone, so they never reach the child.
const REPOSITORY_LOCATION_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX'];

/**
 * Derive the identity of a folder from Git, read-only, falling back to its path.
 *
 * The remote is `origin` when it has a usable URL, otherwise the alphabetically first remote
 * with a usable URL. Two repositories with the same remote but different root commits (a
 * re-created history, an unrelated repository pushed to the same URL) get different keys.
 *
 * A linked worktree (`git worktree add`) shares root commits and remotes with its main
 * checkout, so both get the same key while both folders exist. Later store-migration work
 * must therefore not treat a live worktree as a moved folder: a matching key only means
 * "moved" when the recorded path no longer holds that repository.
 *
 * A shallow clone reports its shallow boundary as root commits, so deepening it changes its
 * key. That can only split one repository into two keys, never merge two repositories.
 *
 * A folder that does not exist (such as the old path of a moved folder) gets the path kind for
 * its resolved path. This function never throws.
 */
export async function repositoryIdentity(folder: string): Promise<RepositoryIdentity> {
  const path = await realpath(folder).catch(() => resolve(folder));
  const fallback: RepositoryIdentity = { kind: 'path', key: `path:${sha256(path)}`, path };
  try {
    const topLevel = (await readGit(path, ['rev-parse', '--show-toplevel'])).trim();
    if (!topLevel) return fallback;
    const inside = relative(await realpath(topLevel), path);
    if (isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`)) return fallback;
    const subpath = inside.split(sep).join('/');
    const [roots, remotes] = await Promise.all([
      readGit(path, ['rev-list', '--max-parents=0', 'HEAD']),
      readGit(path, ['config', '-z', '--get-regexp', '^remote\\..*\\.url$']),
    ]);
    const rootCommits = roots.split('\n').map(line => line.trim()).filter(Boolean).sort();
    const remote = chooseRemote(remotes);
    if (!rootCommits.length || !remote) return fallback;
    return { kind: 'git', key: `git:${sha256(JSON.stringify([rootCommits, remote, subpath]))}`, path, rootCommits, remote, subpath };
  } catch {
    // Not a repository, no commits (rev-list fails), no remote (config exits 1), or Git failed or timed out.
    return fallback;
  }
}

/** Whether two identities name the same repository (and the same folder inside it). */
export function sameRepository(a: RepositoryIdentity, b: RepositoryIdentity): boolean {
  return a.key === b.key;
}

/**
 * Pick the remote from `git config -z --get-regexp` output (`key\nvalue\0` per entry) and
 * normalize it. A remote with several URLs is represented by its first, the one Git fetches from.
 */
function chooseRemote(output: string): string | undefined {
  const urls = new Map<string, string>();
  for (const entry of output.split('\0')) {
    const newline = entry.indexOf('\n');
    if (newline < 0) continue;
    const key = entry.slice(0, newline);
    if (!key.startsWith('remote.') || !key.endsWith('.url')) continue;
    const name = key.slice('remote.'.length, -'.url'.length);
    if (urls.has(name)) continue;
    const normalized = normalizeRemoteUrl(entry.slice(newline + 1));
    if (normalized) urls.set(name, normalized);
  }
  const origin = urls.get('origin');
  if (origin) return origin;
  const [first] = [...urls.keys()].sort();
  return first === undefined ? undefined : urls.get(first);
}

async function readGit(cwd: string, args: string[]): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  for (const name of REPOSITORY_LOCATION_VARIABLES) delete env[name];
  const options = { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 1_000_000, env, windowsHide: true };
  // The folder is not necessarily a trusted workspace: its own config could name an fsmonitor command. Disable it.
  const hardened = ['-c', 'core.fsmonitor=false', ...args];
  // Developer machines may provide safe-git (a guarded wrapper); everyone else has Git.
  try { return (await execGit('safe-git', hardened, options)).stdout; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return (await execGit('git', hardened, options)).stdout; }
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
