// Drives the production workspace shell in Chrome with a simulated host: the Autopilot bar button and badge, the docked
// pane (beside chats when wide, instead of them when narrow), the waiting-for-you queue, live cards, roadmap details,
// and the editor: templates, presets, drafting with Jarvis and "Save and start". Screenshots go to .tmp/ui/autopilot-*.png.
import { mkdir, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { renderWorkspace } from '../apps/vscode/src/view.js';
import { AutopilotRequestSchema, type AutopilotSnapshot, type AutopilotView, type ViewState } from '../apps/vscode/src/protocol.js';
import { DEFAULT_LIMITS, presetRules } from '../apps/desktop/src/remote/autopilot-policy.js';

const origin = 'http://jarvis.test';
const dark = { '--vscode-foreground': '#cccccc', '--vscode-descriptionForeground': '#9d9d9d', '--vscode-sideBar-background': '#181818', '--vscode-editorWidget-background': '#202020', '--vscode-input-background': '#313131', '--vscode-input-border': '#3c3c3c', '--vscode-button-secondaryBackground': '#313131', '--vscode-button-secondaryForeground': '#cccccc', '--vscode-focusBorder': '#0078d4', '--vscode-widget-border': '#313131', '--vscode-textCodeBlock-background': '#2b2b2b', '--vscode-font-family': 'system-ui, sans-serif', '--vscode-font-size': '13px', '--vscode-editor-font-family': 'monospace', '--vscode-toolbar-hoverBackground': '#5a5d5e50' };
const light = { '--vscode-foreground': '#3b3b3b', '--vscode-descriptionForeground': '#717171', '--vscode-sideBar-background': '#f8f8f8', '--vscode-editorWidget-background': '#ffffff', '--vscode-input-background': '#ffffff', '--vscode-input-border': '#cecece', '--vscode-button-secondaryBackground': '#e5e5e5', '--vscode-button-secondaryForeground': '#3b3b3b', '--vscode-focusBorder': '#005fb8', '--vscode-widget-border': '#e5e5e5', '--vscode-textCodeBlock-background': '#f0f0f0', '--vscode-font-family': 'system-ui, sans-serif', '--vscode-font-size': '13px', '--vscode-editor-font-family': 'monospace', '--vscode-toolbar-hoverBackground': '#b8b8b850' };
const NOW = Date.now();
const state: ViewState = { workspace: 'hive', autoSend: true, refine: { mode: 'off', by: 'Claude' }, agents: { antigravity: { ready: true }, claude: { ready: true }, codex: { ready: true } },
  voice: { phase: 'idle', hasKey: true, stopsOnSilence: true }, chat: { agent: 'claude', mode: 'ask', busy: false, attachments: [] } };

const hive: AutopilotView = {
  name: 'hive-frontend', repository: 'hive', endpoint: 'Every item of the HIVE frontend roadmap is implemented, tested and building on a clean checkout.', acceptance: ['npm test passes', 'npm run build passes'],
  doneWhen: 'npm test && npm run build', roadmapFile: 'docs/roadmap.md', roadmap: '', playbook: 'Use the design system. If a login dialog appears, skip that check and note it.',
  agent: 'claude', fallbacks: ['codex'], reviewer: 'codex', mode: 'auto', rules: presetRules('balanced'), preset: 'balanced', answerWithinHours: 8, whileWaiting: 'continue', digestHours: 6,
  destinations: ['telegram'], commit: true, branch: 'FT-hive-roadmap-HA', limits: { ...DEFAULT_LIMITS }, state: 'running',
  items: [
    { id: 'a1', text: 'Router and layout shell', kind: 'task', state: 'done', source: 'roadmap', verdict: 'verified', commit: 'c0ffee1', summary: 'Added the shell with nested routes.' },
    { id: 'a2', text: 'Settings page', kind: 'task', state: 'done', source: 'roadmap', verdict: 'verified', commit: 'beefed2', cost: '18.4k tokens + unknown (1 of 4 turns unreported) · 4 turns · 26 min agent time · review changes by codex' },
    { id: 'a3', text: 'Address the review of "Settings page"', kind: 'task', state: 'done', source: 'review', verdict: 'verified', commit: 'abc1234', detail: '1. Save ignores errors.' },
    { id: 'a4', text: 'Merge the settings MR on GitLab', kind: 'gate', state: 'done', source: 'roadmap', note: 'Opened: `git merge-base --is-ancestor HEAD origin/devel` passed.' },
    { id: 'a5', text: 'Dashboard widgets', kind: 'task', state: 'active', source: 'roadmap',
      mission: { name: 'hive-frontend-5', state: 'running', agent: 'claude', steps: [{ title: 'Widget grid', state: 'verified' }, { title: 'Live data hooks', state: 'running' }, { title: 'Empty states', state: 'pending' }] } },
    { id: 'a6', text: 'Keyboard shortcuts for tables', kind: 'task', state: 'todo', source: 'jarvis' },
    { id: 'a7', text: 'Export to CSV', kind: 'task', state: 'failed', source: 'roadmap', note: 'Set aside after repeated failures.' },
    { id: 'a8', text: 'Dark mode', kind: 'task', state: 'todo', source: 'roadmap' },
  ],
  decisions: [{ id: 'd1e2f3a4', kind: 'roadmap', text: 'The agent proposes roadmap changes after "Dashboard widgets":\n+ Widget settings drawer', createdAt: NOW - 20 * 60_000, stop: false,
    options: [{ value: 'apply', label: 'Apply changes' }, { value: 'ignore', label: 'Ignore' }] }],
  quota: [{ agent: 'claude', text: '64% of 5h', out: false }, { agent: 'codex', text: 'out until 15:20', out: true }],
  log: [{ at: NOW - 3_600_000, text: 'Started. Working until the endpoint is reached.', level: 'good' }, { at: NOW - 1_800_000, text: 'Committed beefed2: Settings page', level: 'info' }, { at: NOW - 600_000, text: 'Gate passed by itself: Merge the settings MR on GitLab', level: 'good' }],
  progress: { done: 3, total: 7, failed: 1, waiting: 1 }, createdAt: NOW - 86_400_000, startedAt: NOW - 3_600_000, deadlineAt: NOW + 60 * 3_600_000, usedMinutes: 214, nextDigestAt: NOW + 2 * 3_600_000,
  cost: '61.9k tokens + unknown (2 of 14 turns unreported) · 14 turns · 1.9 h agent time', waitedMinutes: 25,
  contract: { version: 1, source: 'approved-contract', approvedAt: NOW - 3_600_000, rounds: 1,
    assertions: [{ id: 'A1', text: 'Saving settings shows field errors.' }],
    validation: { at: NOW - 60_000, agent: 'codex', stamp: 'items-before-fix', results: [{ id: 'A1', status: 'unmet', evidence: 'Missing invalid-email coverage in settings.test.ts.' }] } },
};
hive.items[1]!.claims = { contract: 'approved-contract', ids: ['A1'] };
const aramco: AutopilotView = { ...hive, name: 'aramco-endpoint', repository: 'work', endpoint: 'The pipeline migration reaches staging.', roadmapFile: undefined as never, roadmap: '- [ ] Migrate jobs\n- [ ] Gate: Ask me to merge', state: 'draft', items: [
  { id: 'b1', text: 'Migrate jobs', kind: 'task', state: 'todo', source: 'roadmap' }, { id: 'b2', text: 'Ask me to merge', kind: 'gate', state: 'todo', source: 'roadmap' }], decisions: [], progress: { done: 0, total: 2, failed: 0, waiting: 0 }, usedMinutes: 0, log: [] };
delete (aramco as Partial<AutopilotView>).roadmapFile; delete (aramco as Partial<AutopilotView>).startedAt; delete (aramco as Partial<AutopilotView>).deadlineAt; delete (aramco as Partial<AutopilotView>).nextDigestAt;
const snapshot: AutopilotSnapshot = { paired: true, connected: true, autoAllowed: true, repositories: ['hive', 'work'], currentRepository: 'hive',
  destinations: [{ value: 'telegram', label: 'Telegram' }, { value: 'email:me@example.com', label: 'me@example.com' }], autopilots: [hive, aramco], busy: false, keepsAwake: true };
const M5 = 'docs/architecture/frontend-roadmap.md';
const suggestion = { name: 'hive-m5', endpoint: 'Milestone M5 is complete: modules ported behind the proxy, tests and build green.', roadmapFile: M5, roadmapSection: 'M5', roadmap: [], doneWhen: 'make frontend-check',
  acceptance: ['Every ported module passes its e2e smoke'], playbook: 'Follow AGENTS.md. One module per item.', branch: 'FT-frontend-m5-HA', preset: 'balanced', rules: { roadmap: 'ask' },
  reasons: ['Roadmap changes ask you: the roadmap is a reviewed design record.'], reviewer: 'codex', fallbacks: ['codex'], answerWithinHours: 8, digestHours: 6, hours: 72, itemMinutes: 90,
  questions: ['Port Recruitment first or Wiki?'],
  preview: { file: M5, section: 'M5', found: true, work: [{ text: 'Port the Wiki module', mark: 'todo' }, { text: 'Port Recruitment', mark: 'todo', partial: true }, { text: 'Proxy routing', mark: 'done' }],
    criteria: [{ text: 'Each ported module passes e2e', mark: 'todo' }], sections: [{ title: 'M5 \u2014 Next.js port, module by module', todo: 19, done: 3, criteria: 0 }] } };

async function open(page: Page, theme: Record<string, string>, scheme: 'dark' | 'light') {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: renderWorkspace({ nonce: 'n', cspSource: origin, script: `${origin}/webview.js`, style: `${origin}/style.css` }) });
    return route.fulfill({ contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css', body: await readFile(path === '/webview.js' ? 'apps/vscode/dist/webview.js' : 'apps/vscode/dist/style.css', 'utf8') });
  });
  await page.addInitScript(`if (window === window.top) {
    localStorage.removeItem('ap');
    window.posted = []; window.emit = message => window.postMessage(message, '*'); window.snapshot = ${JSON.stringify(snapshot)};
    window.acquireVsCodeApi = () => ({ getState: () => JSON.parse(localStorage.getItem('ap') || 'null'), setState: value => localStorage.setItem('ap', JSON.stringify(value)), postMessage: message => {
      window.posted.push(message);
      if (message.type === 'workspaceReady') window.emit({ type: 'workspace', chats: [{ id: 'main', title: 'Chat', busy: false, waiting: false }], active: 'main', split: false });
      if (message.type === 'pane' && message.message.type === 'ready') window.emit({ type: 'pane', id: 'main', message: { type: 'view', state: ${JSON.stringify(state)} } });
      if (message.type === 'autopilot' && message.action === 'status') window.emit({ type: 'autopilot', snapshot: window.snapshot, done: 'status' });
    } });
  }
  document.addEventListener('DOMContentLoaded', () => { for (const [key, value] of Object.entries(${JSON.stringify(theme)})) document.documentElement.style.setProperty(key, value); });`);
  await page.goto(`${origin}/`);
  await page.locator('#autopilotBadge.waiting').waitFor();
}
const posted = (page: Page) => page.evaluate('window.posted') as Promise<Record<string, any>[]>;
const emit = (page: Page, message: unknown) => page.evaluate(`new Promise(done => { window.addEventListener('message', () => requestAnimationFrame(() => requestAnimationFrame(done)), { once: true }); window.emit(${JSON.stringify(message)}); })`);

await mkdir('.tmp/ui', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.JARVIS_CHROME_PATH ?? '/usr/bin/google-chrome', headless: true });
try {
  for (const [name, theme, scheme] of [['dark', dark, 'dark'], ['light', light, 'light']] as const) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 960 }, deviceScaleFactor: 1 });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await open(page, theme, scheme);
    // The bar shows what needs you before the pane is ever opened.
    const toggle = page.locator('#autopilotButton');
    assert.equal(await page.locator('#autopilotBadge').textContent(), '1');
    assert.match(await toggle.getAttribute('title') ?? '', /1 waiting for you/);
    assert.ok(await page.locator('#autopilotPane').isHidden());
    await toggle.click();
    const pane = page.locator('#autopilotPane');
    await pane.locator('.apCard').first().waitFor();
    const [chat, docked] = [await page.locator('iframe[data-chat="main"]').boundingBox(), await pane.boundingBox()];
    assert.ok(chat && docked && chat.width > 500 && docked.x >= chat.x + chat.width - 1, 'wide views show chats and Autopilot side by side');
    assert.equal(await pane.locator('.apHeroTitle').textContent(), '1 working · 1 waiting for you');
    // The card: state, the flight strip (one segment per item, the gate a dot), what is happening now, quota.
    const card = pane.locator('.apCard[data-name="hive-frontend"]');
    assert.equal(await card.locator('.apState').textContent(), 'Waiting for you');
    assert.equal(await card.locator('.apCell').count(), 8);
    assert.equal(await card.locator('.apCell[data-state="active"]').count(), 1);
    assert.match(await card.locator('.apNow').textContent() ?? '', /Dashboard widgets.*step 2 of 3 · Claude/);
    assert.deepEqual(await card.locator('.apChip').allTextContents(), ['Claude: 64% of 5h', 'Codex: out until 15:20']);
    assert.match(await card.locator('.apMeta').first().textContent() ?? '', /3\/7 done, 1 set aside · Claude → Codex · reviewed by Codex/);
    // The outcome ledger: the Autopilot total on the card, unknown usage said plainly.
    assert.equal(await card.locator('.apCost').textContent(), 'Cost: 61.9k tokens + unknown (2 of 14 turns unreported) · 14 turns · 1.9 h agent time · waited 25 min for you');
    assert.match(await card.locator('.apContract').textContent() ?? '', /A1 \[unmet\].*Missing invalid-email coverage/);
    await page.screenshot({ path: `.tmp/ui/autopilot-docked-${name}.png` });
    // Details: the roadmap with sources, commits and live mission steps; the activity log; the rules.
    await card.locator('.apDetails > summary').click();
    assert.equal(await card.locator('.apItem').count(), 8);
    assert.match(await card.locator('.apItem[data-state="active"]').textContent() ?? '', /Live data hooks/);
    assert.match(await card.locator('.apItem').nth(2).textContent() ?? '', /From review/);
    assert.equal(await card.locator('.apItem').nth(1).locator('.apItemCost').textContent(), 'Cost: 18.4k tokens + unknown (1 of 4 turns unreported) · 4 turns · 26 min agent time · review changes by codex');
    assert.match(await card.locator('.apItem').nth(1).textContent() ?? '', /Worker claims \(unverified\): A1/);
    assert.equal(await card.locator('.apItem[data-state="failed"] button').allTextContents().then(list => list.join(',')), 'Skip,Try again');
    assert.equal(await card.locator('.apLogRow').count(), 3);
    assert.match(await card.locator('.apRules').textContent() ?? '', /The agent needs information or accessAsk me/);
    await card.screenshot({ path: `.tmp/ui/autopilot-card-${name}.png` });
    if (name === 'dark') {
      // The matching card opens a linked foreground chat; other repositories require switching folders first.
      assert.ok(await pane.locator(`.apCard[data-name="${aramco.name}"]`).getByRole('button', { name: 'Chat about this' }).isDisabled());
      await card.getByRole('button', { name: 'Chat about this' }).click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'autopilot', action: 'chat', name: 'hive-frontend' });
      await emit(page, { type: 'autopilot', snapshot, done: 'chat', notice: 'Chat opened for hive-frontend.' });
      assert.ok(await pane.isVisible(), 'wide views keep Autopilot docked beside the chat');
      // Answering in the queue sends exactly that decision.
      await pane.locator('.apDecision button', { hasText: 'Apply changes' }).click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'autopilot', action: 'decide', decision: 'd1e2f3a4', option: 'apply' });
      await emit(page, { type: 'autopilot', snapshot: { ...snapshot, autopilots: [{ ...hive, decisions: [] }, aramco] }, done: 'decide', notice: 'hive-frontend: apply changes.' });
      assert.ok(await pane.locator('.apQueue').isHidden());
      assert.ok(await page.locator('#autopilotBadge').isVisible() && !await page.locator('#autopilotBadge.waiting').count(), 'a running dot, no count');
      // Pausing a running card, and the two-step stop.
      await card.locator('button', { hasText: 'Pause' }).click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'autopilot', action: 'pause', name: 'hive-frontend' });
      await emit(page, { type: 'autopilot', snapshot, done: 'pause' });
      await card.locator('button', { hasText: /^Stop$/ }).click();
      assert.equal(await card.locator('button.confirming').textContent(), 'Confirm stop');
      assert.notEqual((await posted(page)).at(-1)!.action, 'stop', 'the first click only arms it');
      // A finished run offers its outcome report as Markdown: copied, or saved where you choose.
      assert.ok(await card.locator('button', { hasText: 'Copy report' }).isHidden(), 'no report while the run is live');
      await emit(page, { type: 'autopilot', snapshot: { ...snapshot, autopilots: [{ ...hive, state: 'done', verdict: 'partial', decisions: [], finishedAt: NOW }, aramco] } });
      await card.locator('button', { hasText: 'Copy report' }).click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'autopilot', action: 'report', name: 'hive-frontend', deliver: 'copy' });
      await emit(page, { type: 'autopilot', snapshot: { ...snapshot, autopilots: [{ ...hive, state: 'done', verdict: 'partial', decisions: [], finishedAt: NOW }, aramco] }, done: 'report', notice: 'Copied the outcome report of hive-frontend as Markdown.' });
      await card.locator('button', { hasText: 'Save report' }).click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'autopilot', action: 'report', name: 'hive-frontend', deliver: 'save' });
      await emit(page, { type: 'autopilot', snapshot, done: 'report' });
      assert.ok(await card.locator('button', { hasText: 'Save report' }).isHidden(), 'the buttons follow the run state');

      // Ready for a real run: what is missing, with the fix one click away.
      const ready = pane.locator('.apReady');
      assert.equal(await ready.locator('summary').textContent(), 'Ready for a real run: 1 to do');
      await ready.locator('button', { hasText: 'Test my phone' }).click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'autopilot', action: 'ping' });
      await emit(page, { type: 'autopilot', snapshot: { ...snapshot, phone: { askedAt: Date.now() - 5000, answeredAt: Date.now() } }, done: 'ping', notice: 'Test question sent.' });
      assert.equal(await ready.locator('summary').textContent(), 'Ready for a real run');

      // Steps 1 to 4 through Jarvis: say what you want done, and every field arrives suggested for you to edit.
      await pane.locator('.apHero button', { hasText: 'New Autopilot' }).click();
      const starter = pane.locator('.apStart');
      await starter.waitFor();
      assert.ok(await pane.locator('.apList').isHidden() && await ready.isHidden(), 'step one replaces the overview');
      assert.ok(await starter.locator('button', { hasText: 'Suggest everything' }).isDisabled());
      await starter.locator('textarea').fill('Finish milestone M5 of the frontend roadmap with tests and a green build.');
      await starter.locator('button', { hasText: 'Suggest everything' }).click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'autopilot', action: 'draft', draft: { repository: 'hive', agent: 'claude', endpoint: 'Finish milestone M5 of the frontend roadmap with tests and a green build.' } });
      assert.equal(await starter.locator('button', { hasText: 'Suggesting…' }).count(), 1);
      await page.screenshot({ path: `.tmp/ui/autopilot-start-${name}.png` });
      await emit(page, { type: 'autopilot', snapshot, done: 'draft', draft: suggestion });
      let editor = pane.locator('.apEditor');
      await editor.waitFor();
      assert.equal(await pane.locator('.apStart').count(), 0);
      const field = (placeholder: string) => editor.locator(`[placeholder^="${placeholder}"]`);
      assert.equal(await field('hive-frontend').inputValue(), 'hive-m5');
      assert.equal(await field('For example: every item').inputValue(), suggestion.endpoint);
      assert.equal(await field('docs/roadmap.md').inputValue(), M5); assert.equal(await field('M5').inputValue(), 'M5');
      assert.equal(await editor.locator('.apPreviewHead').textContent(), '2 items to do in "M5", 1 already done, 1 open acceptance criteria.');
      assert.deepEqual(await editor.locator('.apPreviewList li').allTextContents(), ['Port the Wiki module', 'Port Recruitmentpartly done']);
      assert.equal(await editor.locator('select[aria-label="The agent proposes roadmap changes"]').inputValue(), 'ask');
      assert.equal(await field('FT-roadmap-HA').inputValue(), 'FT-frontend-m5-HA');
      assert.ok(await editor.locator('[data-suggested="true"]').count() >= 12, 'suggested fields are marked');
      assert.match(await editor.locator('.apReasons').textContent() ?? '', /reviewed design record/);
      assert.equal(await editor.locator('.apQuestions li').textContent(), 'Port Recruitment first or Wiki?');
      await page.screenshot({ path: `.tmp/ui/autopilot-suggested-${name}.png` });
      // Your edit stays yours: "Suggest again" sends your answers and the form, and leaves edited fields alone.
      await field('For example: every item').fill('Milestone M5: Recruitment and Wiki ported.');
      assert.equal(await field('For example: every item').getAttribute('data-suggested'), null);
      assert.match(await editor.locator('.apSuggest textarea').getAttribute('placeholder') ?? '', /answers to the questions above/);
      await editor.locator('.apSuggest textarea').fill('Recruitment first.');
      await editor.locator('.apSuggest button', { hasText: 'Suggest again' }).click();
      const again = (await posted(page)).at(-1)!;
      assert.equal(again.draft.notes, 'Recruitment first.'); assert.equal(again.draft.roadmapFile, M5); assert.equal(again.draft.roadmapSection, 'M5');
      assert.match(again.draft.current, /Fields the owner edited themselves: Endpoint/);
      assert.ok(AutopilotRequestSchema.safeParse(again).success);
      await emit(page, { type: 'autopilot', snapshot, done: 'draft', draft: { ...suggestion, endpoint: 'Something else', playbook: 'Recruitment first, then Wiki.' } });
      assert.equal(await field('For example: every item').inputValue(), 'Milestone M5: Recruitment and Wiki ported.');
      assert.equal(await field('How to work').inputValue(), 'Recruitment first, then Wiki.');
      // Typing a section previews exactly what Autopilot would do there.
      await field('M5').fill('M7');
      await page.waitForFunction(() => (window as any).posted.at(-1)?.action === 'preview');
      assert.deepEqual((await posted(page)).at(-1), { type: 'autopilot', action: 'preview', preview: { repository: 'hive', roadmapFile: M5, roadmapSection: 'M7' } });
      await emit(page, { type: 'autopilot', snapshot, done: 'preview', preview: { ...suggestion.preview, section: 'M7', found: false, work: [], criteria: [] } });
      assert.match(await editor.locator('.apPreviewHead').textContent() ?? '', /No heading matches "M7"/);
      // A section name that fits more than one heading shows the host's warning under the summary.
      const ambiguous = '"M7" matches 2 headings ("M7 - Wiki", "M7 - Later"); Autopilot uses "M7 - Wiki". Name the whole heading to choose another.';
      await emit(page, { type: 'autopilot', snapshot, done: 'preview', preview: { ...suggestion.preview, section: 'M7', warning: ambiguous } });
      assert.equal(await editor.locator('.apPreview .apHint.warn').textContent(), ambiguous);
      await editor.locator('button', { hasText: 'Cancel' }).click();

      // Filling it in yourself: a template fills a workplace shape with a gate and interruption handling.
      await pane.locator('.apHero button', { hasText: 'New Autopilot' }).click();
      await starter.locator('button', { hasText: 'Fill it in myself' }).click();
      editor = pane.locator('.apEditor');
      await editor.waitFor();
      assert.ok(await pane.locator('.apList').isHidden(), 'the editor replaces the list while open');
      await editor.locator('.apTemplate', { hasText: 'Reach an endpoint at work' }).click();
      assert.match(await editor.locator('textarea[placeholder^="- [ ] First item"]').inputValue(), /Gate: Merge the MR on GitLab \(until `git fetch/);
      assert.match(await editor.locator('textarea[placeholder^="How to work"]').inputValue(), /do not try to bypass it/);
      assert.equal(await editor.locator('.apPresets button[aria-pressed="true"]').count(), 0, 'adjusted rules are custom');
      assert.match(await editor.locator('.apPresets + .apHint').textContent() ?? '', /^Custom/);
      await editor.locator('.apPresets button', { hasText: 'Hands-off' }).click();
      assert.equal(await editor.locator('.apPresets button[aria-pressed="true"]').textContent(), 'Hands-off');
      assert.equal(await editor.locator('select[aria-label="The agent needs information or access"]').inputValue(), 'auto');
      await editor.locator('select[aria-label="The agent needs information or access"]').selectOption('ask');
      assert.equal(await editor.locator('.apPresets button[aria-pressed="true"]').count(), 0);
      // Required fields gate the buttons; the reason is shown.
      assert.ok(await editor.locator('button', { hasText: 'Save and start' }).isDisabled());
      await editor.locator('input[placeholder="hive-frontend"]').fill('aramco-migration');
      await editor.locator('textarea[placeholder^="For example: every item"]').fill('The pipeline migration runs green on staging.');
      await editor.locator('select').nth(0).selectOption('work');
      // Define it together: the draft request carries the endpoint; the reply fills the form and lists questions.
      await editor.locator('button', { hasText: 'Suggest with Jarvis' }).click();
      const draftRequest = (await posted(page)).at(-1)!;
      assert.equal(draftRequest.action, 'draft'); assert.equal(draftRequest.draft.repository, 'work'); assert.equal(draftRequest.draft.endpoint, 'The pipeline migration runs green on staging.');
      assert.equal(await editor.locator('button', { hasText: 'Suggesting…' }).count(), 1);
      await emit(page, { type: 'autopilot', snapshot, done: 'draft', draft: { roadmap: ['Inventory the existing jobs', 'Gate: Request staging access from IT', 'Migrate the build job'], doneWhen: 'make staging-check', acceptance: ['Staging deploy is green'], questions: ['Which staging cluster?'] } });
      assert.equal(await editor.locator('textarea[placeholder^="- [ ] First item"]').inputValue(), '- [ ] Inventory the existing jobs\n- [ ] Gate: Request staging access from IT\n- [ ] Migrate the build job');
      assert.equal(await editor.locator('input[placeholder="npm test && npm run build"]').inputValue(), 'make staging-check');
      assert.equal(await editor.locator('.apQuestions li').textContent(), 'Which staging cluster?');
      await editor.locator('input[placeholder="FT-roadmap-HA"]').fill('devel');
      assert.match(await editor.locator('.apProblem').textContent() ?? '', /feature branch/);
      await editor.locator('input[placeholder="FT-roadmap-HA"]').fill('FT-pipeline-migration-HA');
      await page.screenshot({ path: `.tmp/ui/autopilot-editor-${name}.png`, fullPage: false });
      // Save and start: one request whose settings the host's schema accepts.
      await editor.locator('select[aria-label="A section has a validation contract"]').selectOption('ask');
      await editor.getByLabel('Validation fix rounds', { exact: false }).fill('3');
      await editor.locator('button', { hasText: 'Save and start' }).click();
      const start = (await posted(page)).at(-1)!;
      assert.equal(start.action, 'start'); assert.equal(start.name, 'aramco-migration');
      const parsed = AutopilotRequestSchema.parse(start);
      assert.equal(parsed.spec!.rules.blocked, 'ask'); assert.equal(parsed.spec!.branch, 'FT-pipeline-migration-HA'); assert.equal(parsed.spec!.answerWithinHours, 8);
      assert.deepEqual(parsed.spec!.fallbacks, ['codex']); assert.equal(parsed.spec!.roadmap!.split('\n').length, 3);
      assert.equal(parsed.spec!.limits.validationRounds, 3); assert.equal(parsed.spec!.rules.contract, 'ask');
      // A refusal keeps the editor and shows why, with the readiness checks.
      await emit(page, { type: 'autopilot', snapshot, done: 'start', problem: 'Not ready: Working tree: 2 uncommitted change(s).', checks: { name: 'aramco-migration', items: [{ id: 'git', label: 'Working tree', level: 'blocked', detail: '2 uncommitted change(s).' }, { id: 'done', label: 'Endpoint check', level: 'ok', detail: 'Done when `make staging-check` passes.' }] } });
      assert.ok(await editor.isVisible());
      assert.equal(await editor.locator('.apCheckItem[data-level="blocked"]').count(), 1);
      await editor.locator('.apEditorFooter').screenshot({ path: `.tmp/ui/autopilot-checks-${name}.png` });
      // The dirty-checkout way out starts with the form as it is when clicked (saved first), not with the settings of the last check.
      await editor.locator('button', { hasText: 'Check readiness' }).click();
      assert.equal((await posted(page)).at(-1)!.action, 'check');
      const worktreeCheck = { id: 'worktree', label: 'Main checkout', level: 'blocked', detail: '2 uncommitted change(s) in the main checkout.', action: { kind: 'worktree', path: '.tmp/autopilot-aramco-migration', label: 'Start in a new worktree' } };
      // The host saved it during the check, so the snapshot now lists it; its name must not count as taken.
      const saved = { ...snapshot, autopilots: [...snapshot.autopilots, { ...hive, name: 'aramco-migration', repository: 'work', state: 'draft', items: [], decisions: [] }] };
      await emit(page, { type: 'autopilot', snapshot: saved, done: 'check', checks: { name: 'aramco-migration', items: [worktreeCheck] } });
      const worktree = editor.locator('.apCheckAction', { hasText: 'Start in a new worktree' });
      assert.ok(await worktree.isEnabled(), 'the worktree button is usable right after the check');
      await editor.locator('input[placeholder="FT-roadmap-HA"]').fill('devel');
      assert.ok(await worktree.isDisabled(), 'an invalid form disables the worktree button like Save and start');
      await editor.locator('input[placeholder="FT-roadmap-HA"]').fill('FT-other-HA');
      await editor.locator('textarea[placeholder^="How to work"]').fill('Edited after the check.');
      assert.ok(await worktree.isEnabled());
      await worktree.click();
      const fromEditor = (await posted(page)).at(-1)!;
      assert.equal(fromEditor.action, 'startWorktree'); assert.equal(fromEditor.name, 'aramco-migration');
      const parsedWorktree = AutopilotRequestSchema.parse(fromEditor);
      assert.equal(parsedWorktree.spec!.name, 'aramco-migration'); assert.equal(parsedWorktree.spec!.branch, 'FT-other-HA'); assert.equal(parsedWorktree.spec!.playbook, 'Edited after the check.');
      assert.equal(await editor.locator('.apCheckAction', { hasText: 'Starting…' }).count(), 1);
      // A refusal keeps the editor with every field as typed; a start that went through closes it.
      await emit(page, { type: 'autopilot', snapshot: saved, done: 'startWorktree', problem: 'The branch FT-other-HA is checked out elsewhere.', checks: { name: 'aramco-migration', items: [worktreeCheck] } });
      assert.ok(await editor.isVisible(), 'a refused worktree start keeps the editor');
      assert.equal(await editor.locator('input[placeholder="FT-roadmap-HA"]').inputValue(), 'FT-other-HA');
      assert.match(await pane.locator('.apNotice').textContent() ?? '', /checked out elsewhere/);
      await editor.locator('.apCheckAction', { hasText: 'Start in a new worktree' }).click();
      assert.equal((await posted(page)).at(-1)!.action, 'startWorktree');
      await emit(page, { type: 'autopilot', snapshot: saved, done: 'startWorktree', notice: 'aramco-migration started in the worktree .tmp/autopilot-aramco-migration.', checks: { name: 'aramco-migration', items: [] } });
      assert.equal(await pane.locator('.apEditor').count(), 0, 'a successful worktree start closes the editor');
      // Save and start that went through closes the editor too (reopened on the saved card).
      await pane.locator('.apCard[data-name="aramco-migration"]').locator('button', { hasText: 'Edit' }).click();
      editor = pane.locator('.apEditor'); await editor.waitFor();
      await editor.locator('button', { hasText: 'Save and start' }).click();
      assert.equal((await posted(page)).at(-1)!.action, 'start');
      await emit(page, { type: 'autopilot', snapshot, done: 'start', notice: 'aramco-migration started.', checks: { name: 'aramco-migration', items: [] } });
      assert.equal(await pane.locator('.apEditor').count(), 0, 'a successful start closes the editor');
      assert.ok(await pane.locator('.apList').isVisible());
      // Narrow: Autopilot takes the place of the chats, and Catch-up and Autopilot never dock together.
      await page.setViewportSize({ width: 760, height: 900 });
      assert.ok(await page.locator('iframe[data-chat="main"]').isHidden());
      await page.screenshot({ path: `.tmp/ui/autopilot-narrow-${name}.png` });
      await card.getByRole('button', { name: 'Chat about this' }).click();
      await emit(page, { type: 'autopilot', snapshot, done: 'chat' });
      assert.ok(await pane.isHidden(), 'a narrow view switches back to the chat after opening it');
      assert.ok(await page.locator('iframe[data-chat="main"]').isVisible());
      await page.setViewportSize({ width: 1360, height: 960 });
      await page.locator('#catchupButton').click();
      assert.ok(await pane.isHidden()); assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    } else {
      await pane.locator('.apHero button', { hasText: 'New Autopilot' }).click();
      await pane.locator('.apStart button', { hasText: 'Fill it in myself' }).click();
      await pane.locator('.apEditor').waitFor();
      await page.screenshot({ path: `.tmp/ui/autopilot-editor-${name}.png` });
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  // First use: the hero explains the three steps; without pairing, creating is disabled with the reason.
  const page = await browser.newPage({ viewport: { width: 1360, height: 960 } });
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: renderWorkspace({ nonce: 'n', cspSource: origin, script: `${origin}/webview.js`, style: `${origin}/style.css` }) });
    return route.fulfill({ contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css', body: await readFile(path === '/webview.js' ? 'apps/vscode/dist/webview.js' : 'apps/vscode/dist/style.css', 'utf8') });
  });
  await page.addInitScript(`if (window === window.top) { window.emit = m => window.postMessage(m, '*');
    window.acquireVsCodeApi = () => ({ getState: () => ({ autopilot: true }), setState: () => {}, postMessage: message => {
      if (message.type === 'workspaceReady') window.emit({ type: 'workspace', chats: [{ id: 'main', title: 'Chat', busy: false, waiting: false }], active: 'main', split: false });
      if (message.type === 'autopilot') window.emit({ type: 'autopilot', snapshot: ${JSON.stringify({ ...snapshot, paired: false, autopilots: [] })}, done: 'status' });
    } }); }
    document.addEventListener('DOMContentLoaded', () => { for (const [key, value] of Object.entries(${JSON.stringify(dark)})) document.documentElement.style.setProperty(key, value); });`);
  await page.goto(`${origin}/`);
  const hero = page.locator('#autopilotPane .apHero');
  await hero.locator('.apSteps li').first().waitFor();
  assert.equal(await hero.locator('.apSteps li').count(), 3);
  assert.match(await hero.locator('.apHeroText').textContent() ?? '', /Pair Telegram in Connections first/);
  assert.ok(await hero.locator('button', { hasText: 'New Autopilot' }).isDisabled());
  await page.screenshot({ path: '.tmp/ui/autopilot-first-use.png' });
  console.log('Autopilot UI checks passed. Screenshots in .tmp/ui/autopilot-*.png');
} finally { await browser.close(); }
