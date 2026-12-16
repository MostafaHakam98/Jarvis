import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
/** Read-only Git, chosen and hardened like Catch-up's: safe-git where a developer machine provides it, no fsmonitor, no prompts. */
export async function readGit(cwd: string, args: string[]): Promise<string> {
  const options = { cwd, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } };
  const hardened = ['-c', 'core.fsmonitor=false', ...args];
  try { return (await exec('safe-git', hardened, options)).stdout; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return (await exec('git', hardened, options)).stdout; }
}
