import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { ActionFailure } from '@jarvis/audio/errors';
import { AGENT_IDS, AGENT_NAMES, currentAgentState, UsageLimitReached, clip, type Agent, type AgentEvent, type AgentId, type Answer, type Ask, type HistoryMessage, type ImageInput, type Mode } from '../../vscode/src/agents/types.js';
import { handoffBrief, tokenCount } from '../../vscode/src/handoff-brief.js';
import { brief, worthRefining, type Refiner } from '../../vscode/src/refine.js';
import { APP_VERSION } from '../../vscode/src/version.js';
import { autopilotNotices, describeAnswer, describeAutopilots, type AutopilotAnswerReading, type AutopilotNotice, type AutopilotStatusReading } from '../../desktop/src/remote/autopilot-status.js';
import { describeSavedAutopilots, type SavedAutopilot } from '../../desktop/src/remote/saved-autopilots.js';

/**
 * Jarvis as an Agent Client Protocol (ACP) agent over stdio, so ACP clients such as Yonder or Zed can start it like
 * claude-acp or codex-acp. It reuses Jarvis's provider adapters and prompt enhancement; the user's provider CLIs keep
 * their own logins. Full access and "Always allow" are not offered, because an ACP client may be a phone. Autopilot stays
 * in the Jarvis hosts: `/autopilot` reads its status from the host that runs it, and `/autopilot decide` answers a waiting
 * decision through that host's own decide path, as a Telegram button does. `/autopilot notify here` makes one thread
 * receive Autopilot notices: each waiting decision is posted there, and one with one or two choices also asks with the
 * client's approval buttons, which Yonder pushes to the phone. Telegram keeps asking as before; the first valid answer wins.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export const ACP_MODES: { id: Mode; name: string; description: string }[] = [
  { id: 'ask', name: 'Ask first', description: 'Approve each change and command.' },
  { id: 'auto', name: 'Auto', description: 'Edits in the workspace run without asking; other actions still ask.' },
  { id: 'plan', name: 'Plan', description: 'Read and propose only.' },
];
const COMMANDS = [
  { name: 'agent', description: 'Switch the provider for this thread: claude, codex or antigravity.', input: { hint: 'claude | codex | antigravity' } },
  { name: 'enhance', description: 'Turn prompt enhancement on or off for this thread.', input: { hint: 'on | off' } },
  { name: 'jarvis', description: 'Show the provider, mode and enhancement this thread uses.' },
  { name: 'autopilot', description: 'Show running Autopilots and the decisions they wait for; answer one with decide <id> <option>; notify here sends their questions to this thread.', input: { hint: 'name | decide <id> <option> | notify here|off' } },
];
/** Telegram's /autopilot actions that change an Autopilot; the bridge shows status and answers decisions only. */
const AUTOPILOT_ACTIONS = new Set(['start', 'pause', 'resume', 'stop', 'remove', 'worktree', 'new', 'draft']);
const REFINE_TIMEOUT = 30_000;
const RECENT = 6;
const MAX_SAVED = 500;
const MAX_OUTPUT = 20_000;

/** `handoff`: the brief a newly selected provider receives with its first turn, kept until that turn succeeds. */
export interface SavedSession { id: string; cwd: string; agent: AgentId; mode: Mode; enhance: boolean; conversation?: string; handoff?: string; title?: string; updatedAt: number }
export interface AcpOptions {
  input: Readable; output: Writable;
  /** Provider adapters for one thread. Adapters retain live conversation state and cannot be shared across threads. */
  agents(cwd: string): Record<AgentId, Agent>;
  refiner?(agents: Record<AgentId, Agent>): Refiner | undefined;
  /** Where thread settings and provider conversation ids are kept, so threads reopen after a restart. */
  store?: string;
  defaultAgent?: AgentId;
  enhance?: boolean;
  /** Read-only Autopilot status from the Jarvis host that runs Autopilots on this machine. */
  autopilots?(): Promise<AutopilotStatusReading>;
  /** Answers a waiting Autopilot decision through that host's decide path, as a Telegram button does. */
  decide?(id: string, option: string): Promise<AutopilotAnswerReading>;
  /** Autopilots as the hosts last saved them, shown when no live host answers; read-only. */
  savedAutopilots?(): SavedAutopilot[];
  /**
   * The file naming the thread that receives Autopilot notices. It is kept apart from `store`, which every bridge process
   * (the hub's and an editor's own) rewrites from memory, so turning notices on in one is not undone by another.
   */
  notices?: string;
  /** How often the process that has the notice thread open checks the host for waiting decisions; unset or 0 checks only after a turn there. */
  noticeIntervalMs?: number;
  log?(text: string): void;
  now?(): number;
}
interface Live { saved: SavedSession; running?: AbortController | undefined; recent: HistoryMessage[]; messageId?: string }
/** The notice thread, and the decisions already posted there as text (`what` names one when it is no longer waiting). */
interface NoticeSettings { session: string; told: { id: string; what: string }[] }
/** The notice the client's approval buttons are answering: one at a time. `request` is its JSON-RPC id, for cancelling. */
interface Asking { id: string; what: string; session: string; request: number; abort: AbortController }
const GONE = (what: string) => `${what} is no longer waiting: it was answered in Telegram or the Autopilot pane, or its wait ran out.`;
class RpcError extends Error { constructor(readonly code: number, message: string) { super(message); } }

const text = (value: string) => ({ type: 'content', content: { type: 'text', text: value } });
const toolStatus = { running: 'in_progress', done: 'completed', error: 'failed' } as const;
const workerStatus = { running: 'in_progress', done: 'completed', error: 'failed', stopped: 'failed', unknown: 'completed' } as const;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** ACP prompt blocks to Jarvis input: text and embedded files become text, supported images stay images. */
export function promptInput(blocks: Json[]): { text: string; images: ImageInput[] } {
  const parts: string[] = []; const images: ImageInput[] = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block?.type === 'image' && imageTypes.has(block.mimeType) && typeof block.data === 'string') images.push({ mimeType: block.mimeType, base64: block.data });
    else if (block?.type === 'resource' && typeof block.resource?.text === 'string') parts.push(`File ${block.resource.uri ?? ''}:\n${block.resource.text}`);
    else if (block?.type === 'resource_link' && typeof block.uri === 'string') parts.push(`See ${block.uri}`);
  }
  return { text: parts.join('\n\n').trim(), images };
}

export class JarvisAcp {
  private readonly sessions = new Map<string, Live>();
  private readonly providers = new Map<string, { agents: Record<AgentId, Agent>; refiner: Refiner | undefined }>();
  private readonly pending = new Map<number, (message: Json) => void>();
  private saved: SavedSession[] = [];
  private next = 0;
  private closed = false;
  /** Yonder requests v2 and tracks turns through state updates, including when the agent negotiates ACP v1. */
  private reportState = false;
  private asking: Asking | undefined;
  /** Decisions asked with buttons or answered from a thread in this process, so a failed answer is not asked again at every check. */
  private readonly asked = new Set<string>();
  private checking = false;
  private readonly timer: NodeJS.Timeout | undefined;
  /** Resolves when the client closes stdin. */
  readonly done: Promise<void>;

  constructor(private readonly options: AcpOptions) {
    this.saved = this.load();
    const lines = createInterface({ input: options.input });
    lines.on('line', line => { void this.receive(line); });
    this.done = new Promise(resolve => lines.once('close', () => { this.dispose(); resolve(); }));
    if (options.notices && options.autopilots && options.noticeIntervalMs) { this.timer = setInterval(() => void this.checkNotices(), options.noticeIntervalMs); this.timer.unref(); }
  }

  private load(): SavedSession[] {
    if (!this.options.store) return [];
    try {
      const data = JSON.parse(readFileSync(this.options.store, 'utf8'));
      return Array.isArray(data?.sessions) ? data.sessions.map(currentAgentState).filter((item: Json) => typeof item?.id === 'string' && typeof item.cwd === 'string' && AGENT_IDS.includes(item.agent)) : [];
    } catch { return []; }
  }
  private persist() {
    if (!this.options.store) return;
    this.saved.sort((a, b) => b.updatedAt - a.updatedAt); this.saved.length = Math.min(this.saved.length, MAX_SAVED);
    try {
      mkdirSync(dirname(this.options.store), { recursive: true, mode: 0o700 });
      const temporary = `${this.options.store}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: 1, sessions: this.saved }, null, 1), { mode: 0o600 });
      renameSync(temporary, this.options.store);
    } catch (error) { this.options.log?.(`Could not save Jarvis threads: ${String(error)}`); }
  }

  private write(message: Json) { if (!this.closed) this.options.output.write(`${JSON.stringify(message)}\n`); }
  private update(sessionId: string, update: Json) {
    if (this.reportState && /^(agent_message_chunk|agent_thought_chunk)$/.test(update.sessionUpdate)) update = { ...update, messageId: this.sessions.get(sessionId)?.messageId ?? sessionId };
    this.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
  }
  private state(sessionId: string, state: 'running' | 'requires_action' | 'idle') { if (this.reportState) this.update(sessionId, { sessionUpdate: 'state_update', state }); }
  private call(method: string, params: Json, signal: AbortSignal, sent?: (id: number) => void): Promise<Json> {
    const id = ++this.next; sent?.(id);
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(new Error('aborted')); return; }
      const abort = () => { this.pending.delete(id); reject(new Error('aborted')); };
      signal.addEventListener('abort', abort, { once: true });
      this.pending.set(id, message => { signal.removeEventListener('abort', abort); if (message.error) reject(new Error(message.error.message ?? 'Client refused the request.')); else resolve(message.result); });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private async receive(line: string) {
    let message: Json;
    try { message = JSON.parse(line); } catch { this.write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    if (!message || typeof message !== 'object') return;
    if (message.method === undefined) {
      if (typeof message.id === 'number') { const resolve = this.pending.get(message.id); this.pending.delete(message.id); resolve?.(message); }
      return;
    }
    if (message.id === undefined) {
      if (message.method === 'session/cancel') this.sessions.get(message.params?.sessionId)?.running?.abort();
      return;
    }
    try { this.write({ jsonrpc: '2.0', id: message.id, result: await this.handle(message.method, message.params ?? {}) ?? null }); }
    catch (error) {
      const code = error instanceof RpcError ? error.code : -32603;
      const detail = error instanceof Error ? error.message : String(error);
      this.write({ jsonrpc: '2.0', id: message.id, error: { code, message: detail } });
    }
  }

  private handle(method: string, params: Json): Promise<Json> | Json {
    switch (method) {
      case 'initialize': this.reportState = params.protocolVersion >= 2; return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true }, sessionCapabilities: { list: {}, resume: {} } },
        authMethods: [], agentInfo: { name: 'jarvis', title: 'Jarvis', version: APP_VERSION },
      };
      case 'authenticate': return {};
      case 'session/new': return this.create(params);
      case 'session/load': return this.open(params, true);
      case 'session/resume': return this.open(params, false);
      case 'session/list': return this.list(params);
      case 'session/set_mode': return this.setMode(params);
      case 'session/prompt': return this.prompt(params);
      default: throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  private providersFor(saved: SavedSession) {
    let providers = this.providers.get(saved.id);
    if (!providers) { const agents = this.options.agents(saved.cwd); providers = { agents, refiner: this.options.refiner?.(agents) }; this.providers.set(saved.id, providers); }
    return providers;
  }
  private modes(saved: SavedSession) { return { currentModeId: saved.mode, availableModes: ACP_MODES }; }
  private announce(sessionId: string) {
    setImmediate(() => {
      this.update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: COMMANDS });
      const title = this.sessions.get(sessionId)?.saved.title;
      if (this.reportState && title) this.update(sessionId, { sessionUpdate: 'session_info_update', title });
    });
  }
  private live(sessionId: unknown): Live {
    const live = typeof sessionId === 'string' ? this.sessions.get(sessionId) : undefined;
    if (!live) throw new RpcError(-32602, 'Unknown Jarvis thread. Open it again or start a new one.');
    return live;
  }

  private create(params: Json) {
    const cwd = params.cwd;
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new RpcError(-32602, 'session/new needs an absolute cwd.');
    const saved: SavedSession = { id: randomUUID(), cwd, agent: this.options.defaultAgent ?? 'claude', mode: 'ask', enhance: this.options.enhance ?? true, updatedAt: Date.now() };
    this.saved.push(saved); this.persist();
    this.sessions.set(saved.id, { saved, recent: [] });
    this.announce(saved.id);
    return { sessionId: saved.id, modes: this.modes(saved) };
  }

  private async open(params: Json, replay: boolean) {
    const saved = this.saved.find(item => item.id === params.sessionId);
    if (!saved) throw new RpcError(-32602, 'Jarvis has no thread with that id on this machine.');
    if (typeof params.cwd === 'string' && isAbsolute(params.cwd)) saved.cwd = params.cwd;
    const live: Live = this.sessions.get(saved.id) ?? { saved, recent: [] };
    this.sessions.set(saved.id, live);
    if (replay && saved.conversation) {
      try {
        const history = await this.providersFor(saved).agents[saved.agent].history(saved.cwd, saved.conversation);
        for (const message of history) {
          live.messageId = randomUUID();
          this.update(saved.id, { sessionUpdate: message.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text: message.text } });
        }
        live.recent = history.slice(-RECENT);
      } catch (error) { this.options.log?.(`Could not read ${AGENT_NAMES[saved.agent]} history: ${String(error)}`); }
    }
    this.announce(saved.id);
    return { modes: this.modes(saved) };
  }

  private list(params: Json) {
    const cwd = typeof params.cwd === 'string' ? params.cwd : undefined;
    return { sessions: this.saved.filter(item => !cwd || item.cwd === cwd).map(item => ({ sessionId: item.id, cwd: item.cwd, title: item.title ?? 'Jarvis thread', updatedAt: new Date(item.updatedAt).toISOString() })) };
  }

  private setMode(params: Json) {
    const live = this.live(params.sessionId);
    if (!ACP_MODES.some(mode => mode.id === params.modeId)) throw new RpcError(-32602, 'Jarvis offers Ask first, Auto and Plan over ACP.');
    live.saved.mode = params.modeId; live.saved.updatedAt = Date.now(); this.persist();
    return {};
  }

  private say(sessionId: string, message: string) { this.update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } }); }

  /**
   * What the previous provider's conversation said, for the next provider's brief: its saved history when it can be
   * read, otherwise the recent turns this process saw.
   */
  private async said(live: Live): Promise<HistoryMessage[]> {
    const { saved } = live;
    if (saved.conversation) {
      try {
        const history = await this.providersFor(saved).agents[saved.agent].history(saved.cwd, saved.conversation);
        if (history.length) return history;
      } catch (error) { this.options.log?.(`Could not read ${AGENT_NAMES[saved.agent]} history for the handoff: ${String(error)}`); }
    }
    return live.recent;
  }

  /** Jarvis's own commands. Returns true when the prompt was one of them. */
  private async command(live: Live, prompt: string): Promise<boolean> {
    const match = /^\/(agent|enhance|jarvis|autopilot)\b\s*(.*)$/i.exec(prompt.trim());
    if (!match) return false;
    const [, name, rawArgument] = match; const argument = (rawArgument ?? '').trim().toLowerCase(); const saved = live.saved;
    if (name!.toLowerCase() === 'autopilot') { this.say(saved.id, await this.autopilot(argument, live)); return true; }
    if (name!.toLowerCase() === 'agent') {
      if (!AGENT_IDS.includes(argument as AgentId)) { this.say(saved.id, `Use /agent claude, /agent codex or /agent antigravity. This thread uses ${AGENT_NAMES[saved.agent]}.`); return true; }
      if (argument !== saved.agent) {
        const from = AGENT_NAMES[saved.agent];
        const said = await this.said(live);
        // Switching again before the new provider has answered keeps the earlier brief: that provider saw nothing new.
        if (said.length) saved.handoff = handoffBrief({ from, said }).text;
        saved.agent = argument as AgentId; delete saved.conversation; live.recent = [];
        this.say(saved.id, saved.handoff
          ? `Switched to ${AGENT_NAMES[saved.agent]}. It starts a new conversation and receives a handoff brief of the messages above with your next request (≈${tokenCount(Math.ceil(saved.handoff.length / 4))} tokens).`
          : `Switched to ${AGENT_NAMES[saved.agent]}. It starts a new conversation; there were no earlier messages to hand over.`);
      } else this.say(saved.id, `This thread already uses ${AGENT_NAMES[saved.agent]}.`);
    } else if (name!.toLowerCase() === 'enhance') {
      if (argument !== 'on' && argument !== 'off') { this.say(saved.id, `Use /enhance on or /enhance off. Enhancement is ${saved.enhance ? 'on' : 'off'}.`); return true; }
      saved.enhance = argument === 'on';
      this.say(saved.id, `Prompt enhancement is ${saved.enhance ? 'on' : 'off'} for this thread.`);
    } else {
      const mode = ACP_MODES.find(item => item.id === saved.mode)?.name ?? saved.mode;
      this.say(saved.id, `Jarvis ${APP_VERSION}: ${AGENT_NAMES[saved.agent]}, mode ${mode}, enhancement ${saved.enhance ? 'on' : 'off'}${saved.conversation ? `, conversation ${saved.conversation}` : ', no conversation yet'}.`);
    }
    saved.updatedAt = Date.now(); this.persist();
    return true;
  }

  /**
   * `/autopilot [name]` reads status; `/autopilot decide <id> <option>` answers one waiting decision, which the host checks
   * exactly as a Telegram button. Neither changes this thread, and no other Autopilot action is taken from here.
   * `/autopilot notify here|off` chooses the thread that receives Autopilot notices.
   */
  private async autopilot(argument: string, thread: Live): Promise<string> {
    const [first, second] = argument.split(/\s+/);
    if (first === 'notify') return this.noticeCommand(thread, argument.split(/\s+/).slice(1).join(' '));
    if (first === 'decide') {
      const match = /^decide\s+(\S+)\s+(\S+)$/.exec(argument);
      if (!match) return 'Use /autopilot decide <id> <option>, for example /autopilot decide 1a2b3c4d done. /autopilot <name> lists each waiting decision with its id and options.';
      const id = match[1]!; const option = match[2]!;
      if (!this.options.decide) return 'This bridge cannot answer Autopilot decisions.';
      let reading: AutopilotAnswerReading;
      try { reading = await this.options.decide(id, option); }
      catch (error) { reading = { kind: 'problem', text: error instanceof Error ? error.message : String(error) }; }
      // Answered here: the notice thread does not report it as answered elsewhere.
      if (reading.kind === 'answered') this.asked.add(id);
      return describeAnswer(reading, id, option);
    }
    if (first && AUTOPILOT_ACTIONS.has(first)) return `The bridge shows Autopilot status and answers decisions only. Use Telegram (/autopilot ${first}${second ? ` ${second}` : ''}) or the Autopilot pane to ${first === 'new' || first === 'draft' ? 'define one' : `${first} it`}.`;
    const name = first === 'list' ? undefined : first === 'show' ? second : first;
    if (!this.options.autopilots) return 'This bridge cannot read Autopilot status.';
    let reading: AutopilotStatusReading;
    try { reading = await this.options.autopilots(); }
    catch (error) { reading = { kind: 'problem', text: error instanceof Error ? error.message : String(error) }; }
    const live = describeAutopilots(reading, name || undefined, (this.options.now ?? Date.now)());
    // Without a live host (none holds Telegram, or it is an older build), show what the hosts saved instead of depending on one window.
    if (reading.kind === 'status' || !this.options.savedAutopilots) return live;
    let saved: SavedAutopilot[];
    try { saved = this.options.savedAutopilots(); } catch { return live; }
    return `${live}\n\n${describeSavedAutopilots(saved, name || undefined)}`;
  }

  private async prompt(params: Json) {
    const live = this.live(params.sessionId);
    if (live.running) throw new RpcError(-32000, 'Jarvis is still working on the previous request in this thread.');
    const { saved } = live;
    const input = promptInput(params.prompt);
    if (!input.text && !input.images.length) throw new RpcError(-32602, 'The prompt is empty.');
    live.messageId = randomUUID();
    this.state(saved.id, 'running');
    // Held while /agent reads the previous provider's history, so a second prompt cannot start meanwhile.
    const abort = new AbortController(); live.running = abort;
    let handled: boolean;
    try { handled = await this.command(live, input.text); } catch (error) { live.running = undefined; this.state(saved.id, 'idle'); throw error; }
    if (handled) { live.running = undefined; this.afterTurn(saved.id); return { stopReason: 'end_turn' }; }
    const streamed = new Set<string>(); const tools = new Set<string>(); const replies: string[] = [];
    try {
      const { agents, refiner } = this.providersFor(saved);
      const agent = agents[saved.agent];
      await agent.check();
      let request = input.text;
      if (saved.enhance && refiner && refiner.mode !== 'off' && worthRefining(request)) request = await this.enhance(live, refiner, request, abort.signal);
      if (!saved.title) {
        saved.title = clip(input.text.split('\n')[0] ?? 'Jarvis thread', 80);
        if (this.reportState) this.update(saved.id, { sessionUpdate: 'session_info_update', title: saved.title });
      }
      const handoff = saved.handoff;
      const sent = handoff ? `${handoff}\n\n---\nThe user's new message:\n\n${request}` : request;
      await agent.run({ text: sent, mode: saved.mode, cwd: saved.cwd, ...(input.images.length ? { images: input.images } : {}), ...(saved.conversation ? { conversationId: saved.conversation } : {}) }, {
        emit: event => { if (!abort.signal.aborted) this.forward(live, event, streamed, tools, replies); },
        ask: (ask, signal) => this.ask(saved.id, ask, signal),
      }, abort.signal);
      if (abort.signal.aborted) return { stopReason: 'cancelled' };
      // Starting a provider session is not delivery: the brief is kept until a turn completes.
      if (handoff && saved.handoff === handoff) delete saved.handoff;
      return { stopReason: 'end_turn' };
    } catch (error) {
      if (abort.signal.aborted) return { stopReason: 'cancelled' };
      if (error instanceof UsageLimitReached) throw new RpcError(-32000, `${error.message}${error.resetsAt ? ` It resets at ${new Date(error.resetsAt).toISOString()}.` : ''}`);
      throw new RpcError(-32000, error instanceof ActionFailure ? error.message : `Jarvis could not finish: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      live.running = undefined;
      live.recent = [...live.recent, { role: 'user' as const, text: input.text }, ...(replies.length ? [{ role: 'assistant' as const, text: replies.join('\n\n') }] : [])].slice(-RECENT);
      saved.updatedAt = Date.now(); this.persist();
      this.afterTurn(saved.id);
    }
  }

  /** A turn ended: the thread waits again while a notice is asking there, and notices held back by the turn go out now. */
  private afterTurn(sessionId: string) {
    this.state(sessionId, this.asking?.session === sessionId ? 'requires_action' : 'idle');
    if (this.options.autopilots && this.readNotices()?.session === sessionId) setImmediate(() => void this.checkNotices());
  }

  private readNotices(): NoticeSettings | undefined {
    if (!this.options.notices) return undefined;
    try {
      const data = JSON.parse(readFileSync(this.options.notices, 'utf8'));
      if (typeof data?.session !== 'string') return undefined;
      return { session: data.session, told: Array.isArray(data.told) ? data.told.filter((item: Json) => typeof item?.id === 'string' && typeof item.what === 'string').map((item: Json) => ({ id: item.id, what: item.what })) : [] };
    } catch { return undefined; }
  }
  private writeNotices(settings: NoticeSettings | undefined) {
    const file = this.options.notices; if (!file) return;
    try {
      if (!settings) { rmSync(file, { force: true }); return; }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: 1, ...settings }, null, 1), { mode: 0o600 });
      renameSync(temporary, file);
    } catch (error) { this.options.log?.(`Could not save the Autopilot notice thread: ${String(error)}`); }
  }

  /** `/autopilot notify [here|off]`. */
  private noticeCommand(live: Live, argument: string): string {
    if (!this.options.notices || !this.options.autopilots) return 'This bridge cannot send Autopilot notices.';
    const here = live.saved.id; const settings = this.readNotices();
    if (argument === 'here') {
      if (settings?.session !== here) { this.cancelAsking(undefined); this.writeNotices({ session: here, told: [] }); }
      return ['Autopilot notices come to this thread. Each decision a running Autopilot waits for is posted here. One with one or two choices also asks with the approval buttons, which Yonder pushes to your phone: Approve once is the first choice, Reject the second.',
        'Telegram and the Autopilot pane still ask as before; the first valid answer wins, and a question answered elsewhere is marked here as no longer waiting.',
        'Notices arrive while this thread is open in a Yonder client (the editor, Dispatch, or a `yonder hub follow` keep-alive). /autopilot notify off stops them.'].join('\n');
    }
    if (argument === 'off') { if (settings) { this.cancelAsking(undefined); this.writeNotices(undefined); } return 'Autopilot notices are off. Telegram and the Autopilot pane still ask as before.'; }
    if (argument) return 'Use /autopilot notify here to receive Autopilot notices in this thread, /autopilot notify off to stop them, or /autopilot notify to see where they go.';
    if (!settings) return 'Autopilot notices are off. /autopilot notify here sends them to this thread.';
    return settings.session === here ? 'Autopilot notices come to this thread. /autopilot notify off stops them.'
      : `Autopilot notices go to another Jarvis thread (${settings.session.slice(0, 8)}). /autopilot notify here moves them to this one.`;
  }

  /** Posts a message in a thread between turns, as its own reply; a turn running there keeps its own reply id. */
  private post(live: Live, message: string) {
    const keep = live.messageId; live.messageId = randomUUID();
    this.say(live.saved.id, message);
    if (live.running) { if (keep === undefined) delete live.messageId; else live.messageId = keep; }
  }

  /**
   * Brings the notice thread up to date with the host: posts each new waiting decision, asks the oldest one that fits the
   * approval buttons (one at a time), and marks what was answered elsewhere as no longer waiting. Only the process that has
   * the notice thread open does this, and never while a turn runs there. It reads status only; answers take the decide path.
   */
  async checkNotices(): Promise<void> {
    if (this.checking || this.closed || !this.options.autopilots) return;
    this.checking = true;
    try {
      const settings = this.readNotices();
      if (this.asking && this.asking.session !== settings?.session) this.cancelAsking(undefined);
      const live = settings && this.sessions.get(settings.session);
      if (!settings || !live || live.running) return;
      let reading: AutopilotStatusReading;
      try { reading = await this.options.autopilots(); } catch { return; }
      // No host, an older one or a problem: keep what was posted, since nothing can be answered until a host answers again.
      if (reading.kind !== 'status' || this.closed || live.running || this.readNotices()?.session !== settings.session) return;
      const notices = autopilotNotices(reading.status); const waiting = new Set(notices.map(notice => notice.id));
      if (this.asking && !waiting.has(this.asking.id)) this.cancelAsking(GONE(this.asking.what));
      for (const item of settings.told) if (!waiting.has(item.id) && !this.asked.has(item.id)) this.post(live, GONE(item.what));
      for (const id of this.asked) if (!waiting.has(id)) this.asked.delete(id);
      const told = settings.told.filter(item => waiting.has(item.id));
      for (const notice of notices) {
        if (told.some(item => item.id === notice.id) || this.asked.has(notice.id)) continue;
        if (notice.choices) { if (!this.asking) this.askNotice(live, notice); continue; }
        this.post(live, notice.text); told.push({ id: notice.id, what: notice.what });
      }
      if (told.length !== settings.told.length || told.some((item, index) => item.id !== settings.told[index]?.id)) this.writeNotices({ session: settings.session, told });
    } finally { this.checking = false; }
  }

  /** Posts a notice and asks it with the approval buttons; the chosen option goes through the host's decide path. */
  private askNotice(live: Live, notice: AutopilotNotice) {
    const sessionId = live.saved.id; const asking: Asking = { id: notice.id, what: notice.what, session: sessionId, request: 0, abort: new AbortController() };
    this.asking = asking; this.asked.add(notice.id);
    this.post(live, notice.text);
    this.state(sessionId, 'requires_action');
    const options = notice.choices!.map((choice, index) => ({ optionId: choice.value, name: choice.label, kind: index ? 'reject_once' : 'allow_once' }));
    void this.call('session/request_permission', { sessionId, toolCall: { toolCallId: `autopilot:${notice.id}`, title: notice.title, kind: 'other' }, description: notice.description, options },
      asking.abort.signal, id => { asking.request = id; })
      .then(result => result?.outcome?.outcome === 'selected' && typeof result.outcome.optionId === 'string' ? result.outcome.optionId as string : undefined, () => undefined)
      .then(async chosen => {
        // Retired meanwhile: answered elsewhere, moved to another thread or turned off.
        if (this.asking !== asking) return;
        this.asking = undefined;
        const choice = notice.choices!.find(item => item.value === chosen);
        let reply: string;
        if (!choice) reply = `${notice.what} was not answered here. Answer it in Telegram, the Autopilot pane or with /autopilot decide.`;
        else if (!this.options.decide) reply = 'This bridge cannot answer Autopilot decisions.';
        else {
          let reading: AutopilotAnswerReading;
          try { reading = await this.options.decide(notice.id, choice.value); }
          catch (error) { reading = { kind: 'problem', text: error instanceof Error ? error.message : String(error) }; }
          reply = describeAnswer(reading, notice.id, choice.value);
        }
        const current = this.sessions.get(sessionId);
        if (this.closed || !current) return;
        this.post(current, reply);
        if (!current.running) this.state(sessionId, 'idle');
        setImmediate(() => void this.checkNotices());
      });
  }

  /** Withdraws the notice the approval buttons are asking, telling the thread why when there is a reason to give. */
  private cancelAsking(message: string | undefined) {
    const asking = this.asking; if (!asking) return;
    this.asking = undefined; asking.abort.abort();
    this.write({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: asking.request, sessionId: asking.session } });
    const live = this.sessions.get(asking.session);
    if (live && message) this.post(live, message);
    if (!live?.running) this.state(asking.session, 'idle');
  }

  private async enhance(live: Live, refiner: Refiner, original: string, signal: AbortSignal): Promise<string> {
    const { saved } = live;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(refiner.timeoutMs ?? REFINE_TIMEOUT)]);
    try {
      const refined = await refiner.refine({ text: original, voice: false, executor: saved.agent, mode: saved.mode, cwd: saved.cwd, workspace: saved.cwd, attachments: [], recent: live.recent }, limit);
      if (refined.text.trim() === original.trim()) return original;
      this.update(saved.id, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `Jarvis enhanced the request (${refined.by}):\n\n${refined.text}\n\n` } });
      return brief(refined.text, original);
    } catch (error) {
      if (signal.aborted) throw error;
      this.update(saved.id, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: limit.aborted ? 'Enhancing took too long, so the request was sent as written.\n\n' : 'Could not enhance the request, so it was sent as written.\n\n' } });
      return original;
    }
  }

  private forward(live: Live, event: AgentEvent, streamed: Set<string>, tools: Set<string>, replies: string[]) {
    const { saved } = live; const sessionId = saved.id;
    switch (event.type) {
      case 'session': saved.conversation = event.id; this.persist(); return;
      case 'text': if (event.workerId) return; streamed.add(event.id); this.update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: event.delta } }); return;
      case 'textDone': if (event.workerId) return; replies.push(event.text); if (!streamed.has(event.id)) this.update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: event.text } }); return;
      case 'thinking': streamed.add(`thinking:${event.id}`); this.update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: event.delta } }); return;
      case 'thinkingDone': if (!streamed.has(`thinking:${event.id}`)) this.update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: event.text } }); return;
      case 'tool': {
        const content = [...(event.detail ? [text(clip(event.detail, MAX_OUTPUT))] : []), ...(event.output ? [text(clip(event.output, MAX_OUTPUT))] : [])];
        if (!tools.has(event.id)) {
          tools.add(event.id);
          this.update(sessionId, { sessionUpdate: 'tool_call', toolCallId: event.id, title: event.title ?? 'Tool', kind: 'other', status: toolStatus[event.status], ...(content.length ? { content } : {}) });
        } else this.update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: event.id, status: toolStatus[event.status], ...(event.title ? { title: event.title } : {}), ...(content.length ? { content } : {}) });
        return;
      }
      case 'worker': {
        const id = `worker:${event.id}`; const content = event.result ? [text(clip(event.result, MAX_OUTPUT))] : [];
        if (!tools.has(id)) { tools.add(id); this.update(sessionId, { sessionUpdate: 'tool_call', toolCallId: id, title: `Subagent: ${event.label}`, kind: 'think', status: workerStatus[event.status], ...(content.length ? { content } : {}) }); }
        else this.update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: id, status: workerStatus[event.status], ...(content.length ? { content } : {}) });
        return;
      }
      default: return;
    }
  }

  /** Asks the client to choose; resolves undefined when the client cancels or the turn stops. */
  private async choose(sessionId: string, title: string, detail: string | undefined, options: { optionId: string; name: string; kind: string }[], signal: AbortSignal): Promise<string | undefined> {
    const toolCallId = `ask:${randomUUID()}`;
    this.update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title, kind: 'other', status: 'pending', ...(detail ? { content: [text(clip(detail, MAX_OUTPUT))] } : {}) });
    let chosen: string | undefined;
    this.state(sessionId, 'requires_action');
    try {
      const result = await this.call('session/request_permission', { sessionId, toolCall: { toolCallId, title }, options }, signal);
      chosen = result?.outcome?.outcome === 'selected' && typeof result.outcome.optionId === 'string' ? result.outcome.optionId : undefined;
    } catch { chosen = undefined; }
    if (!signal.aborted) this.state(sessionId, 'running');
    const allowed = chosen !== undefined && !/^(deny|reject)/.test(chosen);
    this.update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed' });
    return chosen;
  }

  private async ask(sessionId: string, ask: Ask, signal: AbortSignal): Promise<Answer> {
    if (ask.kind === 'permission') {
      const chosen = await this.choose(sessionId, ask.title, ask.detail, [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }], signal);
      return { kind: 'permission', decision: chosen === 'allow' ? 'allow' : 'deny' };
    }
    if (ask.kind === 'plan') {
      const chosen = await this.choose(sessionId, 'Approve this plan?', ask.plan, [{ optionId: 'approve', name: 'Approve plan', kind: 'allow_once' }, { optionId: 'reject', name: 'Keep planning', kind: 'reject_once' }], signal);
      return { kind: 'plan', approve: chosen === 'approve' };
    }
    if (ask.kind === 'questions') {
      const answers: string[] = [];
      for (const question of ask.questions) {
        const options = question.options.map((option, index) => ({ optionId: `option:${index}`, name: option.label, kind: 'allow_once' }));
        const chosen = await this.choose(sessionId, question.question, question.options.map(option => `${option.label}${option.description ? `: ${option.description}` : ''}`).join('\n'), options, signal);
        answers.push(question.options[Number(chosen?.slice('option:'.length))]?.label ?? '');
      }
      return { kind: 'questions', answers };
    }
    return { kind: 'refine', send: 'refined' };
  }

  dispose() {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.asking?.abort.abort(); this.asking = undefined;
    for (const live of this.sessions.values()) live.running?.abort();
    for (const providers of this.providers.values()) for (const agent of Object.values(providers.agents)) { try { agent.dispose(); } catch { /* already stopped */ } }
    this.providers.clear();
  }
}
