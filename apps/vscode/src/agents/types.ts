import { ActionFailure } from '@jarvis/audio/errors';

/** The provider refused the turn because a plan, quota or rate limit is used up. resetsAt: epoch ms, when known. */
export class UsageLimitReached extends ActionFailure {
  constructor(message: string, readonly resetsAt?: number) { super(message); }
}
/** The provider refused because this login is missing, expired or revoked. Another signed-in account can continue. */
export class SignInRequired extends ActionFailure {}
/** Provider wording for a used-up plan or quota, as opposed to an outage or a login problem. */
export const LIMIT_TEXT = /rate.?limit|usage limit|limit reached|hit your (?:[\w-]+ )?limit|quota|resource.?exhausted|exhausted your|\b429\b/i;

export const AGENT_IDS = ['claude', 'codex', 'antigravity'] as const;
export type AgentId = typeof AGENT_IDS[number];
export const AGENT_NAMES: Record<AgentId, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
/** Antigravity replaced Gemini. Saved chats, routines, missions and Autopilots may still name 'gemini': read them as Antigravity. */
export function currentAgent<T>(value: T): T | 'antigravity' { return value === 'gemini' ? 'antigravity' : value; }
/** Gemini session IDs belong to a different CLI; retain the transcript and queued work, but start a new session. */
export function currentAgentState(value: unknown): unknown {
  return value && typeof value === 'object' && 'agent' in value && value.agent === 'gemini'
    ? { ...value, agent: 'antigravity', conversation: undefined } : value;
}
export interface AccountAction { signal: AbortSignal; link(url: string): void }
export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
/**
 * A skill as the composer offers it. path: its SKILL.md, when known. native: the agent's own CLI loads it. shared: Jarvis
 * found it in a shared skill folder and supplies it to agents whose CLI does not (see shared-layer.ts). agents: which
 * CLIs load it natively.
 */
export interface SkillChoice { id: string; name: string; description: string; path?: string; scope?: string; shared?: boolean; agents?: AgentId[] }
/**
 * One model, whatever reasoning effort it runs at. group: the section of the model list ("Gemini", "Claude", "GPT").
 * variants: CLIs that publish each effort as its own model id (Antigravity) map an effort to that id; Jarvis shows one
 * model plus an effort setting. defaultEffort: what the CLI uses when Default is chosen. quota: the plan limit it draws on.
 */
export interface ModelChoice { id: string; label: string; efforts: Effort[]; aliases?: string[]; group?: string; variants?: Partial<Record<Effort, string>>; defaultEffort?: Effort; quota?: string }
export interface AgentCatalog {
  skills: SkillChoice[]; models: ModelChoice[]; providers: { id: string; label: string }[];
  defaultModel?: string; defaultProvider?: string; problem?: string;
}
export type SubagentMode = 'auto' | 'off';
/**
 * instructions: the Jarvis shared layer for this agent (handoff convention and Jarvis context). Constant for a session, so
 * it is sent at system level (Claude system prompt, Codex developer instructions, Antigravity ACP system prompt) where it
 * stays in the provider's prompt cache instead of being repeated in every message.
 */
/**
 * outputSchema: a JSON Schema the turn's final reply should follow (a mission step's result). Adapters whose installed CLI
 * can constrain output apply it (Claude Code's --json-schema, Codex's turn/start outputSchema) and end the turn with the
 * JSON as the last reply; others ignore it. It never changes the turn's permission mode, sandbox or approval policy.
 */
export interface RunOptions { model?: string; provider?: string; effort?: Effort; skills?: SkillChoice[]; subagents?: SubagentMode; instructions?: string; outputSchema?: Record<string, unknown> }
/** ask: approve each change. auto: edits in the workspace run without asking. full: nothing needs approval. plan: read and propose only. */
export type Mode = 'ask' | 'auto' | 'full' | 'plan';

export interface Conversation { id: string; title: string; updatedAt: number }
/** id: the provider's id for a user prompt, when it has one: what `branch` needs to edit that prompt later. */
export interface HistoryMessage { role: 'user' | 'assistant'; text: string; id?: string }
export interface ImageInput { mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; base64: string }
export interface UsageWindow { label: string; usedPercent: number; resetsAt?: number }
/** Counts from the same provider report; inputTokens includes reads and writes. */
export interface PromptCache { inputTokens: number; readTokens: number; writeTokens?: number }
export interface Usage { windows?: UsageWindow[]; inputTokens?: number; outputTokens?: number; contextPercent?: number; costUsd?: number; cache?: PromptCache | null }
export interface Connection { label: string; usage?: Usage }

export interface Question { question: string; header?: string; options: { label: string; description?: string }[]; multiSelect: boolean }
/** Something the agent needs from the user before it can continue. */
export type Ask =
  | { kind: 'permission'; title: string; detail?: string; canAlways: boolean }
  | { kind: 'plan'; plan: string }
  | { kind: 'questions'; questions: Question[] }
  /** Review an enhanced prompt before it is sent. */
  | { kind: 'refine'; original: string; refined: string; by: string };
export type Answer =
  | { kind: 'permission'; decision: 'allow' | 'always' | 'deny' }
  | { kind: 'plan'; approve: boolean }
  | { kind: 'questions'; answers: string[] }
  | { kind: 'refine'; send: 'refined' | 'original' | 'cancel'; text?: string | undefined };

export type ToolStatus = 'running' | 'done' | 'error';
export type WorkerStatus = 'running' | 'done' | 'error' | 'stopped' | 'unknown';
export type AgentEvent = (
  | { type: 'worker'; id: string; label: string; parentId?: string; status: WorkerStatus; prompt?: string; result?: string }
  | { type: 'session'; id: string }
  | { type: 'text'; id: string; delta: string }
  | { type: 'textDone'; id: string; text: string }
  /** Provider-visible thinking or reasoning summary, kept separate from the answer. */
  | { type: 'thinking'; id: string; delta: string }
  | { type: 'thinkingDone'; id: string; text: string }
  /** Tool updates are merged by id: a later event may only carry status/output. fullDetail: the unshortened detail (full paths), for the tooltip. */
  | { type: 'tool'; id: string; title?: string; detail?: string; fullDetail?: string; status: ToolStatus; output?: string }
  | { type: 'status'; text: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; summary?: string }
  /** The provider's id for the prompt that started this turn, so the prompt can be edited and branched later. */
  | { type: 'prompt'; id: string }
  /**
   * Work the agent left running in the background, as a full set (replace, do not merge). While it is not empty after a
   * reply, the turn stays open: the agent continues by itself when that work finishes.
   */
  | { type: 'background'; tasks: { id: string; label: string }[] }
) & { workerId?: string };

/** unattended: a full-mode Autopilot turn; every permission request goes to the host, which applies Jarvis's refusal list. */
export interface TurnInput extends RunOptions { text: string; mode: Mode; cwd: string; conversationId?: string; images?: ImageInput[]; voice?: boolean; unattended?: boolean }
export interface Completion { instructions: string; prompt: string; cwd: string; model?: string; provider?: string; images?: ImageInput[] }
export interface TurnHooks {
  emit(event: AgentEvent): void;
  ask(ask: Ask, signal: AbortSignal): Promise<Answer>;
}
/** sent: accepted into the active turn. resume: interrupted cleanly; continue in the same session. */
export type SteerResult = 'sent' | 'resume' | 'idle' | 'unavailable';
export interface Agent {
  readonly id: AgentId;
  readonly label: string;
  /** Resolves the CLI. Rejects with an ActionFailure explaining how to install or configure it. */
  check(): Promise<void>;
  connection?(): Promise<Connection>;
  login?(action: AccountAction): Promise<void>;
  logout?(): Promise<void>;
  /** Drop cached account/model state after another pane changes the shared login. */
  resetConnection?(): void;
  catalog?(cwd: string): Promise<AgentCatalog>;
  list(cwd: string): Promise<Conversation[]>;
  history(cwd: string, conversationId: string): Promise<HistoryMessage[]>;
  run(input: TurnInput, hooks: TurnHooks, signal: AbortSignal): Promise<void>;
  /** Never starts a second, concurrent run. The caller owns queue fallback and same-session continuation. */
  steer?(input: TurnInput): Promise<SteerResult>;
  /**
   * Copies the conversation up to, not including, the prompt with this id into a new conversation and returns its id;
   * undefined when nothing came before that prompt. The original conversation is left as it was.
   */
  branch?(cwd: string, conversationId: string, promptId: string): Promise<string | undefined>;
  /** One tool-less reply that is not saved as a conversation. Used to enhance prompts. */
  complete(request: Completion, signal: AbortSignal): Promise<string>;
  dispose(): void;
}

/** Commands read better without the workspace path: `cd /work/src && ls /work/a.ts` becomes `cd src && ls a.ts`. */
export function tidyCommand(command: string, cwd: string): string {
  let tidy = command.trim();
  if (!cwd) return tidy;
  tidy = tidy.replace(new RegExp(`^cd ['"]?${cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?\\s*(&&|;)\\s*`), '');
  return tidy.split(`${cwd}/`).join('').split(cwd).join('.');
}
export const clip = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max)}\n… (${text.length - max} more characters)`;
