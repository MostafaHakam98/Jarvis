# Architecture and extension boundaries

## Current implementation

Desktop (`apps/desktop/src/main.ts`), VS Code (`apps/vscode/src/extension.ts`) and the Node executor (`apps/executor/src/host.ts`) host the shared `ChatWorkspace → JarvisPanel → Chat` engine. The `Platform` interface supplies settings, workspace state, secrets and host interactions. Desktop/VS Code use the shared webview; the executor has no GUI or public listener.

`Chat` owns one provider at a time, transcript, queue, enhancement and approval lifecycle. Claude uses the Agent SDK, Codex its app-server protocol, and Gemini ACP. Each provider retains its own login, sessions and capabilities. Current agent handoff uses a bounded transcript summary, not live session migration.

| Responsibility | Source boundary |
| --- | --- |
| Chat/queue lifecycle, review-before-retry | `apps/vscode/src/chat.ts` |
| Portable transcript archives/import/export | `apps/vscode/src/history.ts` |
| Host-local queued/active work journal | `apps/vscode/src/recovery.ts` |
| Pane isolation, native/remote routing and account guards | `apps/vscode/src/workspace.ts`, `panel.ts` |
| Agent adapters, capabilities, usage and authentication | `apps/vscode/src/agents/` |
| Context enhancement and composer options | `apps/vscode/src/refine.ts`, `composer-options.ts` |
| Workspace file recovery | `apps/vscode/src/checkpoints.ts` and checkpoint views |
| Browser context, MCP management, editor suggestions | `browser-preview.ts`, `mcp-manager.ts`, `inline-completion.ts` |
| Channel contract, pairing, commands, approvals and replies | `apps/desktop/src/remote/types.ts`, `bridge.ts`, `controller.ts` |
| Telegram transport and host connection ownership | `remote/telegram.ts`, `apps/vscode/src/connections/` |
| Scheduled interval tasks and durable reports | `remote/routines.ts`, `routine-session.ts` |
| Host readiness and current-session oversight | `apps/vscode/src/away.ts`, `away-view.ts`, `power-readiness.ts` |
| Missions: plan, verified steps, decision queue, usage-limit waits | `apps/desktop/src/remote/missions.ts` |
| Autopilot: roadmap to endpoint, rules, gates, review, commits | `remote/autopilot.ts`, browser-safe `autopilot-policy.ts`, `roadmap.ts`, `quota.ts`; pane `apps/vscode/src/autopilot-view.ts` |
| Repository identity (root commits, normalized remote, path fallback) shared by both hosts | `apps/vscode/src/repository-identity.ts` |

Telegram uses outbound long polling, paired private-sender authorization and an Ask/Auto ceiling. Only one host owns a bot locally; authenticated OS-socket handoff transfers secrets directly to the receiver's secret store. That local ownership mechanism does not coordinate different machines. Use a separate server bot initially.

Desktop secret storage uses the OS keyring and refuses its plaintext fallback. VS Code uses SecretStorage; the executor reads its token from a private environment file. Credentials are not portable conversation context. No “Always allow” or Full access is exposed from the phone.

Desktop Remote/background behavior preserves access through the tray, with explicit quit/off/unpair controls. Away adds session-scoped readiness and sleep-inhibitor demand. Neither mode guarantees survival of manual suspend, lid closure, shutdown or network failure.

Repository identity records who a folder is alongside where it is. `repositoryIdentity()` reads Git read-only and keys a folder by its sorted root commits, its normalized remote (`origin`, otherwise the alphabetically first usable remote, reduced by `normalizeRemoteUrl()`: a network remote becomes `host[:port]/path` without a trailing `.git`, and a local remote becomes `file:` plus its absolute path and keeps a trailing `.git`, so two local repositories named `project` and `project.git` never share a key) and its place inside the repository, so the key survives a move of the repository folder. It falls back to a hash of the real path when the folder is not in Git, the repository has no commits, it has no usable remote, or Git fails or times out; a path key changes when the folder moves. The same remote with different root commits gives different repositories, a subfolder differs from its repository root, and a linked worktree shares its main checkout's identity. User names, passwords and tokens in a remote URL are dropped before anything is kept, so credentials are never stored. The module uses no host API, so the VS Code and desktop hosts can share it. No store or approval uses it yet: letting per-workspace stores find their data after a move and offering desktop re-approval of a moved repository come next in milestone J2 of the [Autopilot roadmap](../product/autopilot-roadmap.md).

## Recovery boundaries

History is a conversation record; checkpoints protect bounded workspace file contents; the work journal protects unsent/uncertain intent; routine state protects scheduled definitions and report retry. None alone proves an external action occurred exactly once. See [recovery](../guides/recovery.md).

Per-pane work journals live in stable host-profile storage, separately from shared speech downloads, under a hashed workspace and pane identity. They use private atomic files, file synchronization, size/schema checks, short write locks, a live execution lease and revision checks. An active request is recorded before execution and remains uncertain until its run settles. A competing copy cannot start work using an obsolete revision. This is host-local recovery, not cross-machine distributed ownership or transactionality with provider tools.

Routine panels explicitly use the scheduler's recovery path instead of restoring a second ordinary queue. Routines coalesce missed intervals and mark prior running state interrupted. Future durable missions should reconcile these primitives through explicit IDs and transitions, without implicitly replaying user work.

## Planned domain model

These are proposed boundaries, not current exported APIs:

- `Mission`: objective, acceptance criteria, steps, scope, authority, provider/host, budgets and evidence.
- `Job`: a recurring/one-shot trigger plus an approved mission/task recipe and timezone/catch-up rules.
- `Run`: one execution attempt, status, timestamps, usage, artifacts and uncertainty.
- `Delivery`: one run result for one authorized destination, with receipt/retry state.
- `Memory`: an approved fact/decision with provenance, scope, expiry and retrieval policy.
- `InboxItem`: captured material with source identity and proposed promotion into a task, job or memory.
- `Integration`: a connection with explicit account, scopes, capabilities and revocation.

Keep task execution independent from messaging destinations. Start with one executor/mission step; only add concurrent specialist workers with explicit isolation and budgets. Extract stable features from the large panel/bridge/view modules as they grow, rather than introducing a broad rewrite. The [roadmap](../product/roadmap.md) defines sequencing and acceptance.
