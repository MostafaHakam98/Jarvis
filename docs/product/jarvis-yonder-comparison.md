# Jarvis and Yonder: where each stands, and what to do with both

Written 17 December 2026. The comparison reads the source, not the READMEs. Versions:

- **Jarvis** 1.1.0 at `c096747` on `devel`, including the merged dashboard work. The only untracked files at takeover were this analysis and the strategy document.
- **Yonder** `main` at `5e60370` (16 December 2026). Freshly fetched `origin/main` still matches this commit. The previous installed build was `28eefd7449` (24 November 2026). Thirteen Yonder commits landed in between: an activity bar, the Egyptian Arabic reply explainer, apt publishing and fixes.

The direction this feeds into is in the [continuity server strategy](continuity-server-strategy.md).

## What each one is

**Jarvis** is an orchestration layer around provider CLIs (Claude, Codex, Antigravity). It is written in TypeScript and runs in four hosts: a VS Code extension, an Electron desktop app, a Chrome side panel and a headless executor. Its strength is deciding *what* work runs and under what authority: Autopilot, missions, scheduled jobs, a decision queue, prompt enhancement, account failover and Telegram control. The engine lives in `apps/vscode/src` and the other hosts import it through relative paths. There is no separate core package yet.

**Yonder** is a native code editor, a Rust fork of Zed. Its strength is *where* work runs and who can watch it. The editor runs on the laptop, while projects, terminals and agents run on your machines over SSH. A hub daemon (`yonder hub serve`) owns agent sessions. They can continue when the client laptop closes if the hub and execution machine remain awake elsewhere. This laptop currently hosts its own hub, so closing this laptop still stops local work. Several clients (editor, CLI, phone page) attach to the same session. The README is out of date: the hub, phone Dispatch, Web Push and agent accounts are all implemented, but the README omits them or lists them as plans.

**They already meet.** Jarvis ships a stdio ACP bridge (`apps/executor/src/acp.ts`) that Yonder's hub runs as a custom agent. Live turns for Claude, Codex and Antigravity through the hub, with enhancement on, are recorded in the [Yonder verification](../verification/yonder.md).

## Feature comparison

Status tags: **Yes** means an implementation was found, **Partial** means a library or slice is not wired end to end, and **No** means no implementation was found in the inspected paths. These tags do not establish test execution or deployment. "Unverified" means the [verification register](../verification/README.md) still lacks a real-device or real-account check. Source anchors and verification limits follow the table.

| Capability | Jarvis 1.1.0 | Yonder `5e60370` |
| --- | --- | --- |
| Kind of product | Agent orchestration across VS Code, desktop, Chrome and a headless executor | Native code editor (Zed fork) plus a headless hub daemon |
| Code editor | No; uses VS Code | Yes; full Zed editor |
| Work on other machines over SSH | No; approved local repositories only | Yes; Fleet panel, pre-warmed SSH, remote server, "Make Hub" installer over SSH |
| Agent providers | Claude, Codex and Antigravity through Jarvis's own adapters | Any ACP agent: Claude ACP, Codex, Gemini, custom agents (including the Jarvis bridge) |
| Prompt enhancement | Yes (`refine.ts`, off/auto/review) | Only through the Jarvis bridge |
| Several logins per provider | Yes, for every provider (`agents/accounts.ts`) | Yes for Claude only (`claude-acp@<name>` with its own `CLAUDE_CONFIG_DIR`) |
| Usage-limit failover | Yes; same provider's other login first, then the next provider (`agents/failover.ts`) | No |
| Switch provider mid-thread and keep context | Yes; handoff brief capped at 6,000 characters (roughly 1,500 estimated tokens). The ACP bridge's `/agent` now sends the same brief with the next request (added 17 December 2026) | Yes; hub relay switch (`yonder/switchFrom`) carries context; Claude JSONL copied between accounts |
| Session host that outlives the laptop | Partial; the executor exists (one folder, Telegram only, no listener) but no always-on deployment is verified | Yes as a capability; hub service with saved sessions/logs, local or SSH agents. Requires an always-on hub and runner; current hub is on this laptop |
| Several clients on one live session | No; one host owns the session (owner lock) | Yes; updates fan out to all clients, history is replayed once, the first approval answer wins and an approval waits while nobody is attached |
| Resume on another laptop | No; manual chat export/import only | Yes; any Yonder pointed at the same hub (over the tailnet) |
| Phone access | Yes; Telegram bot (long polling): commands, button approvals, voice notes, photos, files. Unverified on the phone | Yes; Dispatch installable web app over HTTPS on the tailnet: list, read, reply, approve and start threads. Unverified on the phone |
| Phone voice | Telegram voice notes transcribed (OpenAI or local Whisper), spoken replies | Real-time voice call to Dispatch (Codex real-time); the hub checks spoken consent before approvals |
| Notifications | Telegram messages, SMTP email outbox with receipts | Web Push (VAPID) on approvals, long turns and crashes |
| WhatsApp | No (research gate only) | No |
| Autopilot: roadmap to endpoint | Yes (`remote/autopilot.ts`). One real run recorded. J3 to J6 remain unchecked in the roadmap | No |
| Missions: plan, verify, capsule | Yes | No |
| Scheduled jobs, routines, outbox, email | Yes. Real calendar delivery and SMTP unverified | No |
| Catch-up across projects | Yes (`catchup/*`) | Partial; Fleet inbox of active threads |
| Decision queue | Yes (`/decisions`, Telegram buttons, dialog) | Partial; pending tool approvals only |
| Personal memory vault | Partial; `catchup/memory.ts` library exists but nothing imports it | No |
| Guest agents in a thread, fork to worktree | No | Yes (`guests.rs`, `forward.rs`) |
| Reply explainer | No | Yes; Egyptian Arabic explainer (`explain.rs`, model `gpt-6-luna` unless `YONDER_EXPLAIN_MODEL` is set) |
| Code checkpoints | Yes (`checkpoints.ts`); restore unverified | Zed's own agent edit review (not assessed here) |
| Authority model | Approved repositories, remote mode ceiling (ask/auto), unattended refusals (no push/merge/publish), Telegram pairing | Shared hub token, Dispatch pairing code with a Secure/HttpOnly cookie, spoken-consent checks. No per-repository approval |
| Network exposure | None; outbound polling only | WebSocket on 7766 (`ws://`, token in the URL query, relies on Tailscale for encryption) and HTTPS on 8443, both bound to the tailnet IP |
| Cloud dependencies | Telegram Bot API, provider APIs | Providers, ACP registry/agent downloads, and push services when enabled; current deployment uses Tailscale |
| Secrets | Electron `safeStorage` (rejects plain-text fallback), VS Code SecretStorage, environment only for the executor | Keychain/Secret Service for the hub token; private files for TLS and pairing |
| Automated tests | Unit tests beside source plus browser UI tests; not rerun for this documentation task | Rust tests in relay, consent, push, authentication and account paths; no full Rust suite run here. Phone JavaScript and SSH execution need integration acceptance |
| Stack and distribution | TypeScript, Node 22, Electron; VSIX, desktop packages, executor package | Rust/GPUI with a JavaScript phone page; signed apt repository, `.deb`, macOS app |
| Ownership | This repository | Third party: `github.com/aabdlwahab/yonder`, which tracks upstream Zed |

The ACP bridge currently exposes chat, enhancement, modes, tool approval and native resume. It does not expose all the Jarvis features in the table: Autopilot, missions, jobs, failover and account controls need explicit bridge/host integration. Keeping both installed does not make those capabilities available automatically in Yonder.

## Where each one stands

**Jarvis** has the deeper *orchestration*: authority rules, Autopilot, missions, jobs, failover and enhancement, with broad unit and UI test coverage. Its weakness is *location*. Everything runs in the host that is open, no always-on executor deployment is verified, and one host owns a conversation at a time. "Work with the laptop off" is designed, but has not been demonstrated in the recorded acceptance checks.

**Yonder** has the stronger *runtime*: a hub that holds sessions, attaches several clients and runs agents on remote machines; laptop-independent execution requires moving the hub and runner off this laptop, plus a phone page with push and voice. Its weakness is that it has no *orchestration*: there is no goal, plan, roadmap, schedule, budget or decision queue beyond single tool approvals. Its hub token protection also leans entirely on Tailscale.

The two are complementary, not competing. Almost no row has both columns at full strength.

## Verdict: integrate, through the ACP boundary, without merging codebases

**Keep both, give each one job, and connect them through the protocol that already works.**

- **Yonder is the runtime and session fabric.** It holds live sessions, runs them on always-on machines, attaches devices and serves the phone page.
- **Jarvis is the orchestration brain.** It decides what to run, with which provider and authority, verifies results, schedules work and owns decisions.
- **They talk over ACP plus a small set of Jarvis extension methods.** Use separate processes and protocol integration. Jarvis is `UNLICENSED`; Yonder includes GPL-3.0-or-later and Apache-2.0 components. Avoid copying implementation code, and review distribution obligations before shipping a combined product; a protocol boundary is not a blanket licensing exemption.

**Why not just one?**

- **Yonder only** loses Autopilot, missions, jobs, failover, enhancement, Telegram and the authority model. That is most of what Jarvis is for.
- **Jarvis only** means rebuilding a multi-client session relay, a phone app with push and a multi-machine runtime. Yonder already implements those. Hub/bridge and local HTTPS checks are recorded; multi-machine continuity, real phone operation and push delivery still need acceptance.
- **Merging the code** means maintaining a Zed fork. Yonder's maintainer already pays that cost, and the integration does not need it.

**The main risk is dependency on a third-party fork.** Yonder's direction, release cadence and continued existence are not under your control. Keep the integration on ACP, which is an open protocol with other hosts, so Jarvis keeps working if Yonder stalls. Your relationship with the Yonder maintainer (contributor, colleague or user) is not recorded here; it changes how far to lean on it.

### What to carry from one to the other

Carry these into **Jarvis**: the ideas, not the code.

1. **The hub relay's rules for the decision queue.** Fan approvals out to every channel, let the first valid answer win, show the others as answered, and keep a question pending while nobody is connected. Jarvis J7 already asks for exactly this; Yonder's `relay.rs` is a tested reference design.
2. **Web Push as a channel next to Telegram.** It needs no bot and no messaging-platform terms, and it reaches iOS through the installed web app.
3. **Spoken-consent rules.** Yonder's hub, not the model, checks that "approve" was said after the command was read back. Telegram voice approvals should have the same deterministic guard.
4. **Attach instead of migrate.** Resume on another device by connecting to where the session lives, instead of exporting transcripts.

Expose these from **Jarvis** inside Yonder, through the bridge:

1. **Autopilot status, gates and decisions in the hub and Dispatch** (J7). This is the highest-value port: it is what lets you answer Jarvis from the phone page and from any Yonder.
2. **Usage-limit failover and multi-account rotation for every provider.** Yonder only isolates Claude accounts and has no failover.
3. **Missions and scheduled jobs started from a Yonder thread**, running in the executor on the hub machine.
4. **The authority model.** Approved repositories, remote ceilings and unattended refusals must apply to hub-originated work, because Yonder has none of its own.

**Do not port** Telegram into Yonder, an editor into Jarvis, or Yonder's Fleet UI into the Jarvis desktop.

### Prerequisites in Jarvis before the integration grows

- **Extract stable engine modules incrementally into `packages/core` when integration requires it.** The executor and bridge already run without VS Code through imports across app folders. Core extraction improves ownership and testing, but should not block the first always-on runner trial.
- **Give the ACP bridge a way to reach the host that owns Autopilots.** J7 plans this with local IPC and no new listener, which suits the hub model: the hub is the only listener.
- **Fix `/agent` in the bridge** so it carries the handoff brief instead of starting fresh, matching Jarvis's own chat switch and Yonder's relay switch.

### Report upstream to Yonder

- The hub token is sent in the `ws://` URL query on port 7766. The tailnet supplies transport encryption in this deployment; query tokens still risk log exposure. Suggest native TLS and prefer the already-supported bearer-header authentication in clients.
- The hub has one shared token for every client. Per-device tokens with revocation are needed for reliable device-specific revocation. Dispatch already uses separate paired cookies; the shared hub token and shared pairing secret still need a complete per-device lifecycle.
- The README omits the hub, Dispatch, push and headless mode.

## Source evidence and scope

Jarvis paths below are relative to this repository at `c096747`. Yonder links are pinned to the inspected commit, so later upstream changes do not silently change the evidence.

| Claims | Jarvis implementation | Yonder implementation |
| --- | --- | --- |
| Provider switching, accounts, failover and enhancement | `apps/vscode/src/chat.ts` (`switchAgent`), `handoff-brief.ts` (`BRIEF_BUDGET`), `agents/accounts.ts`, `agents/failover.ts`, `refine.ts` | [Account configuration](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/settings_ui/src/pages/agent_accounts_page.rs), [Claude history transfer](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/agent_servers/src/claude_session.rs) |
| Hub sessions, replay, context transfer and approvals | `apps/executor/src/acp.ts` (`providersFor`, `command`, `prompt`); `/agent` explicitly clears the conversation | [Relay](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/yonder_hub/src/relay.rs), including `switching_agents_reuses_the_public_thread_and_carries_context_on_the_next_prompt` |
| Remote execution and multi-machine editor | `apps/executor/src/main.ts`, `host.ts`; no network API in this entry point | [Fleet](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/fleet_panel/src/fleet_panel.rs), [hub server](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/yonder_hub/src/server.rs), [headless runtime](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/yonder_hub/src/headless.rs) |
| Phone, push, voice, authentication | `apps/desktop/src/remote/telegram.ts`, `bridge.ts`, `controller.ts` | [HTTPS and pairing](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/yonder_hub/src/dispatch_web.rs), [phone UI](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/yonder_hub/src/dispatch_web/dispatch.js), [push](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/yonder_hub/src/push.rs), [consent](https://github.com/aabdlwahab/yonder/blob/5e60370175d8654bf52995036482eb20d6b439eb/crates/yonder_hub/src/dispatch.rs), `server.rs::check_request`, `client.rs` |
| Autopilot, missions, jobs, authority and memory | `apps/desktop/src/remote/autopilot.ts`, `missions.ts`, `jobs.ts`, `outbox.ts`, `repositories.ts`; `apps/vscode/src/catchup/memory.ts` has no production importer | Inspected hub/Fleet/agent UI paths provide sessions and tool approvals, not equivalent orchestration modules |

Absence claims concern the inspected product paths and wiring, not a proof about every upstream Zed facility. Jarvis's existing [Autopilot roadmap](autopilot-roadmap.md) still orders J3 through J8; J7's bridge merge prerequisite is already an ancestor of current `devel`, despite its unchecked box. No roadmap boxes were changed here.

## Local build and replacement, 17 December 2026

Discovery used the repository's Yonder guide and verification history, local memory locations, apt metadata and `/etc/apt/sources.list.d/yonder.sources`. The apt source identifies `github.com/aabdlwahab/yonder`; no URL was guessed. The prior agent created the separate checkout at `/home/mostafahakam/Desktop/Personal/yonder-src/yonder`. This continuation reused it and fetched `origin/main`; source remained clean.

- Local Ubuntu 22.04 Docker build produced the editor, CLI, headless machine binary, tarball and Debian package. The inherited successful build used two compile jobs; the first image attempt failed in apt dependency setup before the later successful build.
- Installed `yonder_1.30.0+20261216203317.g5e60370175_amd64.deb` with `sudo -n dpkg -i`, replacing `1.30.0+20261124112721.g28eefd7449`.
- `/usr/bin/yonder --version` reports `5e60370175d8654bf52995036482eb20d6b439eb`. The idle hub was restarted, its running executable hash matches the installed binary, and all 12 listed session entries survived.
- Trusted HTTPS `GET /dispatch` returned 200. A bridge `/jarvis` status check returned `Jarvis 1.1.0` without a provider turn; provider turns, phone pairing, push delivery and SSH execution were not rerun.
- Isolated, network-disabled editor smoke opened a window and exited successfully, but its captured images were black. This establishes startup only; visual rendering remains unverified.

Artifacts and sanitized verification are under `/home/mostafahakam/Desktop/Personal/yonder-src/logs/`: `build-outer-2.log`, `install.log`, `install-verification.json`, `smoke.log`, `bridge-status-after.log` and `SHA256SUMS`. The full compiler log is `~/.cache/yonder-linux/build.log`. A pre-install binary backup is `/home/mostafahakam/Desktop/Personal/yonder-src/installed-backup-20261217/yonder-before.tar.gz`. Logs and binaries are local evidence, not committed project artifacts.
