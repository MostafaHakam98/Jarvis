// Drives the production workspace shell and chat bundle in Chrome with a simulated host: the task receipt card in a
// reply, and the Catch-up toggle with its docked panel (beside chats when wide, instead of them when narrow), review,
// mark seen, resume packet, recap and persistence. Screenshots go to .tmp/ui/catchup-*.png.
import { mkdir, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { renderWorkspace } from '../apps/vscode/src/view.js';
import { reduce, seenRecord } from '../apps/vscode/src/catchup/reduce.js';
import { emptyLedger } from '../apps/vscode/src/catchup/store.js';
import type { ViewState, WorkspaceHostMessage } from '../apps/vscode/src/protocol.js';
import type { CatchupSnapshot, Ledger, ProjectObservation } from '../apps/vscode/src/catchup/types.js';

const origin = 'http://jarvis.test';
const dark = { '--vscode-foreground': '#cccccc', '--vscode-descriptionForeground': '#9d9d9d', '--vscode-sideBar-background': '#181818', '--vscode-editorWidget-background': '#202020', '--vscode-input-background': '#313131', '--vscode-input-border': '#3c3c3c', '--vscode-button-secondaryBackground': '#313131', '--vscode-button-secondaryForeground': '#cccccc', '--vscode-focusBorder': '#0078d4', '--vscode-widget-border': '#313131', '--vscode-textCodeBlock-background': '#2b2b2b', '--vscode-font-family': 'system-ui, sans-serif', '--vscode-font-size': '13px', '--vscode-editor-font-family': 'monospace', '--vscode-toolbar-hoverBackground': '#5a5d5e50' };
const light = { '--vscode-foreground': '#3b3b3b', '--vscode-descriptionForeground': '#717171', '--vscode-sideBar-background': '#f8f8f8', '--vscode-editorWidget-background': '#ffffff', '--vscode-input-background': '#ffffff', '--vscode-input-border': '#cecece', '--vscode-button-secondaryBackground': '#e5e5e5', '--vscode-button-secondaryForeground': '#3b3b3b', '--vscode-focusBorder': '#005fb8', '--vscode-widget-border': '#e5e5e5', '--vscode-textCodeBlock-background': '#f0f0f0', '--vscode-font-family': 'system-ui, sans-serif', '--vscode-font-size': '13px', '--vscode-editor-font-family': 'monospace', '--vscode-toolbar-hoverBackground': '#b8b8b850' };

const NOW = Date.now();
const ID = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666'];
const receipt = (fields: Record<string, string>) => ({ version: 2 as const, project: 'x', outcome: 'completed' as const, changed: '', checks: 'none', state: 'main', open: 'none', next: 'none', evidence: 'none', ...fields });
const key = (id: string, index = 0) => (id.replace(/[^a-f0-9]/g, 'a') + String(index)).padEnd(32, '0').slice(0, 32);
const session = (id: string, minutes: number, fields: Record<string, any>) => ({ source: 'codex' as const, provider: 'codex', id, path: `/home/me/.codex/sessions/${id}.jsonl`, modifiedAt: NOW - minutes * 60_000, aliases: [],
  fingerprint: id.padEnd(64, '0').slice(0, 64).replace(/[^a-f0-9]/g, 'a'), promptsAfter: 0,
  receipts: [...(fields.earlier ?? []), ...(fields.handoff ? [fields.handoff] : [])].map((handoff: any, index: number, list: any[]) => ({ handoff, key: key(id, index), at: NOW - minutes * 60_000 - (list.length - 1 - index) * 3_600_000 })), ...fields });
const observations: ProjectObservation[] = [
  { id: ID[0]!, path: '/home/me/Projects/Bespoke', problems: [], git: { branch: 'FT-checkout-HA', head: 'abc1234def', dirty: [{ path: 'src/pay.ts', status: ' M', content: '1' }], commits: [{ hash: 'abc1234', date: '2026-11-20', subject: 'Add checkout flow' }] },
    sessions: [session('b1', 95, { ask: 'Build the checkout flow end to end', handoff: receipt({ changed: 'Checkout works locally with a stub payment provider', checks: '`npm test` 42 passed (reported)', open: 'You choose sandbox or live payments before shipping', next: 'Choose the payment mode, then let the agent wire it' }) })] },
  { id: ID[1]!, path: '/home/me/Desktop/Personal/Saycraft', problems: [], git: { branch: 'FT-catch-up-HA', head: 'def5678abc', dirty: [{ path: 'apps/vscode/src/catchup/service.ts', status: '??', content: '1' }, { path: 'apps/vscode/media/style.css', status: ' M', content: '1' }], commits: [] },
    sessions: [session('s1', 30, { source: 'claude', provider: 'claude', ask: 'Implement Jarvis Catch-up end to end', promptsAfter: 2,
      earlier: [receipt({ changed: 'Installed the handoff convention and project-card skill', outcome: 'completed', next: 'Use project-catchup on your active projects' })],
      handoff: receipt({ changed: 'Catch-up review, ledger and receipt cards', checks: '451 tests passed (observed)', next: 'Try Catch-up on three real projects' }) })] },
  { id: ID[2]!, path: '/home/me/Projects/OrderQ', problems: [], git: { branch: 'main', head: '0a0a0a0a0a', dirty: [], commits: [] },
    sessions: [session('o1', 600, { handoff: receipt({ changed: 'Queue retries implemented', open: 'Waiting for review from Sara', next: 'none' }) })] },
  { id: ID[3]!, path: '/home/me/Projects/MusicP2P', problems: [], git: { branch: 'main', head: '1b1b1b1b1b', dirty: [], commits: [] }, sessions: [] },
  { id: ID[4]!, path: '/media/usb/FinTrack', problems: ['The folder is not available on this computer.'], sessions: [] },
  { id: ID[5]!, path: '/home/me/Projects/Portfolio', problems: [], git: { branch: 'redesign', head: '2c2c2c2c2c', dirty: [{ path: 'index.html', status: ' M', content: '1' }], commits: [] },
    sessions: [session('p1', 2000, { ask: 'Try a darker hero section' })] },
];
const ledger: Ledger = { ...emptyLedger(), projects: observations.map((item, index) => ({ id: item.id, path: item.path, name: ['Bespoke', 'Saycraft', 'OrderQ', 'MusicP2P', 'FinTrack', 'Portfolio'][index]!, addedAt: 0 })),
  reviews: [{ at: NOW - 26 * 3_600_000, snapshot: 'old', acknowledged: [] }] };
ledger.projects[0]!.purpose = 'Ship the bespoke tailoring shop: checkout, payments and order tracking.';
ledger.seen[ID[3]!] = seenRecord(observations[3]!, NOW - 86_400_000);
ledger.attention[ID[5]!] = { parked: { until: 'manual', at: NOW - 1000, fingerprint: 'x' } };
const snapshot: CatchupSnapshot = { ...reduce(observations, ledger, { now: NOW, owners: ['Mostafa'], days: 14, host: 'laptop', id: '77777777-7777-4777-8777-777777777777', canOpenOther: true, today: new Date().toISOString().slice(0, 10), folder: '/home/me/Desktop/Personal/Saycraft', home: '/home/me' }),
  coverage: [{ source: 'Git', status: 'ok', detail: 'Read-only status.' }, { source: 'Jarvis chats', status: 'ok', detail: 'This installation.' }, { source: 'Claude sessions', status: 'ok', detail: 'Last 14 days.' }, { source: 'Codex sessions', status: 'partial', detail: 'Only the newest 500 Codex sessions were indexed.' }] };

const state: ViewState = { workspace: 'Saycraft', autoSend: true, refine: { mode: 'off', by: 'Claude' }, agents: { gemini: { ready: true }, claude: { ready: true }, codex: { ready: true } },
  voice: { phase: 'idle', hasKey: true, stopsOnSilence: true }, chat: { agent: 'codex', mode: 'ask', busy: false, attachments: [] } };
const reply = `The proposed **Catch-up** experience is implemented and verified.\n\n---\n\n**Handoff · Saycraft** · ✅ Completed\n\n- **Changed:** Catch-up review, private ledger and receipt cards in Jarvis\n- **Checks:** \`npm test\` 451 passed (observed); live scan under a second (reported)\n- **State:** \`FT-server-jobs-and-missions-HA\` @ \`9efeee6\`, uncommitted\n- **Open:** You decide which projects to follow first\n- **Next:** Open Catch-up and follow three active projects\n- **Evidence:** \`apps/vscode/src/catchup/\`; \`docs/product/catch-up.md\``;
const entries = [{ kind: 'user', id: 'u', text: 'Continue', attachments: [] }, { kind: 'assistant', id: 'a', text: reply }];

/** The workspace page with a fake host: one chat, and Catch-up "open" answered with the fixture snapshot. */
async function open(page: Page, theme: Record<string, string>, scheme: 'dark' | 'light', fresh = true) {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: renderWorkspace({ nonce: 'n', cspSource: origin, script: `${origin}/webview.js`, style: `${origin}/style.css` }) });
    return route.fulfill({ contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css', body: await readFile(path === '/webview.js' ? 'apps/vscode/dist/webview.js' : 'apps/vscode/dist/style.css', 'utf8') });
  });
  await page.addInitScript(`if (window === window.top) {
    ${fresh ? "if (!sessionStorage.getItem('kept')) localStorage.removeItem('cu');" : ''}
    window.posted = []; window.emit = message => window.postMessage(message, '*');
    window.acquireVsCodeApi = () => ({ getState: () => JSON.parse(localStorage.getItem('cu') || 'null'), setState: value => localStorage.setItem('cu', JSON.stringify(value)), postMessage: message => {
      window.posted.push(message);
      if (message.type === 'workspaceReady') window.emit({ type: 'workspace', chats: [{ id: 'main', title: 'Chat', busy: false, waiting: false }], active: 'main', split: false });
      if (message.type === 'pane' && message.message.type === 'ready') {
        window.emit({ type: 'pane', id: 'main', message: { type: 'view', state: ${JSON.stringify(state)} } });
        window.emit({ type: 'pane', id: 'main', message: { type: 'entries', entries: ${JSON.stringify(entries)} } });
      }
      const request = message.type === 'pane' ? message.message : message;
      if (request.type === 'catchup' && request.action === 'open') {
        if (message.type === 'pane') window.emit({ type: 'catchupPanel', open: true });
        window.emit({ type: 'catchupBusy', text: 'Checking the projects you follow…' });
        setTimeout(() => window.emit({ type: 'catchup', snapshot: ${JSON.stringify(snapshot)} }), 30);
      }
    } });
  }
  document.addEventListener('DOMContentLoaded', () => { for (const [key, value] of Object.entries(${JSON.stringify(theme)})) document.documentElement.style.setProperty(key, value); });`);
  await page.goto(`${origin}/`);
  await page.frameLocator('iframe[data-chat="main"]').locator('.handoffCard').waitFor();
}
const send = (page: Page, message: WorkspaceHostMessage) => page.evaluate(`new Promise(done => { window.addEventListener('message', () => requestAnimationFrame(() => requestAnimationFrame(done)), { once: true }); window.postMessage(${JSON.stringify(message)}, '*'); })`);
const posted = (page: Page) => page.evaluate('window.posted') as Promise<Record<string, any>[]>;
const opens = async (page: Page) => (await posted(page)).filter(message => (message.type === 'pane' ? message.message : message).type === 'catchup' && (message.type === 'pane' ? message.message : message).action === 'open').length;
const box = (page: Page, selector: string) => page.locator(selector).boundingBox();
/** A person's drag: press on the card, nudge to start the drag, then move to the target without scrolling mid-drag. */
async function drag(page: Page, source: ReturnType<Page['locator']>, target: ReturnType<Page['locator']>, at?: { x: number; y: number }) {
  await source.scrollIntoViewIfNeeded();
  const from = (await source.boundingBox())!; const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + 12);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 6, from.y + 18, { steps: 3 });
  await page.mouse.move(to.x + (at?.x ?? to.width / 2), to.y + (at?.y ?? to.height / 2), { steps: 8 });
  await page.mouse.up();
}

await mkdir('.tmp/ui', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.JARVIS_CHROME_PATH ?? '/usr/bin/google-chrome', headless: true });
try {
  for (const [name, theme, scheme] of [['dark', dark, 'dark'], ['light', light, 'light']] as const) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 960 }, deviceScaleFactor: 1 });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await open(page, theme, scheme);
    const chat = page.frameLocator('iframe[data-chat="main"]');
    // The receipt is a card, not a code block.
    const card = chat.locator('.handoffCard');
    assert.equal(await chat.locator('.msg.assistant pre').count(), 0);
    assert.equal(await card.locator('.handoffStatus').textContent(), 'Completed');
    await card.screenshot({ path: `.tmp/ui/catchup-receipt-${name}.png` });
    await card.locator('[data-handoff-copy]').click();
    assert.match(String((await posted(page)).at(-1)!.message.text), /^\*\*Handoff · Saycraft\*\* · ✅ Completed/);

    // Off by default: the workspace is just chats.
    const toggle = page.locator('#catchupButton');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.ok(await page.locator('#catchupPane').isHidden());
    // On: the panel docks beside the chat, which stays visible and usable.
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    const pane = page.locator('#catchupPane');
    await pane.locator('.cuCard.lead').waitFor();
    assert.equal(await opens(page), 1);
    const [chatBox, paneBox] = [await box(page, 'iframe[data-chat="main"]'), await box(page, '#catchupPane')];
    assert.ok(chatBox && paneBox && chatBox.width > 500 && paneBox.x >= chatBox.x + chatBox.width - 1, 'wide views show chats and Catch-up side by side');
    assert.equal(await pane.locator('.cuToken').count(), 6, 'every followed project is on the horizon line');
    assert.equal(await pane.locator('.cuCard.lead h4').textContent(), 'Bespoke');
    assert.equal(await pane.locator('.cuCard.lead').evaluate(node => getComputedStyle(node).getPropertyValue('--tone').trim()), '#e3a008');
    assert.deepEqual(await pane.locator('.cuGroupHead h4').allTextContents(), ['Could not check', 'Waiting on others', 'Quiet', 'Parked']);
    await page.screenshot({ path: `.tmp/ui/catchup-docked-${name}.png` });
    if (name === 'dark') {
      // Mark seen sends exactly the shown card for exactly this snapshot.
      await pane.locator('.cuCard.lead .cuMark').click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'catchup', action: 'acknowledge', snapshot: snapshot.id, projects: [ID[0]] });
      const acknowledged = { ...snapshot, cards: snapshot.cards.map(item => item.id === ID[0] ? { ...item, changed: false, baseline: 'acknowledged' as const } : item) };
      await send(page, { type: 'catchup', snapshot: acknowledged, acknowledged: [ID[0]!] });
      await pane.locator('summary', { hasText: 'When you left' }).first().click();
      await pane.locator('.cuBody').evaluate(node => { node.scrollTop = 240; });
      // Off and on again: no re-collection, and the review keeps its place and what you marked.
      await toggle.click();
      assert.ok(await pane.isHidden());
      assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
      await toggle.click();
      assert.equal(await opens(page), 1, 'showing again never re-collects');
      assert.ok(await pane.locator('.cuCard.lead .cuChip.seen').isVisible());
      assert.ok(await pane.locator('.cuCard.lead details[data-fold^="recall-"]').evaluate(node => (node as HTMLDetailsElement).open));
      assert.equal(await pane.locator('.cuBody').evaluate(node => node.scrollTop), 240);
      // Escape hides the panel; focus returns to the toggle.
      await pane.locator('.cuCard.lead h4').focus();
      await page.keyboard.press('Escape');
      assert.ok(await pane.isHidden());
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'catchupButton');
      await toggle.click();
      // A finished chat while reading offers a refresh; cards stay put.
      await send(page, { type: 'catchupStale' });
      assert.ok(await pane.locator('.cuStale').isVisible());
      // Resume in a wide view: the packet goes out and the panel stays beside the new chat.
      await pane.locator('.cuCard.lead .cuResume').click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'catchup', action: 'packet', snapshot: snapshot.id, project: ID[0] });
      await send(page, { type: 'catchupPacket', packet: { project: ID[0]!, name: 'Bespoke', text: "I'm resuming work on Bespoke.", current: true } });
      await pane.locator('.cuPacket textarea').fill('Edited packet');
      await pane.locator('.cuPacket').screenshot({ path: '.tmp/ui/catchup-packet.png' });
      await pane.locator('.cuPacket .primary').click();
      assert.deepEqual((await posted(page)).at(-1), { type: 'catchup', action: 'resume', snapshot: snapshot.id, project: ID[0], target: 'new', text: 'Edited packet' });
      assert.ok(await pane.isVisible(), 'wide: Catch-up stays open beside the resumed chat');
      // Finish: the recap's Close hides the panel.
      await pane.locator('.cuFooter .primary').click();
      assert.match((await pane.locator('.cuRecap').textContent())!, /Still new.*Saycraft/s);
      await page.screenshot({ path: '.tmp/ui/catchup-recap.png' });
      await pane.locator('.cuRecap .primary').click();
      assert.ok(await pane.isHidden());
      // A receipt's Catch-up button opens the panel from inside the chat.
      await chat.locator('[data-handoff-catchup]').click();
      await pane.locator('.cuCard.lead').waitFor();
      assert.ok(await pane.isVisible());
      // The toggle is remembered across reloads.
      await page.evaluate(() => sessionStorage.setItem('kept', '1'));
      await page.reload();
      await page.frameLocator('iframe[data-chat="main"]').locator('.handoffCard').waitFor();
      await page.locator('#catchupPane .cuCard.lead').waitFor();
      assert.equal(await page.locator('#catchupButton').getAttribute('aria-pressed'), 'true');
    }
    assert.deepEqual(errors, []);
    await page.close();
  }

  // Intermediate detail, done, board drag and drop, and the cross-project handoffs view.
  for (const [name, theme, scheme] of [['dark', dark, 'dark'], ['light', light, 'light']] as const) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await open(page, theme, scheme);
    await page.locator('#catchupButton').click();
    const pane = page.locator('#catchupPane');
    await pane.locator('.cuCard.lead').waitFor();
    const last = async () => (await posted(page)).at(-1);
    // The decision from a receipt can be marked done.
    await pane.locator('.cuCard.lead .cuDecision .cuDone').click();
    assert.deepEqual(await last(), { type: 'catchup', action: 'done', snapshot: snapshot.id, keys: [`${key('b1', 0)}:open`] });
    // One-line updates, expandable; later prompts are visible on the next step; older receipts can be resumed.
    const saycraft = pane.locator(`.cuCard[data-card="${ID[1]}"]`);
    assert.equal(await saycraft.locator('.cuAgingTag').textContent(), '2 prompts since');
    await saycraft.locator('summary', { hasText: 'Updates (2)' }).click();
    assert.equal(await saycraft.locator('.cuUpdate').count(), 2);
    assert.match((await saycraft.locator('.cuUpdate.current .cuUpdateMeta').textContent())!, /2 prompts since/);
    await saycraft.locator('.cuUpdate.superseded summary').click();
    assert.ok(await saycraft.locator('.cuUpdate.superseded .cuReceipt').isVisible());
    if (name === 'dark') await saycraft.screenshot({ path: '.tmp/ui/catchup-updates.png' });
    await saycraft.locator('.cuUpdate.superseded .cuReceipt button', { hasText: 'Resume from here' }).click();
    assert.deepEqual(await last(), { type: 'catchup', action: 'packet', snapshot: snapshot.id, project: ID[1], receipt: key('s1', 0) });
    await send(page, { type: 'catchupPacket', packet: { project: ID[1]!, name: 'Saycraft', text: 'An earlier handoff I want to pick up from', current: true } });
    assert.equal(await pane.locator('[data-key="tab-review"]').getAttribute('aria-selected'), 'true', 'resuming from history shows the draft on its card');
    assert.ok(await saycraft.locator('.cuPacket textarea').isVisible());

    // Board: drag between lanes maps to pin, park and done; within a lane it reorders.
    await pane.locator('[data-key="tab-board"]').click();
    assert.equal(await pane.locator('.cuLane').count(), 5);
    assert.equal(await pane.locator(`.cuLane.next [data-card="${ID[0]}"]`).count(), 1);
    assert.equal(await pane.locator(`.cuLane.later [data-card="${ID[5]}"]`).count(), 1);
    await page.screenshot({ path: `.tmp/ui/catchup-board-${name}.png` });
    await drag(page, pane.locator(`.cuBoardCard[data-card="${ID[0]}"]`), pane.locator('.cuLane.focus'));
    assert.deepEqual(await last(), { type: 'catchup', action: 'pin', snapshot: snapshot.id, project: ID[0] });
    await drag(page, pane.locator(`.cuBoardCard[data-card="${ID[1]}"]`), pane.locator('.cuDoneZone'));
    assert.deepEqual(await last(), { type: 'catchup', action: 'clear', snapshot: snapshot.id, project: ID[1] });
    await drag(page, pane.locator(`.cuBoardCard[data-card="${ID[1]}"]`), pane.locator(`.cuBoardCard[data-card="${ID[0]}"]`), { x: 30, y: 6 });
    assert.deepEqual(await last(), { type: 'catchup', action: 'place', snapshot: snapshot.id, project: ID[1], before: ID[0] });
    await drag(page, pane.locator(`.cuBoardCard[data-card="${ID[3]}"]`), pane.locator('.cuLane.later'));
    assert.deepEqual(await last(), { type: 'catchup', action: 'park', snapshot: snapshot.id, project: ID[3], until: 'manual' });
    // Keyboard equivalents: the move buttons and Alt+Arrow.
    await pane.locator(`.cuBoardCard[data-card="${ID[0]}"]`).focus();
    await pane.locator(`[data-key="move-later-${ID[0]}"]`).click();
    assert.deepEqual(await last(), { type: 'catchup', action: 'park', snapshot: snapshot.id, project: ID[0], until: 'manual' });

    // Handoffs: open actions across projects, tick, reorder, filter, standup.
    await pane.locator('[data-key="tab-handoffs"]').click();
    const openActions = snapshot.actions.filter(action => !action.doneAt);
    assert.equal(await pane.locator('.cuActionList .cuAction').count(), openActions.length);
    assert.match((await pane.locator('[data-key="tab-handoffs"]').textContent())!, new RegExp(`${openActions.length} open`));
    await pane.locator('.cuActionList .cuAction input').first().check();
    assert.deepEqual(await last(), { type: 'catchup', action: 'done', snapshot: snapshot.id, keys: [openActions[0]!.key] });
    await pane.locator('.cuActionList .cuAction input').first().focus();
    await page.keyboard.press('Alt+ArrowDown');
    assert.deepEqual(await last(), { type: 'catchup', action: 'orderActions', snapshot: snapshot.id, keys: [openActions[1]!.key, openActions[0]!.key, ...openActions.slice(2).map(action => action.key)] });
    const feed = snapshot.cards.flatMap(card => card.timeline).length;
    assert.equal(await pane.locator('.cuDayGroup .cuUpdate').count(), feed);
    await page.screenshot({ path: `.tmp/ui/catchup-handoffs-${name}.png` });
    await pane.locator(`[data-key="filter-${ID[1]}"]`).click();
    assert.equal(await pane.locator('.cuDayGroup .cuUpdate').count(), 2);
    await pane.locator('[data-key="standup"]').click();
    const copied = (await last())!;
    assert.equal(copied.message.type, 'copy');
    assert.match(copied.message.text, /^Standup, [\s\S]*Saycraft\n- Done: Installed the handoff convention[\s\S]*- Done: Catch-up review[\s\S]*Open\n- \[/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    await page.close();
  }

  // Narrow: Catch-up takes the chats' place (your toggle), and going to a chat or resuming returns to it.
  const narrow = await browser.newPage({ viewport: { width: 640, height: 900 } });
  const errors: string[] = []; narrow.on('pageerror', error => errors.push(error.message));
  await open(narrow, dark, 'dark');
  await narrow.locator('#catchupButton').click();
  await narrow.locator('#catchupPane .cuCard.lead').waitFor();
  assert.ok(await narrow.locator('#chatPanes').isHidden(), 'narrow: chats are swapped out while Catch-up is on');
  const overflow = await narrow.locator('.cuBody').evaluate(node => node.scrollWidth - node.clientWidth);
  assert.ok(overflow <= 1, `no horizontal overflow when narrow (got ${overflow}px)`);
  assert.ok(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await narrow.screenshot({ path: '.tmp/ui/catchup-narrow.png' });
  await narrow.locator('#catchupPane .cuCard.lead .cuResume').click();
  await send(narrow, { type: 'catchupPacket', packet: { project: ID[0]!, name: 'Bespoke', text: 'Packet', current: true } });
  await narrow.locator('#catchupPane .cuPacket .primary').click();
  assert.ok(await narrow.locator('#catchupPane').isHidden(), 'narrow: resuming shows the new chat');
  assert.ok(await narrow.locator('#chatPanes').isVisible());
  await narrow.locator('#catchupButton').click();
  await narrow.locator('#addChat').click();
  assert.ok(await narrow.locator('#catchupPane').isHidden(), 'narrow: going to a chat leaves Catch-up');
  assert.deepEqual(errors, []);
  console.log('Catch-up UI check passed. Screenshots: .tmp/ui/catchup-*.png');
} finally { await browser.close(); }
