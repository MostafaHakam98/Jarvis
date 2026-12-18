# Jarvis 1.1.0 release verification

## Scope

1.1.0 follows the published 1.0.0 (`v1.0.0`, PR #14) and consolidates everything merged or finished since:

- One agent layer for skills, context transfers, models and usage, with Jarvis session naming and queued provider switching (PR #16).
- The model picker and composer name the model each CLI default resolves to, in VS Code and the desktop app (PR #18).
- Enhanced Claude, Codex and Antigravity turns through the Yonder hub are recorded (PR #20).
- Chat file links open from the folder the agent worked in, including Git worktrees, with line-range and section-anchor forms (PR #22).
- Code context in VS Code chats: `@`-mentions of files, folders, symbols, tabs, the selection, problems, Git changes and terminal output; drops from the file manager and, with Shift, from the Explorer and editor tabs; Add to Jarvis Chat, Fix with Jarvis, Add Git Changes and Add Last Terminal Command. See [Add code context](../../apps/vscode/README.md#add-code-context).
- A first Chrome side panel through a native messaging host: chats only, Linux, unpacked extension. See [Jarvis in Chrome](../../apps/chrome/README.md).
- A `semver` override to 7.8.6 for GHSA-rfgr-cjwv-66j6, which reaches only build tooling.

Compatibility identifiers are unchanged (see [identifiers](../development/identifiers.md)), so secret storage, archives, speech models and the desktop identity carry over from 1.0.0.

## Observed checks on 16 December 2026

On the release source, Linux, Node.js 24:

- `node scripts/ci-check.mjs`: typecheck, the full unit suite (731 tests, 0 failures), build, dependency audit, source guard self-tests and dependency compatibility pass.
- Browser suites `ui-test`, `workspace-ui-test`, `autopilot-ui-test` and `catchup-ui-test` pass against Playwright Chromium; the Chrome extension end-to-end test (`npm run test:chrome`) passes.
- `scripts/package.mjs` packages `jarvis-1.1.0.vsix`.
- Runtime dependency audit is clean. The reviewed build-tool glob exception (GHSA-c6wh-w8c3-cv3g) remains and expires on 5 January 2027; tracked in #23.
- The code-context commit was also checked on its own before the Chrome commit: typecheck and 724 unit tests pass.

Not run for this release: live provider requests (`npm run test:live`), native VS Code and desktop smoke checks in isolated profiles, and real Chrome voice.

## Publication and installation

The hosted Linux and Windows workflows run on the pushed release revision and retain the packages as artifacts; the GitHub release attaches them. Installed payload verification against the published hashes is tracked in #37. Source completion alone does not establish installation.

### Evidence recorded 18 December 2026 (#37)

Hosted CI on the release commit `3cd322d`, both successful with the `linux` and `windows-package` jobs passing:

- [Run 49900839956](https://github.com/MostafaHakam98/Jarvis/actions/runs/49900839956): push to `devel`, 16 December 2026 20:46 UTC. `release-manifest.json` names it as the Linux and Windows artifact run.
- [Run 49904504348](https://github.com/MostafaHakam98/Jarvis/actions/runs/49904504348): push of tag `v1.1.0`, 16 December 2026 21:04 UTC.

Published assets: `jarvis-1.1.0.vsix`, `jarvis_1.1.0_amd64.deb` and `jarvis-executor-1.1.0.tar.gz`, downloaded from the GitHub release, match `SHA256SUMS` (`sha256sum -c`), and `release-manifest.json` names the same release commit. The AppImage and Windows packages were not downloaded.

Installed payloads on the release laptop do not match the published ones, so the installed-payload check is still open:

- The installed `jarvis-desktop` 1.1.0 package (installed 17 December 2026 01:59) is internally intact (`dpkg --verify` reports nothing), but its file list differs from the published `.deb` in four entries: `dist/main.cjs`, `dist/webview.js`, `dist/style.css` and the packaged changelog. It is a local build that carries the same version number, not the release package.
- The installed VS Code extension `saycraft-local.saycraft-vscode` 1.1.0 is a newer local development build, not the published VSIX.

To close the check, install the published `.deb` and VSIX (which replaces those local builds), then compare again; or accept local builds as the installed state and record that instead. This is an owner decision because it replaces newer local builds with older published ones.

## Remaining platform boundaries

As for 1.0.0: actual Windows provider sign-in, hardware microphone quality, phone-browser voice and external always-on executor acceptance require their devices and accounts (#35, #36, #39). The Chrome side panel's documented gaps are tracked in #42.
