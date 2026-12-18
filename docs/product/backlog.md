# Backlog

Collected 15 December 2026 against `devel` at `e4af50e` (after `v1.0.0` and PR #16), the [ordered roadmap](roadmap.md), the [next-level Autopilot roadmap](autopilot-roadmap.md) and the [verification register](../verification/README.md). Updated 16 December 2026 for 1.1.0: every remaining item except the product ideas below now has a GitHub issue in an upcoming [milestone](https://github.com/MostafaHakam98/Jarvis/milestones), named in its Status. This is a pick list, not a plan of record. The roadmaps keep the product order; this file gathers the remaining work in one place so a task can be picked without rereading every document. When an item is picked, move its detail into the roadmap section or issue that owns it, and remove or tick it here.

## How to read this

- **Size:** S is up to about a day, M is two to four days, L is about a week or more.
- **Priority:** P1 do next, P2 soon, P3 later or when evidence asks for it.
- **Status:** `Not started`, `Partial` (some of it exists in source or docs, described in the item), `Bug` (current behavior is wrong), `Needs check` (seen once, not yet reproduced or confirmed in source).
- **Roadmap departures** are marked in the item. Everything else follows the roadmap order.

## Suggested first picks

1. H2 and H3 (#23): done 18 December 2026; the exception was rechecked and renewed to 5 March 2027, and the register now states the same date.
2. U1 (#24): detect Antigravity quota messages as usage limits.
3. U4 and U6 (#25): name Antigravity steps properly and stop tool rows from clipping.
4. A1 (#28): J3 outcome ledger, the next Autopilot milestone.

The default-model labels are delivered with PR #18: the model picker and composer show each CLI's reported default in VS Code and Desktop, retaining plain `CLI default` when unknown.

## Housekeeping and release closure

| ID | Title | Description | Area | Size | Priority | Status |
| --- | --- | --- | --- | --- | --- | --- |
| H2 | Fix the advisory exception date mismatch | The verification register says the build-tool `glob` exception expires 18 December 2026; `scripts/audit-dependencies.mjs` and `release-1.0.0.md` say 5 January 2027. Make the register match the script. | docs | S | P1 | Done 18 December 2026, #23 |
| H3 | Recheck GHSA-c6wh-w8c3-cv3g before 5 January 2027 | `scripts/audit-dependencies.mjs` throws from that date and CI fails; recheck `electron-builder` and `@electron/asar`, then upgrade or renew the reviewed exception. | scripts, CI | S | P1 | Done 18 December 2026: no stable electron-builder uses `@electron/asar` 4 yet; still unreachable; renewed to 5 March 2027, #23 |
| H4 | Sync the Autopilot roadmap checkboxes | J1 and J2 gates and acceptance boxes are unticked although both merged; the J7 merge gate (`5e88bb7` in `devel`) is already met; J4 still says "Gemini keeps the text path" (now Antigravity). | docs | S | P2 | Done 18 December 2026 (the J7 merge gate is ticked with the Yonder handoff work), #26 |
| H5 | Record what survived the folder move | The J2 gate asks the verification register to record what survived the move to `~/Desktop/Personal/Jarvis` (chats, Telegram connection, work records, checkpoints). | docs | S | P2 | Done 18 December 2026: the move did not copy chats or work records; they remain at the old path, #26 |
| H8 | Check store ownership at a reused folder path | A different repository at a folder path that held another repository may open that repository's path-keyed stores. A partial, unmerged fix is preserved in the issue. | apps/vscode | S | P2 | Needs check, #27 |

## Autopilot milestones (J3 to J8)

Order follows the [Autopilot roadmap](autopilot-roadmap.md) unless marked.

| ID | Title | Description | Area | Size | Priority | Status |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | J3: outcome ledger | Per-item tokens, turns, wall time, retries, provider and review verdict in the durable Autopilot record; totals on the card and in digests; `/autopilot report`; Markdown export. Unknown usage stays unknown, never zero. | apps/desktop, apps/vscode | M | P1 | Not started (usage already reported per turn for quota pacing), #28 |
| A2 | J4: structured step results | One versioned JSON schema for mission and Autopilot step results; schema-constrained output where the CLI supports it; text markers stay as fallback (Antigravity included); malformed results become owner decisions. | apps/desktop, apps/vscode/agents | M | P2 | Not started, #29 |
| A3 | J5: validation contract | Assertions drafted from a section's acceptance criteria before it runs, claimed per item, checked by a fresh read-only validator on another provider; gaps become fix items. | apps/desktop | M | P2 | Implemented with automated coverage; owner review and live acceptance pending, #30 |
| A4 | J7: answer Autopilot from the phone | Read-only Autopilot status in the Yonder ACP bridge, then answering gates and decisions from Dispatch with Telegram's staleness and ownership checks. Departure: suggested ahead of J6 because its merge gate is already met and it is lower risk. | apps/executor, apps/desktop | M | P2 | Not started (bridge and HTTPS Dispatch exist), #32 |
| A5 | J8: memory vault, first slice | Host-local approved memories with source, scope, confidence and expiry; manual save, search, edit, delete; `/memory`; budgeted injection that shows what was sent; capsule drafts for review only. | apps/vscode, apps/desktop | L | P2 | Not started, #33 |
| A6 | J6: parallel items in worktrees | Independent items in up to N worktrees under `.tmp/`, merged in roadmap order with the done-when check, serial fallback on conflict. Best after A1 to A3. | apps/desktop | L | P3 | Partial: J1 already creates a branch worktree for a dirty checkout, #31 |
| A7 | J2 follow-ups | Offer the folder move in the desktop app and executor; record a move in progress so an interrupted one can finish; cache identity lookups for Connections and allow a longer root-commit lookup on large repositories. | apps/desktop, apps/executor, apps/vscode | M | P3 | Partial: the move works in VS Code only, #43 |
| A8 | GitHub and GitLab review loops | Draft MR per milestone, review threads from people with write access become fix items, merge gates open from platform state. | apps/desktop | L | P3 | Not started |
| A9 | Best-of-N for risky items | Run several attempts and let the reviewer choose. | apps/desktop | M | P3 | Not started |

## Real-world acceptance

These close gates in the [verification register](../verification/README.md). Departure: the earlier review placed this pass before J7 and J8 so real use informs them.

| ID | Title | Description | Area | Size | Priority | Status |
| --- | --- | --- | --- | --- | --- | --- |
| V1 | Use Catch-up for real | Three to five real reviews to decide whether Catch-up slices 4 and 5 (model summaries, digests, phone review) are worth building. | manual | S | P2 | Not started, #34 |
| V2 | Phone acceptance | Telegram voice notes, voice replies, gates, timeouts and stop rules on a real phone; Yonder Dispatch pairing and voice over HTTPS. | manual | S | P2 | Not started, #35 |
| V3 | Executor hosting decision | Deploy `apps/executor` on an always-on Linux host, or record that Jarvis stays laptop-only for now. 0.13.1 is staged locally with its service disabled. | apps/executor, docs | M | P2 | Partial: packaged, not deployed, #36 |
| V4 | Release evidence for v1.1.0 | Installed payload verification against the published hashes, and hosted CI evidence in `release-1.1.0.md`. | docs | S | P2 | Partial, #37 |
| V5 | Accounts, mail and schedules on real services | Real SMTP on 465 and 587 STARTTLS, a timed job across a service restart, failover to a second Codex account, Antigravity sign-in and sign-out from Accounts. | manual | M | P3 | Not started, #38 |
| V6 | Windows and Wayland | Native Windows sign-in, microphone and playback, tray, login and sleep; Linux Wayland stability. | manual | M | P3 | Not started, #39 |

## VS Code panel UI

From a December 2026 screenshot of the Jarvis panel docked in the VS Code sidebar, an earlier UI inspection of it, and the source. The panel's HTML, styles and controller are shared with the desktop app, so most fixes land in both. `scripts/ui-test.ts` asserts sizes of the header and meta rows; layout items must update those assertions together with the CSS.

| ID | Issue | Suggested fix | Area | Size | Priority | Status |
| --- | --- | --- | --- | --- | --- | --- |
| U1 | The quota-reached message from Antigravity ("Individual quota reached ... Resets in 4h11m10s") arrives as a normal assistant reply, and the turn ends as done. `agents/antigravity.ts` detects usage limits in ACP errors but does not classify streamed assistant text, so text-only quota replies do not start failover, the quota banner or the switch offer. | Recognize the limit text in `antigravity.ts`, raise `UsageLimitReached` with the reset time parsed from the message, and add a fixture test beside `antigravity.test.ts`. | apps/vscode/agents | S | P1 | Bug, #24 |
| U2 | The provider tab rings and usage meters still show capacity while the message says the quota is reached, so the panel contradicts itself. Meters only reflect reported usage windows. | Once U1 raises the limit, mark that login out of quota until the reset in the tab ring, the meta row and the usage board, using the existing `outUntil` path. | apps/vscode | S | P1 | Bug (follows U1), #24 |
| U3 | A completed check mark and the "Review changes" prompt can appear next to a quota failure that changed nothing. | Show the failure state for a turn that ended on a limit, and offer Review changes only when the checkpoint has a diff. | apps/vscode | S | P2 | Needs check, #24 |
| U4 | Antigravity steps fold into "1 other step" or "10 other steps". `summarize()` in `activity.ts` matches only English verb prefixes (Read, Run, Edit, Search, Fetch), while Antigravity sends raw ACP titles such as `File Desktop/Personal/Jarvis/README.md`, a full shell command, or `"query" on Web`. The same gap gives every such step the generic icon. | Map the ACP tool-call `kind` (read, edit, execute, search, fetch, think) to Jarvis titles in `antigravity.ts` and keep the raw title as the detail; confirm the field against the installed `agy`. | apps/vscode/agents | S | P1 | Bug, #25 |
| U5 | The step-group head repeats its count: the summary ("1 other step") is followed by a second count ("1 step"), in `refreshGroup()` in `webview.ts`. | Drop `activityCount` when the summary already carries counts, or show it only when the group mixes several kinds. | apps/vscode | S | P2 | Bug, #25 |
| U6 | Long tool titles hard-clip and push the check mark off the row: `.toolTitle` is `flex: none` in `media/style.css`, so a raw command never shrinks. | `.toolTitle { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`, keeping `.toolState` pinned with `flex: none`. | apps/vscode/media | S | P1 | Bug, #25 |
| U7 | Paths in steps are home-relative and long (`Desktop/Personal/Jarvis/...`), wasting the narrow sidebar width. | Show paths relative to the workspace root in the tool detail, with the full path in the tooltip. | apps/vscode | S | P2 | Bug, #25 |
| U8 | "Thinking" rows sit between steps as separate headers, some with no visible text, adding height without information. | Merge consecutive thinking blocks into one collapsed row inside the activity group, with its duration; hide empty ones. | apps/vscode | M | P3 | Needs check, #41 |
| U9 | The header toolbar is crowded: Chats, Catch-up, Autopilot, Connections, Away and Routines share one wrapping bar (`.chatWorkspaceBar`), which squeezes the chat title into heavy truncation at sidebar widths. | Keep Chats, the title and the two modes (Catch-up, Autopilot) visible; move Away, Routines and Connections into an overflow menu or icon-only buttons below a container width, keeping the Connections status dot. | apps/vscode (`workspace-view.ts`, `style.css`) | M | P2 | Not started, #40 |
| U10 | Provider tabs, the account strip and the usage and quota badges stack into several rows and take close to a third of the panel before the conversation starts. The meta row forces usage onto its own full-width row (`.meta > #usage.usage { grid-column: 1 / -1 }`) and repeats window labels. | One compact row: provider tabs with a single ring each, and one pill for the tightest window; the full breakdown moves into the existing usage board popover. | apps/vscode | M | P2 | Not started, #40 |
| U11 | Each provider tab carries both a status dot and a quota ring, two indicators competing in a small space. | Keep the ring for quota and express readiness through the ring's colour or a muted tab, not a second dot. | apps/vscode | S | P3 | Not started, #40 |
| U12 | The composer row (Full access, Enhance, model selector, voice) is dense, and the model selector reads `CLI default` without naming the model. | After H1, label the model by name; group Enhance and the model into one options control; keep Full access visibly red but shorter. | apps/vscode | M | P3 | Partial: H1 names the model, #41 |
| U13 | The VS Code status bar item shows only the microphone and "Jarvis", with no sign of which agent runs, whether it is busy, or that quota is out. | Add the active agent and a busy or out-of-quota state to the item and the usage summary to its tooltip; the click still starts voice. | apps/vscode (`extension.ts`) | S | P3 | Not started, #41 |
| U14 | Provider reset times appear raw (`Resets in 4h11m10s`) next to formatted ones elsewhere, and label capitalization varies between sheets. | Format resets with the existing reset-time helper once U1 parses them; one pass over button and sheet labels. | apps/vscode | S | P3 | Needs check, #41 |
| U15 | `media/style.css` (about 2,300 lines) redefines the same selectors in several layers; `.meta` alone is set at three places, so layout fixes have to fight later overrides. | Consolidate the header, meta and usage rules into one block each before U9 and U10. | apps/vscode/media | M | P3 | Not started, #40 |
| U16 | Claude's limit appears twice: the CLI's "You've hit your 5-hour limit" as assistant text, then the "Claude usage limit reached" notice. | When a turn ends on `UsageLimitReached`, drop the duplicate assistant text and keep the notice. | apps/vscode | S | P3 | Bug, #24 |

## Ideas from cloudflare/computer

[cloudflare/computer](https://github.com/cloudflare/computer) (MIT) is not a screen-control agent. It gives an agent a durable workspace: a SQLite-backed filesystem in a Durable Object, pluggable execution backends (a container, a shell in a Worker, and a JavaScript "Code Mode" runner), git, and tool adapters for agent loops. Read on 15 December 2026 from its README, `packages/computer/README.md` and `docs/README.md`. The parts worth adopting map onto the executor and Autopilot, not the chat UI. All are departures from the current roadmap unless tied to a milestone.

| ID | Title | Description | Area | Size | Priority | Status |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | Stream verification output live | Their exec handle is a stream of stdout, stderr and exit events. Stream done-when, gate and mission check output to the pane and a tail to Telegram instead of reporting only the result. | apps/desktop, apps/vscode | M | P3 | Needs check: current streaming of check output not verified |
| C2 | Container execution lanes | Their execution backends are swappable. An optional container backend for the executor would let J6 lanes and risky items run in a disposable sandbox instead of a worktree on the host. Ties to A6. | apps/executor | L | P3 | Not started |
| C3 | Network egress policy per run | They set egress to none, all or a custom list. An egress setting for unattended Autopilot and job runs would limit what a run can reach. | apps/executor, apps/desktop | L | P3 | Not started |
| C4 | Detached commands that survive restart | Their detached execs and resumable pulls outlast a restart. Long verification commands could do the same instead of the current pause-and-ask recovery. Keep the "nothing runs on startup without approval" rule. | apps/desktop, apps/executor | M | P3 | Not started |
| C5 | One code tool instead of many MCP tools | Their Code Mode MCP example exposes one `code` tool over the workspace. Measure whether it cuts tokens for MCP-heavy sessions before adopting. | apps/vscode (MCP) | S | P3 | Not started (research) |
| C6 | Share run artifacts by link | They publish assets through presigned URLs. Autopilot reports and screenshots could be shared to the phone through a private executor link. Ties to roadmap item 5. | apps/executor | M | P3 | Not started |

Already covered in Jarvis, so no item: approval before file changes (their `approve: "mutating"` matches Ask first and Auto-edit), git access, and durable state across restarts for queues, jobs and missions.

Screen-control agents (screenshot, mouse and keyboard, live view, human takeover) are a different category. Projects such as [trycua/cua](https://github.com/trycua/cua) and [e2b-dev/surf](https://github.com/e2b-dev/surf) were not reviewed for this backlog; reviewing them is item P7.

## Product beyond the milestones

| ID | Title | Description | Area | Size | Priority | Status |
| --- | --- | --- | --- | --- | --- | --- |
| P1 | Catch-up slices 4 and 5 | Model summaries, digests and phone review from the [Catch-up plan](catch-up.md). Decide after V1. | apps/vscode | M | P3 | Not started (slices 1 to 3 shipped), #34 |
| P2 | Event-driven job triggers | Run jobs from webhooks or CI status as well as schedules (noted as missing in roadmap item 1). | apps/desktop, apps/executor | M | P3 | Not started |
| P3 | More notification channels | Discord and push with acknowledgement; a phone call only for stop rules. | apps/desktop | M | P3 | Not started |
| P4 | Life inbox | Roadmap item 4: voice notes, screenshots, files and URLs become reviewable actions; start with Telegram capture and one read-only connector. | apps/desktop | L | P3 | Not started |
| P5 | Companion web app | Roadmap item 5: an authenticated PWA for missions, approvals and evidence over a private network. | apps/executor | L | P3 | Not started |
| P6 | Retire Saycraft compatibility identifiers | Owner decision on the costed plan in [identifiers](../development/identifiers.md); nothing changes until then. | apps/vscode, apps/desktop | M | P3 | Not started |
| P7 | Review screen-control agents | Look at cua, surf and similar projects for browser or desktop control Jarvis could offer as a tool, and note how they handle takeover and permissions. | research | S | P3 | Not started |
| P8 | Chrome side panel gaps | Keys, local file links, chat imports, notifications, Windows and macOS host install, voice, several profiles; see [Not in Chrome yet](../../apps/chrome/README.md#not-in-chrome-yet). | apps/chrome | M | P3 | Not started, #42 |

## Not verified

- The screenshot was not available as a file during this pass. The visual issues in U3, U8, U12 and U14 come from the earlier inspection of it and are marked `Needs check`; the others are confirmed in source.
- U4 assumes the installed `agy` sends the ACP tool-call `kind` field; the adapter does not read it today.
- Item sizes are estimates. No tests or builds were run for this backlog.
