import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, readFile, realpath, stat, lstat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { findHandoffs, lastHandoff } from './handoff.js';
import { digest } from './reduce.js';
import type { Commit, CoverageRow, DirtyFile, GitEvidence, ProjectObservation, SessionEvidence, SessionSource, Suggestion } from './types.js';

/**
 * Bounded, read-only evidence collection for Catch-up. Nothing here runs a test, a build or a command suggested by a
 * transcript; Git is only read, with optional locks disabled. Native transcripts are read at their head (identity)
 * and tail (latest exchange) only, so a long session costs the same as a short one.
 */
export const LIMITS = { receiptsPerSession: 12, receiptScanBytes: 64 * 1024 * 1024, totalScanBytes: 384 * 1024 * 1024, sessionsPerSource: 6, headBytes: 64 * 1024, titleBytes: 2 * 1024 * 1024, tailBytes: 3 * 1024 * 1024, archiveBytes: 20 * 1024 * 1024,
  totalBytes: 96 * 1024 * 1024, codexFiles: 500, claudeDirs: 60, dirtyFiles: 200, dirtyBytes: 32 * 1024 * 1024, excerpt: 1200 };
const exec = promisify(execFile);
const SMOKE = /^jarvis-(?:workspace|smoke|test)-/;
export const isSmoke = (path: string) => path.split(/[\\/]/).some(part => SMOKE.test(part));
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

export function redact(text: string): string {
  return text.replace(/\b(?:sk-|ghp_|gho_|glpat-|xox[baprs]-|AKIA)[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/((?:token|password|passwd|api[_-]?key|secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
    .replace(/(\w+:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[redacted]@');
}
const excerpt = (text: string | undefined) => text?.trim() ? redact(text.trim().slice(0, LIMITS.excerpt)) : undefined;
/** The reply without its receipt, so the excerpt says what the agent wrote rather than repeating the handoff. */
export const withoutHandoff = (value: string) => { const match = findHandoffs(value).at(-1); return match ? value.slice(0, match.start).replace(/\n\s*(?:---|\*\*\*|___)\s*$/, '').trimEnd() : value; };

async function git(cwd: string, args: string[]) {
  const options = { cwd, timeout: 8_000, maxBuffer: 4_000_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }, encoding: 'buffer' as const };
  // Followed folders are not necessarily trusted workspaces: a repository's own config could name an fsmonitor
  // command that "git status" would run. Disable it for every read.
  const hardened = ['-c', 'core.fsmonitor=false', ...args];
  // Developer machines may provide safe-git (a guarded wrapper); everyone else has Git.
  try { return (await exec('safe-git', hardened, options)).stdout; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return (await exec('git', hardened, options)).stdout; }
}
const text = async (cwd: string, args: string[]) => (await git(cwd, args)).toString('utf8').trim();
const commits = (raw: string): Commit[] => raw.split('\n').filter(Boolean).map(line => { const [hash, date, subject] = line.split('\u001f'); return { hash: hash!, date: date!, subject: redact(subject ?? '') }; });

/** HEAD of a repository right now, for the re-check before a resumed task. */
export async function currentHead(path: string): Promise<string | undefined> {
  try { return await text(path, ['rev-parse', '--verify', 'HEAD']); } catch { return undefined; }
}

export async function gitEvidence(path: string, previousHead?: string): Promise<{ git: GitEvidence; problems: string[] }> {
  const problems: string[] = [];
  const branch = await text(path, ['branch', '--show-current']) || '(detached)';
  const head = await currentHead(path);
  const raw = await git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const parts = raw.toString('utf8').split('\0');
  const dirty: DirtyFile[] = [];
  let bytes = 0;
  for (let index = 0; index < parts.length && parts[index]; index++) {
    const row = parts[index]!; const status = row.slice(0, 2); const name = row.slice(3);
    if (/[RC]/.test(status)) index++; // The original path of a rename follows.
    if (dirty.length >= LIMITS.dirtyFiles) { problems.push(`More than ${LIMITS.dirtyFiles} changed files; later ones are not fingerprinted.`); break; }
    const file = join(path, name);
    let content = 'absent';
    try {
      const info = await lstat(file);
      if (info.isSymbolicLink()) content = 'symlink';
      else if (info.isDirectory()) content = 'directory';
      else if (info.isFile()) {
        bytes += info.size;
        if (info.size > LIMITS.archiveBytes || bytes > LIMITS.dirtyBytes) { content = `size:${info.size}:${info.mtimeMs}`; }
        else content = sha(await readFile(file));
      }
    } catch { content = 'unreadable'; }
    dirty.push({ path: name, status, content });
  }
  let recent: Commit[] = [];
  let since: Commit[] | undefined; let sinceTruncated = false;
  if (head) {
    recent = commits(await text(path, ['log', '-5', '--format=%h%x1f%cs%x1f%s']));
    if (previousHead && previousHead !== head) {
      try {
        await git(path, ['merge-base', '--is-ancestor', previousHead, head]);
        since = commits(await text(path, ['log', '-21', '--format=%h%x1f%cs%x1f%s', `${previousHead}..${head}`]));
        if (since.length > 20) { since = since.slice(0, 20); sinceTruncated = true; }
      } catch { since = undefined; }
    }
  }
  let upstream: GitEvidence['upstream'];
  try {
    const [ahead, behind] = (await text(path, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])).split(/\s+/).map(Number);
    if (Number.isFinite(ahead) && Number.isFinite(behind)) upstream = { ahead: ahead!, behind: behind! };
  } catch { /* No upstream configured. */ }
  return { git: { branch, ...(head ? { head } : {}), dirty, commits: recent, ...(upstream ? { upstream } : {}), ...(since ? { since, sinceTruncated } : {}) }, problems };
}

/** First and last bytes of a file. The tail starts at a line boundary. */
async function edges(file: string, size: number): Promise<{ head: string; tail: string; read: number }> {
  const handle = await open(file, 'r');
  try {
    const headLength = Math.min(size, LIMITS.headBytes);
    const head = Buffer.alloc(headLength); await handle.read(head, 0, headLength, 0);
    if (size <= LIMITS.tailBytes) { const all = Buffer.alloc(size); await handle.read(all, 0, size, 0); const value = all.toString('utf8'); return { head: value, tail: value, read: size }; }
    const tail = Buffer.alloc(LIMITS.tailBytes); await handle.read(tail, 0, LIMITS.tailBytes, size - LIMITS.tailBytes);
    const value = tail.toString('utf8');
    return { head: head.toString('utf8'), tail: value.slice(value.indexOf('\n') + 1), read: headLength + LIMITS.tailBytes };
  } finally { await handle.close(); }
}
async function prefix(file: string, bytes: number) {
  const handle = await open(file, 'r');
  try { const buffer = Buffer.alloc(bytes); const { bytesRead } = await handle.read(buffer, 0, bytes, 0); return buffer.subarray(0, bytesRead).toString('utf8'); }
  finally { await handle.close(); }
}
const records = (chunk: string) => chunk.split('\n').flatMap(line => { if (!line.trim()) return []; try { const row = JSON.parse(line); return row && typeof row === 'object' ? [row as Record<string, any>] : []; } catch { return []; } });
const prose = (content: unknown, allowed: string[]) => typeof content === 'string' ? content : Array.isArray(content)
  ? content.filter(part => part && allowed.includes(part.type) && typeof part.text === 'string').map(part => part.text).join('\n') : '';
/** Instruction scaffolding a CLI injects as a "user" message is not the user's request. */
const scaffolding = (value: string) => /^\s*(?:<|#\s*AGENTS\.md|Caveat:|\[Request interrupted)/.test(value) || value.includes('<environment_context>');

type Handoff = NonNullable<ReturnType<typeof lastHandoff>>;
interface NativeRead { cwd?: string; id?: string; title?: string; ask?: string; reply?: string; handoff?: Handoff; receipts?: { handoff: Handoff; at?: number }[]; promptsAfter?: number }
const stamp = (value: unknown) => { const time = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isFinite(time) ? time : undefined; };
/**
 * Every receipt in order, and how many of your prompts followed the last one. A later prompt never erases an earlier
 * receipt; it makes it older, and the card says so.
 */
class ReceiptTrail {
  readonly receipts: { handoff: Handoff; at?: number }[] = [];
  promptsAfter = 0;
  reply(text: string, at?: number) {
    const found = findHandoffs(text);
    for (const match of found) this.receipts.push({ handoff: match.handoff, ...(at ? { at } : {}) });
    if (found.length) this.promptsAfter = 0;
    if (this.receipts.length > LIMITS.receiptsPerSession) this.receipts.splice(0, this.receipts.length - LIMITS.receiptsPerSession);
  }
  prompt() { if (this.receipts.length) this.promptsAfter++; }
}
export function parseNative(kind: 'claude' | 'codex', head: string, tail: string): NativeRead {
  const result: NativeRead = {};
  const firstAsk = (rows: Record<string, any>[]) => {
    for (const row of rows) {
      const value = kind === 'codex' ? (row.type === 'event_msg' && row.payload?.type === 'user_message' ? row.payload.message : row.type === 'response_item' && row.payload?.role === 'user' ? prose(row.payload.content, ['input_text']) : '')
        : row.type === 'user' && !row.isMeta && !row.isSidechain ? prose(row.message?.content, ['text']) : '';
      if (typeof value === 'string' && value.trim() && !scaffolding(value)) return value;
    }
    return undefined;
  };
  const headRows = records(head);
  for (const row of headRows) {
    if (kind === 'codex' && row.type === 'session_meta') { result.cwd ??= row.payload?.cwd; result.id ??= row.payload?.id; }
    if (kind === 'claude') { if (typeof row.cwd === 'string') result.cwd ??= row.cwd; if (typeof row.sessionId === 'string') result.id ??= row.sessionId; }
  }
  const title = firstAsk(headRows);
  if (title) result.title = redact(title.replace(/\s+/g, ' ').slice(0, 120));
  const tailRows = records(tail);
  const replies: string[] = [];
  const trail = new ReceiptTrail();
  let ask: string | undefined;
  for (const row of tailRows) {
    if (kind === 'claude') {
      if (typeof row.sessionId === 'string') result.id ??= row.sessionId; if (typeof row.cwd === 'string') result.cwd ??= row.cwd;
      if (row.isSidechain || row.isMeta || row.parent_tool_use_id) continue;
      if (row.type === 'assistant') { const value = prose(row.message?.content, ['text']); if (value.trim()) { replies.push(value); trail.reply(value, stamp(row.timestamp)); } }
      if (row.type === 'user') { const value = prose(row.message?.content, ['text']); if (value.trim() && !scaffolding(value)) { ask = value; trail.prompt(); } }
    } else {
      const payload = row.payload ?? {};
      if (row.type === 'response_item' && payload.type === 'message' && payload.role === 'assistant' && payload.phase !== 'commentary' && !['analysis', 'commentary'].includes(payload.channel)) {
        const value = prose(payload.content, ['output_text', 'text']); if (value.trim()) { replies.push(value); trail.reply(value, stamp(row.timestamp)); }
      }
      if (row.type === 'event_msg' && payload.type === 'user_message' && typeof payload.message === 'string' && payload.message.trim() && !scaffolding(payload.message)) { ask = payload.message; trail.prompt(); }
    }
  }
  if (trail.receipts.length) { result.handoff = trail.receipts.at(-1)!.handoff; result.receipts = trail.receipts; result.promptsAfter = trail.promptsAfter; }
  const reply = excerpt(replies.length ? withoutHandoff(replies.at(-1)!) : undefined);
  if (reply) result.reply = reply;
  const request = excerpt(ask);
  if (request) result.ask = request;
  return result;
}

const resolveSafe = async (path: string) => { try { return await realpath(path); } catch { return path; } };
const fingerprintOf = (session: Pick<SessionEvidence, 'provider' | 'id' | 'handoff' | 'reply' | 'ask'>) => digest([session.provider, session.id, session.handoff ?? null, session.reply ?? null, session.ask ?? null]);
/** The same receipt has the same key in a Jarvis archive and in the provider's own transcript. */
export const receiptKey = (provider: string, session: string, handoff: Handoff) => digest([provider, session, handoff.changed, handoff.next, handoff.open]).slice(0, 32);
const keyed = (provider: string, session: string, receipts: { handoff: Handoff; at?: number }[] | undefined) =>
  (receipts ?? []).map(item => ({ ...item, key: receiptKey(provider, session, item.handoff) }));

interface Budget { bytes: number; scan?: number }
/**
 * Receipts can sit far from the end of a long conversation (pasted screenshots make transcripts large), so the tail
 * alone loses them. Stream the whole file once, parsing only lines that can hold a receipt or a real prompt.
 */
export async function scanReceipts(kind: 'claude' | 'codex', path: string): Promise<{ receipts: { handoff: Handoff; at?: number }[]; promptsAfter: number }> {
  const trail = new ReceiptTrail();
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8', end: LIMITS.receiptScanBytes }), crlfDelay: Infinity });
  for await (const line of lines) {
    const prompt = kind === 'claude' ? line.includes('"type":"user"') && !line.includes('"tool_result"') : line.includes('"user_message"');
    if (!prompt && !line.includes('andoff')) continue;
    let row: Record<string, any>;
    try { row = JSON.parse(line); } catch { continue; }
    if (kind === 'claude') {
      if (row.isSidechain || row.isMeta || row.parent_tool_use_id) continue;
      if (row.type === 'assistant') { const value = prose(row.message?.content, ['text']); if (value) trail.reply(value, stamp(row.timestamp)); }
      else if (row.type === 'user') { const value = prose(row.message?.content, ['text']); if (value.trim() && !scaffolding(value)) trail.prompt(); }
    } else {
      const payload = row.payload ?? {};
      if (row.type === 'response_item' && payload.type === 'message' && payload.role === 'assistant' && payload.phase !== 'commentary' && !['analysis', 'commentary'].includes(payload.channel)) trail.reply(prose(payload.content, ['output_text', 'text']), stamp(row.timestamp));
      else if (row.type === 'event_msg' && payload.type === 'user_message' && typeof payload.message === 'string' && payload.message.trim() && !scaffolding(payload.message)) trail.prompt();
    }
  }
  return { receipts: trail.receipts, promptsAfter: trail.promptsAfter };
}
async function newestFiles(folder: string, suffix: string, since: number, limit: number) {
  let names: string[];
  try { names = await readdir(folder); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const files = await Promise.all(names.filter(name => name.endsWith(suffix)).map(async name => {
    const path = join(folder, name);
    try { const info = await lstat(path); return info.isFile() && info.mtimeMs >= since ? { path, mtime: info.mtimeMs, size: info.size } : undefined; } catch { return undefined; }
  }));
  return files.filter((file): file is NonNullable<typeof file> => !!file).sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}

/** Jarvis keeps one directory per workspace, keyed by the workspace path's SHA-256, so no scan is needed. */
export async function jarvisSessions(root: string, project: string, since: number, budget: Budget, problems: string[]): Promise<SessionEvidence[]> {
  const sessions: SessionEvidence[] = [];
  for (const file of await newestFiles(join(root, sha(project)), '.json', since, LIMITS.sessionsPerSource)) {
    if (file.size > LIMITS.archiveBytes || budget.bytes + file.size > LIMITS.totalBytes) { problems.push(`Skipped a large Jarvis chat archive (${Math.round(file.size / 1e6)} MB).`); continue; }
    budget.bytes += file.size;
    try {
      const data = JSON.parse(await readFile(file.path, 'utf8'));
      if (data?.format !== 'jarvis-chat' || data.version !== 1 || !Array.isArray(data.entries)) { problems.push('A Jarvis chat archive has an unsupported format.'); continue; }
      const assistant = data.entries.filter((item: any) => item?.kind === 'assistant' && !item.workerId && !item.history && typeof item.text === 'string').map((item: any) => item.text as string);
      const user = data.entries.filter((item: any) => item?.kind === 'user' && !item.history && typeof item.text === 'string').map((item: any) => item.text as string);
      // An empty chat ("New conversation" with no messages) is not evidence of anything.
      if (!assistant.length && !user.length) continue;
      // Archive entries carry no times; order is what matters, and the last reply is as new as the archive.
      const trail = new ReceiptTrail();
      for (const item of data.entries) {
        if (item?.history || typeof item?.text !== 'string') continue;
        if (item.kind === 'assistant' && !item.workerId) trail.reply(item.text);
        if (item.kind === 'user') trail.prompt();
      }
      const handoff = trail.receipts.at(-1)?.handoff;
      const reply = assistant.length ? withoutHandoff(assistant.at(-1)!) : undefined;
      const provider = String(data.agent ?? 'unknown'); const id = String(data.conversation?.id ?? data.id);
      const base = { provider, id, title: redact(String(data.title ?? '').slice(0, 120)),
        ...(excerpt(user.at(-1)) ? { ask: excerpt(user.at(-1))! } : {}), ...(excerpt(reply) ? { reply: excerpt(reply)! } : {}), ...(handoff ? { handoff } : {}) };
      sessions.push({ ...base, source: 'jarvis', path: file.path, modifiedAt: Math.min(file.mtime, Number(data.updatedAt) || file.mtime), aliases: [], archiveId: String(data.id), fingerprint: fingerprintOf(base),
        receipts: keyed(provider, id, trail.receipts), promptsAfter: trail.promptsAfter });
    } catch { problems.push('A Jarvis chat archive could not be read.'); }
  }
  return sessions;
}

async function nativeSession(kind: 'claude' | 'codex', file: { path: string; mtime: number; size: number }, budget: Budget, problems: string[]): Promise<(SessionEvidence & { cwd?: string }) | undefined> {
  const cost = Math.min(file.size, LIMITS.headBytes + LIMITS.tailBytes);
  if (budget.bytes + cost > LIMITS.totalBytes) { problems.push(`Read budget reached; an older ${kind === 'claude' ? 'Claude' : 'Codex'} session was skipped.`); return undefined; }
  try {
    const { head, tail, read } = await edges(file.path, file.size);
    budget.bytes += read;
    const parsed = parseNative(kind, head, tail);
    // A first message with a pasted image can outgrow the head; read further once, still bounded.
    if (!parsed.title && file.size > LIMITS.headBytes && budget.bytes + LIMITS.titleBytes <= LIMITS.totalBytes) {
      const longer = await prefix(file.path, Math.min(file.size, LIMITS.titleBytes));
      budget.bytes += longer.length;
      const title = parseNative(kind, longer, '').title;
      if (title) parsed.title = title;
    }
    if (!parsed.id) return undefined;
    // The tail covers short files completely. Longer ones get a full, streamed receipt scan within its own budget.
    if (file.size > LIMITS.tailBytes) {
      const cost = Math.min(file.size, LIMITS.receiptScanBytes);
      if ((budget.scan ?? 0) + cost <= LIMITS.totalScanBytes) {
        budget.scan = (budget.scan ?? 0) + cost;
        const scanned = await scanReceipts(kind, file.path);
        if (scanned.receipts.length) { parsed.receipts = scanned.receipts; parsed.handoff = scanned.receipts.at(-1)!.handoff; parsed.promptsAfter = scanned.promptsAfter; }
        if (file.size > LIMITS.receiptScanBytes) problems.push(`A ${kind === 'claude' ? 'Claude' : 'Codex'} conversation is longer than ${LIMITS.receiptScanBytes / 1048576} MB; receipts after that point were not read.`);
      } else problems.push('Receipt scan budget reached; older long conversations show only their latest exchange.');
    }
    const base = { provider: kind, id: parsed.id, ...(parsed.title ? { title: parsed.title } : {}), ...(parsed.ask ? { ask: parsed.ask } : {}), ...(parsed.reply ? { reply: parsed.reply } : {}), ...(parsed.handoff ? { handoff: parsed.handoff } : {}) };
    return { ...base, source: kind, path: file.path, modifiedAt: file.mtime, aliases: [], fingerprint: fingerprintOf(base), receipts: keyed(kind, parsed.id, parsed.receipts), promptsAfter: parsed.promptsAfter ?? 0,
      ...(parsed.cwd ? { cwd: parsed.cwd } : {}) };
  } catch { problems.push(`A ${kind === 'claude' ? 'Claude' : 'Codex'} session could not be read.`); return undefined; }
}

/** Claude stores sessions under projects/<the cwd with every non-alphanumeric character replaced by "-">. */
export const claudeFolder = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-');
async function claudeSessions(root: string, project: string, since: number, budget: Budget, problems: string[]): Promise<SessionEvidence[]> {
  const found: SessionEvidence[] = [];
  for (const file of await newestFiles(join(root, 'projects', claudeFolder(project)), '.jsonl', since, LIMITS.sessionsPerSource)) {
    const session = await nativeSession('claude', file, budget, problems);
    // The folder name is lossy (a.b and a-b collide), so the recorded cwd decides.
    if (session && (!session.cwd || await resolveSafe(session.cwd) === project)) { const { cwd: _cwd, ...rest } = session; found.push(rest); }
  }
  return found;
}

/** Codex rollouts are filed by date, so recent ones are indexed once per review and shared by every project. */
export async function codexIndex(root: string, now: number, days: number, problems: string[]): Promise<{ cwd: string; file: { path: string; mtime: number; size: number } }[]> {
  const since = now - days * 86_400_000;
  const index: { cwd: string; file: { path: string; mtime: number; size: number } }[] = [];
  let files = 0;
  for (let day = 0; day <= days && files < LIMITS.codexFiles; day++) {
    const date = new Date(now - day * 86_400_000);
    const folder = join(root, 'sessions', String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'));
    for (const file of await newestFiles(folder, '.jsonl', since, LIMITS.codexFiles - files)) {
      files++;
      try {
        const handle = await open(file.path, 'r');
        try {
          const buffer = Buffer.alloc(Math.min(file.size, 16 * 1024)); await handle.read(buffer, 0, buffer.length, 0);
          const meta = records(buffer.toString('utf8')).find(row => row.type === 'session_meta');
          if (typeof meta?.payload?.cwd === 'string') index.push({ cwd: await resolveSafe(meta.payload.cwd), file });
        } finally { await handle.close(); }
      } catch { problems.push('A Codex session index entry could not be read.'); }
    }
  }
  if (files >= LIMITS.codexFiles) problems.push(`Only the newest ${LIMITS.codexFiles} Codex sessions were indexed.`);
  return index;
}

export interface CollectOptions {
  now: number; days: number; archiveRoot: string; claudeRoot: string; codexRoot: string;
  previousHeads?: Record<string, string | undefined>;
  live?: (path: string) => { waiting: number; busy: number } | undefined;
}
/** Collect every followed project. A failing source affects that source's coverage, never the rest of the review. */
export async function collect(projects: { id: string; path: string }[], options: CollectOptions): Promise<{ observations: ProjectObservation[]; coverage: CoverageRow[] }> {
  const since = options.now - options.days * 86_400_000;
  const budget: Budget = { bytes: 0 };
  const sourceProblems: Record<SessionSource | 'git', string[]> = { git: [], jarvis: [], claude: [], codex: [] };
  const available = { jarvis: await exists(options.archiveRoot), claude: await exists(join(options.claudeRoot, 'projects')), codex: await exists(join(options.codexRoot, 'sessions')) };
  const codex = available.codex ? await codexIndex(options.codexRoot, options.now, options.days, sourceProblems.codex) : [];
  const observations: ProjectObservation[] = [];
  for (const project of projects) {
    const problems: string[] = [];
    const observation: ProjectObservation = { id: project.id, path: project.path, sessions: [], problems };
    if (!await exists(project.path)) { problems.push('The folder is not available on this computer.'); observations.push(observation); continue; }
    try { const { git, problems: gitProblems } = await gitEvidence(project.path, options.previousHeads?.[project.id]); observation.git = git; problems.push(...gitProblems); }
    catch (error) { problems.push(gitFailure(error)); sourceProblems.git.push(project.path); }
    const sessions: SessionEvidence[] = [];
    if (available.jarvis) sessions.push(...await jarvisSessions(options.archiveRoot, project.path, since, budget, sourceProblems.jarvis));
    if (available.claude) sessions.push(...await claudeSessions(options.claudeRoot, project.path, since, budget, sourceProblems.claude));
    const rollouts = codex.filter(item => item.cwd === project.path).sort((a, b) => b.file.mtime - a.file.mtime).slice(0, LIMITS.sessionsPerSource);
    for (const item of rollouts) { const session = await nativeSession('codex', item.file, budget, sourceProblems.codex); if (session) { const { cwd: _cwd, ...rest } = session; sessions.push(rest); } }
    // One conversation, many copies: a Jarvis archive and the provider's own transcript share the provider session id.
    for (const session of sessions.sort((a, b) => b.modifiedAt - a.modifiedAt)) {
      const twin = observation.sessions.find(item => item.provider === session.provider && item.id === session.id);
      if (twin) { twin.aliases.push(session.path); if (session.archiveId) twin.archiveId ??= session.archiveId; }
      else observation.sessions.push(session);
    }
    const live = options.live?.(project.path);
    if (live && (live.waiting || live.busy)) observation.live = live;
    observations.push(observation);
  }
  const row = (source: string, ok: boolean, problems: string[], detail: string): CoverageRow =>
    ({ source, status: !ok ? 'unavailable' : problems.length ? 'partial' : 'ok', detail: !ok ? `${source} not found on this computer.` : problems.length ? [...new Set(problems)].slice(0, 3).join(' ') : detail });
  return { observations, coverage: [
    row('Git', true, sourceProblems.git.length ? [`Could not read ${sourceProblems.git.length} ${sourceProblems.git.length === 1 ? 'repository' : 'repositories'}.`] : [], 'Read-only status and history for each followed folder.'),
    row('Jarvis chats', available.jarvis, sourceProblems.jarvis, 'Chats saved by this Jarvis installation.'),
    row('Claude sessions', available.claude, sourceProblems.claude, `Claude Code sessions from the last ${options.days} days.`),
    row('Codex sessions', available.codex, sourceProblems.codex, `Codex sessions from the last ${options.days} days.`),
  ] };
}
const gitFailure = (error: unknown) => {
  const message = error instanceof Error ? ((error as { stderr?: Buffer }).stderr?.toString('utf8').trim() || error.message) : String(error);
  return /not a git repository/i.test(message) ? 'Not a Git repository; only conversations are tracked.' : `Git could not be read: ${redact(message).slice(0, 160)}`;
};
async function exists(path: string) { try { await stat(path); return true; } catch { return false; } }

/**
 * Folders you worked in recently, offered once when choosing what to follow. Nothing is followed automatically, and
 * smoke-test folders are never offered.
 */
export async function suggestions(options: Pick<CollectOptions, 'now' | 'days' | 'claudeRoot' | 'codexRoot'> & { home?: string }, followed: Set<string>): Promise<Suggestion[]> {
  const since = options.now - options.days * 86_400_000;
  const found = new Map<string, Suggestion>();
  const home = await resolveSafe(options.home ?? homedir());
  const offer = async (cwd: string | undefined, lastAt: number, source: Suggestion['source']) => {
    if (!cwd || isSmoke(cwd)) return;
    const path = await resolveSafe(cwd);
    // A home folder or filesystem root is where a session started, not a project.
    if (path === home || path === dirname(path) || followed.has(path) || !await exists(path)) return;
    const existing = found.get(path);
    if (!existing || existing.lastAt < lastAt) found.set(path, { path, name: basename(path) || path, lastAt, source });
  };
  for (const item of await codexIndex(options.codexRoot, options.now, options.days, [])) await offer(item.cwd, item.file.mtime, 'codex');
  try {
    const root = join(options.claudeRoot, 'projects');
    const folders = (await Promise.all((await readdir(root)).filter(name => !SMOKE.test(name.replace(/^-tmp-/, ''))).map(async name => {
      try { const info = await stat(join(root, name)); return info.isDirectory() && info.mtimeMs >= since ? { name, mtime: info.mtimeMs } : undefined; } catch { return undefined; }
    }))).filter((item): item is { name: string; mtime: number } => !!item).sort((a, b) => b.mtime - a.mtime).slice(0, LIMITS.claudeDirs);
    for (const folder of folders) {
      const [file] = await newestFiles(join(root, folder.name), '.jsonl', since, 1);
      if (!file) continue;
      const handle = await open(file.path, 'r');
      try {
        const buffer = Buffer.alloc(Math.min(file.size, LIMITS.headBytes)); await handle.read(buffer, 0, buffer.length, 0);
        await offer(records(buffer.toString('utf8')).find(row => typeof row.cwd === 'string')?.cwd, file.mtime, 'claude');
      } finally { await handle.close(); }
    }
  } catch { /* No Claude history on this computer. */ }
  return [...found.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, 12);
}
