import { realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { repositoryIdentity } from '../../../vscode/src/repository-identity.js';
import type { DesktopState } from '../platform.js';
import type { JsonFile } from '../store.js';

export interface RemoteRepository {
  name: string;
  path: string;
  /** The Git identity key (`repositoryIdentity().key`, kind 'git' only) recorded when the path was approved. A path identity is never stored. */
  identity?: string;
}

/** A moved approved repository that the desktop may offer to re-approve at its new folder. */
export interface MovedApproval { name: string; from: string; to: string }

const NAME = /^[a-z0-9][a-z0-9-]{0,49}$/;

/** Whether the approved path still holds the folder it named: a directory whose real path is the path itself. */
function holds(path: string): boolean {
  try { return statSync(path).isDirectory() && realpathSync(path) === path; }
  catch { return false; }
}

/** The Git identity key of a folder, or undefined when it has none (a path identity is never used). */
async function gitKey(path: string): Promise<string | undefined> {
  const identity = await repositoryIdentity(path);
  return identity.kind === 'git' && identity.path === path ? identity.key : undefined;
}

/**
 * Only a desktop action can approve or re-approve a path; Telegram and the phone address these
 * stable names, never arbitrary paths, and can never approve or re-approve one. A moved or changed
 * path is refused until the owner re-approves it on the desktop, which only works when the moved
 * folder carries the Git identity recorded at approval and nothing else is ambiguous.
 */
export class RemoteRepositories {
  constructor(private readonly state: JsonFile<DesktopState>) {}
  list(): RemoteRepository[] {
    const saved = this.state.data.global.remoteRepositories;
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((v): v is RemoteRepository => !!v && typeof v.name === 'string' && NAME.test(v.name) && typeof v.path === 'string')
      .map(repo => {
        if (repo.identity === undefined || typeof repo.identity === 'string') return repo;
        const { identity: _dropped, ...rest } = repo;
        return rest;
      });
  }
  async allow(path: string): Promise<void> {
    const canonical = realpathSync(path);
    if (!statSync(canonical).isDirectory()) throw new Error('Choose a repository folder first.');
    const identity = await gitKey(canonical).catch(() => undefined);
    // Git ran asynchronously: read the list afterwards so a concurrent change is not lost.
    const repositories = this.list();
    const existing = repositories.find(repo => repo.path === canonical);
    if (existing) {
      if (existing.identity !== undefined || identity === undefined) return;
      this.state.data.global.remoteRepositories = repositories.map(repo => repo === existing ? { ...repo, identity } : repo);
      await this.state.save();
      return;
    }
    const base = basename(canonical).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'repository';
    let name = base; let suffix = 1;
    while (repositories.some(repo => repo.name === name)) name = `${base}-${++suffix}`;
    this.state.data.global.remoteRepositories = [...repositories, { name, path: canonical, ...(identity === undefined ? {} : { identity }) }];
    await this.state.save();
  }
  /**
   * Record a Git identity on approvals made before identities existed. Only an entry whose path still
   * holds its folder is identified; a moved or vanished entry and an existing identity are never touched.
   * Saves once, only if something changed. Never throws.
   */
  async recordIdentities(): Promise<boolean> {
    try {
      const found = new Map<string, string>();
      for (const repo of this.list()) {
        if (repo.identity !== undefined || !holds(repo.path)) continue;
        const key = await gitKey(repo.path).catch(() => undefined);
        if (key !== undefined) found.set(`${repo.name}\0${repo.path}`, key);
      }
      if (!found.size) return false;
      let changed = false;
      const repositories = this.list().map(repo => {
        const key = found.get(`${repo.name}\0${repo.path}`);
        if (key === undefined || repo.identity !== undefined || !holds(repo.path)) return repo;
        changed = true;
        return { ...repo, identity: key };
      });
      if (!changed) return false;
      this.state.data.global.remoteRepositories = repositories;
      await this.state.save();
      return true;
    } catch {
      return false;
    }
  }
  /**
   * The approval that a folder can take over because the approved repository moved there: exactly one
   * approved entry must carry the folder's Git identity and a stale path (gone, or no longer the real
   * path of a directory). A folder that is already approved, has no Git identity, matches no entry,
   * matches only legacy entries without an identity, or matches several stale entries gets no offer.
   * An old path that still holds a directory (a live linked worktree or a second clone) is not stale.
   */
  /** Whether some approved entry with a Git identity no longer holds its folder: only then can any folder get a re-approval offer. Runs no Git. */
  hasStale(): boolean {
    return this.list().some(repo => repo.identity !== undefined && !holds(repo.path));
  }
  async movedApproval(folder: string): Promise<MovedApproval | undefined> {
    return (await this.findMoved(folder))?.offer;
  }
  /**
   * Re-approve a moved repository at its new folder, from a desktop action only. Everything is checked
   * again here and no earlier offer is trusted: the offer for this folder must name exactly this entry.
   * Only that entry's path changes; its name, identity and place in the list are kept.
   */
  async reapprove(name: string, folder: string): Promise<RemoteRepository> {
    const moved = await this.findMoved(folder);
    const refuse = () => new Error(`Cannot re-approve ${name} at ${folder}: it is not the moved folder of that approved repository. Approve the folder in Connections instead.`);
    if (!moved || moved.offer.name !== name) throw refuse();
    const { offer, key } = moved;
    // Git ran asynchronously: check the current list again before changing it.
    const repositories = this.list();
    const entry = repositories.find(repo => repo.name === name);
    if (!entry || entry.path !== offer.from || entry.identity !== key || holds(entry.path) || repositories.some(repo => repo.path === offer.to)
      || repositories.filter(repo => repo.identity === key && !holds(repo.path)).length !== 1) throw refuse();
    const updated: RemoteRepository = { ...entry, path: offer.to };
    this.state.data.global.remoteRepositories = repositories.map(repo => repo === entry ? updated : repo);
    await this.state.save();
    return updated;
  }
  async remove(name: string): Promise<void> {
    this.state.data.global.remoteRepositories = this.list().filter(repo => repo.name !== name);
    await this.state.save();
  }
  resolve(name: string): RemoteRepository {
    const repo = this.list().find(item => item.name === name);
    if (!repo) throw new Error('Repository not approved. Use Settings on the desktop to allow the current folder, then check /folders.');
    if (!holds(repo.path)) throw new Error('The approved repository moved or changed. Open the moved folder on the desktop and re-approve it in Connections.');
    return repo;
  }
  private async findMoved(folder: string): Promise<{ offer: MovedApproval; key: string } | undefined> {
    let canonical: string;
    try {
      canonical = realpathSync(folder);
      if (!statSync(canonical).isDirectory()) return undefined;
    } catch { return undefined; }
    if (this.list().some(repo => repo.path === canonical)) return undefined;
    const key = await gitKey(canonical).catch(() => undefined);
    if (key === undefined) return undefined;
    const repositories = this.list();
    if (repositories.some(repo => repo.path === canonical)) return undefined;
    const stale = repositories.filter(repo => repo.identity === key && !holds(repo.path));
    if (stale.length !== 1) return undefined;
    const [entry] = stale as [RemoteRepository];
    return { offer: { name: entry.name, from: entry.path, to: canonical }, key };
  }
}
