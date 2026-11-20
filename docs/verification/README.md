# Verification and outstanding acceptance

Updated 19 November 2026. This register replaces the superseded 0.9.x component grades and completed implementation narratives. Source implementation, automated evidence, installed payloads and real device/account acceptance are separate facts.

## Baseline and current change

Version 0.11.2 is the latest recorded packaged/installed desktop and extension release. It includes checkpoints/review, browser context, executor, MCP management, opt-in inline suggestions, Away, Routines/Connections UI and provider fixes. Its historical release record reported typecheck, 383 unit tests, three builds, browser/native UI checks and executor packaging. Running windows were deliberately not restarted. Those historical results do not certify subsequent source changes.

The present queue-recovery change has a separate [verification record](recovery.md). No real Telegram bot, provider sign-in, SMTP account, server deployment, normal app reload or remote pipeline is implied by automated tests. No authoritative Git remote is configured in this checkout.

## Open acceptance gates

| Area | Evidence still required / next action |
| --- | --- |
| Telegram voice policy | Mixed Arabic/English, Send/Cancel, duration limits and text responsiveness during first-use speech preparation. Former plan items **2.4/2.5** remain open. |
| Voice replies/approvals | Real phone playback, text/voice policy behavior and spoken descriptions of approvals (former **3.2/3.4**). Buttons remain the phone approval mechanism; voice “yes/no” recognition is not enabled. |
| Local notifications/reminders/media | Run [phone checks 26–29](telegram.md#local-notifications-reminders-attachments-and-formatting): delivery, local approval routing, reminder timing, photos/text and long formatted reports. |
| Timed routines | Real timed reports, approval routing, outage recovery and service restart (former **4.9**). Automated durable-outbox tests are not delivery acceptance. |
| Away | Paired-phone start/changed summaries, approval visibility, power/lid/suspend and reconnect behavior. |
| Background/login/host handoff | Real close-to-tray, login startup, idle handoff, shutdown/sleep and notifications; former **4.3/4.6/4.7** remain open where platform checks were pending. Follow [background checks](background.md). |
| Windows | Native installer selections, provider sign-in/real turns, microphone/playback, tray, ownership pipes, login and sleep/wake. Wine/package checks cannot replace this. Follow [Windows setup](../guides/windows.md). |
| Linux Wayland | Reproduce compositor behavior in an isolated profile. A previous native smoke needed X11 after a Wayland surface/buffer crash; no general Wayland fix is claimed. |
| Checkpoint restore | Disposable repo in desktop/VS Code and paired phone; preserve existing uncommitted edits. Limited/excluded files are not protected; overlapping/incomplete tasks are review-only. |
| Browser context | Real local dev server, element/error/screenshot attachment and reviewed send to a selected provider. Preview is an external isolated Chrome window. |
| MCP | Authenticate a trusted test server and exercise a supported form with installed provider versions. Fake-process tests do not establish OAuth acceptance. |
| Inline suggestions | Actual Claude model quality/latency and Tab/Escape behavior. Other completion providers and predictive cross-file editing are not implemented. |
| Providers | Rerun full native live smoke after the Codex usage limit resets; authenticated Gemini model requests remain untested. Native Gemini history/import/steering and tool-free enhancement remain unsupported. |
| Executor deployment | Select a Linux host, checkout, provider logins and bot. Prove routine/approval/delivery across restart and laptop-off operation. No external server is currently deployed by this work. |
| Recovery | Physical host kill/restart, native installed desktop/extension and real paired Telegram `/queue` checks. Follow [recovery acceptance](recovery.md). |
| Accessibility | Actual assistive technology, keyboard use and reduced-motion/device checks beyond automated browser assertions. |
| Remote CI/publication | Obtain the authoritative repository URL, run configured workflows and retain artifacts. Push requires the user's confirmation; protected branches and no-merge rules remain in force. |

Basic Telegram text, voice input and repaired connectivity were previously user-confirmed. Do not infer the remaining scenarios passed from that confirmation. Automated tests exercise controlled providers/transport; hardware and account quality remain separate.

## Maintenance and release boundaries

Keep dependency reports and source guards current using [development checks](../development/README.md). The packaging-glob mitigation/exception expires **18 December 2026** if the advisory is still reported; inspect the current audit rather than repeating an old vulnerability count. Restore/profile-recovery instructions belong in the development guide.

Record date, source/release version, OS, provider/CLI version, check, result and artifact path. Omit credentials, active pairing codes and private transcript contents. Historical `.tmp` logs are local evidence and may not exist in another checkout. Packages remain unsigned unless a later release explicitly records signing. Do not mark a feature deployed because an archive exists.
