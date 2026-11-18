import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Entry } from './chat.js';
import { agentTree, visibleEntries } from './transcript-view.js';

const turn: Entry[] = [
  { kind: 'user', id: 'u', text: 'Fix it', attachments: [] },
  { kind: 'assistant', id: 'progress', text: 'Checking…' },
  { kind: 'thinking', id: 'thinking', text: 'Investigating' },
  { kind: 'tool', id: 'tool', title: 'Run', status: 'done' },
  { kind: 'assistant', id: 'final', text: 'Fixed.' },
  { kind: 'done', id: 'done', text: 'Done in 2s' },
];
const ids = (entries: Entry[]) => entries.map(entry => entry.id);
test('final-only projects completed turns without altering the full transcript', () => {
  assert.deepEqual(ids(visibleEntries(turn, true, false)), ['u', 'final']);
  assert.deepEqual(visibleEntries(turn, false, false), turn);
  assert.deepEqual(visibleEntries(turn, true, true), turn);
  assert.equal(turn.length, 6);
  assert.deepEqual(ids(visibleEntries([...turn, { kind: 'user', id: 'u2', text: 'Next', attachments: [] }, { kind: 'thinking', id: 'live', text: '' }], true, true)), ['u', 'final', 'u2', 'live']);
});
test('failed, stopped, incomplete, approval-pending and answerless turns retain their work', () => {
  const additions: Entry[][] = [
    [{ kind: 'notice', id: 'err', text: 'Error', tone: 'error' }],
    [{ kind: 'notice', id: 'stop', text: 'Stopped.', tone: 'info' }],
    [{ kind: 'ask', id: 'ask', state: 'pending', ask: { kind: 'permission', title: 'Run?', canAlways: false } }],
    [{ kind: 'assistant', id: 'unfinished', text: 'Still working…' }],
  ];
  for (const extra of additions) assert.deepEqual(visibleEntries([...turn, ...extra], true, false), [...turn, ...extra]);
  assert.deepEqual(visibleEntries(turn.slice(0, 4), true, false), turn.slice(0, 4));
  const noFinalReply = [...turn.slice(0, 4), turn[5]!];
  assert.deepEqual(visibleEntries(noFinalReply, true, false), noFinalReply, 'progress before tools is not mistaken for a final answer');
});
test('main and worker transcripts stay separate; approvals remain reachable from either view', () => {
  const entries: Entry[] = [...turn,
    { kind: 'worker', id: 'worker:w', label: 'Review', status: 'done' },
    { kind: 'assistant', id: 'w:answer', workerId: 'w', text: 'Worker report' },
    { kind: 'ask', id: 'ask', state: 'pending', ask: { kind: 'permission', title: 'Run?', canAlways: false } },
  ];
  assert.ok(!ids(visibleEntries(entries, false, false)).includes('w:answer'));
  assert.deepEqual(ids(visibleEntries(entries, true, false, 'w')), ['worker:w', 'w:answer', 'ask']);
});
test('agent tree orders children after parents and tolerates orphaned or cyclic imported links', () => {
  const entries: Entry[] = [
    { kind: 'worker', id: 'worker:child', parentId: 'parent', label: 'Child', status: 'done' },
    { kind: 'worker', id: 'worker:parent', label: 'Parent', status: 'done' },
    { kind: 'worker', id: 'worker:orphan', parentId: 'missing', label: 'Orphan', status: 'error' },
    { kind: 'worker', id: 'worker:loop', parentId: 'loop', label: 'Loop', status: 'unknown' },
  ];
  assert.deepEqual(agentTree(entries).map(({ entry, depth }) => [entry.id, depth]), [['worker:parent', 1], ['worker:child', 2], ['worker:orphan', 1], ['worker:loop', 1]]);
});
