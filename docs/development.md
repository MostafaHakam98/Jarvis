# Development, verification and profile recovery

## Reproduce the 0.9.5 checks

Use Node 22 or newer. The lockfile is part of the release.

```bash
npm ci
npm run verify:ci
node scripts/package-desktop.mjs --linux
```

`verify:ci` runs typecheck, all unit tests, both browser suites, source-guard self-tests, dependency compatibility/advisory checks and VSIX packaging. `-- --unit-only` skips browser/VSIX checks. Browser tests need Chromium; set `JARVIS_CHROME_PATH` if not at the local default. CI installs it through Playwright. Optional local audio checks reuse existing downloaded models and do not record or upload audio:

```bash
npm run test:voice-note
npm run test:voice-reply
```

Native UI smoke tests use temporary profiles/folders and no paid agent turns:

```bash
node scripts/vscode-test.mjs ui
node scripts/desktop-test.mjs ui
```

Use `JARVIS_EXTENSION_PATH` and `JARVIS_EXPECT_EXTENSION_VERSION` to test the installed extension directory; `JARVIS_DESKTOP_EXECUTABLE=/opt/Jarvis/jarvis` tests the installed desktop. Do not reload a regular window with active or queued work. The fake Telegram smoke adapter does not establish phone acceptance.

## Dependency policy

Electron Builder is a root build tool. The scoped minimatch override updates affected modern consumers while retaining the function API expected by legacy minimatch 3 consumers. `scripts/dependency-check.mjs` exercises both APIs and a real directory filter.

As of 2026-11-18, [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) affects picomatch through 4.0.7 and has no patched release. It is used by development packaging tools, not shipped Jarvis bundles. `npm ci` runs `prepare:dependencies`, applying an exact-source-hash-checked mitigation to the installed parser. Repeated extglobs (`+(...)` and `*(...)`) throw before regex generation; ordinary globs and non-repeated `@(a|b)` remain supported. Jarvis's package patterns do not require repeated extglobs. Packaging refuses unmitigated or unexpected dependency source. `npm ci --ignore-scripts` requires an explicit `npm run prepare:dependencies` afterward.

This is a temporary restriction, not an upstream security fix. Tests cover the reported dangerous patterns under a child-process deadline, normal matching, legacy API compatibility, idempotence and unexpected-source rejection. The audit gate retains raw npm reports in `.tmp/dependency-audit{,-runtime}.json`, requires zero runtime findings, permits only the reviewed advisory and paths, and expires **2026-12-18**. Unknown findings fail. Remove the patch/exception and rerun compatibility, UI and package checks when an upstream fix is available. Plain `npm audit` will still report the upstream advisory; do not describe the whole tree as vulnerability-free.

## Source history and CI

The previously unversioned checkout now has a local baseline on `FIX-audit-hardening-HA`. No remote was invented or pushed. Use `safe-git` and `safe-glab` for repository work. The repository-local hook is enabled with:

```bash
safe-git config --local core.hooksPath .githooks
```

The global hook was not edited. The local hook checks staged files for credential patterns and environment files, allowing legitimate Python IPC `print` and API-key environment-variable names. It is a targeted guard, not a complete secret scanner. Never commit real profiles, tokens or audio recordings.

GitHub Actions verifies Linux checks/packages and native Windows installer/zip packaging; GitLab CI verifies Linux checks/packages. Both retain artifacts. These definitions have local execution/syntax evidence; there is no remote pipeline result until an authoritative remote is connected and run.

## Deadlines and retries

Codex control RPCs default to a 30-second response deadline and accept cancellation. An unresponsive or cancelled control RPC tears down that chat's server to avoid orphaned startup operations; retry reconnects. A streaming turn is not stopped merely for lasting longer than 30 seconds.

Neural voice workers have 120-second readiness/render deadlines. A timeout rejects queued renders and resets the worker; the next Listen retries. Late output from the old worker cannot resolve new work. System voice remains the fallback. Package/environment installation has its existing separate cancellation limits; the new readiness timer starts when the Python worker is launched.

## Recover damaged profile state

Missing files still mean first run. Invalid JSON/root shape is copied to a unique neighboring `*.corrupt-<time>-<uuid>.bak`, protected with private file mode, before defaults are allowed. Desktop shows a warning with the backup location; VS Code shows one for its Telegram state. Access or backup failures stop loading rather than silently replacing the original.

To restore, stop the affected host when its work is finished, keep a copy of the current file, inspect/repair the backup locally, then replace the damaged JSON with a valid object and relaunch. Backups may contain sensitive state or encrypted secrets; do not attach them to public reports. Permissions, keyring access and irreversible loss of data already overwritten by older versions cannot be repaired automatically.

## Windows optional tools and release evidence

See [Windows setup](windows-setup.md) for installer selections, retries, private runtime discovery and native acceptance. `npm run test:windows-setup` exercises PowerShell setup plans and failure handling without downloading tools; Windows CI additionally installs/probes the providers and runs the installed app UI smoke test. This is not provider sign-in or live phone acceptance.

After packaging, run `node scripts/release-evidence.mjs --linux` or `--windows` to record package hashes, host platform and revision context. Missing expected packages fail. Local dirty source is recorded explicitly; remote pipelines use their supplied commit SHA. CI artifacts retain this manifest and dependency reports. No authoritative remote is configured in the current checkout, so no remote green result is claimed.

On this machine, the installed desktop's Wayland smoke initially crashed in the compositor. An isolated `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 JARVIS_DESKTOP_EXECUTABLE=/opt/Jarvis/jarvis node scripts/desktop-test.mjs ui` passed without changing the desktop session or app settings. Native Wayland behavior remains a separate environment-specific check.
