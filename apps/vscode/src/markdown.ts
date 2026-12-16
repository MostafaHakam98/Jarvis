// A deliberately small Markdown renderer for agent replies. Everything is escaped first; only
// code, emphasis, headings, lists, quotes, http(s) links and links to local files become HTML.
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
const emphasis = (html: string) => html
  .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,:;!?]|$)/g, '$1<em>$2</em>')
  .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,:;!?]|$)/g, '$1<em>$2</em>');
/** [label](target), [label](<target with spaces>) and [label](target "title"), matched on already escaped text. */
const LINK = /\[([^\]\n]+)\]\((?:&lt;([^\n]+?)&gt;|([^\s)]+))(?:\s+&quot;[^\n]*?&quot;)?\)/g;
/** Absolute, home, relative and file:// paths, Windows drives, or a bare relative path with no URL scheme. */
const LOCAL = /^(?:file:\/\/|\/|~\/|\.{1,2}\/|[a-z]:[\\/])/i;
/** The target is escaped text, so it is safe inside an attribute. Other schemes (javascript:, command:, ...) stay text. */
function anchor(label: string, target: string): string | undefined {
  if (/^https?:\/\//i.test(target)) return `<a href="${target}">${label}</a>`;
  if (LOCAL.test(target) || (!/^[a-z][a-z\d+.-]*:/i.test(target) && !target.startsWith('#')))
    return `<a href="#" class="fileLink" data-file="${target}" title="${target}">${label}</a>`;
  return undefined;
}
/** Conservative inline-code detection: explicit paths, or slash-separated files/directories.
 * Bare names and expressions are ambiguous; commands, globs and URLs must remain ordinary code.
 */
function codePath(code: string): boolean {
  if (code !== code.trim() || /[<>|;&*?]/.test(code) || /\s--?\w/.test(code)) return false;
  // A single slash-prefixed word may be an agent/Telegram command, such as /stop.
  if (/^\/[^/\s]+(?:\s|$)/.test(code) && !/^\/[^/\s]+\.[^/\s]+$/.test(code)) return false;
  if (LOCAL.test(code)) return true;
  if (/\s|^[a-z][a-z\d+.-]*:/i.test(code)) return false;
  const path = code.replace(/(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/i, '');
  return /^(?:[^/\\:\s]+[/\\])+(?:[^/\\:\s]+\.[^/\\:\s]+)?$/.test(path);
}
/** One line of Markdown (code, emphasis, links) without block structure. */
export function renderInline(text: string): string { return inline(text); }
function inline(text: string): string {
  const codes: string[] = [];
  const links: string[] = [];
  const restoreCodes = (html: string, linkPaths: boolean) => html.replace(/\u0000(\d+)\u0000/g, (whole, index: string) => {
    const code = codes[Number(index)]; if (code === undefined) return whole;
    const escaped = escapeHtml(code); const label = `<code>${escaped}</code>`;
    return linkPaths && codePath(code) ? anchor(label, escaped)! : label;
  });
  let html = escapeHtml(text.replace(/`([^`\n]+)`/g, (_, code: string) => `\u0000${codes.push(code) - 1}\u0000`));
  // Links are set aside so emphasis never rewrites a path such as /a_b_c/ inside them.
  html = html.replace(LINK, (whole, label: string, angled: string | undefined, plain: string | undefined) => {
    const html = anchor(restoreCodes(emphasis(label), false), (angled ?? plain)!.trim());
    return html ? `\u0001${links.push(html) - 1}\u0001` : whole;
  });
  html = emphasis(html).replace(/\u0001(\d+)\u0001/g, (_, index: string) => links[Number(index)]!);
  return restoreCodes(html, true);
}
const cells = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
/** GitHub-style tables. Without a separator row the lines are shown as written. */
function renderTable(rows: string[]): string {
  if (rows.length < 2 || !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(rows[1]!)) return `<pre class="table">${escapeHtml(rows.join('\n'))}</pre>`;
  const align = cells(rows[1]!).map(cell => cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : '');
  const row = (line: string, tag: 'th' | 'td') => `<tr>${cells(line).map((cell, index) => `<${tag}${align[index] ? ` class="${align[index]}"` : ''}>${inline(cell)}</${tag}>`).join('')}</tr>`;
  return `<div class="tableWrap"><table><thead>${row(rows[0]!, 'th')}</thead><tbody>${rows.slice(2).map(line => row(line, 'td')).join('')}</tbody></table></div>`;
}
export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; start: number; items: string[] } | undefined;
  const flushParagraph = () => { if (paragraph.length) out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`); paragraph = []; };
  const flushList = () => {
    if (list) {
      const tag = list.ordered ? 'ol' : 'ul';
      const start = list.ordered && list.start !== 1 ? ` start="${list.start}"` : '';
      out.push(`<${tag}${start}>${list.items.map(item => `<li>${inline(item)}</li>`).join('')}</${tag}>`);
    }
    list = undefined;
  };
  const flush = () => { flushParagraph(); flushList(); };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++index < lines.length && !lines[index]!.trim().startsWith(fence[1]!)) code.push(lines[index]!);
      out.push(`<pre class="code"${fence[2] ? ` data-lang="${escapeHtml(fence[2])}"` : ''}><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { flush(); out.push(`<h${Math.min(heading[1]!.length + 2, 6)}>${inline(heading[2]!)}</h${Math.min(heading[1]!.length + 2, 6)}>`); continue; }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) { flush(); out.push('<hr>'); continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      const table: string[] = [line];
      while (index + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[index + 1]!)) table.push(lines[++index]!);
      out.push(renderTable(table));
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const quoted = [quote[1]!];
      while (index + 1 < lines.length) {
        const next = /^\s*>\s?(.*)$/.exec(lines[index + 1]!);
        if (!next) break;
        quoted.push(next[1]!); index++;
      }
      out.push(`<blockquote>${renderMarkdown(quoted.join('\n'))}</blockquote>`);
      continue;
    }
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushParagraph();
      const ordered = !!item[2];
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, start: ordered ? Number(item[2]) : 1, items: [] };
      list.items.push(item[3]!);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += ` ${line.trim()}`; continue; }
    flushList();
    paragraph.push(line);
  }
  flush();
  return out.join('');
}
