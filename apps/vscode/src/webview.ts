import { AwayView } from './away-view.js';
import { RoutinesView } from './routines-view.js';
import { renderReply, wireHandoffs } from './handoff-view.js';
import { McpView } from './mcp-view.js';
import { checkpointList, checkpointReview } from './checkpoint-view.js';
import { enhanceCodeBlocks } from './code-blocks.js';
import { applyTheme, themeId, type ThemeId } from './themes.js';
import { enhanceTables } from './table-columns.js';
import { agentTree, visibleEntries } from './transcript-view.js';
import { AGENT_IDS, AGENT_NAMES } from './agents/types.js';
import { cliDefaultLabel, effortLabel, findModel, modelChoices, modelEfforts } from './composer-options.js';
import { MicrophoneRecorder, captureErrorReason } from '@jarvis/audio';
import type { AccountState, CatchupRequest, ClientMessage, DesktopClientMessage, DesktopHostMessage, HostMessage, RemoteSheet, SettingField, ViewState } from './protocol.js';
import type { Entry } from './chat.js';
import type { Answer, Ask, Mode, AgentId, SkillChoice, AgentCatalog, Effort, ModelChoice, UsageWindow } from './agents/types.js';
import type { UsageBoard } from './usage-board.js';
import type { RefineMode } from './refine.js';
import { escapeHtml, renderMarkdown } from './markdown.js';
import { icon, type icons } from './view.js';
import { SpeechOutput } from './speech-output.js';
import { answerLanguage, readAloudText, spokenPart } from './speech-text.js';
import { Orb, type OrbState } from './orb.js';
import { doing, summarize } from './activity.js';
import { enter, exit, rows, visible } from './motion.js';
import { acceptsDrop, bundleFolder, fromEditor, readDrop, type DropPayload } from './drop.js';
import type { ContextRef, EditorSuggestions, MentionItem } from './context-format.js';

type SavedView = { draft?: string; skill?: string; theme?: ThemeId; sections?: Record<string, boolean>; tableWidths?: Record<string, number[]>; display?: { thinking: boolean; compact: boolean; follow: boolean; wide?: boolean; finalOnly?: boolean } };
declare function acquireVsCodeApi(): { postMessage(message: unknown): void; getState(): SavedView | undefined; setState(state: SavedView): void; getTheme?(): ThemeId; setTheme?(theme: ThemeId): void; onThemeChanged?(listener: (theme: ThemeId) => void): void };
const vscode = acquireVsCodeApi();
const saved = vscode.getState();
let currentTheme = themeId(vscode.getTheme?.() ?? saved?.theme);
const sections: Record<string, boolean> = { chat: true, display: false, appearance: false, voice: false, ...saved?.sections };
const display = { thinking: false, compact: false, follow: true, wide: true, finalOnly: false, ...saved?.display };
const tableWidths = saved?.tableWidths ?? {};
const persist = () => vscode.setState({ draft: input.value, display, tableWidths, theme: currentTheme, sections, ...(selectedSkill ? { skill: selectedSkill } : {}) });
const post = (message: ClientMessage | DesktopClientMessage) => vscode.postMessage(message);
/** The desktop app: no editor around the view, so it brings its own folder button, picker and settings. */
const desktop = document.body.dataset.app === 'desktop';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const element = (tag: string, className?: string, html?: string) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
};

const log = $('log'); const list = $('entries'); const input = $<HTMLTextAreaElement>('input');
const sendButton = $<HTMLButtonElement>('send'); const mic = $<HTMLButtonElement>('mic');
const statusLine = $('status'); const statusText = $('statusText');
const toast = $('toast');
const menus = { attach: $('attachMenu'), mode: $('modeMenu'), refine: $('refineMenu'), options: $('optionsMenu') };
const paintTheme = (theme: ThemeId) => {
  currentTheme = theme; applyTheme(document, theme);
  menus.options.querySelectorAll<HTMLElement>('[data-theme]').forEach(button => button.setAttribute('aria-checked', String(button.dataset.theme === theme)));
};
paintTheme(currentTheme); vscode.onThemeChanged?.(paintTheme);
menus.options.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach(button => button.addEventListener('click', () => {
  const theme = themeId(button.dataset.theme); paintTheme(theme); vscode.setTheme?.(theme); persist();
}));
menus.options.querySelectorAll<HTMLButtonElement>('[data-section]').forEach(button => {
  const key = button.dataset.section!;
  const paint = () => { const open = sections[key] === true; button.setAttribute('aria-expanded', String(open)); $(button.getAttribute('aria-controls')!).hidden = !open; };
  paint();
  button.addEventListener('click', event => { event.stopPropagation(); sections[key] = !sections[key]; paint(); persist(); });
});

let view: ViewState | undefined;
let selectedSkill = saved?.skill;
let skillIndex = 0;
let slashDismissed = false;
let matches: SkillChoice[] = [];
let entries: Entry[] = [];
let selectedWorker: string | undefined;
let projectionKey = '';
let treeKey = '';
const workerStatus = (status: Extract<Entry, { kind: 'worker' }>['status']) => status === 'unknown' ? 'No live updates' : status;
const nodes = new Map<string, HTMLElement>();
const expanded = new Set<string>();
const thinkingChoice = new Map<string, boolean>();
let voiceAskKey = '';
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let attachmentToast = false;
let live = false;
let muted = false;
let speaking = false;
let voiceGeneration = 0;
let pendingAttachments = 0;
let hostAttaching = false;
let uploads = Promise.resolve();
/** What the editor offers as context (VS Code only); names, never contents. */
let editorContext: EditorSuggestions | undefined;
/** @-mention popup: host results answer the query with the matching sequence number. */
let mentionIndex = 0;
let mentionDismissed = false;
let mentionSeq = 0;
let mentionQuery = '';
let mentionTimer: ReturnType<typeof setTimeout> | undefined;
let mentionHost: { query: string; items: MentionItem[] } = { query: '', items: [] };
let mentionMatches: MentionItem[] = [];
const speech = new SpeechOutput(post);
const orb = new Orb($<HTMLCanvasElement>('orb'));
speech.onPart = (text, envelope) => {
  orb.speak(envelope); $('vmLine').textContent = text; $('vmLine').classList.remove('you');
  if (reading && !reading.playing) { reading.playing = true; paintListen(reading.id); }
};
// Any click or key press in the view lets it play audio later (VS Code views block audio that no gesture started).
for (const kind of ['pointerdown', 'keydown'] as const) document.addEventListener(kind, () => speech.unlock(), { capture: true });
const greeting = () => { const hour = new Date().getHours(); return hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'; };

function endLive() {
  live = false; speaking = false; talking = false; turnOpen = false; wantMic = false; sayQueue.length = 0; voiceGeneration++;
  speech.stop(); post({ type: 'cancelVoice' }); renderView();
}

// ---- Voice chat: what Jarvis says out loud ------------------------------------------------
// A turn sounds like a colleague on a call: a quick "on it", the agent's own "let me check X" lines as they arrive,
// a short update when it has been quiet for a while, then the opening of its answer. Details stay on screen.

const spoken = new Set<string>();
const sayQueue: string[] = [];
let talking = false;
let turnOpen = false;
/** The turn is over; open the microphone as soon as Jarvis has finished speaking and the agent is idle. */
let wantMic = false;
let lastSaid = 0;
const QUIET_MS = 12_000;
const arabic = () => (view?.voice.language ?? '').startsWith('ar');
const pick = (options: string[]) => options[Math.floor(Math.random() * options.length)]!;
const acknowledgement = () => pick(arabic() ? ['تمام، ثانية واحدة.', 'ماشي، هبص عليها.', 'حاضر، لحظة.'] : ['Okay, one moment.', 'Sure, let me look.', 'On it.']);
function progress(tool: Extract<Entry, { kind: 'tool' }>): string {
  const file = (tool.detail ?? '').split(/[\\/]/).at(-1)?.split(':')[0] ?? '';
  const ar = arabic();
  if (/^Read/.test(tool.title) && file) return ar ? `ببص على ${file}.` : `Looking at ${file}.`;
  if (/^(Edit|Write)/.test(tool.title) && file) return ar ? `بعدّل في ${file}.` : `Editing ${file}.`;
  if (/^Run/.test(tool.title)) return /\btest/.test(tool.detail ?? '') ? (ar ? 'بشغّل الـ tests.' : 'Running the tests.') : (ar ? 'بشغّل أمر سريع.' : 'Running a quick command.');
  if (/^(Search|Find|List)/.test(tool.title)) return ar ? 'بدوّر في الكود.' : 'Searching the code.';
  if (/^(Web|Fetch)/.test(tool.title)) return ar ? 'بدوّر على النت.' : 'Checking online.';
  return ar ? 'لسه شغال عليها.' : 'Still working on it.';
}
function say(text: string) {
  if (!live || muted || !text.trim()) return;
  sayQueue.push(text); void pump();
}
async function pump() {
  if (talking || !sayQueue.length || !live || !view) return;
  const text = sayQueue.shift()!;
  talking = true; speaking = true; lastSaid = Date.now(); renderView();
  const generation = voiceGeneration;
  try { await speech.speak(text, view.voice.language || 'en'); } catch (error) {
    if (generation === voiceGeneration) { endLive(); showToast(error instanceof Error ? error.message : 'Spoken replies are unavailable.'); }
    return;
  }
  if (generation !== voiceGeneration) return;
  talking = false; speaking = false; lastSaid = Date.now(); renderView();
  if (sayQueue.length) void pump(); else listenAgain();
}
/** After the answer has been spoken, the microphone opens again for your reply. */
function listenAgain() {
  if (!wantMic || !live || turnOpen || talking || sayQueue.length || !view || view.chat.busy || view.voice.phase !== 'idle' || document.hidden) return;
  wantMic = false;
  post({ type: 'mic' });
}
/** Speaks assistant messages of the current turn that are finished and not yet spoken. */
function speakFinished(includeLast: boolean) {
  let start = entries.length - 1;
  while (start >= 0 && entries[start]?.kind !== 'user') start--;
  const replies = entries.slice(start + 1).filter((entry): entry is Extract<Entry, { kind: 'assistant' }> => entry.kind === 'assistant' && !entry.workerId && !spoken.has(entry.id));
  for (const [index, reply] of replies.entries()) {
    if (!includeLast && index === replies.length - 1 && entries.at(-1)?.id === reply.id) break;
    spoken.add(reply.id);
    say(spokenPart(reply.text));
  }
}
function voiceEntry(entry: Entry) {
  if (!live || entry.workerId || entry.kind === 'worker') return;
  if (entry.kind === 'tool' && entry.status === 'running') {
    speakFinished(false);
    if (!talking && !sayQueue.length && Date.now() - lastSaid > QUIET_MS) say(progress(entry));
  } else if (entry.kind === 'done' || (entry.kind === 'notice' && entry.tone === 'info')) {
    turnOpen = false; wantMic = true;
    speakFinished(true);
    listenAgain();
  }
}
// ---- Read aloud: a Listen button under each answer --------------------------------------------
// The whole answer is read as clean prose by the same voice as voice chat. One answer plays at a time.

let reading: { id: string; playing: boolean } | undefined;
let readGeneration = 0;
/** Idle shows a quiet speaker; preparing and playing show words, so the state is clear without colour. */
function paintListen(id: string, button = nodes.get(id)?.querySelector<HTMLButtonElement>('.listen') ?? undefined) {
  if (!button) return;
  const state = reading?.id !== id ? 'idle' : reading.playing ? 'playing' : 'preparing';
  button.dataset.state = state;
  button.querySelector('.listenLabel')!.textContent = state === 'idle' ? 'Listen' : state === 'preparing' ? 'Preparing voice…' : 'Stop';
  button.title = state === 'idle' ? 'Read this reply aloud' : 'Stop reading aloud (Esc)';
  button.closest('.msg')?.classList.toggle('reading', state !== 'idle');
}
function stopReading() {
  if (!reading) return;
  const { id } = reading;
  readGeneration++; reading = undefined; speech.stop(); paintListen(id);
}
async function readAloud(id: string) {
  if (reading?.id === id) { stopReading(); return; }
  const entry = entries.find(item => item.id === id);
  if (entry?.kind !== 'assistant' || !view || live) return;
  stopReading();
  const language = answerLanguage(entry.text, view.voice.language);
  const text = readAloudText(entry.text, language);
  if (!text) { showToast('There is no text to read aloud in this reply.'); return; }
  const generation = ++readGeneration;
  reading = { id, playing: false }; paintListen(id);
  try { await speech.speak(text, language, true); } catch (error) {
    if (generation === readGeneration) showToast(error instanceof Error ? error.message : 'Could not read this reply aloud.');
  } finally {
    if (generation === readGeneration) { reading = undefined; paintListen(id); }
  }
}

const label = () => AGENT_NAMES[view?.chat.agent ?? 'claude'];
const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight <= 2;
let followPaused = false;
let lastScrollTop = log.scrollTop;
type ReadingAnchor = { key: string; part?: number; offset: number; entryOffset: number; top: number };
let readingAnchor: ReadingAnchor | undefined;
let messageNavigation: { id: string; target: number } | undefined;
let navigationFrame = 0;
const pinned = $<HTMLButtonElement>('pinnedMessage');
const previousMessage = $<HTMLButtonElement>('previousMessage');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** Follow a visible paragraph across streamed replacements and width/layout changes. */
function captureReadingAnchor(): ReadingAnchor | undefined {
  if (!log.clientHeight) return;
  const bounds = log.getBoundingClientRect();
  const top = bounds.top;
  const node = [...list.querySelectorAll<HTMLElement>('[data-scroll-key]')].find(node => {
    const rect = node.getBoundingClientRect(); return rect.height > 0 && rect.bottom > top && rect.top < bounds.bottom;
  });
  if (!node) return;
  const parts = [...(node.querySelector('.markdown')?.children ?? [])] as HTMLElement[];
  const part = parts.findIndex(part => { const rect = part.getBoundingClientRect(); return rect.height > 0 && rect.bottom > top; });
  const target = part >= 0 ? parts[part]! : node;
  return { key: node.dataset.scrollKey!, ...(part >= 0 ? { part } : {}), offset: target.getBoundingClientRect().top - bounds.top,
    entryOffset: node.getBoundingClientRect().top - bounds.top, top: log.scrollTop };
}
function restoreReadingAnchor(anchor: ReadingAnchor | undefined) {
  if (!anchor) return;
  const node = list.querySelector<HTMLElement>(`[data-scroll-key="${CSS.escape(anchor.key)}"]`);
  const part = anchor.part !== undefined ? node?.querySelector('.markdown')?.children[anchor.part] : undefined;
  const target = part?.getClientRects().length ? part : node;
  const offset = target === part ? anchor.offset : anchor.entryOffset;
  const top = target?.getClientRects().length ? log.scrollTop + target.getBoundingClientRect().top - log.getBoundingClientRect().top - offset : anchor.top;
  // Even a no-op assignment can cancel native wheel/keyboard smooth scrolling during a stream.
  if (Math.abs(log.scrollTop - top) > .5) log.scrollTop = top;
}
function cancelMessageNavigation() {
  if (!messageNavigation) return;
  messageNavigation = undefined; cancelAnimationFrame(navigationFrame);
  // Stop an in-progress smooth scroll before a wheel, touch or keyboard action takes over.
  log.scrollTo({ top: log.scrollTop, behavior: 'auto' });
}
function finishMessageNavigation() {
  messageNavigation = undefined; cancelAnimationFrame(navigationFrame);
  lastScrollTop = log.scrollTop; followPaused = !nearBottom(); updateLatest();
}
function scrollToSentMessage() {
  const entry = [...entries].reverse().find(entry => entry.kind === 'user');
  if (entry) scrollToMessage(entry);
}
/**
 * The user message just above the reading position, or above the target of a jump still in progress, so repeated
 * clicks keep walking back one message at a time.
 */
function previousSent(): Entry | undefined {
  if (!log.clientHeight) return undefined;
  const reference = messageNavigation?.target ?? log.scrollTop;
  const top = log.getBoundingClientRect().top;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    const node = entry.kind === 'user' ? nodes.get(entry.id) : undefined;
    // Hidden by the current view (a worker view, final-only): not a place to jump to.
    if (!node?.isConnected || !node.getClientRects().length) continue;
    // Where a jump to it would land: the log cannot scroll above its top, so the first request may sit lower.
    const landing = Math.max(0, Math.min(log.scrollHeight - log.clientHeight, log.scrollTop + node.getBoundingClientRect().top - top - 16));
    if (landing < reference - 2) return entry;
  }
  return undefined;
}
function scrollToPreviousMessage() {
  const entry = previousSent();
  if (entry) scrollToMessage(entry);
}
/** Smoothly brings a message to the top of the log, following it while streamed content changes the layout. */
function scrollToMessage(entry: Entry) {
  const node = nodes.get(entry.id);
  if (!node?.isConnected) return;
  cancelMessageNavigation(); followPaused = true;
  const target = Math.max(0, Math.min(log.scrollHeight - log.clientHeight, log.scrollTop + node.getBoundingClientRect().top - log.getBoundingClientRect().top - 16));
  messageNavigation = { id: entry.id, target };
  node.focus({ preventScroll: true });
  log.scrollTo({ top: target, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
  const finish = () => {
    const navigation = messageNavigation;
    if (!navigation) return;
    const targetNode = nodes.get(navigation.id);
    if (targetNode && log.clientHeight) {
      const target = Math.max(0, Math.min(log.scrollHeight - log.clientHeight, log.scrollTop + targetNode.getBoundingClientRect().top - log.getBoundingClientRect().top - 16));
      if (Math.abs(target - navigation.target) > 2) { navigation.target = target; log.scrollTo({ top: target, behavior: reducedMotion.matches ? 'auto' : 'smooth' }); }
    }
    if (!targetNode || Math.abs(log.scrollTop - navigation.target) <= 2) {
      finishMessageNavigation(); return;
    }
    navigationFrame = requestAnimationFrame(finish);
  };
  navigationFrame = requestAnimationFrame(finish);
}
function jumpToLatest() {
  cancelMessageNavigation();
  followPaused = false;
  log.scrollTo({ top: log.scrollHeight, behavior: 'instant' });
  // Revealing the reserved last-sent row reduces the viewport. Settle at the new
  // bottom in the same action, including when Follow latest is turned off.
  updateLatest();
  log.scrollTop = log.scrollHeight;
  lastScrollTop = log.scrollTop;
  updateLatest();
  log.focus({ preventScroll: true });
}
function keepBottom(update: () => void) {
  if (!log.clientHeight) { update(); return; }
  const stick = display.follow && !followPaused && !messageNavigation;
  const anchor = !stick && !messageNavigation ? captureReadingAnchor() : undefined;
  update();
  if (stick) log.scrollTop = log.scrollHeight;
  else if (!messageNavigation) restoreReadingAnchor(anchor);
  lastScrollTop = log.scrollTop;
  updateLatest();
}
function updateLatest() {
  if (!log.clientHeight) return;
  $('latest').hidden = !entries.length || nearBottom();
  // Paired with Jump to latest: shown once the reader has scrolled up and there is an earlier request to go back to.
  previousMessage.hidden = !entries.length || nearBottom() || !previousSent();
  const entry = [...entries].reverse().find((entry): entry is Extract<Entry, { kind: 'user' }> => entry.kind === 'user');
  const original = entry && nodes.get(entry.id)?.querySelector<HTMLElement>('.msg.user');
  const show = !!original?.isConnected && original.getBoundingClientRect().bottom <= log.getBoundingClientRect().top + 1;
  if (entry) {
    const text = [entry.text, ...entry.attachments].filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim() || 'Message with attachments';
    const preview = text.length > 400 ? `${text.slice(0, 400)}…` : text;
    if ($('pinnedPreview').textContent !== preview) $('pinnedPreview').textContent = preview;
    pinned.dataset.messageId = entry.id;
    pinned.title = `Jump to your last sent message: ${preview}`;
    pinned.setAttribute('aria-label', `Jump to your last sent message: ${preview.slice(0, 160)}`);
  } else delete pinned.dataset.messageId;
  pinned.hidden = !show;
  // The last-sent bar sits outside the scrolling messages, so it never covers their text.
  const scrollPadding = '';
  if (log.style.scrollPaddingBlockStart !== scrollPadding) log.style.scrollPaddingBlockStart = scrollPadding;
  if (!messageNavigation) readingAnchor = followPaused || !display.follow ? captureReadingAnchor() : undefined;
}
function showToast(text: string, attachment = false) {
  toast.textContent = attachment && attachmentToast && !toast.hidden ? `${toast.textContent}\n${text}` : text;
  attachmentToast = attachment; visible(toast, true);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { visible(toast, false); }, 6000);
}
function closeMenus(except?: HTMLElement) {
  for (const menu of Object.values(menus)) if (menu !== except) { visible(menu, false); menu.previousElementSibling?.setAttribute('aria-expanded', 'false'); }
}
/** Opened from the keyboard, a menu moves focus to its first item; arrow keys move between items. */
function toggleMenu(menu: HTMLElement, keyboard = false) {
  closeMenus(menu); visible(menu, menu.hidden); menu.previousElementSibling?.setAttribute('aria-expanded', String(!menu.hidden));
  if (keyboard && !menu.hidden) menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
}
for (const menu of Object.values(menus)) menu.addEventListener('keydown', event => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].filter(item => item.getClientRects().length > 0);
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  event.preventDefault();
  items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
});

// ---- Entries -----------------------------------------------------------------------------

/** Unified-diff style text with added and removed lines coloured. */
function renderDiff(text: string): string {
  return text.split('\n').map(line => {
    const escaped = escapeHtml(line);
    if (/^\+(?!\+\+)/.test(line)) return `<span class="add">${escaped}</span>`;
    if (/^-(?!--)/.test(line)) return `<span class="del">${escaped}</span>`;
    if (line.startsWith('@@')) return `<span class="hunk">${escaped}</span>`;
    return escaped;
  }).join('\n');
}
const isEdit = (title: string) => /^(Edit|Write)/.test(title);

const toolKinds: [RegExp, keyof typeof icons, string][] = [
  [/^Read/, 'file', 'blue'], [/^(Edit|Write)/, 'pencil', 'amber'], [/^Run/, 'terminal', 'violet'],
  [/^(Search|Find|List)/, 'search', 'cyan'], [/^(Web|Fetch)/, 'globe', 'teal'], [/^Delegate/, 'bot', 'pink'],
  [/^(Update to-do|Plan)/, 'list', 'green'],
];
const toolKind = (title: string) => toolKinds.find(([pattern]) => pattern.test(title)) ?? [/./, 'bolt', 'gray'] as const;

function statusWord(entry: Extract<Entry, { kind: 'ask' }>): string {
  if (entry.state === 'expired') return 'No longer needed';
  const answer = entry.answer;
  if (!answer) return '';
  if (answer.kind === 'permission') return answer.decision === 'deny' ? 'Denied' : answer.decision === 'always' ? 'Allowed for this conversation' : 'Allowed';
  if (answer.kind === 'plan') return answer.approve ? 'Plan approved' : 'Kept planning';
  if (answer.kind === 'refine') return answer.send === 'refined' ? 'Sent the enhanced prompt' : answer.send === 'original' ? 'Sent your original words' : 'Not sent';
  return `Answered: ${answer.answers.filter(Boolean).join(' · ') || 'skipped'}`;
}
function answer(id: string, value: Answer) { post({ type: 'answer', id, answer: value }); }

function renderAsk(entry: Extract<Entry, { kind: 'ask' }>): HTMLElement {
  const ask: Ask = entry.ask;
  const tone = ask.kind === 'permission' ? 'amber' : ask.kind === 'plan' ? 'blue' : ask.kind === 'refine' ? 'violet' : 'pink';
  const card = element('div', `ask ${entry.state} tone-${tone}`);
  const head = (glyph: keyof typeof icons, text: string, extra = '') => card.append(element('div', 'askHead', `<span class="askIcon">${icon(glyph)}</span><span class="askLabel">${text}</span>${extra}`));
  const actions = element('div', 'askActions');
  const button = (text: string, kind: 'primary' | 'secondary' | 'danger' | 'ghost', act: () => void, glyph?: keyof typeof icons) => {
    const node = element('button', kind, `${glyph ? icon(glyph) : ''}<span>${escapeHtml(text)}</span>`);
    node.addEventListener('click', act); actions.append(node); return node;
  };
  if (ask.kind === 'permission') {
    head('shield', `${label()} wants to`);
    card.append(element('div', 'askTitle', escapeHtml(ask.title)));
    if (ask.detail) card.append(element('pre', 'askDetail', isEdit(ask.title) ? renderDiff(ask.detail) : escapeHtml(ask.detail)));
    button('Allow', 'primary', () => answer(entry.id, { kind: 'permission', decision: 'allow' }), 'check');
    if (ask.canAlways) button('Always allow', 'secondary', () => answer(entry.id, { kind: 'permission', decision: 'always' }));
    button('Deny', 'danger', () => answer(entry.id, { kind: 'permission', decision: 'deny' }), 'x');
  } else if (ask.kind === 'plan') {
    head('map', 'Plan ready. Start working on it?');
    card.append(element('div', 'markdown plan', renderMarkdown(ask.plan || '_No plan text._')));
    button('Start working', 'primary', () => answer(entry.id, { kind: 'plan', approve: true }), 'check');
    button('Keep planning', 'secondary', () => answer(entry.id, { kind: 'plan', approve: false }));
  } else if (ask.kind === 'refine') {
    head('sparkle', 'Enhanced prompt', `<span class="askBy">${escapeHtml(ask.by)}</span>`);
    const editor = document.createElement('textarea');
    editor.className = 'refineEditor'; editor.value = ask.refined; editor.dir = 'auto'; editor.disabled = entry.state !== 'pending';
    editor.rows = Math.min(14, Math.max(4, ask.refined.split('\n').length + 1));
    card.append(editor, element('div', 'original', `<span>You said</span>${escapeHtml(ask.original)}`));
    (card.querySelector('.original') as HTMLElement).dir = 'auto';
    button('Send enhanced', 'primary', () => answer(entry.id, { kind: 'refine', send: 'refined', ...(editor.value.trim() !== ask.refined.trim() ? { text: editor.value } : {}) }), 'sparkle');
    button('Send my words', 'secondary', () => answer(entry.id, { kind: 'refine', send: 'original' }));
    button('Cancel', 'ghost', () => answer(entry.id, { kind: 'refine', send: 'cancel' }));
  } else {
    head('help', `${label()} has ${ask.questions.length > 1 ? 'questions' : 'a question'}`);
    const chosen = ask.questions.map(() => new Set<string>());
    const others: HTMLInputElement[] = [];
    ask.questions.forEach((question, index) => {
      const block = element('div', 'question');
      block.append(element('div', 'questionText', `${question.header ? `<span class="tag">${escapeHtml(question.header)}</span>` : ''}${escapeHtml(question.question)}`));
      const options = element('div', 'options');
      for (const option of question.options) {
        const node = element('button', 'option', `<strong>${escapeHtml(option.label)}</strong>${option.description ? `<span>${escapeHtml(option.description)}</span>` : ''}`);
        node.addEventListener('click', () => {
          const set = chosen[index]!;
          if (!question.multiSelect) { set.clear(); options.querySelectorAll('.option').forEach(item => item.classList.remove('chosen')); }
          if (set.has(option.label)) { set.delete(option.label); node.classList.remove('chosen'); } else { set.add(option.label); node.classList.add('chosen'); }
        });
        options.append(node);
      }
      const other = document.createElement('input');
      other.placeholder = question.options.length ? 'Or type your own answer' : 'Type your answer';
      others.push(other);
      block.append(options, other);
      card.append(block);
    });
    button('Answer', 'primary', () => answer(entry.id, { kind: 'questions', answers: ask.questions.map((_, index) => [...chosen[index]!, others[index]!.value.trim()].filter(Boolean).join(', ')) }), 'check');
  }
  if (entry.state === 'pending') card.append(actions);
  else card.append(element('div', 'askResult', `${icon(entry.state === 'expired' || entry.answer?.kind === 'refine' && entry.answer.send === 'cancel' || entry.answer?.kind === 'permission' && entry.answer.decision === 'deny' ? 'x' : 'check')}<span>${escapeHtml(statusWord(entry))}</span>`));
  return card;
}
function toggle(id: string, head: HTMLElement, body: HTMLElement) {
  body.hidden = !expanded.has(id);
  head.setAttribute('aria-expanded', String(!body.hidden));
  head.addEventListener('click', () => keepBottom(() => {
    body.hidden = !body.hidden;
    if (!body.hidden) enter(body);
    if (body.hidden) expanded.delete(id); else expanded.add(id);
    head.setAttribute('aria-expanded', String(!body.hidden));
  }));
}
/** Sent prompts open for editing, with their unsaved text, by entry ID. */
const sentEdits = new Map<string, string>();
function sentEditor(entry: Extract<Entry, { kind: 'user' }>): HTMLElement {
  const box = element('div', 'queueEditor sentEditor');
  const area = document.createElement('textarea');
  area.value = sentEdits.get(entry.id) ?? entry.text;
  area.rows = Math.min(10, Math.max(2, area.value.split('\n').length));
  area.setAttribute('aria-label', 'Edit your sent prompt');
  const close = () => { sentEdits.delete(entry.id); upsert(entry); };
  const save = () => {
    const text = area.value.trim();
    if (!text) { showToast('Write the new prompt, or cancel the edit.'); return; }
    if (view?.chat.busy || view?.chat.queue?.length) { showToast('Stop the current request and clear the queue before editing a sent prompt.'); return; }
    sentEdits.delete(entry.id);
    post({ type: 'editSent', id: entry.id, text });
  };
  area.addEventListener('input', () => { sentEdits.set(entry.id, area.value); area.rows = Math.min(10, Math.max(2, area.value.split('\n').length)); });
  area.addEventListener('keydown', event => {
    // Keep Esc from reaching the global handler, which stops the running request.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); save(); }
  });
  const hint = element('div', 'sentEditHint', escapeHtml(`Sends this instead and continues from here. Later messages leave this chat; the earlier version stays in History. Files already changed stay as they are.${entry.attachments.length ? ' Attachments are not sent again.' : ''}`));
  const actions = element('div', 'queueEditorActions');
  const cancel = element('button', 'secondary', 'Cancel'); cancel.title = 'Keep the prompt as it was (Esc)';
  cancel.addEventListener('click', close);
  const send = element('button', 'primary', 'Send'); send.title = 'Send the edited prompt (Ctrl+Enter)';
  send.addEventListener('click', save);
  actions.append(element('span', 'grow'), cancel, send);
  box.append(area, hint, actions);
  return box;
}
function renderEntry(entry: Entry): HTMLElement {
  switch (entry.kind) {
    case 'worker': {
      const node = element('section', 'workerDetail');
      node.append(element('strong', '', escapeHtml(entry.label)), element('span', 'workerStatus', escapeHtml(workerStatus(entry.status))));
      if (entry.prompt) node.append(element('p', 'workerPrompt', escapeHtml(entry.prompt)));
      if (entry.result) node.append(element('div', 'markdown', renderMarkdown(entry.result)));
      else node.append(element('p', 'workerHint', 'This view shows the activity reported by the provider. Some versions report only a task status and result.'));
      return node;
    }
    case 'user': {
      const wrap = element('div', `turn${entry.history ? ' history' : ''}`);
      wrap.tabIndex = -1; wrap.setAttribute('role', 'group'); wrap.setAttribute('aria-label', 'Your sent message');
      const node = element('div', 'msg user');
      node.dir = 'auto';
      // A request sent from the phone says so, so remote actions are visible at the desktop.
      node.append(element('div', 'messageRole', entry.via ? `You · from ${escapeHtml(entry.via === 'telegram' ? 'Telegram' : entry.via)}` : 'You'));
      if (sentEdits.has(entry.id)) { wrap.append(sentEditor(entry)); return wrap; }
      if (entry.text) node.append(element('div', 'text', escapeHtml(entry.text)));
      if (entry.attachments.length) node.append(element('div', 'chips', entry.attachments.map(item => `<span class="chip">${escapeHtml(item)}</span>`).join('')));
      if (!entry.workerId) {
        const edit = element('button', 'msgAction editSent', icon('pencil'));
        edit.title = 'Edit this prompt and continue from here'; edit.setAttribute('aria-label', 'Edit this prompt and continue from here');
        edit.addEventListener('click', () => {
          if (view?.chat.busy || view?.chat.queue?.length) { showToast('Stop the current request and clear the queue before editing a sent prompt.'); return; }
          sentEdits.set(entry.id, entry.text); upsert(entry);
          requestAnimationFrame(() => nodes.get(entry.id)?.querySelector('textarea')?.focus());
        });
        const actions = element('div', 'msgActions'); actions.append(edit); node.append(actions);
      }
      wrap.append(node);
      if (entry.refined) {
        const head = element('button', 'enhanced', `${icon('sparkle')}<span>Enhanced${entry.refinedBy ? ` by ${escapeHtml(entry.refinedBy)}` : ''}</span>${icon('chevron')}`);
        head.title = 'Show the optimized prompt that was sent';
        const body = element('div', 'enhancedText', escapeHtml(entry.refined));
        body.dir = 'auto';
        toggle(`${entry.id}:refined`, head, body);
        wrap.append(head, body);
      }
      return wrap;
    }
    case 'thinking': {
      const node = element('section', 'thinking');
      const open = thinkingChoice.get(entry.id) ?? display.thinking;
      const head = element('button', 'thinkingHead', `${icon('sparkle')}<span>Thinking${entry.text ? '' : '…'}</span>${icon('chevron')}`);
      const body = element('div', 'thinkingText markdown', entry.text ? renderMarkdown(entry.text) : 'Waiting for reasoning…');
      body.dir = 'auto'; body.hidden = !open;
      head.setAttribute('aria-expanded', String(open));
      head.addEventListener('click', () => keepBottom(() => { body.hidden = !body.hidden; if (!body.hidden) enter(body); thinkingChoice.set(entry.id, !body.hidden); head.setAttribute('aria-expanded', String(!body.hidden)); }));
      node.append(head, body); return node;
    }
    case 'assistant': {
      const node = element('div', `msg assistant${entry.history ? ' history' : ''}`);
      node.dir = 'auto';
      const reply = renderReply(entry.text);
      const body = element('div', 'markdown', reply.html);
      node.append(element('div', 'messageRole', 'Assistant'), body);
      if (reply.handoffs.length) wireHandoffs(body, reply.handoffs, text => post({ type: 'copy', text }), () => postCatchup({ type: 'catchup', action: 'open' }));
      enhanceCodeBlocks(node, text => post({ type: 'copy', text }));
      enhanceTables(node, entry.id, tableWidths, persist);
      const listen = element('button', 'msgAction listen', `<span class="listenIcon" aria-hidden="true">${icon('speaker')}<span class="bars"><i></i><i></i><i></i></span></span><span class="listenLabel">Listen</span>`) as HTMLButtonElement;
      listen.dataset.entry = entry.id;
      listen.addEventListener('click', () => { void readAloud(entry.id); });
      const copy = element('button', 'msgAction copy', icon('copy'));
      copy.title = 'Copy this reply'; copy.setAttribute('aria-label', 'Copy this reply');
      copy.addEventListener('click', () => post({ type: 'copy', text: entry.text }));
      const actions = element('div', 'msgActions'); actions.append(listen, copy);
      node.append(actions); paintListen(entry.id, listen);
      return node;
    }
    case 'tool': {
      const [, glyph, tone] = toolKind(entry.title);
      const node = element('div', `tool is-${entry.status} tone-${tone}`);
      node.dataset.id = entry.id;
      const state = entry.status === 'running' ? '<span class="spinner" aria-label="Running"></span>' : icon(entry.status === 'done' ? 'check' : 'x');
      const head = element('button', 'toolHead', `<span class="toolIcon">${icon(glyph)}</span><span class="toolTitle">${escapeHtml(entry.title)}</span><span class="toolDetail">${escapeHtml(entry.detail ?? '')}</span><span class="toolState">${state}</span>`);
      head.setAttribute('aria-expanded', String(expanded.has(entry.id)));
      node.append(head);
      if (entry.output) {
        const output = element('pre', 'toolOutput', isEdit(entry.title) ? renderDiff(entry.output) : escapeHtml(entry.output));
        head.classList.add('expandable');
        toggle(entry.id, head, output);
        node.append(output);
      }
      return node;
    }
    case 'ask': return renderAsk(entry);
    case 'notice': return element('div', `notice ${entry.tone}`, `${icon(entry.tone === 'error' ? 'alert' : 'info')}<span>${escapeHtml(entry.text)}</span>`);
    case 'done': return element('div', 'turnDone', `<span class="doneBadge">${icon('check')}${escapeHtml(entry.text)}</span>`);
    case 'divider': return element('div', 'divider', `<span>${escapeHtml(entry.text)}</span>`);
  }
}
function upsert(entry: Entry) {
  const index = entries.findIndex(item => item.id === entry.id);
  if (index >= 0) entries[index] = entry; else entries.push(entry);
  const node = renderEntry(entry);
  node.dataset.scrollKey = entry.id;
  const old = nodes.get(entry.id);
  if (old?.classList.contains('streaming')) node.classList.add('streaming');
  const focused = old === document.activeElement;
  if (old?.isConnected) old.replaceWith(node);
  if (focused) node.focus({ preventScroll: true });
  nodes.set(entry.id, node);
  const group = node.closest<HTMLElement>('.activity');
  if (group) refreshGroup(group);
  renderProjection();
  if (!old && node.isConnected) enter(node);
}
function renderProjection() {
  const shown = visibleEntries(entries, display.finalOnly, !!view?.chat.busy, selectedWorker);
  const key = JSON.stringify(shown.map(entry => entry.id));
  if (key === projectionKey) return;
  projectionKey = key;
  list.replaceChildren();
  for (const entry of shown) { const node = nodes.get(entry.id); if (node) place(entry, node); }
  list.querySelectorAll<HTMLElement>(':scope > .activity').forEach(refreshGroup);
}
type TreeStatus = Extract<Entry, { kind: 'worker' }>['status'] | 'idle';
const TREE_STATUS: Record<TreeStatus, { label: string; glyph: keyof typeof icons | undefined }> = {
  running: { label: 'Working', glyph: undefined }, done: { label: 'Done', glyph: 'check' }, error: { label: 'Failed', glyph: 'x' },
  stopped: { label: 'Stopped', glyph: 'stop' }, unknown: { label: 'No live updates', glyph: 'info' }, idle: { label: 'Idle', glyph: undefined },
};
const span = (className: string, text = '') => { const item = document.createElement('span'); item.className = className; item.textContent = text; return item; };
function renderAgentViews() {
  const tree = agentTree(entries);
  if (selectedWorker && !tree.some(({ entry }) => entry.id === `worker:${selectedWorker}`)) selectedWorker = undefined;
  $('agentMap').hidden = !tree.length;
  const busy = !!view?.chat.busy;
  const key = JSON.stringify([tree.map(({ entry, depth }) => [entry.id, entry.label, entry.status, depth]), selectedWorker, busy]);
  if (key === treeKey) return;
  treeKey = key;
  const active = tree.filter(({ entry }) => entry.status === 'running').length;
  const summary = $('agentMapSummary');
  summary.replaceChildren(span('agentMapChevron'), span('agentMapTitle', 'Agents'), span('agentMapChip', `${tree.length} subagent${tree.length === 1 ? '' : 's'}`));
  summary.firstElementChild!.innerHTML = icon('chevron');
  if (active) summary.append(span('agentMapChip working', `${active} working`));
  if (selectedWorker) summary.append(span('agentMapChip viewing', 'Viewing subagent'));
  const nav = $('agentViews');
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.worker : undefined;
  nav.replaceChildren();
  /** Whether a later row sits at `level` before the tree climbs above it: the branch line at that level continues. */
  const continues = (index: number, level: number) => {
    for (let next = index + 1; next < tree.length; next++) { const depth = tree[next]!.depth; if (depth < level) return false; if (depth === level) return true; }
    return false;
  };
  const add = (name: string, status: TreeStatus, id: string | undefined, guides: string[], parent: boolean) => {
    const button = document.createElement('button'); button.type = 'button';
    button.className = `agentView${id ? '' : ' root'}${parent ? ' parent' : ''}`;
    button.dataset.worker = id ?? ''; button.dataset.status = status;
    button.setAttribute('aria-pressed', String(selectedWorker === id));
    const { label, glyph } = TREE_STATUS[status];
    button.title = `${name}: ${label}`;
    const lines = span('agentGuides'); lines.setAttribute('aria-hidden', 'true');
    for (const guide of guides) lines.append(span(`agentGuide ${guide}`));
    const node = span('agentNode'); node.setAttribute('aria-hidden', 'true');
    node.innerHTML = id ? glyph ? icon(glyph) : '' : icon('bot');
    button.append(lines, node, span('agentName', name), span('agentState', label));
    button.addEventListener('click', () => keepBottom(() => { selectedWorker = id; renderView(); }));
    nav.append(button);
    if (focused === button.dataset.worker) button.focus({ preventScroll: true });
  };
  add('Main agent', busy ? 'running' : 'idle', undefined, [], tree.length > 0);
  tree.forEach(({ entry, depth }, index) => {
    // Deep nesting keeps its last levels; the cap only bounds indentation.
    const levels = Array.from({ length: depth }, (_, at) => at + 1).slice(-8);
    const guides = levels.map(level => level === depth ? continues(index, level) ? 'tee' : 'elbow' : continues(index, level) ? 'pipe' : 'blank');
    add(entry.label, entry.status, entry.id.slice('worker:'.length), guides, (tree[index + 1]?.depth ?? 0) > depth);
  });
}
function resetEntries(next: Entry[]) {
  cancelMessageNavigation();
  const anchor = captureReadingAnchor();
  const focusedKey = (document.activeElement as HTMLElement | null)?.dataset.scrollKey;
  const oldHeight = log.scrollHeight; const oldTop = log.scrollTop;
  const previousFirst = entries[0]; const matchingFirst = next.find(entry => entry.id === previousFirst?.id);
  // Different saved chats can reuse e1/e2 IDs; do not carry their reading state into another request.
  const sameConversation = !!matchingFirst && matchingFirst.kind === previousFirst?.kind
    && (previousFirst.kind !== 'user' || matchingFirst.kind === 'user' && matchingFirst.text === previousFirst.text);
  const prepended = sameConversation && next.length > entries.length && next.at(-1)?.id === entries.at(-1)?.id;
  pendingText.clear();
  if (!sameConversation && !prepended) stopReading();
  entries = [...next]; nodes.clear(); list.replaceChildren(); voiceAskKey = ''; projectionKey = '';
  if (!sameConversation && !prepended) { expanded.clear(); thinkingChoice.clear(); groupChoice.clear(); readingAnchor = undefined; selectedWorker = undefined; }
  for (const entry of entries) { const node = renderEntry(entry); node.dataset.scrollKey = entry.id; nodes.set(entry.id, node); place(entry, node); }
  renderView();
  if (!sameConversation && !prepended) followPaused = false;
  log.scrollTop = !entries.length ? 0 : prepended ? oldTop + log.scrollHeight - oldHeight : sameConversation && (followPaused || !display.follow) ? oldTop : log.scrollHeight;
  if (prepended || sameConversation && (followPaused || !display.follow)) restoreReadingAnchor(anchor);
  if (sameConversation && focusedKey) nodes.get(focusedKey)?.focus({ preventScroll: true });
  lastScrollTop = log.scrollTop; updateLatest();
}
// ---- Activity: consecutive tool calls fold into one card --------------------------------------

/** The user's open or closed choice per card, keyed by its first step. Untouched cards follow the work. */
const groupChoice = new Map<string, boolean>();
const SHOWN_WHILE_WORKING = 4;
function place(entry: Entry, node: HTMLElement) {
  if (entry.kind !== 'tool') { list.append(node); return; }
  let group = list.lastElementChild as HTMLElement | null;
  if (!group?.classList.contains('activity')) {
    const card = element('div', 'activity'); card.dataset.group = entry.id;
    card.dataset.scrollKey = `activity:${entry.id}`;
    const head = element('button', 'activityHead');
    head.addEventListener('click', () => keepBottom(() => { groupChoice.set(card.dataset.group!, !card.classList.contains('open')); refreshGroup(card); }));
    card.append(head, element('div', 'activityItems'));
    list.append(card); group = card;
  }
  group.querySelector('.activityItems')!.append(node);
}
/** Open while it is the latest thing happening; folded into a one-line summary once the agent moves on. */
function refreshGroup(group: HTMLElement) {
  const items = [...group.querySelectorAll<HTMLElement>(':scope > .activityItems > .tool')];
  const tools = items.flatMap(node => { const entry = entries.find(item => item.id === node.dataset.id); return entry?.kind === 'tool' ? [entry] : []; });
  const choice = groupChoice.get(group.dataset.group!);
  const open = choice ?? (group === list.lastElementChild && !!view?.chat.busy);
  group.classList.toggle('open', open);
  items.forEach((node, index) => { node.hidden = !open || (choice === undefined && index < items.length - SHOWN_WHILE_WORKING); });
  const running = [...tools].reverse().find(tool => tool.status === 'running');
  const failed = tools.filter(tool => tool.status === 'error').length;
  const head = group.querySelector<HTMLElement>('.activityHead')!;
  head.setAttribute('aria-expanded', String(open));
  head.innerHTML = `<span class="activityIcon">${running ? '<span class="spinner"></span>' : icon('check')}</span>`
    + `<span class="activityText">${escapeHtml(running ? `${doing(running.title)} ${running.detail ?? ''}` : summarize(tools.map(tool => tool.title)))}</span>`
    + `${failed ? `<span class="activityFailed">${failed} failed</span>` : ''}<span class="activityCount">${tools.length} step${tools.length === 1 ? '' : 's'}</span>${icon('chevron')}`;
  group.classList.toggle('running', !!running);
}
const pendingText = new Set<string>();
let frame = 0;
function appendText(id: string, delta: string) {
  const entry = entries.find(item => item.id === id);
  if (entry?.kind !== 'assistant' && entry?.kind !== 'thinking') return;
  entry.text += delta; pendingText.add(id);
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    keepBottom(() => { for (const key of pendingText) { const item = entries.find(value => value.id === key); if (item) upsert(item); } });
    pendingText.clear();
  });
}

// ---- View state --------------------------------------------------------------------------

const modes: Record<Mode, { label: string; tone: string; empty: string }> = {
  plan: { label: 'Plan only', tone: 'blue', empty: 'It reads your code and proposes a plan without changing anything.' },
  ask: { label: 'Ask first', tone: 'green', empty: 'It works in this folder and asks before changing anything.' },
  auto: { label: 'Auto-edit', tone: 'amber', empty: 'It edits files in this folder without asking, and still asks before most commands.' },
  full: { label: 'Full access', tone: 'red', empty: 'Full access: it edits and runs anything without asking. Press Esc to stop it.' },
};
const refines: Record<RefineMode, string> = { auto: 'Enhance', review: 'Review', off: 'As written' };
const compact = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${(value / 1e3).toFixed(value >= 1e4 ? 0 : 1)}k` : String(value);
function meter(name: string, percent: number, value: string, title?: string): HTMLElement {
  const part = element('span', `meter${percent >= 80 ? ' high' : percent >= 50 ? ' warn' : ''}`);
  const bar = element('span', 'bar'); const fill = document.createElement('i');
  // Set through the CSSOM: the view's content security policy blocks inline style attributes.
  fill.style.width = `${Math.max(0, Math.min(100, percent))}%`; bar.append(fill);
  part.append(element('span', 'meterLabel', `${escapeHtml(name)}: `), bar, element('span', 'meterValue', escapeHtml(value)));
  if (title) part.title = title;
  return part;
}

/** A small ring for a percentage, drawn with a conic gradient (CSSOM custom property: inline styles are blocked). */
function ring(percent: number, size: 'small' | 'large' = 'small'): HTMLElement {
  const node = element('span', `ring ${size}${percent >= 80 ? ' high' : percent >= 50 ? ' warn' : ''}`);
  node.style.setProperty('--p', `${Math.max(0, Math.min(100, percent))}`);
  return node;
}
const resetTime = (seconds?: number) => {
  if (!seconds) return '';
  const at = new Date(seconds * 1000);
  return at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
};
/** Each agent tab carries its tightest plan window as a ring, so every agent's headroom shows whichever one is active. */
function renderAgentQuota() {
  if (!view) return;
  for (const button of document.querySelectorAll<HTMLButtonElement>('.agents [data-agent]')) {
    const id = button.dataset.agent as AgentId; const health = view.agents[id];
    const windows = [...(id === view.chat.agent ? view.chat.usage?.windows ?? [] : []), ...(health.usage?.windows ?? [])]
      .filter((window, index, all) => all.findIndex(other => other.label === window.label) === index);
    const slot = button.querySelector<HTMLElement>('.agentQuota')!;
    const tightest = windows.reduce<UsageWindow | undefined>((worst, window) => !worst || window.usedPercent > worst.usedPercent ? window : worst, undefined);
    slot.replaceChildren(...(tightest ? [ring(tightest.usedPercent)] : []));
    slot.hidden = !tightest;
    const active = view.accounts?.[id]?.items.find(item => item.active);
    const who = (view.accounts?.[id]?.items.length ?? 0) > 1 && active ? ` (${active.label})` : '';
    button.title = !health.ready ? `${AGENT_NAMES[id]}: ${health.problem ?? 'not ready'}`
      : `${AGENT_NAMES[id]}${who}${health.connection ? ` · ${health.connection}` : ''}${windows.length ? '\n' + windows.map(window => `${window.label}: ${Math.round(window.usedPercent)}% used${window.resetsAt ? `, resets ${resetTime(window.resetsAt)}` : ''}`).join('\n') : ''}`;
    button.classList.toggle('quotaHigh', !!tightest && tightest.usedPercent >= 80);
  }
}

// ---- Usage across agents and accounts ----------------------------------------------------
let usageBoard: UsageBoard | undefined;
let usageBoardBody: HTMLElement | undefined;
interface SwitchCandidate { agent: AgentId; account?: string; label: string; worst?: number }
/** Tightest reported quota window percentage for an agent's active login (using view or cached usage board). */
function activeWorstPercent(id: AgentId): number | undefined {
  if (!view) return undefined;
  const activeAccount = view.accounts?.[id]?.items.find(item => item.active);
  const fromBoard = usageBoard?.agents.find(item => item.agent === id)?.accounts.find(item => item.id === activeAccount?.id || item.active);
  const windows = [...(id === view.chat.agent ? view.chat.usage?.windows ?? [] : []), ...(view.agents[id].usage?.windows ?? []), ...(fromBoard?.windows ?? [])];
  return windows.length ? Math.max(...windows.map(window => window.usedPercent)) : undefined;
}
/** Ready alternative accounts (on the current agent) and other ready providers that are not known to be out of quota. */
function switchCandidates(): SwitchCandidate[] {
  if (!view) return [];
  const current = view.chat.agent;
  const list: SwitchCandidate[] = [];
  const own = view.accounts?.[current];
  const boardOwn = usageBoard?.agents.find(item => item.agent === current);
  if (own?.multiple) {
    for (const account of own.items) {
      if (account.active || !account.signedIn || account.outUntil) continue;
      const boardAccount = boardOwn?.accounts.find(item => item.id === account.id);
      const worst = boardAccount?.windows.length ? Math.max(...boardAccount.windows.map(window => window.usedPercent)) : undefined;
      if (worst !== undefined && worst >= 100) continue;
      list.push({ agent: current, account: account.id, label: `${AGENT_NAMES[current]} · ${account.label}`, ...(worst !== undefined ? { worst } : {}) });
    }
  }
  for (const id of AGENT_IDS) {
    if (id === current || !view.agents[id].ready) continue;
    const accounts = view.accounts?.[id];
    const active = accounts?.items.find(item => item.active);
    const activeOut = !!active?.outUntil || (activeWorstPercent(id) ?? 0) >= 100;
    const alternate = activeOut && accounts?.multiple ? accounts.items.find(item => !item.active && item.signedIn && !item.outUntil) : undefined;
    if (activeOut && !alternate) continue;
    const chosen = alternate ?? active;
    const boardAgent = usageBoard?.agents.find(item => item.agent === id);
    const boardAccount = boardAgent?.accounts.find(item => item.id === chosen?.id);
    const worst = boardAccount?.windows.length ? Math.max(...boardAccount.windows.map(window => window.usedPercent)) : !alternate ? activeWorstPercent(id) : undefined;
    const multi = (accounts?.items.length ?? 0) > 1 && chosen;
    list.push({ agent: id, ...(alternate ? { account: alternate.id } : {}), label: multi ? `${AGENT_NAMES[id]} · ${chosen.label}` : AGENT_NAMES[id], ...(worst !== undefined ? { worst } : {}) });
  }
  return list.sort((a, b) => (a.worst ?? 50) - (b.worst ?? 50));
}
let queueSwitchKey = '';
let quotaBannerKey = '';
/** Quick-switch pill for moving a chat or queued work to another account or provider. */
function targetPill(candidate: SwitchCandidate, onClick: () => void, title: string): HTMLButtonElement {
  const pill = element('button', 'queueTarget') as HTMLButtonElement;
  pill.type = 'button'; pill.dataset.provider = candidate.agent;
  if (candidate.account) pill.dataset.account = candidate.account;
  pill.title = title;
  pill.append(element('span', 'agentDot'), span('queueTargetLabel', candidate.label));
  if (candidate.worst !== undefined) pill.append(ring(candidate.worst), span('queueTargetPct', `${Math.round(candidate.worst)}%`));
  pill.addEventListener('click', onClick);
  return pill;
}
function renderQueueSwitch(queued: NonNullable<ViewState['chat']['queue']>, interrupted: boolean) {
  const container = $('queueSwitch');
  if (!view || !queued.length) {
    if (queueSwitchKey !== '') { queueSwitchKey = ''; container.hidden = true; container.replaceChildren(); }
    return;
  }
  const candidates = switchCandidates();
  const limit = !!view.chat.queueLimit || !!view.chat.queueResumesAt;
  const busy = view.chat.busy;
  const key = JSON.stringify([view.chat.agent, busy, limit, interrupted, candidates]);
  if (key === queueSwitchKey) return;
  queueSwitchKey = key;
  container.hidden = !candidates.length && !limit;
  if (container.hidden) { container.replaceChildren(); return; }
  container.classList.toggle('isLimit', limit);
  const caption = span('queueSwitchLabel', limit ? 'Quota full · continue on:' : busy ? 'Stop & switch to:' : 'Run queue on:');
  const targets = element('div', 'queueTargets');
  for (const candidate of candidates) {
    const action = busy ? `Stop current request, switch to ${candidate.label}, and run queued work` : interrupted ? `Switch to ${candidate.label} and move queued work (review interrupted item first)` : `Switch to ${candidate.label} and run queued work now`;
    targets.append(targetPill(candidate, () => post({
      type: 'switchTarget', agent: candidate.agent, ...(candidate.account ? { account: candidate.account } : {}),
      resume: !interrupted, ...(busy ? { stopFirst: true } : {}),
    }), action));
  }
  const compare = element('button', 'queueUsageLink', `${icon('gauge')}<span>Compare usage</span>`) as HTMLButtonElement;
  compare.type = 'button'; compare.title = 'Compare quota across all agents and accounts';
  compare.addEventListener('click', showUsageBoard);
  targets.append(compare);
  container.replaceChildren(caption, targets);
}
function renderQuotaBanner() {
  const banner = $('quotaBanner');
  if (!view || view.chat.busy || view.chat.queue?.length || !view.workspace) {
    if (quotaBannerKey !== '') { quotaBannerKey = ''; banner.hidden = true; banner.replaceChildren(); }
    return;
  }
  const current = view.chat.agent;
  const active = view.accounts?.[current]?.items.find(item => item.active);
  const fullWindow = [...(view.chat.usage?.windows ?? []), ...(view.agents[current].usage?.windows ?? [])].find(window => window.usedPercent >= 100);
  const limited = !!active?.outUntil || !!fullWindow;
  const candidates = limited ? switchCandidates() : [];
  const reset = active?.outUntil ? accountTime(active.outUntil) : fullWindow?.resetsAt ? resetTime(fullWindow.resetsAt) : '';
  const key = JSON.stringify([current, limited, reset, candidates]);
  if (key === quotaBannerKey) return;
  quotaBannerKey = key;
  banner.hidden = !limited || !candidates.length;
  if (banner.hidden) { banner.replaceChildren(); return; }
  const text = span('quotaBannerText', `${AGENT_NAMES[current]} quota is full${reset ? ` until ${reset}` : ''} · switch to:`);
  const targets = element('div', 'queueTargets');
  for (const candidate of candidates) {
    targets.append(targetPill(candidate, () => post({ type: 'switchTarget', agent: candidate.agent, ...(candidate.account ? { account: candidate.account } : {}) }), `Switch this chat to ${candidate.label}`));
  }
  const compare = element('button', 'queueUsageLink', `${icon('gauge')}<span>Usage</span>`) as HTMLButtonElement;
  compare.type = 'button'; compare.addEventListener('click', showUsageBoard);
  targets.append(compare);
  banner.replaceChildren(text, targets);
}
/** The login with the most room left: lowest tightest window among those that reported windows. */
function headroom(board: UsageBoard): { key: string; agent: AgentId; account: string; label: string; worst: number } | undefined {
  const scored = board.agents.flatMap(agent => agent.accounts.filter(account => account.signedIn && !account.problem && account.windows.length && !account.outUntil && agent.ready)
    .map(account => ({ key: `${agent.agent}:${account.id}`, agent: agent.agent, account: account.id,
      label: agent.accounts.length > 1 || !account.main ? `${AGENT_NAMES[agent.agent]} (${account.label})` : AGENT_NAMES[agent.agent],
      worst: Math.max(...account.windows.map(window => window.usedPercent)) })));
  if (scored.length < 2) return undefined;
  return scored.sort((a, b) => a.worst - b.worst)[0];
}
function renderUsageBoard() {
  if (!usageBoardBody || !view) return;
  const board = usageBoard;
  const best = board ? headroom(board) : undefined;
  const chatBusy = view.chat.busy;
  const queued = view.chat.queue ?? [];
  const interrupted = queued.some(item => item.interrupted);
  const activeAccountId = view.accounts?.[view.chat.agent]?.items.find(item => item.active)?.id;
  const spotlight = best && `${view.chat.agent}:${activeAccountId ?? ''}` !== best.key ? (() => {
    const bar = element('div', 'usageSpotlight'); bar.dataset.provider = best.agent;
    const copy = element('div', 'usageSpotlightText');
    copy.append(span('usageSpotlightTitle', `Most headroom: ${best.label}`), span('usageSpotlightSub', `${Math.round(best.worst)}% peak window used · switches chat${queued.length ? ` & carries ${queued.length} queued` : ''}`));
    const go = element('button', 'primary usageSpotlightAction', queued.length ? (chatBusy ? 'Stop & continue here' : 'Continue queue here') : 'Switch chat here') as HTMLButtonElement;
    go.addEventListener('click', () => {
      closeSheet?.();
      post({ type: 'switchTarget', agent: best.agent, account: best.account, ...(queued.length && !interrupted ? { resume: true } : {}), ...(chatBusy ? { stopFirst: true } : {}) });
    });
    bar.append(ring(best.worst, 'small'), copy, go);
    return bar;
  })() : undefined;
  const cards = (board?.agents ?? []).map(entry => {
    const card = element('section', `usageCard${entry.agent === view!.chat.agent ? ' current' : ''}`); card.dataset.provider = entry.agent;
    const head = element('header', 'usageCardHead');
    const title = element('div', 'usageCardTitle'); title.append(element('span', 'agentDot'), span('', AGENT_NAMES[entry.agent]));
    head.append(title);
    if (entry.agent === view!.chat.agent) head.append(span('usageBadge here', 'This chat'));
    else {
      const actionLabel = chatBusy ? `Stop & switch to ${AGENT_NAMES[entry.agent]}` : queued.length ? `Continue on ${AGENT_NAMES[entry.agent]}` : `Switch chat to ${AGENT_NAMES[entry.agent]}`;
      const go = element('button', 'secondary usageSwitch', actionLabel) as HTMLButtonElement;
      go.disabled = !entry.ready; go.title = !entry.ready ? entry.problem ?? 'Not ready' : chatBusy ? `Stop the active run and move this chat to ${AGENT_NAMES[entry.agent]}` : queued.length ? `Move this chat and queued work to ${AGENT_NAMES[entry.agent]}` : `Continue this chat with ${AGENT_NAMES[entry.agent]}`;
      go.addEventListener('click', () => {
        closeSheet?.();
        post({ type: 'switchTarget', agent: entry.agent, ...(queued.length && !interrupted ? { resume: true } : {}), ...(chatBusy ? { stopFirst: true } : {}) });
      });
      head.append(go);
    }
    card.append(head);
    if (!entry.ready) card.append(element('p', 'usageProblem', escapeHtml(entry.problem ?? 'Not ready.')));
    for (const account of entry.accounts) {
      const liveAccount = view!.accounts?.[entry.agent]?.items.find(item => item.id === account.id);
      const isActive = liveAccount ? liveAccount.active : account.active;
      const isSignedIn = liveAccount ? liveAccount.signedIn : account.signedIn;
      const outUntil = liveAccount?.outUntil ?? account.outUntil;
      const isHere = entry.agent === view!.chat.agent && isActive;
      const row = element('div', `usageAccount${isActive ? ' active' : ''}`);
      const who = element('div', 'usageWho');
      const name = span('usageName', entry.accounts.length > 1 || !account.main ? account.label : account.connection ?? account.label);
      who.append(name);
      const detail = [entry.accounts.length > 1 || !account.main ? account.connection : '', outUntil ? `out of quota until ${accountTime(outUntil)}` : '',
        !isSignedIn && !isActive ? 'needs a sign-in' : '', account.problem ?? '', account.checkedAt ? `checked ${since(account.checkedAt)}` : ''].filter(Boolean).join(' · ');
      if (detail) who.append(span(`usageDetail${outUntil || account.problem ? ' problem' : ''}`, detail));
      const badges = element('div', 'usageBadges');
      if (isActive) badges.append(span('usageBadge', 'In use'));
      if (best?.key === `${entry.agent}:${account.id}`) badges.append(span('usageBadge best', 'Most headroom'));
      who.append(badges);
      const gauges = element('div', 'usageGauges');
      for (const window of account.windows) {
        const gauge = element('div', 'usageGauge'); gauge.title = window.resetsAt ? `Resets ${new Date(window.resetsAt * 1000).toLocaleString()}` : '';
        const text = element('div', 'usageGaugeText');
        text.append(span('usageGaugeLabel', window.label.replace(/^(Gemini|Claude and GPT) models? · /i, (_, group) => `${group} · `)), span('usageGaugeValue', `${Math.round(window.usedPercent)}%`),
          span('usageGaugeReset', window.resetsAt ? `resets ${resetTime(window.resetsAt)}` : ''));
        gauge.append(ring(window.usedPercent, 'large'), text); gauges.append(gauge);
      }
      if (!account.windows.length) gauges.append(span('usageNone', board?.loading && isSignedIn ? 'Reading…' : account.checkedAt ? 'No plan windows reported' : 'Not read yet'));
      const actions = element('div', 'usageActions');
      if (view!.accounts?.[entry.agent]?.multiple && !isActive && isSignedIn) {
        const use = element('button', 'secondary', queued.length && entry.agent === view!.chat.agent ? 'Use & continue' : 'Use') as HTMLButtonElement;
        use.title = `Use ${account.label} for new ${AGENT_NAMES[entry.agent]} requests`; use.setAttribute('aria-label', use.title);
        use.addEventListener('click', () => {
          if (entry.agent === view!.chat.agent && queued.length) {
            closeSheet?.();
            post({ type: 'switchTarget', agent: entry.agent, account: account.id, resume: !interrupted, ...(chatBusy ? { stopFirst: true } : {}) });
          } else post({ type: 'account', agent: entry.agent, action: 'use', account: account.id });
        });
        actions.append(use);
      }
      if (!isHere && entry.ready && isSignedIn && entry.agent !== view!.chat.agent && (!isActive || entry.accounts.length > 1)) {
        const jump = element('button', 'secondary usageJump', queued.length ? 'Continue here' : 'Switch chat') as HTMLButtonElement;
        jump.title = `Activate ${account.label} and move this chat to ${AGENT_NAMES[entry.agent]}`;
        jump.setAttribute('aria-label', jump.title);
        jump.addEventListener('click', () => {
          closeSheet?.();
          post({ type: 'switchTarget', agent: entry.agent, account: account.id, ...(queued.length && !interrupted ? { resume: true } : {}), ...(chatBusy ? { stopFirst: true } : {}) });
        });
        actions.append(jump);
      }
      row.append(who, gauges, actions); card.append(row);
    }
    return card;
  });
  const status = element('p', 'usageStatus');
  status.textContent = !board ? 'Reading usage…' : board.loading ? 'Reading every signed-in account. Nothing is sent to a model.' : 'Readings are reused for three minutes. Refresh all checks every signed-in account again.';
  const grid = element('div', 'usageGrid'); grid.append(...cards);
  usageBoardBody.replaceChildren(status, ...(spotlight ? [spotlight] : []), grid, usageBoardBody.querySelector('.settingButtons') ?? element('div'));
}
function showUsageBoard() {
  const body = element('div', 'usageBoard');
  const refresh = element('button', 'secondary', 'Refresh all') as HTMLButtonElement;
  refresh.addEventListener('click', () => post({ type: 'usageBoard', refresh: true }));
  const accounts = element('button', 'secondary', 'Manage accounts') as HTMLButtonElement;
  accounts.addEventListener('click', () => { closeSheet?.(); showAccounts(); });
  const actions = element('div', 'settingButtons'); actions.append(accounts, refresh); body.append(actions);
  usageBoardBody = body;
  openSheet('Usage across agents', [body], () => { usageBoardBody = undefined; $('usageBoardButton').setAttribute('aria-expanded', 'false'); });
  $('usageBoardButton').setAttribute('aria-expanded', 'true');
  renderUsageBoard(); post({ type: 'usageBoard' });
}

function renderView() {
  keepBottom(renderViewContent);
}
function renderViewContent() {
  if (!view) return;
  const { chat, voice } = view;
  renderAgentViews(); renderProjection(); renderAgentQuota(); renderUsageBoard();
  const subagents = view.composer?.execution[chat.agent].subagents ?? 'auto';
  $<HTMLButtonElement>('subagentsButton').disabled = chat.agent === 'antigravity';
  $('subagentsButton').setAttribute('aria-checked', String(subagents !== 'off'));
  $('subagentsLabel').textContent = chat.agent === 'antigravity' ? 'Subagents: Unavailable' : `Subagents: ${subagents === 'off' ? 'Off' : 'Automatic'}`;
  $('subagentsHint').textContent = chat.agent === 'antigravity' ? 'Antigravity ACP does not expose subagent controls in Jarvis.'
    : 'Automatic lets the provider decide; it may work alone. Changes apply to the next request.';
  document.body.dataset.tint = chat.agent;
  document.body.classList.toggle('compact', display.compact);
  document.body.classList.toggle('wide', display.wide);
  menus.options.querySelectorAll<HTMLElement>('[data-display]').forEach(item => item.setAttribute('aria-checked', String(display[item.dataset.display as keyof typeof display])));
  // Talking over Jarvis cuts it off, like on a call.
  if (voice.phase === 'recording' && speaking) { voiceGeneration++; speech.stop(); speaking = false; talking = false; sayQueue.length = 0; }
  const connection = view.agents[chat.agent];
  const account = $('connection');
  // With several accounts, the header names the one new requests use.
  const accounts = view.accounts?.[chat.agent];
  const activeAccount = accounts && accounts.items.length > 1 ? accounts.items.find(item => item.active)?.label : undefined;
  const signedIn = connection.problem ? `${label()} needs attention` : connection.connection ?? `${label()} login`;
  const outUntil = accounts?.items.find(item => item.active)?.outUntil;
  // The quota state comes before the email, which is the part an ellipsis may cut.
  account.textContent = [activeAccount, outUntil ? `out until ${accountTime(outUntil)}` : '', signedIn].filter(Boolean).join(' · ');
  account.classList.toggle('limited', !!outUntil && !connection.problem);
  account.title = outUntil ? `This login is out of quota until ${accountTime(outUntil)}. Open Accounts to choose another one.` : 'Manage accounts and sign-in';
  // Screen readers hear which login is in use, not only "Manage accounts".
  account.setAttribute('aria-label', `Manage accounts. ${account.textContent}`);
  account.classList.toggle('problem', !!connection.problem);
  const usage = { ...connection.usage, ...chat.usage };
  const quotaGroup = element('div', 'usageGroup usageQuota');
  const detailGroup = element('div', 'usageGroup usageDetails');
  const usageParts: HTMLElement[] = [];
  for (const window of usage.windows ?? []) {
    quotaGroup.append(meter(window.label, window.usedPercent, `${Math.round(window.usedPercent)}% used`, window.resetsAt ? `Resets ${new Date(window.resetsAt * 1000).toLocaleString()}` : undefined));
  }
  if (usage.contextPercent !== undefined) detailGroup.append(meter('Context', usage.contextPercent, `${Math.round(usage.contextPercent)}%`, 'How full the conversation context is'));
  if (usage.inputTokens !== undefined || usage.outputTokens !== undefined) {
    const part = element('span', 'stat', `${compact(usage.inputTokens ?? 0)} in / ${compact(usage.outputTokens ?? 0)} out`);
    part.title = `Tokens: ${(usage.inputTokens ?? 0).toLocaleString()} in / ${(usage.outputTokens ?? 0).toLocaleString()} out`; detailGroup.append(part);
  }
  if (usage.cache && usage.cache.inputTokens > 0) {
    const { inputTokens, readTokens, writeTokens } = usage.cache;
    const percent = Math.round(100 * readTokens / inputTokens);
    const part = meter('Cache', percent, `${percent}% reused`);
    part.classList.remove('high', 'warn'); part.classList.add('cacheStat');
    part.title = `Prompt cache: ${readTokens.toLocaleString()} of ${inputTokens.toLocaleString()} input tokens reused (${label()}'s latest usage report).${writeTokens !== undefined ? ` ${writeTokens.toLocaleString()} tokens written to cache; writes are not hits.` : ''} This is token reuse, not subscription quota saved.`;
    detailGroup.prepend(part);
  }
  if (usage.costUsd !== undefined) { const part = element('span', 'stat', `≈ $${usage.costUsd.toFixed(3)}`); part.title = 'Estimated API cost: a provider estimate, not a subscription charge or billing statement'; detailGroup.append(part); }
  if (quotaGroup.childElementCount) usageParts.push(quotaGroup);
  if (detailGroup.childElementCount) usageParts.push(detailGroup);
  if (!usageParts.length) usageParts.push(element('span', 'stat', 'Plan usage unavailable'));
  $('usage').replaceChildren(...usageParts);
  paintAccounts();
  const agentReady = view.agents[chat.agent].ready && !accountState?.busy;
  const hasFolder = !!view.workspace;
  const hasWork = chat.busy || !!chat.queue?.length;
  const queuedCount = chat.queue?.length ?? 0;
  document.querySelectorAll<HTMLButtonElement>('.agents [data-agent]').forEach(button => {
    const id = button.dataset.agent as AgentId;
    const active = id === chat.agent;
    button.setAttribute('aria-checked', String(active)); button.classList.toggle('active', active);
    // Keep other agent tabs enabled when work is queued and not actively streaming so users can move queued items directly.
    button.disabled = chat.busy && !active; button.tabIndex = active ? 0 : -1;
    button.classList.toggle('canMoveQueue', !active && !chat.busy && queuedCount > 0);
    if (!active && !chat.busy && queuedCount > 0) {
      button.title = `Switch to ${AGENT_NAMES[id]} and carry ${queuedCount} queued ${queuedCount === 1 ? 'request' : 'requests'} over\n${button.title}`;
    }
  });
  $('conversationTitle').textContent = chat.conversation?.title ?? 'New conversation';
  if (desktop) {
    $('folderName').textContent = view.workspace ?? 'Open folder';
    ($('folder') as HTMLButtonElement).disabled = hasWork;
    $('openFolder').hidden = hasFolder;
  }
  ($('conversation') as HTMLButtonElement).disabled = hasWork || !hasFolder;
  if (hasWork || !hasFolder) closeConversationMenu();
  ($('new') as HTMLButtonElement).disabled = hasWork || !hasFolder;

  const mode = modes[chat.mode];
  const modeButton = $('modeButton');
  modeButton.className = `pill tone-${mode.tone}`; $('modeLabel').textContent = mode.label;
  menus.mode.querySelectorAll<HTMLElement>('[data-mode]').forEach(item => item.setAttribute('aria-checked', String(item.dataset.mode === chat.mode)));
  const refine = view.refine;
  const refineButton = $('refineButton');
  refineButton.classList.toggle('off', refine.mode === 'off');
  $('refineLabel').textContent = refines[refine.mode];
  refineButton.setAttribute('aria-label', `Prompt enhancement: ${refines[refine.mode]}`);
  refineButton.title = refine.mode === 'off' ? 'Requests are sent exactly as written' : `Requests are enhanced into an optimized prompt by ${refine.by}${refine.mode === 'review' ? ', and you review it before sending' : ''}`;
  menus.refine.querySelectorAll<HTMLElement>('[data-refine]').forEach(item => item.setAttribute('aria-checked', String(item.dataset.refine === refine.mode)));

  const setup = $('setup');
  const problem = !hasFolder ? undefined : view.agents[chat.agent].problem;
  setup.hidden = !problem;
  if (problem) setup.innerHTML = `<div class="setupHead">${icon('alert')}<strong>${label()} is not ready</strong></div><p>${escapeHtml(problem)}</p><button id="openSettings" class="secondary">Open Jarvis settings</button>`;

  const empty = !entries.length;
  $('empty').hidden = !empty;
  $('emptyTitle').textContent = hasFolder ? `What will we build${view.workspace ? " in " + view.workspace : ""}?` : 'Open a folder to start';
  $('emptyText').textContent = !hasFolder ? `Jarvis runs ${label()} inside a ${desktop ? 'project' : 'workspace'} folder.` : `Bring a task, a question, or an idea. ${mode.empty}`;
  const emptyRefine = $('emptyRefine');
  emptyRefine.hidden = !hasFolder || refine.mode === 'off';
  emptyRefine.querySelector('span')!.textContent = `${refine.by} helps shape your request${refine.mode === 'review' ? ' for you to review' : ''}`;
  document.querySelector<HTMLElement>('.starters')!.hidden = !hasFolder;
  ($('bigMic') as HTMLButtonElement).hidden = !hasFolder;

  const recording = voice.phase === 'recording'; const transcribing = voice.phase === 'transcribing' || voice.phase === 'preparing';
  mic.classList.toggle('recording', recording); mic.classList.toggle('working', transcribing);
  $('bigMic').classList.toggle('recording', recording);
  mic.title = recording ? 'Done talking' : transcribing ? 'Writing down what you said…' : speaking ? 'Interrupt and speak' : 'Speak in your language (Ctrl+Alt+Space)';
  mic.disabled = transcribing;
  input.placeholder = recording ? (voice.stopsOnSilence ? 'Listening… pause when you are done' : 'Listening… click the mic when you are done') : transcribing ? 'Writing down what you said…' : chat.busy ? 'Add a follow-up to the queue…' : `Ask ${label()}…`;
  if (selectedWorker && !recording && !transcribing) input.placeholder = chat.busy ? 'Queue a follow-up for the main agent…' : `Ask main agent (${label()})…`;
  input.disabled = !hasFolder;

  const queued = chat.queue ?? [];
  sendButton.innerHTML = icon('send');
  sendButton.title = chat.busy || queued.length ? 'Queue follow-up (Enter)' : 'Send (Enter)';
  sendButton.setAttribute('aria-label', chat.busy || queued.length ? 'Queue follow-up' : 'Send');
  sendButton.disabled = !hasFolder || !agentReady || (pendingAttachments > 0 || hostAttaching) || queued.length >= 10;
  $('stop').hidden = !chat.busy;
  $('earlier').hidden = !chat.earlierMessages;
  $('earlier').textContent = `Load earlier messages (${chat.earlierMessages ?? 0})`;
  ($('history') as HTMLButtonElement).disabled = hasWork || !hasFolder;
  $('queue').classList.toggle('paused', !!chat.queuePaused);
  const resumes = chat.queuePaused && chat.queueResumesAt ? new Date(chat.queueResumesAt) : undefined;
  const resumeAt = resumes && (resumes.toDateString() === new Date().toDateString()
    ? resumes.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : resumes.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }));
  const waitingForEdit = !chat.busy && !chat.queuePaused && !!queued[0]?.editing;
  const interrupted = queued.some(item => item.interrupted);
  $('queueTitle').textContent = `${queued.length} queued${interrupted ? ' · interrupted work needs review' : resumeAt ? ` · usage limit, resumes ${resumeAt}` : chat.queueLimit ? ' · usage limit reached' : chat.queuePaused ? ' · paused' : waitingForEdit ? ' · waiting for your edit' : ''}`;
  $('resumeQueue').hidden = !chat.queuePaused || chat.busy;
  ($('resumeQueue') as HTMLButtonElement).disabled = interrupted;
  renderQueueSwitch(queued, interrupted);
  renderQuotaBanner();
  // Re-rendering a row replaces it; keep the caret in the queue editor across state updates.
  const focused = document.activeElement instanceof HTMLTextAreaElement && document.activeElement.closest('.queueEditor')
    ? { key: document.activeElement.closest<HTMLElement>('.queueItem')?.dataset.key, start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : undefined;
  rows($('queueItems'), queued.map(item => ({ ...item, sending: chat.queueSending === item.id, canForce: !chat.queueSending })),
    item => item.editing ? queueEditor(item) : queueRow(item),
    (before, after) => queueRowKey(before) === queueRowKey(after));
  if (focused?.key) {
    const area = [...$('queueItems').querySelectorAll<HTMLElement>('.queueItem')].find(node => node.dataset.key === focused.key)?.querySelector('textarea');
    if (area && document.activeElement !== area) { area.focus(); area.setSelectionRange(focused.start, focused.end); }
  }
  for (const key of queueDrafts.keys()) if (!queued.some(item => item.id === key && item.editing)) queueDrafts.delete(key);
  $('queue').hidden = !queued.length;

  const status = voice.phase === 'preparing' ? 'Warming up the microphone…' : recording ? 'Listening' : transcribing ? 'Got it, writing it down…' : speaking ? 'Speaking · tap the mic to cut in' : chat.busy ? chat.status ?? 'Working…' : undefined;
  visible(statusLine, !!status && !live, false); // Voice mode says the same thing.
  statusLine.className = `status${recording ? ' listening' : chat.enhancing ? ' enhancing' : chat.status === 'Waiting for you' ? ' waiting' : ''}`;
  statusText.textContent = status ?? '';

  const chips = $('attachments');
  rows(chips, chat.attachments, item => {
    // Every attachment can be opened to see exactly what will be sent, and removed.
    const chip = element('span', 'chip removable');
    const open = element('button', 'chipOpen', `${item.preview ? `<img src="${escapeHtml(item.preview)}" alt="">` : icon('file')}<span>${escapeHtml(item.label)}</span>`);
    open.title = `View what will be sent: ${item.label}`; open.setAttribute('aria-label', `View attachment ${item.label}`);
    open.addEventListener('click', () => viewAttachment(item));
    const remove = element('button', '', icon('x')); remove.setAttribute('aria-label', `Remove ${item.label}`); remove.title = 'Remove';
    remove.addEventListener('click', () => post({ type: 'detach', id: item.id }));
    chip.append(open, remove);
    return chip;
  }, (before, after) => before.label === after.label && before.preview === after.preview && before.detail === after.detail);
  renderContextSuggestions();
  $('autoSend').setAttribute('aria-checked', String(view.autoSend));
  $('liveLabel').textContent = live ? 'End voice chat' : 'Voice chat';
  $('live').title = live ? 'End the voice conversation (Esc)' : 'Talk back and forth: replies are read aloud and the mic reopens';
  $('live').setAttribute('aria-pressed', String(live));
  ($('live') as HTMLButtonElement).disabled = !hasFolder || !agentReady;
  $('mute').setAttribute('aria-checked', String(muted));
  speech.host = !!voice.hostAudio;
  listenAgain();
  renderVoiceMode(recording, transcribing);
  renderComposerOptions();
  list.querySelectorAll<HTMLElement>(':scope > .activity').forEach(refreshGroup);
  const latest = entries.at(-1);
  const streaming = chat.busy && latest && (latest.kind === 'assistant' || latest.kind === 'thinking') ? nodes.get(latest.id) : undefined;
  list.querySelectorAll('.streaming').forEach(node => { if (node !== streaming) node.classList.remove('streaming'); });
  streaming?.classList.add('streaming');
}
/** Voice chat fills the view: a living orb, plain words for what is happening, and big, simple controls. */
function renderVoiceMode(recording: boolean, transcribing: boolean) {
  const mode = $('voiceMode');
  visible(mode, live, false);
  const pending = entries.filter((entry): entry is Extract<Entry, { kind: 'ask' }> => entry.kind === 'ask' && entry.state === 'pending');
  const key = pending.map(entry => entry.id).join(',');
  if (key !== voiceAskKey) { $('voiceAsks').replaceChildren(...pending.map(renderAsk)); voiceAskKey = key; }
  $('voiceAsks').hidden = !pending.length;
  mode.classList.toggle('hasAsks', !!pending.length);
  if (!live || !view) { orb.stop(); return; }
  const { chat } = view;
  const [state, title, caption] = recording ? ['listening', "I'm listening", 'Take your time. Pause when you are done.']
    : transcribing ? ['thinking', 'Mm-hmm…', ' ']
    : speaking ? ['speaking', '', 'Tap the mic to cut in']
    : chat.status === 'Waiting for you' ? ['waiting', 'I need your OK on something', 'Review and answer below. Voice chat stays connected.']
    : chat.enhancing ? ['thinking', 'Let me make sure I got that', ' ']
    : chat.busy ? ['thinking', `${label()} is on it`, chat.status ?? '']
    : ['idle', 'Your turn', muted ? 'Replies are muted, so they stay in the chat' : 'Tap the mic and just talk'];
  mode.dataset.state = state; orb.state = state as OrbState;
  $('callState').textContent = title; $('callCaption').textContent = caption;
  $('vmAgent').textContent = `with ${label()}`;
  $('callMute').innerHTML = icon(muted ? 'muted' : 'speaker'); $('callMute').setAttribute('aria-pressed', String(muted));
  $('callMic').classList.toggle('active', recording);
  $('callStop').hidden = !chat.busy;
  orb.start();
}

// ---- Composer ----------------------------------------------------------------------------

function send(voice = false) {
  if (!view) return;
  const text = input.value;
  if (!text.trim() && !view.chat.attachments.length) { input.focus(); return; }
  if ((view.chat.queue?.length ?? 0) >= 10) { showToast('The queue is full. Remove a queued request first.'); return; }
  if (pendingAttachments || hostAttaching) { showToast('Wait for attachments to finish loading.'); return; }
  if (speaking) { voiceGeneration++; speech.stop(); speaking = false; talking = false; sayQueue.length = 0; }
  if (view.voice.phase === 'recording') post({ type: 'cancelVoice' });
  post({ type: 'send', text, ...(selectedSkill && matchesSelectedSkill(text) ? { skill: selectedSkill } : {}), ...(voice || live ? { voice: true } : {}) });
  if (live) { turnOpen = true; wantMic = false; lastSaid = Date.now(); say(acknowledgement()); }
  input.value = ''; selectedSkill = undefined; slashDismissed = false; renderSkillSuggestions(); resize(); persist();
}
function resize() { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 220)}px`; }
input.value = saved?.draft ?? '';
resize();
input.addEventListener('input', () => { slashDismissed = false; skillIndex = 0; mentionDismissed = false; mentionIndex = 0; if (!matchesSelectedSkill(input.value)) selectedSkill = undefined; resize(); renderSkillSuggestions(); searchMentions(); renderMentions(); persist(); });
input.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (!$('mentionSuggestions').hidden) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); mentionDismissed = true; renderMentions(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); mentionIndex = Math.max(0, Math.min(mentionMatches.length - 1, mentionIndex + (event.key === 'ArrowDown' ? 1 : -1))); renderMentions(); return; }
    if ((event.key === 'Enter' && !event.shiftKey || event.key === 'Tab') && mentionMatches[mentionIndex]) { event.preventDefault(); useMention(mentionMatches[mentionIndex]!); return; }
  }
  if (!$('skillSuggestions').hidden) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); slashDismissed = true; renderSkillSuggestions(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); skillIndex = Math.max(0, Math.min(matches.length - 1, skillIndex + (event.key === 'ArrowDown' ? 1 : -1))); renderSkillSuggestions(); return; }
    if ((event.key === 'Enter' && !event.shiftKey || event.key === 'Tab') && matches[skillIndex]) { event.preventDefault(); useSkill(matches[skillIndex]!); return; }
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
});
sendButton.addEventListener('click', () => send());
$('stop').addEventListener('click', () => post({ type: 'stop' }));
$('resumeQueue').addEventListener('click', () => post({ type: 'resumeQueue' }));
$('latest').addEventListener('click', jumpToLatest);
pinned.addEventListener('click', scrollToSentMessage);
previousMessage.addEventListener('click', scrollToPreviousMessage);
log.addEventListener('wheel', event => {
  cancelMessageNavigation();
  if (event.deltaY < 0 && log.scrollHeight > log.clientHeight + 2) followPaused = true;
  else if (event.deltaY > 0 && nearBottom()) followPaused = false;
}, { passive: true });
log.addEventListener('pointerdown', cancelMessageNavigation, { passive: true });
log.addEventListener('touchstart', cancelMessageNavigation, { passive: true });
log.addEventListener('keydown', event => {
  if (event.target !== log) return;
  cancelMessageNavigation();
  if (event.key === 'Home') { event.preventDefault(); log.scrollTo({ top: 0, behavior: 'instant' }); followPaused = !nearBottom(); lastScrollTop = log.scrollTop; updateLatest(); return; }
  if (event.key === 'End') { event.preventDefault(); jumpToLatest(); return; }
  if (log.scrollHeight > log.clientHeight + 2 && (['ArrowUp', 'PageUp'].includes(event.key) || event.key === ' ' && event.shiftKey)) followPaused = true;
});
log.addEventListener('scroll', () => {
  if (!log.clientHeight) return;
  if (messageNavigation) { lastScrollTop = log.scrollTop; updateLatest(); return; }
  if (nearBottom()) followPaused = false;
  else if (log.scrollTop < lastScrollTop) followPaused = true;
  lastScrollTop = log.scrollTop;
  updateLatest();
});
log.addEventListener('scrollend', () => {
  if (!messageNavigation) return;
  // A queued scrollend from Jump to latest must not end a newer smooth jump
  // while it is still at the bottom and accidentally turn following back on.
  if (!log.clientHeight) cancelMessageNavigation();
  else if (Math.abs(log.scrollTop - messageNavigation.target) <= 2) finishMessageNavigation();
});
// Footer/queue growth, resized panes and late content layout must preserve the reading position.
const layoutObserver = new ResizeObserver(() => {
  if (!log.clientHeight || messageNavigation) return;
  if (display.follow && !followPaused) log.scrollTop = log.scrollHeight;
  else restoreReadingAnchor(readingAnchor);
  lastScrollTop = log.scrollTop; updateLatest();
});
layoutObserver.observe(log); layoutObserver.observe(list);
mic.addEventListener('click', () => {
  speech.unlock();
  if (speaking) { voiceGeneration++; speech.stop(); speaking = false; talking = false; sayQueue.length = 0; renderView(); }
  post({ type: 'mic' });
});
$('live').addEventListener('click', () => {
  if (live) { endLive(); return; }
  stopReading();
  speech.unlock();
  live = true; voiceGeneration++; post({ type: 'warmVoice' });
  $('vmLine').textContent = ''; renderView();
  if (!view?.chat.busy && view?.voice.phase === 'idle') post({ type: 'mic' });
});
const toggleMute = () => { muted = !muted; if (muted) speech.stop(); renderView(); };
$('mute').addEventListener('click', toggleMute);
$('callMute').addEventListener('click', toggleMute);
$('callEnd').addEventListener('click', () => endLive());
$('callStop').addEventListener('click', () => post({ type: 'stop' }));
$('callMic').addEventListener('click', () => {
  if (speaking) { voiceGeneration++; speech.stop(); speaking = false; talking = false; sayQueue.length = 0; renderView(); }
  post({ type: 'mic' });
});
$('earlier').addEventListener('click', () => post({ type: 'loadEarlier' }));
$('history').addEventListener('click', () => post({ type: 'history' }));
$('refreshConnection').addEventListener('click', () => post({ type: 'refreshConnection' }));
$('bigMic').addEventListener('click', () => { speech.unlock(); post({ type: 'mic' }); });
$('autoSend').addEventListener('click', () => { if (view) post({ type: 'autoSend', value: !view.autoSend }); });
// ---- Conversation menu: the active agent's conversations, opening under the title inside the chat ----
const conversationMenu = $('conversationMenu');
const conversationFilter = $<HTMLInputElement>('conversationFilter');
const conversationRenameForm = $<HTMLFormElement>('conversationRenameForm');
const conversationRenameInput = $<HTMLInputElement>('conversationRenameInput');
let conversationList: Extract<HostMessage, { type: 'conversations' }> | undefined;
let renamingId: string | undefined;
const since = (at: number) => {
  if (!at) return '';
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  if (minutes < 48 * 60) return 'yesterday';
  if (minutes < 7 * 24 * 60) return `${Math.round(minutes / 1440)} days ago`;
  return new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' });
};
function openRenameForm(currentTitle: string, id?: string) {
  renamingId = id;
  conversationRenameForm.hidden = false;
  conversationRenameInput.value = currentTitle === 'New conversation' ? '' : currentTitle;
  conversationRenameInput.placeholder = id ? 'Rename session' : 'Name this session';
  conversationRenameInput.focus();
  conversationRenameInput.select();
}
function closeRenameForm(refocusFilter = false) {
  renamingId = undefined;
  conversationRenameForm.hidden = true;
  if (refocusFilter && !conversationMenu.hidden) conversationFilter.focus();
}
function openConversationMenu() {
  if (!conversationMenu.hidden) { renderConversationMenu(); return; }
  closeMenus(); conversationFilter.value = ''; closeRenameForm();
  visible(conversationMenu, true); $('conversation').setAttribute('aria-expanded', 'true');
  renderConversationMenu(); positionConversationMenu(); conversationFilter.focus();
}
function positionConversationMenu() {
  const parent = conversationMenu.parentElement!.getBoundingClientRect();
  const width = conversationMenu.getBoundingClientRect().width;
  const left = Math.max(12, Math.min(parent.left, innerWidth - width - 12));
  conversationMenu.style.left = `${left - parent.left}px`;
}
window.addEventListener('resize', () => { if (!conversationMenu.hidden) positionConversationMenu(); });
function closeConversationMenu(focusTitle = false) {
  if (conversationMenu.hidden) return;
  closeRenameForm();
  visible(conversationMenu, false); $('conversation').setAttribute('aria-expanded', 'false');
  if (focusTitle) $('conversation').focus();
}
function renderConversationMenu() {
  const agent = conversationList?.agent ?? view?.chat.agent ?? 'claude';
  $('conversationMenuTitle').textContent = `${AGENT_NAMES[agent]} · ${view?.workspace ?? 'this folder'}`;
  const query = conversationFilter.value.trim().toLowerCase();
  const items = (conversationList?.items ?? []).filter(item => !query || `${item.title} ${item.rawTitle ?? ''}`.toLowerCase().includes(query));
  conversationMenu.style.setProperty('--menu-agent', `var(--${agent})`);
  $('conversationItems').replaceChildren(...items.map(item => {
    const row = element('div', `conversationRow${item.current ? ' current' : ''}`);
    const button = element('button', `conversationItem${item.current ? ' current' : ''}`) as HTMLButtonElement;
    button.type = 'button'; button.dataset.id = item.id; button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(!!item.current));
    button.append(element('span', 'conversationItemDot'), span('conversationItemTitle', item.title), span('conversationItemMeta', item.current ? 'open now' : since(item.updatedAt)));
    button.title = item.rawTitle ? `${item.title}\nOriginal prompt: ${item.rawTitle}` : item.title;
    button.addEventListener('click', () => { closeConversationMenu(); if (!item.current) post({ type: 'openConversation', id: item.id }); });
    const rename = element('button', 'icon small conversationItemRename', icon('pencil')) as HTMLButtonElement;
    rename.type = 'button'; rename.title = `Rename "${item.title}"`; rename.setAttribute('aria-label', `Rename ${item.title}`);
    rename.addEventListener('click', event => { event.stopPropagation(); openRenameForm(item.title, item.id); });
    row.append(button, rename);
    return row;
  }));
  $('conversationEmpty').textContent = conversationList?.loading ? `Loading ${AGENT_NAMES[agent]} conversations…` : conversationList?.problem
    ?? (items.length ? '' : query ? 'No conversation matches your search.' : `No ${AGENT_NAMES[agent]} conversations in this folder yet.`);
  $('conversationMenu').classList.toggle('loading', !!conversationList?.loading);
}
$('conversation').addEventListener('click', event => {
  event.stopPropagation();
  if (live) endLive();
  if (!conversationMenu.hidden) { closeConversationMenu(); return; }
  conversationList = { type: 'conversations', agent: view?.chat.agent ?? 'claude', loading: true, items: [] };
  openConversationMenu(); post({ type: 'pickConversation' });
});
$('conversationRename').addEventListener('click', () => {
  if (!conversationRenameForm.hidden && !renamingId) { closeRenameForm(true); return; }
  openRenameForm(view?.chat.conversation?.title ?? '');
});
$('conversationRenameCancel').addEventListener('click', () => closeRenameForm(true));
conversationRenameForm.addEventListener('submit', event => {
  event.preventDefault();
  const title = conversationRenameInput.value.replace(/\s+/g, ' ').trim();
  if (!title) { conversationRenameInput.focus(); return; }
  post({ type: 'renameConversation', title, ...(renamingId ? { id: renamingId } : {}) });
  closeRenameForm(true);
});
conversationFilter.addEventListener('input', renderConversationMenu);
$('conversationNew').addEventListener('click', () => { closeConversationMenu(); post({ type: 'newConversation' }); input.focus(); });
$('conversationHistory').addEventListener('click', () => { closeConversationMenu(); post({ type: 'history' }); });
conversationMenu.addEventListener('click', event => event.stopPropagation());
conversationMenu.addEventListener('keydown', event => {
  if (!conversationRenameForm.hidden && conversationRenameForm.contains(event.target as Node)) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeRenameForm(true); }
    return;
  }
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeConversationMenu(true); return; }
  const options = [$('conversationNew'), ...conversationMenu.querySelectorAll<HTMLElement>('#conversationItems .conversationItem')];
  const at = options.indexOf(document.activeElement as HTMLElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (event.key === 'ArrowUp' && at <= 0) { conversationFilter.focus(); return; }
    options[Math.max(0, Math.min(options.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  } else if (event.key === 'Enter' && document.activeElement === conversationFilter) {
    event.preventDefault();
    // Enter takes the first match while searching, and starts a new conversation otherwise.
    (conversationFilter.value.trim() ? options[1] : options[0])?.click();
  }
});
document.addEventListener('click', event => { if (!conversationMenu.hidden && !conversationMenu.contains(event.target as Node)) closeConversationMenu(); });
$('new').addEventListener('click', () => { if (live) endLive(); post({ type: 'newConversation' }); });
$('settings').addEventListener('click', () => post({ type: 'settings' }));
$('setup').addEventListener('click', event => { if ((event.target as HTMLElement).id === 'openSettings') post({ type: 'settings' }); });
document.querySelectorAll<HTMLButtonElement>('.agents [data-agent]').forEach(button => button.addEventListener('click', () => { if (live) endLive(); post({ type: 'agent', agent: button.dataset.agent as AgentId }); }));
document.querySelectorAll<HTMLButtonElement>('[data-starter]').forEach(button => button.addEventListener('click', () => { input.value = button.dataset.starter!; resize(); input.focus(); }));
$('attach').addEventListener('click', event => { event.stopPropagation(); toggleMenu(menus.attach); });
$('modeButton').addEventListener('click', event => { event.stopPropagation(); toggleMenu(menus.mode); });
$('refineButton').addEventListener('click', event => { event.stopPropagation(); toggleMenu(menus.refine); });
$('optionsButton').addEventListener('click', event => { event.stopPropagation(); toggleMenu(menus.options, event.detail === 0); });
$('subagentsButton').addEventListener('click', () => {
  if (view) post({ type: 'subagents', mode: view.composer?.execution[view.chat.agent].subagents === 'off' ? 'auto' : 'off' });
});
menus.options.querySelectorAll<HTMLButtonElement>('[data-display]').forEach(button => button.addEventListener('click', () => keepBottom(() => {
  const key = button.dataset.display as keyof typeof display; display[key] = !display[key];
  if (key === 'thinking') { thinkingChoice.clear(); for (const entry of entries.filter(item => item.kind === 'thinking')) upsert(entry); }
  persist(); renderView(); if (key === 'follow' && display.follow && nearBottom()) followPaused = false;
})));
menus.attach.querySelectorAll<HTMLButtonElement>('[data-attach]').forEach(button => button.addEventListener('click', () => { closeMenus(); if (button.dataset.attach === 'browse' && view?.workspace) { hostAttaching = true; renderView(); } post({ type: 'attach', kind: button.dataset.attach as 'selection' | 'file' | 'browse' }); }));
const contextRefs: Record<string, () => ContextRef> = {
  problems: () => ({ kind: 'problems', scope: 'file' }), tabs: () => ({ kind: 'tabs' }), git: () => ({ kind: 'git' }), terminal: () => ({ kind: 'terminal' }),
};
menus.attach.querySelectorAll<HTMLButtonElement>('[data-context]').forEach(button => button.addEventListener('click', () => {
  closeMenus(); const ref = contextRefs[button.dataset.context!]; if (ref) attachContext(ref());
}));
menus.mode.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(button => button.addEventListener('click', () => { closeMenus(); post({ type: 'mode', mode: button.dataset.mode as Mode }); }));
menus.refine.querySelectorAll<HTMLButtonElement>('[data-refine]').forEach(button => button.addEventListener('click', () => { closeMenus(); post({ type: 'refine', mode: button.dataset.refine as RefineMode }); }));
input.addEventListener('paste', event => {
  const data = event.clipboardData;
  const files = [...(data?.files ?? [])];
  const images = (files.length ? files : [...(data?.items ?? [])].flatMap(item => item.kind === 'file' ? item.getAsFile() ?? [] : [])).filter(file => file.type.startsWith('image/'));
  if (!images.length) return;
  event.preventDefault();
  // A clipboard may contain text alongside images; retain both without pasting HTML.
  const text = data?.getData('text/plain');
  if (text) { input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end'); resize(); persist(); }
  queueFiles(images, true);
});
type QueueRow = NonNullable<ViewState['chat']['queue']>[number] & { sending: boolean; canForce: boolean };
/** Unsaved text in the queue editor, by queued request ID. */
const queueDrafts = new Map<string, string>();
/** Image previews never change for an ID, so rows compare attachment IDs rather than megabytes of image data. */
const queueRowKey = (item: QueueRow) => JSON.stringify({ ...item, files: item.files?.map(file => [file.id, file.label]) });
const queueSummary = (item: QueueRow) => item.text || item.attachments.join(', ');
function queueRow(item: QueueRow): HTMLElement {
  const row = element('li', 'queueItem');
  const text = element('button', 'queueText', escapeHtml(queueSummary(item))) as HTMLButtonElement;
  text.title = ['Click to edit this queued request', item.text, ...item.attachments, `Mode: ${modes[item.mode].label}`].filter(Boolean).join('\n');
  text.setAttribute('aria-label', `Queued request: ${queueSummary(item)}. Click to edit.`);
  text.disabled = item.sending;
  text.addEventListener('click', () => post({ type: 'editQueued', id: item.id }));
  row.append(text);
  if (item.text && item.attachments.length) {
    const files = element('span', 'queueFiles', `${icon('clip')}${item.attachments.length}`);
    files.title = item.attachments.join('\n'); files.setAttribute('aria-label', `${item.attachments.length} attached`);
    row.append(files);
  }
  const now = element('button', 'queueNow secondary', item.interrupted ? 'Review retry' : item.sending ? 'Sending…' : 'Send now') as HTMLButtonElement;
  now.setAttribute('aria-label', `Send queued request now: ${queueSummary(item)}`);
  now.title = 'Steer the active run using its current model and access. If live delivery is unavailable, run this message next.';
  now.disabled = !item.canForce;
  if (item.interrupted) {
    now.setAttribute('aria-label', `Review interrupted request: ${queueSummary(item)}`);
    now.title = 'This request may already have performed actions. Review before allowing a retry.';
  }
  now.addEventListener('click', () => {
    if (!item.interrupted) { post({ type: 'forceQueued', id: item.id }); return; }
    const explanation = element('p', '', 'This request was interrupted and may already have changed files or performed external actions. Check the transcript, files and Code checkpoints before retrying. Allowing a retry keeps the queue paused until you choose Resume or Send now.');
    const prompt = element('pre', 'attachmentText', escapeHtml(item.text || item.attachments.join(', ')));
    const allow = element('button', 'secondary', 'I checked the work: allow retry') as HTMLButtonElement;
    allow.addEventListener('click', () => { if (item.reviewKey) post({ type: 'allowRetry', id: item.id, confirmed: true, reviewKey: item.reviewKey }); closeSheet?.(); });
    openSheet('Review interrupted request', [explanation, prompt, allow], () => {});
  });
  const edit = element('button', 'secondary queueEdit', `${icon('pencil')}<span>Edit</span>`) as HTMLButtonElement;
  edit.title = 'Edit text and attachments'; edit.setAttribute('aria-label', `Edit queued request: ${queueSummary(item)}`);
  edit.disabled = item.sending;
  edit.addEventListener('click', () => post({ type: 'editQueued', id: item.id }));
  const remove = element('button', 'icon small', icon('x')); remove.setAttribute('aria-label', `Remove queued request: ${queueSummary(item)}`);
  (remove as HTMLButtonElement).disabled = item.sending;
  remove.addEventListener('click', () => post({ type: 'removeQueued', id: item.id }));
  row.append(now, edit, remove); return row;
}
/** Shows an attachment of a queued request: the image itself, or the text that will be sent. */
function viewAttachment(file: { label: string; preview?: string | undefined; detail?: string | undefined }) {
  const body = file.preview
    ? Object.assign(document.createElement('img'), { src: file.preview, alt: file.label, className: 'attachmentView' })
    : element('pre', 'attachmentText', escapeHtml(file.detail || 'No preview for this attachment.'));
  openSheet(file.label, [body], () => {});
}
function queueEditor(item: QueueRow): HTMLElement {
  const row = element('li', 'queueItem editing');
  const box = element('div', 'queueEditor');
  const area = document.createElement('textarea');
  area.value = queueDrafts.get(item.id) ?? item.text;
  area.rows = Math.min(8, Math.max(2, area.value.split('\n').length));
  area.placeholder = 'Queued request'; area.setAttribute('aria-label', 'Edit queued request');
  const save = () => {
    if (pendingAttachments > 0 || hostAttaching) { showToast('Wait for the attachments to finish loading.'); return; }
    post({ type: 'saveQueued', id: item.id, text: queueDrafts.get(item.id) ?? area.value });
  };
  const cancel = () => { queueDrafts.delete(item.id); post({ type: 'cancelQueued', id: item.id }); };
  area.addEventListener('input', () => { queueDrafts.set(item.id, area.value); area.rows = Math.min(8, Math.max(2, area.value.split('\n').length)); });
  area.addEventListener('keydown', event => {
    // Keep Esc from reaching the global handler, which stops the running request.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); save(); }
  });
  area.addEventListener('paste', event => {
    const images = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'));
    if (!images.length) return;
    event.preventDefault();
    const text = event.clipboardData?.getData('text/plain');
    if (text) { area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end'); queueDrafts.set(item.id, area.value); }
    queueFiles(images, true, item.id);
  });
  // Drops here go to this queued request rather than the composer.
  for (const type of ['dragenter', 'dragover'] as const) box.addEventListener(type, event => {
    if (!event.dataTransfer || !acceptsDrop([...event.dataTransfer.types])) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; box.classList.add('dropTarget'); endDrag();
  });
  box.addEventListener('dragleave', event => { if (!box.contains(event.relatedTarget as Node | null)) box.classList.remove('dropTarget'); });
  box.addEventListener('drop', event => {
    if (!event.dataTransfer || !acceptsDrop([...event.dataTransfer.types])) return;
    event.preventDefault(); event.stopPropagation(); box.classList.remove('dropTarget'); endDrag();
    acceptDrop(readDrop(event.dataTransfer), item.id);
  });
  const chips = element('div', 'chips');
  for (const file of item.files ?? []) {
    const chip = element('span', 'chip removable');
    const open = element('button', 'chipOpen', `${file.preview ? `<img src="${escapeHtml(file.preview)}" alt="">` : icon('file')}<span>${escapeHtml(file.label)}</span>`);
    open.title = `View ${file.label}`; open.setAttribute('aria-label', `View attachment ${file.label}`);
    open.addEventListener('click', () => viewAttachment(file));
    const remove = element('button', '', icon('x')); remove.setAttribute('aria-label', `Remove attachment ${file.label}`);
    remove.addEventListener('click', () => post({ type: 'detach', id: file.id, queued: item.id }));
    chip.append(open, remove); chips.append(chip);
  }
  const actions = element('div', 'queueEditorActions');
  const add = element('button', 'chipButton', `${icon('clip')}<span>Add files</span>`);
  add.title = 'Attach files or images. You can also paste images or drop files here.';
  add.addEventListener('click', () => post({ type: 'attach', kind: 'browse', queued: item.id }));
  const cancelButton = element('button', 'secondary', 'Cancel'); cancelButton.title = 'Discard changes (Esc)';
  cancelButton.addEventListener('click', cancel);
  const saveButton = element('button', 'primary', 'Save'); saveButton.title = 'Save changes (Ctrl+Enter)';
  saveButton.addEventListener('click', save);
  actions.append(add, element('span', 'grow'), cancelButton, saveButton);
  box.append(area, chips, actions);
  row.append(box);
  return row;
}
async function attachImage(file: File, queued?: string) {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) { showToast('Paste a PNG, JPEG, WebP or GIF, or use the paperclip for text files.'); return; }
  if (file.size > 5 * 1024 * 1024) { showToast(`${file.name}: Images must be 5 MB or smaller.`, true); return; }
  try { post({ type: 'image', name: file.name || `Screenshot-${Date.now()}.png`, mimeType: file.type, base64: await toBase64(file), ...(queued ? { queued } : {}) }); }
  catch { showToast('Could not attach this image.'); }
}
async function attachDropped(file: File, queued?: string) {
  if (file.size > 5 * 1024 * 1024) { showToast(`${file.name}: Attachments must be 5 MB or smaller.`, true); return; }
  try { post({ type: 'file', name: file.name, base64: await toBase64(file), ...(queued ? { queued } : {}) }); }
  catch { showToast(`Could not read ${file.name}.`, true); }
}
/** Keep Send blocked for the entire batch, including later drops/pastes, and preserve file order. */
function queueFiles(files: File[], imagesOnly = false, queued?: string) {
  pendingAttachments += files.length; renderView();
  uploads = uploads.then(async () => {
    for (const file of files) {
      try { await (imagesOnly ? attachImage(file, queued) : attachDropped(file, queued)); }
      catch { showToast(`Could not attach ${file.name}.`, true); }
      finally { pendingAttachments--; renderView(); }
    }
  });
}
/** A folder from the OS: its small text files as one attachment (the view cannot know its path). */
function queueFolder(entry: FileSystemEntry, queued?: string) {
  pendingAttachments++; renderView();
  uploads = uploads.then(async () => {
    try {
      const bundle = await bundleFolder(entry);
      if (!bundle.included) { showToast(`${entry.name}: no text files small enough to include. Drop the files you need, or drag the folder from the VS Code Explorer (hold Shift) to attach a listing.`, true); return; }
      post({ type: 'file', name: bundle.name, base64: await toBase64(new Blob([bundle.text])), ...(queued ? { queued } : {}) });
    } catch { showToast(`Could not read the folder ${entry.name}.`, true); }
    finally { pendingAttachments--; renderView(); }
  });
}
/**
 * Attaches what a drop holds. Drags from VS Code carry URIs, which the host reads (workspace labels, unsaved editors,
 * folders, remote files). OS drops carry contents, read here and validated by the host like picked files.
 */
function acceptDrop(payload: DropPayload, queued?: string) {
  const files = payload.uris.filter(uri => !/^https?:/i.test(uri));
  if (files.length && (payload.editor || !payload.files.length)) {
    if (desktop) { showToast('Drop files from your file manager, or use the paperclip.'); return; }
    if (files.length > 50) showToast(`Jarvis attaches up to 50 dropped items at a time; the first 50 of ${files.length} were added.`, true);
    post({ type: 'attachContext', refs: files.slice(0, 50).map(uri => ({ kind: 'uri' as const, uri })), ...(queued ? { queued } : {}) });
    return;
  }
  if (payload.files.length) {
    const plain = payload.files.flatMap(item => item.file && !item.entry ? [item.file] : []);
    // The host enforces the existing count limit per file, so duplicates and valid files still get a chance.
    if (plain.length) queueFiles(plain, false, queued);
    for (const item of payload.files) if (item.entry) queueFolder(item.entry, queued);
    return;
  }
  // A dragged web link: put it in the request rather than attaching it.
  const links = payload.uris.filter(uri => /^https?:/i.test(uri));
  if (links.length && !queued) { input.setRangeText(`${links.join(' ')} `, input.selectionStart, input.selectionEnd, 'end'); resize(); persist(); input.focus(); return; }
  showToast('Nothing to attach in this drop. Drop files or folders, or use the paperclip.');
}
/** The workspace page forwards drops that land outside every chat to the chat in front. */
(window as unknown as { jarvisDrop?: (payload: DropPayload) => void }).jarvisDrop = payload => acceptDrop(payload);
const dropArea = document.querySelector<HTMLElement>('.app')!;
const endDrag = () => dropArea.classList.remove('dropTarget');
/**
 * Supported drags are accepted on dragenter as well as dragover, anywhere in the document, so a drag never reaches
 * the browser default (inserting a path into the textarea) and the overlay shows wherever it enters.
 */
for (const type of ['dragenter', 'dragover'] as const) document.addEventListener(type, event => {
  const types = [...(event.dataTransfer?.types ?? [])];
  if (!event.dataTransfer || !acceptsDrop(types)) return;
  event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
  if (type === 'dragenter') dropArea.dataset.drop = fromEditor(types) ? 'Drop to attach from VS Code' : 'Drop to attach files, folders or images';
  dropArea.classList.add('dropTarget');
});
document.addEventListener('dragleave', event => { if (!event.relatedTarget || !document.documentElement.contains(event.relatedTarget as Node)) endDrag(); });
document.addEventListener('dragend', endDrag);
document.addEventListener('drop', event => {
  if (!event.dataTransfer || !acceptsDrop([...event.dataTransfer.types])) return;
  event.preventDefault(); endDrag();
  acceptDrop(readDrop(event.dataTransfer));
});
document.addEventListener('click', event => {
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
  if (link) {
    event.preventDefault();
    // Local paths carry the target as written in the reply; the host resolves it against the workspace.
    if (link.dataset.file) post({ type: 'openFile', path: link.dataset.file });
    else if (/^https?:\/\//.test(link.href)) post({ type: 'openExternal', url: link.href });
  }
  closeMenus(); if (event.target !== input && !(event.target as HTMLElement).closest('#skillSuggestions')) { slashDismissed = true; renderSkillSuggestions(); }
  if (event.target !== input && !(event.target as HTMLElement).closest('#mentionSuggestions') && !$('mentionSuggestions').hidden) { mentionDismissed = true; renderMentions(); }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (closeSheet) { closeSheet(); return; }
  if (!view) return;
  const open = Object.values(menus).find(menu => !menu.hidden);
  if (open) { closeMenus(); (open.previousElementSibling as HTMLElement | null)?.focus(); return; }
  if (reading) { stopReading(); return; }
  if (live || speaking) { endLive(); return; }
  if (view.voice.phase !== 'idle') post({ type: 'cancelVoice' });
  else if (view.chat.busy) post({ type: 'stop' });
});
document.addEventListener('visibilitychange', () => { if (document.hidden && live) endLive(); });
window.addEventListener('pagehide', () => { speech.dispose(); recorder.cancel(); post({ type: 'cancelVoice' }); });

// ---- Browser microphone (used when system capture is not available) ----------------------

const recorder = new MicrophoneRecorder((_message, reason) => post({ type: 'captureFailed', reason: reason ?? 'capture' }));
async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
function capture(action: 'start' | 'stop' | 'cancel') {
  if (action === 'cancel') { recorder.cancel(); return; }
  if (action === 'start') { recorder.start().catch(error => post({ type: 'captureFailed', reason: captureErrorReason(error) })); return; }
  recorder.stop().then(async blob => post({ type: 'audio', base64: await toBase64(blob), mimeType: blob.type }))
    .catch(error => post({ type: 'captureFailed', reason: captureErrorReason(error) }));
}

// ---- Desktop: folder, picker and settings sheets -------------------------------------------

const modal = $('modal');
const sheet = modal?.querySelector<HTMLElement>('.sheet');
let closeSheet: (() => void) | undefined;
function openSheet(title: string, body: HTMLElement[], onClose: () => void) {
  if (!modal || !sheet) return;
  closeSheet?.();
  sheet.classList.toggle('connectionsSheet', title === 'Connections');
  sheet.classList.toggle('routinesSheet', title === 'Routines');
  sheet.classList.toggle('checkpointSheet', title === 'Review changes' || title === 'Code checkpoints');
  const returnFocus = document.activeElement as HTMLElement | null;
  const siblings = [...modal.parentElement!.children].filter(node => node !== modal) as HTMLElement[];
  const previous = siblings.map(node => node.inert);
  for (const node of siblings) node.inert = true;
  closeSheet = () => {
    exit(modal); modal.hidden = true; sheet.replaceChildren(); closeSheet = undefined;
    siblings.forEach((node, index) => { node.inert = previous[index]!; });
    onClose(); if (returnFocus?.isConnected) returnFocus.focus();
  };
  const close = element('button', 'icon', icon('x')); close.title = 'Close (Esc)'; close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => closeSheet?.());
  const head = element('div', 'sheetHead', `<strong id="sheetTitle">${escapeHtml(title)}</strong>`); head.append(close);
  sheet.replaceChildren(head, ...body);
  // Fade the scrim in place. Moving the whole viewport-sized overlay creates
  // scrollable overflow behind the dialog during its opening animation.
  modal.hidden = false; enter(modal); enter(sheet, true);
  queueMicrotask(() => { if (!sheet.contains(document.activeElement)) sheet.querySelector<HTMLElement>('button, input, select, summary, [tabindex="0"]')?.focus(); });
}
modal?.addEventListener('click', event => { if (event.target === modal) closeSheet?.(); });
modal?.addEventListener('keydown', event => {
  if (event.key !== 'Tab' || !sheet) return;
  const controls = [...sheet.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')]
    .filter(node => node.getClientRects().length > 0 && !node.closest('[hidden]'));
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
});

let awayView: AwayView | undefined;
let routinesView: RoutinesView | undefined;
/** A receipt's Catch-up button asks the workspace, which opens its Catch-up panel beside the chats. */
const postCatchup = (message: CatchupRequest) => vscode.postMessage(message);
let checkpointView: ReturnType<typeof checkpointReview> | undefined;
let accountState: AccountState | undefined;
let accountRows: Map<AgentId, { status: HTMLElement; login: HTMLButtonElement; logout: HTMLButtonElement; list: HTMLElement; painted: string }> | undefined;
let failoverToggles: { accounts: HTMLInputElement; providers: HTMLInputElement; order: HTMLElement } | undefined;
/** "agent:account" whose Remove waits for confirmation: removing deletes the sign-in Jarvis kept for it. */
let confirmingRemoval: string | undefined;
const accountTime = (at: number) => new Date(at).toDateString() === new Date().toDateString()
  ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
function accountButton(text: string, action: string, label: string, run: () => void, disabled = false, why = '') {
  const button = element('button', 'accountSignout') as HTMLButtonElement; button.textContent = text;
  button.dataset.action = action; button.setAttribute('aria-label', label); button.disabled = disabled; button.title = disabled ? why : '';
  button.addEventListener('click', run);
  return button;
}
/** One line per stored login: choose it, sign it in, or remove it. Names are user text, so they are set as text only. */
function paintAccountList(id: AgentId, list: HTMLElement, locked: boolean) {
  const items = view!.accounts?.[id]?.items ?? [];
  // Keep keyboard focus on the same action of the same account (or that account's line) across the rebuild.
  const focused = list.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
  const focusAccount = focused?.closest<HTMLElement>('.accountLine')?.dataset.account; const focusAction = focused?.dataset.action;
  const agent = AGENT_NAMES[id];
  list.replaceChildren(...items.map(item => {
    const line = element('div', 'accountLine'); line.dataset.account = item.id; line.setAttribute('role', 'listitem');
    line.classList.toggle('active', item.active); if (item.active) line.setAttribute('aria-current', 'true');
    const name = element('span', 'accountName'); name.textContent = item.label;
    const state = element('span', 'accountState');
    const waiting = accountState?.busy && accountState.agent === id && accountState.account === item.id;
    state.textContent = waiting ? (accountState!.action === 'logout' ? 'Signing out…' : 'Waiting for sign-in in your browser…')
      : item.outUntil ? `Out of quota until ${accountTime(item.outUntil)}${item.active ? '. Jarvis switches on the next request when another account is free.' : ''}`
      : !item.signedIn ? 'Needs a sign-in' : item.active ? 'In use for new requests' : 'Signed in, ready';
    state.classList.toggle('problem', !waiting && (!!item.outUntil || !item.signedIn));
    const actions = element('span', 'accountLineActions');
    const key = `${id}:${item.id}`;
    if (confirmingRemoval === key) {
      const question = element('span', 'accountConfirm'); question.textContent = 'Remove it and its sign-in?';
      actions.append(question,
        accountButton('Remove', 'confirm-remove', `Remove ${item.label} and its sign-in from Jarvis`, () => { confirmingRemoval = undefined; post({ type: 'account', agent: id, action: 'remove', account: item.id }); }),
        accountButton('Keep', 'keep', `Keep ${item.label}`, () => { confirmingRemoval = undefined; repaintAccountLists(); list.querySelector<HTMLElement>(`[data-account="${item.id}"] [data-action="remove"]`)?.focus(); }));
    } else {
      if (!item.active) actions.append(accountButton('Use', 'use', `Use ${item.label} for new ${agent} requests`, () => post({ type: 'account', agent: id, action: 'use', account: item.id })));
      if (!item.signedIn) actions.append(accountButton('Sign in', 'login', `Sign in to ${agent} as ${item.label}`, () => post({ type: 'account', agent: id, action: 'login', account: item.id }),
        locked, 'Stop active work before signing in.'));
      if (!item.main && !item.active) actions.append(accountButton('Remove', 'remove', `Remove ${item.label}`, () => {
        confirmingRemoval = key; repaintAccountLists(); list.querySelector<HTMLElement>(`[data-account="${item.id}"] [data-action="keep"]`)?.focus();
      }));
    }
    const who = element('span', 'accountWho'); who.append(name, state);
    line.append(who, actions);
    return line;
  }));
  if (focusAccount) {
    const line = list.querySelector<HTMLElement>(`[data-account="${focusAccount}"]`);
    (line?.querySelector<HTMLElement>(`[data-action="${focusAction}"]`) ?? line?.querySelector<HTMLElement>('button') ?? list.querySelector<HTMLElement>('.accountLine.active button'))?.focus();
  }
}
function repaintAccountLists() { if (accountRows) for (const row of accountRows.values()) row.painted = ''; paintAccounts(); }
let accountNotice: HTMLElement | undefined;
let accountBrowser: HTMLButtonElement | undefined;
let accountCancel: HTMLButtonElement | undefined;
function paintAccounts() {
  if (!accountRows || !view) return;
  const workRunning = view.chat.busy || !!view.chat.queue?.length && !view.chat.queuePaused;
  for (const [id, row] of accountRows) {
    const state = view.agents[id];
    row.status.textContent = accountState?.busy && accountState.agent === id ? (accountState.action === 'login' ? 'Waiting for sign-in…' : 'Signing out…')
      : state.ready ? state.connection || 'Connected' : state.problem || 'Not connected';
    row.status.classList.toggle('connected', state.ready);
    row.login.disabled = row.logout.disabled = !!accountState?.busy || workRunning;
    row.login.title = row.logout.title = workRunning ? 'Stop active work before changing accounts.'
      : accountState?.busy ? 'Finish or cancel the current account change first.' : '';
    row.logout.hidden = !state.ready;
    row.login.textContent = state.ready ? 'Sign in again' : 'Sign in';
    // Rebuild the account lines only when they change, so focus survives the frequent view updates of a running chat.
    const painted = JSON.stringify([view.accounts?.[id], workRunning || !!accountState?.busy, accountState?.busy && accountState.agent === id ? accountState.account : '', confirmingRemoval]);
    if (painted !== row.painted) { row.painted = painted; paintAccountList(id, row.list, workRunning || !!accountState?.busy); }
  }
  if (failoverToggles && view.failover) {
    failoverToggles.accounts.checked = view.failover.accounts; failoverToggles.providers.checked = view.failover.providers;
    failoverToggles.order.textContent = view.failover.order.length ? `Order: ${view.failover.order.map(id => AGENT_NAMES[id]).join(' → ')}. Change it with the "Provider order on usage limit" setting.` : 'No agents are listed in the "Provider order on usage limit" setting.';
  }
  if (accountNotice) {
    accountNotice.textContent = accountState?.error || accountState?.message || (accountState?.busy ? 'Complete sign-in in your browser. You can close this sheet and return here.'
      : accountState?.action === 'logout' ? `${AGENT_NAMES[accountState.agent]} signed out.` : accountState?.action === 'login' ? `${AGENT_NAMES[accountState.agent]} sign-in completed.`
      : 'Accounts are shared with your installed agents and all open chats. Add a second Claude or Codex account to switch between them without signing out. A running request keeps its account until it ends.');
    accountNotice.classList.toggle('problem', !!accountState?.error);
  }
  if (accountBrowser) accountBrowser.hidden = !accountState?.busy || !accountState.url;
  if (accountCancel) accountCancel.hidden = !accountState?.busy || accountState.action !== 'login';
}
function showAccounts() {
  const body = element('div', 'accounts');
  accountRows = new Map(); confirmingRemoval = undefined;
  for (const id of AGENT_IDS) {
    const row = element('section', 'accountRow'); row.dataset.provider = id; row.setAttribute('aria-label', AGENT_NAMES[id]);
    const mark = element('span', 'accountMark', icon(id === 'antigravity' ? 'sparkle' : id === 'codex' ? 'terminal' : 'bot'));
    const info = element('div', 'accountInfo'); const status = element('p', 'accountStatus');
    info.append(element('strong', '', AGENT_NAMES[id]), status);
    const actions = element('div', 'accountActions');
    const login = element('button', 'secondary') as HTMLButtonElement;
    const logout = element('button', 'accountSignout', 'Sign out') as HTMLButtonElement;
    login.dataset.login = id; logout.dataset.logout = id;
    login.addEventListener('click', () => post({ type: 'account', agent: id, action: 'login' }));
    logout.addEventListener('click', () => post({ type: 'account', agent: id, action: 'logout' }));
    actions.append(login, logout); row.append(mark, info, actions);
    const list = element('div', 'accountList'); list.setAttribute('role', 'list'); list.setAttribute('aria-label', `${AGENT_NAMES[id]} accounts`);
    if (view?.accounts?.[id]?.multiple) {
      const add = element('form', 'accountAdd') as HTMLFormElement; add.noValidate = true;
      const input = document.createElement('input'); input.maxLength = 40; input.placeholder = 'Account name, for example Work';
      input.setAttribute('aria-label', `Name for another ${AGENT_NAMES[id]} account`); input.autocomplete = 'off';
      const problem = element('p', 'accountAddProblem'); problem.id = `accountAddProblem-${id}`; problem.setAttribute('aria-live', 'polite');
      input.setAttribute('aria-describedby', problem.id);
      const submit = element('button', 'secondary', 'Add account') as HTMLButtonElement; submit.type = 'submit';
      const invalid = (text: string) => { problem.textContent = text; input.setAttribute('aria-invalid', String(!!text)); };
      input.addEventListener('input', () => invalid(''));
      add.addEventListener('submit', event => {
        event.preventDefault();
        const name = input.value.replace(/\s+/g, ' ').trim();
        if (!name) { invalid('Enter a name for the account, for example Work.'); input.focus(); return; }
        if (view?.accounts?.[id]?.items.some(item => item.label.toLowerCase() === name.toLowerCase())) { invalid(`An account named "${name}" already exists.`); input.focus(); return; }
        invalid(''); post({ type: 'account', agent: id, action: 'add', label: name }); input.value = '';
      });
      add.append(input, submit, problem); row.append(list, add);
    } else {
      const note = element('p', 'accountNote'); note.textContent = 'One login: this CLI cannot keep several sign-ins apart, so Jarvis uses the one it has.';
      row.append(note);
    }
    body.append(row); accountRows.set(id, { status, login, logout, list, painted: '' });
  }
  const failover = element('section', 'accountFailover'); failover.setAttribute('aria-labelledby', 'accountFailoverTitle');
  const heading = element('strong'); heading.id = 'accountFailoverTitle'; heading.textContent = 'When a usage limit is reached'; failover.append(heading);
  const toggle = (text: string) => {
    const label = element('label', 'toggle', '<input type="checkbox"><span class="switch" aria-hidden="true"></span>');
    const caption = element('span'); caption.textContent = text; label.append(caption);
    return { label, box: label.querySelector('input')! };
  };
  const switchAccounts = toggle('Continue on another signed-in account of the same agent');
  const switchProviders = toggle('Then continue on the next agent, which takes over with a summary of the chat');
  const order = element('p', 'accountNote');
  const changed = () => post({ type: 'failover', accounts: switchAccounts.box.checked, providers: switchProviders.box.checked });
  switchAccounts.box.addEventListener('change', changed); switchProviders.box.addEventListener('change', changed);
  failover.append(switchAccounts.label, switchProviders.label, order); body.append(failover);
  failoverToggles = { accounts: switchAccounts.box, providers: switchProviders.box, order };
  accountNotice = element('p', 'accountNotice'); accountNotice.setAttribute('role', 'status');
  accountBrowser = element('button', 'primary', 'Continue in browser') as HTMLButtonElement;
  accountBrowser.addEventListener('click', () => { if (accountState?.url) post({ type: 'openExternal', url: accountState.url }); });
  accountCancel = element('button', 'secondary', 'Cancel sign-in') as HTMLButtonElement;
  accountCancel.addEventListener('click', () => { if (accountState) post({ type: 'account', agent: accountState.agent, action: 'cancel' }); });
  const actions = element('div', 'accountFooter'); actions.append(accountCancel, accountBrowser);
  // The status line sits above the accounts, where the result of a click is seen without scrolling.
  body.prepend(accountNotice); body.append(actions);
  const trigger = $('connection');
  openSheet('Accounts', [body], () => { accountRows = undefined; failoverToggles = undefined; confirmingRemoval = undefined; trigger.setAttribute('aria-expanded', 'false'); });
  trigger.setAttribute('aria-expanded', 'true'); paintAccounts();
}
$('connection').addEventListener('click', showAccounts);
$('usageBoardButton').addEventListener('click', showUsageBoard);
// The quota meters open the full board too: that is where people look for usage.
$('usage').addEventListener('click', event => { if (!(event.target as HTMLElement).closest('button')) showUsageBoard(); });
document.querySelector('.agents')!.addEventListener('keydown', event => {
  const key = (event as KeyboardEvent).key;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('.agents button:not(:disabled)')];
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = key === 'Home' ? buttons[0] : key === 'End' ? buttons.at(-1) : buttons[(at + (key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length];
  event.preventDefault(); next?.focus(); next?.click();
});

const blankCatalog = (): AgentCatalog => ({ skills: [], models: [], providers: [] });
const activeCatalog = () => view?.composer?.catalogs[view.chat.agent] ?? blankCatalog();
function matchesSelectedSkill(text: string): boolean {
  const skill = activeCatalog().skills.find(item => item.id === selectedSkill);
  return !!skill && /^\/([^\s]+)(?:\s|$)/.exec(text.trimStart())?.[1] === skill.name;
}
/** Where a skill comes from: this CLI loads it, or Jarvis supplies it from the shared folders; dots show which agents load it natively. */
function skillOrigin(skill: SkillChoice): string {
  const dots = AGENT_IDS.map(id => `<i class="skillAgent${skill.agents?.includes(id) ? ' on' : ''}" data-provider="${id}" title="${AGENT_NAMES[id]}${skill.agents?.includes(id) ? ' loads it' : ' gets it from Jarvis'}"></i>`).join('');
  return `<span class="skillOrigin ${skill.shared ? 'shared' : 'native'}">${skill.shared ? 'shared by Jarvis' : 'native'}<span class="skillAgents">${dots}</span></span>`;
}
function renderSkillSuggestions() {
  const popup = $('skillSuggestions');
  const prefix = /^\s*\/([^\s/]*)$/.exec(input.value.slice(0, input.selectionStart ?? input.value.length));
  const open = !!prefix && !slashDismissed;
  visible(popup, open); input.setAttribute('aria-expanded', String(open));
  input.removeAttribute('aria-activedescendant');
  if (!open) { popup.replaceChildren(); matches = []; return; }
  matches = activeCatalog().skills.filter(skill => `${skill.name} ${skill.description}`.toLowerCase().includes((prefix[1] ?? '').toLowerCase()));
  skillIndex = Math.max(0, Math.min(skillIndex, matches.length - 1));
  popup.replaceChildren(...matches.map((skill, index) => {
    const button = element('button', 'skillOption', `<strong>/${escapeHtml(skill.name)}${skillOrigin(skill)}</strong><small>${escapeHtml(skill.description)}</small>`);
    button.id = `skill-option-${index}`; button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(index === skillIndex));
    button.title = skill.path ?? skill.scope ?? skill.description;
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => useSkill(skill)); return button;
  }));
  if (!matches.length) popup.append(element('p', 'pickEmpty', escapeHtml(view?.composer?.loading ? 'Loading skills from your CLI…' : activeCatalog().problem || 'No matching skills. Use Skills to refresh discovery.')));
  if (matches[skillIndex]) {
    input.setAttribute('aria-activedescendant', `skill-option-${skillIndex}`);
    popup.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }
}
function useSkill(skill: SkillChoice) {
  const end = input.selectionStart ?? input.value.length;
  const prefix = /^\s*\/[^\s/]*$/.test(input.value.slice(0, end));
  input.value = prefix ? `/${skill.name} ${input.value.slice(end).trimStart()}` : `/${skill.name} ${input.value.replace(/^\s*\/[^\s]*\s*/, '')}`;
  selectedSkill = skill.id; slashDismissed = true; closeSheet?.(); input.focus();
  input.setSelectionRange(input.value.length, input.value.length); resize(); renderSkillSuggestions(); persist();
}
// ---- Editor context: suggestions and @-mentions (VS Code only) -----------------------------------------------------
// Only names travel to the view. The host reads a file, a diff or terminal output only once the user attaches it, and
// every attachment shows as a chip that can be opened and removed before sending.

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1) || path;
function attachContext(ref: ContextRef) { post({ type: 'attachContext', refs: [ref] }); }

/** Ghost chips for what the editor shows right now: the file, the selection, its problems. Clicking one attaches it. */
function renderContextSuggestions() {
  const row = $('contextSuggestions');
  const context = editorContext;
  const attached = view?.chat.attachments.map(item => item.label) ?? [];
  const items: { label: string; title: string; glyph: keyof typeof icons; ref: ContextRef }[] = [];
  if (context && view?.workspace) {
    if (context.active && !attached.includes(context.active.label)) items.push({ label: baseName(context.active.label), title: `Add ${context.active.label}`, glyph: 'file', ref: { kind: 'uri', uri: context.active.uri } });
    if (context.selection && !attached.some(label => label.endsWith(context.selection!.label))) items.push({ label: context.selection.label, title: `Add the selected code (${context.selection.label})`, glyph: 'diff', ref: { kind: 'selection' } });
    if (context.problems.file) items.push({ label: `${context.problems.file} ${context.problems.file === 1 ? 'problem' : 'problems'}`, title: 'Add the errors and warnings VS Code reports in this file', glyph: 'alert', ref: { kind: 'problems', scope: 'file' } });
  }
  const key = JSON.stringify(items.map(item => [item.label, item.title]));
  if (row.dataset.key === key) return;
  row.dataset.key = key;
  visible(row, items.length > 0, false);
  row.replaceChildren(...items.map(item => {
    const button = element('button', 'contextChip', `${icon('plus')}<span>${escapeHtml(item.label)}</span>`);
    button.title = `${item.title}. Nothing is sent until you add it.`; button.setAttribute('aria-label', item.title);
    button.addEventListener('mousedown', event => event.preventDefault()); // Keeps the caret in the composer.
    button.addEventListener('click', () => attachContext(item.ref));
    return button;
  }));
}

/** The @word being typed at the caret, if any. */
const mentionToken = () => /(?:^|\s)@([^\s@]*)$/.exec(input.value.slice(0, input.selectionStart ?? input.value.length));
const contextGlyph: Record<ContextRef['kind'], keyof typeof icons> = { uri: 'file', selection: 'diff', symbol: 'list', problems: 'alert', tabs: 'layers', git: 'diff', terminal: 'terminal' };
/** Context offered by name, matched like any other item. */
function mentionCategories(context: EditorSuggestions): MentionItem[] {
  const count = (value: number) => value ? ` · ${value}` : '';
  return [
    ...(context.selection ? [{ kind: 'context' as const, label: 'selection', detail: `Selected code · ${context.selection.label}`, ref: { kind: 'selection' as const } }] : []),
    ...(context.active ? [{ kind: 'context' as const, label: 'problems', detail: `Problems in ${context.active.label}${count(context.problems.file)}`, ref: { kind: 'problems' as const, scope: 'file' as const } }] : []),
    { kind: 'context', label: 'workspace-problems', detail: `All errors and warnings${count(context.problems.workspace)}`, ref: { kind: 'problems', scope: 'workspace' } },
    { kind: 'context', label: 'tabs', detail: 'The list of open editor tabs', ref: { kind: 'tabs' } },
    ...(context.git ? [{ kind: 'context' as const, label: 'git', detail: 'Uncommitted changes (git diff)', ref: { kind: 'git' as const } }] : []),
    ...(context.terminal ? [{ kind: 'context' as const, label: 'terminal', detail: `Last terminal command · ${context.terminal.label}`, ref: { kind: 'terminal' as const } }] : []),
  ];
}
let mentionPosted = { seq: 0, query: '' };
/** Asks the host for files, folders and symbols matching the query, once typing pauses. */
function searchMentions() {
  const query = editorContext ? mentionToken()?.[1] ?? '' : '';
  if (query === mentionQuery) return;
  mentionQuery = query; clearTimeout(mentionTimer);
  if (query) mentionTimer = setTimeout(() => { mentionPosted = { seq: ++mentionSeq, query }; post({ type: 'mention', query, seq: mentionPosted.seq }); }, 120);
}
function renderMentions() {
  const popup = $('mentionSuggestions');
  const token = editorContext && view?.workspace ? mentionToken() : null;
  const open = !!token && !mentionDismissed;
  visible(popup, open);
  input.removeAttribute('aria-activedescendant');
  if (!open) {
    popup.replaceChildren(); mentionMatches = [];
    input.setAttribute('aria-controls', 'skillSuggestions'); input.setAttribute('aria-expanded', String(!$('skillSuggestions').hidden)); return;
  }
  input.setAttribute('aria-controls', 'mentionSuggestions'); input.setAttribute('aria-expanded', 'true');
  const query = token[1] ?? '';
  const context = editorContext!;
  const tabs: MentionItem[] = [...(context.active ? [context.active] : []), ...context.tabs]
    .map(tab => ({ kind: 'tab', label: baseName(tab.label), detail: `Open tab · ${tab.label}`, ref: { kind: 'uri', uri: tab.uri } }));
  const local = [...mentionCategories(context), ...tabs].filter(item => `${item.label} ${item.detail ?? ''}`.toLowerCase().includes(query.toLowerCase()));
  const shown = new Set(local.flatMap(item => item.ref.kind === 'uri' ? [item.ref.uri] : []));
  const host = query && mentionHost.query === query ? mentionHost.items.filter(item => item.ref.kind !== 'uri' || !shown.has(item.ref.uri)) : [];
  mentionMatches = [...local.slice(0, query ? 8 : 14), ...host].slice(0, 30);
  mentionIndex = Math.max(0, Math.min(mentionIndex, mentionMatches.length - 1));
  popup.replaceChildren(...mentionMatches.map((item, index) => {
    const glyph = item.kind === 'folder' ? 'folder' : item.kind === 'symbol' ? 'list' : contextGlyph[item.ref.kind];
    const button = element('button', 'skillOption mentionOption', `<strong>${icon(glyph)}<span>@${escapeHtml(item.label)}</span></strong>${item.detail ? `<small>${escapeHtml(item.detail)}</small>` : ''}`);
    button.id = `mention-option-${index}`; button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(index === mentionIndex));
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => useMention(item)); return button;
  }));
  if (query && mentionHost.query !== query) popup.append(element('p', 'pickEmpty', 'Searching files and symbols…'));
  else if (!mentionMatches.length) popup.append(element('p', 'pickEmpty', 'No matching files, symbols or tabs.'));
  if (mentionMatches[mentionIndex]) {
    input.setAttribute('aria-activedescendant', `mention-option-${mentionIndex}`);
    popup.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }
}
/** Replaces the typed @word with the chosen name, and attaches it as a visible, removable chip. */
function useMention(item: MentionItem) {
  const token = mentionToken();
  if (!token) return;
  const end = input.selectionStart ?? input.value.length;
  input.setRangeText(`@${item.label.replace(/\s+/g, '-')} `, end - (token[1] ?? '').length - 1, end, 'end');
  mentionDismissed = true; mentionQuery = ''; resize(); persist(); renderMentions(); input.focus();
  attachContext(item.ref);
}

let skillBrowser: { filter: HTMLInputElement; list: HTMLElement; status: HTMLElement; key?: string } | undefined;
function renderSkillBrowser() {
  if (!skillBrowser) return;
  const browser = skillBrowser;
  const catalog = activeCatalog();
  const key = JSON.stringify([catalog, view?.composer?.loading, browser.filter.value]);
  if (key === browser.key) return;
  browser.key = key;
  const skills = catalog.skills.filter(skill => `${skill.name} ${skill.description}`.toLowerCase().includes(browser.filter.value.toLowerCase()));
  browser.list.replaceChildren(...skills.map(skill => {
    const button = element('button', 'skillOption', `<strong>/${escapeHtml(skill.name)}${skillOrigin(skill)}</strong><small>${escapeHtml(skill.description)}</small><small>${escapeHtml(skill.path ?? skill.scope ?? '')}</small>`);
    button.title = skill.path ?? skill.description; button.addEventListener('click', () => useSkill(skill)); return button;
  }));
  const shared = catalog.skills.filter(skill => skill.shared).length;
  browser.status.textContent = view?.composer?.loading ? 'Loading skills from your CLI…' : catalog.problem || (skills.length
    ? `${catalog.skills.length - shared} native to ${label()}${shared ? `, ${shared} shared by Jarvis from your skill folders` : ''}. Every listed skill works here.` : 'No skills reported by this CLI.');
}
function showSkills() {
  const filter = document.createElement('input'); filter.className = 'pickFilter'; filter.placeholder = 'Search available skills'; filter.setAttribute('aria-label', 'Search skills');
  const list = element('div', 'pickList'); const status = element('p', 'pickEmpty');
  const refresh = element('button', 'secondary', 'Refresh from CLI'); refresh.addEventListener('click', () => post({ type: 'refreshCatalog' }));
  const actions = element('div', 'historyActions'); actions.append(refresh);
  openSheet(`${label()} skills`, [actions, filter, list, status], () => { skillBrowser = undefined; $('skillsButton').setAttribute('aria-expanded', 'false'); });
  $('skillsButton').setAttribute('aria-expanded', 'true');
  skillBrowser = { filter, list, status }; filter.addEventListener('input', renderSkillBrowser); renderSkillBrowser(); filter.focus();
}
function renderComposerOptions() {
  const execution = view?.composer?.execution[view.chat.agent];
  $('skillsLabel').textContent = `Skills${view?.composer ? ` (${activeCatalog().skills.length})` : ''}`;
  const chosen = execution?.model ? findModel(activeCatalog(), execution.model) : undefined;
  // The effort reads as part of the model ("Gemini 4 Neon · High"), the way people say it.
  const modelName = `${chosen?.label || execution?.model || cliDefaultLabel(activeCatalog(), execution?.provider)}${execution?.effort ? ` · ${effortLabel(execution.effort)}` : ''}`;
  $('runModelLabel').textContent = `Model: ${modelName}`;
  $('runModelButton').title = `Change ${label()} model for this chat: ${modelName}`;
  $('runModelButton').setAttribute('aria-label', `Change ${label()} model: ${modelName}`);
  $('effortLabel').textContent = `Effort: ${execution?.effort ? effortLabel(execution.effort) : 'default'}`;
  const efforts = execution?.provider && execution.provider !== activeCatalog().defaultProvider ? [] : modelEfforts(activeCatalog(), execution?.model ?? '');
  ($('effortButton') as HTMLButtonElement).disabled = !efforts.length;
  for (const id of ['skillsButton', 'runModelButton', 'enhancerModelButton']) ($<HTMLButtonElement>(id)).disabled = !view?.workspace;
  $('enhancerModelButton').title = `Prompt enhancement: ${view?.refine.by ?? 'CLI default'}`;
  $('enhancerModelLabel').textContent = view?.refine.by ? `Now: ${view.refine.by}` : 'Who rewrites your prompt before sending.';
  renderSkillSuggestions(); renderSkillBrowser();
}
/** GPT models offered on the Antigravity tab run on Codex when its CLI catalog lists none. */
const VIA_CODEX = 'codex:';
/** Model options, in sections when the CLI reports several families (Gemini, Claude, GPT; Latest and Pinned versions). */
function fillModels(control: HTMLSelectElement, items: (Pick<ModelChoice, 'id' | 'label'> & { group?: string })[], extra?: { label: string; items: { id: string; label: string }[] }) {
  const option = (item: { id: string; label: string }) => { const node = document.createElement('option'); node.value = item.id; node.textContent = item.label; return node; };
  const groups = [...new Set(items.filter(item => item.id && item.group).map(item => item.group!))];
  const nodes: HTMLElement[] = [];
  if (groups.length < 2 && !extra?.items.length) nodes.push(...items.map(option));
  else {
    nodes.push(...items.filter(item => !item.id || !item.group).map(option));
    for (const group of groups) {
      const node = document.createElement('optgroup'); node.label = group;
      node.append(...items.filter(item => item.id && item.group === group).map(option)); nodes.push(node);
    }
  }
  if (extra?.items.length) { const node = document.createElement('optgroup'); node.label = extra.label; node.append(...extra.items.map(option)); nodes.push(node); }
  control.replaceChildren(...nodes);
}
function showModelOptions(enhancer = false, focusEffort = false) {
  if (!view) return;
  const body = element('div', 'settings modelOptions');
  const select = (title: string, name: string) => {
    const block = element('label', 'composerField'); block.append(element('span', '', escapeHtml(title)));
    const control = document.createElement('select'); control.setAttribute('aria-label', title); control.id = name; block.append(control); body.append(block); return control;
  };
  const fill = (control: HTMLSelectElement, items: { id: string; label: string }[]) => control.replaceChildren(...items.map(item => {
    const option = document.createElement('option'); option.value = item.id; option.textContent = item.label; return option;
  }));
  const agent = select(enhancer ? 'Enhancement agent' : 'Execution agent', 'optionAgent');
  fill(agent, [...(enhancer ? [{ id: 'same', label: 'Same as execution agent' }] : []), ...AGENT_IDS.filter(id => !enhancer || id !== 'antigravity').map(id => ({ id, label: AGENT_NAMES[id] }))]);
  agent.value = enhancer ? view.composer?.enhance.agent ?? 'claude' : view.chat.agent;
  agent.disabled = !enhancer && (view.chat.busy || !!view.chat.queue?.length);
  const provider = select('Provider', 'optionProvider');
  const providerBlock = provider.parentElement!;
  const modelBlock = element('label', 'composerField'); modelBlock.append(element('span', '', 'Model'));
  const model = document.createElement('select'); model.id = 'optionModel'; model.setAttribute('aria-label', 'Model');
  modelBlock.append(model); body.append(modelBlock);
  const hint = element('p', 'modelHint'); hint.setAttribute('aria-live', 'polite'); body.append(hint);
  // Retain the existing custom-provider escape hatch, while ordinary selection needs no typed IDs.
  const custom = document.createElement('input'); custom.id = 'optionCustomModel'; custom.setAttribute('aria-label', 'Configured model ID'); custom.placeholder = 'Model ID configured in your provider';
  const customBlock = element('label', 'composerField'); customBlock.hidden = true;
  customBlock.append(element('span', '', 'Configured model ID'), custom);
  const customToggle = element('button', 'customModelToggle', 'Use a configured model ID');
  customToggle.setAttribute('type', 'button'); customToggle.setAttribute('aria-expanded', 'false'); customToggle.setAttribute('aria-controls', custom.id);
  if (!enhancer) body.append(customToggle, customBlock);
  let useCustom = false;
  const selectedModel = () => useCustom ? custom.value.trim() : model.value;
  const effort = enhancer ? undefined : select('Reasoning effort', 'optionEffort');
  const note = element('p', 'optionNote'); body.append(note);
  const effectiveAgent = () => (agent.value === 'same' ? view!.chat.agent : agent.value) as AgentId;
  const routesToCodex = () => !enhancer && !useCustom && effectiveAgent() === 'antigravity' && selectedModel().startsWith(VIA_CODEX);
  /** The agent and model a choice really runs on: a GPT entry on the Antigravity tab runs on Codex. */
  const target = (): { agent: AgentId; model: string } => routesToCodex() ? { agent: 'codex', model: selectedModel().slice(VIA_CODEX.length) } : { agent: effectiveAgent(), model: selectedModel() };
  const catalogOf = (id: AgentId) => view?.composer?.catalogs[id] ?? blankCatalog();
  const viaCodex = () => !enhancer && !view!.chat.busy && effectiveAgent() === 'antigravity' && !catalogOf('antigravity').models.some(item => item.group === 'GPT')
    ? { label: 'GPT · runs on Codex', items: catalogOf('codex').models.map(item => ({ id: VIA_CODEX + item.id, label: `${item.label} · via Codex` })) } : undefined;
  const enhancerDefault = (id: AgentId, catalog: AgentCatalog) => {
    if (id !== 'claude') return cliDefaultLabel(catalog, provider.value);
    const sonnet = findModel(catalog, 'sonnet')?.label;
    return `Default (${sonnet || 'Sonnet'})`;
  };
  const updateModelChoices = () => {
    const catalog = catalogOf(effectiveAgent());
    const savedModel = model.value;
    fillModels(model, modelChoices(catalog, savedModel.startsWith(VIA_CODEX) ? '' : savedModel, provider.value, enhancer ? enhancerDefault(effectiveAgent(), catalog) : undefined), viaCodex());
    model.value = savedModel;
  };
  /** One line under the model: which plan limit it draws on and how much is left, or why GPT runs on Codex. */
  const updateHint = () => {
    const chosen = target(); const catalog = catalogOf(chosen.agent);
    const found = findModel(catalog, chosen.model || catalog.defaultModel || '');
    const parts: string[] = [];
    if (routesToCodex()) parts.push('Your Antigravity CLI reports no GPT models. This runs on Codex with your ChatGPT login. Saving switches this chat to Codex and carries the conversation over.');
    if (found?.quota) {
      const windows = (view?.agents[chosen.agent].usage?.windows ?? []).filter(window => window.label.toLowerCase().startsWith(found.quota!.toLowerCase()));
      parts.push(`Uses the “${found.quota}” limit${windows.length ? ': ' + windows.map(window => `${window.label.slice(found.quota!.length).replace(/^\s*·\s*/, '')} ${Math.round(window.usedPercent)}% used`).join(', ') : ''}.`);
    }
    if (found && found.efforts.length) parts.push(`${found.label} thinks at ${found.efforts.map(item => effortLabel(item).toLowerCase()).join(', ')}${found.defaultEffort ? `; CLI default ${effortLabel(found.defaultEffort).toLowerCase()}` : ''}.`);
    hint.textContent = parts.join(' '); hint.hidden = !parts.length;
  };
  const updateEffort = (value = '') => {
    if (!effort) { updateHint(); return; }
    const chosen = target(); const catalog = catalogOf(chosen.agent);
    const values = !routesToCodex() && provider.value && provider.value !== catalog.defaultProvider ? [] : modelEfforts(catalog, chosen.model);
    const fallback = findModel(catalog, chosen.model || catalog.defaultModel || '')?.defaultEffort;
    fill(effort, [{ id: '', label: fallback ? `Default (${effortLabel(fallback)})` : 'Default' }, ...values.map(id => ({ id, label: effortLabel(id) }))]);
    effort.value = values.includes(value as Effort) ? value : ''; effort.disabled = !values.length;
    updateHint();
  };
  const update = (initial = false) => {
    const id = effectiveAgent(); const catalog = catalogOf(id);
    const config = enhancer ? view?.composer?.enhance : view?.composer?.execution[id];
    fill(provider, [{ id: '', label: id === 'claude' ? 'Configured Claude provider' : 'CLI default provider' }, ...(id === 'codex' ? catalog.providers : [])]);
    const restore = initial || !enhancer;
    provider.value = restore ? config?.provider ?? '' : ''; provider.disabled = id !== 'codex';
    // Only Codex can choose a provider here; the others show where their provider comes from in the note.
    providerBlock.hidden = id !== 'codex' || !catalog.providers.length && !provider.value;
    useCustom = false; customBlock.hidden = true; model.disabled = false;
    customToggle.textContent = 'Use a configured model ID'; customToggle.setAttribute('aria-expanded', 'false');
    fillModels(model, modelChoices(catalog, restore ? config?.model ?? '' : '', provider.value, enhancer ? enhancerDefault(id, catalog) : undefined), viaCodex());
    model.value = restore ? config?.model ?? '' : '';
    updateModelChoices();
    note.textContent = enhancer ? 'Choose a model reported by the selected CLI. Previously saved model IDs remain selectable. Same as execution agent follows the agent while keeping these enhancement settings.'
      : `${id === 'claude' ? 'Models from your installed Claude Code; Latest follows each family’s newest release.' : id === 'antigravity' ? 'Models from your Antigravity CLI, one entry per model: its thinking level is the reasoning effort.' : 'Models from your Codex CLI’s startup provider.'} Applies to new requests in this chat; active and already queued requests keep their model.`;
    if (!enhancer && provider.value && provider.value !== catalog.defaultProvider) note.textContent += ' This provider’s model list is unavailable; choose a saved model or enter its configured ID.';
    if (view?.composer?.loading) note.textContent += ' Refreshing CLI catalogs…';
    if (catalog.problem) note.textContent += ` ${catalog.problem}`;
    updateEffort(!enhancer ? view?.composer?.execution[id].effort : '');
  };
  customToggle.addEventListener('click', () => {
    useCustom = !useCustom; customBlock.hidden = !useCustom; model.disabled = useCustom;
    customToggle.setAttribute('aria-expanded', String(useCustom)); customToggle.textContent = useCustom ? 'Choose from CLI models' : 'Use a configured model ID';
    if (useCustom) custom.value = model.value.startsWith(VIA_CODEX) ? '' : model.value;
    updateEffort(effort?.value); (useCustom ? custom : model).focus();
  });
  agent.addEventListener('change', () => update()); model.addEventListener('change', () => updateEffort(effort?.value)); custom.addEventListener('input', () => updateEffort(effort?.value));
  provider.addEventListener('change', () => { model.value = ''; custom.value = ''; updateModelChoices(); updateEffort(); });
  update(true);
  const save = element('button', 'primary', 'Save'); save.id = 'saveModelOptions';
  save.addEventListener('click', () => {
    if (enhancer) post({ type: 'enhancerOptions', agent: agent.value as AgentId | 'same', provider: provider.value, model: model.value.trim() });
    else {
      const chosen = target();
      post({ type: 'executionOptions', agent: chosen.agent, model: chosen.model, provider: chosen.agent === 'codex' && chosen.agent === effectiveAgent() ? provider.value : '', effort: (effort?.value ?? '') as Effort | '', ...(chosen.agent !== view!.chat.agent ? { activate: true } : {}) });
    }
    closeSheet?.();
  });
  const refresh = element('button', 'secondary', 'Refresh CLI catalogs'); refresh.addEventListener('click', () => { closeSheet?.(); post({ type: 'refreshCatalog' }); });
  const actions = element('div', 'settingButtons'); actions.append(refresh, save); body.append(actions);
  const trigger = $(enhancer ? 'enhancerModelButton' : focusEffort ? 'effortButton' : 'runModelButton');
  openSheet(enhancer ? 'Enhancement model' : 'Model for this chat', [body], () => { trigger.setAttribute('aria-expanded', 'false'); input.focus(); });
  trigger.setAttribute('aria-expanded', 'true');
  if (focusEffort) effort?.focus(); else model.focus();
}
$('skillsButton').addEventListener('click', showSkills);
$('checkpointsButton').addEventListener('click', () => post({ type: 'checkpoints' }));
let mcpView:McpView|undefined;
function showMcp(){ const current=new McpView(message=>post(message),view?.chat.agent??'claude'); openSheet('Tool connections (MCP)',[current.body],()=>{current.close();if(mcpView===current)mcpView=undefined;});mcpView=current; }
$('mcpButton').addEventListener('click',showMcp);
let previewStatus: HTMLElement | undefined;
let previewOpen = false;
let previewUrl = 'http://localhost:3000';
function showBrowserPreview() {
  const body = element('div', 'checkpointBody');
  body.append(element('p', '', 'Open an isolated Chrome/Chromium window for a loopback development server. Your personal browser profile is not used. Select an element or attach captured errors/screenshots from its Jarvis toolbar; context stays in this chat until you send it.'));
  const label = element('label', '', 'Development URL');
  const url = element('input', '') as HTMLInputElement; url.type = 'url'; url.className='previewUrlInput'; url.value = previewUrl; url.setAttribute('aria-label','Development URL'); label.append(url);
  const open = element('button', 'secondary', 'Open preview'); open.addEventListener('click', () => post({type:'browserPreview',action:'open',url:url.value}));
  const close = element('button', 'secondary', 'Close preview'); close.addEventListener('click', () => post({type:'browserPreview',action:'close'}));
  previewStatus = element('p', '', previewOpen ? 'Preview open: '+previewUrl : 'Preview closed.');
  body.append(label,open,close,previewStatus);openSheet('Browser preview',[body],()=>{previewStatus=undefined;});
}
$('browserPreviewButton').addEventListener('click', showBrowserPreview);
let lastCheckpoint: string | undefined;
$('reviewChanges').addEventListener('click', () => { if (lastCheckpoint) post({ type: 'checkpoints', id: lastCheckpoint }); });
$('runModelButton').addEventListener('click', () => showModelOptions());
$('enhancerModelButton').addEventListener('click', () => showModelOptions(true));
$('effortButton').addEventListener('click', () => showModelOptions(false, true));


function showHistory(message: Extract<HostMessage, { type: 'history' }>) {
  const actions = element('div', 'historyActions');
  for (const [title, action] of [
    ['Import chat file…', () => post({ type: 'importHistory' })],
    ['From Claude…', () => { closeSheet?.(); post({ type: 'importNative', agent: 'claude' }); }],
    ['From Codex…', () => { closeSheet?.(); post({ type: 'importNative', agent: 'codex' }); }],
  ] as const) {
    const button = element('button', 'secondary', escapeHtml(title)); button.addEventListener('click', action); actions.append(button);
  }
  const filter = document.createElement('input'); filter.className = 'pickFilter'; filter.placeholder = 'Search chats'; filter.setAttribute('aria-label', 'Search chats');
  const rows = element('div', 'pickList historyList');
  const empty = element('p', 'pickEmpty');
  const render = () => {
    const matching = message.items.filter(item => `${item.title} ${item.source} ${item.agent}`.toLowerCase().includes(filter.value.toLowerCase()));
    rows.replaceChildren(...matching.map(item => {
      const row = element('div', 'historyRow');
      const open = element('button', 'historyOpen', `<strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.source)} · ${item.messages} messages · ${escapeHtml(new Date(item.updatedAt).toLocaleString())}</small>`);
      open.addEventListener('click', () => { post({ type: 'openHistory', id: item.id }); closeSheet?.(); });
      const save = element('button', 'secondary', 'Export'); save.setAttribute('aria-label', `Export ${item.title}`);
      save.addEventListener('click', () => post({ type: 'exportHistory', id: item.id })); row.append(open, save); return row;
    }));
    empty.textContent = matching.length ? '' : message.items.length ? 'No chats match your search.' : 'No saved chats yet. Start a conversation or import one.';
  };
  filter.addEventListener('input', render);
  openSheet('Chat history', [actions, filter, rows, empty], () => {}); render(); filter.focus();
}

let picker: { id: string; filter: HTMLInputElement; list: HTMLElement; items: { label: string; description?: string }[]; empty: HTMLElement } | undefined;
function showPicker(message: Extract<DesktopHostMessage, { type: 'picker' }>) {
  if (picker?.id !== message.id) {
    const filter = document.createElement('input'); filter.className = 'pickFilter'; filter.placeholder = message.placeholder; filter.dir = 'auto';
    const list = element('div', 'pickList'); list.setAttribute('role', 'listbox');
    const empty = element('p', 'pickEmpty');
    const id = message.id;
    let answered = false;
    const choose = (index: number | null) => { if (answered) return; answered = true; post({ type: 'picked', id, index }); closeSheet?.(); };
    picker = { id, filter, list, items: [], empty };
    openSheet(message.title, [filter, list, empty], () => { if (picker?.id === id) picker = undefined; choose(null); });
    filter.addEventListener('input', () => renderPicker());
    filter.addEventListener('keydown', event => {
      if (event.key === 'Enter') { const first = list.querySelector<HTMLButtonElement>('button:not([hidden])'); if (first) choose(Number(first.dataset.index)); }
      if (event.key === 'ArrowDown') { event.preventDefault(); list.querySelector<HTMLButtonElement>('button:not([hidden])')?.focus(); }
    });
    list.addEventListener('click', event => { const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-index]'); if (button) choose(Number(button.dataset.index)); });
    list.addEventListener('keydown', event => {
      const buttons = [...list.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown') { event.preventDefault(); buttons[Math.min(buttons.length - 1, at + 1)]?.focus(); }
      if (event.key === 'ArrowUp') { event.preventDefault(); if (at <= 0) filter.focus(); else buttons[at - 1]?.focus(); }
    });
    setTimeout(() => filter.focus());
  }
  picker!.items = message.items;
  picker!.filter.placeholder = message.placeholder;
  picker!.list.classList.toggle('loading', message.loading);
  renderPicker();
}
function renderPicker() {
  if (!picker) return;
  const query = picker.filter.value.trim().toLowerCase();
  picker.list.replaceChildren(...picker.items.map((item, index) => {
    const button = element('button', `pickItem${index === 0 ? ' first' : ''}`, `${index === 0 ? icon('plus') : ''}<span class="pickLabel">${escapeHtml(item.label)}</span>${item.description ? `<span class="pickMeta">${escapeHtml(item.description)}</span>` : ''}`);
    button.dataset.index = String(index); button.setAttribute('role', 'option');
    button.hidden = !!query && index > 0 && !`${item.label} ${item.description ?? ''}`.toLowerCase().includes(query);
    return button;
  }));
  picker.empty.textContent = picker.list.classList.contains('loading') ? 'Loading conversations…' : '';
}

function showSettings(message: Extract<DesktopHostMessage, { type: 'settingsForm' }>) {
  const control = (field: SettingField): HTMLElement => {
    const save = (value: string | number | boolean) => post({ type: 'setting', key: field.key, value });
    if (field.key === 'refineModel') {
      const button = element('button', 'secondary'); button.textContent = String(field.value || 'Choose model…'); button.setAttribute('aria-label', field.title);
      button.addEventListener('click', () => showModelOptions(true));
      return button;
    }
    if (field.type === 'boolean') {
      const label = element('label', 'toggle', '<input type="checkbox"><span class="switch" aria-hidden="true"></span>');
      const box = label.querySelector('input')!; box.checked = field.value === true; box.setAttribute('aria-label', field.title);
      box.addEventListener('change', () => save(box.checked));
      return label;
    }
    if (field.options) {
      const select = document.createElement('select'); select.setAttribute('aria-label', field.title);
      for (const option of field.options) { const node = document.createElement('option'); node.value = option.value; node.textContent = option.label; if (option.description) node.title = option.description; select.append(node); }
      select.value = String(field.value);
      select.addEventListener('change', () => save(select.value));
      return select;
    }
    const input = document.createElement('input'); input.setAttribute('aria-label', field.title); input.dir = 'auto';
    input.type = field.type === 'number' ? 'number' : 'text'; input.value = String(field.value);
    if (field.min !== undefined) input.min = String(field.min);
    if (field.max !== undefined) input.max = String(field.max);
    input.addEventListener('change', () => save(field.type === 'number' ? Number(input.value) : input.value.trim()));
    return input;
  };
  const rows = message.fields.map(field => {
    const row = element('div', 'setting', `<div class="settingText"><strong>${escapeHtml(field.title)}</strong><small>${escapeHtml(field.description)}</small></div>`);
    row.append(control(field));
    return row;
  });
  const key = element('div', 'setting', `<div class="settingText"><strong>Voice key (OpenAI)</strong><small>Only needed when the speech provider is OpenAI. ${message.voiceKey ? 'A key is saved.' : 'No key saved.'} It is stored encrypted on this computer.</small></div>`);
  const keyInput = document.createElement('input'); keyInput.type = 'password'; keyInput.placeholder = message.voiceKey ? 'Paste a new key to replace it' : 'sk-...'; keyInput.setAttribute('aria-label', 'OpenAI voice key');
  const keyButtons = element('div', 'settingButtons');
  const saveKey = element('button', 'secondary', 'Save key'); saveKey.addEventListener('click', () => { if (keyInput.value.trim()) post({ type: 'saveVoiceKey', key: keyInput.value.trim() }); });
  keyButtons.append(saveKey);
  if (message.voiceKey) { const remove = element('button', 'ghost', 'Remove'); remove.addEventListener('click', () => post({ type: 'saveVoiceKey', key: '' })); keyButtons.append(remove); }
  const keyControl = element('div', 'settingKey'); keyControl.append(keyInput, keyButtons); key.append(keyControl);
  const scroll = element('div', 'settings'); scroll.append(...rows, key, ...(message.remote ? [remoteSetting(message.remote)] : []));
  const scrollTop = sheet?.querySelector('.settings')?.scrollTop ?? 0;
  openSheet('Jarvis settings', [scroll], () => {});
  scroll.scrollTop = scrollTop;
}
/** Shared connection setup, with credentials kept separate from everyday session controls. */
function remoteSetting(remote: RemoteSheet): HTMLElement {
  const row = element('section', 'connectionPanel'); row.id = 'remoteSetting';
  const state = remote.connected ? remote.paired ? 'Connected' : 'Ready to pair' : remote.on ? 'Reconnecting' : 'Not connected';
  const tone = remote.connected ? remote.paired ? 'green' : 'amber' : remote.on ? 'red' : 'gray';
  row.append(element('div', 'connectionOverview', `<span class="connectionProviderIcon">${icon('telegram')}</span><div class="connectionProvider"><strong>Telegram</strong><small>Continue your chat from your phone.</small></div><span class="remoteState tone-${tone}"><span class="remoteDot" aria-hidden="true"></span>${state}</span>`));
  if (remote.status) row.append(element('p', 'connectionStatus', escapeHtml(remote.status)));
  const button = (label: string, style: string, message: () => DesktopClientMessage | ClientMessage | undefined) => {
    const node = element('button', style, label);
    node.addEventListener('click', () => { const value = message(); if (value) post(value); });
    return node;
  };
  if (remote.token === 'none') {
    const reuse = element('div', 'connectionReuse', '<p>Already connected in another Jarvis window?</p>');
    reuse.append(button('Connect existing bot', 'secondary', () => ({ type: 'remoteConnect' }))); row.append(reuse);
  }
  if (remote.paired) {
    const identity = element('div', 'connectionIdentity', `${icon('check')}<span>Paired with ${escapeHtml(remote.paired)}</span>`);
    const actions = element('div', 'connectionActions');
    actions.append(button('Connect this chat', 'primary', () => ({ type: 'remoteConnect' })));
    if (remote.on) actions.append(button('Disconnect', 'secondary', () => ({ type: 'remoteDisconnect' })));
    identity.append(button('Unpair', 'ghost connectionDanger', () => ({ type: 'remoteUnpair' })));
    row.append(identity, actions);
  } else if (remote.token !== 'none') {
    const pair = element('section', 'connectionPairing', '<strong>Pair your phone</strong><p>Open your bot in Telegram and send this one-time command. It expires in 10 minutes.</p>');
    if (remote.code) {
      const command = element('div', 'connectionCode', `<code>/start ${escapeHtml(remote.code)}</code>`);
      command.append(button('Copy command', 'secondary', () => ({ type: 'copy', text: `/start ${remote.code}` })));
      pair.append(command);
    } else pair.append(element('p', '', 'Generate a pairing code to get started.'));
    const actions = element('div', 'connectionActions');
    if (remote.pairUrl) actions.append(button('Open Telegram to pair', 'primary', () => ({ type: 'openExternal', url: remote.pairUrl! })));
    actions.append(button(remote.code ? 'New code' : 'Pair phone', remote.code ? 'ghost' : 'primary', () => ({ type: 'remotePair' })));
    pair.append(actions); row.append(pair);
  }
  const credentials = element(remote.token === 'none' ? 'section' : 'details', 'connectionCredentials');
  credentials.dataset.section = 'credentials';
  if (credentials instanceof HTMLDetailsElement) {
    credentials.open = !remote.paired;
    credentials.append(element('summary', '', `Bot token <span>${remote.token === 'environment' ? 'From environment' : 'Saved securely'}</span>`));
  } else credentials.append(element('strong', '', 'Connect a new bot'));
  const tokenBody = element('div', 'connectionTokenBody');
  if (remote.token === 'none') {
    const create = element('div', 'connectionSetupStep', '<span class="connectionStepNumber">1</span><div><strong>Create your bot</strong><p>In Telegram, ask @BotFather to create a bot with /newbot.</p></div>');
    create.lastElementChild!.append(button('Open BotFather', 'connectionTextLink', () => ({ type: 'openExternal', url: 'https://t.me/BotFather' })));
    tokenBody.append(create);
  }
  const entry = element('div', remote.token === 'none' ? 'connectionSetupStep' : 'connectionTokenEntry', `${remote.token === 'none' ? '<span class="connectionStepNumber">2</span>' : ''}<div class="connectionTokenFields"><label for="remoteToken">${remote.token === 'none' ? 'Save the bot token' : 'Replace the bot token'}</label><p>${remote.token === 'environment' ? 'The environment token takes precedence over a saved token.' : 'Stored securely on this computer. You only need to do this once.'}</p></div>`);
  const input = document.createElement('input'); input.type = 'password'; input.id = 'remoteToken'; input.autocomplete = 'off'; input.spellcheck = false; input.setAttribute('aria-label', 'Telegram bot token');
  input.placeholder = remote.token === 'none' ? 'Paste the token from BotFather' : 'Paste a replacement token';
  const tokenRow = element('div', 'connectionTokenRow'); tokenRow.append(input, button('Save token', 'primary', () => input.value.trim() ? { type: 'saveRemoteToken', key: input.value.trim() } : undefined));
  entry.querySelector('.connectionTokenFields')!.append(tokenRow);
  if (remote.token === 'saved') entry.querySelector('.connectionTokenFields')!.append(button('Remove token', 'ghost connectionDanger', () => ({ type: 'saveRemoteToken', key: '' })));
  tokenBody.append(entry); credentials.append(tokenBody);
  if (!remote.paired) row.append(credentials);
  if (remote.repositories) {
    const approved = element('section', 'remoteRepositories');
    const head = element('div', 'connectionSectionHead', `<strong>${icon('folder')}Approved repositories <span class="connectionCount">${remote.repositories.length}</span></strong>`);
    if (remote.canAllowFolder && !remote.currentRepository) head.append(button('Allow current folder', 'secondary', () => ({ type: 'remoteAllowFolder' })));
    approved.append(head, element('p', 'connectionHint', 'Only these folders can be opened remotely or used for routines.'));
    const moved = remote.movedRepository;
    if (moved) {
      const notice = element('div', 'remoteMoved', `<p><strong>${escapeHtml(moved.name)}</strong> was approved at <code>${escapeHtml(moved.from)}</code>. This folder, <code>${escapeHtml(moved.to)}</code>, looks like the same repository (same first commit and remote; that is not proof, so check it is yours). Work stays refused until you re-approve it here.</p>`);
      const reapprove = button('Re-approve here', 'secondary', () => ({ type: 'remoteReapproveFolder', name: moved.name }));
      reapprove.setAttribute('aria-label', `Re-approve ${moved.name} at this folder`);
      notice.append(reapprove); approved.append(notice);
    }
    const repositories = element('div', 'connectionRepositoryList');
    for (const repository of remote.repositories) {
      const item = element('div', 'remoteRepository', `${icon('folder')}<span><strong>${escapeHtml(repository.name)}</strong><small title="${escapeHtml(repository.path)}">${escapeHtml(repository.path)}</small></span>`);
      const revoke = button('Revoke', 'ghost connectionRevoke', () => ({ type: 'remoteRevokeFolder', name: repository.name }));
      revoke.setAttribute('aria-label', `Revoke ${repository.name}`);
      item.append(revoke); repositories.append(item);
    }
    if (!remote.repositories.length) repositories.append(element('p', 'connectionEmpty', 'No folders approved yet. Allow the current folder to use /open and /routine.'));
    approved.append(repositories); row.append(approved);
  }
  if (remote.paired) row.append(credentials);
  return row;
}
function showConnections(remote: RemoteSheet) {
  const body = element('div', 'connectionsBody');
  body.append(remoteSetting(remote), element('footer', 'connectionFuture', '<strong>More ways to connect</strong><p>WhatsApp and the Jarvis app are not available yet.</p>'));
  const tools=element('button','secondary','Agent tool connections (MCP)');tools.addEventListener('click',showMcp);body.append(tools);
  openSheet('Connections', [body], () => {});
}

if (desktop) {
  const openFolder = () => { if (live) endLive(); post({ type: 'openFolder' }); };
  $('folder').addEventListener('click', openFolder);
  $('openFolder').addEventListener('click', openFolder);
}

// ---- Host messages -----------------------------------------------------------------------

window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  const message = event.data;
  switch (message.type) {
    case 'mcpList': mcpView?.result(message.agent,message.servers,message.error); break;
    case 'mcpAuth': mcpView?.authentication(message.state); break;
    case 'browserPreviewState': previewOpen=message.open; if(message.url)previewUrl=message.url; if(previewStatus)previewStatus.textContent=message.open?'Preview open: '+message.url:'Preview closed.'; break;
    case 'checkpointReady': lastCheckpoint = message.id; $('reviewChanges').hidden = false; break;
    case 'attaching': hostAttaching = message.active; renderView(); break;
    case 'editorContext': editorContext = message.context; renderContextSuggestions(); renderMentions(); break;
    case 'mentions':
      if (message.seq === mentionPosted.seq) { mentionHost = { query: mentionPosted.query, items: message.items }; renderMentions(); }
      break;
    case 'account': accountState = message.state; paintAccounts(); renderView(); break;
    case 'view': view = message.state; renderView(); break;
    case 'state': if (view) { view.chat = message.state; renderView(); } break;
    case 'entries': resetEntries(message.entries); break;
    case 'entry':
      keepBottom(() => upsert(message.entry));
      voiceEntry(message.entry);
      if (live && message.entry.kind === 'notice' && message.entry.tone === 'error') endLive();
      renderView(); break;
    case 'append': appendText(message.id, message.delta); break;
    case 'toast':
      awayView?.failed(); routinesView?.failed(); checkpointView?.failed(message.text); showToast(message.text, message.attachment); break;
    case 'focus': input.focus(); break;
    case 'capture': capture(message.action); break;
    case 'speech': speech.receive(message.id, message.base64, message.error, message.done); break;
    case 'speaking': speech.part(message.id, message.text, message.envelope); break;
    case 'level': orb.listen(message.value); break;
    case 'history': showHistory(message); break;
    // The menu opens for a request from the editor too (the Switch Conversation command), not only from its button.
    case 'conversations': if (message.agent !== view?.chat.agent) break; conversationList = message; if (message.loading) openConversationMenu(); else if (!conversationMenu.hidden) renderConversationMenu(); break;
    case 'usageBoard': usageBoard = message.board; renderUsageBoard(); break;
    case 'checkpointList': openSheet('Code checkpoints', [checkpointList(message.items, post)], () => {}); break;
    case 'checkpointReview': {
      const current = checkpointReview(message.review, post);
      openSheet('Review changes', [current], () => { if (checkpointView === current) checkpointView = undefined; });
      checkpointView = current; break;
    }
    case 'picker': showPicker(message); break;
    case 'settingsForm': showSettings(message); break;
    case 'awayForm':
      if (awayView) awayView.update(message.away, true);
      else {
        const current = new AwayView(message.away, post); awayView = current;
        openSheet('Away mode', [current.body], () => { if (awayView === current) awayView = undefined; });
      }
      break;
    case 'awayStatus': awayView?.update(message.away); break;
    case 'routinesForm':
      if (routinesView) routinesView.update(message.routines, true);
      else {
        const current = new RoutinesView(message.routines, post); routinesView = current;
        openSheet('Routines', [current.body], () => { if (routinesView === current) routinesView = undefined; });
      }
      break;
    case 'routinesStatus': routinesView?.update(message.routines); break;
    case 'connectionsForm': showConnections(message.remote); break;
    case 'remoteSheet': {
      // Only while the settings sheet shows it; a token being typed survives the update.
      const row = sheet?.querySelector('#remoteSetting');
      if (!row) break;
      const typed = row.querySelector('input');
      const focused = document.activeElement === typed;
      const selection = typed ? [typed.selectionStart, typed.selectionEnd] : [];
      const scroller = row.closest('.connectionsBody, .settings');
      const scrollTop = scroller?.scrollTop ?? 0;
      const expanded = new Map([...row.querySelectorAll('details')].map(node => [node.dataset.section, node.open]));
      const next = remoteSetting(message.remote);
      const input = next.querySelector('input')!;
      input.value = typed?.value ?? '';
      for (const detail of next.querySelectorAll('details')) if (expanded.has(detail.dataset.section)) detail.open = expanded.get(detail.dataset.section)!;
      row.replaceWith(next);
      if (focused) { input.focus({ preventScroll: true }); input.setSelectionRange(selection[0] ?? 0, selection[1] ?? 0); }
      if (scroller) scroller.scrollTop = scrollTop;
      break;
    }
    case 'transcript': {
      if (live) { $('vmLine').textContent = message.text; $('vmLine').classList.add('you'); }
      input.value = input.value.trim() ? `${input.value.trimEnd()} ${message.text}` : message.text;
      resize(); persist();
      if ((message.send || live) && view && view.agents[view.chat.agent].ready) send(live);
      else input.focus();
      break;
    }
  }
});
post({ type: 'ready' });
