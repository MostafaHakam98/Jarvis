import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ActionFailure } from '@jarvis/audio/errors';
import { formatGitChanges } from './context-format.js';

const exec = promisify(execFile);
/** Read-only Git, chosen and hardened like Catch-up's: safe-git where a developer machine provides it, no fsmonitor, no prompts. */
export async function readGit(cwd: string, args: string[]): Promise<string> {
  const options = { cwd, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } };
  const hardened = ['-c', 'core.fsmonitor=false', ...args];
  try { return (await exec('safe-git', hardened, options)).stdout; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return (await exec('git', hardened, options)).stdout; }
}

export const isRepository = (cwd: string) => readGit(cwd, ['rev-parse', '--is-inside-work-tree']).then(() => true, () => false);

/** Uncommitted changes in cwd's repository, as one text attachment: status, the diff against HEAD and untracked names. */
export async function gitChanges(cwd: string): Promise<{ label: string; content: string }> {
  if (!cwd) throw new ActionFailure('Open a folder first.');
  if (!await isRepository(cwd)) throw new ActionFailure('This folder is not a Git repository, or Git is not installed.');
  const status = await readGit(cwd, ['status', '--porcelain=v1', '--branch', '--untracked-files=all']);
  const lines = status.split('\n').filter(Boolean);
  const changed = lines.filter(line => !line.startsWith('##'));
  if (!changed.length) throw new ActionFailure('There are no uncommitted changes.');
  const untracked = changed.filter(line => line.startsWith('?? ')).map(line => line.slice(3));
  const flags = ['--no-color', '--no-ext-diff', '--no-textconv'];
  // A repository without commits has no HEAD: show the staged and unstaged changes instead.
  const diff = await readGit(cwd, ['diff', 'HEAD', ...flags]).catch(async () => `${await readGit(cwd, ['diff', '--cached', ...flags])}${await readGit(cwd, ['diff', ...flags])}`);
  const tracked = lines.filter(line => !line.startsWith('?? ')).slice(0, 200).join('\n');
  return { label: `Git changes (${changed.length} ${changed.length === 1 ? 'file' : 'files'})`, content: formatGitChanges(tracked, diff, untracked) };
}
