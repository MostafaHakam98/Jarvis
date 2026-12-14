import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handoffBrief } from './handoff-brief.js';

test('switch briefs keep the goal and newest update within a hard budget', () => {
  const said = [{ role: 'user' as const, text: 'Build the checkout' }, ...Array.from({ length: 40 }, (_, i) => ({ role: 'assistant' as const, text: `Step ${i}: ${'detail '.repeat(1000)}` })), { role: 'user' as const, text: 'Now check tax rounding' }];
  const brief = handoffBrief({ from: 'Claude', said, files: ['checkout.ts', 'checkout.ts'], budget: 4000 });
  assert.ok(brief.text.length <= 4000);
  assert.ok(brief.fullTokens > brief.tokens * 10);
  assert.match(brief.text, /Original task: Build the checkout/);
  assert.match(brief.text, /User: Now check tax rounding/);
  assert.equal(brief.text.match(/checkout.ts/g)?.length, 1);
  assert.ok(brief.omitted > 0);
});

test('returning agents get delta context and even small budgets are respected', () => {
  const said = [{ role: 'assistant' as const, text: 'Codex completed validation' }];
  assert.match(handoffBrief({ from: 'Codex', said, returning: true }).text, /you are back/);
  assert.ok(handoffBrief({ from: 'Codex', said, budget: 80 }).text.length <= 80);
});
