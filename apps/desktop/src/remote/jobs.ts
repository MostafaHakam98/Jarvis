import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { DecisionItem, MissionItem, RoutineItem } from '../../../vscode/src/protocol.js';
import type { DesktopState } from '../platform.js';
import type { JsonFile } from '../store.js';
import { validAddress } from './email.js';
import { OPTION_LABEL, type Mission } from './missions.js';
import type { Delivery, Outbox, Owner, Quiet } from './outbox.js';
import type { Routine, RunRecord } from './routines.js';
import { at, describeSchedule, hostZone, parseClock, upcoming, validZone } from './schedule.js';

const key = (owner: Owner) => JSON.stringify([owner.userId, owner.chatId]);
const same = (a: Owner, b: Owner) => a.userId === b.userId && a.chatId === b.chatId;
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const took = (ms: number) => ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m`;

/** Per-owner job preferences: the default timezone for calendar schedules and quiet hours for deliveries. */
export class JobSettings {
  constructor(private readonly state: JsonFile<DesktopState>) {}
  private all(): Record<string, { timezone?: string; quiet?: { from: string; to: string } }> {
    const data = this.state.data.global.jobPreferences;
    if (!data || typeof data !== 'object' || Array.isArray(data)) this.state.data.global.jobPreferences = {};
    return this.state.data.global.jobPreferences as Record<string, { timezone?: string; quiet?: { from: string; to: string } }>;
  }
  zone(owner: Owner): string { const zone = this.all()[key(owner)]?.timezone; return zone && validZone(zone) ? zone : hostZone(); }
  quiet(owner: Owner): Quiet | undefined { const quiet = this.all()[key(owner)]?.quiet; return quiet ? { ...quiet, tz: this.zone(owner) } : undefined; }
  quietText(owner: Owner): string | undefined { const quiet = this.all()[key(owner)]?.quiet; return quiet ? `${quiet.from}-${quiet.to}` : undefined; }
  async setZone(owner: Owner, zone: string) {
    const value = /^utc$/i.test(zone) ? 'UTC' : zone;
    if (!validZone(value)) throw new Error('Use an IANA timezone such as Africa/Cairo, Europe/London or UTC.');
    (this.all()[key(owner)] ??= {}).timezone = value; await this.state.save(); return value;
  }
  async setQuiet(owner: Owner, text: string) {
    const entry = (this.all()[key(owner)] ??= {});
    if (/^off$/i.test(text)) { delete entry.quiet; await this.state.save(); return undefined; }
    const [from, to] = text.split('-').map(part => parseClock(part.trim()));
    if (!from || !to || from === to) throw new Error('Use quiet hours such as 22:00-07:00, or off.');
    entry.quiet = { from, to }; await this.state.save(); return `${from}-${to}`;
  }
}

interface Address { owner: Owner; address: string; verified: boolean; code?: string; expiresAt?: number; attempts?: number }
/** Email destinations must be proven: Jarvis mails a one-time code that the owner returns from the paired chat. */
export class EmailAddresses {
  constructor(private readonly state: JsonFile<DesktopState>, private readonly now: () => number = Date.now) {}
  private all(): Address[] {
    const data = this.state.data.global.emailAddresses;
    if (!Array.isArray(data)) { this.state.data.global.emailAddresses = []; return this.state.data.global.emailAddresses as Address[]; }
    return data as Address[];
  }
  list(owner: Owner) { return this.all().filter(item => same(item.owner, owner)).map(item => ({ address: item.address, verified: item.verified })); }
  verified(owner: Owner, address: string) { return this.all().some(item => same(item.owner, owner) && item.address === address && item.verified); }
  /** Returns the code to mail. Addresses compare case-insensitively. */
  async start(owner: Owner, raw: string): Promise<{ address: string; code: string }> {
    const address = raw.trim().toLowerCase();
    if (!validAddress(address)) throw new Error('Use a plain email address such as me@example.com.');
    const mine = this.all().filter(item => same(item.owner, owner));
    if (!mine.some(item => item.address === address) && mine.length >= 5) throw new Error('At most five email addresses. Remove one first.');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const entry = mine.find(item => item.address === address) ?? (() => { const item: Address = { owner: { ...owner }, address, verified: false }; this.all().push(item); return item; })();
    entry.code = createHash('sha256').update(code).digest('hex'); entry.expiresAt = this.now() + 15 * 60_000; entry.attempts = 0;
    await this.state.save(); return { address, code };
  }
  async verify(owner: Owner, code: string): Promise<string> {
    const digest = Buffer.from(createHash('sha256').update(code.trim()).digest('hex'));
    const pending = this.all().filter(item => same(item.owner, owner) && item.code && (item.expiresAt ?? 0) > this.now() && (item.attempts ?? 0) < 5);
    for (const item of pending) item.attempts = (item.attempts ?? 0) + 1;
    const match = pending.find(item => timingSafeEqual(Buffer.from(item.code!), digest));
    if (!match) { await this.state.save(); throw new Error('That code is wrong or expired. Use /email add <address> to send a new one.'); }
    match.verified = true; delete match.code; delete match.expiresAt; delete match.attempts;
    await this.state.save(); return match.address;
  }
  async remove(owner: Owner, raw: string) {
    const address = raw.trim().toLowerCase();
    const before = this.all().length;
    this.state.data.global.emailAddresses = this.all().filter(item => !(same(item.owner, owner) && item.address === address));
    if ((this.state.data.global.emailAddresses as Address[]).length === before) throw new Error('That address is not saved.');
    await this.state.save();
  }
}

/** "telegram", "email" (every verified address) or "email:me@example.com", comma separated. */
export function parseDestinations(text: string, owner: Owner, emails: EmailAddresses): string[] {
  const found: string[] = [];
  for (const token of text.split(',').map(item => item.trim().toLowerCase()).filter(Boolean)) {
    if (token === 'telegram') found.push('telegram');
    else if (token === 'email') {
      const verified = emails.list(owner).filter(item => item.verified);
      if (!verified.length) throw new Error('No verified email address. Use /email add <address> first.');
      found.push(...verified.map(item => `email:${item.address}`));
    } else if (token.startsWith('email:')) {
      const address = token.slice(6);
      if (!emails.verified(owner, address)) throw new Error(`${address} is not verified. Use /email add ${address} first.`);
      found.push(`email:${address}`);
    } else throw new Error('Destinations are telegram, email or email:<verified address>, separated by commas.');
  }
  if (!found.length || found.length > 6) throw new Error('Choose one to six destinations.');
  return [...new Set(found)];
}
export const destinationLabel = (destination: string) => destination === 'telegram' ? 'Telegram' : destination.replace(/^email:/, 'email ');

const RUN_LABEL: Record<RunRecord['status'], string> = { running: 'running', done: 'done', failed: 'failed', stopped: 'stopped', interrupted: 'interrupted', missed: 'missed', unchanged: 'no changes (not sent)' };
export function deliveryText(items: Delivery[]): string {
  return items.map(item => `${destinationLabel(item.destination)} ${item.state === 'sent' ? `sent${item.digest ? ' in a digest' : ''}` : item.state === 'queued' ? (item.attempts ? `retrying (${item.attempts} failed)` : 'queued') : item.state}`).join(', ');
}
export function runLine(run: RunRecord, outbox: Outbox, tz: string, now: number): string {
  const deliveries = deliveryText(outbox.forRun(run.id));
  return `${at(run.startedAt, tz, now - 7 * 86_400_000)} ${run.trigger === 'manual' ? 'manual ' : run.trigger === 'catch-up' ? 'catch-up ' : ''}${RUN_LABEL[run.status]}`
    + `${run.endedAt && run.status !== 'missed' ? ` in ${took(run.endedAt - run.startedAt)}` : ''}${run.missed ? `, ${run.missed} missed` : ''}${run.reason ? ` (${run.reason})` : ''}${deliveries ? ` · ${deliveries}` : ''}`;
}
export function routineLine(task: Routine, now: number): string {
  const zone = 'tz' in task.schedule ? task.schedule.tz : hostZone();
  return `${task.name}: ${task.status === 'running' ? 'running' : task.enabled ? `next ${at(task.nextAt, zone, now)}` : 'paused'}, ${describeSchedule(task.schedule)}, ${task.repository}, ${task.agent}/${task.mode}${task.notify !== 'always' ? `, ${task.notify} only` : ''}`;
}
export function routineDetail(task: Routine, outbox: Outbox, now: number): string {
  const zone = 'tz' in task.schedule ? task.schedule.tz : hostZone();
  const preview = task.enabled ? [task.nextAt, ...upcoming(task.schedule, task.nextAt, 2)].map(value => at(value, zone, now)).join(', ') : 'paused';
  return [`${task.name}: ${describeSchedule(task.schedule)} in ${task.repository}`, `${task.agent}/${task.mode}; ${task.enabled ? 'on' : 'paused'}; ${task.status ?? 'not run yet'}`,
    `Next: ${preview}`, `Reports: ${task.notify}; to ${task.destinations.map(destinationLabel).join(', ')}; catch-up ${task.catchUp}; limit ${task.timeoutMinutes}m`,
    ...(task.runs?.length ? ['Recent runs:', ...task.runs.slice(0, 5).map(run => `- ${runLine(run, outbox, zone, now)}`)] : []), `Task: ${task.prompt}`].join('\n');
}
export function routineItem(task: Routine, outbox: Outbox, now: number): RoutineItem {
  return { name: task.name, repository: task.repository, prompt: task.prompt, every: describeSchedule(task.schedule), agent: task.agent, mode: task.mode,
    enabled: task.enabled, status: task.status ?? 'not run', nextAt: task.nextAt, ...(task.lastAt !== undefined ? { lastAt: task.lastAt } : {}),
    reportPending: outbox.list(task.owner).some(item => item.source === task.name && item.state === 'queued'),
    upcoming: task.enabled ? [task.nextAt, ...upcoming(task.schedule, task.nextAt, 2)] : [], notify: task.notify, catchUp: task.catchUp, destinations: task.destinations, timeoutMinutes: task.timeoutMinutes,
    runs: (task.runs ?? []).slice(0, 6).map(run => ({ id: run.id, trigger: run.trigger, status: run.status, startedAt: run.startedAt, ...(run.endedAt ? { durationMs: run.endedAt - run.startedAt } : {}),
      ...(run.summary ? { summary: run.summary } : {}), ...(run.missed ? { missed: run.missed } : {}), ...(run.reason ? { reason: run.reason } : {}),
      deliveries: outbox.forRun(run.id).map(item => ({ id: item.id, destination: item.destination, state: item.state, attempts: item.attempts, ...(item.receipt ? { receipt: item.receipt } : {}), ...(item.lastError ? { error: item.lastError } : {}), ...(item.state === 'queued' ? { nextAt: item.nextAt } : {}) })) })) };
}
export function missionDecision(mission: Mission): DecisionItem | undefined {
  const decision = mission.decision; if (!decision) return undefined;
  return { id: decision.id, mission: mission.name, kind: decision.kind, text: decision.text, createdAt: decision.createdAt, options: decision.options.map(value => ({ value, label: OPTION_LABEL[value] })) };
}
export function deliveryDecision(item: Delivery): DecisionItem {
  return { id: item.id, delivery: item.id, kind: 'delivery', createdAt: item.createdAt,
    text: `Report "${item.subject}" to ${destinationLabel(item.destination)} ${item.state === 'uncertain' ? 'may or may not have arrived' : 'failed'} after ${item.attempts} attempts${item.lastError ? `: ${item.lastError}` : ''}.`,
    options: [...(item.text !== undefined ? [{ value: 'retry' as const, label: 'Retry' }] : []), { value: 'discard' as const, label: 'Discard' }] };
}
export function missionItem(mission: Mission): MissionItem {
  const decision = missionDecision(mission);
  return { name: mission.name, repository: mission.repository, objective: mission.objective, acceptance: mission.acceptance, agent: mission.agent, mode: mission.mode, state: mission.state,
    ...(mission.verdict ? { verdict: mission.verdict } : {}), ...(mission.finalVerify ? { finalVerify: mission.finalVerify } : {}),
    usedMinutes: Math.round(mission.usedMs / 60_000), maxMinutes: mission.budget.maxMinutes, updatedAt: mission.updatedAt, ...(decision ? { decision } : {}),
    steps: mission.steps.map(step => ({ id: step.id, title: step.title, state: step.state, checkpoint: step.checkpoint, ...(step.verify ? { verify: step.verify } : {}),
      ...(step.evidence ? { evidence: { command: step.evidence.command, passed: step.evidence.passed, exitCode: step.evidence.exitCode } } : {}) })) };
}
export function missionLine(mission: Mission): string {
  const done = mission.steps.filter(step => ['verified', 'claimed', 'skipped'].includes(step.state)).length;
  return `${mission.name}: ${mission.state}${mission.verdict ? ` (${mission.verdict})` : ''}${mission.steps.length ? `, ${done}/${mission.steps.length} steps` : ''}, ${mission.repository}, ${mission.agent}${mission.decision ? ` · waiting: ${mission.decision.kind} (/decide ${mission.decision.id} …)` : ''}`;
}
export const clipText = clip;
