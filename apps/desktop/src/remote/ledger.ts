import type { AgentId, Usage } from '../../../vscode/src/agents/types.js';
import type { Autopilot, AutopilotItem } from './autopilot.js';
import type { ResultPath } from './step-result.js';

/**
 * The outcome ledger: what each Autopilot roadmap item cost. Every background turn (planning, a step, a review) reports its
 * provider usage, and Autopilot adds it to the item's tally for that mission step. A turn whose provider reported no token
 * counts adds to the turns and time but not to the tokens, so a total says how much of it is unknown instead of counting it
 * as zero. Older records without a ledger still load: their cost is "not recorded", never zero.
 */
export interface Tally {
  /** Agent turns, and their wall time in milliseconds. */
  turns: number; ms: number;
  /** Turns whose provider reported token counts, and the sums over those turns only: absent until one does. */
  counted: number; inputTokens?: number; outputTokens?: number;
  /** Turns whose provider reported a cost, and its sum in US dollars over those turns only. */
  priced: number; costUsd?: number;
  /** Turns a usage limit refused before any work: not retries. */
  refused: number;
  /** The providers that ran these turns. */
  agents: AgentId[];
  /** How each run's step result was read: the JSON result, the text markers, or neither. Absent before any was read. */
  results?: Partial<Record<ResultPath, number>>;
}
export type ReviewVerdict = 'approved' | 'changes' | 'not reviewed' | 'skipped';
export interface ItemLedger {
  /** Turns per mission step ("plan", "step-2", "review"), summed over every pass of the item. */
  steps: Record<string, Tally>;
  /** When work on the item first started, and when its last turn ended. */
  firstAt?: number; lastAt?: number;
  /** The reviewer's verdict, and which provider gave it. */
  review?: { verdict: ReviewVerdict; agent?: AgentId };
}
export interface Turn { agent: AgentId; usage?: Usage | undefined; ms: number; at: number; limited?: boolean | undefined }

const empty = (): Tally => ({ turns: 0, ms: 0, counted: 0, priced: 0, refused: 0, agents: [] });
const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Adds one turn to the item's tally for its mission step. */
export function recordTurn(ledger: ItemLedger, step: string, turn: Turn): void {
  const tally = ledger.steps[step] ??= empty();
  tally.turns++; tally.ms += Math.max(0, Math.round(turn.ms));
  if (!tally.agents.includes(turn.agent)) tally.agents.push(turn.agent);
  if (turn.limited) tally.refused++;
  const input = turn.usage?.inputTokens; const output = turn.usage?.outputTokens;
  if (amount(input) || amount(output)) {
    tally.counted++;
    if (amount(input)) tally.inputTokens = (tally.inputTokens ?? 0) + input;
    if (amount(output)) tally.outputTokens = (tally.outputTokens ?? 0) + output;
  }
  const cost = turn.usage?.costUsd;
  if (amount(cost)) { tally.priced++; tally.costUsd = (tally.costUsd ?? 0) + cost; }
  ledger.firstAt ??= turn.at - Math.max(0, turn.ms); ledger.lastAt = Math.max(ledger.lastAt ?? 0, turn.at);
}
/** Records how a step's result was read, next to that step's turns. */
export function recordResult(ledger: ItemLedger, step: string, path: ResultPath): void {
  const tally = ledger.steps[step] ??= empty();
  (tally.results ??= {})[path] = (tally.results[path] ?? 0) + 1;
}
/** The sum of tallies; token and cost sums exist only when some turn reported them. */
export function sum(tallies: Tally[]): Tally {
  const total = empty();
  for (const tally of tallies) {
    total.turns += tally.turns; total.ms += tally.ms; total.counted += tally.counted; total.priced += tally.priced; total.refused += tally.refused;
    if (tally.inputTokens !== undefined) total.inputTokens = (total.inputTokens ?? 0) + tally.inputTokens;
    if (tally.outputTokens !== undefined) total.outputTokens = (total.outputTokens ?? 0) + tally.outputTokens;
    if (tally.costUsd !== undefined) total.costUsd = (total.costUsd ?? 0) + tally.costUsd;
    for (const agent of tally.agents) if (!total.agents.includes(agent)) total.agents.push(agent);
    for (const [path, count] of Object.entries(tally.results ?? {}) as [ResultPath, number][]) (total.results ??= {})[path] = (total.results[path] ?? 0) + count;
  }
  return total;
}
/**
 * What an item cost: undefined when it ran (it has a mission) but no turn was recorded, as in records made before the
 * ledger existed; an empty tally when it never ran.
 */
export function itemTally(item: Pick<AutopilotItem, 'mission' | 'ledger'>): Tally | undefined {
  const tally = sum(Object.values(item.ledger?.steps ?? {}));
  return tally.turns || !item.mission ? tally : undefined;
}
/** The Autopilot total: the sum of its items' recorded turns, and how many items ran without a record. */
export function runTally(items: Pick<AutopilotItem, 'mission' | 'ledger'>[], overhead?: ItemLedger): { tally: Tally; unrecorded: number } {
  const tallies = items.map(itemTally);
  return { tally: sum([...tallies.filter((tally): tally is Tally => !!tally), ...Object.values(overhead?.steps ?? {})]), unrecorded: tallies.filter(tally => !tally).length };
}
/** Turns that repeated a step of the item (repairs, retries, restarts, second passes); refused turns do not count. */
export function retries(ledger: ItemLedger | undefined): number {
  return Object.values(ledger?.steps ?? {}).reduce((total, tally) => total + Math.max(0, tally.turns - tally.refused - 1), 0);
}
const RESULT_WORDS: Record<ResultPath, string> = { structured: 'JSON', text: 'text', malformed: 'unreadable' };
/** How the item's step results were read: "step results 2 JSON, 1 text"; empty when none was recorded. */
export function resultsText(tally: Tally | undefined): string {
  const counts = (['structured', 'text', 'malformed'] as const).filter(path => tally?.results?.[path]).map(path => `${tally!.results![path]} ${RESULT_WORDS[path]}`);
  return counts.length ? `step results ${counts.join(', ')}` : '';
}
export const tokens = (tally: Tally) => (tally.inputTokens ?? 0) + (tally.outputTokens ?? 0);
const exact = (value: number) => Math.round(value).toLocaleString('en-US');
const short = (value: number) => value < 1000 ? String(Math.round(value)) : value < 999_500 ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k` : `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
/** A duration as people read it: "<1 min", "14 min", "2.5 h", "3.1 days". */
export function duration(ms: number): string {
  const minutes = Math.round(Math.max(0, ms) / 60_000);
  return ms > 0 && minutes === 0 ? '<1 min' : minutes < 120 ? `${minutes} min` : minutes < 48 * 60 ? `${(minutes / 60).toFixed(1)} h` : `${(minutes / 1440).toFixed(1)} days`;
}
/** Tokens with what is unknown said plainly: "12.3k tokens", "12.3k tokens + unknown (1 of 4 turns unreported)", "tokens unknown". */
export function tokensText(tally: Tally | undefined, full = false): string {
  if (!tally) return 'usage not recorded';
  if (!tally.turns) return 'no agent turns';
  if (!tally.counted) return `tokens unknown (${plural(tally.turns, 'turn')} unreported)`;
  const shown = `${(full ? exact : short)(tokens(tally))} tokens`;
  const missing = tally.turns - tally.counted;
  return missing ? `${shown} + unknown (${missing} of ${plural(tally.turns, 'turn')} unreported)` : shown;
}
/** One cost line: tokens, turns and agent time; full adds the input/output split and any reported cost. */
export function costText(tally: Tally | undefined, full = false): string {
  if (!tally || !tally.turns) return tokensText(tally, full);
  const split = full && tally.counted ? ` (in ${exact(tally.inputTokens ?? 0)} / out ${exact(tally.outputTokens ?? 0)})` : '';
  const price = full && tally.priced ? ` · ${tally.priced < tally.turns ? 'at least ' : ''}$${(tally.costUsd ?? 0).toFixed(2)} reported by the provider` : '';
  return `${tokensText(tally, full)}${split} · ${plural(tally.turns, 'turn')} · ${duration(tally.ms)} agent time${price}`;
}
/** The Autopilot total for the pane card and digests. */
export function totalText(items: Pick<AutopilotItem, 'mission' | 'ledger'>[], full = false, overhead?: ItemLedger): string {
  const { tally, unrecorded } = runTally(items, overhead);
  return `${costText(tally, full)}${unrecorded ? ` + ${plural(unrecorded, 'item')} with usage not recorded` : ''}`;
}

const line = (text: string) => text.replace(/\s+/g, ' ').trim();
const when = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
/** An item's wall time: from its first turn until it finished (or now, while it is still open). */
function wall(item: AutopilotItem, now: number): number | undefined {
  const first = item.ledger?.firstAt; if (first === undefined) return undefined;
  const open = !['done', 'failed', 'skipped'].includes(item.state);
  return Math.max(0, (open ? now : item.endedAt ?? item.ledger?.lastAt ?? now) - first);
}
function itemLine(item: AutopilotItem, now: number): string {
  const tally = itemTally(item); const elapsed = wall(item, now); const repeats = retries(item.ledger);
  const providers = tally?.agents.length ? tally.agents.join(', ') : '';
  const review = item.ledger?.review ? `review ${item.ledger.review.verdict}${item.ledger.review.agent ? ` by ${item.ledger.review.agent}` : ''}` : '';
  return `- **${line(item.text)}**: ${[costText(tally, true), elapsed !== undefined ? `${duration(elapsed)} wall time` : '', tally?.turns ? plural(repeats, 'retry', 'retries') : '',
    providers, resultsText(sum(Object.values(item.ledger?.steps ?? {}))), review, item.verdict ? `mission ${item.verdict}` : '', item.commit ? `commit ${item.commit}` : '', item.state !== 'done' && item.note ? line(item.note) : ''].filter(Boolean).join(' · ')}`;
}
/**
 * The run's outcome report as Markdown: accepted, set-aside and dropped items with what each cost, the total, the cost per
 * accepted item and the time spent waiting for you. Telegram renders the same text, so it uses lists rather than tables.
 */
export function outcomeReport(autopilot: Autopilot, run: { now: number; workMs: number; waitedMs: number }): string {
  const tasks = autopilot.items.filter(item => item.kind === 'task'); const gates = autopilot.items.filter(item => item.kind === 'gate');
  const accepted = tasks.filter(item => item.state === 'done' && (item.mission || item.ledger));
  const outside = tasks.filter(item => item.state === 'done' && !item.mission && !item.ledger);
  const aside = tasks.filter(item => item.state === 'failed'); const dropped = tasks.filter(item => item.state === 'skipped');
  const open = tasks.filter(item => !['done', 'failed', 'skipped'].includes(item.state));
  const result = autopilot.state === 'stopped' ? 'stopped by you' : autopilot.state === 'done' ? autopilot.verdict === 'reached' ? 'endpoint reached' : autopilot.verdict === 'partial' ? 'endpoint partly reached' : 'endpoint not reached' : autopilot.state;
  const all = runTally(autopilot.items, autopilot.validationLedger); const own = runTally(accepted);
  const per = (total: { tally: Tally; unrecorded: number }) => {
    if (!total.tally.counted) return 'unknown';
    const partial = total.tally.counted < total.tally.turns || total.unrecorded > 0;
    return `${partial ? 'at least ' : ''}${exact(tokens(total.tally) / accepted.length)} tokens`;
  };
  const section = (title: string, list: AutopilotItem[]) => list.length ? ['', `## ${title} (${list.length})`, ...list.map(item => itemLine(item, run.now))] : [];
  const started = autopilot.startedAt; const ended = autopilot.finishedAt ?? run.now;
  return [`# Autopilot ${autopilot.name}: outcome report`, '',
    `- Result: ${result}`, `- Endpoint: ${line(autopilot.endpoint)}`,
    `- Repository: ${autopilot.repository}${autopilot.branch ? `, branch ${autopilot.branch}` : ''}`,
    ...(started ? [`- Run: ${when(started)} to ${autopilot.finishedAt ? when(autopilot.finishedAt) : 'now'} (${duration(ended - started)})`] : []),
    `- Jarvis work: ${duration(run.workMs)} · waiting for you: ${duration(run.waitedMs)}`,
    `- Items: ${accepted.length} accepted, ${aside.length} set aside, ${dropped.length} dropped${open.length ? `, ${open.length} open` : ''}${outside.length ? `, ${outside.length} checked off outside Autopilot` : ''}${gates.length ? `; ${plural(gates.length, 'gate')}` : ''}`,
    `- Total: ${totalText(autopilot.items, true, autopilot.validationLedger)} · ${plural(autopilot.items.reduce((count, item) => count + retries(item.ledger), 0), 'retry', 'retries')}`,
    `- Cost per accepted item: ${!accepted.length ? 'no accepted items' : !all.tally.counted ? 'unknown (no turn reported its tokens)'
      : `${per(all)} counting all recorded work (set-aside and dropped items included); ${per(own)} for the accepted items alone`}`,
    ...section('Accepted', accepted), ...section('Set aside', aside), ...section('Dropped', dropped), ...section('Still open', open),
    '', 'Tokens a provider did not report are shown as unknown, never counted as zero. Turns are agent sessions (planning, steps and reviews); agent time is their wall time.',
  ].join('\n');
}
