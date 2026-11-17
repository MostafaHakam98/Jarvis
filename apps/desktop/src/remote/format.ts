/** Telegram's supported HTML subset. Raw HTML is always text; only Markdown we recognize creates tags. */
interface Run { text: string; open: string; close: string }
export const escapeTelegram = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const run = (text: string, open = '', close = ''): Run => ({ text, open, close });
function inline(text: string, open = '', close = '', depth = 0): Run[] {
  if (depth > 4) return [run(text, open, close)];
  const pattern = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|_([^_\n]+)_|~~([^~\n]+)~~/g;
  const out: Run[] = []; let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index! > at) out.push(run(text.slice(at, match.index), open, close));
    if (match[1] !== undefined) out.push(run(match[1], `${open}<code>`, `</code>${close}`));
    else if (match[2] !== undefined) {
      let safe = false;
      try { const url = new URL(match[3]!); safe = ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !/[\u0000-\u0020]/.test(match[3]!); } catch {}
      out.push(...(safe ? inline(match[2], `${open}<a href="${escapeTelegram(match[3]!)}">`, `</a>${close}`, depth + 1) : [run(match[0], open, close)]));
    } else {
      const content = match[4] ?? match[5] ?? match[6] ?? match[7] ?? match[8]!;
      const tag = match[4] !== undefined || match[5] !== undefined ? 'b' : match[8] !== undefined ? 's' : 'i';
      // Avoid interpreting underscores within identifiers as emphasis.
      if (match[7] !== undefined && /[\p{L}\p{N}]/u.test(text[(match.index ?? 0) - 1] ?? '')) out.push(run(match[0], open, close));
      else out.push(...inline(content, `${open}<${tag}>`, `</${tag}>${close}`, depth + 1));
    }
    at = match.index! + match[0].length;
  }
  if (at < text.length) out.push(run(text.slice(at), open, close));
  return out;
}
function markdownRuns(source: string): Run[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n'); const out: Run[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!; const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      const content: string[] = []; const language = fence[2]!.trim();
      const end = new RegExp(`^ {0,3}${fence[1]![0]}{${fence[1]!.length},}\\s*$`);
      while (++index < lines.length && !end.test(lines[index]!)) content.push(lines[index]!);
      const languageTag = /^[a-zA-Z0-9_+-]{1,40}$/.test(language) ? ` class="language-${language}"` : '';
      out.push(run(content.join('\n'), `<pre><code${languageTag}>`, '</code></pre>'));
    } else if (/^#{1,6}\s/.test(line)) out.push(...inline(line.replace(/^#{1,6}\s+/, ''), '<b>', '</b>'));
    else if (/^>\s?/.test(line)) out.push(...inline(line.replace(/^>\s?/, ''), '<blockquote>', '</blockquote>'));
    else out.push(...inline(line.replace(/^\s*[-*+] /, '• ')));
    if (index < lines.length - 1) out.push(run('\n'));
  }
  return out;
}
/** Split by visible UTF-16 length, reopening tags in each chunk; entities and surrogate pairs are never cut. */
export function telegramHtml(source: string, limit = 4096): { html: string; plain: string }[] {
  if (!Number.isInteger(limit) || limit < 2) throw new Error('Telegram chunk limit must be at least two.');
  const chunks: { html: string; plain: string }[] = []; let html = ''; let plain = '';
  const flush = () => { if (plain) chunks.push({ html, plain }); html = ''; plain = ''; };
  for (const item of markdownRuns(source)) {
    let part = '';
    const append = () => { if (part) { html += item.open + escapeTelegram(part) + item.close; plain += part; part = ''; } };
    for (const char of item.text) {
      if (plain.length + part.length + char.length > limit) { append(); flush(); }
      part += char;
    }
    append();
  }
  flush(); return chunks;
}
