import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { Ask } from '../../../vscode/src/agents/types.js';
import { pythonEnvironment } from '../../../vscode/src/python-env.js';
import type { Speaker } from '../../../vscode/src/speaker.js';
import { answerLanguage, spokenPart } from '../../../vscode/src/speech-text.js';

export type ReplyPolicy = 'voice' | 'always' | 'off';
type ReplySpeaker = Pick<Speaker, 'renderAll' | 'stop' | 'dispose'>;

/** Opening prose only. Code and tables stay in the written reply, with a strict speech budget. */
export function replySummary(markdown: string, max = 600): string {
  let fence: string | undefined;
  const lines: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined; continue; }
    if (mark) { fence = mark; continue; }
    if (/^(?: {4}|\t)|^\s*\|/.test(line)) continue;
    lines.push(line);
  }
  const text = spokenPart(lines.join('\n'), max).replace(/https?:\/\/\S+/g, 'a link').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('؟'));
  if (end > max / 2) return cut.slice(0, end + 1).trim();
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > max / 2 ? space : cut.length).trim()}…`;
}

/** Spoken prompts supplement the buttons; speech never grants permission. */
export function approvalPrompt(ask: Ask): string {
  const content = ask.kind === 'permission' ? ask.title : ask.kind === 'plan' ? ask.plan
    : ask.kind === 'questions' ? ask.questions.map(question => question.question).join(' ') : ask.original;
  const arabic = answerLanguage(content) === 'ar';
  switch (ask.kind) {
    case 'permission': return arabic ? `مطلوب موافقتك. ${replySummary(ask.title, 240)}. استخدم أزرار السماح أو الرفض في تيليجرام.`
      : `Approval needed. ${replySummary(ask.title, 240)}. Use the Allow or Deny buttons in Telegram.`;
    case 'plan': return arabic ? 'الخطة جاهزة للموافقة. اقرأها في تيليجرام واستخدم أزرار الخطة.'
      : 'A plan is ready for your approval. Read it in Telegram and use the plan buttons.';
    case 'questions': return arabic ? `جارفيز عنده سؤال. ${replySummary(content, 300)} استخدم الأزرار في تيليجرام للإجابة.`
      : `Jarvis has a question. ${replySummary(content, 300)} Use the buttons in Telegram to answer.`;
    case 'refine': return arabic ? 'الطلب المحسّن جاهز. اقرأه في تيليجرام واختار إذا كنت تريد إرساله.'
      : 'An enhanced request is ready. Read it in Telegram and choose whether to send it.';
  }
}

/** One bridge-owned renderer; synthesis never plays through the computer's speakers. */
export class RemoteReplies {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly lifetime = new AbortController();
  private speaker: ReplySpeaker | undefined;
  constructor(private readonly source: ReplySpeaker | (() => ReplySpeaker),
    private readonly encode: (wav: Uint8Array, signal: AbortSignal) => Promise<Uint8Array>, private readonly language: () => string) {}

  render(markdown: string, cancel: AbortSignal): Promise<Uint8Array> {
    const signal = AbortSignal.any([cancel, this.lifetime.signal]);
    const work = this.queue.then(async () => {
      signal.throwIfAborted();
      const speaker = this.speaker ??= typeof this.source === 'function' ? this.source() : this.source;
      const summary = replySummary(markdown) || (answerLanguage(markdown, this.language()) === 'ar' ? 'الرد مكتوب في المحادثة.' : 'The reply is available in the conversation.');
      let rejectAbort!: (reason: unknown) => void;
      const cancelled = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
      const stop = () => {
        speaker.stop();
        // The phone owns this worker, so a stuck synthesizer can be replaced without interrupting desktop speech.
        if (typeof this.source === 'function') { speaker.dispose(); if (this.speaker === speaker) this.speaker = undefined; }
        rejectAbort(signal.reason);
      };
      signal.addEventListener('abort', stop, { once: true });
      try {
        const wav = await Promise.race([speaker.renderAll(summary, answerLanguage(summary, this.language())), cancelled]);
        signal.throwIfAborted();
        return await Promise.race([this.encode(Buffer.from(wav, 'base64'), signal), cancelled]);
      } finally { signal.removeEventListener('abort', stop); }
    });
    this.queue = work.catch(() => {});
    return work;
  }

  dispose() { this.lifetime.abort(); this.speaker?.dispose(); this.speaker = undefined; }
}

/** Reuses the speech environment's pinned PyAV. Audio travels over stdin/stdout and is never saved. */
export async function encodeVoice(wav: Uint8Array, storage: string, worker: string, signal: AbortSignal): Promise<Uint8Array> {
  const python = await pythonEnvironment(join(storage, 'speech-env'), ['av==17.1.0'], 'import av; assert av.__version__ == "17.1.0"', signal);
  return new Promise((resolve, reject) => {
    const child = execFile(python, [worker], { signal, timeout: 60_000, maxBuffer: 2_000_000, encoding: 'buffer' }, (error, stdout) => {
      if (error) reject(new Error(signal.aborted ? 'Voice reply cancelled.' : 'Could not encode the voice reply. The written reply is still available.'));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(wav);
  });
}
