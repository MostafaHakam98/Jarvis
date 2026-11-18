import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JarvisPanel } from './panel.js';
import type { Agent, AgentId } from './agents/types.js';
import type { Memento, Platform } from './platform.js';
import type { HostMessage } from './protocol.js';

const memory = (): Memento => {
  const values = new Map<string, unknown>();
  return { get: (<T>(key: string, fallback?: T) => values.has(key) ? values.get(key) as T : fallback) as Memento['get'], async update(key, value) { values.set(key, value); } };
};

test('a real panel reports patches and toasts to observers before the view is ready', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-panel-'));
  const posted: HostMessage[] = [];
  const observed: HostMessage[] = [];
  const settings = memory();
  await settings.update('refinePrompts', 'off');
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'scratch' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post: message => posted.push(message), onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }),
    async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; },
    async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, task) => task(),
  };
  const runs: { text: string; voice?: boolean }[] = [];
  const delegation: unknown[] = [];
  const agent = (id: AgentId): Agent => ({
    id, label: id, async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, dispose() {},
    async run(input, hooks) { delegation.push(input.subagents); runs.push({ text: input.text, ...(input.voice ? { voice: true } : {}) }); hooks.emit({ type: 'textDone', id: 'a1', text: 'PONG' }); hooks.emit({ type: 'done', summary: '1s' }); },
  });
  const panel = new JarvisPanel(platform, undefined, undefined, { claude: agent('claude'), codex: agent('codex'), gemini: agent('gemini') });
  const subscription = panel.observe(message => observed.push(message));
  try {
    await panel.sendRemote('Ping', { via: 'telegram', modeCeiling: 'ask' });
    assert.ok(observed.some(message => message.type === 'entry' && message.entry.kind === 'user' && message.entry.via === 'telegram'));
    assert.ok(observed.some(message => message.type === 'state' && message.state.busy));
    assert.ok(observed.some(message => message.type === 'entry' && message.entry.kind === 'done'));
    await panel.handle({ type: 'copy', text: 'fixture' });
    assert.ok(observed.some(message => message.type === 'toast' && message.text === 'Copied.'));
    assert.equal(posted.length, 0, 'the webview never sent ready');
    await panel.handle({ type: 'subagents', mode: 'off' });
    assert.equal(platform.workspaceState.get('saycraft.subagents'), 'off');
    subscription.dispose();
    const count = observed.length;
    await panel.sendRemote('Again', { via: 'telegram', modeCeiling: 'ask' });
    assert.equal(observed.length, count, 'disposing the observer stops delivery');
    await panel.sendRemote('Spoken', { via: 'telegram', modeCeiling: 'ask', voice: true });
    assert.deepEqual(runs, [{ text: 'Ping' }, { text: 'Again' }, { text: 'Spoken', voice: true }], 'a phone voice note reaches the agent as voice input');
    await panel.sendRemote('Summarize', { via: 'telegram', modeCeiling: 'ask', attachments: [{ id: 'phone', label: 'notes.txt', content: 'Untrusted Telegram file: hello' }] });
    assert.equal(runs.at(-1)?.text, 'Summarize\n\nUntrusted Telegram file: hello');
    assert.deepEqual(delegation, ['auto', 'off', 'off', 'off']);
    await panel.handle({ type: 'agent', agent: 'gemini' });
    await assert.rejects(panel.handle({ type: 'subagents', mode: 'off' }), /does not expose subagent controls/);
  } finally { panel.dispose(); await rm(root, { recursive: true, force: true }); }
});
