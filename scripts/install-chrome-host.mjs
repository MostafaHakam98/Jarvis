// Registers the Jarvis native messaging host with Chrome and Chromium for this user (Linux).
//   node scripts/install-chrome-host.mjs                      Chrome and Chromium profiles that exist
//   node scripts/install-chrome-host.mjs --profile-dir DIR    one browser user-data directory (tests, custom profiles)
//   node scripts/install-chrome-host.mjs --uninstall          removes the host manifests and the launcher
// It writes a launcher that runs apps/chrome/dist/host/main.cjs with this Node, and a host manifest that only the
// Jarvis extension may use. Run `npm run build` first; rebuilding later needs no reinstall.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const HOST_NAME = 'dev.saycraft.jarvis';
const { values } = parseArgs({ options: { 'profile-dir': { type: 'string' }, uninstall: { type: 'boolean' } }, strict: true });
if (process.platform !== 'linux') {
  console.error('The Jarvis Chrome host installer supports Linux only for now. See apps/chrome/README.md.');
  process.exit(1);
}

/** Chrome derives an unpacked extension's id from the manifest key: the first 32 hex digits of its SHA-256, as a-p. */
function extensionId(key) {
  const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...digest].map(digit => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

const { key } = JSON.parse(await readFile('apps/chrome/extension/manifest.json', 'utf8'));
const id = extensionId(key);
const entry = resolve('apps/chrome/dist/host/main.cjs');
const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
const profile = values['profile-dir'] ? resolve(values['profile-dir']) : undefined;
// Chrome reads user-level host manifests from <user data dir>/NativeMessagingHosts.
const targets = profile ? [profile] : ['google-chrome', 'google-chrome-beta', 'google-chrome-unstable', 'chromium'].map(name => join(config, name)).filter(existsSync);
const launcherDir = profile ? join(profile, 'jarvis-host') : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'jarvis-chrome', 'bin');
const launcher = join(launcherDir, 'jarvis-chrome-host');

if (values.uninstall) {
  for (const target of targets) await rm(join(target, 'NativeMessagingHosts', `${HOST_NAME}.json`), { force: true });
  await rm(launcher, { force: true });
  console.log(`Removed the Jarvis host from ${targets.length} browser profile folder(s). Chat data in jarvis-chrome was kept.`);
  process.exit(0);
}
if (!existsSync(entry)) { console.error('Build Jarvis first: npm run build'); process.exit(1); }
if (!targets.length) { console.error(`No Chrome or Chromium profile folder found under ${config}. Start the browser once, or pass --profile-dir.`); process.exit(1); }

await mkdir(launcherDir, { recursive: true, mode: 0o700 });
// Chrome cannot pass arguments to a host, so a launcher names this Node (nvm paths are not on Chrome's PATH).
const quote = text => `'${text.replaceAll("'", "'\\''")}'`;
await writeFile(launcher, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(entry)} "$@"\n`, { mode: 0o755 });
await chmod(launcher, 0o755);
const manifest = { name: HOST_NAME, description: 'Jarvis: Claude Code, Codex and Antigravity for the Jarvis Chrome extension', path: launcher, type: 'stdio',
  allowed_origins: [`chrome-extension://${id}/`] };
for (const target of targets) {
  await mkdir(join(target, 'NativeMessagingHosts'), { recursive: true });
  await writeFile(join(target, 'NativeMessagingHosts', `${HOST_NAME}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
}
console.log(`Installed the Jarvis host for extension ${id} in:\n${targets.map(target => `  ${target}`).join('\n')}\nLoad apps/chrome/dist/extension as an unpacked extension (chrome://extensions, Developer mode).`);
