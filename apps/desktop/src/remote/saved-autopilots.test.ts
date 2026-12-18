import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeSavedAutopilots, readSavedAutopilots, savedAutopilotFiles } from './saved-autopilots.js';

test('saved Autopilots are read from every host state file without changing them, newest copy first', () => {
  const home = mkdtempSync(join(tmpdir(), 'jarvis-saved-autopilots-'));
  try {
    const config = join(home, '.config'); const storage = join(config, 'Code', 'User', 'globalStorage', 'saycraft-local.saycraft-vscode');
    mkdirSync(storage, { recursive: true }); mkdirSync(join(config, 'Jarvis'), { recursive: true });
    const record = (updatedAt: number, state: string) => ({ id: 'a1', name: 'port', state, repositoryPath: '/work/hive', endpoint: 'npm   test\npasses', updatedAt,
      items: [{ kind: 'task', state: 'done' }, { kind: 'task', state: 'todo' }, { kind: 'gate', state: 'done' }],
      decisions: [{ id: 'd-1', text: 'Approve the plan?', options: [{ label: 'Approve', value: 'approve' }, { label: 'Abort', value: 'abort' }] }] });
    const vscode = join(storage, 'telegram-00ce4bdb00843d0dbee77352.json');
    writeFileSync(vscode, JSON.stringify({ folders: {}, global: { autopilots: [record(1, 'stopped')] } }));
    writeFileSync(join(config, 'Jarvis', 'state.json'), JSON.stringify({ folders: {}, global: { autopilots: { a1: record(2, 'running'), b: { id: 'b2', name: 'draft-one', state: 'draft', items: [], decisions: [] } } } }));
    writeFileSync(join(storage, 'telegram-ffff.json'), '{ damaged');
    const before = readFileSync(vscode, 'utf8');
    const files = savedAutopilotFiles(home, config);
    assert.deepEqual(files.map(file => file.host), ['VS Code', 'VS Code', 'Jarvis desktop', 'executor']);
    const saved = readSavedAutopilots(files);
    assert.deepEqual(saved.map(item => [item.name, item.state, item.host, item.done, item.items]), [['port', 'running', 'Jarvis desktop', 1, 2], ['draft-one', 'draft', 'Jarvis desktop', 0, 0]]);
    assert.deepEqual(saved[0]!.decisions, [{ id: 'd-1', text: 'Approve the plan?', options: ['Approve', 'Abort'] }]);
    assert.equal(readFileSync(vscode, 'utf8'), before, 'reading changes nothing');
    assert.match(describeSavedAutopilots(saved, undefined), /^Saved on this machine \(read from disk, not live[\s\S]*- port: running, 1 of 2 done, 1 waiting for an answer \(Jarvis desktop/);
    assert.match(describeSavedAutopilots(saved, 'port'), /Endpoint: npm test passes[\s\S]*1\. Approve the plan\? Options: Approve \| Abort; id d-1\./);
    assert.match(describeSavedAutopilots(saved, 'missing'), /No saved Autopilot named missing\. Saved: port, draft-one\./);
    assert.equal(describeSavedAutopilots([], undefined), 'No Autopilot is saved on this machine.');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the saved snapshot ends its list with a blank line, so Markdown in Yonder does not fold the hint into the last bullet', () => {
  const saved = [{ name: 'port', state: 'stopped', host: 'VS Code', repository: '/work/hive', endpoint: 'npm test', updatedAt: 0, done: 3, items: 19, decisions: [] },
    { name: 'draft-one', state: 'draft', host: 'VS Code', repository: '', endpoint: '', updatedAt: 0, done: 0, items: 3, decisions: [] }];
  const text = describeSavedAutopilots(saved, undefined);
  assert.match(text, /\n- draft-one: draft, 0 of 3 done \(VS Code, unknown UTC\)\.\n\n\/autopilot <name> shows one\.$/);
  assert.doesNotMatch(text, /^(?:- |\d+\. ).*\n(?!- |\d+\. |\n)/m, 'no plain line directly follows a list item');
});
