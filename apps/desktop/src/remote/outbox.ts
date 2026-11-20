import { randomBytes } from 'node:crypto';
import type { DesktopState } from '../platform.js';
import type { JsonFile } from '../store.js';
import { quiet, quietEnd } from './schedule.js';

export interface Owner { userId: string; chatId: string }
/**
 * queued: waiting for its next attempt. sent: the destination acknowledged it (receipt when one was given).
 * failed: definite refusals exhausted the retries. uncertain: the last attempt may have arrived; never claimed as sent.
 */
export type DeliveryState = 'queued' | 'sent' | 'failed' | 'uncertain' | 'discarded';
export interface Delivery {
  id: string; source: string; runId?: string; owner: Owner;
  /** "telegram" or "email:<address>". */
  destination: string;
  subject: string; text?: string; length: number;
  state: DeliveryState; attempts: number; createdAt: number; nextAt: number;
  sentAt?: number; lastError?: string; receipt?: string; possibleDuplicate?: boolean; digest?: number;
}
/**
 * uncertain: the destination may have received it. blocked: the destination is unavailable right now (offline,
 * pairing changed, address no longer verified); the delivery waits without spending an attempt.
 */
export class DeliveryError extends Error {
  /** rejected: retrying cannot help (for example an address that is no longer verified), so it fails at once. */
  constructor(message: string, readonly kind: 'failed' | 'uncertain' | 'blocked' | 'rejected' = 'failed') { super(message); }
}
export type Send = (delivery: { destination: string; owner: Owner; subject: string; text: string }) => Promise<string | undefined>;
export interface Quiet { from: string; to: string; tz: string }
interface OutboxHost {
  state: JsonFile<DesktopState>; send: Send; now?(): number;
  quiet?(owner: Owner): Quiet | undefined;
  changed?(): void;
}

export const BACKOFF = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000];
export const MAX_ATTEMPTS = BACKOFF.length;
const KEEP = 200; const RETAIN_MS = 14 * 86_400_000; const MAX_TEXT = 60_000;
/** A destination unavailable for this long fails, so its report surfaces as a decision instead of waiting forever. */
export const MAX_BLOCKED_MS = 7 * 86_400_000;
const DUPLICATE = 'Possible duplicate: an earlier attempt may already have arrived.\n\n';
const same = (a: Owner, b: Owner) => a.userId === b.userId && a.chatId === b.chatId;

/** A durable per-destination outbox. Each destination succeeds or fails on its own; nothing claims exactly-once delivery. */
export class Outbox {
  private flushing = false;
  private readonly now: () => number;
  constructor(private readonly host: OutboxHost) { this.now = host.now ?? Date.now; }
  private all(): Delivery[] {
    const data = this.host.state.data.global.jobOutbox;
    if (!Array.isArray(data)) { this.host.state.data.global.jobOutbox = []; return this.host.state.data.global.jobOutbox as Delivery[]; }
    return (data as Delivery[]).filter(item => !!item && typeof item.id === 'string' && typeof item.destination === 'string' && typeof item.owner?.userId === 'string' && typeof item.owner?.chatId === 'string');
  }
  list(owner?: Owner): Delivery[] { return this.all().filter(item => !owner || same(item.owner, owner)); }
  forRun(runId: string): Delivery[] { return this.all().filter(item => item.runId === runId); }
  get pending() { return this.all().some(item => item.state === 'queued'); }

  enqueue(input: { source: string; runId?: string; owner: Owner; destinations: string[]; subject: string; text: string }): Delivery[] {
    const now = this.now();
    const created = [...new Set(input.destinations)].map(destination => ({
      id: randomBytes(5).toString('hex'), source: input.source, ...(input.runId ? { runId: input.runId } : {}), owner: { userId: input.owner.userId, chatId: input.owner.chatId },
      destination, subject: input.subject.slice(0, 200), text: input.text.slice(0, MAX_TEXT), length: input.text.length,
      state: 'queued' as const, attempts: 0, createdAt: now, nextAt: now,
    }));
    this.host.state.data.global.jobOutbox = this.prune([...this.all(), ...created]);
    return created;
  }
  private prune(items: Delivery[]): Delivery[] {
    const now = this.now();
    const kept = items.filter(item => item.state === 'queued' || now - (item.sentAt ?? item.createdAt) < RETAIN_MS);
    // Over the limit, finished entries go first, oldest first; queued work is never dropped silently.
    while (kept.length > KEEP) { const index = kept.findIndex(item => item.state !== 'queued'); if (index < 0) break; kept.splice(index, 1); }
    return kept;
  }
  private find(id: string, owner: Owner) {
    const item = this.all().find(entry => entry.id === id && same(entry.owner, owner));
    if (!item) throw new Error('No such delivery. Use /decisions to list failed reports.');
    return item;
  }
  /** Manual retry after a failure or an uncertain result: a fresh set of attempts, marked as a possible duplicate when uncertain. */
  async retry(id: string, owner: Owner) {
    const item = this.find(id, owner);
    if (item.state !== 'failed' && item.state !== 'uncertain') throw new Error('Only failed or uncertain deliveries can be retried.');
    if (item.text === undefined) throw new Error('This report text is no longer stored.');
    if (item.state === 'uncertain') item.possibleDuplicate = true;
    item.state = 'queued'; item.attempts = 0; item.nextAt = this.now(); delete item.lastError;
    await this.save();
  }
  async discard(id: string, owner: Owner) {
    const item = this.find(id, owner);
    if (item.state === 'sent') throw new Error('That report was already delivered.');
    item.state = 'discarded'; delete item.text; await this.save();
  }
  /** Forget everything queued for a source (a removed job or mission). Already delivered history is kept. */
  async drop(source: string) {
    for (const item of this.all()) if (item.source === source && item.state === 'queued') { item.state = 'discarded'; delete item.text; }
    await this.save();
  }
  private async save() { try { await this.host.state.save(); } finally { this.host.changed?.(); } }

  /** Attempts every due delivery. Several due reports for one destination during or after quiet hours become one digest. */
  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const now = this.now();
      const due = this.all().filter(item => item.state === 'queued' && item.nextAt <= now);
      // Nothing due: no write, so an idle host does not rewrite its state file every tick.
      if (!due.length) return;
      const groups = new Map<string, Delivery[]>();
      for (const item of due) {
        const window = this.host.quiet?.(item.owner);
        if (window && quiet(now, window)) { item.nextAt = quietEnd(now, window); continue; }
        const key = JSON.stringify([item.owner.userId, item.owner.chatId, item.destination]);
        groups.set(key, [...(groups.get(key) ?? []), item]);
      }
      for (const group of groups.values()) await this.deliver(group);
      await this.save();
    } finally { this.flushing = false; }
  }
  private async deliver(group: Delivery[]) {
    const first = group[0]!;
    const body = (item: Delivery) => `${item.possibleDuplicate ? DUPLICATE : ''}${item.text ?? ''}`;
    const digest = group.length > 1;
    const subject = digest ? `Jarvis digest: ${group.length} reports` : first.subject;
    const text = digest ? [`Jarvis digest: ${group.length} reports`, ...group.map(item => `── ${item.subject} ──\n${body(item)}`)].join('\n\n') : body(first);
    try {
      const receipt = await this.host.send({ destination: first.destination, owner: first.owner, subject, text });
      const sentAt = this.now();
      for (const item of group) {
        item.state = 'sent'; item.sentAt = sentAt; item.attempts++; delete item.text; delete item.lastError;
        if (receipt) item.receipt = receipt.slice(0, 200);
        if (digest) item.digest = group.length;
      }
    } catch (error) {
      const failure = error instanceof DeliveryError ? error : new DeliveryError(error instanceof Error ? error.message : String(error), 'uncertain');
      for (const item of group) {
        item.lastError = failure.message.slice(0, 300);
        if (failure.kind === 'blocked' && this.now() - item.createdAt < MAX_BLOCKED_MS) { item.nextAt = this.now() + 60_000; continue; }
        if (failure.kind === 'blocked' || failure.kind === 'rejected') { item.state = 'failed'; continue; }
        item.attempts++;
        if (failure.kind === 'uncertain') item.possibleDuplicate = true;
        if (item.attempts >= MAX_ATTEMPTS) item.state = failure.kind === 'uncertain' ? 'uncertain' : 'failed';
        else item.nextAt = this.now() + BACKOFF[item.attempts - 1]!;
      }
    }
  }
}
