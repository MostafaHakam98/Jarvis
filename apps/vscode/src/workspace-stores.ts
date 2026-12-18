import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { checkSync, lock } from 'proper-lockfile';
import { z } from 'zod';
import { repositoryIdentity, type RepositoryIdentity } from './repository-identity.js';
// Both modules import the key helpers above from here; the cycle is safe because each side only uses the
// other's exports when a function runs, never while the module loads.
import { HistorySnapshotSchema, MAX_HISTORY_BYTES } from './history.js';
import { MAX_RECOVERY_BYTES, WorkRecordSchema } from './recovery.js';

// Per-workspace stores (chat archives, work records and the VS Code Telegram connection) are keyed by a
// hash of the folder path, so a moved folder no longer finds them. This module owns those keys and an
// identity index that records which repository each path last held, so a later open at a new path can
// find the store of the same repository. It uses no host API: both hosts and plain tests can use it.

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Chat archives of a workspace: `<storage>/chats/<sha256(real path)>`. */
export function chatStoreDirectory(storage: string, realPath: string): string {
  return join(storage, 'chats', sha256(realPath));
}

/** Work records (queued and active requests) of a workspace: `<workStorage>/work/<sha256(real path)>`. */
export function workStoreDirectory(workStorage: string, realPath: string): string {
  return join(workStorage, 'work', sha256(realPath));
}

/** The VS Code Telegram connection state of a window, keyed by the folder as opened (not its real path). */
export function telegramStoreFile(storage: string, folderPath: string): string {
  return join(storage, `telegram-${sha256(folderPath).slice(0, 24)}.json`);
}

/** A chat pane id as ChatWorkspace accepts it from its saved layout. */
export const PANE_ID = /^[a-zA-Z0-9-]{1,40}$/;

export const IDENTITY_INDEX_FILE = 'workspace-identities.json';
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 2_000;

const pathText = z.string().min(1).max(4096);
const IdentityEntrySchema = z.object({
  /** The real path the repository was seen at; also the entry's key in the index. */
  path: pathText,
  /** The folder as it was opened, which keys the Telegram connection. */
  folderPath: pathText,
  key: z.string().regex(/^git:[0-9a-f]{64}$/),
  rootCommits: z.array(z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)).min(1).max(1_000),
  remote: z.string().min(1).max(4096),
  subpath: z.string().max(4096),
  seenAt: z.number().finite().nonnegative(),
  /** Set once this path's stores were moved to another path; such an entry is never offered again. */
  movedTo: pathText.optional(),
  /** When the stores were moved to `movedTo`. */
  movedAt: z.number().finite().nonnegative().optional(),
  /** The path for which the owner declined moving this entry's stores; that path is not asked again. */
  declinedFor: pathText.optional(),
  /**
   * A different repository was seen at this path while its stores held data, so they may now mix the data
   * of two repositories. The entry keeps the identity it had, and its stores are never offered or moved.
   */
  contested: z.literal(true).optional(),
});
export type WorkspaceIdentityEntry = z.infer<typeof IdentityEntrySchema>;
const IdentityIndexSchema = z.object({ version: z.literal(1), entries: z.record(z.string(), IdentityEntrySchema) })
  .refine(index => Object.entries(index.entries).every(([path, entry]) => path === entry.path), 'Every entry must be keyed by its own path.');
type IdentityIndex = z.infer<typeof IdentityIndexSchema>;

export interface IdentityIndexOptions {
  /** Reports a damaged or unreadable index. Defaults to console.warn. */
  problem?: (text: string) => void;
  /** Clock for `seenAt` and for the name of a damaged index's backup. Defaults to Date.now. */
  now?: () => number;
}

/**
 * Record the repository a folder holds, next to its path-keyed stores. Only a 'git' identity is
 * recorded: it creates the entry of its real path, or refreshes the entry of the same repository (only
 * `seenAt` changes, so its move markers, decline, contested mark and the folder as first opened, which
 * keys its Telegram connection, are kept). A 'path' identity (no Git, no remote, or Git failed or timed
 * out) changes nothing, so a slow Git never erases what an earlier open learned.
 *
 * A path's entry stays bound to the repository whose data its stores hold. When a different repository
 * appears at a path whose recorded entry has another key, the entry is rebound to the new repository only
 * if every store of that path is absent or empty (chats and work at the real path, and the Telegram
 * connection of both the recorded and the current folder as opened). Otherwise the entry keeps its
 * identity, `movedTo` and `declinedFor`, is marked `contested` (its stores may now mix two repositories,
 * so they are never offered or moved), the conflict is reported, and nothing is recorded for the new
 * repository. The same repository seen again at a contested path keeps the mark.
 * {@link prepareWorkspaceStores} does not record such a repository at all (it returns 'conflict' and the
 * host keeps the stores closed), so the mark is set only when a host opened those stores anyway.
 * Returns the entry now recorded for the path, or undefined when nothing was recorded.
 */
export async function recordIdentity(storage: string, identity: RepositoryIdentity, folderPath: string, options: IdentityIndexOptions & { workStorage?: string } = {}): Promise<WorkspaceIdentityEntry | undefined> {
  if (identity.kind !== 'git' || !identity.rootCommits || identity.remote === undefined || identity.subpath === undefined) return undefined;
  const now = options.now ?? Date.now;
  const workStorage = options.workStorage ?? storage;
  const { rootCommits, remote, subpath } = identity;
  return withIndex(storage, options, async index => {
    const previous = index.entries[identity.path];
    if (previous && previous.key !== identity.key && !(await storesEmpty(storage, workStorage, identity.path, [previous.folderPath, folderPath]))) {
      report(options, `A different repository is now at ${identity.path}, but Jarvis data of the repository recorded there is still kept for that path. Jarvis keeps that data bound to the earlier repository and will not offer to move it.`);
      if (previous.contested) return { value: undefined, write: false };
      previous.contested = true;
      return { value: undefined, write: true };
    }
    // Old copies stay behind after a move, so refreshing the same repository keeps `movedTo` (those copies
    // are never offered again) and the folder that keys their Telegram connection. A different repository
    // at an empty path starts a fresh entry.
    const parsed = IdentityEntrySchema.safeParse(previous?.key === identity.key ? { ...previous, seenAt: now() }
      : { path: identity.path, folderPath, key: identity.key, rootCommits: [...rootCommits], remote, subpath, seenAt: now() });
    if (!parsed.success) { report(options, `Jarvis could not record the repository identity of ${identity.path}.`); return { value: undefined, write: false }; }
    index.entries[identity.path] = parsed.data;
    prune(index);
    return { value: parsed.data, write: true };
  });
}

/** Whether every store of `path` is absent or empty: chats and work at the real path, Telegram for each folder as opened. */
async function storesEmpty(storage: string, workStorage: string, path: string, folderPaths: string[]): Promise<boolean> {
  const checks = [directoryIsEmpty(chatStoreDirectory(storage, path)), directoryIsEmpty(workStoreDirectory(workStorage, path)),
    ...[...new Set(folderPaths)].map(folder => telegramIsEmpty(telegramStoreFile(storage, folder)))];
  return (await Promise.all(checks)).every(Boolean);
}

export interface MovedStoreQuery extends IdentityIndexOptions {
  /** Profile storage: holds the identity index, chat archives and the Telegram connection. */
  storage: string;
  /** Root of the work records; defaults to `storage`. */
  workStorage?: string;
  /** Identity of the folder being opened. */
  identity: RepositoryIdentity;
  /** The folder as opened (keys the Telegram connection). */
  folderPath: string;
  /** Identity of another path; defaults to {@link repositoryIdentity}. */
  identityOf?: (path: string) => Promise<RepositoryIdentity>;
}

/**
 * Find the recorded entry whose stores most likely belong to the folder being opened, after it moved.
 * Returns that single candidate, or undefined when any of these holds:
 *
 * - the current identity is not 'git' (a path key cannot be recognized at another path);
 * - there is no entry, or more than one, with the same key at another path (entries already moved
 *   elsewhere, and `contested` entries, whose stores a different repository may have written to, do not
 *   count; two live candidates are ambiguous, so nothing is offered);
 * - the candidate was declined for this path;
 * - the candidate path still exists and still holds the same repository (a live linked worktree or a
 *   copy, not a move), or cannot be identified (Git failed or timed out there, so it may still hold it);
 * - any store of the current path already has content, including the Telegram connection of a different
 *   repository recorded at this path: stores of two folders are never merged, and another repository's
 *   stores are never offered as a destination.
 *
 * Nothing is moved or deleted here; the caller asks for confirmation first.
 */
export async function findMovedStore(query: MovedStoreQuery): Promise<WorkspaceIdentityEntry | undefined> {
  const { identity, storage, folderPath } = query;
  if (identity.kind !== 'git') return undefined;
  const index = await withIndex(storage, query, value => ({ value, write: false }));
  if (!index) return undefined;
  // Only entries that could be the moved folder count: not moved already, not contested, not declined for this
  // path, gone from their old path, and still holding data. A removed linked worktree or an old clone that never
  // held data must not make the real move look ambiguous.
  const pool = Object.values(index.entries).filter(entry => entry.key === identity.key && entry.path !== identity.path && entry.movedTo === undefined && !entry.contested && entry.declinedFor !== identity.path);
  const candidates: WorkspaceIdentityEntry[] = [];
  for (const entry of pool) {
    if (await stillHolds(entry, query.identityOf ?? repositoryIdentity)) continue;
    // The Telegram connection is keyed by the folder as it was opened, which can differ from the real path.
    if (await storesEmpty(storage, query.workStorage ?? storage, entry.path, [entry.path, entry.folderPath])) continue;
    candidates.push(entry);
  }
  const [candidate] = candidates;
  if (!candidate || candidates.length > 1) return undefined;
  // As moveStores checks: a different repository recorded here also keys a Telegram connection by its own folder as opened.
  const there = index.entries[identity.path];
  const folders = there && there.key !== identity.key ? [folderPath, there.folderPath] : [folderPath];
  return await storesEmpty(storage, query.workStorage ?? storage, identity.path, folders) ? candidate : undefined;
}

/** Whether the candidate's path may still hold its repository. Anything uncertain counts as "still holds". */
async function stillHolds(candidate: WorkspaceIdentityEntry, identityOf: (path: string) => Promise<RepositoryIdentity>): Promise<boolean> {
  try { await stat(candidate.path); }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
  try {
    const there = await identityOf(candidate.path);
    // A path identity at an existing folder is not proof of a different repository: Git may have timed out.
    // The same repository at another real path (a symlink left at the old path) does not hold it there.
    return there.kind !== 'git' || (there.key === candidate.key && there.path === candidate.path);
  } catch { return true; }
}

async function directoryIsEmpty(directory: string): Promise<boolean> {
  try { return (await readdir(directory)).length === 0; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
}

/** A Telegram state file is empty when absent, blank, or exactly its default `{ global: {}, folders: {} }`. */
async function telegramIsEmpty(file: string): Promise<boolean> {
  let text: string;
  try { text = await readFile(file, 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
  if (!text.trim()) return true;
  try {
    const value: unknown = JSON.parse(text);
    if (!isObject(value)) return false;
    return Object.entries(value).every(([key, part]) => (key === 'global' || key === 'folders') && isObject(part) && Object.keys(part).length === 0);
  } catch { return false; }
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export interface MoveTarget {
  /** Identity of the folder now open: the candidate's repository, at its new real path. */
  identity: RepositoryIdentity;
  /** The folder as opened at the new path (keys the Telegram connection). */
  folderPath: string;
}

export interface MoveStoreOptions extends IdentityIndexOptions {
  /** Profile storage: holds the identity index, chat archives and the Telegram connection. */
  storage: string;
  /** Root of the work records; defaults to `storage`. */
  workStorage?: string;
  /** Identity of another path; defaults to {@link repositoryIdentity}. */
  identityOf?: (path: string) => Promise<RepositoryIdentity>;
}

export type MoveResult =
  /** `panes`: the chat panes whose work records were copied, sorted, so the host can reopen them at the new path. */
  | { moved: true; chats: number; work: number; telegram: boolean; skipped: string[]; panes: string[] }
  | { moved: false; reason: string };

const MOVE_LOCK = 'workspace-stores.move';

/**
 * Copy the stores of `candidate` (an entry {@link findMovedStore} offered, after the owner confirmed) to the
 * folder now open at `target`. It copies and never renames or deletes the old stores:
 *
 * - chats: every `<id>.json` archive, with its `workspace` set to the new real path;
 * - work: every `*.json` record, with its `workspace` set to the new real path and every other field kept;
 *   a live execution lease on any record refuses the whole move. A record is found by its chat pane's id,
 *   and the pane layout lives in host state keyed by the old folder, so the result names those panes
 *   (`panes`: ids a chat pane accepts, whose record file is named for that pane) for the host to reopen;
 * - Telegram: the connection file, with the old folder's entry (and its real-path entry) rekeyed to the
 *   new path when the new path has none; every other entry and the global data stay as they were.
 *
 * Under a lock it checks again that the candidate is unchanged and not `contested` (a contested entry's
 * stores may mix two repositories, so they are never moved), and that every target store is absent or
 * empty, so two stores are never merged. When the new path's entry belongs to a different repository, the
 * Telegram connection of that entry's folder as opened must be empty too, as {@link recordIdentity}
 * requires before it rebinds a path. Each target is written into a sibling staging directory or
 * temporary file and renamed into place; a failure removes whatever this call placed and reports it.
 * Unreadable archives and records are skipped, left at the old path, and named in `skipped`.
 * On success the old entry gets `movedTo` and `movedAt`, and the new path's identity is recorded. When
 * the index cannot record that, or the old entry changed during the copy, the copies are removed again and
 * the move is refused, so no copy sits in stores the index does not bind to this repository. If a
 * different repository was recorded at the new path during the copy, that entry keeps its identity and
 * becomes `contested` instead, since the new path's stores now hold data.
 */
export async function moveStores(candidate: WorkspaceIdentityEntry, target: MoveTarget, options: MoveStoreOptions): Promise<MoveResult> {
  const { identity } = target;
  const { storage } = options;
  const workStorage = options.workStorage ?? storage;
  const refuse = (reason: string): MoveResult => ({ moved: false, reason });
  if (identity.kind !== 'git' || identity.key !== candidate.key) return refuse(`The folder at ${identity.path} is not the repository whose stores were recorded at ${candidate.path}; stores of different repositories are never merged.`);
  if (identity.path === candidate.path) return refuse(`The stores of ${candidate.path} are already at that path.`);

  let release: (() => Promise<void>) | undefined;
  try {
    await mkdir(storage, { recursive: true, mode: 0o700 });
    release = await lock(join(storage, MOVE_LOCK), { realpath: false, stale: 10_000, retries: { retries: 20, minTimeout: 25, maxTimeout: 250 } });
  } catch (error) { return refuse(`Another move of workspace stores is in progress: ${message(error)}`); }

  const staged: string[] = [];
  const placed: string[] = [];
  try {
    const index = await withIndex(storage, options, value => ({ value, write: false }));
    if (!index) return refuse('The workspace identity index could not be read, so nothing was moved.');
    const current = index.entries[candidate.path];
    if (!current || current.key !== candidate.key || current.movedTo !== undefined) return refuse(`The stores recorded at ${candidate.path} changed since they were offered; nothing was moved.`);
    if (current.contested || candidate.contested) return refuse(`A different repository was seen at ${candidate.path} while its stores held data, so they may mix two repositories and were not moved.`);
    if (await stillHolds(current, options.identityOf ?? repositoryIdentity)) return refuse(`${candidate.path} may still hold this repository, so its stores were not moved.`);

    const chatSource = chatStoreDirectory(storage, candidate.path);
    const chatTarget = chatStoreDirectory(storage, identity.path);
    const workSource = workStoreDirectory(workStorage, candidate.path);
    const workTarget = workStoreDirectory(workStorage, identity.path);
    const telegramSource = telegramStoreFile(storage, candidate.folderPath);
    const telegramTarget = telegramStoreFile(storage, target.folderPath);
    // A different repository recorded at the new path also keys a Telegram connection by its own folder as opened.
    const targetBefore = index.entries[identity.path];
    const otherTelegram = targetBefore && targetBefore.key !== identity.key ? telegramStoreFile(storage, targetBefore.folderPath) : undefined;
    const occupied = async () => {
      const checks: [string, Promise<boolean>][] = [
        ['chat history', directoryIsEmpty(chatTarget)], ['saved work', directoryIsEmpty(workTarget)], ['Telegram connection', telegramIsEmpty(telegramTarget)]];
      if (otherTelegram && otherTelegram !== telegramTarget) checks.push(['Telegram connection of the repository recorded there before', telegramIsEmpty(otherTelegram)]);
      const empty = await Promise.all(checks.map(([, check]) => check));
      return checks.filter((_, at) => !empty[at]).map(([name]) => name);
    };
    const busy = await occupied();
    if (busy.length) return refuse(`Nothing was moved: the ${busy.join(', ')} of ${identity.path} already has content, and stores are never merged.`);

    const workNames = await storeNames(workSource);
    for (const name of workNames.filter(name => name.endsWith('.json'))) {
      let live: boolean;
      try { live = checkSync(join(workSource, name) + '.execution', { realpath: false }); }
      catch (error) { return refuse(`Could not check whether saved work at ${workSource} is still executing: ${message(error)}`); }
      if (live) return refuse(`Saved work at ${workSource} still has a live execution owner. Close the window running it, or wait for its short lease to expire, then try again. Nothing was moved.`);
    }

    const skipped: string[] = [];
    const stageDirectory = async (destination: string) => {
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const staging = join(dirname(destination), `.${basename(destination)}.move-${randomUUID()}`);
      await mkdir(staging, { mode: 0o700 });
      staged.push(staging);
      return staging;
    };

    // Chats: validate each archive as HistoryStore reads it, and point it at the new path.
    let chats = 0; let chatStaging: string | undefined;
    for (const name of await storeNames(chatSource)) {
      const file = join(chatSource, name);
      if (!name.endsWith('.json')) { skipped.push(`${file} (not a chat archive)`); continue; }
      const parsed = HistorySnapshotSchema.safeParse(await readJson(file, MAX_HISTORY_BYTES));
      if (!parsed.success) { skipped.push(`${file} (unreadable chat archive)`); continue; }
      chatStaging ??= await stageDirectory(chatTarget);
      await writeNew(join(chatStaging, name), JSON.stringify({ ...parsed.data, workspace: identity.path }));
      chats++;
    }

    // Work: keep every field of the record but its workspace, which RecoveryStore checks on load.
    let work = 0; let workStaging: string | undefined;
    const panes = new Set<string>();
    for (const name of workNames) {
      const file = join(workSource, name);
      if (name.endsWith('.lock') || name.endsWith('.execution')) continue;
      if (!name.endsWith('.json')) { skipped.push(`${file} (not a work record)`); continue; }
      const raw = await readJson(file, MAX_RECOVERY_BYTES);
      const parsed = WorkRecordSchema.safeParse(raw);
      if (!parsed.success || !isObject(raw) || parsed.data.workspace !== candidate.path) { skipped.push(`${file} (unreadable work record)`); continue; }
      workStaging ??= await stageDirectory(workTarget);
      await writeNew(join(workStaging, name), JSON.stringify({ ...raw, workspace: identity.path }));
      work++;
      // RecoveryStore names a pane's record `<sha256(pane)>.json`; only such a record is reachable from its pane.
      if (PANE_ID.test(parsed.data.pane) && name === `${sha256(parsed.data.pane)}.json`) panes.add(parsed.data.pane);
    }

    // Telegram: the same file content, with this folder's entries rekeyed to the new path.
    let telegramStaging: string | undefined;
    if (telegramSource !== telegramTarget && !(await telegramIsEmpty(telegramSource))) {
      const state = await readJson(telegramSource, MAX_INDEX_BYTES);
      if (!isObject(state) || !['global', 'folders'].every(key => !(key in state) || isObject(state[key]))) skipped.push(`${telegramSource} (unreadable Telegram connection)`);
      else {
        const folders: Record<string, unknown> = { ...(isObject(state.folders) ? state.folders : {}) };
        const rekey: [string, string][] = [[candidate.folderPath, target.folderPath], [candidate.path, identity.path]];
        for (const [from, to] of rekey) {
          if (from === to || !(from in folders) || to in folders) continue;
          folders[to] = folders[from];
          delete folders[from];
        }
        telegramStaging = `${telegramTarget}.${randomUUID()}.move.tmp`;
        staged.push(telegramStaging);
        await writeNew(telegramStaging, JSON.stringify({ global: {}, ...state, folders }, null, 2));
      }
    }

    // Place every staged target. A target that gained content meanwhile stops the move, and what this call
    // already placed is removed again; the old stores were never touched.
    try {
      const late = await occupied();
      if (late.length) throw new Error(`the ${late.join(', ')} of ${identity.path} gained content during the move, and stores are never merged`);
      for (const [staging, destination] of [[chatStaging, chatTarget], [workStaging, workTarget]] as const) {
        if (!staging) continue;
        await rmdir(destination).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
        await rename(staging, destination);
        placed.push(destination);
      }
      if (telegramStaging) {
        if (!(await telegramIsEmpty(telegramTarget))) throw new Error(`the Telegram connection of ${target.folderPath} gained content during the move`);
        await rename(telegramStaging, telegramTarget);
        placed.push(telegramTarget);
      }
    } catch (error) {
      const left: string[] = [];
      for (const path of placed) await rm(path, { recursive: true, force: true }).catch(() => left.push(path));
      return refuse(`Nothing was moved: ${message(error)}.${left.length ? ` Remove the partial copy at ${left.join(', ')} by hand.` : ''}`);
    }

    const now = options.now ?? Date.now;
    const recorded = await withIndex(storage, options, value => {
      const entry = value.entries[candidate.path];
      // The source changed during the copy (moved, rebound or contested meanwhile): its copies are refused.
      if (entry?.key !== candidate.key || entry.movedTo !== undefined || entry.contested) return { value: false, write: false };
      entry.movedTo = identity.path; entry.movedAt = now();
      // The rule of recordIdentity: a different repository's entry at the new path is replaced only when its
      // stores were empty. That was checked above for the entry seen then; one recorded during the copy saw
      // stores that now hold this move's data, so it keeps its identity and is marked contested.
      const there = value.entries[identity.path];
      if (there && there.key !== identity.key && there.key !== targetBefore?.key) {
        there.contested = true;
        report(options, `A different repository was recorded at ${identity.path} while the stores of ${candidate.path} were copied there; Jarvis will not offer to move that data again.`);
      } else if (identity.rootCommits && identity.remote !== undefined && identity.subpath !== undefined) {
        const parsed = IdentityEntrySchema.safeParse({ path: identity.path, folderPath: target.folderPath, key: identity.key,
          rootCommits: [...identity.rootCommits], remote: identity.remote, subpath: identity.subpath, seenAt: now() });
        if (parsed.success) value.entries[identity.path] = parsed.data;
      }
      prune(value);
      return { value: true, write: true };
    });
    // Unrecorded copies would sit in stores the index does not bind to this repository, so they are removed again.
    if (!recorded) throw new Error(`the identity index could not record the move, or the stores recorded at ${candidate.path} changed during it, so the copies at ${identity.path} were removed`);
    return { moved: true, chats, work, telegram: !!telegramStaging, skipped, panes: [...panes].sort() };
  } catch (error) {
    for (const path of placed) await rm(path, { recursive: true, force: true }).catch(() => {});
    return refuse(`Nothing was moved: ${message(error)}`);
  } finally {
    for (const path of staged) await rm(path, { recursive: true, force: true }).catch(() => {});
    await release().catch(() => {});
  }
}

/** Forget every "Don't move" answered for `newPath`, so the offer can come back on the next window load. Returns how many were forgotten. */
export async function forgetDeclines(newPath: string, options: IdentityIndexOptions & { storage: string }): Promise<number> {
  const done = await withIndex(options.storage, options, index => {
    let count = 0;
    for (const entry of Object.values(index.entries)) if (entry.declinedFor === newPath) { delete entry.declinedFor; count++; }
    return { value: count, write: count > 0 };
  });
  return done ?? 0;
}

/** Remember that the owner declined moving `candidate`'s stores to `newPath`, so that path is not asked again. */
export async function declineMove(candidate: WorkspaceIdentityEntry, newPath: string, options: IdentityIndexOptions & { storage: string }): Promise<boolean> {
  const done = await withIndex(options.storage, options, index => {
    const entry = index.entries[candidate.path];
    if (entry?.key !== candidate.key || !pathText.safeParse(newPath).success) return { value: false, write: false };
    entry.declinedFor = newPath;
    return { value: true, write: true };
  });
  return done ?? false;
}

/** The owner's answer to a move offer: copy the stores, never ask again for this path, or ask again next time. */
export type MoveAnswer = 'move' | 'decline' | 'dismiss';

export interface PrepareStoresOptions extends IdentityIndexOptions {
  /** Profile storage: holds the identity index, chat archives and the Telegram connection. */
  storage: string;
  /** Root of the work records; defaults to `storage`. */
  workStorage?: string;
  /** Identity of the folder being opened. */
  identity: RepositoryIdentity;
  /** The folder as opened (keys the Telegram connection). */
  folderPath: string;
  /** Asks the owner whether to copy the stores at `oldPath` (a real path) to `newPath` (the folder's real path). */
  confirm: (oldPath: string, newPath: string) => Promise<MoveAnswer>;
  /** Identity of another path; defaults to {@link repositoryIdentity}. */
  identityOf?: (path: string) => Promise<RepositoryIdentity>;
}

export type PrepareOutcome =
  | { kind: 'none' }
  /** The stores at `path` hold data whose owner differs or cannot be verified: the host must not open them. */
  | { kind: 'conflict'; path: string; reason: string }
  | { kind: 'dismissed'; from: string }
  | { kind: 'declined'; from: string }
  | { kind: 'moved'; from: string; chats: number; work: number; telegram: boolean; skipped: string[]; panes: string[] }
  | { kind: 'failed'; from: string; reason: string };

/**
 * Before a host opens the path-keyed stores of a folder: check who owns them, offer the one move
 * {@link findMovedStore} finds, act on the owner's answer, and record the folder's identity.
 *
 * When the stores of the folder's path hold data and the index records another repository there, or the
 * folder's identity is not 'git' while a repository is recorded there (Git failed or timed out, or the
 * folder has no commit or remote now), or the index cannot be read, it returns 'conflict' with a reason
 * that says where the data is kept. Nothing is offered or recorded then, so the recorded repository keeps
 * its stores and can still move them; the host must not open those stores. Stores without data, and data
 * without a recorded owner (stores older than the index), never conflict.
 *
 * Otherwise `confirm` is called only for a single candidate of the same repository; 'move' copies the
 * stores ({@link moveStores}), 'decline' remembers the answer for this path ({@link declineMove}), and
 * 'dismiss' records nothing, so the offer comes back on the next open. The identity is recorded last,
 * whatever happened, so a failed lookup or answer still lets a later move find this path. Errors of
 * `confirm` propagate after the identity is recorded.
 */
export async function prepareWorkspaceStores(options: PrepareStoresOptions): Promise<PrepareOutcome> {
  const { storage, identity, folderPath, confirm } = options;
  const conflict = await ownershipConflict(options);
  if (conflict) return { kind: 'conflict', path: identity.path, reason: conflict };
  try {
    const candidate = await findMovedStore(options);
    if (!candidate) return { kind: 'none' };
    const answer = await confirm(candidate.path, identity.path);
    if (answer === 'decline') {
      await declineMove(candidate, identity.path, options);
      return { kind: 'declined', from: candidate.path };
    }
    if (answer !== 'move') return { kind: 'dismissed', from: candidate.path };
    const result = await moveStores(candidate, { identity, folderPath }, options);
    return result.moved ? { kind: 'moved', from: candidate.path, chats: result.chats, work: result.work, telegram: result.telegram, skipped: result.skipped, panes: result.panes }
      : { kind: 'failed', from: candidate.path, reason: result.reason };
  } finally {
    await recordIdentity(storage, identity, folderPath, { ...options, workStorage: options.workStorage ?? storage });
  }
}

/** Why the stores of the folder being opened must stay closed, or undefined when they may open. */
async function ownershipConflict(options: PrepareStoresOptions): Promise<string | undefined> {
  const { storage, identity, folderPath } = options;
  const workStorage = options.workStorage ?? storage;
  const recorded = await withIndex(storage, options, index => ({ value: index.entries[identity.path] ?? null, write: false }));
  if (recorded === null || (recorded && identity.kind === 'git' && recorded.key === identity.key)) return undefined;
  const folders = [...new Set(recorded ? [folderPath, recorded.folderPath] : [folderPath])];
  if (await storesEmpty(storage, workStorage, identity.path, folders)) return undefined;
  const kept = `That data stays unchanged at ${chatStoreDirectory(storage, identity.path)}, ${workStoreDirectory(workStorage, identity.path)} and ${folders.map(folder => telegramStoreFile(storage, folder)).join(', ')}.`;
  if (!recorded) return `Jarvis could not read which repository the chats, saved work and Telegram connection stored for ${identity.path} belong to, so it did not open them. ${kept} Reload the window to check again.`;
  if (identity.kind !== 'git') return `Jarvis could not confirm that ${identity.path} still holds the repository (remote ${recorded.remote}) its stored chats, saved work and Telegram connection belong to: Git failed or timed out, or the folder has no commit or remote now. Jarvis did not open them. ${kept} Reload the window to check again.`;
  return `The chats, saved work and Telegram connection stored for ${identity.path} belong to a different repository (remote ${recorded.remote}, other first commits) than the one there now, so Jarvis did not open them. ${kept} Open that repository's folder to use or move them. To use Jarvis here, move those files somewhere else first; Jarvis never deletes them.`;
}

/**
 * Orders a host's store check ({@link prepareWorkspaceStores}) against the views that open the stores.
 * `done(check)` hands over the running check. `wait()` resolves when the check finishes, or after `waitMs`
 * when no offer is on screen; once an offer is on screen it waits for the check (the answer and the copy).
 * `offer()` is called synchronously right before the offer is shown: it returns false, so the host does
 * not show it, once a `wait()` resolved by its timeout (a view may have opened the stores); otherwise it
 * marks the offer as on screen and returns true. A `wait()` that resolves by its timeout closes the offer
 * before it resolves, so a view never opens the stores while a move can still copy into them.
 */
export interface StoreGate {
  offer(): boolean;
  done(check: Promise<unknown>): void;
  wait(): Promise<void>;
}

export function createStoreGate(waitMs: number, setTimer: typeof setTimeout = setTimeout, clearTimer: typeof clearTimeout = clearTimeout): StoreGate {
  let state: 'checking' | 'offering' | 'opened' | 'finished' = 'checking';
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  return {
    offer() {
      if (state === 'opened') return false;
      if (state === 'checking') state = 'offering';
      return true;
    },
    done(check) {
      const end = () => { if (state !== 'opened') state = 'finished'; finish(); };
      void check.then(end, end);
    },
    wait() {
      if (state === 'opened' || state === 'finished') return Promise.resolve();
      return new Promise<void>(resolve => {
        const timer = setTimer(() => {
          // An offer on screen holds the stores closed until its check finishes.
          if (state !== 'checking') return;
          state = 'opened';
          resolve();
        }, waitMs);
        void finished.then(() => { clearTimer(timer); resolve(); });
      });
    },
  };
}

/** Names in a store directory; none when it does not exist. */
async function storeNames(directory: string): Promise<string[]> {
  try { return (await readdir(directory)).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}

/** A JSON file's value, or undefined when it is too large or does not parse. */
async function readJson(file: string, limit: number): Promise<unknown> {
  try {
    if ((await stat(file)).size > limit) return undefined;
    return safeJson(await readFile(file, 'utf8'));
  } catch { return undefined; }
}

async function writeNew(file: string, text: string) {
  const handle = await open(file, 'wx', 0o600);
  try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

type Result<T> = { value: T; write: boolean };

/**
 * Run `change` on the index under a short lock, write the index back atomically when it asks to, and
 * return its value (undefined when the index could not be used). `change` may be async (it runs under the
 * lock, so its checks and its edit see the same index).
 * A damaged index is copied to a private `*.corrupt-<time>-<uuid>.bak`, reported, and replaced by an empty
 * one; when it cannot be preserved or read, it is left untouched, reported, and `change` is not called.
 */
async function withIndex<T>(storage: string, options: IdentityIndexOptions, change: (index: IdentityIndex) => Result<T> | Promise<Result<T>>): Promise<T | undefined> {
  const file = join(storage, IDENTITY_INDEX_FILE);
  let release: (() => Promise<void>) | undefined;
  try {
    await mkdir(storage, { recursive: true, mode: 0o700 });
    release = await lock(file, { realpath: false, stale: 10_000, retries: { retries: 20, minTimeout: 25, maxTimeout: 250 } });
    const loaded = await readIndex(file, options);
    if (!loaded) return undefined;
    const { value, write } = await change(loaded.index);
    if (write || loaded.repaired) await writePrivate(file, JSON.stringify(loaded.index));
    return value;
  } catch (error) {
    report(options, `Jarvis could not update the workspace identity index at ${file}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  } finally {
    await release?.().catch(() => {});
  }
}

async function readIndex(file: string, options: IdentityIndexOptions): Promise<{ index: IdentityIndex; repaired: boolean } | undefined> {
  const empty = (): IdentityIndex => ({ version: 1, entries: {} });
  let text: string | undefined;
  try {
    // An oversized index counts as damaged, like one that does not parse.
    text = (await stat(file)).size > MAX_INDEX_BYTES ? undefined : await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { index: empty(), repaired: false };
    report(options, `Jarvis could not read the workspace identity index at ${file}; it was left unchanged.`);
    return undefined;
  }
  const parsed = text === undefined ? undefined : IdentityIndexSchema.safeParse(safeJson(text));
  if (parsed?.success) return { index: parsed.data, repaired: false };
  const backup = `${file}.corrupt-${(options.now ?? Date.now)()}-${randomUUID()}.bak`;
  try { await copyFile(file, backup, constants.COPYFILE_EXCL); await chmod(backup, 0o600); }
  catch {
    report(options, `The workspace identity index at ${file} is damaged and could not be preserved; it was left unchanged and moved folders are not detected.`);
    return undefined;
  }
  report(options, `The workspace identity index was damaged; Jarvis started a new one. The original was preserved at ${backup}.`);
  return { index: empty(), repaired: true };
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

/** Keep the index bounded: drop the least recently seen entries beyond the limit. */
function prune(index: IdentityIndex) {
  const entries = Object.values(index.entries);
  if (entries.length <= MAX_ENTRIES) return;
  for (const entry of entries.sort((a, b) => a.seenAt - b.seenAt).slice(0, entries.length - MAX_ENTRIES)) delete index.entries[entry.path];
}

async function writePrivate(file: string, text: string) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

function report(options: IdentityIndexOptions, text: string) {
  (options.problem ?? (message => console.warn(message)))(text);
}
