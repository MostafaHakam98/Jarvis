import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasSection, insertItems, parseItem, parseProposals, parseRoadmap, renderRoadmap, roadmapKey, roadmapSections, setMark } from './roadmap.js';
import { choose, observe, outUntil, refused, succeeded, type QuotaBook } from './quota.js';

const ROADMAP = `# HIVE frontend roadmap

Intro text that is not an item.

## Now
- [x] Router and layout shell
- [ ] Settings page
  - [ ] nested detail stays with its parent
- [ ] Gate: Merge the settings MR on GitLab (until \`git merge-base --is-ancestor HEAD origin/devel\`)
* [ ] Dashboard widgets
- [-] Old carousel idea
- [ ] ~~Struck idea~~
`;

test('a Markdown checklist becomes ordered roadmap items with gates, checks and marks', () => {
  const items = parseRoadmap(ROADMAP);
  assert.deepEqual(items.map(item => [item.text, item.mark, item.kind]), [
    ['Router and layout shell', 'done', 'task'], ['Settings page', 'todo', 'task'], ['nested detail stays with its parent', 'todo', 'task'],
    ['Merge the settings MR on GitLab', 'todo', 'gate'], ['Dashboard widgets', 'todo', 'task'], ['Old carousel idea', 'dropped', 'task'], ['Struck idea', 'dropped', 'task']]);
  assert.equal(items[3]!.until, 'git merge-base --is-ancestor HEAD origin/devel');
  assert.equal(roadmapKey('  Settings Page. '), roadmapKey('settings page'), 'small edits keep an item\'s identity');
  assert.deepEqual(parseItem('gate: Ask the security team (until `test -f approved`)'), { text: 'Ask the security team', kind: 'gate', until: 'test -f approved' });
});

test('marking and inserting change only the lines they must, and keep nested items with their parent', () => {
  const marked = setMark(ROADMAP, roadmapKey('Settings page'), 'done');
  assert.match(marked, /- \[x\] Settings page/);
  assert.equal(marked.split('\n').filter((line, index) => line !== ROADMAP.split('\n')[index]).length, 1, 'one line changed');
  const inserted = insertItems(ROADMAP, ['Settings validation', 'settings page'], roadmapKey('Settings page'));
  const lines = inserted.split('\n');
  assert.equal(lines.indexOf('- [ ] Settings validation'), lines.indexOf('  - [ ] nested detail stays with its parent') + 1, 'after the nested child');
  assert.equal(inserted.match(/Settings page/gi)!.length, 1, 'existing items are not duplicated');
  assert.equal(insertItems('', ['First']), '- [ ] First\n');
  assert.equal(renderRoadmap([{ text: 'Merge', kind: 'gate', until: 'true', mark: 'todo' }, { text: 'Ship', kind: 'task', mark: 'done' }]), '- [ ] Gate: Merge (until `true`)\n- [x] Ship');
  const crlf = setMark('- [ ] A\r\n- [ ] B\r\n', roadmapKey('B'), 'dropped');
  assert.equal(crlf, '- [ ] A\r\n- [-] B\r\n', 'Windows line endings survive');
});

test('roadmap proposals are read from ROADMAP+ and ROADMAP- lines, deduplicated and capped', () => {
  const reply = 'Done the page.\nROADMAP+ Add keyboard shortcuts\n- ROADMAP+: "Add keyboard shortcuts"\nROADMAP- Old carousel idea\nroadmap + lowercase works\nSTEP RESULT: done';
  assert.deepEqual(parseProposals(reply), { add: ['Add keyboard shortcuts', 'lowercase works'], drop: ['Old carousel idea'] });
  assert.equal(parseProposals(Array.from({ length: 9 }, (_, index) => `ROADMAP+ item ${index}`).join('\n')).add.length, 5);
});

test('the quota governor keeps a reserve, switches to a fallback and waits for the earliest reset', () => {
  const book: QuotaBook = {}; const now = 1_000_000_000_000;
  observe(book, 'claude', { windows: [{ label: '5h', usedPercent: 93, resetsAt: now / 1000 + 3600 }] }, now);
  assert.equal(outUntil(book, 'claude', 10, now), now + 3_600_000, 'at 93% with a 10% reserve, Claude is kept for you');
  assert.equal(outUntil(book, 'claude', 0, now), undefined, 'without a reserve it may still be used');
  assert.deepEqual(choose(book, 'claude', ['codex'], 10, now), { agent: 'codex' });
  const until = refused(book, 'codex', undefined, now);
  assert.equal(until, now + 20 * 60_000, 'unknown reset: a 20 minute backoff');
  assert.equal(refused(book, 'codex', undefined, now), now + 40 * 60_000, 'consecutive refusals back off further');
  assert.deepEqual(choose(book, 'claude', ['codex'], 10, now), { until: now + 40 * 60_000 }, 'everyone out: wait for the earliest');
  succeeded(book, 'codex');
  assert.deepEqual(choose(book, 'claude', ['codex'], 10, now), { agent: 'codex' });
  assert.equal(refused(book, 'gemini', now + 5_000, now), now + 65_000, 'a known reset waits one extra minute');
});

const DESIGN = `# Frontend roadmap

## 0. Summary
- [ ] Not a milestone item (outside the section)

## 9. Milestones

### M1 \u2014 Foundations

- [x] Enable CI gates
- [ ] **Split to #113** \u2014 consolidate the HTTP clients
- [~] One \`tokens.css\` for the whole shell. Partly done: the fork is deleted.
- [ ] Adopt one date library; establish UTC at the wire boundary

  **Detail paragraph:** convert once at the presentation edge.

**Acceptance criteria**

- [ ] Zero \`fetch(\` calls remain outside \`services/http/\`
- [→] **Owned by M2.** Exactly one file defines design tokens
- [x] The architecture rules are written down

### M2 \u2014 Shared UI kit

- [ ] Build the token layer first
`;

test('a long design document: one section, criteria apart from work, partial and delegated items, details for the agent', () => {
  const items = parseRoadmap(DESIGN, { section: 'M1' });
  const work = items.filter(item => !item.criterion); const criteria = items.filter(item => item.criterion);
  assert.deepEqual(work.map(item => [item.text, item.mark, !!item.partial]), [
    ['Enable CI gates', 'done', false], ['One `tokens.css` for the whole shell. Partly done: the fork is deleted.', 'todo', true], ['Adopt one date library; establish UTC at the wire boundary', 'todo', false]]);
  assert.match(work[2]!.detail!, /Detail paragraph:\*\* convert once|Detail paragraph/);
  assert.deepEqual(criteria.map(item => [item.text, item.mark]), [['Zero `fetch(` calls remain outside `services/http/`', 'todo'], ['The architecture rules are written down', 'done']],
    'the pointer "[→]" and the delegated "Split to" item are not work');
  assert.equal(parseRoadmap(DESIGN, { section: 'M2' }).map(item => item.text).join(), 'Build the token layer first');
  assert.equal(parseRoadmap(DESIGN, { section: 'nothing like this' }).length, 0);
  assert.ok(hasSection(DESIGN, 'm1 foundations')); assert.ok(!hasSection(DESIGN, 'M7'));
  const sections = roadmapSections(DESIGN);
  assert.deepEqual(sections.find(section => section.title.startsWith('M1'))!, { title: 'M1 \u2014 Foundations', level: 3, todo: 2, done: 1, criteria: 2 });
  // Marking a partial item done; inserting after an item's own paragraph, inside the section.
  const marked = setMark(DESIGN, roadmapKey('One `tokens.css` for the whole shell. Partly done: the fork is deleted.'), 'done', { section: 'M1' });
  assert.match(marked, /- \[x\] One `tokens.css`/);
  assert.equal(setMark(DESIGN, work[1]!.key, 'todo', { section: 'M1' }), DESIGN, 'a partial item is not reset to unchecked');
  const inserted = insertItems(DESIGN, ['Date library codemod'], work[2]!.key, { section: 'M1' }).split('\n');
  assert.equal(inserted[inserted.indexOf('- [ ] Date library codemod') - 1], '  **Detail paragraph:** convert once at the presentation edge.');
});
