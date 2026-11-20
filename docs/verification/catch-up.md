# Catch-up and task receipts: verification record (0.13.0)

20 November 2026, Linux (Ubuntu), Node 24.16.0, VS Code 1.136.1. Behavior is documented in the [Catch-up guide](../guides/catch-up.md) and the [Catch-up design](../product/catch-up.md). 0.13.0 also contains the provider and speech memory fixes (Codex/Gemini session release, turn watcher cleanup, audio buffer release).

## Automated evidence

| Check | Result |
| --- | --- |
| `npm run verify:ci` | Passed: typecheck, **455 unit tests**, three builds, dependency audit (no advisories), source guard, dependency compatibility, 8 browser UI cases, VSIX packaging. |
| Catch-up engine | Receipt parsing (v2 Markdown, v1 plain), labels and attention order, deltas since acknowledgement, parking expiry, pins, the resume packet, ledger corruption, acknowledgement races and stale snapshots, edits after collection staying new, Claude/Codex transcript parsing, and a repository whose `core.fsmonitor` would run a command (blocked). |
| `scripts/catchup-ui-test.ts` | Passed in both themes: toolbar toggle, panel docked beside the chat when wide and in its place when narrow, no re-collection when shown again, kept scroll and marks, Escape, mark seen, resume packet, recap, the receipt's Catch-up button and the toggle remembered across reloads. |
| `npm run test:executor` | Passed: archive CLI, safe service generation, missing-token refusal, no packaged profile data. |
| Skill | `project-catchup` unit tests (18) passed; installed copy matches the repository. |

## Native smoke and installation

- Desktop: `jarvis_0.13.0_amd64.deb` installed (`dpkg -l` reports 0.13.0); installed `main.cjs`, `webview.js`, `preload.cjs` and `style.css` match the build hashes. `scripts/desktop-test.mjs` passed against the **installed** `/opt/Jarvis/jarvis` (isolated profile), including live Claude and Codex answers, tray hiding and history. The window that was already running was not restarted, so it still runs 0.12.0 until you quit and reopen it.
- VS Code: `saycraft-local.saycraft-vscode@0.13.0` installed from `jarvis-0.13.0.vsix`; installed `extension.cjs`, `webview.js` and `style.css` match the build. `node scripts/vscode-test.mjs` passed in an isolated profile with live Claude and Codex answers. Reload VS Code windows when idle.
- Executor: 0.13.0 extracted to `~/.local/opt/jarvis-executor/0.13.0` (symlink `current` moved; 0.12.0 kept), user unit regenerated with `--print-service` to the new path and still **disabled**; it reports 0.13.0.
- AppImage and Windows ZIP built (unsigned); no Windows installer without Wine.

## Still required

- Catch-up across three to five real reviews of your active projects: time to the next action, unsupported claims, missed changes, noise.
- In VS Code, "Open <project>" for another folder: confirm the draft reaches the new window's composer (the clipboard copy is the fallback).
