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
