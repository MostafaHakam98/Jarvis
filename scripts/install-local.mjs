// Builds, installs and smoke-checks this working tree on this machine: the VS Code extension and the Yonder ACP bridge.
// Each part is replaced only when its built bytes differ from the installed copy; the previous bridge is backed up first.
// The Yonder hub is restarted only when the bridge changed and every hub thread is idle. Reloading VS Code stays manual.
// --notice-thread ID (opt-in) keeps that hub thread open with a `yonder hub follow` user service, so the bridge can post
// Autopilot notices there while no Yonder window is open; --notice-thread off stops and disables that service.
// Usage: npm run install:local -- [--skip-check] [--no-extension] [--no-bridge] [--no-restart] [--bridge-dir DIR] [--hub-service NAME] [--notice-thread ID|off]
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 && args[index + 1] ? args[index + 1] : fallback; };
const root = resolve(import.meta.dirname, '..');
const bridgeDir = resolve(option('--bridge-dir', join(homedir(), '.local/lib/jarvis-acp')));
const service = option('--hub-service', 'yonder-hub');
const report = { at: new Date().toISOString(), extension: {}, bridge: {}, hub: {}, manual: [] };
const sha = path => existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : undefined;
const log = text => console.log(`[install-local] ${text}`);
function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { cwd: root, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) throw new Error(`${command} ${commandArgs.join(' ')} exited ${result.status}\n${result.stderr ?? ''}`);
  return result;
}
const npm = script => run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', script], { stdio: 'inherit' });

log(flag('--skip-check') ? 'building' : 'checking: typecheck, tests and build');
npm(flag('--skip-check') ? 'build' : 'check');

if (!flag('--no-extension')) installExtension();
if (!flag('--no-bridge')) {
  installBridge();
  await smokeBridge();
  if (report.bridge.changed && !flag('--no-restart')) restartHub();
  if (report.bridge.changed) staleBridges();
}
if (option('--notice-thread')) noticeKeepAlive(option('--notice-thread'));
report.manual.push(...(report.extension.changed ? ['Reload each VS Code window (Command Palette: "Developer: Reload Window") to load the new extension.'] : []));
mkdirSync(join(root, '.tmp'), { recursive: true });
writeFileSync(join(root, '.tmp/install-local.json'), `${JSON.stringify(report, null, 2)}\n`);
log(`report written to .tmp/install-local.json`);
for (const step of report.manual) log(`manual: ${step}`);

function installExtension() {
  const pkg = JSON.parse(readFileSync(join(root, 'apps/vscode/package.json'), 'utf8'));
  const id = `${pkg.publisher}.${pkg.name}`;
  const code = process.env.JARVIS_CODE_CLI || 'code';
  if (run(code, ['--version'], { allowFailure: true }).status !== 0) { report.extension = { skipped: `${code} CLI not found` }; log(report.extension.skipped); return; }
  const built = sha(join(root, 'apps/vscode/dist/extension.cjs'));
  const installedDir = join(homedir(), '.vscode/extensions', `${id}-${pkg.version}`);
  const before = sha(join(installedDir, 'dist/extension.cjs'));
  report.extension = { id, version: pkg.version, built, before };
  if (before === built) { report.extension.changed = false; log(`extension ${id}@${pkg.version} already matches the build (${built})`); return; }
  run(process.execPath, ['scripts/package.mjs'], { stdio: 'inherit' });
  const vsix = join(root, 'apps/vscode', `jarvis-${pkg.version}.vsix`);
  run(code, ['--install-extension', vsix, '--force'], { stdio: 'inherit' });
  const after = sha(join(installedDir, 'dist/extension.cjs'));
  if (after !== built) throw new Error(`Installed extension does not match the build: ${after} != ${built}`);
  Object.assign(report.extension, { changed: true, after, vsix, vsixSha256: sha(vsix) });
  log(`extension installed: ${id}@${pkg.version}, dist/extension.cjs ${after}`);
}

function installBridge() {
  const files = ['acp.cjs', 'claude-agent-sdk.mjs'];
  const built = Object.fromEntries(files.map(file => [file, sha(join(root, 'apps/executor/dist', file))]));
  const before = Object.fromEntries(files.map(file => [file, sha(join(bridgeDir, file))]));
  report.bridge = { dir: bridgeDir, built, before };
  if (files.every(file => built[file] === before[file])) { report.bridge.changed = false; log(`bridge in ${bridgeDir} already matches the build`); return; }
  mkdirSync(bridgeDir, { recursive: true });
  if (files.some(file => before[file])) {
    const backup = `${bridgeDir}.backup-${report.at.replace(/[-:]/g, '').replace(/\..*$/, '')}`;
    mkdirSync(backup, { recursive: true });
    for (const file of files) if (before[file]) copyFileSync(join(bridgeDir, file), join(backup, file));
    report.bridge.backup = backup; log(`previous bridge backed up to ${backup}`);
  }
  // Copy then rename, so a running hub never starts a half-written file.
  for (const file of files) { const temporary = join(bridgeDir, `.${file}.new`); copyFileSync(join(root, 'apps/executor/dist', file), temporary); renameSync(temporary, join(bridgeDir, file)); }
  const after = Object.fromEntries(files.map(file => [file, sha(join(bridgeDir, file))]));
  if (files.some(file => after[file] !== built[file])) throw new Error('Installed bridge does not match the build.');
  Object.assign(report.bridge, { changed: true, after, installedAt: Date.now() });
  log(`bridge installed in ${bridgeDir}: acp.cjs ${after['acp.cjs']}`);
}

/** Starts the installed bridge with a throwaway data folder and asks for /jarvis, which needs no provider turn. */
async function smokeBridge() {
  const data = mkdtempSync(join(tmpdir(), 'jarvis-install-smoke-'));
  const child = spawn(process.execPath, [join(bridgeDir, 'acp.cjs'), '--data', data], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map(); let status;
  createInterface({ input: child.stdout }).on('line', line => {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
    const update = message.params?.update;
    if (update?.sessionUpdate === 'agent_message_chunk' && /^Jarvis \d/.test(update.content?.text ?? '')) status = update.content.text;
  });
  let next = 0;
  const request = (method, params) => new Promise(resolve => { const id = ++next; pending.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const timeout = setTimeout(() => child.kill(), 20_000);
  try {
    const hello = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await request('session/new', { cwd: root, mcpServers: [] });
    const reply = await request('session/prompt', { sessionId: created.result?.sessionId, prompt: [{ type: 'text', text: '/jarvis' }] });
    if (!hello.result?.agentInfo || reply.result?.stopReason !== 'end_turn' || !status) throw new Error(`Bridge smoke check failed: ${JSON.stringify({ hello, reply, status })}`);
    report.bridge.smoke = { version: hello.result.agentInfo.version, status };
    log(`bridge smoke check passed: ${status}`);
  } finally { clearTimeout(timeout); child.stdin.end(); }
}

/** Restarts the hub so new threads use the new bridge, but never while a thread is running or waiting for an answer. */
const systemctl = (...rest) => run('systemctl', ['--user', ...rest], { allowFailure: true });
/** The hub's binary and address, read from its user service. */
function hubService() {
  const exec = systemctl('show', service, '-p', 'ExecStart').stdout;
  return { binary: /path=(\S+)/.exec(exec)?.[1], listen: /--listen\s+(\S+)/.exec(exec)?.[1] };
}

function restartHub() {
  if (systemctl('is-active', '--quiet', service).status !== 0) { report.hub = { skipped: `${service} is not an active user service` }; log(report.hub.skipped); return; }
  const { binary, listen } = hubService();
  if (!binary || !listen) { report.hub = { skipped: 'could not read the hub binary and address from the service' }; report.manual.push(`Restart ${service} when no thread is running, so new threads use the new bridge.`); return; }
  const listed = run(binary, ['hub', 'list', '--hub', listen], { allowFailure: true });
  // Thread rows are "<id>  <state>  <machine>  <agent> ..." with wide gaps; wrapped titles ("… (17 more characters)") are not rows.
  const states = listed.stdout.split('\n').map(line => /^([\w-]{4,})\s{2,}(\S+)\s{2,}\S+\s{2,}\S+/.exec(line)).filter(Boolean).map(match => ({ id: match[1], state: match[2] }));
  const busy = states.filter(item => item.state !== 'idle');
  report.hub = { service, listen, threads: states.length, busy: busy.map(item => `${item.id} ${item.state}`) };
  if (listed.status !== 0 || busy.length) {
    report.hub.restarted = false;
    report.manual.push(`Restart ${service} once no hub thread is running (${listed.status !== 0 ? 'the thread list could not be read' : `busy: ${report.hub.busy.join(', ')}`}): systemctl --user restart ${service}`);
    log(`hub not restarted: ${listed.status !== 0 ? 'thread list unavailable' : 'threads busy'}`); return;
  }
  systemctl('restart', service);
  // "active" comes before the hub listens: wait until it answers a thread list, so the next client is not refused.
  let ready = false;
  for (let attempt = 0; attempt < 30 && !ready; attempt++) {
    ready = systemctl('is-active', '--quiet', service).status === 0 && run(binary, ['hub', 'list', '--hub', listen], { allowFailure: true }).status === 0;
    if (!ready) spawnSync('sleep', ['0.5']);
  }
  report.hub.restarted = ready; report.hub.mainPid = systemctl('show', service, '-p', 'MainPID', '--value').stdout.trim();
  if (!ready) throw new Error(`${service} did not answer at ${listen} within 15 seconds of the restart; check: journalctl --user -u ${service}`);
  log(`hub restarted (${report.hub.threads} idle threads, MainPID ${report.hub.mainPid})`);
}

/**
 * The opt-in keep-alive for the Autopilot notice thread: a user service that follows the thread through the hub, so the hub
 * keeps the Jarvis bridge running and the thread open while no Yonder window or phone is attached. It restarts with the hub.
 * Its output is discarded; the thread's history stays in the hub. Choose the thread with /autopilot notify here first.
 */
function noticeKeepAlive(thread) {
  const unit = 'jarvis-notices';
  const path = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user', `${unit}.service`);
  if (thread === 'off') {
    systemctl('disable', '--now', `${unit}.service`);
    report.notices = { unit: path, enabled: false }; log(`${unit} stopped and disabled; ${path} is kept`); return;
  }
  if (!/^[0-9a-f][0-9a-f-]{3,63}$/i.test(thread)) throw new Error('--notice-thread takes a hub thread id as listed by `yonder hub list` (hex digits and dashes), or off.');
  const { binary, listen } = hubService();
  if (!binary || !listen) throw new Error(`Could not read the hub binary and address from ${service}; the notice keep-alive follows the thread through that hub.`);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, ['[Unit]', `Description=Keep the Jarvis Autopilot notice thread ${thread} open in the Yonder hub`, `After=${service}.service`, `PartOf=${service}.service`, '',
    '[Service]', `ExecStart=${binary} hub follow --hub ${listen} ${thread}`, 'Restart=always', 'RestartSec=10', 'StandardOutput=null', '',
    '[Install]', `WantedBy=${service}.service`, ''].join('\n'));
  systemctl('daemon-reload'); systemctl('enable', `${unit}.service`); systemctl('restart', `${unit}.service`);
  const active = systemctl('is-active', '--quiet', `${unit}.service`).status === 0;
  report.notices = { unit: path, thread, enabled: true, active };
  log(`${unit} ${active ? 'follows' : 'could not start following'} thread ${thread} through ${listen}${active ? '' : `; check: journalctl --user -u ${unit}`}`);
}

/**
 * Bridges that loaded the previous acp.cjs and still run: a Yonder editor window starts its own, which the hub restart does
 * not replace. They keep the old code until that window restarts them, so name them instead of stopping a window's agent.
 */
function staleBridges() {
  if (process.platform !== 'linux') return;
  const listed = run('ps', ['-eo', 'pid=,ppid=,etimes=,args='], { allowFailure: true });
  // A process older than the copy loaded the previous file.
  const age = (Date.now() - report.bridge.installedAt) / 1000;
  const stale = listed.stdout.split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean)
    .filter(match => match[4].includes(join(bridgeDir, 'acp.cjs')) && Number(match[3]) > age)
    .map(match => ({ pid: Number(match[1]), parent: run('ps', ['-o', 'args=', '-p', match[2]], { allowFailure: true }).stdout.trim() }));
  report.bridge.stale = stale;
  if (!stale.length) return;
  log(`bridges still running the previous code: ${stale.map(item => `${item.pid} (started by ${item.parent.slice(0, 60)})`).join('; ')}`);
  report.manual.push(`Restart the window that runs each older bridge (${stale.map(item => item.pid).join(', ')}), such as a Yonder editor window, so its Jarvis threads load the new bridge; or stop that process and start a new Jarvis chat.`);
}
