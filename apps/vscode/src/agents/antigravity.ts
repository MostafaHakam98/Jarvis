import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import { childEnv } from './env.js';
import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { ActionFailure } from '@jarvis/audio/errors';
import { launcher, locate } from './locate.js';
import { loginLink } from './auth.js';
import { clip, LIMIT_TEXT, UsageLimitReached, type AccountAction, type Agent, type AgentCatalog, type Completion, type Connection, type Conversation, type HistoryMessage, type TurnHooks, type TurnInput, type UsageWindow } from './types.js';
import { VOICE_PREFIX } from './usage.js';

const exec = promisify(execFile);
type Json = Record<string, any>;
/**
 * The cause the CLI attached to an error. ACP turns any ordinary exception into -32603 "Internal error" and puts the
 * real message in data (data.details, or the parsed JSON of the message).
 */
function errorCause(data: unknown): string {
  if (typeof data === 'string') return data;
  if (!data || typeof data !== 'object') return '';
  const fields = data as Json;
  for (const key of ['details', 'message', 'error']) if (typeof fields[key] === 'string' && fields[key].trim()) return fields[key].trim();
  return '';
}
/** Quota exhaustion arrives as a JSON-RPC error; keep it apart from other failures so queued work waits. */
export function antigravityFailure(error: Json): ActionFailure {
  const summary = String(error.message ?? '').trim();
  const cause = errorCause(error.data);
  const generic = !summary || /^internal error\.?$/i.test(summary);
  const text = cause && generic ? cause : cause && !summary.includes(cause) ? `${summary}: ${cause}` : summary || 'Request failed.';
  const message = `Antigravity: ${clip(text, 600)}`;
  const detail = `${error.message ?? ''} ${typeof error.data === 'string' ? error.data : JSON.stringify(error.data ?? '')}`;
  if (error.code === -32000 && /auth/i.test(detail)) return new ActionFailure('Antigravity: sign in from Accounts, or run "agy" once in a terminal.');
  return error.code === 429 || LIMIT_TEXT.test(detail) ? new UsageLimitReached(message) : new ActionFailure(message);
}

/** ACP uses newline-delimited JSON-RPC 2.0, including requests from the agent for permission. */
export class AcpConnection {
  private next = 0;
  private pending = new Map<number, { resolve(value: Json): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout> }>();
  private listeners = new Set<(params: Json) => void>();
  private readonly lines: Interface;
  alive = true;
  permission: ((params: Json) => Promise<unknown>) | undefined;
  link: ((url: string) => void) | undefined;
  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    this.lines = createInterface({ input: child.stdout });
    this.lines.on('line', line => this.receive(line));
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-16_000); const url = loginLink(stderr); if (url) this.link?.(url); });
    child.stdin.on('error', () => {});
    child.once('error', () => this.stop('Antigravity could not start. Check its CLI path.'));
    child.once('exit', () => this.stop('Antigravity closed. Update the Antigravity CLI if "agy acp" is not available.'));
  }
  private stop(message: string) {
    if (!this.alive) return;
    this.alive = false;
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(new ActionFailure(message)); }
    this.pending.clear(); this.listeners.clear(); this.permission = undefined; this.link = undefined; this.lines.close();
  }
  request(method: string, params: unknown, timeout = 30_000): Promise<Json> {
    if (!this.alive) return Promise.reject(new ActionFailure('Antigravity is not running.'));
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = timeout ? setTimeout(() => { this.pending.delete(id); reject(new ActionFailure(`Antigravity did not answer ${method}. Try again.`)); }, timeout) : undefined;
      this.pending.set(id, { resolve, reject, ...(timer ? { timer } : {}) });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }
  notify(method: string, params: unknown) { this.write({ jsonrpc: '2.0', method, params }); }
  on(listener: (params: Json) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private write(value: unknown) { if (this.alive) this.child.stdin.write(`${JSON.stringify(value)}\n`); }
  private receive(line: string) {
    if (!this.alive) return;
    let message: Json;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.method && message.id !== undefined) {
      const result = message.method === 'session/request_permission' && this.permission
        ? this.permission(message.params ?? {}) : Promise.reject(new Error('Client method is not supported.'));
      void result.then(value => this.write({ jsonrpc: '2.0', id: message.id, result: value }), () => this.write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Client method is not supported.' } }));
    } else if (message.id !== undefined) {
      const pending = this.pending.get(message.id); this.pending.delete(message.id); clearTimeout(pending?.timer);
      if (message.error) pending?.reject(antigravityFailure(message.error));
      else pending?.resolve(message.result ?? {});
    } else if (message.method === 'session/update') for (const listener of this.listeners) listener(message.params ?? {});
  }
  dispose() { this.stop('Antigravity connection closed.'); this.child.kill(); }
}

/**
 * ACP mode IDs per Jarvis mode, as offered by agy acp 1.5. agy has no "approve everything" mode: Full access uses auto
 * (edits and safe commands run) and Jarvis handles the remaining requests through its normal approval policy.
 */
const modes: Record<TurnInput['mode'], string> = { ask: 'default', auto: 'accept-edits', full: 'auto', plan: 'plan' };
const toolDetail = (call: Json) => {
  const parts = (call.content ?? []).map((part: Json) => part.type === 'diff'
    ? `${part.path}\n- ${part.oldText ?? ''}\n+ ${part.newText ?? ''}` : part.content?.text ?? '').filter(Boolean).join('\n');
  if (parts) return parts;
  // agy describes commands in rawInput (CommandLine) rather than in content.
  const input = call.rawInput ?? call.args;
  if (typeof input?.CommandLine === 'string') return input.CommandLine;
  return input && typeof input === 'object' ? JSON.stringify(input, null, 1) : '';
};
/** `agy usage --json` groups quota by model family; each bucket reports the fraction that remains. */
export function antigravityWindows(report: Json): UsageWindow[] {
  return (report.command?.data?.groups ?? []).flatMap((group: Json) => (group.buckets ?? []).flatMap((bucket: Json) => {
    if (typeof bucket.remaining_fraction !== 'number' || !Number.isFinite(bucket.remaining_fraction)) return [];
    const resetsAt = Date.parse(String(bucket.reset_time ?? ''));
    return [{ label: `${group.name ?? 'Models'} · ${bucket.window === 'weekly' ? 'weekly' : bucket.window === '5h' ? '5 hours' : bucket.name ?? 'limit'}`,
      usedPercent: Math.min(100, Math.max(0, 100 * (1 - bucket.remaining_fraction))), ...(resetsAt > Date.now() ? { resetsAt: Math.floor(resetsAt / 1000) } : {}) }];
  }));
}

export class AntigravityAgent implements Agent {
  readonly id = 'antigravity' as const;
  readonly label = 'Antigravity';
  private server: AcpConnection | undefined;
  private starting: Promise<AcpConnection> | undefined;
  private capabilities: Json = {};
  private sessions = new Set<string>();
  private disposed = false;
  private readonly discovery = new Set<AntigravityAgent>();
  constructor(private readonly executable: () => string, private readonly model: () => string,
    private readonly launch?: (path: string) => ChildProcessWithoutNullStreams | Promise<ChildProcessWithoutNullStreams>) {}
  private find() { return locate(this.executable(), 'Install the Antigravity CLI (https://antigravity.google/docs/cli/) or set jarvis.antigravityPath.'); }
  async check() { await this.find(); }
  /** The account itself is not exposed by agy; its quota report proves the sign-in works and fills the usage meter. */
  async connection(): Promise<Connection> {
    const launch = await launcher(await this.find());
    let report: Json;
    try {
      const { stdout } = await exec(launch.file, [...launch.args, 'usage', '--json'], { env: childEnv(), timeout: 30_000, maxBuffer: 256_000, windowsHide: true });
      report = JSON.parse(stdout);
    } catch { throw new ActionFailure('Sign in to Antigravity from Accounts, or run "agy" once in a terminal.'); }
    if (report.status !== 'SUCCESS') throw new ActionFailure('Sign in to Antigravity from Accounts, or run "agy" once in a terminal.');
    const windows = antigravityWindows(report);
    return { label: 'Antigravity · Google account', ...(windows.length ? { usage: { windows } } : {}) };
  }
  private connect(): Promise<AcpConnection> {
    if (this.disposed) return Promise.reject(new ActionFailure('This chat is closed.'));
    if (this.server?.alive) return Promise.resolve(this.server);
    this.starting ??= (async () => {
      this.sessions.clear();
      const path = await this.find();
      const command = await launcher(path);
      const child = this.launch ? await this.launch(path) : spawn(command.file, [...command.args, 'acp'], { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv(), windowsHide: true });
      const server = new AcpConnection(child); this.server = server;
      if (this.disposed) { server.dispose(); throw new ActionFailure('This chat is closed.'); }
      const hello = await server.request('initialize', { protocolVersion: 1, clientInfo: { name: 'jarvis', version: '0.8.0' }, clientCapabilities: {} });
      this.capabilities = hello.agentCapabilities ?? {};
      return server;
    })().catch(error => { this.server?.dispose(); this.server = undefined; throw error; }).finally(() => { this.starting = undefined; });
    return this.starting;
  }
  resetConnection() { this.server?.dispose(); this.server = undefined; this.sessions.clear(); }
  async login(action: AccountAction) {
    action.signal.throwIfAborted();
    const server = await this.connect(); action.signal.throwIfAborted(); server.link = action.link;
    const abort = () => this.resetConnection();
    action.signal.addEventListener('abort', abort, { once: true });
    try { await server.request('authenticate', { methodId: 'oauth-personal' }, 5 * 60_000); }
    finally { server.link = undefined; action.signal.removeEventListener('abort', abort); }
  }
  async logout() {
    const server = await this.connect();
    if (!this.capabilities.auth?.logout) throw new ActionFailure('This Antigravity CLI cannot sign out over ACP. Run /logout in "agy" instead.');
    try { await server.request('logout', {}); } finally { this.resetConnection(); }
  }
  async catalog(cwd: string): Promise<AgentCatalog> {
    if (this.disposed) throw new ActionFailure('This chat is closed.');
    // ACP sessions stay loaded in the server; discovery uses its own short-lived process so refreshes do not pile up.
    const temporary = new AntigravityAgent(this.executable, this.model, this.launch);
    this.discovery.add(temporary);
    try {
      const server = await temporary.connect();
      const session = await server.request('session/new', { cwd, mcpServers: [] });
      return { models: (session.models?.availableModels ?? []).map((item: Json) => ({ id: item.modelId, label: item.name || item.modelId, efforts: [] })),
        skills: [], providers: [], ...(session.models?.currentModelId ? { defaultModel: session.models.currentModelId } : {}) };
    } finally { this.discovery.delete(temporary); temporary.dispose(); }
  }
  async list(cwd: string): Promise<Conversation[]> {
    const server = await this.connect();
    if (!this.capabilities.sessionCapabilities?.list) return [];
    const result = await server.request('session/list', { cwd });
    return (result.sessions ?? []).filter((session: Json) => !session.cwd || session.cwd === cwd).slice(0, 50).map((session: Json) => ({
      id: String(session.sessionId), title: String(session.title || 'Untitled conversation').replace(/\s+/g, ' ').slice(0, 120),
      updatedAt: Date.parse(String(session.updatedAt ?? '')) || 0 }));
  }
  async history(cwd: string, conversationId: string): Promise<HistoryMessage[]> {
    if (this.sessions.size && !this.sessions.has(conversationId)) this.resetConnection();
    const server = await this.connect(); const messages: HistoryMessage[] = [];
    const off = server.on(params => {
      if (params.sessionId !== conversationId) return;
      const update = params.update;
      if (update?.content?.type !== 'text' || !['user_message_chunk', 'agent_message_chunk'].includes(update.sessionUpdate)) return;
      const role = update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant';
      // Replay may split one message into chunks; consecutive chunks of one role belong together.
      const last = messages.at(-1);
      if (last?.role === role) last.text += update.content.text; else messages.push({ role, text: update.content.text });
    });
    try { await server.request('session/load', { sessionId: conversationId, cwd, mcpServers: [] }); this.sessions.add(conversationId); return messages; }
    finally { off(); }
  }
  async complete(_request: Completion, _signal: AbortSignal): Promise<string> {
    throw new ActionFailure('Antigravity does not expose tool-free prompt enhancement through ACP. Choose Claude or Codex as the enhancement agent, or send as written.');
  }
  async run(input: TurnInput, hooks: TurnHooks, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.sessions.size && (!input.conversationId || !this.sessions.has(input.conversationId))) this.resetConnection();
    const server = await this.connect();
    signal.throwIfAborted();
    let sessionId = input.conversationId;
    let text = ''; let thinking = ''; let sequence = 0;
    let accepting = false;
    /** Whether the turn produced anything visible: reply text or tool work. */
    let answered = false;
    const turnId = randomUUID();
    const id = () => `antigravity-${turnId}-${sequence}`;
    const flush = () => {
      if (text) hooks.emit({ type: 'textDone', id: id(), text });
      if (thinking) hooks.emit({ type: 'thinkingDone', id: `${id()}-thinking`, text: thinking });
      text = ''; thinking = ''; sequence++;
    };
    const off = server.on(params => {
      if (!accepting || params.sessionId !== sessionId) return;
      const update = params.update ?? {};
      if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        if (update.content.text.trim()) answered = true;
        text += update.content.text; hooks.emit({ type: 'text', id: id(), delta: update.content.text });
      } else if (update.sessionUpdate === 'agent_thought_chunk' && update.content?.type === 'text') {
        thinking += update.content.text; hooks.emit({ type: 'thinking', id: `${id()}-thinking`, delta: update.content.text });
      } else if (['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) {
        answered = true;
        flush();
        const detail = toolDetail(update);
        hooks.emit({ type: 'tool', id: update.toolCallId, ...(update.title ? { title: update.title } : {}),
          status: update.status === 'completed' ? 'done' : update.status === 'failed' ? 'error' : 'running', ...(detail ? { output: clip(detail, 6000) } : {}) });
      } else if (update.sessionUpdate === 'usage_update' && update.size > 0) {
        hooks.emit({ type: 'usage', usage: { contextPercent: Math.min(100, 100 * update.used / update.size) } });
      }
    });
    server.permission = async params => {
      if (signal.aborted || params.sessionId !== sessionId) return { outcome: { outcome: 'cancelled' } };
      const options: Json[] = params.options ?? [];
      const pick = (kind: string) => options.find(option => option.kind === kind);
      // The host owns Full access approvals too, including unattended refusal rules and live mode changes.
      const answer = await hooks.ask({ kind: 'permission', title: params.toolCall?.title || 'Antigravity tool request',
        detail: clip(toolDetail(params.toolCall ?? {}), 8000), canAlways: options.some(option => option.kind === 'allow_always') }, signal);
      const kind = answer.kind === 'permission' ? answer.decision === 'allow' ? 'allow_once' : answer.decision === 'always' ? 'allow_always' : 'reject_once' : 'reject_once';
      const chosen = pick(kind) ?? (kind === 'allow_always' ? pick('allow_once') : undefined);
      return { outcome: chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' } };
    };
    // Killing an unresponsive worker also settles all outstanding requests and approvals.
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => { if (sessionId) server.notify('session/cancel', { sessionId }); cancelTimer = setTimeout(() => this.resetConnection(), 2000); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      let session: Json;
      if (sessionId) {
        if (!this.capabilities.loadSession && !this.sessions.has(sessionId)) throw new ActionFailure('This Antigravity CLI cannot resume saved sessions. Start a new conversation.');
        session = this.sessions.has(sessionId) ? {} : await server.request('session/load', { sessionId, cwd: input.cwd, mcpServers: [] });
      } else { session = await server.request('session/new', { cwd: input.cwd, mcpServers: [] }); sessionId = session.sessionId; }
      signal.throwIfAborted();
      if (!sessionId) throw new ActionFailure('Antigravity did not create a session.');
      this.sessions.add(sessionId); hooks.emit({ type: 'session', id: sessionId });
      // Fail closed if the CLI does not offer the requested permission mode, especially plan-only.
      const offered: string[] | undefined = Array.isArray(session.modes?.availableModes) ? session.modes.availableModes.map((mode: Json) => String(mode.id)) : undefined;
      const modeId = modes[input.mode];
      if (offered && !offered.includes(modeId)) throw new ActionFailure(`This Antigravity CLI does not support ${input.mode} mode. Update the Antigravity CLI or choose another mode.`);
      await server.request('session/set_mode', { sessionId, modeId });
      const modelId = input.model || this.model();
      if (modelId) await server.request('session/set_model', { sessionId, modelId });
      accepting = true;
      const result = await server.request('session/prompt', { sessionId, prompt: [
        { type: 'text', text: (input.voice ? VOICE_PREFIX : '') + input.text },
        ...(input.images ?? []).map(image => ({ type: 'image', mimeType: image.mimeType, data: image.base64 })),
      ] }, 0);
      flush();
      if (result.usage) hooks.emit({ type: 'usage', usage: {
        ...(typeof result.usage.inputTokens === 'number' ? { inputTokens: result.usage.inputTokens } : {}),
        ...(typeof result.usage.outputTokens === 'number' ? { outputTokens: result.usage.outputTokens } : {}),
      } });
      if (!signal.aborted && result.stopReason !== 'end_turn') throw new ActionFailure(`Antigravity stopped: ${result.stopReason || 'unknown reason'}.`);
      // A turn that ends with nothing is not an answer. Commands ("/", "$") may legitimately print nothing.
      if (!signal.aborted && !answered && !/^[/$]/.test(input.text.trim())) {
        throw new ActionFailure('Antigravity finished without replying: the model returned an empty response. Send your message again.');
      }
      if (!signal.aborted) hooks.emit({ type: 'done' });
    } finally { off(); server.permission = undefined; signal.removeEventListener('abort', abort); clearTimeout(cancelTimer); }
  }
  dispose() { this.disposed = true; for (const temporary of this.discovery) temporary.dispose(); this.discovery.clear(); this.resetConnection(); }
}
