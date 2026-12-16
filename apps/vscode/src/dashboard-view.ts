import { AGENT_IDS, AGENT_NAMES, type AgentId, type UsageWindow } from './agents/types.js';
import type { ActivityStats, ChatSummary, DashboardSnapshot, LiveChat } from './dashboard.js';
import type { AutopilotSnapshot } from './protocol.js';
import { countdown, headroom, nextRelief, quotaTotals, resetTime, ring, tightest } from './quota.js';
import type { UsageAccount, UsageBoardAgent } from './usage-board.js';
import { icon } from './view.js';

/**
 * The Dashboard pane: how much plan quota is left where, what is running now, and how this folder's chats have been used.
 * It renders only the host's snapshot (saved chat archives, open chats, usage readings) plus the Autopilot state the
 * workspace already receives. Each section repaints only when its own data changes, so the second snapshot (with every
 * login read) never replays the entrance or moves the reader's place.
 */
export interface DashboardActions {
  post(message: { type: 'dashboard'; action: 'open' | 'refresh' }): void;
  /** Go to an open chat. */
  activate(id: string): void;
  /** Open a saved chat in the current chat, as the chat's own history browser does. */
  openSaved(id: string): void;
  /** Move the current chat to an agent and login. */
  switchTo(agent: AgentId, account: string): void;
  openAutopilot(): void;
}

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const item = document.createElement(tag); if (className) item.className = className; if (text) item.textContent = text; return item;
};
const button = (className: string, html: string, title: string, action: () => void) => {
  const item = node('button', className); item.type = 'button'; item.innerHTML = html; item.title = title; item.setAttribute('aria-label', title);
  item.addEventListener('click', action); return item;
};
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const motion = matchMedia('(prefers-reduced-motion: reduce)');

/** "just now", "5 min ago", "3 h ago", "yesterday", "Mon 15 Dec". */
export function ago(time: number, now = Date.now()): string {
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  if (new Date(time).toDateString() === yesterday.toDateString()) return 'yesterday';
  return new Date(time).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Counts up to a number once, on first paint; reduced motion shows the value at once. */
function countUp(target: HTMLElement, value: number, animate: boolean) {
  const text = value.toLocaleString();
  if (!animate || motion.matches || value < 2) { target.textContent = text; return; }
  const start = performance.now(); const duration = 520;
  const step = (time: number) => {
    const progress = Math.min(1, (time - start) / duration); const eased = 1 - Math.pow(1 - progress, 3);
    target.textContent = progress >= 1 ? text : Math.round(value * eased).toLocaleString();
    if (progress < 1) requestAnimationFrame(step);
  };
  target.textContent = '0'; requestAnimationFrame(step);
}

export class DashboardView {
  readonly body = node('div', 'dashboard');
  private readonly head = node('header', 'dashHead');
  private readonly status = node('p', 'dashStatus');
  private readonly refreshButton: HTMLButtonElement;
  private readonly tiles = node('section', 'dashTiles');
  private readonly quota = node('section', 'dashSection dashQuota');
  private readonly activity = node('section', 'dashSection dashActivity');
  private readonly live = node('section', 'dashSection dashLive');
  private readonly recent = node('section', 'dashSection dashRecent');
  private readonly problem = node('p', 'dashProblem');
  private snapshot: DashboardSnapshot | undefined;
  private autopilot: AutopilotSnapshot | undefined;
  private readonly painted = new Map<string, string>();
  /** The chat in front: "this chat" in the usage section, and marked in the open chats. */
  private activeId = '';
  private get current(): { agent?: AgentId | undefined } { return { agent: this.snapshot?.live.chats.find(chat => chat.id === this.activeId)?.agent }; }

  constructor(private readonly actions: DashboardActions) {
    const title = node('div', 'dashTitle');
    title.append(node('h2', '', 'Dashboard'), this.status);
    this.refreshButton = button('secondary dashRefresh', `${icon('refresh')}<span>Refresh</span>`, 'Read every signed-in account again and recount saved chats', () => this.refresh());
    this.head.append(title, this.refreshButton);
    this.problem.hidden = true; this.problem.setAttribute('role', 'alert');
    const foot = node('p', 'dashFoot', 'Counted from this folder’s saved chats, the open chats and your signed-in logins. Reading usage never sends a model request.');
    this.body.append(this.head, this.problem, this.tiles, this.quota, this.activity, this.live, this.recent, foot);
    this.status.textContent = 'Loading…';
    this.status.setAttribute('aria-live', 'polite');
  }

  get loaded() { return !!this.snapshot; }

  /** Opening starts at the headline numbers and always recounts: it is cheap, and quota readings are reused for three minutes. */
  open() { this.body.scrollTop = 0; this.actions.post({ type: 'dashboard', action: 'open' }); this.busy(true); }
  refresh() { this.actions.post({ type: 'dashboard', action: 'refresh' }); this.busy(true); }

  private busy(on: boolean) {
    this.refreshButton.classList.toggle('spinning', on);
    this.refreshButton.disabled = on;
  }

  receive(snapshot: DashboardSnapshot) {
    this.snapshot = snapshot; this.problem.hidden = true;
    this.busy(snapshot.board.loading);
    this.status.textContent = snapshot.board.loading ? 'Reading every signed-in account…' : `Updated ${new Date(snapshot.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    this.paint();
  }

  failed(text: string) { this.busy(false); this.problem.textContent = text; this.problem.hidden = false; }

  /** The Autopilot state the workspace already follows for its bar badge. */
  autopilotState(snapshot: AutopilotSnapshot) { this.autopilot = snapshot; if (this.snapshot) this.paintTiles(); }

  /** Which chat is in front, so the usage section knows what "this chat" means. */
  focusChat(id: string) {
    if (id === this.activeId) return;
    this.activeId = id;
    if (this.snapshot) { this.section('quota', this.quota, () => this.renderQuota()); this.section('live', this.live, () => this.renderLive(this.snapshot!.live.chats)); }
  }

  private paint() {
    this.paintTiles();
    this.section('quota', this.quota, () => this.renderQuota());
    this.section('activity', this.activity, () => this.renderActivity(this.snapshot!.activity));
    this.section('live', this.live, () => this.renderLive(this.snapshot!.live.chats));
    this.section('recent', this.recent, () => this.renderRecent(this.snapshot!.activity.recent));
  }

  /** Repaints a section only when its data changed; the key leaves out the time of the reading. */
  private section(name: string, target: HTMLElement, render: () => HTMLElement[]) {
    const key = JSON.stringify(name === 'quota' ? [this.snapshot!.board.agents, this.snapshot!.board.loading, this.current]
      : name === 'activity' ? this.snapshot!.activity : name === 'live' ? [this.snapshot!.live, this.activeId] : this.snapshot!.activity.recent);
    if (this.painted.get(name) === key) return;
    this.painted.set(name, key);
    target.replaceChildren(...render());
  }

  private paintTiles() {
    const snapshot = this.snapshot!; const { live, activity, board } = snapshot;
    const totals = quotaTotals(board, snapshot.at);
    const relief = nextRelief(board, snapshot.at);
    const best = headroom(board);
    const tiles: { key: string; tone: string; glyph: Parameters<typeof icon>[0]; label: string; value: number; suffix?: string; detail: string; action?: () => void; actionLabel?: string }[] = [
      { key: 'open', tone: live.waiting ? 'amber' : live.busy ? 'blue' : 'gray', glyph: 'message', label: 'Open chats', value: live.open,
        detail: [live.busy ? `${live.busy} working` : '', live.waiting ? `${live.waiting} waiting for you` : '', live.queued ? `${live.queued} queued` : ''].filter(Boolean).join(' · ') || 'All quiet',
        ...(live.waiting ? { action: () => { const chat = live.chats.find(item => item.waiting); if (chat) this.actions.activate(chat.id); }, actionLabel: 'Go to the chat waiting for you' } : {}) },
      { key: 'capacity', tone: totals.out && !totals.usable ? 'red' : totals.out ? 'amber' : 'green', glyph: 'gauge', label: 'Logins with room', value: totals.usable, suffix: totals.logins ? ` / ${totals.logins}` : '',
        detail: board.loading && !totals.usable ? 'Reading…' : relief ? `${relief.label} frees up ${countdown(relief.at, snapshot.at)}` : best ? `Most headroom: ${best.label}` : totals.logins ? 'None out of quota' : 'No signed-in logins' },
      { key: 'week', tone: 'violet', glyph: 'clock', label: 'Chats active this week', value: activity.activeThisWeek, detail: `of ${plural(activity.chats, 'saved chat')}` },
      { key: 'tools', tone: activity.toolErrors && activity.tools && activity.toolErrors / activity.tools > .1 ? 'amber' : 'teal', glyph: 'terminal', label: 'Tool steps', value: activity.tools,
        detail: activity.tools ? `${Math.round(100 * (1 - activity.toolErrors / activity.tools))}% succeeded · ${plural(activity.prompts, 'prompt')}` : `${plural(activity.prompts, 'prompt')} sent` },
    ];
    const autopilots = this.autopilot?.autopilots ?? [];
    if (autopilots.length) {
      const waiting = autopilots.reduce((sum, item) => sum + item.decisions.length, 0);
      const running = autopilots.filter(item => item.state === 'running').length;
      tiles.push({ key: 'autopilot', tone: waiting ? 'amber' : running ? 'violet' : 'gray', glyph: 'autopilot', label: 'Autopilot', value: running, suffix: ' running',
        detail: waiting ? `${plural(waiting, 'decision')} waiting for you` : `${plural(autopilots.length, 'Autopilot')} set up`, action: () => this.actions.openAutopilot(), actionLabel: 'Open Autopilot' });
    }
    const key = JSON.stringify(tiles.map(({ action: _a, ...tile }) => tile));
    if (this.painted.get('tiles') === key) return;
    const animate = !this.painted.has('tiles'); this.painted.set('tiles', key);
    this.tiles.classList.toggle('enter', animate);
    this.tiles.replaceChildren(...tiles.map((tile, index) => {
      const card = node(tile.action ? 'button' : 'div', `dashTile tone-${tile.tone}`);
      if (tile.action) { (card as HTMLButtonElement).type = 'button'; card.addEventListener('click', tile.action); card.title = tile.actionLabel ?? ''; }
      card.dataset.tile = tile.key;
      card.style.setProperty('--i', String(index));
      const top = node('span', 'dashTileTop'); top.innerHTML = icon(tile.glyph); top.append(node('span', 'dashTileLabel', tile.label));
      const value = node('strong', 'dashTileValue'); const number = node('span'); value.append(number);
      if (tile.suffix) value.append(node('small', '', tile.suffix));
      countUp(number, tile.value, animate);
      card.append(top, value, node('span', 'dashTileDetail', tile.detail));
      return card;
    }));
  }

  private heading(glyph: Parameters<typeof icon>[0], text: string, detail?: string) {
    const head = node('header', 'dashSectionHead');
    const title = node('h3'); title.innerHTML = icon(glyph); title.append(node('span', '', text));
    head.append(title); if (detail) head.append(node('span', 'dashSectionDetail', detail));
    return head;
  }

  private renderQuota(): HTMLElement[] {
    const board = this.snapshot!.board; const now = this.snapshot!.at;
    const best = headroom(board);
    const cards = board.agents.map(entry => this.quotaCard(entry, best?.key, now));
    const grid = node('div', 'dashQuotaGrid'); grid.append(...cards);
    return [this.heading('gauge', 'Plan usage', board.loading ? 'Reading…' : 'Every login, whichever agent a chat uses'), grid];
  }

  private quotaCard(entry: UsageBoardAgent, bestKey: string | undefined, now: number) {
    const card = node('article', 'dashAgent'); card.dataset.provider = entry.agent;
    if (entry.agent === this.current.agent) card.classList.add('current');
    const head = node('header', 'dashAgentHead');
    head.append(node('span', 'agentDot'), node('strong', '', AGENT_NAMES[entry.agent]));
    if (entry.agent === this.current.agent) head.append(node('span', 'usageBadge here', 'This chat'));
    card.append(head);
    // Before the first health check answers, an agent is not ready yet; that is not a problem to report.
    if (!entry.ready) { card.append(node('p', 'dashMuted', entry.problem ?? (this.snapshot!.board.loading ? 'Checking…' : 'Not ready.'))); return card; }
    const accounts = entry.accounts.filter(account => account.signedIn || account.active);
    if (!accounts.length) { card.append(node('p', 'dashMuted', 'No signed-in login.')); return card; }
    for (const account of accounts) card.append(this.login(entry, account, bestKey === `${entry.agent}:${account.id}`, now));
    return card;
  }

  private login(entry: UsageBoardAgent, account: UsageAccount, best: boolean, now: number) {
    const row = node('div', `dashLogin${account.active ? ' active' : ''}`);
    const fullest = tightest(account.windows);
    const out = (account.outUntil && account.outUntil > now) || (fullest?.usedPercent ?? 0) >= 100;
    const dial = node('div', 'dashDial');
    dial.append(ring(fullest?.usedPercent ?? 0, 'large'));
    if (!fullest) dial.classList.add('unread');
    const who = node('div', 'dashWho');
    const name = entry.accounts.length > 1 || !account.main ? account.label : account.connection ?? account.label;
    who.append(node('strong', 'dashWhoName', name));
    // A full window frees up when it resets; a login marked out of quota, when that mark ends. The later one decides.
    const fullUntil = Math.max(0, ...account.windows.filter(window => window.usedPercent >= 100 && window.resetsAt).map(window => window.resetsAt! * 1000));
    const until = Math.max(account.outUntil && account.outUntil > now ? account.outUntil : 0, fullUntil);
    const state = out ? `Out of quota${until ? ` until ${resetTime(until / 1000, now)}` : ''}`
      : account.problem ? account.problem : !fullest ? (this.snapshot!.board.loading ? 'Reading…' : 'No plan windows reported') : `Busiest window ${Math.round(fullest.usedPercent)}%`;
    who.append(node('span', `dashWhoState${out || account.problem ? ' problem' : ''}`, state));
    const badges = node('span', 'usageBadges');
    if (account.active) badges.append(node('span', 'usageBadge', 'In use'));
    if (best) badges.append(node('span', 'usageBadge best', 'Most headroom'));
    if (badges.childElementCount) who.append(badges);
    row.append(dial, who);
    if (account.windows.length) {
      const windows = node('div', 'dashWindows');
      for (const window of account.windows) windows.append(this.windowBar(window, now));
      row.append(windows);
    }
    const elsewhere = entry.agent !== this.current.agent || !account.active;
    if (elsewhere && !out && account.signedIn && entry.ready) {
      row.append(button('secondary dashUse', 'Use here', `Move the current chat to ${AGENT_NAMES[entry.agent]}${entry.accounts.length > 1 ? ` (${account.label})` : ''}`,
        () => this.actions.switchTo(entry.agent, account.id)));
    }
    return row;
  }

  private windowBar(window: UsageWindow, now: number) {
    const item = node('div', `dashWindow${window.usedPercent >= 80 ? ' high' : window.usedPercent >= 50 ? ' warn' : ''}`);
    const label = window.label.replace(/^(Gemini|Claude and GPT) models? · /i, (_, group) => `${group} · `);
    const name = node('span', 'dashWindowLabel', label); name.title = label;
    const top = node('span', 'dashWindowTop'); top.append(name, node('span', 'dashWindowValue', `${Math.round(window.usedPercent)}%`));
    const bar = node('span', 'dashBar'); const fill = node('i'); fill.style.setProperty('--w', `${Math.max(0, Math.min(100, window.usedPercent))}%`); bar.append(fill);
    item.append(top, bar);
    if (window.resetsAt) { item.append(node('span', 'dashWindowReset', `resets ${countdown(window.resetsAt * 1000, now)}`)); item.title = `Resets ${new Date(window.resetsAt * 1000).toLocaleString()}`; }
    return item;
  }

  private renderActivity(activity: ActivityStats): HTMLElement[] {
    const head = this.heading('chart', 'Activity', 'Chats by the day they were last active');
    if (!activity.chats) return [head, node('p', 'dashEmpty', 'No saved chats in this folder yet. Activity appears here as you chat.')];
    const chart = node('div', 'dashChart'); chart.setAttribute('role', 'img');
    const peak = Math.max(1, ...activity.days.map(day => day.total));
    const today = activity.days.at(-1)?.day;
    chart.setAttribute('aria-label', `Chats by last active day over ${activity.days.length} days: ${activity.days.filter(day => day.total).map(day => `${new Date(day.day).toLocaleDateString([], { weekday: 'short', day: 'numeric' })} ${day.total}`).join(', ') || 'none'}`);
    activity.days.forEach((day, index) => {
      const column = node('div', `dashDay${day.day === today ? ' today' : ''}`);
      column.style.setProperty('--i', String(index));
      const date = new Date(day.day);
      column.title = `${date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })}: ${plural(day.total, 'chat')}${day.total ? ` (${AGENT_IDS.filter(agent => day.agents[agent]).map(agent => `${AGENT_NAMES[agent]} ${day.agents[agent]}`).join(', ')})` : ''}`;
      const stack = node('div', 'dashStack'); stack.style.setProperty('--h', `${Math.round(100 * day.total / peak)}%`);
      for (const agent of AGENT_IDS) if (day.agents[agent]) {
        const part = node('i'); part.dataset.provider = agent; part.style.setProperty('--f', String(day.agents[agent])); stack.append(part);
      }
      const count = node('span', 'dashDayCount', day.total ? String(day.total) : '');
      column.append(count, stack, node('span', 'dashDayLabel', date.toLocaleDateString([], { weekday: 'narrow' })));
      chart.append(column);
    });
    // The per-agent mix of saved chats, with prompts and tool steps for context.
    const mix = node('div', 'dashMix');
    const strip = node('div', 'dashMixBar'); strip.setAttribute('role', 'img');
    strip.setAttribute('aria-label', activity.agents.map(share => `${AGENT_NAMES[share.agent]} ${share.chats} chats`).join(', '));
    const legend = node('ul', 'dashLegend');
    for (const share of activity.agents) {
      if (share.chats) { const part = node('i'); part.dataset.provider = share.agent; part.style.setProperty('--f', String(share.chats)); strip.append(part); }
      const item = node('li'); item.dataset.provider = share.agent;
      item.append(node('span', 'agentDot'), node('strong', '', AGENT_NAMES[share.agent]),
        node('span', '', `${plural(share.chats, 'chat')} · ${plural(share.prompts, 'prompt')} · ${plural(share.tools, 'step')}`));
      legend.append(item);
    }
    mix.append(strip, legend);
    const facts = node('p', 'dashFacts', [plural(activity.replies, 'reply', 'replies'), activity.voice ? `${plural(activity.voice, 'spoken prompt')}` : '',
      activity.subagents ? plural(activity.subagents, 'subagent') : '', activity.toolErrors ? `${plural(activity.toolErrors, 'failed step')}` : ''].filter(Boolean).join(' · '));
    return [head, chart, mix, facts];
  }

  private renderLive(chats: LiveChat[]): HTMLElement[] {
    const list = node('ul', 'dashList');
    for (const chat of chats) {
      const state = chat.waiting ? { text: 'Needs you', tone: 'amber' } : chat.busy ? { text: 'Working', tone: 'blue' } : chat.queued ? { text: `${chat.queued} queued`, tone: 'violet' } : { text: 'Idle', tone: 'gray' };
      const item = node('li');
      const here = chat.id === this.activeId;
      const go = button(`dashRow${here ? ' here' : ''}`, '', here ? `${chat.title} (in front)` : `Go to ${chat.title}`, () => this.actions.activate(chat.id));
      if (here) go.setAttribute('aria-current', 'true');
      if (chat.agent) go.dataset.provider = chat.agent;
      go.append(node('span', 'agentDot'), node('span', 'dashRowTitle', chat.title), node('span', `dashPill tone-${state.tone}${chat.busy && !chat.waiting ? ' live' : ''}`, state.text));
      item.append(go); list.append(item);
    }
    return [this.heading('message', 'Open now', plural(chats.length, 'chat')), list];
  }

  private renderRecent(recent: ChatSummary[]): HTMLElement[] {
    const head = this.heading('book', 'Recent chats', 'Opens in the current chat');
    if (!recent.length) return [head, node('p', 'dashEmpty', 'Saved chats of this folder appear here.')];
    const list = node('ul', 'dashList');
    for (const chat of recent) {
      const item = node('li');
      const open = button('dashRow', '', `Open "${chat.title}" in the current chat`, () => this.actions.openSaved(chat.id));
      open.dataset.provider = chat.agent;
      open.append(node('span', 'agentDot'), node('span', 'dashRowTitle', chat.title || 'Untitled chat'),
        node('span', 'dashRowMeta', `${plural(chat.prompts, 'prompt')} · ${ago(chat.updatedAt, this.snapshot!.at)}`));
      item.append(open); list.append(item);
    }
    return [head, list];
  }
}
