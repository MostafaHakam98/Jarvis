import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markerLines, readStepResult, reportOf, STEP_RESULT_SCHEMA, STEP_RESULT_VERSION, STRUCTURED_AGENTS, type ReadResult } from './step-result.js';
import type { AgentId } from '../../../vscode/src/agents/types.js';

/** A complete result in the strict shape the providers are asked for. */
const full = {
  version: 1, claims: [], status: 'done', summary: 'Fixed the off-by-one in src/page.ts and added a test.', blockedReason: '',
  checks: [{ command: 'npm test -- page', passed: true }], roadmapAdd: ['Add keyboard shortcuts'], roadmapDrop: ['Old carousel idea'],
  notes: ['Run e2e on the 4173 stack'], questions: ['Should page size stay at 20?'],
};
/**
 * Replies as each provider's adapter hands them to Jarvis. Claude: its prose, then the CLI's structured output, which the
 * adapter emits as the last reply. Codex: commentary messages, then the schema-constrained final message (pretty-printed
 * here, as models often do). Antigravity: text markers only.
 */
const fixtures: Record<AgentId, { valid: string; partial: string; malformed: string }> = {
  claude: {
    valid: `I fixed the bound.\n\n${JSON.stringify(full)}`,
    partial: `Could not reach the service.\n\n${JSON.stringify({ version: 1, status: 'blocked' })}`,
    malformed: `Done.\n\n${JSON.stringify({ ...full, status: 'finished' })}`,
  },
  codex: {
    valid: `Looking at the pagination code.\n\nRunning the focused test.\n\n${JSON.stringify(full, null, 2)}`,
    partial: `Checked it.\n\n${JSON.stringify({ version: 1, status: 'done', summary: 'Nothing else to change.' }, null, 2)}`,
    malformed: `Working on it.\n\n${JSON.stringify({ ...full, version: 2 }, null, 2)}`,
  },
  antigravity: {
    valid: 'Fixed the bound.\nROADMAP+ Add keyboard shortcuts\nROADMAP- Old carousel idea\nNOTE+ Run e2e on the 4173 stack\nSTEP RESULT: done',
    partial: 'I need database credentials.\nSTEP RESULT: blocked',
    malformed: 'I think it mostly works now.',
  },
};

for (const agent of ['claude', 'codex', 'antigravity'] as const) {
  const structured = STRUCTURED_AGENTS.includes(agent);
  test(`${agent}: a valid step result is read through the ${structured ? 'structured' : 'text'} path with every field`, () => {
    const read = readStepResult(fixtures[agent].valid, structured);
    if (read.path === 'malformed') return assert.fail(read.problem);
    assert.equal(read.path, structured ? 'structured' : 'text');
    assert.equal(read.result.version, STEP_RESULT_VERSION); assert.equal(read.result.status, 'done');
    assert.deepEqual(read.result.add, ['Add keyboard shortcuts']); assert.deepEqual(read.result.drop, ['Old carousel idea']);
    assert.deepEqual(read.result.notes, ['Run e2e on the 4173 stack']);
    if (structured) {
      assert.deepEqual(read.result.checks, [{ command: 'npm test -- page', passed: true }]);
      assert.deepEqual(read.result.questions, ['Should page size stay at 20?']);
      assert.match(reportOf(read), /Fixed the off-by-one/); assert.doesNotMatch(reportOf(read), /"version"/, 'the report is prose, not the JSON');
    } else assert.equal(read.result.summary, 'Fixed the bound.');
  });
  test(`${agent}: a partial step result fills what is missing with nothing, never with a guess`, () => {
    const read = readStepResult(fixtures[agent].partial, structured);
    if (read.path === 'malformed') return assert.fail(read.problem);
    assert.equal(read.path, structured ? 'structured' : 'text');
    assert.deepEqual([read.result.add, read.result.drop, read.result.notes, read.result.questions, read.result.checks], [[], [], [], [], []]);
    if (read.result.status === 'blocked') assert.equal(read.result.reason, undefined, 'no reason given stays absent');
  });
  test(`${agent}: a malformed step result is reported as malformed with the reason`, () => {
    const read = readStepResult(fixtures[agent].malformed, structured);
    assert.equal(read.path, 'malformed');
    assert.match((read as Extract<ReadResult, { path: 'malformed' }>).problem, structured ? /JSON result was invalid/ : /no "STEP RESULT" line/);
  });
}

test('the text markers stay the fallback when a requested JSON result is absent, and a bad marker is malformed', () => {
  // An older CLI could not apply the schema: the agent ended with the marker line instead.
  const fallback = readStepResult('Done the page.\nROADMAP+ Add shortcuts\nSTEP RESULT: done', true);
  assert.equal(fallback.path, 'text'); assert.ok(fallback.path === 'text' && fallback.result.add[0] === 'Add shortcuts');
  // The last line counts: an agent may quote the format before giving its own.
  const quoted = readStepResult('The format is "STEP RESULT: blocked - <reason>".\nSTEP RESULT: done', false);
  assert.ok(quoted.path === 'text' && quoted.result.status === 'done');
  const blocked = readStepResult('No key.\nSTEP RESULT: blocked - missing API key', false);
  assert.ok(blocked.path === 'text' && blocked.result.status === 'blocked' && blocked.result.reason === 'missing API key');
  const unclear = readStepResult('STEP RESULT: partially done', false);
  assert.ok(unclear.path === 'malformed' && /neither done nor blocked/.test(unclear.problem));
  const truncated = readStepResult('Done.\n{"version":1,"status":"do', true);
  assert.ok(truncated.path === 'malformed' && /did not end with a JSON result/.test(truncated.problem));
  // Without a request, a JSON object at the end is not a result: only the markers count.
  assert.equal(readStepResult(`Config:\n${JSON.stringify(full)}`, false).path, 'malformed');
  // A JSON object that is not meant as a result (no version or status) leaves the markers in charge.
  assert.equal(readStepResult('STEP RESULT: done\n{"port": 4173}', true).path, 'text');
});

test('a fenced JSON result is read, long fields are shortened and lists are capped', () => {
  const long = { ...full, summary: 'x'.repeat(5000), roadmapAdd: Array.from({ length: 20 }, (_, index) => `Item ${index}`), checks: [{ command: '', passed: true }] };
  const read = readStepResult(`Here it is.\n\`\`\`json\n${JSON.stringify(long)}\n\`\`\``, true);
  assert.ok(read.path === 'structured');
  assert.equal(read.result.summary.length, 1500); assert.equal(read.result.add.length, 10); assert.deepEqual(read.result.checks, []);
  assert.equal(read.prose, 'Here it is.');
});

test('the provider schema is strict and matches what the validator reads', () => {
  const schema = STEP_RESULT_SCHEMA as { required: string[]; properties: Record<string, unknown>; additionalProperties: boolean };
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort(), 'strict output needs every field required');
  assert.deepEqual(Object.keys(full).sort(), Object.keys(schema.properties).sort());
  assert.equal(readStepResult(JSON.stringify(full), true).path, 'structured');
  assert.equal(markerLines({ add: ['A'], drop: ['B'], notes: ['C'] }), 'ROADMAP+ A\nROADMAP- B\nNOTE+ C');
});

test('assertion claims retain all 40 IDs on both paths, including text bullets and lowercase IDs', () => {
  const claims = Array.from({ length: 40 }, (_, index) => `A${index + 1}`);
  const json = readStepResult(JSON.stringify({ ...full, claims: claims.map(id => id.toLowerCase()) }), true);
  const text = readStepResult(`${claims.map(id => `- CLAIM+ ${id.toLowerCase()}`).join('\n')}\nSTEP RESULT: done`, false);
  for (const read of [json, text]) {
    assert.notEqual(read.path, 'malformed');
    if (read.path !== 'malformed') assert.deepEqual(read.result.claims, claims);
  }
});
