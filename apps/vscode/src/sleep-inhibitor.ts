import { spawn as spawnProcess, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';

/**
 * Keeps a Linux host from idling to sleep while unattended work runs (Autopilot, Away), using a logind inhibitor. The held
 * command is "tail --pid=<this process>", so the inhibitor ends with VS Code even after a crash. Lid closure, manual
 * suspend and shutdown can still stop work; other platforms report that they cannot hold one.
 */
export class SleepInhibitor {
  private child: ChildProcess | undefined;
  constructor(private readonly options: { platform?: string; binary?: string; pid?: number; spawn?: typeof spawnProcess; exists?: (path: string) => boolean; why?: string } = {}) {}
  private get binary() { return this.options.binary ?? '/usr/bin/systemd-inhibit'; }
  get available() { return (this.options.platform ?? process.platform) === 'linux' && (this.options.exists ?? existsSync)(this.binary); }
  get active() { return !!this.child && this.child.exitCode === null && !this.child.killed; }
  set(on: boolean) {
    if (on && !this.active && this.available) {
      const child = (this.options.spawn ?? spawnProcess)(this.binary, ['--what=idle:sleep', '--who=Jarvis', `--why=${this.options.why ?? 'Jarvis Autopilot is working'}`, '--mode=block',
        'tail', `--pid=${this.options.pid ?? process.pid}`, '-f', '/dev/null'], { stdio: 'ignore' });
      child.once('exit', () => { if (this.child === child) this.child = undefined; });
      child.once('error', () => { if (this.child === child) this.child = undefined; });
      this.child = child;
    } else if (!on && this.child) { const child = this.child; this.child = undefined; child.kill(); }
  }
  dispose() { this.set(false); }
}
