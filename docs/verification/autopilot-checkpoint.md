# Autopilot 0.14.0 release checkpoint

Checked on 3 December 2026 on Linux, using an isolated checkout of the Autopilot checkpoint. The interrupted Jarvis ACP/Yonder adapter and its executor build change are excluded from this checkpoint.

## Observed in this checkpoint task

- Clean `npm ci --ignore-scripts` followed by `npm run prepare:dependencies` completed successfully.
- `node scripts/ci-check.mjs --unit-only` passed: typechecking, all 497 unit tests, source build, dependency audit, source-guard self-tests and dependency compatibility checks.
- `scripts/ui-test.ts`, `scripts/workspace-ui-test.ts`, `scripts/catchup-ui-test.ts` and `scripts/autopilot-ui-test.ts` passed through `node --import tsx`. Chat and workspace checks cover VS Code and desktop in both themes; Autopilot covers both themes.
- `node scripts/desktop-test.mjs ui` passed, including the Autopilot pane request through the native desktop host.
- `node scripts/package.mjs` produced `jarvis-0.14.0.vsix`.
- `node scripts/package-desktop.mjs --linux` produced the 0.14.0 AppImage and Debian package.

The first audit attempt found existing advisories in `cross-spawn` and `tar`. The checkpoint updates the lockfile to cross-spawn 7.1.2 and tar 8.1.1, with a tar override requiring at least 8.0.2. The subsequent clean-install audit reports zero advisories. Existing audit checks remain enabled.

Local logs are under `.tmp/autopilot-checkpoint-*.log`; screenshots and packages are in `.tmp/autopilot-release-checkpoint/`. These generated artifacts are not committed and may not exist in another checkout. Packaging does not establish installation or publication.

## Remaining verification

Checkpoint `743724d` was published on `FT-autopilot-HA` and merged into `devel` as `7635ccb` through [PR #2](https://github.com/MostafaHakam98/Saycraft/pull/2), linked to issue #1. The [published GitHub Actions run](https://github.com/MostafaHakam98/Saycraft/actions/runs/47192994708) failed: Linux reported `spawn safe-git ENOENT` in 21 tests, and the Windows setup test could not resolve `Get-FileHash`. Local passing checks do not establish passing hosted CI. These failures were recorded in the issue and PR; the exact requested checkpoint was preserved.

This task did not repeat the previous live-provider experiment. The [verification register](README.md) records that evidence and the remaining phone, multi-day and usage-limit scenarios. No SSH machines were changed.
