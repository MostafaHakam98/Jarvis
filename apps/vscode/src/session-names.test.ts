import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SessionNameStore, cleanSessionTitle, smartSessionTitle } from './session-names.js';

test('smartSessionTitle keeps concise imperative prompts verbatim', () => {
  assert.equal(smartSessionTitle('Rename the checkout helper'), 'Rename the checkout helper');
  assert.equal(smartSessionTitle('Explain the fixture project'), 'Explain the fixture project');
  assert.equal(smartSessionTitle('Run the tests'), 'Run the tests');
  assert.equal(smartSessionTitle('Long chat'), 'Long chat');
});

test('smartSessionTitle strips conversational lead-ins and distills long prompts on word boundaries', () => {
  assert.equal(
    smartSessionTitle('Hey Jarvis, can you please fix the login validation bug in auth.ts?'),
    'Fix the login validation bug in auth.ts',
  );
  const long = smartSessionTitle('Continue, I have a number of comments, the drop bar should be in the new conversation tab instead, also antigravity needs shared skills');
  assert.equal(long, 'The drop bar should be in the new conversation tab…');
  assert.ok(long.length <= 56);
});

test('smartSessionTitle formats slash commands, code identifiers, attachments and non-Latin text', () => {
  assert.equal(smartSessionTitle('/code-review check apps/vscode/src/chat.ts'), 'Code review: Check apps/vscode/src/chat.ts');
  assert.equal(smartSessionTitle('/checkpoint'), 'Checkpoint');
  assert.equal(smartSessionTitle('chat.ts fails on empty input'), 'chat.ts fails on empty input');
  assert.equal(smartSessionTitle('', ['/work/apps/vscode/src/panel.ts']), 'Review panel.ts');
  assert.equal(smartSessionTitle('', ['a.ts', 'b.ts', 'c.ts']), 'Review a.ts (+2 more)');
  assert.equal(smartSessionTitle(''), 'New conversation');
  assert.equal(smartSessionTitle('صلح مشكلة تسجيل الدخول في الكود'), 'صلح مشكلة تسجيل الدخول في الكود');
});

test('cleanSessionTitle rejects empty input and trims whitespace', () => {
  assert.throws(() => cleanSessionTitle('   '), /Enter a name/);
  assert.equal(cleanSessionTitle('  Auth   refactor  '), 'Auth refactor');
});

test('SessionNameStore persists across instances and protects manual renames from auto overwrites', t => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-session-names-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new SessionNameStore(dir, '/repo');
  store.remember(['archive:a1', 'claude:c1'], 'Auto title', false);
  store.remember(['archive:a1', 'claude:c1', 'codex:x1'], 'Custom release prep', true);
  // Automatic update must not clobber a manual rename.
  store.remember(['archive:a1', 'claude:c1'], 'Later raw prompt', false);
  const reloaded = new SessionNameStore(dir, '/repo');
  assert.equal(reloaded.getArchive('a1')?.title, 'Custom release prep');
  assert.equal(reloaded.getSession('codex', 'x1')?.title, 'Custom release prep');
  assert.deepEqual(reloaded.displayFor('claude', 'c1', 'Hey Jarvis can you do a huge prompt'), { title: 'Custom release prep', manual: true });
  assert.deepEqual(reloaded.displayFor('antigravity', 'g9', 'Hey Jarvis, please check the failing pipeline'), { title: 'Check the failing pipeline', manual: false });
});
