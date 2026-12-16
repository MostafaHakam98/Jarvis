// Builds the Chrome extension into apps/chrome/dist/extension and its native messaging host into apps/chrome/dist/host.
// Run after scripts/build.mjs: the view bundle, stylesheet, Agent SDK bundle and Python helpers are shared.
import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = 'apps/chrome/dist';
const extension = `${out}/extension`;
const host = `${out}/host`;
await rm(out, { recursive: true, force: true });
await mkdir(extension, { recursive: true });
await mkdir(host, { recursive: true });

// The extension: service worker, page and pane bridges, the shared view, and the page rendered once here.
for (const name of ['service-worker', 'page', 'pane']) {
  await build({ entryPoints: [`apps/chrome/src/${name}.ts`], outfile: `${extension}/${name}.js`, bundle: true, platform: 'browser', target: 'es2022', format: 'iife' });
}
for (const file of ['webview.js', 'style.css']) await cp(`apps/vscode/dist/${file}`, `${extension}/${file}`);
await writeFile(`${extension}/theme.css`, `${await readFile('apps/desktop/media/theme.css', 'utf8')}\n${await readFile('apps/chrome/media/chrome.css', 'utf8')}`);
await cp('apps/desktop/resources/icon.png', `${extension}/icon.png`);
// apps/chrome is not an npm workspace (it adds no dependencies); it follows the Jarvis release version.
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const manifest = JSON.parse(await readFile('apps/chrome/extension/manifest.json', 'utf8'));
await writeFile(`${extension}/manifest.json`, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
const renderer = resolve('.tmp/chrome-render.mjs');
await build({ entryPoints: ['apps/chrome/src/render.ts'], outfile: renderer, bundle: true, platform: 'node', target: 'node22', format: 'esm' });
const { panelHtml } = await import(`${pathToFileURL(renderer).href}?${Date.now()}`);
await writeFile(`${extension}/panel.html`, panelHtml());

// The host: the shared chat workspace in Node, started by Chrome over native messaging.
await build({ entryPoints: ['apps/chrome/src/main.ts'], outfile: `${host}/main.cjs`, bundle: true, platform: 'node', target: 'node22', format: 'cjs', sourcemap: true,
  plugins: [{ name: 'sdk-location', setup(builder) {
    builder.onResolve({ filter: /^playwright-core$/ }, () => ({ path: './browser-engine/index.mjs', external: true }));
    builder.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: './claude-agent-sdk.mjs', external: true }));
  } }],
});
await cp('apps/vscode/dist/claude-agent-sdk.mjs', `${host}/claude-agent-sdk.mjs`);
await cp('apps/vscode/resources', `${host}/resources`, { recursive: true, filter: source => !source.endsWith('.svg') });
await cp('apps/vscode/dist/browser-engine', `${host}/browser-engine`, { recursive: true });
