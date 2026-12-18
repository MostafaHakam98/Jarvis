import { z } from 'zod';
import type { AgentId } from '../../../vscode/src/agents/types.js';
import { MAX_ASSERTIONS } from './validation-contract.js';
import { parseProposals } from './roadmap.js';

/**
 * Step results: how the agent tells Jarvis what a mission step came to. One versioned shape, shared by missions and
 * Autopilot. Claude and Codex are asked for it as schema-constrained JSON (their adapters apply the schema when the
 * installed CLI supports it); every other reply is read through the text markers, which stay the fallback:
 *
 *   STEP RESULT: done                     or   STEP RESULT: blocked - <reason>
 *   ROADMAP+ <new item>   ROADMAP- <existing item>   NOTE+ <fact for later items>
 *
 * A reply that is neither a valid result nor a readable marker is malformed: Jarvis asks the owner instead of guessing.
 */
export const STEP_RESULT_VERSION = 1;
/** structured: read from the JSON result. text: read from the text markers. malformed: neither could be read. */
export type ResultPath = 'structured' | 'text' | 'malformed';
export interface StepResult {
  version: typeof STEP_RESULT_VERSION; status: 'done' | 'blocked'; summary: string;
  /** Why the agent could not finish; absent when it gave none (or was done). */
  reason?: string;
  /** Checks the agent says it ran: claims, not evidence. Jarvis runs the step's own verification itself. */
  checks: { command: string; passed: boolean }[];
  /** Roadmap additions and removals (ROADMAP+ and ROADMAP-), facts for later items (NOTE+) and questions for the owner. */
  add: string[]; drop: string[]; notes: string[]; questions: string[];
  /** Approved assertion IDs this step claims, never validation evidence. Optional for version 1 compatibility. */
  claims?: string[];
}
/** What Jarvis records with each step: how its result was read, and whether it asked the provider for the JSON result. */
export interface StepResultRecord { path: ResultPath; requested: boolean; result?: StepResult; problem?: string }
export type ReadResult = { path: 'structured' | 'text'; result: StepResult; prose: string } | { path: 'malformed'; problem: string; prose: string };

/** Providers whose adapters can constrain their final reply to a JSON schema. Antigravity keeps the text path. */
export const STRUCTURED_AGENTS: readonly AgentId[] = ['claude', 'codex'];
const MAX_LIST = 10; const MAX_ITEM = 300; const MAX_SUMMARY = 1500; const MAX_REASON = 600;
/** Only the end of a long reply can hold the result; a bounded search keeps a reply full of braces cheap to read. */
const MAX_JSON = 20_000; const MAX_TRIES = 200;

const strings = z.array(z.string());
/** The validator: version and status are required; a field left out reads as empty (a partial result is still a result). */
const RESULT = z.object({
  version: z.literal(STEP_RESULT_VERSION),
  status: z.enum(['done', 'blocked']),
  summary: z.string().optional(),
  blockedReason: z.string().optional(),
  checks: z.array(z.object({ command: z.string(), passed: z.boolean() })).optional(),
  roadmapAdd: strings.optional(), roadmapDrop: strings.optional(), notes: strings.optional(), questions: strings.optional(), claims: strings.optional(),
});
const list = { type: 'array', items: { type: 'string' } } as const;
/**
 * The JSON Schema sent to the provider. Every field is required and no other is allowed, as strict schema-constrained
 * output requires; an empty string or list stands for "nothing". Keep it in step with RESULT.
 */
export const STEP_RESULT_SCHEMA: Record<string, unknown> = {
  type: 'object', additionalProperties: false,
  required: ['version', 'status', 'summary', 'blockedReason', 'checks', 'roadmapAdd', 'roadmapDrop', 'notes', 'questions', 'claims'],
  properties: {
    version: { type: 'integer', enum: [STEP_RESULT_VERSION], description: 'Always 1.' },
    status: { type: 'string', enum: ['done', 'blocked'], description: 'done when the step is complete; blocked only for something you cannot work around.' },
    summary: { type: 'string', description: 'What you did and how you checked it, in a few sentences.' },
    blockedReason: { type: 'string', description: 'Why you are blocked; empty when done.' },
    checks: { type: 'array', description: 'Commands you ran to check the work, and whether each passed.', items: {
      type: 'object', additionalProperties: false, required: ['command', 'passed'],
      properties: { command: { type: 'string' }, passed: { type: 'boolean' } } } },
    roadmapAdd: { ...list, description: 'Roadmap items that are missing (what a ROADMAP+ line would say).' },
    roadmapDrop: { ...list, description: 'Existing roadmap items that are obsolete (what a ROADMAP- line would say).' },
    notes: { ...list, description: 'Facts later steps need (what a NOTE+ line would say). Never secret values.' },
    claims: { ...list, description: 'Approved validation assertion IDs this step satisfies, such as A1. Claims are not proof.' },
    questions: { ...list, description: 'Questions for the owner; they are reported, not answered during the step.' },
  },
};

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const tidy = (items: string[] | undefined, max = MAX_LIST) => [...new Set((items ?? []).map(item => clip(oneLine(item), MAX_ITEM)).filter(Boolean))].slice(0, max);
const MARKERS = /^\s*(?:[-*]\s*)?(?:STEP RESULT:|ROADMAP\s*[+-]|NOTE\+|CLAIM\+).*$/gim;
/** The reply without its marker lines: what the agent said in its own words. */
export function markerless(text: string): string { return text.replace(MARKERS, '').replace(/\n{3,}/g, '\n\n').trim(); }
/** "NOTE+ <fact>" lines from agent replies. */
export function parseNotes(text: string): string[] {
  return [...text.matchAll(/^\s*NOTE\+\s*(.+)$/gim)].map(match => match[1]!.trim()).filter(Boolean);
}

/** Assertion IDs on the text path; bullet prefixes are accepted just like STEP RESULT. */
export function parseClaims(reply: string): string[] {
  return tidy([...reply.matchAll(/^\s*(?:[-*]\s*)?CLAIM\+\s*(A[1-9][0-9]*)\s*$/gim)].map(match => match[1]!.toUpperCase()), MAX_ASSERTIONS);
}

/** The JSON object the reply ends with (alone, or in a fenced block), and the prose before it; undefined when there is none. */
function trailingJson(reply: string): { value: Record<string, unknown>; prose: string } | undefined {
  const text = reply.trimEnd();
  const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  const fence = /```(?:json)?[ \t]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fence) { try { const value: unknown = JSON.parse(fence[1]!); return object(value) ? { value, prose: text.slice(0, fence.index) } : undefined; } catch { return undefined; } }
  if (!text.endsWith('}')) return undefined;
  const start = Math.max(0, text.length - MAX_JSON);
  let tries = 0;
  for (let at = text.lastIndexOf('{'); at >= start && tries < MAX_TRIES; at = at > 0 ? text.lastIndexOf('{', at - 1) : -1, tries++) {
    try { const value: unknown = JSON.parse(text.slice(at)); if (object(value)) return { value, prose: text.slice(0, at) }; } catch { /* an inner brace; look further back */ }
  }
  return undefined;
}
/** Why the validator refused a JSON result, in words the owner can act on. */
function why(error: z.ZodError, value: Record<string, unknown>): string {
  const issue = error.issues[0];
  if (!issue) return 'it did not match the step result schema';
  if (issue.path[0] === 'version') return `version ${JSON.stringify(value.version) ?? 'missing'}, this Jarvis reads version ${STEP_RESULT_VERSION}`;
  return `${issue.path.join('.') || 'the result'}: ${issue.message.charAt(0).toLowerCase()}${issue.message.slice(1)}`;
}
/** Reads the versioned JSON result, or undefined when the object is not meant as one (it names neither version nor status). */
export function readJsonResult(value: Record<string, unknown>): { result: StepResult } | { problem: string } | undefined {
  if (!('version' in value) && !('status' in value)) return undefined;
  const parsed = RESULT.safeParse(value);
  if (!parsed.success) return { problem: `its JSON result was invalid (${why(parsed.error, value)})` };
  const data = parsed.data; const reason = clip(oneLine(data.blockedReason ?? ''), MAX_REASON);
  return { result: { version: STEP_RESULT_VERSION, status: data.status, summary: clip((data.summary ?? '').trim(), MAX_SUMMARY), ...(data.status === 'blocked' && reason ? { reason } : {}),
    checks: (data.checks ?? []).slice(0, MAX_LIST).map(check => ({ command: clip(oneLine(check.command), MAX_ITEM), passed: check.passed })).filter(check => check.command),
    add: tidy(data.roadmapAdd), drop: tidy(data.roadmapDrop), notes: tidy(data.notes), questions: tidy(data.questions), claims: tidy(data.claims?.map(id => id.toUpperCase()), MAX_ASSERTIONS) } };
}
/** The text path: the last "STEP RESULT" line counts (an agent may quote the format earlier), with the marker lines anywhere. */
export function readTextResult(reply: string): { result: StepResult } | { problem: string } {
  const line = [...reply.matchAll(/^\s*(?:[-*]\s*)?STEP RESULT:[ \t]*(.*)$/gim)].at(-1);
  if (!line) return { problem: 'the reply had no "STEP RESULT" line' };
  const value = line[1]!.trim();
  const match = /^(done|blocked)\b[\s:-]*(.*)$/i.exec(value);
  if (!match) return { problem: `its "STEP RESULT" line said "${clip(value, 80) || 'nothing'}", which is neither done nor blocked` };
  const status = match[1]!.toLowerCase() as StepResult['status']; const reason = clip(oneLine(match[2]!), MAX_REASON);
  const proposals = parseProposals(reply, MAX_LIST);
  return { result: { version: STEP_RESULT_VERSION, status, summary: clip(markerless(reply), MAX_SUMMARY), ...(status === 'blocked' && reason ? { reason } : {}),
    checks: [], add: proposals.add, drop: proposals.drop, notes: tidy(parseNotes(reply)), questions: [], claims: parseClaims(reply) } };
}
/**
 * Reads a step's reply. structured: Jarvis asked the provider for the JSON result, so a JSON object at the end of the reply
 * is read as the result; without one (an older CLI that could not apply the schema) the text markers are read instead.
 * Without a request only the text markers count, so an agent that ends with an unrelated JSON object is not misread.
 */
export function readStepResult(reply: string, structured: boolean): ReadResult {
  if (structured) {
    const json = trailingJson(reply);
    const read = json && readJsonResult(json.value);
    if (read && 'result' in read) return { path: 'structured', result: read.result, prose: json!.prose.trim() };
    if (read) return { path: 'malformed', problem: read.problem, prose: json!.prose.trim() };
    const text = readTextResult(reply);
    return 'result' in text ? { path: 'text', result: text.result, prose: reply.trim() }
      : { path: 'malformed', problem: `${text.problem}, and it did not end with a JSON result`, prose: reply.trim() };
  }
  const text = readTextResult(reply);
  return 'result' in text ? { path: 'text', result: text.result, prose: reply.trim() } : { path: 'malformed', problem: text.problem, prose: reply.trim() };
}
/** The step's report as later steps and the owner read it: the agent's prose, with a JSON result's summary after it. */
export function reportOf(read: ReadResult): string {
  if (read.path !== 'structured') return read.prose;
  return [read.prose, read.result.summary].filter(Boolean).join('\n\n') || 'No summary was given.';
}
/** A result as marker lines, so steps read through either path feed the same roadmap and note handling. */
export function markerLines(result: Pick<StepResult, 'add' | 'drop' | 'notes'>): string {
  return [...result.add.map(text => `ROADMAP+ ${oneLine(text)}`), ...result.drop.map(text => `ROADMAP- ${oneLine(text)}`), ...result.notes.map(text => `NOTE+ ${oneLine(text)}`)].join('\n');
}
