/**
 * The roadmap an Autopilot works through: a Markdown checklist, either a file in the repository (the source of truth,
 * re-read before every item, so your own edits steer the run) or a list kept in Jarvis. Pure functions: parse, mark,
 * insert, and read the agent's proposed changes from its reply.
 *
 *   - [ ] Build the settings page            a task
 *   - [x] Add the router                     done
 *   - [-] Old idea                           dropped
 *   - [ ] Gate: Merge the MR on GitLab (until `git merge-base --is-ancestor HEAD origin/devel`)
 */
export type RoadmapMark = 'todo' | 'done' | 'dropped';
export interface RoadmapLine {
  /** Zero-based line number in the document, and the last line of the item's block (its indented details). */
  line: number; end: number; mark: RoadmapMark; text: string; kind: 'task' | 'gate';
  /** A gate's check: when it exits 0 the gate opens by itself. */
  until?: string; key: string;
  /** Listed under "Acceptance criteria": what proves the section done, not work to do. */
  criterion: boolean;
  /** "[~]": started but not finished. Still work to do. */
  partial?: boolean;
  /** The item's full wording and its indented paragraphs, for the agent. */
  detail?: string;
}
/**
 * Options: section limits the roadmap to one heading (and its sub-headings), such as "M3" in a long design document.
 * The heading is chosen by findSection: an exact match (whole text or first word) first, else the first containing it.
 */
export interface RoadmapScope { section?: string | undefined }
const ITEM = /^(\s*)([-*+])\s+\[([ xX~>\u2192-])\]\s+(.+?)\s*$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
/** A label line such as "**Acceptance criteria**" or "Acceptance criteria:"; the checklist under it is criteria. */
const CRITERIA = /^\s*(?:[*_]{1,2})?\s*(?:acceptance criteria|definition of done|exit criteria)\s*:?\s*(?:[*_]{1,2})?\s*:?\s*$/i;
/** Items handed to other work ("Split to #113", "Owned by M2") are not this roadmap's work. */
const DELEGATED = /^(?:[*_]{1,2})?\s*(?:split to|moved to|owned by|tracked in|see #)/i;
const UNTIL = /\s*[(-]?\s*until:?\s*`([^`\n]{1,300})`\s*\)?\s*$/i;
export const MAX_ITEM_TEXT = 300;
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const depth = (text: string) => text.length - text.trimStart().length;
/** Section matching ignores case, emphasis and punctuation: "m3 route structure" finds the M3 heading. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Matching ignores case, spacing, emphasis, punctuation at the ends and strike-through, so small edits keep an item's identity. */
export function roadmapKey(text: string): string {
  return text.replace(/~~/g, '').replace(/\*\*/g, '').replace(/^gate:\s*/i, '').replace(UNTIL, '').toLowerCase().replace(/\s+/g, ' ').replace(/^[\s.:;,-]+|[\s.:;,-]+$/g, '').trim();
}
/** One checklist item's display text, kind and gate check. */
export function parseItem(raw: string): { text: string; kind: 'task' | 'gate'; until?: string } {
  let text = raw.trim();
  const until = UNTIL.exec(text); if (until) text = text.slice(0, until.index).trim();
  const gate = /^gate:\s*/i.test(text); if (gate) text = text.replace(/^gate:\s*/i, '').trim();
  text = text.replace(/^~~([\s\S]*)~~$/, '$1').replace(/\*\*/g, '').trim();
  return { text: clip(text, MAX_ITEM_TEXT), kind: gate ? 'gate' : 'task', ...(until ? { until: until[1]!.trim() } : {}) };
}
export function parseRoadmap(markdown: string, scope: RoadmapScope = {}): RoadmapLine[] {
  const found: RoadmapLine[] = []; const seen = new Set<string>();
  const lines = markdown.split(/\r?\n/);
  const scoped = !!scope.section;
  const start = scoped ? findSection(markdown, scope.section!) : undefined;
  if (scoped && !start) return [];
  let inside = !scoped; let level = 0; let criteria = false; let done = false;
  for (let index = 0; index < lines.length && !done; index++) {
    const source = lines[index]!;
    const heading = HEADING.exec(source);
    if (heading) {
      const depthOf = heading[1]!.length;
      if (start && !inside && index === start.line) { inside = true; level = start.level; criteria = false; continue; }
      if (scoped && inside && depthOf <= level) { done = true; break; }
      criteria = /acceptance criteria|definition of done|exit criteria/i.test(heading[2]!);
      continue;
    }
    if (!inside) continue;
    if (CRITERIA.test(source) && !ITEM.test(source)) { criteria = true; continue; }
    const match = ITEM.exec(source); if (!match) continue;
    const indent = match[1]!.length; const raw = match[4]!;
    // The item's block: indented paragraphs below it, up to the next item, heading or outdented line.
    let end = index;
    for (let next = index + 1; next < lines.length; next++) {
      const text = lines[next]!;
      if (ITEM.test(text) || HEADING.test(text)) break;
      if (text.trim() && depth(text) <= indent) break;
      if (text.trim()) end = next;
    }
    if (/[>\u2192]/.test(match[3]!) || DELEGATED.test(raw.replace(/^~~/, ''))) { index = end; continue; }
    const item = parseItem(raw); const key = roadmapKey(item.text);
    if (!key || seen.has(key)) { index = end; continue; }
    seen.add(key);
    // Struck-through, or opening with struck text ("~~old wording~~: withdrawn"): no longer wanted.
    const struck = /^~~[\s\S]*~~/.test(raw.replace(UNTIL, '').replace(/^gate:\s*/i, '').trim());
    const more = lines.slice(index + 1, end + 1).map(line => line.trim()).filter(Boolean).join('\n');
    const full = raw.replace(/\*\*/g, '').trim();
    const detail = [full.length > MAX_ITEM_TEXT ? full : '', more].filter(Boolean).join('\n');
    found.push({ line: index, end, key, criterion: criteria, ...item, ...(detail ? { detail: clip(detail, 1500) } : {}),
      ...(match[3] === '~' ? { partial: true } : {}),
      mark: match[3] === ' ' || match[3] === '~' ? struck ? 'dropped' : 'todo' : /[xX]/.test(match[3]!) ? 'done' : 'dropped' });
    index = end;
  }
  return found;
}
/** The heading a section name chose, and the other headings it also matched (so the choice can be questioned). */
export interface SectionMatch {
  /** Zero-based line of the heading, as in parseRoadmap. */
  line: number; title: string; level: number;
  /** True when the heading's whole text or first word equals the section; false when only a substring matched. */
  exact: boolean;
  /** The other headings in the tier that decided: other exact matches, or other substring matches when none was exact. */
  others: string[];
}
/**
 * The heading a section name stands for. Matching ignores case, emphasis and punctuation. An exact heading wins: its whole
 * text or its first word equals the section, so "M1" finds "M1 - Foundations" and not an earlier "M10 - Later". Without
 * one, the first heading whose text contains the section is used.
 */
export function findSection(markdown: string, section: string): SectionMatch | undefined {
  const wanted = plain(section); if (!wanted) return undefined;
  // Best first: the whole heading, then its first word, then anywhere in it. A whole-heading match always wins, so typing
  // a heading's full text selects it even when an earlier heading starts with the same word.
  const whole: { line: number; title: string; level: number }[] = []; const leading: typeof whole = []; const partial: typeof whole = [];
  markdown.split(/\r?\n/).forEach((source, line) => {
    const heading = HEADING.exec(source); if (!heading) return;
    const text = plain(heading[2]!); const found = { line, title: heading[2]!.trim(), level: heading[1]!.length };
    if (text === wanted) whole.push(found);
    else if (text.split(' ')[0] === wanted) leading.push(found);
    else if (text.includes(wanted)) partial.push(found);
  });
  const tier = whole.length ? whole : leading.length ? leading : partial; const [first, ...rest] = tier;
  return first ? { ...first, exact: tier !== partial, others: rest.map(heading => heading.title) } : undefined;
}
/** A one-sentence warning when the section name matches more than one heading, naming them and the one Autopilot uses. */
export function sectionWarning(markdown: string, section: string): string | undefined {
  const match = findSection(markdown, section); if (!match?.others.length) return undefined;
  const titles = [match.title, ...match.others];
  const listed = titles.slice(0, 4).map(title => `"${clip(title, 80)}"`).join(', ') + (titles.length > 4 ? ', ...' : '');
  return `"${section.trim()}" matches ${titles.length} headings (${listed}); Autopilot uses "${clip(match.title, 80)}". Name the whole heading to choose another.`;
}
/** Whether the document has a heading matching the section, by the rule of findSection. */
export function hasSection(markdown: string, section: string): boolean {
  return !!findSection(markdown, section);
}
/** Headings that hold checklist work, with what is left: for the section picker and the drafting agent. */
export function roadmapSections(markdown: string, limit = 40): { title: string; level: number; todo: number; done: number; criteria: number }[] {
  const sections: { title: string; level: number; todo: number; done: number; criteria: number }[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const heading = HEADING.exec(line); if (!heading) continue;
    const title = heading[2]!.trim();
    const items = parseRoadmap(markdown, { section: title });
    const work = items.filter(item => !item.criterion);
    if (!items.length) continue;
    sections.push({ title: clip(title, 120), level: heading[1]!.length, todo: work.filter(item => item.mark === 'todo').length, done: work.filter(item => item.mark === 'done').length, criteria: items.filter(item => item.criterion).length });
    if (sections.length >= limit) break;
  }
  return sections;
}
/** Writes an item's mark back into the document, leaving every other byte as it was. A partial "[~]" stays partial until done. */
export function setMark(markdown: string, key: string, mark: RoadmapMark, scope: RoadmapScope = {}): string {
  const target = parseRoadmap(markdown, scope).find(item => item.key === key); if (!target) return markdown;
  if (mark === 'todo' && target.partial) return markdown;
  const newline = markdown.includes('\r\n') ? '\r\n' : '\n'; const lines = markdown.split(/\r?\n/);
  lines[target.line] = lines[target.line]!.replace(/\[([ xX~-])\]/, `[${mark === 'todo' ? ' ' : mark === 'done' ? 'x' : '-'}]`);
  return lines.join(newline);
}
/** Inserts new unchecked items after an anchor item's block (same indentation), or after the last item when there is none. */
export function insertItems(markdown: string, texts: string[], anchorKey?: string, scope: RoadmapScope = {}): string {
  const existing = new Set(parseRoadmap(markdown).map(item => item.key));
  const items = parseRoadmap(markdown, scope).filter(item => !item.criterion);
  const fresh = [...new Set(texts.map(text => text.replace(/\s+/g, ' ').trim()).filter(text => text && !existing.has(roadmapKey(text))))];
  if (!fresh.length) return markdown;
  const newline = markdown.includes('\r\n') ? '\r\n' : '\n'; const lines = markdown.split(/\r?\n/);
  const anchor = items.find(item => item.key === anchorKey) ?? items.at(-1);
  if (!anchor) { const body = markdown.replace(/\s*$/, ''); return `${body}${body ? `${newline}${newline}` : ''}${fresh.map(text => `- [ ] ${clip(text, MAX_ITEM_TEXT)}`).join(newline)}${newline}`; }
  const [, indent = '', bullet = '-'] = ITEM.exec(lines[anchor.line]!) ?? [];
  // After the anchor's own details and any nested sub-items.
  let at = anchor.end + 1;
  while (at < lines.length && lines[at]!.trim() && depth(lines[at]!) > indent.length) at++;
  lines.splice(at, 0, ...fresh.map(text => `${indent}${bullet} [ ] ${clip(text, MAX_ITEM_TEXT)}`));
  return lines.join(newline);
}
/** Renders a list kept in Jarvis as the same checklist syntax. */
export function renderRoadmap(items: { text: string; kind: 'task' | 'gate'; until?: string; mark: RoadmapMark }[]): string {
  return items.map(item => `- [${item.mark === 'todo' ? ' ' : item.mark === 'done' ? 'x' : '-'}] ${item.kind === 'gate' ? 'Gate: ' : ''}${item.text}${item.until ? ` (until \`${item.until}\`)` : ''}`).join('\n');
}
/**
 * The agent's proposed roadmap changes, one per line anywhere in its reply:
 *   ROADMAP+ Add keyboard shortcuts to the table
 *   ROADMAP- Old idea that is no longer needed
 */
export function parseProposals(reply: string, limit = 5): { add: string[]; drop: string[] } {
  const add: string[] = []; const drop: string[] = [];
  for (const match of reply.matchAll(/^\s*(?:[-*]\s*)?ROADMAP\s*([+-])\s*:?\s*(.+?)\s*$/gim)) {
    const text = clip(match[2]!.replace(/^["'`]|["'`]$/g, '').trim(), MAX_ITEM_TEXT);
    if (!text) continue;
    (match[1] === '+' ? add : drop).push(text);
  }
  const unique = (list: string[]) => [...new Map(list.map(text => [roadmapKey(text), text])).values()].slice(0, limit);
  return { add: unique(add), drop: unique(drop) };
}
