# Recover saved work after a restart

Available in the source changes following 0.11.2. Build/install updated packages and restart/reload when idle to activate it; existing running applications do not acquire it automatically. Queues created by older builds cannot be reconstructed by this feature. The implementation does not restart normal windows or resume their work during development.

## Desktop and VS Code

Queued requests now retain their prompt, attachment contents/images, ordering, mode, model/provider/effort/skills and origin in private host-local storage. The current request is recorded before execution. On reopening the same workspace/profile and pane, recovered requests appear in the existing queue **paused**, with a transcript notice.

Use **Edit** to inspect text and attachment previews, then Save or Cancel. An editor open at shutdown returns to its last saved request. Composer drafts and attachments that were never queued are outside this journal's scope.

- **Unsent request:** review and choose Resume or Send now. Quota-reset timers do not resume automatically after restart.
- **Interrupted request:** it may already have changed files or performed external actions. Inspect the transcript, files and Code checkpoints. Choose **Review retry**, then **I checked the work — allow retry**; execution stays paused until Resume or Send now. Remove discards the queued intent while preserving the transcript and files.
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

See [automated coverage and manual acceptance](../verification/recovery.md).
