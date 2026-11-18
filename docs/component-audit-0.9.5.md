# Jarvis 0.9.5 — acceptance, CI and Windows setup record

Date: 2026-11-18. This follows the four next steps from the current-state review. It updates release readiness, not every line of the [40-component 0.9.3 audit](component-audit-0.9.3.md).

## Release state

Source/packages: **0.9.5**, with optional Windows CLI setup. The machine's normal installed desktop/extension remain **0.9.4**; no working window was reloaded or normal profile moved to another Telegram owner. The intervening 0.9.4 release added agent views, resizable columns and final-response display, with recorded 315-test and installed smoke evidence. Version 0.9.5 retains those features.

The working branch is `FT-windows-setup-verification-HA`. There is still no configured remote. A destination URL was requested; none was supplied during this run. No remote, push, issue/MR or remote pipeline result was invented. Local checks cannot establish a remote green pipeline.

## Step 1 — Telegram acceptance

Independent checks were run first: existing 0.9.4 installed VS Code/desktop smoke tests, shared remote regressions and real local speech input/output. The extension smoke uses a fake Telegram adapter. Real Small-model OGG/Opus transcription matched “Run the tests and fix what fails”; local reply rendering produced a valid OGG/Opus sample without uploading or playing it.

The first unit run exposed a test race: the Codex isolation test cancelled before its scripted server acknowledged `turn/start`. Under the existing cancellation semantics that closes the pending RPC, rather than interrupting a streaming turn. The fixture now exposes acknowledgements and the interruption test waits for that actual boundary. A targeted test and the full suite passed; no production cancellation policy was relaxed.

The installed desktop's first smoke run crashed in Wayland (`xdg_wm_base: wl_surface already has a buffer committed`). An isolated X11 run passed without changing the user's desktop session. Native Wayland behavior is not declared repaired. The updated source desktop and extension smoke tests also passed.

**Live acceptance remains incomplete:** no authenticated Telegram browser/client was available to send messages as the paired user, and no physical Android/iOS device or mobile-data connection was accessible. Bot-side output or a fake sender cannot substitute for those checks. No real bot poller was started or displaced, and no pairing/token was changed. Mixed Arabic/English, Send/Cancel, text during first-use preparation, physical playback, real approval delivery, timed reports/recovery, idle cross-host transfer and login/suspend still require their recorded outcomes. Existing plan checkboxes, including **2.4 and 2.5**, remain unchanged.

## Step 2 — remote CI readiness

GitHub Linux/GitLab Linux jobs retain package hashes/revision context, dependency reports and UI artifacts. GitHub's native Windows job now:

1. Builds and validates the optional installer tooling.
2. Creates the NSIS installer/zip and checks packaged file hashes plus PE version/icon/architecture.
3. Installs Claude/Codex/Gemini on a disposable runner without signing in.
4. Checks CLI versions and a local Codex app-server control handshake, without a model turn.
5. Silently installs Jarvis and runs the installed UI smoke test.
6. Retains release hashes, CLI/setup evidence and screenshots, including available failure reports.

The shared local CI checks, YAML syntax and package-evidence commands are verified locally. **Remote jobs have not run.** The authoritative URL/hosting destination is the required missing input. GitLab's supplied job remains Linux-only; no Windows runner is assumed to exist there.

## Step 3 — Windows setup and verification

The assisted x64 installer now has checkboxes for Claude Code and Codex (recommended defaults), Gemini, private Node, Git, Python 3.12 and VS Code. App-only installation remains possible; silent/update installs do not implicitly install the default checked tools. Optional WinGet package/source agreements require a separate explicit checkbox; a Sources and licenses button opens the bundled vendor-reference page. Provider accounts, subscriptions and authentication remain manual.

Setup retains existing discoverable CLIs, installs missing npm CLIs in a per-user prefix, checks the pinned private Node download's SHA-256, bounds subprocess/download waits, and records independent partial failures for retry. It does not permanently change PATH or execution policy, overwrite provider account files, remove existing CLIs or automatically authenticate. The catalog and [Windows guide](windows-setup.md) identify vendors and versions.

Review also fixed runtime discovery: managed npm shims prefer their own private Node over an older system Node, and real Python installations take precedence over Windows Store aliases. Unit regressions cover those paths.

The Windows NSIS installer and zip build successfully on Linux with Wine, with warnings treated as errors. An attempted silent installation in a fresh Wine prefix returned exit 2: Wine's PowerShell is a stub, so Electron Builder's normal running-process detection cannot work there. The check was not bypassed or declared a pass. Build review fixed custom-page expansion order and installer-only variables leaking into the uninstaller build. The payload check matches all 11 app files and four setup resources against source; PE version, architecture and icon checks pass. The actual pinned Windows Node ZIP was independently downloaded and its hash/npm layout verified.

PowerShell tests passed using a checksum-verified portable Microsoft PowerShell runtime. They cover selections, duplicates/unknown input, no-op plan behavior, agreement gating, modified download rejection, real argv preservation, nonzero exits, timeouts and mocked offline/partial installation handling. These tests do not execute actual Windows provider installers. Native Windows CLI/provider/hardware acceptance remains pending; see [the Windows checklist](windows-setup.md#build-and-independent-verification).

## Step 4 — documentation and dependency maintenance

Current install commands now reference 0.9.5. Guides distinguish the packaged source from installed 0.9.4 and the historical 0.9.3 audit. Windows selections, retry paths, CLI discovery, manual authentication, disposable-machine tests and CI requirements are documented. The remote control plan points here without ticking live gates.

Fresh project dependency checks report zero runtime advisories. The same upstream picomatch build-tool advisory remains: the registry still supplies 4.0.7, with no released fix listed by [the advisory](https://github.com/advisories/GHSA-fc5q-39xc-vjpf). The existing hash-checked repeated-extglob mitigation and scoped minimatch compatibility checks remain in place. The exception still expires **2026-12-18**; it was not extended or described as an upstream fix. Third-party provider CLI installations have separate vendor dependency/update lifecycles, outside Jarvis's project lockfile audit.

## Verification evidence

| Check | Result / evidence |
| --- | --- |
| Typecheck, unit tests and shared build | PASS, **317 unit tests**, zero failures — `.tmp/setup-final-check.log` |
| Codex isolation regression | PASS — `.tmp/acceptance-step1-codex-targeted.log` |
| CLI discovery regressions | PASS — `.tmp/windows-cli-discovery-tests.log` |
| PowerShell setup tests | PASS, actual subprocess/error tests plus mocked coordinator — `.tmp/windows-setup-tests.log` |
| Source desktop/extension smoke | PASS — `.tmp/setup-source-{desktop,vscode}.log` |
| Installed 0.9.4 smoke | PASS with X11 fallback for desktop — `.tmp/acceptance-step1-{extension,desktop-x11}.log` |
| Browser view/workspace suites | PASS, all eight host/theme combinations — `.tmp/setup-browser-{ui,workspace}.log` |
| Local speech | PASS — `.tmp/acceptance-step1-voice-{note,reply}.log` |
| Windows installer/zip build | PASS — `.tmp/setup-windows-package.log` |
| Packaged payload/PE verification | PASS — `.tmp/setup-windows-payload.log` |
| Wine silent installer execution | BLOCKED by stub PowerShell/process detection; exit 2 — `.tmp/setup-wine-install-diagnostic.log` |
| Linux packages/VSIX | PASS — `.tmp/setup-{linux-package,vsix}.log` |
| Dependency policy | PASS with explicit build-only mitigation, not a clean whole-tree scan — `.tmp/setup-dependency-audit.log` |
| Revision/artifact hashes | `.tmp/release-evidence.json`; locally dirty source is explicitly recorded |
| Remote CI / native Windows provider runtime / live phone | NOT RUN; required external access is unavailable |

## Review findings resolved

- [Important][Tests] The Codex interruption test raced its control acknowledgement; it now waits for the actual acknowledged streaming boundary.
- [Important][Correctness] Setup-managed npm shims could use an older PATH Node; they now prefer the adjacent private runtime.
- [Important][Correctness] Windows Store Python aliases could win discovery over real installations; they are now fallback candidates.
- [Important][Build/CI] NSIS custom-page expansion and uninstaller-only compilation errors were corrected without suppressing warnings.

## Remaining checks and assessment

No unqualified A grade is assigned from these results. The earlier **A− for tested Linux hardening/views and B+ overall confidence** remains a historical assessment; the new installer has build/automated evidence and awaits native execution. Exact remaining gates are the paired-client phone checks, remote workflow execution, native Windows setup/sign-in/real turns/audio/tray/ownership/startup, Linux Wayland reproduction and the upstream build-tool patch. Packages remain unsigned.

Next required external input: the authoritative remote repository URL. Next human/device evidence: use the [phone acceptance guide](testing-telegram-remote.md) and Windows account/VM checklist. A Wine pass, when recorded separately, must remain labeled Wine rather than native Windows.
