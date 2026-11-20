import type { Handoff } from './handoff.js';

/** Browser-safe types shared by the Catch-up engine, its ledger and the view. */
export type CardLabel = 'choice' | 'ready' | 'waiting' | 'quiet' | 'unknown';
export type Confidence = 'observed' | 'reported' | 'unknown';
export type SessionSource = 'jarvis' | 'claude' | 'codex';

export interface DirtyFile { path: string; status: string; content: string }
export interface Commit { hash: string; date: string; subject: string }
/** Read-only Git facts at collection time. */
export interface GitEvidence {
  branch: string; head?: string; dirty: DirtyFile[]; commits: Commit[];
  upstream?: { ahead: number; behind: number };
  /** Commits between the acknowledged HEAD and this HEAD, newest first, when the old HEAD is an ancestor. */
  since?: Commit[]; sinceTruncated?: boolean;
}
/** One conversation about a project. Text is a short, redacted excerpt; a handoff is an agent claim. */
export interface SessionEvidence {
  source: SessionSource; provider: string; id: string; title?: string; path: string; modifiedAt: number;
  ask?: string; reply?: string; handoff?: Handoff;
  /** Other copies of the same provider session (a Jarvis archive of a native session, or the reverse). */
  aliases: string[];
  /** The Jarvis chat archive id, when one exists, so Resume can reopen that chat. */
  archiveId?: string;
  fingerprint: string;
  /** Every receipt in this conversation's readable window, oldest first; handoff is the last one. */
  receipts: Receipt[];
  /** Your prompts after the last receipt: the receipt is older than the conversation, not wrong. */
  promptsAfter: number;
}
export interface Receipt { handoff: Handoff; at?: number; key: string }
/** One line of a project's handoff history, expandable to the full receipt. */
export interface TimelineItem {
  key: string; project: string; projectName: string; at?: number; source: string;
  outcome: Handoff['outcome']; line: string; handoff: Handoff;
  /** current: what the card is built from. superseded: a newer receipt replaced it. */
  status: 'current' | 'superseded';
  promptsAfter: number;
  actions: ActionItem[];
}
/** A Next step or Open item from a receipt that you can tick off. */
export interface ActionItem {
  key: string; project: string; projectName: string; kind: 'next' | 'decision' | 'open';
  text: string; source: string; at?: number; doneAt?: number;
}
/** Everything collected for one followed project. problems: sources that could not be read fully. */
export interface ProjectObservation {
  id: string; path: string; git?: GitEvidence; sessions: SessionEvidence[];
  /** Chats open in this Jarvis window for this folder. waiting: an approval, plan or question is pending. */
  live?: { waiting: number; busy: number };
  problems: string[];
}
export interface CoverageRow { source: string; status: 'ok' | 'partial' | 'unavailable'; detail: string }

/** A followed project, owned by the user. purpose is never written by a model. */
export interface FollowedProject { id: string; path: string; name: string; purpose?: string; addedAt: number }
export interface SeenRecord { capturedAt: number; fingerprint: string; head?: string; branch?: string; dirty: string[]; sessions: string[] }
export type ParkUntil = 'tomorrow' | 'week' | 'change' | 'manual';
export interface AttentionPreference {
  pinnedOn?: string;
  parked?: { until: ParkUntil; at: number; resumeAt?: number; fingerprint: string };
}
export interface ReviewRecord { at: number; snapshot: string; acknowledged: string[] }
/** You marked a receipt's action done. Keyed by receipt and field, so a new receipt brings new actions. */
export interface DoneRecord { at: number; project: string }
export interface Ledger {
  version: 1; revision: number;
  projects: FollowedProject[];
  seen: Record<string, SeenRecord>;
  attention: Record<string, AttentionPreference>;
  reviews: ReviewRecord[];
  done?: Record<string, DoneRecord>;
  /** Your priority for open actions across projects (dragged in the Handoffs view). */
  actionOrder?: string[];
  /** Set once the user has chosen projects, so an empty list afterwards is a choice, not a first run. */
  onboarded?: boolean;
}

/** One sourced line of the "When you left" note. */
export interface Recollection { label: 'Goal' | 'Last result' | 'Verified' | 'Open question'; text: string; confidence: Confidence; source: string; editable?: boolean }
export interface EvidenceItem { kind: 'git' | 'session' | 'live' | 'coverage'; text: string; confidence: Confidence; path?: string; at?: number }
export interface CatchupCard {
  id: string; name: string; path: string; label: CardLabel;
  /** Unacknowledged material change since the last "Mark seen", or a first look. */
  changed: boolean; baseline: 'first look' | 'acknowledged'; acknowledgedAt?: number;
  headline: string;
  /** What changed, one fact per line. */
  delta: string[];
  next?: { text: string; confidence: Confidence; source: string; key?: string; stale?: string };
  open?: { text: string; confidence: Confidence; source: string; key?: string; stale?: string };
  /** Handoff history, newest first, one line each. */
  timeline: TimelineItem[];
  /** Actions you ticked off from the current receipt. */
  doneCount: number;
  reason: string;
  recall: Recollection[];
  evidence: EvidenceItem[];
  where: string;
  pinned: boolean; parked?: { until: ParkUntil; resumeAt?: number };
  current: boolean; resumable: boolean; latestAt?: number;
  problems: string[];
}
export interface Suggestion { path: string; name: string; lastAt: number; source: SessionSource }
export interface CatchupSnapshot {
  id: string; capturedAt: number; host: string; days: number;
  /** Cards in attention order. primary/also are indexes into cards; everything else is accounted for compactly. */
  cards: CatchupCard[]; primary?: number; also: number[];
  /** Open actions across projects in your priority order, then done-today items for undo. */
  actions: ActionItem[];
  /** Project ids in the user's own order (the tie-breaker), for the Projects list. */
  order: string[];
  counts: { followed: number; changed: number; choices: number; parked: number; unknown: number };
  coverage: CoverageRow[];
  lastReviewAt?: number;
  onboarding?: { current?: { path: string; name: string }; suggestions: Suggestion[]; imported: { path: string; name: string }[] };
  folder?: string;
}
