import { build } from 'esbuild';
import { mkdir, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const directory = '.tmp/tests';
await mkdir(directory, { recursive: true });
// Panels created by tests must never read or change the user's real account registry.
process.env.JARVIS_ACCOUNTS_DIR = resolve(directory, 'accounts');
async function find(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...await find(path)); else if (entry.name.endsWith('.test.ts')) found.push(path);
  }
  return found;
}
const tests = [...await find('packages'), ...await find('apps/vscode/src'), ...await find('apps/desktop/src'), ...await find('apps/executor/src'), ...await find('apps/chrome/src')];
if (!tests.length) throw new Error('No tests discovered');
for (const test of tests) {
  const outfile = `${directory}/${test.replace(/[\\/]/g, '-').replace(/\.ts$/, '.mjs')}`;
  await build({ entryPoints: [test], outfile, bundle: true, platform: 'node', target: 'node22', format: 'esm', external: ['vscode', '@anthropic-ai/claude-agent-sdk', 'proper-lockfile', 'playwright-core'] });
  // Import into this process so failures report real assertions.
  await import(pathToFileURL(resolve(outfile)).href);
}
