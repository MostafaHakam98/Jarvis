import * as vscode from 'vscode';
import { ActionFailure } from '@jarvis/audio/errors';
import { MAX_TEXT_BYTES, readsContents, workspaceFileAttachment } from './attachments.js';
import type { Attachment } from './chat.js';
import {
  formatDiagnostics, formatFolderListing, formatSymbol, formatTabs, formatTerminal, rankPaths, selectionContext,
  type ContextRef, type DiagnosticLine, type EditorSuggestions, type MentionItem, type TabLine, type TerminalCapture,
} from './context-format.js';
import { gitChanges, isRepository } from './git-context.js';
import type { ContextSource } from './platform.js';

const MAX_TABS = 20;
const MAX_FILES = 20_000;
const FOLDER_LISTING = 300;
const FOLDER_SCAN = 2_000;
const TERMINAL_KEEP = 64_000;
const id = () => crypto.randomUUID().slice(0, 8);
const severities = ['error', 'warning', 'info', 'hint'] as const;
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1) || path;
const short = (text: string, length = 60) => text.length > length ? `${text.slice(0, length - 1)}…` : text;

/** The URI behind a tab, for text, diff (the modified side) and notebook tabs. */
function tabUri(tab: vscode.Tab): vscode.Uri | undefined {
  const input = tab.input;
  if (input instanceof vscode.TabInputText || input instanceof vscode.TabInputNotebook) return input.uri;
  if (input instanceof vscode.TabInputTextDiff || input instanceof vscode.TabInputNotebookDiff) return input.modified;
  return undefined;
}

/**
 * The editor as a source of context for every chat in this window: suggestions (names only), @-mention search, and
 * reading what the user picked. Terminal output of the last command per terminal stays in memory only, and only
 * reaches a prompt when the user attaches it.
 */
export class EditorContext implements ContextSource, vscode.Disposable {
  private readonly listeners = new Set<() => void>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly captures = new Map<vscode.Terminal, TerminalCapture>();
  private readonly executions = new Map<vscode.TerminalShellExecution, TerminalCapture>();
  private lastTerminal: vscode.Terminal | undefined;
  private files: Promise<{ path: string; uri: string }[]> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private repository = false;
  /** One snapshot per change, shared by every chat pane. */
  private cached: EditorSuggestions | undefined;

  constructor(private readonly editor: () => vscode.TextEditor | undefined, private readonly cwd: string | undefined) {
    const changed = () => this.changed();
    const filesChanged = () => { this.files = undefined; };
    const watcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
    this.subscriptions.push(watcher, watcher.onDidCreate(filesChanged), watcher.onDidDelete(filesChanged),
      vscode.workspace.onDidChangeWorkspaceFolders(filesChanged),
      vscode.window.onDidChangeActiveTextEditor(changed),
      vscode.window.onDidChangeTextEditorSelection(changed),
      vscode.window.tabGroups.onDidChangeTabs(changed),
      vscode.languages.onDidChangeDiagnostics(changed),
      vscode.window.onDidChangeActiveTerminal(terminal => { if (terminal && this.captures.has(terminal)) this.lastTerminal = terminal; changed(); }),
      vscode.window.onDidCloseTerminal(terminal => { this.captures.delete(terminal); if (this.lastTerminal === terminal) this.lastTerminal = undefined; changed(); }),
      vscode.window.onDidStartTerminalShellExecution(event => void this.capture(event)),
      vscode.window.onDidEndTerminalShellExecution(event => {
        const capture = this.executions.get(event.execution);
        if (capture) { capture.running = false; if (event.exitCode !== undefined) capture.exitCode = event.exitCode; this.executions.delete(event.execution); changed(); }
      }),
    );
    if (cwd) void isRepository(cwd).then(value => { this.repository = value; changed(); });
  }

  onDidChange(listener: () => void) { this.listeners.add(listener); return { dispose: () => { this.listeners.delete(listener); } }; }
  /** Selection changes arrive on every keystroke; views get one update per pause. */
  private changed() { this.cached = undefined; clearTimeout(this.timer); this.timer = setTimeout(() => { for (const listener of this.listeners) listener(); }, 150); }

  dispose() { clearTimeout(this.timer); this.listeners.clear(); this.captures.clear(); for (const item of this.subscriptions) item.dispose(); }

  /** Keeps the tail of each terminal's latest command. Off with jarvis.terminalCapture. */
  private async capture(event: vscode.TerminalShellExecutionStartEvent) {
    if (!vscode.workspace.getConfiguration('jarvis').get('terminalCapture', true)) return;
    const capture: TerminalCapture = { terminal: event.terminal.name, command: event.execution.commandLine.value.trim(), output: '', running: true,
      ...(event.execution.cwd ? { cwd: vscode.workspace.asRelativePath(event.execution.cwd, false) } : {}) };
    if (!capture.command) return;
    this.captures.set(event.terminal, capture); this.executions.set(event.execution, capture); this.lastTerminal = event.terminal;
    this.changed();
    try {
      for await (const data of event.execution.read()) {
        capture.output += data;
        if (capture.output.length > TERMINAL_KEEP * 1.5) capture.output = capture.output.slice(-TERMINAL_KEEP);
      }
    } catch { /* The terminal closed: keep what was read. */ }
  }

  private readable(uri: vscode.Uri) {
    return ['file', 'untitled', 'vscode-remote'].includes(uri.scheme) || !!vscode.workspace.workspaceFolders?.some(folder => folder.uri.scheme === uri.scheme);
  }
  /** Workspace files by relative path; others by their full path. Kept within the 200-character attachment label limit. */
  private label(uri: vscode.Uri): string {
    if (uri.scheme === 'untitled') return vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString())?.fileName.split(/[\\/]/).at(-1) ?? uri.path;
    const inside = !!vscode.workspace.getWorkspaceFolder(uri);
    const text = inside ? vscode.workspace.asRelativePath(uri, (vscode.workspace.workspaceFolders?.length ?? 0) > 1) : uri.scheme === 'file' ? uri.fsPath : uri.path;
    return text.length > 200 ? `…${text.slice(-199)}` : text;
  }
  private textEditor() {
    const editor = this.editor();
    return editor && this.readable(editor.document.uri) ? editor : undefined;
  }

  snapshot(): EditorSuggestions { return this.cached ??= this.read(); }
  private read(): EditorSuggestions {
    const editor = this.textEditor();
    const active = editor?.document.uri;
    const seen = new Set(active ? [active.toString()] : []);
    const tabs: EditorSuggestions['tabs'] = [];
    // The active group's tabs first: what the user is working with.
    const groups = [...vscode.window.tabGroups.all].sort((a, b) => Number(b.isActive) - Number(a.isActive));
    for (const tab of groups.flatMap(group => group.tabs)) {
      const uri = tabUri(tab);
      if (!uri || !this.readable(uri) || seen.has(uri.toString()) || tabs.length >= MAX_TABS) continue;
      seen.add(uri.toString()); tabs.push({ uri: uri.toString(), label: this.label(uri), ...(tab.isDirty ? { dirty: true } : {}) });
    }
    const counts = (diagnostics: readonly vscode.Diagnostic[]) => diagnostics.filter(item => item.severity <= vscode.DiagnosticSeverity.Warning).length;
    const selection = editor && !editor.selection.isEmpty ? editor.selection : undefined;
    const terminal = (vscode.window.activeTerminal && this.captures.get(vscode.window.activeTerminal)) ?? (this.lastTerminal && this.captures.get(this.lastTerminal));
    return {
      ...(active ? { active: { uri: active.toString(), label: this.label(active) } } : {}),
      ...(selection && active ? { selection: { label: `${basename(this.label(active))}:${selection.start.line + 1}-${selection.end.line + 1}` } } : {}),
      tabs,
      problems: { file: active ? counts(vscode.languages.getDiagnostics(active)) : 0, workspace: vscode.languages.getDiagnostics().reduce((sum, [, items]) => sum + counts(items), 0) },
      git: this.repository,
      ...(terminal ? { terminal: { label: short(terminal.command, 40) } } : {}),
    };
  }

  /** files.exclude and search.exclude, as findFiles only applies files.exclude by default and none once a pattern is given. */
  private exclude(): string {
    const patterns = new Set(['**/node_modules/**', '**/.git/**']);
    for (const section of ['files.exclude', 'search.exclude']) {
      const values = vscode.workspace.getConfiguration().get<Record<string, unknown>>(section) ?? {};
      for (const [pattern, on] of Object.entries(values)) if (on === true && !/[{}]/.test(pattern)) patterns.add(pattern);
    }
    return `{${[...patterns].join(',')}}`;
  }
  private fileList() {
    this.files ??= Promise.resolve(vscode.workspace.findFiles('**/*', this.exclude(), MAX_FILES)).then(uris => uris.map(uri => ({ path: this.label(uri), uri: uri.toString() })).sort((a, b) => a.path.localeCompare(b.path)))
      .catch(error => { this.files = undefined; throw error; });
    return this.files;
  }

  async search(query: string): Promise<MentionItem[]> {
    const text = query.trim();
    if (!text || !vscode.workspace.workspaceFolders?.length) return [];
    const files = await this.fileList();
    const byPath = new Map(files.map(file => [file.path, file.uri]));
    const items: MentionItem[] = rankPaths(text, files.map(file => file.path), 12).map(path => ({
      kind: 'file', label: basename(path), detail: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', ref: { kind: 'uri', uri: byPath.get(path)! } }));
    // Folders whose own name matches, derived from the file list.
    const folders = new Set<string>();
    for (const file of files) for (let at = file.path.indexOf('/'); at > 0; at = file.path.indexOf('/', at + 1)) folders.add(file.path.slice(0, at));
    const root = vscode.workspace.workspaceFolders[0]!.uri;
    const multi = vscode.workspace.workspaceFolders.length > 1;
    for (const folder of rankPaths(text, [...folders].filter(path => basename(path).toLowerCase().includes(text.toLowerCase())), 4)) {
      const owner = multi ? vscode.workspace.workspaceFolders.find(item => folder === item.name || folder.startsWith(`${item.name}/`)) : undefined;
      const uri = owner ? vscode.Uri.joinPath(owner.uri, folder.slice(owner.name.length + 1)) : vscode.Uri.joinPath(root, folder);
      items.push({ kind: 'folder', label: `${basename(folder)}/`, detail: folder, ref: { kind: 'uri', uri: uri.toString() } });
    }
    if (text.length >= 2) {
      const symbols = await Promise.race([
        Promise.resolve(vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', text)).catch(() => []),
        new Promise<vscode.SymbolInformation[]>(resolve => setTimeout(() => resolve([]), 1500)),
      ]);
      for (const symbol of (symbols ?? []).filter(item => this.readable(item.location.uri)).slice(0, 8)) {
        const line = symbol.location.range.start.line;
        items.push({ kind: 'symbol', label: symbol.name, detail: `${vscode.SymbolKind[symbol.kind] ?? 'Symbol'} · ${this.label(symbol.location.uri)}:${line + 1}`,
          ref: { kind: 'symbol', uri: symbol.location.uri.toString(), name: symbol.name, line } });
      }
    }
    return items;
  }

  async resolve(refs: ContextRef[]): Promise<{ attachments: Attachment[]; errors: string[]; notes: string[] }> {
    const attachments: Attachment[] = []; const errors: string[] = []; const notes: string[] = [];
    for (const ref of refs) {
      try {
        switch (ref.kind) {
          case 'uri': { const { attachment, note } = await this.file(ref.uri); attachments.push(attachment); if (note) notes.push(note); break; }
          case 'selection': attachments.push(...this.selections()); break;
          case 'symbol': attachments.push(await this.symbol(ref)); break;
          case 'problems': attachments.push(await this.problems(ref)); break;
          case 'tabs': attachments.push(this.tabs()); break;
          case 'git': attachments.push({ id: id(), ...await gitChanges(this.cwd ?? '') }); break;
          case 'terminal': attachments.push(this.terminal()); break;
        }
      } catch (error) {
        const what = ref.kind === 'uri' ? `${short(ref.uri.replace(/^file:\/\//, ''), 80)}: ` : '';
        errors.push(`${what}${error instanceof ActionFailure ? error.message : `Could not attach this: ${error instanceof Error ? error.message : String(error)}`}`);
      }
    }
    return { attachments, errors, notes };
  }

  private parse(text: string): vscode.Uri {
    let uri: vscode.Uri;
    try { uri = vscode.Uri.parse(text, true); } catch { throw new ActionFailure('This is not a file Jarvis can read.'); }
    // In a remote window the UI names dragged files vscode-remote://host/path; this (remote) extension host sees them as file:///path.
    if (uri.scheme === 'vscode-remote' && vscode.env.remoteName && !vscode.workspace.workspaceFolders?.some(folder => folder.uri.scheme === 'vscode-remote')) uri = vscode.Uri.file(uri.path);
    if (!this.readable(uri)) throw new ActionFailure('Jarvis attaches files from the workspace, this computer or unsaved editors.');
    return uri;
  }

  /** Unsaved editors are read as shown; folders become a listing; files their contents, or a reference when too large. */
  private async file(text: string): Promise<{ attachment: Attachment; note?: string }> {
    const uri = this.parse(text);
    const label = this.label(uri);
    const open = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
    if (open && (open.isDirty || open.isUntitled)) {
      const bytes = new TextEncoder().encode(open.getText());
      const result = workspaceFileAttachment(label, bytes.length, bytes.length <= MAX_TEXT_BYTES ? bytes : undefined);
      // A reference reads the saved file, which lacks the unsaved edits: say so.
      return result.note && open.isDirty ? { ...result, note: `${result.note} Save it first if the agent needs your unsaved changes.` } : result;
    }
    if (uri.scheme === 'untitled') throw new ActionFailure('This unsaved editor was closed.');
    const stat = await vscode.workspace.fs.stat(uri).then(value => value, () => { throw new ActionFailure('This file no longer exists or cannot be read.'); });
    if (stat.type & vscode.FileType.Directory) {
      const found = await vscode.workspace.findFiles(new vscode.RelativePattern(uri, '**/*'), this.exclude(), FOLDER_SCAN);
      const prefix = uri.path.endsWith('/') ? uri.path : `${uri.path}/`;
      const entries = found.map(item => item.path.startsWith(prefix) ? item.path.slice(prefix.length) : item.path).sort();
      if (!entries.length) throw new ActionFailure(`${label} has no files to attach (or only excluded ones).`);
      return { attachment: { id: id(), label: `${label}/`, content: formatFolderListing(`${label}/`, entries.slice(0, FOLDER_LISTING), entries.length, entries.length >= FOLDER_SCAN) } };
    }
    return workspaceFileAttachment(label, stat.size, readsContents(label, stat.size) ? await vscode.workspace.fs.readFile(uri) : undefined);
  }

  private selections(): Attachment[] {
    const editor = this.textEditor();
    if (!editor) throw new ActionFailure('Open a file in the editor first.');
    const chosen = editor.selections.filter(selection => !selection.isEmpty);
    if (!chosen.length) throw new ActionFailure('Select some code in the editor first.');
    const path = this.label(editor.document.uri);
    return chosen.map(selection => ({ id: id(), ...selectionContext(path, editor.document.languageId,
      { text: editor.document.getText(selection), startLine: selection.start.line + 1, endLine: selection.end.line + 1 }) }));
  }

  /** The symbol's whole definition, found through the document's symbols; otherwise the 40 lines from its name. */
  private async symbol(ref: Extract<ContextRef, { kind: 'symbol' }>): Promise<Attachment> {
    const uri = this.parse(ref.uri);
    const document = await vscode.workspace.openTextDocument(uri);
    const symbols = await Promise.resolve(vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>('vscode.executeDocumentSymbolProvider', uri)).catch(() => undefined) ?? [];
    let range: vscode.Range | undefined;
    const visit = (items: (vscode.DocumentSymbol | vscode.SymbolInformation)[]) => {
      for (const item of items) {
        const full = 'location' in item ? item.location.range : item.range;
        const name = 'location' in item ? item.location.range : item.selectionRange;
        if (item.name === ref.name && name.start.line <= ref.line && full.end.line >= ref.line) range = full;
        if ('children' in item) visit(item.children);
      }
    };
    visit(symbols);
    const line = Math.min(ref.line, document.lineCount - 1);
    range ??= new vscode.Range(line, 0, Math.min(line + 40, document.lineCount - 1), Number.MAX_SAFE_INTEGER);
    if (range.start.line === range.end.line) range = new vscode.Range(range.start.line, 0, Math.min(range.start.line + 40, document.lineCount - 1), Number.MAX_SAFE_INTEGER);
    const path = this.label(uri);
    return { id: id(), label: `${ref.name} (${basename(path)}:${range.start.line + 1})`,
      content: formatSymbol(ref.name, path, range.start.line + 1, range.end.line + 1, document.languageId, document.getText(range)) };
  }

  private async problems(ref: Extract<ContextRef, { kind: 'problems' }>): Promise<Attachment> {
    const fileUri = ref.scope === 'file' ? ref.uri ? this.parse(ref.uri) : this.textEditor()?.document.uri : undefined;
    if (ref.scope === 'file' && !fileUri) throw new ActionFailure('Open a file in the editor first.');
    const entries: [vscode.Uri, readonly vscode.Diagnostic[]][] = fileUri ? [[fileUri, vscode.languages.getDiagnostics(fileUri)]] : vscode.languages.getDiagnostics();
    const document = fileUri ? vscode.workspace.textDocuments.find(doc => doc.uri.toString() === fileUri.toString()) ?? await vscode.workspace.openTextDocument(fileUri).then(doc => doc, () => undefined) : undefined;
    const lines: DiagnosticLine[] = [];
    for (const [uri, diagnostics] of entries) {
      if (!this.readable(uri)) continue;
      for (const item of diagnostics) {
        if (ref.line !== undefined ? !(item.range.start.line <= ref.line && item.range.end.line >= ref.line)
          : item.severity > (fileUri ? vscode.DiagnosticSeverity.Information : vscode.DiagnosticSeverity.Warning)) continue;
        const code = typeof item.code === 'object' ? item.code.value : item.code;
        lines.push({ path: this.label(uri), line: item.range.start.line + 1, column: item.range.start.character + 1, severity: severities[item.severity] ?? 'error', message: item.message,
          ...(item.source ? { source: item.source } : {}), ...(code !== undefined ? { code: String(code) } : {}),
          ...(document && item.range.start.line < document.lineCount ? { text: document.lineAt(item.range.start.line).text } : {}) });
      }
    }
    const scope = fileUri ? this.label(fileUri) : 'the workspace';
    if (!lines.length) throw new ActionFailure(fileUri ? `VS Code reports no problems${ref.line !== undefined ? ` on line ${ref.line + 1}` : ''} in ${scope}.` : 'VS Code reports no errors or warnings in the workspace.');
    let content = formatDiagnostics(ref.line !== undefined ? `${scope}, line ${ref.line + 1}` : scope, lines);
    // One problem (Fix with Jarvis): the code around it, so the agent starts with what the user sees.
    if (ref.line !== undefined && document) {
      const start = Math.max(0, ref.line - 8); const end = Math.min(document.lineCount - 1, ref.line + 8);
      content += `\n\nCode around line ${ref.line + 1} (lines ${start + 1}-${end + 1}):\n\`\`\`${document.languageId}\n${document.getText(new vscode.Range(start, 0, end, Number.MAX_SAFE_INTEGER))}\n\`\`\``;
    }
    const label = ref.line !== undefined ? `Problem at ${basename(scope)}:${ref.line + 1}` : fileUri ? `Problems in ${basename(scope)} (${lines.length})` : `Workspace problems (${lines.length})`;
    return { id: id(), label, content };
  }

  private tabs(): Attachment {
    const tabs: TabLine[] = [];
    vscode.window.tabGroups.all.forEach((group, index) => {
      for (const tab of group.tabs) {
        const uri = tabUri(tab);
        if (uri && this.readable(uri)) tabs.push({ label: this.label(uri), active: tab.isActive && group.isActive, dirty: tab.isDirty, group: index + 1 });
      }
    });
    if (!tabs.length) throw new ActionFailure('No editor tabs are open.');
    return { id: id(), label: `Open tabs (${tabs.length})`, content: formatTabs(tabs) };
  }

  private terminal(): Attachment {
    const active = vscode.window.activeTerminal;
    const capture = (active && this.captures.get(active)) ?? (this.lastTerminal && this.captures.get(this.lastTerminal));
    if (!capture) {
      throw new ActionFailure(!vscode.workspace.getConfiguration('jarvis').get('terminalCapture', true) ? 'Terminal capture is off (setting jarvis.terminalCapture).'
        : vscode.window.terminals.length ? 'No terminal command was captured yet. Jarvis sees commands run after it started, in terminals with shell integration (on by default).'
        : 'Open a terminal and run a command first.');
    }
    return { id: id(), label: `Terminal: ${short(capture.command, 40)}`, content: formatTerminal({ ...capture }) };
  }
}
