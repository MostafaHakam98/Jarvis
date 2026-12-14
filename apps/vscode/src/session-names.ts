import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { ActionFailure } from '@jarvis/audio/errors';
import type { AgentId } from './agents/types.js';

const MAX_AUTO_TITLE = 56;
export const MAX_SESSION_TITLE = 80;
const MAX_STORED_NAMES = 500;

const ENTRY_SCHEMA = z.object({
  title: z.string().min(1).max(MAX_SESSION_TITLE),
  manual: z.boolean().optional(),
  updatedAt: z.number().finite(),
});
const STORE_SCHEMA = z.object({
  version: z.literal(1),
  names: z.record(z.string().min(1).max(240), ENTRY_SCHEMA),
});
export type StoredSessionName = z.infer<typeof ENTRY_SCHEMA>;

const FILLER_PATTERNS: RegExp[] = [
  /^(?:hey|hi|hello|yo)\s+(?:jarvis\b[,:!.\s-]*)/i,
  /^(?:jarvis)[,:!.\s]+/i,
  /^(?:hey|hi|hello|okay|ok|alright|well|so|um|uh|also|actually|wait)[,:.\s]+/i,
  /^continue(?:\s+(?:from here|with this|please))?[,:.\s]+/i,
  /^i\s+have\s+(?:a\s+(?:number\s+of|few|couple\s+of|quick)|some|several)\s+(?:comments?|questions?|things?|issues?|ideas?|requests?|updates?|notes?)(?:\s+(?:for you|to share|here))?[,:.\s]+/i,
  /^(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:help\s+me\s+)?(?:to\s+)?/i,
  /^please\s+(?:help\s+me\s+)?(?:to\s+)?/i,
  /^(?:i\s+(?:want|need|would\s+like)\s+(?:you\s+)?to\s+|let['’]s\s+|go\s+ahead\s+and\s+|help\s+me\s+(?:to\s+)?)/i,
];

const trailingPunctuation = (text: string) => text.replace(/[\s,;:!?.-]+$/, '').trim();

/** Keeps file paths and camelCase identifiers intact while capitalizing normal sentence starts. */
function formatLead(text: string): string {
  if (!text) return text;
  const firstToken = text.split(/\s+/, 1)[0] ?? '';
  if (/[./\\:_]/.test(firstToken) || /^[a-z]+[A-Z]/.test(firstToken)) return text;
  if (/^[a-z]/.test(text)) return text[0]!.toUpperCase() + text.slice(1);
  return text;
}

/** Cuts on a word boundary so titles never end mid-word unless a single token exceeds the cap. */
function clipWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max - 1);
  const boundary = slice.lastIndexOf(' ');
  const cut = boundary >= Math.floor(max * 0.45) ? slice.slice(0, boundary) : slice;
  return `${trailingPunctuation(cut) || slice.trimEnd()}…`;
}

function distillClause(raw: string): string {
  // Drop fenced code blocks when prose surrounds them; keep their first line if code was the whole prompt.
  const withoutFences = raw.replace(/```[\s\S]*?```/g, ' ').replace(/~~~[\s\S]*?~~~/g, ' ');
  let text = (withoutFences.trim() ? withoutFences : raw.replace(/^(?:```|~~~)[\w-]*\s*/gm, '').replace(/^(?:```|~~~)\s*$/gm, ''))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s+)+/gm, '')
    .replace(/\r?\n+/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();

  for (let pass = 0; pass < 5; pass++) {
    let changed = false;
    for (const pattern of FILLER_PATTERNS) {
      const next = text.replace(pattern, '').trim();
      if (next !== text && next.length >= 4) { text = next; changed = true; }
    }
    if (!changed) break;
  }

  if (text.length > MAX_AUTO_TITLE) {
    // Prefer the first substantive clause over truncating through multiple unrelated remarks.
    const segments = text.split(/(?<=[.!?])\s+|;\s+|\s+-\s+|\s+,\s+/).map(part => part.trim()).filter(Boolean);
    const clause = segments.find(part => part.length >= 12);
    if (clause && clause.length < text.length) text = clause;
    if (text.length > MAX_AUTO_TITLE) {
      const commaParts = text.split(/,\s+/).map(part => part.trim()).filter(Boolean);
      const firstComma = commaParts[0] ?? '';
      if (firstComma.length >= 14 && firstComma.length <= MAX_AUTO_TITLE) text = firstComma;
    }
  }

  text = trailingPunctuation(text);
  return formatLead(clipWords(text, MAX_AUTO_TITLE));
}

function formatSkillName(name: string): string {
  const words = name.replace(/^\/+/, '').replace(/[-_:]+/g, ' ').trim();
  if (!words) return '';
  return /^[a-z]/.test(words) ? words[0]!.toUpperCase() + words.slice(1) : words;
}

/**
 * Turns a raw user prompt (and optional attachment names) into a concise, readable Jarvis session name.
 * Zero-token and instant, works identically across Claude, Codex and Antigravity.
 */
export function smartSessionTitle(prompt: string, attachments: string[] = []): string {
  const trimmed = prompt.trim();
  if (!trimmed) {
    const names = attachments.map(item => basename(item.trim())).filter(Boolean);
    if (!names.length) return 'New conversation';
    return clipWords(names.length === 1 ? `Review ${names[0]}` : `Review ${names[0]} (+${names.length - 1} more)`, MAX_AUTO_TITLE);
  }

  const slash = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (slash) {
    const skill = formatSkillName(slash[1]!);
    const rest = slash[2] ? distillClause(slash[2]) : '';
    if (skill && rest) return clipWords(`${skill}: ${rest}`, MAX_AUTO_TITLE);
    if (skill) return clipWords(skill, MAX_AUTO_TITLE);
  }

  const distilled = distillClause(trimmed);
  if (distilled) return distilled;
  return formatLead(clipWords(trimmed.replace(/\s+/g, ' '), MAX_AUTO_TITLE)) || 'New conversation';
}

/** Validates a manual session rename entered by the user. */
export function cleanSessionTitle(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) throw new ActionFailure('Enter a name for this session.');
  return cleaned.slice(0, MAX_SESSION_TITLE);
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Per-workspace Jarvis session name registry. Maps archive IDs and native provider session IDs
 * (`claude:<id>`, `codex:<id>`, `antigravity:<id>`) to Jarvis names so switching agents or reopening
 * sessions keeps one consistent, readable name instead of the provider's raw first prompt.
 */
export class SessionNameStore {
  private readonly file: string;
  private cache: Record<string, StoredSessionName> | undefined;

  constructor(storage: string, workspace: string) {
    this.file = join(storage, 'session-names', `${sha256(workspace)}.json`);
  }

  private load(): Record<string, StoredSessionName> {
    if (this.cache) return this.cache;
    try {
      const parsed = STORE_SCHEMA.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      this.cache = { ...parsed.names };
    } catch {
      this.cache = {};
    }
    return this.cache;
  }

  private flush(names: Record<string, StoredSessionName>) {
    const entries = Object.entries(names);
    if (entries.length > MAX_STORED_NAMES) {
      // Keep manually named sessions first, then newest automatic names.
      entries.sort((a, b) => Number(!!b[1].manual) - Number(!!a[1].manual) || b[1].updatedAt - a[1].updatedAt);
      names = Object.fromEntries(entries.slice(0, MAX_STORED_NAMES));
      this.cache = names;
    }
    try {
      mkdirSync(join(this.file, '..'), { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${randomUUID()}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, names }), { mode: 0o600 });
      renameSync(temp, this.file);
    } catch { /* Non-fatal: in-memory names stay usable even if storage is read-only. */ }
  }

  getArchive(archiveId: string): StoredSessionName | undefined {
    return this.load()[`archive:${archiveId}`];
  }

  getSession(agent: AgentId, sessionId: string): StoredSessionName | undefined {
    return this.load()[`${agent}:${sessionId}`];
  }

  /** Associates one or more keys (archive and/or provider sessions) with a Jarvis title. */
  remember(keys: string[], title: string, manual = false) {
    const clean = title.replace(/\s+/g, ' ').trim().slice(0, MAX_SESSION_TITLE);
    if (!clean || !keys.length) return;
    const names = this.load();
    let changed = false;
    const now = Date.now();
    for (const key of new Set(keys.filter(Boolean))) {
      const existing = names[key];
      if (!manual && existing?.manual) continue;
      if (existing && existing.title === clean && Boolean(existing.manual) === manual) continue;
      names[key] = { title: clean, ...(manual ? { manual: true } : {}), updatedAt: now };
      changed = true;
    }
    if (changed) this.flush(names);
  }

  /**
   * Resolves the title shown in the conversation menu for a provider session:
   * Jarvis's stored name if known, otherwise a smart cleaned title from the provider's raw title.
   */
  displayFor(agent: AgentId, sessionId: string, providerTitle: string): { title: string; manual: boolean } {
    const stored = this.getSession(agent, sessionId);
    if (stored) return { title: stored.title, manual: !!stored.manual };
    return { title: smartSessionTitle(providerTitle), manual: false };
  }
}
