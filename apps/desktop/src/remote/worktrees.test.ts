import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseFor, changes, excluding, MAX_PATHS, parseWorktrees, pathspecFile, samePath, snapshot, statusEntries, statusPaths, type WorktreeState } from './worktrees.js';

const LIST = 'worktree /repo\nHEAD aaa\nbranch refs/heads/FT-leaves-HA\n\nworktree /repo/.claude/worktrees/forms\nHEAD bbb\nbranch refs/heads/FT-forms-HA\n\n'
  + 'worktree /repo/.claude/worktrees/old\nHEAD ccc\ndetached\nprunable gitdir file points to non-existent location\n\nworktree /tmp/preview\nHEAD ddd\ndetached\n';

test('worktree listings and status lines parse into paths, heads and branches', () => {
  assert.deepEqual(parseWorktrees(LIST), [
    { path: '/repo', head: 'aaa', branch: 'FT-leaves-HA' }, { path: '/repo/.claude/worktrees/forms', head: 'bbb', branch: 'FT-forms-HA' }, { path: '/tmp/preview', head: 'ddd' }]);
  assert.deepEqual(statusPaths(' M src/a.ts\n D services/uploads/x.pdf\n?? new.ts\nR  old.ts -> renamed.ts\n'), ['src/a.ts', 'services/uploads/x.pdf', 'new.ts', 'renamed.ts', 'old.ts']);
  assert.deepEqual(excluding([]), []);
  assert.deepEqual(excluding(['a b.ts']), ['--', '.', ':(exclude,literal)a b.ts']);
});

test('changes name the worktree the work landed in, keep earlier dirt apart, and include worktrees created meanwhile', () => {
  const before: WorktreeState[] = [{ path: '/repo', head: 'aaa', branch: 'FT-leaves-HA', dirty: ['services/uploads/x.pdf'] }, { path: '/repo/wt/forms', head: 'bbb', branch: 'FT-forms-HA', dirty: [] }];
  const after: WorktreeState[] = [{ path: '/repo', head: 'aaa', dirty: ['services/uploads/x.pdf'] }, { path: '/repo/wt/forms', head: 'b2', branch: 'FT-forms-HA', dirty: ['src/forms.ts'] },
    { path: '/repo/wt/threads', head: 'b2', branch: 'FT-threads-HA', dirty: [] }];
  assert.deepEqual(changes(before, after), [
    { path: '/repo/wt/forms', branch: 'FT-forms-HA', from: 'bbb', to: 'b2', created: false, moved: true, added: ['src/forms.ts'], before: [] },
    { path: '/repo/wt/threads', branch: 'FT-threads-HA', from: '', to: 'b2', created: true, moved: false, added: [], before: [] }]);
  assert.deepEqual(changes(before, before), [], 'nothing changed, nothing reported; the earlier deletion is not the item\'s');
});

test('a snapshot reads every worktree, and a new worktree is diffed against the snapshot head it descends from', async () => {
  const calls: string[] = [];
  const git = async (args: string[], cwd: string) => {
    calls.push(`${cwd}: ${args.join(' ')}`);
    if (args[0] === 'worktree') return LIST;
    if (args[0] === 'rev-parse') return cwd === '/repo' ? 'aaa\n' : cwd.endsWith('forms') ? 'bbb\n' : 'ddd\n';
    if (args[0] === 'status') return cwd === '/repo' ? ' D services/uploads/x.pdf\n' : '';
    if (args[0] === 'merge-base') { if (args[2] === 'bbb') return ''; throw new Error('not an ancestor'); }
    if (args[0] === 'rev-list') return '2\n';
    return '';
  };
  const states = await snapshot(git, '/repo');
  assert.deepEqual(states.map(state => [state.path, state.head, state.branch, state.dirty]), [
    ['/repo', 'aaa', 'FT-leaves-HA', ['services/uploads/x.pdf']], ['/repo/.claude/worktrees/forms', 'bbb', 'FT-forms-HA', []], ['/tmp/preview', 'ddd', undefined, []]]);
  assert.equal(await baseFor(git, { path: '/repo/wt/threads', from: '', to: 'b9', created: true, moved: false, added: [], before: [] }, states), 'bbb');
  assert.equal(await baseFor(git, { path: '/repo', from: 'aaa', to: 'a2', created: false, moved: true, added: [], before: [] }, states), 'aaa');
});

test('NUL-separated status keeps paths verbatim and lists both sides of a rename; quoted line output is unescaped', () => {
  assert.deepEqual(statusPaths(' M café.md\0?? dir with space/new.ts\0R  renamed.ts\0old.ts\0 D gone.ts\0'), ['café.md', 'dir with space/new.ts', 'renamed.ts', 'old.ts', 'gone.ts']);
  assert.deepEqual(statusPaths(' M "caf\\303\\251.md"\n?? "tab\\there.txt"\nR  "a \\"q\\".ts" -> b.ts\n'), ['café.md', 'tab\there.txt', 'b.ts', 'a "q".ts']);
  assert.deepEqual(statusEntries('R  new.ts\0old.ts\0 D gone.ts\0D  staged.ts\0C  copy.ts\0kept.ts\0?? n.ts\0').filter(entry => entry.gone).map(entry => entry.path), ['old.ts', 'gone.ts', 'staged.ts'], 'a rename source and deletions are gone; a copy source is not');
});

test('Windows listings match the approved path, and a checkout with too many changes is flagged rather than truncated', async () => {
  assert.ok(samePath('C:/src/hive', 'C:\\src\\hive') && samePath('c:\\src\\hive\\', 'C:/src/hive') && !samePath('/repo', '/Repo') && !samePath('C:/src/hive', 'C:/src/hive2'));
  const listing = 'worktree C:/src/hive\nHEAD aaa\nbranch refs/heads/FT-x-HA\n\nworktree C:/src/hive/.wt/forms\nHEAD bbb\nbranch refs/heads/FT-forms-HA\n';
  const many = Array.from({ length: MAX_PATHS + 1 }, (_, index) => ` M f${index}.ts`).join('\0');
  const git = async (args: string[], cwd: string) => args[0] === 'worktree' ? listing : args[0] === 'rev-parse' ? 'aaa\n' : args[0] === 'status' ? (cwd.endsWith('forms') ? '' : many) : '';
  const states = await snapshot(git, 'C:\\src\\hive');
  assert.deepEqual(states.map(state => [state.path, state.branch]), [['C:\\src\\hive', 'FT-x-HA'], ['C:/src/hive/.wt/forms', 'FT-forms-HA']], 'one entry for the main checkout, with its branch');
  assert.equal(states[0]!.overflow, true); assert.equal(states[0]!.dirty.length, MAX_PATHS);
  const after = [{ ...states[0]!, dirty: [...states[0]!.dirty.slice(1), 'agent.ts'] }];
  assert.equal(changes(states, after)[0]!.overflow, true, 'an overflowing snapshot marks the change, so nothing is committed from it');
  assert.equal(pathspecFile(['a b.ts', 'a b.ts', 'c.ts']), ':(literal)a b.ts\0:(literal)c.ts');
});
