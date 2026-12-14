import type { AccountRegistry } from './agents/accounts.js';
import type { LimitBook } from './agents/failover.js';
import { AGENT_IDS, type Agent, type AgentId, type Connection, type UsageWindow } from './agents/types.js';

/**
 * Plan usage for every login of every agent, whichever agent the chat is on. Reading usage never sends a model request:
 * Claude answers an idle control query, Codex its rate-limit read and Antigravity `agy usage`. Results are shared by
 * every pane in this process and kept briefly, so opening the board repeatedly starts no new CLIs.
 */
export interface UsageAccount {
  id: string; label: string; main: boolean; active: boolean; signedIn: boolean;
  /** The login as its CLI names it (an email, "ChatGPT · plus"). */
  connection?: string; windows: UsageWindow[]; checkedAt?: number; problem?: string;
  /** Epoch ms this login is known to be out of quota until. */
  outUntil?: number;
}
export interface UsageBoardAgent { agent: AgentId; ready: boolean; problem?: string; multiple: boolean; accounts: UsageAccount[] }
export interface UsageBoard { agents: UsageBoardAgent[]; at: number; loading: boolean }

const FRESH = 3 * 60_000;
interface Reading { at: number; connection?: Connection; problem?: string }
const readings = new Map<string, Reading>();
const reading = new Map<string, Promise<Reading>>();
/** Forget cached readings (tests, and an explicit refresh). */
export function forgetUsage(key?: string) { if (key) readings.delete(key); else readings.clear(); }

/** probe: an adapter signed in as that login, used once and disposed. undefined: the login cannot be read on its own. */
export type UsageProbe = (agent: AgentId, account: string) => Agent | undefined;

export class UsageBoardReader {
  constructor(private readonly accounts: AccountRegistry, private readonly limits: LimitBook, private readonly probe: UsageProbe,
    private readonly ready: (agent: AgentId) => { ready: boolean; problem?: string }) {}
  private key(agent: AgentId, account: string) { return `${this.accounts.root}:${agent}:${account}`; }

  /** The board from what is already known: no CLI starts. */
  snapshot(loading: boolean): UsageBoard {
    const now = Date.now();
    return { at: now, loading, agents: AGENT_IDS.map(agent => {
      const health = this.ready(agent);
      return { agent, ready: health.ready, ...(health.problem ? { problem: health.problem } : {}), multiple: this.accounts.supports(agent),
        accounts: this.accounts.list(agent).map(account => {
          const known = readings.get(this.key(agent, account.id));
          const until = this.limits.outUntil({ agent, account: account.id }, now);
          return { ...account, windows: known?.connection?.usage?.windows ?? [], ...(known?.connection ? { connection: known.connection.label } : {}),
            ...(known ? { checkedAt: known.at } : {}), ...(known?.problem ? { problem: known.problem } : {}), ...(until ? { outUntil: until } : {}) };
        }) };
    }) };
  }

  /** Reads every signed-in login that has no fresh reading (all of them with refresh), in parallel. */
  async read(refresh: boolean): Promise<UsageBoard> {
    const work: Promise<unknown>[] = [];
    for (const agent of AGENT_IDS) {
      for (const account of this.accounts.list(agent)) {
        if (!account.signedIn && !account.active) continue;
        const key = this.key(agent, account.id);
        if (!refresh && (readings.get(key)?.at ?? 0) > Date.now() - FRESH) continue;
        work.push(this.load(agent, account.id, key));
      }
    }
    await Promise.all(work);
    return this.snapshot(false);
  }

  /** Records what the active login reported anyway (the panel's own health check), so the board does not read it again. */
  remember(agent: AgentId, account: string, connection: Connection) { readings.set(this.key(agent, account), { at: Date.now(), connection }); }

  private load(agent: AgentId, account: string, key: string): Promise<Reading> {
    let pending = reading.get(key);
    if (!pending) {
      pending = (async (): Promise<Reading> => {
        const adapter = this.probe(agent, account);
        if (!adapter?.connection) { adapter?.dispose(); return { at: Date.now(), problem: 'Usage for this login is not available here.' }; }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const connection = await Promise.race([adapter.connection(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 45_000); })]);
          if (connection.usage) this.limits.observe({ agent, account }, connection.usage, Date.now());
          return { at: Date.now(), connection };
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          return { at: Date.now(), problem: text === 'timeout' ? 'The CLI did not answer in time.' : /sign in|log ?in/i.test(text) ? 'Needs a sign-in.' : text.slice(0, 160) };
        } finally { clearTimeout(timer); adapter.dispose(); }
      })().then(result => { readings.set(key, result); return result; }).finally(() => reading.delete(key));
      reading.set(key, pending);
    }
    return pending;
  }
}
