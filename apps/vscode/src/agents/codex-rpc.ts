import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { ActionFailure } from '@jarvis/audio/errors';
type Json = Record<string, any>;
type Listener = (method: string, params: Json) => void;
export class RpcFailure extends ActionFailure {
  constructor(message: string, readonly code: number | undefined) { super(message); }
}
/** Bounded control RPCs. Turn streaming has its own lifetime and never uses a request deadline. */
export class CodexRpc {
  alive = true;
  private next = 0;
  private stderr = '';
  private readonly pending = new Map<number, { resolve(value: Json): void; reject(error: Error): void; cleanup(): void }>();
  private readonly listeners = new Set<Listener>();
  private readonly lines: Interface;
  handler: ((method: string, params: Json) => Promise<unknown>) | undefined;
  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly friendly: (message: string) => string,
    private readonly timeoutMs = 30_000) {
    this.lines = createInterface({ input: child.stdout });
    this.lines.on('line', line => this.receive(line));
    child.stderr.on('data', (chunk: Buffer) => { this.stderr = (this.stderr + chunk.toString()).slice(-4000); });
    child.on('exit', code => this.close(new ActionFailure(this.friendly(`Codex stopped unexpectedly (exit ${code ?? 'signal'}).\n${this.stderr}`))));
    child.on('error', error => this.close(new ActionFailure(this.friendly(error.message))));
    child.stdin.on('error', error => this.close(new ActionFailure(this.friendly(error.message))));
  }
  request<T = Json>(method: string, params: unknown, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    if (!this.alive) return Promise.reject(new ActionFailure('Codex is not running.'));
    if (options.signal?.aborted) return Promise.reject(options.signal.reason);
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      const abort = () => this.close(new ActionFailure(`Codex ${method} was cancelled.`));
      const timeout = options.timeoutMs ?? this.timeoutMs;
      const timer = setTimeout(() => this.close(new ActionFailure(`Codex did not answer ${method} within ${timeout / 1000}s. Try again to reconnect.`)), timeout);
      const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); };
      this.pending.set(id, { resolve: value => resolve(value as T), reject, cleanup });
      options.signal?.addEventListener('abort', abort, { once: true });
      this.write({ id, method, params });
    });
  }
  notify(method: string, params?: unknown) { this.write(params === undefined ? { method } : { method, params }); }
  on(listener: Listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private close(error: Error) {
    if (!this.alive) return;
    this.alive = false;
    for (const request of this.pending.values()) { request.cleanup(); request.reject(error); }
    this.pending.clear();
    for (const listener of this.listeners) listener('$exit', { message: error.message });
    this.listeners.clear(); this.handler = undefined; this.lines.close(); this.child.kill();
  }
  dispose() { this.close(new ActionFailure('This chat is closed.')); }
  private write(message: unknown) {
    if (!this.alive) return;
    try { this.child.stdin.write(`${JSON.stringify(message)}\n`); } catch (error) { this.close(error instanceof Error ? error : new Error(String(error))); }
  }
  private receive(line: string) {
    let message: Json;
    try { message = JSON.parse(line); } catch { return; }
    if (!this.alive || !message || typeof message !== 'object' || Array.isArray(message)) return;
    if (message.method && message.id !== undefined) {
      const handle = this.handler ?? (() => Promise.reject(new Error('No active turn')));
      void Promise.resolve().then(() => handle(message.method, message.params ?? {})).then(
        result => this.write({ id: message.id, result }),
        error => this.write({ id: message.id, error: { code: -32000, message: error instanceof Error ? error.message : 'Declined' } }));
    } else if (message.id !== undefined) {
      const request = this.pending.get(message.id); this.pending.delete(message.id); request?.cleanup();
      if (message.error) request?.reject(new RpcFailure(this.friendly(String(message.error.message ?? 'Codex request failed')), message.error.code));
      else request?.resolve(message.result ?? {});
    } else if (message.method) for (const listener of this.listeners) listener(message.method, message.params ?? {});
  }
}
