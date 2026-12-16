import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionFailure } from '@jarvis/audio/errors';
import { readGit } from './git-context.js';

/** binary covers archives, executables, databases: anything a text editor cannot show. */
export type LocalKind = 'text' | 'image' | 'directory' | 'binary';
/**
 * launches: the OS would run it rather than show it if asked to open it (executable bit, .desktop, .exe, ...).
 * Hosts that open files with the system's default app must reveal these instead, so a click never runs a program.
 */
export interface LocalTarget { path: string; kind: LocalKind; launches: boolean; line?: number }

const IMAGES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico']);
/** Launched rather than shown by Windows Explorer or Linux desktops, whatever their permission bits. */
const LAUNCHED = new Set(['.desktop', '.exe', '.msi', '.bat', '.cmd', '.com', '.ps1', '.vbs', '.lnk', '.scr', '.appimage', '.jar', '.app', '.url']);

/**
 * The ways a linked path can be read, in the order they are tried. Each keeps an optional line: #L12, #L12C3-L14,
 * :12, :12:3 or :12-20. A name that really contains such a suffix, or a #, is tried as written first; a #section
 * anchor ([guide](docs/a.md#setup)) is dropped after that.
 */
export function pathForms(raw: string, home = homedir()): { path: string; line?: number }[] {
  let value = raw.trim();
  let line: number | undefined;
  const fragment = /#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i.exec(value);
  if (fragment) { line = Number(fragment[1]); value = value.slice(0, fragment.index); }
  if (/^file:\/\//i.test(value)) {
    try { value = fileURLToPath(value); } catch { throw new ActionFailure(`Jarvis cannot open ${raw}.`); }
  }
  if (value === '~' || value.startsWith('~/')) value = home + value.slice(1);
  const decoded = (() => { try { return decodeURIComponent(value); } catch { return value; } })();
  const forms: { path: string; line?: number }[] = [];
  const add = (path: string, at?: number) => { if (path && !forms.some(form => form.path === path && form.line === at)) forms.push({ path, ...(at ? { line: at } : {}) }); };
  for (const text of new Set([value, decoded])) {
    add(text, line);
    // src/a.ts:12, src/a.ts:12:3 or src/a.ts:12-20, unless a file is really named that way (tried first).
    const suffix = /:(\d+)(?::\d+)?(?:-\d+(?::\d+)?)?$/.exec(text);
    if (suffix) add(text.slice(0, suffix.index), Number(suffix[1]));
    const anchor = /#[^/\\#]*$/.exec(text);
    if (anchor && anchor.index > 0 && !fragment) add(text.slice(0, anchor.index), line);
  }
  return forms;
}

/**
 * Opens what an agent linked to. Relative paths are tried against the chat's folder first, then against roots: the
 * other folders the agent was working in (see linkRoots), so a path relative to a worktree or subfolder still opens.
 */
export async function localTarget(raw: string, cwd: string, home = homedir(), platform = process.platform, roots: readonly string[] = []): Promise<LocalTarget> {
  const forms = pathForms(raw, home);
  for (const base of [cwd, ...roots.filter(root => root !== cwd)]) {
    for (const candidate of forms) {
      if (isAbsolute(candidate.path) && base !== cwd) continue;
      const path = isAbsolute(candidate.path) ? candidate.path : resolve(base, candidate.path);
      const info = await stat(path).catch(() => undefined);
      if (!info) continue;
      const at = candidate.line && candidate.line > 0 ? { line: candidate.line } : {};
      if (info.isDirectory()) return { path, kind: 'directory', launches: false };
      const extension = extname(path).toLowerCase();
      const launches = LAUNCHED.has(extension) || (platform !== 'win32' && (info.mode & 0o111) !== 0);
      if (IMAGES.has(extension)) return { path, kind: 'image', launches };
      return { path, kind: await looksLikeText(path) ? 'text' : 'binary', launches, ...at };
    }
  }
  throw new ActionFailure(`Could not find ${raw.trim()}. It may have been moved, or the path is relative to another folder.`);
}

/** Text of a transcript entry that may name the folders an agent worked in: commands, file paths, replies. */
interface TranscriptEntry { kind: string; text?: string; detail?: string; output?: string; ask?: object }
export function transcriptTexts(entries: readonly TranscriptEntry[], limit = 400): string[] {
  const texts: string[] = [];
  for (const entry of entries.slice(-limit).reverse()) {
    const ask = entry.ask as { title?: unknown; detail?: unknown } | undefined;
    for (const value of [entry.detail, entry.text, entry.output?.slice(0, 4000), ask?.title, ask?.detail]) if (typeof value === 'string' && value) texts.push(value);
  }
  return texts;
}

const ABSOLUTE = /(?:^|[\s"'`(=,:])((?:~\/|\/)[^\s"'`()<>|;&,]+|[a-z]:\\[^\s"'`()<>|;&,]+)/gi;
const CHANGE_DIR = /(?:^|[\s;&|(])(?:cd|pushd)\s+(?:--\s+)?("[^"]+"|'[^']+'|[^\s;&|)]+)|\bgit\s+-C\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g;
const unquote = (value: string) => value.replace(/^(["'])(.*)\1$/, '$2');
const trimmed = (path: string) => path.replace(/[.,:;!?]+$/, '');

/**
 * Where else a relative link may point, most likely first. Agents often work outside the chat's folder: in a git
 * worktree, a subfolder they cd'd into, or another folder of the workspace. Their paths are then relative to that
 * place. The transcript says where (texts, newest first), so these roots come, in order, from:
 * 1. an absolute path in the transcript that ends with the link's path (the file the agent actually touched);
 * 2. folders the agent changed into (cd, pushd, git -C);
 * 3. the repository (or worktree) holding any absolute path the transcript names;
 * 4. the other workspace folders;
 * 5. the other worktrees of the chat folder's repository, the one with the most recently changed copy first.
 * Only roots that exist are returned; localTarget still checks that the file is there.
 */
export async function linkRoots(raw: string, texts: readonly string[], cwd: string,
  options: { folders?: readonly string[]; home?: string; worktrees?: (cwd: string) => Promise<string[]> } = {}): Promise<string[]> {
  const home = options.home ?? homedir();
  let relativeForms: string[];
  try { relativeForms = [...new Set(pathForms(raw, home).filter(form => !isAbsolute(form.path)).map(form => normalize(form.path).replace(/^(?:\.[\\/])+/, '')))]; }
  catch { return []; }
  relativeForms = relativeForms.filter(form => form && !form.startsWith('..'));
  if (!relativeForms.length) return [];
  const expand = (path: string) => path === '~' || path.startsWith('~/') ? home + path.slice(1) : path;
  const absolute: string[] = []; const changed: string[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(ABSOLUTE)) absolute.push(normalize(expand(trimmed(match[1]!))));
    for (const match of text.matchAll(CHANGE_DIR)) changed.push(resolve(cwd, expand(unquote(match[1] ?? match[2]!))));
  }
  const roots: string[] = [];
  const add = (root: string) => { if (root && root !== cwd && !roots.includes(root)) roots.push(root); };
  for (const path of absolute) for (const form of relativeForms) if (path.endsWith(`${sep}${form}`)) add(path.slice(0, -form.length - 1));
  for (const path of changed) add(path);
  const repositories = new Map<string, string | undefined>();
  const repository = async (path: string): Promise<string | undefined> => {
    for (let dir = path, depth = 0; depth < 40; depth++) {
      if (repositories.has(dir)) return repositories.get(dir);
      if (await stat(join(dir, '.git')).then(() => true, () => false)) { repositories.set(dir, dir); return dir; }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return undefined;
  };
  for (const path of [...changed, ...absolute].slice(0, 300)) { const root = await repository(path); if (root) add(root); }
  for (const folder of options.folders ?? []) add(folder);
  const worktrees = await (options.worktrees ?? gitWorktrees)(cwd).catch(() => []);
  const fresh = await Promise.all(worktrees.map(async root => ({ root, time: Math.max(0, ...await Promise.all(relativeForms.map(form => stat(join(root, form)).then(info => info.mtimeMs, () => 0)))) })));
  for (const { root } of fresh.sort((a, b) => b.time - a.time)) add(root);
  const existing = await Promise.all(roots.map(root => stat(root).then(info => info.isDirectory(), () => false)));
  return roots.filter((_, index) => existing[index]);
}

/** Every worktree of the repository holding cwd. */
async function gitWorktrees(cwd: string): Promise<string[]> {
  if (!cwd) return [];
  const output = await readGit(cwd, ['worktree', 'list', '--porcelain']);
  return output.split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length));
}

/** Binary files (archives, executables, databases) contain NUL bytes near the start; text files do not. */
async function looksLikeText(path: string): Promise<boolean> {
  const file = await open(path, 'r').catch(() => undefined);
  if (!file) return false;
  try {
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return !buffer.subarray(0, bytesRead).includes(0);
  } finally { await file.close(); }
}
