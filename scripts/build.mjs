import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
await rm('apps/vscode/dist', { recursive: true, force: true });
await mkdir('apps/vscode/dist', { recursive: true });
await build({ entryPoints: ['apps/vscode/src/extension.ts'], outfile: 'apps/vscode/dist/extension.cjs', bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['vscode'], sourcemap: true,
  plugins: [{ name: 'sdk-location', setup(builder) {
    // The Agent SDK is ESM, so it is bundled separately and loaded with import(). Jarvis points it at the
    // user's installed `claude`, so the SDK's own native executable is not shipped.
    builder.onResolve({ filter: /^playwright-core$/ }, () => ({ path: './browser-engine/index.mjs', external: true }));
    builder.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: './claude-agent-sdk.mjs', external: true }));
  } }],
});
await build({ entryPoints: ['apps/vscode/src/webview-entry.ts'], outfile: 'apps/vscode/dist/webview.js', bundle: true, platform: 'browser', target: 'es2022', format: 'iife', sourcemap: true });
await cp('apps/vscode/media/style.css', 'apps/vscode/dist/style.css');
await build({ entryPoints: ['node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs'], outfile: 'apps/vscode/dist/claude-agent-sdk.mjs', bundle: true, platform: 'node', target: 'node22', format: 'esm',
  banner: { js: "import { createRequire as __jarvisRequire } from 'node:module'; const require = __jarvisRequire(import.meta.url);" } });
await cp('node_modules/playwright-core', 'apps/vscode/dist/browser-engine', { recursive: true, filter: source => !source.endsWith('.map') });
await import('./build-desktop.mjs');

await import('./build-executor.mjs');

await import('./build-chrome.mjs');
