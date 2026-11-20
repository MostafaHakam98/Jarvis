import { findHandoffs } from './catchup/handoff.js';
/**
 * What to say out loud from a written reply: its opening prose, skipping headings, tables, code and lists, with paths
 * shortened to file names. The rest stays on screen.
 */
export function spokenPart(markdown: string, max = 420): string {
  const prose: string[] = [];
  for (const block of markdown.replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    // Headings, tables, code, lists, and lines like "The main parts:" that introduce them.
    if (/^(```|~~~|\||#{1,6}\s|[-*+]\s|\d+[.)]\s|>)/.test(trimmed) || /[:：]\**\s*$/.test(trimmed)) { if (prose.length) break; continue; }
    prose.push(trimmed);
    if (prose.join(' ').length >= max) break;
  }
  const text = spokenText(prose.length ? prose.join('\n') : markdown)
    .replace(/(?:[\w.@-]+\/)+([\w.-]+\.\w+)/g, '$1').replace(/\b([\w-]+\.\w{1,5}):\d+(?:-\d+)?/g, '$1').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const sentences = text.match(/[^.!?؟]+[.!?؟]+/g) ?? [text];
  let kept = '';
  for (const sentence of sentences) { if (kept && (kept + sentence).length > max) break; kept += sentence; }
  return kept.trim() || text.slice(0, max);
}
const ARABIC = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/g;
const LATIN = /[A-Za-z]/g;
/** The language to read a reply in: Arabic when most letters are Arabic, otherwise the voice language (English by default). */
export function answerLanguage(text: string, fallback = ''): string {
  const arabic = text.match(ARABIC)?.length ?? 0;
  const latin = text.match(LATIN)?.length ?? 0;
  if (arabic > latin) return 'ar';
  const base = fallback.split('-')[0]?.toLowerCase() ?? '';
  return base && base !== 'ar' ? base : 'en';
}

const finish = (line: string) => /[.!?؟:;,،…]$/.test(line) ? line : `${line}.`;
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'a link'; } };
/** Inline markdown to plain words: links keep their text, raw URLs become their site, paths become file names. */
function inline(text: string): string {
  return text
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/g, (_match, url: string) => host(url))
    .replace(/\bhttps?:\/\/[^\s)<>\]]+[^\s)<>\].,;:!?'"]/g, url => host(url))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(?:[\w.@-]+\/)+([\w.-]+\.\w+)/g, '$1').replace(/\b([\w-]+\.\w{1,5}):\d+(?:-\d+)?/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2').replace(/(^|[^\w*])[*_](?=\S)([^*_\n]*?\S)[*_](?!\w)/g, '$1$2').replace(/~~(.+?)~~/g, '$1')
    .replace(/\s*(?:->|→|=>)\s*/g, ' to ').replace(/\s+&\s+/g, ' and ').replace(/\s*·\s*/g, ', ').replace(/≈\s*/g, 'about ')
    .replace(/(\w)_(?=\w)/g, '$1 ').replace(/[*#`~|<>]/g, ' ')
    .replace(/[ \t]+/g, ' ').trim();
}

/**
 * A whole reply as something pleasant to listen to: headings and list items become sentences, tables are read row by row,
 * and code blocks, images and raw links are replaced by a short mention instead of being spelled out.
 */
export function readAloudText(markdown: string, language = 'en', max = 7000): string {
  // A task receipt is a visual summary of what was just said; reading it aloud repeats the reply.
  for (const match of findHandoffs(markdown).reverse()) markdown = markdown.slice(0, match.start) + markdown.slice(match.end);
  const codeNote = language.startsWith('ar') ? 'الكود معروض على الشاشة.' : 'The code is shown on screen.';
  const lines: string[] = [];
  let fence: string | undefined;
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const fenceMark = /^\s*(```|~~~)/.exec(raw)?.[1];
    if (fence) { if (fenceMark === fence) fence = undefined; continue; }
    if (fenceMark) { fence = fenceMark; if (lines.at(-1) !== codeNote) lines.push(codeNote); continue; }
    let line = raw.trim();
    if (!line) { if (lines.at(-1) !== '') lines.push(''); continue; }
    if (/^([-*_])(\s*\1){2,}$/.test(line)) continue; // Horizontal rule.
    if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line)) continue; // Table alignment row.
    const table = /^\|(.*)\|?$/.exec(line);
    if (table) line = table[1]!.split('|').map(cell => inline(cell)).filter(Boolean).join(', ');
    else line = inline(line.replace(/^(?:>\s*)+/, '').replace(/^#{1,6}\s+/, '').replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, ''));
    if (line && /[\p{L}\p{N}]/u.test(line)) lines.push(finish(line));
  }
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('\n'), cut.lastIndexOf('؟'), cut.lastIndexOf('? '));
  return `${(end > max / 2 ? cut.slice(0, end + 1) : cut).trim()}\n${language.startsWith('ar') ? 'الباقي معروض على الشاشة.' : 'The rest is on screen.'}`;
}

/** Keep useful prose for speech; code remains available in the transcript. */
export function spokenText(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, ' Code is shown in the conversation. ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[#>*-]+\s*/gm, '').replace(/[`*_~]/g, '').trim().slice(0, 6000);
}
