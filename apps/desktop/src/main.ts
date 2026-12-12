import { nativePowerProbe, powerReadiness } from '../../vscode/src/power-readiness.js';
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, powerSaveBlocker, protocol, session, shell, Tray } from 'electron';
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { ChatWorkspace } from '../../vscode/src/workspace.js';
import { renderWorkspace } from '../../vscode/src/view.js';
import { Background, backgroundStatus, closeAction, trayMenu } from './background.js';
import { noteFor } from './notify.js';
import { LocalSpeech } from '../../vscode/src/local-speech.js';
import { TelegramConnection } from '../../vscode/src/connections/telegram.js';
import { RemoteSpeech } from './remote/speech.js';
import { encodeVoice, RemoteReplies } from './remote/replies.js';
import { NaturalVoice, Speaker, type ReplyVoice } from '../../vscode/src/speaker.js';
import { SystemSpeech } from '../../vscode/src/system-speech.js';
import { routineSession } from './remote/routine-session.js';
import { memento } from './store.js';
import { TurnWatcher, type TurnEvent } from './turns.js';
import { DesktopSettings } from './settings.js';
import { DesktopSecrets, desktopPlatform, speechStorage, type DesktopState } from './platform.js';
import { JsonFile } from './store.js';
import { runSmokeTest } from './smoke.js';
import { linuxStartup } from './startup.js';

const ORIGIN = 'jarvis://app';
const dist = __dirname;
/** Files the view may load. Everything else under the app scheme is refused. */
const assets: Record<string, string> = { '/webview.js': 'text/javascript', '/style.css': 'text/css', '/theme.css': 'text/css', '/icon.png': 'image/png' };
/** Matches --titlebar-height in style.css. */
const TITLE_BAR_HEIGHT = 34;
/**
 * The page draws a slim title bar in the app's theme instead of the system frame, as VS Code does. Linux gets the
 * page's own window controls. Windows keeps its native buttons (and Snap Layouts) as an overlay recoloured to match
 * the bar. macOS keeps its traffic lights inside the bar.
 */
function frameOptions(): Electron.BrowserWindowConstructorOptions {
  if (process.platform === 'darwin') return { titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 10 } };
  if (process.platform === 'win32') {
    const dark = nativeTheme.shouldUseDarkColors;
    return { titleBarStyle: 'hidden', titleBarOverlay: { color: dark ? '#141414' : '#dddddd', symbolColor: dark ? '#cccccc' : '#333333', height: TITLE_BAR_HEIGHT } };
  }
  return { frame: false };
}

protocol.registerSchemesAsPrivileged([{ scheme: 'jarvis', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
// Replies are spoken without a click first, like in a call.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const profileArgument = process.argv.find(value => value.startsWith('--jarvis-profile='))?.slice('--jarvis-profile='.length);
if (process.env.JARVIS_USER_DATA || profileArgument) app.setPath('userData', resolve(process.env.JARVIS_USER_DATA || profileArgument!));
// The smoke test window may sit behind other windows; keep it painting so screenshots work.
if (process.env.JARVIS_SMOKE) for (const flag of ['disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding']) app.commandLine.appendSwitch(flag);

/**
 * Apps started from the Ubuntu dock do not get the PATH a terminal has (nvm, ~/.local/bin, ...).
 * Like VS Code, ask the login shell for it once, so the agents' CLIs are found.
 */
async function shellPath(): Promise<void> {
  if (process.platform === 'win32' || process.env.JARVIS_SKIP_SHELL_ENV) return;
  const found = await new Promise<string>(done => {
    // Resolve on the marker, not on exit: something started by a shell profile may keep the output open.
    const child = spawn(process.env.SHELL || '/bin/bash', ['-ilc', 'printf "\\n__JARVIS_PATH__%s__JARVIS_PATH__\\n" "$PATH"'],
      { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, JARVIS_SKIP_SHELL_ENV: '1' } });
    let output = '';
    const finish = (path: string) => { clearTimeout(timer); child.stdout.removeAllListeners(); child.kill(); done(path); };
    const timer = setTimeout(() => finish(''), 5000);
    child.stdout.on('data', (chunk: Buffer) => { output += chunk; const match = /__JARVIS_PATH__(.*)__JARVIS_PATH__/.exec(output); if (match) finish(match[1]!); });
    child.on('error', () => finish(''));
    child.on('exit', () => setTimeout(() => finish(''), 100));
  });
  const entries = [...(process.env.PATH ?? '').split(delimiter), ...found.split(delimiter)].filter(Boolean);
  process.env.PATH = [...new Set(entries)].join(delimiter);
}

const isFolder = (path: string | undefined): path is string => { try { return !!path && statSync(path).isDirectory(); } catch { return false; } };
/** `jarvis ~/code/shop-api` opens that folder. */
function folderFromArgs(argv: string[], cwd: string): string | undefined {
  const candidates = argv.slice(app.isPackaged ? 1 : 2).filter(arg => !arg.startsWith('-'));
  return candidates.map(arg => resolve(cwd, arg)).find(isFolder);
}

let window: BrowserWindow | undefined;
let panel: ChatWorkspace | undefined;
let receive: ((raw: unknown) => void) | undefined;
/** Kept at module level so the icon is not garbage collected. */
let tray: Tray | undefined;
/** Set by every real quit (tray, File > Quit, Ctrl+Q, logout), so closing the window is never turned into hiding it. */
let quitting = false;

function start() {
  const userData = app.getPath('userData');
  const recoveryMessages: string[] = [];
  const recovered = (message: string) => { recoveryMessages.push(message); console.warn(message); };
  const settings = new DesktopSettings(new JsonFile<Record<string, unknown>>(join(userData, 'settings.json'), {}, recovered));
  const state = new JsonFile<DesktopState>(join(userData, 'state.json'), { global: {}, folders: {} }, recovered);
  const secrets = new DesktopSecrets(new JsonFile<Record<string, string>>(join(userData, 'secrets.json'), {}, recovered));
  const storage = speechStorage(userData, app.getPath('appData'));
  let folder = folderFromArgs(process.argv, process.cwd()) ?? (isFolder(process.env.JARVIS_FOLDER) ? process.env.JARVIS_FOLDER : undefined)
    ?? (isFolder(state.data.global.lastFolder as string) ? state.data.global.lastFolder as string : undefined);

  const win = new BrowserWindow({
    width: 1000, height: 860, minWidth: 380, minHeight: 520, title: 'Jarvis', show: false, autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#181818' : '#f8f8f8',
    icon: join(dist, 'icon.png'),
    ...frameOptions(),
    webPreferences: { preload: join(dist, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  window = win;
  // The page draws the title bar; it follows the window's state and asks the window to move between states.
  let shownFolder: string | undefined;
  const sendWindowState = () => {
    if (win.isDestroyed()) return;
    win.webContents.send('jarvis:window-state', { maximized: win.isMaximized(), fullScreen: win.isFullScreen(), focused: win.isFocused(), folder: shownFolder ?? '' });
  };
  for (const event of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'focus', 'blur', 'restore'] as const) win.on(event as 'maximize', sendWindowState);
  ipcMain.on('jarvis:window', (event, action: unknown, color: unknown, symbolColor: unknown) => {
    if (event.sender !== win.webContents || win.isDestroyed()) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'toggleMaximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    // The same path as a native close button: background mode still hides to the tray.
    else if (action === 'close') win.close();
    else if (action === 'state') sendWindowState();
    else if (action === 'overlay' && process.platform === 'win32' && [color, symbolColor].every(value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value))) {
      win.setTitleBarOverlay({ color: color as string, symbolColor: symbolColor as string, height: TITLE_BAR_HEIGHT });
    }
  });
  win.webContents.once('did-finish-load', () => { if (recoveryMessages.length) void dialog.showMessageBox(win, { type: 'warning', title: 'Jarvis recovered profile data', message: 'Some profile data was damaged. A private backup was saved before using defaults.', detail: recoveryMessages.join('\n') }); });

  const html = () => renderWorkspace({ nonce: crypto.randomUUID().replaceAll('-', ''), cspSource: ORIGIN, script: `${ORIGIN}/webview.js`, style: `${ORIGIN}/style.css`, theme: `${ORIGIN}/theme.css`, app: 'desktop', platform: process.platform, icon: `${ORIGIN}/icon.png` });
  protocol.handle('jarvis', request => {
    const { host, pathname } = new URL(request.url);
    if (host !== 'app') return new Response('Not found', { status: 404 });
    if (pathname === '/') return new Response(html(), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    const type = assets[pathname];
    if (!type) return new Response('Not found', { status: 404 });
    return new Response(readFileSync(join(dist, pathname.slice(1))), { headers: { 'content-type': type } });
  });

  // Only the microphone, and only for the Jarvis page. Links open in the browser; the window never navigates away.
  const ours = (url: string) => url.startsWith(`${ORIGIN}/`);
  session.defaultSession.setPermissionRequestHandler((contents, permission, allow, details) =>
    allow(permission === 'media' && ours(contents.getURL()) && ('mediaTypes' in details ? (details.mediaTypes ?? []).every(type => type === 'audio') : false)));
  session.defaultSession.setPermissionCheckHandler((contents, permission) => permission === 'media' && !!contents && ours(contents.getURL()));
  const external = (url: string) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => { if (!ours(url)) { event.preventDefault(); external(url); } });

  // Background mode: a tray icon with the chats' status, closing to the tray when asked, and no idle sleep while an agent works.
  const keepRunning = () => settings.get('runInBackground', false);
  const showWindow = () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
  };
  let status = backgroundStatus([]);
  let trayItems: Menu | undefined;
  const refreshTray = () => {
    if (!tray) return;
    tray.setToolTip(`Jarvis: ${status.label}`);
    // Linux tray menus only pick up changes from a new menu, so it is rebuilt rather than edited.
    trayItems = Menu.buildFromTemplate(trayMenu(status, keepRunning(), {
      open: showWindow,
      keepRunning: value => { void settings.update('runInBackground', value); },
      remote: value => { void settings.update('remoteEnabled', value); },
      quit: () => { quitting = true; app.quit(); },
    }, { enabled: remote.enabled, available: remoteAvailable }));
    tray.setContextMenu(trayItems);
  };
  // The phone remote (Telegram): runs while it is switched on and a bot token is set. See docs/development/architecture.md.
  let remoteAvailable = false;
  const routineActivity = new Map<string, { busy: boolean; waiting: boolean }>();
  // Phone voice notes get their own speech worker, so they never compete with a chat's microphone. It starts on the first note.
  const remoteSpeech = new RemoteSpeech(new LocalSpeech(storage, join(dist, 'resources', 'speech-worker.py'), () => settings.get('localSpeechModel', 'small')),
    () => settings.get('speechLanguage', ''));
  const remoteReplies = new RemoteReplies(() => new Speaker(new NaturalVoice(storage, join(dist, 'resources', 'voice-worker.py')),
    new SystemSpeech(join(dist, 'resources', 'speak.py')), () => settings.get<ReplyVoice>('replyVoice', 'natural'), true,
    () => settings.get('kokoroVoice', 'af_heart')),
    (wav, signal) => encodeVoice(wav, storage, join(dist, 'resources', 'encode-voice.py'), signal), () => settings.get('speechLanguage', ''));
  const connection = new TelegramConnection({
    awayHost: { label: 'Jarvis desktop', keepAwake: enabled => background.setAway(enabled),
      inspect: () => powerReadiness(nativePowerProbe({ remote: false, desktop: true, inhibited: background.keepingAwake, onBattery: powerMonitor.isOnBatteryPower() })),
      lifecycle: () => ({ id: 'lifecycle', label: 'Background host', level: tray ? 'ok' : 'warning', detail: tray ? 'Telegram keeps the window in the tray when closed. Quit still stops all work.' : 'No tray is available. Keep this window open; closing it stops work.' }) },
    awayChanged: away => { if (!win.isDestroyed()) win.webContents.send('jarvis', { type: 'awayStatus', away }); },
    routinesChanged: routines => { if (!win.isDestroyed()) win.webContents.send('jarvis', { type: 'routinesStatus', routines }); },
    autopilotChanged: message => { if (!win.isDestroyed()) win.webContents.send('jarvis', message); },
    settings, secrets, state, userData, speech: remoteSpeech, replies: remoteReplies,
    openRepository: path => { if (panel?.busy || panel?.queued) throw new Error('Stop the current request and clear queued work before switching repository.'); open(path); },
    routineSession: (task, path) => {
      const folderState = (state.data.folders[path] ??= {});
      const key = `jarvis.routine.${task.id}`;
      const scope = (folderState[key] ??= { workspace: {}, global: {} }) as { workspace: Record<string, unknown>; global: Record<string, unknown> };
      const platform = desktopPlatform({ window: win, folder: path, storage, workStorage: userData, resources: join(dist, 'resources'), settings, state, secrets,
        workspaceState: memento(state, () => scope.workspace), globalState: memento(state, () => scope.global), post: () => {}, openFolder: () => {} });
      return routineSession(task, platform, () => settings.get<string>('remoteModeCeiling', 'ask') === 'auto' ? 'auto' : 'ask', (busy, waiting) => {
        if (busy) routineActivity.set(task.id, { busy, waiting }); else routineActivity.delete(task.id);
        activity();
      });
    },
    fetch: (input, init) => net.fetch(input instanceof URL ? input.href : input, init), changed: paired => {
    void remote.tokenSource().then(source => { remoteAvailable = source !== 'none'; refreshTray(); });
    postRemoteStatus();
    if (paired && !win.isDestroyed()) win.webContents.send('jarvis', { type: 'workspaceToast', text: 'Phone paired. Send your bot a message to give Jarvis a request.' });
  } }, { label: 'Jarvis desktop', busy: () => !!panel?.busy || !!panel?.queued });
  const remote = connection.control;
  // The connected indicator in the workspace bar, and the Telegram row of a settings sheet that is open.
  const postRemoteStatus = () => {
    void remote.sheet().then(sheet => { if (!win.isDestroyed()) win.webContents.send('jarvis', { type: 'remoteStatus', remote: sheet }); });
  };
  // Notifications that are still showing, so their click handlers are not garbage collected.
  const notes = new Set<Notification>();
  const notifyDesktop = (event: TurnEvent) => {
    const note = noteFor(event);
    if (!note || !settings.get('notifications', true) || process.env.JARVIS_SMOKE || !Notification.isSupported()) return;
    // Only when the window is not in front: otherwise the chat itself shows it.
    if (win.isDestroyed() || (win.isVisible() && win.isFocused())) return;
    const shown = new Notification({ title: note.title, body: note.body, icon: join(dist, 'icon.png') });
    notes.add(shown);
    shown.on('click', () => { notes.delete(shown); showWindow(); void panel?.receive({ type: 'activateChat', id: note.paneId }); });
    shown.on('close', () => notes.delete(shown));
    shown.show();
  };
  const background = new Background({ start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: id => powerSaveBlocker.stop(id) },
    next => { status = next; refreshTray(); });
  try {
    tray = new Tray(nativeImage.createFromPath(join(dist, 'icon.png')).resize({ width: 32, height: 32, quality: 'best' }));
    // On Linux "click" means the icon was activated, which some desktops allow without opening the menu.
    tray.on('click', showWindow);
    refreshTray();
  } catch (error) {
    // Without a tray there is no way back to a hidden window, so closing keeps quitting (closeAction checks this).
    tray = undefined;
    console.warn(`Jarvis: no tray icon on this desktop. ${error instanceof Error ? error.message : String(error)}`);
  }
  settings.onDidChange(affects => {
    if (affects('localSpeechModel')) remoteSpeech.reset();
    if (affects('runInBackground')) refreshTray();
    if (affects('remoteEnabled')) { refreshTray(); void remote.refresh(); }
    if (affects('startAtLogin')) void configureStartup().catch(error => {
      if (!win.isDestroyed()) win.webContents.send('jarvis', { type: 'workspaceToast', text: `Could not update login startup: ${error instanceof Error ? error.message : 'unknown error'}` });
    });
  });
  const configureStartup = async () => {
    const enabled = settings.get('startAtLogin', false);
    const args = [...(app.isPackaged ? [] : [app.getAppPath()]), '--start-hidden', `--jarvis-profile=${userData}`,
      ...(app.commandLine.hasSwitch('no-sandbox') ? ['--no-sandbox'] : [])];
    if (process.platform === 'linux') await linuxStartup(join(app.getPath('appData'), 'autostart', 'dev.saycraft.jarvis.desktop'), enabled, [process.execPath, ...args], join(dist, 'icon.png'));
    else app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args });
  };
  if (!process.env.JARVIS_SMOKE && settings.get('startAtLogin', false)) void configureStartup().catch(() => {});
  void remote.refresh();
  // Activity arrives on every chat update; one check per burst is enough.
  let activityQueued = false;
  const activity = () => {
    if (activityQueued) return;
    activityQueued = true;
    queueMicrotask(() => { activityQueued = false; background.update([...(panel?.openChats ?? []), ...routineActivity.values()]); });
  };

  const open = (path: string | undefined) => {
    panel?.dispose();
    folder = path;
    if (path) { state.data.global.lastFolder = path; void state.save(); }
    win.setTitle(path ? `Jarvis · ${path}` : 'Jarvis');
    shownFolder = path; sendWindowState();
    const platform = desktopPlatform({ window: win, folder: path, storage, workStorage: userData, resources: join(dist, 'resources'), settings, state, secrets, openFolder: chooseFolder,
      // Catch-up's "Open project": the same guard as the folder button, so running or queued work is never dropped.
      openProject: next => { if (panel && !panel.prepareFolderChange()) return; open(next); },
      remote: { away: (action, reviewed) => remote.awayAction(action, reviewed), routines: request => remote.routineAction(request), missions: request => remote.missionAction(request),
        autopilot: request => { void remote.autopilotAction(request).then(message => { if (!win.isDestroyed()) win.webContents.send('jarvis', message); },
          error => { if (!win.isDestroyed()) win.webContents.send('jarvis', { type: 'autopilot', snapshot: remote.autopilotSnapshot(), done: request.action, problem: error instanceof Error ? error.message : String(error) }); }); },
        routinesSnapshot: () => remote.routinesSnapshot(), sheet: () => remote.sheet(), saveToken: async token => { await remote.saveToken(token); if (token && panel) await connection.connect(panel.activeChatId); }, pair: () => remote.pair(), unpair: () => connection.unpair(), connect: async paneId => { if (!panel) throw new Error('Open a chat first.'); await connection.connect(paneId ?? panel.activeChatId); if (!remote.bridge.pairing) win.webContents.send('jarvis', { type: 'connectionsForm', remote: await remote.sheet() }); }, disconnect: () => connection.disconnect(),
        allowFolder: () => remote.allowCurrentFolder(), reapproveFolder: name => remote.reapproveCurrentFolder(name), revokeFolder: name => remote.revokeRepository(name) } });
    const workspace = new ChatWorkspace(platform, message => {
      if (win.isDestroyed()) return;
      win.webContents.send('jarvis', message);
      // A layout follows every page load, once the page listens: the moment to tell it the remote's state.
      if ((message as { type?: string }).type === 'workspace') postRemoteStatus();
    }, activity);
    panel = workspace;
    // Turns of every chat, for notifications and the phone remote. Old approvals on the phone stop working with the old folder.
    const watcher = new TurnWatcher(event => { notifyDesktop(event); remote.turn(event); });
    workspace.observe((paneId, message) => watcher.observe(paneId, message));
    remote.attach(path ? workspace.remote : undefined, path);
    receive = raw => { void workspace.receive(raw); };
    activity();
    // A fresh page sends "ready" to the new panel, which then sends the view state and transcript.
    void win.loadURL(`${ORIGIN}/`);
  };
  const chooseFolder = () => {
    if (panel && !panel.prepareFolderChange()) return;
    void dialog.showOpenDialog(win, { title: 'Open a project folder', properties: ['openDirectory', 'createDirectory'], ...(folder ? { defaultPath: folder } : {}) })
      .then(result => {
        if (result.canceled || !result.filePaths[0]) return;
        if (panel && !panel.prepareFolderChange()) return;
        open(result.filePaths[0]);
      });
  };

  ipcMain.on('jarvis', (event, raw: unknown) => { if (event.sender === win.webContents) receive?.(raw); });
  // The smoke test shows the window without taking focus: hidden windows stop painting, so screenshots would wait forever.
  win.once('ready-to-show', () => { if (process.env.JARVIS_SMOKE) win.showInactive(); else if (!process.argv.includes('--start-hidden') || !tray) win.show(); });
  win.on('close', event => {
    // While the phone remote is on, closing keeps Jarvis reachable (see docs/development/architecture.md).
    if (closeAction({ quitting, keepRunning: keepRunning() || remote.enabled, tray: !!tray }) === 'close') return;
    // Hide instead: the chats, their agents and the queue keep running, and the tray or a new launch brings the window back.
    event.preventDefault();
    win.hide();
    if (!state.data.global.trayHintShown && !process.env.JARVIS_SMOKE && Notification.isSupported()) {
      state.data.global.trayHintShown = true; void state.save();
      new Notification({ title: 'Jarvis keeps running', body: 'Chats keep working in the background. Open or quit Jarvis from its tray icon.', icon: join(dist, 'icon.png') }).show();
    }
  });
  win.on('closed', () => { connection.dispose(); remoteSpeech.dispose(); remoteReplies.dispose(); background.dispose(); panel?.dispose(); panel = undefined; window = undefined; });
  // Keep "Jarvis · <folder>" instead of the page's own title.
  win.on('page-title-updated', event => event.preventDefault());

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: chooseFolder },
      { id: 'jarvis.newChat', label: 'New Chat', accelerator: 'CmdOrCtrl+N', click: () => panel?.newConversation() },
      { label: 'Switch Conversation…', accelerator: 'CmdOrCtrl+P', click: () => panel?.pickConversation() },
      { label: 'Start or Stop Speaking', accelerator: 'Control+Alt+Space', click: () => panel?.toggleVoice() },
      { type: 'separator' },
      { id: 'jarvis.settings', label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => { void panel?.handle({ type: 'settings' }); } },
      { type: 'separator' },
      { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
  ]));

  // Ctrl+Alt+J talks to Jarvis from any app (Ctrl+Alt+Space stays free for the VS Code extension).
  // Some Wayland desktops do not allow global shortcuts; the in-window shortcut always works.
  if (!process.env.JARVIS_SMOKE) {
    globalShortcut.register('Control+Alt+J', () => {
      if (win.isMinimized()) win.restore();
      win.show(); win.focus();
      panel?.toggleVoice();
    });
  }

  open(folder);
  if (process.env.JARVIS_SMOKE) void runSmokeTest(win, () => panel, { trayMenu: () => trayItems, keepingAwake: () => background.keepingAwake }, { remote, state, folder });
  return { open };
}

if (process.platform === 'win32') app.setAppUserModelId('dev.saycraft.jarvis');
if (!app.requestSingleInstanceLock()) app.quit();
else {
  let opener: ((path: string | undefined) => void) | undefined;
  app.on('second-instance', (_event, argv, cwd) => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
    const folder = folderFromArgs(argv, cwd);
    if (folder && !panel?.busy && !panel?.queued) opener?.(folder);
  });
  app.on('before-quit', () => { quitting = true; });
  // A window hidden to the tray is not closed, so this only runs when Jarvis really closes.
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => globalShortcut.unregisterAll());
  void app.whenReady().then(async () => {
    await shellPath();
    opener = start().open;
  });
}
