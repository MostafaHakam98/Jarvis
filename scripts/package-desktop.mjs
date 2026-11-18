// Packages the desktop app into apps/desktop/release: an AppImage and a .deb for Ubuntu, and a zip (plus an
// installer where possible) for Windows. Run `npm run build` first. Pass --linux or --win to build only one.
// On Linux the Windows installer needs Wine, so without it only the zip is built. Use --require-installer
// to fail instead of falling back to a zip. Windows packages are unsigned but retain the app icon and metadata.
import { spawnSync } from 'node:child_process';
import { packagingGlobMitigation } from './patch-packaging-globs.mjs';
packagingGlobMitigation();
const run = (args) => spawnSync(process.execPath, ['node_modules/electron-builder/cli.js', '--projectDir', 'apps/desktop', '--x64', '--publish', 'never', ...args], { stdio: 'inherit' });
const only = process.argv.slice(2).filter(arg => arg === '--linux' || arg === '--win');
const wanted = only.length ? only : ['--linux', '--win'];
const wine = process.platform === 'win32' || spawnSync('wine', ['--version']).status === 0;
if (wanted.includes('--win') && !wine && process.argv.includes('--require-installer')) {
  console.error('The Windows installer requires Wine on Linux. Install Wine or run package:desktop:win in electronuserland/builder:wine.');
  process.exit(1);
}
let status = 0;
if (wanted.includes('--linux')) status ||= run(['--linux']).status ?? 1;
if (wanted.includes('--win')) {
  if (!wine) console.log('Wine is not installed: building the Windows zip only (no installer).');
  status ||= run(wine ? ['--win'] : ['--win', 'zip']).status ?? 1;
}
process.exitCode = status;
