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
