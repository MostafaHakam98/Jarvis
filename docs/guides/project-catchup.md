# Project update cards: local prototype

Implemented as a Claude/Codex skill, independent of the Jarvis app. The app feature is [Jarvis Catch-up](catch-up.md); both read the same task receipts, and the app offers this skill's project selection when you first choose what to follow. This prototype collects local evidence on demand and helps an agent write a small set of project cards. It does not watch projects, run tasks, send notifications or change application behavior.

## Install and use

From the Saycraft checkout:

```bash
python3 skills/project-catchup/scripts/install.py
```

The installer copies the [skill](../../skills/project-catchup/SKILL.md) to `~/.codex/skills/project-catchup`, links `~/.claude/skills/project-catchup` to it, and adds a managed [task handoff](../../skills/project-catchup/references/task-handoff.md) section to `~/.codex/AGENTS.md` and `~/.claude/CLAUDE.md`. Existing instructions and configuration are preserved. Original preference files receive a `.before-project-catchup` backup. Run the installer again after editing the repository copy. A conflicting unrelated skill is an error.

Start a new agent session after installation so it can discover the skill and instructions. In Codex use `$project-catchup`; in Claude use `/project-catchup`. You can also ask: “Review my selected projects and tell me the one thing to resume.” The [official Codex instruction guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md) explains global instructions; the [skill guide](https://learn.chatgpt.com/docs/build-skills) explains skill discovery. The receipt is Markdown (version 2): a bold `Handoff · <project> · <status>` line and six labelled bullets, which render as a card in Jarvis and read cleanly in any Markdown viewer. Older `Task handoff v1` blocks are still parsed. Existing agent sessions and exact-output requests may not produce the new task receipt. This is a prompt convention, not enforced telemetry.

Select projects in `~/.config/jarvis-catchup/projects.json`. Installation initially selects only the current folder. Do not register every historical session as a project. For example, replacing `/absolute/projects` with real paths:

```json
{
  "projects": [
    { "name": "Saycraft", "path": "/absolute/projects/Saycraft" },
    { "name": "Bespoke", "path": "/absolute/projects/Bespoke" }
  ],
  "sources": [
    { "kind": "claude", "path": "~/.claude/projects" },
    { "kind": "codex", "path": "~/.codex/sessions" },
    { "kind": "jarvis", "path": "~/.config/Code/User/globalStorage/saycraft-local.saycraft-vscode/chats" }
  ]
}
```

Keep only real source roots. Desktop archives use `platform.storage/chats`, which can be the shared VS Code speech storage; a custom profile or executor may use another directory. The installer adds known archive roots only when they exist. It does not read credentials or auto-register remote-approved repositories.

One-off project selection overrides the configured project list. The config still supplies source roots:

```bash
snapshot=$(mktemp /tmp/project-catchup.XXXXXX.json)
python3 ~/.codex/skills/project-catchup/scripts/catchup.py collect \
  --project "$PWD" --project /absolute/projects/Bespoke --out "$snapshot"
```

The skill reads the snapshot and writes cards in the conversation. The collector itself emits evidence JSON, not model-written summaries. No model/API call occurs inside the script. The snapshot is private (0600); excerpts receive limited pattern-based redaction, which cannot guarantee removal of every secret. Review before sharing. Keep separate configurations/output for employer and personal projects.

## Reading cards

Each card shows what changed, what supports that conclusion, an open decision/owner, and one next action. At most three cards expand at once. All remaining selected projects are accounted for compactly. An old agent claim that tests passed is labelled reported until independent evidence confirms it. Missing sources show limited coverage. Dirty files indicate work, not an emergency.

The first run is a **first look**, not “since you last looked.” Once you have read specific cards, tell the agent which to mark seen. It runs:

```bash
python3 ~/.codex/skills/project-catchup/scripts/catchup.py acknowledge \
  --snapshot "$snapshot" --project "$PWD"
```

Generating, delivering or opening an update never acknowledges it. Acknowledgement stores the captured fingerprints and minimal Git/source baseline in `~/.local/state/jarvis-catchup/seen.json`. Later edits remain visible even when the same file stays modified. A stale acknowledgement cannot overwrite a newer one. Use one collector/acknowledger at a time: this prototype has atomic files but no multiprocess transaction lock. Keep the snapshot until acknowledgement, then delete it when no longer needed. Deleting `seen.json` resets all baselines; corrupt state is reported rather than silently reset.

## Limits and evaluation

The collector checks explicit canonical workspace paths. Symlink aliases collapse; separate worktrees remain separate; subdirectory-cwd sessions are not inferred. Git reads use `safe-git` with timeouts. No tests, builds, remote services or transcript-suggested commands run. Non-Git/unavailable projects remain visible with an error. Smoke directories named `jarvis-workspace-*`, `jarvis-smoke-*` and `jarvis-test-*` are excluded.

Default session window: 14 days, adjustable with `--days` (1 to 90). Per root: at most 600 traversed directories and 600 recent candidate files. Per native candidate: a metadata prefix of up to 256 KiB/32 records identifies the workspace before full transcript reads; unmatched projects do not consume the transcript budget. Per file: 20 MiB. Total full-transcript read budget: 64 MiB. Per project: newest 12 matching sessions within discovered sources. Dirty fingerprints: 200 files, 32 MiB total; directories/submodules are flagged. Budgets and parsing failures are reported. File modification time orders sources; it does not prove task completion. Source loss/window expiry is a coverage delta, not progress. Native/archive copies with matching provider/session IDs are grouped with alias links; uncertain copies remain separate. The agent must not rank by session count.

Native Claude/Codex formats and Jarvis archive v1 are supported. Gemini is visible through Jarvis archives only. Tool outputs, independent test execution, remote CI, job/mission decisions and cross-device activity are outside this prototype. A source excerpt can be partial; a handoff block is still an agent claim. Fingerprints are not an event ledger and cannot reconstruct every intermediate edit.

Use this for three to five real reviews. Note time to find the next action, unsupported claims, missed meaningful changes, noisy cards and whether stopping feels comfortable. Suggested promotion gate: choose an action in under two minutes, no invented verified claims, no accidentally acknowledged work, and no missing selected project across those reviews. Then refine the card contract before implementing the app.

## Verification and removal

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s skills/project-catchup/scripts -p 'test_*.py' -v
python3 /path/to/skill-creator/scripts/quick_validate.py skills/project-catchup
```

Tests cover acknowledgement races against collection, stale/corrupt state, dirty-content edits, Claude/Codex/Jarvis parsing, source coverage, scope exclusions, redaction and installer preservation/idempotence. They do not prove real model behavior or complete provider format compatibility.

To uninstall, remove the two managed sections between `jarvis-task-handoff:start` and `jarvis-task-handoff:end` from your preference files, then remove the installed skill and Claude symlink. Keep unrelated preferences. The private config, snapshots, backups and baseline can be removed separately. Removing the managed sections is safer than restoring an old whole-file backup after later preference edits.
