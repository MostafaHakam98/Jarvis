import { findHandoffs, handoffMarkdown, meaningful, type Handoff } from './catchup/handoff.js';
import { escapeHtml, renderInline, renderMarkdown } from './markdown.js';
import { icon, type icons } from './view.js';

/**
 * A reply's task receipt, drawn as a compact card instead of a code block: status at a glance, the next step called
 * out, evidence as links. The text around the receipt renders as ordinary Markdown.
 */
const STATUS: Record<Handoff['outcome'], { label: string; tone: string; glyph: keyof typeof icons }> = {
  completed: { label: 'Completed', tone: 'green', glyph: 'check' },
  partial: { label: 'Partial', tone: 'amber', glyph: 'clock' },
  blocked: { label: 'Blocked', tone: 'red', glyph: 'alert' },
  investigation: { label: 'Investigation', tone: 'blue', glyph: 'search' },
  unknown: { label: 'Status unknown', tone: 'gray', glyph: 'info' },
};
const ROWS: { key: 'changed' | 'checks' | 'state' | 'open'; label: string; glyph: keyof typeof icons; empty: string }[] = [
  { key: 'changed', label: 'Changed', glyph: 'pencil', empty: 'Nothing reported' },
  { key: 'checks', label: 'Checks', glyph: 'flask', empty: 'No checks reported' },
  { key: 'state', label: 'State', glyph: 'diff', empty: 'Unknown' },
  { key: 'open', label: 'Open', glyph: 'help', empty: 'Nothing open' },
];
/** "(observed)" and "(reported)" become small tags, so verified and claimed results read differently. */
const tags = (html: string) => html.replace(/\((observed|reported|verified|not run)\)/gi, (_, word: string) => `<span class="handoffTag ${word.toLowerCase().replace(' ', '-')}">${word.toLowerCase()}</span>`);
const value = (text: string, empty: string) => meaningful(text) ? tags(renderInline(text)) : `<span class="handoffEmpty">${escapeHtml(empty)}</span>`;
/** Evidence lists split on semicolons (or commas between code spans) into chips. */
function evidence(text: string): string {
  if (!meaningful(text)) return '<span class="handoffEmpty">None listed</span>';
  const parts = text.split(/;\s+|,\s+(?=`)/).map(part => part.trim()).filter(Boolean);
  return `<span class="handoffChips">${parts.map(part => `<span class="handoffChip">${renderInline(part)}</span>`).join('')}</span>`;
}

export function handoffCard(handoff: Handoff, index: number): string {
  const status = STATUS[handoff.outcome];
  const next = meaningful(handoff.next);
  return `<section class="handoffCard tone-${status.tone}" data-handoff="${index}" aria-label="${escapeHtml(`Task handoff for ${handoff.project}: ${status.label}`)}">
<header class="handoffHead"><span class="handoffMark">${icon(status.glyph)}</span><span class="handoffTitle"><small>Handoff</small><strong>${escapeHtml(handoff.project)}</strong></span><span class="handoffStatus">${status.label}</span></header>
<dl class="handoffRows">${ROWS.map(row => `<div class="handoffRow${row.key === 'open' && meaningful(handoff.open) ? ' attention' : ''}"><dt>${icon(row.glyph)}<span>${row.label}</span></dt><dd>${value(handoff[row.key], row.empty)}</dd></div>`).join('')}
<div class="handoffRow"><dt>${icon('clip')}<span>Evidence</span></dt><dd>${evidence(handoff.evidence)}</dd></div></dl>
<div class="handoffNext${next ? '' : ' none'}"><span class="handoffNextLabel">${icon('arrow')}Next</span><p>${next ? tags(renderInline(handoff.next)) : 'No next step needed.'}</p></div>
<footer class="handoffActions"><button type="button" class="handoffAction" data-handoff-copy="${index}">${icon('copy')}<span>Copy</span></button><button type="button" class="handoffAction" data-handoff-catchup>${icon('sunrise')}<span>Catch-up</span></button></footer>
</section>`;
}

/** Markdown with every complete receipt replaced by its card. A rule placed just before a receipt is dropped. */
export function renderReply(text: string): { html: string; handoffs: Handoff[] } {
  const matches = findHandoffs(text);
  if (!matches.length) return { html: renderMarkdown(text), handoffs: [] };
  let html = ''; let cursor = 0;
  matches.forEach((match, index) => {
    html += renderMarkdown(text.slice(cursor, match.start).replace(/\n\s*(?:---|\*\*\*|___)\s*\n*$/, '\n'));
    html += handoffCard(match.handoff, index);
    cursor = match.end;
  });
  html += renderMarkdown(text.slice(cursor));
  return { html, handoffs: matches.map(match => match.handoff) };
}

/** Wires the card buttons. copy receives the receipt as Markdown; catchup opens the review. */
export function wireHandoffs(root: HTMLElement, handoffs: Handoff[], copy: (text: string) => void, catchup: () => void) {
  root.querySelectorAll<HTMLButtonElement>('[data-handoff-copy]').forEach(button => {
    const handoff = handoffs[Number(button.dataset.handoffCopy)];
    button.title = 'Copy this handoff as Markdown';
    if (handoff) button.addEventListener('click', () => copy(handoffMarkdown(handoff)));
  });
  root.querySelectorAll<HTMLButtonElement>('[data-handoff-catchup]').forEach(button => {
    button.title = 'Open Catch-up across the projects you follow';
    button.addEventListener('click', catchup);
  });
}
