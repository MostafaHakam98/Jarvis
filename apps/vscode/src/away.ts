import type { AgentId } from './agents/types.js';
import type { TurnEvent } from '../../desktop/src/turns.js';

export interface AwayCheck { id: string; label: string; level: 'ok' | 'warning' | 'blocked'; detail: string }
export interface AwayTask { id: string; title: string; state: 'working' | 'waiting' | 'queued'; queued: number; agent?: AgentId; local?: boolean }
export interface AwayRoutine { name: string; repository: string; agent: AgentId; enabled: boolean; status: string; nextAt: number; reportPending: boolean }
export interface AwayResult { title: string; outcome: 'done' | 'failed' | 'stopped'; at: number }
export interface AwaySnapshot {
  enabled: boolean; startedAt?: number; checkedAt: number; project: string; host: string;
  checks: AwayCheck[]; tasks: AwayTask[]; routines: AwayRoutine[]; recent: AwayResult[]; deliveryProblem?: string;
}
export interface AwayContext {
  project: string; owner?: string; checks: AwayCheck[]; tasks: AwayTask[]; routines: AwayRoutine[];
}
interface Options {
  host: string; context(): AwayContext; inspect(): Promise<AwayCheck[]>;
  keepAwake?(enabled: boolean): void; changed(snapshot: AwaySnapshot): void;
  send(text: string, owner: string): Promise<void>; now?(): number;
  schedule?(task: () => void, ms: number): () => void;
}
const short = (text: string, max = 100) => text.replace(/[\r\n\t\x00-\x1f]/g, ' ').slice(0, max);
export function awaySummary(snapshot: AwaySnapshot): string {
  const lines = ['Jarvis Away: ' + (snapshot.enabled ? 'on' : 'off'), 'Host: ' + short(snapshot.host), 'Project: ' + short(snapshot.project || 'None')];
  const problems = snapshot.checks.filter(check => check.level !== 'ok');
  lines.push('Attention: ' + (problems.length ? short(problems.map(check => short(check.label) + ': ' + short(check.detail, 160)).join('; '), 600) : 'readiness checks passed'));
  const running = snapshot.tasks.filter(task => task.state !== 'waiting');
  const waiting = snapshot.tasks.filter(task => task.state === 'waiting');
  lines.push('Running / queued: ' + (short(running.map(task => short(task.title, 80) + ' (' + task.state + (task.queued ? ', ' + task.queued + ' queued' : '') + ')').join('; '), 550) || 'none'));
  lines.push('Needs your attention: ' + (short(waiting.map(task => short(task.title, 80)).join('; '), 550) || 'no pending approvals'));
  lines.push('Routines: ' + (short(snapshot.routines.map(task => short(task.name, 40) + ' in ' + short(task.repository, 50) + ': ' + task.status + (task.enabled ? ', enabled' : ', paused') + (task.reportPending ? ', report pending' : '')).join('; '), 600) || 'none'));
  lines.push('Finished this Away session: ' + (snapshot.recent.slice(0, 8).map(item => short(item.title, 70) + ': ' + item.outcome).join('; ') || 'none yet'));
  if (waiting.length) lines.push('Use the existing approval buttons. Full-access or unsupported questions must be answered in Jarvis.');
  return lines.join('\n').slice(0, 3400);
}
/** Session-scoped oversight only. Never changes task permissions or schedules. */
export class AwayMode {
  private active = false;
  private starting = false;
  private lastOwner: string | undefined;
  private disposed = false;
  private generation = 0;
  private owner: string | undefined;
  private startedAt: number | undefined;
  private checks: AwayCheck[] = [];
  private checkedAt = 0;
  private inspectedProject = '';
  private inspection: Promise<void> | undefined;
  private recent: AwayResult[] = [];
  private readonly routineTasks = new Map<string, AwayTask>();
  private readonly routineAsks = new Map<string, Set<string>>();
  private readonly completed = new Set<string>();
  private cancelTimer: (() => void) | undefined;
  private sending = false;
  private delivered = '';
  private deliveryProblem: string | undefined;
  private readonly now: () => number;
  private readonly schedule: NonNullable<Options['schedule']>;
  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
    this.lastOwner = options.context().owner;
    this.schedule = options.schedule ?? ((task, ms) => { const timer = setTimeout(task, ms); timer.unref?.(); return () => clearTimeout(timer); });
  }
  get enabled() { return this.active; }
  private context() {
    const context = this.options.context();
    if (context.owner !== this.lastOwner) { this.lastOwner = context.owner; this.reset(); }
    return context;
  }
  snapshot(): AwaySnapshot {
    const context = this.context();
    return { enabled: this.active, ...(this.startedAt !== undefined ? { startedAt: this.startedAt } : {}), checkedAt: this.checkedAt,
      project: context.project, host: this.options.host, checks: [...context.checks, ...this.checks],
      tasks: [...context.tasks, ...this.routineTasks.values()], routines: context.routines, recent: [...this.recent],
      ...(this.deliveryProblem ? { deliveryProblem: this.deliveryProblem } : {}) };
  }
  async refresh(force = false): Promise<AwaySnapshot> {
    if (this.disposed) return this.snapshot();
    const context = this.context();
    if (this.inspection) { await this.inspection; return this.refresh(force); }
    if (force || this.inspectedProject !== context.project || this.now() - this.checkedAt >= 60_000 || !this.checkedAt) {
      if (!this.inspection) {
        const generation = this.generation;
        this.inspection = (async () => {
          let checks: AwayCheck[];
          try { checks = await this.options.inspect(); }
          catch { checks = [{ id: 'inspection', label: 'Host readiness', level: 'warning', detail: 'Could not verify this host. Refresh and check its settings locally.' }]; }
          if (this.disposed || generation !== this.generation) return;
          this.checks = checks; this.checkedAt = this.now(); this.inspectedProject = context.project;
        })().finally(() => { this.inspection = undefined; });
      }
      await this.inspection;
    }
    const snapshot = this.snapshot(); this.options.changed(snapshot); return snapshot;
  }
  async start(reviewed = false): Promise<AwaySnapshot> {
    if (this.disposed) throw new Error('This Away host is closed.');
    this.context();
    if (this.active) return this.refresh(true);
    if (this.starting) throw new Error('Away readiness checks are already running.');
    this.starting = true;
    try {
      const generation = this.generation;
      const ready = await this.refresh(true);
      if (this.disposed || generation !== this.generation) throw new Error('Away start was canceled. Refresh before trying again.');
      if (ready.checks.some(check => check.level === 'blocked')) throw new Error('Resolve the blocked readiness checks before starting Away mode.');
      if (!reviewed && ready.checks.some(check => check.level === 'warning')) throw new Error('Review the readiness warnings first. On Telegram, use /away on-reviewed to accept them.');
      const owner = this.options.context().owner;
      if (!owner) throw new Error('Pair and connect Telegram before starting Away mode.');
      this.options.keepAwake?.(true);
      this.active = true; this.owner = owner; this.startedAt = this.now(); this.recent = []; this.completed.clear(); this.delivered = ''; this.deliveryProblem = undefined;
      const snapshot = await this.refresh(true);
      if (!this.active || generation !== this.generation) throw new Error('Away start was canceled.');
      if (snapshot.checks.some(check => check.level === 'blocked') || !reviewed && snapshot.checks.some(check => check.level === 'warning')) {
        this.stop(); throw new Error('Readiness changed while starting. Refresh and review the new checks.');
      }
      this.arm(); return snapshot;
    } finally { this.starting = false; }
  }
  stop() {
    this.generation++; this.cancelTimer?.(); this.cancelTimer = undefined;
    const wasActive = this.active; this.active = false; this.owner = undefined;
    if (wasActive) { this.options.keepAwake?.(false); this.options.changed(this.snapshot()); }
  }
  reset() {
    // Clear session metadata before stop publishes its final dashboard state.
    this.recent = []; this.routineTasks.clear(); this.routineAsks.clear(); this.completed.clear();
    this.checks = []; this.checkedAt = 0; this.startedAt = undefined; this.deliveryProblem = undefined; this.delivered = '';
    this.stop();
  }
  observe(event: TurnEvent, routine?: { id: string; name: string; agent: AgentId; owner?: { userId: string; chatId: string } }) {
    if (routine?.owner && JSON.stringify([routine.owner.userId, routine.owner.chatId]) !== this.context().owner) {
      this.endRoutine(routine.id); return;
    }
    if (routine && 'turn' in event && event.turn) {
      const id = 'routine:' + routine.id;
      if (event.type === 'started') { this.routineAsks.set(id, new Set()); this.routineTasks.set(id, { id, title: routine.name, state: 'working', queued: 0, agent: routine.agent }); }
      if (event.type === 'ask') { this.routineAsks.get(id)?.add(event.id); const item = this.routineTasks.get(id); if (item) item.state = 'waiting'; }
      if (event.type === 'askResolved') { this.routineAsks.get(id)?.delete(event.id); const item = this.routineTasks.get(id); if (item) item.state = this.routineAsks.get(id)?.size ? 'waiting' : 'working'; }
      if (event.type === 'finished') this.endRoutine(routine.id);
    }
    if (this.active && event.type === 'finished') {
      const key = (routine?.id ?? event.turn.paneId) + ':' + event.turn.userId;
      if (!this.completed.has(key)) {
        this.completed.add(key); if (this.completed.size > 100) this.completed.delete(this.completed.values().next().value!);
        this.recent.unshift({ title: short(routine?.name ?? event.turn.title), outcome: event.outcome, at: this.now() }); this.recent.length = Math.min(12, this.recent.length);
      }
    }
  }
  endRoutine(id: string) { this.routineTasks.delete('routine:' + id); this.routineAsks.delete('routine:' + id); }
  private arm() {
    if (!this.active || this.disposed || this.cancelTimer) return;
    this.cancelTimer = this.schedule(() => {
      this.cancelTimer = undefined;
      void this.refresh().then(() => this.publish()).catch(() => {}).finally(() => this.arm());
    }, 5000);
  }
  async publish(force = false) {
    const snapshot = this.snapshot(); const owner = this.owner;
    if (!snapshot.enabled || !owner || this.sending || snapshot.checks.some(check => check.id === 'telegram' && check.level !== 'ok')) return;
    const text = awaySummary(snapshot);
    if (!force && text === this.delivered) return;
    const generation = this.generation; this.sending = true;
    try { await this.options.send(text, owner); if (generation === this.generation) { this.delivered = text; this.deliveryProblem = undefined; } }
    catch { if (generation === this.generation) this.deliveryProblem = 'Summary delivery failed; retrying while Away mode is on.'; }
    finally { this.sending = false; }
  }
  dispose() { this.disposed = true; this.stop(); }
}
