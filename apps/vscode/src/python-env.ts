import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { locate } from './agents/locate.js';

const execute = promisify(execFile);
export const pythonIn = (environment: string) => join(environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

/** An isolated Python environment with pinned packages, made with uv when it is installed. Returns its python. */
export async function pythonEnvironment(environment: string, packages: string[], check: string, signal: AbortSignal): Promise<string> {
  const python = pythonIn(environment);
  const options = { signal, timeout: 600_000, maxBuffer: 1_000_000 };
  await mkdir(dirname(environment), { recursive: true });
  let exists = false;
  try {
    await access(python); exists = true;
    await execute(python, ['-c', check], options);
    return python;
  } catch { signal.throwIfAborted(); }
  const uv = await locate('uv', '').catch(() => undefined);
  if (uv) {
    if (!exists) await execute(uv, ['venv', '--python', '3.12', environment], options);
    await execute(uv, ['pip', 'install', '--python', python, ...packages], options);
  } else {
    const systemPython = await locate(process.platform === 'win32' ? 'python.exe' : 'python3', 'Install Python 3.10 to 3.13, or uv, for local voice.');
    if (!exists) await execute(systemPython, ['-m', 'venv', environment], options);
    await execute(python, ['-m', 'pip', 'install', ...packages], options);
  }
  signal.throwIfAborted();
  return python;
}
