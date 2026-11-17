import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionFailure } from '@jarvis/audio/errors';

/** binary covers archives, executables, databases: anything a text editor cannot show. */
export type LocalKind = 'text' | 'image' | 'directory' | 'binary';
/**
 * launches: the OS would run it rather than show it if asked to open it (executable bit, .desktop, .exe, ...).
 * Hosts that open files with the system's default app must reveal these instead, so a click never runs a program.
 */
export interface LocalTarget { path: string; kind: LocalKind; launches: boolean; line?: number }

const IMAGES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico']);
/** Launched rather than shown by Windows Explorer or Linux desktops, whatever their permission bits. */
const LAUNCHED = new Set(['.desktop', '.exe', '.msi', '.bat', '.cmd', '.com', '.ps1', '.vbs', '.lnk', '.scr', '.appimage', '.jar', '.app', '.url']);

/** file:///a/b, /a/b, ~/a, ./a, a/b, with an optional #L12, #L12-L20 or :12[:3] line reference. */
export async function localTarget(raw: string, cwd: string, home = homedir(), platform = process.platform): Promise<LocalTarget> {
  let value = raw.trim();
  let line: number | undefined;
  const fragment = /#L(\d+)(?:C\d+)?(?:-L?\d+)?$/i.exec(value);
  if (fragment) { line = Number(fragment[1]); value = value.slice(0, fragment.index); }
  if (/^file:\/\//i.test(value)) {
    try { value = fileURLToPath(value); } catch { throw new ActionFailure(`Jarvis cannot open ${raw}.`); }
  }
  if (value === '~' || value.startsWith('~/')) value = home + value.slice(1);
  const decoded = (() => { try { return decodeURIComponent(value); } catch { return value; } })();
  const candidates: { path: string; line?: number }[] = [];
  for (const text of new Set([value, decoded])) {
    candidates.push({ path: text, ...(line ? { line } : {}) });
    // src/a.ts:12 or src/a.ts:12:3, unless a file is really named that way (tried first).
    const suffix = /:(\d+)(?::\d+)?$/.exec(text);
    if (suffix) candidates.push({ path: text.slice(0, suffix.index), line: Number(suffix[1]) });
  }
  for (const candidate of candidates) {
    const path = isAbsolute(candidate.path) ? candidate.path : resolve(cwd, candidate.path);
    const info = await stat(path).catch(() => undefined);
    if (!info) continue;
    const at = candidate.line && candidate.line > 0 ? { line: candidate.line } : {};
    if (info.isDirectory()) return { path, kind: 'directory', launches: false };
    const extension = extname(path).toLowerCase();
    const launches = LAUNCHED.has(extension) || (platform !== 'win32' && (info.mode & 0o111) !== 0);
    if (IMAGES.has(extension)) return { path, kind: 'image', launches };
    return { path, kind: await looksLikeText(path) ? 'text' : 'binary', launches, ...at };
  }
  throw new ActionFailure(`Could not find ${raw.trim()}. It may have been moved, or the path is relative to another folder.`);
}

/** Binary files (archives, executables, databases) contain NUL bytes near the start; text files do not. */
async function looksLikeText(path: string): Promise<boolean> {
  const file = await open(path, 'r').catch(() => undefined);
  if (!file) return false;
  try {
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return !buffer.subarray(0, bytesRead).includes(0);
  } finally { await file.close(); }
}
