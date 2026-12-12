import { createHash } from 'node:crypto';
import { meaningful, type Handoff } from './handoff.js';
import type { ActionItem, CardLabel, CatchupCard, CatchupSnapshot, Confidence, EvidenceItem, FollowedProject, Ledger, ProjectObservation, Receipt, Recollection, SeenRecord, SessionEvidence, TimelineItem } from './types.js';

/**
 * Pure rules that turn observations and the user's ledger into ordered cards. No I/O, no clock reads and no model:
 * the same inputs always produce the same review, which is what makes "Why this first?" explainable.
 */
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const PROVIDERS: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
export const providerName = (id: string) => PROVIDERS[id] ?? id;
const clip = (text: string, max = 180) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat; };
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const short = (head?: string) => head ? head.slice(0, 7) : 'no commits yet';

/** What a "Mark seen" remembers: the captured state, never the state at the moment of clicking. */
export function seenRecord(observation: ProjectObservation, capturedAt: number): SeenRecord {
  const git = observation.git;
  return { capturedAt, fingerprint: fingerprint(observation), ...(git?.head ? { head: git.head } : {}), ...(git ? { branch: git.branch } : {}),
    dirty: (git?.dirty ?? []).map(file => `${file.path}\u0000${file.content}`).sort(), sessions: [...new Set(observation.sessions.map(item => item.fingerprint))].sort() };
}
/** Material state only: Git position, dirty contents and agent evidence. Live chat state is attention, not history. */
export function fingerprint(observation: ProjectObservation): string {
  const git = observation.git;
  return digest({ git: git ? { branch: git.branch, head: git.head ?? null, dirty: git.dirty.map(file => [file.path, file.status, file.content]) } : null,
    sessions: [...new Set(observation.sessions.map(item => item.fingerprint))].sort() });
}

const WAITING = /\b(?:wait(?:s|ing)?\s+(?:for|on)|awaiting|pending|blocked\s+(?:by|on)|depends\s+on|needs?\s+(?:review|approval)\s+from|reviewer)\b/i;
const OWNER_VERBS = /^(?:decide|choose|pick|confirm|approve|evaluate|select|agree)\b/i;
/** A receipt's open item is the owner's decision when it names them ("you", "Mostafa") or asks them to choose. */
export function ownerDecision(open: string, owners: string[]): boolean {
  if (!meaningful(open)) return false;
  const text = open.replace(/[`*_]/g, '').trim();
  const names = ['you', 'your', 'user', 'owner', ...owners.map(name => name.toLowerCase()).filter(name => name.length > 1)];
  const lead = text.split(/[\s:;,]/)[0]?.toLowerCase() ?? '';
  return OWNER_VERBS.test(text) || names.includes(lead) || new RegExp(`\\b(?:${names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i').test(text) && !WAITING.test(text);
}

interface Options { now: number; owners: string[]; folder?: string; home?: string; days: number; host: string; id: string; canOpenOther: boolean; today: string; dayStart?: number }

interface Located { receipt: Receipt; session: SessionEvidence; order: number }
/** Every receipt of a project across conversations, newest first. Copies of one conversation count once. */
export function receiptsOf(observation: ProjectObservation): Located[] {
  const found = new Map<string, Located>();
  for (const session of observation.sessions) {
    const list = session.receipts ?? [];
    list.forEach((receipt, index) => {
      // Archives have no per-reply time: earlier receipts sit just before the conversation's last change.
      const order = receipt.at ?? session.modifiedAt - (list.length - 1 - index);
      if (!found.has(receipt.key)) found.set(receipt.key, { receipt, session, order });
    });
  }
  return [...found.values()].sort((a, b) => b.order - a.order);
}
/**
 * The receipt that describes the present is the newest one in any conversation. Later prompts or newer conversations
 * without a receipt do not erase it; they make it older, and the card says how much.
 */
function latest(observation: ProjectObservation) {
  const sessions = [...observation.sessions].sort((a, b) => b.modifiedAt - a.modifiedAt);
  const newest = sessions[0];
  const all = receiptsOf(observation);
  const current = all[0];
  const from = current?.session;
  const isLast = !!current && from?.receipts.at(-1)?.key === current.receipt.key;
  const newer = from ? sessions.filter(item => item !== from && item.modifiedAt > from.modifiedAt && !item.aliases.includes(from.path) && item.id !== from.id).length : 0;
  const stale = [isLast && from!.promptsAfter ? `${plural(from!.promptsAfter, 'prompt')} since` : '', newer ? `${plural(newer, 'newer conversation')} since` : ''].filter(Boolean).join(', ');
  return { sessions, newest, all, current, from, handoff: current?.receipt.handoff, stale };
}
const actionKey = (receipt: string, field: 'next' | 'open') => `${receipt}:${field}`;
const sessionLabel = (session: SessionEvidence) => `${providerName(session.provider)}${session.source === 'jarvis' ? ' in Jarvis' : ''}`;
const handoffSource = (session: SessionEvidence) => `${sessionLabel(session)} handoff`;

function describeDelta(observation: ProjectObservation, seen: SeenRecord | undefined): string[] {
  const git = observation.git;
  const lines: string[] = [];
  const { newest, sessions, handoff, from } = latest(observation);
  if (!seen) {
    if (git) lines.push(`On ${git.branch} at ${short(git.head)}${git.dirty.length ? `, ${plural(git.dirty.length, 'uncommitted file')}` : ', clean'}.`);
    if (handoff && from) lines.push(`${sessionLabel(from)} reported: ${clip(handoff.changed, 160)}`);
    else if (newest?.ask) lines.push(`Last request in ${sessionLabel(newest)}: “${clip(newest.ask, 140)}”`);
    return lines;
  }
  if (git) {
    if (seen.branch && seen.branch !== git.branch) lines.push(`Switched from ${seen.branch} to ${git.branch}.`);
    if (git.since?.length) {
      const subjects = git.since.slice(0, 2).map(commit => clip(commit.subject, 70)).join('; ');
      lines.push(`${plural(git.since.length, 'new commit')}${git.sinceTruncated ? '+' : ''}: ${subjects}${git.since.length > 2 ? '…' : ''}`);
    } else if (seen.head && git.head && seen.head !== git.head) lines.push(`HEAD moved from ${short(seen.head)} to ${short(git.head)} (rewritten history or another branch).`);
    const before = new Map(seen.dirty.map(row => { const [path, content] = row.split('\u0000'); return [path!, content!]; }));
    const now = new Map(git.dirty.map(file => [file.path, file.content]));
    const added = [...now.keys()].filter(path => !before.has(path));
    const edited = [...now.keys()].filter(path => before.has(path) && before.get(path) !== now.get(path));
    const cleaned = [...before.keys()].filter(path => !now.has(path));
    const parts = [added.length ? `${plural(added.length, 'file')} newly modified` : '', edited.length ? `${plural(edited.length, 'file')} edited again` : '',
      cleaned.length ? `${plural(cleaned.length, 'file')} no longer modified` : ''].filter(Boolean);
    if (parts.length) lines.push(`${parts.join(', ')}.`);
  }
  const known = new Set(seen.sessions);
  const fresh = sessions.filter(item => !known.has(item.fingerprint));
  for (const session of fresh.slice(0, 2)) {
    if (session.handoff) lines.push(`${sessionLabel(session)} reported: ${clip(session.handoff.changed, 150)}`);
    else if (session.reply) lines.push(`${sessionLabel(session)} replied${session.ask ? ` to “${clip(session.ask, 70)}”` : ''}.`);
    else if (session.ask) lines.push(`New request in ${sessionLabel(session)}: “${clip(session.ask, 100)}”`);
  }
  if (fresh.length > 2) lines.push(`${plural(fresh.length - 2, 'more conversation')} with new activity.`);
  return lines;
}

function label(observation: ProjectObservation, changed: boolean, owners: string[], done: Ledger['done'] = {}): { label: CardLabel; why: string; open?: CatchupCard['open'] } {
  const { from: newest, current, stale } = latest(observation);
  // An open item you marked done no longer decides anything.
  const handoff = current && !done[actionKey(current.receipt.key, 'open')] ? current.receipt.handoff : undefined;
  const open = handoff && newest && meaningful(handoff.open) ? { text: handoff.open, confidence: 'reported' as Confidence, source: handoffSource(newest),
    key: actionKey(current!.receipt.key, 'open'), ...(stale ? { stale } : {}) } : undefined;
  if (!observation.git && !observation.sessions.length) return { label: 'unknown', why: `Its sources could not be read${observation.problems[0] ? `: ${observation.problems[0]}` : ''}.` };
  if (observation.live?.waiting) return { label: 'choice', why: 'A chat in this folder is waiting for your answer (observed in this window). Decisions come first.',
    open: { text: observation.live.waiting === 1 ? 'A Jarvis chat is waiting for your approval or answer.' : `${observation.live.waiting} Jarvis chats are waiting for your answers.`, confidence: 'observed', source: 'Open chats in this window' } };
  if (handoff && newest && ownerDecision(handoff.open, owners)) return { label: 'choice', why: `The latest ${handoffSource(newest)} leaves a decision with you (reported). Decisions come first.`, open };
  if (current && (current.receipt.handoff.outcome === 'blocked' && !done[actionKey(current.receipt.key, 'next')] || handoff && WAITING.test(handoff.open))) return { label: 'waiting', why: 'Its latest handoff says it is blocked or waiting on someone else (reported).', open };
  if (!observation.git) return { label: 'unknown', why: `Git could not be read, so the code state is unknown${observation.problems[0] ? `: ${observation.problems[0]}` : ''}.`, open };
  if (changed) return { label: 'ready', why: '', open };
  return { label: 'quiet', why: 'Nothing material changed in the checked sources since you marked it seen.', open };
}

function recall(project: FollowedProject, observation: ProjectObservation, capturedAt: number): Recollection[] {
  const { newest, handoff: receipt, from, stale } = latest(observation);
  const rows: Recollection[] = [];
  if (project.purpose) rows.push({ label: 'Goal', text: project.purpose, confidence: 'observed', source: 'Your note', editable: true });
  else if (newest?.ask || newest?.title) rows.push({ label: 'Goal', text: `You asked: “${clip((newest.ask ?? newest.title)!, 220)}”`, confidence: 'observed',
    source: newest.ask ? `Your last request in ${sessionLabel(newest)}` : `The opening request of the latest ${sessionLabel(newest)} conversation`, editable: true });
  else rows.push({ label: 'Goal', text: 'No goal recorded yet.', confidence: 'unknown', source: 'Add a note so future you knows why this matters', editable: true });
  if (receipt && from) rows.push({ label: 'Last result', text: `${receipt.outcome === 'unknown' ? '' : `${receipt.outcome[0]!.toUpperCase()}${receipt.outcome.slice(1)}: `}${clip(receipt.changed, 240)}`,
    confidence: 'reported', source: `${handoffSource(from)}${stale ? ` (${stale})` : ''}` });
  else if (newest?.reply) rows.push({ label: 'Last result', text: clip(newest.reply, 240), confidence: 'reported', source: `${sessionLabel(newest)} reply, no handoff block` });
  const git = observation.git;
  if (git) rows.push({ label: 'Verified', text: `${git.branch} at ${short(git.head)}, ${git.dirty.length ? plural(git.dirty.length, 'uncommitted file') : 'clean working tree'}.`,
    confidence: 'observed', source: `Git, read ${new Date(capturedAt).toISOString()}` });
  if (receipt && from && meaningful(receipt.checks)) rows.push({ label: 'Verified', text: `Checks the agent reported: ${clip(receipt.checks, 220)}`, confidence: 'reported', source: `${handoffSource(from)}; not re-run by Jarvis` });
  if (receipt && from && meaningful(receipt.open)) rows.push({ label: 'Open question', text: clip(receipt.open, 220), confidence: 'reported', source: handoffSource(from) });
  return rows;
}

function evidence(observation: ProjectObservation, capturedAt: number): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  const git = observation.git;
  if (git) {
    items.push({ kind: 'git', confidence: 'observed', at: capturedAt, text: `Branch ${git.branch} at ${short(git.head)}${git.upstream ? `; ${git.upstream.ahead} ahead, ${git.upstream.behind} behind upstream` : ''}.` });
    if (git.dirty.length) items.push({ kind: 'git', confidence: 'observed', at: capturedAt,
      text: `Uncommitted: ${git.dirty.slice(0, 6).map(file => file.path).join(', ')}${git.dirty.length > 6 ? ` and ${git.dirty.length - 6} more` : ''}.` });
    for (const commit of (git.since?.length ? git.since : git.commits).slice(0, 3)) items.push({ kind: 'git', confidence: 'observed', text: `${commit.hash} ${commit.date} ${clip(commit.subject, 90)}` });
  }
  if (observation.live?.waiting || observation.live?.busy) items.push({ kind: 'live', confidence: 'observed', at: capturedAt,
    text: [observation.live.waiting ? `${plural(observation.live.waiting, 'chat')} waiting for you` : '', observation.live.busy ? `${plural(observation.live.busy, 'chat')} working` : ''].filter(Boolean).join(', ') + ' in this window.' });
  for (const session of [...observation.sessions].sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, 5)) {
    items.push({ kind: 'session', confidence: session.handoff ? 'reported' : 'unknown', at: session.modifiedAt, path: session.path,
      text: `${sessionLabel(session)}: ${clip(session.title || session.ask || 'Untitled conversation', 90)}${session.handoff ? ' · handoff included' : ' · no handoff block'}${session.aliases.length ? ` · ${plural(session.aliases.length, 'copy', 'copies')} grouped` : ''}` });
  }
  for (const problem of observation.problems) items.push({ kind: 'coverage', confidence: 'unknown', text: problem });
  return items;
}

function headline(card: Pick<CatchupCard, 'label' | 'delta' | 'changed' | 'open' | 'problems'>, handoff: Handoff | undefined): string {
  if (card.label === 'choice' && card.open) return clip(card.open.text, 150);
  if (card.label === 'unknown') return card.problems[0] ? clip(card.problems[0], 150) : 'State unknown: sources could not be read.';
  if (card.label === 'waiting' && card.open) return /^wait/i.test(card.open.text.trim()) ? clip(card.open.text, 150) : `Waiting: ${clip(card.open.text, 140)}`;
  if (!card.changed) return 'No change since you marked it seen.';
  return card.delta[0] ?? (handoff ? clip(handoff.changed, 150) : 'Changed since your last review.');
}

const tilde = (path: string, home?: string) => home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
/** Rank within the review: pins, owner decisions, changed work, unknown coverage, waiting, quiet. Never churn or age. */
const RANK: Record<CardLabel, number> = { choice: 1, ready: 2, unknown: 3, waiting: 4, quiet: 5 };

export function reduce(observations: ProjectObservation[], ledger: Ledger, options: Options): CatchupSnapshot {
  const byId = new Map(observations.map(item => [item.id, item]));
  const order = new Map(ledger.projects.map((project, index) => [project.id, index]));
  const cards: (CatchupCard & { rank: number })[] = [];
  for (const project of ledger.projects) {
    const observation = byId.get(project.id) ?? { id: project.id, path: project.path, sessions: [], problems: ['Not collected in this review.'] };
    const seen = ledger.seen[project.id];
    const print = fingerprint(observation);
    const changed = !seen || seen.fingerprint !== print;
    const { handoff, newest, from, current: located, stale, all } = latest(observation);
    const done = ledger.done ?? {};
    const state = label(observation, changed, options.owners, done);
    const preference = ledger.attention[project.id] ?? {};
    const pinned = preference.pinnedOn === options.today;
    // "Until something changes" ends by itself; dates end at their time. Parking never hides a decision from the count.
    const park = preference.parked;
    const parked = park && !(park.until === 'change' && park.fingerprint !== print) && !(park.resumeAt && park.resumeAt <= options.now) ? park : undefined;
    const delta = changed ? describeDelta(observation, seen) : [];
    const nextKey = located ? actionKey(located.receipt.key, 'next') : '';
    const next = handoff && from && meaningful(handoff.next) && !done[nextKey] ? { text: handoff.next, confidence: 'reported' as Confidence, source: handoffSource(from), key: nextKey, ...(stale ? { stale } : {}) }
      : state.label === 'choice' && observation.live?.waiting ? { text: 'Open the waiting chat and answer it.', confidence: 'observed' as Confidence, source: 'Open chats in this window' } : undefined;
    const current = !!options.folder && options.folder === project.path;
    const card: CatchupCard & { rank: number } = {
      id: project.id, name: project.name, path: project.path, label: state.label, changed, baseline: seen ? 'acknowledged' : 'first look',
      ...(seen ? { acknowledgedAt: seen.capturedAt } : {}), headline: '', delta, ...(next ? { next } : {}), ...(state.open ? { open: state.open } : {}),
      reason: pinned ? 'You pinned this project for today, so it leads the review.'
        : state.why || (seen ? 'It changed since you last marked it seen, and nothing else needs a decision first.' : 'First look: there is no acknowledged baseline yet, so this shows its current state.'),
      recall: recall(project, observation, options.now), evidence: evidence(observation, options.now),
      where: [tilde(project.path, options.home), observation.git ? `${observation.git.branch} @ ${short(observation.git.head)}` : '', observation.git?.dirty.length ? plural(observation.git.dirty.length, 'uncommitted file') : ''].filter(Boolean).join(' · '),
      pinned, ...(parked ? { parked: { until: parked.until, ...(parked.resumeAt ? { resumeAt: parked.resumeAt } : {}) } } : {}),
      current, resumable: current || options.canOpenOther, ...(newest ? { latestAt: located?.receipt.at ?? newest.modifiedAt } : {}), problems: observation.problems,
      timeline: timeline(project, all, done, options.owners),
      doneCount: located ? (['next', 'open'] as const).filter(field => done[actionKey(located.receipt.key, field)]).length : 0,
      rank: pinned ? 0 : parked ? 6 : RANK[state.label],
    };
    card.headline = headline(card, handoff);
    cards.push(card);
  }
  cards.sort((a, b) => a.rank - b.rank || (order.get(a.id)! - order.get(b.id)!));
  const actions = openActions(cards, ledger, options.dayStart ?? options.now - 86_400_000);
  const leading = cards.map((card, index) => ({ card, index })).filter(({ card }) => card.rank <= 2 && (card.rank === 0 || card.changed || card.label === 'choice'));
  const primary = leading[0]?.index;
  const also = leading.slice(1, 3).map(item => item.index);
  return {
    id: options.id, capturedAt: options.now, host: options.host, days: options.days,
    cards: cards.map(({ rank: _rank, ...card }) => card), ...(primary !== undefined ? { primary } : {}), also, actions, order: ledger.projects.map(project => project.id),
    counts: { followed: cards.length, changed: cards.filter(card => card.changed && card.label !== 'unknown').length, choices: cards.filter(card => card.label === 'choice').length,
      parked: cards.filter(card => card.parked).length, unknown: cards.filter(card => card.label === 'unknown').length },
    coverage: [], ...(ledger.reviews.at(-1) ? { lastReviewAt: ledger.reviews.at(-1)!.at } : {}), ...(options.folder ? { folder: options.folder } : {}),
  };
}

/**
 * The small context packet a resumed chat starts from. It is a draft the user reviews and sends; reported facts are
 * labelled as claims, and the agent is told to re-check the tree before acting.
 */
export function contextPacket(project: FollowedProject, observation: ProjectObservation, capturedAt: number, headNow?: string, receiptKey?: string): string {
  const { newest, all, current } = latest(observation);
  const git = observation.git;
  // Resuming from an older handoff in the timeline uses that receipt instead of the newest.
  const chosen = (receiptKey && all.find(item => item.receipt.key === receiptKey)) || current;
  const receipt = chosen?.receipt.handoff; const from = chosen?.session;
  const lines = [`I'm resuming work on ${project.name} (${project.path}).`, ''];
  if (project.purpose) lines.push(`Goal (my note): ${project.purpose}`);
  else if (newest?.ask) lines.push(`My last request was: “${clip(newest.ask, 300)}”`);
  else if (newest?.title) lines.push(`The latest conversation started with: “${clip(newest.title, 300)}”`);
  if (git) {
    const files = git.dirty.slice(0, 8).map(file => file.path).join(', ');
    lines.push(`Repository when I last looked (${new Date(capturedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC): ${git.branch} at ${short(git.head)}, ${git.dirty.length ? `${plural(git.dirty.length, 'uncommitted file')} (${files}${git.dirty.length > 8 ? ', …' : ''})` : 'clean'}.`);
    if (headNow && git.head && headNow !== git.head) lines.push(`Note: HEAD has since moved to ${short(headNow)}. Re-read the recent history first.`);
    const commits = (git.since?.length ? git.since : git.commits).slice(0, 3);
    if (commits.length) lines.push(`Recent commits: ${commits.map(commit => `${commit.hash} ${clip(commit.subject, 60)}`).join('; ')}.`);
  }
  if (receipt && from) {
    lines.push('', `${chosen === current ? 'The last handoff' : 'An earlier handoff I want to pick up from'} (reported by ${sessionLabel(from)}, not verified):`,
      `- Outcome: ${receipt.outcome}; ${clip(receipt.changed, 220)}`,
      ...(meaningful(receipt.checks) ? [`- Checks: ${clip(receipt.checks, 200)}`] : []),
      ...(meaningful(receipt.open) ? [`- Open: ${clip(receipt.open, 200)}`] : []),
      ...(meaningful(receipt.next) ? [`- Next: ${clip(receipt.next, 200)}`] : []));
  }
  lines.push('', `Before changing anything, check the current git status${receipt ? ', treat the handoff as a claim to verify,' : ''} and confirm the next step with me.`);
  return lines.join('\n');
}

/** One line per handoff, newest first; the newest is current and the rest are superseded history. */
function timeline(project: FollowedProject, all: Located[], done: NonNullable<Ledger['done']>, owners: string[]): TimelineItem[] {
  return all.slice(0, 12).map((item, index) => {
    const { handoff } = item.receipt;
    const source = sessionLabel(item.session);
    const actions: ActionItem[] = [];
    for (const field of ['open', 'next'] as const) {
      if (!meaningful(handoff[field])) continue;
      const key = actionKey(item.receipt.key, field);
      actions.push({ key, project: project.id, projectName: project.name, kind: field === 'next' ? 'next' : ownerDecision(handoff.open, owners) ? 'decision' : 'open',
        text: handoff[field], source: `${source} handoff`, ...(item.receipt.at ? { at: item.receipt.at } : {}), ...(done[key] ? { doneAt: done[key]!.at } : {}) });
    }
    return { key: item.receipt.key, project: project.id, projectName: project.name, ...(item.receipt.at ? { at: item.receipt.at } : { at: item.session.modifiedAt }),
      source, outcome: handoff.outcome, line: clip(handoff.changed, 140), handoff, status: index === 0 ? 'current' : 'superseded',
      promptsAfter: index === 0 && item.session.receipts.at(-1)?.key === item.receipt.key ? item.session.promptsAfter : 0, actions };
  });
}
/**
 * Open actions across projects, from each project's current receipt: your dragged order first, then the review's
 * attention order with decisions before next steps. Items done today follow, so a tick can be undone.
 */
function openActions(cards: CatchupCard[], ledger: Ledger, dayStart: number): ActionItem[] {
  const priority = new Map((ledger.actionOrder ?? []).map((key, index) => [key, index]));
  const items = cards.flatMap((card, rank) => (card.timeline[0]?.actions ?? []).map(action => ({ action, rank })));
  const open = items.filter(item => !item.action.doneAt).sort((a, b) =>
    (priority.get(a.action.key) ?? Infinity) - (priority.get(b.action.key) ?? Infinity) || a.rank - b.rank || (a.action.kind === 'next' ? 1 : 0) - (b.action.kind === 'next' ? 1 : 0));
  const doneToday = items.filter(item => item.action.doneAt && item.action.doneAt >= dayStart).sort((a, b) => b.action.doneAt! - a.action.doneAt!);
  return [...open, ...doneToday].map(item => item.action);
}
