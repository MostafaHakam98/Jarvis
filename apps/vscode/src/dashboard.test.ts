import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAYS, RECENT, dayStart, summarizeActivity, summarizeChat, summarizeLive, type ChatSummary } from './dashboard.js';
import type { HistorySnapshot } from './history.js';

type Entry = HistorySnapshot['entries'][number];
const now = new Date(2026, 11, 17, 15, 30).getTime();
const daysAgo = (days: number, hour = 10) => { const date = new Date(now); date.setDate(date.getDate() - days); date.setHours(hour, 0, 0, 0); return date.getTime(); };
const chat = (partial: Partial<ChatSummary> & Pick<ChatSummary, 'id'>): ChatSummary => ({ title: partial.id, agent: 'claude', updatedAt: now,
  prompts: 1, replies: 1, tools: 0, toolErrors: 0, subagents: 0, voice: 0, ...partial });

test('a chat summary counts prompts, voice prompts, replies, tool steps, failed steps and subagents', () => {
  const entries: Entry[] = [
    { kind: 'user', id: 'u1', text: 'fix it', attachments: [] },
    { kind: 'user', id: 'u2', text: 'spoken', attachments: [], voice: true },
    { kind: 'assistant', id: 'a1', text: 'done' },
    { kind: 'tool', id: 't1', title: 'Run tests', status: 'done' },
    { kind: 'tool', id: 't2', title: 'Run build', status: 'error' },
    { kind: 'worker', id: 'w1', label: 'explorer', status: 'done' },
    { kind: 'thinking', id: 'k1', text: 'hmm' },
    { kind: 'notice', id: 'n1', text: 'note', tone: 'info' },
  ];
  assert.deepEqual(summarizeChat({ id: 'c1', title: 'Fix', agent: 'codex', updatedAt: now, entries }),
    { id: 'c1', title: 'Fix', agent: 'codex', updatedAt: now, prompts: 2, replies: 1, tools: 2, toolErrors: 1, subagents: 1, voice: 1 });
});

test('activity totals skip empty chats, bucket chats by their last activity day, and keep the per-agent mix', () => {
  const stats = summarizeActivity([
    chat({ id: 'today', updatedAt: daysAgo(0), prompts: 3, replies: 3, tools: 5, toolErrors: 1 }),
    chat({ id: 'today-codex', agent: 'codex', updatedAt: daysAgo(0, 1), prompts: 2, replies: 1, tools: 1 }),
    chat({ id: 'week', agent: 'antigravity', updatedAt: daysAgo(6), voice: 1 }),
    chat({ id: 'old', updatedAt: daysAgo(8) }),
    chat({ id: 'ancient', updatedAt: daysAgo(40) }),
    chat({ id: 'empty', prompts: 0, replies: 0 }),
  ], now);
  assert.equal(stats.chats, 5, 'the chat without messages is left out');
  assert.equal(stats.prompts, 3 + 2 + 1 + 1 + 1);
  assert.equal(stats.tools, 6); assert.equal(stats.toolErrors, 1); assert.equal(stats.voice, 1);
  assert.equal(stats.activeThisWeek, 3, 'today and six days ago count; eight days ago does not');
  assert.equal(stats.days.length, DAYS);
  assert.equal(stats.days.at(-1)!.day, dayStart(now), 'the last bucket is today');
  assert.deepEqual(stats.days.at(-1)!.agents, { claude: 1, codex: 1, antigravity: 0 });
  assert.equal(stats.days.at(-7)!.total, 1, 'six days ago');
  assert.equal(stats.days.reduce((sum, day) => sum + day.total, 0), 4, 'the 40-day-old chat is outside the chart');
  assert.deepEqual(stats.agents.map(share => [share.agent, share.chats]), [['claude', 3], ['codex', 1], ['antigravity', 1]]);
  assert.deepEqual(stats.recent.map(item => item.id), ['today', 'today-codex', 'week', 'old', 'ancient']);
});

test('day buckets are consecutive local calendar days and recent chats are capped', () => {
  const stats = summarizeActivity(Array.from({ length: RECENT + 3 }, (_, index) => chat({ id: `c${index}`, updatedAt: now - index * 1000 })), now);
  assert.equal(stats.recent.length, RECENT);
  for (let index = 1; index < stats.days.length; index++) {
    const previous = new Date(stats.days[index - 1]!.day); previous.setDate(previous.getDate() + 1);
    assert.equal(stats.days[index]!.day, previous.getTime());
  }
});

test('no archives give zero totals and an empty chart, not missing fields', () => {
  const stats = summarizeActivity([], now);
  assert.equal(stats.chats, 0); assert.equal(stats.recent.length, 0);
  assert.ok(stats.days.every(day => day.total === 0));
  assert.equal(stats.agents.length, 3);
});

test('live stats count working, waiting and queued chats', () => {
  assert.deepEqual(summarizeLive([
    { id: 'a', title: 'A', busy: true, waiting: false, queued: 2, agent: 'claude' },
    { id: 'b', title: 'B', busy: true, waiting: true, queued: 0 },
    { id: 'c', title: 'C', busy: false, waiting: false, queued: 1 },
  ]), { open: 3, busy: 2, waiting: 1, queued: 3, chats: [
    { id: 'a', title: 'A', busy: true, waiting: false, queued: 2, agent: 'claude' },
    { id: 'b', title: 'B', busy: true, waiting: true, queued: 0 },
    { id: 'c', title: 'C', busy: false, waiting: false, queued: 1 },
  ] });
});
