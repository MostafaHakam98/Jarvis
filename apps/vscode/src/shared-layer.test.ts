import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TASK_HANDOFF, expandSharedSkill, handoffInstalled, mergeSkills, readSharedSkills, sharedInstructions, skillFrontMatter } from './shared-layer.js';
import { emptyCatalog } from './composer-options.js';

test('handoff instructions match the installed Catch-up convention and avoid duplicate receipts', () => {
  assert.equal(TASK_HANDOFF.trim(), readFileSync('skills/project-catchup/references/task-handoff.md', 'utf8').trim());
  const root = mkdtempSync(join(tmpdir(), 'jarvis-layer-'));
  try {
    mkdirSync(join(root, '.codex'));
    writeFileSync(join(root, '.codex', 'AGENTS.md'), '<!-- jarvis-task-handoff:start -->');
    assert.equal(handoffInstalled('codex', {}, root), true);
    assert.equal(handoffInstalled('claude', {}, root), false);
    assert.ok(sharedInstructions('claude', true).includes(TASK_HANDOFF.trim()));
    assert.ok(!sharedInstructions('codex', false).includes('## Task handoff'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shared skills preserve native execution and make plugin skills discoverable to other agents', () => {
  const root = mkdtempSync(join(tmpdir(), 'jarvis-skill-'));
  try {
    mkdirSync(join(root, 'debug'));
    const path = join(root, 'debug', 'SKILL.md');
    writeFileSync(path, '---\nname: debug\ndescription: >\n  Diagnose failures\n  with evidence\n---\nRead references/guide.md before fixing.');
    const shared = readSharedSkills([root, root]);
    assert.equal(shared.length, 1);
    assert.equal(shared[0]!.description, 'Diagnose failures with evidence');
    const catalogs = { claude: { ...emptyCatalog(), skills: [{ id: 'debug', name: 'debug', description: 'Native' }] },
      codex: { ...emptyCatalog(), skills: [{ id: 'system', name: 'system', description: 'System skill', path: '/plugin/system/SKILL.md' }] }, antigravity: emptyCatalog() };
    const merged = mergeSkills(catalogs, shared);
    assert.equal(merged.claude.find(skill => skill.name === 'debug')?.shared, undefined);
    const supplied = merged.antigravity.find(skill => skill.name === 'debug')!;
    assert.equal(supplied.shared, true);
    assert.deepEqual(supplied.agents, ['claude']);
    assert.ok(merged.antigravity.some(skill => skill.name === 'system' && skill.shared));
    const instructions = sharedInstructions('antigravity', true, merged.antigravity);
    assert.match(instructions, /When a request matches a description/);
    assert.ok(instructions.includes(path));
    const expanded = expandSharedSkill('/debug Fix this', supplied, 'antigravity');
    assert.match(expanded, /<skill name="debug">\nRead references\/guide.md before fixing./);
    assert.match(expanded, /Request: Fix this$/);
    assert.equal(expandSharedSkill('/debug Native', merged.claude[0]!, 'claude'), '/debug Native');
    assert.throws(() => expandSharedSkill('/system', merged.antigravity.find(skill => skill.name === 'system')!, 'antigravity'), /could not be read/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('front matter accepts quotes and folded descriptions', () => {
  assert.deepEqual(skillFrontMatter('---\nname: "demo"\ndescription: |\n  A demo\n  skill\n---\nBody'), { name: 'demo', description: 'A demo skill' });
});
