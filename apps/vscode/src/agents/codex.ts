import type { AgentCatalog, Effort, SteerResult } from './types.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { relative, isAbsolute } from 'node:path';
import { ActionFailure } from '@jarvis/audio/errors';
import { clip, LIMIT_TEXT, tidyCommand, UsageLimitReached, type Agent, type AgentEvent, type Answer, type Completion, type Conversation, type HistoryMessage, type Mode, type TurnHooks, type TurnInput } from './types.js';
import { launcher, locate } from './locate.js';
import { imageUrl } from '../attachments.js';
import { elapsed, promptCache, usageWindow, VOICE_PREFIX } from './usage.js';
import type { Usage } from './types.js';
import type { AccountAction } from './types.js';
import { loginLink } from './auth.js';

/* Codex app-server speaks JSON-RPC over stdio. Generate the full protocol with `codex app-server generate-ts`. */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Listener = (method: string, params: Json) => void;
class RpcFailure extends ActionFailure {
  constructor(message: string, readonly code: number | undefined) { super(message); }
}
const userInput = (input: TurnInput) => [
  { type: 'text', text: (input.mode === 'plan' ? PLAN_PREFIX : '') + (input.voice ? VOICE_PREFIX : '') + input.text, text_elements: [] },
  ...(input.skills ?? []).filter(skill => skill.path).map(skill => ({ type: 'skill', name: skill.name, path: skill.path })),
  ...(input.images ?? []).map(image => ({ type: 'image', url: imageUrl(image) })),
];
export function codexUsage(snapshot: Json): Usage {
  return { windows: ['primary', 'secondary'].flatMap(key => {
    const window = snapshot[key];
    if (!window) return [];
    const minutes = window.windowDurationMins;
    const label = typeof minutes === 'number' ? minutes >= 1440 ? `${Math.round(minutes / 1440)}d` : minutes >= 60 ? `${Math.round(minutes / 60)}h` : `${minutes}m` : key;
    return usageWindow(label, window.usedPercent, window.resetsAt);
  }) };
}

export class CodexServer {
  alive = true;
  private next = 0;
  private stderr = '';
  private readonly pending = new Map<number, { resolve(value: Json): void; reject(error: Error): void }>();
  private readonly listeners = new Set<Listener>();
  /** Handles requests Codex sends to us (approvals, questions). */
  handler: ((method: string, params: Json) => Promise<unknown>) | undefined;

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    createInterface({ input: child.stdout }).on('line', line => this.receive(line));
    child.stderr.on('data', (chunk: Buffer) => { this.stderr = (this.stderr + chunk.toString()).slice(-4000); });
    const stopped = (reason: string) => {
      if (!this.alive) return;
      this.alive = false;
      const error = new ActionFailure(friendlyCodexError(`${reason}\n${this.stderr}`));
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
      for (const listener of this.listeners) listener('$exit', { message: error.message });
    };
    child.on('exit', code => stopped(`Codex stopped unexpectedly (exit ${code ?? 'signal'}).`));
    child.on('error', error => stopped(error.message));
    child.stdin.on('error', () => { /* Reported through exit. */ });
  }
  request<T = Json>(method: string, params: unknown): Promise<T> {
    if (!this.alive) return Promise.reject(new ActionFailure('Codex is not running.'));
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: value => resolve(value as T), reject });
      this.write({ id, method, params });
    });
  }
  notify(method: string, params?: unknown) { this.write(params === undefined ? { method } : { method, params }); }
  on(listener: Listener): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  dispose() {
    if (!this.alive) return;
    this.alive = false; this.child.kill();
    const error = new ActionFailure('This chat is closed.');
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    for (const listener of this.listeners) listener('$exit', { message: error.message });
    this.listeners.clear();
  }
  private write(message: unknown) { if (this.alive) this.child.stdin.write(`${JSON.stringify(message)}\n`); }
  private receive(line: string) {
    let message: Json;
    try { message = JSON.parse(line) as Json; } catch { return; }
    if (message.method && message.id !== undefined) {
      const handle = this.handler ?? (() => Promise.reject(new Error('No active turn')));
      void handle(message.method, message.params ?? {}).then(
        result => this.write({ id: message.id, result }),
        (error: unknown) => this.write({ id: message.id, error: { code: -32000, message: error instanceof Error ? error.message : 'Declined' } }));
    } else if (message.id !== undefined) {
      const request = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) request?.reject(new RpcFailure(friendlyCodexError(String(message.error.message ?? 'Codex request failed')), message.error.code));
      else request?.resolve(message.result ?? {});
    } else if (message.method) {
      for (const listener of this.listeners) listener(message.method, message.params ?? {});
    }
  }
}

export function friendlyCodexError(detail: string): string {
  let message = detail.trim();
  try { message = (JSON.parse(message) as Json).error?.message ?? message; } catch { /* Not JSON. */ }
  if (/model is not supported|model_not_found|does not exist/i.test(message)) return `${message} Set "jarvis.codexModel" to a model your account offers, or change "model" in ~/.codex/config.toml.`;
  if (/not logged in|login|unauthorized|401/i.test(message)) return 'Codex is not logged in. Open a terminal, run "codex login", then try again.';
  if (LIMIT_TEXT.test(message)) return `Codex usage limit reached. ${clip(message, 300)}`;
  return `Codex stopped with an error: ${clip(message || 'no details', 600)}`;
}
const CODEX_LIMITS = new Set(['usageLimitExceeded', 'rateLimitExceeded']);
/** A failed turn's TurnError, falling back to an earlier non-retried `error` notification for the same turn. */
export function codexFailure(error: Json | undefined, earlier?: Json): ActionFailure {
  const message = friendlyCodexError(String(error?.message || earlier?.message || 'Turn failed'));
  const limited = message.startsWith('Codex usage limit');
  if (!limited && !CODEX_LIMITS.has(error?.codexErrorInfo ?? earlier?.codexErrorInfo)) return new ActionFailure(message);
  return new UsageLimitReached(limited ? message : `Codex usage limit reached. ${message}`);
}

const policies: Record<Mode, { approvalPolicy: string; sandbox: string; sandboxPolicy: Json }> = {
  ask: { approvalPolicy: 'untrusted', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } },
  auto: { approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } },
  full: { approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } },
  plan: { approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } },
};
export const PLAN_PREFIX = 'Plan only: investigate and propose a plan. Do not modify files.\n\n';

/** `/bin/bash -lc "npm test"` reads better as `npm test`. */
export function unwrapCommand(command: string): string {
  const match = /^\S*\/(?:ba|z)?sh -l?c (['"])([\s\S]*)\1$/.exec(command.trim());
  return match ? match[2]! : command;
}
function relativePaths(changes: Json[] | undefined, cwd: string): string {
  return (changes ?? []).map(change => { const path = String(change.path ?? ''); return isAbsolute(path) && !relative(cwd, path).startsWith('..') ? relative(cwd, path) : path; }).join(', ');
}
/** Maps a Codex thread item to a Jarvis event. */
export function codexItemEvent(phase: 'started' | 'completed', item: Json, cwd: string): AgentEvent | undefined {
  switch (item.type) {
    case 'agentMessage':
      return phase === 'completed' && String(item.text ?? '').trim() ? { type: 'textDone', id: item.id, text: item.text } : undefined;
    case 'reasoning':
      return phase === 'started' ? { type: 'thinking', id: `${item.id}:thinking`, delta: '' }
        : { type: 'thinkingDone', id: `${item.id}:thinking`, text: (item.summary ?? []).filter((part: unknown) => typeof part === 'string').join('\n\n') };
    case 'commandExecution': {
      const actions: Json[] = item.commandActions ?? [];
      const single = actions.length === 1 ? actions[0]! : undefined;
      const [title, detail] = single?.type === 'read' ? ['Read', String(single.path ?? single.name ?? '')]
        : single?.type === 'search' ? ['Search', String(single.query ?? '')]
        : single?.type === 'listFiles' ? ['List files', String(single.path ?? '.')]
        : ['Run', tidyCommand(unwrapCommand(String(item.command ?? '')), cwd)];
      if (phase === 'started') return { type: 'tool', id: item.id, title, detail, status: 'running' };
      const ok = item.status === 'completed' && (item.exitCode ?? 0) === 0;
      return { type: 'tool', id: item.id, title, detail, status: ok ? 'done' : 'error', output: item.status === 'declined' ? 'Declined' : clip(String(item.aggregatedOutput ?? ''), 6000) };
    }
    case 'fileChange': {
      const detail = relativePaths(item.changes, cwd);
      if (phase === 'started') return { type: 'tool', id: item.id, title: 'Edit', detail, status: 'running' };
      return { type: 'tool', id: item.id, title: 'Edit', detail, status: item.status === 'completed' ? 'done' : 'error', output: item.status === 'declined' ? 'Declined' : clip((item.changes ?? []).map((change: Json) => change.diff ?? '').join('\n'), 6000) };
    }
    case 'mcpToolCall': {
      const title = `Use ${item.server} ${item.tool}`;
      if (phase === 'started') return { type: 'tool', id: item.id, title, status: 'running' };
      return { type: 'tool', id: item.id, title, status: item.status === 'completed' ? 'done' : 'error', ...(item.error?.message ? { output: String(item.error.message) } : {}) };
    }
    case 'webSearch':
      return { type: 'tool', id: item.id, title: 'Web search', detail: String(item.query ?? ''), status: phase === 'started' ? 'running' : 'done' };
    case 'plan':
      return phase === 'completed' ? { type: 'tool', id: item.id, title: 'Plan', status: 'done', output: String(item.text ?? '') } : undefined;
    default:
      return undefined;
  }
}
const decision = (answer: Answer) => answer.kind !== 'permission' || answer.decision === 'deny' ? 'decline' : answer.decision === 'always' ? 'acceptForSession' : 'accept';

export class CodexAgent implements Agent {
  readonly id = 'codex' as const;
  readonly label = 'Codex';
  private server: CodexServer | undefined;
  private starting: Promise<CodexServer> | undefined;
  private disposed = false;
  private steerTurn: ((input: TurnInput) => Promise<SteerResult>) | undefined;
  async steer(input: TurnInput): Promise<SteerResult> { return this.steerTurn?.(input) ?? 'idle'; }
  private readonly selections = new Map<string, string>();
  private readonly loaded = new Map<string, string | undefined>(); // thread id -> model override
  private models: Promise<{ ids: Set<string>; fallback?: string }> | undefined;

  constructor(private readonly executable: () => string, private readonly model: () => string,
    private readonly launch: (path: string) => Promise<ChildProcessWithoutNullStreams> | ChildProcessWithoutNullStreams = async path => {
      const { file, args } = await launcher(path);
      return spawn(file, [...args, 'app-server'], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env, windowsHide: true, ...(cwd ? { cwd } : {}) });
    }, private readonly cwd?: string) {}

  private find() { return locate(this.executable(), 'Install Codex (https://developers.openai.com/codex/cli) and run "codex login", or set the Jarvis "codexPath" setting.'); }
  async check() { await this.find(); }
  resetConnection() {
    this.server?.dispose(); this.server = undefined;
    this.models = undefined; this.loaded.clear(); this.selections.clear();
  }
  async logout() { await (await this.connect()).request('account/logout', {}); this.resetConnection(); }
  async login(action: AccountAction) {
    action.signal.throwIfAborted();
    const server = await this.connect();
    action.signal.throwIfAborted();
    let loginId: string | undefined;
    let finish!: (error?: Error) => void;
    const completed = new Promise<void>((resolve, reject) => { finish = error => error ? reject(error) : resolve(); });
    // Subscribe before starting: completion may race the start response.
    const off = server.on((method, params) => {
      if (method === 'account/login/completed' && (!loginId || params.loginId === loginId)) finish(params.success ? undefined : new ActionFailure('Codex sign-in did not complete. Try again.'));
      if (method === '$exit') finish(new ActionFailure('Codex closed during sign-in. Try again.'));
    });
    const cancel = () => {
      if (loginId) void server.request('account/login/cancel', { loginId }).catch(() => {});
      finish(new ActionFailure('Sign-in cancelled.'));
    };
    const timer = setTimeout(cancel, 5 * 60_000);
    action.signal.addEventListener('abort', cancel, { once: true });
    completed.catch(() => {});
    try {
      const result = await server.request('account/login/start', { type: 'chatgpt' });
      loginId = result.loginId;
      if (action.signal.aborted) { cancel(); action.signal.throwIfAborted(); }
      const url = typeof result.authUrl === 'string' ? loginLink(result.authUrl) : undefined;
      if (!url) throw new ActionFailure('Update Codex to sign in from Jarvis.');
      action.link(url);
      await completed;
    } finally { clearTimeout(timer); off(); action.signal.removeEventListener('abort', cancel); }
    this.resetConnection();
  }
  async connection() {
    const server = await this.connect();
    const result = await server.request('account/read', { refreshToken: false });
    if (!result.account && result.requiresOpenaiAuth !== false) throw new ActionFailure('Sign in to Codex once with "codex login". Jarvis automatically uses that account.');
    const label = result.account?.type === 'chatgpt' ? `ChatGPT${result.account.planType ? ` · ${result.account.planType}` : ''}` : 'Codex login';
    const limits = await server.request('account/rateLimits/read', {}).catch(() => undefined);
    return { label, ...(limits?.rateLimits ? { usage: codexUsage(limits.rateLimits) } : {}) };
  }

  private async connect(): Promise<CodexServer> {
    if (this.disposed) throw new ActionFailure('This chat is closed.');
    if (this.starting) return this.starting;
    if (this.server?.alive) return this.server;
    this.starting ??= (async () => {
      const server = new CodexServer(await this.launch(await this.find()));
      if (this.disposed) { server.dispose(); throw new ActionFailure('This chat is closed.'); }
      this.server = server;
      await server.request('initialize', { clientInfo: { name: 'jarvis', title: 'Jarvis', version: '0.8.0' }, capabilities: null });
      if (this.disposed) { server.dispose(); throw new ActionFailure('This chat is closed.'); }
      server.notify('initialized');
      this.server = server; this.loaded.clear(); this.selections.clear(); this.models = undefined;
      return server;
    })().catch(error => { this.server?.dispose(); this.server = undefined; throw error; }).finally(() => { this.starting = undefined; });
    return this.starting;
  }
  /** Uses the configured model when the account offers it; otherwise the account default, so a stale config does not break every turn. */
  private async override(server: CodexServer, threadModel: string, configured = this.model()): Promise<string | undefined> {
    if (configured) return configured;
    this.models ??= server.request<{ data: Json[] }>('model/list', {}).then(result => ({
      ids: new Set(result.data.map(model => String(model.model))),
      fallback: (result.data.find(model => model.isDefault) ?? result.data.find(model => !model.hidden))?.model,
    })).catch(() => ({ ids: new Set<string>() }));
    const { ids, fallback } = await this.models;
    return ids.size && !ids.has(threadModel) ? fallback : undefined;
  }

  async catalog(cwd: string): Promise<AgentCatalog> {
    const server = await this.connect();
    const [skills, models, config] = await Promise.all([
      server.request<Json>('skills/list', { cwds: [cwd], forceReload: true }),
      server.request<Json>('model/list', { includeHidden: false }),
      server.request<Json>('config/read', { cwd, includeLayers: false }),
    ]);
    const values: Json[] = models.data ?? [];
    const settings = config.config ?? {};
    const provider = typeof settings.model_provider === 'string' ? settings.model_provider : '';
    const providers = Object.entries(settings.model_providers ?? {}).map(([id, value]) => ({ id, label: String((value as Json).name || id) }));
    if (provider && !providers.some(item => item.id === provider)) providers.unshift({ id: provider, label: provider });
    return { skills: (skills.data ?? []).flatMap((group: Json) => (group.skills ?? []).filter((skill: Json) => skill.enabled !== false)
      .map((skill: Json) => ({ id: String(skill.path), name: String(skill.name), description: String(skill.description ?? ''), path: String(skill.path), scope: String(skill.scope ?? '') }))),
      models: values.filter(model => !model.hidden).map(model => ({ id: String(model.model), label: String(model.displayName || model.model),
        efforts: (model.supportedReasoningEfforts ?? []).map((item: Json) => item.reasoningEffort as Effort) })),
      providers, ...(provider ? { defaultProvider: provider } : {}),
      defaultModel: String(values.some(model => model.model === settings.model) ? settings.model : values.find(model => model.isDefault)?.model || settings.model || ''),
      ...((skills.data ?? []).some((group: Json) => group.errors?.length) ? { problem: 'Some skill files could not be loaded by Codex. Check the CLI skill configuration.' } : {}) };
  }

  async list(cwd: string): Promise<Conversation[]> {
    const server = await this.connect();
    const result = await server.request<{ data: Json[] }>('thread/list', { cwd, limit: 50, sortKey: 'updated_at', sourceKinds: ['cli', 'vscode', 'exec', 'appServer'] });
    return result.data.map(thread => ({ id: thread.id, title: String(thread.name || thread.preview || 'Untitled conversation').replace(/\s+/g, ' ').slice(0, 120), updatedAt: Number(thread.updatedAt) * 1000 }));
  }

  async history(_cwd: string, conversationId: string): Promise<HistoryMessage[]> {
    const server = await this.connect();
    const { thread } = await server.request<{ thread: Json }>('thread/read', { threadId: conversationId, includeTurns: true });
    const messages: HistoryMessage[] = [];
    for (const turn of thread.turns ?? []) for (const item of turn.items ?? []) {
      if (item.type === 'userMessage') messages.push({ role: 'user', text: (item.content ?? []).filter((part: Json) => part.type === 'text').map((part: Json) => part.text).join('\n').replace(PLAN_PREFIX, '') });
      if (item.type === 'agentMessage' && item.text) messages.push({ role: 'assistant', text: item.text });
    }
    return messages.filter(message => message.text.trim());
  }

  /** An ephemeral, read-only thread with low reasoning effort: fast, and never listed with your conversations. */
  async complete(request: Completion, signal: AbortSignal): Promise<string> {
    const server = await this.connect();
    const opened = await server.request<Json>('thread/start', { cwd: request.cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, developerInstructions: request.instructions, ...(request.model ? { model: request.model } : {}), ...(request.provider ? { modelProvider: request.provider } : {}) });
    const threadId = String(opened.thread.id);
    signal.throwIfAborted();
    const model = request.model || (request.provider ? undefined : await this.override(server, String(opened.model ?? ''), ''));
    let turnId: string | undefined;
    let reply = '';
    let off = () => {};
    const finished = new Promise<string>((resolve, reject) => {
      off = server.on((method, params) => {
        if (method === '$exit') { reject(new ActionFailure(String(params.message))); return; }
        if (params.threadId !== threadId) return;
        if (method === 'item/completed' && params.item?.type === 'agentMessage') reply = String(params.item.text ?? '');
        else if (method === 'turn/completed') {
          if (params.turn?.status === 'failed') reject(codexFailure(params.turn.error));
          else resolve(reply);
        }
      });
    });
    const interrupt = () => { if (turnId) void server.request('turn/interrupt', { threadId, turnId }).catch(() => {}); };
    signal.addEventListener('abort', interrupt, { once: true });
    try {
      const response = await server.request<Json>('turn/start', { threadId, cwd: request.cwd, ...(request.provider ? {} : { effort: 'low' }), ...(model ? { model } : {}),
        input: [{ type: 'text', text: request.prompt, text_elements: [] }, ...(request.images ?? []).map(image => ({ type: 'image', url: imageUrl(image) }))] });
      turnId = response.turn?.id;
      if (signal.aborted) interrupt();
      const text = await Promise.race([finished, new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);
      return text;
    } finally {
      off(); signal.removeEventListener('abort', interrupt);
    }
  }

  async run(input: TurnInput, hooks: TurnHooks, signal: AbortSignal): Promise<void> {
    const server = await this.connect();
    const policy = policies[input.mode];
    let threadId = input.conversationId;
    const configured = input.model ?? this.model();
    const selection = JSON.stringify([configured, input.provider ?? '']);
    if (threadId && this.loaded.has(threadId) && this.selections.get(threadId) !== selection) {
      await server.request('thread/unload', { threadId }); this.loaded.delete(threadId);
    }
    const options = { ...(configured ? { model: configured } : {}), ...(input.provider ? { modelProvider: input.provider } : {}) };
    if (!threadId || !this.loaded.has(threadId)) {
      const opened = threadId
        ? await server.request<Json>('thread/resume', { threadId, cwd: input.cwd, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox, excludeTurns: true, ...options })
        : await server.request<Json>('thread/start', { cwd: input.cwd, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox, ...options });
      threadId = String(opened.thread.id);
      this.loaded.set(threadId, input.provider ? undefined : await this.override(server, String(opened.model ?? ''), configured));
      this.selections.set(threadId, selection);
      if (!input.conversationId) hooks.emit({ type: 'session', id: threadId });
    }
    signal.throwIfAborted();
    const model = configured || this.loaded.get(threadId);
    const fileChanges = new Map<string, Json>();
    const started = Date.now();
    let turnId: string | undefined;
    let failure: Json | undefined;
    let ended = false;
    let off = () => {};
    const finished = new Promise<void>((resolve, reject) => {
      off = server.on((method, params) => {
        if (method === '$exit') { reject(new ActionFailure(String(params.message))); return; }
        if (method === 'account/rateLimits/updated') { hooks.emit({ type: 'usage', usage: codexUsage(params.rateLimits ?? {}) }); return; }
        if (params.threadId !== threadId) return;
        if (method === 'thread/tokenUsage/updated') {
          const { total, last, modelContextWindow } = params.tokenUsage ?? {};
          if (total) hooks.emit({ type: 'usage', usage: { inputTokens: total.inputTokens, outputTokens: total.outputTokens,
            cache: promptCache(total.inputTokens, total.cachedInputTokens, total.cacheWriteInputTokens),
            ...(modelContextWindow > 0 && last ? { contextPercent: Math.min(100, 100 * last.totalTokens / modelContextWindow) } : {}) } });
        }
        if (method === 'turn/started') turnId = params.turn?.id;
        else if (method === 'item/agentMessage/delta') hooks.emit({ type: 'text', id: params.itemId, delta: params.delta });
        else if (method === 'item/started' || method === 'item/completed') {
          if (params.item?.type === 'fileChange') fileChanges.set(params.item.id, params.item);
          const event = codexItemEvent(method === 'item/started' ? 'started' : 'completed', params.item ?? {}, input.cwd);
          if (event) hooks.emit(event);
        } else if (method === 'error') {
          if (params.willRetry) hooks.emit({ type: 'status', text: 'Reconnecting…' });
          else failure = params.error ?? {};
        } else if (method === 'turn/completed') {
          ended = true;
          const turn = params.turn ?? {};
          if (turn.status === 'failed') reject(codexFailure(turn.error, failure));
          else resolve();
        }
      });
    });
    const handler: CodexServer['handler'] = async (method, params) => {
      if (params.threadId !== threadId) throw new Error('Unknown thread');
      if (method === 'item/commandExecution/requestApproval') {
        const command = tidyCommand(unwrapCommand(String(params.command ?? '')), input.cwd);
        return { decision: decision(await hooks.ask({ kind: 'permission', title: `Run ${command}`, ...(params.reason ? { detail: String(params.reason) } : {}), canAlways: true }, signal)) };
      }
      if (method === 'item/fileChange/requestApproval') {
        const item = fileChanges.get(params.itemId);
        const diff = clip((item?.changes ?? []).map((change: Json) => change.diff ?? '').join('\n'), 4000);
        return { decision: decision(await hooks.ask({ kind: 'permission', title: `Edit ${relativePaths(item?.changes, input.cwd) || 'files'}`, ...(diff || params.reason ? { detail: diff || String(params.reason) } : {}), canAlways: true }, signal)) };
      }
      if (method === 'item/tool/requestUserInput') {
        const questions: Json[] = params.questions ?? [];
        const answer = await hooks.ask({ kind: 'questions', questions: questions.map(item => ({ question: String(item.question), ...(item.header ? { header: String(item.header) } : {}), options: item.options ?? [], multiSelect: false })) }, signal);
        return { answers: Object.fromEntries(questions.map((item, index) => [item.id, { answers: answer.kind === 'questions' && answer.answers[index] ? [answer.answers[index]] : [] }])) };
      }
      if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null };
      throw new Error(`Jarvis does not support ${method}`);
    };
    server.handler = handler;
    const steer = async (update: TurnInput): Promise<SteerResult> => {
      if (ended || signal.aborted || !turnId) return 'idle';
      try {
        await server.request('turn/steer', { threadId, expectedTurnId: turnId, input: userInput({ ...update, mode: input.mode }) });
        return 'sent';
      } catch (error) {
        if (error instanceof RpcFailure && (error.code === -32601 || /unknown (?:method|request)|method (?:not found|not supported)/i.test(error.message))) return 'unavailable';
        if (error instanceof RpcFailure && (ended || /no active turn|expected.?turn.?id|turn.*(?:mismatch|not active)/i.test(error.message))) return 'idle';
        throw error;
      }
    };
    this.steerTurn = steer;
    const interrupt = () => { if (turnId) void server.request('turn/interrupt', { threadId, turnId }).catch(() => {}); };
    signal.addEventListener('abort', interrupt, { once: true });
    try {
      const response = await server.request<Json>('turn/start', {
        threadId, cwd: input.cwd, ...(input.effort ? { effort: input.effort } : {}), approvalPolicy: policy.approvalPolicy, sandboxPolicy: policy.sandboxPolicy, ...(model ? { model } : {}),
        input: userInput(input),
      });
      turnId ??= response.turn?.id;
      if (signal.aborted) interrupt();
      await finished;
      if (!signal.aborted) hooks.emit({ type: 'done', summary: elapsed(Date.now() - started) });
    } finally {
      ended = true;
      if (this.steerTurn === steer) this.steerTurn = undefined;
      // A stopped turn can finish after the next one started; leave the newer turn's handler in place.
      off(); if (server.handler === handler) server.handler = undefined;
      signal.removeEventListener('abort', interrupt);
    }
  }
  dispose() { this.disposed = true; this.server?.dispose(); this.server = undefined; }
}
