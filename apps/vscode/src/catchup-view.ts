import type { ActionItem, CardLabel, CatchupCard, CatchupSnapshot, Confidence, Recollection, TimelineItem } from './catchup/types.js';
import { handoffMarkdown, meaningful } from './catchup/handoff.js';
import type { Packet } from './catchup/service.js';
import type { CatchupRequest } from './protocol.js';
import { escapeHtml, renderInline } from './markdown.js';
import { icon } from './view.js';

/**
 * The Catch-up review. Calm by construction: one next move with room to breathe, at most two more expanded cards,
 * every other followed project accounted for in one compact list, and an explicit place to stop. Cards never reorder
 * while a snapshot is being read; marking cards seen only changes their badges. Nothing here marks anything seen
 * implicitly, starts work, or ticks.
 */
type Post = (message: CatchupRequest) => void;
type Group = 'more' | 'waiting' | 'unknown' | 'quiet' | 'parked';
const LABEL: Record<CardLabel, { text: string; tone: string }> = {
  choice: { text: 'Needs your choice', tone: 'amber' }, ready: { text: 'Ready to resume', tone: 'blue' }, waiting: { text: 'Waiting', tone: 'violet' },
  quiet: { text: 'Quiet', tone: 'gray' }, unknown: { text: 'Unknown', tone: 'red' },
};
const GROUPS: { id: Group; title: string; hint: string }[] = [
  { id: 'more', title: 'More that changed', hint: 'Lower in the order, still unread.' },
  { id: 'unknown', title: 'Could not check', hint: 'Coverage gaps, not quiet projects.' },
  { id: 'waiting', title: 'Waiting on others', hint: 'Accounted for; nothing for you to do yet.' },
  { id: 'quiet', title: 'Quiet', hint: 'No change in the checked sources.' },
  { id: 'parked', title: 'Parked', hint: 'Set aside on purpose. No reminders.' },
];
/** A distinct shape per state, so status never depends on colour alone. */
const GLYPH: Record<CardLabel | 'parked', string> = {
  choice: '<path d="M8 1.5 14.5 8 8 14.5 1.5 8Z" fill="currentColor"/>',
  ready: '<circle cx="8" cy="8" r="5.5" fill="currentColor"/>',
  waiting: '<circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="2.6 2.2"/>',
  quiet: '<rect x="2.5" y="7" width="11" height="2.2" rx="1.1" fill="currentColor"/>',
  unknown: '<path d="M8 2 14.5 13.5h-13Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M8 6.5v3.2M8 11.6v.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  parked: '<path d="M11.8 10.4A5 5 0 0 1 5.6 4.2a5 5 0 1 0 6.2 6.2Z" fill="currentColor"/>',
};
type Lane = 'focus' | 'next' | 'waiting' | 'later' | 'quiet';
const LANES: { id: Lane; title: string; hint: string; empty: string }[] = [
  { id: 'focus', title: 'Focus', hint: 'Pinned for today', empty: 'Drag one project here to make it today’s focus.' },
  { id: 'next', title: 'Up next', hint: 'Decisions and changed work', empty: 'Nothing waiting on you.' },
  { id: 'waiting', title: 'Waiting', hint: 'On someone else', empty: 'Nothing blocked on others.' },
  { id: 'later', title: 'Later', hint: 'Parked on purpose', empty: 'Drag here to set a project aside without reminders.' },
  { id: 'quiet', title: 'Quiet', hint: 'No change, or not checked', empty: 'No quiet projects.' },
];
const OUTCOME: Record<'completed' | 'partial' | 'blocked' | 'investigation' | 'unknown', { glyph: string; tone: string; word: string }> = {
  completed: { glyph: '✓', tone: 'green', word: 'Done' }, partial: { glyph: '◐', tone: 'amber', word: 'Partly' },
  blocked: { glyph: '■', tone: 'red', word: 'Blocked' }, investigation: { glyph: '?', tone: 'blue', word: 'Looked into' }, unknown: { glyph: '·', tone: 'gray', word: 'Noted' },
};
const dayLabel = (time?: number) => {
  if (!time) return 'Earlier';
  const date = new Date(time); const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  return diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
};
const glyph = (state: CardLabel | 'parked') => `<svg class="cuGlyph" viewBox="0 0 16 16" aria-hidden="true">${GLYPH[state]}</svg>`;
const CONFIDENCE: Record<Confidence, string> = { observed: 'observed', reported: 'reported', unknown: 'unknown' };

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', html = '') => {
  const node = document.createElement(tag); if (className) node.className = className; if (html) node.innerHTML = html; return node;
};
const t = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string) => { const node = h(tag, className); node.textContent = text; return node; };
/** Agent-written text keeps its inline code and emphasis. renderInline escapes first; links stay inert text here. */
const md = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string) => {
  const node = h(tag, className, renderInline(text));
  for (const link of node.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  return node;
};
const button = (label: string, style: string, action: () => void, glyphName?: Parameters<typeof icon>[0]) => {
  const node = h('button', style, `${glyphName ? icon(glyphName) : ''}<span>${escapeHtml(label)}</span>`); node.type = 'button';
  node.addEventListener('click', action); return node;
};
const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** Computed once per render; nothing in the review counts up while you read. */
function ago(time: number, now = Date.now()) {
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return `yesterday ${clock(time)}`;
  return days < 7 ? `${days} days ago` : new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
const greeting = () => { const hour = new Date().getHours(); return hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'; };
const daypart = () => { const hour = new Date().getHours(); return hour < 5 || hour >= 20 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'day' : 'evening'; };
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const confidence = (value: Confidence, source?: string) => {
  const node = t('span', `cuConfidence ${value}`, CONFIDENCE[value]);
  node.title = value === 'observed' ? `Observed by Jarvis${source ? `: ${source}` : ''}` : value === 'reported' ? `Reported by an agent, not verified by Jarvis${source ? `: ${source}` : ''}` : 'Not established';
  return node;
};

interface Layout { id: string; primary?: string; also: string[]; rest: { id: string; group: Group }[] }

export class CatchupView {
  readonly body = h('div', 'cuBody');
  private snapshot: CatchupSnapshot | undefined;
  private layout: Layout | undefined;
  private mode: 'review' | 'recap' | 'manage' = 'review';
  /** Review: the calm, ordered read. Board: drag projects between Focus, Up next and Later. Handoffs: every receipt and open action. */
  private tab: 'review' | 'board' | 'handoffs' = 'review';
  private feedFilter = 'all';
  private dragging: string | undefined;
  private readonly reviewed = new Set<string>();
  private readonly open = new Set<string>();
  private packetCard: string | undefined;
  private packet: Packet | undefined;
  /** Why the review may be out of date; shown as a banner with Refresh. Cards never move by themselves. */
  private stale: string | undefined;
  private busy: string | undefined;
  private problem: string | undefined;
  private editing: string | undefined;
  private picks = new Set<string>();
  private baselineArmed = false;

  /** done: a resume was sent (the host may keep the panel beside the new chat). hide: the user closed the review. */
  constructor(private readonly post: Post, private readonly copy: (text: string) => void, private readonly done: () => void, private readonly hide: () => void = done) {
    // The "Later" menu is a disclosure; close it when focus or a click goes elsewhere.
    this.body.addEventListener('click', event => { for (const menu of this.body.querySelectorAll<HTMLDetailsElement>('.cuLater[open]')) if (!menu.contains(event.target as Node)) menu.open = false; });
    this.body.addEventListener('keydown', event => {
      const menu = (event.target as HTMLElement).closest<HTMLDetailsElement>('.cuLater[open]');
      if (event.key === 'Escape' && menu) { event.stopPropagation(); menu.open = false; menu.querySelector('summary')?.focus(); }
    });
    this.paint();
  }

  // ---- Host messages ----
  loading(text: string) { this.busy = text; this.problem = undefined; this.paint(); }
  failed(text: string) { this.busy = undefined; this.problem = text; this.paint(); }
  markStale(reason = 'New activity since this check. Cards stay put until you refresh.') { if (this.snapshot && !this.snapshot.onboarding && this.stale !== reason) { this.stale = reason; this.paint(); } }
  /** Returning to the panel after a while: offer a refresh rather than re-collecting behind your back. */
  revisit(maxAgeMs = 10 * 60_000) {
    if (!this.snapshot || this.snapshot.onboarding || this.stale) return;
    if (Date.now() - this.snapshot.capturedAt > maxAgeMs) this.markStale(`Checked ${ago(this.snapshot.capturedAt)}. Refresh to see what changed since.`);
  }
  /** True once a review or the project picker is showing; the panel collects only when this is false. */
  get loaded() { return !!this.snapshot && !this.busy; }
  update(snapshot: CatchupSnapshot, acknowledged: string[] = []) {
    const fresh = snapshot.id !== this.snapshot?.id;
    this.snapshot = snapshot; this.busy = undefined; this.problem = undefined;
    for (const id of acknowledged) this.reviewed.add(id);
    if (fresh) { this.stale = undefined; this.packetCard = undefined; this.packet = undefined; this.baselineArmed = false; if (this.mode === 'recap') this.mode = 'review'; }
    if (snapshot.onboarding) this.picks = new Set([snapshot.onboarding.current?.path, ...snapshot.onboarding.imported.map(item => item.path)].filter((path): path is string => !!path));
    this.layout = this.place(snapshot);
    this.paint();
  }
  showPacket(packet: Packet) { this.packet = packet; this.packetCard = packet.project; this.busy = undefined; this.paint(); this.body.querySelector<HTMLTextAreaElement>('.cuPacket textarea')?.focus(); }

  /** First render of a snapshot fixes positions; later updates of the same snapshot keep them. */
  private place(snapshot: CatchupSnapshot): Layout {
    const ids = new Set(snapshot.cards.map(card => card.id));
    if (this.layout?.id === snapshot.id) {
      const known = new Set([this.layout.primary, ...this.layout.also, ...this.layout.rest.map(item => item.id)]);
      const kept = { ...this.layout, also: this.layout.also.filter(id => ids.has(id)), rest: this.layout.rest.filter(item => ids.has(item.id)) };
      if (kept.primary && !ids.has(kept.primary)) delete kept.primary;
      for (const card of snapshot.cards) if (!known.has(card.id)) kept.rest.push({ id: card.id, group: this.group(card) });
      return kept;
    }
    const primary = snapshot.primary !== undefined ? snapshot.cards[snapshot.primary]?.id : undefined;
    const also = snapshot.also.flatMap(index => snapshot.cards[index] ? [snapshot.cards[index]!.id] : []);
    const shown = new Set([primary, ...also]);
    return { id: snapshot.id, ...(primary ? { primary } : {}), also, rest: snapshot.cards.filter(card => !shown.has(card.id)).map(card => ({ id: card.id, group: this.group(card) })) };
  }
  private group(card: CatchupCard): Group {
    if (card.parked) return 'parked';
    if (card.label === 'unknown') return 'unknown';
    if (card.label === 'waiting') return 'waiting';
    if (card.label === 'choice' || card.changed) return 'more';
    return 'quiet';
  }
  private card(id: string) { return this.snapshot?.cards.find(card => card.id === id); }
  private send(message: Omit<CatchupRequest, 'type'>, busy?: string) {
    if (this.busy) return;
    if (busy) this.busy = busy;
    this.problem = undefined;
    this.post({ type: 'catchup', ...message });
    if (busy) this.paint();
  }

  // ---- Painting ----
  private paint() {
    const scroll = this.body.scrollTop;
    const focusKey = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-key]')?.dataset.key;
    const children: HTMLElement[] = [];
    const snapshot = this.snapshot;
    if (!snapshot) children.push(this.loadingState());
    else if (snapshot.onboarding) children.push(this.onboarding(snapshot));
    else if (this.mode === 'recap') children.push(this.recap(snapshot));
    else if (this.mode === 'manage') children.push(this.manage(snapshot));
    else children.push(...this.top(snapshot), ...(this.tab === 'board' ? [this.board(snapshot)] : this.tab === 'handoffs' ? [this.handoffs(snapshot)] : this.review(snapshot)));
    if (this.problem) { const problem = t('p', 'cuProblem', this.problem); problem.setAttribute('role', 'alert'); children.unshift(problem); }
    if (this.busy && snapshot) { const busy = h('p', 'cuBusy', `<span class="spinner" aria-hidden="true"></span><span>${escapeHtml(this.busy)}</span>`); busy.setAttribute('role', 'status'); children.unshift(busy); }
    this.body.replaceChildren(...children);
    this.body.dataset.busy = String(!!this.busy);
    this.body.scrollTop = scroll;
    if (focusKey) this.body.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }
  private loadingState() {
    const wrap = h('section', 'cuLoading', `<div class="cuHorizon" aria-hidden="true"><span class="cuSun"></span></div>`);
    const text = t('p', '', this.busy ?? 'Checking the projects you follow…'); text.setAttribute('role', 'status');
    wrap.append(text, t('small', '', 'Reading Git and recent conversations on this computer. Nothing is changed.'));
    return wrap;
  }

  private hero(snapshot: CatchupSnapshot) {
    const hero = h('header', `cuHero ${daypart()}`);
    hero.append(h('div', 'cuHorizon', '<span class="cuSun"></span>'));
    const words = h('div', 'cuHeroText');
    words.append(t('span', 'cuEyebrow', `${greeting()} · Catch-up`), t('h3', 'cuTitle', 'Welcome back.'));
    const { counts } = snapshot;
    const parts = [plural(counts.followed, 'project') + ' followed', counts.changed ? `${counts.changed} changed` : 'nothing changed',
      counts.choices ? `${counts.choices} ${counts.choices === 1 ? 'needs' : 'need'} your choice` : 'no decisions waiting'];
    words.append(t('p', 'cuSummary', `${parts.join(' · ')}.`));
    const meta = t('p', 'cuMeta', `Checked ${clock(snapshot.capturedAt)} on ${snapshot.host}${snapshot.lastReviewAt ? ` · last review ${ago(snapshot.lastReviewAt)}` : ''}`);
    words.append(meta);
    const tools = h('div', 'cuHeroTools');
    const refresh = button('Refresh', 'ghost', () => this.send({ action: 'refresh' }, 'Checking again…'), 'refresh'); refresh.dataset.key = 'refresh';
    const manage = button('Projects', 'ghost', () => { this.mode = 'manage'; this.paint(); }, 'folder'); manage.dataset.key = 'manage';
    const text = button('Copy as text', 'ghost', () => this.copy(this.plainText(snapshot)), 'copy'); text.dataset.key = 'copy-text';
    text.title = 'The whole review as plain text, for notes or a screen reader';
    tools.append(refresh, manage, text);
    hero.append(words, tools);
    return hero;
  }
  private coverage(snapshot: CatchupSnapshot) {
    const gaps = snapshot.coverage.filter(row => row.status !== 'ok');
    const details = h('details', `cuCoverage${gaps.length ? ' partial' : ''}`);
    const summary = h('summary', '', `${icon(gaps.length ? 'info' : 'shield')}<span>${gaps.length
      ? escapeHtml(`Coverage: ${gaps.map(row => `${row.source} ${row.status === 'unavailable' ? 'unavailable' : 'partial'}`).join(', ')}. Absent sources are not counted as quiet.`)
      : escapeHtml(`Checked on this computer: Git, Jarvis chats, Claude and Codex sessions from the last ${snapshot.days} days.`)}</span>`);
    details.append(summary);
    const list = h('ul', 'cuCoverageList');
    for (const row of snapshot.coverage) { const item = h('li', row.status); item.append(t('strong', '', row.source), t('span', '', row.detail)); list.append(item); }
    list.append(t('li', 'note', 'Agent results are labelled reported until Jarvis observes them. Old checks never verify today’s tree.'));
    details.append(list);
    return details;
  }
  /** Every followed project on one line: nothing is silently left out. */
  private horizon(snapshot: CatchupSnapshot) {
    const strip = h('nav', 'cuStrip'); strip.setAttribute('aria-label', 'All followed projects');
    for (const card of snapshot.cards) {
      const state = card.parked ? 'parked' : card.label;
      const seen = this.reviewed.has(card.id) || !card.changed;
      const token = h('button', `cuToken tone-${card.parked ? 'teal' : LABEL[card.label].tone}${seen ? ' seen' : ''}${card.pinned ? ' pinned' : ''}`, `${glyph(state)}<span>${escapeHtml(card.name)}</span>`);
      token.type = 'button'; token.dataset.key = `token-${card.id}`;
      const status = card.parked ? 'Parked' : LABEL[card.label].text;
      token.setAttribute('aria-label', `${card.name}: ${status}${card.changed ? ', changed' : ''}${card.pinned ? ', pinned' : ''}`);
      token.title = `${status}. ${card.headline}`;
      token.addEventListener('click', () => {
        if (!this.isExpanded(card.id)) { this.open.add(card.id); this.paint(); }
        const target = this.body.querySelector<HTMLElement>(`[data-card="${CSS.escape(card.id)}"]`);
        target?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        target?.querySelector<HTMLElement>('h4')?.focus({ preventScroll: true });
      });
      strip.append(token);
    }
    return strip;
  }
  private isExpanded(id: string) { return this.layout?.primary === id || !!this.layout?.also.includes(id) || this.open.has(id); }

  /** Shared by every tab: the greeting, coverage, a refresh banner when out of date, and the tab strip. */
  private top(snapshot: CatchupSnapshot): HTMLElement[] {
    const nodes: HTMLElement[] = [this.hero(snapshot), this.coverage(snapshot)];
    if (this.stale) {
      const banner = h('div', 'cuStale', `${icon('sparkle')}<span>${escapeHtml(this.stale)}</span>`);
      banner.setAttribute('role', 'status');
      banner.append(button('Refresh', 'secondary', () => this.send({ action: 'refresh' }, 'Checking again…')));
      nodes.push(banner);
    }
    const tabs = h('div', 'cuTabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Catch-up views');
    const open = snapshot.actions.filter(action => !action.doneAt).length;
    for (const [id, label, hint] of [['review', 'Review', 'One next move, then everything else'], ['board', 'Board', 'Drag projects between Focus, Up next and Later'],
      ['handoffs', `Handoffs${open ? ` · ${open} open` : ''}`, 'Every receipt across projects, and the actions you can tick off']] as const) {
      const tab = h('button', 'cuTab', escapeHtml(label)); tab.type = 'button'; tab.title = hint; tab.dataset.key = `tab-${id}`;
      tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(this.tab === id)); tab.tabIndex = this.tab === id ? 0 : -1;
      tab.addEventListener('click', () => { this.tab = id; this.paint(); });
      tab.addEventListener('keydown', event => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        const order = ['review', 'board', 'handoffs'] as const; const index = order.indexOf(this.tab);
        this.tab = order[(index + (event.key === 'ArrowRight' ? 1 : 2)) % 3]!; this.paint();
        this.body.querySelector<HTMLElement>(`[data-key="tab-${this.tab}"]`)?.focus();
      });
      tabs.append(tab);
    }
    nodes.push(tabs);
    return nodes;
  }
  private review(snapshot: CatchupSnapshot): HTMLElement[] {
    const nodes: HTMLElement[] = [];
    if (snapshot.cards.length) nodes.push(this.horizon(snapshot));
    const layout = this.layout!;
    const primary = layout.primary ? this.card(layout.primary) : undefined;
    const main = h('section', 'cuSection');
    main.append(t('h3', 'cuSectionTitle', 'Your next move'));
    if (primary) main.append(this.fullCard(primary, true));
    else main.append(this.calm(snapshot));
    nodes.push(main);
    const also = layout.also.map(id => this.card(id)).filter((card): card is CatchupCard => !!card);
    if (also.length) {
      const section = h('section', 'cuSection');
      section.append(t('h3', 'cuSectionTitle', 'Also changed'), ...also.map(card => this.fullCard(card, false)));
      nodes.push(section);
    }
    const rest = h('section', 'cuSection cuRest');
    let any = false;
    for (const group of GROUPS) {
      const items = layout.rest.filter(item => item.group === group.id).map(item => this.card(item.id)).filter((card): card is CatchupCard => !!card);
      if (!items.length) continue;
      any = true;
      const head = h('div', 'cuGroupHead'); head.append(t('h4', '', group.title), t('small', '', group.hint));
      const list = h('div', 'cuRows');
      for (const card of items) list.append(this.open.has(card.id) ? this.fullCard(card, false, true) : this.row(card));
      rest.append(head, list);
    }
    if (any) { rest.prepend(t('h3', 'cuSectionTitle', 'Everything else')); nodes.push(rest); }
    nodes.push(this.footer(snapshot));
    return nodes;
  }
  private calm(snapshot: CatchupSnapshot) {
    const gaps = snapshot.counts.unknown || snapshot.coverage.some(row => row.status !== 'ok');
    const calm = h('div', 'cuCalm', `<svg viewBox="0 0 64 40" aria-hidden="true"><path d="M4 30h56" /><path d="M16 30a16 16 0 0 1 32 0" /><path d="M10 36h44" opacity=".5"/></svg>`);
    calm.append(t('strong', '', 'Nothing needs you right now.'),
      t('p', '', gaps ? 'No decisions or unread changes in the sources that could be checked. Some sources were not checked; see coverage above.'
        : 'No decisions and no unread changes in the checked sources. It is fine to leave everything as it is.'));
    return calm;
  }
  private row(card: CatchupCard) {
    const state = card.parked ? 'parked' : card.label;
    const row = h('button', `cuRow tone-${card.parked ? 'teal' : LABEL[card.label].tone}`, `${glyph(state)}<span class="cuRowName">${escapeHtml(card.name)}</span><span class="cuRowLine">${renderInline(card.parked ? this.parkText(card) : card.headline).replace(/<a\b[^>]*>([\s\S]*?)<\/a>/g, '$1')}</span>${card.changed && card.label !== 'unknown' && !this.reviewed.has(card.id) ? '<span class="cuNew">new</span>' : ''}${icon('chevron')}`);
    row.type = 'button'; row.dataset.key = `row-${card.id}`; row.dataset.card = card.id;
    row.setAttribute('aria-expanded', 'false');
    row.setAttribute('aria-label', `${card.name}, ${card.parked ? 'parked' : LABEL[card.label].text}. ${card.headline}. Show details.`);
    row.addEventListener('click', () => { this.open.add(card.id); this.paint(); this.body.querySelector<HTMLElement>(`[data-card="${CSS.escape(card.id)}"] h4`)?.focus(); });
    return row;
  }
  private parkText(card: CatchupCard) {
    const park = card.parked!;
    const until = park.until === 'change' ? 'until something changes' : park.until === 'manual' ? 'until you bring it back' : park.resumeAt ? `until ${new Date(park.resumeAt).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}` : '';
    return `Parked ${until}.${card.changed ? ' Has unread changes.' : ''}`;
  }

  private fullCard(card: CatchupCard, lead: boolean, collapsible = false): HTMLElement {
    const seen = this.reviewed.has(card.id) || (!card.changed && card.baseline === 'acknowledged');
    const tone = card.parked ? 'teal' : LABEL[card.label].tone;
    const article = h('article', `cuCard tone-${tone}${lead ? ' lead' : ''}${seen ? ' seen' : ''}`);
    article.dataset.card = card.id;
    const head = h('header', 'cuCardHead');
    const title = h('div', 'cuCardTitle');
    const name = t('h4', '', card.name); name.tabIndex = -1;
    title.append(name, t('small', 'cuWhere', card.where));
    title.querySelector('small')!.title = card.path;
    const badges = h('div', 'cuBadges');
    badges.append(h('span', 'cuLabel', `${glyph(card.parked ? 'parked' : card.label)}<span>${escapeHtml(card.parked ? 'Parked' : LABEL[card.label].text)}</span>`));
    if (card.pinned) badges.append(h('span', 'cuChip pin', `${icon('pin')}<span>Today</span>`));
    if (seen) badges.append(h('span', 'cuChip seen', `${icon('check')}<span>Seen</span>`));
    else if (card.baseline === 'first look') badges.append(t('span', 'cuChip first', 'First look'));
    head.append(h('span', 'cuMarker', glyph(card.parked ? 'parked' : card.label)), title, badges);
    if (collapsible) {
      const fold = button('', 'icon cuFold', () => { this.open.delete(card.id); this.paint(); }, 'chevron');
      fold.setAttribute('aria-label', `Collapse ${card.name}`); fold.setAttribute('aria-expanded', 'true'); fold.dataset.key = `fold-${card.id}`;
      head.append(fold);
    }
    article.append(head);
    const headline = md('p', 'cuHeadline', card.parked ? this.parkText(card) : card.headline);
    if (card.label === 'choice' && card.open?.key) {
      // The decision in the headline came from a receipt: say how old it is, and let you close it.
      const decision = h('div', 'cuDecision'); decision.append(headline, this.doneButton(card.open.key, 'Mark done', `Mark this decision done: ${card.open.text}`));
      article.append(decision);
      if (card.open.stale) article.append(t('p', 'cuAging', `From a handoff with ${card.open.stale}. Mark it done if you already handled it.`));
    } else article.append(headline);
    const extra = card.delta.filter(line => line !== card.headline);
    if (extra.length) { const list = h('ul', 'cuDelta'); for (const line of extra) list.append(md('li', '', line)); article.append(list); }
    if (card.open && card.label !== 'choice') {
      const open = h('p', 'cuOpenLine'); open.append(t('strong', '', 'Open '), md('span', '', card.open.text), confidence(card.open.confidence, card.open.source));
      if (card.open.key) open.append(this.doneButton(card.open.key, 'Done', `Mark this open item done: ${card.open.text}`));
      article.append(open);
    }
    if (card.next) {
      const next = h('div', 'cuNext');
      next.append(h('span', 'cuNextMark', `${icon('arrow')}<span>Next</span>`));
      const words = h('div', 'cuNextText'); words.append(md('p', '', card.next.text));
      const source = h('small', ''); source.append(confidence(card.next.confidence, card.next.source), document.createTextNode(` ${card.next.source}${card.latestAt ? ` · ${ago(card.latestAt)}` : ''}`));
      if (card.next.stale) source.append(t('span', 'cuAgingTag', card.next.stale));
      words.append(source); next.append(words);
      if (card.next.key) next.append(this.doneButton(card.next.key, 'Done', `Mark this next step done: ${card.next.text}`));
      article.append(next);
    } else if (card.label !== 'quiet' && !card.parked && !card.doneCount) article.append(t('p', 'cuNoNext', 'No next action is recorded. Resume to decide one, or leave it for now.'));
    const ticked = (card.timeline[0]?.actions ?? []).filter(action => action.doneAt);
    if (ticked.length) {
      const note = h('p', 'cuDoneNote', `${icon('check')}<span>${escapeHtml(ticked.length === 1 ? `You marked “${ticked[0]!.text.slice(0, 80)}${ticked[0]!.text.length > 80 ? '…' : ''}” done` : `You marked ${ticked.length} actions from this handoff done`)} ${escapeHtml(ago(ticked[0]!.doneAt!))}.</span>`);
      const undo = button('Undo', 'ghost cuUndo', () => this.send({ action: 'undone', snapshot: this.snapshot!.id, keys: ticked.map(action => action.key) }));
      undo.dataset.key = `undo-${card.id}`; note.append(undo); article.append(note);
    }
    article.append(this.actions(card, seen));
    if (this.packetCard === card.id && this.packet) article.append(this.packetPanel(card, this.packet));
    const more = h('div', 'cuMore');
    if (lead) more.append(this.fold('Why this first?', `why-${card.id}`, [t('p', '', card.reason),
      t('p', 'cuMuted', 'Order: your pin for today, then decisions, then changed work, then coverage gaps, waiting and quiet. Activity volume, age and file counts never raise priority.')]));
    else if (card.label !== 'quiet') more.append(this.fold('Why here?', `why-${card.id}`, [t('p', '', card.reason)]));
    if (card.timeline.length) more.append(this.fold(`Updates (${card.timeline.length})`, `updates-${card.id}`, [this.timelineList(card.timeline, false)]));
    more.append(this.fold('When you left', `recall-${card.id}`, [this.recall(card)]));
    more.append(this.fold(`Evidence (${card.evidence.length})`, `evidence-${card.id}`, [this.evidence(card)]));
    article.append(more);
    return article;
  }
  private fold(label: string, key: string, body: HTMLElement[]) {
    const details = h('details', 'cuFoldout'); details.dataset.fold = key;
    if (this.open.has(key)) details.open = true;
    const summary = t('summary', '', label); summary.dataset.key = key;
    details.append(summary, ...body);
    details.addEventListener('toggle', () => { if (details.open) this.open.add(key); else this.open.delete(key); });
    return details;
  }
  private actions(card: CatchupCard, seen: boolean) {
    const bar = h('div', 'cuActions');
    const resume = button(card.current ? 'Resume' : 'Resume in project', 'primary cuResume', () => this.send({ action: 'packet', snapshot: this.snapshot!.id, project: card.id }, 'Preparing context…'), 'play');
    resume.dataset.key = `resume-${card.id}`; resume.disabled = !card.resumable || !!this.busy;
    resume.title = card.resumable ? 'Preview the context an agent will start from. Nothing is sent until you send it.' : 'This host cannot open another project; open it yourself, then resume there.';
    bar.append(resume);
    if (card.parked) bar.append(button('Bring back', 'secondary', () => this.send({ action: 'unpark', snapshot: this.snapshot!.id, project: card.id }), 'sunrise'));
    else {
      const later = h('details', 'cuLater');
      const summary = h('summary', 'secondary', `${icon('moon')}<span>Later</span>`); summary.dataset.key = `later-${card.id}`;
      const menu = h('div', 'cuLaterMenu'); menu.setAttribute('role', 'group'); menu.setAttribute('aria-label', `Park ${card.name}`);
      for (const [until, label, hint] of [['tomorrow', 'Tomorrow morning', 'Back in the main list at 07:00'], ['week', 'Next week', 'Back in seven days'],
        ['change', 'Until something changes', 'Returns by itself on new activity'], ['manual', 'Until I bring it back', 'Stays parked, still listed']] as const) {
        const option = h('button', 'cuLaterOption', `<strong>${label}</strong><small>${hint}</small>`); option.type = 'button';
        option.addEventListener('click', () => this.send({ action: 'park', snapshot: this.snapshot!.id, project: card.id, until }));
        menu.append(option);
      }
      later.append(summary, menu); bar.append(later);
    }
    const pin = button(card.pinned ? 'Unpin' : 'Pin for today', 'ghost', () => this.send({ action: card.pinned ? 'unpin' : 'pin', snapshot: this.snapshot!.id, project: card.id }), 'pin');
    pin.dataset.key = `pin-${card.id}`; pin.setAttribute('aria-pressed', String(card.pinned)); bar.append(pin);
    bar.append(h('span', 'spacer'));
    const mark = button(seen ? 'Seen' : 'Mark seen', seen ? 'ghost cuSeenDone' : 'secondary cuMark', () => this.send({ action: 'acknowledge', snapshot: this.snapshot!.id, projects: [card.id] }), 'check');
    mark.dataset.key = `seen-${card.id}`; mark.disabled = seen || !card.changed || !!this.busy;
    mark.title = seen ? 'You marked this snapshot seen. New activity will appear as new.' : 'Remember this captured state as read. Work that arrives later stays new.';
    bar.append(mark);
    return bar;
  }
  private recall(card: CatchupCard) {
    const list = h('dl', 'cuRecall');
    for (const row of card.recall) {
      const item = h('div', 'cuRecallRow');
      const value = h('dd', '');
      if (row.editable && this.editing === card.id) value.append(this.purposeEditor(card, row));
      else {
        value.append(md('span', '', row.text));
        const source = h('small', ''); source.append(confidence(row.confidence, row.source), document.createTextNode(` ${row.source}`));
        value.append(source);
        if (row.editable) { const edit = button(row.source === 'Your note' ? 'Edit note' : 'Write a note', 'ghost cuEdit', () => { this.editing = card.id; this.open.add(`recall-${card.id}`); this.paint(); this.body.querySelector<HTMLInputElement>('.cuPurpose textarea')?.focus(); }, 'pencil'); edit.dataset.key = `edit-${card.id}`; value.append(edit); }
      }
      item.append(t('dt', '', row.label), value); list.append(item);
    }
    return list;
  }
  private purposeEditor(card: CatchupCard, row: Recollection) {
    const form = h('form', 'cuPurpose');
    const area = h('textarea'); area.rows = 2; area.maxLength = 600; area.placeholder = 'In your words: what is this project for, and what does done look like?';
    area.value = row.source === 'Your note' ? row.text : '';
    const save = button('Save note', 'primary', () => {}); save.type = 'submit';
    const cancel = button('Cancel', 'ghost', () => { this.editing = undefined; this.paint(); });
    form.append(area, h('div', 'cuPurposeActions')); form.lastElementChild!.append(save, cancel);
    form.addEventListener('submit', event => { event.preventDefault(); this.editing = undefined; this.send({ action: 'edit', snapshot: this.snapshot!.id, project: card.id, purpose: area.value }); });
    form.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); this.editing = undefined; this.paint(); } });
    form.append(t('small', 'cuMuted', 'Your note is yours: Catch-up shows it as the goal and never rewrites it.'));
    return form;
  }
  private evidence(card: CatchupCard) {
    const list = h('ul', 'cuEvidence');
    for (const item of card.evidence) {
      const row = h('li', `cuEvidenceRow ${item.kind}`);
      row.append(confidence(item.confidence), t('span', '', item.text));
      if (item.at) row.append(t('small', 'cuMuted', ago(item.at)));
      if (item.path) { const copy = button('', 'icon small', () => this.copy(item.path!), 'copy'); copy.title = `Copy path: ${item.path}`; copy.setAttribute('aria-label', 'Copy source path'); row.append(copy); }
      list.append(row);
    }
    if (!card.evidence.length) list.append(t('li', 'cuMuted', 'No evidence was collected for this project.'));
    return list;
  }
  private packetPanel(card: CatchupCard, packet: Packet) {
    const panel = h('section', 'cuPacket'); panel.setAttribute('aria-label', `Context packet for ${card.name}`);
    panel.append(h('div', 'cuPacketHead', `${icon('receipt')}<strong>Context for the agent</strong><span>Draft: edit freely. Nothing is sent until you press Send.</span>`));
    if (packet.headChanged) panel.append(t('p', 'cuPacketWarn', `The repository moved to ${packet.headChanged} after this check. The packet says so; consider refreshing first.`));
    const area = h('textarea'); area.value = packet.text; area.rows = Math.min(14, packet.text.split('\n').length + 1); area.spellcheck = false;
    panel.append(area);
    const actions = h('div', 'cuActions');
    const go = (target: 'new' | 'last' | 'folder') => { this.post({ type: 'catchup', action: 'resume', snapshot: this.snapshot!.id, project: card.id, target, text: area.value }); this.done(); };
    if (packet.current) {
      actions.append(button('Open in a new chat', 'primary', () => go('new'), 'message'));
      if (packet.archiveId) actions.append(button('Continue last chat', 'secondary', () => go('last'), 'book'));
    } else actions.append(button(`Open ${packet.name}`, 'primary', () => go('folder'), 'folder'));
    actions.append(button('Copy', 'ghost', () => this.copy(area.value), 'copy'), h('span', 'spacer'),
      button('Cancel', 'ghost', () => { this.packetCard = undefined; this.packet = undefined; this.paint(); }));
    panel.append(actions);
    return panel;
  }

  /** A receipt action can be ticked off; the ledger remembers it per receipt, and Undo brings it back. */
  private doneButton(key: string, label: string, title: string) {
    const done = button(label, 'ghost cuDone', () => this.send({ action: 'done', snapshot: this.snapshot!.id, keys: [key] }), 'check');
    done.title = title; done.dataset.key = `done-${key}`; done.disabled = !!this.busy;
    return done;
  }

  // ---- Handoff history: one line each, expandable to the full receipt ----
  private timelineList(items: TimelineItem[], showProject: boolean) {
    const list = h('ol', 'cuTimeline');
    for (const item of items) {
      const entry = h('li', `cuUpdate ${item.status} tone-${OUTCOME[item.outcome].tone}`);
      const details = h('details', ''); details.dataset.fold = `receipt-${item.key}`;
      if (this.open.has(`receipt-${item.key}`)) details.open = true;
      details.addEventListener('toggle', () => { if (details.open) this.open.add(`receipt-${item.key}`); else this.open.delete(`receipt-${item.key}`); });
      const summary = h('summary', 'cuUpdateLine'); summary.dataset.key = `receipt-${item.key}`;
      summary.append(h('span', 'cuOutcome', OUTCOME[item.outcome].glyph), ...(showProject ? [t('span', 'cuProjectTag', item.projectName)] : []), md('span', 'cuUpdateText', item.line));
      const meta = [item.source, item.at ? ago(item.at) : '', item.status === 'superseded' ? 'superseded' : '', item.promptsAfter ? plural(item.promptsAfter, 'prompt') + ' since' : ''].filter(Boolean).join(' · ');
      summary.append(t('small', 'cuUpdateMeta', meta));
      const open = item.actions.filter(action => !action.doneAt).length;
      if (open && item.status === 'current') summary.append(t('span', 'cuNew', `${open} open`));
      details.append(summary, this.receiptBody(item));
      entry.append(details); list.append(entry);
    }
    if (!items.length) list.append(t('li', 'cuMuted', 'No handoffs in the checked conversations yet.'));
    return list;
  }
  private receiptBody(item: TimelineItem) {
    const body = h('div', 'cuReceipt');
    const rows = h('dl', 'cuReceiptRows');
    for (const [label, value] of [['Changed', item.handoff.changed], ['Checks', item.handoff.checks], ['State', item.handoff.state], ['Evidence', item.handoff.evidence]] as const) {
      if (!meaningful(value)) continue;
      const row = h('div', ''); row.append(t('dt', '', label), md('dd', '', value)); rows.append(row);
    }
    body.append(rows);
    for (const action of item.actions) body.append(this.actionRow(action, false));
    const tools = h('div', 'cuActions');
    tools.append(button('Copy', 'ghost', () => this.copy(handoffMarkdown(item.handoff)), 'copy'));
    const card = this.card(item.project);
    if (card?.resumable) {
      const resume = button(item.status === 'current' ? 'Resume from this' : 'Resume from here', 'ghost', () => {
        this.tab = 'review'; this.open.add(item.project); this.send({ action: 'packet', snapshot: this.snapshot!.id, project: item.project, receipt: item.key }, 'Preparing context…');
      }, 'play');
      resume.title = 'Prepare a resume draft from this handoff. Nothing is sent until you press Send.';
      tools.append(resume);
    }
    body.append(tools);
    return body;
  }
  /** One action: a checkbox you can tick (and untick), what it is, and where it came from. */
  private actionRow(action: ActionItem, showProject: boolean, draggable = false) {
    const row = h(draggable ? 'li' : 'div', `cuAction${action.doneAt ? ' done' : ''}`);
    row.dataset.action = action.key;
    if (draggable) {
      row.draggable = true;
      row.append(h('span', 'cuGrip', '<svg viewBox="0 0 10 16" aria-hidden="true"><circle cx="3" cy="3" r="1.3"/><circle cx="7" cy="3" r="1.3"/><circle cx="3" cy="8" r="1.3"/><circle cx="7" cy="8" r="1.3"/><circle cx="3" cy="13" r="1.3"/><circle cx="7" cy="13" r="1.3"/></svg>'));
    }
    const box = h('input'); box.type = 'checkbox'; box.checked = !!action.doneAt; box.dataset.key = `check-${action.key}`; box.disabled = !!this.busy;
    box.setAttribute('aria-label', `${action.doneAt ? 'Mark not done' : 'Mark done'}: ${action.text}`);
    box.addEventListener('change', () => this.send({ action: box.checked ? 'done' : 'undone', snapshot: this.snapshot!.id, keys: [action.key] }));
    const words = h('span', 'cuActionText');
    words.append(t('span', `cuKind ${action.kind}`, action.kind === 'decision' ? 'Decision' : action.kind === 'next' ? 'Next' : 'Open'), md('span', '', action.text));
    const meta = h('small', 'cuActionMeta');
    if (showProject) meta.append(t('span', 'cuProjectTag', action.projectName));
    meta.append(document.createTextNode(`${action.source}${action.at ? ` · ${ago(action.at)}` : ''}${action.doneAt ? ` · done ${ago(action.doneAt)}` : ''}`));
    words.append(meta);
    row.append(box, words);
    return row;
  }

  // ---- Board: drag projects between lanes; each move is an explicit, reversible action ----
  private laneOf(card: CatchupCard): Lane {
    if (card.pinned) return 'focus';
    if (card.parked) return 'later';
    if (card.label === 'waiting') return 'waiting';
    if (card.label === 'choice' || card.changed && card.label !== 'unknown') return 'next';
    return 'quiet';
  }
  private board(snapshot: CatchupSnapshot) {
    const wrap = h('section', 'cuBoard'); wrap.setAttribute('aria-label', 'Project board');
    wrap.append(t('p', 'cuLead', 'Drag a project to Focus (pinned for today), Later (parked) or Done (its actions ticked and the card marked seen). Waiting and Quiet follow each project’s state. Alt+Arrow keys reorder within a lane.'));
    const ordered = snapshot.order.map(id => this.card(id)).filter((card): card is CatchupCard => !!card);
    for (const lane of LANES) {
      const cards = ordered.filter(card => this.laneOf(card) === lane.id);
      const section = h('section', `cuLane ${lane.id}`); section.dataset.lane = lane.id;
      const head = h('div', 'cuLaneHead'); head.append(t('h4', '', lane.title), t('span', 'cuCount', String(cards.length)), t('small', '', lane.hint));
      const list = h('div', 'cuLaneList'); list.setAttribute('role', 'list'); list.setAttribute('aria-label', lane.title);
      for (const card of cards) list.append(this.boardCard(card, lane.id, cards));
      if (!cards.length) list.append(t('p', 'cuLaneEmpty', lane.empty));
      this.dropTarget(section, lane.id, list);
      section.append(head, list); wrap.append(section);
    }
    const done = h('div', 'cuDoneZone', `${icon('check')}<span>Done: drop a project here to tick its open actions and mark it seen</span>`);
    done.dataset.lane = 'done'; this.dropTarget(done, 'done');
    wrap.append(done);
    return wrap;
  }
  private boardCard(card: CatchupCard, lane: Lane, siblings: CatchupCard[]) {
    const tone = card.parked ? 'teal' : LABEL[card.label].tone;
    const item = h('article', `cuBoardCard tone-${tone}`); item.setAttribute('role', 'listitem');
    item.draggable = true; item.tabIndex = 0; item.dataset.card = card.id; item.dataset.key = `board-${card.id}`;
    item.setAttribute('aria-label', `${card.name}, ${LANES.find(value => value.id === lane)!.title}. ${card.headline}`);
    const head = h('div', 'cuBoardHead');
    head.append(h('span', 'cuGrip', '<svg viewBox="0 0 10 16" aria-hidden="true"><circle cx="3" cy="3" r="1.3"/><circle cx="7" cy="3" r="1.3"/><circle cx="3" cy="8" r="1.3"/><circle cx="7" cy="8" r="1.3"/><circle cx="3" cy="13" r="1.3"/><circle cx="7" cy="13" r="1.3"/></svg>'),
      h('span', 'cuMarker', glyph(card.parked ? 'parked' : card.label)), t('strong', '', card.name));
    const open = (card.timeline[0]?.actions ?? []).filter(action => !action.doneAt).length;
    if (open) head.append(t('span', 'cuNew', `${open} open`));
    else if (card.changed && card.label !== 'unknown' && !this.reviewed.has(card.id)) head.append(t('span', 'cuNew', 'new'));
    item.append(head, md('p', 'cuBoardLine', card.parked ? this.parkText(card) : card.headline));
    if (card.next) { const next = h('p', 'cuBoardNext'); next.append(h('span', '', icon('arrow')), md('span', '', card.next.text)); item.append(next); }
    const moves = h('div', 'cuBoardMoves'); moves.setAttribute('role', 'group'); moves.setAttribute('aria-label', `Move ${card.name}`);
    for (const target of ['focus', 'next', 'later', 'done'] as const) {
      if (target === lane || (target === 'next' && (lane === 'waiting' || lane === 'quiet'))) continue;
      const label = target === 'focus' ? 'Focus' : target === 'next' ? 'Release' : target === 'later' ? 'Later' : 'Done';
      const move = button(label, 'ghost', () => this.moveTo(card.id, target), target === 'focus' ? 'pin' : target === 'later' ? 'moon' : target === 'done' ? 'check' : 'arrow');
      move.title = target === 'next' ? 'Unpin or unpark: back to its natural place' : `Move ${card.name} to ${label}`; move.dataset.key = `move-${target}-${card.id}`;
      moves.append(move);
    }
    const details = button('Details', 'ghost', () => { this.tab = 'review'; this.open.add(card.id); this.paint(); this.body.querySelector<HTMLElement>(`[data-card="${CSS.escape(card.id)}"] h4`)?.focus(); });
    moves.append(details);
    item.append(moves);
    // While dragging, the Done bar (always pinned to the bottom of the panel) grows into a clear target.
    item.addEventListener('dragstart', event => { this.dragging = card.id; event.dataTransfer?.setData('text/plain', card.id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'; item.classList.add('dragging'); this.body.classList.add('cuDragActive'); });
    item.addEventListener('dragend', () => { this.dragging = undefined; item.classList.remove('dragging'); this.body.classList.remove('cuDragActive'); this.body.querySelectorAll('.dropping').forEach(node => node.classList.remove('dropping')); });
    item.addEventListener('keydown', event => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      const index = siblings.findIndex(value => value.id === card.id);
      const target = event.key === 'ArrowUp' ? siblings[index - 1]?.id : siblings[index + 2]?.id;
      if (event.key === 'ArrowUp' && index === 0 || event.key === 'ArrowDown' && index === siblings.length - 1) return;
      this.send({ action: 'place', snapshot: this.snapshot!.id, project: card.id, ...(target ? { before: target } : {}) });
    });
    return item;
  }
  private dropTarget(node: HTMLElement, lane: Lane | 'done', list?: HTMLElement) {
    node.addEventListener('dragover', event => {
      if (!this.dragging) return;
      event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      node.classList.add('dropping');
    });
    node.addEventListener('dragleave', event => { if (!node.contains(event.relatedTarget as Node)) node.classList.remove('dropping'); });
    node.addEventListener('drop', event => {
      event.preventDefault(); event.stopPropagation(); node.classList.remove('dropping'); this.body.classList.remove('cuDragActive');
      const id = this.dragging ?? event.dataTransfer?.getData('text/plain'); this.dragging = undefined;
      if (!id) return;
      // Within a lane, the card lands before the card under the pointer.
      const under = list ? [...list.querySelectorAll<HTMLElement>('.cuBoardCard')].find(card => card.dataset.card !== id && event.clientY < card.getBoundingClientRect().top + card.offsetHeight / 2) : undefined;
      this.moveTo(id, lane, under?.dataset.card);
    });
  }
  private moveTo(id: string, lane: Lane | 'done', before?: string) {
    const card = this.card(id); if (!card || !this.snapshot) return;
    const snapshot = this.snapshot.id;
    const from = this.laneOf(card);
    if (lane === 'done') { this.send({ action: 'clear', snapshot, project: id }); return; }
    if (lane === from) { this.send({ action: 'place', snapshot, project: id, ...(before ? { before } : {}) }); return; }
    if (lane === 'focus') { this.send({ action: 'pin', snapshot, project: id }); return; }
    if (lane === 'later') { this.send({ action: 'park', snapshot, project: id, until: 'manual' }); return; }
    // Waiting, Up next and Quiet follow the project's state: releasing a pin or a park returns it there.
    if (card.pinned) this.send({ action: 'unpin', snapshot, project: id });
    else if (card.parked) this.send({ action: 'unpark', snapshot, project: id });
    else { this.problem = `${card.name} is in ${LANES.find(value => value.id === from)!.title} because of its state. Drag it to Focus, Later or Done instead.`; this.paint(); }
  }

  // ---- Handoffs: open actions across projects, then every receipt ----
  private handoffs(snapshot: CatchupSnapshot) {
    const wrap = h('section', 'cuHandoffs');
    const open = snapshot.actions.filter(action => !action.doneAt);
    const doneToday = snapshot.actions.filter(action => action.doneAt);
    const head = h('div', 'cuGroupHead');
    head.append(t('h4', '', `Open actions (${open.length})`), t('small', '', 'From each project’s latest handoff. Tick when done; drag to set your order.'));
    const tools = h('div', 'cuHeadTools');
    const standup = button('Copy standup', 'ghost', () => this.copy(this.standup(snapshot)), 'copy'); standup.dataset.key = 'standup';
    standup.title = 'Yesterday and today, one line per handoff, grouped by project, plus your open actions';
    tools.append(standup); head.append(tools);
    wrap.append(head);
    const list = h('ol', 'cuActionList');
    for (const action of open) list.append(this.actionRow(action, true, true));
    if (!open.length) list.append(t('li', 'cuLaneEmpty', 'Nothing open. Every action from the latest handoffs is done or none was recorded.'));
    this.sortable(list, snapshot);
    wrap.append(list);
    if (doneToday.length) {
      const done = this.fold(`Done today (${doneToday.length})`, 'done-today', [h('div', 'cuDoneList')]);
      done.querySelector('.cuDoneList')!.append(...doneToday.map(action => this.actionRow(action, true)));
      wrap.append(done);
    }
    const feed = snapshot.cards.flatMap(card => card.timeline).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    const projects = [...new Map(feed.map(item => [item.project, item.projectName])).entries()];
    const feedHead = h('div', 'cuGroupHead'); feedHead.append(t('h4', '', 'All handoffs'), t('small', '', `${feed.length} across ${plural(projects.length, 'project')}`));
    wrap.append(feedHead);
    if (projects.length > 1) {
      const chips = h('div', 'cuFilters'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Filter handoffs by project');
      for (const [id, name] of [['all', 'All'] as const, ...projects]) {
        const chip = button(name, `cuFilter${this.feedFilter === id ? ' on' : ''}`, () => { this.feedFilter = id; this.paint(); });
        chip.setAttribute('aria-pressed', String(this.feedFilter === id)); chip.dataset.key = `filter-${id}`; chips.append(chip);
      }
      wrap.append(chips);
    }
    const shown = feed.filter(item => this.feedFilter === 'all' || item.project === this.feedFilter);
    let day = '';
    let group: HTMLElement | undefined;
    for (const item of shown) {
      const label = dayLabel(item.at);
      if (label !== day) { day = label; wrap.append(t('h5', 'cuDay', label)); group = h('div', 'cuDayGroup'); wrap.append(group); }
      group!.append(this.timelineList([item], this.feedFilter === 'all'));
    }
    if (!shown.length) wrap.append(t('p', 'cuMuted', 'No handoffs found in the checked conversations. Agents add one at the end of substantive work.'));
    return wrap;
  }
  /** Drag to reorder open actions; Alt+Arrow keys do the same from the keyboard. The order is saved in your ledger. */
  private sortable(list: HTMLElement, snapshot: CatchupSnapshot) {
    const keys = () => [...list.querySelectorAll<HTMLElement>('[data-action]')].map(node => node.dataset.action!);
    const save = (order: string[]) => this.send({ action: 'orderActions', snapshot: snapshot.id, keys: order });
    let moving: HTMLElement | undefined;
    list.addEventListener('dragstart', event => { moving = (event.target as HTMLElement).closest<HTMLElement>('[data-action]') ?? undefined; moving?.classList.add('dragging'); event.dataTransfer?.setData('text/plain', moving?.dataset.action ?? ''); });
    list.addEventListener('dragover', event => {
      if (!moving) return;
      event.preventDefault();
      const after = [...list.querySelectorAll<HTMLElement>('[data-action]')].find(node => node !== moving && event.clientY < node.getBoundingClientRect().top + node.offsetHeight / 2);
      list.insertBefore(moving, after ?? null);
    });
    list.addEventListener('drop', event => { event.preventDefault(); });
    list.addEventListener('dragend', () => { if (!moving) return; moving.classList.remove('dragging'); moving = undefined; save(keys()); });
    list.addEventListener('keydown', event => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (!row || !event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      const order = keys(); const index = order.indexOf(row.dataset.action!); const target = index + (event.key === 'ArrowUp' ? -1 : 1);
      if (target < 0 || target >= order.length) return;
      [order[index], order[target]] = [order[target]!, order[index]!];
      save(order);
    });
  }
  /** A pasteable standup: one line per handoff since yesterday, grouped by project, then what is open. */
  private standup(snapshot: CatchupSnapshot): string {
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - 1);
    const lines = [`Standup, ${new Date().toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}`];
    for (const card of snapshot.cards) {
      const recent = card.timeline.filter(item => (item.at ?? 0) >= start.getTime());
      if (!recent.length) continue;
      lines.push('', card.name);
      for (const item of recent.slice().reverse()) lines.push(`- ${OUTCOME[item.outcome].word}: ${item.line}`);
    }
    const open = snapshot.actions.filter(action => !action.doneAt);
    if (open.length) { lines.push('', 'Open'); for (const action of open) lines.push(`- [${action.projectName}] ${action.text}`); }
    if (lines.length === 1) lines.push('', 'No handoffs since yesterday.');
    return lines.join('\n');
  }

  private footer(snapshot: CatchupSnapshot) {
    const footer = h('footer', 'cuFooter');
    const shown = [this.layout?.primary, ...(this.layout?.also ?? [])].map(id => id && this.card(id)).filter((card): card is CatchupCard => !!card);
    const unread = shown.filter(card => card.changed && !this.reviewed.has(card.id));
    const changedTotal = snapshot.cards.filter(card => card.changed).length;
    const text = h('div', 'cuFooterText');
    text.append(t('strong', '', unread.length ? `${plural(unread.length, 'card')} above ${unread.length === 1 ? 'is' : 'are'} unread.` : this.reviewed.size ? 'Everything shown is marked seen.' : 'Nothing above needs marking.'),
      t('small', '', changedTotal > shown.length ? 'Marking applies only to the cards shown. Others stay new.' : 'Seen means "I read this snapshot". New work will still show up.'));
    footer.append(text);
    if (unread.length) {
      const mark = button(`Mark ${unread.length === 1 ? 'it' : `these ${unread.length}`} seen`, 'secondary', () => this.send({ action: 'acknowledge', snapshot: snapshot.id, projects: unread.map(card => card.id) }), 'check');
      mark.dataset.key = 'mark-shown'; mark.disabled = !!this.busy; footer.append(mark);
    }
    const firstLook = snapshot.cards.filter(card => card.baseline === 'first look' && !this.reviewed.has(card.id));
    if (firstLook.length >= 4) {
      const baseline = button(this.baselineArmed ? `Confirm: mark all ${firstLook.length} current states seen` : 'Start from today…', this.baselineArmed ? 'secondary confirming' : 'ghost', () => {
        if (!this.baselineArmed) { this.baselineArmed = true; this.paint(); return; }
        this.baselineArmed = false; this.send({ action: 'baseline', snapshot: snapshot.id });
      });
      baseline.title = `Acknowledges today's state of ${firstLook.map(card => card.name).join(', ')}, so later reviews show only what is new.`;
      baseline.dataset.key = 'baseline'; footer.append(baseline);
    }
    const finish = button('Finish reviewing', 'primary', () => { this.send({ action: 'finish', snapshot: snapshot.id, projects: [...this.reviewed] }); this.mode = 'recap'; this.paint(); }, 'check');
    finish.dataset.key = 'finish'; footer.append(finish);
    return footer;
  }

  private recap(snapshot: CatchupSnapshot) {
    const wrap = h('section', 'cuRecap');
    wrap.append(h('div', 'cuRecapMark', '<svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="22"/><path d="m16 27 7 7 13-15"/></svg>'));
    const reviewed = snapshot.cards.filter(card => this.reviewed.has(card.id));
    const unread = snapshot.cards.filter(card => card.changed && card.label !== 'unknown' && !this.reviewed.has(card.id) && !card.parked);
    const gaps = snapshot.counts.unknown > 0 || snapshot.coverage.some(row => row.status !== 'ok');
    const title = !unread.length ? (gaps ? 'You’re caught up with the sources that could be checked.' : 'You’re caught up with the checked sources.') : 'Review finished. Unread cards stay new for next time.';
    wrap.append(t('h3', '', title));
    const list = h('dl', 'cuRecapList');
    const row = (label: string, value: string) => { const item = h('div', ''); item.append(t('dt', '', label), t('dd', '', value)); list.append(item); };
    row('Marked seen', reviewed.length ? reviewed.map(card => `${card.name}${card.where.includes('@') ? ` (${card.where.split('@')[1]!.split('·')[0]!.trim()})` : ''}`).join(', ') : 'Nothing this time. That is fine.');
    if (unread.length) row('Still new', unread.map(card => card.name).join(', '));
    const waiting = snapshot.cards.filter(card => card.label === 'waiting');
    if (waiting.length) row('Waiting on others', waiting.map(card => card.name).join(', '));
    const parked = snapshot.cards.filter(card => card.parked);
    if (parked.length) row('Parked', parked.map(card => card.name).join(', '));
    const lead = this.layout?.primary ? this.card(this.layout.primary) : undefined;
    row('Your next move', lead?.next ? `${lead.name}: ${lead.next.text}` : 'None needed right now.');
    const unknown = snapshot.cards.filter(card => card.label === 'unknown');
    if (unknown.length) row('Not checked', unknown.map(card => card.name).join(', '));
    wrap.append(list, t('p', 'cuStop', 'That is everything for now. You can close this and leave the rest alone.'));
    const actions = h('div', 'cuActions center');
    const close = button('Close', 'primary', () => { this.mode = 'review'; this.paint(); this.hide(); }); close.dataset.key = 'close';
    actions.append(close, button('Back to the cards', 'ghost', () => { this.mode = 'review'; this.paint(); }));
    wrap.append(actions);
    queueMicrotask(() => close.focus());
    return wrap;
  }

  private onboarding(snapshot: CatchupSnapshot) {
    const info = snapshot.onboarding!;
    const wrap = h('section', 'cuWelcome');
    wrap.append(h('div', `cuHero ${daypart()} compact`, '<div class="cuHorizon"><span class="cuSun"></span></div>'));
    wrap.append(t('h3', 'cuTitle', 'Choose what Catch-up follows'),
      t('p', 'cuLead', 'Pick the projects you care about now. Catch-up reads their Git state and your Jarvis, Claude and Codex conversations on this computer, only when you open it. It never marks anything seen on its own and never starts work.'));
    const options: { path: string; name: string; note: string }[] = [
      ...(info.current ? [{ ...info.current, note: 'Open in this window' }] : []),
      ...info.imported.map(item => ({ ...item, note: 'From your project-catchup selection' })),
      ...info.suggestions.map(item => ({ path: item.path, name: item.name, note: `${item.source === 'claude' ? 'Claude' : 'Codex'} session ${ago(item.lastAt)}` })),
    ];
    const list = h('div', 'cuPickList'); list.setAttribute('role', 'group'); list.setAttribute('aria-label', 'Projects to follow');
    for (const option of options) {
      const label = h('label', 'cuPick');
      const box = h('input'); box.type = 'checkbox'; box.checked = this.picks.has(option.path); box.dataset.key = `pick-${option.path}`;
      box.addEventListener('change', () => { if (box.checked) this.picks.add(option.path); else this.picks.delete(option.path); this.paintPickCount(); });
      const words = h('span', 'cuPickText'); words.append(t('strong', '', option.name), t('small', '', `${option.path} · ${option.note}`));
      label.append(box, words); list.append(label);
    }
    if (!options.length) list.append(t('p', 'cuMuted', 'No recent project folders were found. Add one below.'));
    wrap.append(list);
    const actions = h('div', 'cuActions');
    const follow = button('', 'primary cuFollowPicked', () => this.send({ action: 'follow', paths: [...this.picks] }, 'Following and taking a first look…'), 'check');
    follow.dataset.key = 'follow-picked';
    actions.append(follow, button('Add another folder…', 'secondary', () => this.send({ action: 'followPick' }), 'folder'));
    wrap.append(actions, t('p', 'cuMuted', 'Smoke-test folders are never offered. You can change the list any time from Projects.'));
    queueMicrotask(() => this.paintPickCount());
    return wrap;
  }
  private paintPickCount() {
    const follow = this.body.querySelector<HTMLButtonElement>('.cuFollowPicked');
    if (!follow) return;
    follow.querySelector('span')!.textContent = this.picks.size ? `Follow ${plural(this.picks.size, 'project')}` : 'Choose at least one';
    follow.disabled = !this.picks.size || !!this.busy;
  }

  private manage(snapshot: CatchupSnapshot) {
    const wrap = h('section', 'cuManage');
    const head = h('div', 'cuManageHead');
    head.append(t('h3', 'cuTitle', 'Projects you follow'), button('Back to review', 'ghost', () => { this.mode = 'review'; this.paint(); }, 'arrow'));
    wrap.append(head, t('p', 'cuLead', 'This order breaks ties inside each group. Unfollowing forgets its seen state and parking, nothing else.'));
    const list = h('ol', 'cuManageList');
    // The user's own order (what Move changes), not the attention order of the review.
    const order = snapshot.order.filter(id => this.card(id));
    order.forEach((id, index) => {
      const card = this.card(id)!;
      const item = h('li', 'cuManageRow');
      item.append(h('span', `cuMarker tone-${LABEL[card.label].tone}`, glyph(card.label)));
      const words = h('span', 'cuPickText'); words.append(t('strong', '', card.name), t('small', '', card.path)); item.append(words);
      const up = button('', 'icon small', () => this.send({ action: 'move', snapshot: snapshot.id, project: id, direction: 'up' }), 'chevron');
      up.classList.add('up'); up.disabled = index === 0; up.setAttribute('aria-label', `Move ${card.name} up`); up.dataset.key = `up-${id}`;
      const down = button('', 'icon small', () => this.send({ action: 'move', snapshot: snapshot.id, project: id, direction: 'down' }), 'chevron');
      down.disabled = index === order.length - 1; down.setAttribute('aria-label', `Move ${card.name} down`); down.dataset.key = `down-${id}`;
      const remove = button('Unfollow', 'ghost cuRemove', () => {
        if (remove.dataset.armed) { this.send({ action: 'unfollow', project: id }, 'Updating…'); return; }
        remove.dataset.armed = '1'; remove.querySelector('span')!.textContent = 'Confirm';
        setTimeout(() => { delete remove.dataset.armed; if (remove.isConnected) remove.querySelector('span')!.textContent = 'Unfollow'; }, 4000);
      });
      remove.setAttribute('aria-label', `Unfollow ${card.name}`);
      item.append(up, down, remove); list.append(item);
    });
    wrap.append(list);
    const actions = h('div', 'cuActions');
    if (snapshot.folder && !snapshot.cards.some(card => card.path === snapshot.folder)) actions.append(button('Follow this folder', 'secondary', () => this.send({ action: 'followCurrent' }, 'Following…'), 'plus'));
    actions.append(button('Add a folder…', 'secondary', () => this.send({ action: 'followPick' }), 'folder'));
    wrap.append(actions);
    return wrap;
  }

  /** The review as plain text: the accessible equivalent, and handy to paste into notes. */
  private plainText(snapshot: CatchupSnapshot): string {
    const lines = [`Catch-up, checked ${new Date(snapshot.capturedAt).toLocaleString()} on ${snapshot.host}`,
      `${snapshot.counts.followed} followed · ${snapshot.counts.changed} changed · ${snapshot.counts.choices} need your choice`, ''];
    for (const card of snapshot.cards) {
      lines.push(`${card.name} · ${card.parked ? 'Parked' : LABEL[card.label].text}${card.changed ? ' · new' : ''}`, `  ${card.headline}`);
      for (const line of card.delta.filter(value => value !== card.headline)) lines.push(`  - ${line}`);
      if (card.next) lines.push(`  Next (${card.next.confidence}): ${card.next.text}`);
      lines.push('');
    }
    const gaps = snapshot.coverage.filter(row => row.status !== 'ok');
    if (gaps.length) lines.push(`Coverage gaps: ${gaps.map(row => `${row.source}: ${row.detail}`).join(' ')}`);
    return lines.join('\n');
  }
}
