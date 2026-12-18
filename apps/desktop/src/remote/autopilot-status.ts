import type { AutopilotSnapshot, AutopilotView } from '../../../vscode/src/protocol.js';
import type { AutopilotState, ItemState } from './autopilot-policy.js';

/**
 * Autopilot status for surfaces outside the owning host, such as the Jarvis ACP bridge in Yonder. The host that holds
 * Telegram (and so runs the Autopilots) builds it from the same snapshot its Autopilot pane renders and answers it on its
 * existing local owner socket; reading it changes nothing. The format is versioned so a bridge and a host from different
 * builds report a mismatch instead of misreading each other. Answering a decision is a separate request on the same socket
 * (`answerAutopilotDecision()` in `apps/vscode/src/connections/local-owner.ts`) that the host takes through its own decide path.
 */
export const AUTOPILOT_STATUS_VERSION = 1;
const MAX_TEXT = 600; const MAX_DECISIONS = 10; const MAX_CURRENT = 3;
const CURRENT: ItemState[] = ['active', 'review', 'finishing', 'waiting'];
const LIVE: AutopilotState[] = ['running', 'paused'];

/** options: the labels Telegram shows on its buttons; answers: the option to type for each, in the same order (hosts from before answering omit it). */
export interface AutopilotStatusDecision { id: string; kind: string; text: string; options: string[]; answers?: string[]; createdAt: number; mission?: string; stop?: boolean }
export interface AutopilotStatusItem {
  text: string; kind: 'task' | 'gate'; state: ItemState;
  mission?: { name: string; state: string; step?: string; stepsDone: number; steps: number; waiting?: string };
}
export interface AutopilotStatusEntry {
  name: string; repository: string; state: AutopilotState; endpoint: string; hold?: string; verdict?: string; branch?: string; workdir?: string;
  progress: { done: number; total: number; failed: number; waiting: number };
  /** Items in progress: active, in review, finishing, or waiting for an answer. */
  current: AutopilotStatusItem[];
  decisions: AutopilotStatusDecision[];
  startedAt?: number; quotaUntil?: number;
}
export interface AutopilotStatus { version: number; host: string; at: number; autopilots: AutopilotStatusEntry[] }
/** What a reader found: no host holds Telegram on this machine, a status, or a problem to report instead of crashing. */
export type AutopilotStatusReading = { kind: 'none'; last?: string } | { kind: 'status'; status: AutopilotStatus } | { kind: 'problem'; text: string };
/** What an answer from the bridge came to: the host's outcome, no host, or a problem (a refused answer included). */
export type AutopilotAnswerReading = { kind: 'answered'; host: string; text: string } | { kind: 'none'; last?: string } | { kind: 'problem'; text: string };

const cut = (text: string, max = MAX_TEXT) => text.length <= max ? text : `${text.slice(0, max - 1)}…`;
const line = (text: string) => text.replace(/\s+/g, ' ').trim();

function entry(view: AutopilotView): AutopilotStatusEntry {
  const current = view.items.filter(item => CURRENT.includes(item.state)).slice(0, MAX_CURRENT).map((item): AutopilotStatusItem => {
    const steps = item.mission?.steps ?? [];
    const step = steps.find(each => each.state === 'running' || each.state === 'interrupted') ?? steps.find(each => each.state === 'pending');
    return { text: cut(item.text, 200), kind: item.kind, state: item.state, ...(item.mission ? { mission: { name: item.mission.name, state: item.mission.state,
      ...(step ? { step: cut(step.title, 160) } : {}), stepsDone: steps.filter(each => ['verified', 'claimed', 'skipped'].includes(each.state)).length, steps: steps.length,
      ...(item.mission.waiting ? { waiting: item.mission.waiting } : {}) } } : {}) };
  });
  return { name: view.name, repository: view.repository, state: view.state, endpoint: cut(view.endpoint, 300),
    ...(view.hold ? { hold: cut(view.hold, 300) } : {}), ...(view.verdict ? { verdict: view.verdict } : {}), ...(view.branch ? { branch: view.branch } : {}), ...(view.workdir ? { workdir: view.workdir } : {}),
    progress: view.progress, current,
    decisions: view.decisions.slice(0, MAX_DECISIONS).map(decision => ({ id: decision.id, kind: decision.kind, text: cut(decision.text), options: decision.options.map(option => option.label),
      answers: decision.options.map(option => option.value), createdAt: decision.createdAt, ...(decision.mission ? { mission: decision.mission } : {}), ...(decision.stop ? { stop: true } : {}) })),
    ...(view.startedAt ? { startedAt: view.startedAt } : {}), ...(view.quotaUntil ? { quotaUntil: view.quotaUntil } : {}) };
}

/** The owning host's status, built from its Autopilot pane snapshot. Pure: it reads the snapshot and changes nothing. */
export function autopilotStatus(snapshot: AutopilotSnapshot, host: string, at: number): AutopilotStatus {
  return { version: AUTOPILOT_STATUS_VERSION, host, at, autopilots: snapshot.autopilots.map(entry) };
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

/** Checks what a host sent. A newer or older format, or a damaged one, becomes a problem to report; unknown fields are ignored. */
export function parseAutopilotStatus(raw: unknown): AutopilotStatusReading {
  if (!isObject(raw) || typeof raw.version !== 'number') return { kind: 'problem', text: 'The Jarvis host sent an Autopilot status this bridge cannot read.' };
  if (raw.version > AUTOPILOT_STATUS_VERSION) return { kind: 'problem', text: `The Jarvis host uses a newer Autopilot status format (version ${raw.version}; this bridge reads version ${AUTOPILOT_STATUS_VERSION}). Update the bridge.` };
  if (raw.version < AUTOPILOT_STATUS_VERSION) return { kind: 'problem', text: `The Jarvis host uses an older Autopilot status format (version ${raw.version}). Update Jarvis on the host.` };
  if (!Array.isArray(raw.autopilots)) return { kind: 'problem', text: 'The Jarvis host sent an Autopilot status without a list of Autopilots.' };
  const autopilots = raw.autopilots.filter(isObject).filter(item => typeof item.name === 'string' && typeof item.state === 'string').map((item): AutopilotStatusEntry => {
    const progress = isObject(item.progress) ? item.progress : {};
    return { name: text(item.name), repository: text(item.repository), state: text(item.state) as AutopilotState, endpoint: text(item.endpoint),
      ...(typeof item.hold === 'string' ? { hold: item.hold } : {}), ...(typeof item.verdict === 'string' ? { verdict: item.verdict } : {}),
      ...(typeof item.branch === 'string' ? { branch: item.branch } : {}), ...(typeof item.workdir === 'string' ? { workdir: item.workdir } : {}),
      progress: { done: count(progress.done), total: count(progress.total), failed: count(progress.failed), waiting: count(progress.waiting) },
      current: (Array.isArray(item.current) ? item.current : []).filter(isObject).filter(each => typeof each.text === 'string').map(each => {
        const mission = isObject(each.mission) ? each.mission : undefined;
        return { text: text(each.text), kind: each.kind === 'gate' ? 'gate' as const : 'task' as const, state: text(each.state, 'active') as ItemState,
          ...(mission && typeof mission.name === 'string' ? { mission: { name: mission.name, state: text(mission.state), ...(typeof mission.step === 'string' ? { step: mission.step } : {}),
            stepsDone: count(mission.stepsDone), steps: count(mission.steps), ...(typeof mission.waiting === 'string' ? { waiting: mission.waiting } : {}) } } : {}) };
      }),
      decisions: (Array.isArray(item.decisions) ? item.decisions : []).filter(isObject).filter(each => typeof each.id === 'string' && typeof each.text === 'string').map(each => ({
        id: text(each.id), kind: text(each.kind), text: text(each.text), options: (Array.isArray(each.options) ? each.options : []).filter((option): option is string => typeof option === 'string'),
        ...(Array.isArray(each.answers) && each.answers.every(answer => typeof answer === 'string') ? { answers: each.answers as string[] } : {}),
        createdAt: count(each.createdAt), ...(typeof each.mission === 'string' ? { mission: each.mission } : {}), ...(each.stop === true ? { stop: true } : {}) })),
      ...(typeof item.startedAt === 'number' ? { startedAt: item.startedAt } : {}), ...(typeof item.quotaUntil === 'number' ? { quotaUntil: item.quotaUntil } : {}) };
  });
  return { kind: 'status', status: { version: raw.version, host: text(raw.host, 'Jarvis host'), at: count(raw.at), autopilots } };
}

const KIND: Record<string, string> = { gate: 'Gate', roadmap: 'Roadmap change', review: 'Review', endpoint: 'Endpoint check', hook: 'After-item command', item: 'Item',
  deadline: 'Time limit', quota: 'Quota', order: 'Items in order' };
const ITEM_STATE: Partial<Record<ItemState, string>> = { active: 'working', review: 'in review', finishing: 'finishing', waiting: 'waiting for you' };

function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  return minutes < 1 ? 'just now' : minutes < 90 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
}
const progressText = (autopilot: AutopilotStatusEntry) => `${autopilot.progress.done} of ${autopilot.progress.total} done${autopilot.progress.failed ? `, ${autopilot.progress.failed} failed` : ''}`;
const stateText = (autopilot: AutopilotStatusEntry) => `${autopilot.state}${autopilot.hold ? ` (${line(autopilot.hold)})` : ''}${autopilot.verdict ? `, endpoint ${autopilot.verdict}` : ''}`;
function itemText(item: AutopilotStatusItem): string {
  const mission = item.mission;
  const detail = [ITEM_STATE[item.state] ?? item.state,
    ...(mission ? [`mission ${mission.name} ${mission.state}${mission.steps ? `, ${mission.stepsDone} of ${mission.steps} steps done` : ''}${mission.step ? `, next: ${line(mission.step)}` : ''}`] : [])];
  return `${item.kind === 'gate' ? 'Gate: ' : ''}${line(item.text)} (${detail.join('; ')})`;
}
const NO_HOST = (last?: string) => `No Jarvis host on this machine holds the Telegram connection${last ? ` (the last one, ${last}, is not running)` : ''}`;
const ANSWER = 'Answer here with /autopilot decide <id> <option>, in Telegram (/decisions, or /decide <id> <option>) or in the Autopilot pane.';
/** What to type for one decision, when the host says which option each button stands for. */
const answerText = (decision: AutopilotStatusDecision) => decision.answers?.length ? ` Answer: /autopilot decide ${decision.id} ${decision.answers.join('|')}.` : '';

/**
 * The bridge's `/autopilot` reply: running and paused Autopilots with their current item and waiting decisions, or one
 * Autopilot in detail when a name is given.
 */
export function describeAutopilots(reading: AutopilotStatusReading, name: string | undefined, now: number): string {
  if (reading.kind === 'problem') return `Could not read Autopilot status. ${reading.text}`;
  if (reading.kind === 'none') return `${NO_HOST(reading.last)}, so no Autopilot is running here. Autopilots run in the Jarvis desktop app, VS Code or the executor while it is connected to Telegram.`;
  const { status } = reading; const where = `${status.host}, live from the host that holds Telegram`;
  if (name) {
    const autopilot = status.autopilots.find(item => item.name === name);
    if (!autopilot) return `No Autopilot named ${name} in ${status.host}.${status.autopilots.length ? ` Autopilots: ${status.autopilots.map(item => item.name).join(', ')}.` : ''}`;
    const place = [`repository ${autopilot.repository}`, ...(autopilot.branch ? [`branch ${autopilot.branch}`] : []), ...(autopilot.workdir ? [`worktree ${autopilot.workdir}`] : [])].join(', ');
    return [`Autopilot ${autopilot.name} (${where}):`, `State: ${stateText(autopilot)}; ${place}.`, `Endpoint: ${line(autopilot.endpoint)}`,
      `Progress: ${progressText(autopilot)}.`,
      ...(autopilot.quotaUntil && autopilot.quotaUntil > now ? [`Waiting for provider quota until ${new Date(autopilot.quotaUntil).toISOString()}.`] : []),
      ...(autopilot.current.length ? autopilot.current.map(item => `Now: ${itemText(item)}.`) : ['Now: nothing in progress.']),
      ...(autopilot.decisions.length ? [`Waiting for you (${autopilot.decisions.length}):`, ...autopilot.decisions.map((decision, index) =>
        `${index + 1}. ${decision.mission ? `Mission ${decision.mission}` : KIND[decision.kind] ?? decision.kind}${decision.stop ? ' (holds the whole Autopilot)' : ''}: ${line(decision.text)} Options: ${decision.options.join(' | ') || 'none'}. Asked ${ago(decision.createdAt, now)}; id ${decision.id}.${answerText(decision)}`), '', ANSWER]
        : ['Nothing is waiting for you.'])].join('\n');
  }
  const live = status.autopilots.filter(item => LIVE.includes(item.state));
  const others = status.autopilots.filter(item => !LIVE.includes(item.state));
  if (!status.autopilots.length) return `No Autopilots in ${status.host}.`;
  const lines = live.map(autopilot => `- ${autopilot.name}: ${stateText(autopilot)}, ${progressText(autopilot)}.${autopilot.current[0] ? ` Now: ${itemText(autopilot.current[0])}.` : ''}${autopilot.decisions.length ? ` Waiting for you: ${autopilot.decisions.length}.` : ''}`);
  const waiting = live.reduce((sum, autopilot) => sum + autopilot.decisions.length, 0);
  // A blank line ends each Markdown list; without it Yonder renders the next line inside the last item.
  return [live.length ? `Autopilots in ${where}:` : `No Autopilot is running or paused in ${status.host}.`, ...lines, ...(lines.length ? [''] : []),
    ...(others.length ? [`Not running: ${others.map(item => `${item.name} (${item.state})`).join(', ')}.`] : []),
    `/autopilot <name> shows one Autopilot with its waiting decisions.${waiting ? ` ${ANSWER}` : ''}`].join('\n');
}

/**
 * One waiting decision as the bridge posts it in its Autopilot notice thread. `choices` is set when Yonder's two approval
 * buttons can answer it: the host names what to type for each option (`answers`) and there are one or two. The first
 * choice is then "Approve once" and the second "Reject"; `title` and `description` are what the phone shows, and the
 * description ends with that mapping because Yonder keeps its last 400 characters. Other decisions are posted as text.
 */
export interface AutopilotNotice { id: string; what: string; text: string; choices?: { value: string; label: string }[]; title: string; description: string }

/** The notices for every waiting decision of a running or paused Autopilot, oldest first. */
export function autopilotNotices(status: AutopilotStatus): AutopilotNotice[] {
  return status.autopilots.filter(autopilot => LIVE.includes(autopilot.state))
    .flatMap(autopilot => autopilot.decisions.map(decision => ({ autopilot, decision })))
    .sort((a, b) => a.decision.createdAt - b.decision.createdAt)
    .map(({ autopilot, decision }) => {
      const kind = decision.mission ? `Mission ${decision.mission}` : KIND[decision.kind] ?? decision.kind;
      const what = `Autopilot ${autopilot.name}: ${kind} (id ${decision.id})`;
      const answers = decision.answers ?? [];
      const choices = answers.length >= 1 && answers.length <= 2 && answers.length === decision.options.length
        ? answers.map((value, index) => ({ value, label: decision.options[index]! })) : undefined;
      const buttons = choices ? `Approve once: ${choices[0]!.label}.${choices[1] ? ` Reject: ${choices[1].label}.` : ' Reject does nothing; there is no second choice.'}` : '';
      const how = choices ? `On the phone, ${buttons}`
        : answers.length ? `It has ${answers.length} choices, more than the phone's two buttons, so type the answer here.`
          : 'This host does not say what to type for each option; answer it in Telegram or the Autopilot pane.';
      return {
        id: decision.id, what, ...(choices ? { choices } : {}),
        text: [`Autopilot ${autopilot.name} needs you (${kind}${decision.stop ? ', holds the whole Autopilot' : ''}): ${cut(line(decision.text), 1200)}`,
          `Options: ${decision.options.join(' | ') || 'none'}.`, how,
          `${answerText(decision).trim()} Telegram and the Autopilot pane can answer it too; the first valid answer wins.`.trim()].join('\n'),
        title: `answer Autopilot ${autopilot.name}: ${kind}`,
        description: `${cut(line(decision.text), 300)} ${buttons}`.trim(),
      };
    });
}

/** The bridge's `/autopilot decide <id> <option>` reply. */
export function describeAnswer(reading: AutopilotAnswerReading, id: string, option: string): string {
  if (reading.kind === 'answered') return `Answered ${id} with ${option} in ${reading.host}: ${reading.text}`;
  if (reading.kind === 'none') return `${NO_HOST(reading.last)}, so there is no Autopilot decision to answer here.`;
  return `Not answered. ${reading.text}`;
}
