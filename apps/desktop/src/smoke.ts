import { app, Menu, type BrowserWindow, type Menu as MenuType } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatWorkspace } from '../../vscode/src/workspace.js';
import type { RemoteControl } from './remote/controller.js';
import type { JsonFile } from './store.js';
import type { DesktopState } from './platform.js';
import { DEFAULT_LIMITS, presetRules } from './remote/autopilot-policy.js';

const wait = async (condition: () => boolean | Promise<boolean>, ms: number, label: string) => {
  const end = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error(`Timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};

/**
 * Runs inside the real desktop app (scripts/desktop-test.mjs): checks that the window renders and its desktop
 * controls work, then sends one real request to each agent through the same path the view uses.
 * JARVIS_SMOKE=ui skips the agent requests.
 */
export async function runSmokeTest(win: BrowserWindow, current: () => ChatWorkspace | undefined,
  background: { trayMenu(): MenuType | undefined; keepingAwake(): boolean },
  host?: { remote: RemoteControl; state: JsonFile<DesktopState>; folder: string | undefined }): Promise<void> {
  const out = process.env.JARVIS_SMOKE_OUT ?? join(app.getPath('userData'), 'smoke');
  mkdirSync(out, { recursive: true });
  const page = <T>(script: string) => win.webContents.executeJavaScript(`((document) => (${script}))(window.document.querySelector('iframe.active')?.contentDocument ?? window.document)`) as Promise<T>;
  const shot = async (name: string) => {
    // Let animations settle and the latest frame paint, then capture. A covered window may not paint at all,
    // so a missing screenshot is noted instead of failing (or stalling) the test.
    const capture = async () => {
      await page('new Promise(done => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))');
      return win.webContents.capturePage();
    };
    const image = await Promise.race([capture(), new Promise<undefined>(done => setTimeout(done, 5000))]);
    if (image) writeFileSync(join(out, `${name}.png`), image.toPNG()); else log(`NOTE screenshot ${name} skipped (window not painting)`);
  };
  const log = (text: string) => console.log(`JARVIS-SMOKE ${text}`);
  try {
    await wait(() => !win.webContents.isLoading(), 15_000, 'view loads');
    await wait(() => page<boolean>(`!!document.querySelector('#folderName') && document.querySelector('#folderName').textContent !== 'Open folder'`), 15_000, 'view shows the folder');
    const agentIds = await page<string[]>(`[...document.querySelectorAll('.agents [data-agent]')].map(button => button.dataset.agent)`);
    if (agentIds.join(',') !== 'claude,codex,antigravity' || !await page<boolean>(`document.querySelector('.agents [data-agent="antigravity"]').textContent.includes('Antigravity')`)) throw new Error('The desktop does not render the registered Antigravity adapter');
    log('PASS agent selector registers Claude, Codex and Antigravity');
    log(`PASS view rendered with folder "${await page<string>(`document.querySelector('#folderName').textContent`)}"`);
    const panel = current();
    if (!panel) throw new Error('No panel');
    await shot('1-empty');

    if (process.platform === 'linux') {
      // The title bar is drawn by the page: the window has no system frame, and the page's controls drive it.
      const top = <T>(script: string) => win.webContents.executeJavaScript(script) as Promise<T>;
      const frame = win.getBounds(), content = win.getContentBounds();
      if (frame.width !== content.width || frame.height !== content.height) throw new Error('The window still has a system frame');
      await wait(() => top<boolean>(`!!document.querySelector('#titleBar .windowControls') && document.getElementById('titleText').textContent.length > 0`), 5_000, 'the title bar shows its controls and the folder');
      const regions = await top<string[]>(`['#titleBar', '#windowMaximize'].map(selector => getComputedStyle(document.querySelector(selector)).getPropertyValue('-webkit-app-region'))`);
      if (regions.join() !== 'drag,no-drag') throw new Error(`Title bar drag regions are wrong: ${regions.join()}`);
      const maximized = win.isMaximized();
      const label = () => top<string>(`document.getElementById('windowMaximize').getAttribute('aria-label')`);
      await top(`document.getElementById('windowMaximize').click()`);
      await wait(() => win.isMaximized() !== maximized, 5_000, 'the maximize control changes the window');
      await wait(async () => await label() === (maximized ? 'Maximize' : 'Restore'), 5_000, 'the control follows the window state');
      await shot('0-titlebar-toggled');
      await top(`document.getElementById('windowMaximize').click()`);
      await wait(() => win.isMaximized() === maximized, 5_000, 'the control restores the window');
      await wait(async () => await label() === (maximized ? 'Restore' : 'Maximize'), 5_000, 'the control follows the restored state');
      log(`PASS custom title bar: no system frame, drag regions, folder "${await top<string>(`document.getElementById('titleText').textContent`)}", maximize/restore round-trip`);
    }

    await win.webContents.executeJavaScript("document.getElementById('awayButton').click()");
    await wait(() => page<boolean>("!!document.querySelector('.awayBody')"), 15_000, 'Away readiness opens from the native workspace toolbar');
    if (!await page<boolean>("document.querySelector('.awayPrimary').disabled")) throw new Error('Away must block an unpaired smoke host');
    log('PASS native Away readiness dashboard blocks an unpaired host');
    await page("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");

    // Autopilot: the workspace pane asks the real host (main process, remote controller) and renders its answer.
    const top = <T>(script: string) => win.webContents.executeJavaScript(script) as Promise<T>;
    await top("document.getElementById('autopilotButton').click()");
    await wait(() => top<boolean>("!document.getElementById('autopilotPane').hidden && !!document.querySelector('#autopilotPane .apHeroText')?.textContent"), 15_000, 'the Autopilot pane opens with the host snapshot');
    const hero = await top<string>("document.querySelector('#autopilotPane .apHeroText').textContent");
    if (!/Pair Telegram in Connections first/.test(hero) || !await top<boolean>("document.querySelector('#autopilotPane .apHero button').disabled")) throw new Error(`Autopilot must explain pairing on an unpaired smoke host: ${hero}`);
    await shot('1b-autopilot');
    await top("document.getElementById('autopilotClose').click()");
    log('PASS Autopilot pane round-trips through the desktop host and explains pairing first');

    // Dashboard: the real workspace host counts saved chats and reads usage for the pane.
    await top("document.getElementById('dashboardButton').click()");
    await wait(() => top<boolean>("!document.getElementById('dashboardPane').hidden && document.querySelectorAll('#dashboardPane .dashTile').length >= 4 && document.querySelectorAll('#dashboardPane .dashAgent').length === 3"), 15_000, 'the Dashboard opens with the host snapshot');
    const openTile = await top<string>("document.querySelector('#dashboardPane [data-tile=\"open\"]').textContent");
    if (!/Open chats\s*1/.test(openTile)) throw new Error(`The dashboard must count the one open chat: ${openTile}`);
    await shot('1c-dashboard');
    await top("document.getElementById('dashboardClose').click()");
    log('PASS Dashboard round-trips through the desktop host: open chats, plan usage for every agent and activity');

    await panel.handle({ type: 'settings' });
    await wait(() => page<boolean>(`!document.querySelector('#modal').hidden && document.querySelectorAll('.setting').length > 10`), 5_000, 'settings sheet opens');
    log(`PASS settings sheet shows ${await page<number>(`document.querySelectorAll('.setting').length`)} settings`);
    if (!await page<boolean>(`document.querySelector('#remoteToken')?.type === 'password' && [...document.querySelectorAll('.setting strong')].some(node => node.textContent === 'Notify when done')`)) throw new Error('Remote setup or notification setting missing');
    log('PASS Telegram token field is masked; completion notifications setting is present');
    await shot('2-settings');
    await page(`document.querySelector('[aria-label="Enhancer model"]').click()`);
    await wait(() => page<boolean>(`!!document.querySelector('select#optionModel')`), 5_000, 'desktop settings opens the enhancement dropdown');
    log('PASS enhancement model uses the shared dropdown');
    await page(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    await wait(() => page<boolean>(`document.querySelector('#modal').hidden`), 5_000, 'Esc closes the sheet');

    await page(`(() => {
      const data = new DataTransfer(); data.items.add(new File(['Synthetic smoke fixture'], 'smoke-fixture.txt', { type: 'text/plain' }));
      document.querySelector('#log').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    })()`);
    await wait(() => page<boolean>(`document.querySelector('#attachments').textContent.includes('smoke-fixture.txt')`), 5_000, 'dropped file reaches the host and returns as an attachment');
    // Each chip opens what will be sent; its Remove button removes it.
    await page(`document.querySelector('#attachments button[aria-label^="Remove"]').click()`);
    await wait(() => page<boolean>(`!document.querySelector('#attachments').textContent.trim()`), 5_000, 'dropped attachment can be removed');
    log('PASS dropping a text file round-trips through the host');

    await panel.handle({ type: 'refreshCatalog' });
    await page(`document.querySelector('#skillsButton').click()`);
    await wait(() => page<boolean>(`document.querySelector('#sheetTitle')?.textContent.includes('skills') && !document.querySelector('#modal .pickEmpty')?.textContent.includes('Loading')`), 5_000, 'native skill catalog renders');
    log(`PASS native skill catalog: ${await page<number>(`document.querySelectorAll('#modal .skillOption').length`)} entries`);
    await page(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);

    // Background mode. Closing hides the window only with a tray icon to come back from.
    const tray = background.trayMenu();
    const hideToTray = async (label: string) => {
      win.close();
      await wait(() => !win.isVisible(), 5_000, `${label}: closing hides the window`);
      if (win.isDestroyed() || current() !== panel) throw new Error(`${label}: closing destroyed the window or the chats`);
    };
    const showAgain = async () => { win.showInactive(); await wait(() => win.isVisible(), 5_000, 'the hidden window shows again'); };
    if (!tray) log('NOTE no tray icon on this desktop, so closing quits and background mode is not tested');
    else {
      log(`PASS tray menu: ${tray.items.filter(item => item.type !== 'separator').map(item => item.label).join(' | ')}`);
      if (tray.getMenuItemById('keepRunning')?.checked !== false) throw new Error('"Keep running when closed" should start off');
      // The same message the settings sheet's toggle sends.
      await panel.receive({ type: 'pane', id: 'main', message: { type: 'setting', key: 'runInBackground', value: true } });
      await wait(() => background.trayMenu()?.getMenuItemById('keepRunning')?.checked === true, 5_000, 'the tray menu follows the setting');
      await hideToTray('idle');
      await showAgain();
      log('PASS with "Keep running when closed", closing hides to the tray and the chats survive');
      await panel.receive({ type: 'pane', id: 'main', message: { type: 'setting', key: 'runInBackground', value: false } });
      await panel.receive({ type: 'pane', id: 'main', message: { type: 'setting', key: 'remoteEnabled', value: true } });
      await wait(() => background.trayMenu()?.getMenuItemById('remote')?.checked === true, 5_000, 'the tray follows Remote on');
      await hideToTray('remote only');
      await showAgain();
      await panel.receive({ type: 'pane', id: 'main', message: { type: 'setting', key: 'remoteEnabled', value: false } });
      await panel.receive({ type: 'pane', id: 'main', message: { type: 'setting', key: 'runInBackground', value: true } });
      log('PASS Remote on keeps the window in the tray independently of the background setting');
    }

    if (process.env.JARVIS_SMOKE === 'ui') {
      const newChat = Menu.getApplicationMenu()!.getMenuItemById('jarvis.newChat')!;
      newChat.click(newChat, win, {});
      await wait(() => panel.openChats.length === 2 && panel.openChats.every(chat => chat.ready), 10_000, 'two chat views connect');
      const settings = Menu.getApplicationMenu()!.getMenuItemById('jarvis.settings')!;
      settings.click(settings, win, {});
      await wait(() => page<boolean>(`!document.querySelector('#modal').hidden && document.querySelectorAll('.setting').length > 10`), 5_000, 'second chat settings route to its frame');
      await page(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
      await win.webContents.executeJavaScript(`document.querySelector('#splitChats').click()`);
      await wait(() => win.webContents.executeJavaScript(`document.querySelectorAll('#chatPanes iframe:not([hidden])').length === 2`), 5_000, 'split shows both native chat views');
      await shot('5-split-chats');
      log('PASS two independent chat views, second-pane settings and split layout');
      if (!host?.folder) throw new Error('No isolated Autopilot smoke host');
      // Only the UI smoke's throwaway profile: no real pairing, agent request or Autopilot scheduling.
      host.state.data.global.remotePairing = { userId: 'smoke', chatId: 'smoke', pairedAt: Date.now() };
      await host.remote.allowCurrentFolder();
      const repository = host.remote.repositories.list().find(repo => repo.path === host.folder)!.name;
      const run = await host.remote.autopilots.define({ name: 'smoke-forms', repository, endpoint: 'Forms ready for a local preview (smoke fixture)',
        acceptance: [], roadmap: '- [ ] Form validation\n- [ ] Local preview', playbook: 'Use the existing form components.',
        agent: 'claude', fallbacks: [], mode: 'ask', rules: presetRules('balanced'), answerWithinHours: 0, whileWaiting: 'hold',
        digestHours: 0, destinations: ['telegram'], commit: false, limits: { ...DEFAULT_LIMITS } }, host.folder);
      run.state = 'running';
      await host.remote.autopilots.pause(run.name);
      const initialChats = panel.openChats.length;
      const top = <T>(script: string) => win.webContents.executeJavaScript(script) as Promise<T>;
      await top("document.getElementById('autopilotButton').click()");
      await wait(() => top<boolean>("[...document.querySelectorAll('[data-name=\"smoke-forms\"] button')].some(button => button.textContent === 'Chat about this' && !button.disabled)"), 10_000, 'the installed app shows the linked chat action');
      await shot('6-autopilot-chat-action');
      await top("[...document.querySelectorAll('[data-name=\"smoke-forms\"] button')].find(button => button.textContent === 'Chat about this').click()");
      await wait(() => panel.openChats.length === initialChats + 1 && panel.openChats.every(chat => chat.ready), 10_000, 'the linked chat opens through the installed host');
      if (panel.busy || panel.queued || host.remote.autopilots.find(run.id).state !== 'paused') throw new Error('Opening the linked chat sent work or changed Autopilot');
      const context = await host.remote.autopilots.chatContext(host.folder, run.id);
      if (!context?.label.includes('smoke-forms (paused)') || !context.text.includes('For a requested local preview')) throw new Error('The installed chat lacks fresh Autopilot context or preview guidance');
      await shot('7-autopilot-linked-chat');
      log('PASS Autopilot card opens a separate chat without sending; fresh context includes local-preview guidance');
      log('DONE'); app.exit(0); return;
    }
    for (const agent of ['claude', 'codex'] as const) {
      await panel.handle({ type: 'agent', agent });
      await panel.handle({ type: 'executionOptions', agent, model: agent === 'claude' ? 'sonnet' : '', provider: '', effort: 'low' });
      await panel.handle({ type: 'mode', mode: 'ask' });
      await panel.handle({ type: 'newConversation' });
      const sending = panel.handle({ type: 'send', text: 'Reply with exactly the word PONG and nothing else. Do not use any tools.' });
      await wait(() => panel.busy, 10_000, `${agent} turn starts`);
      // The first turn runs with the window hidden in the tray: work must continue and keep the computer awake.
      const hidden = !!tray && agent === 'claude';
      if (hidden) {
        await hideToTray(`${agent} turn`);
        await wait(() => background.keepingAwake(), 5_000, 'a busy chat blocks idle sleep');
      }
      await Promise.race([sending, new Promise((_, reject) => setTimeout(() => reject(new Error(`${agent} turn did not finish in 2 minutes. Transcript: ${JSON.stringify(panel.transcript).slice(-1500)}`)), 120_000))]);
      if (hidden) {
        if (win.isVisible()) throw new Error('The window came back by itself during the turn');
        await wait(() => !background.keepingAwake(), 5_000, 'idle sleep is allowed again after the turn');
        await showAgain();
        log(`PASS ${agent} finished while the window was hidden in the tray; sleep was blocked only during the turn`);
      }
      const reply = panel.transcript.filter(entry => entry.kind === 'assistant').map(entry => entry.text).join(' ');
      const problems = panel.transcript.filter(entry => entry.kind === 'notice').map(entry => entry.text).join(' | ');
      if (!/PONG/.test(reply)) throw new Error(`${agent} did not answer. ${problems}`);
      await wait(() => page<boolean>(`[...document.querySelectorAll('.msg.assistant')].some(node => node.textContent.includes('PONG'))`), 5_000, `${agent} reply shows in the window`);
      log(`PASS ${agent}: "${reply.trim()}"`);
      await shot(`3-${agent}`);
    }
    await panel.handle({ type: 'history' });
    await wait(() => page<boolean>(`document.querySelectorAll('.historyRow').length >= 2`), 5_000, 'both agents have saved history');
    await page(`document.querySelector('.historyOpen').click()`);
    await wait(() => page<boolean>(`document.querySelector('#modal').hidden && document.querySelectorAll('.msg.assistant').length > 0`), 5_000, 'saved history reopens');
    log('PASS saved chat history browses and reopens');

    // The conversation menu opens under the title, inside the chat, and lists this folder's sessions.
    await panel.handle({ type: 'newConversation' });
    await panel.handle({ type: 'pickConversation' });
    await wait(() => page<boolean>(`!document.querySelector('#conversationMenu').hidden && document.querySelectorAll('#conversationItems .conversationItem').length > 0`), 20_000, 'conversation menu lists conversations');
    log(`PASS conversation menu lists ${await page<number>(`document.querySelectorAll('#conversationItems .conversationItem').length`)} conversation(s)`);
    await shot('4-picker');
    await page(`document.querySelector('#conversationItems .conversationItem').click()`);
    await wait(() => page<boolean>(`document.querySelector('#conversationMenu').hidden && document.querySelectorAll('.msg.history').length > 0`), 20_000, 'choosing a conversation loads its history');
    log('PASS choosing a conversation loads its history');
    log('DONE');
    app.exit(0);
  } catch (error) {
    console.log(`JARVIS-SMOKE FAIL ${error instanceof Error ? error.message : String(error)}`);
    await shot('failure').catch(() => {});
    app.exit(1);
  }
}
