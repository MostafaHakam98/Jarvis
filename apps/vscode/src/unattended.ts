import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Ask } from './agents/types.js';

/** `git` or `safe-git`, with any global options before the subcommand (`-C <dir>`, `-c key=value`, `--no-pager`). */
const GIT = String.raw`\b(?:safe-)?git(?:\s+(?:-[Cc]\s+\S+|--(?:git-dir|work-tree|namespace)(?:=|\s+)\S+|--[\w-]+(?:=\S+)?|-[a-zA-Z]))*\s+`;
const git = (subcommand: string) => new RegExp(GIT + subcommand, 'i');

/**
 * Unattended Autopilot runs approve the agent's own permission requests, so a run does not stall waiting for your phone.
 * This is the line Jarvis does not cross for you: publishing or merging, history rewrites, privilege, destructive deletes,
 * remote shells, piping downloads into a shell, deployments, and anything outside the repository (temporary folders aside).
 * Returns why a request is refused, or undefined to allow it. The agent sees a refusal and can work around it or report it.
 */
const REFUSE: [RegExp, string][] = [
  [git(String.raw`(?:push|merge|rebase|filter-branch|filter-repo)\b`), 'pushing, merging and history rewrites are yours'],
  [git(String.raw`(?:reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s|restore\s+--source|branch\s+-D|tag\s+-d|stash\s+(?:drop|clear))`), 'it discards work'],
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

/**
 * What an Autopilot's owner allowed beyond the line above. branches: the agent may push feature branches (never by force,
 * never a protected branch, never deleting one), and rebase or merge locally: for roadmaps whose items publish their own
 * branch. Everything else on the list stays refused.
 */
export interface UnattendedAllow { branches?: boolean }
const BRANCH_WORK = git(String.raw`(?:push|merge|rebase)\b`);
const HISTORY_TOOLS = /\bfilter-(?:branch|repo)\b/i;
const PROTECTED_NAMES = 'main|master|devel|develop|development|staging|production|release';
const PROTECTED = new RegExp(`^(?:${PROTECTED_NAMES})$`, 'i');
/** Checking out or creating a protected branch in the same command as branch work would push or merge onto it. */
const ONTO_PROTECTED = git(String.raw`(?:checkout|switch)\s+(?:-\S+\s+)*["']?(?:${PROTECTED_NAMES})["']?(?=\s|$|[;&|])`);
/** The branch checked out in a directory, or undefined when Git cannot tell. */
export function currentBranch(dir: string): string | undefined {
  try { const name = execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); return name && name !== 'HEAD' ? name : undefined; }
  catch { return undefined; }
}
/**
 * Why a push stays refused even when branch work is allowed; undefined for an ordinary feature-branch push. Every push in
 * a compound command is judged; quotes are ignored; a push that names no branch (or HEAD) pushes the current branch.
 */
function pushRefusal(text: string, root: string, branchOf: (dir: string) => string | undefined): string | undefined {
  if (ONTO_PROTECTED.test(text)) return 'protected branches are yours';
  for (const segment of text.split(/;|&&|\|\||\||\n/)) {
    const match = new RegExp(`${GIT}push\\b(.*)`, 'i').exec(segment); if (!match) continue;
    const tokens = match[1]!.replace(/["'`]/g, ' ').split(/\s+/).filter(Boolean);
    const options = tokens.filter(token => token.startsWith('-')); const refspecs = tokens.filter(token => !token.startsWith('-')).slice(1);
    if (options.some(option => /^--(?:force(?:-with-lease|-if-includes)?|mirror|all|tags|prune|delete)(?:=|$)/.test(option) || /^-[a-zA-Z]*[fd][a-zA-Z]*$/.test(option))
      || refspecs.some(refspec => refspec.startsWith('+'))) return 'force pushes, mirror pushes and branch deletions are yours';
    if (refspecs.some(refspec => refspec.startsWith(':'))) return 'deleting a remote branch is yours';
    const targets = refspecs.map(refspec => (refspec.includes(':') ? refspec.slice(refspec.indexOf(':') + 1) : refspec).replace(/^refs\/heads\//, ''));
    if (targets.some(target => PROTECTED.test(target))) return 'protected branches are yours';
    if (!targets.length || targets.some(target => target === 'HEAD' || target === '@')) {
      if (/(?:^|[\s;&|(])cd\s/.test(text)) return 'name the branch to push when the command changes directory';
      const dir = /\s-C\s+(\S+)/.exec(segment.slice(0, match.index + match[0].length - match[1]!.length))?.[1];
      const branch = branchOf(dir ? resolve(root, dir) : root);
      if (!branch) return 'name the branch to push: the current branch could not be read';
      if (PROTECTED.test(branch)) return 'protected branches are yours';
    }
  }
  return undefined;
}

export function unattendedRefusal(ask: Ask, root: string, allow: UnattendedAllow = {}, branchOf: (dir: string) => string | undefined = currentBranch): string | undefined {
  if (ask.kind !== 'permission') return undefined;
  const text = `${ask.title} ${ask.detail ?? ''}`;
  for (const [index, [pattern, reason]] of REFUSE.entries()) {
    if (!pattern.test(text)) continue;
    // Allowed branch work gets past the first rule only.
    if (index === 0 && allow.branches && BRANCH_WORK.test(text) && !HISTORY_TOOLS.test(text)) {
      const refused = pushRefusal(text, root, branchOf); if (refused) return refused;
      continue;
    }
    return reason;
  }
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
