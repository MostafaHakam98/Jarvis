// Loads the production view bundle in Chrome with a simulated VS Code host, drives the main
// interactions, and saves screenshots under .tmp/ui/. Set JARVIS_CHROME_PATH if Chrome is elsewhere.
import { mkdir, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { renderWebview } from '../apps/vscode/src/view.js';
import type { ClientMessage, DesktopHostMessage, HostMessage, ViewState } from '../apps/vscode/src/protocol.js';
import { DesktopSettings } from '../apps/desktop/src/settings.js';
import { JsonFile } from '../apps/desktop/src/store.js';
import { Chat, type Entry } from '../apps/vscode/src/chat.js';
import { attachPickedFiles, attachmentBytes, imageInput, type PickedFile } from '../apps/vscode/src/attachments.js';
import type { Agent, AgentId, TurnInput, TurnHooks } from '../apps/vscode/src/agents/types.js';

const themes = {
  dark: { '--vscode-foreground': '#cccccc', '--vscode-descriptionForeground': '#9d9d9d', '--vscode-sideBar-background': '#181818', '--vscode-editorWidget-background': '#202020', '--vscode-input-background': '#313131', '--vscode-input-border': '#3c3c3c', '--vscode-input-foreground': '#cccccc', '--vscode-input-placeholderForeground': '#989898', '--vscode-button-background': '#0078d4', '--vscode-button-foreground': '#ffffff', '--vscode-button-hoverBackground': '#026ec1', '--vscode-button-secondaryBackground': '#313131', '--vscode-button-secondaryForeground': '#cccccc', '--vscode-focusBorder': '#0078d4', '--vscode-widget-border': '#313131', '--vscode-textCodeBlock-background': '#2b2b2b', '--vscode-badge-background': '#616161', '--vscode-badge-foreground': '#f8f8f8', '--vscode-errorForeground': '#f85149', '--vscode-font-family': 'system-ui, sans-serif', '--vscode-font-size': '13px', '--vscode-editor-font-family': 'monospace', '--vscode-toolbar-hoverBackground': '#5a5d5e50', '--vscode-list-hoverBackground': '#2a2d2e', '--vscode-inputOption-activeBackground': '#264f78' },
  light: { '--vscode-foreground': '#3b3b3b', '--vscode-descriptionForeground': '#717171', '--vscode-sideBar-background': '#f8f8f8', '--vscode-editorWidget-background': '#ffffff', '--vscode-input-background': '#ffffff', '--vscode-input-border': '#cecece', '--vscode-input-foreground': '#3b3b3b', '--vscode-input-placeholderForeground': '#767676', '--vscode-button-background': '#005fb8', '--vscode-button-foreground': '#ffffff', '--vscode-button-hoverBackground': '#0258a8', '--vscode-button-secondaryBackground': '#e5e5e5', '--vscode-button-secondaryForeground': '#3b3b3b', '--vscode-focusBorder': '#005fb8', '--vscode-widget-border': '#e5e5e5', '--vscode-textCodeBlock-background': '#f0f0f0', '--vscode-badge-background': '#cccccc', '--vscode-badge-foreground': '#3b3b3b', '--vscode-errorForeground': '#c72e0f', '--vscode-font-family': 'system-ui, sans-serif', '--vscode-font-size': '13px', '--vscode-editor-font-family': 'monospace', '--vscode-toolbar-hoverBackground': '#b8b8b850', '--vscode-list-hoverBackground': '#e8e8e8', '--vscode-inputOption-activeBackground': '#bed6ed' },
};
const origin = 'http://jarvis.test';
const html = renderWebview({ nonce: 'testnonce', cspSource: origin, script: `${origin}/webview.js`, style: `${origin}/style.css` });
const composer: NonNullable<ViewState['composer']> = {
  loading: false,
  catalogs: {
    antigravity: { models: [{ id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)', efforts: [] }], skills: [], providers: [] },
    claude: { skills: [{ id: 'fixture-debug', name: 'fixture-debug', description: 'Diagnose a fixture bug', scope: 'Claude CLI' }, { id: 'fixture-review', name: 'fixture-review', description: 'Review a fixture', scope: 'Claude CLI' }],
      models: [{ id: 'sonnet', label: 'Sonnet', efforts: ['low', 'high'] }, { id: 'opus', label: 'Opus', efforts: ['low', 'high'] }], providers: [], defaultModel: 'sonnet' },
    codex: { skills: [{ id: '/fixture/SKILL.md', name: 'fixture-codex', description: 'Codex fixture skill', path: '/fixture/SKILL.md' }],
      models: [{ id: 'codex-test', label: 'Codex test model', efforts: ['low', 'medium', 'high'] }], providers: [{ id: 'proxy', label: 'Fixture gateway' }], defaultModel: 'codex-test', defaultProvider: 'openai' },
  },
  execution: { antigravity: { model: '', provider: '' }, claude: { model: '', provider: '' }, codex: { model: '', provider: '' } }, enhance: { agent: 'claude', model: 'sonnet', provider: '' },
};
const state = (overrides: Partial<ViewState> = {}, chat: Partial<ViewState['chat']> = {}): ViewState => ({
  composer, workspace: 'shop-api', autoSend: true, refine: { mode: 'auto', by: 'Claude · sonnet' },
  agents: { antigravity: { ready: true }, claude: { ready: true }, codex: { ready: true } },
  voice: { phase: 'idle', hasKey: true, stopsOnSilence: true },
  ...overrides,
  chat: { agent: 'claude', mode: 'ask', busy: false, attachments: [], ...chat },
});
const conversation: Entry[] = [
  { kind: 'user', id: 'u1', text: 'Why does the checkout test fail? Fix it.', attachments: ['src/checkout.ts:40-58'],
    refined: 'Find why the checkout test fails and fix the root cause in src/checkout.ts:40-58. Run the checkout tests afterwards and summarise what changed.', refinedBy: 'Claude · sonnet' },
  { kind: 'assistant', id: 'a1', text: "I'll run the tests first to see the failure." },
  { kind: 'tool', id: 't1', title: 'Run', detail: 'npm test -- checkout', status: 'done', output: 'FAIL src/checkout.test.ts\n  expected 107.99, received 108' },
  { kind: 'tool', id: 't2', title: 'Read', detail: 'src/checkout.ts', status: 'done', output: '...' },
  { kind: 'assistant', id: 'a2', text: 'The total is rounded **before** tax is applied:\n\n```ts\nconst total = Math.round(subtotal) * (1 + tax);\n```\n\n| Case | Before | After |\n|---|--:|--:|\n| 10% tax | 108 | 107.99 |\n| No tax | 98 | 98.17 |\n\nI will round once, at the end.' },
  { kind: 'ask', id: 'k1', state: 'pending', ask: { kind: 'permission', title: 'Edit src/checkout.ts', detail: '- const total = Math.round(subtotal) * (1 + tax);\n+ const total = Math.round(subtotal * (1 + tax) * 100) / 100;', canAlways: true } },
];

async function open(page: Page, theme: keyof typeof themes, app: 'vscode' | 'desktop') {
  await page.emulateMedia({ colorScheme: theme });
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: renderWebview({ nonce: 'testnonce', cspSource: origin, script: `${origin}/webview.js`, style: `${origin}/style.css`, app, ...(app === 'desktop' ? { theme: `${origin}/theme.css` } : {}) }) });
    const file = path === '/webview.js' ? 'apps/vscode/dist/webview.js' : path === '/theme.css' ? 'apps/desktop/dist/theme.css' : 'apps/vscode/dist/style.css';
    return route.fulfill({ contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css', body: await readFile(file, 'utf8') });
  });
  // A string, not a function: tsx would inject helpers that do not exist in the page.
  await page.addInitScript(`
    window.posted = [];
    window.spoken = [];
    window.speechTest = { hold: false, noVoices: false };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => window.speechTest.noVoices ? [] : [{ lang: 'ar', name: 'Arabic' }, { lang: 'en-US', name: 'English' }],
      speak: utterance => { window.spoken.push({ text: utterance.text, lang: utterance.lang }); if (!window.speechTest.hold) setTimeout(() => utterance.onend && utterance.onend(), 0); },
      cancel: () => {},
    } });
    window.acquireVsCodeApi = () => ({ postMessage: message => {
      window.posted.push(message);
      if (window.attachmentHostEnabled) window.attachmentHost(message).catch(error => console.error(error.message));
      if (window.permissionHostEnabled) window.permissionHost(message).catch(error => console.error(error.message));
      if (window.queueHostEnabled) window.queueHost(message).catch(error => console.error(error.message));
    }, getState: () => JSON.parse(localStorage.getItem('testView') || 'null'), setState: state => localStorage.setItem('testView', JSON.stringify(state)) });
    document.addEventListener('DOMContentLoaded', () => { for (const [key, value] of Object.entries(${JSON.stringify(app === 'vscode' ? themes[theme] : {})})) document.documentElement.style.setProperty(key, value); });
  `);
  await page.goto(`${origin}/`);
}
// postMessage delivers asynchronously; wait until the view has handled it and painted.
const send = (page: Page, message: HostMessage | DesktopHostMessage) => page.evaluate(`new Promise(done => { window.addEventListener('message', () => requestAnimationFrame(() => requestAnimationFrame(done)), { once: true }); window.postMessage(${JSON.stringify(message)}, '*'); })`);
const posted = (page: Page) => page.evaluate('window.posted') as Promise<{ type: string }[]>;

async function openOptionsSection(page: Page, section: string) {
  if (!await page.locator('#optionsMenu').isVisible()) await page.click('#optionsButton');
  const heading = page.locator(`[data-section="${section}"]`);
  if (await heading.getAttribute('aria-expanded') !== 'true') await heading.click();
}

async function appearanceChecks(page: Page, app: string, host: string) {
  await send(page, { type: 'view', state: state() });
  await openOptionsSection(page, 'chat');
  await page.click('#optionsChat');
  assert.equal(await page.locator('#skillsButton').isVisible(), false);
  await page.locator('#optionsChat').focus(); await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate('document.activeElement.id'), 'optionsDisplay', 'keyboard navigation skips collapsed controls');
  await page.locator('#optionsChat').press('Enter');
  assert.equal(await page.locator('#skillsButton').isVisible(), true);
  await openOptionsSection(page, 'display');
  await page.click('#optionsDisplay');
  assert.equal(await page.locator('[data-display="compact"]').isVisible(), false);
  await page.reload(); await send(page, { type: 'view', state: state() });
  await page.click('#optionsButton');
  assert.equal(await page.getAttribute('#optionsDisplay','aria-expanded'), 'false', 'folded sections survive reload');
  await page.keyboard.press('Escape');
  const hostBackground = await page.locator('body').evaluate(node => getComputedStyle(node).backgroundColor);
  const backgrounds: string[] = [];
  for (const palette of ['midnight','paper','forest']) {
    await openOptionsSection(page,'appearance'); await page.click(`[data-theme="${palette}"]`);
    assert.equal(await page.locator('body').getAttribute('data-jarvis-theme'),palette);
    backgrounds.push(await page.locator('body').evaluate(node => getComputedStyle(node).backgroundColor));
    assert.equal(await page.locator('body').evaluate(node => getComputedStyle(node).colorScheme),palette==='paper'?'light':'dark');
    await openOptionsSection(page,'appearance');
    await page.screenshot({path:`.tmp/ui/${app}-${host}-theme-${palette}.png`,animations:'disabled'});
    await page.keyboard.press('Escape');
  }
  assert.equal(new Set(backgrounds).size,3,'named palettes produce distinct surfaces');
  await page.reload(); await send(page,{type:'view',state:state()});
  assert.equal(await page.locator('body').getAttribute('data-jarvis-theme'),'forest','appearance survives reload');
  await openOptionsSection(page,'appearance');await page.click('[data-theme="host"]');
  assert.equal(await page.locator('body').evaluate(node=>getComputedStyle(node).backgroundColor),hostBackground,'Follow host restores the original appearance');
  await page.evaluate(()=>{ const saved=JSON.parse(localStorage.getItem('testView')!);saved.theme='untrusted-theme';localStorage.setItem('testView',JSON.stringify(saved)); });
  await page.reload();await send(page,{type:'view',state:state()});
  assert.equal(await page.locator('body').getAttribute('data-jarvis-theme'),'host','invalid saved themes fall back to the host');
}

async function chatViewChecks(page: Page, app: string, theme: string) {
  await page.setViewportSize({ width: 650, height: 820 });
  await send(page, { type: 'view', state: state({}, { busy: true }) });
  const work: Entry[] = [
    { kind: 'user', id: 'views-user', text: 'Review this change', attachments: [] },
    { kind: 'assistant', id: 'views-progress', text: 'Checking the code.' },
    { kind: 'thinking', id: 'views-thinking', text: 'Investigating' },
    { kind: 'tool', id: 'views-tool', title: 'Run', detail: 'npm test', status: 'done', output: 'Passed' },
    { kind: 'worker', id: 'worker:review', label: 'Reviewer', status: 'done', prompt: 'Review the code', result: 'Looks good' },
    { kind: 'worker', id: 'worker:test', parentId: 'review', label: 'Tester', status: 'running', prompt: 'Run tests' },
    { kind: 'assistant', id: 'worker-answer', workerId: 'test', text: 'Worker-only report' },
    { kind: 'assistant', id: 'views-final', text: 'Fixed and verified.\n\n| Branch | Evidence |\n|---|---|\n| FT-long-branch-name-HA | Tests passed |' },
  ];
  await send(page, { type: 'entries', entries: work });
  assert.equal(await page.getByText('Worker-only report', { exact: true }).count(), 0);
  await page.locator('#agentMap summary').click();
  await page.locator('[data-worker="test"]').click();
  assert.equal(await page.getByText('Worker-only report', { exact: true }).count(), 1);
  assert.equal(await page.getByText('Checking the code.', { exact: true }).count(), 0);
  assert.equal(await page.locator('#pinnedMessage').isVisible(), false, 'worker views do not offer navigation to a hidden main-agent message');
  assert.match(await page.locator('#input').getAttribute('placeholder') ?? '', /main agent/);
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-agent-view.png`, animations: 'disabled' });
  // The tree: Main agent is the root, Reviewer branches from it, Tester from Reviewer, each with its own status.
  assert.equal(await page.locator('[data-worker=""]').getAttribute('data-status'), 'running', 'the root reflects the busy main agent');
  assert.deepEqual(await page.locator('[data-worker="test"] .agentGuide').evaluateAll(nodes => nodes.map(node => node.className)), ['agentGuide blank', 'agentGuide elbow']);
  assert.deepEqual(await page.locator('[data-worker="review"] .agentGuide').evaluateAll(nodes => nodes.map(node => node.className)), ['agentGuide elbow']);
  assert.equal(await page.locator('[data-worker="review"] .agentState').innerText(), 'Done');
  assert.equal(await page.locator('[data-worker="test"] .agentState').innerText(), 'Working');
  assert.notEqual(await page.locator('[data-worker="review"] .agentState').evaluate(node => getComputedStyle(node).color),
    await page.locator('[data-worker="test"] .agentState').evaluate(node => getComputedStyle(node).color), 'states are colour coded');
  assert.match(await page.locator('#agentMapSummary').innerText(), /Agents\s+2 subagents\s+1 working\s+Viewing subagent/);
  await send(page, { type: 'entry', entry: { kind: 'ask', id: 'views-ask', state: 'pending', ask: { kind: 'permission', title: 'Run checks', canAlways: false } } });
  assert.equal(await page.getByRole('button', { name: 'Allow', exact: true }).count(), 1, 'approval stays reachable from a worker view');
  await page.locator('[data-worker=""]').click();
  await send(page, { type: 'entry', entry: { kind: 'ask', id: 'views-ask', state: 'answered', answer: { kind: 'permission', decision: 'allow' }, ask: { kind: 'permission', title: 'Run checks', canAlways: false } } });
  const column = page.getByRole('separator', { name: 'Resize Branch column' });
  await column.focus(); await column.press('ArrowRight');
  const initial = await page.locator('thead th').first().evaluate(node => node.getBoundingClientRect().width);
  const bounds = (await column.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 100, bounds.y + bounds.height / 2); await page.mouse.up();
  const resized = await page.locator('thead th').first().evaluate(node => node.getBoundingClientRect().width);
  assert.ok(resized >= initial + 90, 'table column grows with the pointer');
  await send(page, { type: 'append', id: 'views-final', delta: '\nAll checks passed.' });
  assert.ok(Math.abs(await page.locator('thead th').first().evaluate(node => node.getBoundingClientRect().width) - resized) < 2, 'streaming preserves resized columns');
  await openOptionsSection(page, 'display'); await page.click('#optionsMenu [data-display="finalOnly"]');
  assert.equal(await page.locator('#entries .thinking').count(), 1, 'live work remains visible');
  await send(page, { type: 'entry', entry: { kind: 'done', id: 'views-done', text: 'Done in 2s' } });
  await send(page, { type: 'view', state: state() });
  assert.equal(await page.locator('#entries .assistant').count(), 1);
  assert.equal(await page.locator('#entries .thinking, #entries .activity, #entries .turnDone').count(), 0);
  assert.match((await page.locator('#entries').innerText()), /Fixed and verified/);
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-final-response.png`, animations: 'disabled' });
  await page.reload();
  await send(page, { type: 'view', state: state() });
  await send(page, { type: 'entries', entries: [...work, { kind: 'done', id: 'views-done', text: 'Done' }] });
  assert.equal(await page.locator('#entries .assistant').count(), 1, 'final-only preference survives reload');
  assert.ok(Math.abs(await page.locator('thead th').first().evaluate(node => node.getBoundingClientRect().width) - resized) < 2, 'table widths survive reload');

  await openOptionsSection(page, 'display'); await page.click('#optionsMenu [data-display="finalOnly"]');
  assert.equal(await page.locator('#entries .thinking').count(), 1, 'full work can be restored');
  await page.click('#optionsButton'); await page.click('#subagentsButton');
  assert.ok((await posted(page)).some(message => message.type === 'subagents'));
  await send(page, { type: 'view', state: state({}, { agent: 'antigravity' }) });
  await page.click('#optionsButton');
  assert.equal(await page.locator('#subagentsButton').isDisabled(), true);
  assert.match(await page.locator('#subagentsHint').innerText(), /does not expose/);
  await page.click('#optionsButton');
  await send(page, { type: 'view', state: state() });
  if (await page.locator('#agentMap').getAttribute('open') !== null) await page.locator('#agentMap summary').click();
}

async function remoteChecks(page: Page, theme: string) {
  await send(page, { type: 'view', state: state() });
  await send(page, { type: 'entries', entries: [{ kind: 'user', id: 'phone-user', text: 'Run the tests', attachments: [], via: 'telegram' }] });
  assert.equal(await page.locator('.msg.user .messageRole').textContent(), 'You · from Telegram');
  await page.screenshot({ path: `.tmp/ui/desktop-${theme}-telegram-badge.png` });
  // A sent prompt can be edited in place and sent again from that point.
  await page.locator('.turn').first().hover();
  await page.getByRole('button', { name: 'Edit this prompt and continue from here' }).click();
  assert.equal(await page.locator('.sentEditor textarea').inputValue(), 'Run the tests');
  assert.match(await page.locator('.sentEditHint').innerText(), /earlier version stays in History/);
  await page.locator('.sentEditor textarea').press('Escape');
  assert.equal(await page.locator('.sentEditor').count(), 0, 'Esc cancels the edit');
  assert.equal(await page.locator('.msg.user .text').textContent(), 'Run the tests');
  await page.getByRole('button', { name: 'Edit this prompt and continue from here' }).click();
  await page.fill('.sentEditor textarea', 'Run only the unit tests');
  await page.screenshot({ path: `.tmp/ui/desktop-${theme}-edit-sent.png` });
  await page.locator('.sentEditor').getByRole('button', { name: 'Send', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'editSent', id: 'phone-user', text: 'Run only the unit tests' });
  const fields = new DesktopSettings(new JsonFile<Record<string, unknown>>('.tmp/ui/remote-settings.json', {})).fields();
  const form = { type: 'settingsForm' as const, fields, voiceKey: false };
  await send(page, { ...form, remote: { token: 'none', on: false, connected: false, status: '' } });
  assert.equal(await page.getAttribute('#remoteToken', 'type'), 'password');
  assert.equal(await page.locator('#remoteSetting .remoteState').textContent(), 'Not connected');
  assert.ok(await page.locator('#remoteSetting .remoteState').evaluate(node => node.classList.contains('tone-gray')));
  // Hidden switch inputs once sat at their place in the long list, outside it, and let the page under the sheet scroll.
  assert.deepEqual(await page.evaluate(`(() => { const app = document.querySelector('.app'); return [app.scrollHeight <= app.clientHeight, app.scrollTop]; })()`), [true, 0], `only the settings list scrolls: ${JSON.stringify(await page.evaluate(() => [...document.querySelector('.app')!.children].map(node => ({ class: node.className, id: node.id, height: node.getBoundingClientRect().height, bottom: node.getBoundingClientRect().bottom, scroll: node.scrollHeight }))))}`);
  await page.locator('.settings .toggle').last().click();
  assert.equal(await page.evaluate(`document.querySelector('.app').scrollTop`), 0, 'toggling a switch does not scroll the page under the sheet');
  assert.equal(await page.getByRole('button', { name: 'Pair phone', exact: true }).count(), 0);
  await page.fill('#remoteToken', 'fixture:token');
  await page.getByRole('button', { name: 'Save token', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'saveRemoteToken', key: 'fixture:token' });
  await send(page, { ...form, remote: { token: 'saved', on: true, connected: false, status: 'Connecting…' } });
  assert.equal(await page.inputValue('#remoteToken'), '', 'saved secrets never return to the view');
  await page.fill('#remoteToken', 'half-typed');
  await send(page, { type: 'remoteSheet', remote: { token: 'saved', on: true, connected: true, status: 'Connected as @jarvis_test_bot.' } });
  assert.equal(await page.locator('#remoteSetting .remoteState').textContent(), 'Ready to pair', 'the open sheet follows the connection');
  assert.ok(await page.locator('#remoteSetting .remoteState').evaluate(node => node.classList.contains('tone-amber')));
  assert.match((await page.locator('#remoteSetting').textContent())!, /Connected as @jarvis_test_bot/);
  assert.equal(await page.inputValue('#remoteToken'), 'half-typed', 'a token being typed survives the update');
  await page.fill('#remoteToken', '');
  await page.getByRole('button', { name: 'Pair phone', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'remotePair' });
  await send(page, { ...form, remote: { token: 'saved', on: true, connected: true, status: 'Connected as @jarvis_test_bot.', code: '123456', codeExpiresAt: Date.now() + 600_000 } });
  assert.match((await page.locator('.settings').textContent())!, /\/start 123456/);
  await page.locator('#remoteToken').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `.tmp/ui/desktop-${theme}-telegram-pairing.png` });
  await send(page, { ...form, remote: { token: 'saved', on: true, connected: true, status: 'Connected.', paired: '@phone_owner' } });
  assert.match((await page.locator('.settings').textContent())!, /Paired with @phone_owner/);
  await send(page, { type: 'remoteSheet', remote: { token: 'saved', on: true, connected: true, paired: '@phone_owner', status: 'Connected.', canAllowFolder: true, currentRepository: '', repositories: [] } });
  await page.getByRole('button', { name: 'Allow current folder', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'remoteAllowFolder' });
  // A moved approved repository: the desktop offers re-approval, and every path is shown as text.
  await send(page, { type: 'remoteSheet', remote: { token: 'saved', on: true, connected: true, paired: '@phone_owner', status: 'Connected.', canAllowFolder: true, currentRepository: '',
    repositories: [{ name: 'shop', path: '/home/developer/shop' }], movedRepository: { name: 'shop', from: '/home/developer/shop', to: '/home/developer/<b id="injected">moved</b>' } } });
  const moved = (await page.locator('.remoteMoved').textContent())!;
  assert.match(moved, /shop was approved at \/home\/developer\/shop\..*same first commit and remote.*Work stays refused until you re-approve it here\./s);
  assert.ok(moved.includes('/home/developer/<b id="injected">moved</b>'), 'the new path is escaped and shown as text');
  assert.equal(await page.locator('#injected').count(), 0, 'a path never becomes markup');
  assert.equal(await page.getByRole('button', { name: 'Allow current folder', exact: true }).count(), 1, 'allowing the folder as a new approval stays available');
  await page.getByRole('button', { name: 'Re-approve shop at this folder', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'remoteReapproveFolder', name: 'shop' });
  await send(page, { type: 'remoteSheet', remote: { token: 'saved', on: true, connected: true, paired: '@phone_owner', status: 'Connected.', canAllowFolder: true, currentRepository: 'project', repositories: [{ name: 'project', path: '/home/developer/project' }] } });
  await page.getByRole('button', { name: 'Revoke project', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'remoteRevokeFolder', name: 'project' });
  await page.getByRole('button', { name: 'Unpair', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'remoteUnpair' });
  await page.locator('.connectionCredentials > summary').click();
  await page.getByRole('button', { name: 'Remove token', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'saveRemoteToken', key: '' });
  await page.keyboard.press('Escape');
  await send(page, { type: 'remoteSheet', remote: { token: 'saved', on: true, connected: false, status: '' } });
  assert.equal(await page.locator('#remoteSetting').count(), 0, 'a closed sheet is not reopened by a status update');
  await send(page, { type: 'entries', entries: [] });
}

/** Dedicated Connections layouts stay usable in the narrow sidebar and the expanded view. */
async function connectionsChecks(page: Page, app: string, theme: string) {
  const viewport = page.viewportSize()!;
  const saved = { token: 'saved' as const, on: true, connected: true, paired: '@phone_owner', status: 'Connected as @fixture_bot.', canAllowFolder: true, currentRepository: 'jarvis', repositories: [{ name: 'jarvis', path: '/home/developer/projects/a-very-long-repository-directory/another-long-directory/Jarvis' }] };
  const { paired: _paired, ...unpaired } = saved;
  for (const width of [650, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await send(page, { type: 'connectionsForm', remote: { ...unpaired, token: 'none', on: false, connected: false, status: '' } });
    assert.equal(await page.getAttribute('#remoteToken', 'type'), 'password');
    await page.getByRole('button', { name: 'Connect existing bot', exact: true }).click();
    assert.deepEqual((await posted(page)).at(-1), { type: 'remoteConnect' });
    const body = page.locator('.connectionsBody');
    assert.ok(await body.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'setup has no horizontal overflow');
    assert.ok((await page.locator('.sheet').boundingBox())!.height <= 750, 'the dialog fits the panel');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-connections-setup-${width}.png`, animations: 'disabled' });
    await send(page, { type: 'connectionsForm', remote: { ...unpaired, code: '123456', pairUrl: 'https://t.me/fixture_bot?start=123456' } });
    await page.getByRole('button', { name: 'Copy command', exact: true }).click();
    assert.deepEqual((await posted(page)).at(-1), { type: 'copy', text: '/start 123456' });
    await page.getByRole('button', { name: 'Open Telegram to pair', exact: true }).click();
    assert.deepEqual((await posted(page)).at(-1), { type: 'openExternal', url: 'https://t.me/fixture_bot?start=123456' });
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-connections-pair-${width}.png`, animations: 'disabled' });
    await send(page, { type: 'connectionsForm', remote: saved });
    assert.equal(await page.locator('details.connectionCredentials').evaluate((node: HTMLDetailsElement) => node.open), false, 'saved credentials stay folded in everyday use');
    await page.getByRole('button', { name: 'Connect this chat', exact: true }).click();
    assert.deepEqual((await posted(page)).at(-1), { type: 'remoteConnect' });
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-connections-ready-${width}.png`, animations: 'disabled' });
    await page.locator('.connectionCredentials summary').click();
    await page.fill('#remoteToken', 'unfinished-token');
    await page.locator('#remoteToken').evaluate((node: HTMLInputElement) => { node.focus(); node.setSelectionRange(4, 4); });
    await send(page, { type: 'remoteSheet', remote: { ...saved, connected: false, status: 'Cannot reach Telegram; retrying.' } });
    assert.equal(await page.inputValue('#remoteToken'), 'unfinished-token');
    assert.equal(await page.locator('#remoteToken').evaluate((node: HTMLInputElement) => document.activeElement === node && node.selectionStart === 4), true, 'status updates preserve the draft, open section, focus and caret');
    assert.ok(await body.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page.locator('.sheetHead button').focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.getByRole('button', { name: 'Agent tool connections (MCP)', exact: true }).evaluate(node => document.activeElement === node), true, 'keyboard focus wraps to the last visible dialog action');
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('.sheetHead button').evaluate(node => document.activeElement === node), true, 'forward Tab wraps to the close button');
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#modal'), false);
  }
  await page.setViewportSize(viewport);
}

async function cacheChecks(page: Page, app: string, theme: string) {
  const viewport = page.viewportSize();
  await send(page, { type: 'entries', entries: [] });
  for (const mode of ['ask', 'auto', 'full', 'plan'] as const) for (const agent of ['claude', 'codex', 'antigravity'] as const) {
    for (const voice of [false, true]) {
      const usage = { windows: [{ label: '5h', usedPercent: 43 }], inputTokens: 1000, outputTokens: 30, contextPercent: 12, costUsd: 0.01,
        ...(agent === 'antigravity' ? {} : { cache: { inputTokens: 1000, readTokens: 700, writeTokens: 150 } }) };
      await send(page, { type: 'view', state: state({ voice: { ...state().voice, phase: voice ? 'transcribing' : 'idle' } }, { agent, mode, busy: true, usage }) });
      assert.match((await page.textContent('#usage'))!, /5h: 43% used/);
      assert.match((await page.textContent('#usage'))!, /Context: 12%/);
      assert.equal(await page.locator('#usage .cacheStat').count(), agent === 'antigravity' ? 0 : 1, `${agent}, ${mode}, ${voice ? 'voice' : 'typed'}`);
      if (agent !== 'antigravity') {
        assert.equal(await page.textContent('#usage .cacheStat'), 'Cache: 70% reused');
        assert.match((await page.getAttribute('#usage .cacheStat', 'title'))!, /700 of 1,000 input tokens reused/);
        assert.match((await page.getAttribute('#usage .cacheStat', 'title'))!, /150 tokens written to cache; writes are not hits/);
        assert.match((await page.getAttribute('#usage .cacheStat', 'title'))!, /not subscription quota saved/);
        // State-only completion updates use the same bar as full host view updates.
        await send(page, { type: 'state', state: { ...state().chat, agent, mode, busy: false, usage } });
        assert.equal(await page.textContent('#usage .cacheStat'), 'Cache: 70% reused');
      }
    }
  }
  // Distinguish a genuine zero-hit result from unavailable data, and never treat writes as hits.
  for (const readTokens of [0, 1000]) {
    await send(page, { type: 'view', state: state({}, { usage: { cache: { inputTokens: 1000, readTokens, writeTokens: 1000 - readTokens } } }) });
    assert.equal(await page.textContent('#usage .cacheStat'), `Cache: ${readTokens / 10}% reused`);
  }
  // Unknown write counts stay unknown, including after switching providers.
  await send(page, { type: 'view', state: state({}, { agent: 'codex', usage: { cache: { inputTokens: 1000, readTokens: 700 } } }) });
  assert.doesNotMatch((await page.getAttribute('#usage .cacheStat', 'title'))!, /tokens written/);
  for (const cache of [null, undefined]) {
    await send(page, { type: 'view', state: state({}, { usage: cache === null ? { cache } : {} }) });
    assert.equal(await page.locator('#usage .cacheStat').count(), 0, 'new/unsupported conversations hide stale cache data');
  }
  const usage = { windows: [{ label: '5h', usedPercent: 43 }], inputTokens: 1000, outputTokens: 30, contextPercent: 12, costUsd: 0.01,
    cache: { inputTokens: 1000, readTokens: 700, writeTokens: 150 } };
  await send(page, { type: 'view', state: state({}, { usage }) });
  await page.setViewportSize({ width: 320, height: 760 });
  assert.ok(await page.locator('#usage .cacheStat').isVisible());
  assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'cache and quota fit a narrow sidebar');
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-cache-narrow.png` });
  await page.setViewportSize({ width: 980, height: 800 });
  assert.ok(await page.locator('#usage .cacheStat').isVisible());
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-cache-wide.png` });
  await send(page, { type: 'view', state: state() });
  if (viewport) await page.setViewportSize(viewport);
}

async function accountChecks(page: Page, app: string, theme: string) {
  const viewport = page.viewportSize();
  await send(page, { type: 'view', state: state() });
  await send(page, { type: 'entries', entries: [] });
  await page.click('#connection');
  assert.equal(await page.textContent('#sheetTitle'), 'Accounts');
  assert.equal(await page.locator('.accountRow').count(), 3);
  await page.click('[data-login="claude"]');
  assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: 'claude', action: 'login' });
  await send(page, { type: 'account', state: { agent: 'claude', action: 'login', busy: true, url: 'https://claude.ai/oauth/authorize?state=fixture' } });
  assert.equal(await page.isDisabled('[data-login="antigravity"]'), true);
  await page.click('button:has-text("Continue in browser")');
  assert.deepEqual((await posted(page)).at(-1), { type: 'openExternal', url: 'https://claude.ai/oauth/authorize?state=fixture' });
  await page.click('button:has-text("Cancel sign-in")');
  assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: 'claude', action: 'cancel' });
  await send(page, { type: 'account', state: { agent: 'claude', action: 'login', busy: false, error: 'Sign-in cancelled.' } });
  assert.match((await page.textContent('.accountNotice'))!, /cancelled/);
  await page.click('[data-logout="codex"]');
  assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: 'codex', action: 'logout' });
  await send(page, { type: 'account', state: { agent: 'codex', action: 'logout', busy: false } });
  // A recent sign-in must not lock the user out of switching away from an exhausted account.
  const paused = { queuePaused: true, queueResumesAt: Date.now() + 3_600_000,
    queue: [{ id: 'account-retry', text: 'Retry after switching accounts', mode: 'ask' as const, attachments: [] }] };
  await send(page, { type: 'view', state: state({}, paused) });
  await send(page, { type: 'account', state: { agent: 'claude', action: 'login', busy: false } });
  for (const provider of ['claude', 'codex', 'antigravity'] as const) {
    assert.equal(await page.isDisabled(`[data-login="${provider}"]`), false, 'paused requests do not block signing in again');
    assert.equal(await page.isDisabled(`[data-logout="${provider}"]`), false, 'sign-out is available immediately after sign-in');
    await page.click(`[data-logout="${provider}"]`);
    assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: provider, action: 'logout' });
    await send(page, { type: 'account', state: { agent: provider, action: 'logout', busy: true } });
    assert.equal(await page.isDisabled(`[data-login="${provider}"]`), true, 'concurrent account changes remain blocked');
    await send(page, { type: 'account', state: { agent: provider, action: 'logout', busy: false } });
    await send(page, { type: 'view', state: state({ agents: { ...state().agents, [provider]: { ready: false } } }, paused) });
    assert.equal(await page.locator(`[data-logout="${provider}"]`).isVisible(), false);
    await page.click(`[data-login="${provider}"]`);
    assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: provider, action: 'login' });
    await send(page, { type: 'account', state: { agent: provider, action: 'login', busy: false } });
    await send(page, { type: 'view', state: state({}, paused) });
    assert.equal(await page.isDisabled(`[data-logout="${provider}"]`), false);
    assert.equal(await page.locator('#queueItems .queueItem').count(), 1, 'account changes keep the queued request');
    assert.equal(await page.locator('#resumeQueue').isVisible(), true, 'retry waits for an explicit Resume');
  }
  await send(page, { type: 'view', state: state({}, { ...paused, queuePaused: false }) });
  assert.equal(await page.isDisabled('[data-login="claude"]'), true, 'a running queue still blocks account changes');
  await send(page, { type: 'view', state: state({}, { ...paused, busy: true }) });
  assert.equal(await page.isDisabled('[data-logout="claude"]'), true, 'active work still blocks account changes');
  await send(page, { type: 'view', state: state() });
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'accounts fit a narrow sidebar');
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-accounts-narrow.png` });
  await page.focus('.sheetHead button'); await page.keyboard.press('Shift+Tab');
  assert.ok(await page.evaluate('document.activeElement.closest(".sheet") !== null'), 'keyboard focus stays in the sheet');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate('document.activeElement.id'), 'connection', 'dismissal restores focus');
  assert.equal(await page.evaluate('document.querySelector(".top").inert'), false);
  // Several logins per agent: names are text only, every action names the stored account, and the header shows the one in use.
  const accounts = {
    claude: { multiple: true, items: [
      { id: 'main', label: 'Main login', main: true, active: false, signedIn: true, outUntil: Date.now() + 3_600_000 },
      { id: '0badf00d', label: 'Work <img src=x onerror=alert(1)>', main: false, active: true, signedIn: true },
      { id: 'deadbeef', label: 'Spare', main: false, active: false, signedIn: false }] },
    codex: { multiple: true, items: [{ id: 'main', label: 'Main login', main: true, active: true, signedIn: true }] },
    antigravity: { multiple: false, items: [{ id: 'main', label: 'Main login', main: true, active: true, signedIn: true }] } };
  const failover = { accounts: true, providers: false, order: ['claude', 'codex'] as AgentId[] };
  await send(page, { type: 'view', state: { ...state(), accounts, failover } });
  assert.match((await page.textContent('#connection'))!, /^Work <img src=x onerror=alert\(1\)> · /, 'the header names the account in use');
  assert.match((await page.getAttribute('#connection', 'aria-label'))!, /^Manage accounts\. Work /, 'and says so to screen readers');
  const outAccounts = { ...accounts, claude: { ...accounts.claude, items: accounts.claude.items.map(item => item.active ? { ...item, outUntil: Date.now() + 3_600_000 } : item) } };
  await send(page, { type: 'view', state: { ...state(), accounts: outAccounts, failover } });
  assert.match((await page.textContent('#connection'))!, /^Work .* · out until [^·]+ · /, 'the quota state comes before the email');
  assert.equal(await page.locator('#connection.limited').count(), 1);
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-accounts-header-limited.png`, clip: { x: 0, y: 0, width: 980, height: 120 } });
  await send(page, { type: 'view', state: { ...state(), accounts, failover } });
  assert.equal(await page.locator('#connection.limited').count(), 0);
  await page.click('#connection');
  const claudeRow = page.locator('.accountRow[data-provider="claude"]');
  assert.equal(await claudeRow.locator('.accountLine').count(), 3);
  assert.equal(await page.locator('.accountList img').count(), 0, 'account names are text, never markup');
  assert.match((await claudeRow.locator('[data-account="main"]').textContent())!, /Out of quota until/);
  assert.match((await claudeRow.locator('[data-account="deadbeef"]').textContent())!, /Needs a sign-in/);
  assert.equal(await claudeRow.locator('[data-account="0badf00d"] button').count(), 0, 'the account in use cannot be chosen again or removed');
  await claudeRow.locator('[data-account="main"] button', { hasText: 'Use' }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: 'claude', action: 'use', account: 'main' });
  await claudeRow.locator('[data-account="deadbeef"] button', { hasText: 'Sign in' }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: 'claude', action: 'login', account: 'deadbeef' });
  assert.equal(await claudeRow.locator('[role="list"] [role="listitem"]').count(), 3, 'the accounts are a list');
  assert.equal(await claudeRow.locator('[data-account="0badf00d"]').getAttribute('aria-current'), 'true');
  // Removing deletes a sign-in, so it asks first; Keep cancels and returns focus to Remove.
  const removals = (await posted(page)).length;
  await claudeRow.locator('[data-account="deadbeef"] [data-action="remove"]').click();
  assert.match((await claudeRow.locator('[data-account="deadbeef"]').textContent())!, /Remove it and its sign-in\?/);
  assert.equal(await page.evaluate('document.activeElement.dataset.action'), 'keep', 'the safe choice has focus');
  await claudeRow.screenshot({ path: `.tmp/ui/${app}-${theme}-accounts-confirm-remove.png` });
  await page.keyboard.press('Enter');
  assert.equal((await posted(page)).length, removals, 'Keep removes nothing');
  assert.equal(await page.evaluate('document.activeElement.dataset.action'), 'remove');
  await claudeRow.locator('[data-account="deadbeef"] [data-action="remove"]').click();
  await claudeRow.locator('[data-account="deadbeef"] [data-action="confirm-remove"]').click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: 'claude', action: 'remove', account: 'deadbeef' });
  // Names are checked before anything is sent.
  const adds = (await posted(page)).length;
  await claudeRow.locator('.accountAdd button').click();
  assert.match((await claudeRow.locator('.accountAddProblem').textContent())!, /Enter a name/);
  assert.equal(await claudeRow.locator('.accountAdd input').getAttribute('aria-invalid'), 'true');
  await claudeRow.locator('.accountAdd input').fill('spare');
  await page.keyboard.press('Enter');
  assert.match((await claudeRow.locator('.accountAddProblem').textContent())!, /already exists/);
  assert.equal((await posted(page)).length, adds, 'invalid names are not sent');
  await claudeRow.locator('.accountAdd input').fill('  Personal ');
  assert.equal(await claudeRow.locator('.accountAddProblem').isVisible(), false, 'typing clears the problem');
  await claudeRow.locator('.accountAdd button').click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'account', agent: 'claude', action: 'add', label: 'Personal' });
  // Results show at the top of the sheet; a sign-in in progress shows on its own line.
  await send(page, { type: 'account', state: { agent: 'claude', action: 'login', busy: true, account: 'deadbeef' } });
  assert.match((await claudeRow.locator('[data-account="deadbeef"]').textContent())!, /Waiting for sign-in in your browser/);
  await send(page, { type: 'account', state: { agent: 'claude', action: 'login', busy: false, account: 'deadbeef', message: '"Spare" is signed in. Choose Use to switch Claude to it.' } });
  assert.equal(await page.textContent('.accounts > .accountNotice'), '"Spare" is signed in. Choose Use to switch Claude to it.');
  await page.locator('.sheet').screenshot({ path: `.tmp/ui/${app}-${theme}-accounts-status.png` });
  await send(page, { type: 'account', state: { agent: 'claude', action: 'add', busy: false, error: 'An account named "Work" already exists.' } });
  assert.equal(await page.locator('.accounts > .accountNotice.problem').count(), 1);
  // Focus stays on the same action of the same account when the list changes underneath it.
  await claudeRow.locator('[data-account="main"] [data-action="use"]').focus();
  const changed = { ...accounts, claude: { ...accounts.claude, items: accounts.claude.items.map(item => item.id === 'deadbeef' ? { ...item, signedIn: true } : item) } };
  await send(page, { type: 'view', state: { ...state(), accounts: changed, failover } });
  assert.deepEqual(await page.evaluate('[document.activeElement.dataset.action, document.activeElement.closest(".accountLine").dataset.account]'), ['use', 'main']);
  await send(page, { type: 'view', state: { ...state(), accounts, failover } });
  assert.equal(await page.locator('.accountRow[data-provider="antigravity"] .accountAdd').count(), 0);
  assert.match((await page.textContent('.accountRow[data-provider="antigravity"] .accountNote'))!, /One login/);
  const toggles = page.locator('.accountFailover input');
  assert.equal(await toggles.nth(0).isChecked(), true); assert.equal(await toggles.nth(1).isChecked(), false);
  assert.match((await page.textContent('.accountFailover'))!, /Claude → Codex/);
  await page.locator('.accountFailover .toggle').nth(1).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'failover', accounts: true, providers: true });
  // Running work locks sign-in on a stored account, like the provider's own Sign in button.
  await send(page, { type: 'view', state: { ...state({}, { busy: true }), accounts, failover } });
  assert.equal(await claudeRow.locator('[data-account="deadbeef"] button', { hasText: 'Sign in' }).isDisabled(), true);
  assert.equal(await claudeRow.locator('[data-account="main"] button', { hasText: 'Use' }).isDisabled(), false, 'choosing an account never waits for running work');
  await send(page, { type: 'view', state: { ...state(), accounts, failover } });
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'several accounts fit a narrow sidebar');
  const narrowest = await page.locator('.accountName').evaluateAll(names => Math.min(...names.map(name => name.getBoundingClientRect().width)));
  assert.ok(narrowest >= 100, `account names keep a readable width beside their actions (${narrowest}px)`);
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-accounts-multiple-narrow.png` });
  await claudeRow.screenshot({ path: `.tmp/ui/${app}-${theme}-accounts-multiple-claude.png` });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 980, height: 800 });
  await send(page, { type: 'view', state: state({}, { agent: 'antigravity' }) });
  assert.equal(await page.getAttribute('body', 'data-tint'), 'antigravity');
  assert.equal(await page.getAttribute('[data-agent="antigravity"]', 'aria-checked'), 'true');
  await page.click('#runModelButton');
  assert.equal(await page.inputValue('#optionAgent'), 'antigravity');
  assert.match((await page.textContent('#optionModel'))!, /Gemini 4 Neon \(Low\)/);
  assert.equal(await page.isDisabled('#optionProvider'), true);
  assert.equal(await page.isDisabled('#optionEffort'), true, 'Antigravity effort is never guessed');
  await page.keyboard.press('Escape');
  await send(page, { type: 'view', state: state() });
  if (viewport) await page.setViewportSize(viewport);
}

/** Drive the production attachment validator and Chat from the view, with file-picker results and agents simulated. */
async function multipleAttachments(page: Page) {
  let updates = Promise.resolve();
  const emit = (message: HostMessage) => { updates = updates.then(() => send(page, message)).then(() => {}); };
  const runs: TurnInput[] = [];
  const agent = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; },
    async complete() { return ''; }, async run(input) { runs.push(input); }, dispose() {} });
  const chat = new Chat({ claude: agent('claude'), antigravity: agent('antigravity'), codex: agent('codex') }, '/fixture', { conversation: () => undefined, remember: () => {} }, emit);
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const selections: PickedFile[][] = [
    [{ name: 'first.ts', bytes: Buffer.from('first') }, { name: 'broken.png', bytes: Buffer.from('invalid image') },
      { name: 'one.png', bytes: png }, { name: 'two.png', bytes: png }],
    [{ name: 'notes.md', bytes: Buffer.from('notes') }, { name: 'one.png', bytes: Buffer.from('invalid replacement') }],
  ];
  let release!: () => void;
  const picking = new Promise<void>(resolve => { release = resolve; });
  const attach = (files: PickedFile[]) => {
    const failures = attachPickedFiles(files, file => chat.attach(file));
    if (failures.length) emit({ type: 'toast', text: failures.join('\n'), attachment: true });
  };
  await page.exposeFunction('attachmentHost', async (message: ClientMessage) => {
    if (message.type === 'attach' && message.kind === 'browse') {
      emit({ type: 'attaching', active: true });
      try { await picking; attach(selections.shift() ?? []); }
      finally { emit({ type: 'attaching', active: false }); }
    } else if (message.type === 'file') attach([{ name: message.name, bytes: attachmentBytes(message.base64) }]);
    else if (message.type === 'image') chat.attach({ id: crypto.randomUUID(), label: message.name, content: '', image: imageInput(message.base64, message.mimeType) });
    else if (message.type === 'detach') chat.detach(message.id);
    else if (message.type === 'send') await chat.send(message.text);
    await updates;
  });
  await send(page, { type: 'entries', entries: [] });
  await send(page, { type: 'view', state: state({}, chat.state) });
  await page.evaluate('window.attachmentHostEnabled = true');
  try {
    await page.click('#attach'); await page.click('[data-attach="browse"]');
    await page.fill('#input', 'Compare the files'); await page.press('#input', 'Enter');
    assert.equal(await page.isDisabled('#send'), true, 'Send waits for the whole picker selection');
    assert.equal(runs.length, 0);
    release();
    await page.waitForFunction(() => document.querySelectorAll('#attachments .chip').length === 3 && !(document.querySelector('#send') as HTMLButtonElement).disabled);
    assert.match((await page.textContent('#toast'))!, /broken.png/);
    assert.equal(await page.locator('#attachments img').count(), 2);
    await page.click('#attach'); await page.click('[data-attach="browse"]');
    await page.waitForFunction(() => document.querySelectorAll('#attachments .chip').length === 4 && !(document.querySelector('#send') as HTMLButtonElement).disabled);
    assert.match((await page.textContent('#toast'))!, /one.png/);
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([0])], 'bad.bin'));
      data.items.add(new File([new Uint8Array([255])], 'bad-utf8.txt'));
      data.items.add(new File(['third'], 'third.md'));
      data.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10])], 'one.png'));
      document.getElementById('log').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitForFunction(() => document.querySelectorAll('#attachments .chip').length === 6 && !(document.querySelector('#send') as HTMLButtonElement).disabled);
    assert.match((await page.textContent('#toast'))!, /bad.bin/);
    assert.match((await page.textContent('#toast'))!, /bad-utf8.txt/, 'multiple failed drops remain listed together');
    await page.click('#attachments .chip:has-text("first.ts") button[aria-label^="Remove"]');
    await page.waitForFunction(() => document.querySelectorAll('#attachments .chip').length === 5);
    await page.press('#input', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('#attachments .chip').length === 0 && document.querySelectorAll('#entries .user .chip').length === 5);
    assert.equal(runs.length, 1); assert.equal(runs[0]?.images?.length, 3);
    assert.match(runs[0]!.text, /Attached file notes.md:/); assert.match(runs[0]!.text, /Attached file third.md:/);
    assert.doesNotMatch(runs[0]!.text, /Attached file first.ts:/);
    // Browsers commonly name every clipboard image image.png, within and across pastes.
    await page.fill('#input', 'Compare pasted images');
    for (const count of [2, 1]) {
      await page.evaluate(`(() => {
        const data = new DataTransfer();
        for (let i = 0; i < ${count}; i++) data.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10])], 'image.png', { type: 'image/png' }));
        if (${count} === 1) data.setData('text/plain', ' plus context');
        document.getElementById('input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      })()`);
    }
    await page.waitForFunction(() => document.querySelectorAll('#attachments img').length === 3 && !(document.querySelector('#send') as HTMLButtonElement).disabled);
    assert.match(await page.inputValue('#input'), /plus context/);
    await page.press('#input', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('#attachments .chip').length === 0);
    assert.equal(runs.length, 2); assert.equal(runs[1]?.images?.length, 3);
    assert.match(runs[1]!.text, /Compare pasted images.*plus context/);

    // A large drop keeps the first valid files and still permits same-name replacement at capacity.
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      for (let i = 0; i < 12; i++) data.items.add(new File([String(i)], 'file' + i + '.txt'));
      data.items.add(new File(['replacement'], 'file0.txt'));
      document.getElementById('log').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitForFunction(() => document.querySelectorAll('#attachments .chip').length === 10 && !(document.querySelector('#send') as HTMLButtonElement).disabled);
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent?.includes('file11.txt: Attach up to 10'));
    await page.evaluate('window.attachmentHost({ type: "ready" })');
    assert.match((await page.textContent('#toast'))!, /file11.txt: Attach up to 10/);
    assert.deepEqual(chat.state.attachments.map(file => file.label), [...Array.from({ length: 9 }, (_, i) => `file${i + 1}.txt`), 'file0.txt']);
  } finally {
    await page.evaluate('window.attachmentHostEnabled = false'); chat.dispose(); await updates;
  }
}

/** Queued requests are edited in place against the real shared Chat: text, image viewing, adding and removing files. */
async function queueEditorChecks(page: Page, app: string, theme: string) {
  let updates = Promise.resolve();
  // Late updates after a failed assertion must not hide that failure behind a closed-page error.
  const emit = (message: HostMessage) => { updates = updates.then(() => send(page, message)).then(() => {}, () => {}); };
  const runs: TurnInput[] = [];
  let release!: () => void;
  const running = new Promise<void>(resolve => { release = resolve; });
  const agent = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; },
    async complete() { return ''; }, async run(input) { runs.push(input); if (runs.length === 1) await running; }, dispose() {} });
  const chat = new Chat({ claude: agent('claude'), antigravity: agent('antigravity'), codex: agent('codex') }, '/fixture', { conversation: () => undefined, remember: () => {} }, emit);
  const target = (queued: string | undefined) => (file: Parameters<Chat['attach']>[0]) => queued ? chat.attachQueued(queued, file) : chat.attach(file);
  const work: Promise<void>[] = [];
  await page.exposeFunction('queueHost', async (message: ClientMessage) => {
    try {
      if (message.type === 'send') work.push(chat.send(message.text));
      else if (message.type === 'image') target(message.queued)({ id: crypto.randomUUID().slice(0, 8), label: message.name, content: '', image: imageInput(message.base64, message.mimeType) });
      else if (message.type === 'file') attachPickedFiles([{ name: message.name, bytes: attachmentBytes(message.base64) }], target(message.queued));
      else if (message.type === 'attach' && message.kind === 'browse') attachPickedFiles([{ name: 'extra.txt', bytes: Buffer.from('extra context') }], target(message.queued));
      else if (message.type === 'detach') message.queued ? chat.detachQueued(message.queued, message.id) : chat.detach(message.id);
      else if (message.type === 'editQueued') chat.editQueued(message.id);
      else if (message.type === 'saveQueued') work.push(chat.saveQueued(message.id, message.text));
      else if (message.type === 'cancelQueued') work.push(chat.cancelQueued(message.id));
    } catch (error) { emit({ type: 'toast', text: error instanceof Error ? error.message : String(error) }); }
    await updates;
  });
  await send(page, { type: 'entries', entries: [] });
  await send(page, { type: 'view', state: state({}, chat.state) });
  await page.evaluate('window.queueHostEnabled = true');
  const postedBefore = (await posted(page)).length;
  try {
    await page.fill('#input', 'Run the long task'); await page.press('#input', 'Enter');
    await page.waitForFunction(() => document.querySelector('#stop:not([hidden])'));
    await page.fill('#input', 'Fix the login bug shown here');
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10])], 'login.png', { type: 'image/png' }));
      document.getElementById('input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitForFunction(() => document.querySelectorAll('#attachments img').length === 1);
    await page.press('#input', 'Enter');
    await page.fill('#input', 'Then update the changelog'); await page.press('#input', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('#queueItems .queueItem').length === 2);
    assert.match(await page.textContent('#queueItems .queueItem:first-child .queueFiles') ?? '', /1/, 'collapsed rows show how many files are attached');

    await page.click('#queueItems .queueItem:first-child [aria-label^="Edit queued request"]');
    await page.waitForSelector('.queueEditor textarea');
    assert.equal(await page.inputValue('.queueEditor textarea'), 'Fix the login bug shown here');
    assert.equal(await page.locator('.queueEditor .chip img').count(), 1, 'queued images show a thumbnail while editing');
    await page.click('.queueEditor .chipOpen');
    assert.equal(await page.textContent('#sheetTitle'), 'login.png');
    assert.equal(await page.locator('.sheet img.attachmentView').count(), 1, 'a queued image opens in a viewer');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('modal')!.hidden);

    await page.fill('.queueEditor textarea', 'Fix the login bug, then add a regression test');
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File(['login notes'], 'notes.md'));
      document.querySelector('.queueEditor').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitForFunction(() => document.querySelectorAll('.queueEditor .chip').length === 2);
    assert.equal(await page.inputValue('.queueEditor textarea'), 'Fix the login bug, then add a regression test', 'unsaved text survives attachment updates');
    assert.equal(await page.locator('#attachments .chip').count(), 0, 'files dropped on the queue editor never reach the composer');
    await page.click('.queueEditor .chip:has-text("login.png") [aria-label^="Remove attachment"]');
    await page.waitForFunction(() => document.querySelectorAll('.queueEditor .chip').length === 1);
    await page.click('.queueEditor .chipButton');
    await page.waitForFunction(() => document.querySelectorAll('.queueEditor .chip').length === 2);
    await page.click('.queueEditor .chipOpen:has-text("notes.md")');
    assert.match(await page.textContent('.sheet .attachmentText') ?? '', /login notes/, 'text attachments show what will be sent');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('modal')!.hidden);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-queue-editor.png`, animations: 'disabled' });
    await page.press('.queueEditor textarea', 'Control+Enter');
    await page.waitForFunction(() => !document.querySelector('.queueEditor'));
    assert.match(await page.textContent('#queueItems .queueItem:first-child') ?? '', /regression test/);

    await page.click('#queueItems .queueItem:nth-child(2) .queueText');
    await page.fill('.queueEditor textarea', 'Discard this change');
    await page.press('.queueEditor textarea', 'Escape');
    await page.waitForFunction(() => !document.querySelector('.queueEditor'));
    assert.match(await page.textContent('#queueItems .queueItem:nth-child(2)') ?? '', /Then update the changelog/, 'Esc cancels the edit');
    const during = (await posted(page)).slice(postedBefore);
    assert.equal(during.some(item => item.type === 'stop'), false, 'Esc in the queue editor does not stop the running request');
    assert.equal(during.filter(item => item.type === 'cancelQueued').length, 1);

    release(); await Promise.all(work); await updates;
    await page.waitForFunction(() => document.querySelectorAll('#queueItems .queueItem').length === 0);
    assert.deepEqual(runs.map(run => run.text.split('\n')[0]), ['Run the long task', 'Fix the login bug, then add a regression test', 'Then update the changelog']);
    assert.match(runs[1]!.text, /login notes/); assert.match(runs[1]!.text, /extra context/);
    assert.equal(runs[1]!.images, undefined, 'the removed image is not sent');
  } finally {
    await page.evaluate('window.queueHostEnabled = false'); chat.dispose(); await updates;
  }
}

async function awayChecks(page: Page, app: string, theme: string) {
  const away: import('../apps/vscode/src/away.js').AwaySnapshot = {
    enabled: false, checkedAt: Date.now(), project: 'مشروع طويل / real-project', host: app,
    checks: [{ id: 'telegram', label: 'Telegram', level: 'ok', detail: 'Paired and online.' },
      { id: 'power', label: 'Laptop power', level: 'warning', detail: 'Check the laptop remains powered and awake.' }],
    tasks: [{ id: 'chat', title: '<img src=x onerror=alert(1)> Run tests', state: 'waiting', queued: 2, agent: 'codex', local: true }],
    routines: [{ name: 'repo-watch', repository: 'project', agent: 'codex', enabled: true, status: 'running', nextAt: Date.now() + 60_000, reportPending: true }],
    recent: [{ title: 'Read README', outcome: 'done', at: Date.now() }],
  };
  await send(page, { type: 'awayForm', away });
  const body = page.locator('.awayBody');
  assert.equal(await body.locator('img').count(), 0, 'host labels are text, never HTML');
  assert.match(await body.innerText(), /Needs your answer|report waiting for delivery|Read README/);
  const start = page.getByRole('button', { name: 'Start Away mode', exact: true });
  assert.equal(await start.isDisabled(), true);
  const review = page.getByRole('checkbox'); await review.check(); await start.click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'away', action: 'start', reviewed: true });
  await send(page, { type: 'awayForm', away: { ...away, enabled: true } });
  await page.getByRole('button', { name: 'Send summary to Telegram', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'away', action: 'summary' });
  await send(page, { type: 'awayForm', away: { ...away, enabled: true } });
  const stop = page.getByRole('button', { name: 'End Away mode', exact: true }); await stop.focus();
  await send(page, { type: 'awayStatus', away: { ...away, enabled: true, tasks: [] } });
  assert.equal(await stop.evaluate(node => document.activeElement === node), true, 'live updates preserve control focus');
  assert.match(await body.innerText(), /No active tasks/);
  for (const width of [650, 320]) {
    await page.setViewportSize({ width, height: 820 });
    assert.equal(await body.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, 'Away dashboard fits a narrow panel');
    await page.screenshot({ path: '.tmp/ui/away-' + app + '-' + theme + '-' + width + '.png', animations: 'disabled' });
  }
  await stop.click(); assert.deepEqual((await posted(page)).at(-1), { type: 'away', action: 'stop' });
  await send(page, { type: 'awayForm', away: { ...away, checks: [{ id: 'telegram', label: 'Telegram', level: 'blocked', detail: 'Connect first.' }] } });
  assert.equal(await start.isDisabled(), true); assert.equal(await page.getByRole('button', { name: 'Send summary to Telegram', exact: true }).isDisabled(), true);
  await page.locator('.sheetHead button').click();
  await send(page, { type: 'awayStatus', away }); assert.equal(await page.locator('#modal').isVisible(), false, 'background updates never reopen a closed dashboard');
  await page.setViewportSize({ width: 380, height: 760 });
}

async function routinesChecks(page: Page, app: string, theme: string) {
  type Snapshot = import('../apps/vscode/src/protocol.js').RoutinesSnapshot;
  const now = Date.now();
  const snapshot: Snapshot = { paired: true, connected: true, repositories: ['jarvis', 'docs'], currentRepository: 'jarvis', defaults: { agent: 'claude', mode: 'plan' }, autoAllowed: false,
    routines: [{ name: 'hourly-check', repository: 'jarvis', prompt: '<img src=x onerror=alert(1)> Check git status and summarize.', every: '1h', agent: 'codex', mode: 'ask', enabled: true, status: 'done', nextAt: now + 3_600_000, lastAt: now - 60_000, reportPending: true }] };
  await send(page, { type: 'routinesForm', routines: snapshot });
  await page.locator('#sheetTitle', { hasText: 'Routines' }).waitFor();
  const body = page.locator('.routinesBody');
  assert.equal(await body.locator('img').count(), 0, 'routine text is never HTML');
  assert.match(await body.innerText(), /hourly-check · jarvis[\s\S]*Every 1h · codex \/ ask · Last run done[\s\S]*Report waiting to send/);
  await page.getByRole('button', { name: 'Run now', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'routines', action: 'run', name: 'hourly-check' });
  assert.equal(await page.getByRole('button', { name: 'Run now', exact: true }).isDisabled(), true, 'one request at a time');
  await send(page, { type: 'routinesForm', routines: { ...snapshot, routines: [{ ...snapshot.routines[0]!, status: 'running' }] } });
  assert.equal(await page.getByRole('button', { name: 'Run now', exact: true }).isDisabled(), true, 'a running routine cannot be queued again');
  const stop = page.getByRole('button', { name: 'Stop', exact: true }); await stop.focus();
  await send(page, { type: 'routinesStatus', routines: { ...snapshot, routines: [{ ...snapshot.routines[0]!, status: 'running', reportPending: false }] } });
  assert.equal(await stop.evaluate(node => document.activeElement === node), true, 'live updates keep row focus');
  await send(page, { type: 'routinesStatus', routines: snapshot });
  const before = (await posted(page)).length;
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  assert.equal((await posted(page)).length, before, 'removal needs confirmation');
  await page.getByRole('button', { name: 'Confirm remove', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'routines', action: 'remove', name: 'hourly-check' });
  assert.equal(await page.getByRole('button', { name: 'Confirm remove', exact: true }).count(), 0, 'a sent removal disarms the confirmation');
  await send(page, { type: 'routinesForm', routines: snapshot });

  await page.getByRole('button', { name: 'New routine', exact: true }).click();
  const form = page.locator('.routineForm:not(.missionForm)');
  assert.equal(await form.locator('select').nth(0).inputValue(), 'jarvis', 'the open repository is preselected');
  assert.equal(await form.locator('select').nth(1).inputValue(), 'claude', 'new routines start from the Telegram chat agent');
  assert.equal(await form.locator('select').nth(2).inputValue(), 'plan');
  assert.equal(await form.locator('option[value="auto"]').count(), 0, 'auto is offered only within the phone ceiling');
  const submit = page.getByRole('button', { name: 'Create routine', exact: true });
  await form.getByLabel('Name').fill('Hourly Check');
  await form.getByLabel('Task').fill('Summarize new commits.');
  assert.equal(await submit.isDisabled(), true); assert.match(await form.innerText(), /lowercase letters/);
  await form.getByLabel('Name').fill('hourly-check');
  assert.match(await form.innerText(), /already exists/);
  await form.getByLabel('Name').fill('nightly');
  await form.getByLabel('Schedule').fill('weekdays 25:00');
  assert.match(await form.innerText(), /schedule such as/, 'an invalid schedule explains the accepted forms');
  await form.getByLabel('Schedule').fill('weekdays 09:00 UTC');
  assert.match(await form.locator('.schedulePreview').innerText(), /^Next: .+, .+, .+ \(UTC\)$/, 'the next runs are previewed while typing');
  await form.getByLabel('Schedule').fill('12h');
  await form.getByLabel('Repository').selectOption('docs');
  await submit.click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'routines', action: 'create', name: 'nightly', repository: 'docs', every: '12h', prompt: 'Summarize new commits.', agent: 'claude', mode: 'plan', notify: 'always', catchUp: 'once', destinations: ['telegram'] });
  await send(page, { type: 'toast', text: 'At most 20 routines can be saved.' });
  await send(page, { type: 'routinesForm', routines: snapshot });
  assert.equal(await form.isVisible(), true, 'a refused create keeps the draft');
  assert.equal(await form.getByLabel('Task').inputValue(), 'Summarize new commits.');
  await submit.click();
  await send(page, { type: 'routinesForm', routines: { ...snapshot, routines: [...snapshot.routines, { name: 'nightly', repository: 'docs', prompt: 'Summarize new commits.', every: '12h', agent: 'claude', mode: 'plan', enabled: true, status: 'not run', nextAt: now, reportPending: false }] } });
  assert.equal(await form.isVisible(), false, 'a saved routine closes the form');

  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  assert.equal(await form.getByLabel('Name').isDisabled(), true); assert.equal(await form.getByLabel('Repository').isDisabled(), true);
  await form.getByLabel('Schedule').fill('30m'); await form.getByLabel('Reports').selectOption('changes');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'routines', action: 'edit', name: 'hourly-check', every: '30m', prompt: snapshot.routines[0]!.prompt, agent: 'codex', mode: 'ask', notify: 'changes', catchUp: 'once', destinations: ['telegram'] });
  await send(page, { type: 'routinesForm', routines: { ...snapshot, routines: [{ ...snapshot.routines[0]!, every: '30m' }] } });
  assert.equal(await form.isVisible(), false);

  // Run history, mission control and the decision queue.
  const rich: Snapshot = { ...snapshot, timezone: 'UTC', email: { configured: true, addresses: [{ address: 'me@example.com', verified: true }] },
    routines: [{ ...snapshot.routines[0]!, every: 'weekdays 09:00 UTC', notify: 'changes', destinations: ['telegram', 'email:me@example.com'], upcoming: [now + 3_600_000],
      runs: [{ id: 'r1', trigger: 'catch-up', status: 'done', startedAt: now - 120_000, durationMs: 90_000, missed: 2, reason: 'The host was asleep or suspended at the scheduled time.', summary: '<b>2 new commits</b>',
        deliveries: [{ id: 'd1', destination: 'telegram', state: 'sent', attempts: 1 }, { id: 'd2', destination: 'email:me@example.com', state: 'failed', attempts: 6, error: 'Refused' }] }] }],
    missions: [{ name: 'fix-paging', repository: 'jarvis', objective: 'Fix the off-by-one.', acceptance: [], agent: 'claude', mode: 'ask', state: 'awaiting', usedMinutes: 3, maxMinutes: 120, updatedAt: now,
      steps: [{ id: 1, title: 'Reproduce', state: 'verified', checkpoint: false, verify: 'npm test', evidence: { command: 'npm test', passed: true, exitCode: 0 } }, { id: 2, title: 'Fix', state: 'claimed', checkpoint: true }]}],
    decisions: [{ id: 'abcd1234', mission: 'fix-paging', kind: 'checkpoint', text: 'Checkpoint after step 2.', createdAt: now, options: [{ value: 'continue', label: 'Continue' }, { value: 'abort', label: 'Abort' }] },
      { id: 'd2', delivery: 'd2', kind: 'delivery', text: 'Report failed after 6 attempts.', createdAt: now, options: [{ value: 'retry', label: 'Retry' }, { value: 'discard', label: 'Discard' }] }] };
  await send(page, { type: 'routinesForm', routines: rich });
  const text = await body.innerText();
  assert.match(text, /Waiting for you \(2\)/i); assert.match(text, /npm test: passed/); assert.match(text, /Agent claim, not verified/);
  assert.match(text, /To Telegram, me@example\.com/); assert.match(text, /Changes only/);
  assert.equal(await body.locator('b').count(), 0, 'run summaries are text');
  await body.locator('.routineHistory summary').click();
  assert.match(await body.locator('.routineHistory').innerText(), /catch-up · done in 2m · 2 missed[\s\S]*asleep[\s\S]*Telegram: sent · me@example\.com: failed/);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'missions', action: 'decide', option: 'continue', name: 'fix-paging', decision: 'abcd1234' });
  await send(page, { type: 'routinesForm', routines: rich });
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'missions', action: 'decide', option: 'retry', delivery: 'd2' });
  await send(page, { type: 'routinesForm', routines: rich });
  await page.getByRole('button', { name: 'New mission', exact: true }).click();
  const missionForm = page.locator('.missionForm');
  await missionForm.getByLabel('Name').fill('ship-docs'); await missionForm.getByLabel('Objective').fill('Document the jobs feature.');
  await missionForm.getByLabel('Acceptance criteria').fill('- Links resolve\nGuide explains DST');
  await page.getByRole('button', { name: 'Start planning', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'missions', action: 'create', name: 'ship-docs', repository: 'jarvis', objective: 'Document the jobs feature.', agent: 'claude', acceptance: ['Links resolve', 'Guide explains DST'] });
  await send(page, { type: 'routinesForm', routines: { ...rich, missions: [...rich.missions!, { ...rich.missions![0]!, name: 'ship-docs', state: 'planning', steps: [] }] } });
  assert.equal(await missionForm.isVisible(), false, 'a created mission closes its form');
  await page.getByRole('button', { name: 'New routine', exact: true }).click();
  assert.equal(await form.getByLabel('me@example.com').isVisible(), true, 'verified email addresses are offered as destinations');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await send(page, { type: 'routinesForm', routines: snapshot });

  for (const width of [650, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.getByRole('button', { name: 'New routine', exact: true }).click();
    assert.equal(await body.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, 'Routines fits a narrow panel');
    await page.screenshot({ path: '.tmp/ui/routines-' + app + '-' + theme + '-' + width + '.png', animations: 'disabled' });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await send(page, { type: 'routinesForm', routines: { ...snapshot, paired: false, routines: [] } });
  assert.match(await body.innerText(), /Pair your phone in Connections first/);
  assert.equal(await page.getByRole('button', { name: 'New routine', exact: true }).isDisabled(), true);
  await page.locator('.sheetHead button').click();
  await send(page, { type: 'routinesStatus', routines: snapshot }); assert.equal(await page.locator('#modal').isVisible(), false, 'background updates never reopen a closed dialog');
  await page.setViewportSize({ width: 380, height: 760 });
}

async function mcpChecks(page: Page) {
  await send(page,{type:'view',state:state()});
  await openOptionsSection(page,'chat');await page.click('#mcpButton');
  assert.deepEqual((await posted(page)).at(-1),{type:'mcp',request:{agent:'claude',action:'list'}});
  await send(page,{type:'mcpList',agent:'claude',servers:[{name:'docs',state:'connected'}]});
  const remove=page.getByRole('button',{name:'Remove docs',exact:true});
  const before=(await posted(page)).length;await remove.click();assert.equal((await posted(page)).length,before);
  await page.getByRole('button',{name:'Confirm remove docs',exact:true}).click();
  assert.deepEqual((await posted(page)).at(-1),{type:'mcp',request:{agent:'claude',action:'remove',name:'docs',confirmed:true}});
  await page.getByRole('button',{name:'Authenticate docs',exact:true}).click();
  await send(page,{type:'mcpAuth',state:{agent:'claude',name:'docs',busy:true,url:'https://example.com/authorize?state=fixture'}});
  assert.equal(await page.getByRole('button',{name:'Add connection',exact:true}).isDisabled(),true);
  await page.getByRole('button',{name:'Continue authentication in browser',exact:true}).click();
  assert.deepEqual((await posted(page)).at(-1),{type:'openExternal',url:'https://example.com/authorize?state=fixture'});
  await page.getByLabel('MCP callback URL').fill('http://localhost/callback?code=fixture');
  await page.getByRole('button',{name:'Submit callback URL',exact:true}).click();
  assert.deepEqual((await posted(page)).at(-1),{type:'mcp',request:{agent:'claude',action:'callback',callback:'http://localhost/callback?code=fixture'}});
  assert.equal(await page.getByLabel('MCP callback URL').inputValue(),'');
  await send(page,{type:'mcpAuth',state:{agent:'claude',name:'docs',busy:false}});
  await page.getByRole('button',{name:'Add connection',exact:true}).click();
  assert.match(await page.locator('.mcpBody').innerText(),/Enter a valid server/);
  await page.locator('.sheetHead button').click();
}

async function browserPreviewChecks(page: Page) {
  await send(page,{type:'view',state:state()});
  await openOptionsSection(page,'chat');await page.click('#browserPreviewButton');
  await page.getByRole('textbox',{name:'Development URL'}).fill('http://localhost:3100/app');
  await page.getByRole('button',{name:'Open preview',exact:true}).click();
  assert.deepEqual((await posted(page)).at(-1),{type:'browserPreview',action:'open',url:'http://localhost:3100/app'});
  await send(page,{type:'browserPreviewState',open:true,url:'http://localhost:3100/app'});
  assert.match(await page.locator('.checkpointBody').innerText(),/Preview open:/);
  await page.getByRole('button',{name:'Close preview',exact:true}).click();
  assert.deepEqual((await posted(page)).at(-1),{type:'browserPreview',action:'close'});
  await page.locator('.sheetHead button').click();
}

async function checkpointChecks(page: Page, app: string, theme: string) {
  await send(page, { type: 'view', state: state() });
  await send(page, { type: 'checkpointReady', id: 'last-task' });
  await page.getByRole('button', { name: 'Review changes from last task', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'checkpoints', id: 'last-task' });
  await page.locator('#reviewChanges').screenshot({ path: `.tmp/ui/${app}-${theme}-review-shortcut.png`, animations: 'disabled' });
  await page.evaluate(() => { document.getElementById('reviewChanges')!.hidden = true; });
  await openOptionsSection(page, 'chat'); await page.click('#checkpointsButton');
  assert.equal((await posted(page)).at(-1)!.type, 'checkpoints');
  const id = '23ce04f6-af77-479d-ae99-c103fa188927';
  const checkpoint = { id, label: 'Improve session recovery and review', createdAt: Date.UTC(2026, 10, 19, 17, 12), complete: true, overlap: false, skipped: 1, limited: true };
  await send(page, { type: 'checkpointList', items: [checkpoint] });
  assert.match(await page.locator('.checkpointListItem').innerText(), /Limited coverage/);
  await page.locator('.checkpointListItem').click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'checkpoints', id });
  const same = Array.from({length: 20}, (_, i) => 'unchanged line ' + i).join('\n');
  const review = { checkpoint, skipped: ['.env'], changes: [
    {path: 'src/<unsafe>.ts', kind: 'modified' as const, binary: false, restored: false, before: same + '\nold value\n', after: same + '\nnew value <img src=x onerror=alert(1)>\n'},
    {path: 'docs/recovery-notes.md', kind: 'added' as const, binary: false, restored: false, after: 'New recovery documentation'},
    {path: 'assets/icon.bin', kind: 'modified' as const, binary: true, restored: false},
    {path: 'src/large.ts', kind: 'modified' as const, binary: false, restored: false, truncated: true, before: 'same preview', after: 'same preview'},
    {path: 'scripts/check.sh', kind: 'modified' as const, binary: false, restored: false, before: 'echo check', after: 'echo check', beforeMode: 420, afterMode: 493},
    {path: 'restored.ts', kind: 'deleted' as const, binary: false, restored: true, before: 'already restored'},
    {path: 'reverted-new.ts', kind: 'added' as const, binary: false, restored: true, after: 'removed by restore'},
  ] };
  await send(page, { type: 'checkpointReview', review });
  assert.match(await page.locator('.checkpointCoverage').innerText(), /Limited coverage/);
  assert.equal(await page.locator('.checkpointReview img').count(), 0);
  assert.match(await page.locator('.checkpointLine.remove').innerText(), /old value/);
  assert.match(await page.locator('.checkpointLine.add').innerText(), /new value <img/);
  assert.equal(await page.locator('.checkpointGap').count(), 1);
  await page.getByRole('button', {name: 'Show unchanged lines', exact: true}).click();
  assert.equal(await page.locator('.checkpointGap').count(), 0);
  assert.equal(await page.locator('.checkpointFileButton').first().locator('.checkpointKind').innerText(), 'M');
  assert.equal(await page.locator('.checkpointFileButton').nth(1).locator('.checkpointKind').innerText(), 'A');
  assert.equal((await page.locator('.checkpointDelta').innerText()).replace(/\s+/g, ' '), '+1 \u22121');
  await page.getByRole('radio', {name: 'Before task', exact: true}).click();
  assert.match(await page.locator('.checkpointCode').innerText(), /old value/);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getByRole('radio', {name: 'After task', exact: true}).getAttribute('aria-checked'), 'true', 'arrow keys move between views');
  assert.match(await page.locator('.checkpointCode').innerText(), /new value/);
  await page.getByRole('radio', {name: 'Changes', exact: true}).click();
  await page.getByRole('checkbox', {name: 'Wrap code lines'}).uncheck();
  assert.equal(await page.locator('.checkpointCode.wrap').count(), 0);
  await page.getByRole('checkbox', {name: 'Wrap code lines'}).check();
  await page.getByRole('button', {name: 'Open file', exact: true}).click();
  assert.deepEqual((await posted(page)).at(-1), {type: 'openFile', path: 'src/<unsafe>.ts'});
  await page.getByRole('checkbox', {name: 'Restore src/<unsafe>.ts', exact: true}).check();
  await page.getByRole('searchbox', {name: 'Filter changed files'}).fill('docs/');
  assert.equal(await page.locator('.checkpointFile:visible').count(), 1);
  await page.getByRole('button', {name: 'Select visible', exact: true}).click();
  assert.match(await page.locator('.checkpointSelection').innerText(), /2 selected/);
  await page.getByRole('searchbox', {name: 'Filter changed files'}).fill('not-found');
  assert.match(await page.locator('.checkpointNavigator').innerText(), /No matching files/);
  assert.match(await page.locator('.checkpointSelection').innerText(), /2 selected/);
  await page.getByRole('searchbox', {name: 'Filter changed files'}).fill('');
  const count = (await posted(page)).length;
  await page.getByRole('button', {name: 'Review selected restore', exact: true}).click();
  assert.equal((await posted(page)).length, count, 'review alone cannot write files');
  await page.getByRole('button', {name: 'Cancel restore', exact: true}).click();
  assert.equal(await page.locator('.checkpointConfirmation').isVisible(), false);
  await page.getByRole('button', {name: 'Review selected restore', exact: true}).click();
  await page.getByRole('button', {name: 'Confirm restore selected files', exact: true}).click();
  assert.deepEqual((await posted(page)).at(-1), {type: 'restoreCheckpoint', id, paths: ['src/<unsafe>.ts', 'docs/recovery-notes.md'], confirmed: true});
  assert.equal(await page.getByRole('button', {name: 'Confirm restore selected files', exact: true}).isDisabled(), true);
  await send(page, {type: 'toast', text: 'File changed after this task.'});
  assert.match(await page.locator('.checkpointSelection').innerText(), /Reopen this checkpoint/);
  await page.getByRole('searchbox', {name: 'Filter changed files'}).fill('docs/');
  assert.equal(await page.getByRole('button', {name: 'Review selected restore', exact: true}).isDisabled(), true, 'stale review cannot retry a partial restore');
  assert.match(await page.locator('.checkpointSelection').innerText(), /Reopen this checkpoint/);
  await send(page, {type: 'checkpointReview', review});
  await page.locator('.checkpointFileButton').nth(2).click();
  assert.match(await page.locator('.checkpointCode').innerText(), /Binary file/);
  await page.locator('.checkpointFileButton').nth(3).click();
  assert.match(await page.locator('.checkpointDetail').innerText(), /Preview truncated/);
  await page.locator('.checkpointFileButton').nth(4).click();
  assert.match(await page.locator('.checkpointDetail').innerText(), /permissions: 644 to 755/);
  assert.equal(await page.getByRole('checkbox', {name: 'Restore restored.ts', exact: true}).isDisabled(), true);
  await page.locator('.checkpointFileButton').nth(6).click();
  assert.equal(await page.getByRole('button', {name: 'Open file', exact: true}).count(), 0, 'restored additions no longer exist');
  await page.locator('.checkpointFileButton').nth(5).click();
  assert.equal(await page.getByRole('button', {name: 'Open file', exact: true}).count(), 1, 'restored deletions exist again');
  await page.locator('.checkpointFileButton').first().click();
  const viewport = page.viewportSize()!;
  for (const width of [1100, 650, 320]) {
    await page.setViewportSize({width, height: 820});
    assert.ok(await page.locator('.checkpointSheet').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'review fits width ' + width);
    assert.ok(await page.locator('.checkpointActions').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), 'restore controls remain visible');
    const layout = await page.evaluate(() => ({ sheet: Math.round(document.querySelector('.checkpointSheet')!.getBoundingClientRect().width), basis: getComputedStyle(document.querySelector('.checkpointSegments')!).flexBasis,
      heights: Object.fromEntries(['.checkpointHeading', '.checkpointCoverage', '.checkpointNavigator', '.checkpointFileHead', '.checkpointDiffTools', '.checkpointCode', '.checkpointActions'].map(selector => [selector, Math.round(document.querySelector(selector)?.getBoundingClientRect().height ?? -1)])),
      tools: [...document.querySelector('.checkpointDiffTools')!.children].map(child => { const box = child.getBoundingClientRect(); return [child.className, Math.round(box.width), Math.round(box.height), Math.round(box.top)]; }) }));
    assert.ok(await page.locator('.checkpointCode').evaluate(el => el.clientHeight >= 70), 'code remains readable at width ' + width + ' ' + JSON.stringify(layout));
    await page.screenshot({path: '.tmp/ui/checkpoint-' + app + '-' + theme + '-' + width + '.png', animations: 'disabled'});
  }
  await page.setViewportSize({width: 320, height: 480});
  assert.ok(await page.locator('.checkpointActions').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), 'restore controls reachable in a short panel');
  await page.screenshot({path: '.tmp/ui/checkpoint-' + app + '-' + theme + '-short.png', animations: 'disabled'});
  assert.ok(await page.locator('.checkpointCode').evaluate(el => { const r = el.getBoundingClientRect(); return r.height >= 55 && r.bottom <= document.querySelector('.checkpointActions')!.getBoundingClientRect().top + 1; }), 'code stays visible in a short panel: ' + JSON.stringify(await page.locator('.checkpointSheet').evaluate(el => [...el.querySelectorAll('.checkpointHeading, .checkpointCoverage, .checkpointWorkspace, .checkpointNavigator, .checkpointDetail, .checkpointCode, .checkpointActions')].map(el => ({name: el.className, y: el.getBoundingClientRect().y, height: el.getBoundingClientRect().height})))));
  await page.setViewportSize(viewport);
  await send(page, {type: 'checkpointReview', review: {...review, checkpoint: {...checkpoint, overlap: true}}});
  assert.equal(await page.getByRole('checkbox', {name: 'Restore src/<unsafe>.ts', exact: true}).isDisabled(), true, 'overlapping tasks are review-only');
  await send(page, {type: 'checkpointReview', review: {...review, checkpoint: {...checkpoint, complete: false}, changes: []}});
  assert.match(await page.locator('.checkpointDetail').innerText(), /No protected file changes/);
  assert.equal(await page.getByRole('button', {name: 'Select visible', exact: true}).isDisabled(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#modal').isVisible(), false);
}

/** Markdown links in replies: web links open externally, local paths go to the host to open or reveal. */
async function fileLinkChecks(page: Page) {
  await send(page, { type: 'view', state: state() });
  await send(page, { type: 'entries', entries: [{ kind: 'assistant', id: 'links', text:
    'Pushed [devel](https://git.example/devel).\n\n[Shareable kit archive](/home/me/engineering-productivity/.tmp/releases/engineering-productivity-1.1.0.tar.gz)\n\nSee [the fix](src/auth_flow_v2.ts:42) and [notes](<docs/release notes.md>).\n\n[Upgrade and test instructions](/home/developer/Personal/Bespoke/workbench/README.md:156).' }] });
  const links = page.locator('#entries .msg.assistant a');
  assert.equal(await links.count(), 5);
  await links.nth(1).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'openFile', path: '/home/me/engineering-productivity/.tmp/releases/engineering-productivity-1.1.0.tar.gz' });
  await links.nth(2).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'openFile', path: 'src/auth_flow_v2.ts:42' }, 'underscores in a path are not read as emphasis');
  await links.nth(3).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'openFile', path: 'docs/release notes.md' });
  await page.getByRole('link', { name: 'Upgrade and test instructions' }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'openFile', path: '/home/developer/Personal/Bespoke/workbench/README.md:156' });
  await links.nth(0).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'openExternal', url: 'https://git.example/devel' });
  const report = '/home/mostafahakam/Desktop/HIVE/.tmp/hive-beyond-acai.md';
  await send(page, { type: 'entries', entries: [{ kind: 'assistant', id: 'inline-path', text:
    `I saved the report at \`${report}\`. See \`src/auth_flow_v2.ts:42\` or run \`git status\`.\n\n[\`/tmp/label.md\`](/tmp/actual.md:7)\n\n\`\`\`sh\ncat ${report}\n\`\`\`` }] });
  const reportLink = page.getByRole('link', { name: report, exact: true });
  await reportLink.locator('code').waitFor();
  await reportLink.click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'openFile', path: report }, 'the screenshot path opens through the existing host route');
  await page.getByRole('link', { name: 'src/auth_flow_v2.ts:42', exact: true }).focus(); await page.keyboard.press('Enter');
  assert.deepEqual((await posted(page)).at(-1), { type: 'openFile', path: 'src/auth_flow_v2.ts:42' }, 'inline paths support keyboard activation');
  await page.getByRole('link', { name: '/tmp/label.md', exact: true }).click();
  assert.deepEqual((await posted(page)).at(-1), { type: 'openFile', path: '/tmp/actual.md:7' }, 'explicit links retain their own targets');
  assert.equal(await page.locator('#entries a a, #entries pre a').count(), 0, 'no nested links or links inside commands');
  assert.equal(await page.locator('#entries a').filter({ hasText: 'git status' }).count(), 0);
  await page.screenshot({ path: `.tmp/ui/inline-file-path-${await page.locator('body').getAttribute('data-app')}-${await page.locator('body').getAttribute('class')}.png` });
  await send(page, { type: 'entries', entries: [] });
}

/** Resizing grows reply text, with an optional saved reading-width limit. */
async function replyWidthChecks(page: Page, app: string, theme: string) {
  const viewport = page.viewportSize()!;
  const reply: Entry = { kind: 'assistant', id: 'resize', text: 'This reply should use the available panel width. '.repeat(80) };
  const width = async () => (await page.locator('#entries .markdown').boundingBox())!.width;
  await send(page, { type: 'entries', entries: [reply] });
  await page.setViewportSize({ width: 600, height: 850 });
  const narrow = await width();
  await page.setViewportSize({ width: 1400, height: 850 });
  assert.ok(await width() > narrow + 500, 'expanding the panel expands the reply text');
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-reply-wide.png`, animations: 'disabled' });
  await openOptionsSection(page, 'display'); await page.click('[data-display="wide"]');
  assert.ok(await width() < 800, 'reading width remains available as a preference');
  assert.equal(await page.evaluate('JSON.parse(localStorage.getItem("testView")).display.wide'), false);
  await page.reload();
  await send(page, { type: 'view', state: state() });
  await send(page, { type: 'entries', entries: [reply] });
  assert.equal(await page.locator('body.wide').count(), 0, 'reading width survives a reopened panel');
  assert.ok(await width() < 800);
  await openOptionsSection(page, 'display'); await page.click('[data-display="wide"]');
  assert.ok(await width() > 1200, 'full width can be restored');
  await page.setViewportSize(viewport);
  await send(page, { type: 'entries', entries: [] });
}

/** Exercise the mode menu against the real shared Chat, rather than a pre-answered fixture. */
async function fullAccessPermissionChecks(page: Page, app: string, theme: string) {
  let updates = Promise.resolve();
  const decisions: unknown[] = [];
  const agent = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; },
    async complete() { return ''; }, dispose() {}, async run(_input: TurnInput, hooks: TurnHooks, signal: AbortSignal) {
      decisions.push(await hooks.ask({ kind: 'permission', title: 'Run npm test', canAlways: true }, signal));
      decisions.push(await hooks.ask({ kind: 'permission', title: 'Read follow-up output', canAlways: true }, signal));
      hooks.emit({ type: 'textDone', id: 'full-mode-result', text: 'The same run continued with Full access.' });
    } });
  const chat = new Chat({ claude: agent('claude'), antigravity: agent('antigravity'), codex: agent('codex') }, '/fixture', { conversation: () => undefined, remember: () => {} }, patch => {
    updates = updates.then(() => send(page, patch)).then(() => {});
  }, 'codex');
  await page.exposeFunction('permissionHost', (message: ClientMessage) => {
    if (message.type === 'mode') chat.setMode(message.mode);
    if (message.type === 'answer') chat.answer(message.id, message.answer);
  });
  await page.evaluate('window.permissionHostEnabled = true');
  let turn: Promise<void> | undefined;
  try {
    await send(page, { type: 'entries', entries: [] });
    await send(page, { type: 'view', state: state({}, { agent: 'codex' }) });
    turn = chat.send('Run the tests and check the output');
    await page.locator('#entries .ask .primary').waitFor();
    await page.click('#modeButton'); await page.click('[data-mode="full"]');
    await page.locator('#entries').filter({ hasText: 'The same run continued with Full access.' }).waitFor();
    await turn; await updates;
    assert.equal(await page.locator('#modeLabel').innerText(), 'Full access');
    assert.equal(await page.locator('#entries .ask.answered').count(), 1);
    assert.equal(await page.locator('#entries .ask.expired').count(), 0);
    assert.equal(await page.locator('#entries .ask button').count(), 0, 'no approval controls remain after switching');
    assert.match(await page.locator('#entries .ask.answered').innerText(), /Allowed/);
    assert.deepEqual(decisions, [{ kind: 'permission', decision: 'allow' }, { kind: 'permission', decision: 'allow' }]);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-full-access.png`, animations: 'disabled' });
  } catch (error) {
    console.error(`Full access browser check (${app}, ${theme}):`, error); throw error;
  } finally {
    await page.evaluate('window.permissionHostEnabled = false'); chat.dispose(); await turn; await updates;
  }
}

/** Exercise real browser animations, including a live change to the OS motion preference. */
async function motionChecks(page: Page) {
  await send(page, { type: 'view', state: state({}, { busy: true }) });
  await send(page, { type: 'entries', entries: [] });
  await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'motion-reply', text: 'Streaming reply' } });
  assert.equal(await page.evaluate('document.querySelector(".msg.assistant").getAnimations().length > 0'), true, 'new messages animate once');
  await page.evaluate('document.querySelector(".msg.assistant").getAnimations().forEach(animation => animation.finish())');
  await send(page, { type: 'append', id: 'motion-reply', delta: ' continues without replaying entry motion.' });
  assert.equal(await page.evaluate('document.querySelector(".msg.assistant").getAnimations().length'), 0, 'streamed text never restarts entry motion');
  assert.equal(await page.locator('.msg.assistant.streaming').count(), 1);

  const attachments = state({}, { busy: true, attachments: [{ id: 'motion-file', label: 'fixture.ts' }] });
  await send(page, { type: 'view', state: attachments });
  await page.evaluate('window.stableChip = document.querySelector("#attachments .chip"); window.stableChip.getAnimations().forEach(animation => animation.finish()); window.stableChip.querySelector("button").focus()');
  await send(page, { type: 'view', state: attachments });
  assert.equal(await page.evaluate('window.stableChip === document.querySelector("#attachments .chip") && document.activeElement === window.stableChip.querySelector("button")'), true, 'unchanged attachments retain their preview and keyboard focus');

  const queued = { ...state().chat, busy: true, queue: [{ id: 'motion-queue', text: 'Keep this queued', mode: 'ask' as const, attachments: [] }] };
  await send(page, { type: 'state', state: queued });
  await page.evaluate('window.stableQueueRow = document.querySelector("#queueItems li"); window.stableQueueRow.getAnimations().forEach(animation => animation.finish()); window.stableQueueRow.querySelector("button").focus()');
  await send(page, { type: 'state', state: queued });
  assert.equal(await page.evaluate('window.stableQueueRow === document.querySelector("#queueItems li") && document.activeElement === window.stableQueueRow.querySelector("button")'), true, 'unchanged queue rows retain DOM identity and keyboard focus');
  assert.equal(await page.evaluate('window.stableQueueRow.getAnimations().length'), 0, 'queue motion never restarts on state updates');
  await send(page, { type: 'state', state: { ...state().chat, busy: true } });
  assert.equal(await page.locator('#queueItems li').count(), 0, 'queue removal is immediate');
  await page.waitForFunction(() => document.querySelectorAll('.motionGhost').length === 0);

  // DOM dismissal happens synchronously; the departing copy is inert and has no duplicate IDs.
  const dismissal = await page.evaluate(`(() => {
    document.getElementById('modeButton').click();
    const opening = document.getElementById('modeMenu').getAnimations().length;
    document.getElementById('modeButton').click();
    const ghost = document.querySelector('.motionGhost');
    return { opening, hidden: document.getElementById('modeMenu').hidden, inert: ghost?.inert,
      hiddenFromAT: ghost?.getAttribute('aria-hidden'), ids: ghost?.querySelectorAll('[id]').length,
      events: ghost && getComputedStyle(ghost).pointerEvents };
  })()`);
  assert.deepEqual(dismissal, { opening: 1, hidden: true, inert: true, hiddenFromAT: 'true', ids: 0, events: 'none' });
  await page.waitForFunction(() => document.querySelectorAll('.motionGhost').length === 0);

  // Turn reduced motion on while an entry animation and a dismissal are in flight.
  await page.evaluate(`(() => { document.getElementById('modeButton').click(); document.getElementById('modeButton').click(); })()`);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => document.getAnimations().length === 0 && document.querySelectorAll('.motionGhost').length === 0);
  await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'reduced-reply', text: 'Reduced motion reply' } });
  await page.fill('#input', '/fixture-');
  assert.equal(await page.isVisible('#skillSuggestions'), true);
  assert.equal(await page.evaluate('document.getAnimations().length'), 0, 'reduced motion disables JS and CSS animation');
  // Autocomplete selection and send remain immediate with motion disabled.
  await page.press('#input', 'ArrowDown'); await page.press('#input', 'Tab');
  assert.equal(await page.inputValue('#input'), '/fixture-review ');
  assert.equal(await page.isVisible('#skillSuggestions'), false);
  await page.press('#input', 'Enter');
  assert.deepEqual((await posted(page)).at(-1), { type: 'send', text: '/fixture-review ', skill: 'fixture-review' });

  await page.click('#live');
  await send(page, { type: 'view', state: state({}, { busy: true }) });
  const still = await page.locator('#orb').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#orb').evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL()), still, 'voice orb is stationary with reduced motion, including after a live preference change');
  await page.click('#callEnd');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}

async function streamingScroll(page: Page) {
  const text = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}: enough content to make the transcript scroll.`).join('\n\n');
  const reply: Entry = { kind: 'assistant', id: 'scroll-reply', text };
  await send(page, { type: 'entries', entries: [reply] });
  await send(page, { type: 'view', state: state({}, { busy: true }) });
  await page.evaluate(`(() => { const log = document.getElementById('log'); log.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 })); log.scrollTop -= 30; })()`);
  await page.waitForFunction(() => !(document.getElementById('latest') as HTMLButtonElement).hidden);
  const top = await page.locator('#log').evaluate(node => node.scrollTop);
  for (let i = 0; i < 8; i++) await send(page, { type: 'append', id: reply.id, delta: '\n\nMore generated words.' });
  assert.equal(await page.locator('#log').evaluate(node => node.scrollTop), top, 'a small upward scroll pauses streaming follow');
  reply.text += '\n\nFinal answer.';
  await send(page, { type: 'entry', entry: reply });
  await send(page, { type: 'entries', entries: [reply] });
  assert.equal(await page.locator('#log').evaluate(node => node.scrollTop), top, 'final messages and same-conversation snapshots preserve the reading position');
  await page.evaluate(`document.getElementById('log').scrollTop = document.getElementById('log').scrollHeight`);
  await send(page, { type: 'append', id: reply.id, delta: '\n\nFollow resumes.' });
  assert.ok(await page.locator('#log').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight <= 2), 'returning to the bottom resumes follow');
  await page.evaluate(`document.getElementById('log').scrollTop -= 200`);
  await page.waitForFunction(() => !(document.getElementById('latest') as HTMLButtonElement).hidden);
  await page.click('#latest');
  await send(page, { type: 'append', id: reply.id, delta: '\n\nJump resumes too.' });
  assert.ok(await page.locator('#log').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight <= 2));
  await send(page, { type: 'entries', entries: [{ kind: 'assistant', id: 'short-reply', text: 'Short answer.' }] });
  await page.locator('#log').focus(); await page.press('#log', 'Home');
  await send(page, { type: 'append', id: 'short-reply', delta: '\n\n' + text });
  assert.ok(await page.locator('#log').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight <= 2), 'Home in a chat that already fits does not disable bottom following');
  await page.press('#log', 'Home');
  const pageHeight = await page.locator('#log').evaluate(node => node.clientHeight);
  await page.press('#log', 'PageDown');
  for (let i = 0; i < 8; i++) await send(page, { type: 'append', id: 'short-reply', delta: '\n\nStreaming during keyboard navigation.' });
  assert.ok(await page.locator('#log').evaluate(node => node.scrollTop) > pageHeight / 2, 'streaming does not cancel manual keyboard scrolling');
  await send(page, { type: 'entries', entries: [] });
  await send(page, { type: 'view', state: state() });
}

async function pinnedMessageChecks(page: Page, app: string, theme: string) {
  const long = Array.from({ length: 60 }, (_, i) => `Response paragraph ${i}: enough streamed content to fill this conversation.`).join('\n\n');
  const user: Entry = { kind: 'user', id: 'pin-user', text: 'Review the image and explain the issue. ' + 'Keep every detail in mind. '.repeat(30), attachments: ['screen.png'] };
  const reply: Entry = { kind: 'assistant', id: 'pin-reply', text: long };
  await send(page, { type: 'entries', entries: [user, reply] });
  await send(page, { type: 'view', state: state({}, { busy: true }) });
  await page.evaluate(() => { document.getElementById('log')!.scrollTop = 0; });
  await page.locator('#pinnedMessage').waitFor({ state: 'hidden' });
  const height = await page.locator('#log').evaluate(node => node.clientHeight);
  await page.evaluate(() => { document.getElementById('log')!.scrollTop = document.querySelector('.user')!.getBoundingClientRect().height / 2; });
  assert.equal(await page.isVisible('#pinnedMessage'), false, 'a partially visible original is not duplicated');
  await page.click('#latest');
  await page.locator('#pinnedMessage').waitFor({ state: 'visible' });
  const reserved = height - await page.locator('#log').evaluate(node => node.clientHeight);
  assert.ok(reserved >= 24 && reserved < 50, 'the last-sent bar reserves a compact row');
  assert.ok(await page.evaluate(() => document.getElementById('pinnedMessage')!.getBoundingClientRect().bottom <= document.getElementById('log')!.getBoundingClientRect().top), 'the last-sent bar never overlays transcript text');
  assert.equal(await page.getAttribute('#pinnedMessage', 'data-message-id'), user.id);
  assert.ok(await page.locator('#pinnedPreview').evaluate(node => node.clientHeight <= parseFloat(getComputedStyle(node).lineHeight) * 2 + 1), 'pin stays within two lines');
  await page.evaluate(() => {
    const log = document.getElementById('log')!; const scroll = log.scrollTo.bind(log);
    (window as any).scrollBehaviors = [];
    log.scrollTo = ((options: ScrollToOptions) => { (window as any).scrollBehaviors.push(options.behavior); scroll(options); }) as typeof log.scrollTo;
  });
  await page.click('#pinnedMessage');
  await send(page, { type: 'append', id: reply.id, delta: '\n\nMore output while navigating.' });
  await page.waitForFunction(() => {
    const log = document.getElementById('log')!, user = document.querySelector('.user')!;
    const offset = user.getBoundingClientRect().top - log.getBoundingClientRect().top;
    const target = Math.max(0, Math.min(log.scrollHeight - log.clientHeight, log.scrollTop + offset - 16));
    return Math.abs(log.scrollTop - target) <= 2 && (document.getElementById('pinnedMessage') as HTMLButtonElement).hidden;
  });
  assert.ok((await page.evaluate('window.scrollBehaviors') as string[]).includes('smooth'));
  assert.equal(await page.evaluate('document.activeElement.dataset.scrollKey'), user.id, 'navigation moves keyboard focus to the original');
  const reading = await page.locator('#log').evaluate(node => node.scrollTop);
  await send(page, { type: 'append', id: reply.id, delta: '\n\nDo not pull the reader down.' });
  assert.ok(Math.abs(await page.locator('#log').evaluate(node => node.scrollTop) - reading) <= 2);

  // The pinned target updates for each actual sent message, including attachment-only requests.
  await send(page, { type: 'entry', entry: { kind: 'user', id: 'pin-second', text: 'Second request', attachments: [] } });
  assert.equal(await page.isVisible('#pinnedMessage'), false, 'a newer message below the viewport does not pin the older request');
  await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'pin-second-reply', text: long } });
  await page.click('#latest');
  assert.equal(await page.getAttribute('#pinnedMessage', 'data-message-id'), 'pin-second');
  await page.locator('#pinnedMessage').focus(); await page.press('#pinnedMessage', 'Enter');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-scroll-key') === 'pin-second' && (document.getElementById('pinnedMessage') as HTMLButtonElement).hidden);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await send(page, { type: 'entry', entry: { kind: 'user', id: 'pin-images', text: '', attachments: ['one.png', 'two.png'], refined: 'Inspect both images.' } });
  await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'pin-images-reply', text: long } });
  await page.click('#latest');
  assert.equal(await page.textContent('#pinnedPreview'), 'one.png · two.png');
  await page.locator('#pinnedMessage').focus(); await page.press('#pinnedMessage', 'Space');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-scroll-key') === 'pin-images' && (document.getElementById('pinnedMessage') as HTMLButtonElement).hidden);
  assert.equal((await page.evaluate('window.scrollBehaviors') as string[]).at(-1), 'auto', 'reduced motion skips smooth animation');
  await page.click('[data-scroll-key="pin-images"] .enhanced');

  // Previous message walks back one sent request per click, and is offered only while reading above the bottom.
  await page.click('#latest');
  assert.equal(await page.isVisible('#previousMessage'), false, 'at the bottom there is nothing to go back to from here');
  await page.locator('#log').evaluate(log => {
    const target = document.querySelectorAll('[data-scroll-key="pin-second-reply"] .markdown p')[30]!;
    log.scrollTop += target.getBoundingClientRect().top - log.getBoundingClientRect().top;
  });
  await page.locator('#previousMessage').waitFor({ state: 'visible' });
  assert.equal(await page.isVisible('#latest'), true, 'both jump pills are offered together');
  await page.locator('.jumpControls').screenshot({ path: `.tmp/ui/${app}-${theme}-jump-pills.png`, animations: 'disabled' });
  const landed = (key: string) => page.evaluate(key => document.querySelector(`[data-scroll-key="${key}"]`)!.getBoundingClientRect().top - document.getElementById('log')!.getBoundingClientRect().top, key);
  await page.click('#previousMessage');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-scroll-key') === 'pin-second');
  assert.ok(Math.abs(await landed('pin-second') - 16) <= 2, 'the previous request lands at the top of the log');
  await page.click('#previousMessage');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-scroll-key') === 'pin-user');
  await page.waitForFunction(() => (document.getElementById('previousMessage') as HTMLButtonElement).hidden);

  // Preserve the paragraph being read when output above it, footer height or pane width changes.
  await page.locator('#log').evaluate(log => {
    const target = document.querySelectorAll('[data-scroll-key="pin-images-reply"] .markdown p')[20]!;
    log.scrollTop += target.getBoundingClientRect().top - log.getBoundingClientRect().top;
  });
  await page.locator('#pinnedMessage').waitFor({ state: 'visible' });
  // Re-align after the reserved row appears; this paragraph is the first visible one.
  await page.locator('#log').evaluate(log => {
    const target = document.querySelectorAll('[data-scroll-key="pin-images-reply"] .markdown p')[20]!;
    log.scrollTop += target.getBoundingClientRect().top - log.getBoundingClientRect().top;
  });
  const offset = () => page.evaluate(() => document.querySelectorAll('[data-scroll-key="pin-images-reply"] .markdown p')[20]!.getBoundingClientRect().top - document.getElementById('log')!.getBoundingClientRect().top);
  const before = await offset();
  await send(page, { type: 'append', id: 'pin-reply', delta: '\n\nNew output inserted above the reading position.\n\nAnother inserted paragraph.' });
  assert.ok(Math.abs(await offset() - before) <= 2, 'streaming above the reader preserves the paragraph');
  await send(page, { type: 'state', state: { ...state().chat, busy: true, queue: [{ id: 'pin-queue', text: 'Queued, not yet sent', mode: 'ask', attachments: [] }] } });
  assert.ok(Math.abs(await offset() - before) <= 2, 'queue controls do not shift the reading position');
  assert.equal(await page.getAttribute('#pinnedMessage', 'data-message-id'), 'pin-images', 'queued messages do not replace the last sent message');
  await page.click('#queueItems .queueNow');
  assert.deepEqual((await posted(page)).at(-1), { type: 'forceQueued', id: 'pin-queue' });
  await page.fill('#input', 'A draft\n'.repeat(12));
  await page.waitForFunction(() => (document.getElementById('input') as HTMLTextAreaElement).offsetHeight >= 200);
  assert.ok(Math.abs(await offset() - before) <= 2, 'a growing composer preserves the reading position');
  await page.fill('#input', '');
  await send(page, { type: 'entries', entries: [
    { kind: 'user', id: 'older-user', text: 'Earlier context', attachments: [] }, { kind: 'assistant', id: 'older-reply', text: long },
    user, reply, { kind: 'user', id: 'pin-second', text: 'Second request', attachments: [] }, { kind: 'assistant', id: 'pin-second-reply', text: long },
    { kind: 'user', id: 'pin-images', text: '', attachments: ['one.png', 'two.png'], refined: 'Inspect both images.' }, { kind: 'assistant', id: 'pin-images-reply', text: long },
  ] });
  assert.ok(Math.abs(await offset() - before) <= 2, 'loading older messages preserves the visible paragraph');
  assert.equal(await page.getAttribute('[data-scroll-key="pin-images"] .enhanced', 'aria-expanded'), 'true', 'history refresh preserves expanded content');
  await page.setViewportSize({ width: 300, height: 760 });
  await page.waitForFunction(expected => {
    const top = document.querySelectorAll('[data-scroll-key="pin-images-reply"] .markdown p')[20]!.getBoundingClientRect().top - document.getElementById('log')!.getBoundingClientRect().top;
    return Math.abs(top - expected) <= 2;
  }, before);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-pinned-message.png`, animations: 'disabled' });
  await page.locator('#log').focus(); await page.press('#log', 'Home');
  await page.waitForFunction(() => document.getElementById('log')!.scrollTop <= 1);
  assert.equal(await page.isVisible('#pinnedMessage'), false);
  assert.equal(await page.isVisible('#latest'), true);
  await page.press('#log', 'End');
  assert.ok(await page.locator('#log').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight <= 2));
  assert.equal(await page.evaluate('document.activeElement.id'), 'log');
  await page.press('#log', 'Home');
  await send(page, { type: 'entries', entries: [
    { kind: 'user', id: 'older-user', text: 'A different saved conversation', attachments: [] }, { kind: 'assistant', id: 'older-reply', text: long },
  ] });
  assert.ok(await page.locator('#log').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight <= 2), 'different saved chats with reused IDs start at the latest output');
  assert.equal(await page.textContent('#pinnedPreview'), 'A different saved conversation');
  await send(page, { type: 'entries', entries: [
    { kind: 'user', id: 'collapse-user', text: 'Inspect the reasoning', attachments: [] },
    { kind: 'assistant', id: 'before-thinking', text: long }, { kind: 'thinking', id: 'collapse-thinking', text: long },
    { kind: 'assistant', id: 'after-thinking', text: long },
  ] });
  await page.click('.thinkingHead');
  await page.locator('#log').evaluate(log => {
    const head = document.querySelector('.thinkingHead')!;
    log.scrollTop += head.getBoundingClientRect().top - log.getBoundingClientRect().top - 20;
  });
  const headOffset = () => page.evaluate(() => document.querySelector('.thinkingHead')!.getBoundingClientRect().top - document.getElementById('log')!.getBoundingClientRect().top);
  const expandedHead = await headOffset();
  await page.click('.thinkingHead');
  assert.ok(Math.abs(await headOffset() - expandedHead) <= 2, 'collapsing a reasoning block does not move its visible header');
  await send(page, { type: 'entries', entries: [] });
  assert.equal(await page.isVisible('#pinnedMessage'), false);
  await send(page, { type: 'view', state: state() });
  await page.setViewportSize({ width: 380, height: 760 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}

async function unifiedAgentChecks(page: Page, app: string, theme: string) {
  const unified = structuredClone(composer);
  unified.catalogs.antigravity.models = [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high'], group: 'Gemini', defaultEffort: 'high' }];
  unified.catalogs.antigravity.defaultModel = 'gemini-4-neon';
  const usageAgents = { claude: { ready: true, usage: { windows: [{ label: 'Weekly', usedPercent: 80 }] } }, codex: { ready: true }, antigravity: { ready: true } };
  await send(page, { type: 'view', state: state({ composer: unified, agents: usageAgents }, { agent: 'antigravity' }) });
  assert.equal(await page.locator('[data-agent="claude"] .ring').count(), 1);
  await page.click('#conversation');
  assert.equal((await posted(page)).at(-1)?.type, 'pickConversation');
  await send(page, { type: 'conversations', agent: 'antigravity', loading: false, items: [{ id: 'A1', title: 'Build checkout', updatedAt: Date.now(), current: true }, { id: 'A2', title: 'Fix rounding', updatedAt: Date.now() - 100000 }] });
  await page.fill('#conversationFilter', 'rounding');
  assert.equal(await page.locator('#conversationItems .conversationItem').count(), 1);
  for (const width of [260, 650]) {
    await page.setViewportSize({ width, height: 760 });
    await page.waitForFunction(() => { const box = document.getElementById('conversationMenu')!.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth; });
  }
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-conversation-menu.png` });
  await page.press('#conversationFilter', 'Enter');
  assert.deepEqual((await posted(page)).at(-1), { type: 'openConversation', id: 'A2' });
  await page.click('#conversation');
  await page.click('#conversationRename');
  await page.fill('#conversationRenameInput', 'Unified Layer Polish');
  await page.click('#conversationRenameSave');
  assert.deepEqual((await posted(page)).at(-1), { type: 'renameConversation', title: 'Unified Layer Polish' });
  await page.press('#conversationFilter', 'Escape');
  assert.equal(await page.locator('#conversation').getAttribute('aria-expanded'), 'false');
  await page.click('#runModelButton');
  assert.equal(await page.locator('#runModelLabel').innerText(), 'Model: CLI default (Gemini 4 Neon)');
  assert.equal(await page.locator('#optionModel option[value=""]').textContent(), 'CLI default (Gemini 4 Neon)');
  await page.selectOption('#optionAgent', 'claude');
  assert.equal(await page.locator('#optionModel option[value=""]').textContent(), 'CLI default (Sonnet)');
  await page.selectOption('#optionAgent', 'codex');
  assert.equal(await page.locator('#optionModel option[value=""]').textContent(), 'CLI default (Codex test model)');
  await page.selectOption('#optionProvider', 'proxy');
  assert.equal(await page.locator('#optionModel option[value=""]').textContent(), 'CLI default', 'alternate Codex provider falls back cleanly without inventing a default model');
  await page.selectOption('#optionAgent', 'antigravity');
  assert.deepEqual(await page.locator('#optionEffort option').allTextContents(), ['Default (High)', 'Low', 'High']);
  assert.ok((await page.locator('#optionModel option').evaluateAll(nodes => nodes.map(node => (node as HTMLOptionElement).value))).includes('codex:codex-test'), await page.locator('#optionModel').innerHTML());
  await page.selectOption('#optionModel', 'codex:codex-test');
  assert.match(await page.locator('.modelHint').innerText(), /Saving switches this chat to Codex/);
  await page.selectOption('#optionEffort', 'medium');
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-antigravity-gpt.png` });
  await page.click('#saveModelOptions');
  assert.deepEqual((await posted(page)).at(-1), { type: 'executionOptions', agent: 'codex', model: 'codex-test', provider: '', effort: 'medium', activate: true });
  await page.click('#runModelButton');
  await page.click('.customModelToggle'); await page.fill('#optionCustomModel', 'codex:configured');
  await page.click('#saveModelOptions');
  assert.deepEqual((await posted(page)).at(-1), { type: 'executionOptions', agent: 'antigravity', model: 'codex:configured', provider: '', effort: '' }, 'custom model IDs never trigger backend routing');
  await page.click('#usageBoardButton');
  await send(page, { type: 'usageBoard', board: { at: Date.now(), loading: false, agents: [
    { agent: 'claude', ready: true, multiple: true, accounts: [{ id: 'main', label: 'Personal', main: true, active: true, signedIn: true, windows: [{ label: '5 hours', usedPercent: 80 }] }, { id: 'work', label: 'Second account', main: false, active: false, signedIn: true, windows: [{ label: '5 hours', usedPercent: 25 }] }] },
    { agent: 'codex', ready: true, multiple: true, accounts: [] }, { agent: 'antigravity', ready: true, multiple: false, accounts: [] },
  ] } });
  assert.equal(await page.locator('.usageCard').count(), 3);
  assert.match(await page.locator('.usageCard[data-provider="claude"]').innerText(), /Second account/);
  assert.match(await page.locator('.usageCard[data-provider="claude"]').innerText(), /Most headroom/);
  assert.equal(await page.locator('.usageSpotlight').isVisible(), true);
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-usage-board.png` });
  await page.click('.usageSpotlightAction');
  assert.deepEqual((await posted(page)).at(-1), { type: 'switchTarget', agent: 'claude', account: 'work' });

  // Quota-limited paused queue: other agent tabs stay enabled and quick-switch targets route immediately.
  const accountsState = {
    claude: { multiple: true, items: [
      { id: 'main', label: 'Personal', main: true, active: true, signedIn: true, outUntil: Date.now() + 3_600_000 },
      { id: 'work', label: 'Second account', main: false, active: false, signedIn: true },
    ] },
    codex: { multiple: true, items: [{ id: 'main', label: 'Main login', main: true, active: true, signedIn: true }] },
    antigravity: { multiple: false, items: [{ id: 'main', label: 'Main login', main: true, active: true, signedIn: true }] },
  };
  await send(page, { type: 'view', state: state({ composer: unified, agents: usageAgents, accounts: accountsState }, {
    agent: 'claude', busy: false, queuePaused: true, queueLimit: true,
    queue: [{ id: 'q1', text: 'Finish the release checklist', attachments: [], mode: 'ask' }],
  }) });
  assert.equal(await page.isDisabled('[data-agent="codex"]'), false, 'agent tabs remain clickable to move paused queued work');
  assert.equal(await page.locator('#queueSwitch').isVisible(), true);
  await page.screenshot({ path: `.tmp/ui/${app}-${theme}-queue-switch.png` });
  await page.click('#queueSwitch .queueTarget[data-provider="claude"][data-account="work"]');
  assert.deepEqual((await posted(page)).at(-1), { type: 'switchTarget', agent: 'claude', account: 'work', resume: true });

  // Proactive quota banner when idle and active account is out of quota.
  await send(page, { type: 'view', state: state({ composer: unified, agents: usageAgents, accounts: accountsState }, { agent: 'claude', busy: false, queue: [] }) });
  assert.equal(await page.locator('#quotaBanner').isVisible(), true);
  await page.click('#quotaBanner .queueTarget[data-provider="codex"]');
  assert.deepEqual((await posted(page)).at(-1), { type: 'switchTarget', agent: 'codex' });

  await page.setViewportSize({ width: 380, height: 760 });
  await send(page, { type: 'view', state: state() });
}

const browser = await chromium.launch({ executablePath: (process.env.JARVIS_CHROME_PATH ?? process.env.SAYCRAFT_CHROME_PATH) ?? '/usr/bin/google-chrome', headless: true });
await mkdir('.tmp/ui', { recursive: true });
try {
  for (const app of ['vscode', 'desktop'] as const) for (const theme of ['dark', 'light'] as const) {
    if ((process.argv.includes('--remote') || process.argv.includes('--desktop-only')) && app !== 'desktop') continue;
    const page = await browser.newPage({ viewport: { width: 380, height: 760 }, deviceScaleFactor: 2 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await open(page, theme, app);
    await unifiedAgentChecks(page, app, theme);
    if (process.argv.includes('--unified')) { assert.deepEqual(errors, []); console.log(`PASS unified agents ${app}, ${theme}`); await page.close(); continue; }
    assert.deepEqual((await posted(page))[0], { type: 'ready' });
    if (process.argv.includes('--routines')) {
      await routinesChecks(page, app, theme); assert.deepEqual(errors, []);
      console.log('PASS Routines UI ' + app + ', ' + theme + ': list, create, edit, confirmations, drafts and narrow layout');
      await page.close(); continue;
    }
    if (process.argv.includes('--away')) {
      await awayChecks(page, app, theme); assert.deepEqual(errors, []);
      console.log('PASS Away UI ' + app + ', ' + theme + ': gates, work, routines, summaries, keyboard and narrow layout');
      await page.close(); continue;
    }
    if (process.argv.includes('--mcp')) {
      await mcpChecks(page); assert.deepEqual(errors, []);
      console.log('PASS MCP UI '+app+', '+theme+': inventory, confirmations and ephemeral auth callbacks');
      await page.close(); continue;
    }
    if (process.argv.includes('--preview')) {
      await browserPreviewChecks(page); assert.deepEqual(errors, []);
      console.log('PASS preview UI '+app+', '+theme+': open/close routing and host status');
      await page.close(); continue;
    }
    if (process.argv.includes('--checkpoints')) {
      await checkpointChecks(page, app, theme); assert.deepEqual(errors, []);
      console.log('PASS checkpoints '+app+', '+theme+': review, selective confirmation and overlap guard');
      await page.close(); continue;
    }
    if (process.argv.includes('--links')) {
      await fileLinkChecks(page); assert.deepEqual(errors, []);
      console.log(`PASS links ${app}, ${theme}: inline paths, explicit links, keyboard routing and code safety`);
      await page.close(); continue;
    }
    if (process.argv.includes('--appearance')) {
      await appearanceChecks(page,app,theme); assert.deepEqual(errors,[]);
      console.log(`PASS appearance ${app}, ${theme}: categories, palettes, persistence and host restoration`);
      await page.close();continue;
    }
    if (process.argv.includes('--pinned')) {
      await pinnedMessageChecks(page, app, theme); assert.deepEqual(errors, []);
      console.log(`PASS last-sent ${app}, ${theme}: reserved row, navigation, streaming and resizing`);
      await page.close(); continue;
    }
    if (process.argv.includes('--connections')) {
      await connectionsChecks(page, app, theme); assert.deepEqual(errors, []);
      console.log(`PASS connections ${app}, ${theme}: setup, pairing, drafts, keyboard and responsive layout`);
      await page.close(); continue;
    }
    if (process.argv.includes('--cache')) {
      await cacheChecks(page, app, theme);
      assert.deepEqual(errors, [], `no cache display errors in ${app}, ${theme}`);
      console.log(`PASS ${app}, ${theme}: cache across agents, permission modes, typed/voice, updates and narrow/wide layouts`);
      await page.close(); continue;
    }
    if (app === 'desktop' && !process.argv.includes('--accounts') && !process.argv.includes('--motion')) await remoteChecks(page, theme);
    if (process.argv.includes('--chat-views')) {
      await chatViewChecks(page, app, theme);
      assert.deepEqual(errors, []);
      console.log(`PASS chat views ${app}, ${theme}: worker tree, approval visibility, final response, column resizing and persistence`);
      await page.close(); continue;
    }
    if (process.argv.includes('--remote')) { assert.deepEqual(errors, []); console.log(`PASS desktop remote, ${theme}: settings, pairing and approval controls`); await page.close(); continue; }
    if (process.argv.includes('--accounts')) {
      await accountChecks(page, app, theme);
      assert.deepEqual(errors, []);
      console.log(`PASS ${app}, ${theme}: accounts, cancellation, focus, Antigravity models and narrow layout`);
      await page.close(); continue;
    }
    if (process.argv.includes('--motion')) {
      await motionChecks(page);
      assert.deepEqual(errors, [], `no motion errors in ${app}, ${theme}`);
      console.log(`PASS  ${app}, ${theme}: motion and reduced motion verified`);
      await page.close(); continue;
    }

    await appearanceChecks(page,app,theme);

    // First run: empty state.
    await cacheChecks(page, app, theme);
    await send(page, { type: 'view', state: state() });
    await send(page, { type: 'entries', entries: [] });
    assert.equal(await page.isVisible('#empty'), true);
    assert.equal(await page.textContent('#emptyTitle'), 'What will we build in shop-api?');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-1-empty.png` });
    await accountChecks(page, app, theme);

    // Starter fills the box, Enter sends it.
    await page.click('[data-starter^="Run the tests"]');
    await page.press('#input', 'Enter');
    assert.deepEqual((await posted(page)).at(-1), { type: 'send', text: 'Run the tests, find why they fail, and fix it.' });
    assert.equal(await page.inputValue('#input'), '');

    // CLI skills are discoverable, filtered by slash, and chosen without sending a turn.
    await page.fill('#input', '/fixture-');
    assert.equal(await page.isVisible('#skillSuggestions'), true);
    assert.equal(await page.locator('#skillSuggestions [role="option"]').count(), 2);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-skills.png`, animations: 'disabled' });
    const beforeSkill = (await posted(page)).filter(item => item.type === 'send').length;
    await page.press('#input', 'ArrowDown'); await page.press('#input', 'Enter');
    assert.equal(await page.inputValue('#input'), '/fixture-review ');
    assert.equal((await posted(page)).filter(item => item.type === 'send').length, beforeSkill);
    await page.press('#input', 'Enter');
    assert.deepEqual((await posted(page)).at(-1), { type: 'send', text: '/fixture-review ', skill: 'fixture-review' });
    await page.fill('#input', '/missing-skill');
    assert.match((await page.textContent('#skillSuggestions'))!, /No matching skills/);
    await page.press('#input', 'Escape'); assert.equal(await page.isVisible('#skillSuggestions'), false);
    await page.fill('#input', 'Inspect the fixture');
    await page.click('#optionsButton'); await page.click('#skillsButton'); await page.fill('[aria-label="Search skills"]', 'debug');
    assert.equal(await page.locator('#modal .skillOption').count(), 1);
    await page.click('#modal .skillOption');
    assert.equal(await page.inputValue('#input'), '/fixture-debug Inspect the fixture');
    await page.fill('#input', '');

    // Models/providers and enhancer choices use the same compact controls in both hosts.
    assert.match(await page.locator('#runModelButton').innerText(), /Model: CLI default/);
    await page.click('#runModelButton');
    assert.equal(await page.locator('select#optionModel').count(), 1, 'execution models use a dropdown');
    assert.deepEqual(await page.locator('#optionModel option').evaluateAll(nodes => nodes.map(node => (node as HTMLOptionElement).value)), ['', 'sonnet', 'opus']);
    assert.match(await page.locator('.optionNote').innerText(), /installed Claude Code/);
    assert.equal(await page.isDisabled('#optionProvider'), true, 'Claude uses its configured native provider');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-models.png`, animations: 'disabled' });
    await page.selectOption('#optionModel', 'opus'); await page.selectOption('#optionEffort', 'high'); await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'executionOptions', agent: 'claude', model: 'opus', provider: '', effort: 'high' });
    const selectedComposer = structuredClone(composer);
    selectedComposer.execution.claude = { model: 'opus', provider: '', effort: 'high' };
    selectedComposer.execution.codex = { model: 'saved-codex-id', provider: '' };
    await send(page, { type: 'view', state: state({ composer: selectedComposer }, { busy: true, mode: 'full', queue: [{ id: 'model-queue', text: 'Queued with previous settings', mode: 'full', attachments: [] }] }) });
    assert.equal(await page.locator('#runModelLabel').innerText(), 'Model: Opus · High', 'the footer shows the model and effort');
    await page.click('#runModelButton');
    assert.equal(await page.inputValue('#optionModel'), 'opus');
    assert.equal(await page.isDisabled('#optionAgent'), true, 'a working chat cannot switch execution agents');
    assert.match(await page.locator('.optionNote').innerText(), /active and already queued requests keep their model/);
    await page.selectOption('#optionModel', 'sonnet'); await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'executionOptions', agent: 'claude', model: 'sonnet', provider: '', effort: 'high' });
    assert.equal(await page.locator('#modeLabel').innerText(), 'Full access', 'model selection does not change access mode');
    await send(page, { type: 'view', state: state({ composer: selectedComposer }) });
    await page.click('#runModelButton'); await page.selectOption('#optionAgent', 'codex');
    assert.equal(await page.inputValue('#optionModel'), 'saved-codex-id', 'switching agents restores that agent’s saved choice');
    assert.deepEqual(await page.locator('#optionModel option').evaluateAll(nodes => nodes.map(node => (node as HTMLOptionElement).value)), ['', 'codex-test', 'saved-codex-id']);
    assert.match(await page.locator('.optionNote').innerText(), /Codex CLI/);
    await page.selectOption('#optionModel', 'codex-test'); await page.selectOption('#optionEffort', 'medium'); await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'executionOptions', agent: 'codex', model: 'codex-test', provider: '', effort: 'medium', activate: true });
    const offlineComposer = structuredClone(composer); offlineComposer.catalogs.claude.models = []; offlineComposer.catalogs.claude.problem = 'CLI discovery unavailable';
    offlineComposer.execution.claude = { model: 'legacy-claude-id', provider: '' };
    await send(page, { type: 'view', state: state({ composer: offlineComposer }) });
    await page.click('#runModelButton');
    assert.equal(await page.inputValue('#optionModel'), 'legacy-claude-id');
    assert.equal(await page.locator('#optionModel option').count(), 2, 'unavailable catalogs retain Default and the saved ID');
    assert.match(await page.locator('.optionNote').innerText(), /CLI discovery unavailable/);
    await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'executionOptions', agent: 'claude', model: 'legacy-claude-id', provider: '', effort: '' });
    await send(page, { type: 'view', state: state() });
    await page.click('#optionsButton'); await page.click('#enhancerModelButton');
    assert.equal(await page.locator('select#optionModel').count(), 1);
    assert.equal(await page.inputValue('#optionModel'), 'sonnet');
    await page.selectOption('#optionAgent', 'codex');
    await page.selectOption('#optionModel', 'codex-test'); await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'enhancerOptions', agent: 'codex', provider: '', model: 'codex-test' });
    const legacyComposer = structuredClone(composer); legacyComposer.enhance = { agent: 'codex', provider: 'proxy', model: 'sonnet-on-fixture-proxy' };
    await send(page, { type: 'view', state: state({ composer: legacyComposer }) });
    await page.click('#optionsButton'); await page.click('#enhancerModelButton');
    assert.equal(await page.inputValue('#optionModel'), 'sonnet-on-fixture-proxy');
    assert.equal(await page.locator('#optionModel option').count(), 2, 'only default and saved alias on a custom provider');
    await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'enhancerOptions', agent: 'codex', provider: 'proxy', model: 'sonnet-on-fixture-proxy' });
    await send(page, { type: 'view', state: state() });
    await page.click('#optionsButton'); await page.click('#enhancerModelButton'); await page.selectOption('#optionAgent', 'same');
    assert.equal(await page.isDisabled('#optionModel'), false);
    await page.selectOption('#optionModel', 'opus'); await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'enhancerOptions', agent: 'same', provider: '', model: 'opus' });
    await page.click('#runModelButton'); await page.selectOption('#optionAgent', 'codex');
    await page.selectOption('#optionProvider', 'proxy');
    assert.equal(await page.locator('#optionModel option').count(), 1, 'another provider never borrows the startup provider’s model catalog');
    await page.click('.customModelToggle'); await page.fill('#optionCustomModel', 'custom-model');
    assert.equal(await page.isDisabled('#optionEffort'), true, 'custom provider effort is not guessed from the startup catalog');
    await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'executionOptions', agent: 'codex', model: 'custom-model', provider: 'proxy', effort: '', activate: true });
    await page.click('#optionsButton'); await page.click('#effortButton'); await page.selectOption('#optionEffort', 'low'); await page.click('#saveModelOptions');
    assert.deepEqual((await posted(page)).at(-1), { type: 'executionOptions', agent: 'claude', model: '', provider: '', effort: 'low' });

    // Working conversation with an approval.
    await send(page, { type: 'view', state: state({}, { busy: true, status: 'Waiting for you', conversation: { id: 's', title: 'Fix the checkout rounding bug' }, attachments: [] }) });
    await send(page, { type: 'entries', entries: conversation });
    assert.equal(await page.isVisible('#empty'), false);
    assert.equal(await page.getAttribute('#send', 'aria-label'), 'Queue follow-up');
    await page.fill('#input', 'Then add a regression test');
    const beforeQueue = (await posted(page)).length;
    await page.press('#input', 'Enter');
    assert.deepEqual((await posted(page)).slice(beforeQueue), [{ type: 'send', text: 'Then add a regression test' }]);
    assert.equal(await page.inputValue('#input'), '');
    await page.press('#input', 'Enter');
    assert.ok(!(await posted(page)).slice(beforeQueue).some(message => message.type === 'stop'), 'empty Enter never stops work');
    await send(page, { type: 'state', state: { ...state().chat, busy: true, queue: [{ id: 'queue1', text: 'Then add a regression test', mode: 'ask', attachments: [] }] } });
    assert.equal(await page.textContent('#queueTitle'), '1 queued');
    await page.click('#queueItems .queueNow');
    assert.deepEqual((await posted(page)).at(-1), { type: 'forceQueued', id: 'queue1' });
    await send(page, { type: 'state', state: { ...state().chat, busy: true, queueSending: 'queue1', queue: [{ id: 'queue1', text: 'Then add a regression test', mode: 'ask', attachments: [] }] } });
    assert.equal(await page.textContent('#queueItems .queueNow'), 'Sending…');
    assert.equal(await page.isDisabled('#queueItems .queueNow'), true);
    assert.equal(await page.isDisabled('#queueItems [aria-label^="Remove queued"]'), true);
    await send(page, { type: 'state', state: { ...state().chat, busy: true, queue: [{ id: 'queue1', text: 'Then add a regression test', mode: 'ask', attachments: [] }] } });
    await page.click('#queueItems [aria-label^="Remove queued"]');
    assert.deepEqual((await posted(page)).at(-1), { type: 'removeQueued', id: 'queue1' });
    await page.click('#stop');
    assert.deepEqual((await posted(page)).at(-1), { type: 'stop' });
    await send(page, { type: 'state', state: { ...state().chat, queuePaused: true, queue: [{ id: 'queue1', text: 'Then add a regression test', mode: 'ask', attachments: [] }] } });
    await page.click('#resumeQueue');
    assert.deepEqual((await posted(page)).at(-1), { type: 'resumeQueue' });
    await send(page, { type: 'state', state: { ...state().chat, queuePaused: true, queue: [{ id: 'interrupted', text: '<script>unsafe</script> interrupted task', interrupted: true, reviewKey: 'a'.repeat(64), mode: 'ask', attachments: ['notes.md'] }] } });
    assert.equal(await page.isDisabled('#resumeQueue'), true);
    assert.match((await page.textContent('#queueTitle'))!, /needs review/);
    const beforeRetry = (await posted(page)).length;
    await page.click('#queueItems .queueNow');
    assert.match((await page.textContent('#modal .sheet'))!, /may already have changed files/);
    assert.equal(await page.locator('#modal .sheet script').count(), 0);
    await page.getByRole('button', { name: 'I checked the work: allow retry' }).click();
    assert.deepEqual((await posted(page)).slice(beforeRetry), [{ type: 'allowRetry', id: 'interrupted', confirmed: true, reviewKey: 'a'.repeat(64) }]);
    await send(page, { type: 'state', state: { ...state().chat, queuePaused: true, queue: [{ id: 'interrupted', text: 'Reviewed task', mode: 'ask', attachments: [] }] } });
    assert.equal(await page.isDisabled('#resumeQueue'), false);
    await page.click('#resumeQueue');
    assert.deepEqual((await posted(page)).at(-1), { type: 'resumeQueue' });
    await send(page, { type: 'state', state: { ...state().chat, busy: true, status: 'Waiting for you' } });
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-2-approval.png` });
    assert.equal(await page.locator('.markdown table td').count(), 6);
    await page.click('.enhanced');
    assert.match((await page.textContent('.enhancedText'))!, /root cause/);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-2b-enhanced.png` });
    await page.click('.ask .primary');
    assert.deepEqual((await posted(page)).at(-1), { type: 'answer', id: 'k1', answer: { kind: 'permission', decision: 'allow' } });

    // Permission mode and prompt enhancement menus.
    await page.click('#modeButton');
    await page.waitForTimeout(250);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-2c-modes.png` });
    await page.click('[data-mode="full"]');
    assert.deepEqual((await posted(page)).at(-1), { type: 'mode', mode: 'full' });
    await page.click('#refineButton');
    await page.click('[data-refine="review"]');
    assert.deepEqual((await posted(page)).at(-1), { type: 'refine', mode: 'review' });
    assert.equal(await page.isVisible('#refineMenu'), false);

    // Thinking is folded by default, stays open across streamed updates, and has a saved default.
    await send(page, { type: 'entry', entry: { kind: 'thinking', id: 'think1', text: 'Check rounding first.' } });
    assert.equal(await page.isVisible('.thinkingText'), false);
    await page.click('.thinkingHead');
    await send(page, { type: 'append', id: 'think1', delta: ' Then verify the totals.' });
    assert.equal(await page.isVisible('.thinkingText'), true);
    assert.match((await page.textContent('.thinkingText'))!, /verify the totals/);
    await page.click('.thinkingHead');
    await openOptionsSection(page, 'display'); await page.click('[data-display="thinking"]');
    assert.equal(await page.isVisible('.thinkingText'), true);
    await openOptionsSection(page, 'display'); await page.click('[data-display="compact"]');
    assert.equal(await page.locator('body.compact').count(), 1);
    await openOptionsSection(page, 'display'); await page.click('[data-display="follow"]');
    assert.deepEqual(await page.evaluate('JSON.parse(localStorage.getItem("testView")).display'), { thinking: true, compact: true, follow: false, wide: true, finalOnly: false });
    assert.equal(await page.locator('.codeFrameHeader .codeCopy').count(), 1, 'code controls stay outside the horizontal scroller');
    assert.equal(await page.locator('.codeFrame pre').getAttribute('tabindex'), '0', 'code is keyboard-scrollable');
    const originalWidth = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 900 });
    await page.locator('.codeFrameHeader').scrollIntoViewIfNeeded();
    await page.locator('.codeFrame pre').evaluate(node => { node.scrollLeft = node.scrollWidth; });
    const copyPosition = await page.locator('.codeCopy').boundingBox();
    assert.ok(copyPosition && copyPosition.x >= 0 && copyPosition.x + copyPosition.width <= 320, 'Copy remains visible after horizontal code scrolling');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-audit-code-320.png`, animations: 'disabled' });
    await page.setViewportSize(originalWidth);
    await page.click('.codeCopy');
    assert.deepEqual((await posted(page)).at(-1), { type: 'copy', text: 'const total = Math.round(subtotal) * (1 + tax);' });
    // Restore display defaults for the remaining scenarios.
    for (const option of ['thinking', 'compact', 'follow']) { await openOptionsSection(page, 'display'); await page.click(`[data-display="${option}"]`); }

    // Streaming reply, tool output expansion, finished turn.
    await send(page, { type: 'entry', entry: { kind: 'ask', id: 'k1', state: 'answered', ask: conversation[5]!.kind === 'ask' ? conversation[5]!.ask : { kind: 'plan', plan: '' }, answer: { kind: 'permission', decision: 'allow' } } });
    await send(page, { type: 'entry', entry: { kind: 'tool', id: 't3', title: 'Edit', detail: 'src/checkout.ts', status: 'done', output: '@@ -41 +41 @@' } });
    await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'a3', text: 'Fixed. ' } });
    await send(page, { type: 'append', id: 'a3', delta: 'All **12** checkout tests pass now.' });
    await send(page, { type: 'entry', entry: { kind: 'done', id: 'd', text: 'Done in 41s' } });
    await send(page, { type: 'view', state: state({}, { conversation: { id: 's', title: 'Fix the checkout rounding bug' } }) });
    await page.waitForTimeout(50);
    assert.match((await page.textContent('.entries'))!, /All 12 checkout tests pass now/);
    assert.equal(await page.isVisible('.ask .askActions'), false);
    assert.match((await page.textContent('.activityHead'))!, /Read 1 file · Ran 1 command/);
    assert.equal(await page.locator('.activityHead .activityCount').count(), 0, 'a finished summary does not repeat its count');
    assert.equal(await page.isVisible('.tool:has-text("npm test")'), false, 'finished steps fold into one line');
    await page.click('.activity .activityHead');
    await page.click('.tool:has-text("npm test") .toolHead');
    assert.equal(await page.isVisible('.tool:has-text("npm test") .toolOutput'), true);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-3-done.png` });

    // Voice: listening state, then transcript with auto-send.
    await send(page, { type: 'view', state: state({ voice: { phase: 'recording', startedAt: Date.now() - 4000, hasKey: true, stopsOnSilence: true } }, { attachments: [{ id: 'x', label: 'src/cart.ts:10-24' }] }) });
    assert.equal(await page.textContent('#statusText'), 'Listening');
    assert.match((await page.getAttribute('#input', 'placeholder'))!, /pause when you are done/);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-4-listening.png` });
    await send(page, { type: 'view', state: state() });
    await send(page, { type: 'transcript', text: 'Add a test for the discount edge case', send: true });
    assert.deepEqual((await posted(page)).at(-1), { type: 'send', text: 'Add a test for the discount edge case' });

    // Clipboard images reach the host as image content; ordinary text paste is unaffected.
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10])], 'clipboard.png', { type: 'image/png' }));
      document.getElementById('input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitForTimeout(100);
    assert.ok(await page.evaluate('window.posted.some(message => message.type === "image")'), JSON.stringify(await page.evaluate('({posted: window.posted.slice(-4), toast: document.getElementById("toast").textContent})')));
    const image = (await page.evaluate('window.posted.find(message => message.type === "image")')) as { name: string; base64: string };
    assert.equal(image.name, 'clipboard.png'); assert.equal(image.base64, 'iVBORw0KGgo=');
    await send(page, { type: 'view', state: state({}, { attachments: [{ id: 'img', label: 'clipboard.png', preview: 'data:image/png;base64,iVBORw0KGgo=' }], usage: { windows: [{ label: '5h', usedPercent: 43, resetsAt: 1793298528 }], inputTokens: 1234, outputTokens: 300, contextPercent: 12 } }) });
    assert.equal(await page.locator('#attachments img').count(), 1);
    assert.match((await page.textContent('#usage'))!, /5h: 43% used/);
    assert.match((await page.textContent('#usage'))!, /Context: 12%/);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-4b-usage.png` });
    // Each chip opens what will be sent, and removes it.
    await page.click('#attachments .chipOpen');
    await page.locator('#modal img.attachmentView').waitFor();
    await page.keyboard.press('Escape');
    await page.click('#attachments button[aria-label="Remove clipboard.png"]');
    assert.deepEqual((await posted(page)).at(-1), { type: 'detach', id: 'img' });

    // Dropping mixed files anywhere in chat uses the shared file-attachment message in order.
    await send(page, { type: 'view', state: state() });
    const beforeDrop = (await posted(page)).length;
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File(['const total = 42;'], 'sample.ts', { type: 'text/plain' }));
      data.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10])], 'drop.png', { type: 'image/png' }));
      document.getElementById('log').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await page.waitForFunction(() => (window as any).posted.filter((message: any) => message.type === 'file').length >= 2);
    assert.deepEqual((await posted(page)).slice(beforeDrop).filter(message => message.type === 'file'), [
      { type: 'file', name: 'sample.ts', base64: Buffer.from('const total = 42;').toString('base64') },
      { type: 'file', name: 'drop.png', base64: 'iVBORw0KGgo=' },
    ]);
    const beforeTooLarge = (await posted(page)).length;
    await page.evaluate(`(() => {
      const data = new DataTransfer(); data.items.add(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'too-large.txt'));
      document.getElementById('input').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    assert.match((await page.textContent('#toast'))!, /5 MB/);
    assert.equal((await posted(page)).length, beforeTooLarge);

    await multipleAttachments(page);
    await queueEditorChecks(page, app, theme);
    await checkpointChecks(page, app, theme);
    await browserPreviewChecks(page);
    await mcpChecks(page);
    await awayChecks(page, app, theme);
    await routinesChecks(page, app, theme);
    await fileLinkChecks(page);
    await connectionsChecks(page, app, theme);
    await replyWidthChecks(page, app, theme);
    await streamingScroll(page);
    await pinnedMessageChecks(page, app, theme);

    await send(page, { type: 'state', state: { ...state().chat, earlierMessages: 120 } });
    await page.click('#earlier');
    assert.deepEqual((await posted(page)).at(-1), { type: 'loadEarlier' });
    await send(page, { type: 'state', state: state().chat });

    // Shared history sheet browses, filters, opens, imports and exports all three sources.
    await page.click('#history');
    assert.deepEqual((await posted(page)).at(-1), { type: 'history' });
    const historyItems = ['jarvis', 'claude', 'codex'].map((source, index) => ({ id: `history-${source}`, title: `${source} fixture chat`, agent: source === 'claude' ? 'claude' as const : 'codex' as const, source, updatedAt: 1767225600000 + index, messages: 2 }));
    await send(page, { type: 'history', items: historyItems });
    assert.equal(await page.locator('.historyRow').count(), 3);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-history.png`, animations: 'disabled' });
    await page.fill('[aria-label="Search chats"]', 'jarvis');
    assert.equal(await page.locator('.historyRow').count(), 1);
    await page.click('.historyRow .secondary');
    assert.deepEqual((await posted(page)).at(-1), { type: 'exportHistory', id: 'history-jarvis' });
    await page.click('.historyOpen');
    assert.deepEqual((await posted(page)).at(-1), { type: 'openHistory', id: 'history-jarvis' });
    assert.equal(await page.isVisible('#modal'), false);
    await send(page, { type: 'history', items: historyItems });
    await page.click('button:has-text("Import chat file")');
    assert.deepEqual((await posted(page)).at(-1), { type: 'importHistory' });
    for (const agent of ['claude', 'codex'] as const) {
      await send(page, { type: 'history', items: historyItems });
      await page.click(`button:has-text("From ${agent === 'claude' ? 'Claude' : 'Codex'}")`);
      assert.deepEqual((await posted(page)).at(-1), { type: 'importNative', agent });
    }
    await send(page, { type: 'history', items: [] });
    assert.match((await page.textContent('.pickEmpty'))!, /No saved chats/);
    await page.keyboard.press('Escape');

    // Voice conversation uses the detected language, speaks only the current turn and listens again.
    await send(page, { type: 'entries', entries: [] });
    await send(page, { type: 'view', state: state({ voice: { phase: 'idle', hasKey: false, stopsOnSilence: true, language: 'ar' } }) });
    await page.click('#live');
    assert.deepEqual((await posted(page)).at(-1), { type: 'mic' });
    assert.equal(await page.isVisible('#voiceMode'), true);
    assert.ok((await posted(page)).some(message => message.type === 'warmVoice'));
    await send(page, { type: 'view', state: state({ voice: { phase: 'recording', startedAt: Date.now() - 2000, hasKey: false, stopsOnSilence: true, language: 'ar' } }) });
    for (const value of [0.2, 0.7, 0.5]) await send(page, { type: 'level', value });
    assert.equal(await page.getAttribute('#voiceMode', 'data-state'), 'listening');
    assert.equal(await page.textContent('#callState'), "I'm listening");
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate('document.getElementById("orb").width > 0'), 'the orb is drawn');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-4c-voice-listening.png` });
    await send(page, { type: 'view', state: state({ voice: { phase: 'idle', hasKey: false, stopsOnSilence: true, language: 'ar' } }) });
    await send(page, { type: 'transcript', text: 'اشرح هذا المشروع', send: false });
    assert.deepEqual((await posted(page)).filter(message => message.type === 'send').at(-1), { type: 'send', text: 'اشرح هذا المشروع', voice: true });
    await page.waitForFunction(() => (window as any).spoken.length > 0);
    assert.match(await page.evaluate('window.spoken[0].text') as string, /ثانية|هبص|لحظة/, 'acknowledges right away, in the language spoken');
    await send(page, { type: 'view', state: state({ voice: { phase: 'idle', hasKey: false, stopsOnSilence: true, language: 'ar' } }, { busy: true }) });
    await send(page, { type: 'entry', entry: { kind: 'user', id: 'vu', text: 'اشرح هذا المشروع', attachments: [] } });
    // Approvals, plans, questions and enhancement review stay inside the live voice session.
    const voiceAsk: Entry = { kind: 'ask', id: 'vk', state: 'pending', ask: { kind: 'permission', title: 'Edit checkout.ts', detail: '- old\n+ new', canAlways: true } };
    await send(page, { type: 'entry', entry: voiceAsk });
    await send(page, { type: 'state', state: { ...state().chat, busy: true, status: 'Waiting for you' } });
    assert.equal(await page.isVisible('#voiceAsks .ask'), true);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-voice-approval.png` });
    await page.click('#voiceAsks .primary');
    assert.deepEqual((await posted(page)).at(-1), { type: 'answer', id: 'vk', answer: { kind: 'permission', decision: 'allow' } });
    assert.equal(await page.isVisible('#voiceMode'), true);
    assert.equal(await page.getAttribute('#live', 'aria-pressed'), 'true');
    await send(page, { type: 'entry', entry: { ...voiceAsk, state: 'answered', answer: { kind: 'permission', decision: 'allow' } } });
    for (const ask of [
      { kind: 'plan', plan: 'Add a test.' },
      { kind: 'questions', questions: [{ question: 'Which runner?', multiSelect: false, options: [{ label: 'Vitest' }] }] },
      { kind: 'refine', original: 'test it', refined: 'Test the checkout.', by: 'Claude' },
    ] as const) {
      const entry = { kind: 'ask', id: `voice-${ask.kind}`, state: 'pending', ask } as Entry;
      await send(page, { type: 'entry', entry });
      if (ask.kind === 'questions') await page.click('#voiceAsks .option');
      if (ask.kind === 'refine') {
        await page.fill('#voiceAsks .refineEditor', 'Test only checkout.');
        await send(page, { type: 'state', state: { ...state().chat, busy: true, status: 'Waiting for you' } });
        assert.equal(await page.inputValue('#voiceAsks .refineEditor'), 'Test only checkout.', 'state updates preserve approval form edits');
      }
      await page.click('#voiceAsks .primary');
      assert.equal((await posted(page)).at(-1)?.type, 'answer');
      assert.equal(await page.isVisible('#voiceMode'), true);
      await send(page, { type: 'entry', entry: { ...entry, state: 'expired' } as Entry });
    }
    await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'va', text: 'مرحباً، هذا هو المشروع.' } });
    await send(page, { type: 'entry', entry: { kind: 'done', id: 'vd', text: 'Done' } });
    await send(page, { type: 'view', state: state({ voice: { phase: 'idle', hasKey: false, stopsOnSilence: true, language: 'ar' } }) });
    await page.waitForTimeout(100);
    assert.ok(await page.evaluate('window.spoken.length > 0 && window.posted.at(-1).type === "mic"'), JSON.stringify(await page.evaluate('({posted: window.posted.slice(-5), spoken: window.spoken, toast: document.getElementById("toast").textContent, live: document.getElementById("live").textContent})')));
    assert.equal(await page.evaluate('window.spoken.at(-1).lang'), 'ar');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-voice-usage.png` });
    await page.keyboard.press('Escape');
    assert.equal(await page.getAttribute('#live', 'aria-pressed'), 'false');

    // An interrupted spoken reply must never restart the microphone after Escape.
    await page.evaluate('window.speechTest.hold = true');
    await page.click('#live');
    await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'va2', text: 'تمام.' } });
    await send(page, { type: 'entry', entry: { kind: 'done', id: 'vd2', text: 'Done' } });
    await page.waitForFunction(() => (window as any).spoken.length > 1);
    await page.keyboard.press('Escape');
    const microphoneCount = await page.evaluate('window.posted.filter(message => message.type === "mic").length');
    await page.waitForTimeout(30);
    assert.equal(await page.evaluate('window.posted.filter(message => message.type === "mic").length'), microphoneCount);
    await page.evaluate('window.speechTest.hold = false');

    // With host audio, the whole reply goes to the host once; sentences arrive as captions with their loudness.
    await send(page, { type: 'entries', entries: [] });
    await send(page, { type: 'view', state: state({ voice: { phase: 'idle', hasKey: false, stopsOnSilence: true, language: 'ar', hostAudio: true } }) });
    await page.click('#live');
    await send(page, { type: 'entry', entry: { kind: 'user', id: 'hu', text: 'اشرح', attachments: [] } });
    await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'ha0', text: 'هشغّل الـ tests الأول.' } });
    await send(page, { type: 'entry', entry: { kind: 'tool', id: 'ht', title: 'Run', detail: 'npm test', status: 'running' } });
    const first = (await posted(page)).filter(message => message.type === 'speak').at(-1) as unknown as { id: string; text: string };
    assert.equal(first.text, 'هشغّل الـ tests الأول.', 'what the agent is about to do is said while it works');
    await send(page, { type: 'speech', id: first.id, done: true });
    await send(page, { type: 'entry', entry: { kind: 'assistant', id: 'ha', text: 'تمام، الـ tests كلها passed. Everything is green.\n\n| Suite | Result |\n|---|---|\n| checkout | pass |' } });
    await send(page, { type: 'entry', entry: { kind: 'done', id: 'hd', text: 'Done' } });
    await send(page, { type: 'view', state: state({ voice: { phase: 'idle', hasKey: false, stopsOnSilence: true, language: 'ar', hostAudio: true } }) });
    const speak = (await posted(page)).filter(message => message.type === 'speak').at(-1) as unknown as { id: string; text: string };
    assert.equal(speak.text, 'تمام، الـ tests كلها passed. Everything is green.', 'tables stay on screen');
    await send(page, { type: 'speaking', id: speak.id, text: 'تمام، الـ tests كلها passed.', envelope: [0.2, 0.8, 0.6, 0.9, 0.4] });
    assert.equal(await page.getAttribute('#voiceMode', 'data-state'), 'speaking');
    assert.equal(await page.textContent('#vmLine'), 'تمام، الـ tests كلها passed.');
    await page.waitForTimeout(200);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-4d-voice-speaking.png` });
    await send(page, { type: 'speech', id: speak.id, done: true });
    await page.waitForTimeout(50);
    assert.equal((await posted(page)).at(-1)!.type, 'mic', 'listens again after speaking');
    await page.click('#callEnd');
    assert.equal(await page.isVisible('#voiceMode'), false);

    // Listen: any answer is read aloud as clean prose, with a clear preparing/playing state and a way to stop.
    await send(page, { type: 'view', state: state({ voice: { phase: 'idle', hasKey: false, stopsOnSilence: true, language: 'ar', hostAudio: true } }) });
    await send(page, { type: 'entries', entries: [
      { kind: 'user', id: 'lu', text: 'What changed?', attachments: [] },
      { kind: 'assistant', id: 'la', text: '## Summary\n\nI fixed **rounding** in `src/checkout.ts:40` -> totals match.\n\n```ts\nconst total = 1;\n```\n\nDetails: https://example.com/runs/42' },
      { kind: 'assistant', id: 'lb', text: 'Second answer.' },
    ] });
    const listen = page.locator('[data-scroll-key="la"] .listen');
    assert.equal(await listen.getAttribute('data-state'), 'idle');
    assert.equal(await listen.textContent(), 'Listen', 'the icon has an accessible name');
    await listen.click();
    const read = (await posted(page)).filter(message => message.type === 'speak').at(-1) as unknown as { id: string; text: string; language: string };
    assert.deepEqual({ text: read.text, language: read.language }, { text: 'Summary.\n\nI fixed rounding in checkout.ts to totals match.\n\nThe code is shown on screen.\n\nDetails: example.com.', language: 'en' },
      'markdown, code and raw links are not read out, and the English answer is read in English');
    assert.equal(await listen.getAttribute('data-state'), 'preparing');
    await send(page, { type: 'speaking', id: read.id, text: 'Summary.', envelope: [0.4] });
    assert.equal(await listen.getAttribute('data-state'), 'playing');
    assert.equal(await listen.textContent(), 'Stop');
    assert.equal(await page.locator('[data-scroll-key="la"].reading').count(), 1);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-listen-playing.png`, animations: 'disabled' });
    // A second answer takes over; the first stops.
    await page.locator('[data-scroll-key="lb"] .listen').click();
    assert.equal(await listen.getAttribute('data-state'), 'idle');
    assert.equal(await page.locator('[data-scroll-key="lb"] .listen').getAttribute('data-state'), 'preparing');
    assert.ok((await posted(page)).some(message => message.type === 'cancelSpeech'));
    // Escape stops reading without touching the request or the microphone.
    const before = (await posted(page)).length;
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-scroll-key="lb"] .listen').getAttribute('data-state'), 'idle');
    assert.deepEqual((await posted(page)).slice(before).map(message => message.type), ['cancelSpeech']);
    // Pressing again while playing stops; finishing returns to idle.
    await listen.click();
    const again = (await posted(page)).filter(message => message.type === 'speak').at(-1) as unknown as { id: string };
    await send(page, { type: 'speaking', id: again.id, text: 'Summary.', envelope: [] });
    await listen.click();
    assert.equal(await listen.getAttribute('data-state'), 'idle');
    await listen.click();
    const last = (await posted(page)).filter(message => message.type === 'speak').at(-1) as unknown as { id: string };
    await send(page, { type: 'speech', id: last.id, done: true });
    await page.waitForTimeout(20);
    assert.equal(await listen.getAttribute('data-state'), 'idle');
    // A playback error is reported and clears the state.
    await listen.click();
    const failed = (await posted(page)).filter(message => message.type === 'speak').at(-1) as unknown as { id: string };
    await send(page, { type: 'speech', id: failed.id, error: 'No audio player found (pw-play, paplay or aplay).' });
    await page.waitForTimeout(20);
    assert.equal(await listen.getAttribute('data-state'), 'idle');
    assert.match((await page.textContent('#toast'))!, /No audio player/);
    // Keyboard: the button is reachable and Enter starts reading.
    await listen.focus(); await page.keyboard.press('Enter');
    assert.equal(await listen.getAttribute('data-state'), 'preparing');
    await page.keyboard.press('Escape');

    // More options holds the secondary controls; it opens from the keyboard with focus on its first item.
    await page.focus('#optionsButton'); await page.keyboard.press('Enter');
    assert.equal(await page.isVisible('#optionsMenu'), true);
    assert.equal(await page.evaluate('document.activeElement.id'), 'optionsChat');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate('document.activeElement.id'), 'skillsButton');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate('document.activeElement.id'), 'effortButton');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-options.png`, animations: 'disabled' });
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#optionsMenu'), false);
    assert.equal(await page.evaluate('document.activeElement.id'), 'optionsButton', 'focus returns to the trigger');
    await openOptionsSection(page, 'voice'); await page.click('#autoSend');
    assert.deepEqual((await posted(page)).at(-1), { type: 'autoSend', value: false });
    await openOptionsSection(page, 'voice'); await page.click('#mute');
    assert.equal(await page.getAttribute('#mute', 'aria-checked'), 'true');
    await openOptionsSection(page, 'voice'); await page.click('#mute');
    assert.equal(await page.getAttribute('#mute', 'aria-checked'), 'false');

    // Plan approval and a question.
    await send(page, { type: 'entries', entries: [
      { kind: 'ask', id: 'p', state: 'pending', ask: { kind: 'plan', plan: '1. Add `applyDiscount` tests\n2. Cover 0% and 100%' } },
      { kind: 'ask', id: 'q', state: 'pending', ask: { kind: 'questions', questions: [{ question: 'Which test runner?', header: 'Tests', multiSelect: false, options: [{ label: 'Vitest', description: 'Already configured' }, { label: 'Jest' }] }] } },
    ] });
    await page.click('.option:has-text("Vitest")');
    await page.click('.ask:has(.question) .primary');
    assert.deepEqual((await posted(page)).at(-1), { type: 'answer', id: 'q', answer: { kind: 'questions', answers: ['Vitest'] } });
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-5-plan-question.png` });

    // Reviewing an enhanced prompt: edits are sent back, the original stays visible.
    await send(page, { type: 'view', state: state({ refine: { mode: 'review', by: 'Codex' } }, { busy: true, status: 'Waiting for you', mode: 'full' }) });
    await send(page, { type: 'entries', entries: [
      { kind: 'user', id: 'ru', text: 'بص على الـ login وشيل التكرار بس متغيرش الـ public API', attachments: [] },
      { kind: 'ask', id: 'r', state: 'pending', ask: { kind: 'refine', original: 'بص على الـ login وشيل التكرار بس متغيرش الـ public API', refined: 'Review the login code and remove duplication.\nConstraint: do not change the public API.\nReply in Egyptian Arabic; keep code terms in English.', by: 'Codex' } },
    ] });
    assert.equal(await page.textContent('#modeLabel'), 'Full access');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-7-review.png` });
    await page.fill('.refineEditor', 'Remove duplication in the login code without changing the public API.');
    await page.click('.ask .primary');
    assert.deepEqual((await posted(page)).at(-1), { type: 'answer', id: 'r', answer: { kind: 'refine', send: 'refined', text: 'Remove duplication in the login code without changing the public API.' } });
    await send(page, { type: 'view', state: state({}, { busy: true, enhancing: true, status: 'Sharpening your request…' }) });
    assert.equal(await page.getAttribute('#status', 'class'), 'status enhancing');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-8-enhancing.png` });

    // Setup problem and no-folder states.
    await send(page, { type: 'entries', entries: [] });
    await send(page, { type: 'view', state: state({ agents: { antigravity: { ready: true }, claude: { ready: true }, codex: { ready: false, problem: 'Could not find "codex". Install Codex and run "codex login", or set "jarvis.codexPath".' } } }, { agent: 'codex' }) });
    assert.equal(await page.isVisible('#setup'), true);
    assert.equal(await page.isDisabled('#send'), true);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-6-setup.png` });
    await send(page, { type: 'view', state: (({ workspace: _, ...rest }) => rest)(state()) });
    assert.equal(await page.textContent('#emptyTitle'), 'Open a folder to start');

    // Escape stops a running request.
    await send(page, { type: 'view', state: state({}, { busy: true }) });
    await page.keyboard.press('Escape');
    assert.deepEqual((await posted(page)).at(-1), { type: 'stop' });

    // Review the shared design at sidebar and wide desktop sizes, with all composer surfaces present.
    await page.setViewportSize({ width: app === 'desktop' ? 1160 : 380, height: 820 });
    await send(page, { type: 'entries', entries: conversation });
    await send(page, { type: 'view', state: state({}, { busy: true, status: 'Waiting for you',
      attachments: [{ id: 'polish-file', label: 'checkout.test.ts' }, { id: 'polish-image', label: 'checkout.png' }],
      queue: [{ id: 'polish-queue', text: 'Then add a regression test', mode: 'ask', attachments: [] }],
    }) });
    await page.focus('#input');
    await page.evaluate('document.getElementById("log").scrollTop = document.getElementById("log").scrollHeight');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-polished.png`, animations: 'disabled' });

    assert.ok(await page.locator('#modeLabel').evaluate(node => node.scrollWidth <= node.clientWidth), 'the permission mode stays readable in the sidebar');
    assert.match((await page.getAttribute('#refineButton', 'aria-label'))!, /^Prompt enhancement: /, 'icon-only Enhance keeps its state in its name');
    assert.ok(await page.locator('.box > .row').evaluate(row => [...row.children].filter(child => child.getBoundingClientRect().height > 0).every(child => child.getBoundingClientRect().top - row.getBoundingClientRect().top < 20)), 'the composer controls fit on one row in the sidebar');

    // Long content must not cause horizontal scrolling in a narrow sidebar.
    await page.setViewportSize({ width: 260, height: 600 });
    await send(page, { type: 'entries', entries: [{ kind: 'tool', id: 'w', title: 'Run', detail: 'x'.repeat(300), status: 'running' },
      { kind: 'tool', id: 'w1', title: `npm run ${'build:'.repeat(40)}`, status: 'done' },
      { kind: 'tool', id: 'w3', title: 'Read', detail: 'File src/a.ts', fullDetail: '/home/u/app/src/a.ts', status: 'done' }, { kind: 'assistant', id: 'w2', text: 'y'.repeat(400) }] });
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-narrow.png` });
    await page.click('.activity .activityHead');
    const rows = await page.locator('.tool .toolHead').evaluateAll(heads => heads.map(head => {
      const row = head.getBoundingClientRect(); const title = head.querySelector('.toolTitle')!; const state = head.querySelector('.toolState')!.getBoundingClientRect();
      return { height: row.height, stateInside: state.width > 0 && state.left >= row.left && state.right <= row.right + 0.5, clipped: title.scrollWidth > title.clientWidth, tooltip: (head as HTMLElement).title };
    }));
    assert.equal(rows.length, 3);
    for (const row of rows) { assert.ok(row.height <= 30, `tool rows stay one line: ${row.height}px`); assert.ok(row.stateInside, 'the step state stays on the row'); }
    assert.ok(rows[1]!.clipped, 'a long title ends in an ellipsis instead of pushing the state off the row');
    assert.equal(rows[1]!.tooltip, `npm run ${'build:'.repeat(40)}`, 'the tooltip keeps the whole title');
    assert.equal(rows[2]!.tooltip, 'Read /home/u/app/src/a.ts', 'the tooltip shows the full path the detail shortens');
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, JSON.stringify(await page.evaluate('[...document.querySelectorAll("body *")].filter(node => node.getBoundingClientRect().right > innerWidth + 1).map(node => ({tag: node.tagName, class: node.className, width: node.getBoundingClientRect().width})).slice(0, 12)')));
    assert.ok(await page.locator('#log').evaluate(node => node.clientHeight >= 140), 'queues and attachments cannot collapse the transcript in a short pane');
    const footerReachable = await page.locator('#live').evaluate(node => {
      node.scrollIntoView({ block: 'nearest' });
      const bounds = node.getBoundingClientRect(); return bounds.top >= 0 && bounds.bottom <= innerHeight + 1;
    });
    assert.ok(footerReachable, 'all footer controls stay reachable in a short pane');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-narrow-footer.png`, animations: 'disabled' });

    await page.setViewportSize({ width: 650, height: 820 });
    await send(page, { type: 'entries', entries: [{ kind: 'assistant', id: 'email-draft', text: 'Email draft\n\n> Dear Professor,\n>\n> Here is the progress update.\n>\n> 1. **The teacher stage is complete.**\n>\n> Training and validation details belong together in a readable paragraph.\n>\n> 2. **The study protocol is fixed.**\n>\n> - Keep the calibration split separate.\n> - Run the final evaluation after analysis is fixed.' }] });
    assert.equal(await page.locator('#entries blockquote').count(), 1);
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-email-quote.png`, animations: 'disabled' });

    // Preferences and unsent draft survive a view reload in both hosts.
    await page.fill('#input', 'Unsent draft');
    await openOptionsSection(page, 'display'); await page.click('[data-display="compact"]');
    await page.reload();
    await send(page, { type: 'view', state: state() });
    assert.equal(await page.inputValue('#input'), 'Unsent draft');
    assert.equal(await page.locator('body.compact').count(), 1);
    await chatViewChecks(page, app, theme);
    await fullAccessPermissionChecks(page, app, theme);
    await motionChecks(page);
    assert.deepEqual(errors, [], `no page errors in ${theme}`);
    console.log(`PASS  ${app}, ${theme}: queue, thinking, display preferences, voice approvals, chat interactions and motion verified`);
    await page.close();
  }
} finally { await browser.close(); }
