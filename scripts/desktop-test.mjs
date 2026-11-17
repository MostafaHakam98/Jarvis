// Starts the real desktop app with an isolated profile and a throwaway folder, and runs apps/desktop/src/smoke.ts
// inside it: the window, settings sheet and conversation picker, plus one real request to each agent.
//   node scripts/desktop-test.mjs        (uses a little of your Claude and Codex plans)
//   node scripts/desktop-test.mjs ui     (window only, no agent requests)
// Screenshots go to .tmp/desktop/. Run `npm run build` first.
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const electron = createRequire(import.meta.url)('electron');
const root = await mkdtemp(join(tmpdir(), 'jarvis-desktop-'));
const workspace = await mkdtemp(join(tmpdir(), 'jarvis-workspace-'));
const env = { ...process.env, JARVIS_SMOKE: process.argv[2] === 'ui' ? 'ui' : '1', JARVIS_FOLDER: workspace, JARVIS_USER_DATA: join(root, 'user'), JARVIS_SMOKE_OUT: resolve('.tmp/desktop') };
delete env.ELECTRON_RUN_AS_NODE;
// Smoke tests must never connect to a developer's real bot, even when testing the Remote on toggle.
delete env.JARVIS_TELEGRAM_BOT_TOKEN;
const installed = process.env.JARVIS_DESKTOP_EXECUTABLE;
const child = spawn(installed || electron, [...(installed ? [] : [resolve('apps/desktop')]), ...(process.env.JARVIS_NO_SANDBOX ? ['--no-sandbox'] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; for (const line of chunk.toString().split('\n')) if (/JARVIS-SMOKE/.test(line)) console.log(line.trim()); });
const timer = setTimeout(() => { console.log('Desktop smoke test timed out'); child.kill(); }, 300_000);
child.on('exit', status => {
  clearTimeout(timer);
  const passed = status === 0 && /JARVIS-SMOKE DONE/.test(output);
  console.log(passed ? 'Desktop smoke test passed' : `Desktop smoke test failed (exit ${status})`);
  if (!passed) console.log(output.split('\n').slice(-40).join('\n'));
  process.exit(passed ? 0 : 1);
});
