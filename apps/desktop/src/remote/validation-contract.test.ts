import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readContract, readValidation, validationLines, type ValidationContract } from './validation-contract.js';

const contract: ValidationContract = { version: 1, source: 'revision', rounds: 0, approvedAt: 1,
  assertions: [{ id: 'A1', text: 'The settings test passes.' }, { id: 'A2', text: 'The build succeeds.' }] };

test('contract parsing assigns IDs locally, accepts provider commentary and fences, and rejects invalid drafts', () => {
  const value = { version: 1, assertions: [{ id: 'injected', text: 'The build passes.' }] };
  const expected = [{ id: 'A1', text: 'The build passes.' }];
  assert.deepEqual(readContract(`Looking at the section.\n${JSON.stringify(value)}`), expected);
  assert.deepEqual(readContract(`Draft:\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``), expected);
  for (const assertions of [[], [{ text: '' }], [{ text: 'x'.repeat(601) }], [{ text: 'same' }, { text: 'same' }], Array.from({ length: 41 }, (_, i) => ({ text: String(i) }))])
    assert.throws(() => readContract(JSON.stringify({ version: 1, assertions })));
  for (const reply of ['ok', '{"version":2,"assertions":[]}', 'x'.repeat(60_001), '{"version":1,"assertions":[']) assert.throws(() => readContract(reply));
});

test('validation requires exact coverage, known unique IDs and explicit evidence; malformed results never pass', () => {
  const met = { id: 'A1', status: 'met', evidence: 'settings.test.ts, host check passes' };
  const unmet = { id: 'A2', status: 'unmet', evidence: 'The build output contains a type error.' };
  const reply = (results: unknown[]) => JSON.stringify({ version: 1, results });
  assert.deepEqual(readValidation(reply([unmet, met]), contract), [unmet, met]);
  for (const results of [[met], [met, met], [met, { ...unmet, id: 'A3' }], [met, { ...unmet, status: 'pass' }], [met, { ...unmet, evidence: '' }], [met, unmet, met]])
    assert.throws(() => readValidation(reply(results), contract));
  const shown = { ...contract, validation: { at: 2, agent: 'codex' as const, stamp: 'snapshot', results: [met, unmet] as ReturnType<typeof readValidation> } };
  assert.match(validationLines(shown).join('\n'), /A2 \[unmet\].*type error/);
  assert.match(validationLines({ ...shown, waived: [{ id: 'A2', at: 3 }] }).join('\n'), /A2 \[skipped by owner\]/);
});
