import { telegramHtml } from './format.js';
import type { ChannelAdapter, Choice, Inbound, Outbound, Sender } from './types.js';

export const TELEGRAM_CAPABILITIES = { buttons: true, edits: true, maxText: 4096, voiceIn: true, voiceOut: true, files: true } as const;

/**
 * Telegram Bot API over HTTPS long polling: no webhook, no open port, no extra package. Only translates between
 * Telegram updates and the bridge's messages; who may command Jarvis is decided by the bridge.
 */
interface User { id: number; is_bot?: boolean; first_name?: string; username?: string }
interface Message {
  message_id: number; chat: { id: number; type: string }; from?: User; text?: string;
  forward_origin?: unknown; forward_date?: number; via_bot?: unknown;
  /** A voice note recorded in Telegram: OGG with Opus audio. Music files arrive as `audio` and stay unsupported. */
  voice?: { file_id: string; duration: number; mime_type?: string; file_size?: number };
  caption?: string;
  photo?: { file_id: string; file_size?: number; width: number; height: number }[];
  document?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string };
}
export interface Update { update_id: number; message?: Message; edited_message?: Message; callback_query?: { id: string; from: User; data?: string; message?: Message } }

export class TelegramError extends Error {
  constructor(readonly code: number, message: string, readonly retryAfter?: number) { super(message); }
}
/** The token rejected (401) or the bot gone (404): retrying cannot help. */
export const fatal = (error: unknown) => error instanceof TelegramError && (error.code === 401 || error.code === 404);

/** Bots may download files up to 20 MB through the Bot API. */
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
/** Fetches a file by its Telegram id; size is what the message said, when it said it. */
export type Download = (fileId: string, size: number | undefined, signal: AbortSignal, maxBytes?: number) => Promise<Uint8Array>;
const noDownload: Download = () => Promise.reject(new Error('Downloading files is not available.'));

const sender = (user: User, chat: { id: number }): Sender => ({ channel: 'telegram', userId: String(user.id), chatId: String(chat.id),
  ...(user.username ? { name: `@${user.username}` } : user.first_name ? { name: user.first_name } : {}) });

/**
 * One Telegram update as the bridge sees it. Only private chats with a person count; anything else is ignored.
 * download: how a voice note's audio is fetched, once the bridge asks for it.
 */
export function normalize(update: Update, download: Download = noDownload): Inbound[] {
  if (update.callback_query) {
    const query = update.callback_query;
    if (!query.message || query.message.chat.type !== 'private' || !query.data) return [{ kind: 'ignored', from: sender(query.from, query.message?.chat ?? { id: query.from.id }), reason: 'group' }];
    if (query.from.is_bot) return [{ kind: 'ignored', from: sender(query.from, query.message.chat), reason: 'bot' }];
    return [{ kind: 'choice', from: sender(query.from, query.message.chat), token: query.data, id: query.id }];
  }
  if (update.edited_message) return [{ kind: 'ignored', ...(update.edited_message.from ? { from: sender(update.edited_message.from, update.edited_message.chat) } : {}), reason: 'edited' }];
  const message = update.message;
  if (!message?.from) return [];
  const from = sender(message.from, message.chat);
  if (message.chat.type !== 'private') return [{ kind: 'ignored', from, reason: 'group' }];
  if (message.from.is_bot || message.via_bot) return [{ kind: 'ignored', from, reason: 'bot' }];
  if (message.forward_origin || message.forward_date) return [{ kind: 'ignored', from, reason: 'forward' }];
  const voice = message.voice;
  if (voice) return [{ kind: 'voice', from, seconds: voice.duration, mimeType: voice.mime_type ?? 'audio/ogg', audio: signal => download(voice.file_id, voice.file_size, signal) }];
  const photo = message.photo?.at(-1);
  const file = photo ?? message.document;
  if (file) return [{ kind: 'attachment', from, name: photo ? `photo-${message.message_id}.jpg` : message.document?.file_name ?? 'attachment.txt',
    text: message.caption ?? '', ...(file.file_size !== undefined ? { size: file.file_size } : {}),
    bytes: (signal, maxBytes) => download(file.file_id, file.file_size, signal, maxBytes) }];
  if (typeof message.text !== 'string') return [{ kind: 'ignored', from, reason: 'unsupported' }];
  const command = /^\/([a-zA-Z0-9_]{1,32})(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(message.text.trim());
  if (command) return [{ kind: 'command', from, name: command[1]!.toLowerCase(), args: command[2] ?? '' }];
  return [{ kind: 'text', from, text: message.text }];
}

/** Buttons two to a row when their labels are short, otherwise one per row. */
function keyboard(choices: Choice[]) {
  const rows: { text: string; callback_data: string }[][] = [];
  for (const choice of choices) {
    const button = { text: choice.label.slice(0, 60), callback_data: choice.token };
    const last = rows.at(-1);
    if (last && last.length === 1 && choice.label.length <= 18 && last[0]!.text.length <= 18) last.push(button); else rows.push([button]);
  }
  return { inline_keyboard: rows };
}
const MAX_TEXT = 4096;
const text = (value: string) => value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;

export interface TelegramOptions {
  token: string;
  /** The next update to fetch, kept across restarts so old messages are never replayed. */
  offset: { get(): number | undefined; set(value: number): void };
  fetch?: typeof fetch;
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
  log?(text: string): void;
  /** True after a successful poll; false on startup failures, repeated failures or a polling conflict. */
  health?(online: boolean): void;
}
/** Messages to the phone, which a dropped connection must not lose. Polling has its own backoff. */
const SENDS = new Set(['sendMessage', 'editMessageText', 'answerCallbackQuery', 'sendDocument', 'sendVoice']);
const READS = new Set(['getMe', 'getFile', 'deleteWebhook']);

/** Safe transport diagnostics: Node's generic "fetch failed" hides the actual socket/DNS error. */
function transportCodes(error: unknown): string {
  const cause = (error as { cause?: { code?: string; errors?: { code?: string }[] } } | undefined)?.cause;
  return [...new Set([cause?.code, ...(cause?.errors?.map(item => item.code) ?? [])]
    .filter((code): code is string => typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)))].join(', ');
}

export class TelegramAdapter implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  readonly capabilities = TELEGRAM_CAPABILITIES;
  /** Messages the bridge edits later, by its key. */
  private readonly messages = new Map<string, { chatId: string; messageId: number }>();
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private signal: AbortSignal | undefined;

  constructor(private readonly options: TelegramOptions) {
    this.fetch = options.fetch ?? fetch;
    this.sleep = options.sleep ?? ((ms, signal) => new Promise(resolve => {
      if (signal?.aborted) { resolve(); return; }
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done, { once: true });
    }));
  }

  /**
   * Calls one Bot API method. Waits out flood limits (429) twice at most, and retries a message to the phone twice when
   * Telegram could not be reached (a retry after a lost response can, rarely, deliver it twice). Errors never contain the token.
   */
  async call<T>(method: string, body: Record<string, unknown> | FormData, signal?: AbortSignal): Promise<T> {
    const lifetime = signal ?? this.signal;
    let unreachable = 0;
    for (let attempt = 0; ; attempt++) {
      lifetime?.throwIfAborted();
      const catchingUp = method === 'getUpdates' && !(body instanceof FormData) && body.timeout === 0;
      const timeout = AbortSignal.timeout(catchingUp ? 15_000 : method === 'getUpdates' ? 45_000 : 20_000);
      const requestSignal = lifetime ? AbortSignal.any([lifetime, timeout]) : timeout;
      let response: Response;
      let data: { ok?: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } };
      try {
        response = await this.fetch(`https://api.telegram.org/bot${this.options.token}/${method}`, {
          method: 'POST', ...(body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), signal: requestSignal,
        });
        // Reading the body can fail after headers arrive, for example when a connection drops midway through JSON.
        data = await response.json() as typeof data;
      } catch (error) {
        if (lifetime?.aborted) throw error;
        if ((SENDS.has(method) || READS.has(method)) && unreachable < 2) { await this.sleep(1000 * 2 ** unreachable++, lifetime); continue; }
        const codes = transportCodes(error);
        throw new TelegramError(0, `Could not reach Telegram (${(error instanceof Error ? error.message : String(error)).split(this.options.token).join('<token>')}).${codes ? ` [${method}: ${codes}]` : ''}`);
      }
      if (data?.ok) return data.result as T;
      const code = data?.error_code ?? response.status;
      const retryAfter = data?.parameters?.retry_after;
      if (code === 429 && attempt < 2) { await this.sleep(Math.max(retryAfter ?? 1, 1) * 1000, lifetime); continue; }
      if (code >= 500 && code < 600 && (SENDS.has(method) || READS.has(method)) && unreachable < 2) {
        await this.sleep(1000 * 2 ** unreachable++, lifetime); continue;
      }
      throw new TelegramError(code, `Telegram ${method}: ${data?.description ?? `HTTP ${response.status}`}`, retryAfter);
    }
  }

  async start(onInbound: (event: Inbound) => Promise<void> | void, signal: AbortSignal): Promise<void> {
    this.signal = signal;
    const log = this.options.log ?? (() => {});
    let webhookDeleted = false;
    let backoff = 1000;
    let failures = 0;
    let online = false;
    while (!signal.aborted) {
      try {
        // Retry this too: after an offline launch an existing webhook would otherwise prevent polling forever.
        if (!webhookDeleted) { await this.call('deleteWebhook', {}, signal); webhookDeleted = true; }
        const offset = this.options.offset.get();
        // A short catch-up poll confirms recovery and collects queued messages without another 30-second wait.
        const updates = await this.call<Update[]>('getUpdates', { timeout: failures ? 0 : 30, allowed_updates: ['message', 'edited_message', 'callback_query'], ...(offset !== undefined ? { offset } : {}) }, signal);
        backoff = 1000;
        if (!signal.aborted) {
          if (!online) log('Telegram polling connected.');
          else if (failures) log('Telegram polling recovered after a transient failure.');
          online = true; failures = 0;
          this.options.health?.(true);
        }
        for (const update of updates) {
          if (signal.aborted) return;
          this.options.offset.set(update.update_id + 1);
          for (const event of normalize(update, (id, size, cancel, maxBytes) => this.download(id, size, cancel, maxBytes))) {
            try { await onInbound(event); } catch (error) { log(`Could not handle a message: ${error instanceof Error ? error.message : String(error)}`); }
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        if (fatal(error)) throw error;
        failures++;
        // One dropped socket is not an outage. A second failure or a competing poller is.
        if (!online || failures >= 2 || (error instanceof TelegramError && error.code === 409)) {
          online = false;
          this.options.health?.(false);
        }
        // 409: another program reads this bot's updates (a second Jarvis with the same token, or a webhook).
        log(error instanceof TelegramError && error.code === 409 ? 'Another program is reading this bot\'s messages; retrying.' : String(error instanceof Error ? error.message : error));
        await this.sleep(Math.max(backoff, error instanceof TelegramError ? (error.retryAfter ?? 0) * 1000 : 0), signal);
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  /** Downloads a file the bot received (getFile, then the file URL), within the Bot API's 20 MB limit. */
  async download(fileId: string, size: number | undefined, signal: AbortSignal, maxBytes = MAX_DOWNLOAD_BYTES): Promise<Uint8Array> {
    maxBytes = Math.min(maxBytes, MAX_DOWNLOAD_BYTES);
    const tooLarge = () => new TelegramError(0, maxBytes === MAX_DOWNLOAD_BYTES ? 'The file is larger than the 20 MB Telegram lets bots download.' : `Attachment exceeds its ${maxBytes}-byte limit.`);
    if (size !== undefined && size > maxBytes) throw tooLarge();
    const lifetime = this.signal ? AbortSignal.any([signal, this.signal]) : signal;
    const file = await this.call<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId }, lifetime);
    if (!file.file_path) throw new TelegramError(0, 'Telegram did not return the file.');
    if ((file.file_size ?? 0) > maxBytes) throw tooLarge();
    for (let attempt = 0; ; attempt++) {
      lifetime.throwIfAborted();
      let response: Response;
      let bytes: Uint8Array;
      try {
        response = await this.fetch(`https://api.telegram.org/file/bot${this.options.token}/${file.file_path}`, { signal: AbortSignal.any([lifetime, AbortSignal.timeout(120_000)]) });
        if (!response.ok) throw new TelegramError(response.status, `Telegram file download: HTTP ${response.status}`);
        if (Number(response.headers.get('content-length') ?? 0) > maxBytes) { await response.body?.cancel(); throw tooLarge(); }
        const reader = response.body?.getReader();
        const parts: Uint8Array[] = []; let length = 0;
        if (reader) try {
          for (;;) {
            const chunk = await reader.read(); if (chunk.done) break;
            length += chunk.value.length;
            if (length > maxBytes) { await reader.cancel(); throw tooLarge(); }
            parts.push(chunk.value);
          }
        } finally { reader.releaseLock(); }
        bytes = new Uint8Array(Buffer.concat(parts, length));
      } catch (error) {
        if (lifetime.aborted) throw error;
        const retryable = !(error instanceof TelegramError) || (error.code >= 500 && error.code < 600);
        if (retryable && attempt < 2) { await this.sleep(1000 * 2 ** attempt, lifetime); continue; }
        if (error instanceof TelegramError) throw error;
        throw new TelegramError(0, `Could not download the file (${(error instanceof Error ? error.message : String(error)).split(this.options.token).join('<token>')}).`);
      }
      lifetime.throwIfAborted();
      if (bytes.length > maxBytes) throw tooLarge();
      return bytes;
    }
  }

  async send(to: Sender, message: Outbound): Promise<void> {
    const chat_id = to.chatId;
    switch (message.kind) {
      case 'voice': {
        const form = new FormData();
        form.append('chat_id', chat_id);
        form.append('voice', new Blob([new Uint8Array(message.bytes)], { type: 'audio/ogg' }), 'reply.ogg');
        await this.call('sendVoice', form);
        return;
      }
      case 'text': {
        if (message.format !== 'markdown') { await this.call('sendMessage', { chat_id, text: text(message.text) }); return; }
        for (const part of telegramHtml(message.text)) {
          try { await this.call('sendMessage', { chat_id, text: part.html, parse_mode: 'HTML' }); }
          catch (error) {
            if (!(error instanceof TelegramError && error.code === 400 && /parse entities|unsupported start tag/i.test(error.message))) throw error;
            await this.call('sendMessage', { chat_id, text: part.plain });
          }
        }
        return;
      }
      case 'ack': await this.call('answerCallbackQuery', { callback_query_id: message.id, ...(message.text ? { text: message.text } : {}) }); return;
      case 'file': {
        const form = new FormData();
        form.append('chat_id', chat_id);
        form.append('document', new Blob([new Uint8Array(message.bytes)]), message.name);
        if (message.caption) form.append('caption', message.caption.slice(0, 1024));
        await this.call('sendDocument', form);
        return;
      }
      case 'status': case 'ask': case 'resolve': {
        const markup = message.kind === 'ask' ? keyboard(message.choices) : message.kind === 'resolve' ? { inline_keyboard: [] } : undefined;
        const known = this.messages.get(message.key);
        if (known) {
          try { await this.call('editMessageText', { chat_id: known.chatId, message_id: known.messageId, text: text(message.text), ...(markup ? { reply_markup: markup } : {}) }); }
          catch (error) { if (!(error instanceof TelegramError && /not modified/i.test(error.message))) throw error; }
          return;
        }
        if (message.kind === 'resolve') { await this.call('sendMessage', { chat_id, text: text(message.text) }); return; }
        const sent = await this.call<{ message_id: number }>('sendMessage', { chat_id, text: text(message.text), ...(markup ? { reply_markup: markup } : {}) });
        this.messages.set(message.key, { chatId: chat_id, messageId: sent.message_id });
        // Keep the map small: only recent status lines and approvals are ever edited.
        if (this.messages.size > 500) this.messages.delete(this.messages.keys().next().value!);
        return;
      }
    }
  }
}
