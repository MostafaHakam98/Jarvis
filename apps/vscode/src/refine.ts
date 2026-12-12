import type { Agent, AgentId, HistoryMessage, ImageInput, Mode } from './agents/types.js';
import { clip } from './agents/types.js';

/** off: send as written. auto: enhance, then send. review: enhance, then let the user edit or choose before sending. */
export type RefineMode = 'off' | 'auto' | 'review';
export interface RefineInput {
  text: string; voice: boolean; executor: AgentId; mode: Mode; cwd: string; workspace: string;
  attachments: { label: string; content: string; image?: ImageInput }[]; recent: HistoryMessage[];
}
export interface Refined { text: string; by: string }
export interface Refiner {
  readonly mode: RefineMode;
  /** After this long the request is sent as written. */
  readonly timeoutMs?: number;
  refine(input: RefineInput, signal: AbortSignal): Promise<Refined>;
}
export interface RefineSettings { mode: RefineMode; agent: AgentId | 'same'; model: string; provider?: string }

const names: Record<AgentId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

/** Short replies ("yes", "go on"), slash commands and shell escapes are sent untouched. */
export function worthRefining(text: string): boolean {
  const trimmed = text.trim();
  return !/^[/!$]/.test(trimmed) && trimmed.split(/\s+/).length >= 4;
}

export function refineInstructions(executor: AgentId, workspace: string): string {
  return `You turn a developer's raw request into the prompt they would have written for a coding agent if they had time to polish it. The prompt goes to ${names[executor]}, an autonomous coding agent working in the repository "${workspace}" with full tool access. You do not do the task and you cannot see the code.

Rules:
- Preserve intent exactly. Keep every constraint, negation ("don't", "without", "only"), file path, identifier, command, number and quoted text verbatim.
- Apply self-corrections ("use X, actually Y" means Y) and drop filler, repetition and false starts. Spoken requests are speech transcripts: fix a mis-heard technical term only when the intended term is obvious. In Arabic transcripts, English words are often spelled in Arabic letters ("ربو" is "repo", "البايبلاين" is "the pipeline"); write them in English.
- Never invent requirements, files, acceptance criteria or facts about the codebase, and do not speculate about intent beyond what was said. Leave unspecified details to the agent, or tell it to check the code first.
- Make it actionable: the goal first, then relevant context and constraints, then what a finished result looks like (for code changes: verify with the relevant tests or build, and summarise what changed). Keep that last part generic unless the user was specific.
- Resolve "this", "that file" or "like before" from the recent conversation and attachments. Refer to attachments by their labels; they are sent along with your prompt.
- Images are attached to this request and will also reach the executing agent. Preserve all image references and requests to inspect them. Never claim an attachment is missing or invent details you cannot see.
- Match length to the request: a one-line ask stays short. Use a short bullet list only for several distinct requirements. No headings, preamble or sign-off.
- Write in English. If the user wrote or spoke another language, end with one line asking the agent to reply in that language (name the dialect, for example Egyptian Arabic) and keep code terms in English.
- In plan-only mode, ask for an investigation and a plan, not changes.

Reply with only the finished prompt. Never answer the request, never ask questions, never wrap it in quotes or code fences.`;
}

export function refineRequest(input: RefineInput): string {
  const parts: string[] = [];
  if (input.recent.length) parts.push(`Recent conversation, oldest first:\n${input.recent.map(item => `${item.role === 'user' ? 'User' : 'Agent'}: ${clip(item.text.replace(/\s+/g, ' '), 600)}`).join('\n')}`);
  if (input.attachments.length) parts.push(`Attached context:\n${input.attachments.map(item => `- ${item.label}${item.content ? `\n${clip(item.content, 1500)}` : ''}`).join('\n')}`);
  parts.push(`Mode: ${input.mode === 'plan' ? 'plan only, no changes' : 'may change files'}. Input: ${input.voice ? 'spoken (speech transcript)' : 'typed'}.`);
  parts.push(`Request:\n<<<\n${input.text}\n>>>`);
  return parts.join('\n\n');
}

/** Models sometimes wrap the prompt anyway; unwrap it. */
export function cleanRefined(output: string): string {
  let text = output.trim();
  const fenced = /^(```|~~~)[\w-]*\n([\s\S]*?)\n\1$/.exec(text);
  if (fenced) text = fenced[2]!.trim();
  text = text.replace(/^(?:refined |enhanced |improved )?prompt:\s*/i, '').replace(/^<<<\s*|\s*>>>$/g, '').trim();
  if (/^(["“])[\s\S]*["”]$/.test(text)) text = text.slice(1, -1).trim();
  return text;
}

/** What the executing agent receives: the enhanced prompt, plus the original words so nothing the user said is lost. */
export function brief(refined: string, original: string): string {
  return refined.trim() === original.trim() ? original : `${refined}\n\n---\nOriginal request, verbatim, for reference: ${original}`;
}

/** Enhances prompts with one of the user's own agents, so it uses their existing login and needs no extra key. */
export class AgentRefiner implements Refiner {
  constructor(private readonly agents: Record<AgentId, Agent>, private readonly settings: () => RefineSettings) {}
  get mode() { return this.settings().mode; }
  /** "Claude · sonnet" */
  label(executor: AgentId): string {
    const { agent, model, provider } = this.resolve(executor);
    return `${agent.label}${provider ? ` · ${provider}` : ''}${model ? ` · ${model}` : ''}`;
  }
  private resolve(executor: AgentId, fallback = false) {
    const settings = this.settings();
    const chosen = fallback || settings.agent === 'same' ? executor : settings.agent;
    const model = fallback && settings.agent !== executor && settings.agent !== 'same' ? '' : settings.model || (chosen === 'claude' ? 'sonnet' : '');
    const provider = chosen === 'codex' && (!fallback || settings.agent === executor || settings.agent === 'same') ? settings.provider ?? '' : '';
    return { agent: this.agents[chosen], model, provider };
  }
  async refine(input: RefineInput, signal: AbortSignal): Promise<Refined> {
    let { agent, model, provider } = this.resolve(input.executor);
    try { await agent.check(); } catch { ({ agent, model, provider } = this.resolve(input.executor, true)); }
    const images = input.attachments.flatMap(item => item.image ? [item.image] : []);
    const reply = await agent.complete({ instructions: refineInstructions(input.executor, input.workspace), prompt: refineRequest(input), cwd: input.cwd, ...(images.length ? { images } : {}), ...(provider ? { provider } : {}), ...(model ? { model } : {}) }, signal);
    const text = cleanRefined(reply);
    if (!text) throw new Error(`${agent.label} returned an empty prompt.`);
    return { text, by: `${agent.label}${provider ? ` · ${provider}` : ''}${model ? ` · ${model}` : ''}` };
  }
}
