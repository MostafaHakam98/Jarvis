import type { CheckpointReview, CheckpointSummary } from './checkpoints.js';
import type { ClientMessage } from './protocol.js';

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => { const item = document.createElement(tag); item.textContent = text; return item; };
type Post = (message: ClientMessage) => void;
export function checkpointList(items: CheckpointSummary[], post: Post): HTMLElement {
  const body = node('div'); body.className = 'checkpointBody';
  body.append(node('p', 'Workspace snapshots preserve the state before a task. They do not replace backups or undo external effects.'));
  if (!items.length) body.append(node('p', 'No checkpoints yet. Run a task in a Git repository with code checkpoints enabled.'));
  for (const item of items) {
    const button = node('button', item.label + ' — ' + new Date(item.createdAt).toLocaleString() + (item.complete ? '' : ' (incomplete)') + (item.limited ? ' (limited coverage)' : ''));
    button.className = 'checkpointListItem'; button.addEventListener('click', () => post({ type: 'checkpoints', id: item.id })); body.append(button);
  }
  return body;
}
export function checkpointReview(review: CheckpointReview, post: Post): HTMLElement {
  const body = node('div'); body.className = 'checkpointBody';
  const back = node('button', 'All checkpoints'); back.addEventListener('click', () => post({ type: 'checkpoints' })); body.append(back);
  body.append(node('p', review.checkpoint.label));
  body.append(node('p', 'These are workspace changes during the task, including any edits made outside Jarvis. Restore returns selected files to their pre-task state; it keeps the conversation.'));
  body.append(node('p', 'Coverage: Git tracked and nonignored untracked files only. Ignored files and common credential files are not protected. This review does not undo database, network or other external effects.'));
  if (review.checkpoint.limited) body.append(node('p', 'Limited coverage: this repository exceeds the snapshot budget. Source files were prioritized; excluded files are not protected and cannot be restored.'));
  if (review.checkpoint.overlap) body.append(node('p', 'Tasks overlapped in this repository. Review is available; restore is disabled because changes cannot be safely attributed.'));
  if (!review.checkpoint.complete) body.append(node('p', 'This checkpoint is incomplete. Restoration is unavailable.'));
  if (review.skipped.length) {
    const details = node('details'); details.append(node('summary', review.skipped.length + ' excluded files (not protected)'), node('pre', review.skipped.join('\n'))); body.append(details);
  }
  const selected = new Set<string>(); const inputs: HTMLInputElement[] = [];
  const confirmation = node('p'); confirmation.hidden = true;
  const restore = node('button', 'Review selected restore'); restore.className = 'secondary'; restore.disabled = true;
  let confirming = false;
  const reset = () => { confirming = false; confirmation.hidden = true; restore.textContent = 'Review selected restore'; restore.disabled = !selected.size; };
  for (const change of review.changes) {
    const row = node('section'); row.className = 'checkpointFile';
    const label = node('label'); const input = node('input'); input.type = 'checkbox'; input.setAttribute('aria-label', 'Restore ' + change.path);
    input.disabled = change.restored || review.checkpoint.overlap || !review.checkpoint.complete; inputs.push(input);
    input.addEventListener('change', () => { if (input.checked) selected.add(change.path); else selected.delete(change.path); reset(); });
    label.append(input, node('span', change.path + ' (' + change.kind + (change.restored ? ', restored' : '') + ')')); row.append(label);
    const details = node('details'); details.append(node('summary', change.binary ? 'Binary file — contents not displayed' : 'Compare before / after (up to 40,000 characters each)'));
    if (!change.binary) {
      const diff = node('div'); diff.className = 'checkpointDiff';
      for (const [heading, text] of [['Before task', change.before], ['After task', change.after]]) {
        const part = node('div'); part.append(node('strong', heading), node('pre', text ?? '(file absent)')); diff.append(part);
      }
      details.append(diff);
    }
    row.append(details); body.append(row);
  }
  if (!review.changes.length) body.append(node('p', 'No protected file changes recorded.'));
  restore.addEventListener('click', () => {
    if (!confirming) {
      confirming = true; confirmation.textContent = 'Restore these files to their pre-task state? Added files will be deleted: ' + [...selected].join(', ');
      confirmation.hidden = false; restore.textContent = 'Confirm restore selected files'; return;
    }
    post({ type: 'restoreCheckpoint', id: review.checkpoint.id, paths: [...selected], confirmed: true });
    restore.disabled = true; for (const input of inputs) input.disabled = true;
  });
  body.append(confirmation, restore); return body;
}
