/**
 * Where an Autopilot item's work actually happened. Agents often work in a Git worktree (one per stacked branch) rather
 * than in the main checkout, so Autopilot records every worktree's HEAD, branch and uncommitted paths when an item starts
 * and compares them when it ends. Reviews and commits then use the worktree that changed, and never sweep up changes that
 * were already there before the item started.
 */
export type Git = (args: string[], cwd: string) => Promise<string>;
/** overflow: more uncommitted paths than Autopilot tracks, so earlier changes cannot be told apart from the item's. */
/** gone: dirty paths no longer on disk (deleted, or the old side of a rename), which a commit records as removals. */
export interface WorktreeState { path: string; head: string; branch?: string; dirty: string[]; gone?: string[]; overflow?: boolean }
/** from: the HEAD at the snapshot ('' for a worktree created during the item). before: paths already uncommitted then. */
export interface WorktreeChange { path: string; branch?: string; from: string; to: string; created: boolean; moved: boolean; added: string[]; before: string[]; removed?: string[]; overflow?: boolean }

const MAX_WORKTREES = 30; export const MAX_PATHS = 5000;
/** Exclusions passed on a diff command line: enough for a review, short enough for the Windows command-line limit. */
const MAX_EXCLUDES = 400;
/** Every uncommitted path, verbatim (no C-quoting) and one per file (untracked folders are listed file by file). */
export const STATUS = ['status', '--porcelain=v1', '-z', '--untracked-files=all'];

/** Git lists Windows worktrees as C:/x while the approved path is C:\x: compare them as the same place. */
/** Whether a path is the root itself or lies inside it (compared like samePath, so Windows slashes and case agree). */
export function within(root: string, path: string): boolean {
  const normal = (value: string) => { const slashed = value.replace(/\\/g, '/').replace(/(.)\/+$/, '$1'); return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed; };
  const base = normal(root); const target = normal(path);
  return target === base || target.startsWith(base.endsWith('/') ? base : `${base}/`);
}
export function samePath(a: string, b: string): boolean {
  const normal = (path: string) => path.replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
  return /^[A-Za-z]:/.test(a) || /^[A-Za-z]:/.test(b) ? normal(a).toLowerCase() === normal(b).toLowerCase() : normal(a) === normal(b);
}

/** `git worktree list --porcelain`: one block per worktree; prunable and bare ones are left out. */
export function parseWorktrees(porcelain: string): { path: string; head: string; branch?: string }[] {
  const found: { path: string; head: string; branch?: string }[] = [];
  for (const block of porcelain.split(/\n\s*\n/)) {
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    const path = lines.find(line => line.startsWith('worktree '))?.slice(9);
    if (!path || lines.some(line => line === 'bare' || line.startsWith('prunable'))) continue;
    const head = lines.find(line => line.startsWith('HEAD '))?.slice(5) ?? '';
    const branch = lines.find(line => line.startsWith('branch '))?.slice(7).replace(/^refs\/heads\//, '');
    found.push({ path, head, ...(branch ? { branch } : {}) });
  }
  return found;
}
/** Undoes Git's C-quoting: "caf\303\251.md" is café.md. */
function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const bytes: number[] = []; const body = path.slice(1, -1); const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (let index = 0; index < body.length; index++) {
    const char = body[index]!;
    if (char !== '\\') { bytes.push(...Buffer.from(char, 'utf8')); continue; }
    const octal = /^[0-7]{3}/.exec(body.slice(index + 1));
    if (octal) { bytes.push(parseInt(octal[0], 8)); index += 3; continue; }
    const next = body[++index] ?? ''; bytes.push(escapes[next] ?? next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}
/**
 * Paths from `git status`: the NUL-separated form of STATUS (paths verbatim), or the line form with C-quoted paths.
 * A rename or copy lists both paths, so a commit of the new path also records the old one's removal.
 */
export function statusPaths(porcelain: string): string[] { return statusEntries(porcelain).map(entry => entry.path); }
/** statusPaths with whether each path is gone from disk: deleted (D in either column) or the source of a rename. */
export function statusEntries(porcelain: string): { path: string; gone: boolean }[] {
  const entries: { path: string; gone: boolean }[] = [];
  const add = (code: string, path: string, source?: string) => {
    entries.push({ path, gone: code.includes('D') });
    if (source) entries.push({ path: source, gone: code.includes('R') });
  };
  if (porcelain.includes('\0')) {
    const fields = porcelain.split('\0');
    for (let index = 0; index < fields.length; index++) {
      const field = fields[index]!; if (field.length < 4) continue;
      const code = field.slice(0, 2);
      add(code, field.slice(3), /[RC]/.test(code) && fields[index + 1] ? fields[++index]! : undefined);
    }
    return entries;
  }
  for (const line of porcelain.split('\n')) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2); const rest = line.slice(3); const arrow = /^(".*?(?<!\\)"|.*?) -> (.*)$/.exec(rest);
    if (arrow) add(code, unquote(arrow[2]!.trim()), unquote(arrow[1]!.trim()));
    else add(code, unquote(rest.trim()));
  }
  return entries.filter(entry => entry.path);
}
/** Every worktree of the repository, the main checkout first. A worktree Git cannot read is left out; the main checkout never is. */
export async function snapshot(git: Git, root: string): Promise<WorktreeState[]> {
  let listed: { path: string; head: string; branch?: string }[] = [];
  try { listed = parseWorktrees(await git(['worktree', 'list', '--porcelain'], root)); } catch { /* main checkout only */ }
  const own = listed.find(item => samePath(item.path, root));
  const entries = [own ? { ...own, path: root } : { path: root, head: '' }, ...listed.filter(item => !samePath(item.path, root)).slice(0, MAX_WORKTREES - 1)];
  const states: WorktreeState[] = [];
  for (const entry of entries) {
    try {
      const head = (await git(['rev-parse', 'HEAD'], entry.path)).trim() || entry.head;
      // Without a worktree listing, ask the main checkout for its branch ("HEAD" means detached).
      const named = listed.length ? entry.branch : (await git(['rev-parse', '--abbrev-ref', 'HEAD'], entry.path).catch(() => '')).trim();
      const all = statusEntries(await git(STATUS, entry.path)); const kept = all.slice(0, MAX_PATHS); const gone = kept.filter(item => item.gone).map(item => item.path);
      states.push({ path: entry.path, head, ...(named && named !== 'HEAD' ? { branch: named } : {}), dirty: kept.map(item => item.path),
        ...(gone.length ? { gone } : {}), ...(all.length > MAX_PATHS ? { overflow: true } : {}) });
    } catch { if (entry.path === root) states.push({ path: root, head: entry.head, dirty: [] }); }
  }
  return states;
}
/** Worktrees whose HEAD moved, that gained uncommitted paths, or that were created since the snapshot. */
export function changes(before: WorktreeState[], after: WorktreeState[]): WorktreeChange[] {
  const result: WorktreeChange[] = [];
  for (const now of after) {
    const old = before.find(item => samePath(item.path, now.path));
    const previous = new Set(old?.dirty ?? []);
    const added = now.dirty.filter(path => !previous.has(path));
    const moved = !!old?.head && !!now.head && old.head !== now.head;
    if (old && !moved && !added.length) continue;
    const gone = new Set(now.gone ?? []); const removed = added.filter(path => gone.has(path));
    result.push({ path: now.path, ...(now.branch ? { branch: now.branch } : {}), from: old?.head ?? '', to: now.head, created: !old, moved, added, before: [...previous],
      ...(removed.length ? { removed } : {}), ...(old?.overflow || now.overflow ? { overflow: true } : {}) });
  }
  return result;
}
/**
 * The commit to diff a change against: its snapshot HEAD, or for a worktree created during the item the closest snapshot
 * HEAD it descends from (the branch it was cut from). Undefined when nothing fits.
 */
export async function baseFor(git: Git, change: WorktreeChange, before: WorktreeState[]): Promise<string | undefined> {
  if (change.from) return change.from;
  let best: { head: string; distance: number } | undefined;
  for (const head of [...new Set(before.map(item => item.head).filter(Boolean))]) {
    try {
      await git(['merge-base', '--is-ancestor', head, change.to], change.path);
      const distance = Number((await git(['rev-list', '--count', `${head}..${change.to}`], change.path)).trim());
      if (Number.isFinite(distance) && (!best || distance < best.distance)) best = { head, distance };
    } catch { /* not an ancestor */ }
  }
  return best?.head;
}
/** Pathspecs that keep paths changed before the item out of a review diff (the first MAX_EXCLUDES of them). */
export function excluding(paths: string[]): string[] {
  return paths.length ? ['--', '.', ...paths.slice(0, MAX_EXCLUDES).map(path => `:(exclude,literal)${path}`)] : [];
}
/** The item's own paths, NUL-separated literal pathspecs for --pathspec-from-file: no command-line length limit. */
export function pathspecFile(paths: string[]): string {
  return [...new Set(paths)].map(path => `:(literal)${path}`).join('\0');
}
