import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountRegistry } from './agents/accounts.js';
import { LimitBook } from './agents/failover.js';
import { UsageBoardReader, forgetUsage } from './usage-board.js';
import type { Agent } from './agents/types.js';

test('usage reads inactive accounts even when the active login is unavailable; caches and disposes probes', async () => {
  forgetUsage();
  const root = mkdtempSync(join(tmpdir(), 'jarvis-usage-'));
  try {
    const accounts = new AccountRegistry(root);
    const extra = accounts.add('claude', 'Second account'); accounts.signedIn('claude', extra.id, true);
    let reads = 0; let disposed = 0;
    const reader = new UsageBoardReader(accounts, new LimitBook(), (id, account) => ({ id, label: id,
      async connection() { reads++; if (id === 'claude' && account === 'main') throw new Error('Needs sign in'); return { label: account, usage: { windows: [{ label: 'Weekly', usedPercent: 35 }] } }; },
      dispose() { disposed++; },
    } as Agent), () => ({ ready: false, problem: 'Main login unavailable' }));
    const [first] = await Promise.all([reader.read(false), reader.read(false)]);
    assert.equal(reads, 4, 'overlapping panes share in-flight readings');
    assert.equal(disposed, reads);
    const claude = first!.agents.find(agent => agent.agent === 'claude')!;
    assert.match(claude.accounts[0]!.problem!, /sign-in/);
    assert.equal(claude.accounts.find(account => account.id === extra.id)!.windows[0]!.usedPercent, 35);
    await reader.read(false); assert.equal(reads, 4);
    await reader.read(true); assert.equal(reads, 8);
  } finally { forgetUsage(); rmSync(root, { recursive: true, force: true }); }
});
