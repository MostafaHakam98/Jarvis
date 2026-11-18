import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { packagingGlobMitigation } from './patch-packaging-globs.mjs';
packagingGlobMitigation();
// Jarvis drives the user's installed Claude Code and Codex CLIs, so one package works on every platform.
const pkg = JSON.parse(await readFile('apps/vscode/package.json', 'utf8'));
const result = spawnSync(process.execPath, ['../../node_modules/@vscode/vsce/vsce', 'package', '--no-dependencies', '--allow-missing-repository', '--skip-license', '--out', `jarvis-${pkg.version}.vsix`], { cwd: 'apps/vscode', stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
