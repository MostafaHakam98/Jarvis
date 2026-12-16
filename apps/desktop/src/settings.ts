import extension from '../../vscode/package.json' with { type: 'json' };
import type { SettingField } from '../../vscode/src/protocol.js';
import type { Disposable, Settings } from '../../vscode/src/platform.js';
import type { JsonFile } from './store.js';

interface Property { type: 'string' | 'number' | 'boolean'; default: unknown; description: string; enum?: string[]; enumDescriptions?: string[]; minimum?: number; maximum?: number }
/** Settings only the desktop app has: the VS Code extension cannot keep running without VS Code. */
const desktopOnly: Record<string, Property> = {
  startAtLogin: { type: 'boolean', default: false,
    description: 'Starts Jarvis in the tray when you sign in, using this profile. The laptop must stay awake and Jarvis must remain running for Telegram and routines to work.' },
  runInBackground: { type: 'boolean', default: false,
    description: 'Closing the window keeps Jarvis running in the tray, so chats keep working. Open it again from the tray icon or by starting Jarvis; quit from the tray menu or File > Quit.' },
  notifications: { type: 'boolean', default: true,
    description: 'Shows a system notification when a chat finishes, fails or waits for your approval while the Jarvis window is not in front.' },

};
export const VSCODE_ONLY_SETTINGS = ['inlineCompletionMode', 'inlineCompletionModel', 'inlineCompletionDebounceMs', 'terminalCapture', 'problemQuickFix'];
export const DESKTOP_ONLY_SETTINGS = Object.keys(desktopOnly);
/** Reuse shared extension settings, excluding editor-only features, and add desktop-specific settings. */
const properties: Record<string, Property> = { ...Object.fromEntries(Object.entries(extension.contributes.configuration.properties as Record<string, Property>)
  .filter(([key]) => !VSCODE_ONLY_SETTINGS.includes(key.replace(/^jarvis\./, '')))
  .map(([key, property]) => [key.replace(/^jarvis\./, ''), property])), ...desktopOnly };

const titles: Record<string, string> = {
  checkpointsEnabled: 'Code checkpoints', browserPath: 'Preview browser',
  remoteNotifyLocal: 'Telegram updates for local chats', remoteAskReminderMinutes: 'Approval reminder (minutes)',
  startAtLogin: 'Start Jarvis at login', runInBackground: 'Keep running when closed', notifications: 'Notify when done', remoteEnabled: 'Phone remote (Telegram)', remoteModeCeiling: 'Phone requests may', remoteVoiceConfirm: 'Confirm phone voice notes', remoteVoiceReplies: 'Phone voice replies',
  antigravityPath: 'Antigravity CLI', antigravityModel: 'Antigravity model', kokoroVoice: 'Natural English voice', claudePath: 'Claude Code CLI', claudeModel: 'Claude model', codexPath: 'Codex CLI', codexModel: 'Codex model',
  microphone: 'Microphone', stopOnSilence: 'Stop when you pause', silenceMs: 'Pause length (ms)', transcriptionModel: 'OpenAI transcription model',
  speechProvider: 'Speech recognition', localSpeechModel: 'Local speech model', replyVoice: 'Reply voice', refinePrompts: 'Enhance prompts',
  claudeEffort: 'Claude effort', codexEffort: 'Codex effort', antigravityEffort: 'Antigravity effort', sharedLayer: 'Shared skills and handoff', codexProvider: 'Codex provider', refineProvider: 'Enhancer provider',
  refineWith: 'Enhance with', refineModel: 'Enhancer model', speechLanguage: 'Speech language',
  accountFailover: 'Switch account on usage limit', providerFailover: 'Switch provider on usage limit', providerFailoverOrder: 'Provider order on usage limit',
};
/** Section order in the settings sheet: the app, agents, prompts, then voice. */
const order = ['runInBackground', 'startAtLogin', 'notifications', 'checkpointsEnabled', 'browserPath', 'remoteEnabled', 'remoteModeCeiling', 'remoteNotifyLocal', 'remoteAskReminderMinutes', 'remoteVoiceConfirm', 'remoteVoiceReplies', 'sharedLayer', 'antigravityPath', 'antigravityModel', 'antigravityEffort', 'kokoroVoice', 'claudePath', 'claudeModel', 'codexPath', 'codexModel', 'codexProvider', 'claudeEffort', 'codexEffort', 'accountFailover', 'providerFailover', 'providerFailoverOrder', 'refineProvider', 'refinePrompts', 'refineWith', 'refineModel', 'speechProvider', 'localSpeechModel',
  'speechLanguage', 'microphone', 'stopOnSilence', 'silenceMs', 'replyVoice', 'transcriptionModel'];
const forDesktop = (text: string) => text.replace(/Restart VS Code/g, 'Restart Jarvis').replace(/VS Code/g, 'Jarvis');
const capitalized = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** Settings stored in a JSON file; only known keys with values of the right type are accepted. */
export class DesktopSettings implements Settings {
  private readonly listeners = new Set<(affects: (key: string) => boolean) => void>();
  constructor(private readonly file: JsonFile<Record<string, unknown>>) {}

  get<T>(key: string, fallback: T): T {
    const value = this.file.data[key];
    return value === undefined ? (properties[key]?.default as T | undefined) ?? fallback : value as T;
  }
  async update(key: string, raw: unknown): Promise<void> {
    const property = properties[key];
    if (!property) throw new Error(`Unknown setting "${key}".`);
    let value = raw;
    if (property.type === 'number') {
      value = Number(raw);
      if (!Number.isFinite(value)) return;
      value = Math.min(property.maximum ?? Infinity, Math.max(property.minimum ?? -Infinity, value as number));
    } else if (typeof raw !== property.type) return;
    if (property.enum && !property.enum.includes(value as string)) return;
    if (value === property.default) delete this.file.data[key]; else this.file.data[key] = value;
    await this.file.save();
    for (const listener of this.listeners) listener(changed => changed === key);
  }
  onDidChange(listener: (affects: (key: string) => boolean) => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }
  /** What the settings sheet shows. */
  fields(): SettingField[] {
    return order.filter(key => properties[key]).map(key => {
      const property = properties[key]!;
      return {
        key, title: titles[key] ?? key, description: forDesktop(property.description), type: property.type,
        value: this.get(key, property.default as string | number | boolean),
        ...(property.enum ? { options: property.enum.map((value, index) => ({ value, label: value ? capitalized(value) : 'Default', ...(property.enumDescriptions?.[index] ? { description: forDesktop(property.enumDescriptions[index]!) } : {}) })) } : {}),
        ...(property.minimum !== undefined ? { min: property.minimum } : {}), ...(property.maximum !== undefined ? { max: property.maximum } : {}),
      };
    });
  }
}
