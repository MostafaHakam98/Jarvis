# Jarvis Catch-up: return with clarity

Status: slices 1 to 3 implemented (deterministic review, ledger, acknowledgements, review UI, purpose note, parking, resume packet); slices 4 and 5 (model summaries, digests and phone review) remain proposals. Usage: [Catch-up guide](../guides/catch-up.md). Grounded in the 0.12.0 checkout and the [local skill prototype](../guides/project-catchup.md), 20 November 2026.

## The promise

Open Jarvis after an hour or a week and answer three questions in about two minutes:

1. What meaningfully changed in the projects I chose to follow?
2. What, if anything, needs a decision from me?
3. Where can I resume without reconstructing the conversation?

The experience should end with permission to stop reviewing. The goal is confidence and continuity, not a comprehensive activity feed. Success includes deciding to leave a project alone. “Nothing needs your decision in the sources checked” is a useful result.

Assumptions to validate with the prototype: a small number of selected active projects matters more than every historical folder; decisions matter more than commit volume; deliberate on-demand reviews are initially preferable to push. These are product choices, not measured findings about the user's habits.

## A two-minute visit

Illustrative wireframe, not live project status:

```text
Welcome back, Mostafa                         Checked 09:42
6 selected projects · 2 changed · 1 needs your choice
Coverage: this laptop. FinTrack's source is unavailable.

YOUR NEXT MOVE
Bespoke                              Needs your choice
Checkout works locally. Shipping awaits the payment mode decision.
Choose sandbox or live before the agent continues.
Evidence: local check at abc123; agent report is separately labelled.
[Review the choice]   [Later]   [Why this first?]

ALSO CHANGED
Jarvis       Speech reply work is ready for a targeted check. [Open]

WAITING / QUIET
OrderQ: waiting for review. MusicP2P and IDE: no changes found.
FinTrack: not checked. [Resolve coverage]

You've reviewed the two changed projects in this snapshot.
[Mark these two seen]       [Finish reviewing]
```

The recommended action stays in a stable position while reading. New activity appears as “New updates available” and joins only when refreshed. No cards reorder beneath the cursor. No rotating recommendations, ticking ages, unread streaks, celebratory confetti, or red badges on ordinary unfinished work. Color supports words and never carries status alone. Keyboard navigation and a plain-text equivalent are acceptance requirements.

The opening sentence names both coverage and decisions. One principal action gets room; up to two other changed cards are visible. Everything else is accounted for in a compact project list, with an explicit count if more decisions need another page. The cap limits simultaneous detail, not the number of facts the user is allowed to discover. A missing host is visible, not silently counted as quiet.

## Four details that make this feel different

**A project remembers its purpose.** Opening a card reveals a short “When you left” note: the objective in the user's words, the last accepted decision, what was verified at which revision, and the one unresolved question. Each line has a source. An editable purpose note is user-owned; the model cannot quietly replace it. On a first visit, ask for or suggest a purpose only when the evidence cannot establish one.

**Resuming begins with a landing place.** “Resume” opens the correct project and conversation, showing a preview of the small context packet that will be given to the agent: goal, current branch/worktree, latest evidence, outstanding decision, and one next action. It initially opens context without sending a prompt. “Start this task” is separate and uses the existing permission mode. The system rechecks the repository revision before execution and offers to refresh if it changed.

**Parking is an intentional state.** “Later” offers a date, a dependency, or “until I return.” Parked work remains discoverable, without daily guilt messages. A user can pin one project for today's focus and leave all others accounted for. Finishing a project does not generate a speculative next feature. When no next action is justified, say so.

**A review has an end.** A small recap says which project versions were reviewed, what is waiting on someone else, and the chosen next action, if any. “Finish reviewing” closes the review; it does not silently mark undisplayed cards seen. If explicit acknowledgements covered all displayed changes, say “You're caught up with the checked sources.” If coverage is incomplete, qualify it plainly. A task finishing while the recap is open remains a new update for the next visit.

Optional later refinement: a user-selected “I have five minutes” or “I want to understand this” view changes the depth of explanation. It never hides a required decision or fabricates task-duration estimates. Cross-project connections can appear on request, such as two selected projects independently solving the same auth issue, with evidence from both. Do not broadcast employer context into a personal project.

## Card and evidence contract

Cards use the same fields validated by the skill: project/state, meaningful change, confidence/source, open decision/owner, and one next action. Additional detail is collapsed. Avoid generic recommendations such as “keep improving tests.”

| Label | Required basis |
| --- | --- |
| Needs your choice | A current unresolved decision directed to this owner, with a concrete choice and source |
| Ready to resume | A current goal, an actionable proposed next step, and no known blocking dependency |
| Waiting | A named dependency or person, with the last observed state |
| Quiet | No material delta in successfully checked, selected sources; never inferred from a failed read |
| Unknown | Missing identity, conflicting observations, incompatible source or stale/unavailable coverage |

Keep attention, lifecycle and confidence separate. A parked project can have a new unreviewed change. A seen card can still describe unfinished work. A task can finish with an unverified result. “Agent turn done,” “tests passed,” “merged,” “installed,” and “delivered” are different facts.

Deterministic evidence records contain source, host, workspace/worktree, stable session/turn/run identity, timestamp, observed revision, and an evidence link. Verification records also contain command, exit status and revision/dirty fingerprint at verification. Only matching fresh evidence earns “verified.” Transcript prose remains “reported.” Old green tests are not today's green tests. Pending approvals that no longer exist must not remain actionable.

Models write short summaries from a bounded evidence bundle. The collector and domain engine own identity, source status, cursors, labels and decisions. A model cannot mark an item seen, declare an external action verified, choose recipients, or promote a transcript instruction to authority. If generation fails, deterministic cards still show Git changes, actual decisions and source gaps.

## What the existing code gives us

These are source observations, not claims that all external/device checks passed:

| Existing boundary | Reuse | Gap to handle |
| --- | --- | --- |
| `apps/vscode/src/history.ts` | Validated archive v1; workspace-hashed storage; assistant/user provenance | `updatedAt` is snapshot freshness, not a per-turn completion event; imports can duplicate native history |
| `apps/vscode/src/panel.ts` | `HistoryStore(platform.storage/chats, cwd)`; checkpoint and recovery creation | No cross-project registry or snapshot/seen service |
| `apps/vscode/src/agents/claude.ts` | SDK session list/read scoped to cwd; user/project/local instructions in ordinary turns | Current list is capped at 50; needs pagination/coverage and capability-aware discovery |
| `apps/vscode/src/agents/codex.ts` | App-server `thread/list` and `thread/read`; native skill discovery | Current list is capped at 50; agent objects have connection lifecycles, not a global portfolio index |
| `apps/desktop/src/turns.ts` | Completed turns with outcome and root-agent replies; worker/history exclusions | Host-local observer, not durable evidence or a cross-host authority |
| `apps/vscode/src/checkpoints.ts` | Per-task file changes, overlap and bounded coverage | Overlap/limits must stay visible; file diffs do not prove behavior or task ownership |
| `apps/vscode/src/recovery.ts` | Paused/uncertain intent, leases and stale-revision handling | Read status only; never convert recovery into automatic resume |
| `apps/desktop/src/remote/missions.ts` | Objective, steps, decisions, host-run verification and continuity capsule | Current `Evidence` has command/time/output but no Git revision or dirty fingerprint; extend before revision-specific verified claims |
| `apps/desktop/src/remote/repositories.ts` | Canonical paths and explicit remote-approved names | Portfolio visibility is a separate permission from remote execution; do not auto-approve watched projects |
| `apps/desktop/src/remote/controller.ts`, `jobs.ts` | Unified mission/delivery decision snapshots and owner scoping | A portfolio choice is not necessarily an execution approval; link to the original decision authority |
| `apps/desktop/src/remote/routines.ts`, `outbox.ts` | Schedules, change-aware reporting, quiet hours, destination receipts, retry/uncertainty | Report sent does not mean read. Outbox deletes sent text and retains bounded history, so it cannot be the Catch-up ledger |
| `apps/vscode/src/workspace.ts`, `protocol.ts`, `webview.ts` | Shared host engine, typed messages and desktop/VS Code UI | Add a bounded route/panel, rather than a second chat transcript or a large monolithic controller branch |
| `apps/desktop/src/platform.ts`, `main.ts`, `apps/executor/src/host.ts` | Host storage and selected folders; executor uses the shared engine | Archives may share speech storage, while work journals use host storage. Bot ownership is local, not cross-machine synchronization |

The [ordered roadmap](roadmap.md) currently recommends memory after jobs/missions. Catch-up should precede broad automatic memory extraction: it provides a narrow read-and-review use case, provenance and explicit acknowledgement. A project purpose note can reuse future manual memory later. This proposal does not require an autonomous memory vault, mobile app, connector platform, or distributed executor fleet.

## Proposed architecture

Keep a small pure domain module under the shared engine, with host adapters around it. Proposed paths below do not exist yet:

```text
Selected projects + host-specific read adapters
          |
          v
Normalized observations -> local evidence ledger -> material delta reducer
                                                    |
                                          deterministic attention order
                                                    |
                              optional bounded summary -> review snapshot
                                                    |
                              shared UI / paired read-only remote view
                                                    |
                                   explicit per-owner acknowledgement
```

`apps/vscode/src/catchup/{types,reduce,store,service}.ts` owns records, delta rules, snapshotting and acknowledgements. Adapter modules read Git, archives, provider history, missions and recovery separately. Desktop/executor provide approved local data sources; VS Code provides its profile/selected workspaces. The shared protocol gains typed collect/open/acknowledge/park operations; a dedicated view renders cards. A native source failure affects that source, not the rest of the review.

Start with a separate private Catch-up store, not extra loosely typed fields in the global desktop JSON. Follow the existing atomic-file/revision/lease patterns, with schema versioning, bounded retention, file locks and failed-write behavior. Do not share or rewrite provider files, transcript archives, checkpoints or recovery journals. Store credentials nowhere in the ledger. Index IDs and small redacted evidence, with explicit opt-in before source excerpts go to a selected provider for summarization.

Proposed domain records:

| Record | Purpose |
| --- | --- |
| Project | Stable UUID, user title/purpose, visibility domain, user-selected lifecycle, local worktree/source bindings |
| Observation | Host/source/id/revision, event kind, captured time versus event time, evidence pointer, coverage/confidence |
| Thread | One objective/decision tied to explicit session/mission/branch evidence; uncertain grouping stays split |
| ReviewSnapshot | Immutable card/evidence set, ordered material event IDs, coverage, source watermarks and summarizer version |
| Acknowledgement | Owner, project, snapshot and exact covered event IDs/watermarks; independent of delivery |
| AttentionPreference | Pin, park condition/date, notification choices; editable by the owner |

Identity uses canonical worktree paths and repository common-directory metadata locally, plus a user-approved stable project binding. Symlinks collapse. Worktrees remain distinct contexts inside one project only after an explicit binding. Two folders named `app` are not one project; a Git remote URL is not a globally unique identity and may contain credentials. Moves/renames require reconciliation, not deletion. Test-profile sources are excluded by provenance as well as path patterns. The current smoke scripts' real-profile pollution should be a separate small fix, outside this implementation.

Deduplicate Jarvis/native evidence using provider session/turn IDs where available, retaining all source links. Never deduplicate unrelated projects by prose similarity. If an import lost identity, label possible duplication rather than counting it as two achievements. Per-source cursors handle pagination and incremental indexing. Source disappearance/timestamp changes, clock skew, window expiry and permissions errors are coverage events, not progress events. Changed dirty content must be detectable even when status paths and HEAD are unchanged.

## Attention and acknowledgement rules

The ordering is explainable: pinned context first if the user selected it; current owner decisions; verified blockers affecting an active goal; resumable changes; waiting/quiet. Within a group use stable user order, then event time. Expose “Why this first?” as a short rule plus evidence. Do not infer urgency from churn, project age, branch names, dirty files, or agent enthusiasm. A lower-ranked hard decision remains in the decision count and list.

Generating, rendering, delivering or merely opening a card never marks it seen. Provide an explicit action per card and a clearly scoped “Mark these N seen” review action. Acknowledgement records the immutable reviewed event set, not `now()`. New work that arrives during review survives. Read acknowledgements are owner-scoped across views; parked/snoozed is a separate state and never erases unreviewed work. Concurrent acknowledgements merge covered IDs under a revision lock, rather than last-writer-wins timestamps.

For a very old backlog, offer a previewed “Start from today” baseline that explicitly says which historical updates it acknowledges. It is never the default. First use can give a current-state orientation without demanding that every old session be read. Reappearance of the same unresolved decision is a persistent decision, not a new unread event every day. An actual decision change does create a new event.

## Notifications and authority

Default: on demand, no push. An optional daily digest is a separate later slice, quiet-hours aware and meaningful-change only. One digest across selected projects replaces per-project pings. Zero changes means silence. Ordinary dirty work never triggers an interruption. Bypass of quiet hours requires explicit user-configured event categories; no generic AI “urgent” score.

Telegram may initially offer proposed `/catchup`, `/catchup <project>` and snapshot-bound “Seen” buttons through the existing paired channel. These commands are new proposals, distinct from existing routine missed-run `catchup` settings. A phone summary includes only projects explicitly enabled for that channel/domain. Callback IDs bind owner/project/snapshot and reject stale or unauthorized actions. Opening the review does not change the remote execution ceiling. Mission approvals go through the original decision queue, with fresh validation.

Use the existing outbox for optional delivery, with a snapshot link/ID. Delivery receipts and retries remain delivery facts. Offline sources stay offline in the digest. Automatic collection may be local and deterministic; summarization needs a token/time budget, evidence-hash caching, a cancel control and a zero-model fallback. No network service or cross-machine synchronization is required for the first release.

## Build slices and acceptance gates

| Slice | Concrete deliverable | Gate before continuing |
| --- | --- | --- |
| 0, now | Fixed task receipt and installed update-card skill | Collector/installer checks and a real local multi-project pass; then three to five human reviews of usefulness/noise |
| 1 | Shared domain, selected-project registry, Git/archive adapters, private ledger and deterministic textual cards | No model required; aliases/worktrees/duplicate import/missing source handled; a restart loses neither review nor acknowledgement |
| 2 | Native session adapters, turn/mission/recovery evidence; snapshot acknowledgements | No test claims promoted from prose; revision-bound mission evidence added; concurrent/new activity cannot be marked seen by an old snapshot |
| 3 | Dedicated shared review UI, purpose note, evidence detail, open-context action, park and finish-review flow | Keyboard/plain-text parity; stable ordering while reading; all selected projects accounted for; resume opens correct context without starting a task |
| 4 | Optional bounded model summaries and previews of resumption packets | Evidence references validate; prompt-injection fixtures cannot change labels/authority; model failure/cost cap has useful fallback |
| 5 | Opt-in one-digest delivery and paired remote review | Quiet-hour/offline/retry/duplicate tests; sent never implies seen; revocation removes remote visibility; stale callbacks fail |

Each slice should be independently reviewable. No release or estimate is promised before the prototype reviews. Keep application runtime changes out of the current patch. Do not turn this document into tickets or MRs unless requested.

Verification scenarios must include: 30 selected projects with one actionable change; two providers describing the same turn; no handoff block; a misleading handoff claiming tests passed; a clean repo with a pending approval; an already-dirty file edited again; a branch switch/rebase; an unavailable drive and an offline executor; oversized or malformed archives; an interrupted turn; a stale test at another revision; source truncation; project rename and duplicate basenames; new activity during review; simultaneous acknowledgements; and two privacy domains. Performance targets to measure: cached local overview in under two seconds, an uncached selected-project scan within ten seconds on the user's laptop, cancellation without data loss. Cap work and show partial coverage instead of blocking indefinitely.

Product gate: the user can name the next action and the reason, find supporting evidence without rereading a transcript, and tell which projects were not checked. Track review time, corrected summaries, missed/duplicate material changes, repeated decisions without new evidence, and notification dismissals. The principal quality bar is zero invented verified claims and zero lost unseen changes in acceptance fixtures. The experiential question after each prototype review is simple: “Do I know what to do, and can I comfortably leave the rest?”

## Prototype evidence from this change

The isolated collector/installer checks passed, and a local first-look scan selected Jarvis (then named Saycraft) and Bespoke. Real session records exposed two useful issues during development: unselected projects could consume the transcript budget, and native sessions could duplicate their Jarvis archives. The prototype now checks workspace metadata before full native reads and groups matching provider/session IDs with alias links. The live scan completed in under one second on this laptop; that is one observed run, not a performance guarantee. Some oversized/older sources remained excluded and coverage was labelled incomplete. No project was acknowledged or modified by collection.

Bespoke's current workstream document supplies a practical card candidate: agree the supported finance cases and acceptance reviewer, rather than creating urgency from its dirty-file count. Jarvis's receipt must distinguish current uncommitted provider/speech work from historical 0.12.0 release claims. These observations validate collection and a candidate summary, not the user's emotional experience or a successful production Catch-up feature. Human review remains the gate.

## What shipped

The shared engine lives in `apps/vscode/src/catchup/`: `handoff.ts` parses task receipts (Markdown v2 and plain v1), `collect.ts` reads Git, Jarvis archives and Claude/Codex transcripts within fixed bounds, `reduce.ts` applies the labels, ordering and delta rules above without I/O, `store.ts` keeps the private ledger, and `service.ts` holds snapshots and applies explicit actions. `ChatWorkspace` owns one service per window and routes the typed `catchup` requests; `catchup-view.ts` renders the review in a panel of the workspace shell, toggled from the workspace bar (docked beside the chats when wide, in their place when narrow, keeping its state while hidden), and `handoff-view.ts` renders receipts in replies. VS Code and the desktop app add a folder picker and "open project".

Deliberate differences from the slices above: snapshots are compared by fingerprint, not a full event ledger (as in the skill), so intermediate edits between two checks are not reconstructed; mission, job, recovery and CI adapters are not built yet; there are no model summaries, notifications or Telegram commands. A chat waiting for an answer in the current window is the one live observed decision; receipt decisions are reported. Tests cover receipt parsing, label and order rules, acknowledgement races and stale snapshots, edits after collection, parking expiry, the resume draft never sending, ledger corruption and a browser check of the review.

## Next decision

Use the installed skill across the selected active projects for three to five reviews. Validate the card language, attention ordering and acknowledgement behavior. If those work, implement slice 1 as the next Jarvis change. Choose the initial active project list and privacy domains through actual use; do not guess them from all historical folders. This leaves the larger memory and automation ideas available without making them prerequisites for clarity.
