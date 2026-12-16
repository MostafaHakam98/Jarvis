import type { LocalTarget } from './links.js';
import type { HostMessage } from './protocol.js';
import type { PickedFile } from './attachments.js';
import type { Attachment } from './chat.js';
import type { ContextRef, EditorSuggestions, MentionItem } from './context-format.js';

/**
 * What the Jarvis host needs from the app it runs in. VS Code (extension.ts) and the desktop app
 * (apps/desktop) each provide one, so the panel, chat, agents and voice are shared.
 */
export interface Disposable { dispose(): void }
export interface Memento {
  get<T>(key: string): T | undefined;
  get<T>(key: string, fallback: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
}
export interface Secrets {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
  onDidChange(listener: () => void): Disposable;
}
/** Jarvis settings, keyed without the "jarvis." prefix. */
export interface Settings {
  get<T>(key: string, fallback: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
  /** affects(key) tells which settings changed. */
  onDidChange(listener: (affects: (key: string) => boolean) => void): Disposable;
}
export interface PickItem<T> { label: string; description?: string; value: T }
export interface PickOptions<T> {
  title: string;
  placeholder: string;
  /** Shown at once while the rest load. */
  first: PickItem<T>;
  load(): Promise<{ items: PickItem<T>[]; placeholder?: string }>;
}
/** Text the user selected or the file they are looking at, where the app has an editor. */
export interface EditorContext { path: string; languageId: string; selection?: { text: string; startLine: number; endLine: number } }

/**
 * The editor as a source of context. One instance serves every chat of a window. Reading happens only when the
 * user attaches something; snapshot() and search() return names, never contents.
 */
export interface ContextSource {
  snapshot(): EditorSuggestions;
  onDidChange(listener: () => void): Disposable;
  search(query: string): Promise<MentionItem[]>;
  /** attachments: ready to show and send. notes: what was attached differently than asked (a path instead of contents). */
  resolve(refs: ContextRef[]): Promise<{ attachments: Attachment[]; errors: string[]; notes: string[] }>;
}

export interface Platform {
  /** Live background-work context for the foreground chat. Never grants additional permissions. */
  turnContext?(): Promise<import('./chat.js').TurnContext | undefined>;
  /** Stable pane identity for host-local recovery; routines use their scheduler's separate recovery policy. */
  workRecovery?: string | false;
  /** Stable profile data directory; recovery must not follow a shared/downloaded speech-model directory. */
  workStorage?: string;
  canRestoreCheckpoint?(): boolean;
  connections?: { connect(paneId: string, channel: 'telegram'): Promise<void>; show(): Promise<void> };
  /** Electron needs a separate picker/message endpoint for each chat. Native VS Code pickers need no fork. */
  fork?(scope: { settings: Settings; workspaceState: Memento; globalState: Memento; post(message: HostMessage): void }): Platform & { receive(raw: unknown): void };
  /** The folder agents work in. Undefined until the user opens one. */
  readonly folder: { name: string; path: string } | undefined;
  /** A per-user folder for downloaded speech engines, models and voices. */
  readonly storage: string;
  /** Absolute path of a bundled helper in resources/. */
  resource(name: string): string;
  /** True when the host runs on another machine than the speakers (remote workspaces). */
  readonly remote: boolean;
  readonly settings: Settings;
  readonly workspaceState: Memento;
  readonly globalState: Memento;
  readonly secrets: Secrets;
  post(message: HostMessage): void;
  onMessage(listener: (raw: unknown) => void): Disposable;
  /** The view was hidden: voice and speech stop. */
  onHidden(listener: () => void): Disposable;
  copy(text: string): Promise<void>;
  openExternal?(url: string): Promise<void>;
  /** Asks for one folder, for Catch-up to follow. Undefined when cancelled. */
  chooseFolder?(): Promise<string | undefined>;
  /** Opens another project folder (VS Code: a new window; desktop: switches folder after checking for work). */
  openProject?(path: string): Promise<void>;
  /** Every folder open in the host (VS Code multi-root workspaces); folder is the first. Links may be relative to any. */
  workspaceFolders?(): string[];
  /** Shows a local file or folder an agent linked to, in the way that suits the host. Never runs it. */
  openFile?(target: LocalTarget): Promise<void>;
  pick<T>(options: PickOptions<T>): Promise<PickItem<T> | undefined>;
  chooseFiles(purpose?: 'attachments' | 'history'): Promise<PickedFile[]>;
  saveFile(name: string, bytes: Uint8Array): Promise<void>;
  /** Undefined when there is no editor (the desktop app). */
  editor?(): EditorContext | undefined;
  /** Tabs, files, symbols, problems and terminal output as attachable context. Undefined when there is no editor. */
  context?: ContextSource;
  openSettings(): Promise<void>;
  /** Asks for, replaces or removes the optional OpenAI voice key. */
  voiceKey(): Promise<void>;
  /** Shows that a long, cancellable task is running. */
  progress<T>(title: string, task: () => Promise<T>, cancel: () => void): Promise<T>;
}
