import { RemoteControl, TELEGRAM_TOKEN_KEY, TELEGRAM_TOKEN_ENV, type RemoteControlOptions } from '../../../desktop/src/remote/controller.js';
import { autopilotStatus } from '../../../desktop/src/remote/autopilot-status.js';
import { LocalConnectionOwner, type ConnectionTransfer } from './local-owner.js';

/** Shared connection entry point for desktop and VS Code. Future providers implement the same session actions. */
export interface SessionConnection {
  readonly id: string; readonly label: string;
  connect(paneId: string): Promise<void>;
  disconnect(): Promise<void>;
}
export class TelegramConnection implements SessionConnection {
  readonly id = 'telegram'; readonly label = 'Telegram';
  readonly control: RemoteControl;
  readonly owner: LocalConnectionOwner;
  private connecting = false;
  constructor(private readonly options: RemoteControlOptions, host: { label: string; busy(): boolean; directory?: string }) {
    this.owner = new LocalConnectionOwner({ label: host.label, busy: () => host.busy() || this.control.routines.busy || this.control.missions.busy || this.control.autopilots.busy || this.control.bridge.busy,
      snapshot: async () => this.snapshot(), yield: async () => { await this.disconnect(); },
      status: () => autopilotStatus(this.control.autopilotSnapshot(), host.label, Date.now()),
      decide: (id, option) => this.control.decideFromBridge(id, option) }, host.directory);
    this.control = new RemoteControl({ ...options, ownership: {
      acquire: async token => {
        if (!await this.owner.acquire()) return false;
        const saved = this.owner.load(token); if (saved) this.restore(saved);
        return true;
      },
      release: token => {
        if (token) this.owner.save(this.metadata(token));
        this.owner.release();
      },
    } });
  }
  private async snapshot(): Promise<ConnectionTransfer> {
    const token = await this.control.token();
    if (!token) throw new Error('No Telegram token is saved.');
    return this.metadata(token);
  }
  private metadata(token: string): ConnectionTransfer {
    const global = this.options.state.data.global;
    return { token, ...(global.remotePairing ? { pairing: global.remotePairing as NonNullable<ConnectionTransfer['pairing']> } : {}),
      ...(typeof global.remoteOffset === 'number' ? { offset: global.remoteOffset } : {}), ...(typeof global.remoteOffsetBot === 'string' ? { bot: global.remoteOffsetBot } : {}) };
  }
  private restore(transfer: Omit<ConnectionTransfer, 'token'>) {
    const global = this.options.state.data.global;
    if (transfer.pairing) global.remotePairing = transfer.pairing; else delete global.remotePairing;
    if (transfer.offset !== undefined) global.remoteOffset = transfer.offset; else delete global.remoteOffset;
    if (transfer.bot) global.remoteOffsetBot = transfer.bot;
    void this.options.state.save();
  }
  async connect(paneId: string) {
    if (this.connecting) return;
    this.connecting = true;
    try {
      this.control.selectSession(paneId); // Validate before requesting ownership from another host.
      const transfer = await this.owner.handoff((this.options.env ?? process.env)[TELEGRAM_TOKEN_ENV]?.trim());
      if (transfer) {
        const env = (this.options.env ?? process.env)[TELEGRAM_TOKEN_ENV]?.trim();
        if (env && env !== transfer.token) throw new Error('This session uses a different Telegram token from its environment. Remove that override before connecting.');
        await this.options.secrets.store(TELEGRAM_TOKEN_KEY, transfer.token);
        this.restore(transfer); this.owner.save(transfer);
      }
      if (!await this.control.token()) throw new Error('Set up Telegram once: save a bot token and pair your phone in Connections.');
      await this.options.settings.update('remoteEnabled', true);
      await this.control.refresh();
      if (!this.control.running) throw new Error((await this.control.sheet()).status);
      if (!this.control.bridge.pairing) await this.control.pair();
    } finally { this.connecting = false; }
  }
  async disconnect() {
    if (this.control.running) this.owner.save(await this.snapshot());
    this.control.stop();
    await this.options.settings.update('remoteEnabled', false);
    this.options.changed(false);
  }
  async unpair() {
    if (!this.owner.owned) throw new Error('Connect Telegram to this session before unpairing the phone.');
    const token = await this.control.token();
    await this.control.unpair();
    if (token) this.owner.save(this.metadata(token));
  }
  dispose() { this.control.stop(); this.owner.release(); }
}
