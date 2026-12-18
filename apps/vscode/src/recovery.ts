import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSync, lockSync } from 'proper-lockfile';
import { z } from 'zod';
import { ActionFailure } from '@jarvis/audio/errors';
import { imageInput } from './attachments.js';
import { currentAgentState } from './agents/types.js';
import { workStoreDirectory } from './workspace-stores.js';

const text = z.string().max(200_000);
const id = z.string().min(1).max(200);
const mode = z.enum(['ask', 'auto', 'full', 'plan']);
const attachment = z.object({ id, label: text, content: text,
  image: z.object({ mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), base64: z.string().max(7_000_000) }).optional(),
});
export const WorkItemSchema = z.object({
  id, text: z.string().max(100_000), attachments: z.array(attachment).max(10), voice: z.boolean(), mode,
  options: z.object({ model: z.string().max(200).optional(), provider: z.string().max(200).optional(), effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']).optional(),
    subagents: z.enum(['auto', 'off']).optional(), skills: z.array(z.object({ id, name: text, description: text, path: text.optional(), scope: text.optional() })).max(100).optional() }),
  continuation: z.boolean().optional(), forced: z.boolean().optional(), request: text.optional(), via: id.optional(), modeCeiling: mode.optional(),
  interrupted: z.boolean().optional(), answered: z.boolean().optional(), editing: z.object({ text: text, attachments: z.array(attachment).max(10) }).optional(),
});
export type WorkItem = z.infer<typeof WorkItemSchema>;
const work = z.preprocess(currentAgentState, z.object({
  version: z.literal(1), workspace: z.string(), pane: z.string(), revision: z.string().uuid(),
  archiveId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), agent: z.enum(['claude', 'codex', 'antigravity']),
  conversation: z.object({ id, title: text }).optional(),
  handoff: z.object({ text, title: text }).optional(),
  queue: z.array(WorkItemSchema).max(11), active: WorkItemSchema.optional(),
}));
/** A saved work record, as RecoveryStore reads it; moving a store validates each record with it. */
export const WorkRecordSchema = work;
export type WorkRecovery = Omit<z.infer<typeof work>, 'version' | 'workspace' | 'pane' | 'revision'>;
export interface WorkJournal { load(): WorkRecovery | undefined; save(value: WorkRecovery): void; dispose?(): void }
export const MAX_RECOVERY_BYTES = 64 * 1024 * 1024;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Host-local work, deliberately separate from portable transcript exports. Atomic, private and bounded. */
export class RecoveryStore implements WorkJournal {
  readonly path: string;
  private revision: string | undefined;
  private loaded = false;
  private blocked = false;
  private disposed = false;
  private releaseRun: (() => void) | undefined;
  constructor(root: string, private readonly workspace: string, private readonly pane: string) {
    this.path = join(workStoreDirectory(root, workspace), `${hash(pane)}.json`);
  }
  private read() {
    try {
      if (statSync(this.path).size > MAX_RECOVERY_BYTES) throw new Error('Saved work exceeds the 64 MB recovery limit.');
      const value = work.parse(JSON.parse(readFileSync(this.path, 'utf8')));
      if (value.workspace !== this.workspace || value.pane !== this.pane) throw new Error('Saved work belongs to another workspace or chat.');
      for (const item of [...value.queue, ...(value.active ? [value.active] : [])]) {
        for (const file of [...item.attachments, ...(item.editing?.attachments ?? [])]) if (file.image) imageInput(file.image.base64, file.image.mimeType);
      }
      const ids = [...value.queue.map(item => item.id), ...(value.active ? [value.active.id] : [])];
      if (new Set(ids).size !== ids.length) throw new Error('Saved work contains duplicate request IDs.');
      return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  }
  load(): WorkRecovery | undefined {
    try {
      if (!this.releaseRun && checkSync(this.path + '.execution', { realpath: false })) throw new Error('This chat still has a live execution owner.');
      const value = this.read(); this.revision = value?.revision; this.loaded = true;
      return value;
    } catch (error) {
      this.blocked = true;
      throw new ActionFailure(`Saved work could not be opened: ${error instanceof Error ? error.message : String(error)} It has been preserved at ${this.path}. Close other owners first; after a crash wait for the short execution lease to expire, then reopen. Repair or move damaged data only while Jarvis is closed.`);
    }
  }
  save(value: WorkRecovery) {
    if (this.disposed) throw new ActionFailure('This work journal is closed.');
    if (this.blocked) throw new ActionFailure(`Work recovery is blocked. Preserve and repair ${this.path}, then reopen this project.`);
    if (!this.loaded) this.load();
    const revision = randomUUID();
    const bytes = JSON.stringify(work.parse({ ...value, version: 1, workspace: this.workspace, pane: this.pane, revision }));
    if (Buffer.byteLength(bytes) > MAX_RECOVERY_BYTES) throw new ActionFailure('This chat exceeds the 64 MB saved-work limit. Remove queued attachments or requests first.');
    const directory = join(this.path, '..');
    let release: (() => void) | undefined;
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      release = lockSync(this.path, { realpath: false });
      if (!this.releaseRun && checkSync(this.path + '.execution', { realpath: false })) throw new Error('Another Jarvis window is still executing this chat. Close it before recovering work.');
      // A second window with the same profile must not execute a stale copy of recovered work.
      if (this.read()?.revision !== this.revision) throw new Error('Another Jarvis window changed this chat. Close this copy and reopen the project.');
      if (value.active && !this.releaseRun) this.releaseRun = lockSync(this.path + '.execution', { realpath: false });
      const fd = openSync(temporary, 'wx', 0o600);
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.path); this.revision = revision;
      if (!value.active) { this.releaseRun?.(); this.releaseRun = undefined; }
    } catch (error) {
      throw new ActionFailure(`Could not save work; execution is paused. ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      try { unlinkSync(temporary); } catch { /* Renamed, or the write never started. */ }
      release?.();
    }
  }
  dispose() { this.disposed = true; const release = this.releaseRun; this.releaseRun = undefined; release?.(); }
}
