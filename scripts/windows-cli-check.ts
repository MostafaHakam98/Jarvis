// Native Windows verification without provider sign-in, paid turns or model prompts.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { launcher, locate } from '../apps/vscode/src/agents/locate.js';
import { CodexRpc } from '../apps/vscode/src/agents/codex-rpc.js';
import { APP_VERSION } from '../apps/vscode/src/version.js';
const execute = promisify(execFile);
if (process.platform !== 'win32') throw new Error('Native CLI verification requires Windows.');
const versions: Record<string, string> = {};
// Match the providers selected by the Windows installer verification step. Antigravity is installed separately.
for (const name of ['claude','codex']) {
  const command = await launcher(await locate(name, 'Run the Jarvis optional tool setup.'));
  const { stdout } = await execute(command.file, [...command.args, '--version'], { timeout: 30_000, maxBuffer: 16_000, windowsHide: true });
  assert.match(stdout, /\d+\.\d+/);
  versions[name] = stdout.trim().slice(0,160);
  console.log(`PASS ${name}: ${stdout.trim().slice(0,160)}`);
}
const codex = await launcher(await locate('codex',''));
const child = spawn(codex.file,[...codex.args,'app-server'], { stdio:['pipe','pipe','pipe'],windowsHide:true });
const rpc = new CodexRpc(child,text=>text,30_000);
try {
  const result = await rpc.request('initialize',{ clientInfo:{ name:'jarvis_setup_check',title:'Jarvis setup check',version:APP_VERSION }, capabilities:null });
  assert.equal(typeof result,'object');
  rpc.notify('initialized');
  await mkdir('.tmp',{recursive:true});
  await writeFile('.tmp/windows-cli-evidence.json',JSON.stringify({platform:process.platform,versions,codexHandshake:true,accountSignInTested:false},null,2)+'\n');
  console.log('PASS Codex app-server control handshake (no account login or model turn)');
} finally { rpc.dispose(); }
