# Durable queue verification

Source change following 0.11.2, 19 November 2026. Behavior is documented in the [recovery guide](../guides/recovery.md). Tests use fake providers/Telegram and disposable storage, not real account turns or user queues.

## Automated coverage

- `recovery.test.ts`: save/reopen active plus queued requests; attachment payloads/images, voice, options/order/session; paused startup; explicit interrupted retry; completion/removal; shutdown callbacks; private permissions, workspace/pane isolation, damaged/oversize reads; storage failure before execution; competing-writer/live-owner rejection; current phone ceilings; attachment-bound retry acknowledgement; abandoned queue-editor rollback; transient storage failures pause later execution.
- `panel.test.ts`: destroy and recreate the real shared panel with persistent storage and workspace state before the view is ready; inspect, remove and resume retained attachment content; completed work stays absent on another reopen.
- `chat.test.ts`: uncertain steering cannot automatically replay and preserves its attachments/order.
- `remote/bridge.test.ts`: paired-only queue inspection, current ceiling, one-time expiring confirmation, changed-request and disconnected-token rejection.
- `scripts/ui-test.ts`: shared queue review, disabled Resume until interrupted work is acknowledged, escaped prompt rendering and distinct allow-retry/resume messages across desktop/VS Code themes.

Run `npm run check` and `npm run test:ui`. Isolated native host and executor archive checks cover shared host/packaging regressions. Record exact results below after execution.

## Manual acceptance still open

1. Install the new build into an isolated desktop/extension profile; older running builds retain their original behavior.
2. Start a harmless long-running request and queue text plus an image/text attachment with distinct provider options. Kill only that test host. Reopen the same profile/workspace and verify no provider request starts automatically.
3. Inspect the interrupted request's transcript/files/checkpoint and its queued attachment previews. Remove or explicitly allow retry, then Resume. Confirm preserved ordering/options and that old approvals cannot act.
4. Repeat a clean quit/reload, an abandoned edit, a quota-paused queue and an uncertain Send now. Confirm completed/discarded work does not return.
5. In a separate test bot/server profile, verify `/queue`, `/queue retry`, one-time confirmation, `/queue remove` and `/queue resume`. Keep the current ceiling Ask and verify no Full access execution. Confirm `/stop` remains responsive while resumed work runs.
6. Exercise a second stale window/profile-sharing attempt and a damaged/unwritable recovery file in disposable storage. Confirm visible errors, preserved originals and no duplicate execution. Never corrupt the normal profile to test recovery.

No exactly-once guarantee extends to provider tools or message delivery. A crash after an external side effect but before local completion still requires operator review.

## Local results

- **Passed:** `npm run check`: typecheck, **394 unit tests**, all three builds (`.tmp/recovery-final-check.log`).
- **Passed:** four workspace UI host/theme cases (`.tmp/recovery-workspace.log`).
- **Passed:** source-guard self-tests and dependency compatibility checks. The fresh dependency audit reported no advisories (`.tmp/recovery-{guard,dependencies,audit}.log`).
- **Passed:** documentation relative-link validation, 90 links with no missing targets (`.tmp/recovery-docs.log`), and `safe-git diff --check`.
- **Passed:** all four shared chat UI host/theme cases, including retry review and escaped content (`.tmp/recovery-ui-final.log`). Together with the workspace suite, all eight browser cases passed.
- **Passed:** isolated native VS Code and desktop UI smoke tests (`.tmp/recovery-vscode.log`, `.tmp/recovery-desktop.log`). A desktop screenshot was skipped because the isolated window was not painting; functional native assertions passed and browser screenshots were available.
- **Passed:** executor archive CLI/payload checks and VSIX packaging (`.tmp/recovery-executor.log`, `.tmp/recovery-vsix.log`). Desktop source builds passed; no desktop installer was repackaged in this change.

No normal installation was upgraded or reloaded, and no real phone/provider/server/email acceptance is claimed. The recovery change ships in 0.12.0, which was packaged and installed on 20 November 2026 (see the [0.12.0 record](jobs-missions.md)); running windows still need a restart or reload to load it.
