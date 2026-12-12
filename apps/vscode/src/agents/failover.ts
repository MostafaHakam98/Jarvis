import { AGENT_IDS, type AgentId, type Usage } from './types.js';

/**
 * Where work continues when a usage limit refuses a turn: another signed-in account of the same provider first, then the
 * next provider in the configured order. Pure, so chats and their tests share one policy. Autopilot keeps its own
 * provider choice (remote/quota.ts) and only ever sees a limit once every account of its provider is out.
 */
const MINUTE = 60_000;
/** Unknown reset: wait 20 minutes, doubling per consecutive refusal, at most 4 hours. Autopilot's quota governor uses the same. */
export function backoff(strikes: number) { return Math.min(20 * MINUTE * 2 ** Math.max(0, strikes - 1), 240 * MINUTE); }

/** One login of one provider. account is the id in the account registry ("main" is the CLI's own login). */
export interface Target { agent: AgentId; account: string }
export const sameTarget = (a: Target, b: Target) => a.agent === b.agent && a.account === b.account;
const key = (target: Target) => `${target.agent}:${target.account}`;

/** Which logins are out of quota, and until when. Shared by every chat in this host, because the quota belongs to the login. */
export class LimitBook {
  private readonly records = new Map<string, { until: number; strikes: number }>();
  /** A limit refused a turn. Returns when to try this login again. resetsAt: epoch ms, when the provider said. */
  refused(target: Target, resetsAt: number | undefined, now: number): number {
    const strikes = (this.records.get(key(target))?.strikes ?? 0) + 1;
    const until = resetsAt && resetsAt > now ? resetsAt + MINUTE : now + backoff(strikes);
    this.records.set(key(target), { until, strikes });
    return until;
  }
  /** Reported plan windows: a window at 100% marks the login out until that window resets (epoch seconds), without a strike. */
  observe(target: Target, usage: Usage | undefined, now: number) {
    const full = (usage?.windows ?? []).filter(window => window.usedPercent >= 100 && window.resetsAt && window.resetsAt * 1000 > now);
    if (!full.length) return;
    const until = Math.max(...full.map(window => window.resetsAt! * 1000)) + MINUTE;
    const record = this.records.get(key(target));
    if (!record || record.until < until) this.records.set(key(target), { until, strikes: record?.strikes ?? 0 });
  }
  /** A turn went through: the limit has lifted. */
  succeeded(target: Target) { this.records.delete(key(target)); }
  /** Until when this login should not take new work, or undefined when it may. */
  outUntil(target: Target, now: number): number | undefined {
    const until = this.records.get(key(target))?.until;
    return until && until > now ? until : undefined;
  }
  /** Forget everything about a removed account. */
  forget(target: Target) { this.records.delete(key(target)); }
}

export interface FailoverPolicy {
  /** Switch to another signed-in account of the same provider. */
  accounts: boolean;
  /** Providers to continue on, in order, once the current provider has no account left. Empty: never change provider. */
  providers: AgentId[];
}
/**
 * The next login to try after `current` ran out, or undefined when every candidate is out too.
 * candidates(agent): that provider's usable accounts, the active one first.
 */
export function nextTarget(current: Target, candidates: (agent: AgentId) => string[], policy: FailoverPolicy, isOut: (target: Target) => boolean): Target | undefined {
  const order: Target[] = [];
  const accountsOf = (agent: AgentId) => policy.accounts ? candidates(agent) : candidates(agent).slice(0, 1);
  if (policy.accounts) for (const account of candidates(current.agent)) order.push({ agent: current.agent, account });
  for (const agent of policy.providers) if (agent !== current.agent) for (const account of accountsOf(agent)) order.push({ agent, account });
  return order.find(target => !sameTarget(target, current) && !isOut(target));
}

/** "claude, codex" from a setting: known providers only, each once, in the order given. */
export function providerOrder(setting: string): AgentId[] {
  const ids = setting.split(/[\s,]+/).map(item => item.trim().toLowerCase()).filter((item): item is AgentId => (AGENT_IDS as readonly string[]).includes(item));
  return [...new Set(ids)];
}

let limits: LimitBook | undefined;
/** One book per process: a login that ran out in one chat is out for every chat in this host. */
export function sharedLimits(): LimitBook { return limits ??= new LimitBook(); }
