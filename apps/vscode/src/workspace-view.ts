import type { DesktopHostMessage, HostMessage, RemoteSheet, WorkspaceHostMessage } from './protocol.js';
import { enter, movePane } from './motion.js';
import { chatPicker } from './chat-picker.js';
import { applyTheme, themeId, type ThemeId } from './themes.js';
import { CatchupView } from './catchup-view.js';
import { AutopilotView } from './autopilot-view.js';
import { DashboardView } from './dashboard-view.js';
import { acceptsDrop, readDrop, type DropPayload } from './drop.js';

type Saved = { panes?: Record<string, unknown>; columnWeights?: Record<string, number[]>; theme?: ThemeId; catchup?: boolean; autopilot?: boolean; dashboard?: boolean; [key: string]: unknown };
interface ViewApi { postMessage(message: unknown): void; getState(): Saved | undefined; setState(state: Saved): void }
declare function acquireVsCodeApi(): ViewApi;

export async function startWorkspace() {
  const api = acquireVsCodeApi();
  const saved = api.getState() ?? {};
  const states = saved.panes ?? { main: saved };
  const columnWeights = saved.columnWeights ?? {};
  let theme = themeId(saved.theme);
  applyTheme(document, theme);
  const themeListeners = new Map<string, (theme: ThemeId) => void>();
  let catchupOpen = false;
  let autopilotOpen = false;
  let dashboardOpen = false;
  const persist = () => api.setState({ panes: states, columnWeights, theme, catchup: catchupOpen, autopilot: autopilotOpen, dashboard: dashboardOpen });
  const frames = new Map<string, HTMLIFrameElement>();
  const pending = new Map<string, (HostMessage | DesktopHostMessage)[]>();
  const connected = new Set<string>();
  const picker = chatPicker(document.getElementById('chatSwitch') as HTMLButtonElement, document.getElementById('chatChoices')!, id => { toChats(); post({ type: 'activateChat', id }); });
  const container = document.getElementById('chatPanes')!;
  const split = document.getElementById('splitChats')!;
  const close = document.getElementById('closeChat') as HTMLButtonElement;
  const notice = document.getElementById('workspaceNotice')!;
  const attention = document.getElementById('workspaceAttention')!;
  windowTitleBar();
  let waitingChats: string[] = [];
  document.getElementById('nextWaiting')!.addEventListener('click', () => {
    const index = waitingChats.indexOf(active); const id = waitingChats[(index + 1) % waitingChats.length];
    if (id) { toChats(); post({ type: 'activateChat', id }); }
  });
  watchDrops(() => frames.get(active));
  const remote = document.getElementById('remoteIndicator');
  const connectionsButton = document.getElementById('connections') as HTMLButtonElement;
  let remoteSheet: RemoteSheet | undefined;
  /** Connections stays a status pill: tinted while Telegram serves this chat, with a dot for online or offline. */
  const connectionLabel = () => {
    const connectedHere = remoteSheet?.on && remoteSheet.sessionId === active;
    connectionsButton.classList.toggle('connected', !!connectedHere && !!remoteSheet?.connected && !!remoteSheet.paired);
    const state = !remoteSheet?.on ? 'Telegram off' : !remoteSheet.paired ? 'Telegram not paired' : !connectedHere ? 'Telegram serves another chat'
      : remoteSheet.connected ? 'Telegram connected to this chat' : 'Telegram offline for this chat';
    connectionsButton.setAttribute('aria-label', `Connections: ${state}`);
    connectionsButton.title = `Connections: ${state}.${remoteSheet?.status ? ` ${remoteSheet.status}` : ''} Open to pair, connect this chat or manage agent tools.`;
  };
  /** A green or red dot while the phone remote is switched on; hidden while it is off. */
  const showRemote = (sheet: RemoteSheet) => {
    remoteSheet = sheet; connectionLabel();
    if (!remote) return;
    remote.hidden = !sheet.on;
    remote.classList.toggle('tone-green', sheet.connected);
    remote.classList.toggle('tone-red', !sheet.connected);
    remote.setAttribute('aria-label', sheet.connected ? 'Telegram online' : 'Telegram offline');
    remote.title = `Phone remote: ${[sheet.status, sheet.paired ? `Paired with ${sheet.paired}.` : 'No phone paired.'].filter(Boolean).join(' ')}`;
  };
  let template = (document.getElementById('chatTemplate') as HTMLTemplateElement).content.textContent!;
  // A page that may not run inline scripts (the Chrome extension) names an external pane bridge, and its chat panes
  // load the view script and styles from their own URLs, which it serves to srcdoc documents too.
  const paneBridge = document.body.dataset.paneBridge;
  if (!paneBridge) {
    // VS Code's resource service worker serves the outer webview, but not its srcdoc descendants.
    // Read the trusted build assets in the outer page and embed them using the existing CSP nonce.
    const assets = new DOMParser().parseFromString(template, 'text/html');
    const script = assets.querySelector('script[src]')!;
    const read = async (url: string) => { const response = await fetch(url); if (!response.ok) throw new Error(`Could not load chat assets (${response.status}).`); return response.text(); };
    const [code, styles] = await Promise.all([read(script.getAttribute('src')!), Promise.all([...assets.querySelectorAll('link[rel="stylesheet"]')].map(async link => ({ html: link.outerHTML, css: await read(link.getAttribute('href')!) }))) ]);
    template = template.replace(script.outerHTML, `<script nonce="${document.body.dataset.nonce}">${code.replace(/<\/script/gi, '<\\/script')}<\/script>`);
    for (const style of styles) template = template.replace(style.html, `<style nonce="${document.body.dataset.nonce}">${style.css.replace(/<\/style/gi, '<\\/style')}</style>`);
  }
  let active = 'main';
  let lastWork = '';
  let layoutKey = '';
  let gridKey = '';
  let divided = false;
  function layoutColumns() {
    const shown = [...frames.values()].filter(frame => !frame.hidden);
    const columns = divided ? Math.max(1, Math.min(shown.length, Math.floor((container.clientWidth - 8) / 408))) : 1;
    const key = JSON.stringify([divided, columns, shown.map(frame => frame.dataset.chat)]);
    if (key === gridKey) return;
    gridKey = key;
    container.querySelectorAll('.paneResize').forEach(handle => handle.remove());
    const stored = columnWeights[String(columns)];
    const weights = stored?.length === columns && stored.every(value => Number.isFinite(value) && value > 0) ? [...stored] : Array(columns).fill(1) as number[];
    const paint = () => {
      container.style.gridTemplateColumns = weights.map(weight => `minmax(0, ${weight}fr)`).join(' 8px ');
    };
    if (!divided) container.style.gridTemplateColumns = '';
    else paint();
    shown.forEach((frame, index) => {
      frame.style.gridColumn = divided ? String(index % columns * 2 + 1) : '';
      frame.style.gridRow = divided ? String(Math.floor(index / columns) + 1) : '';
    });
    if (!divided || columns < 2) return;
    for (let index = 0; index < shown.length - 1; index++) {
      const column = index % columns;
      if (column === columns - 1) continue;
      const left = shown[index]!; const right = shown[index + 1]!;
      const handle = document.createElement('div'); handle.className = 'paneResize'; handle.tabIndex = 0;
      handle.style.gridColumn = String(column * 2 + 2); handle.style.gridRow = String(Math.floor(index / columns) + 1);
      handle.setAttribute('role', 'separator'); handle.setAttribute('aria-orientation', 'vertical');
      handle.setAttribute('aria-label', `Resize chat columns ${column + 1} and ${column + 2}`);
      handle.setAttribute('aria-valuemin', '0'); handle.setAttribute('aria-valuemax', '100');
      handle.setAttribute('aria-valuenow', String(Math.round(100 * weights[column]! / (weights[column]! + weights[column + 1]!))));
      handle.title = 'Drag or use arrow keys to resize columns. Double-click or press Home for equal widths.';
      const save = () => { columnWeights[String(columns)] = [...weights]; persist(); };
      const reset = () => { weights.fill(1); paint(); save(); };
      const startResize = () => ({ left: left.getBoundingClientRect().width, right: right.getBoundingClientRect().width, total: weights[column]! + weights[column + 1]! });
      const resize = (start: ReturnType<typeof startResize>, delta: number) => {
        const size = start.left + start.right;
        const width = Math.max(220, Math.min(size - 220, start.left + delta));
        weights[column] = start.total * width / size; weights[column + 1] = start.total - weights[column]!;
        handle.setAttribute('aria-valuenow', String(Math.round(100 * width / size))); paint();
      };
      handle.addEventListener('dblclick', reset);
      handle.addEventListener('keydown', event => {
        if (event.key === 'Home') { event.preventDefault(); reset(); }
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault(); resize(startResize(), (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 60 : 20)); save();
        }
      });
      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault(); const start = startResize(); const x = event.clientX;
        container.classList.add('resizing'); handle.setPointerCapture(event.pointerId);
        const move = (next: PointerEvent) => resize(start, next.clientX - x);
        const end = () => { container.classList.remove('resizing'); handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', end); handle.removeEventListener('pointercancel', end); save(); };
        handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
      });
      container.append(handle);
    }
  }
  new ResizeObserver(layoutColumns).observe(container);
  let timer: ReturnType<typeof setTimeout>;
  const post = (message: unknown) => api.postMessage(message);
  connectionsButton.addEventListener('click', () => post({ type: 'connections' }));
  document.getElementById('awayButton')!.addEventListener('click', () => post({ type: 'away', action: 'status' }));
  document.getElementById('routinesButton')!.addEventListener('click', () => post({ type: 'routines', action: 'status' }));
  // ---- Catch-up: a mode you toggle from the bar. Wide views dock it beside the chats, so a resumed chat opens next to
  // the card it came from; narrow views swap it with the chats. Hiding keeps the review, its scroll and what you marked.
  const catchupButton = document.getElementById('catchupButton') as HTMLButtonElement;
  const catchupPane = document.getElementById('catchupPane')!;
  const workspaceBody = document.getElementById('workspaceBody')!;
  const narrow = () => workspaceBody.clientWidth < 900;
  const catchup = new CatchupView(message => post(message), text => post({ type: 'pane', id: active, message: { type: 'copy', text } }),
    () => { if (narrow()) showCatchup(false); }, () => showCatchup(false));
  catchupPane.append(catchup.body);
  catchupPane.tabIndex = -1;
  function showCatchup(open: boolean, collect = true) {
    if (open && autopilotOpen) showAutopilot(false);
    if (open && dashboardOpen) showDashboard(false);
    const changed = open !== catchupOpen;
    catchupOpen = open;
    catchupPane.hidden = !open;
    workspaceBody.classList.toggle('catchupOn', open);
    catchupButton.setAttribute('aria-pressed', String(open));
    catchupButton.title = open ? 'Hide Catch-up (it keeps your place)' : 'Show Catch-up: what changed across the projects you follow, and where to resume';
    if (open) {
      // Collect only when nothing is showing yet; returning later offers a refresh instead of moving cards.
      if (collect && !catchup.loaded) post({ type: 'catchup', action: 'open' }); else catchup.revisit();
      if (changed) { enter(catchupPane); catchupPane.focus({ preventScroll: true }); }
    } else if (catchupPane.contains(document.activeElement)) catchupButton.focus();
    gridKey = ''; layoutColumns(); persist();
  }
  // ---- Autopilot: the same docked place as Catch-up (one at a time). Hiding it never affects running work.
  const autopilotButton = document.getElementById('autopilotButton') as HTMLButtonElement;
  const autopilotBadge = document.getElementById('autopilotBadge')!;
  const autopilotPane = document.getElementById('autopilotPane')!;
  const autopilot = new AutopilotView(message => post(message));
  autopilotPane.append(autopilot.body); autopilotPane.tabIndex = -1;
  function showAutopilot(open: boolean) {
    if (open && catchupOpen) showCatchup(false);
    if (open && dashboardOpen) showDashboard(false);
    const changed = open !== autopilotOpen;
    autopilotOpen = open; autopilotPane.hidden = !open;
    workspaceBody.classList.toggle('autopilotOn', open);
    autopilotButton.setAttribute('aria-pressed', String(open));
    if (open) { autopilot.open(); if (changed) { enter(autopilotPane); autopilotPane.focus({ preventScroll: true }); } }
    else if (autopilotPane.contains(document.activeElement)) autopilotButton.focus();
    gridKey = ''; layoutColumns(); persist();
  }
  autopilotButton.addEventListener('click', () => showAutopilot(!autopilotOpen));
  document.getElementById('autopilotClose')!.addEventListener('click', () => showAutopilot(false));
  autopilotPane.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || (event.target as HTMLElement).closest('textarea, input, select, details[open], form')) return;
    event.preventDefault(); showAutopilot(false);
  });
  /** The bar button shows what needs you even while the pane is hidden. */
  function paintAutopilotButton(snapshot: import('./protocol.js').AutopilotSnapshot) {
    const waiting = snapshot.autopilots.reduce((sum, item) => sum + item.decisions.length, 0);
    const running = snapshot.autopilots.filter(item => item.state === 'running').length;
    autopilotBadge.hidden = !waiting && !running; autopilotBadge.textContent = waiting ? String(waiting) : '';
    autopilotBadge.classList.toggle('waiting', waiting > 0);
    autopilotButton.classList.toggle('connected', running > 0);
    autopilotButton.title = waiting ? `Autopilot: ${waiting} waiting for you` : running ? `Autopilot: ${running} running` : 'Autopilot: carry a project through its roadmap to an endpoint while you are away';
  }
  // ---- Dashboard: the same docked place (one at a time). It reads saved chats and usage each time it opens.
  const dashboardButton = document.getElementById('dashboardButton') as HTMLButtonElement;
  const dashboardPane = document.getElementById('dashboardPane')!;
  let followUp: ReturnType<typeof setTimeout> | undefined;
  /** Recount soon after something changed the numbers (a switch, a chat finishing), at most once per burst. */
  const recount = (delay: number) => { clearTimeout(followUp); followUp = setTimeout(() => { if (dashboardOpen) dashboard.open(); }, delay); };
  const dashboard = new DashboardView({
    post,
    activate: id => { toChats(); post({ type: 'activateChat', id }); },
    openSaved: id => { toChats(); post({ type: 'pane', id: active, message: { type: 'openHistory', id } }); },
    switchTo: (agent, account) => { post({ type: 'pane', id: active, message: { type: 'switchTarget', agent, account } }); recount(1500); },
    openAutopilot: () => showAutopilot(true),
  });
  dashboardPane.append(dashboard.body); dashboardPane.tabIndex = -1;
  function showDashboard(open: boolean) {
    if (open && catchupOpen) showCatchup(false);
    if (open && autopilotOpen) showAutopilot(false);
    const changed = open !== dashboardOpen;
    dashboardOpen = open; dashboardPane.hidden = !open;
    workspaceBody.classList.toggle('dashboardOn', open);
    dashboardButton.setAttribute('aria-pressed', String(open));
    dashboardButton.title = open ? 'Hide Dashboard' : 'Dashboard: plan usage across logins, open chats and activity';
    if (open) { if (changed) { dashboard.open(); enter(dashboardPane); dashboardPane.focus({ preventScroll: true }); } }
    else { clearTimeout(followUp); if (dashboardPane.contains(document.activeElement)) dashboardButton.focus(); }
    gridKey = ''; layoutColumns(); persist();
  }
  dashboardButton.addEventListener('click', () => showDashboard(!dashboardOpen));
  document.getElementById('dashboardClose')!.addEventListener('click', () => showDashboard(false));
  dashboardPane.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || (event.target as HTMLElement).closest('textarea, input, details[open]')) return;
    event.preventDefault(); showDashboard(false);
  });
  /** Going to a chat from a narrow view leaves Catch-up, Autopilot or the Dashboard (they stay as they were for next time). */
  function toChats() {
    if (catchupOpen && narrow()) showCatchup(false); if (autopilotOpen && narrow()) showAutopilot(false); if (dashboardOpen && narrow()) showDashboard(false);
  }
  catchupButton.addEventListener('click', () => showCatchup(!catchupOpen));
  document.getElementById('catchupClose')!.addEventListener('click', () => showCatchup(false));
  catchupPane.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || (event.target as HTMLElement).closest('textarea, input, details[open]')) return;
    event.preventDefault(); showCatchup(false);
  });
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
        getTheme: () => theme,
        onThemeChanged(listener: (theme: ThemeId) => void) { themeListeners.set(id, listener); },
        setTheme(value: unknown) {
          theme = themeId(value); applyTheme(document, theme);
          for (const frame of frames.values()) syncTheme(frame);
          for (const listener of themeListeners.values()) listener(theme);
          persist();
        },
        setState(state: unknown) { states[id] = state; persist(); },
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
    applyTheme(frame.contentDocument!, theme);
    const computed = getComputedStyle(document.body);
    const root = frame.contentDocument!.documentElement;
    for (const name of Array.from(root.style)) if (name.startsWith('--vscode-')) root.style.removeProperty(name);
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
    if (message.type === 'awayStatus') {
      const button = document.getElementById('awayButton')!;
      button.setAttribute('aria-pressed', String(message.away.enabled));
      button.classList.toggle('connected', message.away.enabled);
      button.title = message.away.enabled ? 'Away mode is on. Open dashboard.' : 'Away mode: readiness and live work';
      for (const id of frames.keys()) deliver(id, message); return;
    }
    if (message.type === 'routinesStatus') { for (const id of frames.keys()) deliver(id, message); return; }
    switch (message.type) {
      case 'dashboard': dashboard.receive(message.snapshot); return;
      case 'dashboardFailed': dashboard.failed(message.text); return;
      case 'autopilot': autopilot.receive(message); paintAutopilotButton(message.snapshot); dashboard.autopilotState(message.snapshot); if (message.done === 'chat' && !message.problem) toChats(); return;
      case 'catchupPanel': showCatchup(message.open, false); return;
      case 'catchupBusy': catchup.loading(message.text); return;
      case 'catchup':
        catchup.update(message.snapshot, message.acknowledged);
        if (message.kept?.length) { notice.textContent = 'A newer review from another window was kept for some cards.'; notice.hidden = false; clearTimeout(timer); timer = setTimeout(() => { notice.hidden = true; }, 6000); }
        return;
      case 'catchupPacket': catchup.showPacket(message.packet); return;
      case 'catchupFailed':
        catchup.failed(message.text);
        if (!catchupOpen) { notice.textContent = message.text; notice.hidden = false; clearTimeout(timer); timer = setTimeout(() => { notice.hidden = true; }, 6000); }
        return;
      case 'catchupStale': catchup.markStale(); return;
    }
    if (message.type === 'remoteStatus') {
      showRemote(message.remote);
      for (const id of frames.keys()) deliver(id, { type: 'remoteSheet', remote: message.remote });
      return;
    }
    // Toolbar dialogs render inside the active chat, hidden by docked panes in narrow views.
    if (message.type === 'connectionsForm' || message.type === 'awayForm' || message.type === 'routinesForm') toChats();
    if (message.type !== 'workspace') { deliver(active, message); return; }
    const nextKey = JSON.stringify([message.active, message.split, message.chats.map(chat => chat.id)]);
    const changed = nextKey !== layoutKey;
    const previous = new Map(changed ? [...frames].filter(([, frame]) => !frame.hidden).map(([id, frame]) => [id, frame.getBoundingClientRect()] as const) : []);
    layoutKey = nextKey;
    active = message.active;
    dashboard.focusChat(active);
    // A chat starting, finishing or asking changes the dashboard's live numbers: recount while it is open.
    const workKey = JSON.stringify(message.chats.map(chat => [chat.id, chat.busy, chat.waiting]));
    if (dashboardOpen && workKey !== lastWork) recount(800);
    lastWork = workKey;
    waitingChats = message.chats.filter(chat => chat.waiting).map(chat => chat.id);
    attention.hidden = !waitingChats.length;
    const summary = waitingChats.length === 1 ? '1 chat needs your answer' : `${waitingChats.length} chats need your answer`;
    const working = message.chats.filter(chat => chat.busy && !chat.waiting).length;
    const detail = working ? `${working} other ${working === 1 ? 'chat is' : 'chats are'} still working.`
      : waitingChats.length === 1 ? 'Its agent is paused until you reply.' : 'Review chat opens each one in turn.';
    // Streamed updates resend the same counts often; unchanged text must not re-announce the live region.
    for (const [id, text] of [['attentionSummary', summary], ['attentionDetail', detail]] as const) {
      const node = document.getElementById(id)!;
      if (node.textContent !== text) node.textContent = text;
    }
    connectionLabel();
    const ids = new Set(message.chats.map(chat => chat.id));
    for (const [id, frame] of frames) if (!ids.has(id)) { frame.remove(); frames.delete(id); connected.delete(id); pending.delete(id); themeListeners.delete(id); delete states[id]; }
    picker.update(message.chats, active);
    document.getElementById('chatCount')!.textContent = String(message.chats.length);
    divided = message.split && message.chats.length > 1;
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
        // The external bridge reads the pane id from the frame's data-chat attribute.
        const bridge = paneBridge ? `<script nonce="${document.body.dataset.nonce}" src="${paneBridge}"></script>` : `<script nonce="${document.body.dataset.nonce}">window.acquireVsCodeApi = () => window.parent.jarvisPanes.acquire(${id}); document.addEventListener('pointerdown', () => window.parent.jarvisPanes.acquire(${id}).activate(), true); document.addEventListener('focusin', () => window.parent.jarvisPanes.acquire(${id}).activate());<\/script>`;
        frame.srcdoc = template.replace('</head>', `${bridge}</head>`);
        frames.set(chat.id, frame); container.append(frame);
      }
      frame.title = chat.title;
      frame.hidden = !message.split && chat.id !== active;
      frame.classList.toggle('active', chat.id === active);
      frame.onload = () => syncTheme(frame!); syncTheme(frame);
    }
    layoutColumns();
    if (changed) for (const [id, frame] of frames) if (!frame.hidden) {
      for (const animation of frame.getAnimations()) animation.cancel();
      const before = previous.get(id);
      if (before) movePane(frame, before); else enter(frame, true);
    }
    persist();
  });
  document.getElementById('addChat')!.addEventListener('click', () => { toChats(); post({ type: 'createChat' }); });
  split.addEventListener('click', () => post({ type: 'chatLayout', split: split.getAttribute('aria-pressed') !== 'true' }));
  close.addEventListener('click', () => post({ type: 'closeChat', id: active }));
  post({ type: 'workspaceReady' });
  // The bar badge needs the state even before the pane is opened.
  post({ type: 'autopilot', action: 'status' });
  if (saved.catchup === true) showCatchup(true);
  else if (saved.autopilot === true) showAutopilot(true);
  else if (saved.dashboard === true) showDashboard(true);
}

/**
 * VS Code's webview shell listens for drags on this page (not inside the chat frames). On the first file `dragenter`
 * that no page handler called preventDefault() on, it turns the whole webview's pointer events off so the workbench can
 * take the drop, and the chats never see it. So this page accepts supported drags in the capture phase, before the
 * shell's listener runs, and hands drops that land on its own chrome (bar, gutters, edges) to the chat in front.
 */
function watchDrops(activeFrame: () => HTMLIFrameElement | undefined) {
  const body = document.body;
  const accept = (event: DragEvent) => {
    const types = [...(event.dataTransfer?.types ?? [])];
    if (!event.dataTransfer || !acceptsDrop(types)) return false;
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; return true;
  };
  for (const type of ['dragenter', 'dragover'] as const) window.addEventListener(type, event => { if (accept(event)) body.classList.add('dropTarget'); }, true);
  // Moving into a chat frame leaves this document (relatedTarget null); the chat then shows its own drop overlay.
  window.addEventListener('dragleave', event => { if (!event.relatedTarget) body.classList.remove('dropTarget'); }, true);
  window.addEventListener('dragend', () => body.classList.remove('dropTarget'), true);
  window.addEventListener('drop', event => {
    if (!accept(event)) return;
    body.classList.remove('dropTarget');
    // Read now: the data is only available during the event. Chat frames are same-origin srcdoc documents.
    const payload = readDrop(event.dataTransfer!);
    const target = activeFrame()?.contentWindow as (Window & { jarvisDrop?: (payload: DropPayload) => void }) | null | undefined;
    target?.jarvisDrop?.(payload);
  }, true);
}

interface WindowState { maximized: boolean; fullScreen: boolean; focused: boolean; folder: string }
/** Exposed by the desktop preload. Absent in VS Code, which draws its own window. */
interface WindowBridge {
  minimize(): void; toggleMaximize(): void; close(): void;
  setOverlay(color: string, symbolColor: string): void; onState(listener: (state: WindowState) => void): void;
}

/** A computed CSS colour as #rrggbb. Painted once, so color-mix() and named colours resolve too. */
function hexColor(value: string): string {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d')!; context.fillStyle = value; context.fillRect(0, 0, 1, 1);
  return '#' + [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(part => part.toString(16).padStart(2, '0')).join('');
}

/** The desktop title bar: window controls, the open folder, and the window's state (maximized, focused). */
function windowTitleBar() {
  const bridge = (window as unknown as { jarvisWindow?: WindowBridge }).jarvisWindow;
  const bar = document.getElementById('titleBar');
  if (!bridge || !bar) return;
  const text = document.getElementById('titleText')!;
  const maximize = document.getElementById('windowMaximize');
  document.getElementById('windowMinimize')?.addEventListener('click', () => bridge.minimize());
  maximize?.addEventListener('click', () => bridge.toggleMaximize());
  document.getElementById('windowClose')?.addEventListener('click', () => bridge.close());
  bridge.onState(state => {
    document.body.classList.toggle('windowMaximized', state.maximized);
    document.body.classList.toggle('windowFullScreen', state.fullScreen);
    bar.classList.toggle('inactive', !state.focused);
    if (maximize) { const label = state.maximized ? 'Restore' : 'Maximize'; maximize.setAttribute('aria-label', label); maximize.title = label; }
    const name = state.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
    if (text.textContent !== name) text.textContent = name;
    text.title = state.folder;
  });
  if (document.body.dataset.platform !== 'win32') return;
  // Windows draws its native buttons over the bar: keep them in the bar's colours as the theme changes.
  let painted = '';
  const paint = () => {
    const style = getComputedStyle(bar);
    const colors = [hexColor(style.backgroundColor), hexColor(style.color)];
    if (colors.join() !== painted) { painted = colors.join(); bridge.setOverlay(colors[0]!, colors[1]!); }
  };
  paint();
  new MutationObserver(paint).observe(document.body, { attributes: true, attributeFilter: ['data-jarvis-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
}
