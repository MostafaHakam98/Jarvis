/*
 * The extension's service worker owns the one connection to the native host, so chats keep working while the side
 * panel is closed (Chrome keeps a service worker alive while it holds a native port). One Jarvis page is attached at
 * a time; a newer page takes over and the older one is told so.
 */
import { control, HOST_NAME, Joiner, type HostControl, type PageStatus } from './messages.js';

declare const chrome: any;

let native: { postMessage(message: unknown): void; disconnect(): void; onMessage: any; onDisconnect: any } | undefined;
let page: { postMessage(message: unknown): void; disconnect(): void; onMessage: any; onDisconnect: any } | undefined;
const status = (state: PageStatus['state'], detail?: string): PageStatus => ({ jarvisChrome: 'status', state, ...(detail ? { detail } : {}) });

function connectNative() {
  if (native) return;
  const port = chrome.runtime.connectNative(HOST_NAME);
  const joiner = new Joiner();
  native = port;
  port.onMessage.addListener((raw: unknown) => {
    const message = joiner.accept(raw);
    if (message === undefined) return;
    const kind = control(message);
    if (kind === 'open') {
      const url = (message as Extract<HostControl, { jarvisChrome: 'open' }>).url;
      if (/^https?:\/\//i.test(url)) void chrome.tabs.create({ url });
      return;
    }
    if (kind === 'fatal') { page?.postMessage(status('disconnected', (message as Extract<HostControl, { jarvisChrome: 'fatal' }>).text)); return; }
    // View messages, copy and reload go to the attached page. Without one they are dropped: a page that attaches
    // later asks the host for the current state when it loads.
    page?.postMessage(message);
  });
  port.onDisconnect.addListener(() => {
    const detail = chrome.runtime.lastError?.message as string | undefined;
    if (native === port) native = undefined;
    page?.postMessage(status('disconnected', detail ?? 'The Jarvis host stopped.'));
  });
}

chrome.runtime.onConnect.addListener((port: NonNullable<typeof page> & { name: string; sender?: { id?: string } }) => {
  if (port.name !== 'jarvis-page' || port.sender?.id !== chrome.runtime.id) { port.disconnect(); return; }
  if (page) { page.postMessage(status('detached')); page.disconnect(); }
  page = port;
  connectNative();
  port.postMessage(status(native ? 'connected' : 'disconnected'));
  port.onMessage.addListener((message: unknown) => {
    if (page !== port) return;
    if (!native) connectNative();
    native?.postMessage(message);
  });
  port.onDisconnect.addListener(() => {
    if (page !== port) return;
    page = undefined;
    // The panel was closed: stop listening and speaking, but keep the chats running.
    native?.postMessage({ jarvisChrome: 'hidden' });
  });
});

// The toolbar button opens Jarvis in the side panel.
chrome.runtime.onInstalled.addListener(() => { void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }); });
chrome.runtime.onStartup?.addListener(() => { void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }); });
