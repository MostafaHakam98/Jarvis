import { findHandoffs, handoffMarkdown } from './catchup/handoff.js';

/**
 * What the next agent needs when it takes a conversation over: a budgeted brief instead of a replay. Agents share the
 * workspace, so files carry the work itself; the brief carries intent and the latest state. Tool output, thinking and
 * worker chatter are left out.
 */
export interface BriefMessage { role: 'user' | 'assistant'; text: string }
export interface BriefInput {
  /** Who had the conversation ("Codex"); for a returning agent, who handled it meanwhile ("Codex and Claude"). */
  from: string;
  said: BriefMessage[];
  /** Files edited in the part being handed over, newest last. */
  files?: string[];
  /** Characters the brief may use, about four per token. */
  budget?: number;
  /** The agent returns to its own session: only what happened since it left. */
  returning?: boolean;
}
export interface Brief { text: string; tokens: number; fullTokens: number; included: number; omitted: number }

export const BRIEF_BUDGET = 6_000;
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
const clipEnd = (text: string, max: number) => {
  const flat = text.replace(/\n{3,}/g, '\n\n').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).trimEnd()} …`;
};
/** A long reply's opening states the answer and its end states the outcome; the middle is usually detail. */
const clipMiddle = (text: string, max: number) => {
  const flat = text.replace(/\n{3,}/g, '\n\n').trim();
  if (flat.length <= max) return flat;
  const head = Math.floor(max * 0.6);
  return `${flat.slice(0, head).trimEnd()}\n[…]\n${flat.slice(flat.length - (max - head)).trimStart()}`;
};

export function handoffBrief(input: BriefInput): Brief {
  const budget = Math.max(0, Math.floor(input.budget ?? BRIEF_BUDGET));
  const said = input.said.filter(message => message.text.trim());
  const full = said.map(message => message.text).join('\n\n');
  const from = clipEnd(input.from, 100);
  const header = input.returning
    ? `Jarvis handoff: you are back in this conversation. While you were away, ${from} worked in this same folder; their changes are already in the files.`
    : `Jarvis handoff: you are taking over a conversation the user had with ${from} in this same folder; their changes are already in the files.`;
  const parts = [header];
  const receipt = [...said].reverse().map(message => message.role === 'assistant' ? findHandoffs(message.text).at(-1)?.handoff : undefined).find(Boolean);
  if (receipt) parts.push(`Latest task receipt:\n${clipMiddle(handoffMarkdown(receipt), Math.min(1200, Math.floor(budget / 5)))}`);
  const files = [...new Set(input.files ?? [])].slice(-12);
  if (files.length) parts.push(`Files edited: ${clipEnd(files.join(', '), Math.min(600, Math.floor(budget / 10)))}`);
  // Keep the original task even after its messages no longer fit in the recent window.
  if (said.length > 2 && said[0]?.role === 'user' && !input.returning) parts.push(`Original task: ${clipMiddle(said[0].text, Math.min(1200, Math.floor(budget / 5)))}`);
  const picked: string[] = [];
  const label = 'Latest messages, oldest first:';
  // Reserve room for separators and the omission notice as well as the fixed context.
  let available = budget - parts.join('\n\n').length - label.length - 180;
  let index = said.length - 1;
  for (; index >= 0 && available > 40; index--) {
    const message = said[index]!;
    const prefix = message.role === 'user' ? 'User: ' : `${from}: `;
    const max = Math.min(message.role === 'user' ? 1800 : 1400, available - prefix.length - 12);
    const line = prefix + clipMiddle(message.text, max);
    picked.unshift(line); available -= line.length + 2;
  }
  const omitted = index + 1;
  const text = [...parts, picked.length ? `${label}\n\n${picked.join('\n\n')}` : '',
    omitted ? `(${omitted} earlier messages omitted to save tokens. Check the workspace and task receipt for details.)` : ''].filter(Boolean).join('\n\n').slice(0, budget);
  return { text, tokens: estimateTokens(text), fullTokens: estimateTokens(full), included: picked.length, omitted };
}

/** "1.2k" */
export const tokenCount = (tokens: number) => tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}k` : String(tokens);
