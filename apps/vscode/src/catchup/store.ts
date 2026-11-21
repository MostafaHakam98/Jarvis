import { lock } from 'proper-lockfile';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ActionFailure } from '@jarvis/audio/errors';
import type { Ledger } from './types.js';

/**
 * Catch-up's private ledger: followed projects, explicit acknowledgements, pins/parking and review history. It lives in
 * its own file (never in provider files, archives or recovery journals), is written atomically under a cross-process
 * lock, and is never reset silently: a corrupt ledger is an error the user can see.
 */
export const MAX_REVIEWS = 30;
/** Done ticks beyond this many are forgotten oldest first; their receipts have long been superseded. */
export const MAX_DONE = 400;
const MAX_ORDER = 200;
const id = z.string().uuid();
const seen = z.object({ capturedAt: z.number().finite(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), head: z.string().max(80).optional(), branch: z.string().max(300).optional(),
  dirty: z.array(z.string().max(5000)).max(1000), sessions: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(200) });
const schema = z.object({
  version: z.literal(1), revision: z.number().int().min(0),
  projects: z.array(z.object({ id, path: z.string().min(1).max(4000), name: z.string().min(1).max(120), purpose: z.string().max(600).optional(), addedAt: z.number().finite() })).max(100),
  seen: z.record(id, seen),
  attention: z.record(id, z.object({ pinnedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    parked: z.object({ until: z.enum(['tomorrow', 'week', 'change', 'manual']), at: z.number().finite(), resumeAt: z.number().finite().optional(), fingerprint: z.string().max(64) }).optional() })),
  reviews: z.array(z.object({ at: z.number().finite(), snapshot: z.string().max(80), acknowledged: z.array(id).max(100) })).max(50),
  done: z.record(z.string().regex(/^[a-f0-9]{32}:(?:next|open)$/), z.object({ at: z.number().finite(), project: id })).optional(),
  actionOrder: z.array(z.string().regex(/^[a-f0-9]{32}:(?:next|open)$/)).max(MAX_ORDER).optional(),
  onboarded: z.boolean().optional(),
});
export const emptyLedger = (): Ledger => ({ version: 1, revision: 0, projects: [], seen: {}, attention: {}, reviews: [] });

export class LedgerStore {
  readonly file: string;
  constructor(private readonly directory: string) { this.file = join(directory, 'ledger.json'); }

  async read(): Promise<Ledger> {
    let raw: string;
    try { raw = await readFile(this.file, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyLedger(); throw error; }
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw new ActionFailure(`The Catch-up ledger is damaged (${this.file}). Move it aside to start fresh; nothing was changed.`); }
    const result = schema.safeParse(parsed);
    if (!result.success) throw new ActionFailure(`The Catch-up ledger has an unsupported format (${this.file}). Move it aside to start fresh; nothing was changed.`);
    return result.data as Ledger;
  }

  /** Read, change and write under the lock, so two windows acknowledging at once merge instead of overwriting. */
  async update<T>(change: (ledger: Ledger) => T): Promise<{ ledger: Ledger; result: T }> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const release = await lock(this.directory, { lockfilePath: join(this.directory, 'ledger.lock'), stale: 15_000, update: 5_000, retries: { retries: 20, minTimeout: 25, maxTimeout: 250 }, realpath: false });
    try {
      const ledger = await this.read();
      const result = change(ledger);
      ledger.revision++;
      ledger.reviews = ledger.reviews.slice(-MAX_REVIEWS);
      if (ledger.done && Object.keys(ledger.done).length > MAX_DONE)
        ledger.done = Object.fromEntries(Object.entries(ledger.done).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_DONE));
      if (ledger.actionOrder) ledger.actionOrder = ledger.actionOrder.slice(0, MAX_ORDER);
      const checked = schema.parse(ledger);
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, `${JSON.stringify(checked, null, 2)}\n`, { mode: 0o600 }); await rename(temporary, this.file); }
      finally { await rm(temporary, { force: true }); }
      return { ledger: checked as Ledger, result };
    } finally { await release(); }
  }
}
