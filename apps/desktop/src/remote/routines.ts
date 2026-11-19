import { randomUUID } from 'node:crypto';
import type { AgentId } from '../../../vscode/src/agents/types.js';
import type { DesktopState } from '../platform.js';
import type { JsonFile } from '../store.js';
import type { Pairing } from './bridge.js';

export type RoutineMode = 'ask' | 'auto' | 'plan';
export interface Routine {
  id: string; name: string; repository: string; repositoryPath: string; prompt: string; intervalMs: number; agent: AgentId; mode: RoutineMode;
  owner: Pick<Pairing, 'userId' | 'chatId'>; enabled: boolean; nextAt: number;
  lastAt?: number; status?: 'running' | 'done' | 'failed' | 'stopped' | 'interrupted'; pendingReport?: string;
}
export const interval = (text: string): number | undefined => {
  const match = /^(\d{1,5})(m|h|d)$/.exec(text);
  const value = match ? Number(match[1]) * ({ m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]!] ?? 0) : 0;
  return value >= 60_000 && value <= 30 * 86_400_000 ? value : undefined;
};
export const duration = (ms: number) => ms % 86_400_000 === 0 ? `${ms / 86_400_000}d` : ms % 3_600_000 === 0 ? `${ms / 3_600_000}h` : `${ms / 60_000}m`;
interface RoutineHost {
  state: JsonFile<DesktopState>; pairing(): Pairing | undefined; available(): boolean;
  run(task: Routine, signal: AbortSignal): Promise<string>; report(text: string, owner: Routine['owner']): Promise<void>; now?(): number;
  /** A routine was created, changed, started or finished. */
  changed?(): void;
}
/** One routine at a time. Tasks and undelivered results survive restarts; missed intervals are never replayed in a burst. */
export class Routines {
  private timer: ReturnType<typeof setInterval> | undefined;
  private active: { id: string; abort: AbortController } | undefined;
  private ticking = false;
  get busy() { return !!this.active; }
  private readonly once = new Set<string>();
  private readonly now: () => number;
  constructor(private readonly host: RoutineHost) {
    this.now = host.now ?? Date.now;
    for (const task of this.all()) if (task.status === 'running') { task.status = 'interrupted'; task.nextAt = this.now() + task.intervalMs; }
    void this.host.state.save();
  }
  private all(): Routine[] {
    const data = this.host.state.data.global.remoteRoutines;
    if (!Array.isArray(data)) { this.host.state.data.global.remoteRoutines = []; return []; }
    return data.filter((task): task is Routine => !!task && typeof task.id === 'string' && typeof task.name === 'string'
      && typeof task.repository === 'string' && typeof task.repositoryPath === 'string' && typeof task.prompt === 'string' && task.prompt.length <= 6000
      && Number.isFinite(task.intervalMs) && task.intervalMs >= 60_000 && Number.isFinite(task.nextAt)
      && ['claude', 'codex', 'gemini'].includes(task.agent) && ['ask', 'auto', 'plan'].includes(task.mode)
      && typeof task.owner?.userId === 'string' && typeof task.owner?.chatId === 'string');
  }
  private owned(task: Routine): boolean { const me = this.host.pairing(); return !!me && me.userId === task.owner.userId && me.chatId === task.owner.chatId; }
  list(): Routine[] { return this.all().filter(task => this.owned(task)); }
  find(name: string): Routine { const task = this.list().find(item => item.name === name || item.id === name); if (!task) throw new Error('No such routine. Use /routine list.'); return task; }
  async create(input: Pick<Routine, 'name' | 'repository' | 'repositoryPath' | 'prompt' | 'intervalMs' | 'agent' | 'mode'>): Promise<Routine> {
    const me = this.host.pairing();
    if (!me) throw new Error('Pair your phone first.');
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(input.name)) throw new Error('Use a short routine name containing lowercase letters, numbers and hyphens.');
    if (this.list().some(task => task.name === input.name)) throw new Error('That routine name already exists.');
    if (this.all().length >= 20) throw new Error('At most 20 routines can be saved. Remove an unused one first.');
    if (!input.prompt.trim() || input.prompt.length > 6000 || !Number.isFinite(input.intervalMs) || input.intervalMs < 60_000 || input.intervalMs > 30 * 86_400_000) throw new Error('Use a nonempty task and an interval from 1m to 30d.');
    const task: Routine = { ...input, prompt: input.prompt.trim(), id: randomUUID(), owner: { userId: me.userId, chatId: me.chatId }, enabled: true, nextAt: this.now() };
    this.host.state.data.global.remoteRoutines = [...this.all(), task]; await this.save(); return task;
  }
  async change(name: string, action: 'pause' | 'resume' | 'run' | 'stop' | 'remove'): Promise<void> {
    const task = this.find(name);
    if (action === 'pause' || action === 'stop') task.enabled = false;
    if (action === 'resume') { task.enabled = true; task.nextAt = this.now() + task.intervalMs; }
    if (action === 'run') { if (this.active?.id === task.id || this.once.has(task.id)) throw new Error('That routine is already running or queued.'); this.once.add(task.id); }
    if (action === 'stop' || action === 'remove') { if (this.active?.id === task.id) this.active.abort.abort(); this.once.delete(task.id); }
    if (action === 'remove') this.host.state.data.global.remoteRoutines = this.all().filter(item => item.id !== task.id);
    await this.save();
  }
  async configure(name: string, value: Partial<Pick<Routine, 'agent' | 'mode' | 'intervalMs' | 'prompt'>>): Promise<void> {
    const task = this.find(name);
    if (this.active?.id === task.id) throw new Error('Stop the routine before changing its agent or mode.');
    if (value.intervalMs !== undefined && (!Number.isFinite(value.intervalMs) || value.intervalMs < 60_000 || value.intervalMs > 30 * 86_400_000)) throw new Error('Use an interval from 1m to 30d.');
    if (value.prompt !== undefined && (!value.prompt.trim() || value.prompt.length > 6000)) throw new Error('Use a nonempty task of at most 6000 characters.');
    Object.assign(task, value);
    if (value.prompt !== undefined) task.prompt = value.prompt.trim();
    if (value.intervalMs !== undefined) task.nextAt = this.now() + task.intervalMs;
    await this.save();
  }
  start() { if (!this.timer) { this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 15_000); this.timer.unref(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; this.active?.abort.abort(); this.once.clear(); }
  async pauseAll() { for (const task of this.all()) task.enabled = false; this.stop(); await this.save(); }
  private async save() { try { await this.host.state.save(); } finally { this.host.changed?.(); } }
  async tick(): Promise<void> {
    if (this.ticking || !this.host.available()) return;
    this.ticking = true;
    try {
      for (const task of this.list()) {
        if (!this.owned(task) || !this.host.available()) return;
        if (!task.pendingReport) continue;
        try { await this.host.report(task.pendingReport, task.owner); delete task.pendingReport; await this.save(); } catch { return; }
      }
      const task = this.list().find(item => this.once.has(item.id) || (item.enabled && item.nextAt <= this.now()));
      if (!task) return;
      this.once.delete(task.id);
      const abort = new AbortController(); this.active = { id: task.id, abort };
      task.status = 'running'; task.lastAt = this.now(); task.nextAt = this.now() + task.intervalMs; await this.save();
      try {
        const result = await this.host.run(task, AbortSignal.any([abort.signal, AbortSignal.timeout(30 * 60_000)]));
        task.status = abort.signal.aborted ? 'stopped' : 'done';
        task.pendingReport = `Routine ${task.name} (${task.repository})\n${result}`.slice(0, 60_000);
      } catch (error) {
        task.status = abort.signal.aborted ? 'stopped' : 'failed';
        task.pendingReport = `Routine ${task.name}: ${task.status}. ${error instanceof Error ? error.message : 'The task could not finish.'}`.slice(0, 2000);
      } finally { this.active = undefined; }
      if (task.nextAt <= this.now()) task.nextAt = this.now() + task.intervalMs;
      await this.save();
      if (this.owned(task) && this.all().includes(task) && this.host.available()) {
        try { await this.host.report(task.pendingReport!, task.owner); delete task.pendingReport; await this.save(); } catch { /* Keep the result until Telegram recovers. */ }
      }
    } finally { this.ticking = false; }
  }
}
