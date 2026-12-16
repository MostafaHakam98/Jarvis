import { AGENT_NAMES, type AgentId, type UsageWindow } from './agents/types.js';
import type { UsageAccount, UsageBoard } from './usage-board.js';

/** Plan-quota helpers shared by the usage board in each chat and the workspace dashboard. */

export interface Headroom { key: string; agent: AgentId; account: string; label: string; worst: number }

/** The fullest window of a login, or undefined when it reported none. */
export function tightest(windows: UsageWindow[]): UsageWindow | undefined {
  return windows.reduce<UsageWindow | undefined>((worst, window) => !worst || window.usedPercent > worst.usedPercent ? window : worst, undefined);
}

/** A login counts as usable when it is signed in, ready, readable and not known to be out of quota. */
const usable = (ready: boolean, account: UsageAccount) => ready && account.signedIn && !account.problem && account.windows.length > 0 && !account.outUntil;

/** The login with the most room left: lowest tightest window among those that reported windows. Needs two to compare. */
export function headroom(board: UsageBoard): Headroom | undefined {
  const scored = board.agents.flatMap(agent => agent.accounts.filter(account => usable(agent.ready, account))
    .map(account => ({ key: `${agent.agent}:${account.id}`, agent: agent.agent, account: account.id,
      label: agent.accounts.length > 1 || !account.main ? `${AGENT_NAMES[agent.agent]} (${account.label})` : AGENT_NAMES[agent.agent],
      worst: Math.max(...account.windows.map(window => window.usedPercent)) })));
  if (scored.length < 2) return undefined;
  return scored.sort((a, b) => a.worst - b.worst)[0];
}

export interface QuotaTotals { logins: number; usable: number; out: number; unread: number }
/** How many logins can take work now, are out of quota, or have no reading yet. */
export function quotaTotals(board: UsageBoard, now = Date.now()): QuotaTotals {
  const totals: QuotaTotals = { logins: 0, usable: 0, out: 0, unread: 0 };
  for (const agent of board.agents) for (const account of agent.accounts) {
    if (!account.signedIn && !account.active) continue;
    totals.logins++;
    const full = account.windows.some(window => window.usedPercent >= 100);
    if ((account.outUntil && account.outUntil > now) || full) totals.out++;
    else if (usable(agent.ready, account)) totals.usable++;
    else totals.unread++;
  }
  return totals;
}

/** The next time a full window resets (epoch ms), so a dashboard can say when capacity returns. */
export function nextRelief(board: UsageBoard, now = Date.now()): { at: number; agent: AgentId; label: string } | undefined {
  let best: { at: number; agent: AgentId; label: string } | undefined;
  for (const agent of board.agents) for (const account of agent.accounts) {
    const times = [...account.windows.filter(window => window.usedPercent >= 100 && window.resetsAt).map(window => window.resetsAt! * 1000),
      ...(account.outUntil ? [account.outUntil] : [])].filter(at => at > now);
    if (!times.length) continue;
    const at = Math.max(...times);
    if (!best || at < best.at) best = { at, agent: agent.agent, label: agent.accounts.length > 1 || !account.main ? `${AGENT_NAMES[agent.agent]} (${account.label})` : AGENT_NAMES[agent.agent] };
  }
  return best;
}

/** A reset time in epoch seconds: the time today, otherwise the weekday and time. */
export function resetTime(seconds?: number, now = Date.now()): string {
  if (!seconds) return '';
  const at = new Date(seconds * 1000);
  return at.toDateString() === new Date(now).toDateString() ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

/** How long until `at` (epoch ms), in the largest sensible unit: "in 42 min", "in 3 h 5 min", "in 2 days". */
export function countdown(at: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `in ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  return `in ${Math.round(hours / 24)} days`;
}

/** A small ring for a percentage, drawn with a conic gradient (CSSOM custom property: inline styles are blocked). */
export function ring(percent: number, size: 'small' | 'large' = 'small'): HTMLElement {
  const node = document.createElement('span');
  node.className = `ring ${size}${percent >= 80 ? ' high' : percent >= 50 ? ' warn' : ''}`;
  node.style.setProperty('--p', `${Math.max(0, Math.min(100, percent))}`);
  return node;
}
