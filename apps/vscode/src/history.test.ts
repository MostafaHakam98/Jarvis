import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HistoryStore, importHistory, MAX_HISTORY_BYTES } from './history.js';

const fixture = (name: string) => readFile(resolve('apps/vscode/src/fixtures/history', name));

test('legacy Gemini archives retain their transcript without resuming a session from the replaced CLI', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-history-migration-'));
  const original = JSON.parse((await fixture('jarvis.json')).toString());
  Object.assign(original, { agent: 'gemini', source: 'gemini', workspace: '/work', conversation: { id: 'gemini-session', title: 'Old chat' } });
  const directory = join(root, createHash('sha256').update('/work').digest('hex'));
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, `${original.id}.json`), JSON.stringify(original));
  const restored = new HistoryStore(root, '/work').get(original.id)!;
  assert.equal(restored.agent, 'antigravity'); assert.equal(restored.source, 'antigravity');
  assert.equal(restored.conversation, undefined); assert.equal(restored.entries.length, original.entries.length);
  Object.assign(original, { agent: 'antigravity', source: 'antigravity', conversation: { id: 'agy-session', title: 'New chat' } });
  await writeFile(join(directory, `${original.id}.json`), JSON.stringify(original));
  assert.equal(new HistoryStore(root, '/work').get(original.id)!.conversation?.id, 'agy-session');
});

test('Claude JSONL imports user/assistant prose and excludes duplicate, tool and sidechain records', async () => {
  const value = importHistory(await fixture('claude.jsonl'), '/work');
  assert.equal(value.source, 'claude'); assert.equal(value.agent, 'claude');
  assert.equal(value.workspace, '/work');
  assert.equal(value.title, 'Explain the fixture project');
  assert.deepEqual(value.entries.map(entry => 'text' in entry ? entry.text : ''), ['Explain the fixture project', 'The fixture has two modules.', 'شكراً, add tests next']);
});

test('Codex rollout imports response messages once, excludes system instructions, tools and reasoning', async () => {
  const value = importHistory(await fixture('codex.jsonl'), '/work');
  assert.equal(value.source, 'codex'); assert.equal(value.agent, 'codex');
  assert.deepEqual(value.entries.map(entry => 'text' in entry ? entry.text : ''), ['Explain the Codex fixture', 'The Codex fixture is a sample app.']);
});

test('older Codex event records import only when response messages are absent', () => {
  const bytes = Buffer.from([
    { type: 'session_meta', payload: { id: 'old' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Hello' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'Hi' } },
  ].map(row => JSON.stringify(row)).join('\n'));
  assert.equal(importHistory(bytes, '/work').entries.length, 2);
});

test('Jarvis import preserves transcript detail, expires approvals and never resumes a foreign native session', async () => {
  const value = importHistory(await fixture('jarvis.json'), '/work');
  assert.equal(value.source, 'jarvis'); assert.equal(value.conversation, undefined);
  assert.equal(value.entries[0]?.kind === 'user' && value.entries[0].refined, 'Review fixture.ts for bugs.');
  assert.equal(value.entries[3]?.kind === 'ask' && value.entries[3].state, 'expired');
  assert.equal(value.entries[4]?.kind === 'tool' && value.entries[4].status, 'error');
});

test('history persists across store instances, isolates workspaces and deduplicates file imports', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-history-'));
  const store = new HistoryStore(root, '/work');
  for (const file of ['claude.jsonl', 'codex.jsonl', 'jarvis.json']) store.save(importHistory(await fixture(file), '/work'));
  store.save(importHistory(await fixture('claude.jsonl'), '/work'));
  assert.equal(store.list().length, 3, 'pending writes are browsable immediately');
  store.dispose();
  const reopened = new HistoryStore(root, '/work');
  assert.equal(reopened.list().length, 3);
  assert.equal(new HistoryStore(root, '/different').list().length, 0);
  const id = reopened.list()[0]!.id;
  const archive = reopened.get(id)!;
  assert.ok(archive.entries.length);
  const importedAgain = importHistory(Buffer.from(JSON.stringify(archive)), '/new');
  assert.equal(importedAgain.entries.length, archive.entries.length);
  assert.equal(importedAgain.workspace, '/new');
  assert.equal(reopened.get('../../other'), undefined);
});

test('history rejects invalid archives, unsupported versions, prompt indexes, invalid UTF-8 and oversize files', async () => {
  for (const data of ['not json', '{"session_id":"index-only","text":"prompt"}', '{"format":"jarvis-chat","version":2}', 'null', '[]']) {
    assert.throws(() => importHistory(Buffer.from(data), '/work'));
  }
  assert.throws(() => importHistory(Buffer.from([255]), '/work'), /UTF-8/);
  assert.throws(() => importHistory(Buffer.alloc(MAX_HISTORY_BYTES + 1), '/work'), /20 MB/);
  const root = await mkdtemp(join(tmpdir(), 'jarvis-bad-history-'));
  // Missing and invalid IDs never become file paths.
  const store = new HistoryStore(root, '/work');
  assert.equal(store.get('missing'), undefined);
  assert.deepEqual(store.list(), []);
  const bad = JSON.parse((await fixture('jarvis.json')).toString());
  bad.entries[0].attachments = 'wrong type';
  assert.throws(() => importHistory(Buffer.from(JSON.stringify(bad)), '/work'), /invalid entries/);
});

test('failed history writes are reported without preventing the chat from being used', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'jarvis-history-error-'));
  const root = join(directory, 'a-file'); await writeFile(root, 'not a directory');
  const errors: string[] = [];
  const store = new HistoryStore(root, '/work', error => errors.push(error));
  store.save(importHistory(await fixture('jarvis.json'), '/work')); store.dispose();
  assert.match(errors[0]!, /Could not save chat history/);
});

test('Telegram and voice provenance survives archive save, reopen and export/import', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-history-origin-'));
  const original = importHistory(await fixture('jarvis.json'), '/work');
  const user = original.entries.find(entry => entry.kind === 'user');
  assert.ok(user?.kind === 'user');
  Object.assign(user, { via: 'telegram', voice: true });
  const store = new HistoryStore(root, '/work'); store.save(original); store.dispose();
  const saved = new HistoryStore(root, '/work').get(original.id)!;
  const reopened = saved.entries.find(entry => entry.kind === 'user');
  assert.ok(reopened?.kind === 'user');
  assert.equal(reopened.via, 'telegram'); assert.equal(reopened.voice, true);
  const imported = importHistory(Buffer.from(JSON.stringify(saved)), '/another-workspace');
  const restored = imported.entries.find(entry => entry.kind === 'user');
  assert.ok(restored?.kind === 'user');
  assert.equal(restored.via, 'telegram'); assert.equal(restored.voice, true);
});

test('archives preserve worker trees and ownership without claiming interrupted workers are still live', async () => {
  const original = JSON.parse((await fixture('jarvis.json')).toString());
  original.entries.push(
    { kind: 'worker', id: 'worker:parent', label: 'Review', status: 'done', prompt: 'Review', result: 'OK' },
    { kind: 'worker', id: 'worker:child', label: 'Test', parentId: 'parent', status: 'running' },
    { kind: 'assistant', id: 'child:message', workerId: 'child', text: 'Worker reply' },
  );
  const saved = importHistory(Buffer.from(JSON.stringify(original)), '/work');
  assert.deepEqual(saved.entries.at(-1), { kind: 'assistant', id: 'child:message', workerId: 'child', text: 'Worker reply' });
  const child = saved.entries.at(-2);
  assert.equal(child?.kind === 'worker' && child.status, 'unknown');
});
