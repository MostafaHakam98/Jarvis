/*
 * What the Chrome extension, its service worker and the native host say to each other besides the view's own messages.
 * Browser-safe: the service worker and the host both use it.
 *
 * View messages (anything with a `type`) pass through unchanged. Control messages carry a `jarvisChrome` key instead.
 */

/** The native messaging host name; the install script writes the host manifest under this name. */
export const HOST_NAME = 'dev.saycraft.jarvis';

/** Host to service worker: open a web page, copy text (the page does it), or a fatal startup problem. */
export type HostControl =
  | { jarvisChrome: 'open'; url: string }
  | { jarvisChrome: 'copy'; text: string }
  | { jarvisChrome: 'reload' }
  | { jarvisChrome: 'fatal'; text: string };
/** Service worker to host: the view was closed or hidden, so voice and speech stop. */
export type WorkerControl = { jarvisChrome: 'hidden' };
/** Service worker to page: the host connection's state. "detached": another Jarvis page took over. */
export type PageStatus = { jarvisChrome: 'status'; state: 'connected' | 'disconnected' | 'detached'; detail?: string };

export function control(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = (raw as { jarvisChrome?: unknown }).jarvisChrome;
  return typeof value === 'string' ? value : undefined;
}

/**
 * Chrome refuses a message from a host larger than 1 MB, and a transcript with images can be larger. Such a message
 * is sent as numbered string pieces the service worker joins again. A piece holds at most CHUNK_CHARS characters of
 * JSON; JSON-encoded again inside the piece, that stays under 1 MB even when every character needs escaping.
 */
export const CHUNK_CHARS = 128 * 1024;
const MAX_CHUNKS = 2048;
export interface Chunk { jarvisChunk: { id: number; index: number; count: number }; data: string }

export function split(message: unknown, id: number, size = CHUNK_CHARS): unknown[] {
  const text = JSON.stringify(message);
  if (text.length <= size) return [message];
  const count = Math.ceil(text.length / size);
  if (count > MAX_CHUNKS) throw new Error('Message too large for Chrome.');
  return Array.from({ length: count }, (_, index): Chunk => ({ jarvisChunk: { id, index, count }, data: text.slice(index * size, (index + 1) * size) }));
}

/** Joins chunked messages. Pieces arrive in order over one port; a piece out of order drops that message. */
export class Joiner {
  private current: { id: number; count: number; parts: string[] } | undefined;
  /** Returns the message to deliver, or undefined while a chunked message is incomplete or was dropped. */
  accept(raw: unknown): unknown {
    const chunk = (raw as Partial<Chunk> | null)?.jarvisChunk;
    if (!chunk) return raw;
    const { id, index, count } = chunk;
    const data = (raw as Chunk).data;
    if (typeof data !== 'string' || !Number.isInteger(count) || count < 1 || count > MAX_CHUNKS) { this.current = undefined; return undefined; }
    if (index === 0) this.current = { id, count, parts: [] };
    const current = this.current;
    if (!current || current.id !== id || current.count !== count || current.parts.length !== index) { this.current = undefined; return undefined; }
    current.parts.push(data);
    if (current.parts.length < count) return undefined;
    this.current = undefined;
    try { return JSON.parse(current.parts.join('')); } catch { return undefined; }
  }
}
