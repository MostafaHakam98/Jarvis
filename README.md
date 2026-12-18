# Jarvis

Version **1.1.0** adds code context to VS Code chats (`@`-mentions, drag and drop, and editor, Source Control and terminal commands), a first Chrome side panel, chat file links that open from the folder the agent worked in, and one agent layer for skills, context, models and usage. It builds on 1.0.0, which brought multi-account routing, Antigravity, Autopilot, Connections, Catch-up and the Yonder ACP bridge into one release, with a navigation rail on wide desktop windows.

Talk to **Claude Code**, **Codex**, or **Antigravity**: speak or type a request, watch the agent work, answer its approvals and questions, and continue the conversation, without opening a terminal. Jarvis comes as a VS Code side panel and as a desktop app for Ubuntu and Windows.

User guides: [VS Code extension](apps/vscode/README.md), [desktop app](apps/desktop/README.md), [Chrome side panel](apps/chrome/README.md) (first version, Linux, unpacked extension).

Jarvis includes [code checkpoints, browser context, MCP management and opt-in editor suggestions](apps/vscode/README.md#code-checkpoints), plus an optional [always-on Telegram executor](docs/guides/server.md). Start with the [documentation index](docs/README.md), [product vision and roadmap](docs/product/roadmap.md), and [verification register](docs/verification/README.md).

[Away mode](docs/guides/away-mode.md) provides host readiness, a work/approval dashboard and paired Telegram summaries. Desktop can hold its sleep blocker between jobs; VS Code reports OS sleep limitations. The current source adds [durable queue recovery](docs/guides/recovery.md): saved work reopens paused, and interrupted requests require review before retry. Build/install the updated source and restart/reload when idle to activate it; queues in older running builds remain memory-only.

## How it works

```
 Jarvis view (webview)          extension host                         your installed CLIs
 ─────────────────────────        ───────────────────────────────        ──────────────────────────
 composer, mic, transcript  ◄──►  JarvisPanel ─ Chat ─┬─ ClaudeAgent ──► Agent SDK ──► claude (your login)
 approval / question cards        Voice (pw-record or     ├─ CodexAgent ──► codex app-server (JSON-RPC, your login)
                                                          └─ AntigravityAgent ──► agy acp (ACP JSON-RPC, your login)
                                  browser mic → local multilingual Whisper, optional OpenAI STT)
```

- **Concurrent chats.** **+ Chat** opens an independent chat; the switcher and **Split** show one or several at once in either host. [ChatWorkspace](apps/vscode/src/workspace.ts) owns one panel/refiner/adapter pair per chat, and mounted child views retain separate drafts, images and scroll positions. Models and enhancement settings are scoped per chat; archives keep their existing format and location.
- **History and files.** Drop files, folders and images into chat (from the file manager, or from the VS Code Explorer and tabs with Shift held), and mention files, symbols, tabs, problems, Git changes and terminal output with `@`. See [Add code context](apps/vscode/README.md#add-code-context). Browse saved chats, import Claude/Codex session files or Jarvis exports, and export full conversations between hosts. Archives are isolated by workspace.
- **Shared chat workflow.** Enter queues follow-ups without interrupting a run; Stop pauses the queue. Thinking folds separately from replies. Chat display offers compact spacing and follow-latest controls, and voice approvals are answered inside the active call. See the [workflow guide](apps/vscode/README.md#follow-up-while-it-works).
- **One flow for all three agents.** `Chat` ([apps/vscode/src/chat.ts](apps/vscode/src/chat.ts)) owns the transcript and the turn lifecycle. Each agent implements the same small interface ([agents/types.ts](apps/vscode/src/agents/types.ts)): list conversations, load history, run a turn, and ask the user through the view.
- **Claude** ([agents/claude.ts](apps/vscode/src/agents/claude.ts)) runs your installed `claude` through the Agent SDK in headless mode with `--resume`. Tool permissions arrive through `canUseTool` and are shown as approval cards. `AskUserQuestion` and `ExitPlanMode` become question and plan cards. Your user, project and local settings and `CLAUDE.md` still apply.
- **Codex** ([agents/codex.ts](apps/vscode/src/agents/codex.ts)) keeps one `codex app-server` process per panel. Command and file-change approvals arrive as JSON-RPC requests and are answered from the view. If `~/.codex/config.toml` names a model your account cannot use, Jarvis falls back to the account's default model (or `jarvis.codexModel`).
- **Antigravity** ([agents/antigravity.ts](apps/vscode/src/agents/antigravity.ts)) keeps one `agy acp` process per panel and speaks the Agent Client Protocol. Models come from the CLI (the same list as `agy models`). Command approvals arrive as ACP permission requests and are answered from the view.
- **Two hosts, one panel.** `JarvisPanel` ([panel.ts](apps/vscode/src/panel.ts)) talks to its host only through the `Platform` interface ([platform.ts](apps/vscode/src/platform.ts)): settings, state, secrets, file and conversation pickers, and messaging with the view. [extension.ts](apps/vscode/src/extension.ts) implements it with the VS Code API; [apps/desktop/src/platform.ts](apps/desktop/src/platform.ts) with Electron, where the same view bundle runs in a window and brings its own folder button, picker and settings sheet.
- **Background mode and notifications (desktop app).** A tray icon shows whether chats are idle, working or waiting for you. With **Keep running when closed**, closing the window hides it to the tray while agents keep working, and Jarvis blocks idle sleep while a chat is busy. Completion, failure and approval notifications appear when the window is hidden or unfocused; clicking one opens its chat. See [keep working in the background](apps/desktop/README.md#keep-working-in-the-background).
- **Jarvis Remote.** Open **Connections** in either host and choose **Connect this chat**. Set up your bot once; later connections reuse pairing and hand the connection between hosts without competing pollers. Pair your Telegram account in Connections to send text requests or voice notes (transcribed locally), follow progress, receive written answers and short local voice replies, and answer approvals from your phone. Remote on keeps the app in the tray; requests respect an Ask/Auto ceiling and never receive Full access. Approved repository switching, `/agent` and `/mode` are available from Telegram. Scheduled jobs (`/routine`, daily/weekly/monthly calendar times in your timezone, change-only reports, quiet-hour digests, Telegram and verified email delivery) and missions (`/mission`: an approved plan run one step at a time with verification Jarvis runs itself, answered through `/decisions` buttons) are managed from Telegram or **Routines** in the toolbar. See [jobs](docs/guides/jobs.md) and [missions](docs/guides/missions.md). **Autopilot** (its own pane in the workspace bar, and `/autopilot`) carries a repository through a roadmap to an endpoint while you are away, with stop rules you choose, gates where you act, cross-model review, per-item commits and quota fallback: see [Autopilot](docs/guides/autopilot.md). Incoming photos/text files, formatted answers, optional local-chat completion/approval pings and one-shot approval reminders are implemented in both hosts. See [Telegram setup and limits](apps/desktop/README.md#phone-remote-with-telegram). Basic text/voice operation is user-confirmed; the [live phone acceptance check](docs/verification/telegram.md) records the remaining scenarios. See [the VS Code and Telegram walkthrough](docs/guides/telegram.md).
- **Shared skills, handoff and usage.** Jarvis supplies file-backed skills and the task receipt convention across agents. Agent switches carry compact context and reuse native sessions when returning. The gauge opens plan usage for all agents and accounts. Antigravity effort variants are grouped; GPT entries explicitly route through Codex when Antigravity offers none. See [models and skills](apps/vscode/README.md).
- **Conversations are shared** with the CLIs and the official extensions: the picker lists the same sessions for this folder. The last conversation per agent is remembered per workspace.
- **Voice** ([voice.ts](apps/vscode/src/voice.ts)) records with Linux PipeWire (`pw-record`, with silence detection) or the webview microphone, then transcribes locally with multilingual Whisper. First use prepares an isolated Python environment and downloads the model. Optional OpenAI STT remains available. Voice conversation mode reads replies using browser/system voices and resumes listening after playback; approvals still apply.
- **Attachments and usage**: image paste/drop/file selection sends native image blocks to each provider. The panel displays existing account connection status and provider-reported quota/token/context usage when available.

## Accounts, Antigravity and spoken replies

Click the account name under the provider tabs to open **Accounts**. Sign in, continue in your browser, cancel sign-in, or sign out without opening another extension. Claude and Codex can keep [several accounts](apps/vscode/README.md#several-accounts-and-usage-limits) (for example personal and work) and switch between them without signing out; on a usage limit Jarvis moves to another account, then to the next agent. Credentials stay with the installed CLI, in a separate CLI home per account; Jarvis does not copy them. Account changes refresh all panes and wait until active work has finished or stopped. Paused queues can stay while you switch accounts, including immediately after a recent sign-in; their requests are kept and wait for **Resume queue**. Environment credentials must be changed in the environment.

Install the [Antigravity CLI](https://antigravity.google/docs/cli/) (`agy`), sign in once by running `agy`, then choose **Antigravity**. Jarvis runs [`agy acp`](https://antigravity.google/docs/cli/acp/) for streamed answers, thinking, tool approvals, images, model discovery (Gemini 4 Neon, Carbon and Hydrogen, the orchestrators, and Claude models served through Antigravity), cancellation, session resume and the native session list. The account row shows the quota from `agy usage`. Modes map to agy's own: **Ask first** uses `default`, **Auto** `accept-edits`, **Full access** `auto` (Jarvis allows the remaining requests itself, except in unattended Autopilot turns), **Plan** `plan`. In `default`, agy edits files in the workspace without asking and asks before commands; this is agy's behavior, not a Jarvis setting. Mid-turn steering, subagent controls and tool-free prompt enhancement are not supported: choose Claude or Codex to enhance Antigravity requests, or **Send as written**. Chats saved while Gemini was the third provider open as Antigravity chats; their Gemini sessions cannot be resumed in agy. With a signed-in agy 1.5.27 account, the integrated adapter was checked for model discovery, streamed plan-mode replies, conversation resume and session list/load, and a real JarvisPanel request returned the expected reply with Autopilot context. Automated tests cover mode mapping, permissions and cancellation. Sign-in and sign-out from Accounts were not exercised.

**Listen** under an answer reads clean prose and stops on a second click or Escape. Local English speech upgrades to Kokoro in the background (about 115 MB once); Piper handles other languages and fills in until it is ready. `jarvis.replyVoice: "light"` keeps Piper only; `"system"` uses eSpeak. Choose an English voice with `jarvis.kokoroVoice`. Panes share one warm engine, and host playback stops the previous pane's reply. Remote and Windows browser playback retain their existing fallback behavior.

The desktop palette uses slate surfaces and clearer text contrast. Provider accents, responsive account sheets, visible focus, focus containment, and reduced-motion support are shared with the extension; VS Code retains its selected theme. Transitions respond to actions and streamed text does not restart entrance animations.

## Develop

Requirements: Node.js 22+, VS Code 1.106+ (for the extension), and at least one installed agent CLI: `claude`, `codex`, or `agy` (Antigravity).

```bash
npm ci
npm run check              # typecheck, unit tests, build (extension and desktop app)
npm run test:ui            # the real view bundle in headless Chrome; screenshots in .tmp/ui/
npm run test:live          # real Claude + Codex turns in a temp folder (uses a little of your plan)
node scripts/vscode-test.mjs ui # native multi-chat UI, commands and settings migration
node scripts/vscode-test.mjs   # the extension inside a separate, isolated VS Code window
npm run test:desktop       # the desktop app with an isolated profile; screenshots in .tmp/desktop/
npm run package:extension  # apps/vscode/jarvis-<version>.vsix
code --install-extension apps/vscode/jarvis-1.1.0.vsix
npm run install:local      # check, then install the extension and Yonder bridge on this machine and smoke-test them
npm run desktop            # run the desktop app from source
npm run package:desktop    # AppImage, .deb and Windows zip (installer too on Windows or with Wine) in apps/desktop/release/
```

Press **F5** for an Extension Development Host. Set `JARVIS_CHROME_PATH` or `JARVIS_CODE_PATH` if Chrome or VS Code live elsewhere (legacy `SAYCRAFT_*` overrides still work).

## What is and is not verified

- Unit tests cover the chat lifecycle, both adapters (fake SDK and scripted Codex server), Markdown safety and audio capture.
- `test:live` and the VS Code smoke test exercise real Claude Code and Codex logins, approvals, resume, history and plan mode. `test:desktop` runs the desktop app (from source) on Linux with real turns, the settings sheet, the conversation picker, the tray menu, and a Claude turn that finishes while the window is hidden in the tray.
- Windows support (finding `.exe` and npm `.cmd` installs, the browser microphone, Windows voices) is covered by unit tests for CLI discovery only; the Windows build has not been run on Windows yet.
- Voice UI lifecycle is tested with simulated input. Local recognition needs the downloaded model and Python; actual microphone quality, dialect accuracy and latency depend on your hardware. Speech output depends on installed voices. See the user guide for limitations.
- If the same conversation is open in the official Claude panel at the same time, that panel does not live-refresh with turns made here.

The VS Code extension package/view IDs, internal state keys and desktop application ID retain their legacy spelling to preserve upgrades, saved keys, histories and shortcuts. See [compatibility identifiers](apps/vscode/README.md#compatibility-identifiers).

Development: [build and recovery](docs/development/README.md), [architecture](docs/development/architecture.md), [verification and limitations](docs/verification/README.md), [competitor research](docs/research/competitors.md).
