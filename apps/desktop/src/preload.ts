import { contextBridge, ipcRenderer } from 'electron';

/*
 * The view was written for a VS Code webview. This gives it the same small API: postMessage to the host, messages
 * from the host as window "message" events, and a little saved state (the unsent draft).
 */
const STATE = 'jarvis.viewState';
ipcRenderer.on('jarvis', (_event, message: unknown) => window.postMessage(message, '*'));
contextBridge.exposeInMainWorld('acquireVsCodeApi', () => ({
  postMessage: (message: unknown) => ipcRenderer.send('jarvis', message),
  getState: () => { try { return JSON.parse(localStorage.getItem(STATE) ?? 'null') ?? undefined; } catch { return undefined; } },
  setState: (state: unknown) => { try { localStorage.setItem(STATE, JSON.stringify(state)); } catch { /* Storage can be unavailable. */ } },
}));
/** The page's title bar: window actions, and the window state it reflects. Only the top-level page has it. */
contextBridge.exposeInMainWorld('jarvisWindow', {
  minimize: () => ipcRenderer.send('jarvis:window', 'minimize'),
  toggleMaximize: () => ipcRenderer.send('jarvis:window', 'toggleMaximize'),
  close: () => ipcRenderer.send('jarvis:window', 'close'),
  setOverlay: (color: string, symbolColor: string) => ipcRenderer.send('jarvis:window', 'overlay', color, symbolColor),
  onState: (listener: (state: unknown) => void) => {
    ipcRenderer.on('jarvis:window-state', (_event, state: unknown) => listener(state));
    ipcRenderer.send('jarvis:window', 'state');
  },
});
