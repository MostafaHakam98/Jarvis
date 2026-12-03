import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryRefused, cleanMemoryText, contextPack, memorySection, possibleConflicts, projectMemories, type MemoryRecord } from './memory.js';

const NOW = Date.UTC(2026, 10, 21, 9);
const A = '11111111-1111-4111-8111-111111111111'; const B = '22222222-2222-4222-8222-222222222222';
let count = 0;
const memory = (fields: Partial<MemoryRecord>): MemoryRecord => ({ id: `m${++count}`, project: A, kind: 'decision', text: 'Use sandbox payments until launch',
  source: { kind: 'you', label: 'You' }, createdAt: NOW - 1000 * count, updatedAt: NOW - 1000 * count, ...fields });

test('memory text is tidied, bounded, and credentials are refused rather than stored', () => {
  assert.equal(cleanMemoryText('  Use   sandbox\n payments '), 'Use sandbox payments');
  assert.throws(() => cleanMemoryText('   '), MemoryRefused);
  assert.throws(() => cleanMemoryText('x'.repeat(601)), /under 600/);
  for (const secret of ['token: abcdef123456', 'sk-abcdefghijklmnopqrstuv', 'ghp_abcdefghijklmnopqrstuvwxyz12', '-----BEGIN RSA PRIVATE KEY'])
    assert.throws(() => cleanMemoryText(`Deploy with ${secret}`), /credential/);
});

test('only active memories of the same project reach an agent, cited, ordered and within budget', () => {
  const records = [
    memory({ kind: 'fact', text: 'Staging lives on port 8443' }),
    memory({ kind: 'constraint', text: 'Never push to devel' }),
    memory({ text: 'Old choice', supersededBy: 'm9' }),
    memory({ text: 'Expired choice', expiresAt: NOW - 1 }),
    memory({ project: B, text: 'Another project secret plan' }),
    memory({ kind: 'decision', text: 'Ship the board view', source: { kind: 'receipt', label: 'Claude handoff', receipt: 'a'.repeat(32) } }),
  ];
  const section = memorySection(records, A, NOW);
  assert.equal(section.included.length, 3);
  assert.match(section.lines[1]!, /^- \[M1\] constraint: Never push to devel \(you, 2026-11-21\)$/);
  assert.match(section.lines[2]!, /\[M2\] decision: Ship the board view \(Claude handoff, reported, saved by you/);
  assert.match(section.lines[3]!, /\[M3\] fact: Staging/);
  assert.ok(section.lines.every(line => !/Old choice|Expired|Another project/.test(line)), 'superseded, expired and other projects stay out');
  const tight = memorySection(records, A, NOW, 60);
  assert.equal(tight.included.length, 1);
  assert.equal(tight.omitted, 2);
  const { active, history } = projectMemories(records, A, NOW);
  assert.deepEqual([active.length, history.length], [3, 2]);
});

test('overlapping wording of the same kind is flagged as a possible conflict, never merged', () => {
  const records = [memory({ id: 'x1', text: 'Use sandbox payments until the public launch' }), memory({ id: 'x2', kind: 'fact', text: 'Use sandbox payments until the public launch' })];
  const conflicts = possibleConflicts(records, { id: 'new', project: A, kind: 'decision', text: 'Use live payments at the public launch' }, NOW);
  assert.deepEqual(conflicts.map(item => item.id), ['x1']);
  assert.deepEqual(possibleConflicts(records, { id: 'new', project: A, kind: 'decision', text: 'Rename the board' }, NOW), []);
});

test('a context pack is self-contained Markdown with goal, cited notes, the handoff as a claim and open actions', () => {
  const pack = contextPack({ name: 'Shop', path: '/p/shop', purpose: 'Sell bespoke suits', where: 'main @ abc1234, clean',
    memories: [memory({ text: 'Use sandbox payments until launch' })], handoff: { line: 'Checkout works', source: 'Codex', at: NOW, next: 'Wire payments' },
    actions: [{ kind: 'Next', text: 'Wire payments' }], now: NOW });
  assert.match(pack, /^# Context pack: Shop/);
  assert.match(pack, /## Goal\nSell bespoke suits/);
  assert.match(pack, /\[M1\] decision: Use sandbox payments until launch/);
  assert.match(pack, /## Last handoff \(reported by Codex, 2026-11-21; verify before relying on it\)/);
  assert.match(pack, /## Open actions\n- Next: Wire payments/);
});
