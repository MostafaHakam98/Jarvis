// Launches a separate VS Code window with an isolated profile and runs scripts/vscode-smoke.cjs inside it.
// Your normal VS Code profile and extensions are not touched. Set JARVIS_CODE_PATH if VS Code is elsewhere.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const code = (process.env.JARVIS_CODE_PATH ?? process.env.SAYCRAFT_CODE_PATH) ?? '/usr/share/code/code';
const extensionPath = resolve(process.env.JARVIS_EXTENSION_PATH ?? 'apps/vscode');
const root = await mkdtemp(join(tmpdir(), 'jarvis-vscode-'));
const workspace = await mkdtemp(join(tmpdir(), 'jarvis-workspace-'));
const env = { ...process.env, JARVIS_EXPECT_EXTENSION_PATH: extensionPath };
if (process.argv.includes('ui')) {
  env.JARVIS_SMOKE = 'ui';
  await mkdir(join(root, 'user', 'User'), { recursive: true });
  await writeFile(join(root, 'user', 'User', 'settings.json'), JSON.stringify({ 'saycraft.speechLanguage': 'ar', 'saycraft.refineModel': 'legacy-model', 'jarvis.refineModel': 'saved-model' }));
  await mkdir(join(workspace, '.vscode'));
  await writeFile(join(workspace, '.vscode', 'settings.json'), JSON.stringify({ 'saycraft.refinePrompts': 'review' }));
}
// Do not hand the run to an already open VS Code window.
for (const key of Object.keys(env)) if (key.startsWith('VSCODE_') || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
const child = spawn(code, [workspace,
  `--extensionDevelopmentPath=${extensionPath}`, `--extensionTestsPath=${resolve('scripts/vscode-smoke.cjs')}`,
  `--user-data-dir=${join(root, 'user')}`, `--extensions-dir=${join(root, 'extensions')}`,
  '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-telemetry', '--new-window'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; for (const line of chunk.toString().split('\n')) if (/JARVIS-SMOKE|AssertionError|Error:|Timed out/.test(line)) console.log(line.trim()); });
child.on('exit', status => {
  console.log(status === 0 ? 'VS Code smoke test passed' : `VS Code smoke test failed (exit ${status})`);
  if (status !== 0) console.log(output.split('\n').slice(-40).join('\n'));
  process.exit(status ?? 1);
});
