import { lock } from 'proper-lockfile';
import { createHash, randomUUID } from 'node:crypto';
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
  const options = { cwd, timeout: 10_000, maxBuffer: 2_000_000 };
  try { return await exec('safe-git', args, options); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return exec('git', args, options); }
}
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const fileSchema = z.object({ bytes: z.string().max(1_400_000), hash: z.string().regex(/^[a-f0-9]{64}$/), mode: z.number().int().min(0).max(511) });
type FileState = z.infer<typeof fileSchema>;
type Tree = Record<string, FileState>;
const recordSchema = z.object({
  id: z.string().uuid(), label: z.string().max(160), createdAt: z.number(), root: z.string(), epoch: z.number().int(),
  before: z.record(z.string(), fileSchema), after: z.record(z.string(), fileSchema).optional(),
  skipped: z.array(z.string()), limited: z.boolean().default(false), overlap: z.boolean(), restored: z.array(z.string()).default([]),
});
type SavedCheckpoint = z.infer<typeof recordSchema>;
export interface CheckpointSummary { id: string; label: string; createdAt: number; complete: boolean; overlap: boolean; skipped: number; limited?: boolean }
export interface CheckpointChange { path: string; kind: 'added' | 'deleted' | 'modified'; before?: string; after?: string; binary: boolean; restored: boolean }
export interface CheckpointReview { checkpoint: CheckpointSummary; changes: CheckpointChange[]; skipped: string[] }
export interface CheckpointRun { id: string; coverage: { captured: number; excluded: number; limited: boolean }; finish(): Promise<void> }
const summary = (item: SavedCheckpoint): CheckpointSummary => ({ id: item.id, label: item.label, createdAt: item.createdAt, complete: !!item.after, overlap: item.overlap, skipped: item.skipped.length, ...(item.limited ? { limited: true } : {}) });
const secret = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|credentials(?:\.json)?|id_(?:rsa|ed25519)|[^/]*\.(?:pem|key|p12|pfx))$/i;
const safeName = (name: string) => name.length > 0 && !isAbsolute(name) && !/[\\:\0]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..');
// Prefer source/configuration over documentation and binary assets within a bounded snapshot.
const priority = (name: string) => /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|mp[34]|ogg|wav|woff2?|ttf|bin)$/i.test(name) ? 2
  : /\.(?:[cm]?[jt]sx?|py|go|rs|java|c|h|cpp|hpp|cs|rb|php|sh|sql|css|scss|html|vue|svelte|json|ya?ml|toml)$/i.test(name) ? 0 : 1;
const equal = (a?: FileState, b?: FileState) => a?.hash === b?.hash && a?.mode === b?.mode;

/** Snapshots never modify project Git history. Shared leases protect restores across local hosts. */
export class Checkpoints {
  private root = '';
  private directory = '';
  private shared = '';
  constructor(private readonly cwd: string, private readonly storage: string, private readonly lockRoot = join(homedir(), '.cache', 'jarvis-checkpoint-locks')) {}
  private async init() {
    this.root = await realpath(this.cwd);
    const key = hash(this.root);
    this.directory = join(this.storage, 'checkpoints', key);
    let repo = this.root;
    try { repo = await realpath((await git(this.root, ['rev-parse', '--show-toplevel'])).stdout.trim()); }
    catch (error) { if (!String((error as { stderr?: string }).stderr).includes('not a git repository')) throw error; }
    this.shared = join(this.lockRoot, hash(repo));
    for (const path of [this.directory, this.shared]) await mkdir(path, { recursive: true, mode: 0o700 });
  }
  private async gitFiles(): Promise<string[] | undefined> {
    try {
      const { stdout } = await git(this.root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
      return [...new Set(stdout.split('\0').filter(Boolean))];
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
  private async file(name: string): Promise<FileState | undefined> {
    const path = await this.path(name);
    const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (!info) return undefined;
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Only regular files can be checkpointed.');
    if (info.size > 1_000_000) throw new Error('File exceeds the 1 MB checkpoint limit.');
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const bytes = await handle.readFile();
      if (bytes.length > 1_000_000) throw new Error('File grew beyond the checkpoint limit.');
      return { bytes: bytes.toString('base64'), hash: hash(bytes), mode: info.mode & 0o777 };
    } finally { await handle.close(); }
  }
  private async tree(extra: string[] = []) {
    const names = await this.gitFiles();
    if (!names) return undefined;
    const all = [...new Set([...names, ...extra])].sort((a, b) => priority(a) - priority(b) || (a < b ? -1 : a > b ? 1 : 0));
    const files: Tree = Object.create(null); const skipped: string[] = []; let size = 0; let count = 0; let limited = false;
    for (const name of all) {
      if (!safeName(name) || secret.test(name)) { skipped.push(name); continue; }
      if (count >= 2000) { skipped.push(name); limited = true; continue; }
      try {
        const item = await this.file(name);
        if (item) {
          const bytes = Buffer.byteLength(item.bytes, 'base64');
          if (size + bytes > 10_000_000) { skipped.push(name); limited = true; continue; }
          files[name] = item; size += bytes; count++;
        }
      } catch (error) {
        if (error instanceof Error && /symlink|regular files|1 MB/.test(error.message)) { skipped.push(name); continue; }
        throw error;
      }
    }
    return { files, skipped, limited };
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
      if (!safeName(name) || secret.test(name) || hash(Buffer.from(file.bytes, 'base64')) !== file.hash) throw new Error('Checkpoint integrity check failed.');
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
      retries: { retries: 25, minTimeout: 100, maxTimeout: 250 }, onCompromised: error => { compromised = error; } });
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
      let finished = false;
      const coverage = { captured: Object.keys(tree.files).length, excluded: tree.skipped.length, limited: tree.limited };
      return { id: item.id, coverage, finish: async () => {
        if (finished) return; finished = true;
        try {
          const after = await this.tree(Object.keys(item.before)); if (!after) throw new Error('Repository disappeared during the task.');
          item.limited ||= after.limited;
          item.after = after.files; item.skipped = [...new Set([...item.skipped, ...after.skipped])];
          item.overlap ||= await this.epoch() !== epoch;
          await this.save(item);
        } finally { await rm(lease, { force: true }); }
        // Bound inactive snapshots, including baselines orphaned by a crashed process.
        await this.exclusive(async () => {
          const active = await this.leases();
          const old = (await this.list()).filter(row => !active.includes('run-' + row.id)).slice(10);
          for (const row of old) await rm(join(this.directory, row.id + '.json'), { force: true });
        });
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
      const before = a ? Buffer.from(a.bytes, 'base64') : undefined, after = b ? Buffer.from(b.bytes, 'base64') : undefined;
      const binary = !!before?.includes(0) || !!after?.includes(0);
      changes.push({ path, kind: !a ? 'added' : !b ? 'deleted' : 'modified', binary, restored: item.restored.includes(path),
        ...(!binary && before ? { before: before.toString('utf8').slice(0, 40_000) } : {}), ...(!binary && after ? { after: after.toString('utf8').slice(0, 40_000) } : {}) });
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
        if (!equal(await this.file(name), item.after[name])) throw new Error(name + ' changed after this task. Nothing was restored.');
      }
      for (const name of new Set(paths)) {
        check();
        const path = await this.path(name); const before = item.before[name];
        if (!equal(await this.file(name), item.after[name])) throw new Error(name + ' changed during restoration. Remaining files were not restored.');
        if (!before) await rm(path);
        else {
          await mkdir(dirname(path), { recursive: true }); await this.path(name);
          const temp = path + '.jarvis-' + randomUUID();
          try { await writeFile(temp, Buffer.from(before.bytes, 'base64'), { flag: 'wx', mode: before.mode }); await chmod(temp, before.mode); check(); await rename(temp, path); }
          finally { await rm(temp, { force: true }); }
        }
        item.restored.push(name); await this.save(item);
      }
    });
  }
}
