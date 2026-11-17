/** Shared wording for what an agent is doing, used by the chat status, the activity cards and voice chat. */
const verbs: Record<string, string> = { Read: 'Reading', Run: 'Running', Edit: 'Editing', Write: 'Writing', Search: 'Searching', 'Find files': 'Finding files',
  'List files': 'Listing files', Fetch: 'Fetching', 'Web search': 'Searching the web for', Delegate: 'Delegating', 'Update to-do list': 'Updating the to-do list', Plan: 'Planning' };
/** "Run" reads as a label; "Running" reads like a person telling you what they are doing. */
export const doing = (title: string) => verbs[title] ?? title;

const kinds: [RegExp, string, string][] = [
  [/^Read/, 'Read {n} file', 'Read {n} files'], [/^Run/, 'Ran {n} command', 'Ran {n} commands'], [/^(Edit|Write)/, 'Edited {n} file', 'Edited {n} files'],
  [/^(Search|Find|List)/, '{n} search', '{n} searches'], [/^(Web|Fetch)/, '{n} web lookup', '{n} web lookups'],
];
/** "Read 3 files · Ran 2 commands · 1 other step" for a run of tool calls. */
export function summarize(titles: string[]): string {
  const counts = new Map<string, number>(); let other = 0;
  for (const title of titles) {
    const kind = kinds.find(([pattern]) => pattern.test(title));
    if (kind) counts.set(kind[1], (counts.get(kind[1]) ?? 0) + 1); else other++;
  }
  const parts = kinds.flatMap(([, one, many]) => { const n = counts.get(one); return n ? [(n === 1 ? one : many).replace('{n}', String(n))] : []; });
  if (other) parts.push(`${other} other step${other === 1 ? '' : 's'}`);
  return parts.join(' · ');
}
