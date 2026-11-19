import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { AwayMode, awaySummary, type AwayCheck } from '../../../vscode/src/away.js';
import { appendFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { RemoteSheet, RoutineRequest, RoutinesSnapshot } from '../../../vscode/src/protocol.js';
import type { Secrets, Settings } from '../../../vscode/src/platform.js';
import type { DesktopState } from '../platform.js';
import type { JsonFile } from '../store.js';
import type { TurnEvent } from '../turns.js';
import { chunks, RemoteBridge, type AuditEvent, type Pairing, type RemoteStore, type RemoteWorkspace } from './bridge.js';
import { RemoteRepositories } from './repositories.js';
import { duration, interval, Routines, type Routine, type RoutineMode } from './routines.js';
import { AGENT_IDS, type AgentId } from '../../../vscode/src/agents/types.js';
import type { RemoteSpeech } from './speech.js';
import type { RemoteReplies, ReplyPolicy } from './replies.js';
import { fatal, TELEGRAM_CAPABILITIES, TelegramAdapter } from './telegram.js';
import type { ChannelAdapter, Outbound, Sender } from './types.js';

/** Where the bot token is kept in the app's encrypted secrets. */
export const TELEGRAM_TOKEN_KEY = 'remote.telegram';
/** For development: a token from the environment is used instead of the saved one. Never written anywhere. */
export const TELEGRAM_TOKEN_ENV = 'JARVIS_TELEGRAM_BOT_TOKEN';

/** The paired phone and the per-folder phone chat, in the desktop state file. */
export function stateStore(state: JsonFile<DesktopState>): RemoteStore {
  const save = () => { void state.save(); };
  return {
    pairing: () => state.data.global.remotePairing as Pairing | undefined,
    setPairing: pairing => { if (pairing) state.data.global.remotePairing = pairing; else delete state.data.global.remotePairing; save(); },
    remotePane: folder => state.data.folders[folder]?.['jarvis.remotePane'] as string | undefined,
    setRemotePane: (folder, paneId) => {
      const values = (state.data.folders[folder] ??= {});
      if (paneId) values['jarvis.remotePane'] = paneId; else delete values['jarvis.remotePane'];
      save();
    },
  };
}

export interface RemoteControlOptions {
  /** Machine-local ownership, shared by desktop and VS Code. Tests may omit it. */
  ownership?: { acquire(token: string): Promise<boolean>; release(token?: string): void };
  awayHost?: { label: string; inspect(): Promise<AwayCheck[]>; keepAwake?(enabled: boolean): void; lifecycle(): AwayCheck };
  awayChanged?(snapshot: import('../../../vscode/src/away.js').AwaySnapshot): void;
  /** Saved routines or their run state changed: an open Routines dialog updates. */
  routinesChanged?(snapshot: RoutinesSnapshot): void;
  settings: Settings;
  secrets: Secrets;
  state: JsonFile<DesktopState>;
  userData: string;
  env?: NodeJS.ProcessEnv;
  /** Desktop injects Electron's native network stack, including the operating system's network/proxy settings. */
  fetch?: typeof fetch;
  /** Something the tray, the settings sheet or the window should reflect changed. paired: a phone was just paired. */
  changed(paired: boolean): void;
  /** The bridge's own speech worker for voice notes (Phase 2). Without it, the phone is asked to type instead. */
  speech?: Pick<RemoteSpeech, 'installed' | 'transcribe'>;
  replies?: Pick<RemoteReplies, 'render'>;
  openRepository?(path: string): Promise<void> | void;
  routineSession?(task: Routine, path: string): RoutineSession;
  adapter?(token: string, offset: { get(): number | undefined; set(value: number): void }, health: (online: boolean) => void): ChannelAdapter & { call?<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> };
}
export interface RoutineSession {
  workspace: RemoteWorkspace;
  observe(listener: (event: TurnEvent) => void): { dispose(): void };
  run(signal: AbortSignal): Promise<string>;
  dispose(): void;
}

/** Starts and stops the phone remote with its setting and token, and keeps one bridge across restarts and folder changes. */
export class RemoteControl {
  readonly bridge: RemoteBridge;
  readonly away: AwayMode;
  private adapter: (ChannelAdapter & { call?<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> }) | undefined;
  private abort: AbortController | undefined;
  private runningToken: string | undefined;
  private bot: string | undefined;
  private problem: string | undefined;
  /** Whether Telegram answered the running adapter's last request; undefined until it first does or fails. */
  private online: boolean | undefined;
  private refreshing: Promise<void> = Promise.resolve();
  private generation = 0;
  private workspace: RemoteWorkspace | undefined;
  private folder: string | undefined;
  readonly repositories: RemoteRepositories;
  readonly routines: Routines;
  private readonly routineBridges = new Set<RemoteBridge>();
  private inputBridge: RemoteBridge | undefined;

  constructor(private readonly options: RemoteControlOptions) {
    this.repositories = new RemoteRepositories(options.state);
    // The bridge always talks through whichever adapter is running now.
    const current: ChannelAdapter = {
      channel: 'telegram',
      capabilities: TELEGRAM_CAPABILITIES,
      start: () => Promise.resolve(),
      send: (to: Sender, message: Outbound) => this.adapter ? this.adapter.send(to, message) : Promise.reject(new Error('The phone remote is off.')),
    };
    this.bridge = new RemoteBridge({
      adapter: current, store: stateStore(options.state),
      ceiling: () => options.settings.get<string>('remoteModeCeiling', 'ask') === 'auto' ? 'auto' : 'ask',
      audit: event => this.audit(event),
      changed: () => this.pairingChanged(),
      ...(options.speech ? { speech: options.speech } : {}),
      confirmVoice: () => options.settings.get('remoteVoiceConfirm', false),
      ...(options.replies ? { replies: options.replies } : {}),
      replyPolicy: () => options.settings.get<ReplyPolicy>('remoteVoiceReplies', 'voice'),
      notifyLocal: () => this.away?.enabled || options.settings.get('remoteNotifyLocal', false),
      reminderMinutes: () => options.settings.get('remoteAskReminderMinutes', 0),
      command: (name, args) => this.command(name, args),
    });
    this.routines = new Routines({ state: options.state, pairing: () => this.bridge.pairing, available: () => this.connected && !!this.bridge.pairing,
      run: (task, signal) => this.runRoutine(task, signal), report: (text, owner) => this.report(text, owner),
      changed: () => options.routinesChanged?.(this.routinesSnapshot()) });
    this.away = new AwayMode({
      host: options.awayHost?.label ?? 'Jarvis host',
      context: () => {
        const chats = this.workspace?.chats() ?? [];
        const selected = chats.find(chat => chat.id === stateStore(options.state).remotePane(this.folder ?? ''));
        return { project: this.folder ? basename(this.folder) : '',
          ...(this.bridge.pairing ? { owner: JSON.stringify([this.bridge.pairing.userId, this.bridge.pairing.chatId]) } : {}),
          checks: [
            { id: 'telegram', label: 'Telegram', level: this.connected && this.bridge.pairing ? 'ok' : 'blocked', detail: this.connected ? this.bridge.pairing ? 'Connected and paired to this host.' : 'Pair your phone in Connections.' : this.running ? 'Telegram is offline; retrying. Keep this host online and check Connections.' : 'Connect Telegram to this host and wait for it to become online.' },
            { id: 'project', label: 'Selected project', level: this.folder && selected ? 'ok' : 'blocked', detail: this.folder && selected ? 'Phone requests target ' + selected.title.slice(0, 80) + '.' : 'Open your project and connect the selected chat to Telegram.' },
            options.awayHost?.lifecycle() ?? { id: 'lifecycle', label: 'Host lifetime', level: 'warning', detail: 'Keep this host running and online; closing it stops phone work.' },
          ],
          tasks: chats.filter(chat => chat.busy || chat.waiting || chat.queued).map(chat => ({ id: chat.id, title: chat.title.slice(0, 100), state: chat.waiting ? 'waiting' as const : chat.busy ? 'working' as const : 'queued' as const, queued: chat.queued, local: true, ...(chat.agent ? { agent: chat.agent } : {}) })),
          routines: this.routines.list().map(task => ({ name: task.name, repository: task.repository, agent: task.agent, enabled: task.enabled, status: task.status ?? 'not run', nextAt: task.nextAt, reportPending: !!task.pendingReport })),
        };
      },
      inspect: async () => {
        const checks: AwayCheck[] = [];
        try { if (!this.folder || !(await stat(this.folder)).isDirectory()) throw new Error(); }
        catch { checks.push({ id: 'project-path', label: 'Project folder', level: 'blocked', detail: 'The selected folder is unavailable on this host.' }); }
        const chats = this.workspace?.chats() ?? [];
        const selected = chats.find(chat => chat.id === stateStore(options.state).remotePane(this.folder ?? ''));
        const ids = [...new Set([...chats.filter(chat => chat.busy || chat.queued || chat.id === selected?.id).flatMap(chat => chat.agent ? [chat.agent] : []), ...this.routines.list().filter(task => task.enabled || task.status === 'running').map(task => task.agent)])];
        checks.push(...(this.workspace?.providers ? await this.workspace.providers(ids) : [{ id: 'providers', label: 'Provider login', level: 'warning' as const, detail: 'Provider account checks are unavailable. Verify sign-in locally.' }]));
        checks.push(...(options.awayHost ? await options.awayHost.inspect() : [{ id: 'power', label: 'Power and sleep', level: 'warning' as const, detail: 'Power and sleep could not be verified for this host.' }]));
        return checks;
      },
      ...(options.awayHost?.keepAwake ? { keepAwake: enabled => options.awayHost!.keepAwake!(enabled) } : {}),
      changed: snapshot => options.awayChanged?.(snapshot),
      send: async (text, owner) => {
        const pairing = this.bridge.pairing;
        if (!pairing || JSON.stringify([pairing.userId, pairing.chatId]) !== owner || !this.connected) throw new Error('Away owner is no longer connected.');
        await this.report(text, pairing);
      },
    });
    this.wasPaired = !!this.bridge.pairing;
  }
  private wasPaired: boolean;
  /** The bridge reports pairing, unpairing and new codes; a new pairing is told apart so the desktop can announce it. */
  private pairingChanged() {
    const paired = !!this.bridge.pairing;
    this.options.changed(paired && !this.wasPaired);
    this.wasPaired = paired;
    if (!paired) this.away?.reset();
  }

  get enabled() { return this.options.settings.get('remoteEnabled', false); }
  get running() { return !!this.abort; }
  /** On, and Telegram is answering: what the red or green indicator shows. */
  get connected() { return this.running && this.online === true; }
  private get env() { return this.options.env ?? process.env; }
  async token(): Promise<string | undefined> { return this.env[TELEGRAM_TOKEN_ENV]?.trim() || (await this.options.secrets.get(TELEGRAM_TOKEN_KEY))?.trim() || undefined; }
  async tokenSource(): Promise<RemoteSheet['token']> {
    if (this.env[TELEGRAM_TOKEN_ENV]?.trim()) return 'environment';
    return (await this.options.secrets.get(TELEGRAM_TOKEN_KEY)) ? 'saved' : 'none';
  }

  attach(workspace: RemoteWorkspace | undefined, folder: string | undefined) {
    if (this.folder !== folder || this.workspace !== workspace) this.away?.reset();
    this.workspace = workspace; this.folder = folder;
    this.bridge.attach(workspace, folder);
  }
  turn(event: TurnEvent) {
    this.away.observe(event); if (this.running) void this.bridge.turn(event); }

  /** Starts, restarts or stops polling to match the setting and the token. Serialized, so quick toggles cannot overlap. */
  refresh(): Promise<void> {
    this.refreshing = this.refreshing.then(() => this.apply(), () => this.apply());
    return this.refreshing;
  }
  private async apply() {
    const generation = this.generation;
    const token = this.enabled ? await this.token() : undefined;
    if (generation !== this.generation) return;
    if (this.abort && token === this.runningToken) return;
    this.stop();
    if (!token) { this.options.changed(false); return; }
    const ownershipGeneration = this.generation;
    if (this.options.ownership && !await this.options.ownership.acquire(token)) {
      this.problem = 'Telegram is connected to another Jarvis session. Click Connect Telegram to move it here.';
      this.options.changed(false); return;
    }
    if (ownershipGeneration !== this.generation || !this.enabled) { this.options.ownership?.release(); return; }
    const startup = this.generation;
    // Update IDs belong to a bot. Reusing another bot's offset can discard all its messages.
    const botKey = createHash('sha256').update(token).digest('hex');
    if (this.options.state.data.global.remoteOffsetBot !== botKey) {
      delete this.options.state.data.global.remoteOffset;
      this.options.state.data.global.remoteOffsetBot = botKey;
      await this.options.state.save();
    }
    if (startup !== this.generation || !this.enabled) return;
    const offset = {
      get: () => this.options.state.data.global.remoteOffset as number | undefined,
      set: (value: number) => { this.options.state.data.global.remoteOffset = value; void this.options.state.save(); },
    };
    const abort = new AbortController();
    const health = (online: boolean) => {
      if (this.abort !== abort || this.online === online) return;
      this.online = online;
      this.options.changed(false);
    };
    const adapter = this.options.adapter?.(token, offset, health) ?? new TelegramAdapter({ token, offset, health,
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}), log: text => console.warn(`Jarvis remote ${new Date().toISOString()}: ${text}`) });
    this.adapter = adapter; this.abort = abort; this.runningToken = token; this.problem = undefined; this.bot = undefined; this.online = undefined;
    this.options.changed(false);
    // getMe answering also proves the connection, before the first long poll returns.
    void adapter.call?.<{ username?: string }>('getMe', {}, abort.signal).then(me => {
      if (this.abort !== abort) return;
      this.bot = me.username ? `@${me.username}` : undefined;
      // A late getMe response must not overwrite a polling failure or conflict.
      if (this.online === undefined) health(true); else this.options.changed(false);
    }, () => {});
    this.routines.start();
    adapter.start(event => abort.signal.aborted ? undefined : this.inbound(event), abort.signal).catch(error => {
      if (this.abort !== abort) return;
      this.problem = fatal(error) ? 'Telegram rejected the bot token. Paste a valid one below.' : `The phone remote stopped: ${error instanceof Error ? error.message : String(error)}`;
      this.stop(false);
      this.options.changed(false);
    });
  }
  stop(clearProblem = true) {
    this.away?.stop();
    this.options.ownership?.release(this.runningToken);
    this.routines.stop();
    for (const bridge of this.routineBridges) bridge.attach(undefined, undefined);
    this.inputBridge = undefined;
    this.generation++;
    this.abort?.abort();
    this.abort = undefined; this.adapter = undefined; this.runningToken = undefined; this.online = undefined;
    this.bridge.attach(this.workspace, this.folder);
    if (clearProblem) this.problem = undefined;
  }

  async saveToken(token: string) {
    if (token) await this.options.secrets.store(TELEGRAM_TOKEN_KEY, token); else await this.options.secrets.delete(TELEGRAM_TOKEN_KEY);
    await this.refresh();
  }
  /** Pairing needs the bot to listen, so asking for a code also turns the remote on. */
  async pair() {
    if (!await this.token()) throw new Error('Save a Telegram bot token before pairing your phone.');
    if (!this.enabled) await this.options.settings.update('remoteEnabled', true);
    await this.refresh();
    this.bridge.startPairing();
  }
  async unpair() {
    await this.routines.pauseAll();
    this.stop();
    this.bridge.unpair();
    await this.options.settings.update('remoteEnabled', false);
    this.options.changed(false);
  }

  async sheet(): Promise<RemoteSheet> {
    const token = await this.tokenSource();
    const pairing = this.bridge.pairing;
    const code = this.bridge.pairingCode;
    const status = this.problem ?? (token === 'none' ? '' : !this.enabled ? 'Turn on "Phone remote (Telegram)" above to connect.'
      : !this.running || this.online === undefined ? 'Connecting…'
      : this.online ? `Connected${this.bot ? ` as ${this.bot}` : ''}.` : 'Cannot reach Telegram; retrying.');
    const repositories = this.repositories.list();
    return { token, on: this.enabled, connected: this.connected, status, ...(this.options.ownership && this.folder ? { sessionId: stateStore(this.options.state).remotePane(this.folder) } : {}), ...(pairing ? { paired: pairing.name ?? 'your Telegram account' } : {}), ...(code ? { code: code.value, codeExpiresAt: code.expiresAt, ...(this.bot && /^@[a-zA-Z0-9_]{5,32}$/.test(this.bot) ? { pairUrl: `https://t.me/${this.bot.slice(1)}?start=${code.value}` } : {}) } : {}),
      ...(this.options.openRepository ? { repositories, canAllowFolder: !!this.folder, currentRepository: repositories.find(repo => repo.path === this.folder)?.name ?? '' } : {}) };
  }

  /** Explicit local action: connect the selected existing chat, including its conversation context. */
  selectSession(paneId: string) {
    if (!this.folder || !this.workspace?.chats().some(chat => chat.id === paneId)) throw new Error('Open a repository and select an existing chat first.');
    stateStore(this.options.state).setRemotePane(this.folder, paneId);
    this.options.changed(false);
  }

  async allowCurrentFolder() {
    if (!this.folder) throw new Error('Open the repository folder on the desktop first.');
    await this.repositories.allow(this.folder); this.options.changed(false);
  }
  async revokeRepository(name: string) {
    for (const task of this.routines.list().filter(task => task.repository === name)) await this.routines.change(task.name, 'stop');
    await this.repositories.remove(name); this.options.changed(false);
  }
  private async inbound(event: import('./types.js').Inbound) {
    const paired = this.bridge.pairing;
    if (paired && event.from?.userId === paired.userId && event.from.chatId === paired.chatId) {
      if (event.kind === 'choice') {
        const bridge = [...this.routineBridges].find(item => item.accepts(event));
        this.inputBridge = bridge;
        if (bridge) return bridge.inbound(event);
      }
      if (event.kind === 'text' && this.inputBridge?.accepts(event)) return this.inputBridge.inbound(event);
    }
    return this.bridge.inbound(event);
  }
  private async report(text: string, owner: Routine['owner']) {
    const pairing = this.bridge.pairing; const adapter = this.adapter;
    if (!pairing || !adapter) throw new Error('Telegram is not connected.');
    if (pairing.userId !== owner.userId || pairing.chatId !== owner.chatId) throw new Error('Pairing changed; the report remains saved for its owner.');
    const to: Sender = { channel: 'telegram', userId: pairing.userId, chatId: pairing.chatId };
    const parts = chunks(text);
    if (parts) await adapter.send(to, { kind: 'text', text, format: 'markdown' });
    else await adapter.send(to, { kind: 'file', name: 'routine-report.md', bytes: Buffer.from(text), caption: text.slice(0, 200) });
  }
  private async runRoutine(task: Routine, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const repo = this.repositories.resolve(task.repository);
    if (repo.path !== task.repositoryPath) throw new Error('The repository approval changed. Recreate the routine for the approved folder.');
    if (!this.options.routineSession) throw new Error('Routine execution is unavailable in this Jarvis build.');
    const mode = task.mode === 'auto' && this.options.settings.get<string>('remoteModeCeiling', 'ask') !== 'auto' ? 'ask' : task.mode;
    const session = this.options.routineSession({ ...task, mode }, repo.path);
    const store = stateStore(this.options.state);
    const bridge = new RemoteBridge({
      adapter: { channel: 'telegram', capabilities: TELEGRAM_CAPABILITIES, start: async () => {}, send: (to, message) => {
        if (!this.adapter) return Promise.reject(new Error('Telegram is off.'));
        return this.adapter.send(to, 'text' in message ? { ...message, text: `Routine ${task.name}\n${message.text}` } : message);
      } },
      store: { ...store, remotePane: () => session.workspace.chats()[0]?.id, setRemotePane: () => {} },
      ceiling: () => this.options.settings.get<string>('remoteModeCeiling', 'ask') === 'auto' ? 'auto' : 'ask', audit: event => this.audit(event),
      reportResults: false,
      reminderMinutes: () => this.options.settings.get('remoteAskReminderMinutes', 0),
    });
    bridge.attach(session.workspace, repo.path); this.routineBridges.add(bridge);
    const watcher = session.observe(event => { this.away.observe(event, task); void bridge.turn(event); });
    try { return await session.run(signal); }
    finally { this.away.endRoutine(task.id); watcher.dispose(); await bridge.flush(); bridge.attach(undefined, undefined); this.routineBridges.delete(bridge); if (this.inputBridge === bridge) this.inputBridge = undefined; session.dispose(); }
  }
  private async command(name: string, args: string): Promise<string | undefined> {
    if (name === 'away') {
      const action = args.trim().toLowerCase();
      if (action === 'on' || action === 'on-reviewed') { await this.awayAction('start', action === 'on-reviewed'); return 'Away mode is on. /away shows the dashboard summary; /away off ends it.'; }
      if (action === 'off') { await this.awayAction('stop'); return 'Away mode is off. Existing work and routine schedules are unchanged.'; }
      if (action && action !== 'summary' && action !== 'status') return 'Use /away, /away on, /away on-reviewed, /away off or /away summary.';
      return awaySummary(await this.away.refresh(true));
    }
    if (name === 'folders') return this.repositories.list().map(repo => `${repo.name}${repo.path === this.folder ? ' (open)' : ''}`).join('\n') || 'No repositories approved. On the desktop, open a repository and choose Allow current folder in Telegram Settings.';
    if (name === 'open') {
      if (!this.options.openRepository) return 'Repository switching is unavailable.';
      const repo = this.repositories.resolve(args); await this.options.openRepository(repo.path); return `Opened ${repo.name}.`;
    }
    if (name !== 'routine' && name !== 'routines') return undefined;
    const [action = 'list', target = '', value = ''] = args.trim().split(/\s+/).filter(Boolean);
    if (action === 'list') return this.routines.list().map(task => `${task.name}: ${task.status === 'running' ? 'running' : task.enabled ? 'on' : 'paused'}, every ${duration(task.intervalMs)}, ${task.repository}, ${task.agent}/${task.mode}${task.lastAt ? `, last ${new Date(task.lastAt).toLocaleString()}` : ''}`).join('\n') || 'No routines. Use /routine help to create one.';
    if (action === 'help') return 'Create: /routine create <name> <interval> <repository> -- <task>\nExample: /routine create hourly-check 1h saycraft -- Check git status and recent commits, make no changes, and summarize updates.\nIntervals: 1m to 30d. Repository names come from /folders.\n/routine list | show <name> | pause <name> | resume <name> | run <name> | stop <name> | remove <name>\n/routine agent <name> claude|codex|gemini\n/routine mode <name> ask|auto|plan\n/routine every <name> 1h\n/routine task <name> -- <new task>\nRuns only while Jarvis is on, awake and Telegram is connected. Missed runs do not pile up.';
    if (action === 'create') {
      const match = /^create\s+(\S+)\s+(\S+)\s+(\S+)\s+--\s+([\s\S]+)$/.exec(args);
      if (!match) return 'Use /routine create <name> <interval> <repository> -- <task>. See /routine help.';
      if (!interval(match[2]!)) return 'Use an interval such as 30m, 1h or 1d (1m to 30d).';
      const task = await this.createRoutine({ name: match[1]!, every: match[2]!, repository: match[3]!, prompt: match[4]!, ...this.routineDefaults() });
      return `Created ${task.name}: first run shortly, then every ${duration(task.intervalMs)} while Jarvis is running and awake. Agent ${task.agent}, mode ${task.mode}.`;
    }
    if (action === 'show') { const task = this.routines.find(target); return `${task.name}: every ${duration(task.intervalMs)} in ${task.repository}\n${task.agent}/${task.mode}; ${task.enabled ? 'on' : 'paused'}; ${task.status ?? 'not run yet'}\nNext: ${new Date(task.nextAt).toLocaleString()}\nTask: ${task.prompt}`; }
    if (action === 'every') {
      const ms = interval(value); if (!ms) return 'Use /routine every <name> 30m, 1h or 1d (1m to 30d).';
      await this.routines.configure(target, { intervalMs: ms }); return `${target}: every ${duration(ms)}.`;
    }
    if (action === 'task') {
      const match = /^task\s+(\S+)\s+--\s+([\s\S]+)$/.exec(args);
      if (!match) return 'Use /routine task <name> -- <new task>.';
      await this.routines.configure(match[1]!, { prompt: match[2]! }); return `${match[1]}: task updated.`;
    }
    if (['pause', 'resume', 'run', 'stop', 'remove'].includes(action)) {
      await this.routines.change(target, action as 'pause' | 'resume' | 'run' | 'stop' | 'remove'); return `${target}: ${action === 'run' ? 'queued to run once' : action === 'remove' ? 'removed' : action === 'resume' ? 'resumed' : action === 'pause' ? 'future runs paused' : 'stopped and paused'}.`;
    }
    if (action === 'agent') {
      if (!AGENT_IDS.includes(value as AgentId)) return 'Choose claude, codex or gemini.';
      await this.routines.configure(target, { agent: value as AgentId }); return `${target}: agent ${value}.`;
    }
    if (action === 'mode') {
      if (!['ask', 'auto', 'plan'].includes(value)) return 'Choose ask, auto or plan. Full access is unavailable.';
      if (value === 'auto' && this.options.settings.get<string>('remoteModeCeiling', 'ask') !== 'auto') return 'Auto exceeds the desktop phone permission ceiling.';
      await this.routines.configure(target, { mode: value as RoutineMode }); return `${target}: mode ${value}.`;
    }
    return 'Unknown routine action. Use /routine help.';
  }

  private get autoAllowed() { return this.options.settings.get<string>('remoteModeCeiling', 'ask') === 'auto'; }
  /** New routines inherit the agent and mode of the chat connected to Telegram, within the phone permission ceiling. */
  private routineDefaults(): { agent: AgentId; mode: RoutineMode } {
    const chat = this.workspace?.chats().find(item => item.id === stateStore(this.options.state).remotePane(this.folder ?? ''));
    return { agent: chat?.agent ?? 'codex', mode: chat?.mode === 'plan' ? 'plan' : chat?.mode === 'auto' && this.autoAllowed ? 'auto' : 'ask' };
  }
  /** One creation path for /routine create and the Routines dialog: approved repositories only, auto only within the ceiling. */
  private createRoutine(input: { name: string; every: string; repository: string; prompt: string; agent: AgentId; mode: RoutineMode }) {
    const ms = interval(input.every); if (!ms) throw new Error('Use an interval such as 30m, 1h or 1d (1m to 30d).');
    if (input.mode === 'auto' && !this.autoAllowed) throw new Error('Auto exceeds the phone permission ceiling. Raise "Phone requests may" in settings first.');
    const repo = this.repositories.resolve(input.repository);
    return this.routines.create({ name: input.name, intervalMs: ms, repository: repo.name, repositoryPath: repo.path, prompt: input.prompt, agent: input.agent, mode: input.mode });
  }
  routinesSnapshot(): RoutinesSnapshot {
    const repositories = this.repositories.list();
    const current = repositories.find(repo => repo.path === this.folder)?.name;
    return { paired: !!this.bridge.pairing, connected: this.connected, repositories: repositories.map(repo => repo.name), ...(current ? { currentRepository: current } : {}),
      defaults: this.routineDefaults(), autoAllowed: this.autoAllowed,
      routines: this.routines.list().map(task => ({ name: task.name, repository: task.repository, prompt: task.prompt, every: duration(task.intervalMs), agent: task.agent, mode: task.mode,
        enabled: task.enabled, status: task.status ?? 'not run', nextAt: task.nextAt, ...(task.lastAt !== undefined ? { lastAt: task.lastAt } : {}), reportPending: !!task.pendingReport })) };
  }
  /** Local Routines dialog actions. They use the same store, owner and limits as the /routine Telegram commands. */
  async routineAction(request: Omit<RoutineRequest, 'type'>): Promise<RoutinesSnapshot> {
    const { action, name } = request;
    if (action !== 'status') {
      if (!name) throw new Error('Choose a routine first.');
      if (action === 'create') {
        if (!request.every || !request.repository || !request.prompt) throw new Error('Fill in the name, repository, interval and task.');
        const defaults = this.routineDefaults();
        await this.createRoutine({ name, every: request.every, repository: request.repository, prompt: request.prompt, agent: request.agent ?? defaults.agent, mode: request.mode ?? defaults.mode });
      } else if (action === 'edit') {
        const intervalMs = request.every === undefined ? undefined : interval(request.every);
        if (request.every !== undefined && !intervalMs) throw new Error('Use an interval such as 30m, 1h or 1d (1m to 30d).');
        if (request.mode === 'auto' && !this.autoAllowed) throw new Error('Auto exceeds the phone permission ceiling. Raise "Phone requests may" in settings first.');
        await this.routines.configure(name, { ...(intervalMs ? { intervalMs } : {}), ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
          ...(request.agent ? { agent: request.agent } : {}), ...(request.mode ? { mode: request.mode } : {}) });
      } else await this.routines.change(name, action);
    }
    return this.routinesSnapshot();
  }

  async awayAction(action: 'status' | 'start' | 'stop' | 'summary', reviewed = false) {
    if (action === 'stop') this.away.stop();
    if (action === 'start') {
      await this.away.start(reviewed);
      for (const event of this.workspace?.pendingLocal?.() ?? []) await this.bridge.turn(event);
      await this.away.publish();
    }
    const snapshot = await this.away.refresh(action !== 'start');
    if (action === 'summary') {
      const pairing = this.bridge.pairing;
      if (!pairing || !this.connected) throw new Error('Connect and pair Telegram before sending a summary.');
      await this.report(awaySummary(snapshot), pairing);
    }
    return snapshot;
  }

  /** One line per event, metadata only, in the app's user data folder. */
  private audit(event: AuditEvent) {
    void appendFile(join(this.options.userData, 'remote.log'), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, { mode: 0o600 }).catch(() => {});
  }
}
