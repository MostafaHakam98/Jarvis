import type { AgentId, Usage } from '../../../vscode/src/agents/types.js';

/**
 * The quota governor: what each provider last reported about its plan windows, and until when it is out. Pure, so
 * Autopilot and its tests share one policy.
 * - A provider is out when a usage limit refused a turn (until its reset, or a backoff when the reset is unknown), or when
 *   any window it reported is at or above (100 - reserve) percent, which keeps that share of the plan for you.
 * - Windows report resetsAt in epoch seconds; limit errors report epoch milliseconds.
 */
export interface QuotaRecord { at: number; windows?: { label: string; usedPercent: number; resetsAt?: number }[]; limitedUntil?: number; strikes?: number }
export type QuotaBook = Partial<Record<AgentId, QuotaRecord>>;
const MINUTE = 60_000;
/** Unknown reset: wait 20 minutes, doubling per consecutive refusal, at most 4 hours. */
export function backoff(strikes: number) { return Math.min(20 * MINUTE * 2 ** Math.max(0, strikes - 1), 240 * MINUTE); }

export function observe(book: QuotaBook, agent: AgentId, usage: Usage | undefined, now: number) {
  if (!usage?.windows?.length) return;
  const record = (book[agent] ??= { at: now });
  record.at = now; record.windows = usage.windows.map(window => ({ label: window.label, usedPercent: window.usedPercent, ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}) }));
  // A successful turn after a refusal means the limit lifted early.
  if (record.limitedUntil && record.limitedUntil <= now) { delete record.limitedUntil; delete record.strikes; }
}
/** A turn was refused for quota. Returns when to try this provider again. */
export function refused(book: QuotaBook, agent: AgentId, resetsAt: number | undefined, now: number): number {
  const record = (book[agent] ??= { at: now });
  record.strikes = (record.strikes ?? 0) + 1;
  record.limitedUntil = resetsAt && resetsAt > now ? resetsAt + MINUTE : now + backoff(record.strikes);
  return record.limitedUntil;
}
/** A successful turn clears the refusal streak. */
export function succeeded(book: QuotaBook, agent: AgentId) { const record = book[agent]; if (record) { delete record.strikes; delete record.limitedUntil; } }
/** Until when this provider should not start new work, or undefined when it may. */
export function outUntil(book: QuotaBook, agent: AgentId, reserve: number, now: number): number | undefined {
  const record = book[agent]; if (!record) return undefined;
  if (record.limitedUntil && record.limitedUntil > now) return record.limitedUntil;
  const ceiling = 100 - Math.min(Math.max(reserve, 0), 50);
  const full = (record.windows ?? []).filter(window => window.usedPercent >= ceiling && (!window.resetsAt || window.resetsAt * 1000 > now));
  if (!full.length) return undefined;
  // A full window without a reset time is trusted for an hour after it was reported.
  return Math.max(...full.map(window => window.resetsAt ? window.resetsAt * 1000 : record.at + 60 * MINUTE));
}
/** The provider for the next unit of work: the primary when it has quota, else the first fallback that does, else wait. */
export function choose(book: QuotaBook, primary: AgentId, fallbacks: AgentId[], reserve: number, now: number): { agent: AgentId; until?: never } | { agent?: never; until: number } {
  const order = [primary, ...fallbacks.filter(agent => agent !== primary)];
  const free = order.find(agent => outUntil(book, agent, reserve, now) === undefined);
  if (free) return { agent: free };
  return { until: Math.min(...order.map(agent => outUntil(book, agent, reserve, now)!)) };
}
/** One line per provider for the view and reports: "claude 92% (resets 14:00)" or "codex out until 15:20". */
export function quotaLines(book: QuotaBook, agents: AgentId[], reserve: number, now: number): { agent: AgentId; text: string; out: boolean }[] {
  return agents.map(agent => {
    const record = book[agent]; const until = outUntil(book, agent, reserve, now);
    const busiest = record?.windows?.length ? record.windows.reduce((a, b) => b.usedPercent > a.usedPercent ? b : a) : undefined;
    const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const text = until ? `out until ${time(until)}` : busiest ? `${Math.round(busiest.usedPercent)}% of ${busiest.label}` : 'no usage reported yet';
    return { agent, text, out: !!until };
  });
}
