# Recover saved work after a restart

Available from 0.12.0. Build/install updated packages and restart/reload when idle to activate it; existing running applications do not acquire it automatically. Queues created by older builds cannot be reconstructed by this feature. The implementation does not restart normal windows or resume their work during development.

## Desktop and VS Code

Queued requests now retain their prompt, attachment contents/images, ordering, mode, model/provider/effort/skills and origin in private host-local storage. The current request is recorded before execution. On reopening the same workspace/profile and pane, recovered requests appear in the existing queue **paused**, with a transcript notice.

Use **Edit** to inspect text and attachment previews, then Save or Cancel. An editor open at shutdown returns to its last saved request. Composer drafts and attachments that were never queued are outside this journal's scope.

- **Unsent request:** review and choose Resume or Send now. Quota-reset timers do not resume automatically after restart. A request that was starting but had not reached the provider yet (for example, it stopped during prompt enhancement) also returns this way, as written.
- **Answered request:** if the provider's reply was complete and only background work it started kept the turn open (the "replied, and left background work running" notice), the request is not queued again. A transcript notice names it; background work may have stopped with the window, so check the transcript and files.
- **Interrupted request:** a request the provider received but had not finished answering. It may already have changed files or performed external actions. Inspect the transcript, files and Code checkpoints. Choose **Review retry**, then **I checked the work: allow retry**; execution stays paused until Resume or Send now. Remove discards the queued intent while preserving the transcript and files.
- **Uncertain Send now:** an unacknowledged steering attempt also requires review before retry, even in the same running host.

Restored retries continue in the recorded provider session when available. Session availability is still controlled by the installed CLI/account. Expired tool approvals are never restored or automatically answered. A retry decision cannot undo an email, commit or external operation the provider already completed.

## Telegram and the executor

Select the chat with `/chats` and `/use <number>`, then:

```text
/queue
/queue remove <request-id>
/queue retry <interrupted-request-id>
/queue confirm <one-time-token>
/queue resume
```

`/queue retry` describes the uncertainty and prepares a one-minute confirmation bound to the chat/request. `/queue confirm` allows retry but does not execute it. `/queue resume` explicitly starts allowed work without blocking command polling. The current phone ceiling can only reduce the saved mode; phone recovery never starts Full access work. Commands require the existing paired private sender. Stale, reused, disconnected or changed-request confirmations are rejected.

The Node executor uses the same ordinary-queue recovery path, so its queues can be reviewed from Telegram without a desktop. Its host, provider login and bot must be available. Scheduled routines retain their separate interruption/coalescing/report-retry rules; an old routine run is not restored as an ordinary chat queue.

## Storage, failures and limits

Journals live outside the project in the host profile data's `work/` directory (VS Code global storage, desktop profile, or executor data), isolated by workspace/pane and private file permissions. They contain sensitive prompt/attachment data but do not copy provider credentials. They are separate from portable chat exports. Clearing/removing queued work updates the journal; normal completion removes the active request from recovery state.

The journal is bounded to 64 MB per chat, with the existing ten pending-request limit (a recovered queue may additionally contain its previously active request). An oversize/failed write pauses subsequent execution; work already in progress may finish. If enqueue fails, composer attachments remain available. Corrupt/incompatible/unreadable data is preserved and blocks journal writes instead of silently being replaced. The error identifies its path. Close the affected host, retain a private copy, repair or move that journal, and reopen the project. Moving it abandons automatic recovery; inspect it locally first.

A short execution lease rejects recovery while another owner is running; after a crash it must expire before recovery. Revision checks reject stale windows sharing the same journal. This does not coordinate distinct profiles/machines or independent provider processes. Disk-full, hardware loss, unsupported storage semantics, provider-side effects and abrupt power loss cannot be made transactional with a local file. No exactly-once external execution guarantee is made.

## After you move a project folder

Chats, saved work and the VS Code Telegram connection are stored per folder path, so a project opened from a new location starts empty. The VS Code extension can bring them along once (source only, not yet in an installed build).

Before you move the folder, open it once in VS Code with a build that contains this change. Jarvis then records the repository's identity (its root commit and normalized remote) next to the old path. After the move the old path is gone, so its identity can no longer be read; a folder that was never opened with such a build cannot be matched.

When you then open the moved folder in a trusted VS Code window, Jarvis asks before it opens the Jarvis view: "`<new path>` looks like the same repository as `<old path>`, which is gone (same first commit and remote). Move its Jarvis data here?" The first commit and remote are not proof: a clone of the same public repository has them too, so check that this is your repository moved before you choose **Move**.

- **Move** copies the chats, saved work and Telegram connection to the new location and reports how many were copied. Unreadable files stay at the old location and are counted in that message. Every chat that had saved work is reopened at the new location (up to the eight-chat limit), so its queue is found; your other open chats and the active chat stay as they were. Recovered requests come back paused, as after a restart.
- **Don't move** leaves the new location separate and does not ask again for this location. To change your mind, run **Jarvis: Offer to bring moved data again** from the Command Palette and reload the window.
- **Cancel** or **Escape** changes nothing, and Jarvis asks again on the next window load, but only while the new location is still empty: once you use Jarvis there (a chat, saved work or a Telegram connection), the two locations' data are never merged and the offer does not come back. Answer the question before you start working in the moved folder.

The old copy always stays where it was, in the host profile's `chats/` and `work/` directories and the old `telegram-*.json` file; Jarvis never deletes it. Remove it yourself once you no longer need it.

Code checkpoints are deliberately not moved. They stay in the host profile's `checkpoints/<sha256 of the old real path>/` folder in the extension's VS Code global storage, and the checkpoint list at the new location starts empty. Each checkpoint is bound to the real path it protects; Jarvis refuses to review or restore it from another folder. Copying would also duplicate up to the 64 MB snapshot budget per checkpoint. Review or restore what you need before moving, or move the project folder back temporarily to use the old checkpoints: the move never deletes them. Remove the old checkpoint folder yourself once you no longer need it. The shared lock folder under `~/.cache/jarvis-checkpoint-locks/` also stays keyed by the old repository path and can be removed once nothing runs.

Jarvis offers the move only when all of these hold, and otherwise opens the new location as it is:

- the folder is in Git, has commits and a usable remote, and Git answered in time (a folder without that identity is never matched);
- exactly one earlier location holds the same repository (the same root commits and remote) and still holds Jarvis data; earlier locations without data, such as a linked worktree you removed, do not count; a different repository with the same remote, such as a fresh repository pushed to it, is never offered another repository's data;
- the old location is gone, holds a different repository, or is a symlink to the new one (left behind by `mv Saycraft Jarvis && ln -s Jarvis Saycraft`); a linked worktree or a copy that still exists is not a move;
- the new location has no chats, saved work or Telegram connection of its own; two locations' data are never merged;
- no saved work of the old location is still running in another window (close that window, or wait for its short lease to expire, then reopen the folder);
- the Jarvis view has not opened yet: when Git takes longer than 15 seconds, the view opens the new location as it is without asking, and Jarvis asks the next time the window loads.

A folder location reused by a different repository keeps its old data bound to the old repository. When another repository (for example a fresh clone with the same remote but a different history) is opened in VS Code at a location whose chats, saved work or Telegram connection still hold data, Jarvis does not open that data: it shows a warning naming where the data is kept, the Jarvis view shows the same text instead of the chats, and nothing is recorded for the newcomer. The old repository keeps its data and is still offered the move when you open it at its new location. To use Jarvis with the newcomer at that location, move the named chat, work and Telegram files somewhere else and reload the window; Jarvis never deletes them. If the location's stores are empty, the newcomer simply takes the location over. Jarvis also keeps a location's data closed, with the same warning, when it cannot confirm which repository the folder holds (Git failed or timed out, or the folder lost its first commit or remote) or cannot read its identity index; reload the window to check again. If Git takes longer than 15 seconds, the view may already show the old data when the warning appears: reload the window to close it. That location's data is then never offered for a move again, to either repository, because it may now mix both.

The desktop app and the executor do not offer this move, and their own saved work (in the desktop profile) stays at the old location. The desktop app can store its chats in the same VS Code folder, so one desktop chat at the new location before VS Code opens it makes that location non-empty, and VS Code then never offers the move: after moving the folder, open it in VS Code first. Autopilot and Telegram approvals of a moved repository are not changed by it; re-approving a moved repository is a separate step.

An approved repository (the folders Telegram, routines, missions and Autopilots may use) is refused after a move until you open the moved folder on the computer and choose **Re-approve here** in **Connections** (source only, not yet in an installed build). The offer appears only when the folder has the same first commits and remote as the recorded approval, exactly one approved repository matches it, and the old path no longer holds the repository. Telegram and the phone can never approve or re-approve. Routines, missions and Autopilots created at the old path must be recreated. An approval made before this build learns its identity the next time Jarvis on the computer opens a folder while the approved folder is still at its old path; a repository without commits or a remote is never offered and must be allowed again. See [hourly repository updates](telegram.md#hourly-repository-updates) for the details.

See [automated coverage and manual acceptance](../verification/recovery.md).
