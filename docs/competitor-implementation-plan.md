# Competitor feature implementation

Authorized order from the 18 November conversation:

1. **Code checkpoints:** before-task snapshots, review, selective confirmed restore, existing-edit/concurrency protection and Telegram access.
2. **Browser preview:** an isolated local-development browser with element/error context attached to the owning chat.
3. **Always-on executor:** an optional self-hosted process for Telegram/routines without a desktop window; server deployment needs an explicitly selected machine and provider sign-in.
4. **MCP management:** inspect/manage provider-owned connections and handle supported interactive requests without leaking credentials.
5. **Inline completion:** opt-in VS Code suggestions using a separate tool-free provider request.

These are independent product increments, not a promise to reproduce every competitor feature. Existing Telegram ownership, permission ceilings, user credentials and active sessions must be preserved. Implementation proceeds in order, with review and relevant automated verification after each item. Physical phone, Windows and remote CI gates remain separate.

## 1 — Checkpoints

Complete. Shared checkpoint storage lives outside repositories. Git enumerates tracked and nonignored untracked files; credential files, symlinks, ignored files and oversized files are excluded with visible coverage information. Snapshots are bounded and retained per workspace. Review describes workspace changes during a task rather than claiming attribution to an agent. Restore must check current contents, preserve pre-task dirty files, refuse overlapping runs and never invoke reset/checkout.

Verification: temporary repositories covering additions/deletions/modifications, dirty baselines, later edits, overlap, symlinks, bounds, reload, UI and remote routing; typecheck and build.


The checkpoint increment is implemented in the shared panel/chat lifecycle, desktop settings, workspace restore guard and Telegram bridge. It includes a post-task review shortcut, file selection, two-stage confirmation, cross-host leases, later-edit checks, bounded retention and preservation of queued attachments if capture fails. Stop keeps the lease until provider cleanup settles.

Initial verification passed: typecheck, 329 unit tests, desktop/extension build, and checkpoint browser checks in both hosts with dark/light appearances. Final review corrections passed the same checks. Installed 0.9.6 applications are deliberately unchanged during development.


## 2 — Browser preview

Complete. A shared host-side preview launches an isolated installed Chrome/Chromium window for a loopback HTTP(S) development URL. Main-page navigation remains on the chosen origin, downloads/popups are blocked, and no personal browser profile is reused. An explicit element/error capture attaches untrusted context to the owning chat; it never sends an agent request automatically. The webview provides open/close controls. Remote/headless hosts report their limitation rather than silently launching a browser somewhere else.

Verification: real Chromium against a temporary local HTTP fixture, element selection, captured errors, navigation restrictions and cleanup; shared UI routing, typecheck/build and package payload checks.


Browser verification passed: 331 unit tests, typecheck/build, real Chromium fixture checks (element/form/query handling, errors, screenshots, redirect protection and cleanup), and shared UI checks for both hosts in light/dark appearances. The vendored runtime browser engine was launched successfully from the build output. Preview is an external isolated window, not an embedded editor pane.

## 3 — Always-on executor

Complete (deployable self-hosted worker; external deployment remains manual). Reuse the existing chat/workspace, Telegram authorization/ownership, repositories, routines and speech services in a Node host without Electron or a public listener. Provider CLIs remain manually installed/signed-in on that host. A service template and setup guide will support an explicitly chosen Linux server; no external server or real bot is started during development.


Executor verification passed: 335 unit tests, typecheck/build, fake paired Telegram task/routine delivery and restart tests, cancellation during startup, built/archive CLI tests and real systemd unit parsing. The generated unit has no Jarvis validation errors (the verifier also reported an unrelated pre-existing spice-vdagent unit warning). No real bot, cloud server, login or user service was started. Setup is documented in always-on-executor.md.

## 4 — MCP management

Complete. Use the provider CLIs' verified commands to inspect/add/remove tool connections and start supported OAuth flows without forwarding raw configuration or CLI output. Only supported operations are offered. Mutations require idle workspaces and explicit operator actions. Add supported Codex elicitation forms through the existing question/approval path; credentials remain a native authentication flow, not chat answers.


MCP verification passed: 343 unit tests, typecheck/build and inventory/authentication/confirmation UI checks in both hosts and appearances. Native command syntax was checked using installed CLI help and official documentation. Tests use fake child processes and RPC servers; real OAuth and external MCP servers remain manual acceptance. Provider configuration and secrets remain provider-owned. Supported flat, non-secret Codex elicitation forms use the existing questions UI; unsupported/secret forms are declined.

## 5 — Inline completion

Complete. Add opt-in editor suggestions using an independent, tool-free Claude SDK request. Off by default, manual and debounced automatic modes, bounded current-file context, cancellation/stale-result protection, secret/generated/ignored-path exclusions and explicit ghost-text acceptance. Claude is the initial supported completion provider because its SDK supplies an explicit empty tool set; a read-only Codex sandbox alone does not guarantee tool-free requests. Codex and Gemini completion adapters are not offered by this increment. No cross-file next-edit prediction is claimed.


Inline verification passed: 349 unit tests, typecheck and all three builds. Unit checks cover off/manual behavior, context bounds, credential/generated-path exclusions, debounce/rate limiting, provider cancellation, stale results, disposal and errors. A fake Claude SDK verifies tools/settings/persistence are disabled. Native extension smoke and final cross-feature checks are recorded below after completion.

## Release and acceptance boundaries

Development packages are version 0.10.0. Installed normal desktop/extension remain 0.9.6 until explicitly upgraded; active work is not restarted. Real phone acceptance, Windows runtime/provider behavior and remote CI remain open. No new manual checkboxes are marked. Executor deployment requires selecting a machine, preparing its checkout and signing in to its CLIs. Real MCP OAuth and model-backed inline quality/latency require account testing; automated tests use fakes rather than spending account quota.


## Manual follow-up (not marked complete)

- [ ] In a disposable repository, review and restore selected task changes from both desktop/extension and the paired phone; verify existing uncommitted edits stay intact.
- [ ] Open your real local dev server, select an element and attach errors/screenshots, then send the reviewed context to your chosen provider.
- [ ] Choose an always-on Linux host, install/sign in to its provider CLIs, pair a separate test bot and check a routine/approval across a service restart.
- [ ] Authenticate a trusted MCP test server and exercise a supported form with your installed provider version.
- [ ] Enable manual inline suggestions, verify model quality/latency and Tab/Escape behavior; try automatic mode only if desired.
- [ ] Complete existing phone, native Windows and remote CI gates separately. This list does not replace or mark the earlier voice acceptance items.

## Final verification — 19 November 2026, 0.10.0

- **Typecheck, 349 unit tests and three builds passed:** .tmp/competitor-final-check.log. Tests cover actual temporary repository snapshots/restores, chat cancellation/leases, paired fake Telegram routing/routines, native command subprocesses, MCP forms and separate tool-free inline requests.
- **Full shared chat UI:** VS Code dark/light passed in .tmp/competitor-final-ui.log. The intentional conversation interruption stopped that process after those cases; desktop dark/light then passed separately in .tmp/competitor-final-ui-desktop.log. The Connections keyboard assertion was updated for the added final MCP action and now verifies both forward and reverse focus wrapping.
- **Workspace UI, all four host/appearance cases:** .tmp/competitor-final-workspace.log covers split panes, switching, drafts, images, streams, scroll, links, themes and narrow layouts.
- **Real isolated Chrome preview:** .tmp/competitor-final-preview.log covers element context, omission of form/query values, errors, screenshots, remote navigation rejection and cleanup.
- **Native source and packaged host smoke tests:** .tmp/competitor-final-vscode.log, .tmp/competitor-final-desktop.log, .tmp/competitor-packaged-vscode.log and .tmp/competitor-packaged-desktop.log. Disposable profiles/fake Telegram adapters exercised connection/routing/authorization, settings, command registration, multi-chat and tray/background behavior. Native desktop screenshot capture was unavailable because the isolated window was not painting; browser screenshots and native assertions were verified separately.
- **Linux packages built:** extension VSIX, desktop DEB/AppImage and optional executor tar archive, all version 0.10.0. The extracted extension and packaged desktop each launched their vendored browser engine successfully; SDK/speech helper presence and package versions passed in .tmp/competitor-final-payload.log.
- **Executor built/archive CLI:** .tmp/competitor-final-executor-cli.log verifies version/help, required environment-file flag, service generation, missing-token refusal and absence of profile/secret files. Real systemd unit validation reported no Jarvis errors; the existing unrelated spice-vdagent unit warning remains in .tmp/competitor-final-service-verify.log. No service was installed or started.
- **Dependency/worktree checks:** npm ls --depth=0 passed after linking the new executor workspace locally; the offline install added one workspace link and changed no dependency versions. safe-git diff --check passed. No Git remote is configured, so no remote pipeline result is claimed.

Normal installed apps and active user sessions were not upgraded/reloaded. Packages are under apps/vscode/jarvis-0.10.0.vsix, apps/desktop/release/ and apps/executor/release/. The manual follow-up list and all existing phone acceptance checkboxes remain open.

## Checkpoint capacity correction — 0.11.1, 19 November 2026

The installed desktop screenshot exposed an availability regression: any workspace exceeding 10 MB stopped before agent execution and retained its request in a paused queue. A read-only inventory of Bespoke found 585 Git-listed candidates and about 50 MB in existing eligible-size files, including many documentation screenshots.

Capacity limits now bound coverage rather than execution. Source/configuration files are ordered before documentation and binary assets; each phase captures at most 2,000 files and 10 MB. Remaining paths are explicitly excluded. The chat records an informational limited-coverage notice before execution, checkpoint lists/review show the limitation, and Telegram checkpoint commands show it too. A file excluded in either phase can never be offered as a false addition/deletion for restoration. Later-edit, lease/overlap, dirty-baseline, credential, symlink and confirmation protections are preserved. Genuine enumeration/storage errors still pause and retain the request/attachments.

Verification: 365 unit tests, typecheck and three builds passed (.tmp/checkpoint-capacity-check.log). Temporary repositories cover byte/file-count capacity, source prioritization, restoration within partial coverage, and formerly excluded files fitting after a task. A real shared-panel request executes instead of pausing and retains its starting source edit. Checkpoint UI cases passed for both hosts in light/dark appearances, including limited-coverage labeling (.tmp/checkpoint-capacity-ui.log); native extension/desktop smoke tests passed too.

The new implementation was exercised read-only on Bespoke using private temporary checkpoint storage: 462 files captured, 122 excluded, complete limited checkpoint, zero observed file changes (.tmp/checkpoint-capacity-real.log). No agent request or restore was run in that repository. Temporary snapshots were removed afterward.

0.11.1 packages include Away mode and this correction. Normal installed apps remain unchanged until upgraded. The current window was not restarted, and its queued request was not resumed. In the old running build, temporarily disabling Code checkpoints through Settings permits an explicit Resume without restarting; that workaround has no checkpoint protection. Re-enable after activating the corrected build. A restart does not preserve the existing in-memory queue, so do not infer that installing/restarting automatically resumes it.


After verification, installed desktop and VS Code extension **0.11.1** from the produced DEB/VSIX without restarting normal windows. Debian status and verification passed; all 126 extension files match the VSIX (allowing VS Code installer metadata), and installed desktop host/preload/UI/stylesheet/SDK match the final build. All 46 recorded application/CLI processes retained their PIDs and start times. Installation logs: .tmp/checkpoint-capacity-install-{desktop,extension}.log. The current desktop host still needs a full restart to load the fix; copy queued text first because the queue is in memory. Reload VS Code windows when idle. No queued request was sent by this work.


## Checkpoint review redesign, 19 November 2026

The screenshot showed full before/after files in cramped columns, expanded for every path, with confirmation controls below the entire list. The shared desktop/VS Code review now uses a searchable file navigator and one line-numbered diff with changed-line highlighting, folded context, wrapping and Before/After views. Wide panels place files beside the comparison; sidebar panels stack them. A persistent restore bar tracks all selected files, including selections hidden by filtering, and offers select-visible, clear, cancel and explicit confirmation. Failed restores require reopening the checkpoint; stale selections cannot be retried after a possible partial restore.

Review correctness fixes: previews explicitly flag the 40,000-character truncation limit, expose file permission changes and classify invalid UTF-8 as binary. Snapshots and whole-file restoration retain their existing contents, bounds, later-edit checks and lease/overlap protection. Large line comparisons use a bounded exact removed/added-block fallback, identified in the view, and display at most 1,200 diff rows. Before/After previews remain available within the text limit. No hunk restore is claimed.

Independent verification: the final shared-worktree check passed 373 unit tests, typecheck and all three builds. New unit coverage reconstructs both versions from diffs, checks repeated lines/newline changes/context and bounded rewrites, and verifies preview metadata plus full-file restoration beyond the preview limit. Browser checkpoint checks passed for desktop/VS Code in light/dark appearances at 320, 650 and 1,100 px, plus a 320 x 480 short panel. They exercise unsafe content, filtering/selection persistence, Open file, wrap/view controls, confirmation/cancellation, duplicate prevention, restore failure recovery, binary/permission/truncation notices, restored/overlap/incomplete states and empty reviews. Evidence: .tmp/checkpoint-review-final-check.log and .tmp/checkpoint-review-ui-final.log; screenshots: .tmp/ui/checkpoint-*.png. Dependency audit reports no advisories (.tmp/checkpoint-review-audit.log).

Remaining acceptance versus future work:
- Basic Telegram text is user-confirmed. New Away phone summaries, mixed-language/Send-Cancel and first-use text responsiveness, voice playback, timed routines and local approval notifications still need their live acceptance records. Items 2.4 and 2.5 remain unchanged.
- Native Windows setup/provider/audio/tray/login, actual sleep/lid behavior and assistive-technology acceptance remain device checks. Real MCP OAuth and inline suggestion quality/latency remain account checks.
- The optional executor is implemented and packaged, but an always-on machine and provider sign-in must be chosen before deployment. No server was provisioned.
- Remote CI/publication needs the authoritative repository URL. Required push confirmation and protected-branch/no-merge rules still apply. No remote pipeline is claimed.
- WhatsApp, a Jarvis phone app, managed cloud provisioning, cross-host session migration and broader predictive inline editing remain optional future capabilities, not unfixed regressions.

This redesign is a source/build update, not an installation or reload. Existing 0.11.1 installation evidence above is historical and does not establish that a running window contains these new changes. Active user work is not resumed, reloaded or restarted by this work.

Broader regression evidence: all four full chat UI cases (.tmp/checkpoint-review-all-ui.log), all four workspace UI cases (.tmp/checkpoint-review-workspace.log), isolated native VS Code and desktop smoke tests (.tmp/checkpoint-review-vscode.log and .tmp/checkpoint-review-desktop.log), source guard self-tests and dependency compatibility checks passed. Concurrent Claude adapter/test edits appeared during verification; they were preserved and are separate from the checkpoint UI work. The final unit count includes those two additional tests.


## Release 0.11.2, 19 November 2026

Includes the Routines dialog and Connections toolbar pill, the checkpoint review redesign and larger shared checkpoint store, the themed desktop title bar, the waiting-chat banner, the Claude idle-turn fix and the Gemini error/mode fixes.

Verification: typecheck, 383 unit tests, all three builds, dependency audit (no advisories), source guard and dependency checks, all four chat UI cases including the Routines dialog, all four workspace UI cases, the provider-free native smoke tests in isolated desktop and VS Code profiles, and the executor archive test. The live provider smoke stopped at Codex because the account had reached its usage limit; Claude answered in both hosts. Rerun the full native smoke after the Codex limit resets.

Installed desktop 0.11.2 from the DEB and the VS Code extension 0.11.2 from the VSIX; the installed UI bundles match the build. Running windows were not restarted: restart desktop and reload VS Code windows when idle to load 0.11.2. The executor archive is built but not deployed; it still needs a chosen always-on host.
