import type { Ask } from '../../vscode/src/agents/types.js';
import type { TurnEvent } from './turns.js';

/** A desktop notification: what it says, and which chat a click opens. */
export interface DesktopNote { title: string; body: string; paneId: string }

const line = (text: string, max = 160) => {
  const first = text.replace(/[`*_#>]/g, '').split('\n').map(part => part.trim()).find(Boolean) ?? '';
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
};
/** What an ask needs from the user, in a few words. */
export function askLine(ask: Ask): string {
  switch (ask.kind) {
    case 'permission': return ask.title;
    case 'plan': return 'A plan is ready for your approval';
    case 'questions': return ask.questions[0]?.question ?? 'A question';
    case 'refine': return 'Review the enhanced request';
  }
}

/**
 * When a chat finishes, fails or waits for an answer, a notification tells the user without watching the window.
 * Stopping is the user's own action, so it is not announced.
 */
export function noteFor(event: TurnEvent): DesktopNote | undefined {
  if (event.type === 'ask') return { title: 'Jarvis is waiting for you', body: `${event.turn.title}: ${line(askLine(event.ask))}`, paneId: event.turn.paneId };
  if (event.type !== 'finished') return undefined;
  const { turn } = event;
  if (event.outcome === 'stopped') return undefined;
  if (event.outcome === 'failed') return { title: 'Jarvis: the request failed', body: `${turn.title}: ${line(event.error ?? 'Something went wrong.')}`, paneId: turn.paneId };
  const reply = event.replies.at(-1);
  return { title: event.summary ? `Jarvis: ${event.summary.replace(/^Done/, 'done')}` : 'Jarvis: done', body: `${turn.title}: ${reply ? line(reply) : 'Finished.'}`, paneId: turn.paneId };
}
