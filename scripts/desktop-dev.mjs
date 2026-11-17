// Starts the desktop app from source (development only). Used by `npm run desktop`, after the build.
//   npm run desktop                                        your normal profile (~/.config/Jarvis)
//   npm run desktop -- --profile .tmp/jarvis-dev ~/scratch  separate profile and lock, opens ~/scratch
//   npm run desktop -- --no-sandbox                        when Chromium's sandbox cannot start (see apps/desktop/README.md)
// Prints the PID of the Electron main process. With --profile it is also written to <profile>/jarvis-dev.pid,
// so a test can signal exactly this instance. Packaged builds never go through this script.
import { spawn } from 'node:child_process';
import { mkdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';

const electron = createRequire(import.meta.url)('electron');
const args = process.argv.slice(2);
let profile = process.env.JARVIS_USER_DATA ? resolve(process.env.JARVIS_USER_DATA) : undefined;
let noSandbox = !!process.env.JARVIS_NO_SANDBOX;
const passed = [];
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--profile' && args[index + 1]) profile = resolve(args[++index]);
  else if (args[index] === '--no-sandbox') noSandbox = true;
  else passed.push(args[index]);
}

// Chromium keeps its single-instance lock in the profile as a symlink "<host>-<pid>". If a live Jarvis holds it,
// this launch only brings that one forward and exits, which would otherwise look like nothing happened.
const lockedBy = directory => {
  if (process.platform === 'win32') return undefined;
  try {
    const match = /^(.*)-(\d+)$/.exec(readlinkSync(join(directory, 'SingletonLock')));
    if (!match || match[1] !== hostname()) return undefined;
    process.kill(Number(match[2]), 0);
    return Number(match[2]);
  } catch { return undefined; }
};
const defaultProfile = process.platform === 'linux' ? join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Jarvis') : undefined;
const holder = (profile ?? defaultProfile) && lockedBy(profile ?? defaultProfile);
if (holder) {
  console.log(`Jarvis dev: Jarvis PID ${holder} already uses the profile ${profile ?? defaultProfile}; bringing its window forward instead of starting another.`);
  console.log('Jarvis dev: for a separate instance, use another profile, for example: npm run desktop -- --profile .tmp/jarvis-dev');
}

const env = { ...process.env };
// VS Code's terminal and extension host set this, and it would make Electron run as plain Node.
delete env.ELECTRON_RUN_AS_NODE;
if (profile) { mkdirSync(profile, { recursive: true }); env.JARVIS_USER_DATA = profile; }
// --jarvis-profile only labels the process, so `ps` and `pgrep -f` can tell instances apart (Chromium overwrites
// /proc/<pid>/environ with its process title). Jarvis ignores arguments that start with "-" when looking for a folder.
const child = spawn(electron, [resolve('apps/desktop'), ...(noSandbox ? ['--no-sandbox'] : []), ...(profile ? [`--jarvis-profile=${profile}`] : []), ...passed],
  { env, stdio: ['ignore', 'inherit', 'pipe'] });
// The PID file belongs to the instance that runs: a hand-off to an existing one must not overwrite its PID.
const pidFile = profile && !holder ? join(profile, 'jarvis-dev.pid') : undefined;
if (pidFile && child.pid) writeFileSync(pidFile, `${child.pid}\n`);
console.log(`Jarvis dev: PID ${child.pid}${holder ? ' (hands off and exits)' : ''}, profile ${profile ?? `${defaultProfile ?? 'default'} (your normal one)`}, sandbox ${noSandbox ? 'OFF (--no-sandbox, development only)' : 'on'}${pidFile ? `, PID file ${pidFile}` : ''}`);

let errors = '';
child.stderr.on('data', chunk => { process.stderr.write(chunk); errors = (errors + chunk).slice(-8000); });
// Ctrl+C in this terminal reaches Electron directly; a signal sent to this launcher is passed on.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => {
  if (pidFile) rmSync(pidFile, { force: true });
  console.log(`Jarvis dev: PID ${child.pid} exited ${signal ? `with signal ${signal}` : `with code ${code}`}`);
  if (/setuid_sandbox_host|SUID sandbox helper|No usable sandbox/.test(errors)) {
    console.error(`
Jarvis dev: Chromium's sandbox could not start.
  Cause: this Ubuntu restricts unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1) for programs
  without an AppArmor profile that allows them, and node_modules/electron/dist/chrome-sandbox is not a root-owned setuid helper.
  Options:
    1. No sudo, development only:  npm run desktop -- --no-sandbox
    2. No sudo, sandbox kept:      start it from VS Code's integrated terminal (VS Code's AppArmor profile allows user namespaces)
    3. One-time sudo, sandbox kept (recommended): see "Sandbox on Ubuntu" in apps/desktop/README.md`);
  }
  process.exit(signal ? 1 : code ?? 1);
});
