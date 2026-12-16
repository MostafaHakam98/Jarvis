import { mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Agent, AgentId } from '../../vscode/src/agents/types.js';
import { JarvisPanel } from '../../vscode/src/panel.js';
import type { HostMessage } from '../../vscode/src/protocol.js';
import { ChatWorkspace } from '../../vscode/src/workspace.js';
import { DesktopSettings } from '../../desktop/src/settings.js';
import { JsonFile } from '../../desktop/src/store.js';
import type { DesktopState } from '../../desktop/src/platform.js';
import { speechStorage } from '../../desktop/src/shared-host.js';
import { control, type HostControl } from './messages.js';
import { chromePlatform, environmentSecrets } from './platform.js';

export interface ChromeHostOptions {
  /** Profile data: settings, state and work records. */
  data: string;
  /** The bundled Python helpers (resources/). */
  resources: string;
  /** To Chrome: view messages and control messages. */
  send(message: HostMessage | object): void;
  env?: NodeJS.ProcessEnv;
  agents?(): Record<AgentId, Agent>;
  /** Profile data that was damaged and replaced; shown once the view is ready. */
  recovered?(message: string): void;
}

const isFolder = (path: unknown): path is string => { try { return typeof path === 'string' && statSync(path).isDirectory(); } catch { return false; } };

/** The default data folder: $XDG_DATA_HOME/jarvis-chrome, separate from the desktop app's profile. */
export function chromeData(env: NodeJS.ProcessEnv = process.env): string {
  return env.JARVIS_CHROME_DATA || join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'jarvis-chrome');
}

/**
 * The shared chat workspace behind the Chrome extension, like the desktop window but over native messaging.
 * No network listener: Chrome starts this process and talks to it over stdin and stdout.
 */
export class ChromeHost {
  readonly settings: DesktopSettings;
  readonly state: JsonFile<DesktopState>;
  private workspace: ChatWorkspace | undefined;
  private readonly hidden = new Set<() => void>();
  private readonly storage: string;
  private readonly secrets;
  private readonly notices: string[] = [];
  folder: string | undefined;

  constructor(private readonly options: ChromeHostOptions) {
    mkdirSync(options.data, { recursive: true, mode: 0o700 });
    const recovered = (message: string) => { this.notices.push(message); options.recovered?.(message); };
    this.settings = new DesktopSettings(new JsonFile<Record<string, unknown>>(join(options.data, 'settings.json'), {}, recovered));
    this.state = new JsonFile<DesktopState>(join(options.data, 'state.json'), { global: {}, folders: {} }, recovered);
    this.secrets = environmentSecrets(options.env);
    this.storage = speechStorage(options.data, join(homedir(), '.config'));
    const last = this.state.data.global.lastFolder;
    this.open(isFolder(last) ? last : undefined);
  }

  get busy() { return !!this.workspace?.busy || !!this.workspace?.queued; }

  /** A message from the page (through the service worker). */
  async receive(raw: unknown) {
    if (control(raw) === 'hidden') { for (const listener of this.hidden) listener(); return; }
    if ((raw as { type?: unknown } | null)?.type === 'workspaceReady' && this.notices.length) {
      this.options.send({ type: 'workspaceToast', text: `Some Jarvis data was damaged; a private backup was saved before using defaults. ${this.notices.splice(0).join(' ')}` });
    }
    await this.workspace?.receive(raw);
  }

  private control(message: HostControl) { this.options.send(message); }

  private openProject(path: string) {
    if (!isFolder(path)) { this.options.send({ type: 'workspaceToast', text: `${path} is not a folder.` }); return; }
    if (this.workspace && !this.workspace.prepareFolderChange()) return;
    this.open(path);
    // A fresh page sends "ready" to the new chats, which then send their state.
    this.control({ jarvisChrome: 'reload' });
  }

  private open(path: string | undefined) {
    this.workspace?.dispose();
    this.folder = path;
    if (path) { this.state.data.global.lastFolder = path; void this.state.save(); }
    const platform = chromePlatform({ folder: path, storage: this.storage, workStorage: this.options.data, resources: this.options.resources,
      settings: this.settings, state: this.state, secrets: this.secrets, hidden: this.hidden,
      control: message => this.control(message), post: message => this.options.send(message), openProject: next => this.openProject(next) });
    const agents = this.options.agents;
    this.workspace = new ChatWorkspace(platform, message => this.options.send(message), () => {},
      agents ? (scoped, changed, canOpen) => new JarvisPanel(scoped, changed, canOpen, agents()) : undefined);
  }

  dispose() { this.workspace?.dispose(); this.workspace = undefined; this.hidden.clear(); }
}
