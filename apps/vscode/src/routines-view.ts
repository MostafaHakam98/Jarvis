import type { AgentId } from './agents/types.js';
import type { DesktopClientMessage, RoutineItem, RoutineMode, RoutinesSnapshot } from './protocol.js';

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
  const item = document.createElement(tag); item.textContent = text; if (className) item.className = className; return item;
};
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
type Unit = keyof typeof UNITS;
const AGENTS: AgentId[] = ['claude', 'codex', 'gemini'];
const MODES: { value: RoutineMode; label: string }[] = [
  { value: 'ask', label: 'Ask before changes' }, { value: 'plan', label: 'Plan only' }, { value: 'auto', label: 'Auto (within the phone ceiling)' },
];
const STATUS: Record<RoutineItem['status'], string> = { 'not run': 'Not run yet', running: 'Running', done: 'Last run done', failed: 'Last run failed', stopped: 'Last run stopped', interrupted: 'Last run interrupted' };
const when = (at: number) => {
  const date = new Date(at); const today = new Date().toDateString() === date.toDateString();
  return today ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const split = (every: string): { value: string; unit: Unit } => { const match = /^(\d+)([mhd])$/.exec(every); return match ? { value: match[1]!, unit: match[2] as Unit } : { value: '1', unit: 'h' }; };
const minutes = (value: string, unit: Unit) => { const count = Number(value); return Number.isInteger(count) && count > 0 ? count * UNITS[unit] : 0; };
type Row = { root: HTMLElement; title: HTMLElement; meta: HTMLElement; prompt: HTMLElement; run: HTMLButtonElement; toggle: HTMLButtonElement; stop: HTMLButtonElement; edit: HTMLButtonElement; remove: HTMLButtonElement; confirm?: ReturnType<typeof setTimeout> | undefined };

/**
 * The local face of /routine: list, create, edit, run, pause and remove saved routines.
 * Rows are keyed by name, so a focused button survives live status updates; a draft survives refused requests.
 */
export class RoutinesView {
  readonly body = node('div', '', 'routinesBody');
  private readonly notice = node('p', '', 'routinesNotice');
  private readonly list = node('div', '', 'routinesList');
  private readonly empty = node('p', 'No routines yet. A routine runs a task in an approved repository on a schedule and sends the result to Telegram.', 'routinesEmpty');
  private readonly create = node('button', 'New routine', 'primary');
  private readonly form = node('form', '', 'routineForm');
  private readonly formTitle = node('h3');
  private readonly name = node('input');
  private readonly repository = node('select');
  private readonly repositoryHint = node('p', 'No approved repositories. Open the repository, then choose Allow current folder in Connections.', 'routineHint');
  private readonly every = node('input');
  private readonly unit = node('select');
  private readonly agent = node('select');
  private readonly mode = node('select');
  private readonly prompt = node('textarea');
  private readonly submit = node('button', '', 'primary');
  private readonly problem = node('p', '', 'routineProblem');
  private readonly rows = new Map<string, Row>();
  private editing: string | undefined;
  /** Set while a create or edit is in flight: the next settled update closes the form only if the routine now matches it. */
  private pendingClose = false;
  private busy = false;
  private snapshot: RoutinesSnapshot;

  constructor(snapshot: RoutinesSnapshot, private readonly post: (message: DesktopClientMessage) => void) {
    this.snapshot = snapshot;
    const lead = node('p', 'Routines run a task on a schedule in an approved repository, on this host, while Jarvis is open, awake and Telegram is connected. Results go to your paired Telegram chat. Missed runs are skipped, not replayed.', 'routinesLead');
    const head = node('div', '', 'routinesHead'); head.append(lead, this.create);
    this.create.type = 'button'; this.create.addEventListener('click', () => this.open());
    this.buildForm();
    this.body.append(head, this.notice, this.form, this.list, this.empty);
    this.update(snapshot, true);
  }

  private field(label: string, control: HTMLElement, hint?: string) {
    const wrap = node('label', '', 'routineField'); wrap.append(node('span', label), control);
    if (hint) wrap.append(node('small', hint));
    return wrap;
  }
  private buildForm() {
    this.form.hidden = true; this.form.noValidate = true;
    this.name.type = 'text'; this.name.maxLength = 40; this.name.placeholder = 'hourly-check'; this.name.autocomplete = 'off'; this.name.spellcheck = false;
    this.every.type = 'number'; this.every.min = '1'; this.every.max = '43200'; this.every.step = '1'; this.every.inputMode = 'numeric'; this.every.setAttribute('aria-label', 'Interval count');
    for (const [unit, label] of [['m', 'minutes'], ['h', 'hours'], ['d', 'days']] as const) this.unit.append(new Option(label, unit));
    this.unit.setAttribute('aria-label', 'Interval unit');
    for (const id of AGENTS) this.agent.append(new Option(id.charAt(0).toUpperCase() + id.slice(1), id));
    this.prompt.rows = 4; this.prompt.maxLength = 6000; this.prompt.placeholder = 'For example: Check git status and recent commits, make no changes, and summarize updates.';
    const interval = node('div', '', 'routineInterval'); interval.append(this.every, this.unit);
    const grid = node('div', '', 'routineGrid');
    grid.append(this.field('Name', this.name, 'Lowercase letters, numbers and hyphens.'), this.field('Repository', this.repository),
      this.field('Every', interval, 'From 1 minute to 30 days.'), this.field('Agent', this.agent), this.field('Mode', this.mode));
    const task = this.field('Task', this.prompt);
    task.classList.add('routineTask');
    const cancel = node('button', 'Cancel', 'secondary'); cancel.type = 'button'; cancel.addEventListener('click', () => this.close());
    this.submit.type = 'submit';
    const actions = node('div', '', 'routineFormActions'); actions.append(this.submit, cancel);
    this.problem.setAttribute('role', 'status');
    this.form.append(this.formTitle, this.repositoryHint, grid, task, this.problem, actions);
    for (const control of [this.name, this.every, this.unit, this.repository, this.prompt, this.mode, this.agent]) control.addEventListener('input', () => this.paintForm());
    this.form.addEventListener('submit', event => { event.preventDefault(); this.save(); });
    this.form.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); this.close(); } });
  }

  /** Opens the form empty for a new routine, or filled from an existing one. */
  private open(task?: RoutineItem) {
    this.editing = task?.name;
    this.formTitle.textContent = task ? `Edit ${task.name}` : 'New routine';
    this.submit.textContent = task ? 'Save changes' : 'Create routine';
    this.name.value = task?.name ?? '';
    const interval = split(task?.every ?? '1h'); this.every.value = interval.value; this.unit.value = interval.unit;
    this.paintChoices(task);
    this.agent.value = task?.agent ?? this.snapshot.defaults.agent;
    this.mode.value = task?.mode ?? this.snapshot.defaults.mode;
    this.prompt.value = task?.prompt ?? '';
    this.problem.textContent = '';
    this.form.hidden = false; this.create.hidden = true;
    this.paintForm();
    (task ? this.prompt : this.name).focus();
  }
  private close() {
    this.editing = undefined; this.form.hidden = true; this.create.hidden = false; this.paint(); this.create.focus();
  }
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
  private invalid(): string {
    if (!this.editing && !NAME.test(this.name.value)) return 'Use a name of lowercase letters, numbers and hyphens.';
    if (!this.editing && this.snapshot.routines.some(task => task.name === this.name.value)) return 'That routine name already exists.';
    if (!this.repository.value) return 'Approve a repository first.';
    const ms = minutes(this.every.value, this.unit.value as Unit);
    if (ms < 60_000 || ms > 30 * 86_400_000) return 'Choose an interval from 1 minute to 30 days.';
    if (!this.prompt.value.trim()) return 'Describe the task.';
    if (this.mode.value === 'auto' && !this.snapshot.autoAllowed) return 'Auto exceeds the phone permission ceiling.';
    return '';
  }
  private paintForm() {
    if (this.form.hidden) return;
    const blocked = !this.snapshot.paired;
    this.repositoryHint.hidden = !!this.editing || this.snapshot.repositories.length > 0;
    for (const control of [this.every, this.unit, this.agent, this.mode, this.prompt]) control.disabled = this.busy || blocked;
    // Renaming or moving a routine is not supported; recreate it instead.
    this.name.disabled = this.repository.disabled = this.busy || blocked || !!this.editing;
    this.submit.disabled = this.busy || blocked || !!this.invalid();
    this.submit.textContent = this.busy ? 'Saving…' : this.editing ? 'Save changes' : 'Create routine';
    if (!this.busy) this.problem.textContent = this.prompt.value || this.name.value ? this.invalid() : '';
  }
  private save() {
    if (this.busy || this.invalid()) return;
    const every = `${Number(this.every.value)}${this.unit.value}`;
    const fields = { every, prompt: this.prompt.value.trim(), agent: this.agent.value as AgentId, mode: this.mode.value as RoutineMode };
    this.send(this.editing ? { type: 'routines', action: 'edit', name: this.editing, ...fields }
      : { type: 'routines', action: 'create', name: this.name.value, repository: this.repository.value, ...fields });
    this.pendingClose = true;
  }
  private send(message: Extract<DesktopClientMessage, { type: 'routines' }>) {
    if (this.busy) return;
    this.busy = true; this.paint(); this.paintForm();
    this.post(message);
  }

  private row(task: RoutineItem): Row {
    const existing = this.rows.get(task.name); if (existing) return existing;
    const root = node('article', '', 'routineRow'); root.dataset.name = task.name;
    const text = node('div', '', 'routineText');
    const title = node('strong'); const meta = node('span', '', 'routineMeta'); const prompt = node('p', '', 'routinePrompt');
    text.append(title, meta, prompt);
    const button = (label: string, style = 'secondary') => { const item = node('button', label, style); item.type = 'button'; return item; };
    const run = button('Run now'); const toggle = button('Pause'); const stop = button('Stop'); const edit = button('Edit'); const remove = button('Remove', 'ghost routineRemove');
    const actions = node('div', '', 'routineActions'); actions.append(run, toggle, stop, edit, remove);
    root.append(text, actions);
    const row: Row = { root, title, meta, prompt, run, toggle, stop, edit, remove };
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
  private paint() {
    const { routines, paired, connected } = this.snapshot;
    this.notice.textContent = !paired ? 'Pair your phone in Connections first. Routines belong to the paired Telegram account and report to it.'
      : !connected ? 'Telegram is offline. Saved routines wait and run after it reconnects.' : '';
    this.notice.hidden = !this.notice.textContent;
    this.notice.dataset.level = paired ? 'warning' : 'blocked';
    this.create.disabled = this.busy || !paired;
    for (const [name, row] of this.rows) if (!routines.some(task => task.name === name)) { clearTimeout(row.confirm); row.root.remove(); this.rows.delete(name); }
    routines.forEach((task, index) => {
      const row = this.row(task); const running = task.status === 'running';
      row.root.dataset.state = running ? 'running' : task.enabled ? 'on' : 'paused';
      row.title.textContent = `${task.name} · ${task.repository}`;
      const parts = [`Every ${task.every}`, `${task.agent} / ${task.mode}`, STATUS[task.status] + (task.lastAt && !running ? ` ${when(task.lastAt)}` : ''),
        running ? '' : task.enabled ? `Next ${when(task.nextAt)}` : 'Paused', task.reportPending ? 'Report waiting for Telegram' : ''];
      row.meta.textContent = parts.filter(Boolean).join(' · ');
      row.prompt.textContent = task.prompt; row.prompt.title = task.prompt;
      row.run.disabled = this.busy || running; row.toggle.textContent = task.enabled ? 'Pause' : 'Resume';
      row.toggle.disabled = this.busy; row.stop.hidden = !running; row.stop.disabled = this.busy;
      row.edit.disabled = this.busy || running; row.edit.title = running ? 'Stop the routine before editing it.' : '';
      row.remove.disabled = this.busy;
      // Reorder only when needed: moving a node would drop focus from its buttons.
      if (this.list.children[index] !== row.root) this.list.insertBefore(row.root, this.list.children[index] ?? null);
    });
    this.empty.hidden = routines.length > 0;
  }

  failed() { this.busy = false; this.pendingClose = false; this.paint(); this.paintForm(); }
  update(snapshot: RoutinesSnapshot, settled = false) {
    this.snapshot = snapshot;
    if (settled) this.busy = false;
    if (settled && this.pendingClose) {
      this.pendingClose = false;
      const name = this.editing ?? this.name.value;
      const saved = snapshot.routines.find(task => task.name === name);
      // A refused create leaves no routine; a refused edit leaves the old values. Either way, keep the draft open.
      if (saved && (!this.editing || (saved.prompt === this.prompt.value.trim() && saved.every === `${Number(this.every.value)}${this.unit.value}` && saved.agent === this.agent.value && saved.mode === this.mode.value))) this.close();
    }
    if (!this.form.hidden) {
      const editing = this.editing ? snapshot.routines.find(task => task.name === this.editing) : undefined;
      if (this.editing && !editing) this.close(); else this.paintChoices(editing);
    }
    this.paint(); this.paintForm();
  }
}
