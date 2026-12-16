import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptsDrop, dropUris, fromEditor } from './drop.js';

test('OS files and VS Code Explorer and tab drags are accepted; plain text is left to the textarea', () => {
  assert.ok(acceptsDrop(['Files']), 'file manager');
  assert.ok(acceptsDrop(['ResourceURLs', 'CodeEditors', 'text/uri-list', 'text/plain']), 'Explorer, with Shift held');
  assert.ok(acceptsDrop(['codeeditors']), 'editor tab');
  assert.ok(acceptsDrop(['application/vnd.code.uri-list']));
  assert.ok(!acceptsDrop(['text/plain']), 'dragging selected text into the request still inserts it');
  assert.ok(!acceptsDrop([]));
  assert.ok(fromEditor(['resourceurls', 'text/uri-list']));
  assert.ok(!fromEditor(['Files', 'text/uri-list']), 'a file manager drop is not an editor drop, even with a URI list');
});

test('drop URIs come from VS Code types first, without duplicates or comments', () => {
  const data: Record<string, string> = {
    resourceurls: JSON.stringify(['file:///repo/src/a.ts', 'file:///repo/src']),
    // VS Code marshals URIs in codeeditors: an external string, or components (untitled editors have no file URI).
    codeeditors: JSON.stringify([
      { resource: { $mid: 1, scheme: 'file', path: '/repo/src/a.ts', external: 'file:///repo/src/a.ts' } },
      { resource: { $mid: 1, scheme: 'untitled', authority: '', path: 'Untitled-1' } },
      { resource: 'vscode-remote://ssh-remote%2Bbox/home/me/b.ts' },
      { options: {} },
    ]),
    'text/uri-list': '# comment\r\nfile:///repo/src/a.ts\r\nfile:///repo/My%20Notes.md\r\n',
  };
  assert.deepEqual(dropUris(type => data[type] ?? ''), [
    'file:///repo/src/a.ts', 'file:///repo/src', 'untitled:Untitled-1', 'vscode-remote://ssh-remote%2Bbox/home/me/b.ts', 'file:///repo/My%20Notes.md',
  ]);
  assert.deepEqual(dropUris(type => type === 'codefiles' ? JSON.stringify(['/tmp/with space.txt', 'relative.txt']) : ''), ['file:///tmp/with%20space.txt']);
  assert.deepEqual(dropUris(type => type === 'resourceurls' ? 'not json' : ''), [], 'malformed data is ignored');
  assert.deepEqual(dropUris(() => ''), []);
});
