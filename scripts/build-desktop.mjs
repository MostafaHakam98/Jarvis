// Builds the desktop app into apps/desktop/dist. Run after scripts/build.mjs: the view bundle, stylesheet,
// Agent SDK bundle and Python helpers are shared with the VS Code extension.
import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
const out = 'apps/desktop/dist';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({ entryPoints: ['apps/desktop/src/main.ts'], outfile: `${out}/main.cjs`, bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'], sourcemap: true,
  plugins: [{ name: 'sdk-location', setup(builder) {
    builder.onResolve({ filter: /^playwright-core$/ }, () => ({ path: './browser-engine/index.mjs', external: true }));
    builder.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: './claude-agent-sdk.mjs', external: true }));
  } }],
});
await build({ entryPoints: ['apps/desktop/src/preload.ts'], outfile: `${out}/preload.cjs`, bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'] });
for (const file of ['webview.js', 'style.css', 'claude-agent-sdk.mjs']) await cp(`apps/vscode/dist/${file}`, `${out}/${file}`);
await cp('apps/desktop/media/theme.css', `${out}/theme.css`);
await cp('apps/desktop/resources/icon.png', `${out}/icon.png`);
await cp('apps/vscode/resources', `${out}/resources`, { recursive: true, filter: source => !source.endsWith('.svg') });

await cp('apps/vscode/dist/browser-engine', 'apps/desktop/dist/browser-engine', { recursive: true });
