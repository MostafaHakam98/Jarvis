import type { PromptCache, UsageWindow } from './types.js';

/** null explicitly clears an older cache report when this provider cannot supply valid counts. */
export function promptCache(inputTokens: unknown, readTokens: unknown, writeTokens?: unknown): PromptCache | null {
  const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  if (!count(inputTokens) || inputTokens === 0 || !count(readTokens) || readTokens > inputTokens) return null;
  return { inputTokens, readTokens, ...(count(writeTokens) && writeTokens <= inputTokens - readTokens ? { writeTokens } : {}) };
}

export function usageWindow(label: string, percent: unknown, resetsAt?: unknown): UsageWindow[] {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return [];
  return [{ label, usedPercent: Math.min(100, Math.max(0, percent)), ...(typeof resetsAt === 'number' && Number.isFinite(resetsAt) ? { resetsAt } : {}) }];
}
/** Jarvis reads the opening prose of each message aloud, so ask for messages that sound right when spoken. */
export const VOICE_PREFIX = 'Voice conversation: your messages are read aloud. Talk like a colleague on a call, in the language the user speaks (Egyptian Arabic if they speak it), keeping technical terms in English. Before using tools, say in one short sentence what you are about to check. Open your final answer with one to three short spoken sentences in plain words, with no markdown, file paths or code. Put details such as code, tables or lists after that: they stay on screen and are not read aloud.\n\n';
/** 41s, 3m 12s, 3h 55m. */
export function elapsed(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
}
