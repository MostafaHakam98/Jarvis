import { handoffBrief, tokenCount, type Brief } from './handoff-brief.js';
import { expandSharedSkill } from './shared-layer.js';
import { cleanSessionTitle, smartSessionTitle } from './session-names.js';
import { createHash, randomUUID } from 'node:crypto';
import type { HistorySnapshot } from './history.js';
import { inactiveEntries } from './history.js';
import { ActionFailure } from '@jarvis/audio/errors';
import { unattendedRefusal, type UnattendedAllow } from './unattended.js';
import { clip, LIMIT_TEXT, SignInRequired, UsageLimitReached, type Agent, type AgentEvent, type AgentId, type RunOptions, type Answer, type Ask, type Mode, type ToolStatus, type ImageInput, type Usage } from './agents/types.js';
import { imageUrl } from './attachments.js';
import { brief, worthRefining, type Refiner } from './refine.js';
import { doing } from './activity.js';
import type { WorkJournal, WorkRecovery } from './recovery.js';

export type Entry = (
  | { kind: 'worker'; id: string; label: string; parentId?: string; status: import('./agents/types.js').WorkerStatus; prompt?: string; result?: string }
  /** refined: the enhanced prompt actually sent, and which model wrote it. */
  /** via: the channel a remote request came from ("telegram"); absent for requests typed or spoken here. */
  /** promptId: the provider's id for this prompt, which lets the agent branch its conversation when the prompt is edited. */
  | { kind: 'user'; id: string; text: string; attachments: string[]; history?: boolean; refined?: string; refinedBy?: string; via?: string; voice?: boolean; promptId?: string }
  | { kind: 'assistant'; id: string; text: string; history?: boolean }
  | { kind: 'thinking'; id: string; text: string }
  | { kind: 'tool'; id: string; title: string; detail?: string; fullDetail?: string; status: ToolStatus; output?: string }
  | { kind: 'ask'; id: string; ask: Ask; state: 'pending' | 'answered' | 'expired'; answer?: Answer }
  | { kind: 'notice'; id: string; text: string; tone: 'info' | 'error' }
  | { kind: 'done'; id: string; text: string }
  | { kind: 'divider'; id: string; text: string }
) & { workerId?: string };
export interface Attachment { id: string; label: string; content: string; image?: ImageInput }
export interface QueuedFile { id: string; label: string; preview?: string; detail?: string }
export interface ConversationRef { id: string; title: string }
/** Host-owned context refreshed at delivery, including for resumed sessions and queued requests. */
export interface TurnContext { label: string; text: string }
export interface ChatState {
  recoveryError?: string;
  queueSending?: string;
  /** Epoch ms when a paused queue resumes by itself after a usage limit resets. */
  queueResumesAt?: number;
  /** True while the queue is paused because the active provider hit a usage limit. */
  queueLimit?: boolean;
  /** The reply is complete, but the agent continues by itself when this background work finishes. */
  background?: string[];
  earlierMessages?: number;
  agent: AgentId; mode: Mode; busy: boolean; status?: string; enhancing?: boolean;
  /** editing: open in the queue editor, which then also gets each attachment's preview (images) or content (text). */
  queue?: { id: string; text: string; attachments: string[]; mode: Mode; interrupted?: boolean; reviewKey?: string; editing?: boolean; files?: QueuedFile[] }[]; queuePaused?: boolean;
  conversation?: ConversationRef; attachments: { id: string; label: string; preview?: string; detail?: string }[]; usage?: Usage;
}
export type ChatPatch =
  | { type: 'state'; state: ChatState }
  | { type: 'entries'; entries: Entry[] }
  | { type: 'entry'; entry: Entry }
  | { type: 'append'; id: string; delta: string };
/** Why a provider's active login cannot take a turn. limit: plan or rate limit (resetsAt: epoch ms, when known). signIn: login missing or expired. */
export type Unavailable = { kind: 'limit'; resetsAt?: number | undefined } | { kind: 'signIn' };
/**
 * Which login takes a chat's turns. The host owns accounts, settings and which providers are ready; the chat only asks
 * and follows. Today it routes around used-up and signed-out logins; it is also where routing by other policies plugs in.
 */
export interface ChatFailover {
  /**
   * The active login of this provider could not take the turn. Records why, makes the next free login active and
   * returns it; undefined when nothing is free (a limit then waits for the reset, a sign-in problem is reported).
   */
  unavailable(agent: AgentId, reason: Unavailable): FailoverChoice | undefined;
  /** Before a turn: the login to use instead when this provider's active one is already known to be out. Records nothing. */
  route(agent: AgentId): FailoverChoice | undefined;
  /** A turn went through: this provider's active login has quota. */
  succeeded(agent: AgentId): void;
  /** Plan windows the provider reported for its active login. */
  observe(agent: AgentId, usage: Usage): void;
}
/**
 * label: how notices name it ("Claude (Work)"). sameSession: the conversation id stays valid (another account, shared
 * sessions). from: the login it replaces, named the same way; until: when that one has quota again (epoch ms), if known.
 */
export interface FailoverChoice { agent: AgentId; label: string; sameSession: boolean; from?: string; until?: number }
export interface ChatMemory {
  conversation(agent: AgentId): ConversationRef | undefined;
  remember(agent: AgentId, conversation: ConversationRef | undefined): void;
}

const MAX_ENTRIES = 400;
/** A thinking block that never received text: shown instead of a placeholder that would wait forever. */
const NO_REASONING = 'No reasoning was shared for this step.';
const HISTORY = 30;
const RECENT = 6;
type Said = Extract<Entry, { kind: 'user' | 'assistant' }>;
/** User and main-agent messages: what another agent needs to know. Worker replies stay with their worker. */
const saidOf = (entries: Entry[]): Said[] => entries.filter((entry): entry is Said => entry.kind === 'user' || entry.kind === 'assistant' && !entry.workerId);
/** Files the transcript shows being edited (Edit/Write tool titles). */
const editedFiles = (entries: Entry[]) => entries.flatMap(entry => entry.kind === 'tool' && !entry.workerId ? [/^(?:Edit|Write|MultiEdit|Update|Create)\w*\s+(\S.*)$/.exec(entry.title)?.[1]?.trim() ?? ''] : []).filter(Boolean);
/** What the next agent needs to pick up where the other one left off, within a token budget. */
function handoffFor(from: string, said: Said[], entries: Entry[], options: { budget?: number; returning?: boolean } = {}): Brief {
  return handoffBrief({ from, said: said.map(entry => ({ role: entry.kind, text: entry.kind === 'user' ? entry.refined ?? entry.text : entry.text })), files: editedFiles(entries), ...options });
}
/** How a handoff reads on the divider: what it carries, and what a full replay would have cost. */
const briefNote = (brief: Brief) => brief.fullTokens > brief.tokens + 200 ? ` · brief ≈${tokenCount(brief.tokens)} tokens instead of ≈${tokenCount(brief.fullTokens)}` : ` · brief ≈${tokenCount(brief.tokens)} tokens`;
const REFINE_TIMEOUT = 30_000;
/** Rejects when the signal aborts, so Stop ends a turn even if an agent is slow to wind down. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([work, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}
/** Quota windows arrive one or several at a time; keep each window's latest value. */
function mergeUsage(previous: Usage | undefined, next: Usage): Usage {
  const windows = next.windows && previous?.windows ? [...previous.windows.filter(old => !next.windows!.some(item => item.label === old.label)), ...next.windows] : next.windows ?? previous?.windows;
  return { ...previous, ...next, ...(windows ? { windows } : {}) };
}
/** What an unanswered ask resolves to when it expires. */
const declined = (ask: Ask): Answer => ask.kind === 'questions' ? { kind: 'questions', answers: [] } : ask.kind === 'plan' ? { kind: 'plan', approve: false }
  : ask.kind === 'refine' ? { kind: 'refine', send: 'cancel' } : { kind: 'permission', decision: 'deny' };
/** When every exhausted quota window has reset (epoch ms), or undefined when no window says. */
function limitResetsAt(usage: Usage | undefined): number | undefined {
  const exhausted = usage?.windows?.filter(window => window.usedPercent >= 100 && window.resetsAt) ?? [];
  return exhausted.length ? Math.max(...exhausted.map(window => window.resetsAt!)) * 1000 : undefined;
}
/** Margin after the reset time, so the provider has lifted the limit before the queue retries. */
const LIMIT_GRACE = 60_000;
const clock = (at: number) => new Date(at).toDateString() === new Date().toDateString()
  ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  : new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
/**
 * request: the prompt already sent once, after enhancement, reused when a usage limit sends the item back.
 * continuation: the item continues work already in the session instead of starting it.
 */
interface Queued {
  id: string; text: string; attachments: Attachment[]; voice: boolean; mode: Mode; options: RunOptions; continuation?: boolean; forced?: boolean; request?: string; via?: string; modeCeiling?: Mode; unattended?: boolean; allow?: UnattendedAllow; readOnly?: boolean;
  /** The transcript user entry from a failed/rate-limited attempt so switching providers does not duplicate it in the brief. */
  userEntryId?: string;
  /** Set while the user edits the item: what Cancel restores. The queue waits for this item until the edit ends. */
  editing?: { text: string; attachments: Attachment[] };
  interrupted?: boolean;
  /** The provider's reply to this request is complete; only background work it started kept the turn open. */
  answered?: boolean;
}
/** Clipboard images commonly all arrive as image.png. Only replace text context by label. */
function withAttachment(list: Attachment[], attachment: Attachment): Attachment[] {
  const replaces = (item: Attachment) => item.id === attachment.id || (!item.image && !attachment.image && item.label === attachment.label);
  if (list.length >= 10 && !list.some(replaces)) throw new ActionFailure('Attach up to 10 files at a time.');
  return [...list.filter(item => !replaces(item)), attachment];
}
const title = (text: string, attachments?: string[]) => smartSessionTitle(text, attachments);
/** Native provider commands must retain their exact command text. */
const nativeCommand = (text: string) => /^[/!$]/.test(text.trimStart());
const reviewKey = (item: Queued) => createHash('sha256').update(JSON.stringify(item)).digest('hex');
/** Modes from least to most permissive. `plan` only reads and proposes. */
const PERMISSIVENESS: Record<Mode, number> = { plan: 0, ask: 1, auto: 2, full: 3 };
/** The chat's mode, unless it allows more than the ceiling: then the ceiling. A chat in plan mode stays in plan mode. */
export function clampMode(mode: Mode, ceiling?: Mode): Mode { return ceiling && PERMISSIVENESS[mode] > PERMISSIVENESS[ceiling] ? ceiling : mode; }
/** A request from another channel: where it came from, and the most permissive mode it may run in. */
/** voice: the words came from a voice note, so prompt enhancement treats them as spoken. */
/** unattended: a local Autopilot turn allowed to run in full (Jarvis approves within its refusal list). The phone never sets it. */
/** allow: what the Autopilot's owner permitted beyond the refusal list (unattended turns only). */
/** outputSchema: the JSON Schema a background mission step asks its final reply to follow (see RunOptions). */
/** readOnly: a background plan-mode turn (the Autopilot reviewer); a request to leave plan mode is declined without asking anyone. */
export interface RemoteRequest { via: string; modeCeiling: Mode; voice?: boolean; attachments?: Attachment[]; unattended?: boolean; allow?: UnattendedAllow; readOnly?: boolean; outputSchema?: Record<string, unknown> }

/** One conversation with one agent at a time. Owns the transcript shown in the view and the turn lifecycle. */
export class Chat {
  private entries: Entry[] = [];
  private earlier: Entry[] = [];
  private visibleLimit = MAX_ENTRIES;
  private archiveId = randomUUID() as string;
  private historySource: 'jarvis' | AgentId = 'jarvis';
  private attachments: Attachment[] = [];
  private conversation: ConversationRef | undefined;
  /** Jarvis-managed name for this chat (smart auto-name or user rename). Survives agent switches and restarts. */
  private customTitle: { text: string; manual: boolean } | undefined;
  private busy = false;
  private queue: Queued[] = [];
  private journalActive: Queued | undefined;
  private recoveryBlocked: string | undefined;
  /** Set while a queue paused by a usage limit waits for the limit to reset. */
  private limitWait: { at: number; timer: ReturnType<typeof setTimeout> } | undefined;
  private limitPaused = false;
  private turnSettled: Promise<void> | undefined;
  private draining = false;
  private disposed = false;
  private steering: { id: string; settled: Promise<void> } | undefined;
  private activeRun: { abort: AbortController; mode: Mode; options: RunOptions } | undefined;
  private allowRunPermissions = false;
  private runCeiling: Mode | undefined;
  private runAllow: UnattendedAllow | undefined;
  /** The running turn is a read-only background turn (see RemoteRequest.readOnly). */
  private runReadOnly = false;
  private queuePaused = false;
  private status: string | undefined;
  private enhancing = false;
  /** The user entry of the running turn, which receives the provider's prompt id. */
  private turnUser: string | undefined;
  private background: string[] = [];
  /** Set when the other agent takes over a conversation: what was said so far, sent with the next request. */
  private handoff: { text: string; title: string } | undefined;
  /**
   * Each agent's own session in this chat, and the last message it saw. Switching back to an agent resumes its session
   * (its prompt cache is still warm) and sends only what happened since, instead of starting over with a replay.
   */
  private sessions: Partial<Record<AgentId, { conversation: ConversationRef; seen: string | undefined }>> = {};
  private abort: AbortController | undefined;
  private readonly asks = new Map<string, (answer: Answer) => void>();
  private next = 0;
  private readonly usage: Partial<Record<AgentId, Usage>> = {};

  constructor(private readonly agents: Record<AgentId, Agent>, private readonly cwd: string, private readonly memory: ChatMemory,
    private readonly publish: (patch: ChatPatch) => void, private agent: AgentId = 'claude', private mode: Mode = 'ask',
    private readonly refiner?: Refiner, private readonly workspace = '', private readonly execution?: () => RunOptions,
    private readonly beforeTurn?: (text: string) => Promise<{ finish(): Promise<void>; notice?: string } | undefined>,
    private readonly journal?: WorkJournal, private readonly remoteCeiling?: () => 'ask' | 'auto',
    private readonly failover?: ChatFailover,
    private readonly turnContext?: () => Promise<TurnContext | undefined>,
    private readonly retargetSkills?: (skills: NonNullable<RunOptions['skills']>, agent: AgentId) => NonNullable<RunOptions['skills']>) {}

  private async context(signal: AbortSignal): Promise<string | undefined> {
    const context = await untilAborted(Promise.resolve(this.turnContext?.()), signal);
    signal.throwIfAborted();
    if (context) this.notice(context.label, 'info');
    return context?.text;
  }

  get state(): ChatState {
    const conversation = this.conversation
      ? { ...this.conversation, title: this.customTitle?.text ?? this.conversation.title }
      : this.handoff ? { id: '', title: this.customTitle?.text ?? this.handoff.title }
      : this.customTitle ? { id: '', title: this.customTitle.text } : undefined;
    return { earlierMessages: this.earlier.length, agent: this.agent, mode: this.mode, busy: this.busy, ...(this.recoveryBlocked ? { recoveryError: this.recoveryBlocked } : {}), ...(this.status ? { status: this.status } : {}), ...(this.enhancing ? { enhancing: true } : {}),
      ...(conversation ? { conversation } : {}), ...(this.usage[this.agent] ? { usage: this.usage[this.agent] } : {}),
      queue: this.queue.map(item => { const { id, text, attachments, mode, editing, interrupted } = item; return { id, text, attachments: attachments.map(item => item.label), mode, ...(interrupted ? { interrupted, reviewKey: reviewKey(item) } : {}),
        // Previews only for the item being edited: state is published often, and images are large.
        ...(editing ? { editing: true, files: attachments.map(file => ({ id: file.id, label: file.label, ...(file.image ? { preview: imageUrl(file.image) } : { detail: clip(file.content, 4000) }) })) } : {}) }; }),
      queuePaused: this.queuePaused,
      ...(this.limitPaused ? { queueLimit: true } : {}),
      ...(this.steering ? { queueSending: this.steering.id } : {}), ...(this.limitWait ? { queueResumesAt: this.limitWait.at } : {}),
      ...(this.background.length ? { background: this.background } : {}),
      attachments: this.attachments.map(({ id, label, image, content }) => ({ id, label, ...(image ? { preview: imageUrl(image) } : { detail: clip(content, 4000) }) })) };
  }
  /** All native session IDs linked to this chat, plus its archive ID and current Jarvis title. */
  get sessionIdentity(): { archiveId: string; title?: string; manual: boolean; sessions: { agent: AgentId; id: string }[] } {
    const sessions: { agent: AgentId; id: string }[] = [];
    if (this.conversation?.id) sessions.push({ agent: this.agent, id: this.conversation.id });
    for (const [id, item] of Object.entries(this.sessions)) {
      if (item?.conversation.id && !sessions.some(existing => existing.agent === id && existing.id === item.conversation.id)) {
        sessions.push({ agent: id as AgentId, id: item.conversation.id });
      }
    }
    const name = this.customTitle?.text ?? this.conversation?.title ?? this.handoff?.title;
    return { archiveId: this.archiveId, ...(name ? { title: name } : {}), manual: !!this.customTitle?.manual, sessions };
  }
  /** Renames this chat in Jarvis without interrupting active or queued work. */
  rename(raw: string): { archiveId: string; title: string; sessions: { agent: AgentId; id: string }[] } {
    const next = cleanSessionTitle(raw);
    this.customTitle = { text: next, manual: true };
    if (this.conversation) {
      this.conversation = { ...this.conversation, title: next };
      this.memory.remember(this.agent, this.conversation);
    }
    if (this.handoff) this.handoff = { ...this.handoff, title: next };
    for (const item of Object.values(this.sessions)) if (item) item.conversation = { ...item.conversation, title: next };
    if (this.queue.length || this.journalActive) try { this.saveWork(); } catch { /* Keep the rename even if journal is blocked. */ }
    this.changed();
    return { archiveId: this.archiveId, title: next, sessions: this.sessionIdentity.sessions };
  }
  get transcript(): Entry[] { return this.entries; }
  /**
   * Restore intent, never live processes or approvals. Even quota retries wait for a fresh operator decision.
   * The request that was running comes back as follows:
   * - answered (its reply was complete and only background work kept the turn open): not queued again;
   * - never handed to the provider (no saved `request`, so it stopped during enhancement): queued as written;
   * - otherwise: interrupted, needing an explicit retry, because it may already have performed actions.
   */
  restoreWork(saved: WorkRecovery) {
    this.idle();
    if (!saved.queue.length && !saved.active) return;
    const handoff = saved.archiveId === this.archiveId && saved.agent === this.agent && !saved.conversation ? this.handoff : undefined;
    this.archiveId = saved.archiveId; this.agent = saved.agent;
    this.conversation = saved.conversation; this.handoff = saved.handoff ?? handoff;
    const active = saved.active;
    const answered = active?.answered ? active : undefined;
    const requeued = active && !answered ? (active.request === undefined ? [active] : [{ ...active, interrupted: true }]) : [];
    this.queue = structuredClone([...requeued, ...saved.queue]) as Queued[];
    if (answered) {
      this.notice(`Your last request was answered before Jarvis closed, so it was not queued again: "${clip(answered.text.trim(), 120)}". `
        + 'Background work it had started may have stopped with Jarvis: check the transcript and files.', 'info');
      // Drop it from the journal now, so the next restart does not report it again.
      try { this.saveWork(); } catch (error) { this.recoveryProblem(error instanceof Error ? error.message : String(error)); return; }
    }
    if (!this.queue.length) { this.changed(); return; }
    for (const item of this.queue) {
      if (item.interrupted) item.continuation = true;
      // An editor open at shutdown reopens as the last saved request, not as an abandoned editing lock.
      if (item.editing) { item.text = item.editing.text; item.attachments = item.editing.attachments; delete item.editing; }
      this.clampRemote(item);
    }
    this.queuePaused = true;
    this.next = this.queue.reduce((latest, item) => Math.max(latest, Number(/^e(\d+)$/.exec(item.id)?.[1] ?? 0)), this.next);
    this.notice(this.queue.some(item => item.interrupted)
      ? 'Saved work recovered and paused. Review queued requests and attachments, then Resume. Interrupted requests may already have performed actions: check the transcript, files and checkpoints before allowing a retry.'
      : `Saved work recovered and paused. ${requeued.length ? 'The request that was starting had not reached the provider yet, so it is queued as written. ' : ''}Review queued requests and attachments, then Resume.`, 'info');
    this.changed();
  }
  recoveryProblem(message: string) { this.recoveryBlocked = message; this.queuePaused = true; this.notice(message, 'error'); this.changed(); }
  private saveWork() {
    if (this.disposed) return;
    if (this.recoveryBlocked) throw new ActionFailure(this.recoveryBlocked);
    try {
      this.journal?.save({ archiveId: this.archiveId, agent: this.agent,
        ...(this.conversation ? { conversation: this.conversation } : {}), ...(this.handoff ? { handoff: this.handoff } : {}),
        queue: this.queue.filter(item => item.id !== this.journalActive?.id), ...(this.journalActive ? { active: this.journalActive } : {}) });
    } catch (error) { this.queuePaused = true; throw error; }
  }
  private clampRemote(item: Queued) {
    if (!item.via) return;
    // Requests from other channels stay within the phone ceiling. Only a local unattended Autopilot turn may go to full, and only once Auto is allowed.
    const ceiling = this.remoteCeiling?.() ?? 'auto';
    const limit: Mode = item.unattended && ceiling === 'auto' ? 'full' : ceiling;
    item.modeCeiling = clampMode(item.modeCeiling ?? 'ask', limit); item.mode = clampMode(item.mode, item.modeCeiling);
  }
  /** Acknowledges uncertain execution; Resume remains a separate action. */
  allowRetry(id: string, key: string) {
    const item = this.queue.find(item => item.id === id);
    if (!item?.interrupted || this.busy) return;
    if (reviewKey(item) !== key) throw new ActionFailure('This request changed. Review it again before allowing a retry.');
    item.interrupted = false; this.saveWork(); this.changed();
  }
  /** Phone recovery can only reduce authority, including for requests originally queued locally. */
  async recoverRemote(action: 'resume' | 'remove' | 'retry', id: string | undefined, ceiling: 'ask' | 'auto') {
    if (this.busy) throw new ActionFailure('Stop or finish this chat before recovering queued work.');
    if (action === 'remove') { if (id) this.removeQueued(id); return; }
    for (const item of this.queue) { item.modeCeiling = clampMode(item.modeCeiling ?? ceiling, ceiling); item.mode = clampMode(item.mode, item.modeCeiling); }
    if (action === 'retry') { const item = this.queue.find(item => item.id === id); if (item) this.allowRetry(item.id, reviewKey(item)); return; }
    if (this.queue.some(item => item.interrupted)) throw new ActionFailure('Review interrupted requests and allow a retry or remove them before resuming.');
    this.cancelLimitWait(); this.saveWork(); this.queuePaused = false; this.changed();
    void this.drain().catch(error => this.recoveryProblem(error instanceof Error ? error.message : String(error)));
  }
  get snapshot(): HistorySnapshot {
    const firstUser = this.earlier.find(item => item.kind === 'user') ?? this.entries.find(item => item.kind === 'user');
    return { format: 'jarvis-chat', version: 1, id: this.archiveId, title: this.customTitle?.text ?? this.conversation?.title ?? this.handoff?.title ?? title(firstUser?.text ?? '', firstUser?.attachments),
      workspace: this.cwd, agent: this.agent, source: this.historySource, updatedAt: Date.now(), entries: [...this.earlier, ...this.entries],
      ...(this.conversation ? { conversation: this.conversation } : {}) };
  }
  restore(saved: HistorySnapshot) {
    this.idle();
    this.clearPromptCache();
    this.limitPaused = false;
    this.archiveId = saved.id; this.historySource = saved.source; this.agent = saved.agent;
    const all = inactiveEntries(saved.entries as Entry[]).map(entry => entry.kind === 'thinking' && !entry.text ? { ...entry, text: NO_REASONING } : entry);
    this.visibleLimit = MAX_ENTRIES; this.earlier = all.slice(0, -MAX_ENTRIES); this.entries = all.slice(-MAX_ENTRIES);
    this.next = all.reduce((latest, item) => Math.max(latest, /^e\d+$/.test(item.id) ? Number(item.id.slice(1)) : 0), this.next);
    this.conversation = saved.workspace === this.cwd ? saved.conversation : undefined;
    this.customTitle = saved.title && saved.title !== 'New conversation' ? { text: saved.title, manual: false } : undefined;
    const said = saidOf([...this.earlier, ...this.entries]); this.sessions = {};
    this.handoff = !this.conversation && said.length ? { text: handoffFor(this.agents[saved.agent].label, said, this.entries).text, title: saved.title } : undefined;
    this.memory.remember(this.agent, this.conversation);
    this.publish({ type: 'entries', entries: this.entries }); this.changed();
  }

  loadEarlier() {
    this.entries = [...this.earlier.splice(-100), ...this.entries]; this.visibleLimit = Math.max(this.visibleLimit, this.entries.length);
    this.publish({ type: 'entries', entries: this.entries }); this.changed();
  }

  /** Reopens the conversation last used with the current agent in this workspace. */
  open(): Promise<void> { return this.select(this.memory.conversation(this.agent)); }

  private saidForHandoff(): Said[] {
    const pendingEntries = new Set(this.queue.map(item => item.userEntryId).filter((id): id is string => !!id));
    if (this.turnUser) pendingEntries.add(this.turnUser);
    return saidOf([...this.earlier, ...this.entries]).filter(entry => !pendingEntries.has(entry.id));
  }
  private retargetQueued(items: Iterable<Queued>, target: AgentId) {
    for (const pending of items) {
      const existing = pending.options.skills ?? [];
      const carried = existing.length && this.retargetSkills
        ? this.retargetSkills(existing, target)
        : pending.options.instructions ? existing.filter(skill => skill.path).map(skill => ({ ...skill, shared: true })) : [];
      pending.options = structuredClone({ ...this.execution?.(), ...(carried.length ? { skills: carried } : {}) });
    }
  }

  /**
   * With a conversation on screen, the other agent continues it: the transcript stays, and the next request carries
   * what was said so far. With nothing on screen, the agent's own last conversation reopens.
   * Queued requests (for example paused after a usage limit or Stop) travel to the new agent and can resume at once.
   */
  async setAgent(agent: AgentId, options: { resume?: boolean | undefined; stopFirst?: boolean | undefined } = {}): Promise<void> {
    if (agent === this.agent) {
      if (options.resume && this.queue.length && !this.busy) await this.resumeQueue();
      return;
    }
    if (this.busy) {
      if (!options.stopFirst) throw new ActionFailure('Stop the current request first.');
      this.stop();
      await this.turnSettled;
      if (this.disposed || this.busy) return;
    }
    this.cancelLimitWait();
    this.limitPaused = false;
    const leaving = this.agent;
    const from = this.agents[leaving].label;
    const said = this.saidForHandoff();
    if (this.conversation?.id) this.sessions[leaving] = { conversation: this.conversation, seen: said.at(-1)?.id };
    this.agent = agent;
    if (!said.length && !this.queue.length) { this.sessions = {}; await this.select(this.memory.conversation(agent)); return; }
    this.clearPromptCache();
    const name = this.customTitle?.text ?? this.conversation?.title ?? this.handoff?.title
      ?? (said[0] ? title(said[0].text, said[0].kind === 'user' ? said[0].attachments : undefined)
        : this.queue[0] ? title(this.queue[0].text, this.queue[0].attachments.map(a => a.label)) : 'New conversation');
    if (this.queue.length) this.retargetQueued(this.queue, agent);
    const moved = this.queue.length ? ` · ${this.queue.length} queued ${this.queue.length === 1 ? 'request' : 'requests'} moved` : '';
    if (!said.length) {
      this.conversation = undefined; this.handoff = undefined; this.sessions = {};
      this.add({ kind: 'divider', id: this.id(), text: `${this.agents[agent].label} takes over${moved}` });
    } else {
      const back = this.sessions[agent];
      const since = back ? said.slice(said.findIndex(entry => entry.id === back.seen) + 1) : [];
      if (back && (!back.seen || said.some(entry => entry.id === back.seen))) {
        // Its own session already holds everything up to its last reply: send only the rest.
        this.conversation = { ...back.conversation, title: name }; this.memory.remember(agent, this.conversation);
        const others = [...new Set([from, ...Object.keys(this.sessions).filter(id => id !== agent && id !== leaving).map(id => this.agents[id as AgentId].label)])].join(' and ');
        const brief = since.length ? handoffFor(others, since, this.entries, { returning: true }) : undefined;
        this.handoff = brief ? { text: brief.text, title: name } : undefined;
        this.add({ kind: 'divider', id: this.id(), text: `${this.agents[agent].label} resumes its session${moved}${brief ? ` · catching up on ${since.length} ${since.length === 1 ? 'message' : 'messages'} (≈${tokenCount(brief.tokens)} tokens)` : ''}` });
      } else {
        const brief = handoffFor(from, said, [...this.earlier, ...this.entries]);
        this.handoff = { text: brief.text, title: name };
        this.conversation = undefined;
        this.add({ kind: 'divider', id: this.id(), text: `${this.agents[agent].label} continues from here${moved}${briefNote(brief)}` });
      }
    }
    if (this.queue.length) this.saveWork();
    this.changed();
    if (options.resume && this.queue.length && !this.queue.some(item => item.interrupted || item.editing)) {
      this.queuePaused = false; this.changed();
      await this.drain();
    }
  }

  /**
   * Switches the active account for the current agent. Accounts that do not share sessions (such as Codex)
   * get a compact handoff brief instead of attempting to resume another account's session ID.
   */
  async switchAccount(agent: AgentId, label: string, sameSession: boolean, options: { resume?: boolean | undefined; stopFirst?: boolean | undefined } = {}): Promise<void> {
    if (agent !== this.agent) return;
    if (this.busy) {
      if (!options.stopFirst) return;
      this.stop();
      await this.turnSettled;
      if (this.disposed || this.busy) return;
    }
    this.cancelLimitWait();
    this.limitPaused = false;
    delete this.usage[agent];
    const said = this.saidForHandoff();
    const moved = this.queue.length ? ` · ${this.queue.length} queued ${this.queue.length === 1 ? 'request' : 'requests'} moved` : '';
    const name = this.customTitle?.text ?? this.conversation?.title ?? this.handoff?.title ?? (said[0] ? title(said[0].text) : 'New conversation');
    if (!sameSession) {
      this.clearPromptCache();
      delete this.sessions[agent];
      this.conversation = undefined;
      if (said.length) {
        const brief = handoffFor(this.agents[agent].label, said, [...this.earlier, ...this.entries]);
        this.handoff = { text: brief.text, title: name };
        this.add({ kind: 'divider', id: this.id(), text: `${label} continues from here${moved}${briefNote(brief)}` });
      } else if (this.queue.length) {
        this.handoff = undefined;
        this.add({ kind: 'divider', id: this.id(), text: `${label} takes over${moved}` });
      }
    } else if (said.length || this.queue.length) {
      this.add({ kind: 'divider', id: this.id(), text: `${label} continues from here${moved}` });
    }
    if (this.queue.length) this.saveWork();
    this.changed();
    if (options.resume && this.queue.length && !this.queue.some(item => item.interrupted || item.editing)) {
      this.queuePaused = false; this.changed();
      await this.drain();
    }
  }
  setMode(mode: Mode) {
    this.mode = mode;
    if (this.busy && this.abort && !this.abort.signal.aborted) {
      // The adapter's sandbox is fixed for this turn. Resolve its approval callbacks here,
      // without interrupting the run or persisting an "always allow" rule in the CLI.
      this.allowRunPermissions = clampMode(mode, this.runCeiling) === 'full';
      if (this.allowRunPermissions) for (const id of [...this.asks.keys()]) {
        const entry = this.entries.find(entry => entry.id === id);
        if (entry?.kind === 'ask' && entry.ask.kind === 'permission') this.answer(id, { kind: 'permission', decision: 'allow' });
      }
    }
    this.changed();
  }

  async select(conversation: ConversationRef | undefined): Promise<void> {
    this.idle();
    this.clearPromptCache();
    this.limitPaused = false;
    this.handoff = undefined; this.sessions = {};
    this.archiveId = randomUUID(); this.historySource = 'jarvis';
    this.conversation = conversation;
    this.customTitle = conversation?.title ? { text: conversation.title, manual: false } : undefined;
    this.memory.remember(this.agent, conversation);
    this.entries = []; this.earlier = []; this.visibleLimit = MAX_ENTRIES;
    this.publish({ type: 'entries', entries: this.entries });
    this.changed();
    if (!conversation) return;
    this.status = 'Loading conversation…'; this.changed();
    try {
      const messages = await this.agents[this.agent].history(this.cwd, conversation.id);
      if (this.conversation !== conversation) return;
      const mapped = messages.map((message): Entry => message.role === 'user'
        ? { kind: 'user', id: this.id(), text: message.text, attachments: [], history: true, ...(message.id ? { promptId: message.id } : {}) }
        : { kind: 'assistant', id: this.id(), text: message.text, history: true });
      this.earlier = mapped.slice(0, -HISTORY); this.entries = mapped.slice(-HISTORY);
      this.publish({ type: 'entries', entries: this.entries });
    } catch (error) {
      if (this.conversation === conversation) this.notice(`Could not load this conversation's history. You can still continue it. ${error instanceof Error ? error.message : ''}`, 'error');
    } finally {
      if (this.conversation === conversation) { this.status = undefined; this.changed(); }
    }
  }

  /** A different conversation or handoff cannot reuse the previous conversation's cache statistics. */
  private clearPromptCache() {
    for (const usage of Object.values(this.usage)) if (usage) delete usage.cache;
  }

  attach(attachment: Attachment) {
    this.attachments = withAttachment(this.attachments, attachment);
    this.changed();
  }
  detach(id: string) { this.attachments = this.attachments.filter(item => item.id !== id); this.changed(); }

  /** Phone requests carry their own attachments, preserve composer drafts, and run within their mode ceiling. */
  async send(text: string, voice = false, options?: RunOptions, remote?: RemoteRequest): Promise<void> {
    if (this.disposed) throw new ActionFailure('This chat is closed.');
    if (!text.trim() && !(remote ? remote.attachments?.length : this.attachments.length)) return;
    if (this.queue.length >= 10) throw new ActionFailure('The queue is full (10 requests). Remove a queued request before sending another.');
    if (!this.busy && !this.queue.length) this.queuePaused = false;
    this.queue.push({ id: this.id(), text: text.trim(), attachments: remote ? structuredClone(remote.attachments ?? []) : this.attachments, voice, mode: clampMode(this.mode, remote?.modeCeiling),
      options: structuredClone({ ...this.execution?.(), ...options }), ...(remote ? { via: remote.via, modeCeiling: remote.modeCeiling, ...(remote.unattended ? { unattended: true, ...(remote.allow ? { allow: remote.allow } : {}) } : {}), ...(remote.readOnly ? { readOnly: true } : {}) } : {}) });
    try { this.saveWork(); } catch (error) { this.queue.pop(); this.queuePaused = true; throw error; }
    if (!remote) this.attachments = [];
    this.changed();
    await this.drain();
  }

  /**
   * Edits a sent prompt, as in ChatGPT: the transcript is cut back to just before that prompt and the new text is sent
   * in its place. When the agent can, it branches its conversation at that point, so the original conversation stays
   * as it was; otherwise the new conversation starts with the earlier messages as text. This chat's previous version
   * stays in History. Files changed after that prompt are not touched. Attachments are not sent again.
   */
  async editSent(id: string, text: string, options?: RunOptions): Promise<void> {
    if (this.disposed) throw new ActionFailure('This chat is closed.');
    this.idle();
    const entry = this.entries.find(item => item.id === id);
    if (entry?.kind !== 'user' || entry.workerId) throw new ActionFailure('That message can no longer be edited.');
    const trimmed = text.trim();
    if (!trimmed) throw new ActionFailure('Write the new prompt, or cancel the edit.');
    const agent = this.agents[this.agent];
    const name = this.conversation?.title ?? this.handoff?.title ?? title(trimmed);
    /** Set when the agent branched: the new conversation, or undefined when nothing came before the prompt. */
    let branched: { conversation: ConversationRef | undefined } | undefined;
    if (this.conversation && entry.promptId && agent.branch) {
      this.status = 'Branching the conversation…'; this.changed();
      try {
        const forked = await agent.branch(this.cwd, this.conversation.id, entry.promptId);
        branched = { conversation: forked ? { id: forked, title: name } : undefined };
      } catch (error) {
        this.notice(`${agent.label} could not branch its conversation at that prompt, so the edited prompt starts a new conversation that carries the earlier messages as text. ${error instanceof Error ? error.message : ''}`.trim(), 'info');
      } finally { this.status = undefined; this.changed(); }
    }
    // Something may have been sent while the branch was made.
    this.idle();
    const index = this.entries.findIndex(item => item.id === id);
    if (index < 0) throw new ActionFailure('That message can no longer be edited.');
    const kept = [...this.earlier, ...this.entries.slice(0, index)];
    this.clearPromptCache();
    // A new archive id: the version before the edit stays in History under its own.
    this.archiveId = randomUUID();
    this.sessions = {};
    if (branched) { this.conversation = branched.conversation; this.handoff = undefined; }
    else {
      const said = saidOf(kept);
      this.conversation = undefined; this.sessions = {};
      // The same agent continues: a roomier brief, since this replaces its own memory of the conversation.
      this.handoff = said.length ? { text: handoffFor(agent.label, said, kept, { budget: 16_000 }).text, title: name } : undefined;
    }
    this.memory.remember(this.agent, this.conversation);
    this.entries = this.entries.slice(0, index);
    this.publish({ type: 'entries', entries: this.entries });
    this.add({ kind: 'divider', id: this.id(), text: 'Prompt edited · the earlier version is in History' });
    this.queuePaused = false;
    this.queue.push({ id: this.id(), text: trimmed, attachments: [], voice: false, mode: this.mode, options: structuredClone({ ...this.execution?.(), ...options }) });
    try { this.saveWork(); } catch (error) { this.queue.pop(); this.queuePaused = true; throw error; }
    this.changed();
    await this.drain();
  }

  removeQueued(id: string) {
    if (this.steering?.id === id) return;
    this.queue = this.queue.filter(item => item.id !== id);
    this.saveWork();
    if (!this.queue.length) { this.cancelLimitWait(); this.limitPaused = false; }
    this.changed();
  }
  /** Opens a queued request for editing. Until it is saved or cancelled the queue does not pass it, so order is kept. */
  editQueued(id: string) {
    const item = this.queue.find(item => item.id === id);
    if (!item) throw new ActionFailure('That request has already been sent.');
    if (this.steering?.id === id) throw new ActionFailure('This request is being sent now.');
    if (item.editing) return;
    item.editing = { text: item.text, attachments: item.attachments };
    this.saveWork();
    this.changed();
  }
  attachQueued(id: string, attachment: Attachment) {
    const item = this.edited(id);
    item.attachments = withAttachment(item.attachments, attachment);
    this.saveWork();
    this.changed();
  }
  detachQueued(id: string, attachmentId: string) {
    const item = this.edited(id);
    item.attachments = item.attachments.filter(file => file.id !== attachmentId);
    this.saveWork();
    this.changed();
  }
  async saveQueued(id: string, text: string): Promise<void> {
    const item = this.edited(id);
    const trimmed = text.trim();
    if (!trimmed && !item.attachments.length) throw new ActionFailure('Add some text or an attachment, or remove the queued request instead.');
    // An enhanced prompt kept from a usage-limit retry described the old words.
    if (trimmed !== item.editing!.text) delete item.request;
    item.text = trimmed; delete item.editing;
    this.saveWork();
    this.changed();
    await this.drain();
  }
  async cancelQueued(id: string): Promise<void> {
    const item = this.queue.find(item => item.id === id);
    if (!item?.editing) return;
    item.text = item.editing.text; item.attachments = item.editing.attachments; delete item.editing;
    this.saveWork();
    this.changed();
    await this.drain();
  }
  private edited(id: string): Queued {
    const item = this.queue.find(item => item.id === id);
    if (!item) throw new ActionFailure('That request has already been sent.');
    if (!item.editing) throw new ActionFailure('Open the queued request for editing first.');
    return item;
  }
  /** Reserve the item until the adapter confirms delivery, so a finishing run cannot dequeue it twice. */
  async forceQueued(id: string): Promise<void> {
    const item = this.queue.find(item => item.id === id);
    if (!item || this.steering || item.editing) return;
    this.clampRemote(item);
    if (item.interrupted) throw new ActionFailure('Review this interrupted request and allow its retry first.');
    let release!: () => void;
    this.steering = { id, settled: new Promise(resolve => { release = resolve; }) };
    this.changed();
    const active = this.activeRun;
    try {
      // A crash between steering and acknowledgement must not silently resend this message.
      if (active) { item.interrupted = true; this.saveWork(); }
      const agent = this.agents[this.agent];
      const canSteer = active && !active.abort.signal.aborted && clampMode(active.mode, item.modeCeiling) === active.mode;
      const context = canSteer && this.turnContext && !nativeCommand(item.text) ? await this.context(active.abort.signal) : undefined;
      const shared = item.options.skills?.find(skill => skill.shared);
      const steerOptions = shared ? { ...item.options, skills: item.options.skills!.filter(skill => !skill.shared) } : item.options;
      const steerText = shared ? expandSharedSkill(item.text, shared, this.agent) : item.text;
      const result = active && !active.abort.signal.aborted && clampMode(active.mode, item.modeCeiling) === active.mode
        ? await untilAborted(Promise.resolve(agent.steer?.({ ...steerOptions, text: [context, steerText, ...item.attachments.map(file => file.content)].filter(Boolean).join('\n\n'),
          images: item.attachments.flatMap(file => file.image ? [file.image] : []), voice: item.voice, cwd: this.cwd, mode: active.mode })), active.abort.signal) ?? 'unavailable'
        : 'idle';
      if (this.disposed) return;
      if (result === 'sent') {
        this.queue = this.queue.filter(queued => queued !== item);
        this.add({ kind: 'user', id: this.id(), text: item.text, attachments: item.attachments.map(file => file.label), ...(item.via ? { via: item.via } : {}), ...(item.voice ? { voice: true } : {}) });
      } else if (active?.abort.signal.aborted) {
        item.interrupted = true;
        this.notice('The run was stopped. Your message is still queued.', 'info');
      } else {
        delete item.interrupted;
        item.forced = true;
        this.queue = [item, ...this.queue.filter(queued => queued !== item)];
        if (result === 'resume' && active) {
          item.continuation = true; item.mode = active.mode;
          item.options = { ...active.options, skills: item.options.skills ?? [] };
        } else if (this.busy || active) this.notice('Live delivery is unavailable or the turn has ended. This message will run next in the same conversation.', 'info');
        // Explicit Send now also starts a selected item from an idle, paused queue.
        if (!active) this.queuePaused = false;
      }
    } catch (error) {
      if (item.interrupted) this.queuePaused = true;
      if (!this.disposed) this.notice(active?.abort.signal.aborted ? 'The run was stopped before delivery was confirmed. Your message is still queued.'
        : `Could not confirm Send now. Your message is still queued. ${error instanceof Error ? error.message : String(error)}`, active?.abort.signal.aborted ? 'info' : 'error');
    } finally {
      this.steering = undefined; release(); this.saveWork(); this.changed();
    }
    await this.drain();
  }
  async resumeQueue() {
    if (this.queue.some(item => item.interrupted)) throw new ActionFailure('Review interrupted requests and allow a retry or remove them before resuming.');
    this.cancelLimitWait(); this.limitPaused = false; this.saveWork(); this.queuePaused = false; this.changed(); await this.drain();
  }
  private async drain(): Promise<void> {
    if (this.draining || this.queuePaused) return;
    this.draining = true;
    try {
      while (this.queue.length && !this.queuePaused) {
        if (this.steering) await this.steering.settled;
        // The next request is open in the editor: wait for Save or Cancel rather than send it half edited or out of order.
        if (!this.queue.length || this.queuePaused || this.queue[0]!.editing || this.queue[0]!.interrupted) break;
        const next = this.queue.shift()!;
        this.journalActive = next;
        try { this.saveWork(); }
        catch (error) { this.journalActive = undefined; this.queue.unshift(next); this.queuePaused = true; this.changed(); throw error; }
        const outcome = await this.runTurn(next);
        this.journalActive = undefined;
        if (this.disposed) break;
        if (outcome === 'failed' && next.forced) {
          // A failed continuation must not consume the user's only in-memory copy of their attachments.
          this.queue.unshift(next); this.changed();
        }
        try { this.saveWork(); }
        catch (error) { this.queuePaused = true; this.recoveryProblem(error instanceof Error ? error.message : String(error)); break; }
      }
    } finally { this.draining = false; }
  }

  /** On a usage limit, records on the item what a retry needs and returns the limit error. */
  private async runTurn(item: Queued): Promise<'completed' | 'failed' | UsageLimitReached> {
    this.clampRemote(item);
    // A login already known to be out would only refuse: move before sending, not after a wasted request.
    this.route(item);
    const { text, attachments, voice, mode, options, continuation = false, via } = item;
    delete item.userEntryId;
    this.cancelLimitWait();
    this.limitPaused = false;
    let finishTurn!: () => void;
    const settled = new Promise<void>(resolve => { finishTurn = resolve; });
    this.turnSettled = settled;
    if (!this.customTitle && !this.conversation?.title && !this.handoff?.title) {
      const auto = title(text, attachments.map(file => file.label));
      if (auto !== 'New conversation') this.customTitle = { text: auto, manual: false };
    }
    const user: Extract<Entry, { kind: 'user' }> = { kind: 'user', id: this.id(), text: text.trim(), attachments: attachments.map(item => item.label), ...(via ? { via } : {}), ...(voice ? { voice: true } : {}) };
    const recent = this.recent();
    this.add(user);
    this.turnUser = user.id; this.background = [];
    const agent = this.agents[this.agent];
    const abort = new AbortController();
    this.abort = abort; this.busy = true; this.runCeiling = item.modeCeiling; this.runAllow = item.unattended ? item.allow : undefined; this.runReadOnly = !!item.readOnly; this.allowRunPermissions = mode === 'full'; this.status = 'On it…'; this.changed();
    const first = text.trim() || attachments[0]?.label || '';
    let outcome: 'completed' | 'failed' | UsageLimitReached = 'failed';
    let sent: string | undefined;
    let progressed = false;
    const workers = new Set<string>();
    let checkpoint: { finish(): Promise<void>; notice?: string } | undefined;
    let executionWork: Promise<void> | undefined; let executionSettled = false;
    try {
      await untilAborted(agent.check(), abort.signal);
      abort.signal.throwIfAborted();
      let request = item.request ?? text.trim();
      if (!continuation && item.request === undefined && this.refiner && this.refiner.mode !== 'off' && worthRefining(request)) {
        // A remote request is enhanced without the review step: nobody at the desktop may be there to review it.
        const chosen = await this.enhance(user, attachments, recent, voice, mode, abort.signal, !!via);
        if (chosen === undefined) { this.queuePaused = true; return 'failed'; }
        request = chosen;
        this.status = `Handing it to ${agent.label}…`; this.changed();
      }
      sent = request;
      item.request = request; this.saveWork();
      const continuationNote = continuation && !nativeCommand(request) ? 'Continue the in-progress task using the work already done, applying this user update:' : '';
      const context = this.turnContext && !nativeCommand(request) ? await this.context(abort.signal) : undefined;
      // A skill the active CLI does not load comes from the shared layer: its instructions travel with this request only.
      const shared = options.skills?.find(skill => skill.shared);
      const expanded = shared ? expandSharedSkill(request, shared, this.agent) : request;
      const runOptions: RunOptions = shared ? { ...options, skills: options.skills!.filter(skill => !skill.shared) } : options;
      const handoff = this.handoff;
      // A native command must stay first in the message; its handoff follows it instead of preceding it.
      const prompt = nativeCommand(expanded)
        ? [expanded, ...attachments.map(item => item.content), handoff?.text].filter(Boolean).join('\n\n')
        : [handoff && `${handoff.text}\n\n---\nThe user's new message:`, context, continuationNote, expanded, ...attachments.map(item => item.content)].filter(Boolean).join('\n\n');
      const images = attachments.flatMap(item => item.image ? [item.image] : []);
      try { checkpoint = await this.beforeTurn?.(text); if (checkpoint?.notice) this.notice(checkpoint.notice, 'info'); }
      catch (error) { item.request = request; if (!item.forced) this.queue.unshift(item); throw error; }
      abort.signal.throwIfAborted();
      this.activeRun = { abort, mode, options };
      // An unattended turn tells the agent so: its requests must reach Jarvis's refusal list instead of being allowed outright.
      executionWork = agent.run({ ...runOptions, text: prompt, mode, cwd: this.cwd, ...(this.runCeiling === 'full' && mode === 'full' ? { unattended: true } : {}), ...(images.length ? { images } : {}), ...(voice ? { voice } : {}), ...(this.conversation ? { conversationId: this.conversation.id } : {}) }, {
        emit: event => {
          if (abort.signal.aborted) return;
          if (event.type === 'worker') workers.add(`worker:${event.id}`);
          if (event.type === 'text' || event.type === 'textDone' || event.type === 'tool') progressed = true;
          this.apply(event, first);
        },
        ask: (ask, signal) => this.ask(ask, signal),
      }, abort.signal);
      void executionWork.then(() => { executionSettled = true; }, () => { executionSettled = true; });
      await untilAborted(executionWork, abort.signal);
      outcome = 'completed';
      // Sent once: a resumed session does not always report its id again, which is what otherwise clears it.
      if (handoff && this.handoff === handoff) this.handoff = undefined;
      this.failover?.succeeded(this.agent);
    } catch (error) {
      this.queuePaused = true;
      if (abort.signal.aborted) this.notice('Stopped. Anything already changed stays as it is.', 'info');
      else if (error instanceof UsageLimitReached) {
        outcome = error;
        if (sent !== undefined) item.request = sent;
        if (progressed) progressed = this.dropLimitReply(user.id);
        // Work the agent already did stays in the session; the retry picks it up rather than starting over.
        if (progressed) item.continuation = true;
        else item.userEntryId = user.id;
        // Publish the failure while this turn is still busy, so observers and notifications see its real outcome.
        this.queue.unshift(item);
        if (!this.continueElsewhere(error, item)) this.waitForLimit(error);
      } else if (error instanceof SignInRequired && !progressed && this.signInElsewhere(error, item, sent)) {
        // Another signed-in account of this provider takes the request; the signed-out one waits for a sign-in in Accounts.
      } else {
        if (!executionWork && !this.queue.includes(item) && !item.forced) { item.userEntryId = user.id; this.queue.unshift(item); }
        this.notice(error instanceof ActionFailure ? error.message : `Something went wrong: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    } finally {
      try {
        if (checkpoint && executionWork && !executionSettled) {
          // Stop returns promptly, but the lease remains until the provider actually winds down.
          const pending = checkpoint;
          void executionWork.catch(() => {}).then(() => pending.finish()).catch(error => this.notice(`Checkpoint unavailable: ${String(error)}`, 'error'));
        } else await checkpoint?.finish();
      }
      catch (error) { this.notice(`Checkpoint could not be completed: ${error instanceof Error ? error.message : String(error)}. Restoration is unavailable for this task.`, 'error'); }
      for (const entry of this.entries) if (entry.kind === 'thinking' && !entry.text) this.replace({ ...entry, text: NO_REASONING });
      for (const entry of this.entries) if (entry.kind === 'worker' && entry.status === 'running' && workers.has(entry.id)) {
        this.replace({ ...entry, status: 'unknown', result: entry.result || 'The provider did not report completion before this run ended. Live updates are no longer available.' });
      }
      if (this.activeRun?.abort === abort) this.activeRun = undefined;
      if (this.abort === abort) { this.abort = undefined; this.busy = false; this.runCeiling = undefined; this.runAllow = undefined; this.allowRunPermissions = false; this.status = undefined; this.enhancing = false; this.turnUser = undefined; this.background = []; }
      this.expireAsks();
      this.changed();
      if (this.turnSettled === settled) this.turnSettled = undefined;
      finishTurn();
    }
    return outcome;
  }

  /**
   * The provider also wrote the limit as the turn's last reply ("You've hit your 5-hour limit"), which the limit notice
   * repeats: keep only the notice. Returns whether the turn still shows work (text or tools) a retry continues from.
   */
  private dropLimitReply(userId: string): boolean {
    const start = this.entries.findIndex(entry => entry.id === userId);
    if (start < 0) return true;
    const last = this.entries.slice(start + 1).reverse().find(entry => (entry.kind === 'assistant' || entry.kind === 'tool') && !entry.workerId);
    if (last?.kind === 'assistant' && last.text.trim().length <= 600 && LIMIT_TEXT.test(last.text)) {
      this.entries = this.entries.filter(entry => entry !== last);
      this.publish({ type: 'entries', entries: this.entries });
    }
    return this.entries.slice(start + 1).some(entry => entry.kind === 'assistant' || entry.kind === 'tool');
  }
  /**
   * A usage limit refused the turn: continue at once on another account or provider when the host has one free. The
   * refused request stays first in the queue and runs again there.
   */
  private continueElsewhere(error: UsageLimitReached, item: Queued): boolean {
    const choice = this.askFailover(() => this.failover?.unavailable(this.agent, { kind: 'limit', resetsAt: error.resetsAt ?? limitResetsAt(this.usage[this.agent]) }));
    if (!choice) return false;
    this.moveTo(choice, item, `${error.message} Switched to ${choice.label} and continuing.`);
    this.queuePaused = false; this.changed();
    return true;
  }
  /** The login is signed out or expired before anything ran: another signed-in account of the same provider takes the request. */
  private signInElsewhere(_error: SignInRequired, item: Queued, sent: string | undefined): boolean {
    const choice = this.askFailover(() => this.failover?.unavailable(this.agent, { kind: 'signIn' }));
    if (!choice) return false;
    if (sent !== undefined) item.request = sent;
    if (!this.queue.includes(item)) this.queue.unshift(item);
    this.moveTo(choice, item, `${choice.from ?? this.agents[this.agent].label} is signed out, so ${choice.label} continues. Choose Sign in on it in Accounts to use it again.`);
    this.queuePaused = false; this.changed();
    return true;
  }
  /** Before a turn: the active login is known to be out of quota, so the host's next free login takes the request. */
  private route(item: Queued) {
    const choice = this.askFailover(() => this.failover?.route(this.agent));
    if (!choice) return;
    const until = choice.until ? ` until ${clock(choice.until)}` : '';
    this.moveTo(choice, item, `${choice.from ?? this.agents[this.agent].label} is out of quota${until}, so ${choice.label} takes this request.`);
  }
  private askFailover(ask: () => FailoverChoice | undefined): FailoverChoice | undefined {
    try { return ask(); }
    catch (failure) { this.notice(`Could not switch accounts: ${failure instanceof Error ? failure.message : String(failure)}`, 'error'); return undefined; }
  }
  /**
   * Continue this chat on another login. Another account with shared sessions keeps the conversation; otherwise the next
   * login takes over with what was said so far, like choosing another agent.
   */
  private moveTo(choice: FailoverChoice, item: Queued, notice: string) {
    const from = this.agent; const fromLabel = this.agents[from].label;
    // The old login's plan windows no longer describe this chat.
    delete this.usage[from];
    if (choice.agent !== from || !choice.sameSession) {
      // A request being retried is sent again on its own, so the summary covers what came before it.
      const said = this.saidForHandoff();
      this.clearPromptCache();
      this.handoff = said.length ? { text: handoffFor(fromLabel, said, this.entries).text, title: this.customTitle?.text ?? this.conversation?.title ?? title(said[0]!.text) } : undefined;
      this.conversation = undefined; this.sessions = {};
    }
    if (choice.agent !== from) {
      this.agent = choice.agent;
      // Every queued model and instruction set belonged to the previous provider. File-backed skills can travel.
      this.retargetQueued(new Set([item, ...this.queue]), choice.agent);
    }
    this.add({ kind: 'divider', id: this.id(), text: `${choice.label} continues from here` });
    this.notice(notice, 'info');
    this.changed();
  }
  /** Pauses the queue until the limit resets. With a known reset time the queue resumes by itself shortly after it. */
  private waitForLimit(error: UsageLimitReached) {
    this.cancelLimitWait();
    this.limitPaused = true;
    const at = error.resetsAt ?? limitResetsAt(this.usage[this.agent]);
    const others = this.queue.length - 1;
    const kept = others ? `This request and ${others} queued ${others === 1 ? 'request are' : 'requests are'} kept` : 'This request is kept in the queue';
    // With failover, every login the settings allow is out: another signed-in account is the way to continue sooner.
    const sooner = this.failover ? ' To continue sooner, sign in another account in Accounts.' : '';
    if (at && at > Date.now()) {
      const timer = setTimeout(() => {
        this.limitWait = undefined;
        void this.resumeQueue().catch(error => this.recoveryProblem(error instanceof Error ? error.message : String(error)));
      }, Math.min(at - Date.now() + LIMIT_GRACE, 2 ** 31 - 1));
      timer.unref?.();
      this.limitWait = { at, timer };
      this.notice(`${error.message} ${kept} and will send after the limit resets at ${clock(at)}. Choose Resume to try sooner, or remove ${others ? 'them' : 'it'} to cancel.${sooner}`, 'error');
    } else {
      this.notice(`${error.message} ${kept}. Choose Resume once the limit resets, or remove ${others ? 'them' : 'it'} to cancel.${sooner}`, 'error');
    }
    this.changed();
  }
  /** Accounts are changing: a queue waiting for a limit reset must not start halfway through, so it waits for Resume instead. */
  holdQueue() {
    if (!this.limitWait) return;
    this.cancelLimitWait();
    this.notice('The account is changing, so the queue will not resume by itself. Choose Resume to send the queued requests.', 'info');
    this.changed();
  }
  private cancelLimitWait() { if (this.limitWait) { clearTimeout(this.limitWait.timer); this.limitWait = undefined; } }

  stop() { this.cancelLimitWait(); this.queuePaused = true; this.abort?.abort(); this.expireAsks(); this.changed(); }

  /** Rewrites the request into a clearer prompt. Returns what to send, or undefined when the user cancels in review. */
  private async enhance(user: Extract<Entry, { kind: 'user' }>, attachments: Attachment[], recent: Entry[], voice: boolean, mode: Mode, signal: AbortSignal, remote = false): Promise<string | undefined> {
    const refiner = this.refiner!;
    const review = refiner.mode === 'review' && !remote;
    this.enhancing = true; this.status = 'Sharpening your request…'; this.changed();
    let refined;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(refiner.timeoutMs ?? REFINE_TIMEOUT)]);
    try {
      refined = await untilAborted(refiner.refine({ text: user.text, voice, executor: this.agent, mode, cwd: this.cwd, workspace: this.workspace,
        attachments: attachments.map(({ label, content, image }) => ({ label, content, ...(image ? { image } : {}) })),
        recent: recent.flatMap(entry => entry.kind === 'user' || entry.kind === 'assistant' && !entry.workerId ? [{ role: entry.kind, text: entry.kind === 'user' ? entry.refined ?? entry.text : entry.text }] : []) }, limit), limit);
    } catch (error) {
      if (signal.aborted) throw error;
      this.notice(limit.aborted ? 'Enhancing took too long, so your words were sent as written.' : `Could not enhance the prompt, so it was sent as written. ${error instanceof Error ? error.message : ''}`.trim(), 'info');
      return user.text;
    } finally { this.enhancing = false; }
    if (refined.text.trim() === user.text) return user.text;
    let text = refined.text;
    if (review) {
      const answer = await this.ask({ kind: 'refine', original: user.text, refined: refined.text, by: refined.by }, signal);
      if (answer.kind !== 'refine' || answer.send === 'cancel') { if (!signal.aborted) this.notice('Not sent. Edit your request and send it again.', 'info'); return undefined; }
      if (answer.send === 'original') return user.text;
      text = answer.text?.trim() || refined.text;
    }
    this.replace({ ...user, refined: text, refinedBy: refined.by });
    return brief(text, user.text);
  }
  private recent(): Entry[] {
    return this.entries.filter(entry => entry.kind === 'user' || entry.kind === 'assistant' && !entry.workerId).slice(-RECENT);
  }

  answer(id: string, answer: Answer) {
    const resolve = this.asks.get(id);
    const entry = this.entries.find(item => item.id === id);
    if (!resolve || entry?.kind !== 'ask') return;
    this.asks.delete(id);
    const updated: Entry = { ...entry, state: 'answered', answer };
    this.replace(updated);
    if (!this.asks.size) { this.status = 'Working…'; this.changed(); }
    resolve(answer);
  }

  dispose() { this.disposed = true; this.queue = []; this.stop(); for (const agent of Object.values(this.agents)) agent.dispose(); this.journal?.dispose?.(); }

  private apply(event: AgentEvent, first: string) {
    // Provider IDs can overlap between the main agent and its workers.
    const workerId = event.workerId;
    if (workerId && 'id' in event) event = { ...event, id: `${workerId}:${event.id}` };
    switch (event.type) {
      case 'worker': {
        const entry: Entry = { ...event, kind: 'worker', id: `worker:${event.id}` };
        const previous = this.entries.find(item => item.id === entry.id);
        if (previous?.kind === 'worker') this.replace({ ...previous, ...entry }); else this.add(entry);
        break;
      }
      case 'session':
        if (this.conversation?.id !== event.id) {
          this.conversation = { id: event.id, title: this.customTitle?.text ?? this.conversation?.title ?? this.handoff?.title ?? title(first) };
          // Session creation is not delivery: retain the brief until the run succeeds.
          this.memory.remember(this.agent, this.conversation);
          try { this.saveWork(); } catch (error) { this.stop(); throw error; }
          this.changed();
        }
        break;
      case 'thinking': {
        const entry = this.entries.find(item => item.id === event.id);
        if (entry?.kind === 'thinking') { entry.text += event.delta; this.publish({ type: 'append', id: event.id, delta: event.delta }); }
        else this.add({ kind: 'thinking', id: event.id, text: event.delta, ...(workerId ? { workerId } : {}) });
        this.status = 'Thinking…'; this.changed();
        break;
      }
      case 'thinkingDone': {
        const entry: Entry = { kind: 'thinking', id: event.id, text: event.text || NO_REASONING, ...(workerId ? { workerId } : {}) };
        if (this.entries.some(item => item.id === event.id)) this.replace(entry); else if (event.text.trim()) this.add(entry);
        break;
      }
      case 'text': {
        const entry = this.entries.find(item => item.id === event.id);
        if (entry?.kind === 'assistant') { entry.text += event.delta; this.publish({ type: 'append', id: event.id, delta: event.delta }); }
        else this.add({ kind: 'assistant', id: event.id, text: event.delta, ...(workerId ? { workerId } : {}) });
        if (this.status !== 'Writing back…') { this.status = 'Writing back…'; this.changed(); }
        break;
      }
      case 'textDone': {
        const entry = this.entries.find(item => item.id === event.id);
        if (entry?.kind === 'assistant') this.replace({ ...entry, text: event.text }); else this.add({ kind: 'assistant', id: event.id, text: event.text, ...(workerId ? { workerId } : {}) });
        break;
      }
      case 'tool': {
        const entry = this.entries.find(item => item.id === event.id);
        const base = entry?.kind === 'tool' ? entry : { kind: 'tool' as const, id: event.id, title: 'Tool', status: event.status, ...(workerId ? { workerId } : {}) };
        const merged: Entry = { ...base, status: event.status,
          ...(event.title ? { title: event.title } : {}), ...(event.detail ? { detail: event.detail } : {}), ...(event.fullDetail ? { fullDetail: event.fullDetail } : {}), ...(event.output !== undefined ? { output: event.output } : {}) };
        if (entry) this.replace(merged); else this.add(merged);
        this.status = event.status === 'running' ? `${doing(merged.title)}${merged.detail ? ` ${merged.detail}` : ''}…` : 'Working…';
        this.changed();
        break;
      }
      case 'status':
        this.status = event.text; this.changed();
        break;
      case 'usage':
        this.usage[this.agent] = mergeUsage(this.usage[this.agent], event.usage); this.changed();
        this.failover?.observe(this.agent, this.usage[this.agent]!);
        break;
      case 'done':
        this.add({ kind: 'done', id: this.id(), text: event.summary ? `Done in ${event.summary}` : 'Done' });
        break;
      case 'prompt': {
        const entry = this.entries.find(item => item.id === this.turnUser);
        if (entry?.kind === 'user') this.replace({ ...entry, promptId: event.id });
        break;
      }
      case 'background': {
        const labels = event.tasks.map(task => task.label);
        if (labels.length && !this.background.length) {
          const agent = this.agents[this.agent].label;
          this.notice(`${agent} replied, and left ${labels.length === 1 ? 'background work' : `${labels.length} background tasks`} running: ${labels.join('; ')}. `
            + `${agent} continues by itself when ${labels.length === 1 ? 'it finishes' : 'they finish'}, so this chat stays busy and queued requests wait. `
            + 'Send now or Stop ends the wait and stops that work.', 'info');
        }
        // Journal that the request was answered, so a crash while background work runs does not bring it back as unsent.
        const active = this.journalActive;
        if (labels.length && active && !active.answered) {
          active.answered = true;
          // Best effort: if the journal cannot be written, recovery falls back to treating the request as interrupted.
          try { this.saveWork(); } catch { /* saveWork pauses the queue; the save after this turn reports the problem. */ }
        }
        this.background = labels;
        this.status = labels.length ? `Waiting for ${labels.length === 1 ? labels[0] : `${labels.length} background tasks`}…` : 'Working…';
        this.changed();
        break;
      }
    }
  }

  private ask(ask: Ask, signal: AbortSignal): Promise<Answer> {
    // A read-only background turn stays in plan mode: nobody is asked to approve leaving it.
    if (ask.kind === 'plan' && this.runReadOnly) { this.notice('Jarvis kept this read-only turn in plan mode.', 'info'); return Promise.resolve(declined(ask)); }
    if (ask.kind === 'permission' && this.allowRunPermissions && !signal.aborted && this.abort && !this.abort.signal.aborted) {
      // Unattended background work (an Autopilot allowed to run commands) still never crosses this line for you.
      const refusal = this.runCeiling === 'full' ? unattendedRefusal(ask, this.cwd, this.runAllow) : undefined;
      if (refusal) { this.notice(`Jarvis refused "${clip(ask.title, 160)}": ${refusal}.`, 'info'); return Promise.resolve({ kind: 'permission', decision: 'deny' }); }
      return Promise.resolve({ kind: 'permission', decision: 'allow' });
    }
    const id = this.id();
    this.add({ kind: 'ask', id, ask, state: 'pending' });
    this.status = 'Waiting for you'; this.changed();
    return new Promise(resolve => {
      const expire = () => {
        if (!this.asks.delete(id)) return;
        const entry = this.entries.find(item => item.id === id);
        if (entry?.kind === 'ask') this.replace({ ...entry, state: 'expired' });
        resolve(declined(ask));
      };
      this.asks.set(id, answer => { signal.removeEventListener('abort', expire); resolve(answer); });
      signal.addEventListener('abort', expire, { once: true });
      if (signal.aborted) expire();
    });
  }
  private expireAsks() {
    for (const [id, resolve] of [...this.asks]) {
      this.asks.delete(id);
      const entry = this.entries.find(item => item.id === id);
      if (entry?.kind === 'ask') this.replace({ ...entry, state: 'expired' });
      resolve(entry?.kind === 'ask' ? declined(entry.ask) : { kind: 'permission', decision: 'deny' });
    }
  }
  private idle() { if (this.busy || this.queue.length) throw new ActionFailure('Stop the current request and remove queued requests first.'); }
  private notice(text: string, tone: 'info' | 'error') { this.add({ kind: 'notice', id: this.id(), text, tone }); }
  private add(entry: Entry) {
    this.entries.push(entry);
    if (this.entries.length > this.visibleLimit) { this.earlier.push(...this.entries.splice(0, this.entries.length - this.visibleLimit)); this.publish({ type: 'entries', entries: this.entries }); }
    else this.publish({ type: 'entry', entry });
  }
  private replace(entry: Entry) {
    const index = this.entries.findIndex(item => item.id === entry.id);
    if (index >= 0) this.entries[index] = entry;
    this.publish({ type: 'entry', entry });
  }
  private changed() { this.publish({ type: 'state', state: this.state }); }
  private id() { return `e${++this.next}`; }
}
