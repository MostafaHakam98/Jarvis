# Jarvis 0.9.3 — hardening and view audit

> Historical component baseline. See [0.9.5 acceptance, CI and Windows setup evidence](component-audit-0.9.5.md) for the subsequent release state.

Date: 2026-11-18. Baseline: [the historical 0.9.2 survey](component-audit-2026-11-17.md). Scope: all 40 implemented/supporting component categories from that survey, with deeper source/failure review of its open findings and the shared desktop/VS Code views.

## Assessment

**Tested Linux hardening and shared views: A−. Overall product confidence: B+.** These are evidence-based engineering judgments, not test percentages. It would be misleading to label every component A: Windows runtime, real phone acceptance, representative Arabic speech accuracy and remote pipeline execution remain unverified, and one upstream packaging advisory has no released fix. No confirmed high-priority Jarvis application defect remains from the prior audit. The new upstream advisory is mitigated with an explicit restriction and expiry, not declared fixed upstream.

The component grades below deliberately retain B/C grades where their original verification gaps still exist. Stronger code tests do not establish hardware, account, accessibility or phone acceptance. This release improves the implementation toward an A release; it does not substitute a requested letter for missing evidence.

## Finding disposition

| ID | Disposition | Change and proof |
| --- | --- | --- |
| F0 | Closed in 0.9.2; verified again | Self-contained extension README; 0.9.3 VSIX packaging succeeds. |
| F1 | Closed in 0.9.2; retained | Telegram/voice provenance persistence/import regression remains in the passing suite. Previously stripped history cannot be reconstructed. |
| F2 | Fixed | Extracted `CodexRpc`; default 30 s control-request deadline, abort handling, pending cleanup and server teardown/reconnect. Tests cover silent initialize/thread/start/interrupt, cancellation/late replies and a turn stream outliving its acknowledged request. |
| F3 | Fixed | Extracted `NaturalVoice`; 120 s ready/render watchdogs, reject whole queue, retry with a fresh worker, ignore stale output, dispose during startup and tolerate diagnostic/empty messages without losing pending work. Real local reply encoding passes. |
| F4 | Fixed | Missing state differs from corruption/access failure. Private, unique backups precede fallback; read/backup failure leaves originals alone; desktop and extension show recovery warnings. Tests cover valid save, independent defaults, invalid JSON/root shapes and read failure. |
| F5 | Earlier advisories resolved; new advisory mitigated | Compatible Hono/Azure updates and scoped minimatch override. Runtime npm audit: zero. Fresh full scan: ten development-tool aggregate entries for one picomatch advisory, no patched release. Exact-source-hash-checked install/packaging mitigation disables repeated extglobs, with exploit/compatibility tests and an exception expiring 2026-12-18. |
| F6 | Local implementation complete; remote execution unverified | Local baseline/history on a feature branch, repository credential guard, GitHub Linux + native Windows package jobs, GitLab Linux job, shared local CI runner/artifacts. No remote was invented/pushed and no remote green pipeline is claimed. |
| F7 | Incremental recommendation applied | Stable RPC, neural-worker and code-control boundaries extracted. Existing panel/bridge composition roots remain large; further extraction is optional when extending those features, not a current correctness blocker. |

**Additional review fixes:** incorrect hardcoded client version `0.8.0` now follows the package version; enhancement cancellation removes its temporary listener; early RPC failure promises are observed while waiting for turn-start acknowledgements. Late voice-worker installation/results cannot mutate a replacement worker.

## View audit and changes

Both hosts use the same renderer, so changes apply to desktop and VS Code. Fresh browser checks cover dark/light, narrow/expanded views, split panes, queued-message editing, local line links, display width, settings/Connections, token fields, keyboard flows and reduced motion. Source inspection retains escaped Markdown, nonce CSP and bounded host messages.

- **Approval visibility:** a quiet, conditional banner counts chats waiting for your answer and lets you review the next waiting chat. Working chats are counted separately; no banner occupies space during normal work. Browser tests verify appearance, routing and removal.
- **Code readability/actions:** language and Copy live in a separate header, outside horizontal scrolling. Copy stays reachable at 320 px after scrolling long code. Blocks are keyboard focusable, explicitly labeled and left-to-right within Arabic answers. Copy reports through the host instead of claiming success before the clipboard write.
- **Connections:** existing compact Telegram control, dedicated dialog, setup/pair/ready states, folded saved credentials, private token entry, long repository paths and narrow dialog scrolling were reviewed and regression-tested. No extra control was added where the current flow already worked.
- **Existing interface fixes retained:** local file/line links, in-place queue editing, full-width preference, grouped cache/context/quota usage and compact chat/remote toolbar remain covered. These are retained capabilities, not newly invented changes in this release.

Representative current screenshots: `.tmp/ui/{vscode,desktop}-{dark,light}-audit-code-320.png`, `*-audit-attention.png`, and `*-connections-{setup,pair,ready}-{320,650}.png`. Native smoke assertions are separate from browser screenshot evidence; a covered native window may skip capture. Automated keyboard/DOM checks are not an actual screen-reader audit.

## Component grades

| Component | Current grade | Evidence and limits |
| --- | --- | --- |
| Chat lifecycle, permissions, queue, editing and steering — `chat.ts` | A− | Extensive lifecycle regressions, request snapshots, queue ordering, cancellation and remote-ceiling tests. Active/queued requests retain their own settings. |
| Workspace, independent panes and routing — `workspace.ts`, `workspace-view.ts` | A− | Eight-chat limit, session uniqueness, scoped state, view-independent observers and multi-pane browser/native tests. |
| Host protocol and input validation — `protocol.ts` | A− | Discriminated Zod messages and bounded payloads; host validation precedes dispatch. Authenticated internal APIs remain typed interfaces rather than a separate wire protocol. |
| Panel and host abstraction — `panel.ts`, `platform.ts` | B+ | Shared host observer regressions. Large composition/controller files remain an optional incremental refactor; no correctness defect established. |
| Claude adapter — `agents/claude.ts` | B+ | SDK permissions/questions/plans, cancellation, images, resume and fake-provider regression coverage. Usage discovery uses an explicitly experimental SDK surface with fallback. No fresh paid model turn in this audit. |
| Codex adapter — `agents/codex.ts` | A− | Control RPC deadlines/cancellation, scripted adapter coverage and no stream-duration timeout; paid turn not rerun. |
| Gemini adapter — `agents/gemini.ts` | B− | ACP tests cover modes, cancellation and protocol behavior; unsupported modes fail closed. Authenticated Gemini turns and native history/import/steering remain unverified or unavailable. |
| Accounts and CLI discovery — `agents/auth.ts`, `agents/locate.ts` | B+ | Native sign-in controls, command arguments without a shell, timeouts and platform-discovery tests. Real Windows authentication remains unverified. |
| Model/skill catalogs and prompt enhancement — `composer-options.ts`, `refine.ts` | B+ | CLI-derived catalogs, saved aliases, provider checks, tool-free enhancement, original request retention and fallback tests. Provider access is established by an actual turn, not a catalog. |
| Usage/quota normalization — `agents/usage.ts`, agent parsers | B+ | Provider fixtures and cache/context regressions. Display accuracy still depends on provider-reported data and evolving CLI APIs. |
| Linux microphone and endpointing — `packages/audio/src/native.ts`, `endpoint.ts` | A− | No recording files or shell launch; restricted recorder environment, startup/duration/byte bounds, silence endpoint and cancellation tests. Actual microphone quality remains hardware dependent. |
| Browser microphone — `packages/audio/src/index.ts` | B+ | Track cleanup, stale-generation guards, format selection, byte/duration limits and simulated capture tests. Real remote/Windows microphone behavior remains a live check. |
| Local transcription and Python environment — `local-speech.ts`, `python-env.ts`, `speech-worker.py` | B+ | Existing model-change replacement coverage and fresh real Small-model OGG check; no representative Arabic corpus benchmark. |
| Optional cloud transcription — `packages/audio/src/transcribe.ts` | B | Fake HTTP tests cover request construction/errors and cancellation. No audio uploaded and no paid API request performed. The configured `gpt-transcribe` name is documented by OpenAI; it was investigated and left unchanged. |
| Neural/system TTS workers — `speaker.ts`, `system-speech.ts`, `voice-worker.py`, `speak.py` | A− | Ready/render watchdogs, queue rejection, retry/stale-worker tests and real local OGG rendering. |
| Speech cleanup, playback and voice conversation UI — `speech-text.ts`, `speech-output.ts`, `webview.ts`, `orb.ts` | B+ | Markdown-to-prose fixtures, playback generations, simulated approvals and browser checks. Actual phone/OS playback and mixed-language listening remain manual. |
| Remote voice queue and reply encoder — `remote/speech.ts`, `remote/replies.ts`, `encode-voice.py` | B+ | Separate serial workers, cancellation/replacement regressions, bounded rendering and fresh real OGG/Opus output. Phone playback remains pending. |
| Chat archives/import/export — `history.ts` | B+ | F1 fix retained with persistence/import regressions; already-lost historical provenance cannot be reconstructed. |
| General profile/state persistence — `store.ts` | A− | Private corruption backups, explicit read failures and user-visible recovery warnings; atomic saves retained. |
| Settings and migrations — `settings.ts`, `extension.ts` | A− | Schema-backed defaults, type/range validation, shared preferences and native migration checks. |
| Secret storage — `DesktopSecrets`, VS Code SecretStorage | A− | Native encrypted storage; desktop refuses the plaintext keyring backend. No credentials were read into audit logs. OS/keyring differences still need real-platform acceptance. |
| Attachments — `attachments.ts`, remote attachment path | A− | Image signature/MIME checks, UTF-8 and byte limits, authorization before download, bounded streaming, untrusted labels and composer isolation regressions. Albums intentionally create separate requests. |
| Local links and Markdown rendering — `links.ts`, `markdown.ts` | A− | Escaped rendering and unsafe URL tests; executable/binary targets are revealed rather than launched. Local line references have regressions. |
| Shared UI, layout, accessibility and motion — `view.ts`, `webview.ts`, CSS, `motion.ts`, `activity.ts` | A− | Both hosts/themes, 320 px code controls, attention routing, Connections states, split/queue/width/keyboard regressions; real assistive-technology acceptance still open. |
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
| Linux release packaging and installation — `scripts/build*.mjs`, `package*.mjs` | A− | 0.9.3 AppImage/deb/VSIX packages and installed payload/native smoke evidence. Build-tool advisory has a tested temporary mitigation; not a clean whole-tree scan. |
| Windows release/platform support | C+ / unaccepted | Windows zip built on Linux; native installer job defined. Windows installation, audio, auth and tray are not executed evidence. |
| Automated tests and CI | A− locally | 305 tests, browser/native/release checks, local history and CI definitions; remote pipelines not run. |
| Audio evaluation tooling — `evals/audio.ts` | C+ | Opt-in corpus runner has size bounds and prints aggregate metrics. No representative dialect corpus or published quality/latency baseline was available/run. |
| Plans, guides and compatibility/version metadata | A− | Version 0.9.3 reconciled, recovery/CI/mitigation instructions, historical baseline preserved, manual gates remain open. |
| WhatsApp, Jarvis phone app and live calling | N/A | Future plan items; no working adapters/apps/calling are represented as shipped. |

## Verification and release evidence

Source: typecheck, **305 unit tests**, desktop/extension build. Browser: all eight view/workspace host/theme combinations passed. Local CI runner passes with the documented advisory mitigation; its initial plain audit correctly stopped the release when the new advisory appeared. The mitigation does not silence unknown findings.

Native smoke tests use the installed 0.9.3 payloads with isolated profiles and fake Telegram. They verify native Telegram commands, sender authorization, selected-chat/attachment routing, opt-in notifications, settings, multi-chat/split behavior and desktop close-to-tray. No paid turn or real bot handoff is made by these checks. Regular VS Code windows are not reloaded; existing agent processes are not signalled.

Packages: Linux AppImage/deb and VSIX; Windows zip cross-built on Linux. Windows installer requires Wine here, so native installer packaging is defined in CI rather than claimed as executed. The packages are unsigned and have no automatic updater. Twenty installed payload hashes and both installed manifests are compared against source, with VSIX/Windows zip payload checks. The permanent [evidence manifest](audit-evidence-0.9.3.json) records artifact hashes and check scope; detailed logs/screenshots stay under ignored `.tmp`.

Real local speech checks transcribed the bundled OGG/Opus fixture as “Run the tests and fix what fails.” using Small, and rendered/encoded a valid OGG/Opus reply. No microphone recording, audio upload, host playback or Arabic-quality claim is inferred.

Commands/evidence:

| Check | Evidence |
| --- | --- |
| `npm run check` | `.tmp/audit-fix-check.log` — 305 passed, no failures; typecheck/build passed |
| `npm run verify:ci` | `.tmp/audit-fix-ci-full.log` — browser suites, dependency policy/compatibility, guard self-tests, VSIX |
| Advisory reports | `.tmp/dependency-audit.json`, `.tmp/dependency-audit-runtime.json` — upstream build finding retained; runtime zero |
| Packaging | `.tmp/audit-fix-{vsix,packages,windows-package}.log` |
| Installed native tests | `.tmp/audit-fix-installed-{vscode,desktop}.log` |
| Integrity | `.tmp/audit-fix-integrity.json`, permanent evidence manifest |
| Local speech | `.tmp/audit-fix-voice-{note,reply}.log` |
| Repository/CI review | `safe-git diff --check`; both YAML definitions parsed; local source guard exercised |

## Facts, assumptions and recommendations

**Confirmed:** the code changes, regression checks, package/install/integrity evidence above. Upstream [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) lists picomatch through 4.0.7 with no patched version; the registry supplied 4.0.7 during this audit. Ten npm entries are an aggregate dependency graph, not ten separate Jarvis exploits. The temporary mitigation intentionally rejects all repeated extglobs rather than attempting an unproven partial regex repair.

**Assumptions:** preserve active work and the currently connected phone host; manual acceptance remains for the user later. A normal VS Code window activates 0.9.3 after an idle reload/new activation. Existing loaded windows may still run older code; installed files alone do not update their in-memory extension.

**Remaining limitations / gates for an unqualified A:**

1. Upstream picomatch release and removal of the temporary patch/exception; full npm audit still reports that development advisory. The policy expires 2026-12-18.
2. Run the supplied definitions on an authoritative remote. This checkout has local history/configuration, not a remote pipeline or signed release provenance.
3. Real Windows installer/application, auth, audio, tray and local pipe acceptance; a cross-built zip is not Windows runtime evidence.
4. User phone tests, including 2.4/2.5, voice playback/language policy, notifications/reminders/attachments/formatting and a timed routine while away. No plan checkbox is changed by these automated checks.
5. Real login/suspend/lid behavior, hardware microphone/playback, representative Egyptian Arabic speech evaluation and screen-reader acceptance. Test fixtures establish behavior, not recognition quality for every speaker.

**Recommended next product work:** build an explicit Away mode around existing Telegram/routines: a readiness check, scoped repository missions, change-only useful updates, quiet hours and a reviewable return-home summary. It should add to existing routines rather than duplicate them. The [405-idea catalog](jarvis-feature-ideas.md) separates five strongest bets from a broad brainstorming list; none is represented as implemented by this audit.
