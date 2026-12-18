import { lock } from 'proper-lockfile';
import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { z } from 'zod';

const exec = promisify(execFile);
// Developer environments may provide safe-git; deployed machines have the Git installed by setup.
async function git(cwd: string, args: string[]) {
  // File lists of very large repositories exceed a few MB; a short buffer would block the task instead of limiting coverage.
  const options = { cwd, timeout: 10_000, maxBuffer: 32_000_000 };
  try { return await exec('safe-git', args, options); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return exec('git', args, options); }
}
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
/**
 * Capacity of one snapshot. Contents are stored once per unique version, so a full snapshot costs roughly its size on
 * disk once; later tasks only add the files that changed. 64 MB covers typical large application repositories
 * (source alone is usually well under it) while keeping capture to a fraction of a second on an SSD.
 */
export const CHECKPOINT_LIMITS = { bytes: 64_000_000, files: 10_000, fileBytes: 1_000_000 };
export type CheckpointLimits = typeof CHECKPOINT_LIMITS;
/** "64 MB / 10,000-file", for messages that state the budget. */
export const checkpointBudget = (limits: CheckpointLimits = CHECKPOINT_LIMITS) => `${limits.bytes / 1_000_000} MB / ${limits.files.toLocaleString('en-US')}-file`;
/** bytes: contents inline, only in checkpoints saved before contents moved to the shared store. */
const fileSchema = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/), mode: z.number().int().min(0).max(511), size: z.number().int().min(0).optional(), bytes: z.string().max(1_400_000).optional() });
type FileState = z.infer<typeof fileSchema>;
type Tree = Record<string, FileState>;
const recordSchema = z.object({
  id: z.string().uuid(), label: z.string().max(160), createdAt: z.number(), root: z.string(), epoch: z.number().int(),
  before: z.record(z.string(), fileSchema), after: z.record(z.string(), fileSchema).optional(),
  skipped: z.array(z.string()), limited: z.boolean().default(false), overlap: z.boolean(), restored: z.array(z.string()).default([]),
});
type SavedCheckpoint = z.infer<typeof recordSchema>;
export interface CheckpointSummary { id: string; label: string; createdAt: number; complete: boolean; overlap: boolean; skipped: number; limited?: boolean }
export interface CheckpointChange { path: string; kind: 'added' | 'deleted' | 'modified'; before?: string; after?: string; binary: boolean; restored: boolean; truncated?: boolean; beforeMode?: number; afterMode?: number }
export interface CheckpointReview { checkpoint: CheckpointSummary; changes: CheckpointChange[]; skipped: string[] }
/** finish resolves to whether the task changed any captured file, that is whether the checkpoint has a diff to review. */
export interface CheckpointRun { id: string; coverage: { captured: number; excluded: number; limited: boolean }; finish(): Promise<boolean> }
const summary = (item: SavedCheckpoint): CheckpointSummary => ({ id: item.id, label: item.label, createdAt: item.createdAt, complete: !!item.after, overlap: item.overlap, skipped: item.skipped.length, ...(item.limited ? { limited: true } : {}) });
const secret = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|credentials(?:\.json)?|id_(?:rsa|ed25519)|[^/]*\.(?:pem|key|p12|pfx))$/i;
const safeName = (name: string) => name.length > 0 && !isAbsolute(name) && !/[\\:\0]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..');
// Prefer source/configuration over documentation and binary assets within a bounded snapshot.
const priority = (name: string) => /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|mp[34]|ogg|wav|woff2?|ttf|bin)$/i.test(name) ? 2
  : /\.(?:[cm]?[jt]sx?|py|go|rs|java|c|h|cpp|hpp|cs|rb|php|sh|sql|css|scss|html|vue|svelte|json|ya?ml|toml)$/i.test(name) ? 0 : 1;
/**
 * Capture order when a workspace exceeds the budget: files the before-snapshot captured (so every change to them stays
 * reviewable), then files with uncommitted changes (work Git cannot give back), then committed files. Within each
 * group source comes before other files and binaries; within that, smaller files first, so the most files fit.
 */
const rank = (name: string, kept: Set<string>, changed: Set<string>) => kept.has(name) ? 0 : (changed.has(name) ? 1 : 4) + priority(name);
const equal = (a?: FileState, b?: FileState) => a?.hash === b?.hash && a?.mode === b?.mode;

/** Snapshots never modify project Git history. Shared leases protect restores across local hosts. */
export class Checkpoints {
  private root = '';
  private directory = '';
  private shared = '';
  constructor(private readonly cwd: string, private readonly storage: string, private readonly lockRoot = join(homedir(), '.cache', 'jarvis-checkpoint-locks'),
    private readonly limits: CheckpointLimits = CHECKPOINT_LIMITS) {}
  /** One copy of each file version, named by its SHA-256, shared by every checkpoint of this workspace. */
  private get blobs() { return join(this.directory, 'blobs'); }
  private async init() {
    this.root = await realpath(this.cwd);
    const key = hash(this.root);
    this.directory = join(this.storage, 'checkpoints', key);
    let repo = this.root;
    try { repo = await realpath((await git(this.root, ['rev-parse', '--show-toplevel'])).stdout.trim()); }
    catch (error) { if (!String((error as { stderr?: string }).stderr).includes('not a git repository')) throw error; }
    this.shared = join(this.lockRoot, hash(repo));
    for (const path of [this.directory, this.blobs, this.shared]) await mkdir(path, { recursive: true, mode: 0o700 });
  }
  /** names: tracked and nonignored untracked files. changed: those with uncommitted edits, or not in Git yet. */
  private async gitFiles(): Promise<{ names: string[]; changed: Set<string> } | undefined> {
    const list = async (args: string[]) => (await git(this.root, ['ls-files', ...args, '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean);
    try {
      return { names: [...new Set(await list(['--cached', '--others']))], changed: new Set(await list(['--modified', '--others'])) };
    } catch (error) {
      if (String((error as { stderr?: string }).stderr).includes('not a git repository')) return undefined;
      throw new Error('Checkpoint enumeration failed. Check Git/safe-git availability or disable checkpoints explicitly before retrying.');
    }
  }
  private async path(name: string) {
    if (!safeName(name)) throw new Error('Invalid checkpoint path.');
    const path = resolve(this.root, name);
    const rel = relative(this.root, path);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Checkpoint path leaves the workspace.');
    let parent = this.root;
    for (const segment of name.split('/').slice(0, -1)) {
      parent = join(parent, segment);
      const info = await lstat(parent).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
      if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error('Checkpoint path crosses a symlink or non-directory.');
    }
    return path;
  }
  private async file(name: string): Promise<{ data: Buffer; state: FileState } | undefined> {
    const path = await this.path(name);
    const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (!info) return undefined;
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Only regular files can be checkpointed.');
    if (info.size > this.limits.fileBytes) throw new Error('File exceeds the checkpoint limit of ' + this.limits.fileBytes / 1_000_000 + ' MB per file.');
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const data = await handle.readFile();
      if (data.length > this.limits.fileBytes) throw new Error('File grew beyond the checkpoint limit.');
      return { data, state: { hash: hash(data), mode: info.mode & 0o777, size: data.length } };
    } finally { await handle.close(); }
  }
  /** Stores one version of a file unless an identical one is already stored. Callers hold the lock. */
  private async store(data: Buffer, digest: string) {
    const target = join(this.blobs, digest);
    if (await lstat(target).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) return;
    const temp = target + '.' + randomUUID() + '.tmp';
    await writeFile(temp, data, { flag: 'wx', mode: 0o600 }); await rename(temp, target);
  }
  private async content(file: FileState): Promise<Buffer> {
    const data = file.bytes !== undefined ? Buffer.from(file.bytes, 'base64')
      : await readFile(join(this.blobs, file.hash)).catch(error => { if (error.code === 'ENOENT') throw new Error('Checkpoint integrity check failed.'); throw error; });
    if (hash(data) !== file.hash) throw new Error('Checkpoint integrity check failed.');
    return data;
  }
  /**
   * Snapshots the workspace within the budget. Sizes come from lstat first, so a file that cannot fit is never read.
   * keep: files the before-snapshot captured; the after-snapshot captures them first.
   */
  private async tree(keep: string[] = []) {
    const listed = await this.gitFiles();
    if (!listed) return undefined;
    const kept = new Set(keep);
    const files: Tree = Object.create(null); const skipped: string[] = []; let size = 0; let count = 0; let limited = false;
    const candidates: { name: string; size: number; rank: number }[] = [];
    for (const name of new Set([...listed.names, ...keep])) {
      if (!safeName(name) || secret.test(name)) { skipped.push(name); continue; }
      let info;
      try { info = await lstat(await this.path(name)); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        if (error instanceof Error && /symlink/.test(error.message)) { skipped.push(name); continue; }
        throw error;
      }
      if (!info.isFile() || info.isSymbolicLink() || info.size > this.limits.fileBytes) { skipped.push(name); continue; }
      candidates.push({ name, size: info.size, rank: rank(name, kept, listed.changed) });
    }
    candidates.sort((a, b) => a.rank - b.rank || a.size - b.size || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const candidate of candidates) {
      if (count >= this.limits.files || size + candidate.size > this.limits.bytes) { skipped.push(candidate.name); limited = true; continue; }
      let read;
      try { read = await this.file(candidate.name); }
      catch (error) {
        if (error instanceof Error && /symlink|regular files|checkpoint limit/.test(error.message)) { skipped.push(candidate.name); continue; }
        throw error;
      }
      if (!read) continue;
      // The file can grow between lstat and read; the budget holds for what is actually stored.
      if (size + read.data.length > this.limits.bytes) { skipped.push(candidate.name); limited = true; continue; }
      await this.store(read.data, read.state.hash);
      files[candidate.name] = read.state; size += read.data.length; count++;
    }
    return { files, skipped, limited };
  }
  /** Deletes stored versions that no remaining checkpoint refers to. Runs under the lock, like every write. */
  private async collect() {
    const used = new Set<string>();
    for (const name of await readdir(this.directory)) if (name.endsWith('.json')) {
      const item = await this.load(name.slice(0, -5)).catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; });
      for (const tree of item ? [item.before, item.after ?? {}] : []) for (const file of Object.values(tree)) used.add(file.hash);
    }
    for (const name of await readdir(this.blobs)) if (!used.has(name)) await rm(join(this.blobs, name), { force: true });
  }
  private async save(item: SavedCheckpoint) {
    const target = join(this.directory, item.id + '.json'); const temp = target + '.' + randomUUID() + '.tmp';
    await writeFile(temp, JSON.stringify(item), { flag: 'wx', mode: 0o600 }); await rename(temp, target);
  }
  private async load(id: string) {
    if (!z.string().uuid().safeParse(id).success) throw new Error('Invalid checkpoint ID.');
    const path = join(this.directory, id + '.json');
    if ((await lstat(path)).size > 30_000_000) throw new Error('Checkpoint is too large.');
    const item = recordSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    item.before = Object.assign(Object.create(null), item.before);
    if (item.after) item.after = Object.assign(Object.create(null), item.after);
    if (item.root !== this.root || item.id !== id) throw new Error('Checkpoint belongs to another workspace.');
    for (const tree of [item.before, item.after ?? {}]) for (const [name, file] of Object.entries(tree)) {
      // Stored versions are verified when read; only older checkpoints carry contents inline.
      if (!safeName(name) || secret.test(name) || (file.bytes !== undefined && hash(Buffer.from(file.bytes, 'base64')) !== file.hash)) throw new Error('Checkpoint integrity check failed.');
    }
    return item;
  }
  private async alive(owner: { pid: number; host: string }) {
    if (owner.host !== hostname()) return true;
    try { process.kill(owner.pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
  }
  private async exclusive<T>(work: (check: () => void) => Promise<T>): Promise<T> {
    let compromised: Error | undefined;
    const check = () => { if (compromised) throw compromised; };
    const release = await lock(this.shared, { lockfilePath: join(this.shared, 'mutation.lock'), stale: 30_000, update: 10_000,
      // A full-budget snapshot can hold the lock for several seconds on a slow disk; wait up to about a minute.
      retries: { retries: 60, minTimeout: 100, maxTimeout: 1000 }, onCompromised: error => { compromised = error; } });
    try { const result = await work(check); check(); return result; } finally { await release(); }
  }
  private async leases() {
    const active: string[] = [];
    for (const name of await readdir(this.shared)) if (name.startsWith('run-')) {
      const path = join(this.shared, name);
      const owner = JSON.parse(await readFile(path, 'utf8'));
      if (await this.alive(owner)) active.push(name); else await rm(path);
    }
    return active;
  }
  private async epoch() {
    const value = Number(await readFile(join(this.shared, 'epoch'), 'utf8').catch(error => { if (error.code === 'ENOENT') return '0'; throw error; }));
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Checkpoint coordination state is damaged. Restoration is unavailable.');
    return value;
  }
  async begin(label: string): Promise<CheckpointRun | undefined> {
    await this.init();
    return this.exclusive(async () => {
      const tree = await this.tree(); if (!tree) return undefined;
      const epoch = await this.epoch() + 1; await writeFile(join(this.shared, 'epoch'), String(epoch), { mode: 0o600 });
      const item: SavedCheckpoint = { id: randomUUID(), label: label.slice(0, 160), root: this.root, createdAt: Date.now(), epoch,
        before: tree.files, skipped: tree.skipped, limited: tree.limited, overlap: (await this.leases()).length > 0, restored: [] };
      const lease = join(this.shared, 'run-' + item.id);
      await this.save(item);
      await writeFile(lease, JSON.stringify({ pid: process.pid, host: hostname() }), { flag: 'wx', mode: 0o600 });
      let finished = false; let changed = false;
      const coverage = { captured: Object.keys(tree.files).length, excluded: tree.skipped.length, limited: tree.limited };
      return { id: item.id, coverage, finish: async () => {
        if (finished) return changed; finished = true;
        try {
          // Under the lock: the shared store must not be collected between writing a version and saving the manifest using it.
          await this.exclusive(async () => {
            const after = await this.tree(Object.keys(item.before)); if (!after) throw new Error('Repository disappeared during the task.');
            item.limited ||= after.limited;
            item.after = after.files; item.skipped = [...new Set([...item.skipped, ...after.skipped])];
            item.overlap ||= await this.epoch() !== epoch;
            await this.save(item);
            // What review() would list: captured files whose content or mode differs.
            changed = [...new Set([...Object.keys(item.before), ...Object.keys(after.files)])].some(path => !item.skipped.includes(path) && !equal(item.before[path], after.files[path]));
          });
        } finally { await rm(lease, { force: true }); }
        // Bound inactive snapshots, including baselines orphaned by a crashed process, then the versions only they used.
        await this.exclusive(async () => {
          const active = await this.leases();
          const old = (await this.list()).filter(row => !active.includes('run-' + row.id)).slice(10);
          for (const row of old) await rm(join(this.directory, row.id + '.json'), { force: true });
          await this.collect();
        });
        return changed;
      } };
    });
  }
  async list(): Promise<CheckpointSummary[]> {
    await this.init(); const items: CheckpointSummary[] = [];
    for (const name of await readdir(this.directory)) if (name.endsWith('.json')) {
      try { items.push(summary(await this.load(name.slice(0, -5)))); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    return items.sort((a, b) => b.createdAt - a.createdAt);
  }
  async review(id: string): Promise<CheckpointReview> {
    await this.init(); const item = await this.load(id); const changes: CheckpointChange[] = [];
    if (item.after) for (const path of new Set([...Object.keys(item.before), ...Object.keys(item.after)])) {
      if (item.skipped.includes(path)) continue;
      const a = item.before[path], b = item.after[path]; if (equal(a, b)) continue;
      const before = a ? await this.content(a) : undefined, after = b ? await this.content(b) : undefined;
      const binary = [before, after].some(bytes => bytes && (bytes.includes(0) || !isUtf8(bytes)));
      const beforeText = !binary ? before?.toString('utf8') : undefined, afterText = !binary ? after?.toString('utf8') : undefined;
      changes.push({ path, kind: !a ? 'added' : !b ? 'deleted' : 'modified', binary, restored: item.restored.includes(path),
        truncated: (beforeText?.length ?? 0) > 40_000 || (afterText?.length ?? 0) > 40_000,
        ...(a ? { beforeMode: a.mode } : {}), ...(b ? { afterMode: b.mode } : {}),
        ...(beforeText !== undefined ? { before: beforeText.slice(0, 40_000) } : {}), ...(afterText !== undefined ? { after: afterText.slice(0, 40_000) } : {}) });
    }
    return { checkpoint: summary(item), changes, skipped: item.skipped };
  }
  async restore(id: string, paths: string[], confirmed: boolean) {
    if (!confirmed || !paths.length || paths.length > 2000) throw new Error('Select files, review the changes and explicitly confirm restoration.');
    await this.init();
    return this.exclusive(async check => {
      if ((await this.leases()).length) throw new Error('Finish or stop all tasks in this repository before restoring.');
      const item = await this.load(id);
      if (!item.after || item.overlap) throw new Error('An incomplete or overlapping checkpoint cannot be safely restored.');
      const changes = (await this.review(id)).changes;
      for (const name of new Set(paths)) {
        if (!changes.some(change => change.path === name && !change.restored)) throw new Error('Select only unrestored files from this checkpoint.');
        if (!equal((await this.file(name))?.state, item.after[name])) throw new Error(name + ' changed after this task. Nothing was restored.');
      }
      for (const name of new Set(paths)) {
        check();
        const path = await this.path(name); const before = item.before[name];
        if (!equal((await this.file(name))?.state, item.after[name])) throw new Error(name + ' changed during restoration. Remaining files were not restored.');
        if (!before) await rm(path);
        else {
          await mkdir(dirname(path), { recursive: true }); await this.path(name);
          const temp = path + '.jarvis-' + randomUUID();
          try { await writeFile(temp, await this.content(before), { flag: 'wx', mode: before.mode }); await chmod(temp, before.mode); check(); await rename(temp, path); }
          finally { await rm(temp, { force: true }); }
        }
        item.restored.push(name); await this.save(item);
      }
    });
  }
}
