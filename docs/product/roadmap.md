# Ordered roadmap

Reviewed 19 November 2026 against source, current plans and [primary-source competitor research](../research/competitors.md). This is a proposed development order, not a promise of dates or a claim that external services are connected. The broader [idea catalog](ideas.md) remains an unscheduled source of proposals.

## What already exists

Jarvis has desktop and VS Code apps, Claude/Codex/Gemini adapters, prompt enhancement and provider-reported usage, transcript import/export and agent handoff, voice, multi-chat queues, Telegram approvals/media, approved repositories, interval routines, Away mode, code checkpoints, isolated browser context, provider-owned MCP management, opt-in Claude inline suggestions, and a packaged self-hosted executor.

The earlier five-item implementation list is complete in source. The executor is not deployed to a selected server. Manual phone, Windows, real-account and remote CI checks remain in the [verification register](../verification/README.md).

## 0 — Durable queued work and restart recovery

**Source implementation in this change.** This remains the best immediate increment: ordinary queues were memory-only, and release activation required users to copy their queued requests before restarting. Transcript snapshots alone do not preserve unsent attachment payloads or uncertain delivery state. This is direct source/release evidence, stronger than speculative demand for another major surface.

The first slice saves host-local queued and active requests separately from portable history. Recovery is paused; uncertain execution requires an explicit retry decision. Shared UI and paired Telegram commands provide review/removal/resume, with remote ceilings preserved. Schedules retain their existing scheduler-owned recovery policy. See [behavior and limitations](../guides/recovery.md).

Acceptance: restart with active plus queued work; preserve attachments/options/order; execute nothing on startup; prevent stale-window replay; block execution on storage errors; require fresh retry approval; never replay old tool approvals. Automated and manual evidence are separate in [recovery verification](../verification/recovery.md).

## 1 — Reliable server jobs and reports

**Next implementation recommendation.** The executor already supplies the laptop-independent host. Extend the existing routines instead of building another scheduler or a mobile app first.

1. Add a persistent `Job` definition and `Run` history with interval, once-at and local-calendar schedules. Support “daily 08:00” and “Monday 09:00” with explicit IANA timezone, next-run preview, DST policy, catch-up policy and non-overlap rules. Preserve current interval routines through a migration.
2. Separate execution from result delivery. A durable outbox tracks each run/destination independently: queued, sent, failed or uncertain; bounded retries, provider receipts when available, retention, redacted diagnostics and manual retry. An ambiguous network result must not be described as exactly-once delivery.
3. Keep Telegram as the first destination; add owner-configured email to verified addresses with test-send preview, secret storage and explicit connection. Sending mail and contacting recipients require operator authorization. Give each destination its own failure status so email cannot suppress Telegram delivery.
4. Show last/next run, duration, budget, result, delivery status and missed-run reason in one view. Report only meaningful changes; support digests, quiet hours, pause and “run once.”

Acceptance: clock-controlled daily/weekly/DST tests, restart across due time, no burst replay, revoked repositories/owners cancel work, failed and uncertain delivery handling, and a real service-restart/timed report on the chosen host.

**Deployment inputs:** select an always-on Linux host, repository checkout, provider sign-ins, bot ownership and resource budget. A separate test bot avoids cross-machine polling conflicts. Configure backups, service lifetime and an end-to-end delivery probe. Hosting is available through the current self-hosted guide; managed provisioning and automatic laptop synchronization remain future work.

## 2 — Mission control, starting with one executor

Introduce a durable mission: objective, acceptance criteria, scope, steps/dependencies, owner, selected host/provider, budget and verification evidence. Start with one active step at a time, human checkpoints and a unified decision queue. A single long-running chat is not a mission state machine.

Acceptance: stop/restart at a step boundary, show completed versus proposed actions, preserve constraints on provider change, enforce step/deadline limits, and distinguish “agent says done” from passing verification. Add specialist roles and isolated worktrees only after single-executor missions work reliably. Token/cost limits must identify which provider reports are measured versus estimates.

## 3 — Personal memory vault and portable context packs

Store approved facts and decisions with source, owner, workspace/domain, confidence, expiry, last verification and deletion controls. Begin with manual save/search/edit/delete and a reviewable continuity capsule. Retrieve under a context budget and expose every included memory. Keep personal and employer/project data isolated.

Acceptance: cross-provider handoff carries intent and citations without copying credentials, stale/deleted memories are excluded, imported text cannot promote itself to authority, conflicting facts remain visible, and deletion affects indexes/caches as well as the source record. Automatic memory extraction follows operator-reviewed quality tests.

## 4 — Life inbox and integrations

Unify selected voice notes, screenshots, files, URLs and later connected mail/calendar/documents. Classify and deduplicate them, propose actions, and let the owner promote an item into a mission, job or memory. Start with current Telegram capture and one read-only connector chosen from actual usage.

Acceptance: provenance survives promotion, processing can be retried without duplicate tasks, external instructions stay untrusted, recipients/actions are previewed, scopes can be revoked, and each connector can fail independently. Add write actions after read-only capture and approval work reliably.

## 5 — First-party companion app and device handoff

Build a responsive authenticated web/PWA companion around missions, inbox, evidence and approvals. Reuse the server engine and shared protocol. Establish device identity/revocation, transport security, stale-approval protection and host ownership before exposing a remote endpoint. Native mobile capture/push can follow evidence that a PWA is insufficient.

This does not mean rebuilding the existing desktop app. Cross-machine handoff must transfer selected task/context data explicitly; provider sessions and uncommitted files do not migrate merely because the UI switches devices.

## Conditional — WhatsApp

Keep the channel-adapter boundary. Before implementing, verify the official access path and current AI-provider eligibility for the intended account/region, webhook hosting, approved notification templates and messaging costs. The [research note](../research/competitors.md#whatsapp-feasibility) records the present uncertainty. Telegram and email development can proceed independently. Do not make an unofficial WhatsApp Web automation library a product dependency.

## Cross-cutting work

- Measure tokens, latency, retries, prompt-enhancement overhead and outcome quality; cache/deduplicate deterministic work before adding model routers.
- Keep provider/account capabilities explicit. Sharing tasks does not mean sharing authentication or assuming identical tool support.
- Preserve the existing permission model; a schedule, memory, integration response or restored queue cannot raise its own authority.
- Keep the [verification register](../verification/README.md) current. Complete live phone/Away checks early; rerun Codex live smoke after the usage limit resets, and obtain Windows/remote CI evidence independently.

Reprioritize using observed failures and recurring real tasks, with weekly review of work that waited for the user, token cost per useful outcome, missed schedules and noisy notifications. There is no validated user-demand ranking yet; this order favors reliability and reuse of current foundations.
