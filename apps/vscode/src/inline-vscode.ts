import * as vscode from 'vscode';
import { realpath } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { InlineCompletion, inlineEligible, type InlineSettings } from './inline-completion.js';
import { ClaudeAgent } from './agents/claude.js';
const exec = promisify(execFile);

async function ignored(path: string, cwd: string, signal: AbortSignal): Promise<boolean> {
  const check = (file: string) => exec(file, ['-C', cwd, 'check-ignore', '--', path], { signal, timeout: 3000, maxBuffer: 4096, windowsHide: true });
  try {
    try { await check('safe-git'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') await check('git'); else throw error; }
    return true;
  } catch (error) {
    const detail = error as { code?: number; stderr?: string };
    if (detail.code === 1) return false;
    if (detail.code === 128 && /not a git repository/i.test(detail.stderr ?? '')) return false;
    return true; // Unknown ignore status: do not send the file.
  }
}
/** Editor-only integration. It never reuses or interrupts a chat's provider instance. */
export function registerInlineCompletion(context: vscode.ExtensionContext) {
  const config = () => vscode.workspace.getConfiguration('jarvis');
  const settings = (): InlineSettings => ({ mode: config().get('inlineCompletionMode', 'off'),
    model: config().get('inlineCompletionModel', ''), debounceMs: config().get('inlineCompletionDebounceMs', 750) });
  let agent: ClaudeAgent | undefined;
  const service = new InlineCompletion((input, signal) => {
    agent ??= new ClaudeAgent(() => config().get('claudePath', '') || 'claude', () => '');
    return agent.complete(input, signal);
  }, settings);
  let pending: AbortController | undefined;
  context.subscriptions.push(service,
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('jarvis.inlineCompletionMode') || event.affectsConfiguration('jarvis.inlineCompletionModel')
        || event.affectsConfiguration('jarvis.inlineCompletionDebounceMs') || event.affectsConfiguration('jarvis.claudePath')) {
        pending?.abort(); service.cancel(); agent?.dispose(); agent = undefined;
      }
    }),
    vscode.workspace.onDidChangeTextDocument(() => { pending?.abort(); service.cancel(); }),
    vscode.window.onDidChangeTextEditorSelection(() => { pending?.abort(); service.cancel(); }),
    { dispose: () => { pending?.abort(); agent?.dispose(); } },
    vscode.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, {
      async provideInlineCompletionItems(document, position, trigger, token) {
        pending?.abort(); service.cancel();
        const mode = settings().mode;
        const manual = trigger.triggerKind === vscode.InlineCompletionTriggerKind.Invoke;
        if (mode === 'off' || (!manual && mode !== 'automatic') || token.isCancellationRequested || !vscode.workspace.isTrusted) return [];
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        const editor = vscode.window.activeTextEditor;
        if (!folder || folder.uri.scheme !== 'file' || editor?.document !== document || !editor.selection.isEmpty) return [];
        const controller = new AbortController(); pending = controller;
        const subscription = token.onCancellationRequested(() => controller.abort());
        const version = document.version;
        const current = () => !controller.signal.aborted && !document.isClosed && document.version === version
          && vscode.window.activeTextEditor?.document === document && vscode.window.activeTextEditor.selection.active.isEqual(position);
        try {
          const [path, root] = await Promise.all([realpath(document.uri.fsPath), realpath(folder.uri.fsPath)]);
          if (!inlineEligible(document.uri.fsPath, folder.uri.fsPath) || !inlineEligible(path, root) || !current()
            || await ignored(document.uri.fsPath, folder.uri.fsPath, controller.signal) || (path !== document.uri.fsPath && await ignored(path, root, controller.signal))) return [];
          const offset = document.offsetAt(position);
          const prefix = document.getText(new vscode.Range(document.positionAt(Math.max(0, offset - 3000)), position));
          const suffix = document.getText(new vscode.Range(position, document.positionAt(offset + 3000)));
          const text = await service.suggest({ path, cwd: root, language: document.languageId, prefix, suffix }, manual, controller.signal, current);
          return text && current() ? [new vscode.InlineCompletionItem(text, new vscode.Range(position, position))] : [];
        } catch { return []; }
        finally { subscription.dispose(); if (pending === controller) pending = undefined; }
      },
    }),
    vscode.commands.registerCommand('jarvis.triggerInlineCompletion', async () => {
      if (settings().mode === 'off') {
        const action = await vscode.window.showInformationMessage('Jarvis inline suggestions use your Claude CLI account and quota. Enable manual suggestions?', 'Enable manual suggestions');
        if (!action) return;
        await config().update('inlineCompletionMode', 'manual', vscode.ConfigurationTarget.Global);
      }
      await vscode.commands.executeCommand('editor.action.inlineSuggest.trigger');
    }));
}
