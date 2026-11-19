import type { MenuItemConstructorOptions } from 'electron';

/**
 * Background mode: what the tray shows, whether the computer may sleep, and what closing the window does.
 * Electron stays in main.ts; this file only decides, so it is unit-tested.
 */
export type Activity = 'idle' | 'working' | 'waiting';
export interface ChatActivity { busy: boolean; waiting: boolean }
export interface BackgroundStatus { activity: Activity; label: string }

/** Waiting for an answer matters more than working: it is the one that needs the user. */
export function backgroundStatus(chats: readonly ChatActivity[]): BackgroundStatus {
  const waiting = chats.filter(chat => chat.waiting).length;
  const busy = chats.filter(chat => chat.busy).length;
  if (waiting) return { activity: 'waiting', label: waiting === 1 ? 'Waiting for you' : `Waiting for you in ${waiting} chats` };
  if (busy) return { activity: 'working', label: busy === 1 ? 'Working on 1 chat' : `Working on ${busy} chats` };
  return { activity: 'idle', label: 'Idle' };
}

/** Electron's powerSaveBlocker, injected so tests need no Electron. */
export interface SleepBlocker { start(): number; stop(id: number): void }

export class Background {
  private blocker: number | undefined;
  private shown = '';
  private away = false;
  private disposed = false;
  private chats: readonly ChatActivity[] = [];
  setAway(enabled: boolean) {
    if (this.disposed) return;
    const before = this.away; this.away = enabled;
    try { this.update(this.chats); } catch (error) { this.away = before; throw error; }
  }
  constructor(private readonly sleep: SleepBlocker, private readonly show: (status: BackgroundStatus) => void) {}

  /** Call whenever chat activity may have changed. Does nothing when neither the status nor the need to stay awake changed. */
  update(chats: readonly ChatActivity[]) {
    if (this.disposed) return;
    // A running turn keeps the computer awake, including while it waits for an approval: the work resumes the moment it is answered.
    this.chats = chats;
    const awake = this.away || chats.some(chat => chat.busy);
    if (awake && this.blocker === undefined) this.blocker = this.sleep.start();
    else if (!awake && this.blocker !== undefined) this.release();
    const status = backgroundStatus(chats);
    const key = `${status.activity}:${status.label}`;
    if (key !== this.shown) { this.shown = key; this.show(status); }
  }
  get keepingAwake() { return this.blocker !== undefined; }
  dispose() { this.disposed = true; this.away = false; this.chats = []; this.release(); }
  private release() { if (this.blocker !== undefined) { this.sleep.stop(this.blocker); this.blocker = undefined; } }
}

/**
 * Closing hides the window only when the user asked to keep running and there is a tray icon to come back from.
 * A real quit (tray, File > Quit, logout) always closes.
 */
export function closeAction(options: { quitting: boolean; keepRunning: boolean; tray: boolean }): 'hide' | 'close' {
  return !options.quitting && options.keepRunning && options.tray ? 'hide' : 'close';
}

export interface TrayActions { open(): void; keepRunning(value: boolean): void; remote(value: boolean): void; quit(): void }
/** The phone remote in the tray. available: a bot token is set, so it can be switched on here. */
export interface TrayRemote { enabled: boolean; available: boolean }
/** The tray menu. Linux tray icons often show no tooltip, so the status is the first, disabled, line. */
export function trayMenu(status: BackgroundStatus, keepRunning: boolean, actions: TrayActions, remote: TrayRemote = { enabled: false, available: false }): MenuItemConstructorOptions[] {
  return [
    { id: 'status', label: `Jarvis: ${status.label}`, enabled: false },
    { type: 'separator' },
    { id: 'open', label: 'Open Jarvis', click: () => actions.open() },
    { id: 'keepRunning', label: 'Keep running when closed', type: 'checkbox', checked: keepRunning, click: item => actions.keepRunning(item.checked) },
    remote.available || remote.enabled
      ? { id: 'remote', label: 'Phone remote (Telegram)', type: 'checkbox', checked: remote.enabled, click: item => actions.remote(item.checked) }
      : { id: 'remote', label: 'Phone remote: set up in Settings', enabled: false },
    { type: 'separator' },
    { id: 'quit', label: 'Quit Jarvis', click: () => actions.quit() },
  ];
}
