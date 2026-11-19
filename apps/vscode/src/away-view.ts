import type { AwaySnapshot } from './away.js';
import type { DesktopClientMessage } from './protocol.js';
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => { const item = document.createElement(tag); item.textContent = text; return item; };
/** Stable controls stay focused while live task/check rows update. All host content is text, never HTML. */
export class AwayView {
  readonly body = node('div');
  private readonly state = node('strong');
  private readonly description = node('p');
  private readonly checks = node('div');
  private readonly work = node('div');
  private readonly routines = node('div');
  private readonly recent = node('div');
  private readonly delivery = node('p');
  private readonly reviewed = node('input');
  private readonly start: HTMLButtonElement;
  private readonly summary: HTMLButtonElement;
  private busy = false;
  private warnings = '';
  private snapshot: AwaySnapshot;
  constructor(snapshot: AwaySnapshot, private readonly post: (message: DesktopClientMessage) => void) {
    this.snapshot = snapshot; this.body.className = 'awayBody';
    const heading = node('div'); heading.className = 'awayHeading'; heading.append(this.state, this.description);
    const actions = node('div'); actions.className = 'awayActions';
    const button = (text: string, action: () => void) => { const button = node('button', text); button.className = 'secondary'; button.addEventListener('click', action); return button; };
    this.start = button('Start Away mode', () => this.act(this.snapshot.enabled ? 'stop' : 'start'));
    this.start.classList.add('awayPrimary');
    this.summary = button('Send summary to Telegram', () => this.act('summary'));
    actions.append(this.start, button('Refresh readiness', () => this.act('status')), this.summary);
    const acknowledgment = node('label'); acknowledgment.className = 'awayReview';
    this.reviewed.type = 'checkbox'; this.reviewed.addEventListener('change', () => this.paintControls());
    acknowledgment.append(this.reviewed, node('span', 'I have reviewed the readiness warnings and want to continue.'));
    this.body.append(heading, this.checks, acknowledgment, actions, this.delivery, node('p', 'Leave the host powered, online and running. Lid closure, manual suspend and shutdown can still interrupt work.'));
    const section = (title: string, content: HTMLElement) => { const section = node('section'); section.className = 'awaySection'; section.append(node('h3', title), content); this.body.append(section); };
    section('Work and approvals', this.work); section('Routines', this.routines); section('Finished this Away session', this.recent);
    this.update(snapshot, true);
  }
  private act(action: 'status' | 'start' | 'stop' | 'summary') {
    if (this.busy) return;
    this.busy = true; this.paintControls();
    this.post({ type: 'away', action, ...(action === 'start' ? { reviewed: this.reviewed.checked } : {}) });
  }
  private paintControls() {
    const warnings = this.snapshot.checks.some(check => check.level === 'warning');
    this.reviewed.parentElement!.hidden = this.snapshot.enabled || !warnings;
    this.start.textContent = this.busy ? 'Checking…' : this.snapshot.enabled ? 'End Away mode' : 'Start Away mode';
    this.start.disabled = this.busy || !this.snapshot.enabled && (this.snapshot.checks.some(check => check.level === 'blocked') || warnings && !this.reviewed.checked);
    this.summary.disabled = this.busy || this.snapshot.checks.some(check => check.id === 'telegram' && check.level !== 'ok');
  }
  failed() { this.busy = false; this.paintControls(); }
  update(snapshot: AwaySnapshot, settled = false) {
    this.snapshot = snapshot; if (settled) this.busy = false;
    this.state.textContent = snapshot.enabled ? 'Away mode is on' : 'Before you leave';
    this.description.textContent = snapshot.project ? snapshot.project + ' on ' + snapshot.host : 'Open a project and connect its chat to Telegram.';
    const warningKey = JSON.stringify(snapshot.checks.filter(check => check.level === 'warning'));
    if (this.warnings !== warningKey) { this.reviewed.checked = false; this.warnings = warningKey; }
    this.checks.replaceChildren();
    for (const check of snapshot.checks) {
      const row = node('div'); row.className = 'awayCheck'; row.dataset.level = check.level;
      const status = node('span', check.level === 'ok' ? '✓' : check.level === 'blocked' ? '!' : '○'); status.className = 'awayCheckMark'; status.setAttribute('aria-label', check.level);
      const text = node('div'); text.append(node('strong', check.label), node('p', check.detail)); row.append(status, text); this.checks.append(row);
    }
    this.delivery.textContent = snapshot.deliveryProblem ?? 'Readiness checked ' + (snapshot.checkedAt ? new Date(snapshot.checkedAt).toLocaleTimeString() : 'on request') + '. Summaries cover this host and this Away session.';
    this.delivery.className = snapshot.deliveryProblem ? 'awayDelivery warning' : 'awayDelivery';
    this.work.replaceChildren();
    for (const task of snapshot.tasks) {
      const row = node('div'); row.className = 'awayWork'; row.dataset.state = task.state;
      row.append(node('strong', task.title), node('span', (task.state === 'waiting' ? 'Needs your answer' : task.state === 'queued' ? 'Queued' : 'Working') + (task.agent ? ' · ' + task.agent : '') + (task.queued ? ' · ' + task.queued + ' queued' : '')));
      this.work.append(row);
    }
    if (!snapshot.tasks.length) this.work.append(node('p', 'No active tasks or pending approvals.'));
    else if (snapshot.tasks.some(task => task.state === 'waiting')) this.work.append(node('p', 'Use the Telegram approval buttons or open the chat. Phone permission limits still apply.'));
    this.routines.replaceChildren();
    for (const task of snapshot.routines) {
      const row = node('div'); row.className = 'awayWork';
      row.append(node('strong', task.name + ' · ' + task.repository), node('span', task.status + (task.enabled ? ' · next ' + new Date(task.nextAt).toLocaleString() : ' · paused') + (task.reportPending ? ' · report waiting for delivery' : '')));
      this.routines.append(row);
    }
    if (!snapshot.routines.length) this.routines.append(node('p', 'No routines on this host. Create one from Routines in the toolbar, or with /routine in Telegram.'));
    this.recent.replaceChildren();
    for (const item of snapshot.recent) { const row = node('div'); row.className = 'awayWork'; row.append(node('strong', item.title), node('span', item.outcome + ' · ' + new Date(item.at).toLocaleTimeString())); this.recent.append(row); }
    if (!snapshot.recent.length) this.recent.append(node('p', 'Completed tasks will appear here after Away mode starts.'));
    this.paintControls();
  }
}
