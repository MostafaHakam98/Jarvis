import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkpointDiff, diffContext } from './checkpoint-diff.js';

test('line comparison isolates edits, preserves numbering and final newline changes', () => {
  const diff = checkpointDiff('one\nold\nlast\n', 'one\nnew\nlast');
  assert.equal(diff.simplified, false);
  assert.deepEqual(diff.lines, [
    { kind: 'same', text: 'one', before: 1, after: 1 },
    { kind: 'remove', text: 'old', before: 2 },
    { kind: 'add', text: 'new', after: 2 },
    { kind: 'same', text: 'last', before: 3, after: 3 },
    { kind: 'remove', text: '', before: 4 },
  ]);
  assert.deepEqual(checkpointDiff('', '').lines, []);
  assert.deepEqual(checkpointDiff('', 'new').lines, [{ kind: 'add', text: 'new', after: 1 }]);
});

test('bounded comparison reconstructs both versions even for a large rewrite', () => {
  const before = Array.from({length: 700}, (_, i) => 'old' + i).join('\n');
  const after = Array.from({length: 700}, (_, i) => 'new' + i).join('\n');
  const diff = checkpointDiff(before, after);
  assert.equal(diff.simplified, true);
  assert.equal(diff.lines.filter(line => line.kind !== 'add').map(line => line.text).join('\n'), before);
  assert.equal(diff.lines.filter(line => line.kind !== 'remove').map(line => line.text).join('\n'), after);
});

test('comparison preserves repeated lines and insertions across deterministic varied inputs', () => {
  for (let seed = 1; seed <= 80; seed++) {
    const a = Array.from({length: seed % 19 + 1}, (_, i) => String((i * seed) % 7));
    const b = [...a]; b.splice(seed % a.length, seed % 4, 'inserted', String(seed));
    const diff = checkpointDiff(a.join('\n'), b.join('\n'));
    assert.deepEqual(diff.lines.filter(line => line.kind !== 'add').map(line => line.text), a);
    assert.deepEqual(diff.lines.filter(line => line.kind !== 'remove').map(line => line.text), b);
    assert.deepEqual(diff.lines.flatMap(line => line.before === undefined ? [] : [line.before]), a.map((_, i) => i + 1));
    assert.deepEqual(diff.lines.flatMap(line => line.after === undefined ? [] : [line.after]), b.map((_, i) => i + 1));
  }
});

test('context folds only unchanged lines and keeps every edit with nearby context', () => {
  const before = Array.from({length: 30}, (_, i) => String(i)).join('\n');
  const after = before.replace('\n15\n', '\nchanged\n');
  const diff = checkpointDiff(before, after);
  const context = diffContext(diff.lines);
  assert.deepEqual(context.filter(line => !('omitted' in line) && line.kind !== 'same'), diff.lines.filter(line => line.kind !== 'same'));
  assert.deepEqual(context.filter(line => 'omitted' in line), [{omitted: 12}, {omitted: 11}]);
});
