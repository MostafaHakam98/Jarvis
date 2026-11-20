import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { ActionFailure } from '@jarvis/audio/errors';
import { collect, currentHead, isSmoke, suggestions } from './collect.js';
import { contextPacket, reduce, seenRecord } from './reduce.js';
import { LedgerStore } from './store.js';
import type { CatchupSnapshot, Ledger, ParkUntil, ProjectObservation } from './types.js';

export interface CatchupDeps {
  /** Private directory for the ledger (host profile storage, not the shared speech folder). */
  storage: string;
  /** Jarvis chat archives of this host (platform.storage/chats). */
  archiveRoot: string;
  folder?: { path: string; name: string } | undefined;
  /** Open chats in this window (for the open folder); waiting chats are live owner decisions. */
  live?: () => { waiting: number; busy: number } | undefined;
  /** The host can open another project folder (VS Code: new window; desktop: switch folder). */
  canOpenOther: boolean;
  now?: () => number;
  days?: number;
  home?: string;
  claudeRoot?: string; codexRoot?: string;
  /** The project-catchup skill's selection, offered (not applied) when choosing projects the first time. */
  skillConfig?: string;
}
export interface Packet { project: string; name: string; text: string; current: boolean; archiveId?: string; headChanged?: string }

const MAX_PROJECTS = 100;
const exec = promisify(execFile);
const localDay = (time: number) => { const date = new Date(time); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
const morning = (time: number, days: number) => { const date = new Date(time); date.setDate(date.getDate() + days); date.setHours(7, 0, 0, 0); return date.getTime(); };

/**
 * Catch-up across the projects the user follows. Collection is on demand and deterministic; the ledger only changes
 * on explicit user actions. A snapshot is immutable evidence: acknowledging it stores what it captured, so work that
 * lands while the user reads stays new.
 */
export class CatchupService {
  private readonly store: LedgerStore;
  private readonly snapshots = new Map<string, { snapshot: CatchupSnapshot; observations: ProjectObservation[] }>();
  private running: Promise<CatchupSnapshot> | undefined;
  private owners: Promise<string[]> | undefined;
  private readonly now: () => number;
  private readonly home: string;
  private folderPath: Promise<string | undefined> | undefined;

  constructor(private readonly deps: CatchupDeps) {
    this.store = new LedgerStore(join(deps.storage, 'catchup'));
    this.now = deps.now ?? Date.now;
    this.home = deps.home ?? homedir();
  }
  /** The open folder as a canonical path, the form followed projects are stored in. */
  private folder() { this.folderPath ??= this.deps.folder ? canonical(this.deps.folder.path) : Promise.resolve(undefined); return this.folderPath; }
  private get days() { return this.deps.days ?? 14; }
  private roots() {
    return { claudeRoot: this.deps.claudeRoot ?? process.env.CLAUDE_CONFIG_DIR ?? join(this.home, '.claude'), codexRoot: this.deps.codexRoot ?? process.env.CODEX_HOME ?? join(this.home, '.codex') };
  }
  private async ownerNames() {
    this.owners ??= (async () => {
      const names = [userInfo().username];
      try { names.push(...(await exec('git', ['config', '--global', 'user.name'], { timeout: 3_000 })).stdout.trim().split(/\s+/)); } catch { /* No Git identity. */ }
      return [...new Set(names.filter(name => name.length > 1))];
    })();
    return this.owners;
  }

  /** Opening shows choices on first use, then a fresh review. */
  async open(): Promise<CatchupSnapshot> {
    const ledger = await this.store.read();
    if (!ledger.onboarded && !ledger.projects.length) return this.onboarding(ledger);
    return this.refresh();
  }
  /** Collect again. Concurrent requests share one collection. */
  refresh(): Promise<CatchupSnapshot> {
    this.running ??= this.review().finally(() => { this.running = undefined; });
    return this.running;
  }
  private async review(): Promise<CatchupSnapshot> {
    const ledger = await this.store.read();
    if (!ledger.projects.length) return this.onboarding(ledger);
    const now = this.now();
    const previousHeads = Object.fromEntries(ledger.projects.map(project => [project.id, ledger.seen[project.id]?.head]));
    const folder = await this.folder();
    const live = this.deps.live;
    const { observations, coverage } = await collect(ledger.projects, { now, days: this.days, archiveRoot: this.deps.archiveRoot, ...this.roots(), previousHeads,
      ...(live && folder ? { live: (path: string) => path === folder ? live() : undefined } : {}) });
    const id = randomUUID();
    const snapshot = { ...this.build(id, now, observations, ledger, await this.ownerNames(), folder), coverage };
    this.snapshots.set(id, { snapshot, observations });
    for (const key of [...this.snapshots.keys()].slice(0, -3)) this.snapshots.delete(key);
    return snapshot;
  }
  private build(id: string, now: number, observations: ProjectObservation[], ledger: Ledger, owners: string[], folder: string | undefined): CatchupSnapshot {
    const start = new Date(this.now()); start.setHours(0, 0, 0, 0);
    return reduce(observations, ledger, { id, now, owners, days: this.days, host: hostname(), home: this.home, canOpenOther: this.deps.canOpenOther, today: localDay(this.now()), dayStart: start.getTime(),
      ...(folder ? { folder } : {}) });
  }
  /** The same captured evidence, re-read against the changed ledger: acknowledging never re-collects. */
  private async rebuild(id: string, ledger: Ledger): Promise<CatchupSnapshot> {
    const held = this.snapshots.get(id);
    if (!held) return this.refresh();
    const snapshot = { ...this.build(id, held.snapshot.capturedAt, held.observations, ledger, await this.ownerNames(), await this.folder()), coverage: held.snapshot.coverage };
    this.snapshots.set(id, { snapshot, observations: held.observations });
    return snapshot;
  }
  private async onboarding(ledger: Ledger): Promise<CatchupSnapshot> {
    const followed = new Set(ledger.projects.map(project => project.path));
    const folder = await this.folder();
    const current = folder && this.deps.folder && !isSmoke(folder) ? { path: folder, name: this.deps.folder.name } : undefined;
    const imported: { path: string; name: string }[] = [];
    try {
      const config = JSON.parse(await readFile(this.deps.skillConfig ?? join(this.home, '.config/jarvis-catchup/projects.json'), 'utf8'));
      for (const row of Array.isArray(config?.projects) ? config.projects.slice(0, 30) : []) {
        if (typeof row?.path !== 'string') continue;
        const path = await canonical(row.path);
        if (!isSmoke(path) && path !== current?.path && await isFolder(path)) imported.push({ path, name: typeof row.name === 'string' && row.name.trim() ? row.name.trim().slice(0, 120) : basename(path) });
      }
    } catch { /* No skill selection to offer. */ }
    const skip = new Set([...followed, ...(current ? [current.path] : []), ...imported.map(item => item.path)]);
    const offered = await suggestions({ now: this.now(), days: this.days, home: this.home, ...this.roots() }, skip);
    return { id: 'onboarding', capturedAt: this.now(), host: hostname(), days: this.days, cards: [], also: [], actions: [], order: [], coverage: [],
      counts: { followed: ledger.projects.length, changed: 0, choices: 0, parked: 0, unknown: 0 },
      onboarding: { ...(current ? { current } : {}), suggestions: offered, imported }, ...(folder ? { folder } : {}) };
  }

  async follow(paths: string[]): Promise<CatchupSnapshot> {
    const resolved: { path: string; name: string }[] = [];
    for (const raw of paths) {
      const path = await canonical(raw);
      if (isSmoke(path)) throw new ActionFailure('Test and smoke folders cannot be followed.');
      if (!await isFolder(path)) throw new ActionFailure(`${raw} is not a folder on this computer.`);
      resolved.push({ path, name: basename(path) || path });
    }
    await this.store.update(ledger => {
      for (const item of resolved) {
        if (ledger.projects.some(project => project.path === item.path)) continue;
        if (ledger.projects.length >= MAX_PROJECTS) throw new ActionFailure(`Follow up to ${MAX_PROJECTS} projects.`);
        ledger.projects.push({ id: randomUUID(), path: item.path, name: item.name, addedAt: this.now() });
      }
      ledger.onboarded = true;
    });
    return this.refresh();
  }
  async unfollow(project: string): Promise<CatchupSnapshot> {
    await this.store.update(ledger => {
      ledger.projects = ledger.projects.filter(item => item.id !== project);
      delete ledger.seen[project]; delete ledger.attention[project];
      ledger.onboarded = true;
    });
    return this.refresh();
  }
  /** Projects keep the order the user gives them; it is the tie-breaker inside each attention group. */
  async move(snapshotId: string, project: string, direction: 'up' | 'down'): Promise<CatchupSnapshot> {
    const { ledger } = await this.store.update(ledger => {
      const index = ledger.projects.findIndex(item => item.id === project);
      const target = index + (direction === 'up' ? -1 : 1);
      if (index < 0 || target < 0 || target >= ledger.projects.length) return;
      [ledger.projects[index], ledger.projects[target]] = [ledger.projects[target]!, ledger.projects[index]!];
    });
    return this.rebuild(snapshotId, ledger);
  }
  async edit(snapshotId: string, project: string, fields: { purpose?: string; name?: string }): Promise<CatchupSnapshot> {
    const { ledger } = await this.store.update(ledger => {
      const item = ledger.projects.find(value => value.id === project);
      if (!item) throw new ActionFailure('That project is no longer followed.');
      if (fields.purpose !== undefined) { const purpose = fields.purpose.replace(/\s+/g, ' ').trim().slice(0, 600); if (purpose) item.purpose = purpose; else delete item.purpose; }
      if (fields.name !== undefined && fields.name.trim()) item.name = fields.name.trim().slice(0, 120);
    });
    return this.rebuild(snapshotId, ledger);
  }

  /**
   * Mark exactly these cards of this snapshot seen. Stores the captured fingerprints, never "now"; a newer
   * acknowledgement (from another window) is kept rather than replaced by an older snapshot.
   */
  async acknowledge(snapshotId: string, projects: string[]): Promise<{ snapshot: CatchupSnapshot; acknowledged: string[]; kept: string[] }> {
    const held = this.snapshots.get(snapshotId);
    if (!held) throw new ActionFailure('This review is out of date. Refresh, then mark the cards you read.');
    const { ledger, result } = await this.store.update(ledger => {
      const acknowledged: string[] = []; const kept: string[] = [];
      for (const project of new Set(projects)) {
        const observation = held.observations.find(item => item.id === project);
        if (!observation || !ledger.projects.some(item => item.id === project)) continue;
        const existing = ledger.seen[project];
        if (existing && existing.capturedAt > held.snapshot.capturedAt) { kept.push(project); continue; }
        ledger.seen[project] = seenRecord(observation, held.snapshot.capturedAt);
        acknowledged.push(project);
      }
      return { acknowledged, kept };
    });
    return { snapshot: await this.rebuild(snapshotId, ledger), ...result };
  }
  /** "Start from today": acknowledge every card of this snapshot, previewed and confirmed in the view first. */
  async baseline(snapshotId: string) {
    const held = this.snapshots.get(snapshotId);
    if (!held) throw new ActionFailure('This review is out of date. Refresh first.');
    return this.acknowledge(snapshotId, held.observations.map(item => item.id));
  }
  async finish(snapshotId: string, acknowledged: string[]): Promise<void> {
    await this.store.update(ledger => { ledger.reviews.push({ at: this.now(), snapshot: snapshotId.slice(0, 80), acknowledged: [...new Set(acknowledged)].filter(id => ledger.projects.some(item => item.id === id)) }); });
  }

  async park(snapshotId: string, project: string, until: ParkUntil): Promise<CatchupSnapshot> {
    const held = this.snapshots.get(snapshotId);
    const card = held?.snapshot.cards.find(item => item.id === project);
    if (!held || !card) throw new ActionFailure('This review is out of date. Refresh first.');
    const observation = held.observations.find(item => item.id === project)!;
    const now = this.now();
    const { ledger } = await this.store.update(ledger => {
      const preference = (ledger.attention[project] ??= {});
      const { fingerprint } = seenRecord(observation, held.snapshot.capturedAt);
      preference.parked = { until, at: now, fingerprint, ...(until === 'tomorrow' ? { resumeAt: morning(now, 1) } : until === 'week' ? { resumeAt: morning(now, 7) } : {}) };
      if (preference.pinnedOn) delete preference.pinnedOn;
    });
    return this.rebuild(snapshotId, ledger);
  }
  async unpark(snapshotId: string, project: string) {
    const { ledger } = await this.store.update(ledger => { if (ledger.attention[project]) delete ledger.attention[project]!.parked; });
    return this.rebuild(snapshotId, ledger);
  }
  /** One focus for today. Pinning another project moves the pin. */
  async pin(snapshotId: string, project: string, on: boolean) {
    const today = localDay(this.now());
    const { ledger } = await this.store.update(ledger => {
      for (const [key, value] of Object.entries(ledger.attention)) if (value.pinnedOn && (on || key === project)) delete value.pinnedOn;
      if (on) { const preference = (ledger.attention[project] ??= {}); preference.pinnedOn = today; delete preference.parked; }
    });
    return this.rebuild(snapshotId, ledger);
  }

  /**
   * Tick a receipt's Next or Open item done (or undo it). Only keys that exist in this snapshot's evidence are accepted,
   * so a stale or invented key cannot write to the ledger.
   */
  async done(snapshotId: string, keys: string[], undo = false): Promise<CatchupSnapshot> {
    const held = this.snapshots.get(snapshotId);
    if (!held) throw new ActionFailure('This review is out of date. Refresh first.');
    const known = new Map(held.snapshot.cards.flatMap(card => card.timeline.flatMap(item => item.actions.map(action => [action.key, action.project] as const))));
    const now = this.now();
    const { ledger } = await this.store.update(ledger => {
      const done = (ledger.done ??= {});
      for (const key of keys) {
        const project = known.get(key);
        if (!project) continue;
        if (undo) delete done[key]; else done[key] ??= { at: now, project };
      }
    });
    return this.rebuild(snapshotId, ledger);
  }
  /** Your priority for open actions; unknown keys are dropped. */
  async orderActions(snapshotId: string, keys: string[]): Promise<CatchupSnapshot> {
    const held = this.snapshots.get(snapshotId);
    if (!held) throw new ActionFailure('This review is out of date. Refresh first.');
    const known = new Set(held.snapshot.actions.map(action => action.key));
    const { ledger } = await this.store.update(ledger => {
      const chosen = [...new Set(keys)].filter(key => known.has(key));
      ledger.actionOrder = [...chosen, ...(ledger.actionOrder ?? []).filter(key => !chosen.includes(key))];
    });
    return this.rebuild(snapshotId, ledger);
  }
  /** Board drag within a lane: put a project just before another (or last). */
  async place(snapshotId: string, project: string, before?: string): Promise<CatchupSnapshot> {
    const { ledger } = await this.store.update(ledger => {
      const moving = ledger.projects.find(item => item.id === project);
      if (!moving || project === before) return;
      const rest = ledger.projects.filter(item => item.id !== project);
      const index = before ? rest.findIndex(item => item.id === before) : -1;
      rest.splice(index < 0 ? rest.length : index, 0, moving);
      ledger.projects = rest;
    });
    return this.rebuild(snapshotId, ledger);
  }
  /**
   * Board "Done" drop: tick the project's current actions and mark its card seen, in one step. Each part follows its
   * own rules (known keys only; captured state, never a newer one).
   */
  async clear(snapshotId: string, project: string) {
    const held = this.snapshots.get(snapshotId);
    const card = held?.snapshot.cards.find(item => item.id === project);
    if (!held || !card) throw new ActionFailure('This review is out of date. Refresh first.');
    const keys = (card.timeline[0]?.actions ?? []).map(action => action.key);
    if (keys.length) await this.done(snapshotId, keys);
    return this.acknowledge(snapshotId, [project]);
  }

  /** The draft a resumed chat starts with. HEAD is re-read so a stale snapshot is called out. */
  async packet(snapshotId: string, project: string, receipt?: string): Promise<Packet> {
    const held = this.snapshots.get(snapshotId);
    const observation = held?.observations.find(item => item.id === project);
    const ledger = await this.store.read();
    const followed = ledger.projects.find(item => item.id === project);
    if (!held || !observation || !followed) throw new ActionFailure('This review is out of date. Refresh first.');
    const head = observation.git ? await currentHead(followed.path) : undefined;
    const archiveId = [...observation.sessions].sort((a, b) => b.modifiedAt - a.modifiedAt).find(item => item.archiveId)?.archiveId;
    return { project, name: followed.name, text: contextPacket(followed, observation, held.snapshot.capturedAt, head, receipt), current: await this.folder() === followed.path,
      ...(archiveId ? { archiveId } : {}), ...(head && observation.git?.head && head !== observation.git.head ? { headChanged: head.slice(0, 7) } : {}) };
  }
  async projectPath(project: string) { return (await this.store.read()).projects.find(item => item.id === project)?.path; }
}

async function canonical(path: string) { try { return await realpath(path); } catch { return path; } }
async function isFolder(path: string) { try { return (await stat(path)).isDirectory(); } catch { return false; } }
