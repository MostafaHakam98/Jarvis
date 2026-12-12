# Ordered roadmap

Reviewed 20 November 2026 against source, current plans and [primary-source competitor research](../research/competitors.md). This is a proposed development order, not a promise of dates or a claim that external services are connected. The broader [idea catalog](ideas.md) remains an unscheduled source of proposals.

## What already exists

Jarvis has desktop and VS Code apps, Claude/Codex/Antigravity adapters, prompt enhancement and provider-reported usage, transcript import/export and agent handoff, voice, multi-chat queues, Telegram approvals/media, approved repositories, Away mode, code checkpoints, isolated browser context, provider-owned MCP management, opt-in Claude inline suggestions and a packaged self-hosted executor. Version 0.12.0 adds durable queue recovery, calendar jobs with a delivery outbox and email, and single-executor mission control (items 0 to 2 below).

The executor is not deployed to a selected server. Manual phone, Windows, real-account, SMTP and remote CI checks remain in the [verification register](../verification/README.md).

## 0: Durable queued work and restart recovery

**Implemented in 0.12.0.** This was the best immediate increment: ordinary queues were memory-only, and release activation required users to copy their queued requests before restarting. Transcript snapshots alone do not preserve unsent attachment payloads or uncertain delivery state. This is direct source/release evidence, stronger than speculative demand for another major surface.

The first slice saves host-local queued and active requests separately from portable history. Recovery is paused; uncertain execution requires an explicit retry decision. Shared UI and paired Telegram commands provide review/removal/resume, with remote ceilings preserved. Schedules retain their existing scheduler-owned recovery policy. See [behavior and limitations](../guides/recovery.md).

Acceptance: restart with active plus queued work; preserve attachments/options/order; execute nothing on startup; prevent stale-window replay; block execution on storage errors; require fresh retry approval; never replay old tool approvals. Automated and manual evidence are separate in [recovery verification](../verification/recovery.md).

## 1: Reliable server jobs and reports

**Implemented in 0.12.0.** See the [jobs guide](../guides/jobs.md). Routines became jobs with interval, daily, weekday, weekly, monthly and one-time schedules in an explicit IANA timezone, a next-run preview in the dialog and `/agenda`, a documented DST policy, a once/skip catch-up policy with recorded miss reasons, fair non-overlapping execution and per-run time limits. Existing interval routines and undelivered reports migrate automatically.

Execution is separate from delivery. A durable per-destination outbox records queued, sent (with receipts), failed and uncertain states, with bounded backoff, manual retry/discard, retention and possible-duplicate labels; nothing claims exactly-once delivery. Email uses SMTP submission (TLS required) configured in the host's private environment, with owner-verified recipients, test sends and per-destination status. Change-aware reports (the job receives its previous report and may answer `NO_CHANGES`), failure-only reports, quiet hours and digests reduce notification noise. The dialog shows run history, miss reasons, durations and delivery status.

Still required: a real service-restart and timed report on the chosen host, real SMTP providers (STARTTLS against a real server is untested), and measured provider token budgets per run. Event-driven triggers (webhooks, CI status) are not implemented.

## 2: Mission control, starting with one executor

**Implemented in 0.12.0.** See the [missions guide](../guides/missions.md). A durable mission holds the objective, acceptance criteria, repository scope, steps with dependencies, owner, provider, budget and evidence. Planning is read-only and requires approval of the steps and their verification commands. Steps run one at a time from a compact continuity capsule, so changing provider keeps constraints and results. Jarvis runs each verification command itself (with Jarvis secrets removed from its environment), repairs a failed step once with the failure output, and stops at checkpoints, failures, budget/deadline limits and restarts. A unified decision queue (Telegram buttons, `/decisions`, dialog) covers mission decisions and failed deliveries. Outcome reports separate verified, claimed and skipped steps.

Still required: real provider runs on a disposable repository, measured token cost per mission, parallel steps, specialist roles and isolated worktrees. Those follow evidence that single-executor missions are reliable.

**Next implementation recommendation:** item 3, starting with manual memory save/search/delete and the reviewable continuity capsule that missions already produce.

**Catch-up (slices 1 to 3) implemented after 0.12.0:** see the [Catch-up guide](../guides/catch-up.md). An evidence-backed review across followed projects with explicit seen state, parking, a purpose note and a reviewed resume draft; task receipts render as cards. Model summaries, digests and phone review remain proposals in the [Catch-up plan](catch-up.md). This does not reprioritize the numbered roadmap.

**Autopilot implemented after 0.13.1:** see the [Autopilot guide](../guides/autopilot.md). It builds on single-executor missions to carry a repository through a roadmap (a file in the repository or a list in Jarvis) to an endpoint with a done-when check. You choose per situation whether Jarvis handles it, tells you, asks you or stops everything, and what happens when a question goes unanswered. It adds gates where you act (with optional checks that open them by themselves), roadmap proposals applied by rule, cross-provider review with fix items, per-item commits on a feature branch, an after-item command, quota pacing with provider fallback and a kept reserve, digests, a dedicated workspace pane with drafting together with an agent, and `/autopilot` in Telegram. A usage limit no longer fails any mission step.

Still required for Autopilot: real multi-day runs on a disposable repository with each provider, phone acceptance of gates, timeouts and stop rules, and token cost per accepted item. Proposed next increments, ordered by expected value:
1. **Parallel items:** isolated worktrees for independent items, with a merge step Jarvis verifies.
2. **A validation contract:** testable assertions written before implementation, which items claim and a fresh validator checks at milestones (after Factory Missions).
3. **GitLab and GitHub integration:** open a draft MR per milestone, turn review threads from people with write access into fix items, and open merge gates from the platform state.
4. **Schema-validated step results:** use JSON output modes where providers offer them, instead of parsing text markers.
5. **A private companion page:** a page on the executor for reading and answering, over a private network.
6. **More channels:** Discord and push channels with acknowledgement (for example Pushover emergency priority), and a phone call only for stop rules.
7. **Best-of-N for risky items:** the reviewer chooses between attempts.
8. **Cost reports:** an outcome ledger that measures tokens and wall time per accepted item.

**Runnable plan (6 December 2026):** the [next-level Autopilot roadmap](autopilot-roadmap.md) turns increments 1, 2, 4, 5 and 8 above, repository identity that survives folder moves, and the first slice of item 3 into milestones J1 to J8 that Autopilot can run on Jarvis itself, one milestone per run with a review gate at the end of each.

## 3: Personal memory vault and portable context packs

Store approved facts and decisions with source, owner, workspace/domain, confidence, expiry, last verification and deletion controls. Begin with manual save/search/edit/delete and a reviewable continuity capsule. Retrieve under a context budget and expose every included memory. Keep personal and employer/project data isolated.

Acceptance: cross-provider handoff carries intent and citations without copying credentials, stale/deleted memories are excluded, imported text cannot promote itself to authority, conflicting facts remain visible, and deletion affects indexes/caches as well as the source record. Automatic memory extraction follows operator-reviewed quality tests.

## 4: Life inbox and integrations

Unify selected voice notes, screenshots, files, URLs and later connected mail/calendar/documents. Classify and deduplicate them, propose actions, and let the owner promote an item into a mission, job or memory. Start with current Telegram capture and one read-only connector chosen from actual usage.

Acceptance: provenance survives promotion, processing can be retried without duplicate tasks, external instructions stay untrusted, recipients/actions are previewed, scopes can be revoked, and each connector can fail independently. Add write actions after read-only capture and approval work reliably.

## 5: First-party companion app and device handoff

Build a responsive authenticated web/PWA companion around missions, inbox, evidence and approvals. Reuse the server engine and shared protocol. Establish device identity/revocation, transport security, stale-approval protection and host ownership before exposing a remote endpoint. Native mobile capture/push can follow evidence that a PWA is insufficient.

This does not mean rebuilding the existing desktop app. Cross-machine handoff must transfer selected task/context data explicitly; provider sessions and uncommitted files do not migrate merely because the UI switches devices.

## Conditional: WhatsApp

Keep the channel-adapter boundary. Before implementing, verify the official access path and current AI-provider eligibility for the intended account/region, webhook hosting, approved notification templates and messaging costs. The [research note](../research/competitors.md#whatsapp-feasibility) records the present uncertainty. Telegram and email development can proceed independently. Do not make an unofficial WhatsApp Web automation library a product dependency.

## Cross-cutting work

- Measure tokens, latency, retries, prompt-enhancement overhead and outcome quality; cache/deduplicate deterministic work before adding model routers.
- Keep provider/account capabilities explicit. Sharing tasks does not mean sharing authentication or assuming identical tool support.
- Preserve the existing permission model; a schedule, memory, integration response or restored queue cannot raise its own authority.
- Keep the [verification register](../verification/README.md) current. Complete live phone/Away checks early; rerun Codex live smoke after the usage limit resets, and obtain Windows/remote CI evidence independently.

Reprioritize using observed failures and recurring real tasks, with weekly review of work that waited for the user, token cost per useful outcome, missed schedules and noisy notifications. There is no validated user-demand ranking yet; this order favors reliability and reuse of current foundations.
