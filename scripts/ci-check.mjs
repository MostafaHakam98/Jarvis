import { spawnSync } from 'node:child_process';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (command, args) => { const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' }); if (result.status !== 0) process.exit(result.status ?? 1); };
run(npm, ['run','check']);
run(process.execPath, ['scripts/audit-dependencies.mjs']);
run(process.execPath, ['scripts/guard-source.mjs','--self-test']);
run(process.execPath, ['scripts/dependency-check.mjs']);
if (!process.argv.includes('--unit-only')) {
  run(process.execPath, ['--import','tsx','scripts/ui-test.ts']);
  run(process.execPath, ['--import','tsx','scripts/workspace-ui-test.ts']);
  run(process.execPath, ['--import','tsx','scripts/autopilot-ui-test.ts']);
  run(process.execPath, ['--import','tsx','scripts/catchup-ui-test.ts']);
  run(process.execPath, ['scripts/package.mjs']);
}
