/**
 * Project memory: the decisions, facts, constraints and preferences you approve, kept per project with their source.
 * This is the first slice of the roadmap's memory vault. Rules that make it trustworthy:
 * - Only an explicit action by you creates or changes a memory. Transcript text never promotes itself; a memory taken
 *   from a handoff keeps "reported" provenance and says so wherever it is shown or sent.
 * - Replacing a memory keeps the old one visible as superseded; it is excluded from context, never silently lost.
 * - Expired and superseded memories never reach an agent. Deleting removes the record itself.
 * - Memories stay inside their project: one project's notes are never included in another project's context.
 * Browser-safe: the view uses the same rules to preview what a resume will include.
 */
export type MemoryKind = 'decision' | 'fact' | 'constraint' | 'preference';
export interface MemorySource { kind: 'you' | 'receipt'; label: string; receipt?: string; at?: number }
export interface MemoryRecord {
  id: string; project: string; kind: MemoryKind; text: string; source: MemorySource;
  createdAt: number; updatedAt: number; expiresAt?: number;
  /** Set on the older record when you replace it; the newer record names what it replaced. */
  supersededBy?: string; supersedes?: string;
}
export const MEMORY_KINDS: { id: MemoryKind; label: string; hint: string }[] = [
  { id: 'decision', label: 'Decision', hint: 'Something you chose: “Use sandbox payments until launch”' },
  { id: 'constraint', label: 'Constraint', hint: 'A rule to respect: “Never push to devel”' },
  { id: 'fact', label: 'Fact', hint: 'Something true about the project: “Staging lives on port 8443”' },
  { id: 'preference', label: 'Preference', hint: 'How you like work done: “Small, reviewable patches”' },
];
export const MEMORY_LIMITS = { text: 600, perProject: 200, total: 1000, packetChars: 1800, packetItems: 14 };
const ORDER: Record<MemoryKind, number> = { constraint: 0, decision: 1, preference: 2, fact: 3 };

/** Credential-shaped text is refused rather than stored: memory travels into agent prompts. */
const SECRET = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|[0-9]{8,10}:AA[A-Za-z0-9_-]{30,})\b|-----BEGIN [A-Z ]*PRIVATE KEY|(?:password|passwd|api[_-]?key|secret|token)\s*[=:]\s*\S{6,}/i;
export class MemoryRefused extends Error {}
export function cleanMemoryText(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) throw new MemoryRefused('Write what to remember.');
  if (text.length > MEMORY_LIMITS.text) throw new MemoryRefused(`Keep a memory under ${MEMORY_LIMITS.text} characters; split it if needed.`);
  if (SECRET.test(text)) throw new MemoryRefused('That looks like a credential. Memories are sent to agents, so secrets are never stored.');
  return text;
}

export const isActive = (memory: MemoryRecord, now: number) => !memory.supersededBy && !(memory.expiresAt && memory.expiresAt <= now);
/** A project's memories for display: active first (constraints, decisions, preferences, facts; newest first), then history. */
export function projectMemories(records: MemoryRecord[], project: string, now: number) {
  const mine = records.filter(memory => memory.project === project);
  const active = mine.filter(memory => isActive(memory, now)).sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || b.updatedAt - a.updatedAt);
  const history = mine.filter(memory => !isActive(memory, now)).sort((a, b) => b.updatedAt - a.updatedAt);
  return { active, history };
}

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? []);
/**
 * Possible conflicts: same project and kind with heavily overlapping wording. Both stay visible; you decide which to
 * replace. A hint, never an automatic merge.
 */
export function possibleConflicts(records: MemoryRecord[], memory: Pick<MemoryRecord, 'id' | 'project' | 'kind' | 'text'>, now: number): MemoryRecord[] {
  const mine = words(memory.text);
  if (mine.size < 2) return [];
  return records.filter(other => other.id !== memory.id && other.project === memory.project && other.kind === memory.kind && isActive(other, now)).filter(other => {
    const theirs = words(other.text);
    const shared = [...mine].filter(word => theirs.has(word)).length;
    return shared / Math.min(mine.size, theirs.size) >= 0.6;
  });
}

const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const provenance = (memory: MemoryRecord) => memory.source.kind === 'you' ? `you, ${day(memory.updatedAt)}` : `${memory.source.label}, reported, saved by you ${day(memory.createdAt)}`;
/**
 * The memory section of a resume draft: active memories of this project only, within a character budget, each cited as
 * [M1], [M2]... The returned ids are exactly what was included, so the preview can show it.
 */
export function memorySection(records: MemoryRecord[], project: string, now: number, budget = MEMORY_LIMITS.packetChars): { lines: string[]; included: string[]; omitted: number } {
  const { active } = projectMemories(records, project, now);
  const lines: string[] = []; const included: string[] = [];
  let used = 0;
  for (const memory of active) {
    if (included.length >= MEMORY_LIMITS.packetItems) break;
    const line = `- [M${included.length + 1}] ${memory.kind}: ${memory.text} (${provenance(memory)})`;
    if (used + line.length > budget) break;
    lines.push(line); included.push(memory.id); used += line.length;
  }
  if (lines.length) lines.unshift('What I have decided and noted for this project (my approved notes; "reported" ones came from an agent and are claims):');
  return { lines, included, omitted: active.length - included.length };
}

/** What a portable context pack is made from. Plain data, so the pack can be built in the view or the host. */
export interface PackInput {
  name: string; path: string; purpose?: string; where: string;
  memories: MemoryRecord[];
  handoff?: { line: string; source: string; at?: number; checks?: string; open?: string; next?: string };
  actions: { kind: string; text: string }[];
  now: number;
}
/**
 * A self-contained Markdown pack you can paste into any agent or chat: purpose, approved memories with citations,
 * current state, the last handoff (as a claim) and open actions. No credentials, no transcripts, no other project.
 */
export function contextPack(input: PackInput): string {
  const memory = memorySection(input.memories, input.memories[0]?.project ?? '', input.now, 4000);
  const lines = [`# Context pack: ${input.name}`, '', `Path: \`${input.path}\``, `State: ${input.where}`];
  if (input.purpose) lines.push('', '## Goal', input.purpose);
  if (memory.lines.length) {
    lines.push('', '## Decisions and notes', ...memory.lines.slice(1));
    if (memory.omitted) lines.push(`- (${memory.omitted} more not included to stay concise)`);
  }
  if (input.handoff) {
    lines.push('', `## Last handoff (reported by ${input.handoff.source}${input.handoff.at ? `, ${day(input.handoff.at)}` : ''}; verify before relying on it)`, `- Changed: ${input.handoff.line}`);
    for (const [label, value] of [['Checks', input.handoff.checks], ['Open', input.handoff.open], ['Next', input.handoff.next]] as const) if (value) lines.push(`- ${label}: ${value}`);
  }
  if (input.actions.length) lines.push('', '## Open actions', ...input.actions.map(action => `- ${action.kind}: ${action.text}`));
  lines.push('', '_Generated by Jarvis Catch-up from notes I approved. Re-check the repository before acting._');
  return lines.join('\n');
}
