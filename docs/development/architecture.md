# Architecture and extension boundaries

## Current implementation

Desktop (`apps/desktop/src/main.ts`), VS Code (`apps/vscode/src/extension.ts`), the Node executor (`apps/executor/src/host.ts`) and the Chrome native messaging host (`apps/chrome/src/host.ts`) host the shared `ChatWorkspace → JarvisPanel → Chat` engine. The `Platform` interface supplies settings, workspace state, secrets and host interactions. Desktop, VS Code and the Chrome extension use the shared webview; the executor has no GUI, and neither it nor the Chrome host opens a listener (Chrome starts its host over stdin/stdout). The Chrome host runs chats only; routines, missions, Autopilot and Telegram stay with hosts that outlive a browser page. See [Jarvis in Chrome](../../apps/chrome/README.md).

`Chat` owns one provider at a time, transcript, queue, enhancement and approval lifecycle. Claude uses the Agent SDK, Codex its app-server protocol, and Antigravity ACP (`agy acp`). Each provider retains its own login, sessions and capabilities; Claude and Codex may hold several logins, each in its own CLI home selected with the CLI's variable, and Jarvis stores only labels and the active choice. Current agent handoff uses a bounded transcript summary, not live session migration.

| Responsibility | Source boundary |
| --- | --- |
| Chat/queue lifecycle, review-before-retry | `apps/vscode/src/chat.ts` |
| Portable transcript archives/import/export | `apps/vscode/src/history.ts` |
| Host-local queued/active work journal | `apps/vscode/src/recovery.ts` |
| Pane isolation, native/remote routing and account guards | `apps/vscode/src/workspace.ts`, `panel.ts` |
| Agent adapters, capabilities, usage and authentication | `apps/vscode/src/agents/` |
| Several logins per provider (a CLI home each); routing around used-up and signed-out logins | `agents/accounts.ts` (registry and shared quota records), `agents/failover.ts` (policy); host wiring in `panel.ts`; `Chat` asks `ChatFailover` before each turn and when one fails; phone `/account` in `remote/bridge.ts` |
| Jarvis as a stdio ACP agent, per-thread providers and Yonder state updates | `apps/executor/src/acp.ts`, `acp-main.ts`; separate from the workspace/Telegram host, whose Autopilot status it reads with `/autopilot` and whose decisions it answers with `/autopilot decide` (`remote/autopilot-status.ts`) |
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
| Path-keyed store locations and the workspace identity index (host-free) | `apps/vscode/src/workspace-stores.ts` |

Telegram uses outbound long polling, paired private-sender authorization and an Ask/Auto ceiling. Only one host owns a bot locally; authenticated OS-socket handoff transfers secrets directly to the receiver's secret store. The same socket answers a read-only `status` request with a versioned Autopilot summary built from the pane snapshot, and a `decide` request that answers one Autopilot decision through the Telegram button's decide path and checks; the ACP bridge sends them for `/autopilot` and `/autopilot decide`, and neither yields Telegram. That local ownership mechanism does not coordinate different machines. Use a separate server bot initially.

Desktop secret storage uses the OS keyring and refuses its plaintext fallback. VS Code uses SecretStorage; the executor reads its token from a private environment file. Credentials are not portable conversation context. No “Always allow” or Full access is exposed from the phone.

Desktop Remote/background behavior preserves access through the tray, with explicit quit/off/unpair controls. Away adds session-scoped readiness and sleep-inhibitor demand. Neither mode guarantees survival of manual suspend, lid closure, shutdown or network failure.

Repository identity records who a folder is alongside where it is. `repositoryIdentity()` reads Git read-only and keys a folder by its sorted root commits, its normalized remote (`origin`, otherwise the alphabetically first usable remote, reduced by `normalizeRemoteUrl()`: a network remote becomes `host[:port]/path` without a trailing `.git`, and a local remote becomes `file:` plus its absolute path and keeps a trailing `.git`, so two local repositories named `project` and `project.git` never share a key) and its place inside the repository, so the key survives a move of the repository folder. It falls back to a hash of the real path when the folder is not in Git, the repository has no commits, it has no usable remote, or Git fails or times out; a path key changes when the folder moves. The same remote with different root commits gives different repositories, a subfolder differs from its repository root, and a linked worktree shares its main checkout's identity. User names, passwords and tokens in a remote URL are dropped before anything is kept, so credentials are never stored. The module uses no host API, so the VS Code and desktop hosts can share it. The identity recognizes a folder; it is not authentication: root commits and remotes are public, so any clone of the same repository has the same key, and every use of it asks the owner to confirm.

## Path-keyed stores after a folder move

Three per-workspace stores are keyed by a hash of the folder path, so a moved folder would no longer find them. `apps/vscode/src/workspace-stores.ts` owns their locations and is the only place that computes those keys:

| Store | Location in the VS Code global storage |
| --- | --- |
| Chat archives | `chats/<sha256(real path)>/` |
| Work records (queued and active requests) | `work/<sha256(real path)>/` |
| Per-window Telegram connection | `telegram-<sha256(folder as opened)>.json` |

A work record is `<sha256(pane id)>.json`, and the panes a window opens come from the VS Code workspace state `jarvis.openChats`, which is keyed by the folder URI and so is empty at a moved folder. `moveStores()` therefore returns `panes`, the ids of the chat panes whose records it copied, and the extension merges them into `jarvis.openChats` with `restoreOpenChats()` (in `apps/vscode/src/workspace.ts`) before the view creates the chats.

Beside them, a private identity index `workspace-identities.json` records, for each real path, the last Git identity seen there (key, root commits, normalized remote, subfolder, the folder as opened, and when it was seen). It is written atomically under a short lock and bounded to 2,000 entries; a damaged index is copied to a private `*.corrupt-<time>-<uuid>.bak`, reported and replaced, and one that cannot be preserved is left untouched. The module uses no host API.

`prepareWorkspaceStores()` runs before a host opens these stores: it first checks who owns them, then `findMovedStore()` looks for a candidate, an injected `confirm` asks the owner, `moveStores()` or `declineMove()` acts on the answer, and `recordIdentity()` records the folder's identity last, whatever happened. The rules:

- **Another repository's data never opens.** When the stores of the folder's path hold data and the index records a different repository there, or the folder has a `path` identity while a repository is recorded there, or the index cannot be read, `prepareWorkspaceStores()` returns `conflict` with a reason naming where the data is kept, offers nothing and records nothing, so the recorded repository keeps its stores and can still move them. The host must not open those stores. Stores without data, and data without a recorded owner (stores older than the index), never conflict.

- **Git identity only.** Only a `git` identity is recorded or matched. A `path` identity (no Git, no commits, no usable remote, or Git failed or timed out) records nothing and is never offered a store, so a slow Git never erases what an earlier open learned, and a path key is never read as "a different repository".
- **One candidate.** Exactly one recorded entry at another path with the same key, not yet moved, must exist. Two live candidates are ambiguous and give no offer. A different repository with the same remote has a different key (other root commits), so it never matches.
- **The old path must no longer hold the repository.** The old path must be gone, or hold a different `git` identity. A live linked worktree or a copy still holds it; an existing folder that cannot be identified (Git failed or timed out there) counts as still holding it.
- **Empty targets only.** Every store at the new path must be absent or empty (a Telegram file counts as empty when it is blank or exactly its default). The check runs when the offer is made, again under the move lock, and once more just before the staged copies are renamed into place, so stores of two folders are never merged.
- **Copy, never delete.** `moveStores()` copies: chat archives get the new real path as their `workspace`, work records keep every field except `workspace`, and the Telegram connection's entry for the old folder is rekeyed to the new one; Code checkpoints are deliberately not copied because they are bound to the old real path. A live execution lease on any work record refuses the whole move. Each target is staged beside its destination and renamed into place; a failure removes what this call placed. Unreadable files are skipped, stay at the old path and are reported. The old stores are never renamed or deleted.
- **A path stays bound to the repository whose data it holds.** When a different repository appears at a recorded path, the entry is rebound to it only if every store of that path is absent or empty (chats and work at the real path, and the Telegram connection of both the recorded and the current folder as opened). Otherwise `recordIdentity()` keeps the entry's identity and marks it `contested`, the conflict is reported, and nothing is recorded for the newcomer. `prepareWorkspaceStores()` never gets there (it returns `conflict` first), so the mark is set only when a host opened those stores anyway. A contested entry is never offered and `moveStores()` refuses it, so a later move of either repository never copies stores that may mix both. `findMovedStore()` and `moveStores()` apply the same rule to the new path: the Telegram connection of a different repository recorded there must be empty too. When the index cannot record a finished move, or the old entry changed during the copy, `moveStores()` removes its copies and refuses the move.
- **One-time.** After a move the old entry records `movedTo` and `movedAt` and is never offered again, even when the repository comes back to that path: refreshing the same repository changes only `seenAt`. Declining records `declinedFor` with the new path, so that path is not asked again; a dismissed offer records nothing and returns on the next open.

Only the VS Code extension calls `prepareWorkspaceStores()`. It runs once per activation in a trusted window with a folder (not in the smoke test) and asks with a modal dialog: **Move** copies the stores, **Not now** declines for this path, and Escape dismisses. The Jarvis view waits for it before it opens the chat, work and Telegram stores, for at most 15 s while Git is still reading, and for the owner's answer and the copy once the offer is on screen. `createStoreGate()` holds that order: when the view opened its stores after the 15 s wait, the offer is not shown in that window (the confirmation returns `dismiss`, which is logged), so a move never copies into stores a live view holds. On `conflict` the extension shows the reason as a warning and the Jarvis view shows it instead of creating the chats and the Telegram connection, so no store of that path opens in the window; when the view had already opened after the 15 s wait, the extension records the folder (marking the stores `contested`) and asks for a reload. The desktop app and the executor do not offer a move and do not call `prepareWorkspaceStores()`, so they open a reused path's stores without this check. Autopilot and Telegram approvals of a moved repository are not changed here. See [recovery](../guides/recovery.md#after-you-move-a-project-folder) for what the owner sees.

Approved repositories (`apps/desktop/src/remote/repositories.ts`) use the same identity for a desktop-only re-approval after a move. `allow()` stores the folder's `git` identity key (`identity`) beside its real path; a `path` identity, or one whose `path` is not the approved real path, is never stored. `recordIdentities()` backfills approvals made before identities existed: it runs, serialized with every other approval change, whenever a host attaches a folder, and identifies only entries whose path still holds their directory, so a moved or vanished entry never learns a key from somewhere else, and a recorded key is never replaced. `resolve()` is unchanged in substance: it refuses any entry whose path is not the real path of a directory, so Telegram, routines, missions and Autopilots keep refusing a moved repository. The re-approval rules:

- **`movedApproval(folder)` offers, `reapprove(name, folder)` acts.** The Connections sheet asks `movedApproval()` only when the open folder is not approved and some identified entry has lost its folder (`hasStale()`, which runs no Git). It offers when the folder's real path has a `git` identity and exactly one approved entry carries that key and is stale. No offer for a folder already approved, a `path` identity, a match against legacy entries without a key, or several stale matches.
- **The old path must not still hold a directory.** An entry whose path is still the real path of a directory is not stale, so a live linked worktree or a second clone with the same key never takes its approval.
- **Recheck at confirmation.** `reapprove()` trusts no earlier offer: it recomputes the offer, requires it to name the same entry, then re-reads the list and checks again that the entry still has the old path and key, its path still does not hold a directory, it is the only stale match and the new path is not approved, before it changes only that entry's path (name, key and position kept).
- **Desktop only.** Only the local Connections action (`remoteReapproveFolder`, handled by `reapproveCurrentFolder()` in the desktop app and the VS Code extension) calls it; no Telegram command does. Routines, missions and Autopilots keep the path they were created with and still refuse after a re-approval, because a run compares its saved path with the approval.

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
