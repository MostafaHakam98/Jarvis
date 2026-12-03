import type { Ask } from './agents/types.js';

/**
 * Unattended Autopilot runs approve the agent's own permission requests, so a run does not stall waiting for your phone.
 * This is the line Jarvis does not cross for you: publishing or merging, history rewrites, privilege, destructive deletes,
 * remote shells, piping downloads into a shell, deployments, and anything outside the repository (temporary folders aside).
 * Returns why a request is refused, or undefined to allow it. The agent sees a refusal and can work around it or report it.
 */
const REFUSE: [RegExp, string][] = [
  [/\b(?:safe-)?git\s+(?:push|merge|rebase|filter-branch|filter-repo)\b/i, 'pushing, merging and history rewrites are yours'],
  [/\b(?:safe-)?git\s+(?:reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s|restore\s+--source|branch\s+-D|tag\s+-d|stash\s+(?:drop|clear))/i, 'it discards work'],
  [/\b(?:safe-)?(?:glab|gh)\s+(?:mr|pr)\s+(?:merge|close)\b|\b(?:glab|gh)\s+(?:release|repo)\s+(?:create|delete|edit)\b/i, 'merge requests and releases are yours'],
  [/\b(?:npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b|\bgem\s+push\b/i, 'publishing is yours'],
  [/\b(?:kubectl|helm|terraform|pulumi|ansible-playbook|eksctl)\b|\bfly\s+deploy\b|\bvercel\b.*--prod|\bheroku\b/i, 'deployments are yours'],
  [/\bsudo\b|\bdoas\b|\bsu\s+-?\b|\bpkexec\b/i, 'it needs elevated privileges'],
  [/\b(?:shutdown|reboot|poweroff|halt|systemctl|mkfs[.\w]*|fdisk|parted)\b|\bdd\s+if=/i, 'it changes the machine, not the repository'],
  [/\brm\s+(?:-[a-z]*\s+)*-[a-z]*r[a-z]*\s+(?:-[a-z]*\s+)*(?:\/(?:\s|$|\*)|~|\$HOME|\.\.(?:\/|\s|$)|\*\s*$)/i, 'it deletes outside the work'],
  [/\b(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?|node)\b/i, 'it runs a downloaded script'],
  [/\b(?:ssh|scp|sftp|rsync\s+[^\s]*@|nc|ncat|telnet)\s/i, 'remote shells and transfers are yours'],
  [/\bchmod\s+(?:-R\s+)?[0-7]*777\b|\bchown\s+-R\b/i, 'it changes permissions broadly'],
  [/\bcrontab\b|(?:~|\$HOME)\/\.(?:bashrc|zshrc|profile|ssh|gitconfig|config\/)/i, 'it changes your account, not the repository'],
];

export function unattendedRefusal(ask: Ask, root: string): string | undefined {
  if (ask.kind !== 'permission') return undefined;
  const text = `${ask.title} ${ask.detail ?? ''}`;
  for (const [pattern, reason] of REFUSE) if (pattern.test(text)) return reason;
  // Absolute paths must stay inside the repository (or a temporary folder).
  const base = root.replace(/\/+$/, '');
  for (const match of text.matchAll(/(?:^|[\s"'=(:])((?:\/[\w.@+-]+)+\/?)/g)) {
    const path = match[1]!;
    if (path === base || path.startsWith(`${base}/`) || /^\/(?:tmp|var\/tmp|dev\/null|dev\/stdout|dev\/stderr)(?:\/|$)/.test(path)) continue;
    if (/^\/(?:usr|bin|opt|etc\/os-release|proc\/cpuinfo)(?:\/|$)/.test(path) && !/\b(?:rm|mv|cp|tee|chmod|chown|ln|install|truncate)\b|>/.test(text)) continue;
    return `it touches ${path}, outside the repository`;
  }
  return undefined;
}
