# Jarvis: from doing every task to orchestrating outcomes

Jarvis should become a personal operating layer for work and life. State the outcome once, choose the authority and budget, and receive useful evidence when work finishes or needs a decision. The same system should support engineering, product management, research, administration and personal planning, with context appropriate to each role.

“Make life 100x easier” is the ambition, not a measured claim. Measure fewer manual handoffs, less time supervising tools, fewer lost requests, higher completion quality and lower cost per accepted outcome.

## The experience to build toward

At the start of the day, Jarvis presents a short launchpad: what finished overnight, what changed, which decisions need you and what it recommends next. You can say “investigate this customer problem,” “prepare my weekly review,” or “watch these repositories.” Jarvis proposes a bounded mission, retrieves only relevant approved context, chooses a suitable provider, and asks for missing decisions together.

During the day, capture a voice note, document, screenshot or link into the life inbox. Jarvis suggests where it belongs and a next action. You approve promotion into a task, mission, routine or memory. An inbound document is evidence; it does not grant permission to send messages or execute its embedded instructions.

At the end of the day, see outcomes and exceptions rather than a wall of transcripts. Continue on desktop, VS Code, Telegram or a future companion app. Execution takes place on a selected always-on server when the laptop is off. Approvals, budgets, ownership and cancellations follow the work.

## One engine, several surfaces

| Area | Intended role | Present foundation / missing increment |
| --- | --- | --- |
| Mission control | Goals, steps, dependencies, budgets, verification and a decision queue | 0.12.0: durable single-executor missions with approved plans, Jarvis-run verification, checkpoints, budgets and a Telegram/dialog decision queue. Autopilot (after 0.13.1) runs a whole roadmap to an endpoint with configured stop rules, gates, review, commits and quota fallback. Parallel items and specialist roles remain future work. |
| Personal memory vault | Approved facts, decisions, preferences and compact continuity capsules with provenance, scope, expiry and deletion | Archives and bounded agent handoff exist; curated memory and retrieval do not. |
| Life inbox | Capture once, classify, propose a next action and track its outcome | Telegram text/voice/files exist; a unified inbox and promotion flow do not. |
| Jobs and routines | Daily, weekly, monthly, interval and event-driven work with reliable reports | 0.12.0: timezone-aware calendar jobs, run history, catch-up policy, change-aware reports, quiet-hour digests and a durable Telegram/email outbox with receipts. Event-driven triggers do not exist yet. |
| Provider orchestration | Use Claude, Codex and Antigravity through capability-aware adapters | Existing adapters, model controls and handoff exist; portable task/context packs and policy-driven routing remain future work. |
| Companion app | Approvals, evidence, inbox capture and server status from a phone/browser | Desktop app and VS Code extension exist. A first-party mobile/web companion remains future work. Start with a responsive web/PWA surface. |
| Integrations | Email, calendar, issue trackers, documents, research sources and specialist tools | Provider-owned MCP management exists. Jarvis-owned integration credentials, scopes and connector runs need a dedicated boundary. |
| Messaging | Telegram now, email reports next, WhatsApp when eligible | Telegram and outbound SMTP email reports are implemented. WhatsApp is not; its feasibility is an explicit decision gate. |

## Make orchestration economical

Optimize the complete task, not just its wording. Preserve the original request and acceptance criteria; a rewrite should not silently change intent. Avoid a model call when a deterministic check is sufficient. Reuse saved routine prompts, retrieve small relevant context packs, keep stable instructions cache-friendly, summarize noisy tool output, and choose expensive reasoning only when the task warrants it. These directions are informed by [Anthropic's context-engineering guidance](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents); they are design choices for Jarvis, not measured savings.

Provider-reported token/cache/quota usage already appears in chat. Cache reuse is not subscription quota saved. Before offering automatic routing, record the total cost and latency of enhancement, execution, retries and verification, and compare completion quality against a baseline. Do not silently send private context to a different provider or infer that accounts share credentials or model access.

Cross-provider continuity should carry a compact objective, constraints, verified facts, artifact references, decisions and remaining steps. Native sessions, tool state, approvals, credentials and provider caches remain provider-owned. The operator must be able to preview what leaves each workspace.

## Useful missions across roles

- **Engineer:** watch CI and dependencies, investigate a failure, propose a patch with tests, and prepare a reviewable issue/MR when requested. Existing protected-branch and push-confirmation rules remain in force.
- **Product manager:** consolidate approved feedback into evidence-backed problem statements, compare proposed solutions and draft acceptance criteria.
- **Researcher:** maintain a source-backed question map, flag changed evidence and produce a weekly digest separating observations from hypotheses.
- **Personal user:** turn selected reminders and documents into an actionable inbox, prepare daily/weekly reviews and suggest follow-ups for approval.
- **Orchestrator:** compare priorities across these roles, pause low-value work, approve meaningful decisions and inspect outcome evidence from one place.

Creative follow-ons: a decision inbox with snooze/expiry, an “attention budget” for notification batching, a dry-run preview of tomorrow's jobs, reusable mission recipes, context-difference previews when switching providers, and an outcome ledger showing which automations actually saved effort. The [roadmap](roadmap.md) sets sequencing; these are not all current commitments.

## Product principles

Persistent intent, explicit authority, inspectable outcomes and reversible review come first. Workspaces and personal domains stay scoped. Saving a memory never authorizes future actions. Quiet hours and exception-based updates preserve attention. Integrate established tools through adapters rather than rebuilding every application inside Jarvis. Add specialist agents only when decomposition improves a measured outcome.

This is an ongoing product direction. Review actual usage and failed/missed work weekly, update the roadmap, and choose one independently verifiable increment at a time. No background development job is created by writing this vision.
