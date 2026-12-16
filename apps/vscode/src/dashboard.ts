import { AGENT_IDS, type AgentId } from './agents/types.js';
import type { HistorySnapshot } from './history.js';
import type { UsageBoard } from './usage-board.js';

/**
 * The dashboard's numbers, computed from what Jarvis already keeps: saved chat archives of this folder, the open chats,
 * and the usage board's readings. Archives carry one `updatedAt` per chat and no time per message, so activity over time
 * is counted by each chat's last activity. Nothing here reads a provider or sends a model request.
 */
export interface ChatSummary {
  id: string; title: string; agent: AgentId; updatedAt: number;
  prompts: number; replies: number; tools: number; toolErrors: number; subagents: number; voice: number;
}
/** One local calendar day, starting at local midnight (epoch ms). */
export interface DayBucket { day: number; total: number; agents: Record<AgentId, number> }
export interface AgentShare { agent: AgentId; chats: number; prompts: number; tools: number }
export interface ActivityStats {
  chats: number; prompts: number; replies: number; tools: number; toolErrors: number; subagents: number; voice: number;
  /** Chats whose last activity falls in the last seven days, today included. */
  activeThisWeek: number;
  /** The last DAYS days, oldest first, counting chats by their last activity. */
  days: DayBucket[];
  agents: AgentShare[];
  recent: ChatSummary[];
}
export interface LiveChat { id: string; title: string; busy: boolean; waiting: boolean; queued: number; agent?: AgentId }
export interface LiveStats { open: number; busy: number; waiting: number; queued: number; chats: LiveChat[] }
export interface DashboardSnapshot { at: number; activity: ActivityStats; live: LiveStats; board: UsageBoard }

export const DAYS = 14;
export const RECENT = 6;
const DAY = 86_400_000;

const zero = (): Record<AgentId, number> => Object.fromEntries(AGENT_IDS.map(agent => [agent, 0])) as Record<AgentId, number>;

/** Local midnight of the day holding `time`. */
export function dayStart(time: number): number { const date = new Date(time); date.setHours(0, 0, 0, 0); return date.getTime(); }

/** One archive's counts. Imported and provider-history entries count too: they are part of the conversation. */
export function summarizeChat(chat: Pick<HistorySnapshot, 'id' | 'title' | 'agent' | 'updatedAt' | 'entries'>): ChatSummary {
  const summary: ChatSummary = { id: chat.id, title: chat.title, agent: chat.agent, updatedAt: chat.updatedAt,
    prompts: 0, replies: 0, tools: 0, toolErrors: 0, subagents: 0, voice: 0 };
  for (const entry of chat.entries) {
    if (entry.kind === 'user') { summary.prompts++; if (entry.voice) summary.voice++; }
    else if (entry.kind === 'assistant') summary.replies++;
    else if (entry.kind === 'tool') { summary.tools++; if (entry.status === 'error') summary.toolErrors++; }
    else if (entry.kind === 'worker') summary.subagents++;
  }
  return summary;
}

/** Totals, the per-agent mix, the last DAYS days and the most recent chats. Chats with no message yet are left out. */
export function summarizeActivity(chats: ChatSummary[], now: number, days = DAYS): ActivityStats {
  const used = chats.filter(chat => chat.prompts + chat.replies > 0);
  const today = dayStart(now);
  // Calendar days, not 24-hour steps: a daylight saving change makes one day 23 or 25 hours long.
  const starts = Array.from({ length: days }, (_, index) => { const date = new Date(today); date.setDate(date.getDate() - (days - 1 - index)); return date.getTime(); });
  const buckets: DayBucket[] = starts.map(day => ({ day, total: 0, agents: zero() }));
  const byDay = new Map(buckets.map(bucket => [bucket.day, bucket]));
  const shares = new Map<AgentId, AgentShare>(AGENT_IDS.map(agent => [agent, { agent, chats: 0, prompts: 0, tools: 0 }]));
  const weekStart = starts[Math.max(0, days - 7)] ?? today - 6 * DAY;
  const stats: ActivityStats = { chats: used.length, prompts: 0, replies: 0, tools: 0, toolErrors: 0, subagents: 0, voice: 0, activeThisWeek: 0, days: buckets, agents: [], recent: [] };
  for (const chat of used) {
    stats.prompts += chat.prompts; stats.replies += chat.replies; stats.tools += chat.tools; stats.toolErrors += chat.toolErrors;
    stats.subagents += chat.subagents; stats.voice += chat.voice;
    if (chat.updatedAt >= weekStart && chat.updatedAt <= now) stats.activeThisWeek++;
    const bucket = byDay.get(dayStart(chat.updatedAt));
    if (bucket) { bucket.total++; bucket.agents[chat.agent]++; }
    const share = shares.get(chat.agent);
    if (share) { share.chats++; share.prompts += chat.prompts; share.tools += chat.tools; }
  }
  stats.agents = [...shares.values()];
  stats.recent = [...used].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, RECENT);
  return stats;
}

/** Open chats as the workspace knows them now. */
export function summarizeLive(chats: LiveChat[]): LiveStats {
  return { open: chats.length, busy: chats.filter(chat => chat.busy).length, waiting: chats.filter(chat => chat.waiting).length,
    queued: chats.reduce((sum, chat) => sum + chat.queued, 0), chats };
}
