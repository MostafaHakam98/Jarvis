import { THEMES } from './themes.js';
import { AGENT_IDS, AGENT_NAMES } from './agents/types.js';
export const icons = {
  telegram: '<path d="m21 3-4 18-6-6-4 3 1-7L21 3Z"/><path d="m8 11 9-5-6 9"/>',
  link: '<path d="m10 13 4-4M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(1 1) scale(.9)"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/>',
  mic: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  columns: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M12 4v16"/>',
  clip: '<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15.5 7"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  sparkle: '<path d="M12 3.5 13.8 9a2 2 0 0 0 1.2 1.2l5.5 1.8-5.5 1.8a2 2 0 0 0-1.2 1.2L12 20.5 10.2 15A2 2 0 0 0 9 13.8L3.5 12 9 10.2A2 2 0 0 0 10.2 9Z"/><path d="M19 3v3M17.5 4.5h3"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4"/>',
  wave: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
  headset: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>',
  speaker: '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
  muted: '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m16 9 5 6M21 9l-5 6"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3.5 6 1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 14h.01M15 14h.01"/>',
  bolt: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6Z"/>',
  shield: '<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6Z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  map: '<path d="m9 4-6 2.5v14L9 18l6 2.5 6-2.5V4l-6 2.5Z"/><path d="M9 4v14M15 6.5v14"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.2-2.5 3.6M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  alert: '<path d="M10.3 4.2 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z"/><path d="M12 9.5v4M12 17h.01"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5Z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/>',
  flask: '<path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3"/><path d="M7 15h10"/>',
  diff: '<path d="M12 3v8M8 7h8M8 17h8"/><rect x="3" y="3" width="18" height="18" rx="3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  message: '<path d="M20 12a8 8 0 0 1-11.8 7L4 20l1-4.2A8 8 0 1 1 20 12Z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  autopilot: '<path d="M12 3 4 20l8-4 8 4-8-17Z"/><path d="M12 9v4"/>',
  sunrise: '<path d="M3 18h18M7 18a5 5 0 0 1 10 0"/><path d="M12 4v4M4.9 9.9l1.8 1.8M19.1 9.9l-1.8 1.8M8.5 6.5 12 4l3.5 2.5"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3Z"/><path d="M12 13v7"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2Z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  play: '<path d="M8 5v14l11-7Z"/>',
  gauge: '<path d="M4.5 17.5a8.5 8.5 0 1 1 15 0"/><path d="m12 13 4-5"/><circle cx="12" cy="13" r="1.4"/>',
  chart: '<path d="M4 20h16"/><rect x="5.5" y="11" width="3" height="6" rx="1"/><rect x="10.5" y="6" width="3" height="11" rx="1"/><rect x="15.5" y="13.5" width="3" height="3.5" rx="1"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
};
export function icon(name: keyof typeof icons): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}
const menuItem = (attribute: string, value: string, tone: string, title: string, detail: string, glyph: keyof typeof icons) =>
  `<button role="menuitemradio" ${attribute}="${value}" class="tone-${tone}"><span class="menuIcon">${icon(glyph)}</span><span class="menuText"><strong>${title}</strong><small>${detail}</small></span><span class="menuCheck">${icon('check')}</span></button>`;
/** A row in "More options" that opens a sheet. */
const optionItem = (id: string, glyph: keyof typeof icons, title: string, detail: string, popup: string) =>
  `<button role="menuitem" id="${id}" aria-haspopup="${popup}" aria-expanded="false"><span class="menuIcon">${icon(glyph)}</span><span class="menuText"><strong>${title}</strong><small>${detail}</small></span></button>`;

/**
 * The Jarvis view. app "desktop" adds what VS Code otherwise provides: a folder button, an in-view picker and settings,
 * and theme colours (theme: a stylesheet defining the --vscode-* variables).
 */
export interface WebviewOptions { script: string; style: string; nonce: string; cspSource: string; app?: 'vscode' | 'desktop'; theme?: string;
  /** Desktop only: the OS, which decides who draws the window controls, and the app icon for the title bar. */
  platform?: string; icon?: string;
  /**
   * For pages that may not run inline scripts (the Chrome extension): scripts that provide the host API before the view
   * runs, one for the workspace page and one for each chat pane. Chat panes then load the view script and styles from
   * their URLs instead of inlining them. Such a page has no window of its own, so it gets no title bar.
   */
  bridge?: { workspace: string; pane: string } }

/** Thin, pixel-aligned glyphs like VS Code's window controls. */
const windowGlyph = (path: string) => `<svg viewBox="0 0 10 10" aria-hidden="true">${path}</svg>`;
/**
 * The desktop window's title bar. Linux draws its window controls here; Windows shows its native buttons as an overlay
 * in the space the bar leaves free; macOS shows its traffic lights in the bar. The bar itself moves the window.
 */
function titleBar(options: WebviewOptions): string {
  const controls = options.platform === 'linux' ? `<div class="windowControls" role="group" aria-label="Window">
<button id="windowMinimize" class="windowControl" type="button" aria-label="Minimize" title="Minimize">${windowGlyph('<path d="M0 5.5h10"/>')}</button>
<button id="windowMaximize" class="windowControl" type="button" aria-label="Maximize" title="Maximize">${windowGlyph('<rect class="maximizeGlyph" x=".5" y=".5" width="9" height="9"/><g class="restoreGlyph"><rect x=".5" y="2.5" width="7" height="7"/><path d="M2.5 2.5v-2h7v7h-2"/></g>')}</button>
<button id="windowClose" class="windowControl close" type="button" aria-label="Close" title="Close">${windowGlyph('<path d="M.5.5l9 9M9.5.5l-9 9"/>')}</button></div>` : '';
  return `<div id="titleBar" class="titleBar"><div class="titleBrand">${options.icon ? `<img src="${options.icon}" alt="" width="16" height="16">` : ''}<span>Jarvis</span></div>
<div id="titleText" class="titleText"></div>${controls}</div>`;
}

/** A small workspace shell keeps every chat's DOM and streaming scroll state mounted independently. */
export function renderWorkspace(options: WebviewOptions): string {
  const child = renderWebview(options);
  const escaped = child.replace(/[&<>]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]!);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${options.nonce}'; style-src ${options.cspSource} 'nonce-${options.nonce}'; connect-src ${options.cspSource}; img-src ${options.cspSource} data:; media-src blob: data:; frame-src 'self' about:;">
${options.theme ? `<link rel="stylesheet" href="${options.theme}">` : ''}<link rel="stylesheet" href="${options.style}"><title>Jarvis</title></head>
<body data-surface="workspace" data-host="${options.app ?? 'vscode'}" data-nonce="${options.nonce}"${options.app === 'desktop' && options.platform ? ` data-platform="${options.platform}"` : ''}${options.bridge ? ` data-pane-bridge="${options.bridge.pane}"` : ''}>${options.app === 'desktop' && !options.bridge ? titleBar(options) : ''}
<div class="workspaceLayout">
<header class="chatWorkspaceBar" aria-label="Chat workspace">
<div class="workspaceBrand"><span class="workspaceMonogram">${icon('wave')}</span><div><strong>Jarvis</strong><small>Your engineering workspace</small></div></div>
<div class="chatPicker"><label class="chatSwitchLabel" for="chatSwitch">Chats <span id="chatCount" class="chatCount">1</span></label><div class="chatSwitchField"><button id="chatSwitch" type="button" aria-label="Open chats" aria-haspopup="listbox" aria-expanded="false" aria-controls="chatChoices"><span>Open chats</span>${icon('chevron')}</button><div id="chatChoices" class="chatChoices" role="listbox" aria-label="Open chats" hidden></div></div></div>
<div class="chatWorkspaceActions">
<button id="catchupButton" class="workspaceAction catchupAction" aria-label="Catch-up" aria-pressed="false" aria-controls="catchupPane" title="Show Catch-up: what changed across the projects you follow, and where to resume">${icon('sunrise')}<span>Catch-up</span></button>
<button id="autopilotButton" class="workspaceAction autopilotAction" aria-label="Autopilot" aria-pressed="false" aria-controls="autopilotPane" title="Autopilot: carry a project through its roadmap to an endpoint while you are away">${icon('autopilot')}<span>Autopilot</span><span id="autopilotBadge" class="autopilotBadge" hidden></span></button>
<button id="dashboardButton" class="workspaceAction dashboardAction" aria-label="Dashboard" aria-pressed="false" aria-controls="dashboardPane" title="Dashboard: plan usage across logins, open chats and activity">${icon('chart')}<span>Dashboard</span></button>
<button id="connections" class="workspaceAction" aria-label="Connections" title="Connections: Telegram pairing, this chat and agent tools">${icon('link')}<span class="connectionButtonLabel">Connections</span><span id="remoteIndicator" class="connectionSignal" role="status" hidden></span></button>
<button id="awayButton" class="workspaceAction" aria-label="Away mode" aria-pressed="false" title="Away mode: readiness and live work">${icon('shield')}<span>Away</span></button>
<button id="routinesButton" class="workspaceAction" aria-label="Routines" title="Routines: scheduled repository tasks">${icon('clock')}<span>Routines</span></button>
<button id="addChat" class="workspaceAction" title="Open an independent chat">${icon('plus')}<span>New chat</span></button>
<button id="splitChats" class="workspaceAction" aria-pressed="false" aria-controls="chatPanes" title="Show open chats side by side; stack them in narrow panels">${icon('columns')}<span>Split chats</span></button>
<button id="closeChat" class="icon" aria-label="Close current chat" title="Close current chat">${icon('x')}</button></div></header>
<aside id="workspaceAttention" class="workspaceAttention" aria-label="Chats waiting for you" hidden><span class="attentionIcon">${icon('message')}</span><div class="attentionText" role="status" aria-live="polite"><strong id="attentionSummary"></strong><span id="attentionDetail"></span></div><button id="nextWaiting" class="primary attentionAction" aria-label="Review the next chat waiting for your answer">Review chat${icon('arrow')}</button></aside>
<div id="workspaceNotice" class="workspaceNotice" role="status" hidden></div>
<div id="workspaceBody" class="workspaceBody"><main id="chatPanes" class="chatPanes"></main><aside id="catchupPane" class="catchupPane" aria-label="Catch-up" hidden><header class="catchupPaneHead"><span class="catchupPaneTitle">${icon('sunrise')}<strong>Catch-up</strong></span><button id="catchupClose" class="icon" type="button" aria-label="Hide Catch-up" title="Hide Catch-up (it keeps your place)">${icon('x')}</button></header></aside><aside id="autopilotPane" class="autopilotPane" aria-label="Autopilot" hidden><header class="catchupPaneHead"><span class="catchupPaneTitle autopilotPaneTitle">${icon('autopilot')}<strong>Autopilot</strong></span><button id="autopilotClose" class="icon" type="button" aria-label="Hide Autopilot" title="Hide Autopilot (work continues)">${icon('x')}</button></header></aside><aside id="dashboardPane" class="dashboardPane" aria-label="Dashboard" hidden><header class="catchupPaneHead"><span class="catchupPaneTitle dashboardPaneTitle">${icon('chart')}<strong>Dashboard</strong></span><button id="dashboardClose" class="icon" type="button" aria-label="Hide Dashboard" title="Hide Dashboard">${icon('x')}</button></header></aside></div>
</div>
<template id="chatTemplate">${escaped}</template>${options.bridge ? `<script nonce="${options.nonce}" src="${options.bridge.workspace}"></script>` : ''}<script nonce="${options.nonce}" src="${options.script}"></script></body></html>`;
}

export function renderWebview(options: WebviewOptions): string {
  const { script, style, nonce, cspSource, app = 'vscode', theme } = options;
  const desktop = app === 'desktop';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${cspSource} 'nonce-${nonce}'; img-src ${cspSource} data:; media-src blob: data:;">
${theme ? `<link rel="stylesheet" href="${theme}">` : ''}<link rel="stylesheet" href="${style}"><title>Jarvis</title></head><body data-tint="claude" data-app="${app}">
<div class="app">
  <header class="top">
    <div class="agents" role="radiogroup" aria-label="Coding agent">
      ${AGENT_IDS.map(id => `<button data-agent="${id}" role="radio" aria-checked="${id === 'claude'}" tabindex="${id === 'claude' ? 0 : -1}"><span class="agentDot"></span><span class="agentName">${AGENT_NAMES[id]}</span><span class="agentQuota" aria-hidden="true"></span></button>`).join('')}
    </div>
    <div class="conversationWrap">
      <button id="conversation" class="conversation" title="Switch conversation" aria-haspopup="dialog" aria-expanded="false" aria-controls="conversationMenu"><span id="conversationTitle">New conversation</span>${icon('chevron')}</button>
      <div id="conversationMenu" class="conversationMenu" role="dialog" aria-label="Conversations" hidden>
        <div class="conversationMenuHead"><span id="conversationMenuTitle">Conversations</span><div class="conversationHeadActions"><button id="conversationRename" class="conversationRenameButton" type="button" title="Rename this session">${icon('pencil')}<span>Rename</span></button><kbd class="conversationHint">Esc</kbd></div></div>
        <form id="conversationRenameForm" class="conversationRenameForm" hidden>
          <input id="conversationRenameInput" type="text" maxlength="80" placeholder="Session name" aria-label="Session name" autocomplete="off" dir="auto">
          <button id="conversationRenameSave" class="primary" type="submit">Save</button>
          <button id="conversationRenameCancel" class="secondary" type="button">Cancel</button>
        </form>
        <input id="conversationFilter" class="conversationFilter" type="search" placeholder="Search conversations" aria-label="Search conversations" aria-controls="conversationItems" autocomplete="off" dir="auto">
        <button id="conversationNew" class="conversationItem conversationNewItem" type="button">${icon('plus')}<span class="conversationItemTitle">New conversation</span><span class="conversationItemMeta">fresh start</span></button>
        <div id="conversationItems" class="conversationItems" role="listbox" aria-label="Conversations in this folder"></div>
        <p id="conversationEmpty" class="conversationEmpty" role="status"></p>
        <button id="conversationHistory" class="conversationFooter" type="button">${icon('book')}<span>All saved chats and imports</span>${icon('arrow')}</button>
      </div>
    </div>
    <button id="new" class="icon" title="New conversation" aria-label="New conversation">${icon('plus')}</button>
    <button id="settings" class="icon" title="Settings" aria-label="Settings">${icon('gear')}</button>
  </header>
  <div class="meta">
    ${desktop ? `<button id="folder" class="folder" title="Open another folder">${icon('folder')}<span id="folderName">Open folder</span></button>` : ''}
    <button id="connection" class="account" aria-label="Manage accounts" aria-haspopup="dialog" aria-expanded="false" title="Manage accounts and sign-in">Using your existing agent login</button>
    <div id="usage" class="usage" aria-live="polite"></div>
    <button id="usageBoardButton" class="icon small usageBoardButton" title="Usage across Claude, Codex and Antigravity, for every account" aria-label="Usage across agents and accounts" aria-haspopup="dialog" aria-expanded="false">${icon('gauge')}</button>
    <button id="history" class="icon small" title="Browse and import chat history" aria-label="Chat history">${icon('book')}</button>
    <button id="refreshConnection" class="icon small" title="Refresh connection and usage" aria-label="Refresh connection and usage">${icon('refresh')}</button>
  </div>
  <div class="chatViewport">
  <details id="agentMap" class="agentMap" hidden><summary id="agentMapSummary">Agents</summary><nav id="agentViews" aria-label="Agent views"></nav></details>
  <button id="pinnedMessage" class="pinnedMessage" hidden aria-controls="entries" aria-label="Jump to your last sent message">
    <span class="pinnedLabel">Last sent</span><span id="pinnedPreview" class="pinnedPreview" dir="auto"></span>${icon('chevron')}
  </button>
  <main id="log" class="log" tabindex="0" aria-label="Conversation messages">
    <div id="setup" class="setup" hidden></div>
    <section id="empty" class="empty">
      <button id="bigMic" class="bigMic" aria-label="Start speaking">${icon('mic')}</button>
      <h1 id="emptyTitle">What are we working on?</h1>
      <p id="emptyText">Speak or type. It works in this folder and asks before changing anything.</p>
      ${desktop ? `<button id="openFolder" class="primary openFolder" hidden>${icon('folder')}<span>Open a folder</span></button>` : ''}
      <p id="emptyRefine" class="emptyRefine">${icon('sparkle')}<span></span></p>
      <div class="starters">
        <button data-starter="Explain how this project is organized and where to start reading." class="tone-blue">${icon('map')}<span>Explain this project</span></button>
        <button data-starter="Run the tests, find why they fail, and fix it." class="tone-green">${icon('flask')}<span>Fix failing tests</span></button>
        <button data-starter="Review my uncommitted changes and point out bugs or risks." class="tone-violet">${icon('diff')}<span>Review my changes</span></button>
        <button data-starter="Write tests for the code I attached." class="tone-amber">${icon('pencil')}<span>Write tests</span></button>
      </div>
    </section>
    <button id="earlier" class="chipButton" hidden>Load earlier messages</button>
    <div id="entries" class="entries" aria-live="polite"></div>
  </main>
  <div class="jumpControls">
    <button id="previousMessage" class="jumpButton previous chipButton" hidden aria-controls="log" aria-label="Jump to your previous message" title="Jump to your previous message">${icon('arrow')}<span>Previous message</span></button>
    <button id="latest" class="jumpButton latest chipButton" hidden aria-controls="log" aria-label="Jump to latest messages">${icon('arrow')}<span>Jump to latest</span></button>
  </div>
  </div>
  <div id="toast" class="toast" role="status" hidden></div>
  <section id="voiceMode" class="voiceMode" data-state="idle" hidden aria-live="polite" aria-label="Voice chat">
    <div class="vmTop"><span class="vmBrand">${icon('wave')}Jarvis</span><span id="vmAgent" class="vmAgent"></span></div>
    <canvas id="orb" class="orbCanvas" aria-hidden="true"></canvas>
    <div class="vmText"><strong id="callState">Your turn</strong><span id="callCaption"></span></div>
    <p id="vmLine" class="vmLine" dir="auto"></p>
    <div id="voiceAsks" class="voiceAsks" aria-label="Pending approvals and questions" hidden></div>
    <div class="vmControls">
      <button id="callMute" class="vmButton" aria-pressed="false" title="Mute spoken replies" aria-label="Mute spoken replies">${icon('speaker')}</button>
      <button id="callMic" class="vmButton big" title="Talk, or cut in while Jarvis speaks" aria-label="Talk">${icon('mic')}</button>
      <button id="callStop" class="vmButton" title="Stop current request and pause queue" aria-label="Stop current request" hidden>${icon('stop')}</button>
      <button id="callEnd" class="vmButton end" title="End voice chat (Esc)" aria-label="End voice chat">${icon('x')}</button>
    </div>
  </section>
  <footer class="composer">
    <button id="reviewChanges" class="checkpointShortcut" hidden>${icon('diff')}<span>Review changes from last task</span>${icon('arrow')}</button>
    <div id="status" class="status" hidden><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span id="statusText"></span>
      <button id="stop" class="stopRun" title="Stop current request and pause queue (Esc)" aria-label="Stop current request" hidden>${icon('stop')}<span>Stop</span></button></div>
    <div id="quotaBanner" class="quotaBanner" role="region" aria-label="Quota limit reached" hidden></div>
    <section id="queue" class="queue" aria-label="Queued requests" hidden>
      <div class="queueHead"><strong id="queueTitle"></strong><button id="resumeQueue" class="secondary" hidden>Resume queue</button></div>
      <div id="queueSwitch" class="queueSwitch" hidden></div>
      <ol id="queueItems"></ol>
    </section>
    <div id="attachments" class="chips"></div>
    <div id="contextSuggestions" class="contextSuggestions" role="group" aria-label="Suggested context" hidden></div>
    <div class="box">
      <div id="skillSuggestions" class="skillSuggestions" role="listbox" aria-label="Available skills" hidden></div>
      <div id="mentionSuggestions" class="skillSuggestions mentionSuggestions" role="listbox" aria-label="Context to mention" hidden></div>
      <textarea id="input" rows="2" placeholder="Ask Claude…" aria-label="Request" aria-autocomplete="list" aria-controls="skillSuggestions" aria-expanded="false" dir="auto"></textarea>
      <div class="row">
        <button id="mic" class="mic" title="Speak (Ctrl+Alt+Space)" aria-label="Speak">${icon('mic')}</button>
        <div class="menuWrap">
          <button id="attach" class="icon" title="${desktop ? 'Attach files' : 'Add context: files, code, problems, Git changes, terminal output. Or type @, or drop files here.'}" aria-label="Add context" aria-haspopup="menu" aria-expanded="false">${icon('clip')}</button>
          <div id="attachMenu" class="menu" role="menu" hidden>
            ${desktop ? '' : `<button role="menuitem" data-attach="selection">${icon('diff')}<span>Selected code</span></button>
            <button role="menuitem" data-attach="file">${icon('file')}<span>Current file</span></button>
            <button role="menuitem" data-context="problems">${icon('alert')}<span>Problems in this file</span></button>
            <button role="menuitem" data-context="tabs">${icon('layers')}<span>Open tabs</span></button>
            <button role="menuitem" data-context="git">${icon('diff')}<span>Git changes</span></button>
            <button role="menuitem" data-context="terminal">${icon('terminal')}<span>Last terminal command</span></button>`}
            <button role="menuitem" data-attach="browse">${icon('clip')}<span>Files or images…</span></button>
            <p class="menuHint">${desktop ? 'You can also drop or paste files here.' : 'Type <kbd>@</kbd> to mention files, symbols and tabs. Drop files from your file manager, or hold <kbd>Shift</kbd> while dragging from the Explorer or a tab.'}</p>
          </div>
        </div>
        <div class="menuWrap">
          <button id="modeButton" class="pill" title="What the agent may do without asking" aria-label="Permission mode" aria-haspopup="menu" aria-expanded="false"><span class="pillDot"></span><span id="modeLabel">Ask first</span>${icon('chevron')}</button>
          <div id="modeMenu" class="menu wide" role="menu" hidden>
            ${menuItem('data-mode', 'plan', 'blue', 'Plan only', 'Reads your code and proposes a plan. Changes nothing.', 'map')}
            ${menuItem('data-mode', 'ask', 'green', 'Ask before changes', 'You approve every edit and command.', 'shield')}
            ${menuItem('data-mode', 'auto', 'amber', 'Edit automatically', 'Edits files without asking. Still asks before most commands.', 'pencil')}
            ${menuItem('data-mode', 'full', 'red', 'Full access', 'Never asks. Edits and runs anything, like a trusted teammate.', 'bolt')}
          </div>
        </div>
        <div class="menuWrap">
          <button id="refineButton" class="pill refinePill" aria-haspopup="menu" aria-expanded="false" aria-label="Prompt enhancement">${icon('sparkle')}<span id="refineLabel">Enhance</span></button>
          <div id="refineMenu" class="menu wide" role="menu" hidden>
            ${menuItem('data-refine', 'auto', 'violet', 'Enhance automatically', 'Turns what you say into an optimized prompt, then sends it.', 'sparkle')}
            ${menuItem('data-refine', 'review', 'pink', 'Enhance, then review', 'Shows the optimized prompt so you can edit it before sending.', 'pencil')}
            ${menuItem('data-refine', 'off', 'gray', 'Send as written', 'Your exact words go to the agent.', 'send')}
          </div>
        </div>
        <span class="spacer"></span>
        <div class="menuWrap">
          <button id="optionsButton" class="icon" title="More options: skills, effort, display and voice" aria-label="More options" aria-haspopup="menu" aria-expanded="false">${icon('sliders')}</button>
          <div id="optionsMenu" class="menu wide optionsMenu" role="menu" aria-label="More options" hidden>
            <section class="optionsSection"><button id="optionsChat" class="optionsHeading" data-section="chat" role="menuitem" aria-expanded="true" aria-controls="sectionChat"><span>This chat</span>${icon('chevron')}</button><div id="sectionChat" role="group" aria-labelledby="optionsChat">
              ${optionItem('skillsButton', 'book', '<span id="skillsLabel">Skills</span>', 'Browse skills, or type / in the message box.', 'dialog')}
              ${optionItem('effortButton', 'bolt', '<span id="effortLabel">Effort: default</span>', 'How long the model thinks before answering.', 'dialog')}
              ${optionItem('enhancerModelButton', 'sparkle', 'Enhance model', '<span id="enhancerModelLabel">Who rewrites your prompt before sending.</span>', 'dialog')}
              ${optionItem('checkpointsButton', 'diff', 'Code checkpoints', 'Review workspace changes and restore selected files.', 'dialog')}
              ${optionItem('browserPreviewButton', 'globe', 'Browser preview', 'Inspect a local app and attach elements, errors or screenshots.', 'dialog')}
              ${optionItem('mcpButton', 'link', 'Tool connections (MCP)', 'Manage the connections owned by each provider CLI.', 'dialog')}
              <button id="subagentsButton" role="menuitemcheckbox" aria-checked="true"><span class="menuText"><strong id="subagentsLabel">Subagents: Automatic</strong><small id="subagentsHint">Let the provider delegate when useful. Changes apply to the next request.</small></span><span class="menuCheck">${icon('check')}</span></button>
            </div></section>
            <section class="optionsSection"><button id="optionsDisplay" class="optionsHeading" data-section="display" role="menuitem" aria-expanded="false" aria-controls="sectionDisplay"><span>Display</span>${icon('chevron')}</button><div id="sectionDisplay" role="group" aria-labelledby="optionsDisplay" hidden>
              <button role="menuitemcheckbox" data-display="finalOnly"><span class="menuText"><strong>Final response only after completion</strong><small>Show live work, then keep the final reply. Turn off to see all work.</small></span><span class="menuCheck">${icon('check')}</span></button>
              <button role="menuitemcheckbox" data-display="thinking"><span class="menuText"><strong>Expand thinking by default</strong><small>Each thinking section can also be toggled separately.</small></span><span class="menuCheck">${icon('check')}</span></button>
              <button role="menuitemcheckbox" data-display="compact"><span class="menuText"><strong>Compact spacing</strong><small>Fit more of the conversation on screen.</small></span><span class="menuCheck">${icon('check')}</span></button>
              <button role="menuitemcheckbox" data-display="wide"><span class="menuText"><strong>Use full panel width</strong><small>Let replies grow as you resize. Turn off for a narrower reading width.</small></span><span class="menuCheck">${icon('check')}</span></button>
              <button role="menuitemcheckbox" data-display="follow"><span class="menuText"><strong>Follow latest messages</strong><small>Stay at the bottom unless you scroll up.</small></span><span class="menuCheck">${icon('check')}</span></button>
            </div></section>
            <section class="optionsSection"><button id="optionsAppearance" class="optionsHeading" data-section="appearance" role="menuitem" aria-expanded="false" aria-controls="sectionAppearance"><span>Appearance</span>${icon('chevron')}</button><div id="sectionAppearance" role="group" aria-labelledby="optionsAppearance" hidden>
              ${THEMES.map(theme => `<button role="menuitemradio" data-theme="${theme.id}" aria-checked="${theme.id === 'host'}"><span class="themeSwatch" data-palette="${theme.id}" aria-hidden="true"></span><span class="menuText"><strong>${theme.name}</strong><small>${theme.hint}</small></span><span class="menuCheck">${icon('check')}</span></button>`).join('')}
            </div></section>
            <section class="optionsSection"><button id="optionsVoice" class="optionsHeading" data-section="voice" role="menuitem" aria-expanded="false" aria-controls="sectionVoice"><span>Voice</span>${icon('chevron')}</button><div id="sectionVoice" role="group" aria-labelledby="optionsVoice" hidden>
              <button role="menuitemcheckbox" id="autoSend" aria-checked="false"><span class="menuText"><strong>Auto-send voice</strong><small>Send as soon as you stop speaking.</small></span><span class="menuCheck">${icon('check')}</span></button>
              <button role="menuitemcheckbox" id="mute" aria-checked="false"><span class="menuText"><strong>Mute voice chat replies</strong><small>Voice chat answers stay in the chat instead of playing aloud.</small></span><span class="menuCheck">${icon('check')}</span></button>
            </div></section>
          </div>
        </div>
        <button id="send" class="send" title="Send (Enter)" aria-label="Send">${icon('send')}</button>
      </div>
    </div>
    <div class="composerMeta">
      <button id="runModelButton" class="metaButton modelPicker" title="Change the model for this chat" aria-label="Change model" aria-haspopup="dialog" aria-expanded="false">${icon('bot')}<span id="runModelLabel">Model: CLI default</span>${icon('chevron')}</button>
      <span class="spacer"></span>
      <button id="live" class="metaButton" aria-pressed="false">${icon('headset')}<span id="liveLabel">Voice chat</span></button>
    </div>
  </footer>
  <div id="modal" class="modal" hidden><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle"></div></div>
</div>
<script nonce="${nonce}" src="${script}"></script>
</body></html>`;
}
