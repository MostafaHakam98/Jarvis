# Verification and outstanding acceptance

Updated 3 December 2026. This register replaces the superseded 0.9.x component grades and completed implementation narratives. Source implementation, automated evidence, installed payloads and real device/account acceptance are separate facts.

## Baseline and current change

Version 0.14.0 (Autopilot) is packaged and installed as the VS Code extension; the desktop app remains 0.13.1 until it is repackaged. Version 0.13.1 was the previous desktop and extension release. It adds the Catch-up handoff timeline, Mark done, a drag-and-drop Board and a cross-project Handoffs view, and fixes handoffs being lost in long or continued conversations. 0.13.0 added Catch-up (a toolbar-toggled review across followed projects) and Markdown task receipts, plus provider and speech memory fixes; its [verification record](catch-up.md) lists the automated, native-smoke and installation evidence. 0.12.0 added durable queue recovery, calendar jobs with a durable Telegram/email outbox, and single-executor mission control ([record](jobs-missions.md), [queue recovery](recovery.md)). Running windows were not restarted. The executor is staged on this laptop with its service disabled; no always-on server is deployed.

Automated tests do not imply a real Telegram bot, SMTP account, server deployment, normal app reload or remote pipeline. The only Git remote is GitHub; the Autopilot checkpoint is now published on `devel`, with hosted CI failures recorded in its [checkpoint record](autopilot-checkpoint.md).

## Open acceptance gates

| Area | Evidence still required / next action |
| --- | --- |
| Catch-up | Three to five real reviews of your active projects (time to next action, unsupported claims, missed changes, noise); in VS Code, confirm a resume draft reaches another project's new window. |
| Telegram voice policy | Mixed Arabic/English, Send/Cancel, duration limits and text responsiveness during first-use speech preparation. Former plan items **2.4/2.5** remain open. |
| Voice replies/approvals | Real phone playback, text/voice policy behavior and spoken descriptions of approvals (former **3.2/3.4**). Buttons remain the phone approval mechanism; voice “yes/no” recognition is not enabled. |
| Local notifications/reminders/media | Run [phone checks 26–29](telegram.md#local-notifications-reminders-attachments-and-formatting): delivery, local approval routing, reminder timing, photos/text and long formatted reports. |
| Timed jobs | Real calendar-slot reports, quiet-hour digest, approval routing, outage catch-up and service restart across a due time (former **4.9**). Automated outbox tests are not delivery acceptance. |
| Email reports | Real SMTP provider on 465 and 587 (STARTTLS), address verification, test send and a failed/uncertain delivery decision. |
| Missions | Real provider plan, approval, checkpoint and failed-check decision from the phone on a disposable repository, for each provider. |
| Autopilot | Real-provider run (3 December 2026, `scripts/autopilot-live.ts`): with your Claude and Codex logins on a throwaway repository, Claude planned and implemented two roadmap items unattended, Jarvis verified each with `npm test`, Codex reviewed and approved each, both were committed on a feature branch, a gate opened by its check, the M1 section of the roadmap file was ticked, and the endpoint check passed (3 minutes, 6 real turns, none failed). Two earlier attempts found and fixed a stall: background turns were clamped below unattended mode, so Claude's command approvals had nobody to answer them. Automated: engine tests with the real mission engine and scripted providers (hands-off run to endpoint, gates with checks, ask/stop rules with timeouts, roadmap-file sync and proposals, quota fallback, review and endpoint fix loops, readiness), browser tests of the pane in both themes, and the desktop smoke opening the pane through the real host. Still required: Telegram phone checks from the pane (Test my phone, a gate and a timeout answered on the phone), a real multi-day run on a disposable repository per provider, a real phone answering gates, decisions and timeouts, a real usage-limit switch, and per-item commits reviewed by you. |
| Away | Paired-phone start/changed summaries, approval visibility, power/lid/suspend and reconnect behavior. |
| Background/login/host handoff | Real close-to-tray, login startup, idle handoff, shutdown/sleep and notifications; former **4.3/4.6/4.7** remain open where platform checks were pending. Follow [background checks](background.md). |
| Windows | Native installer selections, provider sign-in/real turns, microphone/playback, tray, ownership pipes, login and sleep/wake. Wine/package checks cannot replace this. Follow [Windows setup](../guides/windows.md). |
| Linux Wayland | Reproduce compositor behavior in an isolated profile. A previous native smoke needed X11 after a Wayland surface/buffer crash; no general Wayland fix is claimed. |
| Checkpoint restore | Disposable repo in desktop/VS Code and paired phone; preserve existing uncommitted edits. Limited/excluded files are not protected; overlapping/incomplete tasks are review-only. |
| Browser context | Real local dev server, element/error/screenshot attachment and reviewed send to a selected provider. Preview is an external isolated Chrome window. |
| MCP | Authenticate a trusted test server and exercise a supported form with installed provider versions. Fake-process tests do not establish OAuth acceptance. |
| Inline suggestions | Actual Claude model quality/latency and Tab/Escape behavior. Other completion providers and predictive cross-file editing are not implemented. |
| Providers | The 0.13.1 VS Code and installed-desktop native smokes received live Claude and Codex answers. Authenticated Gemini returned a marker through the Jarvis/Yonder bridge on 3 December; native desktop/extension Gemini scenarios remain separately unverified. Native Gemini history/import/steering and tool-free enhancement remain unsupported. |
| Yonder ACP bridge | [Verification record](yonder.md): 502 unit tests, build, live Codex/Gemini replies, a Claude file approval, hub restart/native Codex continuation and Dispatch inspection passed. Claude final completion hit its account limit. HTTPS is now active with local certificate-trust, pairing and authenticated-API checks passing. Actual phone browser pairing, connectivity and microphone/voice remain unverified; [setup and renewal instructions](../guides/yonder.md#enable-https-for-phone-dispatch). |
| Executor deployment | Select an always-on Linux host, checkout, provider logins and a dedicated bot. Prove job/mission/approval/delivery across restart and laptop-off operation. 0.13.1 is staged on this laptop with its service disabled and no token; no external server is deployed. |
| Recovery | Physical host kill/restart, native installed desktop/extension and real paired Telegram `/queue` checks. Follow [recovery acceptance](recovery.md). |
| Accessibility | Actual assistive technology, keyboard use and reduced-motion/device checks beyond automated browser assertions. |
| Remote CI/publication | Autopilot `743724d` was merged into `devel` as `7635ccb` via PR #2 with explicit user authorization. Hosted Linux CI fails on missing `safe-git`; Windows setup testing fails on missing `Get-FileHash`. Fix and rerun these checks before claiming a passing hosted release. Future publication remains subject to the user's Git rules. |

Basic Telegram text, voice input and repaired connectivity were previously user-confirmed. Do not infer the remaining scenarios passed from that confirmation. Automated tests exercise controlled providers/transport; hardware and account quality remain separate.

## Maintenance and release boundaries

The [Autopilot 0.14.0 checkpoint record](autopilot-checkpoint.md) separates the release checkpoint's observed automated and packaging checks from the remaining live and remote checks.

Keep dependency reports and source guards current using [development checks](../development/README.md). The packaging-glob mitigation/exception expires **18 December 2026** if the advisory is still reported; inspect the current audit rather than repeating an old vulnerability count. Restore/profile-recovery instructions belong in the development guide.

Record date, source/release version, OS, provider/CLI version, check, result and artifact path. Omit credentials, active pairing codes and private transcript contents. Historical `.tmp` logs are local evidence and may not exist in another checkout. Packages remain unsigned unless a later release explicitly records signing. Do not mark a feature deployed because an archive exists.
