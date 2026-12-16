import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { ActionFailure } from '@jarvis/audio/errors';
import { VOICE_KEY } from '../../vscode/src/voice.js';
import type { Disposable, Memento, Platform, Secrets, Settings } from '../../vscode/src/platform.js';
import { DesktopClientMessageSchema, type HostMessage, type SettingField } from '../../vscode/src/protocol.js';
import { DESKTOP_ONLY_SETTINGS } from '../../desktop/src/settings.js';
import { memento, type JsonFile } from '../../desktop/src/store.js';
import type { DesktopState } from '../../desktop/src/platform.js';
import { inViewPicker } from '../../desktop/src/shared-host.js';
import { browseFolder } from './folders.js';
import type { HostControl } from './messages.js';

/**
 * Settings for features the Chrome host does not run: the desktop window and tray, and the Telegram remote, whose
 * routines, missions and Autopilots need a host that outlives the browser page (the desktop app, VS Code or the executor).
 */
export const CHROME_HIDDEN_SETTINGS = [...DESKTOP_ONLY_SETTINGS, 'remoteEnabled', 'remoteModeCeiling', 'remoteNotifyLocal',
  'remoteAskReminderMinutes', 'remoteVoiceConfirm', 'remoteVoiceReplies'];
const ELSEWHERE = 'runs in the Jarvis desktop app or VS Code, not in Chrome yet.';
/** Status requests the workspace panes send by themselves; their buttons are hidden in Chrome, so they get no answer. */
const SILENT = new Set(['away', 'routines', 'missions', 'autopilot']);

/** No keyring without Electron: the voice key can come from the environment only. */
export function environmentSecrets(env: NodeJS.ProcessEnv = process.env): Secrets {
  return {
    get: async key => key === VOICE_KEY ? env.OPENAI_API_KEY || undefined : undefined,
    store: async () => { throw new ActionFailure('Jarvis in Chrome cannot keep keys safely yet. Set OPENAI_API_KEY in your environment, or use local speech recognition.'); },
    delete: async () => { throw new ActionFailure('Remove OPENAI_API_KEY from your environment, then restart Chrome.'); },
    onDidChange: () => ({ dispose() {} }),
  };
}

/** A name in `folder` that does not overwrite an existing file: "chat.json", "chat (1).json", ... */
export function freeName(folder: string, name: string, exists: (path: string) => boolean = existsSync): string {
  const extension = extname(name); const stem = name.slice(0, name.length - extension.length);
  for (let index = 0; ; index++) {
    const path = join(folder, index ? `${stem} (${index})${extension}` : name);
    if (!exists(path)) return path;
  }
}

export interface ChromeContext {
  folder: string | undefined;
  storage: string;
  workStorage: string;
  resources: string;
  settings: Settings & { fields(): SettingField[] };
  state: JsonFile<DesktopState>;
  secrets: Secrets;
  /** Shared by every chat: the page was closed or hidden. */
  hidden: Set<() => void>;
  /** To the service worker and the page. */
  control(message: HostControl): void;
  post(message: HostMessage): void;
  /** Switches to another project folder, after the workspace confirms no chat has work. */
  openProject(path: string): void;
  workspaceState?: Memento;
  globalState?: Memento;
}

/** Jarvis in a Chrome extension page. Messages the host handles itself (folder, picker, settings) never reach the panel. */
export function chromePlatform(context: ChromeContext): Platform & { receive(raw: unknown): void } {
  const { settings, state, secrets, post } = context;
  const folder = context.folder;
  const listeners = new Set<(raw: unknown) => void>();
  const picker = inViewPicker(post);
  const toast = (text: string) => post({ type: 'toast', text });
  const failed = (error: unknown) => toast(error instanceof Error ? error.message : String(error));
  const fields = () => settings.fields().filter(field => !CHROME_HIDDEN_SETTINGS.includes(field.key));
  const showSettings = async () => post({ type: 'settingsForm', fields: fields(), voiceKey: !!(await secrets.get(VOICE_KEY)) });
  const home = homedir();
  const browse = (title: string, action: string) => browseFolder(picker.pick, { title, action, home, start: folder ? dirname(folder) : home });
  const folderState = () => (state.data.folders[folder ?? ''] ??= {});

  return {
    fork: scope => chromePlatform({ ...context, ...scope, settings: { ...scope.settings,
      fields: () => settings.fields().map(field => ({ ...field, value: scope.settings.get(field.key, field.value) })) } }),
    folder: folder ? { name: basename(folder) || folder, path: folder } : undefined,
    storage: context.storage,
    workStorage: context.workStorage,
    resource: name => join(context.resources, name),
    remote: false,
    settings,
    workspaceState: context.workspaceState ?? memento(state, folderState),
    globalState: context.globalState ?? memento(state, () => state.data.global),
    secrets,
    post,
    receive(raw) {
      const parsed = DesktopClientMessageSchema.safeParse(raw);
      if (!parsed.success) { for (const listener of listeners) listener(raw); return; }
      const message = parsed.data;
      switch (message.type) {
        case 'openFolder':
          void browse('Open a project folder', 'Open').then(path => { if (path) context.openProject(path); }, failed);
          return;
        case 'picked': picker.picked(message.id, message.index); return;
        case 'setting': void Promise.resolve(settings.update(message.key, message.value)).catch(failed); return;
        case 'saveVoiceKey': void (message.key ? secrets.store(VOICE_KEY, message.key) : secrets.delete(VOICE_KEY)).then(showSettings, failed); return;
        default: if (!SILENT.has(message.type)) toast(`The Telegram remote ${ELSEWHERE}`);
      }
    },
    onMessage: listener => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
    onHidden: (listener): Disposable => { context.hidden.add(listener); return { dispose: () => context.hidden.delete(listener) }; },
    copy: async text => context.control({ jarvisChrome: 'copy', text }),
    openExternal: async url => { if (/^https?:\/\//i.test(url)) context.control({ jarvisChrome: 'open', url }); },
    chooseFolder: () => browse('Follow a project in Catch-up', 'Follow'),
    openProject: async path => context.openProject(path),
    pick: picker.pick,
    async chooseFiles(purpose = 'attachments') {
      toast(purpose === 'history' ? `Importing chat files ${ELSEWHERE}` : 'In Chrome, drop or paste images and text files into the message box to attach them.');
      return [];
    },
    async saveFile(name, bytes) {
      // There is no save dialog for the host: exports go to Downloads, never over an existing file.
      const downloads = join(home, 'Downloads');
      const path = freeName(existsSync(downloads) ? downloads : home, basename(name));
      await writeFile(path, bytes, { mode: 0o600 });
      toast(`Saved to ${path}`);
    },
    openSettings: showSettings,
    voiceKey: showSettings,
    async progress(title, task) {
      // Only worth a word when it is not instant (the first time, while things download).
      const timer = setTimeout(() => toast(`${title.replace(/^Jarvis: /, '')}. Press Esc to cancel.`), 600);
      try { return await task(); } finally { clearTimeout(timer); }
    },
  };
}
