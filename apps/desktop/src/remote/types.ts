/**
 * The channel-agnostic contract between the phone remote (`RemoteBridge`) and a messaging app (Telegram first,
 * WhatsApp later). An adapter only translates; authorization, commands and approvals live in the bridge.
 */
export type Channel = 'telegram';
/** name: how to show the sender after pairing ("@alice" or a first name). */
export interface Sender { channel: Channel; userId: string; chatId: string; name?: string }
export type IgnoredReason = 'group' | 'forward' | 'edited' | 'bot' | 'unsupported';
export type Inbound =
  | { kind: 'text'; from: Sender; text: string }
  | { kind: 'command'; from: Sender; name: string; args: string }
  /** A button press. id acknowledges it (Telegram shows a spinner until then). */
  | { kind: 'choice'; from: Sender; token: string; id: string }
  /**
   * A voice note. audio downloads it: the bridge calls it only for the paired phone and a note within the length
   * limit, so nothing from anyone else is ever fetched. It rejects files over the channel's download limit.
   */
  | { kind: 'voice'; from: Sender; seconds: number; mimeType: string; audio(signal: AbortSignal): Promise<Uint8Array> }
  /** Fetched only after authorization; adapter and bridge enforce the attachment limit. */
  | { kind: 'attachment'; from: Sender; name: string; text: string; size?: number; bytes(signal: AbortSignal, maxBytes: number): Promise<Uint8Array> }
  | { kind: 'ignored'; from?: Sender; reason: IgnoredReason };
export interface Choice { label: string; token: string }
export interface ChannelCapabilities {
  buttons: boolean; edits: boolean; maxText: number; voiceIn: boolean; voiceOut: boolean; files: boolean;
}
/** key: the bridge's name for a message it may edit later (a status line or an approval). */
export type Outbound =
  | { kind: 'text'; text: string; format?: 'markdown' }
  | { kind: 'status'; key: string; text: string }
  /** Sent the first time, edited (text and buttons) when sent again with the same key. */
  | { kind: 'ask'; key: string; text: string; choices: Choice[] }
  /** Replaces an approval's text and removes its buttons. */
  | { kind: 'resolve'; key: string; text: string }
  | { kind: 'file'; name: string; bytes: Uint8Array; caption?: string }
  /** A short locally rendered reply, OGG container with Opus audio. */
  | { kind: 'voice'; bytes: Uint8Array }
  | { kind: 'ack'; id: string; text?: string };
export interface ChannelAdapter {
  readonly channel: Channel;
  readonly capabilities: ChannelCapabilities;
  /** Polls until the signal aborts. Rejects only when the channel refuses the credentials. */
  start(onInbound: (event: Inbound) => Promise<void> | void, signal: AbortSignal): Promise<void>;
  send(to: Sender, message: Outbound): Promise<void>;
}
