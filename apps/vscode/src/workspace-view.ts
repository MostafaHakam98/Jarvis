import type { DesktopHostMessage, HostMessage, RemoteSheet, WorkspaceHostMessage } from './protocol.js';
import { enter, movePane } from './motion.js';

type Saved = { panes?: Record<string, unknown>; [key: string]: unknown };
interface ViewApi { postMessage(message: unknown): void; getState(): Saved | undefined; setState(state: Saved): void }
declare function acquireVsCodeApi(): ViewApi;

export async function startWorkspace() {
  const api = acquireVsCodeApi();
  const saved = api.getState() ?? {};
  const states = saved.panes ?? { main: saved };
  const frames = new Map<string, HTMLIFrameElement>();
  const pending = new Map<string, (HostMessage | DesktopHostMessage)[]>();
  const connected = new Set<string>();
  const select = document.getElementById('chatSwitch') as HTMLSelectElement;
  const container = document.getElementById('chatPanes')!;
  const split = document.getElementById('splitChats')!;
  const close = document.getElementById('closeChat') as HTMLButtonElement;
  const notice = document.getElementById('workspaceNotice')!;
  const attention = document.getElementById('workspaceAttention')!;
  let waitingChats: string[] = [];
  document.getElementById('nextWaiting')!.addEventListener('click', () => {
    const index = waitingChats.indexOf(active); const id = waitingChats[(index + 1) % waitingChats.length];
    if (id) post({ type: 'activateChat', id });
  });
  const remote = document.getElementById('remoteIndicator');
  const connectButton = document.getElementById('connectSession') as HTMLButtonElement;
  let remoteSheet: RemoteSheet | undefined;
  const connectionLabel = () => {
    const connectedHere = remoteSheet?.on && remoteSheet.sessionId === active;
    connectButton.classList.toggle('connected', !!connectedHere && !!remoteSheet?.connected && !!remoteSheet.paired);
    const action = connectedHere ? remoteSheet?.connected ? remoteSheet?.paired ? 'Telegram connected to this chat' : 'Pair your phone with Telegram' : 'Reconnect this chat to Telegram' : 'Connect selected chat to Telegram';
    connectButton.setAttribute('aria-label', action);
    connectButton.title = remoteSheet ? `${action}. ${remoteSheet.status} Open Connections to manage pairing.` : action;
  };
  /** Desktop only: a green or red Telegram label while the phone remote is switched on; hidden while it is off. */
  const showRemote = (sheet: RemoteSheet) => {
    remoteSheet = sheet; connectionLabel();
    if (!remote) return;
    remote.hidden = !sheet.on;
    remote.classList.toggle('tone-green', sheet.connected);
    remote.classList.toggle('tone-red', !sheet.connected);
    remote.setAttribute('aria-label', sheet.connected ? 'Telegram online' : 'Telegram offline');
    remote.title = `Phone remote: ${[sheet.status, sheet.paired ? `Paired with ${sheet.paired}.` : 'No phone paired.'].filter(Boolean).join(' ')}`;
  };
  // VS Code's resource service worker serves the outer webview, but not its srcdoc descendants.
  // Read the trusted build assets in the outer page and embed them using the existing CSP nonce.
  let template = (document.getElementById('chatTemplate') as HTMLTemplateElement).content.textContent!;
  const assets = new DOMParser().parseFromString(template, 'text/html');
  const script = assets.querySelector('script[src]')!;
  const read = async (url: string) => { const response = await fetch(url); if (!response.ok) throw new Error(`Could not load chat assets (${response.status}).`); return response.text(); };
  const [code, styles] = await Promise.all([read(script.getAttribute('src')!), Promise.all([...assets.querySelectorAll('link[rel="stylesheet"]')].map(async link => ({ html: link.outerHTML, css: await read(link.getAttribute('href')!) }))) ]);
  template = template.replace(script.outerHTML, `<script nonce="${document.body.dataset.nonce}">${code.replace(/<\/script/gi, '<\\/script')}<\/script>`);
  for (const style of styles) template = template.replace(style.html, `<style nonce="${document.body.dataset.nonce}">${style.css.replace(/<\/style/gi, '<\\/style')}</style>`);
  let active = 'main';
  let layoutKey = '';
  let timer: ReturnType<typeof setTimeout>;
  const post = (message: unknown) => api.postMessage(message);
  connectButton.addEventListener('click', () => post({ type: 'connectSession', channel: 'telegram', paneId: active }));
  document.getElementById('connections')!.addEventListener('click', () => post({ type: 'connections' }));
  const deliver = (id: string, message: HostMessage | DesktopHostMessage) => {
    const frame = frames.get(id);
    if (frame && connected.has(id)) {
      // Never send a transcript to a document that navigated away from the trusted chat view.
      if (frame.contentDocument?.URL === 'about:srcdoc') frame.contentWindow!.postMessage(message, '*');
    }
    else { const queue = pending.get(id) ?? []; queue.push(message); pending.set(id, queue); }
  };
  // Child views use the existing API, scoped to their pane; state never shares a draft or display preference.
  (window as unknown as { jarvisPanes: unknown }).jarvisPanes = {
    acquire(id: string) {
      return {
        getState: () => states[id],
        setState(state: unknown) { states[id] = state; api.setState({ panes: states }); },
        postMessage(message: { type: string }) {
          if (!frames.has(id)) return;
          if (message.type === 'ready') {
            connected.add(id);
            for (const message of pending.get(id) ?? []) deliver(id, message);
            pending.delete(id);
          }
          post({ type: 'pane', id, message });
        },
        activate() { if (active !== id) post({ type: 'activateChat', id }); },
      };
    },
  };

  // VS Code injects and updates theme variables on the outer page only.
  function syncTheme(frame: HTMLIFrameElement) {
    const body = frame.contentDocument?.body;
    if (!body) return;
    body.classList.toggle('vscode-dark', document.body.classList.contains('vscode-dark'));
    body.classList.toggle('vscode-light', document.body.classList.contains('vscode-light'));
    const computed = getComputedStyle(document.body);
    for (const name of Array.from(computed)) if (name.startsWith('--vscode-')) frame.contentDocument!.documentElement.style.setProperty(name, computed.getPropertyValue(name));
  }
  const themes = new MutationObserver(() => { for (const frame of frames.values()) syncTheme(frame); });
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  themes.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
  themes.observe(document.head, { childList: true, subtree: true, characterData: true });

  window.addEventListener('message', (event: MessageEvent<WorkspaceHostMessage | HostMessage>) => {
    // Chat documents only use the bridge above. Ignore their postMessage events here.
    if ([...frames.values()].some(frame => frame.contentWindow === event.source)) return;
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'pane') { deliver(message.id, message.message); return; }
    if (message.type === 'workspaceToast') {
      notice.textContent = message.text; notice.hidden = false;
      clearTimeout(timer); timer = setTimeout(() => { notice.hidden = true; }, 6000); return;
    }
    if (message.type === 'remoteStatus') {
      showRemote(message.remote);
      for (const id of frames.keys()) deliver(id, { type: 'remoteSheet', remote: message.remote });
      return;
    }
    if (message.type !== 'workspace') { deliver(active, message); return; }
    const nextKey = JSON.stringify([message.active, message.split, message.chats.map(chat => chat.id)]);
    const changed = nextKey !== layoutKey;
    const previous = new Map(changed ? [...frames].filter(([, frame]) => !frame.hidden).map(([id, frame]) => [id, frame.getBoundingClientRect()] as const) : []);
    layoutKey = nextKey;
    active = message.active;
    waitingChats = message.chats.filter(chat => chat.waiting).map(chat => chat.id);
    attention.hidden = !waitingChats.length;
    const summary = waitingChats.length === 1 ? '1 chat needs your answer' : `${waitingChats.length} chats need your answer`;
    const working = message.chats.filter(chat => chat.busy && !chat.waiting).length;
    const text = summary + (working ? ` · ${working} working` : '');
    const summaryNode = document.getElementById('attentionSummary')!;
    if (summaryNode.textContent !== text) summaryNode.textContent = text;
    connectionLabel();
    const ids = new Set(message.chats.map(chat => chat.id));
    for (const [id, frame] of frames) if (!ids.has(id)) { frame.remove(); frames.delete(id); connected.delete(id); pending.delete(id); delete states[id]; }
    const options = new Map([...select.options].map(option => [option.value, option]));
    for (const option of options.values()) if (!ids.has(option.value)) option.remove();
    for (const chat of message.chats) {
      const option = options.get(chat.id) ?? document.createElement('option'); option.value = chat.id;
      const text = `${chat.waiting ? '● Waiting · ' : chat.busy ? '● Working · ' : ''}${chat.title}`;
      if (option.textContent !== text) option.textContent = text;
      if (!options.has(chat.id)) select.append(option);
    }
    select.value = active;
    select.title = select.selectedOptions[0]?.textContent ?? 'Open chats';
    document.getElementById('chatCount')!.textContent = String(message.chats.length);
    const divided = message.split && message.chats.length > 1;
    split.setAttribute('aria-pressed', String(divided));
    (split as HTMLButtonElement).disabled = message.chats.length < 2;
    split.title = message.chats.length < 2 ? 'Open another chat to use split view' : 'Show open chats side by side';
    container.classList.toggle('split', divided);
    close.disabled = message.chats.length <= 1;
    close.title = `Close ${message.chats.find(chat => chat.id === active)?.title ?? 'current chat'}`;
    for (const chat of message.chats) {
      let frame = frames.get(chat.id);
      if (!frame) {
        frame = document.createElement('iframe'); frame.dataset.chat = chat.id;
        frame.allow = 'microphone; autoplay';
        const id = JSON.stringify(chat.id);
        const bridge = `<script nonce="${document.body.dataset.nonce}">window.acquireVsCodeApi = () => window.parent.jarvisPanes.acquire(${id}); document.addEventListener('pointerdown', () => window.parent.jarvisPanes.acquire(${id}).activate(), true); document.addEventListener('focusin', () => window.parent.jarvisPanes.acquire(${id}).activate());<\/script>`;
        frame.srcdoc = template.replace('</head>', `${bridge}</head>`);
        frames.set(chat.id, frame); container.append(frame);
      }
      frame.title = chat.title;
      frame.hidden = !message.split && chat.id !== active;
      frame.classList.toggle('active', chat.id === active);
      frame.onload = () => syncTheme(frame!); syncTheme(frame);
    }
    if (changed) for (const [id, frame] of frames) if (!frame.hidden) {
      for (const animation of frame.getAnimations()) animation.cancel();
      const before = previous.get(id);
      if (before) movePane(frame, before); else enter(frame, true);
    }
    api.setState({ panes: states });
  });
  select.addEventListener('change', () => post({ type: 'activateChat', id: select.value }));
  document.getElementById('addChat')!.addEventListener('click', () => post({ type: 'createChat' }));
  split.addEventListener('click', () => post({ type: 'chatLayout', split: split.getAttribute('aria-pressed') !== 'true' }));
  close.addEventListener('click', () => post({ type: 'closeChat', id: active }));
  post({ type: 'workspaceReady' });
}
