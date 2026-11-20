# Jobs, delivery and missions: verification record (0.12.0)

20 November 2026, Linux (Ubuntu), Node 24.16.0. Behavior is documented in the [jobs guide](../guides/jobs.md) and the [missions guide](../guides/missions.md). Automated tests use fake Telegram adapters, fake provider sessions, a loopback SMTP server and disposable state; they are not real phone, mailbox or server acceptance.

## Automated evidence

| Check | Result |
| --- | --- |
| `npm run verify:ci` | Passed: typecheck, **422 unit tests**, three builds, dependency audit (no advisories), source guard self-test, dependency compatibility, 8 browser UI cases (chat and workspace, both apps, both themes), VSIX packaging. |
| Schedules (`schedule.test.ts`) | Daily/weekday/weekly/monthly/once rules in explicit zones; New York spring-forward gap (02:30 runs 03:30) and fall-back repeat (runs once); monthly clamping; invalid input; missed-slot counting; quiet windows across midnight. |
| Jobs (`routines.test.ts`) | Calendar first slot, skip and once catch-up with recorded reasons (asleep, mission running), one-time jobs, change-aware and failure-only reports, fair selection between due jobs, restart interruption without rerun, migration of 0.11 interval routines and undelivered reports, digest of queued reports, owner isolation, uncertain retries labelled as possible duplicates, six-attempt failure and manual retry with receipt, week-long blocked expiry, immediate rejection, no idle state writes. |
| SMTP (`email.test.ts`) | AUTH PLAIN, UTF-8 subject/body encoding, server receipt, STARTTLS required off loopback, refusals versus uncertain drops after DATA, password (plain and base64) never in errors, header/recipient injection refused, DNS names not treated as loopback. |
| Missions (`missions.test.ts`) | Read-only planning in Ask mode, approval gate with stale-ID refusal, verified steps with capsule hand-over, one repair with failure output, blocked agents, checkpoints, unverified claims, provider switch keeping objective and results, restart/host-stop/abort during a step or its verification (no rerun, report sent), budget extension, revoked repository, plan validation, real `runCommand` time limit and `JARVIS_*` removal. |
| Controller (`controller.test.ts`) | Through the Telegram command path: `/routine create … weekdays@08:00@UTC`, `/routine notify`, `/agenda`, `/email` without SMTP, `/mission new`, plan buttons (stranger refused, owner approves), verified step with a real child process, outcome report delivered, `/decisions` empty afterwards, dialog snapshot. |
| Agents (`env.test.ts`) | Provider CLIs no longer inherit `JARVIS_*` variables (Telegram token, SMTP URL). |
| Native smoke | `npm run test:desktop` passed in an isolated profile. `node scripts/vscode-test.mjs` passed in an isolated VS Code profile, including live Claude and Codex answers. |
| Executor | `npm run test:executor` passed (archive CLI, safe service generation, missing-token refusal, no packaged profile data). |
| Review | An independent code review of the new modules found ten issues (credential echo on SMTP LOGIN failure, three mission interruption paths, startup decision announcements, agent environment secrets and smaller outbox/SMTP items); all were fixed with regression tests above. |

## Installation and deployment

- Desktop `jarvis_0.12.0_amd64.deb` installed (`dpkg -l` reports 0.12.0); installed `main.cjs` and `webview.js` match the build hashes. The window that was already running was not restarted, so it still runs 0.11.2 until you quit and reopen it. 0.11.2 keeps queued requests only in memory, so finish or copy queued work first.
- VS Code extension `saycraft-local.saycraft-vscode@0.12.0` installed from `jarvis-0.12.0.vsix`; installed bundles match the build. Reload VS Code windows when idle.
- Executor 0.12.0 extracted to `~/.local/opt/jarvis-executor/0.12.0` (symlink `current`), private environment template at `~/.config/jarvis-executor/telegram.env` (mode 600, no secrets), user unit `jarvis-executor.service` generated and registered but **disabled**. It targets this laptop, not an always-on server, and needs a dedicated bot token before `systemctl --user enable --now jarvis-executor`. The deployed binary reports 0.12.0 and refuses to start without a token.
- AppImage and Windows ZIP were also built (unsigned). No Git remote exists, so nothing was pushed.

## Still required

- A real timed job on a running host: daily slot, quiet-hour digest, Telegram delivery and restart across the due time.
- A real SMTP provider: `/email add`, verify, test send, STARTTLS on port 587 and implicit TLS on 465, and a delivery failure decision.
- A real mission on a disposable repository with each provider, including a checkpoint and a failed check answered from the phone.
- Laptop-off operation on a chosen always-on host with its own bot.
