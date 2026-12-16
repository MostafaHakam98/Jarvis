import { summarizeActivity, summarizeLive, type DashboardSnapshot } from './dashboard.js';
import type { UsageBoard } from './usage-board.js';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { JarvisPanel } from './panel.js';
import { CatchupRequestSchema, ClientMessageSchema, WorkspaceClientSchema, type CatchupRequest, type ClientMessage, type HostMessage, type ViewState, type WorkspaceHostMessage } from './protocol.js';
import { CatchupService } from './catchup/service.js';
import type { AgentId } from './agents/types.js';
import type { Disposable, Memento, Platform, Settings } from './platform.js';
import type { RemoteRequest, TurnContext } from './chat.js';
import type { ContextRef } from './context-format.js';
import { ActionFailure } from '@jarvis/audio/errors';
import { PANE_ID } from './workspace-stores.js';
import { smartSessionTitle } from './session-names.js';

const STATE = 'jarvis.openChats';
/** A reviewed context packet waiting for the project window it was opened for. */
const RESUME = 'jarvis.catchup.resume';
const RESUME_MS = 15 * 60_000;
const MAX_CHATS = 8;
const localSettings: Record<string, string> = {
  claudeModel: '', codexModel: '', antigravityModel: '', antigravityEffort: '', claudeEffort: '', codexEffort: '', codexProvider: '',
  refinePrompts: 'auto', refineWith: 'claude', refineModel: '', refineProvider: '',
};
const settingChoices: Record<string, string[]> = {
  refinePrompts: ['off', 'auto', 'review'], refineWith: ['claude', 'codex', 'antigravity', 'same'],
  claudeEffort: ['', 'low', 'medium', 'high', 'xhigh', 'max'], antigravityEffort: ['', 'low', 'medium', 'high', 'xhigh', 'max'], codexEffort: ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
};

type SavedLayout = { ids?: string[]; active?: string; split?: boolean; contexts?: Record<string, string> };
/** The pane ids a ChatWorkspace opens from a saved layout: valid, unique, at most MAX_CHATS, in order. */
const layoutIds = (saved: SavedLayout | undefined) =>
  Array.isArray(saved?.ids) ? [...new Set(saved.ids.filter(id => typeof id === 'string' && PANE_ID.test(id)))].slice(0, MAX_CHATS) : [];

/**
 * Reopen chat panes whose saved work was copied here from a moved folder. The pane layout lives in
 * workspace state, which VS Code keys by the folder, so a moved folder starts with none and would open only
 * 'main'. The given ids are added after the panes the saved layout already opens ('main' when it has none),
 * with 'main' first among them; invalid ids are ignored, at most MAX_CHATS panes are kept (existing ones
 * first), and the active pane and split stay as they were. Call it before the ChatWorkspace is created.
 */
export async function restoreOpenChats(state: Pick<Memento, 'get' | 'update'>, ids: readonly string[]): Promise<void> {
  const saved = state.get<SavedLayout>(STATE);
  const current = layoutIds(saved);
  const existing = current.length ? current : ['main'];
  const added = [...new Set(ids.filter(id => typeof id === 'string' && PANE_ID.test(id)))].sort((a, b) => Number(b === 'main') - Number(a === 'main'));
  const merged = [...new Set([...existing, ...added])].slice(0, MAX_CHATS);
  // Nothing to add: the saved layout (or its absence) already opens these panes.
  if (merged.length === existing.length) return;
  await state.update(STATE, { ...(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}), ids: merged });
}

/** Model and enhancement controls belong to a chat. CLI paths, keys and voice configuration remain shared. */
export function chatScope(base: Platform, id: string) {
  const prefix = `jarvis.pane.${id}.`;
  const state = (source: Memento, legacy = false): Memento => ({
    get: (<T>(key: string, fallback?: T) => source.get<T>(legacy ? key : `${prefix}${key}`) ?? fallback) as Memento['get'],
    update: (key, value) => source.update(legacy ? key : `${prefix}${key}`, value),
  });
  // The original pane keeps the original history/session keys, so existing installations reopen as before.
  const workspaceState = state(base.workspaceState, id === 'main');
  const globalState = state(base.globalState, id === 'main');
  const key = `${prefix}settings`;
  const valid = (name: string, value: unknown): value is string => typeof value === 'string' && (!settingChoices[name] || settingChoices[name].includes(value));
  const saved = base.workspaceState.get<Record<string, unknown>>(key, {});
  const values = Object.fromEntries(Object.entries(localSettings).map(([name, fallback]) => [name, valid(name, saved[name]) ? saved[name] : base.settings.get(name, fallback)]));
  void base.workspaceState.update(key, values);
  const listeners = new Set<(affects: (key: string) => boolean) => void>();
  const settings: Settings = {
    get: <T>(name: string, fallback: T) => Object.hasOwn(localSettings, name) ? values[name] as T : base.settings.get(name, fallback),
    async update(name, value) {
      if (!Object.hasOwn(localSettings, name)) { await base.settings.update(name, value); return; }
      if (!valid(name, value)) return;
      values[name] = value;
      await base.workspaceState.update(key, { ...values });
      for (const listener of listeners) listener(changed => changed === name);
    },
    onDidChange(listener) {
      listeners.add(listener);
      const subscription = base.settings.onDidChange(affects => listener(name => !Object.hasOwn(localSettings, name) && affects(name)));
      return { dispose() { listeners.delete(listener); subscription.dispose(); } };
    },
  };
  return { settings, workspaceState, globalState };
}

export type ChatPane = Pick<JarvisPanel, 'handle' | 'transcript' | 'busy' | 'queued' | 'queueRunning' | 'holdQueue' | 'archiveId' | 'session' | 'dispose' | 'observe' | 'sendRemote'> & Partial<Pick<JarvisPanel, 'remoteState' | 'recoverRemote' | 'listCheckpoints' | 'reviewCheckpoint' | 'restoreCheckpoint' | 'providerReadiness' | 'chatSummaries' | 'usageSnapshot' | 'readUsage'>>;
/** A chat as the desktop's remote control sees it. */
export interface RemoteChat { id: string; title: string; busy: boolean; waiting: boolean; queued: number; agent?: AgentId; mode?: import('./agents/types.js').Mode }
type RemoteCommand = Extract<ClientMessage, { type: 'answer' | 'stop' | 'newConversation' | 'agent' | 'mode' }>;
type Pane = { id: string; panel?: ChatPane; receive(raw: unknown): void; view?: ViewState; title: string; attaching: boolean; context?: string };

/** One independent panel/adapter pair per pane. Only workspace layout and the archive directory are shared. */
export class ChatWorkspace {
  private readonly panes = new Map<string, Pane>();
  private active = 'main';
  private split = false;
  private ready = false;
  private disposed = false;
  private accountPane: Pane | undefined;
  private lastLayout = '';
  private nextTitle = 0;
  private readonly subscription;
  private readonly watchers = new Set<(paneId: string, message: HostMessage) => void>();
  private catchupService: CatchupService | undefined;
  /** Set once Catch-up was opened in this window, so finished turns can mark an open review as stale. */
  private catchupSeen = false;
  private readContext: ((name?: string) => Promise<TurnContext | undefined>) | undefined;

  constructor(private readonly base: Platform, private readonly send: (message: WorkspaceHostMessage) => void,
    private readonly changed: (busy: boolean, recording: boolean) => void = () => {},
    private readonly createPanel: (platform: Platform, changed: () => void, canOpen: (agent: AgentId, id: string) => boolean) => ChatPane = (platform, changed, canOpen) => new JarvisPanel(platform, changed, canOpen)) {
    const saved = base.workspaceState.get<SavedLayout>(STATE);
    const ids = layoutIds(saved);
    for (const id of ids.length ? ids : ['main']) {
      const name = saved?.contexts?.[id];
      this.create(id, undefined, typeof name === 'string' && /^[a-z0-9-]{1,64}$/.test(name) ? name : undefined);
    }
    this.active = saved?.active && this.panes.has(saved.active) ? saved.active : this.panes.keys().next().value!;
    this.split = saved?.split === true;
    this.subscription = base.onMessage(raw => { void this.receive(raw); });
  }

  private create(id = crypto.randomUUID() as string, title?: string, context?: string) {
    const listeners = new Set<(raw: unknown) => void>();
    const number = ++this.nextTitle;
    const pane: Pane = { id, title: title ?? `Chat ${number}`, attaching: false, ...(context ? { context } : {}), receive: raw => { for (const listener of listeners) listener(raw); } };
    this.panes.set(id, pane);
    const scope = { ...chatScope(this.base, id), post: (message: HostMessage) => this.publish(pane, message) };
    const platform = this.base.fork?.(scope) ?? { ...this.base, ...scope };
    if ('receive' in platform && typeof platform.receive === 'function') {
      const dispatch = pane.receive;
      platform.onMessage(dispatch);
      pane.receive = raw => platform.receive!(raw);
    }
    const scoped: Platform = { ...platform, workRecovery: id, canRestoreCheckpoint: () => !this.busy && !this.queued,
      turnContext: () => this.readContext ? this.readContext(pane.context) : this.base.turnContext?.() ?? Promise.resolve(undefined),
      onMessage: listener => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; } };
    pane.panel = this.createPanel(scoped, () => this.activity(), (agent, sessionId) => {
      const other = [...this.panes.values()].find(item => item !== pane && item.panel?.session?.id === sessionId && item.panel?.session?.agent === agent);
      if (!other) return true;
      this.activate(other.id); this.toast('That session is already open in another chat.'); return false;
    });
    pane.panel.observe(message => {
      for (const watcher of this.watchers) watcher(pane.id, message);
      if (this.catchupSeen && message.type === 'entry' && message.entry.kind === 'done' && !this.disposed) this.send({ type: 'catchupStale' });
    });
    return id;
  }

  /** Every chat change and toast of every pane, whether or not the view is loaded. */
  observe(listener: (paneId: string, message: HostMessage) => void): Disposable {
    this.watchers.add(listener);
    return { dispose: () => this.watchers.delete(listener) };
  }
  /** Typed access for the remote control. Background sends stay in their pane; compose explicitly focuses a chat. */
  readonly remote = {
    setContext: (reader: (name?: string) => Promise<TurnContext | undefined>) => { this.readContext = reader; },
    compose: (title: string, text: string, context: string): string | undefined => {
      if (this.disposed) return undefined;
      const existing = [...this.panes.values()].find(pane => pane.context === context);
      if (existing) { this.activate(existing.id); this.publish(existing, { type: 'focus' }); return existing.id; }
      if (this.panes.size >= MAX_CHATS) return undefined;
      const id = this.create(undefined, title, context);
      this.activate(id);
      this.publish(this.panes.get(id)!, { type: 'transcript', text, send: false });
      return id;
    },
    providers: async (ids: AgentId[]) => Promise.all(ids.map(async id => {
      const panel = this.current.panel;
      return panel?.providerReadiness ? panel.providerReadiness(id)
        : { id: 'provider:' + id, label: id + ' login', level: 'warning' as const, detail: 'Provider account status is unavailable in this host.' };
    })),
    pendingLocal: (): import('../../desktop/src/turns.js').TurnEvent[] => {
      const events: import('../../desktop/src/turns.js').TurnEvent[] = [];
      for (const pane of this.panes.values()) {
        if (!pane.panel?.busy) continue;
        const transcript = pane.panel.transcript;
        const user = [...transcript].reverse().find(entry => entry.kind === 'user' && !entry.history);
        if (!user || user.kind !== 'user' || user.via) continue;
        const turn = { paneId: pane.id, userId: user.id, title: pane.title, text: '', startedAt: Date.now() };
        events.push({ type: 'started', turn });
        for (const entry of transcript) if (entry.kind === 'ask' && entry.state === 'pending') events.push({ type: 'ask', turn, id: entry.id, ask: entry.ask });
      }
      return events;
    },
    chats: (): RemoteChat[] => this.describeChats(),
    /** Opens a chat without switching the desktop to it. Undefined when the chat limit is reached. */
    create: (title: string): string | undefined => {
      if (this.disposed || this.panes.size >= MAX_CHATS) return undefined;
      const id = this.create(undefined, title);
      this.save(); this.emit();
      return id;
    },
    /** Resolves when the chat's queue is empty again; rejects at once when the request is refused (closed chat, full queue). */
    send: async (paneId: string, text: string, request: RemoteRequest) => this.remotePanel(paneId, true).sendRemote(text, request),
    handle: async (paneId: string, message: RemoteCommand) => this.remotePanel(paneId, message.type === 'newConversation').handle(message),
    queue: (paneId: string) => {
      const state = this.remotePanel(paneId, false).remoteState;
      if (state?.recoveryError) throw new ActionFailure(state.recoveryError);
      return (state?.queue ?? []).map(({ id, text, attachments, interrupted, reviewKey }) => ({ id, text, attachments, ...(interrupted ? { interrupted } : {}), ...(reviewKey ? { reviewKey } : {}) }));
    },
    recover: async (paneId: string, action: 'resume' | 'remove' | 'retry', id: string | undefined, ceiling: 'ask' | 'auto') => {
      const panel = this.remotePanel(paneId, true);
      if (!panel.recoverRemote) throw new ActionFailure('Queue recovery is unavailable in this host.');
      await panel.recoverRemote(action, id, ceiling);
    },
    checkpoints: async (paneId: string) => await this.remotePanel(paneId, false).listCheckpoints?.() ?? [],
    reviewCheckpoint: async (paneId: string, id: string) => {
      const panel = this.remotePanel(paneId, false); if (!panel.reviewCheckpoint) throw new ActionFailure('Checkpoint review is unavailable.'); return panel.reviewCheckpoint(id);
    },
    restoreCheckpoint: async (paneId: string, id: string, paths: string[]) => {
      if (this.busy || this.queued) throw new ActionFailure('Finish or stop all chats and clear queued work before restoring.');
      const panel = this.remotePanel(paneId, true); if (!panel.restoreCheckpoint) throw new ActionFailure('Checkpoint restoration is unavailable.'); return panel.restoreCheckpoint(id, paths, true);
    },
  };
  private remotePanel(paneId: string, starts: boolean) {
    const panel = this.disposed ? undefined : this.panes.get(paneId)?.panel;
    if (!panel) throw new ActionFailure('That chat is closed.');
    if (starts && this.accountPane) throw new ActionFailure('An account change is in progress on the desktop. Try again in a moment.');
    return panel;
  }

  private publish(pane: Pane, message: HostMessage) {
    if (this.disposed || !this.panes.has(pane.id)) return;
    if (message.type === 'account') {
      if (this.ready) for (const item of this.panes.values()) this.send({ type: 'pane', id: item.id, message });
      return;
    }
    if (message.type === 'view') { pane.view = message.state; if (message.state.chat.conversation?.title) pane.title = message.state.chat.conversation.title; }
    if (message.type === 'state' && pane.view) { pane.view = { ...pane.view, chat: message.state }; if (message.state.conversation?.title) pane.title = message.state.conversation.title; }
    if (message.type === 'attaching') pane.attaching = message.active;
    if (message.type === 'entry' && message.entry.kind === 'user' && !pane.view?.chat.conversation?.title) pane.title = smartSessionTitle(message.entry.text, message.entry.attachments) || pane.title;
    if (this.ready) this.send({ type: 'pane', id: pane.id, message });
    if (message.type === 'view' || message.type === 'state' || message.type === 'entry') { this.emit(); this.activity(); }
  }
  private activity() { this.changed(this.busy, [...this.panes.values()].some(pane => pane.view?.voice.phase === 'recording')); }
  /** The chat needs an answer (approval, question, plan) before it can continue. */
  private waiting(pane: Pane) { return (pane.panel?.remoteState ?? pane.view?.chat)?.status === 'Waiting for you'; }
  private emit() {
    if (!this.ready || this.disposed) return;
    const layout = { type: 'workspace' as const, active: this.active, split: this.split, chats: [...this.panes.values()].map(pane => ({ id: pane.id,
      title: pane.view?.chat.conversation?.title || pane.title, busy: !!pane.panel?.busy, waiting: this.waiting(pane) })) };
    const serialized = JSON.stringify(layout);
    if (serialized !== this.lastLayout) { this.lastLayout = serialized; this.send(layout); }
  }
  private save() { void this.base.workspaceState.update(STATE, { ids: [...this.panes.keys()], active: this.active, split: this.split,
    contexts: Object.fromEntries([...this.panes.values()].filter(pane => pane.context).map(pane => [pane.id, pane.context])) }); }
  private toast(text: string) { this.send({ type: 'workspaceToast', text }); }
  private activate(id: string) { if (!this.panes.has(id)) return; this.active = id; this.save(); this.emit(); }
  private get current() { return this.panes.get(this.active)!; }
  /** Open chats with their agent, mode and work, as the phone remote and the dashboard show them. */
  private describeChats(): RemoteChat[] {
    return [...this.panes.values()].map(pane => {
      const state = pane.panel?.remoteState ?? pane.view?.chat;
      return { id: pane.id, title: state?.conversation?.title || pane.title, busy: !!pane.panel?.busy, waiting: this.waiting(pane),
        queued: pane.panel?.queued ?? 0, ...(state?.agent ? { agent: state.agent, mode: state.mode } : {}) };
    });
  }

  /** The dashboard: activity from the saved chats and the open ones at once, then plan usage once every login is read. */
  private async dashboard(refresh: boolean) {
    const panel = this.current.panel;
    if (!panel?.chatSummaries || !panel.usageSnapshot || !panel.readUsage) { this.send({ type: 'dashboardFailed', text: 'The dashboard is not available in this chat yet. Try again in a moment.' }); return; }
    try {
      const at = Date.now();
      const activity = summarizeActivity(panel.chatSummaries(), at);
      const snapshot = (board: UsageBoard): DashboardSnapshot => ({ at: Date.now(), activity, live: summarizeLive(this.describeChats().map(({ mode: _mode, ...chat }) => chat)), board });
      this.send({ type: 'dashboard', snapshot: snapshot(panel.usageSnapshot()) });
      const board = await panel.readUsage(refresh);
      if (!this.disposed) this.send({ type: 'dashboard', snapshot: snapshot(board) });
    } catch (error) {
      this.send({ type: 'dashboardFailed', text: `Could not build the dashboard: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  get transcript() { return this.current.panel?.transcript ?? []; }
  get openChats() { return [...this.panes.values()].map(pane => ({ id: pane.id, ready: !!pane.view, busy: !!pane.panel?.busy, waiting: this.waiting(pane) })); }
  get busy() { return [...this.panes.values()].some(pane => pane.panel?.busy); }
  get activeChatId() { return this.active; }
  get queued() { return [...this.panes.values()].reduce((total, pane) => total + (pane.panel?.queued ?? 0), 0); }
  get queueRunning() { return [...this.panes.values()].some(pane => pane.panel?.queueRunning); }

  /** Folder changes replace every pane. Show the chat whose work must be resolved first. */
  prepareFolderChange(): boolean {
    const hasWork = (pane: Pane) => !!pane.panel?.busy || !!pane.panel?.queued;
    const pane = hasWork(this.current) ? this.current : [...this.panes.values()].find(hasWork);
    if (!pane) return true;
    this.activate(pane.id);
    const title = (pane.panel?.remoteState ?? pane.view?.chat)?.conversation?.title || pane.title;
    const queued = pane.panel?.queued ?? 0;
    const actions = [pane.panel?.busy ? 'stop its current request' : '',
      queued ? `finish or remove its ${queued} queued ${queued === 1 ? 'request' : 'requests'}` : ''].filter(Boolean);
    this.toast(`Cannot switch project folders while "${title}" has work. In this chat, ${actions.join(' and ')}, then open the folder again.`);
    return false;
  }

  async receive(raw: unknown) {
    if (this.disposed) return;
    const parsed = WorkspaceClientSchema.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    switch (message.type) {
      case 'away': case 'routines': case 'autopilot': this.current.receive(message); return;
      case 'catchup': await this.catchup(message); return;
      case 'dashboard': await this.dashboard(message.action === 'refresh'); return;
      case 'connections': await this.base.connections?.show(); return;
      case 'workspaceReady': this.ready = true; this.lastLayout = ''; this.emit(); void this.deliverResume(); return;
      case 'createChat':
        if (this.panes.size >= MAX_CHATS) { this.toast(`Open up to ${MAX_CHATS} chats. Close an idle chat first.`); return; }
        this.activate(this.create()); return;
      case 'activateChat': this.activate(message.id); return;
      case 'chatLayout': this.split = message.split; this.save(); this.emit(); return;
      case 'closeChat': {
        const pane = this.panes.get(message.id);
        if (!pane || this.panes.size === 1) return;
        if (pane === this.accountPane) { this.toast('Finish or cancel sign-in before closing this chat.'); return; }
        if (pane.panel?.busy || pane.panel?.queued || pane.attaching || pane.view?.voice.phase !== 'idle' && pane.view?.voice.phase !== undefined) {
          this.toast('Stop this chat and finish or remove queued requests and attachments before closing it.'); return;
        }
        pane.panel?.dispose(); this.panes.delete(pane.id);
        if (this.active === pane.id) this.active = this.panes.keys().next().value!;
        this.save(); this.emit(); this.activity(); return;
      }
      case 'pane': {
        const pane = this.panes.get(message.id);
        if (!pane) return;
        const catchup = CatchupRequestSchema.safeParse(message.message);
        if (catchup.success) return this.catchup(catchup.data, true);
        const parsed = ClientMessageSchema.safeParse(message.message);
        if (parsed.success && parsed.data.type === 'account') return this.changeAccount(pane, parsed.data);
        if (parsed.success && parsed.data.type === 'mcp') return this.changeMcp(pane, parsed.data);
        if (this.accountPane && parsed.success && ['send', 'forceQueued', 'resumeQueue', 'allowRetry', 'newConversation', 'agent', 'switchTarget', 'refreshConnection'].includes(parsed.data.type)) {
          this.toast('Finish or cancel the account change before starting work.'); return;
        }
        if (message.message && typeof message.message === 'object' && 'type' in message.message && message.message.type === 'openHistory' && 'id' in message.message) {
          const archiveId = message.message.id;
          const other = [...this.panes.values()].find(item => item !== pane && item.panel?.archiveId === archiveId);
          if (other) { this.activate(other.id); this.toast('That saved chat is already open.'); return; }
        }
        pane.receive(message.message); return;
      }
    }
  }
  // Existing native menus and compatibility commands target the active pane.
  async handle(message: ClientMessage) {
    const pane = this.current;
    if (message.type === 'account') return this.changeAccount(pane, message);
    if (message.type === 'mcp') return this.changeMcp(pane, message);
    if (this.accountPane && ['send', 'forceQueued', 'resumeQueue', 'allowRetry', 'switchTarget', 'refreshConnection'].includes(message.type)) { this.toast('Finish or cancel the account change first.'); return; }
    try { await pane.panel?.handle(message); }
    catch (error) { this.publish(pane, { type: 'toast', text: error instanceof Error ? error.message : String(error) }); }
  }
  private async changeMcp(pane:Pane,message:Extract<ClientMessage,{type:'mcp'}>) {
    const action=message.request.action;
    if(action==='cancel'||action==='callback'){
      if(this.accountPane!==pane){this.toast('No MCP authentication is waiting in this chat.');return;}
      try { await pane.panel?.handle(message); } catch(error) { this.toast(error instanceof Error?error.message:'MCP callback failed.'); } return;
    }
    if(action==='list'||action==='config'){try { await pane.panel?.handle(message); } catch(error) { this.toast(error instanceof Error?error.message:'MCP operation failed.'); } return;}
    if(this.accountPane||this.busy||this.queued){this.toast('Finish or stop all work and clear queues before changing provider connections.');return;}
    this.accountPane=pane;
    try{
      await pane.panel?.handle(message);
      await Promise.all([...this.panes.values()].map(item=>item.panel?.handle({type:'refreshConnection'})));
    }catch(error){this.toast(error instanceof Error?error.message:'MCP operation failed.');}
    finally{if(this.accountPane===pane)this.accountPane=undefined;}
  }
  private async changeAccount(pane: Pane, message: Extract<ClientMessage, { type: 'account' }>) {
    if (message.action === 'cancel') { await this.accountPane?.panel?.handle(message); return; }
    // Choosing, adding or removing a stored account changes no running login: it applies to each chat's next request,
    // and every chat refreshes itself when the account registry changes.
    // Adding with nothing running signs the new account in at once, which is a guarded account change like any sign-in.
    const idle = !this.accountPane && !this.busy && !this.queueRunning;
    if (message.action === 'use' || message.action === 'remove' || message.action === 'add' && !idle) {
      if (this.accountPane) { this.toast('Finish or cancel the current account change first.'); return; }
      try { await pane.panel?.handle(message.action === 'add' ? { ...message, signIn: false } : message); } catch (error) { this.toast(error instanceof Error ? error.message : 'Could not change accounts.'); }
      return;
    }
    if (this.accountPane) { this.toast('Finish or cancel the current account change first.'); return; }
    // Paused queues may stay: switching accounts is how people get past a usage limit. They wait for Resume afterwards.
    if (this.busy || this.queueRunning) { this.toast('Stop active chats and finish or remove queued requests before changing accounts.'); return; }
    for (const item of this.panes.values()) item.panel?.holdQueue();
    this.accountPane = pane;
    try {
      await pane.panel?.handle(message);
      await Promise.all([...this.panes.values()].map(item => item.panel?.handle({ type: 'refreshConnection' })));
    } catch (error) { this.toast(error instanceof Error ? error.message : 'Could not refresh accounts.'); }
    finally { this.accountPane = undefined; }
  }
  // ---- Catch-up: one review across followed projects, owned by the workspace rather than any chat ----
  private catchupFor() {
    this.catchupService ??= new CatchupService({
      storage: this.base.workStorage ?? this.base.storage, archiveRoot: join(this.base.storage, 'chats'), folder: this.base.folder,
      canOpenOther: !!this.base.openProject,
      live: () => { const panes = [...this.panes.values()]; return { waiting: panes.filter(pane => this.waiting(pane)).length, busy: panes.filter(pane => pane.panel?.busy).length }; },
    });
    return this.catchupService;
  }
  /**
   * Catch-up lives in the workspace's own panel, beside the chats, so it never covers a chat and keeps its place
   * between visits. A request from inside a chat (a receipt's Catch-up button) opens that panel.
   */
  async catchup(request: CatchupRequest, fromChat = false) {
    const reply = (message: WorkspaceHostMessage) => { if (!this.disposed) this.send(message); };
    if (fromChat && request.action === 'open') reply({ type: 'catchupPanel', open: true });
    const service = this.catchupFor();
    const snapshot = request.snapshot && request.snapshot !== 'onboarding' ? request.snapshot : '';
    const need = <T>(value: T | undefined, what: string): T => { if (value === undefined || value === '') throw new ActionFailure(`Catch-up needs ${what}.`); return value; };
    this.catchupSeen = true;
    try {
      switch (request.action) {
        case 'open': case 'refresh':
          reply({ type: 'catchupBusy', text: 'Checking the projects you follow…' });
          reply({ type: 'catchup', snapshot: await (request.action === 'open' ? service.open() : service.refresh()) }); return;
        case 'follow': reply({ type: 'catchupBusy', text: 'Following and taking a first look…' }); reply({ type: 'catchup', snapshot: await service.follow(need(request.paths, 'folders')) }); return;
        case 'followCurrent': reply({ type: 'catchup', snapshot: await service.follow([need(this.base.folder?.path, 'an open folder')]) }); return;
        case 'followPick': {
          const path = await this.base.chooseFolder?.();
          if (!path) { if (!this.base.chooseFolder) this.toast('This host cannot pick folders. Open the folder, then follow it.'); return; }
          reply({ type: 'catchupBusy', text: 'Taking a first look…' });
          reply({ type: 'catchup', snapshot: await service.follow([path]) }); return;
        }
        case 'unfollow': reply({ type: 'catchup', snapshot: await service.unfollow(need(request.project, 'a project')) }); return;
        case 'move': reply({ type: 'catchup', snapshot: await service.move(need(snapshot, 'a review'), need(request.project, 'a project'), request.direction ?? 'up') }); return;
        case 'edit': reply({ type: 'catchup', snapshot: await service.edit(need(snapshot, 'a review'), need(request.project, 'a project'),
          { ...(request.purpose !== undefined ? { purpose: request.purpose } : {}), ...(request.name !== undefined ? { name: request.name } : {}) }) }); return;
        case 'acknowledge': case 'baseline': {
          const result = request.action === 'baseline' ? await service.baseline(need(snapshot, 'a review')) : await service.acknowledge(need(snapshot, 'a review'), need(request.projects, 'projects'));
          reply({ type: 'catchup', snapshot: result.snapshot, acknowledged: result.acknowledged, kept: result.kept }); return;
        }
        case 'finish': await service.finish(need(snapshot, 'a review'), request.projects ?? []); return;
        case 'park': reply({ type: 'catchup', snapshot: await service.park(need(snapshot, 'a review'), need(request.project, 'a project'), request.until ?? 'manual') }); return;
        case 'unpark': reply({ type: 'catchup', snapshot: await service.unpark(need(snapshot, 'a review'), need(request.project, 'a project')) }); return;
        case 'pin': case 'unpin': reply({ type: 'catchup', snapshot: await service.pin(need(snapshot, 'a review'), need(request.project, 'a project'), request.action === 'pin') }); return;
        case 'packet': reply({ type: 'catchupPacket', packet: await service.packet(need(snapshot, 'a review'), need(request.project, 'a project'), request.receipt) }); return;
        case 'done': case 'undone': reply({ type: 'catchup', snapshot: await service.done(need(snapshot, 'a review'), need(request.keys, 'actions'), request.action === 'undone') }); return;
        case 'orderActions': reply({ type: 'catchup', snapshot: await service.orderActions(need(snapshot, 'a review'), need(request.keys, 'actions')) }); return;
        case 'place': reply({ type: 'catchup', snapshot: await service.place(need(snapshot, 'a review'), need(request.project, 'a project'), request.before) }); return;
        case 'clear': { const result = await service.clear(need(snapshot, 'a review'), need(request.project, 'a project'));
          reply({ type: 'catchup', snapshot: result.snapshot, acknowledged: result.acknowledged, kept: result.kept }); return; }
        case 'resume': return await this.resume(service, need(snapshot, 'a review'), need(request.project, 'a project'), request.target ?? 'new', need(request.text, 'the reviewed context'));
      }
    } catch (error) { reply({ type: 'catchupFailed', text: error instanceof Error ? error.message : String(error) }); }
  }
  /**
   * Resuming opens context and never starts work: the reviewed packet becomes a draft in the composer, and the
   * user sends it (with the chat's own permission mode) when ready.
   */
  private async resume(service: CatchupService, snapshot: string, project: string, target: 'new' | 'last' | 'folder', text: string) {
    const packet = await service.packet(snapshot, project);
    if (target === 'folder' || !packet.current) {
      const path = await service.projectPath(project);
      if (!path || !this.base.openProject) throw new ActionFailure('This host cannot open another project. The context packet was copied instead.');
      await this.base.globalState.update(RESUME, { path, text, at: Date.now() });
      await this.base.copy(text).catch(() => {});
      this.toast(`Opening ${packet.name}. The context packet waits in its Jarvis composer and is on your clipboard.`);
      await this.base.openProject(path);
      return;
    }
    if (this.panes.size >= MAX_CHATS) throw new ActionFailure(`Open up to ${MAX_CHATS} chats. Close an idle chat, then resume.`);
    const id = this.create(undefined, `Resume ${packet.name}`);
    const pane = this.panes.get(id)!;
    if (target === 'last' && packet.archiveId) pane.receive({ type: 'openHistory', id: packet.archiveId });
    this.activate(id);
    this.publish(pane, { type: 'transcript', text, send: false });
  }
  /** A packet opened for this folder from another window waits here, once, for a short time. */
  private async deliverResume() {
    const pending = this.base.globalState.get<{ path?: string; text?: string; at?: number }>(RESUME);
    if (!pending?.path || typeof pending.text !== 'string' || !this.base.folder) return;
    if (!pending.at || Date.now() - pending.at > RESUME_MS) { await this.base.globalState.update(RESUME, undefined); return; }
    const here = await realpath(this.base.folder.path).catch(() => this.base.folder!.path);
    if (here !== pending.path) return;
    await this.base.globalState.update(RESUME, undefined);
    this.publish(this.current, { type: 'transcript', text: pending.text.slice(0, 8000), send: false });
  }

  toggleVoice() { void this.handle({ type: 'mic' }); }
  attach(kind: 'selection' | 'file') { void this.handle({ type: 'attach', kind }); }
  /** Editor commands (Add to Jarvis chat, Fix with Jarvis, ...) attach to the chat in front. */
  attachContext(refs: ContextRef[]) { if (refs.length) void this.handle({ type: 'attachContext', refs: refs.slice(0, 50) }); }
  /** Adds words to the active chat's composer without sending them. */
  draft(text: string) { this.publish(this.current, { type: 'transcript', text, send: false }); }
  newConversation() { void this.receive({ type: 'createChat' }); }
  pickConversation() { void this.handle({ type: 'pickConversation' }); }
  focusComposer() { this.publish(this.current, { type: 'focus' }); }
  dispose() { this.disposed = true; this.subscription.dispose(); for (const pane of this.panes.values()) pane.panel?.dispose(); this.panes.clear(); }
}
