import { nativePowerProbe, powerReadiness } from '../power-readiness.js';
import * as vscode from 'vscode';
import { Agent } from 'undici';
import { createHash } from 'node:crypto';
import { SleepInhibitor } from '../sleep-inhibitor.js';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { TelegramConnection } from './telegram.js';
import { telegramStoreFile } from '../workspace-stores.js';
import { JsonFile, memento } from '../../../desktop/src/store.js';
import type { DesktopState } from '../../../desktop/src/platform.js';
import { RemoteSpeech } from '../../../desktop/src/remote/speech.js';
import { RemoteReplies, encodeVoice } from '../../../desktop/src/remote/replies.js';
import { routineSession } from '../../../desktop/src/remote/routine-session.js';
import { TurnWatcher } from '../../../desktop/src/turns.js';
import { LocalSpeech } from '../local-speech.js';
import { NaturalVoice, Speaker, type ReplyVoice } from '../speaker.js';
import { SystemSpeech } from '../system-speech.js';
import type { Platform, Settings } from '../platform.js';
import type { ChatWorkspace } from '../workspace.js';
import { DesktopClientMessageSchema, type DesktopHostMessage, type WorkspaceHostMessage } from '../protocol.js';

/** Native extension-host Telegram, independent of the panel's visibility and of the desktop process. */
export class ExtensionTelegram {
  readonly connection: TelegramConnection;
  private readonly subscriptions: { dispose(): void }[] = [];
  private readonly speech: RemoteSpeech;
  private readonly replies: RemoteReplies;
  constructor(context: vscode.ExtensionContext, base: Platform, private readonly workspace: ChatWorkspace,
    private readonly post: (message: WorkspaceHostMessage | DesktopHostMessage) => void) {
    const state = new JsonFile<DesktopState>(telegramStoreFile(base.storage, base.folder?.path ?? 'no-folder'), { global: {}, folders: {} }, message => { void vscode.window.showWarningMessage(message); });
    const listeners = new Set<(affects: (key: string) => boolean) => void>();
    // Each VS Code window owns its enable flag. A global flag would make all windows compete on a click.
    const settings: Settings = {
      get: <T>(key: string, fallback: T) => key === 'remoteEnabled' ? (state.data.global.enabled ?? false) as T : base.settings.get(key, fallback),
      update: async (key, value) => {
        if (key !== 'remoteEnabled') return base.settings.update(key, value);
        state.data.global.enabled = value; await state.save(); for (const listener of listeners) listener(changed => changed === key);
      },
      onDidChange: listener => { listeners.add(listener); const sub = base.settings.onDidChange(listener); return { dispose() { listeners.delete(listener); sub.dispose(); } }; },
    };
    this.speech = new RemoteSpeech(new LocalSpeech(base.storage, base.resource('speech-worker.py'), () => settings.get('localSpeechModel', 'small')), () => settings.get('speechLanguage', ''));
    this.replies = new RemoteReplies(() => new Speaker(new NaturalVoice(base.storage, base.resource('voice-worker.py')), new SystemSpeech(base.resource('speak.py')),
      () => settings.get<ReplyVoice>('replyVoice', 'natural'), true, () => settings.get('kokoroVoice', 'af_heart')),
      (wav, signal) => encodeVoice(wav, base.storage, base.resource('encode-voice.py'), signal), () => settings.get('speechLanguage', ''));
    // Away and running Autopilots hold this inhibitor, so the host does not idle to sleep during unattended work.
    const inhibitor = new SleepInhibitor();
    this.subscriptions.push(inhibitor);
    // A 250 ms address-family race can abandon working IPv4 before an unreachable IPv6 address fails.
    // Scope the longer fallback window to Telegram rather than changing the extension host's network defaults.
    const transport = new Agent({ autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 1000 });
    this.subscriptions.push({ dispose: () => { void transport.destroy(); } });
    this.connection = new TelegramConnection({
      fetch: (input, init) => fetch(input, { ...init, dispatcher: transport } as RequestInit),
      awayHost: { label: vscode.env.remoteName ? 'VS Code remote host' : 'VS Code',
        keepAwake: on => inhibitor.set(on), keepsAwake: () => inhibitor.active,
        inspect: async () => (await powerReadiness(nativePowerProbe({ remote: base.remote, desktop: false, inhibited: inhibitor.active }))).map(check => check.id === 'sleep' && inhibitor.available && !inhibitor.active
          ? { ...check, level: 'ok' as const, detail: 'Jarvis holds a sleep inhibitor while an Autopilot runs. Keep the laptop plugged in and the lid open: lid closure, manual suspend and shutdown still stop work.' } : check),
        lifecycle: () => ({ id: 'lifecycle', label: 'VS Code window', level: 'warning', detail: 'Keep this VS Code window open for the whole run (minimizing is fine). Closing it, or reloading VS Code, pauses Autopilot until the window is back; nothing reruns by itself.' }) },
      awayChanged: away => this.post({ type: 'awayStatus', away }),
      routinesChanged: routines => this.post({ type: 'routinesStatus', routines }),
      autopilotChanged: message => this.post(message),
      // Outcome reports: the clipboard, or a Markdown file you choose (offered in your home folder, never the repository).
      reportExport: { copy: text => Promise.resolve(vscode.env.clipboard.writeText(text)),
        savePath: async name => (await vscode.window.showSaveDialog({ title: 'Save the Autopilot outcome report', defaultUri: vscode.Uri.file(join(homedir(), name)), filters: { Markdown: ['md'] } }))?.fsPath },
      settings, secrets: context.secrets, state, userData: base.storage, speech: this.speech, replies: this.replies,
      changed: () => this.publish(),
      openRepository: async path => {
        if (workspace.busy || workspace.queued) throw new Error('Stop active requests and clear the queue before switching repository.');
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), false);
      },
      routineSession: (task, path) => {
        const folder = (state.data.folders[path] ??= {});
        const scope = (folder[`routine.${task.id}`] ??= { workspace: {}, global: {} }) as { workspace: Record<string, unknown>; global: Record<string, unknown> };
        return routineSession(task, { ...base, settings, folder: { path, name: basename(path) }, post: () => {},
          onMessage: () => ({ dispose() {} }), workspaceState: memento(state, () => scope.workspace), globalState: memento(state, () => scope.global) },
          () => settings.get<string>('remoteModeCeiling', 'ask') === 'auto' ? 'auto' : 'ask', () => {});
      },
    }, { label: `VS Code: ${base.folder?.name ?? 'Jarvis'}`, busy: () => workspace.busy || !!workspace.queued, ...(process.env.JARVIS_SMOKE ? { directory: join(base.storage, 'smoke-connection') } : {}) });
    this.connection.control.attach(base.folder ? workspace.remote : undefined, base.folder?.path);
    const watcher = new TurnWatcher(event => this.connection.control.turn(event));
    this.subscriptions.push(workspace.observe((id, message) => watcher.observe(id, message)), settings.onDidChange(affects => {
      if (affects('remoteEnabled')) void this.connection.control.refresh().catch(error => this.failed(error));
      if (affects('localSpeechModel')) this.speech.reset();
    }));
    if (vscode.workspace.isTrusted) void this.connection.control.refresh().then(() => this.publish(), error => this.failed(error));
  }
  private failed(error: unknown) { this.post({ type: 'workspaceToast', text: error instanceof Error ? error.message : 'Could not update Telegram.' }); }
  publish() { void this.connection.control.sheet().then(remote => this.post({ type: 'remoteStatus', remote }), error => this.failed(error)); }
  async connect(paneId: string) {
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before connecting Telegram.');
    await this.connection.connect(paneId);
    this.publish();
    if (!this.connection.control.bridge.pairing) await this.show();
  }
  async show() { this.post({ type: 'connectionsForm', remote: await this.connection.control.sheet() }); }
  async receive(raw: unknown) {
    if (!raw || typeof raw !== 'object') return;
    const outer = raw as { type?: string; message?: unknown };
    if (outer.type === 'workspaceReady') { this.publish(); return; }
    const parsed = DesktopClientMessageSchema.safeParse(outer.type === 'pane' ? outer.message : raw);
    if (!parsed.success) return;
    const message = parsed.data; const remote = this.connection.control;
    try {
      switch (message.type) {
        case 'away':
          if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before using Away mode.');
          this.post({ type: 'awayForm', away: await remote.awayAction(message.action, message.reviewed ?? false) });
          return;
        case 'routines': {
          if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before using routines.');
          const { type: _type, ...request } = message;
          this.post({ type: 'routinesForm', routines: await remote.routineAction(request) });
          return;
        }
        case 'missions': {
          if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before using missions.');
          const { type: _type, ...request } = message;
          this.post({ type: 'routinesForm', routines: await remote.missionAction(request) });
          return;
        }
        case 'autopilot': {
          const { type: _type, ...request } = message;
          if (!vscode.workspace.isTrusted) { this.post({ type: 'autopilot', snapshot: remote.autopilotSnapshot(), done: request.action, problem: 'Trust this workspace before using Autopilot.' }); return; }
          try { this.post(await remote.autopilotAction(request)); }
          catch (error) { this.post({ type: 'autopilot', snapshot: remote.autopilotSnapshot(), done: request.action, problem: error instanceof Error ? error.message : String(error) }); }
          return;
        }
        case 'saveRemoteToken': await remote.saveToken(message.key); if (message.key) await this.connect(this.workspace.activeChatId); break;
        case 'remotePair': await remote.pair(); break;
        case 'remoteUnpair': await this.connection.unpair(); break;
        case 'remoteConnect': await this.connect(this.workspace.activeChatId); break;
        case 'remoteDisconnect': await this.connection.disconnect(); break;
        case 'remoteAllowFolder': await remote.allowCurrentFolder(); break;
        case 'remoteReapproveFolder': await remote.reapproveCurrentFolder(message.name); break;
        case 'remoteRevokeFolder': await remote.revokeRepository(message.name); break;
        default: return;
      }
      await this.show(); this.publish();
    } catch (error) { this.failed(error); if (message.type === 'away') this.post({ type: 'awayForm', away: remote.away.snapshot() });
      else if (message.type === 'routines' || message.type === 'missions') this.post({ type: 'routinesForm', routines: remote.routinesSnapshot() }); else await this.show(); }
  }
  dispose() { for (const sub of this.subscriptions) sub.dispose(); this.connection.dispose(); this.speech.dispose(); this.replies.dispose(); }
}
