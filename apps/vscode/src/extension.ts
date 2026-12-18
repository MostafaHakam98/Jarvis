import { registerInlineCompletion } from './inline-vscode.js';
import * as vscode from 'vscode';
import { ExtensionTelegram } from './connections/vscode.js';
import { ChatWorkspace, restoreOpenChats } from './workspace.js';
import { VOICE_KEY } from './voice.js';
import { renderWorkspace } from './view.js';
import { MAX_IMAGE_BYTES, readSelectedFiles } from './attachments.js';
import { repositoryIdentity } from './repository-identity.js';
import { createStoreGate, forgetDeclines, prepareWorkspaceStores, recordIdentity, type MoveAnswer } from './workspace-stores.js';
import type { EditorContext, Platform, PickItem, Secrets } from './platform.js';
import { EditorContext as EditorContextSource } from './editor-context.js';
import type { ContextRef } from './context-format.js';

/** How long the Jarvis view waits for the store check before it opens anyway (unless a move offer is on screen). */
const STORE_WAIT_MS = 15_000;

/**
 * When this window's folder moved, offer once to copy its chats, saved work and Telegram connection from
 * the old path, before those stores open; then record the folder's identity. `offer` is asked right before
 * the offer is shown: false means the Jarvis view already opened the stores, so the offer is dismissed
 * without showing it and comes back on the next window load. Resolves to the reason the stores must stay
 * closed when they hold data of another repository (or their owner cannot be confirmed), otherwise to
 * undefined. Never rejects: every error is logged and the stores open as they are.
 */
async function prepareStores(context: vscode.ExtensionContext, offer: () => boolean): Promise<string | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder || !vscode.workspace.isTrusted || process.env.JARVIS_SMOKE) return undefined;
  try {
    const identity = await repositoryIdentity(folder.uri.fsPath);
    const storage = context.globalStorageUri.fsPath;
    const outcome = await prepareWorkspaceStores({
      storage, identity, folderPath: folder.uri.fsPath,
      confirm: async (oldPath, newPath): Promise<MoveAnswer> => {
        if (!offer()) {
          console.info(`Jarvis postponed the offer to move the data of ${oldPath} to the next window load: the Jarvis view already opened this folder's stores.`);
          return 'dismiss';
        }
        const answer = await vscode.window.showInformationMessage(`${newPath} looks like the same repository as ${oldPath}, which is gone (same first commit and remote). Move its Jarvis data here?`, {
          modal: true,
          detail: 'Jarvis copies the chats, saved work and Telegram connection of the old location to this one. The old copy stays where it is. Check this is your repository moved, not another clone: the first commit and remote are not proof. Don\'t move keeps this location separate and does not ask again (the command "Jarvis: Offer to bring moved data again" undoes that). Cancel asks again on the next window load, as long as Jarvis has not stored anything here yet.',
        }, 'Move', "Don't move");
        return answer === 'Move' ? 'move' : answer === "Don't move" ? 'decline' : 'dismiss';
      },
    });
    if (outcome.kind === 'conflict') {
      // `offer()` holds the view until this check ends; false means a slow check let the view open the stores
      // already. Then they may now mix two repositories: recording this folder marks them contested, so
      // they are never offered for a move, and a reload keeps them closed.
      const opened = !offer();
      if (opened) await recordIdentity(storage, identity, folder.uri.fsPath);
      void vscode.window.showWarningMessage(opened ? `${outcome.reason} The Jarvis view opened before this check finished: reload the window to close it.` : outcome.reason);
      return opened ? undefined : outcome.reason;
    }
    if (outcome.kind === 'failed') void vscode.window.showErrorMessage(`Jarvis could not move the data of ${outcome.from}: ${outcome.reason}`);
    else if (outcome.kind === 'moved') {
      // The pane layout is workspace state of the old folder; reopen every pane whose work was copied before
      // the view (which waits for this check) creates the chats, so each pane finds its saved work.
      await restoreOpenChats(context.workspaceState, outcome.panes);
      const left = outcome.skipped.length ? ` ${outcome.skipped.length} unreadable file(s) stayed at the old location.` : '';
      void vscode.window.showInformationMessage(`Jarvis copied ${outcome.chats} chat(s), ${outcome.work} saved work record(s)${outcome.telegram ? ' and the Telegram connection' : ''} from ${outcome.from}. The old copy stays there.${left}`);
    }
  } catch (error) { console.warn('Jarvis could not check whether this folder moved:', error); }
  return undefined;
}

/** The Jarvis view of a window whose folder's stores stay closed: the reason as plain text, no script. */
function closedStoresPage(reason: string): string {
  const text = reason.replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]!);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';"></head><body><h3>Jarvis did not open this folder's data</h3><p>${text}</p><p>Reload the window once the data has been moved, or when the reason above says to check again.</p></body></html>`;
}

/** Saycraft became Jarvis: copy settings people chose under saycraft.* once. The old values are left in place. */
async function migrateSettings(context: vscode.ExtensionContext) {
  const properties = context.extension.packageJSON.contributes.configuration.properties as Record<string, { scope?: string }>;
  const keys = Object.keys(properties).filter(key => key.startsWith('jarvis.')).map(key => key.slice(7));
  const global = !context.globalState.get('jarvis.migrated.v2');
  const workspace = !context.workspaceState.get('jarvis.migrated.v2');
  if (!global && !workspace) return;
  const migrate = async (scope?: vscode.Uri) => {
    const before = vscode.workspace.getConfiguration('saycraft', scope); const after = vscode.workspace.getConfiguration('jarvis', scope);
    for (const key of keys) {
      const old = before.inspect(key); const now = after.inspect(key);
      const settingScope = properties[`jarvis.${key}`]?.scope ?? 'window';
      // Application/machine settings cannot be written to a workspace; invalid old entries stay untouched.
      const inWorkspace = settingScope !== 'application' && settingScope !== 'machine';
      const inFolder = ['resource', 'language-overridable', 'machine-overridable'].includes(settingScope);
      if (scope && workspace) {
        if (inFolder && old?.workspaceFolderValue !== undefined && now?.workspaceFolderValue === undefined) await after.update(key, old.workspaceFolderValue, vscode.ConfigurationTarget.WorkspaceFolder);
      } else if (!scope) {
        if (global && old?.globalValue !== undefined && now?.globalValue === undefined) await after.update(key, old.globalValue, vscode.ConfigurationTarget.Global);
        if (workspace && inWorkspace && old?.workspaceValue !== undefined && now?.workspaceValue === undefined && vscode.workspace.workspaceFolders) await after.update(key, old.workspaceValue, vscode.ConfigurationTarget.Workspace);
      }
    }
  };
  await migrate();
  for (const folder of vscode.workspace.workspaceFolders ?? []) await migrate(folder.uri);
  await context.globalState.update('jarvis.migrated.v2', true);
  await context.workspaceState.update('jarvis.migrated.v2', true);
}

export async function setVoiceKey(secrets: Secrets): Promise<boolean> {
  if (await secrets.get(VOICE_KEY)) {
    const action = await vscode.window.showQuickPick(['Replace voice key', 'Remove voice key'], { title: 'Jarvis voice key' });
    if (action === 'Remove voice key') { await secrets.delete(VOICE_KEY); return false; }
    if (!action) return true;
  }
  const key = await vscode.window.showInputBox({
    title: 'Jarvis voice: OpenAI API key', password: true, ignoreFocusOut: true, placeHolder: 'sk-...',
    prompt: 'Voice uses OpenAI speech-to-text. The key is kept in VS Code secret storage and only used to transcribe your recordings. Typing works without a key.',
  });
  if (!key?.trim()) return false;
  await secrets.store(VOICE_KEY, key.trim());
  return true;
}

function editorContext(editor: vscode.TextEditor | undefined): EditorContext | undefined {
  if (!editor || editor.document.uri.scheme !== 'file') return undefined;
  const { selection, document } = editor;
  return { path: vscode.workspace.asRelativePath(document.uri, false), languageId: document.languageId,
    ...(selection.isEmpty ? {} : { selection: { text: document.getText(selection), startLine: selection.start.line + 1, endLine: selection.end.line + 1 } }) };
}

/** Jarvis inside a VS Code webview view. */
function vscodePlatform(context: vscode.ExtensionContext, view: vscode.WebviewView, editor: () => vscode.TextEditor | undefined, source: EditorContextSource): Platform {
  const config = () => vscode.workspace.getConfiguration('jarvis');
  const folder = vscode.workspace.workspaceFolders?.[0];
  view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')] };
  view.webview.html = renderWorkspace({
    nonce: crypto.randomUUID().replaceAll('-', ''), cspSource: view.webview.cspSource,
    script: view.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview.js')).toString(),
    style: view.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'dist', 'style.css')).toString(),
  });
  return {
    folder: folder ? { name: folder.name, path: folder.uri.fsPath } : undefined,
    storage: context.globalStorageUri.fsPath,
    resource: name => vscode.Uri.joinPath(context.extensionUri, 'resources', name).fsPath,
    remote: !!vscode.env.remoteName,
    settings: {
      get: <T>(key: string, fallback: T) => config().get<T>(key, fallback),
      update: (key, value) => config().update(key, value, vscode.ConfigurationTarget.Global),
      onDidChange: listener => vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('jarvis')) listener(key => event.affectsConfiguration(`jarvis.${key}`));
      }),
    },
    workspaceState: context.workspaceState,
    globalState: context.globalState,
    secrets: context.secrets,
    post: message => void view.webview.postMessage(message),
    onMessage: listener => view.webview.onDidReceiveMessage(listener),
    onHidden: listener => view.onDidChangeVisibility(() => { if (!view.visible) listener(); }),
    copy: text => Promise.resolve(vscode.env.clipboard.writeText(text)),
    openExternal: async url => { await vscode.env.openExternal(vscode.Uri.parse(url)); },
    chooseFolder: async () => (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title: 'Follow a project in Catch-up', openLabel: 'Follow' }))?.[0]?.fsPath,
    // Another project opens in its own window, so this window's chats and queues are untouched.
    openProject: async path => { await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), { forceNewWindow: true }); },
    openFile: async ({ path, kind, line }) => {
      const uri = vscode.Uri.file(path);
      const inWorkspace = !!vscode.workspace.getWorkspaceFolder(uri);
      if (kind === 'text') {
        const at = line ? new vscode.Position(line - 1, 0) : undefined;
        await vscode.window.showTextDocument(uri, { preview: true, ...(at ? { selection: new vscode.Range(at, at) } : {}) });
      } else if (kind === 'image') await vscode.commands.executeCommand('vscode.open', uri);
      // Folders and binary files (archives, executables) are revealed, never run. Remote files have no local OS folder to show.
      else if (inWorkspace) await vscode.commands.executeCommand('revealInExplorer', uri);
      else if (!vscode.env.remoteName) await vscode.commands.executeCommand('revealFileInOS', uri);
      else await vscode.commands.executeCommand('vscode.open', uri);
    },
    async pick<T>(options: Parameters<Platform['pick']>[0]) {
      type Item = vscode.QuickPickItem & { item: PickItem<T> };
      const pick = vscode.window.createQuickPick<Item>();
      pick.title = options.title; pick.placeholder = options.placeholder; pick.busy = true;
      const toItem = (item: PickItem<T>): Item => ({ label: item.label, ...(item.description ? { description: item.description } : {}), item });
      const fresh = { ...toItem(options.first as PickItem<T>), label: `$(add) ${options.first.label}` };
      pick.items = [fresh];
      pick.show();
      const chosen = new Promise<Item | undefined>(resolve => {
        pick.onDidAccept(() => resolve(pick.selectedItems[0]));
        pick.onDidHide(() => resolve(undefined));
      });
      let done = false;
      void options.load().then(loaded => {
        if (done) return;
        pick.items = [fresh, ...(loaded.items as PickItem<T>[]).map(toItem)];
        if (loaded.placeholder) pick.placeholder = loaded.placeholder;
        pick.busy = false;
      });
      const result = await chosen;
      done = true; pick.dispose();
      return result?.item;
    },
    async saveFile(name, bytes) {
      const uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(name), filters: { 'Jarvis chat': ['json'] } });
      if (uri) await vscode.workspace.fs.writeFile(uri, bytes);
    },
    async chooseFiles(purpose = 'attachments') {
      // Attachments accept any file: the validator decides (images, UTF-8 text). The extension list only orders the picker.
      const files = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: purpose === 'history' ? 'Import chat' : 'Attach', ...(vscode.workspace.workspaceFolders?.[0] ? { defaultUri: vscode.workspace.workspaceFolders[0].uri } : {}),
        filters: purpose === 'history' ? { 'Chat history': ['json', 'jsonl'] } : { 'All files': ['*'], 'Images': ['png', 'jpg', 'jpeg', 'webp', 'gif'] } });
      return readSelectedFiles((files ?? []).map(uri => ({ name: purpose === 'history' ? uri.path.split('/').at(-1) || 'Attachment' : vscode.workspace.asRelativePath(uri, false).slice(-200),
        size: async () => (await vscode.workspace.fs.stat(uri)).size, read: async () => vscode.workspace.fs.readFile(uri) })),
      purpose === 'history' ? 20 * 1024 * 1024 : MAX_IMAGE_BYTES,
      purpose === 'history' ? 'Chat imports must be 20 MB or smaller.' : 'Attachments must be 5 MB or smaller.');
    },
    editor: () => editorContext(editor()),
    context: source,
    workspaceFolders: () => (vscode.workspace.workspaceFolders ?? []).filter(item => item.uri.scheme === 'file').map(item => item.uri.fsPath),
    openSettings: async () => { await vscode.commands.executeCommand('workbench.action.openSettings', 'jarvis'); },
    voiceKey: async () => { await setVoiceKey(context.secrets); },
    progress: (title, task, cancel) => Promise.resolve(vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true },
      async (_progress, token) => { const subscription = token.onCancellationRequested(cancel); try { return await task(); } finally { subscription.dispose(); } })),
  };
}

/** The returned handle is used by the in-editor smoke test (scripts/vscode-smoke.cjs). */
export async function activate(context: vscode.ExtensionContext): Promise<{ panel(): ChatWorkspace | undefined; phone(): ExtensionTelegram | undefined }> {
  try { await migrateSettings(context); }
  catch (error) { console.warn('Jarvis could not migrate legacy settings:', error); }
  registerInlineCompletion(context);
  let panel: ChatWorkspace | undefined;
  let telegram: ExtensionTelegram | undefined;
  let sourceEditor = vscode.window.activeTextEditor;
  const status = vscode.window.createStatusBarItem('saycraft', vscode.StatusBarAlignment.Right, 110);
  status.name = 'Jarvis'; status.command = 'jarvis.record';
  const idle = () => { status.text = '$(mic) Jarvis'; status.tooltip = 'Talk to your coding agent (Ctrl+Alt+Space)'; };
  idle(); status.show();

  // One check per activation. The stores open after it, or after STORE_WAIT_MS when Git is slow; once the
  // move offer is on screen, they wait for the answer and the copy, so they never open in the middle of it.
  // Once they opened after the wait, the offer is not shown in this window (see createStoreGate).
  // When the stores hold another repository's data, they never open in this window (`storesClosed`).
  const storeGate = createStoreGate(STORE_WAIT_MS);
  let storesClosed: string | undefined;
  storeGate.done(prepareStores(context, () => storeGate.offer()).then(reason => { storesClosed = reason; }));
  const waitForStores = () => storeGate.wait();

  let viewCreated: (() => void) | undefined;
  // Focusing the view creates it asynchronously the first time; wait for it so the first shortcut press works.
  const open = async (): Promise<ChatWorkspace | undefined> => {
    await waitForStores();
    const ready = panel ? Promise.resolve() : new Promise<void>(resolve => { viewCreated = resolve; setTimeout(resolve, 5000); });
    await vscode.commands.executeCommand('saycraft.voice.focus');
    await ready;
    return panel;
  };
  // One source of editor context for every chat in this window. It reads nothing until the user attaches something.
  const editorSource = new EditorContextSource(() => vscode.window.activeTextEditor ?? sourceEditor, vscode.workspace.workspaceFolders?.[0]?.uri.fsPath);
  /** Attaches to the chat in front and focuses its composer; draft adds words to the composer without sending. */
  const attachContext = async (refs: ContextRef[], draft?: string) => {
    const workspace = await open();
    if (!workspace) return;
    workspace.attachContext(refs);
    if (draft) workspace.draft(draft); else workspace.focusComposer();
  };
  context.subscriptions.push(
    status,
    editorSource,
    vscode.commands.registerCommand('jarvis.addToChat', async (uri?: unknown, uris?: unknown) => {
      const editor = vscode.window.activeTextEditor;
      if (editor) sourceEditor = editor;
      // Explorer passes the clicked file and the whole selection; editor tabs and the editor menu pass the file.
      const targets = (Array.isArray(uris) && uris.length ? uris : [uri]).filter((item): item is vscode.Uri => item instanceof vscode.Uri);
      const selected = editor && editor.selections.some(selection => !selection.isEmpty);
      if (selected && (!targets.length || (targets.length === 1 && targets[0]!.toString() === editor.document.uri.toString()))) return attachContext([{ kind: 'selection' }]);
      if (targets.length) return attachContext(targets.map(item => ({ kind: 'uri', uri: item.toString() })));
      if (editor) return attachContext([{ kind: 'uri', uri: editor.document.uri.toString() }]);
      void vscode.window.showInformationMessage('Open a file or select code, or right-click files in the Explorer, to add them to Jarvis.');
    }),
    vscode.commands.registerCommand('jarvis.addProblems', () => attachContext([{ kind: 'problems', scope: 'workspace' }])),
    vscode.commands.registerCommand('jarvis.addFileProblems', (uri?: unknown) => {
      const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
      return attachContext([{ kind: 'problems', scope: 'file', ...(target ? { uri: target.toString() } : {}) }]);
    }),
    vscode.commands.registerCommand('jarvis.addGitChanges', () => attachContext([{ kind: 'git' }])),
    vscode.commands.registerCommand('jarvis.addTerminalOutput', () => attachContext([{ kind: 'terminal' }])),
    vscode.commands.registerCommand('jarvis.addOpenTabs', () => attachContext([{ kind: 'tabs' }])),
    vscode.commands.registerCommand('jarvis.fixWithJarvis', (uri?: unknown, line?: unknown) => {
      const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
      const at = typeof line === 'number' ? line : vscode.window.activeTextEditor?.selection.active.line;
      if (!target) return;
      return attachContext([{ kind: 'problems', scope: 'file', uri: target.toString(), ...(at !== undefined ? { line: at } : {}) }], 'Fix this problem.');
    }),
    // A quick fix on errors and warnings, like other assistants offer. Off with jarvis.problemQuickFix.
    vscode.languages.registerCodeActionsProvider([{ scheme: 'file' }, { scheme: 'untitled' }, { scheme: 'vscode-remote' }], {
      provideCodeActions(document, _range, codeContext) {
        if (!vscode.workspace.getConfiguration('jarvis').get('problemQuickFix', true)) return [];
        const diagnostic = codeContext.diagnostics.find(item => item.severity <= vscode.DiagnosticSeverity.Warning);
        if (!diagnostic) return [];
        const action = new vscode.CodeAction('Fix with Jarvis', vscode.CodeActionKind.QuickFix);
        action.diagnostics = [diagnostic];
        action.command = { command: 'jarvis.fixWithJarvis', title: 'Fix with Jarvis', arguments: [document.uri, diagnostic.range.start.line] };
        return [action];
      },
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.window.onDidChangeActiveTextEditor(editor => { if (editor?.document.uri.scheme === 'file') sourceEditor = editor; }),
    vscode.window.registerWebviewViewProvider('saycraft.voice', {
      async resolveWebviewView(view) {
        // The chat, work and Telegram stores open at this folder's path only after a confirmed move finished.
        let disposed = false;
        const closed = view.onDidDispose(() => { disposed = true; });
        await waitForStores();
        closed.dispose();
        if (disposed) return;
        if (storesClosed) {
          // No chat, saved work or Telegram connection opens; commands that need the view find none.
          view.webview.html = closedStoresPage(storesClosed);
          viewCreated?.(); viewCreated = undefined;
          return;
        }
        telegram?.dispose(); panel?.dispose();
        const platform = vscodePlatform(context, view, () => vscode.window.activeTextEditor ?? sourceEditor, editorSource);
        platform.connections = { connect: async pane => { await telegram?.connect(pane); }, show: async () => { await telegram?.show(); } };
        const created = new ChatWorkspace(platform, message => { void view.webview.postMessage(message); }, (busy, recording) => {
          if (recording) { status.text = '$(record) Listening…'; status.tooltip = 'Click to stop'; }
          else if (busy) { status.text = '$(sync~spin) Jarvis'; status.tooltip = 'Working. Open Jarvis to follow along.'; }
          else idle();
        });
        panel = created;
        const phone = new ExtensionTelegram(context, platform, created, message => { void view.webview.postMessage(message); });
        telegram = phone;
        const phoneMessages = view.webview.onDidReceiveMessage(raw => { void phone.receive(raw); });
        viewCreated?.(); viewCreated = undefined;
        view.onDidDispose(() => { phoneMessages.dispose(); phone.dispose(); if (telegram === phone) telegram = undefined; created.dispose(); if (panel === created) { panel = undefined; idle(); } });
      },
    }, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('jarvis.connectTelegram', async () => { const workspace = await open(); if (workspace) { try { await telegram?.connect(workspace.activeChatId); } catch (error) { void vscode.window.showErrorMessage(error instanceof Error ? error.message : 'Could not connect Telegram.'); await telegram?.show(); } } }),
    vscode.commands.registerCommand('jarvis.connections', async () => { await open(); await telegram?.show(); }),
    vscode.commands.registerCommand('jarvis.bringMovedData', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0]; if (!folder) return;
      const identity = await repositoryIdentity(folder.uri.fsPath);
      const forgotten = await forgetDeclines(identity.path, { storage: context.globalStorageUri.fsPath });
      void vscode.window.showInformationMessage(forgotten
        ? 'Jarvis will offer to bring this repository\'s moved data here again on the next window load, as long as Jarvis has not stored anything here yet.'
        : 'No earlier "Don\'t move" answer was recorded for this folder. If its data was not offered, Jarvis has already stored chats, work or a Telegram connection here, and it never merges two locations.',
        'Reload window').then(choice => { if (choice === 'Reload window') void vscode.commands.executeCommand('workbench.action.reloadWindow'); });
    }),
    vscode.commands.registerCommand('jarvis.open', async () => (await open())?.focusComposer()),
    vscode.commands.registerCommand('jarvis.record', async () => (await open())?.toggleVoice()),
    vscode.commands.registerCommand('jarvis.askSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) sourceEditor = editor;
      const view = await open();
      view?.attach('selection'); view?.focusComposer();
    }),
    vscode.commands.registerCommand('jarvis.attachFile', async () => {
      const view = await open();
      view?.attach('file'); view?.focusComposer();
    }),
    vscode.commands.registerCommand('jarvis.newConversation', async () => (await open())?.newConversation()),
    vscode.commands.registerCommand('jarvis.pickConversation', async () => (await open())?.pickConversation()),
    vscode.commands.registerCommand('jarvis.setVoiceKey', () => setVoiceKey(context.secrets)),
    { dispose: () => { telegram?.dispose(); panel?.dispose(); } },
  );
  // Keep existing user keybindings and integrations working after the command rename.
  for (const command of ['open', 'record', 'askSelection', 'attachFile', 'newConversation', 'pickConversation', 'setVoiceKey']) {
    context.subscriptions.push(vscode.commands.registerCommand(`saycraft.${command}`, (...args: unknown[]) => vscode.commands.executeCommand(`jarvis.${command}`, ...args)));
  }
  return { panel: () => panel, phone: () => telegram };
}
export function deactivate() {}
