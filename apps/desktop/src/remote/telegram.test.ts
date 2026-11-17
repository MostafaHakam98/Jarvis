import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DOWNLOAD_BYTES, normalize, TelegramAdapter, TelegramError, type Update } from './telegram.js';
import type { Inbound } from './types.js';

const person = { id: 42, first_name: 'Mostafa', username: 'me' };
const chat = { id: 42, type: 'private' };
const message = (fields: Record<string, unknown>): Update => ({ update_id: 1, message: { message_id: 5, chat, from: person, ...fields } });

test('updates become text, commands and button presses only from a person in a private chat', () => {
  const from = { channel: 'telegram', userId: '42', chatId: '42', name: '@me' };
  assert.deepEqual(normalize(message({ text: 'Run the tests' })), [{ kind: 'text', from, text: 'Run the tests' }]);
  assert.deepEqual(normalize(message({ text: '/start 123456' })), [{ kind: 'command', from, name: 'start', args: '123456' }]);
  assert.deepEqual(normalize(message({ text: '/Use@JarvisBot 2' })), [{ kind: 'command', from, name: 'use', args: '2' }]);
  assert.deepEqual(normalize({ update_id: 2, callback_query: { id: 'cb', from: person, data: 'tok', message: { message_id: 6, chat } } }), [{ kind: 'choice', from, token: 'tok', id: 'cb' }]);
  const reasons = (update: Update) => normalize(update).map(event => (event as Extract<Inbound, { kind: 'ignored' }>).reason);
  assert.deepEqual(reasons(message({ text: 'hi', chat: { id: -100, type: 'group' } })), ['group']);
  assert.deepEqual(reasons(message({ text: 'hi', forward_origin: { type: 'user' } })), ['forward']);
  assert.deepEqual(reasons(message({ text: 'hi', from: { ...person, is_bot: true } })), ['bot']);
  assert.deepEqual(reasons(message({ audio: { file_id: 'song' } })), ['unsupported'], 'music files are not voice notes');
  assert.deepEqual(reasons({ update_id: 3, edited_message: { message_id: 5, chat, from: person, text: 'edited' } }), ['edited']);
  assert.deepEqual(normalize({ update_id: 4 }), []);
});

/** A fake Bot API: answers each method from a script and records the calls. */
function api(script: (method: string, body: Record<string, unknown>) => unknown) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    const method = String(url).split('/').at(-1)!;
    const body = init?.body instanceof FormData ? Object.fromEntries([...init.body.entries()].map(([key, value]) => [key, typeof value === 'string' ? value : `<file ${(value as File).name}>`])) : JSON.parse(String(init?.body ?? '{}'));
    calls.push({ method, body });
    const reply = script(method, body);
    return new Response(JSON.stringify(reply), { status: 200 });
  }) as typeof fetch;
  return { calls, fetcher };
}

test('polling deletes the webhook, keeps the offset, waits out 409 and 429, and stops on abort', async () => {
  let offset: number | undefined = 10;
  let polls = 0;
  const abort = new AbortController();
  const waits: number[] = [];
  const { calls, fetcher } = api(method => {
    if (method === 'deleteWebhook') return { ok: true, result: true };
    polls++;
    if (polls === 1) return { ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' };
    if (polls === 2) return { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 3 } };
    if (polls === 3) return { ok: true, result: [{ update_id: 10, message: { message_id: 1, chat, from: person, text: 'hello' } }, { update_id: 11, edited_message: { message_id: 1, chat, from: person, text: 'x' } }] };
    abort.abort();
    return { ok: true, result: [] };
  });
  const seen: Inbound[] = [];
  const adapter = new TelegramAdapter({ token: '123:SECRET', offset: { get: () => offset, set: value => { offset = value; } }, fetch: fetcher, sleep: async ms => { waits.push(ms); } });
  await adapter.start(event => { seen.push(event); }, abort.signal);
  assert.equal(calls[0]!.method, 'deleteWebhook');
  assert.deepEqual(calls.filter(call => call.method === 'getUpdates').map(call => call.body.offset), [10, 10, 10, 12]);
  assert.deepEqual(waits, [1000, 3000], 'backoff after 409, retry_after for 429');
  assert.equal(offset, 12, 'old updates are never fetched again');
  assert.deepEqual(seen.map(event => event.kind), ['text', 'ignored']);
});

test('a rejected token stops polling with an error that does not contain the token', async () => {
  const { fetcher } = api(() => ({ ok: false, error_code: 401, description: 'Unauthorized' }));
  const adapter = new TelegramAdapter({ token: '123:SECRET', offset: { get: () => undefined, set() {} }, fetch: fetcher, sleep: async () => {} });
  await assert.rejects(adapter.start(() => {}, new AbortController().signal), (error: unknown) => error instanceof TelegramError && error.code === 401 && !error.message.includes('SECRET'));
  const offline = new TelegramAdapter({ token: '123:SECRET', offset: { get: () => undefined, set() {} }, fetch: (async () => { throw new Error('getaddrinfo failed for 123:SECRET'); }) as typeof fetch });
  await assert.rejects(offline.call('getMe', {}), (error: unknown) => error instanceof Error && !error.message.includes('SECRET'));
});

test('status lines and approvals are sent once and then edited; buttons, acks and files use the right methods', async () => {
  let id = 100;
  const { calls, fetcher } = api(method => method === 'editMessageText' && id === 103 ? { ok: false, error_code: 400, description: 'Bad Request: message is not modified' } : { ok: true, result: { message_id: ++id } });
  const adapter = new TelegramAdapter({ token: 't', offset: { get: () => undefined, set() {} }, fetch: fetcher });
  const to = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  await adapter.send(to, { kind: 'status', key: 's', text: 'Working…' });
  await adapter.send(to, { kind: 'status', key: 's', text: 'Done' });
  await adapter.send(to, { kind: 'ask', key: 'a', text: 'Approval needed', choices: [{ label: 'Allow', token: 't1' }, { label: 'Deny', token: 't2' }] });
  await adapter.send(to, { kind: 'resolve', key: 'a', text: 'Allowed' });
  await adapter.send(to, { kind: 'ack', id: 'cb', text: 'No longer waiting' });
  await adapter.send(to, { kind: 'file', name: 'answer.md', bytes: Buffer.from('# Answer'), caption: 'Summary' });
  assert.deepEqual(calls.map(call => call.method), ['sendMessage', 'editMessageText', 'sendMessage', 'editMessageText', 'answerCallbackQuery', 'sendDocument']);
  assert.deepEqual(calls[1]!.body, { chat_id: '42', message_id: 101, text: 'Done' });
  assert.deepEqual(calls[2]!.body.reply_markup, { inline_keyboard: [[{ text: 'Allow', callback_data: 't1' }, { text: 'Deny', callback_data: 't2' }]] });
  assert.deepEqual(calls[3]!.body.reply_markup, { inline_keyboard: [] }, 'resolving removes the buttons');
  assert.deepEqual(calls[5]!.body, { chat_id: '42', document: '<file answer.md>', caption: 'Summary' });
  await adapter.send(to, { kind: 'text', text: 'x'.repeat(5000) });
  assert.equal((calls.at(-1)!.body.text as string).length, 4096, 'never above Telegram\'s limit');
});

test('an offline startup retries webhook removal before polling, and respects long flood waits', async () => {
  const abort = new AbortController();
  let attempts = 0;
  const waits: number[] = [];
  const { calls, fetcher } = api(method => {
    if (method === 'deleteWebhook' && ++attempts === 1) return { ok: false, error_code: 500 };
    if (method === 'deleteWebhook' && attempts === 2) return { ok: false, error_code: 429, parameters: { retry_after: 45 } };
    if (method === 'getUpdates') abort.abort();
    return { ok: true, result: method === 'getUpdates' ? [] : true };
  });
  const adapter = new TelegramAdapter({ token: 't', offset: { get: () => undefined, set() {} }, fetch: fetcher, sleep: async ms => { waits.push(ms); } });
  await adapter.start(() => {}, abort.signal);
  assert.deepEqual(calls.map(call => call.method), ['deleteWebhook', 'deleteWebhook', 'deleteWebhook', 'getUpdates']);
  assert.deepEqual(waits, [1000, 45_000]);
});

test('voice replies use sendVoice with an OGG upload, preserve bytes and MIME type, and retry dropped sends', async () => {
  const bytes = Uint8Array.of(79, 103, 103, 83, 1, 2, 3);
  let attempts = 0;
  const waits: number[] = [];
  const adapter = new TelegramAdapter({ token: '123:test', offset: { get: () => undefined, set() {} }, sleep: async ms => { waits.push(ms); },
    fetch: (async (url: string | URL, init?: RequestInit) => {
      assert.ok(String(url).endsWith('/sendVoice'));
      const form = init!.body as FormData;
      assert.equal(form.get('chat_id'), '42');
      const voice = form.get('voice') as File;
      assert.equal(voice.name, 'reply.ogg');
      assert.equal(voice.type, 'audio/ogg');
      assert.deepEqual(new Uint8Array(await voice.arrayBuffer()), bytes);
      if (++attempts === 1) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    }) as typeof fetch });
  assert.equal(adapter.capabilities.voiceOut, true);
  await adapter.send({ channel: 'telegram', userId: '42', chatId: '42' }, { kind: 'voice', bytes });
  assert.deepEqual([attempts, waits], [2, [1000]]);
});

test('Remote off aborts both a pending send and polling, and discards an already fetched update batch', async () => {
  const abort = new AbortController();
  let sending: AbortSignal | undefined;
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith('/deleteWebhook')) return new Response(JSON.stringify({ ok: true, result: true }));
    if (String(url).endsWith('/getUpdates')) return new Response(JSON.stringify({ ok: true, result: [message({ text: 'First' }), { ...message({ text: 'Second' }), update_id: 2 }] }));
    sending = init!.signal!;
    return new Promise<Response>((_resolve, reject) => sending!.addEventListener('abort', () => reject(sending!.reason), { once: true }));
  }) as typeof fetch;
  const adapter = new TelegramAdapter({ token: 't', offset: { get: () => undefined, set() {} }, fetch: fetcher });
  const seen: Inbound[] = [];
  const polling = adapter.start(async event => {
    seen.push(event);
    const send = adapter.send({ channel: 'telegram', userId: '42', chatId: '42' }, { kind: 'text', text: 'Working' });
    abort.abort();
    await assert.rejects(send);
  }, abort.signal);
  await polling;
  assert.ok(sending?.aborted);
  assert.equal(seen.length, 1, 'the second command is not delivered after Remote off');
});

test('a reply that could not reach Telegram is sent again, twice at most; polling reports whether Telegram answers', async () => {
  const to = { channel: 'telegram', userId: '42', chatId: '42' } as const;
  let failures = 2;
  const waits: number[] = [];
  const methods: string[] = [];
  const flaky = (async (url: string | URL) => {
    const method = String(url).split('/').at(-1)!;
    methods.push(method);
    if (method === 'sendMessage' && failures-- > 0) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  }) as typeof fetch;
  const adapter = new TelegramAdapter({ token: '123:fixture', offset: { get: () => undefined, set() {} }, fetch: flaky, sleep: async ms => { waits.push(ms); } });
  await adapter.send(to, { kind: 'text', text: 'The answer' });
  assert.deepEqual([methods, waits], [['sendMessage', 'sendMessage', 'sendMessage'], [1000, 2000]], 'the answer is not lost to a dropped connection');
  failures = 3;
  await assert.rejects(adapter.send(to, { kind: 'text', text: 'Again' }), /Could not reach Telegram \(fetch failed\)/);

  const abort = new AbortController();
  const health: boolean[] = [];
  let polls = 0;
  const poller = new TelegramAdapter({ token: 't', offset: { get: () => undefined, set() {} }, sleep: async () => {}, health: online => health.push(online),
    fetch: (async (url: string | URL) => {
      const method = String(url).split('/').at(-1)!;
      if (method === 'getUpdates' && [2, 3].includes(++polls)) throw new TypeError('fetch failed');
      if (method === 'getUpdates' && polls === 5) abort.abort();
      return new Response(JSON.stringify({ ok: true, result: method === 'getUpdates' ? [] : true }));
    }) as typeof fetch });
  await poller.start(() => {}, abort.signal);
  assert.deepEqual(health, [true, false, true], 'repeated failures report offline, recovery reports online, and Remote off reports nothing');
  assert.equal(polls, 5, 'polling itself is not retried inside call: the loop backs off');
});

test('a voice note becomes a voice event whose audio is fetched only when asked, within the 20 MB limit', async () => {
  const asked: unknown[] = [];
  const [voice] = normalize(message({ voice: { file_id: 'v1', duration: 7, mime_type: 'audio/ogg', file_size: 9000 } }), async (id, size) => { asked.push([id, size]); return Uint8Array.of(1, 2); });
  assert.equal(voice!.kind, 'voice');
  const note = voice as Extract<Inbound, { kind: 'voice' }>;
  assert.deepEqual([note.from.userId, note.seconds, note.mimeType], ['42', 7, 'audio/ogg']);
  assert.deepEqual(asked, [], 'nothing is downloaded by reading the update');
  assert.deepEqual(await note.audio(new AbortController().signal), Uint8Array.of(1, 2));
  assert.deepEqual(asked, [['v1', 9000]]);
  const group = normalize({ update_id: 9, message: { message_id: 1, chat: { id: -5, type: 'group' }, from: person, voice: { file_id: 'v2', duration: 3 } } });
  assert.equal(group[0]!.kind, 'ignored', 'voice notes from groups are ignored like text');

  const token = '123:secret';
  const urls: string[] = [];
  let size = 9000; let body = Uint8Array.of(9, 9, 9);
  const fetcher = (async (url: string | URL) => {
    urls.push(String(url).split(token).join('<token>'));
    if (String(url).endsWith('/getFile')) return new Response(JSON.stringify({ ok: true, result: { file_id: 'v1', file_path: 'voice/file_3.oga', file_size: size } }));
    if (String(url).endsWith('/voice/file_3.oga')) return new Response(body);
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const adapter = new TelegramAdapter({ token, offset: { get: () => undefined, set() {} }, fetch: fetcher });
  const signal = new AbortController().signal;
  assert.deepEqual(await adapter.download('v1', 9000, signal), Uint8Array.of(9, 9, 9));
  assert.deepEqual(urls, ['https://api.telegram.org/bot<token>/getFile', 'https://api.telegram.org/file/bot<token>/voice/file_3.oga']);
  urls.length = 0;
  await assert.rejects(adapter.download('v1', MAX_DOWNLOAD_BYTES + 1, signal), /20 MB/);
  assert.deepEqual(urls, [], 'a note the message says is too large is never requested');
  size = MAX_DOWNLOAD_BYTES + 1;
  await assert.rejects(adapter.download('v1', undefined, signal), /20 MB/);
  assert.equal(urls.length, 1, 'nor downloaded when getFile reports it too large');
  size = 9000; body = new Uint8Array(MAX_DOWNLOAD_BYTES + 1);
  await assert.rejects(adapter.download('v1', undefined, signal), /20 MB/, 'nor kept when the bytes are larger than announced');
  const offline = new TelegramAdapter({ token, offset: { get: () => undefined, set() {} }, sleep: async () => {},
    fetch: (async (url: string | URL) => { if (String(url).endsWith('/getFile')) return new Response(JSON.stringify({ ok: true, result: { file_path: 'voice/x.oga' } })); throw new TypeError(`fetch failed for ${String(url)}`); }) as typeof fetch });
  await assert.rejects(offline.download('v1', undefined, signal), error => error instanceof Error && /Could not download/.test(error.message) && !error.message.includes('secret'), 'download errors never contain the token');
});

test('one dropped long poll recovers with an immediate catch-up poll without reporting offline', async () => {
  const abort = new AbortController();
  const health: boolean[] = [];
  const timeouts: number[] = [];
  let polls = 0;
  const { fetcher } = api((method, body) => {
    if (method === 'getUpdates') {
      timeouts.push(body.timeout as number);
      if (++polls === 2) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      if (polls === 4) abort.abort();
    }
    return { ok: true, result: method === 'getUpdates' ? [] : true };
  });
  const adapter = new TelegramAdapter({ token: 't', offset: { get: () => 12, set() {} }, fetch: fetcher, sleep: async () => {}, health: value => health.push(value) });
  await adapter.start(() => {}, abort.signal);
  assert.deepEqual(timeouts, [30, 30, 0, 30], 'check immediately for queued messages after a dropped connection');
  assert.ok(health.length > 0 && health.every(Boolean), 'an isolated socket reset never declares an established connection offline');
});

test('read-only bot requests retry transient transport failures without losing safe diagnostics', async () => {
  let calls = 0;
  const adapter = new TelegramAdapter({ token: '123:secret', offset: { get: () => undefined, set() {} }, sleep: async () => {},
    fetch: (async () => {
      if (++calls < 3) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      return new Response(JSON.stringify({ ok: true, result: { file_path: 'voice/note.oga' } }));
    }) as typeof fetch });
  assert.deepEqual(await adapter.call('getFile', {}), { file_path: 'voice/note.oga' });
  assert.equal(calls, 3);
});

test('a competing poller reports offline immediately instead of hiding the conflict', async () => {
  const abort = new AbortController();
  const health: boolean[] = [];
  let polls = 0;
  const { fetcher } = api(method => {
    if (method === 'getUpdates' && ++polls === 2) return { ok: false, error_code: 409, description: 'Conflict' };
    if (method === 'getUpdates' && polls === 3) abort.abort();
    return { ok: true, result: method === 'getUpdates' ? [] : true };
  });
  const adapter = new TelegramAdapter({ token: 't', offset: { get: () => undefined, set() {} }, fetch: fetcher, sleep: async () => {}, health: value => health.push(value) });
  await adapter.start(() => {}, abort.signal);
  assert.deepEqual(health, [true, false]);
});

test('voice downloads retry both broken response bodies and connection failures, and stop when disabled', async () => {
  let files = 0;
  const waits: number[] = [];
  const adapter = new TelegramAdapter({ token: '123:secret', offset: { get: () => undefined, set() {} }, sleep: async ms => { waits.push(ms); },
    fetch: (async (url: string | URL) => {
      if (String(url).endsWith('/getFile')) return new Response(JSON.stringify({ ok: true, result: { file_path: 'voice/note.oga' } }));
      if (++files === 1) return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('connection reset')); } }));
      if (files === 2) throw new TypeError('fetch failed');
      return new Response(Uint8Array.of(9, 8, 7));
    }) as typeof fetch });
  assert.deepEqual(await adapter.download('note', undefined, new AbortController().signal), Uint8Array.of(9, 8, 7));
  assert.deepEqual([files, waits], [3, [1000, 2000]]);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(adapter.download('note', undefined, aborted.signal));
  assert.equal(files, 3);
});

test('transport diagnostics retain socket error codes and redact tokens, including aggregate connection failures', async () => {
  const adapter = new TelegramAdapter({ token: '123:secret', offset: { get: () => undefined, set() {} }, sleep: async () => {},
    fetch: (async () => { throw new TypeError('fetch failed for 123:secret', { cause: { errors: [{ code: 'ETIMEDOUT' }, { code: 'ENETUNREACH' }, { code: '123:secret' }] } }); }) as typeof fetch });
  await assert.rejects(adapter.call('getMe', {}), error => error instanceof Error && error.message.includes('ETIMEDOUT, ENETUNREACH') && !error.message.includes('secret'));
});

test('read retries cover temporary server errors and JSON bodies cut off after headers', async () => {
  let calls = 0;
  const waits: number[] = [];
  const adapter = new TelegramAdapter({ token: '123:test', offset: { get: () => undefined, set() {} }, sleep: async ms => { waits.push(ms); },
    fetch: (async () => {
      if (++calls === 1) return new Response(JSON.stringify({ ok: false, error_code: 503 }), { status: 503 });
      if (calls === 2) return new Response(new ReadableStream({ start(controller) { controller.error(new Error('socket closed')); } }));
      return new Response(JSON.stringify({ ok: true, result: { username: 'bot' } }));
    }) as typeof fetch });
  assert.deepEqual(await adapter.call('getMe', {}), { username: 'bot' });
  assert.deepEqual([calls, waits], [3, [1000, 2000]]);
});

test('photos and documents normalize with captions and lazy, limited downloads', async () => {
  const calls: unknown[][] = [];
  const download = async (...args: unknown[]) => { calls.push(args); return Uint8Array.of(1); };
  const [photo] = normalize(message({ caption: 'Explain this', photo: [{ file_id: 'small', width: 10, height: 10 }, { file_id: 'large', width: 100, height: 100, file_size: 999 }] }), download);
  const [document] = normalize(message({ caption: '/do-not-run', document: { file_id: 'doc', file_name: 'notes.md', file_size: 25 } }), download);
  assert.equal(calls.length, 0);
  assert.ok(photo?.kind === 'attachment' && document?.kind === 'attachment');
  assert.equal(photo.name, 'photo-5.jpg'); assert.equal(photo.text, 'Explain this');
  assert.equal(document.name, 'notes.md'); assert.equal(document.text, '/do-not-run');
  const signal = new AbortController().signal;
  await photo.bytes(signal, 5000); await document.bytes(signal, 100);
  assert.deepEqual(calls, [['large', 999, signal, 5000], ['doc', 25, signal, 100]]);
  assert.equal(normalize(message({ photo: [{ file_id: 'x', width: 1, height: 1 }], chat: { id: -1, type: 'group' } }))[0]?.kind, 'ignored');
});

test('attachment limits stop chunked downloads early, even without declared sizes', async () => {
  let downloaded = false; let cancelled = false;
  const adapter = new TelegramAdapter({ token: 'secret', offset: { get: () => undefined, set() {} }, fetch: (async (url: string | URL) => {
    if (String(url).endsWith('/getFile')) return new Response(JSON.stringify({ ok: true, result: { file_path: 'documents/test' } }));
    downloaded = true;
    return new Response(new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(4)); }, cancel() { cancelled = true; } }));
  }) as typeof fetch });
  const signal = new AbortController().signal;
  await assert.rejects(adapter.download('doc', 9, signal, 8), /8-byte limit/);
  assert.equal(downloaded, false, 'declared oversized files are not downloaded');
  await assert.rejects(adapter.download('doc', undefined, signal, 8), /8-byte limit/);
  assert.equal(cancelled, true, 'an oversized streaming body is cancelled before buffering the whole file');
});

test('formatted replies use HTML, keep code intact across messages, and fall back on parse rejection', async () => {
  let reject = true;
  const { calls, fetcher } = api((_method, body) => {
    if (reject && body.parse_mode) { reject = false; return { ok: false, error_code: 400, description: "Bad Request: can't parse entities" }; }
    return { ok: true, result: { message_id: calls.length } };
  });
  const adapter = new TelegramAdapter({ token: 't', offset: { get: () => undefined, set() {} }, fetch: fetcher });
  const to = { channel: 'telegram' as const, userId: '42', chatId: '42' };
  await adapter.send(to, { kind: 'text', text: '**Hello** <b>raw</b>', format: 'markdown' });
  assert.equal(calls[0]?.body.parse_mode, 'HTML');
  assert.equal(calls[0]?.body.text, '<b>Hello</b> &lt;b&gt;raw&lt;/b&gt;');
  assert.equal(calls[1]?.body.parse_mode, undefined); assert.equal(calls[1]?.body.text, 'Hello <b>raw</b>');
  const before = calls.length;
  await adapter.send(to, { kind: 'text', text: '```js\n' + 'x < 2;\n'.repeat(900) + '```', format: 'markdown' });
  assert.equal(calls.length - before, 2);
  for (const call of calls.slice(before)) {
    assert.equal(call.body.parse_mode, 'HTML');
    assert.match(String(call.body.text), /^<pre><code class="language-js">.*<\/code><\/pre>$/s);
  }
});
