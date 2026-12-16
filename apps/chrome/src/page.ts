/*
 * Loaded before the view in the extension page. The view was written for a VS Code webview; this gives it the same
 * small API (as the desktop preload does): postMessage to the host, host messages as window "message" events, and a
 * little saved state. Messages travel through the service worker, which holds the native host connection.
 */
import { control, type PageStatus } from './messages.js';

declare const chrome: any;

const STATE = 'jarvis.viewState';
const port = chrome.runtime.connect({ name: 'jarvis-page' });
let attached = true;

(window as unknown as { acquireVsCodeApi(): unknown }).acquireVsCodeApi = () => ({
  postMessage: (message: unknown) => { if (attached) port.postMessage(message); },
  getState: () => { try { return JSON.parse(localStorage.getItem(STATE) ?? 'null') ?? undefined; } catch { return undefined; } },
  setState: (state: unknown) => { try { localStorage.setItem(STATE, JSON.stringify(state)); } catch { /* Storage can be unavailable. */ } },
});

port.onMessage.addListener((message: unknown) => {
  switch (control(message)) {
    case 'status': show(message as PageStatus); return;
    case 'copy': void navigator.clipboard.writeText((message as { text: string }).text).catch(() => {}); return;
    case 'reload': location.reload(); return;
    case undefined: window.postMessage(message, '*'); return;
  }
});
port.onDisconnect.addListener(() => { attached = false; });
// Voice and speech stop when the panel is hidden, as in the other hosts.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && attached) port.postMessage({ jarvisChrome: 'hidden' }); });

const SETUP = 'npm run chrome:install-host';
function show(status: PageStatus) {
  let overlay = document.getElementById('chromeStatus');
  if (status.state === 'connected') { overlay?.remove(); return; }
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'chromeStatus'; overlay.className = 'chromeStatus'; overlay.setAttribute('role', 'alert');
    document.body.append(overlay);
  }
  const box = document.createElement('div'); box.className = 'chromeStatusBox';
  const title = document.createElement('strong');
  const text = document.createElement('p');
  const action = document.createElement('button'); action.className = 'primary'; action.type = 'button';
  action.addEventListener('click', () => location.reload());
  if (status.state === 'detached') {
    attached = false;
    title.textContent = 'Jarvis is open in another window';
    text.textContent = 'Only one Jarvis page is connected at a time. Your chats keep running there.';
    action.textContent = 'Use Jarvis here';
    box.append(title, text, action);
  } else {
    title.textContent = 'Jarvis cannot reach its host';
    text.textContent = `${status.detail ?? 'The Jarvis host is not running.'} If this is the first run, install the host from the Jarvis repository, then try again:`;
    const command = document.createElement('code'); command.textContent = SETUP;
    action.textContent = 'Try again';
    box.append(title, text, command, action);
  }
  overlay.replaceChildren(box);
}
