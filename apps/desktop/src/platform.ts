import { clipboard, dialog, safeStorage, shell, type BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ActionFailure } from '@jarvis/audio/errors';
import { MAX_IMAGE_BYTES, readSelectedFiles } from '../../vscode/src/attachments.js';
import { VOICE_KEY } from '../../vscode/src/voice.js';
import type { Disposable, Memento, PickItem, PickOptions, Platform, Secrets, Settings } from '../../vscode/src/platform.js';
import { DesktopClientMessageSchema, type HostMessage, type RemoteSheet } from '../../vscode/src/protocol.js';
import { JsonFile, memento } from './store.js';
import type { DesktopSettings } from './settings.js';
import { TELEGRAM_TOKEN_ENV, TELEGRAM_TOKEN_KEY } from './remote/controller.js';

/** The environment variable that can stand in for each secret when there is no keyring to store it. */
const SECRET_ENV: Record<string, string> = { [VOICE_KEY]: 'OPENAI_API_KEY', [TELEGRAM_TOKEN_KEY]: TELEGRAM_TOKEN_ENV };

export interface DesktopState { global: Record<string, unknown>; folders: Record<string, Record<string, unknown>> }

/** Secrets encrypted with the operating system's keyring (DPAPI on Windows, libsecret on Linux). */
export class DesktopSecrets implements Secrets {
  private readonly listeners = new Set<() => void>();
  constructor(private readonly file: JsonFile<Record<string, string>>) {}
  async get(key: string) {
    const stored = this.file.data[key];
    if (!stored) return undefined;
    try { return safeStorage.decryptString(Buffer.from(stored, 'base64')); } catch { return undefined; }
  }
  async store(key: string, value: string) {
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      const env = SECRET_ENV[key];
      throw new ActionFailure(`There is no system keyring to keep the key safe.${env ? ` Set the ${env} environment variable instead.` : ''}`);
    }
    this.file.data[key] = safeStorage.encryptString(value).toString('base64');
    await this.file.save(); this.changed();
  }
  async delete(key: string) { delete this.file.data[key]; await this.file.save(); this.changed(); }
  onDidChange(listener: () => void): Disposable { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) }; }
  private changed() { for (const listener of this.listeners) listener(); }
}

/**
 * Speech engines, models and voices are large downloads. When the Jarvis VS Code extension already downloaded them
 * on this computer, the desktop app uses the same folder instead of downloading them again.
 */
export function speechStorage(userData: string, appData: string): string {
  const shared = join(appData, 'Code', 'User', 'globalStorage', 'saycraft-local.saycraft-vscode');
  return existsSync(join(shared, 'speech-env')) || existsSync(join(shared, 'voice-env')) ? shared : join(userData, 'speech');
}

export interface DesktopContext {
  window: BrowserWindow;
  folder: string | undefined;
  storage: string;
  workStorage?: string;
  resources: string;
  settings: Settings & Pick<DesktopSettings, 'fields'>;
  state: JsonFile<DesktopState>;
  secrets: DesktopSecrets;
  openFolder(): void;
  /** Switches the window to another project folder, after the workspace confirms no chat has work. */
  openProject?(path: string): void;
  post?(message: HostMessage): void;
  workspaceState?: Memento;
  globalState?: Memento;
  /** The phone remote's token and pairing, for the settings sheet. */
  remote?: { away?(action: 'status' | 'start' | 'stop' | 'summary', reviewed: boolean): Promise<import('../../vscode/src/away.js').AwaySnapshot>;
    routines?(request: Omit<import('../../vscode/src/protocol.js').RoutineRequest, 'type'>): Promise<import('../../vscode/src/protocol.js').RoutinesSnapshot>; routinesSnapshot?(): import('../../vscode/src/protocol.js').RoutinesSnapshot;
    missions?(request: Omit<import('../../vscode/src/protocol.js').MissionRequest, 'type'>): Promise<import('../../vscode/src/protocol.js').RoutinesSnapshot>;
    /** Autopilot view requests; the answer goes to the workspace page, which owns the Autopilot pane. */
    autopilot?(request: Omit<import('../../vscode/src/protocol.js').AutopilotRequest, 'type'>): void;
    sheet(): Promise<RemoteSheet>; saveToken(token: string): Promise<void>; pair(): Promise<void>; unpair(): Promise<void>; connect?(paneId?: string): Promise<void>; disconnect?(): Promise<void>; allowFolder?(): Promise<void>; reapproveFolder?(name: string): Promise<void>; revokeFolder?(name: string): Promise<void> };
}

/** Jarvis in a desktop window. Messages the desktop handles itself (folder, picker, settings) never reach the panel. */
export function desktopPlatform(context: DesktopContext): Platform & { receive(raw: unknown): void } {
  const { window, settings, state, secrets } = context;
  const listeners = new Set<(raw: unknown) => void>();
  const picks = new Map<string, (index: number | null) => void>();
  const folder = context.folder;
  const folderState = () => (state.data.folders[folder ?? ''] ??= {});
  const post = context.post ?? ((message: HostMessage) => { if (!window.isDestroyed()) window.webContents.send('jarvis', message); });
  const showSettings = async () => post({ type: 'settingsForm', fields: settings.fields(), voiceKey: !!(await secrets.get(VOICE_KEY)),
    ...(context.remote ? { remote: await context.remote.sheet() } : {}) });
  const failed = (error: unknown) => post({ type: 'toast', text: error instanceof Error ? error.message : String(error) });
  let pickCount = 0;

  return {
    ...(context.remote ? { connections: {
      connect: async (paneId: string) => { await context.remote?.connect?.(paneId); },
      show: async () => { if (context.remote) post({ type: 'connectionsForm', remote: await context.remote.sheet() }); },
    } } : {}),
    fork: scope => desktopPlatform({ ...context, ...scope, settings: { ...scope.settings,
      fields: () => settings.fields().map(field => ({ ...field, value: scope.settings.get(field.key, field.value) })) } }),
    folder: folder ? { name: basename(folder) || folder, path: folder } : undefined,
    storage: context.storage,
    workStorage: context.workStorage ?? context.storage,
    resource: name => join(context.resources, name),
    remote: false,
    settings,
    workspaceState: context.workspaceState ?? memento(state, folderState),
    globalState: context.globalState ?? memento(state, () => state.data.global),
    secrets,
    post,
    receive(raw) {
      const desktop = DesktopClientMessageSchema.safeParse(raw);
      if (!desktop.success) { for (const listener of listeners) listener(raw); return; }
      const message = desktop.data;
      switch (message.type) {
        case 'openFolder': context.openFolder(); return;
        case 'picked': picks.get(message.id)?.(message.index); return;
        case 'setting':
          void Promise.resolve(settings.update(message.key, message.value)).catch(error => post({ type: 'toast', text: error instanceof Error ? error.message : String(error) }));
          return;
        case 'saveVoiceKey':
          void (message.key ? secrets.store(VOICE_KEY, message.key) : secrets.delete(VOICE_KEY))
            .then(() => { post({ type: 'toast', text: message.key ? 'Voice key saved.' : 'Voice key removed.' }); return showSettings(); },
              error => post({ type: 'toast', text: error instanceof Error ? error.message : String(error) }));
          return;
        case 'saveRemoteToken':
          if (!context.remote) return;
          void context.remote.saveToken(message.key)
            .then(() => { post({ type: 'toast', text: message.key ? 'Telegram bot token saved.' : 'Telegram bot token removed.' }); return showSettings(); }, failed);
          return;
        case 'away':
          if (context.remote?.away) void context.remote.away(message.action, message.reviewed ?? false)
            .then(away => post({ type: 'awayForm', away }), failed);
          return;
        case 'routines': {
          const remote = context.remote; if (!remote?.routines) return;
          const { type: _type, ...request } = message;
          // A refused request still repaints the dialog, so its buttons leave their busy state.
          void remote.routines(request).then(routines => post({ type: 'routinesForm', routines }),
            error => { failed(error); if (remote.routinesSnapshot) post({ type: 'routinesForm', routines: remote.routinesSnapshot() }); });
          return;
        }
        case 'missions': {
          const remote = context.remote; if (!remote?.missions) return;
          const { type: _type, ...request } = message;
          void remote.missions(request).then(routines => post({ type: 'routinesForm', routines }),
            error => { failed(error); if (remote.routinesSnapshot) post({ type: 'routinesForm', routines: remote.routinesSnapshot() }); });
          return;
        }
        case 'autopilot': { const { type: _type, ...request } = message; context.remote?.autopilot?.(request); return; }
        case 'remotePair': if (context.remote) void context.remote.pair().then(showSettings, failed); return;
        case 'remoteConnect': if (context.remote?.connect) void context.remote.connect().then(showSettings, failed); return;
        case 'remoteDisconnect': if (context.remote?.disconnect) void context.remote.disconnect().then(showSettings, failed); return;
        case 'remoteUnpair': if (context.remote) void context.remote.unpair().then(showSettings, failed); return;
        case 'remoteAllowFolder': if (context.remote?.allowFolder) void context.remote.allowFolder().then(showSettings, failed); return;
        case 'remoteReapproveFolder': if (context.remote?.reapproveFolder) void context.remote.reapproveFolder(message.name).then(showSettings, failed); return;
        case 'remoteRevokeFolder': if (context.remote?.revokeFolder) void context.remote.revokeFolder(message.name).then(showSettings, failed); return;
      }
    },
    onMessage: listener => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
    onHidden: listener => {
      const hidden = () => listener();
      window.on('hide', hidden);
      return { dispose: () => { if (!window.isDestroyed()) window.off('hide', hidden); } };
    },
    copy: async text => clipboard.writeText(text),
    openExternal: async url => { await shell.openExternal(url); },
    chooseFolder: async () => {
      const result = await dialog.showOpenDialog(window, { title: 'Follow a project in Catch-up', buttonLabel: 'Follow', properties: ['openDirectory'] });
      return result.canceled ? undefined : result.filePaths[0];
    },
    ...(context.openProject ? { openProject: async (path: string) => { context.openProject!(path); } } : {}),
    openFile: async ({ path, kind, launches }) => {
      // Opening with the default app would run executables and .desktop files, so those are only revealed.
      if (launches || kind === 'binary') { shell.showItemInFolder(path); return; }
      const failure = await shell.openPath(path);
      if (failure) throw new ActionFailure(`Could not open ${basename(path)}: ${failure}`);
    },
    async pick<T>(options: PickOptions<T>): Promise<PickItem<T> | undefined> {
      const id = `pick${++pickCount}`;
      let items: PickItem<T>[] = [options.first];
      const show = (placeholder: string, loading: boolean) => post({ type: 'picker', id, title: options.title, placeholder, loading,
        items: items.map(item => ({ label: item.label, ...(item.description ? { description: item.description } : {}) })) });
      let done = false;
      const chosen = new Promise<number | null>(resolve => picks.set(id, resolve));
      show(options.placeholder, true);
      // The user may choose "New conversation" before the list arrives; do not reopen the picker then.
      void options.load().then(loaded => { if (done) return; items = [options.first, ...loaded.items]; show(loaded.placeholder ?? options.placeholder, false); });
      const index = await chosen;
      done = true; picks.delete(id);
      return index === null ? undefined : items[index];
    },
    async saveFile(name, bytes) {
      const result = await dialog.showSaveDialog(window, { title: 'Export Jarvis chat', defaultPath: name, filters: [{ name: 'Jarvis chat', extensions: ['json'] }] });
      if (!result.canceled && result.filePath) await writeFile(result.filePath, bytes);
    },
    async chooseFiles(purpose = 'attachments') {
      const result = await dialog.showOpenDialog(window, { title: purpose === 'history' ? 'Import Claude, Codex or Jarvis chats' : 'Attach images or text files', properties: ['openFile', 'multiSelections'], ...(folder ? { defaultPath: folder } : {}),
        filters: purpose === 'history' ? [{ name: 'Chat history', extensions: ['json', 'jsonl'] }] : [{ name: 'Images and text', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'txt', 'md', 'ts', 'tsx', 'js', 'json', 'py', 'log', 'css', 'html'] }] });
      return readSelectedFiles((result.canceled ? [] : result.filePaths).map(path => ({ name: basename(path),
        size: async () => (await stat(path)).size, read: () => readFile(path) })),
      purpose === 'history' ? 20 * 1024 * 1024 : MAX_IMAGE_BYTES,
      purpose === 'history' ? 'Chat imports must be 20 MB or smaller.' : 'Attachments must be 5 MB or smaller.');
    },
    openSettings: showSettings,
    voiceKey: showSettings,
    async progress(title, task) {
      // Only worth a word when it is not instant (the first time, while things download).
      const timer = setTimeout(() => post({ type: 'toast', text: `${title.replace(/^Jarvis: /, '')}. Press Esc to cancel.` }), 600);
      try { return await task(); } finally { clearTimeout(timer); }
    },
  };
}
