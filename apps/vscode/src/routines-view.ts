import type { AgentId } from './agents/types.js';
import type { DecisionItem, DesktopClientMessage, MissionItem, RoutineItem, RoutineMode, RoutineRun, RoutinesSnapshot } from './protocol.js';
import { at, hostZone, parseSchedule, upcoming } from '../../desktop/src/remote/schedule.js';

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
  const item = document.createElement(tag); item.textContent = text; if (className) item.className = className; return item;
};
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const AGENTS: AgentId[] = ['claude', 'codex', 'antigravity'];
const MODES: { value: RoutineMode; label: string }[] = [
  { value: 'ask', label: 'Ask before changes' }, { value: 'plan', label: 'Plan only' }, { value: 'auto', label: 'Auto (within the phone ceiling)' },
];
const NOTIFY = [{ value: 'always', label: 'Every run' }, { value: 'changes', label: 'Only meaningful changes' }, { value: 'failures', label: 'Only failures' }] as const;
const CATCH_UP = [{ value: 'once', label: 'Run once' }, { value: 'skip', label: 'Skip to next slot' }] as const;
const STATUS: Record<RoutineItem['status'], string> = { 'not run': 'Not run yet', running: 'Running', done: 'Last run done', failed: 'Last run failed', stopped: 'Last run stopped', interrupted: 'Last run interrupted' };
const RUN: Record<RoutineRun['status'], string> = { running: 'running', done: 'done', failed: 'failed', stopped: 'stopped', interrupted: 'interrupted', missed: 'missed', unchanged: 'no changes, not sent' };
const STEP_ICON: Record<MissionItem['steps'][number]['state'], string> = { pending: '·', running: '▶', claimed: '◐', verified: '✓', failed: '✗', skipped: '↷', interrupted: '!' };
const MISSION_STATE: Record<MissionItem['state'], string> = { planning: 'Planning', awaiting: 'Waiting for you', ready: 'Ready', running: 'Running', done: 'Done', failed: 'Failed', aborted: 'Aborted' };
const when = (value: number) => {
  const date = new Date(value); const today = new Date().toDateString() === date.toDateString();
  return today ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const took = (ms: number) => ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)}m`;
const destination = (value: string) => value === 'telegram' ? 'Telegram' : value.replace(/^email:/, '');
type Row = { root: HTMLElement; title: HTMLElement; meta: HTMLElement; prompt: HTMLElement; history: HTMLDetailsElement; historyList: HTMLElement; run: HTMLButtonElement; toggle: HTMLButtonElement; stop: HTMLButtonElement; edit: HTMLButtonElement; remove: HTMLButtonElement; confirm?: ReturnType<typeof setTimeout> | undefined };

/**
 * The local face of /routine, /mission and /decisions: list, create, edit, run, pause and remove scheduled jobs; answer
 * waiting decisions; start and follow missions. Rows are keyed by name, so a focused button survives live status updates;
 * a draft survives refused requests.
 */
export class RoutinesView {
  readonly body = node('div', '', 'routinesBody');
  private readonly notice = node('p', '', 'routinesNotice');
  private readonly decisions = node('section', '', 'decisionQueue');
  private readonly missions = node('section', '', 'missionsSection');
  private readonly missionList = node('div', '', 'missionList');
  private readonly newMission = node('button', 'New mission', 'secondary');
  private readonly missionForm = node('form', '', 'routineForm missionForm');
  private readonly missionName = node('input');
  private readonly missionRepository = node('select');
  private readonly missionAgent = node('select');
  private readonly missionObjective = node('textarea');
  private readonly missionAcceptance = node('textarea');
  private readonly missionSubmit = node('button', 'Start planning', 'primary');
  private readonly missionProblem = node('p', '', 'routineProblem');
  private readonly list = node('div', '', 'routinesList');
  private readonly empty = node('p', 'No routines yet. A routine runs a task in an approved repository on a schedule and reports to Telegram or email.', 'routinesEmpty');
  private readonly create = node('button', 'New routine', 'primary');
  private readonly form = node('form', '', 'routineForm');
  private readonly formTitle = node('h3');
  private readonly name = node('input');
  private readonly repository = node('select');
  private readonly repositoryHint = node('p', 'No approved repositories. Open the repository, then choose Allow current folder in Connections.', 'routineHint');
  private readonly every = node('input');
  private readonly preview = node('small', '', 'schedulePreview');
  private readonly agent = node('select');
  private readonly mode = node('select');
  private readonly notify = node('select');
  private readonly catchUp = node('select');
  private readonly destinations = node('div', '', 'routineDestinations');
  private readonly prompt = node('textarea');
  private readonly submit = node('button', '', 'primary');
  private readonly problem = node('p', '', 'routineProblem');
  private readonly rows = new Map<string, Row>();
  private editing: string | undefined;
  /** Set while a create or edit is in flight: the next settled update closes the form only if the routine now matches it. */
  private pendingClose = false;
  private pendingMission = false;
  private busy = false;
  private snapshot: RoutinesSnapshot;

  constructor(snapshot: RoutinesSnapshot, private readonly post: (message: DesktopClientMessage) => void) {
    this.snapshot = snapshot;
    const lead = node('p', 'Routines run a task on a schedule (every hour, daily 08:00, weekdays 09:00…) in an approved repository on this host, while Jarvis is running and Telegram is connected. Reports go to Telegram or verified email; missed slots are never replayed in a burst.', 'routinesLead');
    const head = node('div', '', 'routinesHead'); head.append(lead, this.create);
    this.create.type = 'button'; this.create.addEventListener('click', () => this.open());
    this.buildForm(); this.buildMissionForm();
    const missionHead = node('div', '', 'routinesHead missionHead');
    missionHead.append(node('p', 'Missions turn an objective into an approved plan, then run one step at a time. Jarvis runs each check itself, so "verified" means a command passed, not that the agent said so.', 'routinesLead'), this.newMission);
    this.newMission.type = 'button'; this.newMission.addEventListener('click', () => this.openMission());
    this.missions.append(node('h3', 'Missions', 'routinesSectionTitle'), missionHead, this.missionForm, this.missionList);
    const jobs = node('h3', 'Scheduled jobs', 'routinesSectionTitle');
    this.body.append(this.notice, this.decisions, this.missions, jobs, head, this.form, this.list, this.empty);
    this.update(snapshot, true);
  }

  private field(label: string, control: HTMLElement, hint?: string | HTMLElement) {
    const wrap = node('label', '', 'routineField'); wrap.append(node('span', label), control);
    if (hint) wrap.append(typeof hint === 'string' ? node('small', hint) : hint);
    return wrap;
  }
  private zone() { return this.snapshot.timezone ?? hostZone(); }
  private buildForm() {
    this.form.hidden = true; this.form.noValidate = true;
    this.name.type = 'text'; this.name.maxLength = 40; this.name.placeholder = 'morning-brief'; this.name.autocomplete = 'off'; this.name.spellcheck = false;
    this.every.type = 'text'; this.every.maxLength = 80; this.every.placeholder = 'weekdays 08:30'; this.every.autocomplete = 'off'; this.every.spellcheck = false;
    for (const id of AGENTS) this.agent.append(new Option(id.charAt(0).toUpperCase() + id.slice(1), id));
    for (const item of NOTIFY) this.notify.append(new Option(item.label, item.value));
    for (const item of CATCH_UP) this.catchUp.append(new Option(item.label, item.value));
    this.prompt.rows = 4; this.prompt.maxLength = 6000; this.prompt.placeholder = "For example: Summarize yesterday's commits and failing CI. Make no changes.";
    const grid = node('div', '', 'routineGrid');
    grid.append(this.field('Name', this.name, 'Lowercase letters, numbers and hyphens.'), this.field('Repository', this.repository),
      this.field('Schedule', this.every, this.preview), this.field('Agent', this.agent), this.field('Mode', this.mode),
      this.field('Reports', this.notify), this.field('After downtime', this.catchUp));
    const send = node('fieldset', '', 'routineField routineSend'); send.append(node('legend', 'Send to'), this.destinations);
    const task = this.field('Task', this.prompt);
    task.classList.add('routineTask');
    const cancel = node('button', 'Cancel', 'secondary'); cancel.type = 'button'; cancel.addEventListener('click', () => this.close());
    this.submit.type = 'submit';
    const actions = node('div', '', 'routineFormActions'); actions.append(this.submit, cancel);
    this.problem.setAttribute('role', 'status'); this.preview.setAttribute('aria-live', 'polite');
    this.form.append(this.formTitle, this.repositoryHint, grid, send, task, this.problem, actions);
    for (const control of [this.name, this.every, this.repository, this.prompt, this.mode, this.agent, this.notify, this.catchUp]) control.addEventListener('input', () => this.paintForm());
    this.destinations.addEventListener('change', () => this.paintForm());
    this.form.addEventListener('submit', event => { event.preventDefault(); this.save(); });
    this.form.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); this.close(); } });
  }
  private buildMissionForm() {
    const form = this.missionForm; form.hidden = true; form.noValidate = true;
    this.missionName.type = 'text'; this.missionName.maxLength = 40; this.missionName.placeholder = 'fix-pagination'; this.missionName.autocomplete = 'off'; this.missionName.spellcheck = false;
    for (const id of AGENTS) this.missionAgent.append(new Option(id.charAt(0).toUpperCase() + id.slice(1), id));
    this.missionObjective.rows = 3; this.missionObjective.maxLength = 4000; this.missionObjective.placeholder = 'For example: Fix the off-by-one error on the last page of search results.';
    this.missionAcceptance.rows = 3; this.missionAcceptance.placeholder = 'One per line, for example: Pagination tests pass';
    const grid = node('div', '', 'routineGrid');
    grid.append(this.field('Name', this.missionName), this.field('Repository', this.missionRepository), this.field('Agent', this.missionAgent));
    const objective = this.field('Objective', this.missionObjective); objective.classList.add('routineTask');
    const acceptance = this.field('Acceptance criteria', this.missionAcceptance, 'Optional. Jarvis lists them in the outcome report.'); acceptance.classList.add('routineTask');
    const cancel = node('button', 'Cancel', 'secondary'); cancel.type = 'button'; cancel.addEventListener('click', () => this.closeMission());
    this.missionSubmit.type = 'submit';
    const actions = node('div', '', 'routineFormActions'); actions.append(this.missionSubmit, cancel);
    form.append(node('h3', 'New mission'), grid, objective, acceptance, this.missionProblem, actions);
    for (const control of [this.missionName, this.missionObjective, this.missionRepository]) control.addEventListener('input', () => this.paintMissionForm());
    form.addEventListener('submit', event => {
      event.preventDefault(); if (this.busy || this.missionInvalid()) return;
      const acceptance = this.missionAcceptance.value.split('\n').map(line => line.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean).slice(0, 10);
      this.pendingMission = true;
      this.send({ type: 'missions', action: 'create', name: this.missionName.value, repository: this.missionRepository.value, objective: this.missionObjective.value.trim(),
        agent: this.missionAgent.value as AgentId, ...(acceptance.length ? { acceptance } : {}) });
    });
    form.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); this.closeMission(); } });
  }
  private openMission() {
    this.missionName.value = ''; this.missionObjective.value = ''; this.missionAcceptance.value = '';
    this.missionRepository.replaceChildren(...this.snapshot.repositories.map(name => new Option(name, name)));
    this.missionRepository.value = this.snapshot.currentRepository ?? this.snapshot.repositories[0] ?? '';
    this.missionAgent.value = this.snapshot.defaults.agent;
    this.missionForm.hidden = false; this.newMission.hidden = true; this.paintMissionForm(); this.missionName.focus();
  }
  private closeMission() { this.missionForm.hidden = true; this.newMission.hidden = false; this.pendingMission = false; this.newMission.focus(); }
  private missionInvalid(): string {
    if (!NAME.test(this.missionName.value)) return 'Use a name of lowercase letters, numbers and hyphens.';
    if (this.snapshot.missions?.some(item => item.name === this.missionName.value)) return 'That mission name already exists.';
    if (!this.missionRepository.value) return 'Approve a repository first.';
    if (!this.missionObjective.value.trim()) return 'Describe the objective.';
    return '';
  }
  private paintMissionForm() {
    if (this.missionForm.hidden) return;
    const blocked = !this.snapshot.paired;
    this.missionSubmit.disabled = this.busy || blocked || !!this.missionInvalid();
    this.missionSubmit.textContent = this.busy ? 'Starting…' : 'Start planning';
    this.missionProblem.textContent = this.missionName.value || this.missionObjective.value ? this.missionInvalid() : '';
  }

  /** Opens the form empty for a new routine, or filled from an existing one. */
  private open(task?: RoutineItem) {
    this.editing = task?.name;
    this.formTitle.textContent = task ? `Edit ${task.name}` : 'New routine';
    this.submit.textContent = task ? 'Save changes' : 'Create routine';
    this.name.value = task?.name ?? '';
    this.every.value = task?.every ?? 'daily 08:00';
    this.paintChoices(task);
    this.agent.value = task?.agent ?? this.snapshot.defaults.agent;
    this.mode.value = task?.mode ?? this.snapshot.defaults.mode;
    this.notify.value = task?.notify ?? 'always';
    this.catchUp.value = task?.catchUp ?? 'once';
    this.paintDestinations(task?.destinations ?? ['telegram']);
    this.prompt.value = task?.prompt ?? '';
    this.problem.textContent = '';
    this.form.hidden = false; this.create.hidden = true;
    this.paintForm();
    (task ? this.prompt : this.name).focus();
  }
  private close() {
    this.editing = undefined; this.form.hidden = true; this.create.hidden = false; this.paint(); this.create.focus();
  }
  /** Telegram plus every verified email address. A saved choice that is no longer verified stays visible but unchecked. */
  private paintDestinations(chosen: string[]) {
    const options = ['telegram', ...(this.snapshot.email?.addresses ?? []).filter(item => item.verified).map(item => `email:${item.address}`)];
    this.destinations.replaceChildren(...options.map(value => {
      const label = node('label', '', 'routineCheck'); const box = node('input'); box.type = 'checkbox'; box.value = value; box.checked = chosen.includes(value);
      label.append(box, document.createTextNode(` ${destination(value)}`)); return label;
    }));
    if (options.length === 1) this.destinations.append(node('small', this.snapshot.email?.configured ? 'Verify an address with /email add in Telegram to send reports by email.' : 'Email reports need JARVIS_SMTP_URL on this host (see the jobs guide).', 'routineMuted'));
  }
  private chosenDestinations() { return [...this.destinations.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter(box => box.checked).map(box => box.value); }
  /** Repository and mode choices follow the host; an existing routine keeps its own values even if they are no longer offered. */
  private paintChoices(task?: RoutineItem) {
    const repository = this.repository.value;
    const repositories = task ? [task.repository] : this.snapshot.repositories;
    // Rebuild only when the choices change, so a live update cannot close an open dropdown.
    const same = (select: HTMLSelectElement, values: string[]) => select.options.length === values.length && values.every((value, index) => select.options[index]!.value === value);
    if (!same(this.repository, repositories)) this.repository.replaceChildren(...repositories.map(name => new Option(name, name)));
    this.repository.value = task?.repository ?? (repositories.includes(repository) ? repository : this.snapshot.currentRepository ?? repositories[0] ?? '');
    const mode = this.mode.value;
    const modes = MODES.filter(item => item.value !== 'auto' || this.snapshot.autoAllowed || task?.mode === 'auto');
    if (!same(this.mode, modes.map(item => item.value))) this.mode.replaceChildren(...modes.map(item => new Option(item.label, item.value)));
    if ([...this.mode.options].some(option => option.value === mode)) this.mode.value = mode;
  }
  /** The schedule as the host will read it, or why it cannot. The preview uses the same parser as the host. */
  private schedule(): { ok: true; next: number[]; zone: string } | { ok: false; problem: string } {
    try {
      const now = Date.now(); const schedule = parseSchedule(this.every.value, this.zone(), now);
      const first = schedule.kind === 'interval' ? now : undefined;
      const next = first !== undefined ? [first, ...upcoming(schedule, first, 2)] : upcoming(schedule, now, 3);
      return { ok: true, next, zone: 'tz' in schedule ? schedule.tz : this.zone() };
    } catch (error) { return { ok: false, problem: error instanceof Error ? error.message : String(error) }; }
  }
  private invalid(): string {
    if (!this.editing && !NAME.test(this.name.value)) return 'Use a name of lowercase letters, numbers and hyphens.';
    if (!this.editing && this.snapshot.routines.some(task => task.name === this.name.value)) return 'That routine name already exists.';
    if (!this.repository.value) return 'Approve a repository first.';
    const schedule = this.schedule(); if (!schedule.ok) return schedule.problem;
    if (!this.chosenDestinations().length) return 'Choose at least one destination.';
    if (!this.prompt.value.trim()) return 'Describe the task.';
    if (this.mode.value === 'auto' && !this.snapshot.autoAllowed) return 'Auto exceeds the phone permission ceiling.';
    return '';
  }
  private paintForm() {
    if (this.form.hidden) return;
    const blocked = !this.snapshot.paired;
    this.repositoryHint.hidden = !!this.editing || this.snapshot.repositories.length > 0;
    for (const control of [this.every, this.agent, this.mode, this.prompt, this.notify, this.catchUp]) control.disabled = this.busy || blocked;
    for (const box of this.destinations.querySelectorAll('input')) box.disabled = this.busy || blocked;
    // Renaming or moving a routine is not supported; recreate it instead.
    this.name.disabled = this.repository.disabled = this.busy || blocked || !!this.editing;
    this.submit.disabled = this.busy || blocked || !!this.invalid();
    this.submit.textContent = this.busy ? 'Saving…' : this.editing ? 'Save changes' : 'Create routine';
    const schedule = this.schedule();
    this.preview.textContent = schedule.ok ? `Next: ${schedule.next.map(value => at(value, schedule.zone, Date.now())).join(', ')} (${schedule.zone})` : 'Examples: 1h, daily 08:00, weekdays 09:00, mon,thu 18:30, monthly 1 09:00, once 2026-12-01 09:00.';
    this.preview.dataset.valid = String(schedule.ok);
    if (!this.busy) this.problem.textContent = this.prompt.value || this.name.value ? this.invalid() : '';
  }
  private save() {
    if (this.busy || this.invalid()) return;
    const fields = { every: this.every.value.trim().replace(/\s+/g, ' '), prompt: this.prompt.value.trim(), agent: this.agent.value as AgentId, mode: this.mode.value as RoutineMode,
      notify: this.notify.value as 'always' | 'changes' | 'failures', catchUp: this.catchUp.value as 'once' | 'skip', destinations: this.chosenDestinations() };
    this.send(this.editing ? { type: 'routines', action: 'edit', name: this.editing, ...fields }
      : { type: 'routines', action: 'create', name: this.name.value, repository: this.repository.value, ...fields });
    this.pendingClose = true;
  }
  private send(message: Extract<DesktopClientMessage, { type: 'routines' | 'missions' }>) {
    if (this.busy) return;
    this.busy = true; this.paint(); this.paintForm(); this.paintMissionForm();
    this.post(message);
  }

  private row(task: RoutineItem): Row {
    const existing = this.rows.get(task.name); if (existing) return existing;
    const root = node('article', '', 'routineRow'); root.dataset.name = task.name;
    const text = node('div', '', 'routineText');
    const title = node('strong'); const meta = node('span', '', 'routineMeta'); const prompt = node('p', '', 'routinePrompt');
    const history = node('details', '', 'routineHistory'); const historyList = node('ol');
    history.append(node('summary', 'Run history'), historyList);
    text.append(title, meta, prompt, history);
    const button = (label: string, style = 'secondary') => { const item = node('button', label, style); item.type = 'button'; return item; };
    const run = button('Run now'); const toggle = button('Pause'); const stop = button('Stop'); const edit = button('Edit'); const remove = button('Remove', 'ghost routineRemove');
    const actions = node('div', '', 'routineActions'); actions.append(run, toggle, stop, edit, remove);
    root.append(text, actions);
    const row: Row = { root, title, meta, prompt, history, historyList, run, toggle, stop, edit, remove };
    run.addEventListener('click', () => this.send({ type: 'routines', action: 'run', name: task.name }));
    stop.addEventListener('click', () => this.send({ type: 'routines', action: 'stop', name: task.name }));
    toggle.addEventListener('click', () => { const current = this.snapshot.routines.find(item => item.name === task.name); if (current) this.send({ type: 'routines', action: current.enabled ? 'pause' : 'resume', name: task.name }); });
    edit.addEventListener('click', () => { const current = this.snapshot.routines.find(item => item.name === task.name); if (current) this.open(current); });
    // Removing loses the schedule and any undelivered report, so it takes a second click.
    const disarm = () => { clearTimeout(row.confirm); row.confirm = undefined; remove.textContent = 'Remove'; remove.classList.remove('confirming'); };
    remove.addEventListener('click', () => {
      if (row.confirm) { disarm(); this.send({ type: 'routines', action: 'remove', name: task.name }); return; }
      remove.textContent = 'Confirm remove'; remove.classList.add('confirming');
      row.confirm = setTimeout(disarm, 4000);
    });
    this.rows.set(task.name, row);
    return row;
  }
  private paintHistory(row: Row, task: RoutineItem) {
    const runs = task.runs ?? [];
    row.history.hidden = !runs.length;
    row.historyList.replaceChildren(...runs.map(run => {
      const item = node('li', '', 'routineRun'); item.dataset.status = run.status;
      const head = `${when(run.startedAt)} · ${run.trigger === 'manual' ? 'manual · ' : run.trigger === 'catch-up' ? 'catch-up · ' : ''}${RUN[run.status]}${run.durationMs && run.status !== 'missed' ? ` in ${took(run.durationMs)}` : ''}${run.missed ? ` · ${run.missed} missed` : ''}`;
      item.append(node('span', head, 'routineRunHead'));
      if (run.reason) item.append(node('span', run.reason, 'routineMuted'));
      if (run.summary) item.append(node('span', run.summary, 'routineRunSummary'));
      if (run.deliveries.length) item.append(node('span', run.deliveries.map(delivery => `${destination(delivery.destination)}: ${delivery.state === 'queued' && delivery.attempts ? `retrying (${delivery.attempts} failed)` : delivery.state}${delivery.receipt ? ` (${delivery.receipt.slice(0, 60)})` : ''}`).join(' · '), 'routineDeliveries'));
      return item;
    }));
  }
  private paintDecisions() {
    const items = this.snapshot.decisions ?? [];
    this.decisions.hidden = !items.length;
    const cards = items.map((item: DecisionItem) => {
      const card = node('article', '', 'decisionCard'); card.dataset.kind = item.kind;
      card.append(node('strong', item.mission ? `Mission ${item.mission}` : 'Report delivery'), node('p', item.text, 'decisionText'));
      const actions = node('div', '', 'routineActions');
      for (const option of item.options) {
        const button = node('button', option.label, option.value === 'abort' || option.value === 'discard' ? 'ghost routineRemove' : option === item.options[0] ? 'primary' : 'secondary');
        button.type = 'button'; button.disabled = this.busy;
        button.addEventListener('click', () => this.send({ type: 'missions', action: 'decide', option: option.value, ...(item.mission ? { name: item.mission, decision: item.id } : { delivery: item.id }) }));
        actions.append(button);
      }
      card.append(actions); return card;
    });
    this.decisions.replaceChildren(node('h3', `Waiting for you (${items.length})`, 'routinesSectionTitle'), ...cards);
  }
  private paintMissions() {
    const missions = this.snapshot.missions ?? [];
    this.newMission.disabled = this.busy || !this.snapshot.paired || !this.snapshot.repositories.length;
    if (!missions.length) { this.missionList.replaceChildren(node('p', 'No missions yet.', 'routinesEmpty')); return; }
    this.missionList.replaceChildren(...missions.map(mission => {
      const card = node('article', '', 'missionCard'); card.dataset.state = mission.state;
      const done = mission.steps.filter(step => ['verified', 'claimed', 'skipped'].includes(step.state)).length;
      card.append(node('strong', `${mission.name} · ${mission.repository}`),
        node('span', [MISSION_STATE[mission.state] + (mission.verdict ? ` (${mission.verdict})` : ''), mission.steps.length ? `${done}/${mission.steps.length} steps` : '',
          mission.agent, `${mission.usedMinutes}/${mission.maxMinutes} min`].filter(Boolean).join(' · '), 'routineMeta'),
        node('p', mission.objective, 'routinePrompt'));
      if (mission.steps.length) {
        const steps = node('ol', '', 'missionSteps');
        for (const step of mission.steps) {
          const item = node('li', '', 'missionStep'); item.dataset.state = step.state;
          item.append(node('span', STEP_ICON[step.state], 'missionStepIcon'), node('span', `${step.title}${step.checkpoint ? ' · checkpoint' : ''}`),
            node('small', step.evidence ? `${step.evidence.command}: ${step.evidence.passed ? 'passed' : `failed (exit ${step.evidence.exitCode})`}` : step.state === 'claimed' ? 'Agent claim, not verified' : step.verify ? `Check: ${step.verify}` : 'No automatic check', 'routineMuted'));
          steps.append(item);
        }
        card.append(steps);
      }
      const actions = node('div', '', 'routineActions');
      const finished = ['done', 'failed', 'aborted'].includes(mission.state);
      const action = node('button', finished ? 'Remove' : 'Abort', 'ghost routineRemove'); action.type = 'button'; action.disabled = this.busy || mission.state === 'running' && finished;
      action.addEventListener('click', () => this.send({ type: 'missions', action: finished ? 'remove' : 'abort', name: mission.name }));
      actions.append(action); card.append(actions);
      return card;
    }));
  }
  private paint() {
    const { routines, paired, connected } = this.snapshot;
    this.notice.textContent = !paired ? 'Pair your phone in Connections first. Routines and missions belong to the paired Telegram account and report to it.'
      : !connected ? 'Telegram is offline. Saved routines and missions wait and continue after it reconnects.' : '';
    this.notice.hidden = !this.notice.textContent;
    this.notice.dataset.level = paired ? 'warning' : 'blocked';
    this.create.disabled = this.busy || !paired;
    this.paintDecisions(); this.paintMissions();
    for (const [name, row] of this.rows) if (!routines.some(task => task.name === name)) { clearTimeout(row.confirm); row.root.remove(); this.rows.delete(name); }
    routines.forEach((task, index) => {
      const row = this.row(task); const running = task.status === 'running';
      row.root.dataset.state = running ? 'running' : task.enabled ? 'on' : 'paused';
      row.title.textContent = `${task.name} · ${task.repository}`;
      const next = task.upcoming?.length ? task.upcoming.map(when).join(', ') : when(task.nextAt);
      const parts = [/^\d+[mhd]$/.test(task.every) ? `Every ${task.every}` : task.every, `${task.agent} / ${task.mode}`, STATUS[task.status] + (task.lastAt && !running ? ` ${when(task.lastAt)}` : ''),
        running ? '' : task.enabled ? `Next ${next}` : 'Paused', task.notify && task.notify !== 'always' ? (task.notify === 'changes' ? 'Changes only' : 'Failures only') : '',
        task.destinations && task.destinations.some(item => item !== 'telegram') ? `To ${task.destinations.map(destination).join(', ')}` : '',
        task.reportPending ? 'Report waiting to send' : ''];
      row.meta.textContent = parts.filter(Boolean).join(' · ');
      row.prompt.textContent = task.prompt; row.prompt.title = task.prompt;
      this.paintHistory(row, task);
      row.run.disabled = this.busy || running; row.toggle.textContent = task.enabled ? 'Pause' : 'Resume';
      row.toggle.disabled = this.busy; row.stop.hidden = !running; row.stop.disabled = this.busy;
      row.edit.disabled = this.busy || running; row.edit.title = running ? 'Stop the routine before editing it.' : '';
      row.remove.disabled = this.busy;
      // Reorder only when needed: moving a node would drop focus from its buttons.
      if (this.list.children[index] !== row.root) this.list.insertBefore(row.root, this.list.children[index] ?? null);
    });
    this.empty.hidden = routines.length > 0;
  }

  failed() { this.busy = false; this.pendingClose = false; this.pendingMission = false; this.paint(); this.paintForm(); this.paintMissionForm(); }
  update(snapshot: RoutinesSnapshot, settled = false) {
    this.snapshot = snapshot;
    if (settled) this.busy = false;
    if (settled && this.pendingMission) {
      this.pendingMission = false;
      if (snapshot.missions?.some(item => item.name === this.missionName.value)) this.closeMission();
    }
    if (settled && this.pendingClose) {
      this.pendingClose = false;
      const name = this.editing ?? this.name.value;
      const saved = snapshot.routines.find(task => task.name === name);
      // A refused create leaves no routine; a refused edit leaves the old values. Either way, keep the draft open.
      if (saved && (!this.editing || (saved.prompt === this.prompt.value.trim() && saved.agent === this.agent.value && saved.mode === this.mode.value))) this.close();
    }
    if (!this.form.hidden) {
      const editing = this.editing ? snapshot.routines.find(task => task.name === this.editing) : undefined;
      if (this.editing && !editing) this.close(); else this.paintChoices(editing);
    }
    this.paint(); this.paintForm(); this.paintMissionForm();
  }
}
