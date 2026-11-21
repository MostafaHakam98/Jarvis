import type { Entry } from '../../vscode/src/chat.js';
import type { HostMessage } from '../../vscode/src/protocol.js';
import type { Answer, Ask } from '../../vscode/src/agents/types.js';

/**
 * Follows each chat's turns from the patches `ChatWorkspace.observe` reports, for desktop notifications and the phone
 * remote. A turn starts when a chat becomes busy (its request is the latest user message) and finishes when it is idle again.
 */
export type TurnOutcome = 'done' | 'failed' | 'stopped';
/** via: the channel the request came from ("telegram"), absent when typed or spoken at the desktop. */
export interface Turn { paneId: string; userId: string; text: string; via?: string; voice?: boolean; title: string; startedAt: number }
export type TurnEvent =
  | { type: 'started'; turn: Turn }
  | { type: 'status'; turn: Turn; text: string }
  | { type: 'notice'; turn: Turn; text: string; tone: 'info' | 'error' }
  | { type: 'ask'; turn: Turn; id: string; ask: Ask }
  | { type: 'askResolved'; turn: Turn; id: string; state: 'answered' | 'expired'; answer?: Answer }
  /** replies: the agent's written answers in this turn, in order. summary: "Done in 12s" when the agent reported it. */
  | { type: 'finished'; turn: Turn; outcome: TurnOutcome; replies: string[]; summary?: string; error?: string }
  | { type: 'toast'; paneId: string; text: string; turn?: Turn };

interface PaneTurns {
  busy: boolean; title: string; status?: string | undefined; lastUser?: Extract<Entry, { kind: 'user' }>;
  turn?: Turn | undefined; replies: Map<string, string>; summary?: string | undefined; error?: string | undefined; stopped: boolean;
  asks: Map<string, 'pending' | 'answered' | 'expired'>;
}
const STOPPED = /^Stopped\b/;

export class TurnWatcher {
  private readonly panes = new Map<string, PaneTurns>();
  constructor(private readonly emit: (event: TurnEvent) => void, private readonly now = () => Date.now()) {}

  observe(paneId: string, message: HostMessage) {
    if (!['entry', 'entries', 'append', 'state', 'toast'].includes(message.type)) return;
    const pane = this.pane(paneId);
    switch (message.type) {
      case 'entry': this.entry(pane, paneId, message.entry, true); return;
      // A full list (a new conversation or older messages folded away) can update asks and replies, but never starts a turn.
      case 'entries': for (const entry of message.entries) this.entry(pane, paneId, entry, false); return;
      case 'append': {
        const text = pane.turn ? pane.replies.get(message.id) : undefined;
        if (text !== undefined) pane.replies.set(message.id, text + message.delta);
        return;
      }
      case 'state': {
        const state = message.state;
        pane.title = state.conversation?.title || pane.title;
        if (pane.turn) pane.turn.title = pane.title;
        if (state.busy && !pane.busy) this.start(pane, paneId);
        pane.busy = state.busy;
        if (pane.turn && state.busy && state.status && state.status !== pane.status) this.emit({ type: 'status', turn: pane.turn, text: state.status });
        pane.status = state.status;
        if (!state.busy && pane.turn) this.finish(pane);
        // No observer state is needed between turns. Closed panes otherwise keep
        // their last reply and every resolved approval alive for the host's lifetime.
        if (!state.busy) this.panes.delete(paneId);
        return;
      }
      case 'toast': this.emit({ type: 'toast', paneId, text: message.text, ...(pane.turn ? { turn: pane.turn } : {}) }); return;
      default: return;
    }
  }

  private pane(paneId: string): PaneTurns {
    let pane = this.panes.get(paneId);
    if (!pane) { pane = { busy: false, title: 'Chat', replies: new Map(), stopped: false, asks: new Map() }; this.panes.set(paneId, pane); }
    return pane;
  }
  private start(pane: PaneTurns, paneId: string) {
    const user = pane.lastUser;
    pane.turn = { paneId, userId: user?.id ?? '', text: user?.text ?? '', title: pane.title, startedAt: this.now(), ...(user?.via ? { via: user.via } : {}), ...(user?.voice ? { voice: true } : {}) };
    pane.replies = new Map(); pane.summary = undefined; pane.error = undefined; pane.stopped = false;
    this.emit({ type: 'started', turn: pane.turn });
  }
  private finish(pane: PaneTurns) {
    const turn = pane.turn!;
    pane.turn = undefined;
    const outcome: TurnOutcome = pane.stopped ? 'stopped' : pane.error ? 'failed' : 'done';
    this.emit({ type: 'finished', turn, outcome, replies: [...pane.replies.values()].map(text => text.trim()).filter(Boolean),
      ...(pane.summary ? { summary: pane.summary } : {}), ...(pane.error ? { error: pane.error } : {}) });
  }
  private entry(pane: PaneTurns, paneId: string, entry: Entry, live: boolean) {
    if (entry.kind === 'ask') {
      const before = pane.asks.get(entry.id);
      if (entry.state === 'pending' && !before && pane.turn) { pane.asks.set(entry.id, 'pending'); this.emit({ type: 'ask', turn: pane.turn, id: entry.id, ask: entry.ask }); }
      else if (entry.state !== 'pending' && before === 'pending') {
        pane.asks.set(entry.id, entry.state);
        this.emit({ type: 'askResolved', turn: pane.turn ?? { paneId, userId: '', text: '', title: pane.title, startedAt: this.now() }, id: entry.id, state: entry.state, ...(entry.answer ? { answer: entry.answer } : {}) });
      }
      return;
    }
    if (entry.kind === 'assistant' && !entry.history && !entry.workerId) {
      if (pane.turn && (live || pane.replies.has(entry.id))) pane.replies.set(entry.id, entry.text);
      return;
    }
    if (!live) return;
    if (entry.kind === 'user' && !entry.history) { if (!pane.turn) pane.lastUser = entry; return; }
    if (!pane.turn) return;
    if (entry.kind === 'done') pane.summary = entry.text;
    else if (entry.kind === 'notice') {
      if (entry.tone === 'error') pane.error = entry.text;
      else if (STOPPED.test(entry.text)) pane.stopped = true;
      this.emit({ type: 'notice', turn: pane.turn, text: entry.text, tone: entry.tone });
    }
  }
}
