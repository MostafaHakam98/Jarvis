import { access, constants, readFile, stat } from 'node:fs/promises';
import { delimiter, extname, isAbsolute, join, win32 } from 'node:path';
import { homedir } from 'node:os';
import { ActionFailure } from '@jarvis/audio/errors';

/** Folders where CLIs are often installed but that an app started from the desktop may not have on PATH. */
function extraFolders(platform: NodeJS.Platform): string[] {
  const home = homedir();
  const common = [join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, '.npm-global', 'bin')];
  if (platform !== 'win32') return [...common, '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin'];
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  return [...common, join(appData, 'npm'), join(localAppData, 'Jarvis', 'tools'), join(localAppData, 'Jarvis', 'tools', 'node'),
    join(localAppData, 'Programs', 'Python', 'Python312'), join(localAppData, 'Programs', 'claude'), join(localAppData, 'OpenAI', 'Codex', 'bin'), join(home, '.cargo', 'bin')];
}

/**
 * Finds a CLI the way a login shell would, including common per-user install folders the app may not have on PATH.
 * On Windows, names without an extension are tried with each PATHEXT extension (claude.exe, codex.cmd, ...).
 */
export async function locate(name: string, install: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  const folders = [...(process.env.PATH ?? '').split(delimiter), ...extraFolders(platform)].filter(Boolean);
  // Windows' Store aliases can exist even when Python is not installed. Prefer real PATH/managed installs.
  if (platform === 'win32' && /^python(?:3)?(?:\.exe)?$/i.test(name)) folders.sort((a, b) => Number(/(?:^|[\\/])WindowsApps(?:[\\/]|$)/i.test(a)) - Number(/(?:^|[\\/])WindowsApps(?:[\\/]|$)/i.test(b)));
  const bases = isAbsolute(name) ? [name] : folders.map(folder => join(folder, name));
  const extensions = platform === 'win32' && !extname(name) ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(item => item.toLowerCase()) : [''];
  for (const base of bases) {
    for (const extension of extensions) {
      const path = base + extension;
      try {
        await access(path, constants.X_OK);
        if ((await stat(path)).isFile()) return path;
      } catch { /* Try the next candidate. */ }
    }
  }
  throw new ActionFailure(`Could not find "${name}". ${install}`);
}

export interface Launch { file: string; args: string[] }
/**
 * npm installs CLIs on Windows as .cmd shims, which Node cannot start without a shell (and a shell would mangle
 * long arguments such as prompts). Starts what the shim points to instead: a script under node, or an executable.
 */
export async function launcher(path: string, platform: NodeJS.Platform = process.platform): Promise<Launch> {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(path)) return { file: path, args: [] };
  const shim = await readFile(path, 'utf8').catch(() => '');
  const folder = win32.dirname(path);
  const targets = [...shim.matchAll(/"%~?dp0%?\\([^"]+)"/gi)].map(match => match[1]!).filter(target => !/(^|\\)node(\.exe)?$/i.test(target));
  const target = targets.at(-1);
  if (!target) throw new ActionFailure(`Could not start "${path}". Point the Jarvis setting for this agent at its .exe or .js file instead.`);
  const resolved = win32.join(folder, target);
  if (!/\.(c|m)?js$/i.test(resolved)) return { file: resolved, args: [] };
  // Setup's private npm prefix carries its runtime in node/. A stale system Node must not override it.
  for (const bundledNode of [join(folder, 'node.exe'), join(folder, 'node', 'node.exe')]) {
    if (await access(bundledNode).then(() => true, () => false)) return { file: bundledNode, args: [resolved] };
  }
  return { file: await locate('node', 'Install Node.js, or point the Jarvis setting at the agent\'s .exe file.', platform), args: [resolved] };
}
