import type { CheckpointChange, CheckpointReview, CheckpointSummary } from './checkpoints.js';
import { checkpointDiff, diffContext } from './checkpoint-diff.js';
import type { ClientMessage } from './protocol.js';
import { icon, type icons } from './view.js';

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
  const item = document.createElement(tag); item.textContent = text; item.className = className; return item;
};
/** Decorative only: names come from the text beside it. */
const glyph = (name: keyof typeof icons) => {
  const item = node('span', '', 'checkpointGlyph'); item.setAttribute('aria-hidden', 'true'); item.innerHTML = icon(name); return item;
};
const KINDS: Record<CheckpointChange['kind'], { letter: string; label: string }> = {
  added: { letter: 'A', label: 'Added' }, modified: { letter: 'M', label: 'Modified' }, deleted: { letter: 'D', label: 'Deleted' },
};
/** The one-letter status mark used by source control views. A restored file is shown neutral. */
const kindMark = (change: CheckpointChange) => {
  const item = node('span', KINDS[change.kind].letter, 'checkpointKind ' + (change.restored ? 'restored' : change.kind));
  item.setAttribute('aria-hidden', 'true'); return item;
};
/** File name first, its folder after it in a quieter tone, so long paths stay scannable. */
const pathLabel = (path: string, className: string) => {
  const at = path.lastIndexOf('/'); const box = node('span', '', className);
  box.append(node('strong', path.slice(at + 1)));
  if (at > 0) box.append(node('small', path.slice(0, at)));
  return box;
};
type Post = (message: ClientMessage) => void;
const button = (text: string, action: () => void, className = '') => {
  const item = node('button', text, className); item.type = 'button'; item.addEventListener('click', action); return item;
};
const date = (time: number) => new Date(time).toLocaleString();
export function checkpointList(items: CheckpointSummary[], post: Post): HTMLElement {
  const body = node('div', '', 'checkpointBody checkpointHistory');
  body.append(node('p', 'Review task changes and restore selected files. Your conversation stays intact.', 'checkpointHint'));
  if (!items.length) body.append(node('p', 'No checkpoints yet. Run a task in a Git repository with code checkpoints enabled.'));
  for (const item of items) {
    const row = button('', () => post({ type: 'checkpoints', id: item.id }), 'checkpointListItem');
    row.append(node('strong', item.label), node('time', date(item.createdAt)),
      node('span', !item.complete ? 'Incomplete' : item.overlap ? 'Review only' : item.limited ? 'Limited coverage' : 'Ready to review', 'checkpointBadge'));
    body.append(row);
  }
  return body;
}

export function checkpointReview(review: CheckpointReview, post: Post) {
  const body = node('div', '', 'checkpointReview');
  const { checkpoint, changes } = review;
  const heading = node('header', '', 'checkpointHeading');
  const back = button('All checkpoints', () => post({ type: 'checkpoints' }), 'checkpointBack'); back.prepend(glyph('chevron'));
  heading.append(back, node('h2', checkpoint.label), node('time', date(checkpoint.createdAt)));
  const stats = node('div', '', 'checkpointStats');
  stats.append(node('strong', changes.length + ' changed files'));
  for (const kind of ['added', 'modified', 'deleted'] as const) {
    const count = changes.filter(change => change.kind === kind).length;
    if (count) stats.append(node('span', count + ' ' + kind, 'checkpointBadge ' + kind));
  }
  heading.append(stats); body.append(heading);

  const coverage = node('details', '', 'checkpointCoverage');
  coverage.append(node('summary', checkpoint.limited ? 'Limited coverage: some files are not protected' : 'Coverage and restore limits'));
  coverage.append(node('p', 'Tracked and nonignored untracked files only. Ignored, credential and oversized files are excluded. Changes may include edits outside Jarvis. Restore affects whole selected files, keeps the conversation, and does not undo database or network effects.'));
  if (checkpoint.limited) coverage.append(node('p', 'The snapshot budget was reached. Source files were prioritized; excluded files cannot be restored.'));
  if (review.skipped.length) {
    const excluded = node('details'); excluded.append(node('summary', review.skipped.length + ' excluded files'), node('pre', review.skipped.join('\n'))); coverage.append(excluded);
  }
  body.append(coverage);
  const blocked = checkpoint.overlap || !checkpoint.complete;
  if (blocked) body.append(node('p', checkpoint.overlap ? 'Review only: tasks overlapped in this repository. Restore is disabled.' : 'Review only: this checkpoint is incomplete. Restore is disabled.', 'checkpointWarning'));

  const workspace = node('div', '', 'checkpointWorkspace');
  const navigator = node('section', '', 'checkpointNavigator'); navigator.setAttribute('aria-label', 'Changed files');
  const filter = node('input'); filter.type = 'search'; filter.placeholder = 'Filter files...'; filter.setAttribute('aria-label', 'Filter changed files');
  const search = node('label', '', 'checkpointSearch'); search.append(glyph('search'), filter);
  const navHead = node('div', '', 'checkpointNavHead'); navHead.append(node('span', 'Files'), node('span', String(changes.length), 'checkpointCount'));
  const list = node('div', '', 'checkpointFiles');
  const noMatches = node('p', 'No matching files.', 'checkpointHint'); noMatches.hidden = true;
  const detail = node('section', '', 'checkpointDetail'); detail.setAttribute('aria-label', 'File comparison');
  navigator.append(navHead, search, list, noMatches); workspace.append(navigator, detail); body.append(workspace);

  const selected = new Set<string>();
  const rows: { change: CheckpointChange; row: HTMLElement; input: HTMLInputElement; open: HTMLButtonElement }[] = [];
  let active: string | undefined, confirming = false, pending = false, stale = false;
  let failure = '';
  const footer = node('footer', '', 'checkpointActions');
  const status = node('p', '', 'checkpointSelection'); status.setAttribute('role', 'status');
  const confirmation = node('div', '', 'checkpointConfirmation'); confirmation.hidden = true;
  const question = node('p'); const paths = node('ul'); confirmation.append(question, paths);
  const actionRow = node('div', '', 'checkpointActionRow');
  const selectAll = button('Select visible', () => {
    for (const row of rows) if (!row.row.hidden && !row.input.disabled) { row.input.checked = true; selected.add(row.change.path); }
    reset();
  });
  const clear = button('Clear', () => { selected.clear(); for (const row of rows) row.input.checked = false; reset(); });
  const cancel = button('Cancel restore', () => { reset(); restore.focus(); }, 'checkpointCancel'); cancel.hidden = true;
  const restore = button('Review selected restore', () => {
    if (!selected.size || blocked || pending || stale) return;
    if (!confirming) {
      confirming = true; question.textContent = 'Restore ' + selected.size + ' selected files to their pre-task state? Added files will be deleted.';
      paths.replaceChildren(...[...selected].map(path => node('li', path)));
      confirmation.hidden = false; cancel.hidden = false; restore.textContent = 'Confirm restore selected files'; return;
    }
    pending = true; restore.disabled = clear.disabled = selectAll.disabled = cancel.disabled = true;
    for (const row of rows) row.input.disabled = true;
    status.textContent = 'Restoring selected files...';
    post({ type: 'restoreCheckpoint', id: checkpoint.id, paths: [...selected], confirmed: true });
  }, 'checkpointRestore');
  function reset() {
    confirming = false; confirmation.hidden = true; cancel.hidden = true; restore.textContent = 'Review selected restore';
    restore.disabled = pending || stale || blocked || !selected.size; clear.disabled = pending || stale || !selected.size;
    selectAll.disabled = pending || stale || !rows.some(row => !row.row.hidden && !row.input.disabled);
    status.textContent = pending ? 'Restoring selected files...' : stale ? failure : selected.size ? selected.size + ' selected for restore' : 'Select files to restore. Review does not change files.';
  }
  actionRow.append(selectAll, clear, cancel, restore); footer.append(status, confirmation, actionRow); body.append(footer);

  function show(change: CheckpointChange) {
    active = change.path;
    for (const row of rows) row.open.setAttribute('aria-pressed', String(row.change.path === active));
    const diff = !change.binary ? checkpointDiff(change.before ?? '', change.after ?? '') : undefined;
    const head = node('div', '', 'checkpointFileHead');
    head.append(kindMark(change), pathLabel(change.path, 'checkpointFilePath'),
      node('span', KINDS[change.kind].label + (change.restored ? ' · Restored' : ''), 'checkpointBadge ' + (change.restored ? 'restored' : change.kind)));
    if (diff) {
      const delta = node('span', '', 'checkpointDelta'); delta.setAttribute('aria-label', 'Lines added and removed');
      delta.append(node('span', '+' + diff.lines.filter(line => line.kind === 'add').length, 'checkpointPlus'), node('span', '−' + diff.lines.filter(line => line.kind === 'remove').length, 'checkpointMinus'));
      head.append(delta);
    }
    const exists = change.kind === 'modified' || (change.kind === 'added' ? !change.restored : change.restored);
    if (exists) { const open = button('Open file', () => post({ type: 'openFile', path: change.path }), 'checkpointOpen'); open.prepend(glyph('file')); head.append(open); }
    const tools = node('div', '', 'checkpointDiffTools');
    // A segmented control: one radio group, arrow keys move between views.
    let mode: 'changes' | 'before' | 'after' = 'changes';
    const modes = node('div', '', 'checkpointSegments'); modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-label', 'Comparison view');
    const segments = ([['changes', 'Changes'], ['before', 'Before task'], ['after', 'After task']] as const).map(([value, text]) => {
      const item = button(text, () => choose(value), 'checkpointSegment'); item.setAttribute('role', 'radio'); item.dataset.value = value;
      item.disabled = change.binary; modes.append(item); return item;
    });
    const mark = () => { for (const item of segments) { const on = item.dataset.value === mode; item.setAttribute('aria-checked', String(on)); item.tabIndex = on ? 0 : -1; } };
    function choose(value: typeof mode, focus = false) {
      mode = value; mark(); paint();
      if (focus) segments.find(item => item.dataset.value === value)?.focus();
    }
    modes.addEventListener('keydown', event => {
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
      if (!step || change.binary) return;
      event.preventDefault();
      const index = segments.findIndex(item => item.dataset.value === mode);
      choose(segments[(index + step + segments.length) % segments.length]!.dataset.value as typeof mode, true);
    });
    mark();
    const wrapLabel = node('label', '', 'checkpointSwitch'); const wrap = node('input'); wrap.type = 'checkbox'; wrap.checked = true;
    wrap.setAttribute('aria-label', 'Wrap code lines'); wrapLabel.append(wrap, node('span', 'Wrap lines'));
    const expandText = node('span');
    const expand = button('', () => { expanded = !expanded; paint(); }, 'checkpointExpand'); expand.append(glyph('chevron'), expandText);
    wrap.disabled = change.binary; tools.append(modes, wrapLabel, expand);
    const content = node('div', '', 'checkpointCode wrap'); content.tabIndex = 0; content.setAttribute('aria-label', 'Code comparison');
    const notice = node('p', '', 'checkpointHint');
    let expanded = false;
    function paint() {
      content.replaceChildren(); notice.textContent = '';
      expand.hidden = mode !== 'changes' || !diff?.lines.some(line => line.kind === 'same');
      expandText.textContent = expanded ? 'Hide unchanged lines' : 'Show unchanged lines';
      expand.classList.toggle('expanded', expanded);
      if (change.binary) { content.append(node('p', 'Binary file. Contents are not displayed; whole-file restore is available when eligible.', 'checkpointEmpty')); return; }
      if (mode !== 'changes') {
        const text = mode === 'before' ? change.before : change.after;
        content.append(node('pre', text ?? '(file absent)')); return;
      }
      if (diff!.simplified) notice.textContent = 'Large rewrite: removed and added blocks are shown without matching interior lines. ';
      if (!diff!.lines.length && change.before !== change.after) content.append(node('p', 'Empty file ' + change.kind + '.', 'checkpointEmpty'));
      if (change.before === change.after) content.append(node('p', change.truncated ? 'No text differences within the truncated preview.' : 'No text differences. Only file metadata changed.', 'checkpointEmpty'));
      const lines = expanded ? diff!.lines : diffContext(diff!.lines);
      for (const line of lines.slice(0, 1200)) {
        if ('omitted' in line) { content.append(node('div', line.omitted + ' unchanged lines hidden', 'checkpointGap')); continue; }
        const row = node('div', '', 'checkpointLine ' + line.kind);
        const before = node('span', String(line.before ?? ''), 'checkpointLineNumber'); before.setAttribute('aria-hidden', 'true');
        const after = node('span', String(line.after ?? ''), 'checkpointLineNumber'); after.setAttribute('aria-hidden', 'true');
        const sign = node('span', line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' ', 'checkpointSign');
        row.append(before, after, sign, node('code', line.text || ' ')); content.append(row);
      }
      if (lines.length > 1200) notice.textContent += 'Showing the first 1,200 comparison rows. Use Before task / After task for the available text preview.';
    }
    wrap.addEventListener('change', () => content.classList.toggle('wrap', wrap.checked));
    detail.replaceChildren(head, tools, notice, content);
    if (change.truncated) detail.append(node('p', 'Preview truncated at 40,000 characters per version. Restore uses the complete saved file, including changes beyond this preview.', 'checkpointWarning'));
    if (change.beforeMode !== undefined && change.afterMode !== undefined && change.beforeMode !== change.afterMode) {
      detail.append(node('p', 'File permissions: ' + change.beforeMode.toString(8).padStart(3, '0') + ' to ' + change.afterMode.toString(8).padStart(3, '0'), 'checkpointHint'));
    }
    paint();
  }
  for (const change of changes) {
    const row = node('div', '', 'checkpointFile');
    const input = node('input'); input.type = 'checkbox'; input.setAttribute('aria-label', 'Restore ' + change.path);
    input.disabled = change.restored || blocked;
    input.addEventListener('change', () => { if (input.checked) selected.add(change.path); else selected.delete(change.path); reset(); });
    const open = button('', () => show(change), 'checkpointFileButton');
    open.title = change.path; open.setAttribute('aria-pressed', 'false');
    open.append(kindMark(change), pathLabel(change.path, 'checkpointPath'),
      node('small', change.restored ? 'Restored' : KINDS[change.kind].label, 'checkpointState ' + (change.restored ? 'restored' : change.kind)));
    row.append(input, open); rows.push({ change, row, input, open }); list.append(row);
  }
  filter.addEventListener('input', () => {
    const query = filter.value.toLocaleLowerCase();
    for (const row of rows) row.row.hidden = !row.change.path.toLocaleLowerCase().includes(query);
    noMatches.hidden = rows.some(row => !row.row.hidden); reset();
  });
  if (changes[0]) show(changes[0]);
  else detail.append(node('p', 'No protected file changes recorded. Excluded files are not part of this review.', 'checkpointEmpty'));
  reset();
  return Object.assign(body, { failed(message: string) {
    if (!pending) return;
    pending = false; stale = true; cancel.disabled = false;
    for (const row of rows) row.input.disabled = row.change.restored || blocked;
    failure = 'Restore did not complete: ' + message + ' Reopen this checkpoint to review its current state before trying again.';
    reset();
    // An I/O failure can follow a partially completed restore. Require a fresh review.
    restore.disabled = selectAll.disabled = clear.disabled = true;
    for (const row of rows) row.input.disabled = true;
  } });
}
