# Jarvis/Yonder verification

Observed on 3 December 2026 on this laptop with Yonder `1.30.0+20261124112721.g28eefd7449` and Jarvis source 0.14.0, on the separate `FT-jarvis-yonder-acp-HA` branch. This bridge is excluded from the Autopilot checkpoint merged into `devel`.

## Changes completed after takeover

The inherited ACP implementation and custom Yonder configuration were already present. The resumed work fixed two integration issues: provider adapters were shared between threads in the same folder, and completed turns did not publish the state updates Yonder uses for hub listings and CLI completion. Each thread now owns its adapters; Yonder receives running/approval/idle updates, titles and separate reply IDs.

The bridge was rebuilt and installed into `~/.local/lib/jarvis-acp`, and the local `yonder-hub` user service was restarted. Its installed `acp.cjs` SHA-256 matches the tested build: `1f0b76d6778df2bd2d4b7e6a13dd3c1b39f693b6b4b13d716addd88300abd2b7`. The existing editor settings, keyring token, SSH aliases and service launch arguments were preserved. No SSH machines were changed.

## Observed checks

| Check | Result |
| --- | --- |
| `npm run check` | Passed typechecking, all 502 unit tests and build. Includes five ACP tests. |
| Concurrent-thread regression | The added test fails when adapters are keyed by folder, then passes with adapters keyed by session. |
| Scripted ACP flow | Streaming, prompt enhancement, one-time approvals, mode ceiling, provider switching, restart/list/replay, cancellation, thread isolation and Yonder state/title/reply IDs passed. |
| Interrupted Claude approval | Approved only `Write hello.txt` in `/tmp/jarvis-hub.3wc4`; the file contains `hi from jarvis`. Claude then reported its five-hour account limit, so successful final completion was not established. The test turn was cancelled. |
| Real Codex through Jarvis and the hub | Returned `JARVIS_HUB_OK`; hub listing showed title, answer and idle state. |
| Hub restart and native Codex continuation | Restarted the service after test threads were idle; reopened the same Jarvis thread and Codex native conversation; it recalled `JARVIS_HUB_OK`. Provider and enhancement settings persisted. |
| Real Gemini through Jarvis and the hub | Returned `JARVIS_GEMINI_OK`; hub listing showed idle state. |
| Dispatch | Correctly reported the matching Jarvis thread's latest reply as `JARVIS_HUB_OK` and its state as idle. |
| Listener and token (initial bridge check) | Service active; listener at `100.83.195.54:7766`; invalid-token WebSocket request returned HTTP 401. HTTPS was subsequently enabled as recorded below. |

The live Codex and Gemini marker tests disabled enhancement to isolate execution from Claude's quota. The interrupted thread's saved log contains a successful earlier Claude enhancement, but this task did not rerun successful live enhancement after the account limit. Automated enhancement checks passed.

Local evidence: `.tmp/yonder-final-check.log`, `.tmp/yonder-regression-before.log`, `.tmp/yonder-live-cancel.log`, `.tmp/yonder-live-codex.log`, `.tmp/yonder-live-gemini.log`, `.tmp/yonder-live-resume.log` and `.tmp/yonder-live-dispatch.log`. Generated logs are not committed and may not exist in another checkout.

## HTTPS activation

After the user enabled HTTPS Certificates in the tailnet console, local configuration was applied on 3 December 2026:

- Issued a certificate for `loq.tail39a90f.ts.net`, expiring **3 March 2027 at 19:34:48 UTC**.
- Created the private `~/.config/yonder/dispatch-tls` directory (0700), with user-owned `cert.pem`, `key.pem` and a separate `pairing-code` (0600). Secret contents were omitted from logs and repository files.
- Added `~/.config/systemd/user/yonder-hub.service.d/dispatch-https.conf`, preserving the existing base service, hub address and Codex Dispatch launcher. The override adds the HTTPS listener on `100.83.195.54:8443`, origin `https://loq.tail39a90f.ts.net:8443` and TLS directory.
- Validated the systemd configuration, confirmed all hub threads were idle, reloaded user units and restarted the service. It remains active; both ports 7766 and 8443 bind only to this laptop's Tailscale IP. Saved threads remained listed and a Jarvis status command succeeded after restart.

Local HTTPS integration checks used Python's default certificate trust and hostname verification: TLS 1.3 succeeded; `/dispatch` returned 200; unauthenticated thread listing and an incorrect pairing code returned 401; an incorrect pairing origin returned 403; correct pairing returned 204 with Secure/HttpOnly/SameSite=Strict cookie flags; authenticated thread listing returned 200. Private file ownership and modes passed. The pairing cookie remained in the Python client's memory only. Sanitized results are in `.tmp/yonder-https-verification.json`.

## Enhanced turns for each provider through the hub

Observed on 14 and 15 December 2026 on this laptop with Yonder `1.30.0` (`28eefd7449`), the hub service at `100.83.195.54:7766` (machine `loq`) and the installed bridge `~/.local/lib/jarvis-acp/acp.cjs` (SHA-256 `41377b9bf07a5e007e8dffbe0e3d6f59c5d775580db20e0b52e10a2b7090fe48`, installed 12 December 2026). Provider CLIs: Claude Code 2.1.332, Codex 0.165.0, Antigravity `agy` 1.5.31. The Jarvis server started with `--agent claude --enhance auto`, so enhancement used Claude (sonnet) for all three turns. These are the first live turns for every provider with enhancement on; the 3 December Codex and Gemini checks ran with enhancement off.

Each turn opened a new Jarvis thread through the hub. For Codex and Antigravity, the thread was first switched with `/agent`, then sent the marker request:

```bash
Y=/usr/lib/yonder/libexec/yonder-editor; H=100.83.195.54:7766
CWD=/home/mostafahakam/Desktop/Personal/Jarvis
# Claude (the default provider):
$Y hub run --hub $H --machine loq --agent jarvis --cwd "$CWD" "please reply with only the exact token JARVIS_CLAUDE_OK and do not run any tools or read any files"
# Codex or Antigravity:
$Y hub run --hub $H --machine loq --agent jarvis --cwd "$CWD" "/agent codex"   # or "/agent antigravity"
$Y hub send --hub $H <session> "please reply with only the exact token JARVIS_CODEX_OK and do not run any tools or read any files"
$Y hub list --hub $H
```

| Provider | Date | Hub session | Result |
| --- | --- | --- | --- |
| Claude | 14 December 2026 | `f6433fdd` | Enhanced by Claude (sonnet); replied `JARVIS_CLAUDE_OK`; thread idle. |
| Antigravity | 14 December 2026 | `76c2e166` | Switched with `/agent antigravity`; enhanced by Claude (sonnet); replied `JARVIS_ANTIGRAVITY_OK`; thread idle. |
| Codex | 15 December 2026 | `f8b89c31` | Switched with `/agent codex`; enhanced by Claude (sonnet); streamed `JARVIS_CODEX_OK`; `hub list` showed the title and idle state. |

Each hub session log (`~/.local/share/yonder/hub/logs/<session>.jsonl`) shows a `Jarvis enhanced the request (Claude · sonnet)` thought, followed by the reply and an idle state update. Session state is in `~/.local/share/jarvis-acp/sessions.json`.

A later Claude thread on 14 December (`3c91344c`) ran into the account's five-hour limit. Enhancement reported `Could not enhance the request, so it was sent as written`, and the turn ended idle with the provider's limit message. This confirms the documented fallback. It also means that when Claude's quota is exhausted, Codex and Antigravity turns still run but without enhancement, unless `--enhance-with same` or `/enhance off` is used.

These checks used marker prompts only: no tools, approvals or file edits. Account switching, shared history and permission levels in the desktop integration remain open.

## Remaining boundaries

HTTPS and HTTP pairing are verified from the laptop. Actual phone-browser pairing, microphone/voice and phone-to-laptop network-policy acceptance remain unverified. Renew the certificate before expiry and restart the hub when idle, following the [Yonder HTTPS guide](../guides/yonder.md#enable-https-for-phone-dispatch). No SSH machines or shared tailnet policy were changed.

Hosted CI for the Autopilot checkpoint is failing separately, as recorded in the [checkpoint record](autopilot-checkpoint.md). This local bridge verification does not establish passing Linux/Windows GitHub Actions or a new desktop/extension installation.

## Local source build and replacement, 17 December 2026

The isolated source checkout is `/home/mostafahakam/Desktop/Personal/yonder-src/yonder`, remote `https://github.com/aabdlwahab/yonder.git`. A fresh `safe-git fetch origin main` confirmed `HEAD` and `origin/main` both at `5e60370175d8654bf52995036482eb20d6b439eb`; source status was clean. Discovery used the existing repository guide, local memory locations, installed apt metadata and `/etc/apt/sources.list.d/yonder.sources`.

The inherited `script/build-linux-docker local` build finished successfully, with Cargo capped to two jobs via the isolated Cargo configuration. It produced the release editor/CLI, headless machine binary, tarball and `.deb`. The first Docker image attempt failed at apt dependency installation; the subsequent image and application build succeeded. This continuation verified the output and installed the local `.deb`, then restarted the hub only after checking all listed threads idle.

| Check | Observed result in this continuation |
| --- | --- |
| `sudo -n dpkg -i .../yonder_1.30.0+20261216203317.g5e60370175_amd64.deb` | Passed; replaced `1.30.0+20261124112721.g28eefd7449` |
| `dpkg-query -W yonder` and `/usr/bin/yonder --version` | Installed package `1.30.0+20261216203317.g5e60370175`; CLI reports full commit `5e60370175d8654bf52995036482eb20d6b439eb` |
| Hub restart and executable identity | Active; `/proc/<MainPID>/exe` SHA-256 matches installed editor: `00843fb72cada3964826ec90762472394d146cdd2a7a9c5bc290c3eaaabf807b` |
| `yonder-editor hub list --hub 100.83.195.54:7766` before and after restart | All 12 session entries preserved, idle |
| Trusted HTTPS `GET /dispatch` | HTTP 200 at the configured hostname on port 8443 |
| `yonder-editor hub send --hub 100.83.195.54:7766 dc489714 /jarvis` | Returned `Jarvis 1.1.0: Claude, mode Ask first, enhancement on, no conversation yet.` No provider turn or file tools invoked |
| Network-disabled container `script/linux-smoke-test` using built archive | Process exited 0 and editor window appeared; screenshots were black, so rendering is unverified |
| Full Rust tests, provider turns, SSH machines and real phone/push/voice | Not run in this continuation; existing evidence above remains historical |

Package SHA-256: `dc222653aa64c162afadb72063dbb28cbda68d42691e25a27ed91ba0e048aaac`. Local evidence lives under `/home/mostafahakam/Desktop/Personal/yonder-src/logs/`: `build-outer-2.log`, `install.log`, `install-verification.json`, `bridge-status-after.log`, `smoke.log` and `SHA256SUMS`; full compiler output is `~/.cache/yonder-linux/build.log`. A pre-install binary backup is `/home/mostafahakam/Desktop/Personal/yonder-src/installed-backup-20261217/yonder-before.tar.gz`.

No always-on remote runner was provisioned. The hub still runs on this laptop; closing it does not establish continued execution. The [comparison](../product/jarvis-yonder-comparison.md) and [strategy](../product/continuity-server-strategy.md) separate current implementation from those deployment and acceptance steps.

## Handoff brief on `/agent`, 17 and 18 December 2026

The bridge built from the working tree (`acp.cjs` SHA-256 `c69237c894824fe59782fa7a3af488bb6338af63859dc31cefdef032692ac0ad`) was installed into `~/.local/lib/jarvis-acp`. The `yonder-hub` service was restarted after all 12 listed threads were idle; the hub log shows it starting the Jarvis agent after the install. All turns ran in hub session `081b49c4` on machine `loq`:

| Step | Observed |
| --- | --- |
| Claude marker turn | Replied `JARVIS_BRIEF_SOURCE_7Q` |
| `/agent codex` | "Switched to Codex. It starts a new conversation and receives a handoff brief of the messages above with your next request (≈119 tokens)." The thread's saved state held a 473-character brief built from Claude's saved history, and no conversation |
| `/enhance off`, then a question only the brief answers | 17 December: Codex usage limit; the turn failed and the brief stayed saved. The Codex session file contained the handoff header, the Claude token and the "The user's new message:" separator |
| Same question, 18 December | Codex replied `JARVIS_BRIEF_SOURCE_7Q`; the saved brief was cleared after the turn completed |

The brief was sent with both the failed and the successful turn, as designed: it is kept until a turn completes. Enhancement was turned off for the question so the enhancer, which does not see the brief, could not rewrite it. No hub errors were logged.

## Read-only Autopilot status with `/autopilot`, 18 December 2026

Automated evidence: `npm run typecheck`, `npm test` (751 tests) and `npm run build` passed on the branch. The tests cover the status built from a pane snapshot (bounded, without standing instructions, logs or roadmap text), the recorded version 1 fixture `apps/desktop/src/remote/fixtures/autopilot-status-v1.json`, newer, older and damaged formats, a real owner socket answering while its host is busy without handing over Telegram or changing Autopilot records, a crashed owner, a host without the status action, and `/autopilot`, `/autopilot <name>`, `/autopilot show <name>` and a refused `/autopilot stop <name>` in an ACP thread with no provider turn.

The built `acp.cjs`, driven over stdio with an empty `HOME`, advertised `agent,enhance,jarvis,autopilot`, answered `/autopilot` with "No Jarvis host on this machine holds the Telegram connection, so no Autopilot is running here." and refused `/autopilot stop j7`, both ending the turn without a provider.

Not yet observed: the bridge installed into `~/.local/lib/jarvis-acp` reading a real desktop, VS Code or executor host built with the status action, and the command from Dispatch on the phone. A host installed before this change answers that it does not offer the status. These checks belong to the J7 gate.

## Answering an Autopilot decision with `/autopilot decide`, 18 December 2026

Automated evidence: `npm run typecheck`, `npm test` (756 tests) and `npm run build` passed on the branch. The tests cover a bridge answer leaving the Autopilot record exactly as a Telegram button tap does (timestamps aside), the question's buttons retired with the outcome, a repeated answer, an answer after a tap, an unknown id, an option the gate does not offer, another paired owner and the phone check all refused without changing anything, a real owner socket answering while its host is busy without handing over Telegram, a request with the wrong secret denied, a host without the `decide` action reported as an older build, and `/autopilot decide` in an ACP thread with no provider turn.

The built bridge, driven over stdio with an empty `HOME`, advertised `/autopilot` as "Show running Autopilots and the decisions they wait for; answer one with decide <id> <option>.", answered `/autopilot decide 1a2b3c4d done` with "No Jarvis host on this machine holds the Telegram connection, so there is no Autopilot decision to answer here.", answered a malformed `/autopilot decide 1a2b3c4d` with its usage, and still refused `/autopilot stop j7`, each ending the turn without a provider.

Not yet observed: an installed host built with the `decide` action answering a real gate sent from Dispatch on the phone, and its Telegram message showing the answer. These checks belong to the J7 gate.

## `/autopilot` against the installed host, 18 December 2026

`npm run install:local` installed the bridge built from the combined branches (`acp.cjs` SHA-256 `d45c0a48573bac76972a6958a68bd0c6a334d41ccac248ce1d4e2e8dc74c3992`) and the VS Code extension (`dist/extension.cjs` SHA-256 `e7ffafc326e3c13a806a9988d4a03177410625b02af7d0545f520daba739f1dc`), and restarted `yonder-hub` after its 13 threads were idle. Through the hub, in session `081b49c4`:

| Command | Reply |
| --- | --- |
| `/jarvis` | `Jarvis 1.1.0: Codex, mode Ask first, enhancement off, conversation 01a28435-…` (the thread kept its Codex conversation across the reinstall) |
| `/autopilot` | `Could not read Autopilot status. VS Code: HIVE does not offer Autopilot status. It may be an older Jarvis build: update it and reload.` |
| `/autopilot decide d-x done` | `Not answered. VS Code: HIVE did not accept the answer. It may be an older Jarvis build …` |
| `/autopilot stop j7` | Refused, pointing at Telegram and the Autopilot pane |

The bridge found the real host that holds Telegram (a VS Code window) over the owner socket. That window still ran the extension loaded before the install, so it answered as an older build, as designed. Live status and answers need that window reloaded; the J7 gate then answers one real gate from Dispatch.

## Autopilot notices in a Jarvis thread, 18 December 2026

Automated evidence: `npm run check` passed on the branch (817 tests). The tests drive the bridge over stdio with a scripted host and a client that holds approval requests: `/autopilot notify here` chooses the thread and is kept in `notices.json`; a two-option gate is asked with the approval buttons (Approve once is the first option, Reject the second, and the question ends with that mapping) while a three-option mission step is posted as text with its `/autopilot decide` line; a stopped Autopilot is not announced and no other thread receives anything; one question asks at a time and the next follows its answer; a phone answer goes to the host's decide path; a stale answer refused by the host is reported and not asked again; with no host nothing is withdrawn; a question answered elsewhere is cancelled with `$/cancel_request` by its request id and marked "no longer waiting", and a late answer to it never reaches the host; a decision answered from the thread is not marked as answered elsewhere; `/autopilot notify off` withdraws the waiting question and stops notices; a turn running in the thread holds notices until it ends; and no provider turn runs. The host and Telegram code are unchanged.

The built `acp.cjs` (SHA-256 `5f519f3546d49d2934862504b794d1e0f12a20c0af6a1852264c80fa032d494e`), driven over stdio with an empty `HOME`, advertised `/autopilot` with the hint `name | decide <id> <option> | notify here|off`, answered `/autopilot notify` as off, `/autopilot notify here` by writing `notices.json` with the thread, `/autopilot` with no host, and `/autopilot notify off`, sending no approval request and starting no provider.

Yonder behavior relied on, read from Yonder `5e60370175` (`crates/yonder_hub/src/relay.rs`): the hub accepts an agent's `session/request_permission` between turns, sets the thread to waiting and sends an Approval push; Dispatch answers only the `allow_once` and `reject_once` options; an agent's `$/cancel_request` removes the waiting request; one bridge process serves all Jarvis threads on a machine and lives while a client keeps it open.

Not yet observed: a notice on the phone through an installed bridge and a host built with the status action (the window that holds Telegram runs an older build), the push itself, and the `jarvis-notices` keep-alive service. These belong to the J7 gate.

