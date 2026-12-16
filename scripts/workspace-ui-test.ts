// Production workspace + chat bundles, with a simulated host. Run after npm run build.
import { chromium, type Page } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { renderWorkspace } from '../apps/vscode/src/view.js';

async function chooseChat(page: Page, id: string) {
  await page.click('#chatSwitch'); await page.click(`[data-chat-option="${id}"]`);
}
const origin = 'http://jarvis-workspace.test';
const browser = await chromium.launch({ executablePath: process.env.JARVIS_CHROME_PATH ?? process.env.SAYCRAFT_CHROME_PATH ?? '/usr/bin/google-chrome', headless: true });
await mkdir('.tmp/ui', { recursive: true });
try {
  for (const app of ['vscode', 'desktop'] as const) for (const theme of ['dark', 'light'] as const) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, colorScheme: theme });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.route(`${origin}/**`, async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: renderWorkspace({ nonce: 'testnonce', cspSource: origin, script: `${origin}/webview.js`, style: `${origin}/style.css`, app }) });
      return route.fulfill({ contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css', body: await readFile(`apps/vscode/dist/${path.slice(1)}`, 'utf8') });
    });
    await page.addInitScript(`
      if (window === window.top) {
        window.posted = []; window.chatStates = {}; window.ids = ['main']; window.active = 'main'; window.split = false;
        window.emit = message => window.postMessage(message, '*');
        window.dashboardFixture = loading => {
          const now = Date.now(), day = 86400000, midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
          const counts = [0, 2, 1, 0, 3, 4, 1, 0, 0, 2, 5, 3, 1, 2];
          const days = counts.map((total, index) => { const date = new Date(midnight); date.setDate(date.getDate() - (13 - index));
            const codex = Math.floor(total / 3), antigravity = total > 3 ? 1 : 0; return { day: date.getTime(), total, agents: { claude: total - codex - antigravity, codex, antigravity } }; });
          const win = (label, used, hours) => ({ label, usedPercent: used, resetsAt: Math.round((now + hours * 3600000) / 1000) });
          const recent = ['Fix the checkout tests', 'Review the release notes', 'Explain the queue recovery', 'Plan the Chrome host install'].map((title, index) =>
            ({ id: 'saved' + index, title, agent: ['claude', 'codex', 'claude', 'antigravity'][index], updatedAt: now - index * 5 * 3600000, prompts: 6 - index, replies: 6 - index, tools: 9, toolErrors: index === 1 ? 1 : 0, subagents: 0, voice: 0 }));
          return { at: now, live: { open: 2, busy: 1, waiting: 1, queued: 2, chats: [
              { id: 'main', title: 'First chat', busy: true, waiting: false, queued: 2, agent: 'claude' },
              { id: 'second', title: 'Second chat', busy: true, waiting: true, queued: 0, agent: 'codex' }] },
            activity: { chats: 24, prompts: 186, replies: 201, tools: 742, toolErrors: 19, subagents: 7, voice: 12, activeThisWeek: 9, days, recent,
              agents: [{ agent: 'claude', chats: 15, prompts: 120, tools: 500 }, { agent: 'codex', chats: 7, prompts: 52, tools: 210 }, { agent: 'antigravity', chats: 2, prompts: 14, tools: 32 }] },
            board: { at: now, loading, agents: [
              { agent: 'claude', ready: true, multiple: true, accounts: [
                { id: 'main', label: 'Main login', main: true, active: false, signedIn: true, windows: [], outUntil: now + 42 * 60000 },
                { id: 'a1b2c3d4', label: 'moustafa.hakam', main: false, active: true, signedIn: true, connection: 'work', windows: loading ? [] : [win('5h', 31, 2), win('7d', 28, 70)], checkedAt: now }] },
              { agent: 'codex', ready: true, multiple: false, accounts: [{ id: 'main', label: 'Main login', main: true, active: true, signedIn: true, connection: 'ChatGPT · plus', windows: loading ? [] : [win('5h', 25, 3), win('7d', 67, 90)], checkedAt: now }] },
              { agent: 'antigravity', ready: true, multiple: false, accounts: [{ id: 'main', label: 'Main login', main: true, active: true, signedIn: true, connection: 'Antigravity · Google', windows: loading ? [] : [win('Gemini · weekly', 50, 80), win('Claude and GPT · weekly', 100, 75)], checkedAt: now }] }] } };
        };
        window.layout = () => window.emit({ type: 'workspace', chats: window.ids.map(id => ({ id, title: id === 'main' ? 'First chat' : 'Second chat', busy: true, waiting: false })), active: window.active, split: window.split });
        window.state = id => window.chatStates[id] ??= { workspace: 'fixture', agents: { antigravity: { ready: true }, claude: { ready: true }, codex: { ready: true } }, chat: { agent: 'claude', mode: 'ask', busy: false, attachments: [] }, autoSend: true, refine: { mode: 'auto', by: 'Claude' }, voice: { phase: 'idle', hasKey: false, stopsOnSilence: true },
          composer: { loading: false, catalogs: { antigravity: { models: [], skills: [], providers: [] }, claude: { models: [{ id: 'sonnet', label: 'Sonnet', efforts: [] }, { id: 'opus', label: 'Opus', efforts: [] }], skills: [], providers: [] }, codex: { models: [{ id: 'codex-test', label: 'Codex test model', efforts: [] }], skills: [], providers: [] } }, execution: { antigravity: { model: '', provider: '' }, claude: { model: '', provider: '' }, codex: { model: '', provider: '' } }, enhance: { agent: 'claude', model: '', provider: '' } } };
        window.acquireVsCodeApi = () => ({ getState: () => JSON.parse(localStorage.getItem('workspaceTest') || 'null'), setState: state => localStorage.setItem('workspaceTest', JSON.stringify(state)), postMessage: message => {
          window.posted.push(message);
          if (message.type === 'workspaceReady') window.layout();
          if (message.type === 'dashboard') { window.emit({ type: 'dashboard', snapshot: window.dashboardFixture(true) }); setTimeout(() => window.emit({ type: 'dashboard', snapshot: window.dashboardFixture(false) }), 50); }
          if (message.type === 'createChat') { window.ids.push('second'); window.active = 'second'; window.layout(); }
          if (message.type === 'activateChat') { window.active = message.id; window.layout(); }
          if (message.type === 'chatLayout') { window.split = message.split; window.layout(); }
          if (message.type === 'closeChat' && window.ids.length > 1) { window.ids = window.ids.filter(id => id !== message.id); window.active = window.ids[0]; window.layout(); }
          if (message.type === 'pane') {
            const id = message.id, action = message.message;
            if (action.type === 'ready') window.emit({ type: 'pane', id, message: { type: 'view', state: window.state(id) } });
            if (action.type === 'executionOptions') {
              window.state(id).composer.execution[action.agent] = { model: action.model, provider: action.provider, effort: action.effort };
              if (action.activate) window.state(id).chat.agent = action.agent;
              window.emit({ type: 'pane', id, message: { type: 'view', state: window.state(id) } });
            }
            if (action.type === 'mention') window.emit({ type: 'pane', id, message: { type: 'mentions', seq: action.seq, items: [{ kind: 'symbol', label: 'readTotal', detail: 'Function · src/checkout.ts:12', ref: { kind: 'symbol', uri: 'file:///repo/src/checkout.ts', name: 'readTotal', line: 11 } }] } });
            if (action.type === 'image') {
              window.state(id).chat.attachments.push({ id: id + window.state(id).chat.attachments.length, label: action.name, preview: 'data:' + action.mimeType + ';base64,' + action.base64 });
              window.emit({ type: 'pane', id, message: { type: 'view', state: window.state(id) } });
            }
          }
        } });
      }
      document.addEventListener('DOMContentLoaded', () => {
        document.body.classList.add('vscode-${theme}');
        const style = document.documentElement.style;
        style.setProperty('--vscode-foreground', '${theme === 'dark' ? '#cccccc' : '#333333'}');
        style.setProperty('--vscode-sideBar-background', '${theme === 'dark' ? '#181818' : '#f8f8f8'}');
        style.setProperty('--vscode-editorWidget-background', '${theme === 'dark' ? '#202020' : '#ffffff'}');
        style.setProperty('--vscode-input-background', '${theme === 'dark' ? '#313131' : '#ffffff'}');
        style.setProperty('--vscode-focusBorder', '#0078d4');
      });
    `);
    await page.goto(origin);
    const first = page.frameLocator('iframe[data-chat="main"]');
    await first.locator('#input').fill('Draft for first chat');
    const longTitle = 'Please review each branch and explain what to merge — ممكن نراجع الـ tests والتغييرات مع بعض؟ '.repeat(3);
    for (const width of [650,320]) {
      await page.setViewportSize({width,height:900});
      await page.evaluate(title => (window as any).emit({type:'workspace',active:'main',split:false,chats:[{id:'main',title,busy:true,waiting:false}]}),longTitle);
      await page.waitForFunction(title => document.getElementById('chatSwitch')!.title.endsWith(title), longTitle);
      await page.locator('#chatSwitch').focus();await page.keyboard.press('ArrowDown');
      const choice = page.locator('[data-chat-option="main"]');
      assert.match(await choice.innerText(),/Please review each branch/);
      assert.equal(await choice.locator('.chatChoiceTitle').textContent(),longTitle,'picker retains complete multilingual titles');
      assert.equal(await choice.getAttribute('aria-selected'),'true');
      const box = await page.locator('#chatChoices').boundingBox();
      assert.ok(box && box.x >= 0 && box.x+box.width<=width,'picker fits the narrow viewport');
      assert.ok(await choice.evaluate(node=>node.scrollWidth<=node.clientWidth),'long titles wrap inside the option');
      assert.notEqual(await choice.evaluate(node=>getComputedStyle(node).color),await page.locator('#chatChoices').evaluate(node=>getComputedStyle(node).backgroundColor),'picker text remains distinct from its surface');
      await page.evaluate(title => (window as any).emit({type:'workspace',active:'main',split:false,chats:[{id:'main',title,busy:false,waiting:true}]}),longTitle+'Updated');
      await choice.locator('.chatChoiceStatus').filter({hasText:'Waiting for you'}).waitFor();
      assert.equal(await page.evaluate('document.activeElement.dataset.chatOption'),'main','streamed status updates preserve keyboard focus');
      await page.screenshot({path:`.tmp/ui/${app}-${theme}-chat-picker-${width}.png`,animations:'disabled'});
      await page.keyboard.press('Escape');assert.equal(await page.locator('#chatChoices').isVisible(),false);
      assert.equal(await page.evaluate('document.activeElement.id'),'chatSwitch');
    }
    await page.setViewportSize({width:1100,height:900});await page.evaluate(()=>(window as any).layout());

    await page.evaluate(() => { const host = window as any; host.emit({ type: 'workspace', active: 'main', split: false, chats: [{ id: 'main', title: 'First chat', busy: true, waiting: true }] }); });
    await page.locator('#workspaceAttention').waitFor();
    assert.equal(await page.locator('#attentionSummary').innerText(), '1 chat needs your answer');
    assert.equal(await page.locator('#attentionDetail').innerText(), 'Its agent is paused until you reply.');
    await page.screenshot({ path: `.tmp/ui/${app}-${theme}-audit-attention.png`, animations: 'disabled' });
    await page.locator('#nextWaiting').click();
    assert.deepEqual(await page.evaluate('window.posted.at(-1)'), { type: 'activateChat', id: 'main' });
    await page.evaluate(() => (window as any).layout());
    await page.locator('#workspaceAttention').waitFor({ state: 'hidden' });

    await page.evaluate(() => {
      const host = window as any;
      host.state('main').chat.usage = { inputTokens: 1000, cache: { inputTokens: 1000, readTokens: 700, writeTokens: 150 } };
      host.emit({ type: 'pane', id: 'main', message: { type: 'view', state: host.state('main') } });
    });
    await first.locator('.cacheStat').waitFor();
    assert.equal((await first.locator('.cacheStat').innerText()).replace(/\s+/g, ' '), 'Cache: 70% reused');
    await first.locator('#input').evaluate(node => {
      const data = new DataTransfer();
      const pixel = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXWQAAAAASUVORK5CYII='), char => char.charCodeAt(0));
      for (let i = 0; i < 2; i++) data.items.add(new File([pixel], 'image.png', { type: 'image/png' }));
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await first.locator('#attachments img').nth(1).waitFor();
    await page.waitForFunction(() => [...document.querySelector('iframe')!.contentDocument!.querySelectorAll('img')].every(image => image.naturalWidth > 0));
    assert.equal(await first.locator('body').evaluate(node => getComputedStyle(node).color), theme === 'dark' ? 'rgb(204, 204, 204)' : 'rgb(51, 51, 51)');
    if (app === 'vscode') {
      const contextPosts = () => page.evaluate(() => (window as any).posted.filter((message: any) => message.type === 'pane' && message.message.type === 'attachContext').map((message: any) => message.message));
      // The root cause of broken drops: VS Code's webview shell turns the whole webview's pointer events off on the first
      // file dragenter on the workspace page that nothing accepted. The page must accept it first.
      const accepted = await page.evaluate(() => {
        const data = new DataTransfer(); data.items.add(new File(['notes'], 'notes.md', { type: 'text/markdown' }));
        const event = new DragEvent('dragenter', { dataTransfer: data, bubbles: true, cancelable: true });
        document.querySelector('.chatWorkspaceBar')!.dispatchEvent(event);
        return event.defaultPrevented && document.body.classList.contains('dropTarget');
      });
      assert.ok(accepted, 'the workspace page accepts a file dragenter before VS Code takes the drag');
      // A drag from the Explorer (Shift held) carries URIs only; dropped on the workspace bar, it goes to the chat in front.
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData('ResourceURLs', JSON.stringify(['file:///repo/src/checkout.ts', 'file:///repo/src']));
        data.setData('text/uri-list', 'file:///repo/src/checkout.ts');
        document.querySelector('.chatWorkspaceBar')!.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      });
      await page.waitForFunction(() => (window as any).posted.some((message: any) => message.type === 'pane' && message.message.type === 'attachContext'));
      assert.deepEqual((await contextPosts()).at(-1), { type: 'attachContext', refs: [{ kind: 'uri', uri: 'file:///repo/src/checkout.ts' }, { kind: 'uri', uri: 'file:///repo/src' }] });
      assert.equal(await page.evaluate(() => document.body.classList.contains('dropTarget')), false);
      // Inside a chat: an editor tab drag shows the overlay (without dimming the chat) and attaches by URI.
      const overlay = await first.locator('body').evaluate(() => {
        const data = new DataTransfer(); data.setData('CodeEditors', JSON.stringify([{ resource: { $mid: 1, scheme: 'untitled', path: 'Untitled-1' } }]));
        const event = new DragEvent('dragenter', { dataTransfer: data, bubbles: true, cancelable: true });
        document.getElementById('log')!.dispatchEvent(event);
        const app = document.querySelector<HTMLElement>('.app')!;
        const result = { prevented: event.defaultPrevented, text: app.dataset.drop, shown: app.classList.contains('dropTarget'), opacity: getComputedStyle(app).opacity };
        document.getElementById('log')!.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
        return { ...result, after: app.classList.contains('dropTarget') };
      });
      assert.deepEqual(overlay, { prevented: true, text: 'Drop to attach from VS Code', shown: true, opacity: '1', after: false }, 'tab drags are accepted, labelled, and do not dim the chat');
      await page.waitForFunction(() => (window as any).posted.filter((message: any) => message.type === 'pane' && message.message.type === 'attachContext').length === 2);
      assert.deepEqual((await contextPosts()).at(-1), { type: 'attachContext', refs: [{ kind: 'uri', uri: 'untitled:Untitled-1' }] });
      // A file from the OS carries its contents, read in the view and validated by the host like a picked file.
      await first.locator('#input').evaluate(node => {
        const data = new DataTransfer(); data.items.add(new File(['# Notes'], 'notes.md', { type: 'text/markdown' }));
        node.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      });
      await page.waitForFunction(() => (window as any).posted.some((message: any) => message.type === 'pane' && message.message.type === 'file' && message.message.name === 'notes.md'));
      assert.equal(await page.evaluate(() => atob((window as any).posted.find((message: any) => message.message?.type === 'file').message.base64)), '# Notes');
      // Dragging plain text is left to the textarea.
      assert.equal(await first.locator('#input').evaluate(node => {
        const data = new DataTransfer(); data.setData('text/plain', 'words');
        const event = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }); node.dispatchEvent(event); return event.defaultPrevented;
      }), false);

      // Suggestions name what the editor shows; nothing is attached until one is clicked.
      await page.evaluate(() => (window as any).emit({ type: 'pane', id: 'main', message: { type: 'editorContext', context: {
        active: { uri: 'file:///repo/src/checkout.ts', label: 'src/checkout.ts' }, selection: { label: 'checkout.ts:4-9' },
        tabs: [{ uri: 'file:///repo/README.md', label: 'README.md' }], problems: { file: 2, workspace: 5 }, git: true, terminal: { label: 'npm test' } } } }));
      await first.locator('#input').focus();
      await first.locator('#contextSuggestions .contextChip').nth(2).waitFor();
      assert.deepEqual(await first.locator('#contextSuggestions .contextChip').allInnerTexts(), ['checkout.ts', 'checkout.ts:4-9', '2 problems']);
      const before = (await contextPosts()).length;
      await first.locator('#contextSuggestions .contextChip').first().click();
      await page.waitForFunction(count => (window as any).posted.filter((message: any) => message.type === 'pane' && message.message.type === 'attachContext').length > count, before);
      assert.deepEqual((await contextPosts()).at(-1), { type: 'attachContext', refs: [{ kind: 'uri', uri: 'file:///repo/src/checkout.ts' }] });
      // @-mentions: open tabs and context by name at once, files and symbols from the host.
      await first.locator('#input').fill('Compare @REA');
      await first.locator('#mentionSuggestions .mentionOption').first().waitFor();
      assert.equal(await first.locator('#input').getAttribute('aria-controls'), 'mentionSuggestions');
      assert.match(await first.locator('#mentionSuggestions .mentionOption').first().innerText(), /@README\.md/);
      await page.screenshot({ path: `.tmp/ui/${app}-${theme}-mentions.png`, animations: 'disabled' });
      await first.locator('#input').press('Enter');
      assert.equal(await first.locator('#input').inputValue(), 'Compare @README.md ', 'Enter picks the mention instead of sending');
      assert.equal(await first.locator('#mentionSuggestions').isVisible(), false);
      assert.deepEqual((await contextPosts()).at(-1), { type: 'attachContext', refs: [{ kind: 'uri', uri: 'file:///repo/README.md' }] });
      await first.locator('#input').press('End'); await first.locator('#input').pressSequentially('@readT');
      await first.locator('#mentionSuggestions .mentionOption', { hasText: '@readTotal' }).waitFor();
      await first.locator('#input').press('Tab');
      assert.deepEqual((await contextPosts()).at(-1), { type: 'attachContext', refs: [{ kind: 'symbol', uri: 'file:///repo/src/checkout.ts', name: 'readTotal', line: 11 }] });
      await first.locator('#input').fill('@ter');
      await first.locator('#mentionSuggestions .mentionOption', { hasText: '@terminal' }).waitFor();
      await first.locator('#input').press('Escape');
      assert.equal(await first.locator('#mentionSuggestions').isVisible(), false, 'Escape closes the list without stopping work');
      await first.locator('#attach').click();
      assert.ok(await first.locator('#attachMenu [data-context="git"]').isVisible() && await first.locator('#attachMenu .menuHint').isVisible());
      await first.locator('#attachMenu [data-context="git"]').click();
      assert.deepEqual((await contextPosts()).at(-1), { type: 'attachContext', refs: [{ kind: 'git' }] });
      await first.locator('#input').fill('Draft for first chat');
    }
    assert.equal(await page.isVisible('#remoteIndicator'), false, 'no phone remote indicator until the desktop reports one');
    {
      assert.equal(await page.locator('#connectSession').count(), 0, 'connecting a chat lives in the Connections dialog');
      await page.click('#awayButton');
      assert.deepEqual(await page.evaluate('window.posted.at(-1)'), { type: 'away', action: 'status' });
      await page.evaluate(() => (window as any).emit({ type: 'awayStatus', away: { enabled: true } }));
      await page.waitForFunction(() => document.getElementById('awayButton')!.getAttribute('aria-pressed') === 'true');
      await page.evaluate(() => (window as any).emit({ type: 'awayStatus', away: { enabled: false } }));
      await page.click('#routinesButton');
      assert.deepEqual(await page.evaluate('window.posted.at(-1)'), { type: 'routines', action: 'status' });
      await page.click('#connections');
      assert.deepEqual(await page.evaluate('window.posted.at(-1)'), { type: 'connections' });
      assert.equal(await page.locator('#connections').getAttribute('aria-label'), 'Connections: Telegram off');
      const remote = (on: boolean, connected: boolean) => page.evaluate(([on, connected]) => window.postMessage({ type: 'remoteStatus', remote: { token: 'saved', on, connected, paired: 'Mostafa', sessionId: 'main', status: connected ? 'Connected as @fixture_bot.' : 'Cannot reach Telegram; retrying.' } }, '*'), [on, connected] as const);
      await remote(true, true);
      await page.locator('#remoteIndicator.tone-green').waitFor();
      assert.equal(await page.locator('#connections .connectionButtonLabel').innerText(), 'Connections');
      assert.equal(await page.locator('#connections').getAttribute('aria-label'), 'Connections: Telegram connected to this chat');
      assert.equal(await page.locator('#connections.connected').count(), 1, 'the pill is tinted while Telegram serves this chat');
      const pill = await page.locator('#connections').boundingBox();
      assert.ok(pill!.width < 125 && pill!.height <= 28, 'Connections stays compact while connected');
      await page.evaluate(() => (window as any).emit({ type: 'connectionsForm', remote: { token: 'saved', on: true, connected: true, paired: 'Fixture', status: 'Connected.' } }));
      await first.locator('#sheetTitle', { hasText: 'Connections' }).waitFor();
      assert.match(await first.locator('.sheet').innerText(), /WhatsApp and the Jarvis app are not available yet/);
      await first.locator('#remoteSetting button:has-text("Disconnect")').click();
      assert.equal(await page.evaluate('window.posted.at(-1).message.type'), 'remoteDisconnect');
      await first.locator('.sheetHead button').click();
      // Toolbar dialogs live in the chat frame, which docked panes hide in a narrow sidebar.
      for (const width of [760, 1100]) for (const mode of ['autopilot', 'catchup']) {
        await page.setViewportSize({ width, height: 900 });
        await page.locator(`#${mode}Button`).click();
        assert.equal(await page.locator('iframe[data-chat="main"]').isVisible(), width >= 900);
        await page.locator('#connections').click();
        assert.deepEqual(await page.evaluate('window.posted.at(-1)'), { type: 'connections' });
        await page.evaluate(() => (window as any).emit({ type: 'connectionsForm', remote: { token: 'none', on: false, connected: false, status: '' } }));
        await first.locator('#sheetTitle', { hasText: 'Connections' }).waitFor({ timeout: 5000 });
        assert.ok(await page.locator('iframe[data-chat="main"]').isVisible(), 'Connections reveals its chat frame');
        assert.equal(await page.locator(`#${mode}Pane`).isVisible(), width >= 900, 'wide views keep the docked pane');
        assert.equal(await first.locator('#remoteToken').getAttribute('type'), 'password');
        await page.screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-${mode}-connections-${width}.png`, animations: 'disabled' });
        await first.locator('.sheetHead button').click();
        if (width >= 900) await page.locator(`#${mode}Button`).click();
        assert.equal(await first.locator('#input').inputValue(), 'Draft for first chat', 'opening Connections preserves the chat draft');
      }
      assert.equal(await page.locator('#remoteIndicator').getAttribute('aria-label'), 'Telegram online');
      assert.match((await page.getAttribute('#remoteIndicator', 'title'))!, /Connected as @fixture_bot\. Paired with Mostafa\./);
      await page.locator('.chatWorkspaceBar').screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-telegram-connected.png` });
      await remote(true, false);
      await page.locator('#remoteIndicator.tone-red').waitFor();
      assert.equal(await page.locator('#remoteIndicator').getAttribute('aria-label'), 'Telegram offline');
      assert.equal(await page.locator('#connections').getAttribute('aria-label'), 'Connections: Telegram offline for this chat');
      await page.locator('.chatWorkspaceBar').screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-telegram-offline.png` });
      await remote(false, false);
      await page.locator('#remoteIndicator').waitFor({ state: 'hidden' });
    }
    await page.evaluate(() => { (window as any).split = true; (window as any).layout(); });
    await page.waitForFunction(() => document.getElementById('splitChats')!.getAttribute('aria-pressed') === 'false');
    assert.equal(await page.isDisabled('#splitChats'), true, 'one chat has no split framing');
    await page.evaluate(() => { (window as any).split = false; (window as any).layout(); });
    assert.equal(await page.locator('.chatPanes.split').count(), 0);
    await page.setViewportSize({ width: 650, height: 900 });
    assert.ok((await page.locator('.chatWorkspaceBar').boundingBox())!.height < 55, 'the screenshot-sized panel keeps a single toolbar row');
    const picker = (await page.locator('#chatSwitch').boundingBox())!, actions = (await page.locator('.chatWorkspaceActions').boundingBox())!;
    assert.ok(picker.x + picker.width <= actions.x && picker.width >= 120, `the chat picker keeps room and never runs under the bar buttons (${Math.round(picker.width)} pixels)`);
    if (app === 'vscode') assert.ok((await first.locator('.meta').boundingBox())!.height <= 40, 'account and short usage details share one compact row');
    await page.screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-650.png` });
    await page.setViewportSize({ width: 1100, height: 900 });
    const hostColor = await page.locator('body').evaluate(node=>getComputedStyle(node).color);
    await first.locator('#optionsButton').click();await first.locator('#optionsAppearance').click();await first.locator('[data-theme="midnight"]').click();
    assert.equal(await page.locator('body').getAttribute('data-jarvis-theme'),'midnight','appearance also reaches the workspace toolbar');
    await page.click('#addChat');
    const second = page.frameLocator('iframe[data-chat="second"]');
    await second.locator('#input').fill('Draft for second chat');
    assert.equal(await second.locator('body').getAttribute('data-jarvis-theme'),'midnight','new panes inherit the workspace palette');
    assert.equal(await first.locator('body').getAttribute('data-jarvis-theme'),'midnight');
    await page.evaluate(()=>document.documentElement.style.setProperty('--vscode-foreground','#010203'));
    assert.equal(await second.locator('body').evaluate(node=>getComputedStyle(node).color),'rgb(229, 237, 248)','named theme stays stable while host colours change');
    await second.locator('#optionsButton').click();await second.locator('#optionsAppearance').click();await second.locator('[data-theme="host"]').click();
    assert.equal(await first.locator('body').getAttribute('data-jarvis-theme'),'host','theme changes reach hidden panes');
    await first.locator('body').evaluate(node=>{ if(getComputedStyle(node).color!=='rgb(1, 2, 3)')throw new Error('Host colours were not restored'); });
    await page.evaluate(color=>document.documentElement.style.setProperty('--vscode-foreground',color),hostColor);

    assert.equal(await second.locator('.cacheStat').count(), 0, 'a new pane does not inherit another chat’s cache usage');
    assert.equal(await second.locator('#attachments img').count(), 0);
    await second.locator('#runModelButton').press('Enter');
    await second.locator('#optionModel').selectOption('sonnet'); await second.locator('#saveModelOptions').click();
    await second.locator('#runModelLabel').filter({ hasText: 'Model: Sonnet' }).waitFor();
    await page.locator('#chatSwitch').focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('Home');await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.getElementById('chatSwitch')!.dataset.chat==='main');
    await chooseChat(page, 'main');
    assert.equal(await first.locator('#input').inputValue(), 'Draft for first chat');
    assert.equal(await first.locator('#attachments img').count(), 2);
    assert.equal(await first.locator('#runModelLabel').innerText(), 'Model: CLI default');
    await first.locator('#runModelButton').click();
    await first.locator('#optionModel').selectOption('opus'); await first.locator('#saveModelOptions').click();
    await first.locator('#runModelLabel').filter({ hasText: 'Model: Opus' }).waitFor();
    assert.equal(await second.locator('#runModelLabel').innerText(), 'Model: Sonnet', 'model selection is independent in each mounted chat');
    assert.equal(await first.locator('#input').inputValue(), 'Draft for first chat');
    await page.click('#splitChats');
    await first.locator('#input').waitFor({ state: 'visible' }); await second.locator('#input').waitFor({ state: 'visible' });
    assert.equal((await first.locator('.cacheStat').innerText()).replace(/\s+/g, ' '), 'Cache: 70% reused');
    assert.equal(await second.locator('.cacheStat').count(), 0, 'split panes keep their cache usage independent');
    const boxes = await page.locator('#chatPanes iframe').evaluateAll(nodes => nodes.map(node => ({ x: node.getBoundingClientRect().x, width: node.getBoundingClientRect().width })));
    assert.ok(boxes[1]!.x > boxes[0]!.x + 300, 'wide workspace shows simultaneous side-by-side chats');
    assert.ok(boxes[1]!.x - boxes[0]!.x - boxes[0]!.width >= 8, 'split panes have a breathing gutter');
    const resizeHandle = page.getByRole('separator', { name: 'Resize chat columns 1 and 2' });
    const beforeResize = (await page.locator('iframe[data-chat="main"]').boundingBox())!.width;
    const handleBox = (await resizeHandle.boundingBox())!;
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 80); await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 100, handleBox.y + 80); await page.mouse.up();
    const afterResize = (await page.locator('iframe[data-chat="main"]').boundingBox())!.width;
    assert.ok(afterResize > beforeResize + 90, 'dragging resizes adjacent chat columns');
    assert.equal(await first.locator('#input').inputValue(), 'Draft for first chat', 'resizing preserves the live iframe and draft');
    await resizeHandle.focus(); await resizeHandle.press('ArrowLeft');
    assert.ok((await page.locator('iframe[data-chat="main"]').boundingBox())!.width < afterResize - 15);
    assert.ok(await page.evaluate(() => !!JSON.parse(localStorage.getItem('workspaceTest')!).columnWeights['2']), 'column widths are persisted');
    await resizeHandle.press('Home');
    assert.ok(Math.abs((await page.locator('iframe[data-chat="main"]').boundingBox())!.width - beforeResize) < 2, 'Home restores equal widths');
    assert.equal(await page.locator('#chatCount').innerText(), '2');
    assert.equal(await first.locator('#log').evaluate(node => getComputedStyle(node).scrollbarWidth), 'thin');
    assert.match(await first.locator('#log').evaluate(node => getComputedStyle(node).scrollbarColor), /(?:transparent|rgba\(0, 0, 0, 0\))$/, 'the scrollbar track remains transparent');
    // Exercise layout motion synchronously, before a frame can complete the animation.
    const switching = await page.evaluate(() => {
      const target = document.querySelector('iframe[data-chat="main"]');
      (window as any).stableFirstFrame = target;
      document.getAnimations().forEach(animation => animation.finish());
      const chats = (window as any).ids.map((id: string) => ({ id, title: id === 'main' ? 'First chat' : 'Second chat', busy: true, waiting: false }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'workspace', chats, active: 'second', split: false } }));
      const animations = document.getAnimations();
      animations.forEach(animation => { animation.pause(); animation.currentTime = 90; });
      return animations.length;
    });
    assert.ok(switching > 0, 'layout changes animate live panes without replacing them');
    await page.screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-transition.png` });
    await page.evaluate(() => { document.getAnimations().forEach(animation => animation.finish()); (window as any).layout(); });
    await first.locator('#input').waitFor({ state: 'visible' });
    assert.ok(await page.evaluate(() => (window as any).stableFirstFrame === document.querySelector('iframe[data-chat="main"]')), 'layout animation preserves the mounted chat');
    await page.evaluate(() => {
      for (const id of ['main', 'second']) {
        const state = (window as any).state(id); state.chat.busy = true;
        state.chat.queue = [{ id: 'same-queue-id', text: `Update for ${id}`, mode: 'ask', attachments: [] }];
        (window as any).emit({ type: 'pane', id, message: { type: 'view', state } });
      }
    });
    await first.locator('.queueNow').click();
    await page.waitForFunction(() => (window as any).posted.some((message: any) => message.type === 'pane' && message.id === 'main' && message.message.type === 'forceQueued' && message.message.id === 'same-queue-id'));
    assert.equal(await second.locator('#queueItems li').count(), 1);
    assert.match(await second.locator('#queueItems').innerText(), /Update for second/);
    await page.evaluate(() => {
      const state = (window as any).state('main'); state.chat.queue = [];
      (window as any).emit({ type: 'pane', id: 'main', message: { type: 'view', state } });
    });
    await first.locator('#queue').waitFor({ state: 'hidden' });
    assert.equal(await second.locator('#queueItems li').count(), 1, 'acknowledging one forced message leaves the other queue intact');
    const text = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}: independent streaming content.`).join('\n\n');
    for (const id of ['main', 'second']) await page.evaluate(({ id, text }) => (window as any).emit({ type: 'pane', id, message: { type: 'entries', entries: [
      { kind: 'user', id: 'same-user-id', text: `Request for ${id}`, attachments: [] }, { kind: 'assistant', id: 'same-entry-id', text },
    ] } }), { id, text });
    await first.locator('#pinnedMessage').waitFor({ state: 'visible' });
    await second.locator('#pinnedMessage').waitFor({ state: 'visible' });
    assert.equal(await first.locator('#pinnedPreview').innerText(), 'Request for main');
    assert.equal(await second.locator('#pinnedPreview').innerText(), 'Request for second');
    await first.locator('#pinnedMessage').click();
    await first.locator('#pinnedMessage').waitFor({ state: 'hidden' });
    assert.ok(await second.locator('#log').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight <= 2), 'pin navigation is scoped to one chat');
    await first.locator('#latest').click();
    await first.locator('#log').evaluate(node => { node.scrollTop -= 60; });
    await first.locator('#latest').waitFor({ state: 'visible' });
    const position = await first.locator('#log').evaluate(node => node.scrollTop);
    for (let i = 0; i < 5; i++) for (const id of ['main', 'second']) await page.evaluate(id => (window as any).emit({ type: 'pane', id, message: { type: 'append', id: 'same-entry-id', delta: `\n\nOnly ${id}.` } }), id);
    await second.locator('.assistant').filter({ hasText: 'Only second.' }).waitFor();
    assert.equal(await first.locator('#log').evaluate(node => node.scrollTop), position, 'first scroll pause is independent');
    assert.ok(await second.locator('#log').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight <= 2), 'second chat still follows streaming');
    assert.doesNotMatch(await second.locator('#entries').innerText(), /Only main/);
    await second.locator('#input').click();
    await page.waitForFunction(() => document.getElementById('chatSwitch')!.dataset.chat === 'second');
    await second.locator('#input').press('Enter');
    await page.waitForFunction(() => (window as any).posted.some((message: any) => message.type === 'pane' && message.id === 'second' && message.message.type === 'send'));
    assert.equal(await first.locator('#input').inputValue(), 'Draft for first chat');
    assert.equal(await first.locator('#attachments img').count(), 2);
    assert.equal(await first.locator('#runModelLabel').innerText(), 'Model: Opus');
    assert.equal(await second.locator('#runModelLabel').innerText(), 'Model: Sonnet');
    await page.screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-split.png` });
    await page.click('#splitChats'); await page.setViewportSize({ width: 280, height: 760 });
    await chooseChat(page, 'main');
    assert.equal(await first.locator('#input').inputValue(), 'Draft for first chat');
    assert.equal(await second.locator('#input').isVisible(), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const narrowPosition = await first.locator('#log').evaluate(node => node.scrollTop);
    await first.locator('#runModelButton').click();
    assert.equal(await first.locator('#optionModel').inputValue(), 'opus');
    assert.ok(await first.locator('.sheet').evaluate(node => node.getBoundingClientRect().right <= innerWidth), 'the model picker fits a narrow chat pane');
    await page.screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-narrow-models.png`, animations: 'disabled' });
    await first.locator('#optionModel').press('Escape');
    await first.locator('#modal').waitFor({ state: 'hidden' });
    assert.equal(await first.locator('#log').evaluate(node => node.scrollTop), narrowPosition, 'opening the model picker preserves the paused transcript');
    await chooseChat(page, 'second'); await chooseChat(page, 'main');
    assert.equal(await first.locator('#log').evaluate(node => node.scrollTop), narrowPosition, 'switching keeps the reading position');
    await chooseChat(page, 'second');
    await page.evaluate(() => (window as any).emit({ type: 'pane', id: 'main', message: { type: 'append', id: 'same-entry-id', delta: '\n\nGenerated while hidden.' } }));
    await chooseChat(page, 'main');
    await first.locator('.assistant').filter({ hasText: 'Generated while hidden.' }).waitFor();
    assert.equal(await first.locator('#log').evaluate(node => node.scrollTop), narrowPosition, 'a hidden streaming chat keeps its paused scroll position');
    await page.screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-narrow-switch.png`, animations: 'disabled' });
    await page.click('#splitChats');
    await second.locator('#input').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const stacked = await page.locator('#chatPanes iframe').evaluateAll(nodes => nodes.map(node => ({ x: node.getBoundingClientRect().x, y: node.getBoundingClientRect().y, height: node.getBoundingClientRect().height })));
    assert.ok(stacked[1]!.y >= stacked[0]!.y + stacked[0]!.height + 8, 'narrow split panes stack with a clear gutter');
    assert.equal(stacked[0]!.x, stacked[1]!.x);
    assert.ok(await first.locator('body').evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'narrow pane controls wrap without horizontal overflow');
    await page.screenshot({ path: `.tmp/ui/workspace-${app}-${theme}-narrow-split.png`, animations: 'disabled' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await page.click('#splitChats');
    await page.waitForFunction(() => document.getElementById('splitChats')!.getAttribute('aria-pressed') === 'false');
    await chooseChat(page, 'second');
    await page.waitForFunction(() => document.querySelector('iframe[data-chat="second"]')?.classList.contains('active'));
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0, 'reduced motion keeps switching immediate');
    await page.focus('#splitChats'); await page.press('#splitChats', 'Space');
    await page.waitForFunction(() => document.getElementById('splitChats')!.getAttribute('aria-pressed') === 'true');
    await first.locator('#input').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#splitChats').getAttribute('aria-pressed'), 'true', 'Split stays keyboard accessible');
    await page.focus('#closeChat'); await page.press('#closeChat', 'Enter');
    await page.locator('iframe[data-chat="second"]').waitFor({ state: 'detached' });
    assert.equal(await first.locator('#input').inputValue(), 'Draft for first chat', 'closing a pane preserves the remaining chat');
    assert.equal(await page.locator('#chatCount').innerText(), '1');
    assert.ok(await page.locator('#closeChat').isDisabled());
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => (window as any).emit({ type: 'pane', id: 'main', message: { type: 'entry', entry: { kind: 'assistant', id: 'link', text: '[Docs](https://example.com/jarvis-docs)' } } }));
    await first.locator('a').click();
    await page.waitForFunction(() => (window as any).posted.some((message: any) => message.type === 'pane' && message.id === 'main' && message.message.type === 'openExternal'));
    assert.equal(await first.locator('body').evaluate(() => location.href), 'about:srcdoc', 'links open through the host rather than navigating a chat');
    await first.locator('#optionsButton').click();
    if(await first.locator('#optionsAppearance').getAttribute('aria-expanded')!=='true')await first.locator('#optionsAppearance').click();
    await first.locator('[data-theme="forest"]').click();
    await page.reload();
    await first.locator('#input').waitFor();
    assert.equal(await page.locator('body').getAttribute('data-jarvis-theme'),'forest','workspace appearance survives reload');
    assert.equal(await first.locator('body').getAttribute('data-jarvis-theme'),'forest');
    assert.equal(await first.locator('#input').inputValue(), 'Draft for first chat', 'scoped drafts survive reload');
    // ---- Dashboard: a docked mode like Catch-up and Autopilot, fed by the host's snapshot.
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.evaluate(() => { (window as any).ids = ['main', 'second']; (window as any).active = 'main'; (window as any).layout(); });
    await page.click('#dashboardButton');
    await page.locator('#dashboardPane .dashTile').first().waitFor();
    assert.equal(await page.locator('#dashboardButton').getAttribute('aria-pressed'), 'true');
    assert.ok(await page.evaluate(() => (window as any).posted.some((message: any) => message.type === 'dashboard' && message.action === 'open')), 'opening asks the host for a snapshot');
    await page.locator('#dashboardPane .dashLogin .dashWindow').first().waitFor();
    await page.waitForFunction(() => !document.querySelector('.dashRefresh')!.classList.contains('spinning'));
    assert.equal(await page.locator('#dashboardPane .dashTile').count(), 4, 'open chats, logins with room, this week and tool steps');
    assert.match(await page.locator('[data-tile="capacity"]').innerText(), /2\s*\/ 4[\s\S]*Claude \(Main login\) frees up in 4[12] min/, 'capacity counts usable logins and says when a full one frees up');
    assert.equal(await page.locator('#dashboardPane .dashDay').count(), 14, 'two weeks of activity');
    assert.equal(await page.locator('#dashboardPane .dashAgent.current').getAttribute('data-provider'), 'claude', 'the chat in front is marked in plan usage');
    assert.equal(await page.locator('#dashboardPane .dashRow.here').count(), 1, 'the chat in front is marked in open chats');
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity));
    await page.screenshot({ path: `.tmp/ui/dashboard-${app}-${theme}-1100.png` });
    await page.locator('#dashboardPane').screenshot({ path: `.tmp/ui/dashboard-${app}-${theme}-pane.png` });
    await page.locator('[data-tile="open"]').click();
    assert.deepEqual(await page.evaluate('window.posted.at(-1)'), { type: 'activateChat', id: 'second' }, 'the open-chats tile goes to the chat waiting for you');
    await page.evaluate(() => { (window as any).active = 'main'; (window as any).layout(); });
    await page.locator('#dashboardPane .dashRecent .dashRow').first().click();
    assert.deepEqual(await page.evaluate('window.posted.at(-1)'), { type: 'pane', id: 'main', message: { type: 'openHistory', id: 'saved0' } }, 'a recent chat opens in the current chat');
    await page.locator('#dashboardPane .dashAgent[data-provider="codex"] .dashUse').click();
    assert.deepEqual(await page.evaluate('window.posted.at(-1)'), { type: 'pane', id: 'main', message: { type: 'switchTarget', agent: 'codex', account: 'main' } }, 'Use here moves the current chat');
    await page.click('#catchupButton');
    assert.ok(await page.locator('#dashboardPane').isHidden(), 'one docked mode at a time');
    await page.click('#dashboardButton'); await page.locator('#dashboardPane .dashTile').first().waitFor();
    await page.setViewportSize({ width: 650, height: 900 });
    assert.ok((await page.locator('.chatWorkspaceBar').boundingBox())!.height < 55, 'the Dashboard button keeps a single toolbar row');
    assert.ok(await page.evaluate(() => document.getElementById('dashboardPane')!.scrollWidth <= innerWidth), 'narrow dashboard fits without sideways scrolling');
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity));
    await page.screenshot({ path: `.tmp/ui/dashboard-${app}-${theme}-650.png` });
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.locator('#dashboardPane').press('Escape');
    assert.ok(await page.locator('#dashboardPane').isHidden(), 'Escape hides the dashboard');
    assert.equal(await page.locator('#dashboardButton').getAttribute('aria-pressed'), 'false');
    await page.evaluate(() => { (window as any).ids = ['main']; (window as any).active = 'main'; (window as any).layout(); });
    if (app === 'desktop') {
      await first.locator('#optionsButton').click();
      await first.locator('[data-theme="host"]').click();
      await page.setViewportSize({ width: 1440, height: 1000 });
      const rail = await page.locator('.chatWorkspaceBar').boundingBox();
      const pane = await page.locator('#chatPanes').boundingBox();
      assert.ok(rail && pane && rail.width <= 200 && pane.x >= rail.x + rail.width, 'wide desktop docks navigation beside the chat');
      assert.ok(await page.locator('.workspaceBrand').isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await first.locator('#emptyTitle').waitFor();
      await page.screenshot({ path: `.tmp/ui/release-workspace-${theme}-1440.png`, animations: 'disabled' });
      await page.click('#dashboardButton'); await page.locator('#dashboardPane .dashLogin .dashWindow').first().waitFor();
      await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity));
      await page.screenshot({ path: `.tmp/ui/dashboard-desktop-${theme}-1440.png` });
      await page.click('#dashboardButton');
      await page.setViewportSize({ width: 650, height: 900 });
      assert.equal(await page.locator('.workspaceBrand').isVisible(), false, 'navigation returns to the compact toolbar');
      assert.ok((await page.locator('.chatWorkspaceBar').boundingBox())!.height < 55);
    }
    assert.deepEqual(errors, [], `${app}, ${theme}: no workspace or iframe errors`);
    console.log(`PASS workspace ${app}, ${theme}: split, switching, images, streams, scroll, drafts and narrow panel`);
    await page.close();
  }
} finally { await browser.close(); }
