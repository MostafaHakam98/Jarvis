import { summarizeChat, type ChatSummary } from './dashboard.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ActionFailure } from '@jarvis/audio/errors';
import type { Entry } from './chat.js';
import { AnswerSchema } from './protocol.js';
import { currentAgent, currentAgentState } from './agents/types.js';
import { chatStoreDirectory } from './workspace-stores.js';

const text = z.string().max(200_000);
const question = z.object({ question: text, header: z.string().optional(), options: z.array(z.object({ label: text, description: text.optional() })).max(100), multiSelect: z.boolean() });
const ask = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('permission'), title: text, detail: text.optional(), canAlways: z.boolean() }),
  z.object({ kind: z.literal('plan'), plan: text }),
  z.object({ kind: z.literal('questions'), questions: z.array(question).max(10) }),
  z.object({ kind: z.literal('refine'), original: text, refined: text, by: text }),
]);
const id = z.string().min(1).max(200);
const ownership = { workerId: id.optional() };
const entry = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('worker'), id, label: text, parentId: id.optional(), status: z.enum(['running', 'done', 'error', 'stopped', 'unknown']), prompt: text.optional(), result: text.optional() }),
  z.object({ kind: z.literal('user'), id, text, attachments: z.array(z.string()).max(10), history: z.boolean().optional(), refined: text.optional(), refinedBy: text.optional(), via: z.string().max(80).optional(), voice: z.boolean().optional() }),
  z.object({ kind: z.literal('assistant'), id, text, history: z.boolean().optional(), ...ownership }),
  z.object({ kind: z.literal('thinking'), id, text, ...ownership }),
  z.object({ kind: z.literal('tool'), id, title: text, detail: text.optional(), status: z.enum(['running', 'done', 'error']), output: text.optional(), ...ownership }),
  z.object({ kind: z.literal('ask'), id, ask, state: z.enum(['pending', 'answered', 'expired']), answer: AnswerSchema.optional() }),
  z.object({ kind: z.literal('notice'), id, text, tone: z.enum(['info', 'error']) }),
  z.object({ kind: z.literal('done'), id, text }),
  z.object({ kind: z.literal('divider'), id, text }),
]);
const snapshot = z.preprocess(currentAgentState, z.object({
  format: z.literal('jarvis-chat'), version: z.literal(1), id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  title: z.string().max(200), workspace: z.string().max(4000), agent: z.enum(['claude', 'codex', 'antigravity']),
  updatedAt: z.number().finite(), source: z.preprocess(currentAgent, z.enum(['jarvis', 'claude', 'codex', 'antigravity'])),
  conversation: z.object({ id: z.string(), title: z.string() }).optional(), entries: z.array(entry).max(100_000),
}));
/** A saved chat archive, as HistoryStore reads it; moving a store validates each archive with it. */
export const HistorySnapshotSchema = snapshot;
export type HistorySnapshot = z.infer<typeof snapshot>;
export type HistoryItem = Pick<HistorySnapshot, 'id' | 'title' | 'agent' | 'updatedAt' | 'source'> & { messages: number };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const MAX_HISTORY_BYTES = 20 * 1024 * 1024;

/** No live approvals or tools survive a restart/import; they require a new agent turn. */
export function inactiveEntries(entries: Entry[]): Entry[] {
  return entries.map(item => item.kind === 'ask' && item.state === 'pending' ? { ...item, state: 'expired' }
    : item.kind === 'worker' && item.status === 'running' ? { ...item, status: 'unknown' }
    : item.kind === 'tool' && item.status === 'running' ? { ...item, status: 'error', output: 'Interrupted before completion.' } : item);
}

/** One atomic file per chat under `<storage>/chats/<workspace hash>`, isolated by workspace. Writes coalesce while tokens stream. */
export class HistoryStore {
  private readonly directory: string;
  private readonly pending = new Map<string, HistorySnapshot>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(storage: string, workspace: string, private readonly problem: (text: string) => void = () => {}) {
    this.directory = chatStoreDirectory(storage, workspace);
  }
  save(value: HistorySnapshot) {
    this.pending.set(value.id, { ...value, entries: [...value.entries] });
    this.timer ??= setTimeout(() => { this.timer = undefined; this.flush(); }, 500);
    this.timer.unref?.();
  }
  flush() {
    clearTimeout(this.timer); this.timer = undefined;
    for (const [key, value] of this.pending) {
      try {
        const parsed = snapshot.parse(value);
        const bytes = JSON.stringify(parsed);
        if (Buffer.byteLength(bytes) > MAX_HISTORY_BYTES) throw new Error('Chat archive exceeds 20 MB.');
        mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        const destination = join(this.directory, `${parsed.id}.json`);
        const temporary = `${destination}.${randomUUID()}.tmp`;
        writeFileSync(temporary, bytes, { mode: 0o600 });
        renameSync(temporary, destination);
        this.pending.delete(key);
      } catch (error) { this.problem(`Could not save chat history: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  get(key: string): HistorySnapshot | undefined {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(key)) return;
    if (this.pending.has(key)) return structuredClone(this.pending.get(key)!);
    try {
      const path = join(this.directory, `${key}.json`);
      if (statSync(path).size > MAX_HISTORY_BYTES) return;
      return snapshot.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch { return; }
  }
  private keys(): Set<string> {
    let names: string[] = [];
    try { names = readdirSync(this.directory); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.problem('Could not read chat history. Check the archive folder permissions.');
    }
    return new Set([...names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)), ...this.pending.keys()]);
  }
  list(): HistoryItem[] {
    return [...this.keys()].flatMap(key => {
      const value = this.get(key);
      return value ? [{ id: value.id, title: value.title, agent: value.agent, updatedAt: value.updatedAt, source: value.source,
        messages: value.entries.filter(item => item.kind === 'user' || item.kind === 'assistant').length }] : [];
    }).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  /** Counts of every saved chat of this folder, for the dashboard. Reads each archive once, like list(). */
  summaries(): ChatSummary[] {
    return [...this.keys()].flatMap(key => { const value = this.get(key); return value ? [summarizeChat(value)] : []; });
  }
  dispose() { this.flush(); }
}

type RecordValue = Record<string, any>;
const prose = (content: unknown, allowed: string[]) => typeof content === 'string' ? content : Array.isArray(content)
  ? content.filter(part => part && allowed.includes(part.type) && typeof part.text === 'string').map(part => part.text).join('\n') : '';

/** Parse actual provider transcript records, never their prompt indexes or tool/system messages. */
export function importHistory(bytes: Uint8Array, workspace: string, name = 'Imported chat'): HistorySnapshot {
  if (bytes.length > MAX_HISTORY_BYTES) throw new ActionFailure('Chat imports must be 20 MB or smaller.');
  let raw: string;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''); }
  catch { throw new ActionFailure('Chat history must be UTF-8 JSON or JSONL.'); }
  let whole: unknown;
  try { whole = JSON.parse(raw); } catch { /* Native session files contain one JSON record per line. */ }
  if (whole && typeof whole === 'object' && 'format' in whole) {
    const parsed = snapshot.safeParse(whole);
    if (!parsed.success) throw new ActionFailure('This Jarvis chat archive has an unsupported version or invalid entries.');
    const { conversation: _, ...value } = parsed.data;
    return { ...value, id: hash(raw), workspace, source: 'jarvis', updatedAt: Date.now(), entries: inactiveEntries(value.entries as Entry[]) as HistorySnapshot['entries'] };
  }
  let records: RecordValue[];
  try { records = raw.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)); }
  catch { throw new ActionFailure('Invalid chat JSONL. Every nonempty line must be a complete JSON record.'); }
  if (!records.length || records.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new ActionFailure('No session records found in this file.');
  const codex = records.some(row => row.type === 'session_meta') && records.some(row => row.type === 'response_item' || row.type === 'event_msg');
  const claude = records.some(row => (row.type === 'user' || row.type === 'assistant') && row.message && row.sessionId);
  if (!codex && !claude) throw new ActionFailure('Choose a Claude session JSONL, Codex rollout JSONL or Jarvis chat JSON. Prompt indexes such as history.jsonl do not contain full chats.');
  const messages: { role: 'user' | 'assistant'; text: string }[] = [];
  const seen = new Set<string>();
  const hasResponses = records.some(row => row.type === 'response_item' && row.payload?.type === 'message');
  for (const row of records) {
    let role: unknown; let content = '';
    if (codex) {
      const payload = row.payload;
      if (row.type === 'response_item' && payload?.type === 'message') { role = payload.role; content = prose(payload.content, ['input_text', 'output_text']); }
      else if (!hasResponses && row.type === 'event_msg' && ['user_message', 'agent_message'].includes(payload?.type)) {
        role = payload.type === 'user_message' ? 'user' : 'assistant'; content = typeof payload.message === 'string' ? payload.message : '';
      }
    } else if (!row.isSidechain && !row.isMeta && !row.parent_tool_use_id && (row.type === 'user' || row.type === 'assistant')) {
      if (row.uuid && seen.has(row.uuid)) continue;
      if (row.uuid) seen.add(row.uuid);
      role = row.type; content = prose(row.message?.content, ['text']);
    }
    if ((role === 'user' || role === 'assistant') && content.trim() && !/^<(command-|local-command|system-reminder|ide_)/.test(content.trim())) messages.push({ role, text: content });
  }
  if (!messages.length) throw new ActionFailure('This session contains no user or assistant messages to import.');
  if (messages.length > 100_000) throw new ActionFailure('Chat imports support up to 100,000 messages per file.');
  const imported = messages.map((message, index): Entry => message.role === 'user'
    ? { kind: 'user', id: `import-${index}`, text: message.text, attachments: [] }
    : { kind: 'assistant', id: `import-${index}`, text: message.text });
  const value = { format: 'jarvis-chat', version: 1, id: hash(raw), workspace, agent: codex ? 'codex' : 'claude', source: codex ? 'codex' : 'claude',
    updatedAt: Date.now(), title: (messages.find(message => message.role === 'user')?.text ?? name).replace(/\s+/g, ' ').slice(0, 120), entries: imported };
  const parsed = snapshot.safeParse(value);
  if (!parsed.success) throw new ActionFailure('This chat contains messages too large to import (200,000 characters per entry).');
  return parsed.data;
}
