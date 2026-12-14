import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectedSkills, checkOptions, modelChoices, modelEfforts, claudeModels } from './composer-options.js';
import type { AgentCatalog } from './agents/types.js';

const skills = [{ id: '/project/debug/SKILL.md', name: 'debug', description: 'Project debug', path: '/project/debug/SKILL.md' },
  { id: '/home/debug/SKILL.md', name: 'debug', description: 'User debug', path: '/home/debug/SKILL.md' }];
test('model dropdown retains saved aliases without offering startup-provider models on another gateway', () => {
  const catalog: AgentCatalog = { skills: [], providers: [], defaultProvider: 'openai', models: [{ id: 'available', label: 'Available', efforts: [] }] };
  assert.deepEqual(modelChoices(catalog, 'legacy-id').map(item => item.id), ['', 'available', 'legacy-id']);
  assert.deepEqual(modelChoices(catalog, 'available').map(item => item.id), ['', 'available']);
  assert.deepEqual(modelChoices(catalog, 'gateway-id', 'proxy').map(item => item.id), ['', 'gateway-id']);
  assert.deepEqual(modelChoices({ skills: [], providers: [], models: [] }, 'legacy-id').map(item => item.id), ['', 'legacy-id']);
});
test('slash skill selection resolves only native catalog entries, including duplicate names by ID', () => {
  assert.deepEqual(selectedSkills('/debug inspect tests', skills, skills[1]!.id), [skills[1]]);
  assert.deepEqual(selectedSkills('/debug inspect tests', skills), [skills[0]]);
  assert.deepEqual(selectedSkills('Read /debug/file', skills), []);
  assert.deepEqual(selectedSkills('/debug-other', skills), []);
  assert.throws(() => selectedSkills('/debug', skills, '/not-discovered/SKILL.md'), /no longer available/);
});
test('effort options follow native model aliases and provider discovery without guessing capabilities', () => {
  const catalog: AgentCatalog = { skills: [], providers: [{ id: 'proxy', label: 'Configured gateway' }], defaultModel: 'sonnet',
    models: claudeModels([{ value: 'sonnet', resolvedModel: 'claude-sonnet-test', displayName: 'Sonnet', supportedEffortLevels: ['low', 'high'] }]) };
  assert.deepEqual(modelEfforts(catalog, ''), ['low', 'high']);
  assert.deepEqual(modelEfforts(catalog, 'claude-sonnet-test'), ['low', 'high']);
  assert.deepEqual(modelEfforts(catalog, 'gateway-alias'), []);
  assert.doesNotThrow(() => checkOptions(catalog, 'proxy', 'gateway-alias', ''));
  assert.throws(() => checkOptions(catalog, 'missing', 'sonnet', ''), /provider/);
  assert.throws(() => checkOptions(catalog, '', 'sonnet', 'ultra'), /does not report support/);
  assert.throws(() => checkOptions(catalog, 'proxy', 'sonnet', 'high'), /Default effort/);
});

test('old Antigravity model IDs migrate to independent model and effort settings', async () => {
  const { canonicalModel } = await import('./composer-options.js');
  const catalog: AgentCatalog = { skills: [], providers: [], models: [{ id: 'gemini-demo', label: 'Gemini Demo', efforts: ['low', 'high'], aliases: ['gemini-demo-low', 'gemini-demo-high'], variants: { low: 'gemini-demo-low', high: 'gemini-demo-high' } }] };
  assert.deepEqual(canonicalModel(catalog, 'gemini-demo-high'), { model: 'gemini-demo', effort: 'high' });
  assert.deepEqual(canonicalModel(catalog, 'gemini-demo-high', 'low'), { model: 'gemini-demo', effort: 'low' });
});
