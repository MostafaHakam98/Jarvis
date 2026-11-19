export interface DiffLine { kind: 'same' | 'add' | 'remove'; text: string; before?: number; after?: number }

/** Bounded line comparison. Large rewrites fall back to exact removed/added blocks. */
export function checkpointDiff(before: string, after: string): { lines: DiffLine[]; simplified: boolean } {
  const a = before === '' ? [] : before.split('\n'), b = after === '' ? [] : after.split('\n');
  const lines: DiffLine[] = [];
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) {
    lines.push({ kind: 'same', text: a[start]!, before: start + 1, after: start + 1 }); start++;
  }
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start, simplified = (n + 1) * (m + 1) > 250_000;
  let i = start, j = start;
  if (simplified) {
    while (i < endA) { lines.push({ kind: 'remove', text: a[i]!, before: ++i }); }
    while (j < endB) { lines.push({ kind: 'add', text: b[j]!, after: ++j }); }
  } else {
    const width = m + 1, table = new Uint32Array((n + 1) * width);
    for (let x = n - 1; x >= 0; x--) for (let y = m - 1; y >= 0; y--) {
      table[x * width + y] = a[start + x] === b[start + y] ? table[(x + 1) * width + y + 1]! + 1
        : Math.max(table[(x + 1) * width + y]!, table[x * width + y + 1]!);
    }
    while (i < endA || j < endB) {
      if (i < endA && j < endB && a[i] === b[j]) lines.push({ kind: 'same', text: a[i]!, before: ++i, after: ++j });
      else if (i < endA && (j === endB || table[(i - start + 1) * width + j - start]! >= table[(i - start) * width + j - start + 1]!)) {
        lines.push({ kind: 'remove', text: a[i]!, before: ++i });
      } else lines.push({ kind: 'add', text: b[j]!, after: ++j });
    }
  }
  while (i < a.length) lines.push({ kind: 'same', text: a[i]!, before: ++i, after: ++j });
  return { lines, simplified };
}

/** Hide long unchanged regions, retaining context around every edit. */
export function diffContext(lines: DiffLine[], context = 3): (DiffLine | { omitted: number })[] {
  const result: (DiffLine | { omitted: number })[] = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i]!.kind !== 'same') { result.push(lines[i++]!); continue; }
    let end = i; while (end < lines.length && lines[end]!.kind === 'same') end++;
    const left = i === 0 ? 0 : Math.min(context, end - i);
    const right = end === lines.length ? 0 : Math.min(context, end - i - left);
    if (end - i <= left + right + 1) result.push(...lines.slice(i, end));
    else {
      result.push(...lines.slice(i, i + left), { omitted: end - i - left - right }, ...lines.slice(end - right, end));
    }
    i = end;
  }
  return result;
}
