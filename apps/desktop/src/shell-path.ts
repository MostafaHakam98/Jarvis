import { spawn } from 'node:child_process';
import { delimiter } from 'node:path';

/**
 * Apps started from the Ubuntu dock (and processes Chrome starts) do not get the PATH a terminal has (nvm,
 * ~/.local/bin, ...). Like VS Code, ask the login shell for it once, so the agents' CLIs are found.
 */
export async function shellPath(): Promise<void> {
  if (process.platform === 'win32' || process.env.JARVIS_SKIP_SHELL_ENV) return;
  const found = await new Promise<string>(done => {
    // Resolve on the marker, not on exit: something started by a shell profile may keep the output open.
    const child = spawn(process.env.SHELL || '/bin/bash', ['-ilc', 'printf "\\n__JARVIS_PATH__%s__JARVIS_PATH__\\n" "$PATH"'],
      { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, JARVIS_SKIP_SHELL_ENV: '1' } });
    let output = '';
    const finish = (path: string) => { clearTimeout(timer); child.stdout.removeAllListeners(); child.kill(); done(path); };
    const timer = setTimeout(() => finish(''), 5000);
    child.stdout.on('data', (chunk: Buffer) => { output += chunk; const match = /__JARVIS_PATH__(.*)__JARVIS_PATH__/.exec(output); if (match) finish(match[1]!); });
    child.on('error', () => finish(''));
    child.on('exit', () => setTimeout(() => finish(''), 100));
  });
  const entries = [...(process.env.PATH ?? '').split(delimiter), ...found.split(delimiter)].filter(Boolean);
  process.env.PATH = [...new Set(entries)].join(delimiter);
}
