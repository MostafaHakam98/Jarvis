import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectedSkills, checkOptions, modelChoices, modelEfforts, claudeModels, defaultModelLabel, cliDefaultLabel, canonicalModel } from './composer-options.js';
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

test('CLI default label resolves the concrete model for Claude, Codex and Antigravity and falls back gracefully', () => {
  const claude: AgentCatalog = {
    skills: [], providers: [], defaultModel: 'claude-opus-5-5',
    models: claudeModels([
      { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'high'] },
      { value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'high'] },
      { value: 'sonnet', displayName: 'Sonnet 5.5', resolvedModel: 'claude-sonnet-5-5', supportedEffortLevels: ['low', 'high'] },
    ]),
  };
  assert.equal(defaultModelLabel(claude), 'Opus 5.5');
  assert.equal(cliDefaultLabel(claude), 'CLI default (Opus 5.5)');
  assert.equal(modelChoices(claude, '')[0]?.label, 'CLI default (Opus 5.5)');
  assert.equal(cliDefaultLabel({ ...claude, defaultModel: 'opus[1m]' }), 'CLI default (Opus 5.5 [1m])');
  assert.deepEqual(canonicalModel(claude, 'opus[1m]', 'high'), { model: 'opus[1m]', effort: 'high' }, 'display resolution must preserve a saved context suffix');
  // Legacy "default" pointer still resolves through the default row's alias, never displaying "Default (recommended)".
  assert.equal(cliDefaultLabel({ ...claude, defaultModel: 'default' }), 'CLI default (Opus 5.5)');
  // When no resolved model is reported, fall back gracefully without inventing one.
  const claudeUnknown: AgentCatalog = {
    skills: [], providers: [], defaultModel: 'default',
    models: claudeModels([{ value: 'default', displayName: 'Default (recommended)' }]),
  };
  assert.equal(defaultModelLabel(claudeUnknown), undefined);
  assert.equal(cliDefaultLabel(claudeUnknown), 'CLI default');

  const codex: AgentCatalog = {
    skills: [], providers: [{ id: 'openai', label: 'OpenAI' }, { id: 'proxy', label: 'Proxy' }],
    defaultProvider: 'openai', defaultModel: 'gpt-6.1-sol',
    models: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: ['low', 'high'] }],
  };
  assert.equal(modelChoices(codex, '', '')[0]?.label, 'CLI default (GPT-6.1-Sol)');
  assert.equal(modelChoices(codex, '', 'openai')[0]?.label, 'CLI default (GPT-6.1-Sol)');
  assert.equal(modelChoices(codex, '', 'proxy')[0]?.label, 'CLI default', 'another provider does not inherit startup provider default');
  assert.equal(modelChoices({ ...codex, defaultModel: 'custom-org-model' }, '', '')[0]?.label, 'CLI default (custom-org-model)');
  assert.equal(modelChoices({ ...codex, defaultModel: '' }, '', '')[0]?.label, 'CLI default');

  const agy: AgentCatalog = {
    skills: [], providers: [], defaultModel: 'gemini-4-neon',
    models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high'] }],
  };
  assert.equal(modelChoices(agy, '')[0]?.label, 'CLI default (Gemini 4 Neon)');
  assert.equal(modelChoices({ ...agy, defaultModel: undefined as unknown as string }, '')[0]?.label, 'CLI default');
});
