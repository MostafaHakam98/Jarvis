import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Desktop Exec is parsed as arguments, never as a shell command. Percent signs must not become field codes. */
export function startupEntry(command: string[], icon: string): string {
  const quote = (value: string) => `"${value.replace(/%/g, '%%').replace(/([\\"`$])/g, '\\$1').replace(/\\/g, '\\\\')}"`;
  if ([...command, icon].some(value => /[\r\n\0]/.test(value))) throw new Error('Invalid startup path.');
  return `[Desktop Entry]\nType=Application\nName=Jarvis\nComment=Keep Jarvis and Telegram routines available\nExec=${command.map(quote).join(' ')}\nIcon=${icon}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`;
}
export async function linuxStartup(file: string, enabled: boolean, command: string[], icon: string): Promise<void> {
  if (!enabled) { await rm(file, { force: true }); return; }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, startupEntry(command, icon), { mode: 0o600 });
}
