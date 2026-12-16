// Loads the built Chrome extension (apps/chrome/dist/extension) in Chromium with a throwaway profile, registers the
// native host in that profile only, and checks the real path: extension id, service worker, panel page under the
// extension's CSP, host connection, chat pane, folder browsing, settings and clean host shutdown.
// Screenshots go to .tmp/chrome/. JARVIS_CHROME_LIVE=1 also runs one real Claude turn (uses a little of your plan).
//
// Google Chrome 137+ ignores --load-extension, so this uses Playwright's Chromium unless JARVIS_EXTENSION_CHROME_PATH
// names another Chromium build.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const EXTENSION_ID = 'dipjcnlmbhmecpnpbpkeoejmcanlhfml';
const extension = resolve('apps/chrome/dist/extension');
const executablePath = process.env.JARVIS_EXTENSION_CHROME_PATH ?? chromium.executablePath();
if (!existsSync(executablePath)) throw new Error(`No Chromium at ${executablePath}. Run "npx playwright-core install chromium" or set JARVIS_EXTENSION_CHROME_PATH.`);
await mkdir('.tmp/chrome', { recursive: true });

const root = await mkdtemp(join(tmpdir(), 'jarvis-chrome-e2e-'));
const profile = join(root, 'profile'), data = join(root, 'data'), first = join(root, 'projects', 'first'), second = join(root, 'projects', 'second');
for (const folder of [profile, data, first, second]) await mkdir(folder, { recursive: true });
await writeFile(join(data, 'state.json'), JSON.stringify({ global: { lastFolder: first }, folders: {} }));
await writeFile(join(data, 'settings.json'), JSON.stringify({ refinePrompts: 'off' }));
const installed = spawnSync(process.execPath, ['scripts/install-chrome-host.mjs', '--profile-dir', profile], { encoding: 'utf8' });
assert.equal(installed.status, 0, installed.stderr);
assert.match(installed.stdout, new RegExp(EXTENSION_ID));

const context = await chromium.launchPersistentContext(profile, {
  executablePath, headless: true, viewport: { width: 460, height: 900 },
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  env: { ...process.env, JARVIS_CHROME_DATA: data, JARVIS_ACCOUNTS_DIR: join(root, 'accounts') },
});
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  assert.equal(new URL(worker.url()).host, EXTENSION_ID, 'the manifest key gives the extension the id the host allows');

  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()); });
  await page.goto(`chrome-extension://${EXTENSION_ID}/panel.html`);
  const pane = page.frameLocator('iframe[data-chat]').first();
  await pane.locator('#input').waitFor({ state: 'visible', timeout: 20_000 });
  assert.equal(await page.locator('#chromeStatus').count(), 0, 'the page reached the native host');
  await pane.locator('#folderName', { hasText: 'first' }).waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('#autopilotButton').isVisible(), false, 'Autopilot stays in the desktop app and VS Code');
  assert.equal(await page.locator('#titleBar').count(), 0, 'no window title bar in a browser page');
  await page.waitForTimeout(1000);
  assert.equal(await pane.getByText(/not in Chrome yet/).count(), 0, 'background status requests do not raise notices');
  await page.screenshot({ path: '.tmp/chrome/panel.png' });

  // Settings come from the host, without desktop window and Telegram settings.
  await pane.locator('#settings').click();
  await pane.locator('.sheet', { hasText: 'Claude Code CLI' }).waitFor({ timeout: 10_000 });
  assert.equal(await pane.locator('.sheet', { hasText: 'Keep running when closed' }).count(), 0);
  await page.screenshot({ path: '.tmp/chrome/settings.png' });
  await pane.locator('.sheet').press('Escape');

  // Open folder: the in-view folder browser, then the page reloads on the new folder.
  await pane.locator('#folder').click();
  await pane.locator('.pickItem', { hasText: 'second/' }).click();
  await pane.locator('.pickItem.first', { hasText: 'Open second' }).click();
  await page.waitForEvent('load');
  await page.frameLocator('iframe[data-chat]').first().locator('#folderName', { hasText: 'second' }).waitFor({ timeout: 20_000 });

  if (process.env.JARVIS_CHROME_LIVE) {
    const live = page.frameLocator('iframe[data-chat]').first();
    await live.locator('#input').fill('Reply with exactly the words: chrome host ok. Do not use any tools.');
    await live.locator('#input').press('Enter');
    await live.locator('#entries .msg.assistant', { hasText: /chrome host ok/i }).waitFor({ timeout: 180_000 });
    await page.screenshot({ path: '.tmp/chrome/live.png' });
    console.log('Live Claude turn answered through the Chrome host.');
  }
  const csp = problems.filter(text => /Content Security Policy|Refused to/i.test(text));
  assert.deepEqual(csp, [], 'no script or style was refused by the extension CSP');
  if (problems.length) console.log(`Page console errors (not CSP):\n${problems.join('\n')}`);
} finally {
  await context.close();
}
// Chrome closes the host's stdin on exit; the host releases its lock and exits.
for (let tries = 0; existsSync(join(data, 'host.lock')) && tries < 100; tries++) await new Promise(done => setTimeout(done, 100));
assert.equal(existsSync(join(data, 'host.lock')), false, 'the host shut down and released its lock');
await rm(root, { recursive: true, force: true });
console.log('Chrome extension test passed. Screenshots in .tmp/chrome/.');
