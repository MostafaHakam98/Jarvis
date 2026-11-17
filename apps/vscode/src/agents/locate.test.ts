import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launcher, locate } from './locate.js';

// What npm writes for a JavaScript CLI on Windows (cmd-shim), and for a CLI that ships an executable.
const scriptShim = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n';
const exeShim = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.exe"   %*\r\n';

/** Runs with these environment variables, then restores them (assigning undefined would store the text "undefined"). */
async function withEnv(values: Record<string, string>, run: () => Promise<void>) {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { await run(); } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}
async function folder(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-locate-'));
  for (const [name, content] of Object.entries(files)) { await writeFile(join(dir, name), content); await chmod(join(dir, name), 0o755); }
  return dir;
}

test('Windows: names are tried with PATHEXT extensions, so npm shims and .exe installs are found', async () => {
  const dir = await folder({ 'codex.cmd': exeShim });
  await withEnv({ PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' }, async () => {
    assert.equal(await locate('codex', '', 'win32'), join(dir, 'codex.cmd'));
    await assert.rejects(locate('jarvis-no-such-cli', 'Install it.', 'linux'), /Could not find "jarvis-no-such-cli"\. Install it\./);
  });
});

test('Windows: a .cmd shim starts its script with node, or its executable directly, never through a shell', async () => {
  const dir = await folder({ 'claude.cmd': scriptShim, 'codex.cmd': exeShim, 'broken.cmd': '@echo off\r\necho hi\r\n', 'node.exe': '' });
  await withEnv({ PATH: dir, PATHEXT: '.EXE;.CMD' }, async () => {
    const claude = await launcher(join(dir, 'claude.cmd'), 'win32');
    assert.equal(claude.file, join(dir, 'node.exe'));
    assert.equal(claude.args.length, 1);
    assert.match(claude.args[0]!, /node_modules\\@anthropic-ai\\claude-code\\cli\.js$/);
    const codex = await launcher(join(dir, 'codex.cmd'), 'win32');
    assert.match(codex.file, /node_modules\\@openai\\codex\\bin\\codex\.exe$/);
    assert.deepEqual(codex.args, []);
    await assert.rejects(launcher(join(dir, 'broken.cmd'), 'win32'), /Could not start/);
    assert.deepEqual(await launcher('/usr/bin/codex', 'linux'), { file: '/usr/bin/codex', args: [] });
    assert.deepEqual(await launcher('C:\\tools\\claude.exe', 'win32'), { file: 'C:\\tools\\claude.exe', args: [] });
  });
});
