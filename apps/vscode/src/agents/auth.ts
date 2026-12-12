import { spawn } from 'node:child_process';
import { childEnv } from './env.js';
import { ActionFailure } from '@jarvis/audio/errors';
import type { AccountAction } from './types.js';
import type { Launch } from './locate.js';

/** Only provider-owned HTTPS sign-in links may leave an authentication process. Never forward its raw output. */
export function loginLink(output: string): string | undefined {
  for (const match of output.matchAll(/https:\/\/[^\s<>"\x1b]+/g)) {
    try {
      const url = new URL(match[0]);
      if (['claude.ai', 'platform.claude.com', 'console.anthropic.com', 'accounts.google.com', 'auth.openai.com'].includes(url.hostname)
        && !url.username && !url.password) return url.href;
    } catch { /* Incomplete output chunk. */ }
  }
  return undefined;
}

/** account: the environment of the account to change (its CLI home variable), empty for the CLI's main login. */
export async function authCommand(launch: Launch, args: string[], action?: AccountAction, account: Record<string, string> = {}): Promise<void> {
  action?.signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const env = { ...childEnv(account) }; delete env.CLAUDECODE;
    const child = spawn(launch.file, [...launch.args, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = ''; let lastLink = '';
    const abort = () => { child.kill(); reject(new ActionFailure('Sign-in cancelled.')); };
    const timer = setTimeout(() => { child.kill(); reject(new ActionFailure('Sign-in timed out. Try again.')); }, 5 * 60_000);
    action?.signal.addEventListener('abort', abort, { once: true });
    const data = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-16_000);
      const url = loginLink(output);
      if (url && url !== lastLink) { lastLink = url; action?.link(url); }
    };
    child.stdout.on('data', data); child.stderr.on('data', data);
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer); action?.signal.removeEventListener('abort', abort);
      if (code === 0) resolve(); else reject(new ActionFailure('The agent could not complete the account change. Try again or check its CLI installation.'));
    });
  });
}
