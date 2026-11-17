// Renders apps/desktop/resources/icon.svg to icon.png (512 px) with Chrome. Run after changing the SVG.
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
const svg = await readFile('apps/desktop/resources/icon.svg', 'utf8');
const browser = await chromium.launch({ executablePath: (process.env.JARVIS_CHROME_PATH ?? process.env.SAYCRAFT_CHROME_PATH) ?? '/usr/bin/google-chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', '<svg width="512" height="512" ')}</body></html>`);
await page.screenshot({ path: 'apps/desktop/resources/icon.png', omitBackground: true });
await browser.close();
