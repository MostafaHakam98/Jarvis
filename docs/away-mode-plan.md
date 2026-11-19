# Away mode — implementation plan

## Goal
Make the current host ready for phone-controlled work, show an honest live dashboard, and send a concise paired-account summary. User confirmed Telegram text delivery on 19 November 2026; separate voice, Windows and remote CI gates remain open.

## Files and boundaries
- Shared Away state/readiness/summary service, shared power probes, protocol, dashboard and workspace toolbar.
- Telegram controller and bridge for authenticated /away commands, summaries and existing approval routing.
- Desktop Background for an explicit session-scoped sleep blocker; native extension host for read-only power checks and clear limitations.
- Provider/workspace readiness uses native account checks, without model turns or resetting active agents.
- Executor reuses the same remote service; it reports headless-host power limitations honestly.

## Proposed behavior
1. Check paired online Telegram, selected project/chat and providers used by current work/routines. Check power source and known GNOME automatic-sleep settings; report unknown on unsupported hosts.
2. Start only with essential checks passing; warnings require explicit review. Desktop holds its existing blocker while Away is on, including between routine runs. VS Code reports that it cannot enforce OS sleep prevention. Never change global OS settings, permissions, providers or routine schedules.
3. Show active/queued tasks, pending approvals, routine status/next run and bounded recent outcomes. Refresh current readiness and publish changes to both hosts.
4. /away, /away on, /away on-reviewed, /away off and /away summary use existing paired-sender authorization. Send start and changed-state summaries while enabled, coalesce bursts and retry after transient offline failures. Summaries use short chat/routine titles and states; full request/reply bodies, credentials read from storage and raw provider errors are omitted. Chat titles can be derived from requests.
5. Away is memory-only and ends on host shutdown, explicit disconnect, pairing change or project switch. It does not migrate sessions or deploy a server. Manual suspend, lid closure, shutdown and network loss remain possible.

## Verification
Unit checks for essential/warning gates, start/stop/dispose, ownership/cancellation, summary retry/deduplication, power probes and blocker release. Paired fake Telegram integration and workspace/UI tests in both hosts/themes, then typecheck/unit/build and isolated native smoke tests. Preserve installed 0.10.0 apps and active sessions.

## Implementation and verification — complete, 0.11.0

Implemented all three slices in the shared controller and view, with desktop, VS Code and executor host adapters. The shield/Away action opens readiness; essential failures block activation and warnings require explicit review. The dashboard shows this host's active/queued chats, routine approvals, schedules, pending reports and the last twelve outcomes from the current Away session. Short chat/routine labels may be derived from requests; full request/reply bodies and raw provider errors are not included in summaries.

Desktop uses one existing Background blocker, held between jobs while Away is enabled and released independently of active chats. Failed inhibitor acquisition rolls back its demand, and disposed Background instances cannot reacquire a blocker from a late event. VS Code/executor report their sleep and lifetime limits honestly; no global OS settings are modified.

Review corrections:
- [Important][Correctness] Fixed desktop toolbar routing through the active native pane; a native smoke test and a workspace regression cover the original timeout.
- [Important][Correctness] Existing local approvals are replayed through the established bridge when Away starts. Concurrent routine approvals remain visible until all are resolved. Starting stops cleanly if readiness changes during the transition.
- [Important][Security] Old pairing metadata is cleared before publishing the off-state dashboard. Late routine activity is checked against its paired owner; new-owner routine activity remains visible before Away is activated.
- [Important][Correctness] Disconnect/project changes end the session, failed summary delivery retries while it remains active, and unchanged summaries are suppressed.

Passed verification:
- Typecheck, **363 unit tests**, and VS Code/desktop/executor builds: .tmp/away-final-check.log.
- Away UI gates, live control focus, work/routine/result rows, summary routing and 320/650 px layouts in both hosts and light/dark themes: .tmp/away-final-ui.log. Screenshots: .tmp/ui/away-*.png.
- Existing Connections UI regression suite in all four host/theme cases: .tmp/away-connections-ui.log.
- Workspace split panes, toolbar routing/status, drafts, streams, scrolling and narrow layout in all four cases: .tmp/away-workspace-final.log.
- Native source hosts: .tmp/away-vscode-smoke.log and .tmp/away-desktop-smoke.log. VS Code exercises Away start/stop, warning review and paired fake Telegram summaries; desktop exercises the real toolbar/readiness path and rejects its unpaired fixture.
- Native packaged hosts: .tmp/away-packaged-vscode.log and .tmp/away-packaged-desktop.log. Both passed in disposable profiles. Native screenshot capture can be unavailable for a covered/non-painting test window; browser screenshots and functional assertions are separate evidence.
- Actual read-only Linux power probe: .tmp/away-native-power.log reported external power and GNOME automatic sleep disabled on AC. This is not a physical suspend/lid test.
- 0.11.0 VSIX, Linux DEB/AppImage and optional executor tar built. Packaged host/UI/SDK/browser payloads matched the final build; archive CLI checks passed in .tmp/away-executor-cli.log. Artifact hashes: .tmp/away-artifacts.sha256.
- safe-git diff --check passed.

Installed desktop/extension 0.10.0 were not upgraded or reloaded during development. No real bot, provider model turn or external server was started by these tests. User-confirmed Telegram text delivery is recorded separately; new Away phone acceptance, actual lid/suspend behavior, Windows runtime and remote CI remain manual/external checks. Existing voice acceptance checkboxes are unchanged.
