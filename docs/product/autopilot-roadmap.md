# Jarvis next level: the Autopilot roadmap

Written 6 December 2026 against Jarvis 0.14.0, the Autopilot fixes in PR #4, the [ordered roadmap](roadmap.md), the [vision](vision.md) and the [verification register](../verification/README.md). The ordered roadmap stays the product sequence. This file turns its next increments into work that [Autopilot](../guides/autopilot.md) can carry out on Jarvis itself, one milestone per run. Each milestone ends with a gate where you review the commits before anything is published.

The order is deliberate. J1 fixes what preparing this file revealed about running Autopilot on Jarvis. J2 makes the folder rename to `Jarvis` safe. J3 measures every later run. J4 and J5 make results checkable rather than claimed. J6 makes runs faster only after they are measurable and checkable. J7 and J8 move Jarvis beyond coding: answering from the phone, and a memory that carries context between providers and days.

## How to run a milestone

Nothing in this section is work: Autopilot reads only the milestone section you name.

1. Install a build that contains PR #4 (it fixes running roadmaps in order and committing where the work is). The installed 0.14.0 extension does not contain it. Reload VS Code when idle.
2. Start in the main checkout itself, clean and on a branch made from `FT-jarvis-next-level-roadmap-HA`. Once the first J1 item is in the installed build, the branch may instead live in another worktree: missions, the roadmap and commits then all use that worktree and the main checkout is left alone. Autopilot runs only in the VS Code window that holds the Telegram connection; move it there (Connections, then "Connect this chat") only while the other window's Autopilots are paused.
3. In the Autopilot pane choose **Work through a roadmap**. Roadmap file `docs/product/autopilot-roadmap.md`, section `J1` (then `J2`, and so on). Section names are unique tokens; do not use a longer phrase.
4. Done-when command: `npm run check && npm run test:ui` (typecheck, unit tests, build and the browser view tests; the browser tests need Chrome or `JARVIS_CHROME_PATH`).
5. Suggested settings: Balanced rules; Claude works and Codex reviews (or the reverse); commit each finished item on a feature branch ending in `-HA`, for example `FT-autopilot-j1-HA`; no after-item command, so nothing is pushed.
6. Standing instructions to paste:
   - Read `docs/development/README.md` and `docs/development/architecture.md` before the first step.
   - Tests use `node:test` beside the source (`*.test.ts`). Every behavior change gets a test that fails without it.
   - Keep the compatibility identifiers listed in `apps/vscode/README.md` (Compatibility identifiers) unchanged.
   - Update the relevant guide in `docs/guides/` and the verification register when behavior changes. Separate automated evidence from manual acceptance.
   - Docs and comments never use the section sign or em dashes.
   - Add no dependency without proposing it as a `ROADMAP+` item first.
   - Never push, merge, publish, or touch files outside the repository.

## J0: Groundwork already done

- [x] Finish the Saycraft to Jarvis rename in docs, examples and fixtures, keeping the documented compatibility identifiers
- [x] Rename the GitHub repository to MostafaHakam98/Jarvis and repoint the local remote
- [x] Repair hosted CI so the Linux and Windows workflows pass (PR #4)

## J1: Autopilot runs Jarvis itself

- [x] Run missions and read and tick the roadmap in the worktree where the Autopilot's branch is checked out
  In `apps/desktop/src/remote/autopilot.ts`, `branchWorktree()` and `commitItem()` send commits to another worktree when the branch lives there, but `missions.create()` still receives `repositoryPath` and `roadmapPath()` resolves against it. So the agent edits the main checkout, the branch worktree has no changes to commit, and ticks land in the main checkout. Give missions and the roadmap the same workdir that commits use, keep the inside-the-repository check, and cover the branch-worktree case in `autopilot.test.ts`.
- [x] Run the after-item command, gate checks, the endpoint (`doneWhen`) check and the review…
- [x] Add a test that a roadmap tick made outside an item is not committed when the working folder is on a detached HEAD, a protected branch or another branch, stays pending, and logs "Roadmap tick not committed
- [x] When commits are on and the main checkout is dirty, offer to start in a new branch worktree instead of only refusing
  Readiness currently blocks on a dirty tree. Offer a one-click action that runs `git worktree add` under the repository's ignored `.tmp/` with the Autopilot's branch, then starts there. Never stash, reset or commit the user's changes. Show the worktree path on the card.
- [x] Warn when a roadmap section name matches more than one heading, and prefer an exact heading match
  `hasSection()` and `parseRoadmap()` in `apps/desktop/src/remote/roadmap.ts` take the first heading whose text contains the section, so `M1` also matches `M10`. Prefer a heading whose first word or whole text equals the section; keep the current substring match as the fallback; show the warning in the pane preview and in readiness. Tests in `roadmap.test.ts`.
- [x] Gate: Review the J1 commits on the branch and publish them as a draft PR yourself
  Met: PR #10, merged 11 December 2026.

**Acceptance criteria**

- [x] A run whose branch is checked out in another worktree commits its roadmap ticks together with each item.
  Covered by "branch worktree: missions run there and roadmap ticks are read, written and committed there" in `apps/desktop/src/remote/autopilot.test.ts`.
- [x] A dirty main checkout is never modified by Autopilot.
  Covered by the worktree tests in `apps/desktop/src/remote/autopilot.test.ts` and `controller.test.ts` (start in a new worktree, the main checkout and its earlier change are left alone).
- [x] `npm run check` passes and the guide describes the new behavior.

## J2: Repository identity that survives moves and renames

- [x] Derive a stable repository identity from the Git root commit and the normalized remote URL, alongside the path
  Put it in one module shared by the VS Code and desktop hosts. A repository without commits or remotes falls back to its path. Two repositories with the same remote but different root commits are different repositories.
- [x] Let per-workspace stores keyed by a hash of the folder path find their data after the folder moves
  Found on 6 December 2026: the Telegram connection (`apps/vscode/src/connections/vscode.ts`, `telegram-<sha256(path)>.json`), chat archives (`chats/<hash>`) and work records (`work/<hash>`) are keyed by `sha256` of the absolute folder path, so moving the folder orphans them. On first open at a new path, find stores whose recorded identity matches and offer a one-time move with confirmation. Never merge stores of two different identities, and never delete the old store automatically.
- [x] Offer re-approval when an approved repository moved and its identity still matches
  `apps/desktop/src/remote/repositories.ts` refuses a repository whose real path changed. Keep that refusal as the safe default. Add a desktop-only offer to re-approve the moved path when the identity matches; Telegram and the phone can never re-approve.
- [x] Document the remaining Saycraft compatibility identifiers with a costed migration plan, without changing any
  Write `docs/development/identifiers.md`: for the VS Code package ID, view IDs, state keys and the desktop application ID, list what each would detach (secret storage, archives, speech models, layout, autostart) and what an export and import path would need. The decision stays with the owner.
- [x] Decide whether the J2 folder move should also copy the per-path Code checkpoints (`checkpoints/<hash(real path)>/` in VS Code global storage, `Checkpoints.init()` in `apps/vscode/src/checkpoints.ts`), or document that they stay at the old path.
- [x] Gate: Review the J2 commits, install the build, then move ~/Desktop/Personal/Saycraft to ~/Desktop/Personal/Jarvis yourself while no Autopilot runs
  Met: PR #12, merged 12 December 2026; the folder now lives at `~/Desktop/Personal/Jarvis`.

**Acceptance criteria**

- [x] Tests prove that a moved folder finds its chats, Telegram connection and work records, and that a different repository with the same remote does not.
  Covered by `apps/vscode/src/workspace-stores.test.ts`.
- [x] A moved approved repository still needs a desktop confirmation before any work runs in it.
  Covered by "a moved approved repository: the phone stays refused and cannot re-approve; ..." in `apps/desktop/src/remote/controller.test.ts`.
- [x] After the manual folder move, the verification register records what survived.
  Recorded 18 December 2026: the move did not copy chats or work records; they remain in the old path's stores (see the J2 row of the [verification register](../verification/README.md)).

## J3: Outcome ledger for every accepted item

- [x] Record tokens, turns, wall time, retries, provider and review verdict for each roadmap item in the durable Autopilot record
  Background turns already report provider usage for quota pacing. Aggregate it per item and per mission step. Usage a provider does not report is stored as unknown, never as zero. Older records without these fields must still load.
- [x] Show per-item cost and the Autopilot total on the pane card and in digests
- [x] Add `/autopilot report <name>` with accepted, set-aside and dropped items, cost per accepted item and time spent waiting for you
- [x] Offer the finished run's outcome report as Markdown from the pane (copy or save), without writing it into the repository
- [ ] Gate: Review the J3 commits on the branch and publish them as a draft PR yourself
  Open: this is the owner's review; nothing is published by the work itself.

**Acceptance criteria**

- [x] Totals in tests equal the sum of the recorded turns, and unknown usage is shown as unknown.
- [ ] The register's open item "token cost per accepted item" can be answered from a real run's report.
  Open: needs a real Autopilot run with a build that contains J3; the tests prove the ledger and the report, not a real run's numbers.

## J4: Structured step results instead of text markers

- [x] Define one versioned JSON schema for step results shared by missions and Autopilot
  Fields: status, summary, checks claimed, roadmap additions and removals, questions for the owner. Validate with a small hand-written validator rather than a new dependency unless one is proposed first.
  Done in `apps/desktop/src/remote/step-result.ts` (version 1, plus `notes` so `NOTE+` facts survive the JSON path). The validator uses zod, which the VS Code app already depends on and bundles into the desktop app, so no dependency was added.
- [x] Request schema-constrained output from Codex and Claude where the installed CLI supports it, detected at run time
  Confirm the current flags from the installed CLIs and their official documentation during planning, and record the versions checked. Antigravity keeps the text path.
  Checked read-only on 18 December 2026, without a paid turn, against the installed CLIs and the SDK typings (not the online documentation): Claude Code 2.1.332 (`claude --help` lists `--json-schema <schema>`), Claude Agent SDK 0.3.308 (`outputFormat: { type: 'json_schema', schema }` becomes `--json-schema`; the success result carries `structured_output`; the CLI adds a `StructuredOutput` tool that only returns the result), Codex CLI 0.165.0 (`codex exec --output-schema <FILE>`; `codex app-server generate-ts` lists `outputSchema` on `turn/start`; the initialize reply's `userAgent` carries the version). Detection: Claude tries the option and, when the CLI refuses it as unknown before a session starts, runs the step without it on the text path; Codex sends it from version 0.165.0 as read from the app-server, since an older server would ignore the field silently. Antigravity, which replaced Gemini, keeps the text path.
- [x] Keep the text-marker parser as the fallback and record which path each step used
  `ROADMAP+` and `ROADMAP-` lines must keep working through the fallback.
  Each mission step records its path (structured, text or malformed); Autopilot adds each run's path to the step's entry in the outcome ledger and the outcome report.
- [x] Turn a malformed result into a decision for the owner instead of guessing its meaning
  An unreadable result, a text reply without a `STEP RESULT` line included, becomes the step-failed decision (Retry, Skip, Abort) with the reason; Autopilot answers it by the failure rule.
- [ ] Gate: Review the J4 commits on the branch and publish them as a draft PR yourself
  Open: this is the owner's review; nothing is published by the work itself.

**Acceptance criteria**

- [x] Fixture tests cover valid, partial and malformed results from each provider.
- [x] No provider gains permissions it did not have before.
  Tests compare each adapter's permission mode, sandbox and approval policy with and without the schema in every mode. A real step per provider confirming the JSON result is still to be run (see the verification register).

## J5: Validation contract and milestone validators

- [x] Draft testable assertions for a section before its first item runs, approved under the separate contract rule
  The assertions come from the section's acceptance criteria and the endpoint. Store them with the Autopilot so they survive restarts. Text from the repository or an agent cannot add assertions without the owner's rule.
- [x] Let each item claim the assertions it satisfies, recorded with the item
- [x] Run a fresh read-only validator at the end of each section, using a provider other than the worker when one is available
  The validator reports gaps and never edits. Reuse the reviewer's read-only mode and prove it with a permission test.
- [x] Turn validator gaps into fix items under their own validation fix-round limit
- [ ] Gate: Review the J5 commits on the branch and publish them as a draft PR yourself

Implemented in `validation-contract.ts`, `autopilot.ts` and the step-result, mission and pane paths. Contract approval defaults to Ask in Balanced and Close watch; the item-plan rule is unchanged. `limits.validationRounds` defaults to 2, separately from `endpointRounds`. Scripted engine and parser tests cover durable approvals, claims, permission mode, full assertion coverage, malformed replies, repairs, and the owner-only skip. The browser suite covers visible gaps and claims. A real-provider run and phone delivery remain manual acceptance in the [verification register](../verification/README.md).

**Acceptance criteria**

- [x] A section cannot finish while an approved assertion is unmet, except through the owner's skip.
- [x] Gaps appear in the pane, in digests and in Telegram.

## J6: Parallel items in isolated worktrees

- [ ] Mark items as independent, by an explicit `(parallel)` hint or a planner proposal accepted by rule, and build a dependency order
- [ ] Run up to N independent items at once, each on its own branch and worktree under the repository's ignored `.tmp/`
  N defaults to 1, which keeps today's behavior. Each lane is paced against plan quota and the reserve.
- [ ] Merge finished item branches into the Autopilot branch in roadmap order, running the done-when command after each merge
  On a merge conflict or a failed check, fall back to running that item again serially on the merged branch. Never force or rewrite history.
- [ ] Show each lane on the pane card and clean up item worktrees on finish or stop without deleting unmerged work
- [ ] Gate: Review the J6 commits on the branch and publish them as a draft PR yourself

**Acceptance criteria**

- [ ] Scripted-provider tests cover two independent items in parallel, a conflict that falls back to serial, and a stop that leaves no running process.
- [ ] Stopping a run never removes a worktree that has unmerged commits.

## J7: Answer Autopilot from the phone through Yonder Dispatch

- [x] Gate: Publish and merge the Yonder ACP bridge branch FT-jarvis-yonder-acp-HA into devel (until `git fetch -q github devel && git merge-base --is-ancestor 5e88bb7 FETCH_HEAD`)
  Met: `5e88bb7` is an ancestor of `devel` and `github/devel` (checked 17 December 2026). Integration decision: Jarvis and Yonder stay separate codebases and processes connected over ACP (plus a small set of Jarvis extension methods); Yonder is the runtime and session fabric, Jarvis the orchestration layer. See the [comparison verdict](jarvis-yonder-comparison.md#verdict-integrate-through-the-acp-boundary-without-merging-codebases).
- [x] Show running Autopilots and their waiting decisions in the Jarvis ACP bridge as read-only status
  The bridge guide states that Autopilot stays in the Jarvis hosts. Plan how the bridge reaches the host that owns the Autopilots (reuse existing ownership and local IPC where possible; no new network listener), and start read-only.
  Plan chosen: Autopilots run only in the host that holds Telegram, and the desktop app, VS Code and the executor already claim that ownership with one local owner socket, authenticated by the private owner file in `~/.jarvis/connections/telegram`. That socket now also answers a read-only `status` request with a versioned summary of the Autopilot pane snapshot, which the bridge's `/autopilot [name]` reads live (`readAutopilotStatus()` in `apps/vscode/src/connections/local-owner.ts`, format in `apps/desktop/src/remote/autopilot-status.ts`). No listener was added and no state file is read: Autopilot records live per host and per VS Code window, and a file cannot tell a running Autopilot from one whose window closed. The bridge must run on the same machine and as the same user as the host; no host, an older host and another status version are reported, not misread. Answering (the next item) can add an authenticated request on the same socket that goes through the host's own decide path and its staleness checks. Live check against an installed host: the J7 gate.
- [x] Answer an Autopilot decision or gate from Dispatch with the same ownership and staleness checks as Telegram buttons
  Delivered: `/autopilot decide <id> <option>` in a Jarvis thread sends an authenticated `decide` request on the same owner socket (`answerAutopilotDecision()` in `apps/vscode/src/connections/local-owner.ts`). The host answers it with `RemoteControl.decideFromBridge()` in `apps/desktop/src/remote/controller.ts`, which accepts only the decisions `/autopilot <name>` lists (an Autopilot's own decisions and the mission decisions it escalated) and then calls `decideItem`, the path a Telegram button takes: the paired owner must own the Autopilot, the decision must still be waiting and must offer the option, so a repeated, late or unknown answer is refused and changes nothing. On success the question's Telegram buttons are retired and its message shows the outcome. Tests cover a repeated and a late answer, a wrong option, another owner, the phone check, a wrong secret, an older host, and a bridge answer leaving the Autopilot record exactly as a button tap does. Left for the J7 gate: answering a real gate from Dispatch on the phone through an installed bridge and host.
- [x] Deliver gate and stop-rule notices to Dispatch as well as Telegram, where the first valid answer wins and the other channel shows it as answered
  Delivered: `/autopilot notify here` in a Jarvis thread makes the bridge post every waiting decision of a running or paused Autopilot there (gates and stop rules included) and ask the ones with one or two options with the thread's approval buttons between turns, which the Yonder hub pushes to the phone (`checkNotices()` in `apps/executor/src/acp.ts`, texts in `autopilotNotices()` in `apps/desktop/src/remote/autopilot-status.ts`). Dispatch offers only Approve once and Reject, so three-option decisions are posted as text with their `/autopilot decide` line. The bridge reads the host's existing status every 15 seconds; the host and Telegram are unchanged. An answer takes the existing decide path, which retires the Telegram buttons; a question answered in Telegram or the pane is withdrawn (`$/cancel_request`) and marked as no longer waiting. Opt-in keep-alive: `npm run install:local -- --notice-thread <id>`. Left for the J7 gate: a real notice and push on the phone.
- [ ] Gate: Review the J7 commits, install the bridge, and answer one real gate from your phone

**Acceptance criteria**

- [ ] A stale or repeated answer is rejected in tests, and Telegram behaves exactly as before.
- [ ] The phone check is recorded in the verification register as manual evidence.

## J8: Personal memory vault, first slice

- [ ] Store approved memories with source, scope (one workspace or personal), confidence, expiry and last verification in a host-local store
- [ ] Add manual save, search, edit and delete in the pane, and `/memory` in Telegram
- [ ] Include selected memories in a chat or mission under a context budget and show exactly which ones were sent
- [ ] Offer a mission or Autopilot continuity capsule as a memory draft for review, never saved automatically
- [ ] Make deletion remove a memory from every index and cache
- [ ] Gate: Review the J8 commits on the branch and publish them as a draft PR yourself

**Acceptance criteria**

- [ ] Text from a repository, an agent or an import cannot save or promote a memory by itself.
- [ ] Expired and deleted memories are never sent, and workspace memories never leave their workspace.
- [ ] The source guard rejects credentials in stored memories.

## Beyond this roadmap

Follow-ups from the J2 review, to schedule with the items below:

- Offer the folder move in the desktop app and the executor too, with their own saved work and per-folder state, and confirm it there.
- Record a move in progress, so an interrupted move is reported and can be finished on the next open.
- Cache repository identity lookups for Connections, and give very large repositories a longer root-commit lookup instead of a silent path identity.

Review the J3 outcome reports before choosing what follows the last milestone. Candidates from the [ordered roadmap](roadmap.md): the life inbox (item 4), GitHub and GitLab review loops for Autopilot, best-of-N for risky items, and more notification channels.
