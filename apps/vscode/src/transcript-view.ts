import type { Entry } from './chat.js';

/** A display projection only: the saved transcript and pending approvals stay intact. */
export function visibleEntries(entries: Entry[], finalOnly: boolean, busy: boolean, workerId?: string): Entry[] {
  const owned = entries.filter(entry => entry.kind === 'user' && !workerId || entry.kind === 'ask' || entry.kind === 'notice' || entry.kind === 'divider'
    || entry.kind === 'worker' && entry.id === `worker:${workerId}`
    || entry.kind !== 'worker' && entry.workerId === workerId);
  if (!finalOnly || workerId) return owned;
  const result: Entry[] = [];
  let turn: Entry[] = [];
  const flush = (active: boolean) => {
    const answer = [...turn].reverse().find(entry => entry.kind === 'assistant' && entry.text.trim());
    const complete = !active && answer && turn.some((entry, index) => entry.kind === 'done' && index > turn.indexOf(answer))
      && !turn.slice(turn.indexOf(answer) + 1).some(entry => entry.kind === 'tool' || entry.kind === 'thinking')
      && !turn.some(entry => entry.kind === 'notice' && (entry.tone === 'error' || /^Stopped\b/.test(entry.text)) || entry.kind === 'ask' && entry.state === 'pending');
    result.push(...(complete ? turn.filter(entry => entry === answer || entry.kind === 'user' || entry.kind === 'notice' || entry.kind === 'divider') : turn));
    turn = [];
  };
  for (const entry of owned) {
    if (entry.kind === 'user' || entry.kind === 'divider') flush(false);
    turn.push(entry);
  }
  flush(busy);
  return result;
}

/** Stable depth-first ordering; malformed imported parent links cannot create a loop. */
export function agentTree(entries: Entry[]): { entry: Extract<Entry, { kind: 'worker' }>; depth: number }[] {
  const workers = entries.filter((entry): entry is Extract<Entry, { kind: 'worker' }> => entry.kind === 'worker');
  const result: ReturnType<typeof agentTree> = [];
  const visited = new Set<string>();
  const visit = (entry: typeof workers[number], depth: number) => {
    if (visited.has(entry.id)) return;
    visited.add(entry.id); result.push({ entry, depth });
    for (const child of workers) if (`worker:${child.parentId}` === entry.id) visit(child, depth + 1);
  };
  for (const entry of workers) if (!workers.some(parent => parent.id === `worker:${entry.parentId}`)) visit(entry, 1);
  for (const entry of workers) visit(entry, 1);
  return result;
}
