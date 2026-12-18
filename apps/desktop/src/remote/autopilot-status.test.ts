import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { AutopilotSnapshot, AutopilotView } from '../../../vscode/src/protocol.js';
import { AUTOPILOT_STATUS_VERSION, autopilotStatus, autopilotNotices, describeAnswer, describeAutopilots, parseAutopilotStatus, type AutopilotStatusDecision, type AutopilotStatusReading } from './autopilot-status.js';

const fixture = async () => JSON.parse(await readFile(resolve('apps/desktop/src/remote/fixtures/autopilot-status-v1.json'), 'utf8'));
const NOW = 1797602400000;

function view(overrides: Partial<AutopilotView>): AutopilotView {
  return { name: 'j7', repository: 'jarvis', endpoint: 'Ship it', acceptance: [], roadmap: '', playbook: '', agent: 'claude', fallbacks: [], mode: 'full',
    rules: {} as AutopilotView['rules'], preset: 'balanced', answerWithinHours: 4, whileWaiting: 'continue', digestHours: 6, destinations: ['telegram'], commit: true,
    limits: { itemMinutes: 90, hours: 72, retries: 2, endpointRounds: 2, reserve: 10 }, state: 'running', items: [], decisions: [], quota: [], log: [{ at: 1, text: 'Started.', level: 'info' }],
    progress: { done: 0, total: 0, failed: 0, waiting: 0 }, createdAt: 1, usedMinutes: 0, ...overrides };
}

test('the host builds a bounded status from its Autopilot pane snapshot', () => {
  const snapshot: AutopilotSnapshot = { paired: true, connected: true, autoAllowed: true, repositories: ['jarvis'], destinations: [], busy: false, autopilots: [view({
    branch: 'FT-x-HA', workdir: '.tmp/autopilot-j7', hold: 'Waiting for quota', progress: { done: 1, total: 3, failed: 0, waiting: 1 }, playbook: 'never sent',
    items: [
      { id: '1', text: 'Done item', kind: 'task', state: 'done', source: 'roadmap' },
      { id: '2', text: 'Current item', kind: 'task', state: 'active', source: 'roadmap', mission: { name: 'j7-2', state: 'running', agent: 'claude',
        steps: [{ title: 'Plan', state: 'verified' }, { title: 'Build the reader', state: 'running' }, { title: 'Test', state: 'pending' }] } },
      { id: '3', text: 'Merge on GitHub', kind: 'gate', state: 'waiting', source: 'roadmap' },
    ],
    decisions: [{ id: 'd1', kind: 'gate', text: 'x'.repeat(2000), options: [{ value: 'done', label: 'Done, continue' }, { value: 'skip', label: 'Skip it' }], createdAt: 5, stop: true }],
  })] };
  const status = autopilotStatus(snapshot, 'VS Code: Jarvis', NOW);
  assert.equal(status.version, AUTOPILOT_STATUS_VERSION); assert.equal(status.host, 'VS Code: Jarvis'); assert.equal(status.at, NOW);
  const [autopilot] = status.autopilots;
  assert.deepEqual(autopilot!.current, [
    { text: 'Current item', kind: 'task', state: 'active', mission: { name: 'j7-2', state: 'running', step: 'Build the reader', stepsDone: 1, steps: 3 } },
    { text: 'Merge on GitHub', kind: 'gate', state: 'waiting' },
  ]);
  assert.deepEqual(autopilot!.decisions[0]!.options, ['Done, continue', 'Skip it']);
  assert.deepEqual(autopilot!.decisions[0]!.answers, ['done', 'skip'], 'the option to type for each button');
  assert.ok(autopilot!.decisions[0]!.text.length <= 600, 'decision text is clipped');
  assert.equal(autopilot!.workdir, '.tmp/autopilot-j7'); assert.equal(autopilot!.hold, 'Waiting for quota');
  assert.equal(JSON.stringify(status).includes('never sent'), false, 'standing instructions, logs and roadmap text stay on the host');
  assert.equal(JSON.stringify(status).includes('Started.'), false);
});

test('a recorded version 1 status is read, ignoring unknown fields and malformed entries', async () => {
  const reading = parseAutopilotStatus(await fixture());
  assert.equal(reading.kind, 'status');
  if (reading.kind !== 'status') return;
  assert.deepEqual(reading.status.autopilots.map(item => item.name), ['j7', 'docs', 'old']);
  assert.deepEqual(reading.status.autopilots[2]!.decisions, [], 'missing lists default to empty');
  assert.equal(reading.status.autopilots[0]!.decisions[1]!.mission, 'j7-3');
  assert.deepEqual(reading.status.autopilots[0]!.decisions[0]!.answers, ['done', 'skip']);
  assert.equal(reading.status.autopilots[0]!.decisions[1]!.answers, undefined, 'a host from before answering sends labels only');
  const damaged = await fixture(); damaged.autopilots[0].decisions[0].answers = ['done', 7];
  const read = parseAutopilotStatus(damaged);
  assert.equal(read.kind === 'status' ? read.status.autopilots[0]!.decisions[0]!.answers : 'unread', undefined, 'damaged answers are dropped, not guessed');
});

test('newer, older and damaged status formats are reported, not misread', async () => {
  const newer = parseAutopilotStatus({ ...await fixture(), version: AUTOPILOT_STATUS_VERSION + 1 });
  assert.equal(newer.kind, 'problem'); assert.match(newer.kind === 'problem' ? newer.text : '', /newer Autopilot status format \(version 2.*Update the bridge/);
  const older = parseAutopilotStatus({ version: 0, autopilots: [] });
  assert.match(older.kind === 'problem' ? older.text : '', /older Autopilot status format.*Update Jarvis on the host/);
  for (const raw of [undefined, null, 'text', [], { autopilots: [] }, { version: 1 }, { version: 1, autopilots: {} }]) assert.equal(parseAutopilotStatus(raw).kind, 'problem', JSON.stringify(raw));
  assert.match(describeAutopilots(newer, undefined, NOW), /^Could not read Autopilot status\. The Jarvis host uses a newer/);
});

test('/autopilot lists running and paused Autopilots with their current item and waiting decisions', async () => {
  const reading = parseAutopilotStatus(await fixture());
  assert.equal(describeAutopilots(reading, undefined, NOW), [
    'Autopilots in VS Code: Jarvis, live from the host that holds Telegram:',
    '- j7: running, 2 of 5 done, 1 failed. Now: Show running Autopilots and their waiting decisions in the Jarvis ACP bridge as read-only status (working; mission j7-2 running, 1 of 3 steps done, next: Add the status reader). Waiting for you: 2.',
    '- docs: paused (The repository approval changed.), 0 of 2 done.',
    '',
    'Not running: old (done).',
    '/autopilot <name> shows one Autopilot with its waiting decisions. Answer here with /autopilot decide <id> <option>, in Telegram (/decisions, or /decide <id> <option>) or in the Autopilot pane.',
  ].join('\n'));
});

test('/autopilot <name> shows one Autopilot with each waiting decision and its options', async () => {
  const reading = parseAutopilotStatus(await fixture());
  const text = describeAutopilots(reading, 'j7', NOW);
  assert.match(text, /^Autopilot j7 \(VS Code: Jarvis, live from the host that holds Telegram\):\nState: running; repository jarvis, branch FT-j7-autopilot-status-in-bridge-HA, worktree \.tmp\/autopilot-j7\./);
  assert.match(text, /\nWaiting for you \(2\):\n1\. Gate \(holds the whole Autopilot\): Gate: Review the J7 commits.* Options: Done, continue \| Skip it\. Asked 2 h ago; id d-gate\. Answer: \/autopilot decide d-gate done\|skip\.\n2\. Mission j7-3: Approve the plan for j7-3\? Options: Approve \| Abort\. Asked 30 min ago; id m-plan\.\n\nAnswer here with \/autopilot decide <id> <option>, in Telegram/);
  assert.match(describeAutopilots(reading, 'docs', NOW), /State: paused \(The repository approval changed\.\).*\nNow: nothing in progress\.\nNothing is waiting for you\.$/s);
  assert.equal(describeAutopilots(reading, 'missing', NOW), 'No Autopilot named missing in VS Code: Jarvis. Autopilots: j7, docs, old.');
});

test('/autopilot explains when no host holds Telegram, when there are no Autopilots, and when none is running', () => {
  assert.match(describeAutopilots({ kind: 'none' }, undefined, NOW), /^No Jarvis host on this machine holds the Telegram connection, so no Autopilot is running here\./);
  assert.match(describeAutopilots({ kind: 'none', last: 'Jarvis desktop' }, 'j7', NOW), /\(the last one, Jarvis desktop, is not running\)/);
  const empty: AutopilotStatusReading = { kind: 'status', status: { version: 1, host: 'Jarvis executor', at: NOW, autopilots: [] } };
  assert.equal(describeAutopilots(empty, undefined, NOW), 'No Autopilots in Jarvis executor.');
  const finished: AutopilotStatusReading = { kind: 'status', status: { version: 1, host: 'Jarvis executor', at: NOW, autopilots: [
    { name: 'old', repository: 'r', state: 'stopped', endpoint: 'e', progress: { done: 1, total: 2, failed: 0, waiting: 0 }, current: [], decisions: [] }] } };
  assert.equal(describeAutopilots(finished, undefined, NOW), 'No Autopilot is running or paused in Jarvis executor.\nNot running: old (stopped).\n/autopilot <name> shows one Autopilot with its waiting decisions.');
});

test('/autopilot ends every list with a blank line, so Markdown in Yonder does not fold the next line into the last item', async () => {
  const reading = parseAutopilotStatus(await fixture());
  const live = reading.kind === 'status' ? reading.status : undefined;
  const runningOnly: AutopilotStatusReading = { kind: 'status', status: { ...live!, autopilots: live!.autopilots.filter(item => item.name !== 'old') } };
  for (const [text, label] of [[describeAutopilots(reading, undefined, NOW), 'list'], [describeAutopilots(runningOnly, undefined, NOW), 'list without stopped ones'], [describeAutopilots(reading, 'j7', NOW), 'one with decisions']]) {
    assert.doesNotMatch(text!, /^(?:- |\d+\. ).*\n(?!- |\d+\. |\n)/m, `${label}: no plain line directly follows a list item`);
  }
  assert.match(describeAutopilots(runningOnly, undefined, NOW), /\n- docs: paused [^\n]*\n\n\/autopilot <name> shows one/);
});

test('/autopilot decide reports the host outcome, a refusal with its reason, and no host', () => {
  assert.equal(describeAnswer({ kind: 'answered', host: 'Jarvis desktop', text: 'j7: gate passed; continuing.' }, 'd-gate', 'done'), 'Answered d-gate with done in Jarvis desktop: j7: gate passed; continuing.');
  assert.equal(describeAnswer({ kind: 'problem', text: 'Jarvis desktop: Choose one of: done, skip.' }, 'd-gate', 'finish'), 'Not answered. Jarvis desktop: Choose one of: done, skip.');
  assert.match(describeAnswer({ kind: 'none', last: 'Jarvis desktop' }, 'd-gate', 'done'), /^No Jarvis host on this machine holds the Telegram connection \(the last one, Jarvis desktop, is not running\), so there is no Autopilot decision to answer here\.$/);
});

test('Autopilot notices: oldest first, two choices map to the approval buttons, other decisions are text with what to type', async () => {
  const reading = parseAutopilotStatus(await fixture());
  assert.equal(reading.kind, 'status');
  const status = reading.kind === 'status' ? reading.status : undefined!;
  const extra: AutopilotStatusDecision[] = [
    { id: 'd-old', kind: 'quota', text: 'Every provider is out of quota. Continue when quota returns?', options: ['Continue'], answers: ['continue'], createdAt: 1, stop: true },
    { id: 'm-step', kind: 'step-failed', mission: 'j7-4', text: 'Step 2 "Tests" failed: exit 1', options: ['Retry', 'Skip', 'Abort'], answers: ['retry', 'skip', 'abort'], createdAt: NOW },
  ];
  const withExtra = { ...status, autopilots: status.autopilots.map(autopilot => autopilot.name === 'j7' ? { ...autopilot, decisions: [...autopilot.decisions, ...extra] } : autopilot) };
  const notices = autopilotNotices(withExtra);
  assert.deepEqual(notices.map(notice => notice.id), ['d-old', 'd-gate', 'm-plan', 'm-step'], 'oldest first, only running and paused Autopilots');
  const [quota, gate, plan, step] = notices;
  assert.deepEqual(gate!.choices, [{ value: 'done', label: 'Done, continue' }, { value: 'skip', label: 'Skip it' }]);
  assert.equal(gate!.title, 'answer Autopilot j7: Gate');
  assert.match(gate!.description, /Approve once: Done, continue\. Reject: Skip it\.$/, 'the phone keeps the end of the description, so the mapping goes last');
  assert.match(gate!.text, /^Autopilot j7 needs you \(Gate, holds the whole Autopilot\): Gate: Review the J7 commits.*\nOptions: Done, continue \| Skip it\.\nOn the phone, Approve once: Done, continue\. Reject: Skip it\.\nAnswer: \/autopilot decide d-gate done\|skip\. Telegram and the Autopilot pane can answer it too; the first valid answer wins\.$/s);
  assert.deepEqual(quota!.choices, [{ value: 'continue', label: 'Continue' }]);
  assert.match(quota!.description, /Approve once: Continue\. Reject does nothing; there is no second choice\.$/);
  assert.equal(plan!.choices, undefined, 'a host that does not name its options cannot be answered with buttons');
  assert.match(plan!.text, /This host does not say what to type for each option; answer it in Telegram or the Autopilot pane\./);
  assert.equal(step!.choices, undefined);
  assert.equal(step!.what, 'Autopilot j7: Mission j7-4 (id m-step)');
  assert.match(step!.text, /It has 3 choices, more than the phone's two buttons, so type the answer here\.\nAnswer: \/autopilot decide m-step retry\|skip\|abort\./);
});
