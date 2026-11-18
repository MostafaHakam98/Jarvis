# Jarvis 0.9.2 — component survey, release audit and installation

> Historical 0.9.2 report. Findings F2–F7 were addressed or mitigated in [the 0.9.3 follow-up](component-audit-0.9.3.md). Keep the original observations below as the baseline; they do not describe current source. The follow-up records the remaining upstream and acceptance limits.

Date: 2026-11-17. Target: this Linux machine, desktop and VS Code extension.

## Outcome and scope

Both applications were packaged and installed as **0.9.2**. Installed payload hashes match the source build across **20 files**. The desktop was not running before installation. Existing VS Code windows and their five observed Codex processes were left running; their PIDs and start times were unchanged after installation. No Reload Window command, account change, real Telegram handoff or live request was issued.

The extension update is installed for subsequent activation. Existing windows can continue using their loaded 0.9.1 code until reloaded when idle. The 0.9.1 extension directory was retained. Installed-version tests used an isolated profile and the installed extension directory, not the source extension directory. The desktop test launched `/opt/Jarvis/jarvis` with an isolated profile and no bot token, without `--no-sandbox`.

This survey covers every implemented subsystem and its supporting build/test/documentation components. Evidence combines targeted source review, the existing regression suites, fresh source checks, installed-package smoke tests, dependency advisory queries and controlled failure probes. It does not establish every possible code path, real Windows behavior or the user's remaining phone acceptance scenarios.

## Grading method

Grades are engineering judgments about the current implementation, evidence and remaining work, not measured percentages:

- **A / A−:** strong implementation and focused automated evidence; small residual gaps.
- **B / B+:** usable, coherent implementation with explicit integration or verification gaps.
- **B− / C+:** material resilience or validation follow-up remains.
- **C:** substantial platform or operational evidence is missing.
- **N/A:** planned capability, not an implemented component.

**Overall assessment: B.** The shared chat/remote foundations are strong. Dependency maintenance, bounded worker/RPC waits and safe recovery of damaged persistent state are the most useful next engineering work. Phone acceptance remains a separate gate.

## Component inventory and grades

| Component | Grade | Evidence and remaining work |
| --- | --- | --- |
| Chat lifecycle, permissions, queue, editing and steering — `chat.ts` | A− | Extensive lifecycle regressions, request snapshots, queue ordering, cancellation and remote-ceiling tests. Active/queued requests retain their own settings. |
| Workspace, independent panes and routing — `workspace.ts`, `workspace-view.ts` | A− | Eight-chat limit, session uniqueness, scoped state, view-independent observers and multi-pane browser/native tests. |
| Host protocol and input validation — `protocol.ts` | A− | Discriminated Zod messages and bounded payloads; host validation precedes dispatch. Authenticated internal APIs remain typed interfaces rather than a separate wire protocol. |
| Panel and host abstraction — `panel.ts`, `platform.ts` | B+ | Shared desktop/extension path and observer tests before webview readiness. Large panel controller still concentrates several responsibilities. |
| Claude adapter — `agents/claude.ts` | B+ | SDK permissions/questions/plans, cancellation, images, resume and fake-provider regression coverage. Usage discovery uses an explicitly experimental SDK surface with fallback. No fresh paid model turn in this audit. |
| Codex adapter — `agents/codex.ts` | B | Approval/sandbox mapping, streaming, resume, steering and scripted server tests are strong. RPC requests lack a deadline/abort parameter (F2). |
| Gemini adapter — `agents/gemini.ts` | B− | ACP tests cover modes, cancellation and protocol behavior; unsupported modes fail closed. Authenticated Gemini turns and native history/import/steering remain unverified or unavailable. |
| Accounts and CLI discovery — `agents/auth.ts`, `agents/locate.ts` | B+ | Native sign-in controls, command arguments without a shell, timeouts and platform-discovery tests. Real Windows authentication remains unverified. |
| Model/skill catalogs and prompt enhancement — `composer-options.ts`, `refine.ts` | B+ | CLI-derived catalogs, saved aliases, provider checks, tool-free enhancement, original request retention and fallback tests. Provider access is established by an actual turn, not a catalog. |
| Usage/quota normalization — `agents/usage.ts`, agent parsers | B+ | Provider fixtures and cache/context regressions. Display accuracy still depends on provider-reported data and evolving CLI APIs. |
| Linux microphone and endpointing — `packages/audio/src/native.ts`, `endpoint.ts` | A− | No recording files or shell launch; restricted recorder environment, startup/duration/byte bounds, silence endpoint and cancellation tests. Actual microphone quality remains hardware dependent. |
| Browser microphone — `packages/audio/src/index.ts` | B+ | Track cleanup, stale-generation guards, format selection, byte/duration limits and simulated capture tests. Real remote/Windows microphone behavior remains a live check. |
| Local transcription and Python environment — `local-speech.ts`, `python-env.ts`, `speech-worker.py` | B+ | Pinned packages, isolated environment, model snapshot readiness and worker replacement tests. Fresh real Small-model OGG/Opus transcription passed; Arabic accuracy is not quantitatively established. |
| Optional cloud transcription — `packages/audio/src/transcribe.ts` | B | Fake HTTP tests cover request construction/errors and cancellation. No audio uploaded and no paid API request performed. The configured `gpt-transcribe` name is documented by OpenAI; it was investigated and left unchanged. |
| Neural/system TTS workers — `speaker.ts`, `system-speech.ts`, `voice-worker.py`, `speak.py` | C+ | Local rendering passed and system speech has a deadline. Neural worker readiness/synthesis can wait indefinitely while the worker stays alive (F3). |
| Speech cleanup, playback and voice conversation UI — `speech-text.ts`, `speech-output.ts`, `webview.ts`, `orb.ts` | B+ | Markdown-to-prose fixtures, playback generations, simulated approvals and browser checks. Actual phone/OS playback and mixed-language listening remain manual. |
| Remote voice queue and reply encoder — `remote/speech.ts`, `remote/replies.ts`, `encode-voice.py` | B+ | Separate serial workers, cancellation/replacement regressions, bounded rendering and fresh real OGG/Opus output. Phone playback remains pending. |
| Chat archives/import/export — `history.ts` | B+ | Atomic workspace-isolated archives, size/schema checks, inactive restored approvals and importer tests. Telegram/voice provenance loss was found and fixed with save/reopen/import coverage (F1). |
| General profile/state persistence — `store.ts` | C+ | Atomic rename and private file mode. Corrupt/unreadable JSON silently falls back and can be overwritten on the next save (F4); writes are synchronous. |
| Settings and migrations — `settings.ts`, `extension.ts` | A− | Schema-backed defaults, type/range validation, shared preferences and native migration checks. |
| Secret storage — `DesktopSecrets`, VS Code SecretStorage | A− | Native encrypted storage; desktop refuses the plaintext keyring backend. No credentials were read into audit logs. OS/keyring differences still need real-platform acceptance. |
| Attachments — `attachments.ts`, remote attachment path | A− | Image signature/MIME checks, UTF-8 and byte limits, authorization before download, bounded streaming, untrusted labels and composer isolation regressions. Albums intentionally create separate requests. |
| Local links and Markdown rendering — `links.ts`, `markdown.ts` | A− | Escaped rendering and unsafe URL tests; executable/binary targets are revealed rather than launched. Local line references have regressions. |
| Shared UI, layout, accessibility and motion — `view.ts`, `webview.ts`, CSS, `motion.ts`, `activity.ts` | B+ | Fresh dark/light browser tests for both hosts, narrow/wide/split layouts and keyboard flows. Large view module and real assistive-technology acceptance remain follow-ups. |
| VS Code host integration — `extension.ts`, `connections/vscode.ts` | B+ | Fresh installed-directory smoke test verified native connection actions, authorization, selected-chat attachment routing and notification settings. Remote-workspace and multi-root scenarios have narrower evidence; the host uses the first workspace folder. |
| Desktop host and renderer boundary — `main.ts`, `platform.ts`, `preload.ts` | B+ | Context isolation, sandbox, disabled renderer Node, nonce CSP, asset allowlist, restricted navigation and installed Linux smoke pass. Main process remains a broad composition root. |
| Tray, power and local notifications — `background.ts`, `notify.ts`, `turns.ts` | A− | Pure decision tests, multi-pane activity, stop/failure distinction and fresh installed tray/close-to-tray assertions. Real idle-suspend and notification permissions are manual. |
| Telegram transport — `remote/telegram.ts` | B+ | Fake API coverage for offsets, retries, rate limits, outage health, cancellation, bounded downloads and escaped errors. Real repaired connection was previously user-confirmed; no new phone run here. |
| Remote pairing, approvals, notifications and reminders — `remote/bridge.ts` | A− | Pairing/authorization, ceilings, stale tokens, local opt-in, fake-clock reminders and race regressions. Ordinary notifications use bounded delivery retries rather than the routine's durable outbox. |
| Telegram formatting — `remote/format.ts` | B+ | Hostile/malformed Markdown, escaping, safe HTTP(S) links, balanced Unicode-aware chunking and parse-error fallback tests. Deliberately a Markdown subset; live presentation remains pending. |
| Remote controller/session connections/local ownership — `remote/controller.ts`, `connections/telegram.ts`, `local-owner.ts` | B+ | Shared host controller, authenticated local socket, OS-enforced owner lock, secret handoff, concurrent-start/stale-owner tests and native smoke. Windows pipe behavior remains unverified on Windows. |
| Approved repositories — `remote/repositories.ts` | A− | Canonical paths, alias-only remote switching, duplicate names, revocation and symlink replacement tests. |
| Routines and routine sessions — `remote/routines.ts`, `routine-session.ts` | B+ | Owner/repository binding, serial scheduling, coalesced missed runs, durable pending reports, cancellation, restart and approval routing tests. Live timed execution remains pending; schedules are host-local. |
| Login startup — `startup.ts`, `main.ts` | B− | Entry generation/removal and quoted profile arguments are tested. Actual login and lid/suspend behavior are manual checks. |
| Linux release packaging and installation — `scripts/build*.mjs`, `package*.mjs` | B+ | New VSIX, AppImage and .deb built; .deb/VSIX installed; all 20 installed assets match. External README-link packaging failure fixed. No automatic in-app updater. |
| Windows release/platform support | C | Windows discovery/path logic has tests and packaging support exists. No real Windows installation, tray, audio or agent run performed. No Windows package built during this Linux install task. |
| Automated tests and CI | B− | 289 unit tests, typecheck/build, fresh browser and installed native checks passed. No CI configuration is present in this checkout, and it is not a Git working tree; remote pipeline/revision history cannot be verified here (F6). |
| Audio evaluation tooling — `evals/audio.ts` | C+ | Opt-in corpus runner has size bounds and prints aggregate metrics. No representative dialect corpus or published quality/latency baseline was available/run. |
| Plans, guides and compatibility/version metadata | B+ | Current release instructions reconciled, old IDs deliberately retained, live acceptance separated from automated results. The extension guide is now self-contained in the VSIX. |
| WhatsApp, Jarvis phone app and live calling | N/A | Future plan items; no working adapters/apps/calling are represented as shipped. |

## Findings and tracked follow-ups

### Fixed in this release

**F1 — [Important][Correctness] Archive schema discarded Telegram and voice provenance.** Location: `apps/vscode/src/history.ts:19`. The schema stripped `via` and `voice` during persistence/import, removing the origin/voice metadata after reopening. Added bounded optional fields and a regression spanning save, reopen and import. Older archives remain valid. Already-stripped historical metadata cannot be reconstructed.

**F0 — [Blocker][Build/CI] VSIX packaging failed on an external repository-relative README link.** Location: `apps/vscode/README.md` (Settings/Telegram remote). `node scripts/package.mjs` rejected `../../docs/using-vscode-and-telegram.md` because this private checkout has no repository URL to resolve it against. Replaced the link with an internal anchor and included usable Telegram instructions inside the packaged README. Repackaging and installation passed.

### Open engineering work

**F2 — [Important][Correctness] Codex RPC has no per-request deadline or abort parameter.** Location: `apps/vscode/src/agents/codex.ts:59`. Requests remain pending until a response or process exit/disposal. An alive but silent server can hold initialization/catalog/thread operations indefinitely. A controlled silent-child probe remained pending until explicit disposal; source inspection confirms no request timer. Next action: add cancellable deadlines to bounded control RPCs, distinguish them from long-running turns, and test silent initialization/thread-start/interrupt replies. This is a resilience finding, not a claim that the user's active processes are stalled.

**F3 — [Important][Correctness] Desktop neural TTS lacks worker readiness and synthesis watchdogs.** Location: `apps/vscode/src/speaker.ts:67` and `:99`. An alive worker that emits no ready/result leaves promises pending. System speech has a deadline, and the phone reply wrapper has cancellation/replacement, but local Listen/voice-chat rendering does not share that protection. Next action: bound readiness/synthesis waits, reject queued work on timeout, reset the warm worker and test a worker that never responds. Source-confirmed; no real worker hang was induced on the user's engine.

**F4 — [Important][Correctness] Damaged general state can be silently overwritten with defaults.** Location: `apps/desktop/src/store.ts:10`. All read/parse errors are treated as first run; subsequent save replaces the original state. A temporary-file probe reproduced this. Next action: distinguish ENOENT from corruption/access errors, retain/quarantine the damaged file, notify the user, and test recovery before changing startup behavior. This affects general profile state, not the separately validated per-chat archive format. No real profile was modified by the probe.

**F5 — [Important][Security] Dependency advisories remain in the locked tree.** Evidence: fresh `npm audit --json` and `npm audit --omit=dev --json`.

- Whole tree: **11 affected package entries — 2 high, 9 moderate, 0 critical**. These counts include transitive/aggregate entries, not 11 independently exploitable bugs.
- Runtime-only tree: **2 moderate package entries, 0 high/critical**: `@hono/node-server@2.1.5` and `hono@4.13.13`, via `@anthropic-ai/claude-agent-sdk@0.3.308` → `@modelcontextprotocol/sdk@1.32.1`.
- High advisories are in development packaging dependencies: `@vscode/vsce@4.0.0` → `@azure/identity@4.14.0` → `@azure/msal-node@6.0.1`.
- Reachability of the affected HTTP/server/authentication APIs in Jarvis's used execution paths was not established. The remote bridge itself uses outbound polling and authenticated local OS sockets.
- Next action: update compatible transitive packages/SDK and packaging tools, inspect their changelogs, rerun the advisory scan, rebuild and repeat installed payload tests. Do not blindly use the proposed breaking/downgrade `npm audit fix --force` remediation for the packaging tree. No dependency changes were made in this release.

**F6 — [Important][Build/CI] Verification and source history are local-only in this checkout.** `safe-git status` reports that the folder is not a Git repository; no CI definition is present locally. Passing local scripts do not establish remote pipeline status or reproducible signed releases. Next action: locate the authoritative repository or initialize version control under an agreed remote, then run typecheck/unit/build/UI/package checks in CI and retain artifacts/manifests. No branch, remote or project settings were created or changed.

**F7 — [Suggestion][Maintainability] Split the largest orchestration/UI modules when extending them.** Locations: `apps/vscode/src/webview.ts`, `apps/vscode/src/panel.ts`, `apps/desktop/src/remote/bridge.ts`. The behavior is tested, but expanding account/model/settings/history/remote flows in these modules increases coupling. Next action: extract one stable feature boundary at a time, retaining protocol and browser regressions; no broad refactor is needed to use 0.9.2.

These IDs are the local follow-up tracker for this audit. F2–F6 remain open engineering tasks after installation. The release includes the targeted F0/F1 fixes; it does not include adapter, persistence-recovery or dependency migrations.

## Verification record

| Check | Result | Evidence |
| --- | --- | --- |
| `npm run check` | PASS: typecheck, **289 unit tests**, extension/desktop build | `.tmp/release-092-check.log` |
| VSIX packaging | PASS after F0 fix; `jarvis-0.9.2.vsix` | `.tmp/release-092-vsix.log` |
| Linux AppImage and .deb packaging | PASS | `.tmp/release-092-packages.log` |
| `.deb` install | PASS; `jarvis-desktop 0.9.2` | `.tmp/release-092-install-desktop.log` |
| Extension install | PASS; `saycraft-local.saycraft-vscode@0.9.2` | `.tmp/release-092-install-extension.log` |
| Installed payload comparison | PASS: 20 matching files, both manifests 0.9.2 | `.tmp/release-092-integrity.json` |
| Installed extension UI/connection smoke | PASS; asserted installed path/version, isolated profile, fake Telegram, attachment routing and local notifications | `.tmp/release-092-installed-vscode.log` |
| Installed desktop UI smoke | PASS; actual `/opt/Jarvis/jarvis`, isolated profile/no token, default sandbox, settings/tray/split/close-to-tray | `.tmp/release-092-installed-desktop.log` |
| Browser view/workspace suites | PASS: all eight host/theme combinations | `.tmp/release-092-browser.log`, `.tmp/release-092-workspace.log` |
| Real local voice input | PASS: Small worker directly transcribed fixture OGG/Opus; one observed run ~11.2 s under concurrent tests, not a performance baseline | `.tmp/release-092-voice-note.log` |
| Real local voice reply | PASS: 12,691-byte OGG/Opus sample, no host playback or Telegram upload | `.tmp/release-092-voice-reply.log` |
| Dependency advisory queries | COMPLETED WITH OPEN FINDINGS, not a clean security scan | `.tmp/release-092-npm-audit.json`, `.tmp/release-092-npm-audit-runtime.json`, `.tmp/release-092-dependency-paths.json` |
| Active-work preservation | Five observed Codex PIDs/start times unchanged; no regular window reload or real connection transfer | PID checks before/after installation |

The installed desktop assertions passed; two screenshot captures were skipped because the window was not painting. Browser screenshots are separate evidence. The native Telegram adapter in the smoke host is fake: these passes do not imply real phone acceptance.

## Sources, facts, assumptions and recommendations

Confirmed facts are the source/test/install results above. The default cloud transcription name is listed in [official OpenAI documentation](https://developers.openai.com/api/docs/models/gpt-transcribe); its account-specific availability was not tested. Advisory details and severities are preserved in the npm JSON reports, including their upstream advisory URLs.

Assumptions: existing active VS Code windows should be kept on their loaded code until their jobs finish; the user still plans to run live phone tests later. Grades describe this inspected Linux-oriented state rather than claiming Windows parity.

Recommendations, in order: address F5 dependency maintenance, then F2/F3 worker/RPC deadlines and F4 corruption recovery; establish CI/source provenance (F6); complete the user acceptance scenarios in the remote control plan. Broader WhatsApp/calling work remains gated.

## User acceptance still open

Do not close 2.4/2.5 or the other remaining phone acceptance items from these automated results. Steps 26–29 in `testing-telegram-remote.md` cover notifications, reminders, attachments and formatting; the existing language/voice-policy/playback, routine/login and Windows checks remain separate. Reload a regular VS Code window only when its active/queued work is finished; new windows can load installed 0.9.2 directly. Desktop 0.9.2 is ready for a normal launch from the application launcher.
