/**
 * Editor context Jarvis can attach: the references the view sends, the suggestions the host offers, and the
 * plain-text formats each one becomes in the prompt. Pure, with no Node or VS Code imports, so the view, the
 * host and the tests share it.
 */
import { ActionFailure } from '@jarvis/audio/errors';

/** Something to attach. The host resolves each reference into ordinary, visible and removable attachments. */
export type ContextRef =
  /** A file or folder (Explorer, editor tab, @-mention, drop). */
  | { kind: 'uri'; uri: string }
  /** The selection in the active editor. */
  | { kind: 'selection' }
  /** A symbol's definition. line: zero-based line of the symbol's name. */
  | { kind: 'symbol'; uri: string; name: string; line: number }
  /** Problems (diagnostics). uri and line narrow it to one file, or to one line of that file. */
  | { kind: 'problems'; scope: 'file' | 'workspace'; uri?: string | undefined; line?: number | undefined }
  /** The list of open editor tabs. */
  | { kind: 'tabs' }
  /** Uncommitted Git changes in the workspace folder. */
  | { kind: 'git' }
  /** The last command run in the active terminal, and its output. */
  | { kind: 'terminal' };

/** What the editor offers as context right now. Shown as suggestions only; nothing is sent until the user picks it. */
export interface EditorSuggestions {
  active?: { uri: string; label: string };
  selection?: { label: string };
  /** Open text tabs other than the active one, most recently active first. */
  tabs: { uri: string; label: string; dirty?: boolean }[];
  /** Error and warning counts: in the active file and in the whole workspace. */
  problems: { file: number; workspace: number };
  git: boolean;
  /** The last captured terminal command, when shell integration captured one. */
  terminal?: { label: string };
}

export type MentionKind = 'file' | 'folder' | 'tab' | 'symbol' | 'context';
export interface MentionItem { kind: MentionKind; label: string; detail?: string; ref: ContextRef }

/** Text context stays within the same 32 KB budget as attached text files. */
export const CONTEXT_TEXT_LIMIT = 32_000;

/** Keeps the start of long text and says how much was left out. */
export function clipText(text: string, limit = CONTEXT_TEXT_LIMIT, note = 'truncated'): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n… (${note}: ${text.length - limit} more characters)`;
}

/** Keeps the end of long text (terminal output reads bottom-up). */
export function tailText(text: string, limit = CONTEXT_TEXT_LIMIT): string {
  if (text.length <= limit) return text;
  return `… (${text.length - limit} earlier characters omitted)\n${text.slice(-limit)}`;
}

/** Removes terminal colour, cursor and title escape sequences, and resolves carriage-return progress lines. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b[@-Z\\-_]/g, '');
  return plain.split('\n').map(line => line.replace(/\r+$/, '').split('\r').at(-1) ?? '').join('\n');
}

export const formatBytes = (size: number) => size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;

/** A file whose contents are not inlined: the agent works in the same folder and can open it itself. */
export function fileReference(label: string, size: number, reason: string): string {
  return `Attached file reference: ${label} (${formatBytes(size)}; ${reason}). Its contents are not included: open the file from the workspace if you need them.`;
}

export interface DiagnosticLine {
  path: string;
  /** One-based. */
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source?: string;
  code?: string;
  /** The source line, when it was cheap to read. */
  text?: string;
}
const severityRank = { error: 0, warning: 1, info: 2, hint: 3 } as const;
export function sortDiagnostics(items: DiagnosticLine[]): DiagnosticLine[] {
  return [...items].sort((a, b) => severityRank[a.severity] - severityRank[b.severity] || a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column);
}
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** Problems as one line each, errors first. limit: how many to list. */
export function formatDiagnostics(scope: string, items: DiagnosticLine[], limit = 100): string {
  const sorted = sortDiagnostics(items);
  const errors = items.filter(item => item.severity === 'error').length;
  const warnings = items.filter(item => item.severity === 'warning').length;
  const others = items.length - errors - warnings;
  const counts = [plural(errors, 'error'), plural(warnings, 'warning'), ...(others ? [`${others} other`] : [])].join(', ');
  const lines = sorted.slice(0, limit).map(item => {
    const code = item.code ? ` ${item.code}` : '';
    const source = item.source ? ` (${item.source})` : '';
    const text = item.text?.trim() ? `\n    ${item.line} | ${item.text.trim().slice(0, 200)}` : '';
    return `- ${item.path}:${item.line}:${item.column} ${item.severity}${code}: ${item.message.replace(/\s*\n\s*/g, ' ')}${source}${text}`;
  });
  const more = sorted.length > limit ? `\n… and ${sorted.length - limit} more not listed.` : '';
  return clipText(`Problems reported by VS Code in ${scope} (${counts}):\n${lines.join('\n')}${more}`);
}

export interface TabLine { label: string; active?: boolean; dirty?: boolean; group?: number }
export function formatTabs(tabs: TabLine[]): string {
  const groups = new Set(tabs.map(tab => tab.group ?? 1)).size;
  const lines = tabs.map(tab => {
    const notes = [tab.active ? 'active' : '', tab.dirty ? 'unsaved changes' : '', groups > 1 ? `group ${tab.group ?? 1}` : ''].filter(Boolean);
    return `- ${tab.label}${notes.length ? ` (${notes.join(', ')})` : ''}`;
  });
  return `Editor tabs the user has open (contents not included; open them from the workspace if needed):\n${lines.join('\n')}`;
}

/** A folder as a listing: the agent reads what it needs. total: entries found, which may exceed the listed ones. */
export function formatFolderListing(label: string, entries: string[], total = entries.length, capped = false): string {
  const more = total > entries.length ? `\n… and ${total - entries.length}${capped ? '+' : ''} more.` : '';
  const count = capped ? `${total}+ files` : plural(total, 'file');
  return clipText(`Attached folder ${label} (${count}; contents not included, open the files from the workspace if needed):\n${entries.map(entry => `- ${entry}`).join('\n')}${more}`);
}

/**
 * A folder dropped from the file manager, whose path the view cannot know: its text files inlined in order until the
 * budget is spent, then the remaining names. One attachment, so a folder never uses up the per-message file limit.
 */
export function formatFolderBundle(name: string, files: { path: string; text: string }[], omitted: string[],
  limit = CONTEXT_TEXT_LIMIT - 100, measure: (text: string) => number = text => text.length): { text: string; included: number } {
  // The header and the list of left-out names are bounded (50 names of at most 100 characters), so reserving room for
  // them up front keeps the whole text within limit however many files are left out.
  const shown = (path: string) => path.length > 100 ? `…${path.slice(-99)}` : path;
  const budget = limit - 6_000 - measure(name);
  const parts: string[] = [];
  const skipped = [...omitted];
  let used = 0;
  for (const file of files) {
    const part = `=== ${file.path} ===\n${file.text}`;
    const size = measure(part) + 2;
    if (used + size > budget) { skipped.push(file.path); continue; }
    parts.push(part); used += size;
  }
  const head = `Folder ${name}: ${plural(parts.length, 'file')} included${skipped.length ? `, ${skipped.length} not included` : ''}.`;
  const rest = skipped.length ? `\n\nNot included (binary, too large, or over the size budget):\n${skipped.slice(0, 50).map(path => `- ${shown(path)}`).join('\n')}${skipped.length > 50 ? `\n… and ${skipped.length - 50} more.` : ''}` : '';
  return { text: `${head}\n\n${parts.join('\n\n')}${rest}`, included: parts.length };
}

/** running: the command had not finished when it was attached (a dev server, a watcher). */
export interface TerminalCapture { terminal: string; command: string; output: string; exitCode?: number; cwd?: string; running?: boolean }
export function formatTerminal(capture: TerminalCapture): string {
  const exit = capture.running ? ' (still running)' : capture.exitCode === undefined ? '' : ` (exit code ${capture.exitCode})`;
  const where = capture.cwd ? ` in ${capture.cwd}` : '';
  return `Output of the last command in the VS Code terminal "${capture.terminal}"${where}${exit}:\n$ ${capture.command}\n${tailText(stripAnsi(capture.output).trimEnd())}`;
}

/** Selected code, labelled path:start-end. Larger selections are refused: attaching the file is the better choice. */
export function selectionContext(path: string, languageId: string, selection: { text: string; startLine: number; endLine: number }): { label: string; content: string } {
  if (selection.text.length > CONTEXT_TEXT_LIMIT) throw new ActionFailure('That selection is too large. Attach the file instead.');
  const lines = `${selection.startLine}-${selection.endLine}`;
  return { label: `${path}:${lines}`, content: `Selected code from ${path} (lines ${lines}):\n\`\`\`${languageId}\n${selection.text}\n\`\`\`` };
}

export function formatSymbol(name: string, path: string, startLine: number, endLine: number, language: string, text: string): string {
  return `Symbol ${name} from ${path} (lines ${startLine}-${endLine}):\n\`\`\`${language}\n${clipText(text)}\n\`\`\``;
}

export function formatGitChanges(status: string, diff: string, untracked: string[]): string {
  const files = untracked.length ? `\n\nUntracked files (contents not included):\n${untracked.slice(0, 100).map(path => `- ${path}`).join('\n')}${untracked.length > 100 ? `\n… and ${untracked.length - 100} more.` : ''}` : '';
  const body = diff.trim() ? `\n\n\`\`\`diff\n${clipText(diff.trimEnd(), CONTEXT_TEXT_LIMIT - 4000, 'diff truncated, run git diff for the rest')}\n\`\`\`` : '';
  return `Uncommitted Git changes (git status, then git diff HEAD):\n${status.trimEnd()}${body}${files}`;
}

/**
 * Ranks workspace paths for an @-mention query: exact file names, then names that start with the query, names that
 * contain it, paths that contain it, and finally paths that contain its characters in order. Shorter paths win ties.
 */
export function rankPaths(query: string, paths: readonly string[], limit = 20): string[] {
  const needle = query.toLowerCase().replace(/^@/, '');
  if (!needle) return paths.slice(0, limit);
  const scored: [number, string][] = [];
  for (const path of paths) {
    const lower = path.toLowerCase();
    const name = lower.slice(lower.lastIndexOf('/') + 1);
    let score: number;
    if (name === needle) score = 0;
    else if (name.startsWith(needle)) score = 1;
    else if (name.includes(needle)) score = 2;
    else if (lower.includes(needle)) score = 3;
    else {
      let at = 0;
      for (const char of lower) if (char === needle[at]) at++;
      if (at < needle.length) continue;
      score = 4;
    }
    scored.push([score * 10_000 + Math.min(path.length, 9_999), path]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).slice(0, limit).map(([, path]) => path);
}
