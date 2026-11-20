import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findHandoffs, handoffMarkdown, lastHandoff, meaningful } from './handoff.js';
import { renderReply } from '../handoff-view.js';
import { readAloudText } from '../speech-text.js';

const v2 = `Implemented the parser.

---

**Handoff · Saycraft** · ✅ Completed

- **Changed:** Parser and card renderer
- **Checks:** \`npm test\` passed (observed); live scan (reported)
- **State:** \`FT-x-HA\` @ \`9efeee6\`, uncommitted
- **Open:** Mostafa to choose the default window
- **Next:** Run Catch-up on two projects
- **Evidence:** \`apps/vscode/src/catchup/\`; \`docs/product/catch-up.md\``;

const v1 = `Done.

\`\`\`text
Task handoff v1
Project: Saycraft /home/me/Saycraft
Outcome: partial; installed the skill
Checks: 17 tests passed
State: branch FT-x, uncommitted
Open: none
Next: Use project-catchup
Evidence: skills/project-catchup/
End task handoff
\`\`\``;

test('version 2 receipts parse with status, every field and their position', () => {
  const [match] = findHandoffs(v2);
  assert.ok(match);
  assert.equal(match.handoff.version, 2);
  assert.equal(match.handoff.project, 'Saycraft');
  assert.equal(match.handoff.outcome, 'completed');
  assert.equal(match.handoff.next, 'Run Catch-up on two projects');
  assert.equal(match.handoff.checks, '`npm test` passed (observed); live scan (reported)');
  assert.equal(v2.slice(match.start).startsWith('**Handoff'), true);
  assert.equal(v2.slice(match.end).trim(), '');
});

test('fenced version 1 receipts still parse; the outcome splits into status and summary', () => {
  const handoff = lastHandoff(v1)!;
  assert.equal(handoff.version, 1);
  assert.equal(handoff.project, 'Saycraft');
  assert.equal(handoff.outcome, 'partial');
  assert.equal(handoff.changed, 'installed the skill');
  assert.equal(meaningful(handoff.open), false);
});

test('incomplete, reordered or unknown-status receipts are not receipts', () => {
  assert.equal(findHandoffs(v2.replace('- **Next:** Run Catch-up on two projects\n', '')).length, 0);
  assert.equal(findHandoffs(v2.replace('**Checks:**', '**Verified:**')).length, 0);
  assert.equal(findHandoffs(v2.replace('✅ Completed', 'Great')).length, 0);
  assert.equal(findHandoffs('Use the `Task handoff v1` block next time.').length, 0);
});

test('the Markdown form round-trips, and the newest of several receipts wins', () => {
  const handoff = lastHandoff(v2)!;
  assert.deepEqual(lastHandoff(handoffMarkdown(handoff)), handoff);
  const twice = `${v1}\n\n${v2}`;
  assert.equal(findHandoffs(twice).length, 2);
  assert.equal(lastHandoff(twice)!.version, 2);
});

test('replies render the receipt as a card, keep surrounding text, and drop the rule before it', () => {
  const { html, handoffs } = renderReply(v2);
  assert.equal(handoffs.length, 1);
  assert.match(html, /<p>Implemented the parser\.<\/p>/);
  assert.match(html, /class="handoffCard tone-green"/);
  assert.match(html, /<span class="handoffTag observed">observed<\/span>/);
  assert.match(html, /handoffChip/);
  assert.doesNotMatch(html, /<hr>/);
  assert.doesNotMatch(html, /\*\*Changed/);
  // A reply without a receipt renders exactly as before.
  assert.equal(renderReply('Plain **text**').html, '<p>Plain <strong>text</strong></p>');
});

test('reading a reply aloud skips its receipt', () => {
  const spoken = readAloudText(v2);
  assert.match(spoken, /Implemented the parser/);
  assert.doesNotMatch(spoken, /Handoff|Run Catch-up/);
});
