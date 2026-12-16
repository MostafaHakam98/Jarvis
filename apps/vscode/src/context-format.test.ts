import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clipText, formatDiagnostics, formatFolderBundle, formatFolderListing, formatGitChanges, formatTabs, formatTerminal, rankPaths,
  selectionContext, stripAnsi, tailText, CONTEXT_TEXT_LIMIT,
} from './context-format.js';
import { ContextRefSchema, ClientMessageSchema } from './protocol.js';

test('@-mention ranking prefers exact and leading file-name matches, then shorter paths', () => {
  const paths = ['src/chat.test.ts', 'src/chat.ts', 'docs/chat-history.md', 'src/agents/chat-helpers.ts', 'src/catchup/handoff.ts', 'README.md'];
  assert.deepEqual(rankPaths('chat.ts', paths), ['src/chat.ts', 'src/chat.test.ts', 'src/agents/chat-helpers.ts'], 'the exact name first, then in-order character matches');
  assert.deepEqual(rankPaths('chat', paths, 3), ['src/chat.ts', 'src/chat.test.ts', 'docs/chat-history.md'], 'leading name matches, shortest first');
  assert.equal(rankPaths('CHAT', paths)[0], 'src/chat.ts', 'matching ignores case; the shortest leading match wins');
  assert.ok(rankPaths('cuh', paths).includes('src/catchup/handoff.ts'), 'characters in order still match');
  assert.deepEqual(rankPaths('zzz', paths), []);
  assert.deepEqual(rankPaths('', paths, 2), paths.slice(0, 2), 'an empty query lists the first paths');
});

test('terminal output loses escape sequences and progress redraws but keeps its text', () => {
  assert.equal(stripAnsi('\x1b[31mFAIL\x1b[0m src/a.test.ts'), 'FAIL src/a.test.ts');
  assert.equal(stripAnsi('\x1b]633;C\x07npm test\x1b]0;title\x1b\\'), 'npm test');
  assert.equal(stripAnsi('10%\r50%\r100%\nDone\r\n'), '100%\nDone\n');
  const formatted = formatTerminal({ terminal: 'zsh', command: 'npm test', output: '\x1b[32mok\x1b[0m\n', exitCode: 1, cwd: 'api' });
  assert.equal(formatted, 'Output of the last command in the VS Code terminal "zsh" in api (exit code 1):\n$ npm test\nok');
  assert.match(formatTerminal({ terminal: 'bash', command: 'npm run dev', output: 'listening', running: true }), /\(still running\)/);
  const long = formatTerminal({ terminal: 'bash', command: 'build', output: `${'x'.repeat(CONTEXT_TEXT_LIMIT)}END` });
  assert.ok(long.endsWith('END') && /earlier characters omitted/.test(long), 'long output keeps its end, where errors are');
});

test('problems list errors first with location, code, source and the offending line, within a limit', () => {
  const text = formatDiagnostics('src/a.ts', [
    { path: 'src/a.ts', line: 9, column: 2, severity: 'warning', message: 'Unused variable', source: 'eslint' },
    { path: 'src/a.ts', line: 4, column: 7, severity: 'error', message: "Type 'string' is not\nassignable", code: '2322', source: 'ts', text: '  const total: number = "x";' },
    { path: 'src/a.ts', line: 1, column: 1, severity: 'hint', message: 'Convert to ES module' },
  ], 2);
  assert.equal(text, [
    'Problems reported by VS Code in src/a.ts (1 error, 1 warning, 1 other):',
    "- src/a.ts:4:7 error 2322: Type 'string' is not assignable (ts)\n    4 | const total: number = \"x\";",
    '- src/a.ts:9:2 warning: Unused variable (eslint)',
    '… and 1 more not listed.',
  ].join('\n'));
});

test('tabs, folders and git changes become readable references that never exceed the text budget', () => {
  assert.equal(formatTabs([{ label: 'src/a.ts', active: true }, { label: 'b.md', dirty: true, group: 2 }]),
    'Editor tabs the user has open (contents not included; open them from the workspace if needed):\n- src/a.ts (active, group 1)\n- b.md (unsaved changes, group 2)');
  assert.match(formatFolderListing('src/', ['a.ts', 'b.ts'], 5), /\(5 files;[^]*- a\.ts\n- b\.ts\n… and 3 more\.$/);
  assert.match(formatFolderListing('src/', ['a.ts'], 2000, true), /2000\+ files[^]*1999\+ more/);
  const diff = formatGitChanges('## main\n M src/a.ts', `diff --git a/src/a.ts b/src/a.ts\n${'+line\n'.repeat(10_000)}`, ['new.txt']);
  assert.ok(diff.length <= CONTEXT_TEXT_LIMIT, 'a huge diff is truncated');
  assert.match(diff, /^Uncommitted Git changes[^]*```diff\n[^]*diff truncated, run git diff for the rest[^]*Untracked files[^]*- new\.txt$/);
  assert.equal(clipText('abc', 5), 'abc'); assert.match(clipText('abcdef', 3), /^abc\n… \(truncated: 3 more characters\)$/);
  assert.match(tailText('abcdef', 2), /4 earlier characters omitted\)\nef$/);
});

test('a dropped folder inlines small files within the byte budget and lists what it left out', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  const files = Array.from({ length: 40 }, (_, index) => ({ path: `src/file-${String(index).padStart(2, '0')}.ts`, text: `// ملف ${index}\n${'ä'.repeat(600)}` }));
  const omitted = Array.from({ length: 300 }, (_, index) => `assets/${'deep/'.repeat(30)}image-${index}.png`);
  const bundle = formatFolderBundle('project', files, omitted, undefined, bytes);
  assert.ok(bytes(bundle.text) <= 32_000, `bundle stays within the host's 32 KB text limit (${bytes(bundle.text)})`);
  assert.ok(bundle.included > 5 && bundle.included < files.length, 'files are included until the budget is spent');
  assert.match(bundle.text, new RegExp(`^Folder project: ${bundle.included} files included, ${files.length - bundle.included + omitted.length} not included\\.`));
  assert.match(bundle.text, /=== src\/file-00\.ts ===\n\/\/ ملف 0/);
  assert.match(bundle.text, /… and \d+ more\.$/, 'the list of left-out names is bounded');
  assert.deepEqual(formatFolderBundle('empty', [], []), { text: 'Folder empty: 0 files included.\n\n', included: 0 });
});

test('selections keep the existing label and format, and refuse oversized text', () => {
  assert.deepEqual(selectionContext('src/a.ts', 'typescript', { text: 'const a = 1;', startLine: 3, endLine: 3 }),
    { label: 'src/a.ts:3-3', content: 'Selected code from src/a.ts (lines 3-3):\n```typescript\nconst a = 1;\n```' });
  assert.throws(() => selectionContext('a.ts', 'ts', { text: 'x'.repeat(CONTEXT_TEXT_LIMIT + 1), startLine: 1, endLine: 1 }), /too large/);
});

test('the view may only ask for known context kinds, within bounds', () => {
  assert.ok(ContextRefSchema.safeParse({ kind: 'problems', scope: 'file', uri: 'file:///a.ts', line: 3 }).success);
  assert.ok(!ContextRefSchema.safeParse({ kind: 'problems', scope: 'everything' }).success);
  assert.ok(!ContextRefSchema.safeParse({ kind: 'shell', command: 'rm -rf /' }).success);
  assert.ok(ClientMessageSchema.safeParse({ type: 'attachContext', refs: [{ kind: 'uri', uri: 'file:///a.ts' }, { kind: 'git' }] }).success);
  assert.ok(!ClientMessageSchema.safeParse({ type: 'attachContext', refs: [] }).success, 'an empty request is refused');
  assert.ok(!ClientMessageSchema.safeParse({ type: 'attachContext', refs: Array(51).fill({ kind: 'tabs' }) }).success, 'at most 50 references');
  assert.ok(ClientMessageSchema.safeParse({ type: 'mention', query: 'chat', seq: 3 }).success);
});
