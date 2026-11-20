/**
 * The task receipt agents append to substantive work (the "Task handoff" convention installed by the
 * project-catchup skill). Version 2 is readable Markdown; version 1 is the earlier plain-text block, still found in
 * older transcripts. Both parse to the same shape. Browser-safe: the chat view imports it too.
 */
export type HandoffOutcome = 'completed' | 'partial' | 'blocked' | 'investigation' | 'unknown';
export interface Handoff {
  version: 1 | 2;
  project: string;
  outcome: HandoffOutcome;
  changed: string;
  checks: string;
  state: string;
  open: string;
  next: string;
  evidence: string;
}
/** Where a receipt sits in a reply, so a view can render the text around it unchanged. */
export interface HandoffMatch { handoff: Handoff; start: number; end: number }

const OUTCOMES: HandoffOutcome[] = ['completed', 'partial', 'blocked', 'investigation'];
const V2_FIELDS = ['Changed', 'Checks', 'State', 'Open', 'Next', 'Evidence'] as const;
const V1_FIELDS = ['Project', 'Outcome', 'Checks', 'State', 'Open', 'Next', 'Evidence'] as const;

const outcome = (text: string): HandoffOutcome => {
  const word = text.toLowerCase().match(/[a-z]+/g)?.find(value => OUTCOMES.includes(value as HandoffOutcome));
  return (word as HandoffOutcome | undefined) ?? 'unknown';
};

/** "**Handoff · Saycraft** · ✅ Completed", optionally as a heading. */
const V2_TITLE = /^[ \t]*(?:#{1,6}[ \t]+)?\*\*Handoff[ \t]*[·|][ \t]*([^*\n]{1,120}?)\*\*[ \t]*[·|][ \t]*([^\n]{1,60}?)[ \t]*$/gm;
const V2_ROW = /^[ \t]*[-*][ \t]+\*\*([A-Za-z]+):?\*\*:?[ \t]*(.*)$/;

function parseV2(text: string): HandoffMatch[] {
  const found: HandoffMatch[] = [];
  for (const title of text.matchAll(V2_TITLE)) {
    const status = outcome(title[2]!);
    if (status === 'unknown') continue;
    const lines = text.slice(title.index! + title[0].length).split('\n');
    // lines[0] is the remainder of the title line (empty). Allow one blank line before the rows.
    let index = 1;
    if (lines[index] !== undefined && !lines[index]!.trim()) index++;
    const values: string[] = [];
    let consumed = title[0].length + 1 + lines.slice(1, index).reduce((total, line) => total + line.length + 1, 0);
    for (const field of V2_FIELDS) {
      const row = V2_ROW.exec(lines[index] ?? '');
      if (!row || row[1]!.toLowerCase() !== field.toLowerCase()) break;
      values.push(row[2]!.trim());
      consumed += lines[index]!.length + 1;
      index++;
    }
    if (values.length !== V2_FIELDS.length) continue;
    const [changed, checks, state, open, next, evidence] = values as [string, string, string, string, string, string];
    found.push({ start: title.index!, end: Math.min(text.length, title.index! + consumed),
      handoff: { version: 2, project: title[1]!.trim(), outcome: status, changed, checks, state, open, next, evidence } });
  }
  return found;
}

function parseV1(text: string): HandoffMatch[] {
  const found: HandoffMatch[] = [];
  // Optionally fenced (```text), which is how most agents printed it.
  const block = /^[ \t]*(?:(```|~~~)[\w-]*[ \t]*\n)?[ \t]*Task handoff v1[ \t]*\r?\n([\s\S]*?)^[ \t]*End task handoff[ \t]*(?:\r?\n[ \t]*\1[ \t]*)?$/gm;
  for (const match of text.matchAll(block)) {
    const lines = match[2]!.trim().split(/\r?\n/).map(line => line.trim());
    if (lines.length !== V1_FIELDS.length || !lines.every((line, index) => line.startsWith(`${V1_FIELDS[index]}:`))) continue;
    const [project, status, checks, state, open, next, evidence] = lines.map((line, index) => line.slice(V1_FIELDS[index]!.length + 1).trim()) as
      [string, string, string, string, string, string, string];
    const split = status.indexOf(';');
    found.push({ start: match.index!, end: match.index! + match[0].length, handoff: {
      version: 1, project: project.replace(/\s+\/\S.*$/, '').trim() || project, outcome: outcome(split >= 0 ? status.slice(0, split) : status),
      changed: split >= 0 ? status.slice(split + 1).trim() : status, checks, state, open, next, evidence } });
  }
  return found;
}

/** Every complete receipt in a reply, in order. Partial or quoted fragments are ignored. */
export function findHandoffs(text: string): HandoffMatch[] {
  if (!text.includes('andoff')) return [];
  return [...parseV2(text), ...parseV1(text)].sort((a, b) => a.start - b.start);
}
/** The last complete receipt, which is the one describing where the task ended. */
export function lastHandoff(text: string): Handoff | undefined { return findHandoffs(text).at(-1)?.handoff; }

/** "none", "unknown", "n/a" and empty fields carry no information. */
export function meaningful(value: string | undefined): value is string {
  return !!value && !/^(?:none|unknown|n\/?a|nothing|-|\u2014)\.?$/i.test(value.trim().replace(/[`*_]/g, ''));
}

/** The receipt as Markdown (version 2), for copying into another agent or a note. */
export function handoffMarkdown(handoff: Handoff): string {
  const status = { completed: '✅ Completed', partial: '🟡 Partial', blocked: '⛔ Blocked', investigation: '🔎 Investigation', unknown: 'Unknown' }[handoff.outcome];
  return [`**Handoff · ${handoff.project}** · ${status}`, '',
    ...V2_FIELDS.map(field => `- **${field}:** ${handoff[field.toLowerCase() as Lowercase<typeof field>]}`)].join('\n');
}
