import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Memento, Platform } from '../../../vscode/src/platform.js';
import type { Agent, AgentId } from '../../../vscode/src/agents/types.js';
import { routineSession } from './routine-session.js';
import type { Routine } from './routines.js';

const memory = (): Memento => {
  const values = new Map<string, unknown>();
  return { get: (<T>(key: string, fallback?: T) => values.has(key) ? values.get(key) as T : fallback) as Memento['get'], async update(key, value) { values.set(key, value); } };
};
test('a routine uses a real isolated panel, exact saved prompt, selected agent, and live mode ceiling', async context => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-routine-panel-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const settings = memory(); await settings.update('refinePrompts', 'auto');
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'repo' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post() {}, onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }), async copy() {},
    async pick() { return undefined; }, async chooseFiles() { return []; }, async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, work) => work(),
  };
  const inputs: { id: string; text: string; mode: string; cwd: string }[] = [];
  const agent = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; },
    async complete() { throw new Error('Routine prompts must not be enhanced'); }, dispose() {},
    async run(input, hooks) { inputs.push({ id, text: input.text, mode: input.mode, cwd: input.cwd }); hooks.emit({ type: 'textDone', id: 'answer', text: 'Two new commits, no edits made.' }); hooks.emit({ type: 'done', summary: '1s' }); } });
  const task: Routine = { id: 'fixture', name: 'hourly', repository: 'repo', repositoryPath: root, prompt: 'Check this repository and summarize the changes without editing any files.',
    schedule: { kind: 'interval', everyMs: 3_600_000 }, catchUp: 'once', notify: 'always', destinations: ['telegram'], timeoutMinutes: 30,
    agent: 'codex', mode: 'auto', owner: { userId: '42', chatId: '42' }, enabled: true, nextAt: 0 };
  const session = routineSession(task, platform, () => 'ask', () => {}, { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') });
  try {
    assert.equal(await session.run(new AbortController().signal), 'Two new commits, no edits made.');
    assert.deepEqual(inputs, [{ id: 'codex', text: task.prompt, mode: 'ask', cwd: root }]);
  } finally { session.dispose(); }
});
