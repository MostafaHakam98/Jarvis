import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { childEnv } from './env.js';
import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import { readFile, realpath, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ActionFailure } from '@jarvis/audio/errors';
import { launcher, locate } from './locate.js';
import { authCommand, loginLink } from './auth.js';
import { clip, LIMIT_TEXT, UsageLimitReached, type AccountAction, type Agent, type AgentCatalog, type Completion, type HistoryMessage, type TurnHooks, type TurnInput } from './types.js';
import { VOICE_PREFIX } from './usage.js';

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
/** Gemini reports quota exhaustion as a JSON-RPC error; keep it apart from other failures so queued work waits. */
export function geminiFailure(error: Json): ActionFailure {
  const summary = String(error.message ?? '').trim();
  const cause = errorCause(error.data);
  const generic = !summary || /^internal error\.?$/i.test(summary);
  const text = cause && generic ? cause : cause && !summary.includes(cause) ? `${summary}: ${cause}` : summary || 'Request failed.';
  const message = `Gemini: ${clip(text, 600)}`;
  const detail = `${error.message ?? ''} ${typeof error.data === 'string' ? error.data : JSON.stringify(error.data ?? '')}`;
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
    child.once('error', () => this.stop('Gemini could not start. Check its CLI path.'));
    child.once('exit', () => this.stop('Gemini closed. Update Gemini CLI if it does not support --acp.'));
  }
  private stop(message: string) {
    if (!this.alive) return;
    this.alive = false;
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(new ActionFailure(message)); }
    this.pending.clear(); this.listeners.clear(); this.permission = undefined; this.link = undefined; this.lines.close();
  }
  request(method: string, params: unknown, timeout = 30_000): Promise<Json> {
    if (!this.alive) return Promise.reject(new ActionFailure('Gemini is not running.'));
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = timeout ? setTimeout(() => { this.pending.delete(id); reject(new ActionFailure(`Gemini did not answer ${method}. Try again.`)); }, timeout) : undefined;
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
      if (message.error) pending?.reject(geminiFailure(message.error));
      else pending?.resolve(message.result ?? {});
    } else if (message.method === 'session/update') for (const listener of this.listeners) listener(message.params ?? {});
  }
  dispose() { this.stop('Gemini connection closed.'); this.child.kill(); }
}

/** ACP mode IDs per Jarvis mode, newest name first: Gemini CLI renamed auto_edit to autoEdit. */
const modes: Record<TurnInput['mode'], string[]> = { ask: ['default'], auto: ['autoEdit', 'auto_edit'], full: ['yolo'], plan: ['plan'] };
const modeNames: Record<TurnInput['mode'], string> = { ask: 'Ask first', auto: 'Auto', full: 'Full access', plan: 'Plan' };
const toolDetail = (call: Json) => (call.content ?? []).map((part: Json) => part.type === 'diff'
  ? `${part.path}\n- ${part.oldText ?? ''}\n+ ${part.newText ?? ''}` : part.content?.text ?? '').join('\n');

export class GeminiAgent implements Agent {
  readonly id = 'gemini' as const;
  readonly label = 'Gemini';
  private server: AcpConnection | undefined;
  private starting: Promise<AcpConnection> | undefined;
  private capabilities: Json = {};
  private sessions = new Set<string>();
  /** Mode IDs this CLI offered in its last session/new or session/load reply. Resumed in-memory sessions reuse them. */
  private offeredModes: string[] | undefined;
  private disposed = false;
  private readonly discovery = new Set<GeminiAgent>();
  constructor(private readonly executable: () => string, private readonly model: () => string,
    private readonly launch?: (path: string) => ChildProcessWithoutNullStreams | Promise<ChildProcessWithoutNullStreams>) {}
  private find() { return locate(this.executable(), 'Install Gemini CLI (https://geminicli.com/docs/get-started/installation/) or set jarvis.geminiPath.'); }
  async check() { await this.find(); }
  async connection() {
    await this.check();
    if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) return { label: 'Gemini · API key from environment' };
    if (process.env.GOOGLE_GENAI_USE_VERTEXAI === 'true') return { label: 'Gemini · Vertex AI' };
    const home = process.env.GEMINI_CLI_HOME || homedir();
    const accounts = JSON.parse(await readFile(join(home, '.gemini', 'google_accounts.json'), 'utf8').catch(() => '{}')) as { active?: string };
    if (!accounts.active) throw new ActionFailure('Sign in to Gemini from Accounts, or configure GEMINI_API_KEY before starting Jarvis.');
    return { label: accounts.active };
  }
  private connect(): Promise<AcpConnection> {
    if (this.disposed) return Promise.reject(new ActionFailure('This chat is closed.'));
    if (this.server?.alive) return Promise.resolve(this.server);
    this.starting ??= (async () => {
      this.sessions.clear(); this.offeredModes = undefined;
      const path = await this.find();
      const command = await launcher(path);
      const child = this.launch ? await this.launch(path) : spawn(command.file, [...command.args, '--acp'], { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv(), windowsHide: true });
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
    if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENAI_USE_VERTEXAI === 'true')
      throw new ActionFailure('Gemini is using an environment credential. Remove it from the environment and restart Jarvis to disconnect it.');
    // Use Gemini's own credential implementation, including encrypted keychain storage. No token copying or parsing.
    const path = await this.find();
    const launch = await launcher(path);
    const cli = await realpath(launch.args.at(-1) || path);
    let modulePath: string;
    try {
      const require = createRequire(cli);
      const core = require.resolve('@google/gemini-cli-core');
      modulePath = join(dirname(core), 'code_assist', 'oauth2.js');
    } catch {
      // npm's current distribution bundles the same exported core API next to gemini.js.
      const core = (await readdir(dirname(cli))).sort().find(name => /^core-[\w-]+\.js$/.test(name));
      if (!core) throw new ActionFailure('This Gemini installation does not expose account sign-out. Update Gemini CLI or run /auth signout in Gemini once.');
      modulePath = join(dirname(cli), core);
    }
    const node = await locate('node', 'Install Node.js to manage the Gemini account.');
    await authCommand({ file: node, args: [] }, ['--input-type=module', '-e',
      'const core = await import(process.argv[1]); await core.clearCachedCredentialFile();', pathToFileURL(modulePath).href]);
    this.resetConnection();
  }
  async catalog(cwd: string): Promise<AgentCatalog> {
    await this.connection();
    if (this.disposed) throw new ActionFailure('This chat is closed.');
    // ACP has no required unload method. Discovery must not accumulate sessions
    // inside the conversation worker every time the catalog is refreshed.
    const temporary = new GeminiAgent(this.executable, this.model, this.launch);
    this.discovery.add(temporary);
    try {
      const server = await temporary.connect();
      const session = await server.request('session/new', { cwd, mcpServers: [] });
      return { models: (session.models?.availableModels ?? []).map((item: Json) => ({ id: item.modelId, label: item.name || item.modelId, efforts: [] })),
        skills: [], providers: [], ...(session.models?.currentModelId ? { defaultModel: session.models.currentModelId } : {}) };
    } finally { this.discovery.delete(temporary); temporary.dispose(); }
  }
  async list(_cwd: string) { return []; } // Jarvis archives persist Gemini conversations; ACP has no required list method.
  async history(cwd: string, conversationId: string): Promise<HistoryMessage[]> {
    if (this.sessions.size && !this.sessions.has(conversationId)) this.resetConnection();
    const server = await this.connect(); const messages: HistoryMessage[] = [];
    const off = server.on(params => {
      if (params.sessionId !== conversationId) return;
      const update = params.update;
      if (update?.content?.type === 'text' && ['user_message_chunk', 'agent_message_chunk'].includes(update.sessionUpdate))
        messages.push({ role: update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant', text: update.content.text });
    });
    try { await server.request('session/load', { sessionId: conversationId, cwd, mcpServers: [] }); this.sessions.add(conversationId); return messages; }
    finally { off(); }
  }
  async complete(_request: Completion, _signal: AbortSignal): Promise<string> {
    throw new ActionFailure('Gemini does not expose tool-free prompt enhancement through ACP. Choose Claude or Codex as the enhancement agent, or send as written.');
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
    const id = () => `gemini-${turnId}-${sequence}`;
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
        hooks.emit({ type: 'tool', id: update.toolCallId, ...(update.title ? { title: update.title } : {}),
          status: update.status === 'completed' ? 'done' : update.status === 'failed' ? 'error' : 'running', ...(update.content ? { output: clip(toolDetail(update), 6000) } : {}) });
      } else if (update.sessionUpdate === 'usage_update' && update.size > 0) {
        hooks.emit({ type: 'usage', usage: { contextPercent: Math.min(100, 100 * update.used / update.size) } });
      }
    });
    server.permission = async params => {
      if (signal.aborted || params.sessionId !== sessionId) return { outcome: { outcome: 'cancelled' } };
      const options: Json[] = params.options ?? [];
      const answer = await hooks.ask({ kind: 'permission', title: params.toolCall?.title || 'Gemini tool request',
        detail: clip(toolDetail(params.toolCall ?? {}), 8000), canAlways: options.some(option => option.kind === 'allow_always') }, signal);
      const kind = answer.kind === 'permission' ? answer.decision === 'allow' ? 'allow_once' : answer.decision === 'always' ? 'allow_always' : 'reject_once' : 'reject_once';
      const chosen = options.find(option => option.kind === kind) ?? (kind === 'allow_always' ? options.find(option => option.kind === 'allow_once') : undefined);
      return { outcome: chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' } };
    };
    // Killing an unresponsive worker also settles all outstanding requests and approvals.
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => { if (sessionId) server.notify('session/cancel', { sessionId }); cancelTimer = setTimeout(() => this.resetConnection(), 2000); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      let session: Json;
      if (sessionId) {
        if (!this.capabilities.loadSession && !this.sessions.has(sessionId)) throw new ActionFailure('This Gemini CLI cannot resume saved sessions. Start a new conversation.');
        session = this.sessions.has(sessionId) ? {} : await server.request('session/load', { sessionId, cwd: input.cwd, mcpServers: [] });
      } else { session = await server.request('session/new', { cwd: input.cwd, mcpServers: [] }); sessionId = session.sessionId; }
      signal.throwIfAborted();
      if (!sessionId) throw new ActionFailure('Gemini did not create a session.');
      this.sessions.add(sessionId); hooks.emit({ type: 'session', id: sessionId });
      if (Array.isArray(session.modes?.availableModes)) this.offeredModes = session.modes.availableModes.map((mode: Json) => String(mode.id));
      // Fail closed if the CLI cannot enforce the requested permission mode, especially plan-only.
      const modeId = this.offeredModes ? modes[input.mode].find(candidate => this.offeredModes!.includes(candidate)) : modes[input.mode][0];
      if (!modeId) throw new ActionFailure(`This Gemini CLI does not support ${input.mode} mode. Update Gemini CLI or choose another mode.`);
      try { await server.request('session/set_mode', { sessionId, modeId }); }
      catch (error) {
        // Gemini refuses edit-without-asking modes in folders it does not trust; say how to fix it instead of "Internal error".
        if (error instanceof ActionFailure && /untrusted folder/i.test(error.message)) {
          throw new ActionFailure(`Gemini will not run in ${modeNames[input.mode]} mode in a folder it does not trust (${input.cwd}). Trust it in Gemini (start "gemini" in that folder and run /permissions trust), or switch this chat to Ask first or Plan.`);
        }
        throw error;
      }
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
      if (!signal.aborted && result.stopReason !== 'end_turn') throw new ActionFailure(`Gemini stopped: ${result.stopReason || 'unknown reason'}.`);
      // After retrying an empty or thinking-only model response itself, the CLI ends the turn with nothing and drops
      // the message from the session. That is not an answer. Commands ("/", "$") may legitimately print nothing.
      if (!signal.aborted && !answered && !/^[/$]/.test(input.text.trim())) {
        throw new ActionFailure('Gemini finished without replying: the model returned an empty response. Your message was not kept in the Gemini conversation; send it again.');
      }
      if (!signal.aborted) hooks.emit({ type: 'done' });
    } finally { off(); server.permission = undefined; signal.removeEventListener('abort', abort); clearTimeout(cancelTimer); }
  }
  dispose() { this.disposed = true; for (const temporary of this.discovery) temporary.dispose(); this.discovery.clear(); this.resetConnection(); }
}
