# Jarvis desktop

The Jarvis panel as its own window, for Ubuntu and Windows, without VS Code. Same agents, same voice, same prompt enhancement, same conversations: Jarvis runs your installed **Claude Code**, **Codex**, or **Antigravity** (`agy`) with the login you already have.

Everything in the [VS Code guide](../vscode/README.md) applies, except where this page says otherwise.

**Jarvis Remote** includes Telegram text control, voice notes, routines and desktop completion notifications, with bounded speech/RPC waits and profile recovery.

## Install

On Windows, setup offers Claude/Codex CLI checkboxes plus private Node, Git, Python and VS Code. Install the Antigravity CLI yourself. Existing CLIs are kept; provider sign-in remains separate. See [Windows setup and acceptance](../../docs/guides/windows.md).

| System | File in `apps/desktop/release/` | How |
| --- | --- | --- |
| Ubuntu (recommended) | `jarvis_<version>_amd64.deb` | `sudo apt install ./jarvis_<version>_amd64.deb`, then open **Jarvis** from the app grid, or run `jarvis` |
| Ubuntu (no install) | `Jarvis-<version>-linux-x86_64.AppImage` | `chmod +x Jarvis-*.AppImage && ./Jarvis-*.AppImage`. Needs FUSE 2 (`sudo apt install libfuse2t64`), or run it with `--appimage-extract-and-run` |
| Windows | `Jarvis-<version>-win-x64.zip` | Unzip anywhere (for example `%LOCALAPPDATA%\Programs\Jarvis`) and run `Jarvis.exe`; pin it to Start or the taskbar |
| Windows (installer) | `Jarvis-Setup-<version>-x64.exe` | Only built when packaging on Windows, or on Linux with Wine. Installs for your user by default |

The .deb also installs the AppArmor profile Ubuntu 24.04 and later need for Electron's sandbox. The Windows files are not code-signed, so SmartScreen may warn: **More info → Run anyway**. The installer and `Jarvis.exe` include the Jarvis icon and package version, including when built on Linux with Wine. The Windows build targets x64; installation, microphone access and agent execution still need testing on a Windows machine.

Install the agent CLI before the first start. Click the account name below the provider tabs to sign in, sign out or switch accounts from the shared **Accounts** sheet, including [several Claude or Codex accounts and automatic switching on usage limits](../vscode/README.md#several-accounts-and-usage-limits). See [Antigravity setup and capabilities](../../README.md#accounts-antigravity-and-spoken-replies).

## Use

1. Click **Open a folder** (or **Ctrl+O**). Jarvis remembers it next time. `jarvis ~/code/my-project` opens a folder directly.
2. Pick **Claude**, **Codex**, or **Antigravity**, then type or speak.

| Shortcut | Action |
| --- | --- |
| Ctrl+Alt+Space | Start or stop speaking (in the Jarvis window) |
| Ctrl+Alt+J | Bring Jarvis forward and start speaking, from any app (where the desktop allows global shortcuts; most Wayland sessions do not) |
| Ctrl+O | Open another folder |
| Ctrl+N / Ctrl+P | New chat / switch conversation in the active chat |
| Ctrl+, | Settings |
| Esc | End voice chat; otherwise cancel recording or stop the agent and pause queued work |

Settings (the gear) are the same as the extension's `jarvis.*` settings, but kept separately in the app's own settings file. The optional OpenAI voice key is stored encrypted with the system keyring (Windows DPAPI, or the GNOME keyring on Ubuntu).

Chat display options, collapsible thinking, queued follow-ups (including **Send now** to steer the active run), dropped files, saved/imported history and approvals inside voice chat use the same implementation as the extension. See the [workflow guide](../vscode/README.md#follow-up-while-it-works).

Use **+ Chat**, the **Chats** dropdown and **Split** to keep several conversations open. On narrow windows, Split stacks panes vertically. Settings opened from a pane show that chat's model and enhancement choices; voice configuration and keys are shared. See [working in several chats](../vscode/README.md#work-in-several-chats).

### Dashboard

**Dashboard** in the bar (or the rail on wide windows) docks beside the chats, like Catch-up and Autopilot; only one of them is open at a time, and Esc hides it. It shows:

- **Headline numbers:** open chats (working, waiting for you, queued), logins with quota left and when the next full one frees up, chats active this week, and tool steps with their success rate. Open chats jumps to a chat that waits for you; an Autopilot tile appears once one is set up.
- **Plan usage:** every signed-in login of Claude, Codex and Antigravity with its fullest window as a dial and each window as a bar with its reset. **Use here** moves the chat in front to that agent and login.
- **Activity:** this folder's saved chats over the last 14 days, stacked by agent, and the agent mix of all saved chats.
- **Open now** and **Recent chats:** go to an open chat, or open a saved one in the current chat.

The numbers come from what Jarvis already keeps: the saved chat archives of the open folder, the open chats, and the same usage readings as the usage board (reused for three minutes; reading never sends a model request). Saved chats record when each chat was last active, not when each message was sent, so the chart counts a chat on its last active day. Tokens and cost over time are not tracked yet.

## Keep working in the background

Jarvis puts an icon in the system tray (on Ubuntu, the top bar). Its menu shows what the chats are doing (**Idle**, **Working on 1 chat**, **Waiting for you**) and has **Open Jarvis**, **Keep running when closed** and **Quit Jarvis**.

- **Keep running when closed** (also in Settings, off by default): closing the window hides it to the tray instead of quitting. Chats, their running agents and queued requests keep working. Bring the window back with **Open Jarvis** in the tray menu, by starting Jarvis again (app grid or `jarvis`), or with Ctrl+Alt+J where global shortcuts work. Quit with **Quit Jarvis** in the tray menu, **File > Quit** or Ctrl+Q. Logging out or shutting down quits normally.
- The first time the window hides, a notification says that Jarvis is still running.
- **Notify when done** (Settings, on by default): when Jarvis is hidden or unfocused, a system notification reports completion, failure, or a pending approval/question. Click it to bring Jarvis forward and open that chat. Stop is silent. System notification permissions and Do Not Disturb still apply.
- **No idle sleep while an agent works.** While any chat is working (including while it waits for your approval), Jarvis asks the system not to suspend: on Ubuntu this shows as an "Electron (suspend)" inhibitor in `gnome-session-inhibit --list`. The screen may still turn off. When every chat is idle, normal sleep returns.
- **Testing it by hand:** [docs/verification/background.md](../../docs/verification/background.md), which also works while other Jarvis instances run.
- **Limits.** Closing the laptop lid, choosing Suspend yourself, or a low battery still suspends the computer, and work pauses until it wakes. Hiding the window stops voice recording and spoken replies, as minimizing does. Without a tray (some desktops have none), closing the window quits as before, even with the setting on.

## Phone remote with Telegram

The Telegram POC controls this running desktop app in its currently open project folder. The phone can submit text requests and voice notes, follow progress, receive written and spoken replies and respond to permissions, plans and questions. The same requests and approvals appear in the desktop transcript. Incoming photos/images and UTF-8 text files are supported; calls remain a future phase. Approved repository switching, agent/mode selection and scheduled routines are available from Telegram.

### Set up

1. In Telegram, open the official [@BotFather](https://t.me/BotFather), use `/newbot`, and create a bot for this Jarvis instance. Use `/setjoingroups` to disable group joining. See [Telegram's BotFather guide](https://core.telegram.org/bots/features#botfather).
2. Open Jarvis **Settings** (Ctrl+,). At the bottom, paste the bot token into **Phone remote (Telegram)** and click **Save token**. The token is encrypted using Electron's system keyring; saving fails if secure storage is unavailable. Do not put the token in source files or send it in a chat.
3. Click **Pair phone**. This turns Remote on and shows a six-digit code. In your bot's private chat, send `/start <code>` within ten minutes. The code works once; Jarvis then shows a pairing confirmation. Reopen Settings to see the paired account.
4. Open a project folder on the desktop, then send your bot a request. Jarvis opens a separate chat for the phone without switching away from your desktop chat. It starts as **Phone** and, like every chat, is then named after its first request; phone messages in it carry a **from Telegram** label, and `/status` names it. Requests use that chat's selected agent and prompt enhancement; review enhancement runs automatically for phone requests.
5. Leave **Phone requests may** at **Ask** initially. Every tool approval that the agent requests has **Allow** and **Deny**, with no remote **Always** button. **Auto** permits edits in the project folder without asking, subject to the agent's sandbox; remote requests never run with Full access.

While Remote is on, the bar above the chats shows a green **Telegram** label when polling works. A dropped poll retries with an immediate catch-up request; one transient failure does not turn an established connection red. Repeated failures or another program polling the same bot show **Telegram offline**, and Jarvis keeps retrying. The desktop uses Electron's native network stack and retries transient failures when reading bot details or downloading notes. Startup logs include timestamps and token-safe socket error codes. The **Phone remote (Telegram)** row in Settings shows the same state as **Connected** or **Not connected**.

Turn on two-step verification in your Telegram account. Use one bot per running Jarvis profile: another program polling the same bot causes Telegram conflicts. For development, `JARVIS_TELEGRAM_BOT_TOKEN` can supply a token instead of encrypted storage; it takes precedence over a saved token, and is never written to settings.

### Commands and replies

| Command | Action |
| --- | --- |
| `/help` | Show the commands and current project folder |
| `/status` | Show the phone chat, agent, activity and queued request count |
| `/chats` | Number the open desktop chats |
| `/use <number>` | Send subsequent requests to a chat listed by `/chats` |
| `/new` | Start a new conversation in the phone chat |
| `/stop` | Stop that chat, expire pending approvals and pause queued work |
| Any other text | Queue a request in the phone chat |

Approvals and plans have buttons. Each question has its own message; multi-select questions have toggle buttons and **Done**. Choose **Other…**, then type an answer as your next text message. Answering on the desktop updates the phone message and removes its buttons. Old buttons cannot answer a new request.

One status message follows each phone turn, with progress edits at most every three seconds. Completion sends the written answer with supported Markdown rendered as escaped Telegram HTML, split into up to three messages; longer answers arrive as `answer.md`. Long plans arrive as `plan.md`. Phone turns follow the existing ten-request queue limit; there is also a twenty-message-per-minute inbound limit. Quota failures report the limit and preserve the request in the paused queue.

### Photos and files from Telegram

Send photos or PNG/JPEG/WebP/GIF documents up to 5 MB, or UTF-8 text/code documents up to 32,000 bytes. The caption supplies the task; without it Jarvis inspects the attachment. Downloads require the paired account and are bounded before and during reading. Each message becomes a separate request with untrusted reference data, preserving desktop composer drafts. Albums are not combined. Unsupported binary files are refused. See live checks 26–29 in the test guide for the new notification, reminder, file and formatting acceptance scenarios.

### Voice notes

Record a voice note in the bot chat instead of typing. Jarvis transcribes it on this computer with the same local speech recognition as the desktop microphone (the **Local speech model** and **Speech language** settings), replies `Heard: "…"` and then queues it as a spoken request, so prompt enhancement treats it like something you said. Notes are handled one at a time in the order they arrive; text messages keep working meanwhile.

- Notes of up to two minutes work; longer ones are refused before they are downloaded.
- The first voice note downloads the speech model if this computer does not have it yet. The bot says so, text messages work meanwhile, and the note is transcribed once the model is ready.
- With **Confirm phone voice notes** on in Settings, the phone shows what was heard with **Send** and **Cancel**, and nothing is queued until you press **Send**.
- Only the paired account's notes are downloaded. Audio stays in memory and is never written to disk or uploaded anywhere except through Telegram itself.

To check that this computer can read Telegram's voice format (OGG with Opus audio), run `npm run test:voice-note`; it transcribes a bundled fixture with the installed model. Pass a saved voice note and the words you said to check a real one: `npm run test:voice-note -- note.ogg "run the tests"`.

### Voice replies

By default, a voice request receives the full written answer plus a short voice note containing its opening prose (at most 600 characters). Code and tables stay in the written answer. Typed requests receive text. **Phone voice replies** in Settings can instead speak every phone request or turn phone speech off. The existing **Reply voice** and **Natural English voice** settings choose the local voice; the reply's Arabic or English prose determines its language.

Approval prompts also receive a short voice note when the policy calls for speech. Use the Telegram buttons to approve, deny, accept a plan or answer questions; a spoken "yes" is not an approval. If an ask is answered before its audio is ready, that stale audio is discarded. Text and buttons arrive without waiting for speech generation, and remain usable if speech fails.

Replies are rendered locally, encoded in memory as OGG/Opus using the speech environment's pinned PyAV, and uploaded with Telegram's [sendVoice](https://core.telegram.org/bots/api#sendvoice). The natural voice may need its one-time setup. No audio plays on the computer for phone replies. To check the installed renderer and encoder without contacting Telegram, run `npm run test:voice-reply`; it writes a sample to `.tmp/voice-reply-check.ogg`. Android and iOS playback still need the live checks below.

### Background behavior and security

While **Phone remote (Telegram)** is on, closing Jarvis hides it to the tray even if **Keep running when closed** is off. The tray can switch Remote off; **Unpair** also stops polling and disables Remote. Quitting Jarvis disconnects it. The computer must remain awake and online; this feature does not wake a sleeping computer.

Only the paired Telegram user in the paired private chat can submit commands or press approval buttons. Group messages, forwarded messages, edits and other accounts are ignored. Pairing metadata and the per-bot polling offset are persisted; approval tokens stay in memory and expire on resolution, unpairing, restart or folder changes. The bridge uses outbound HTTPS long polling, with no inbound listening port. See the [Bot API reference](https://core.telegram.org/bots/api#getupdates).

Telegram bot conversations are not end-to-end encrypted; requests and replies travel through Telegram. `remote.log` in the Jarvis user-data folder records event kinds, request lengths and voice note durations, without message content, what was said, pairing codes or bot tokens. Desktop system notifications cover all chats. Optional **Telegram updates for local chats** sends short completion/failure pings and approval controls within the phone ceiling. **Approval reminder (minutes)** sends one reminder per new unanswered approval; zero disables it. Both preferences are off by default and also available in VS Code.

### Verification

Automated checks cover pairing, authorization, commands, approvals and stale buttons, message ordering, rate limits, reply splitting, bot offsets, cancellation, desktop notifications and mode ceilings. Browser checks cover the Telegram transcript badge, masked token field and pairing controls. Desktop smoke checks use an isolated profile without a real bot token and exercise settings, the tray and close-to-tray behavior.

**Basic Telegram text and voice input were confirmed by the user after the connection and speech fixes. Full acceptance is still pending.** Follow [phone acceptance checks](../../docs/verification/telegram.md) with your bot and a phone on mobile data. This is the remaining acceptance gate for the Phase 1 POC; automated fake Bot API tests do not establish live Telegram delivery. Windows tray and notification behavior also require a Windows run.

## Differences from the extension

- **No editor context.** There is no "selected code" or "current file"; attach files with the paperclip, or paste or drop images.
- **Microphone.** Ubuntu with PipeWire records on the system, with automatic stop when you pause. Windows uses the window's microphone: click the mic again when you are done (Windows asks for microphone permission once).
- **Spoken replies.** Ubuntu plays replies through PipeWire, PulseAudio or ALSA, like the extension. On Windows, replies are read with the installed Windows voices; the natural Piper voice is used when no Windows voice matches the language and Python or `uv` is installed.
- **Local speech recognition** needs `uv` (recommended: `winget install astral-sh.uv` on Windows) or Python 3.10 to 3.13. If the VS Code extension already downloaded the speech engine and models on this computer, the desktop app reuses them instead of downloading again.
- **Agents on Windows.** Jarvis finds `claude.exe`/`codex.exe` and npm installs (`claude.cmd`, `codex.cmd`) on PATH and in the usual per-user folders. If it cannot, set the full path under Settings.

## Develop

```bash
npm run desktop                 # build, then open the app from source (your normal profile)
npm run desktop -- --profile .tmp/jarvis-dev /tmp/scratch   # separate profile, lock and PID file; opens /tmp/scratch
npm run desktop -- --no-sandbox # development only, when Chromium's sandbox cannot start (see below)
npm run test:desktop            # the real app with a throwaway folder: UI, settings, picker, tray, one turn per agent (Claude's runs hidden in the tray)
node scripts/desktop-test.mjs ui    # the same without agent requests (still checks the tray menu and closing to the tray)
npm run package:desktop         # AppImage + .deb + Windows zip (+ installer with Wine or on Windows) in apps/desktop/release/
npm run package:desktop:win     # rebuild source, then Windows x64 installer + zip; fails if Wine is missing on Linux
```

For a Windows installer from Linux without installing Wine on the host, use the electron-builder Wine container (Docker required, after `npm ci` on the host):

```bash
docker run --rm --user "$(id -u):$(id -g)" \
  --env HOME=/tmp --env WINEPREFIX=/tmp/jarvis-wine \
  --volume "$PWD:/project" --workdir /project \
  electronuserland/builder:wine npm run package:desktop:win
```

This rebuilds the app before packaging and writes `apps/desktop/release/Jarvis-Setup-<version>-x64.exe`. Share that single `.exe`; it contains the app and Electron runtime, so Node.js is not required on the tester's machine. The tester still needs an installed, signed-in agent CLI, and `uv` or a supported Python for local speech recognition. The regular `package:desktop` command still produces a ZIP without an installer if Wine is unavailable.

`npm run desktop` runs [scripts/desktop-dev.mjs](../../scripts/desktop-dev.mjs). It starts `node_modules/electron/dist/electron` directly, so the PID it prints is the app's main process. It removes `ELECTRON_RUN_AS_NODE`, which VS Code's terminal sets, so `env -u ELECTRON_RUN_AS_NODE npm run desktop` and plain `npm run desktop` behave the same. It passes `--no-sandbox` only when you ask for it. Packaged builds never use this script.

### Sandbox on Ubuntu (development)

If `npm run desktop` stops with `FATAL:...setuid_sandbox_host.cc ... chrome-sandbox is owned by root and has mode 4755` and `exited with signal SIGTRAP`, the cause is Ubuntu's user namespace restriction, not the build. Since Ubuntu 23.10, `kernel.apparmor_restrict_unprivileged_userns = 1` (check with `sysctl kernel.apparmor_restrict_unprivileged_userns`) lets only programs whose AppArmor profile grants `userns` create the namespaces Chromium's sandbox uses. These programs have such a profile:
- the installed app (`/etc/apparmor.d/jarvis` for `/opt/Jarvis/jarvis`, installed by the .deb);
- VS Code (`/etc/apparmor.d/code`), and everything started from its terminal inherits it.

The Electron in `node_modules` has none. So from a normal terminal, Chromium falls back to the setuid helper `chrome-sandbox`, which npm installs without root ownership, and aborts. The launcher detects this and prints the options below.

| Option | Sudo | Sandbox | How long it lasts |
| --- | --- | --- | --- |
| 1. AppArmor profile for the development Electron (recommended) | Once | On | Until removed; survives `npm ci`, because the path stays the same |
| 2. Start from VS Code's integrated terminal | No | On | Every launch from there |
| 3. `npm run desktop -- --no-sandbox` (or `JARVIS_NO_SANDBOX=1`) | No | **Off**, for that run only | Every launch where you pass it |
| 4. Make `chrome-sandbox` a root-owned setuid helper | Once per Electron install | On | Until `npm ci` or an Electron update replaces the file |
| 5. `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` | Yes | On | Until reboot. Weakens the protection for every program; not recommended |

Option 1, run from the repository root (the profile matches this checkout's Electron path, the same way the .deb's profile matches `/opt/Jarvis/jarvis`):

```bash
sudo tee /etc/apparmor.d/jarvis-dev >/dev/null <<EOF
abi <abi/4.0>,
include <tunables/global>

profile jarvis-dev "$PWD/node_modules/electron/dist/electron" flags=(unconfined) {
  userns,
  include if exists <local/jarvis-dev>
}
EOF
sudo apparmor_parser -r /etc/apparmor.d/jarvis-dev
# To remove it later: sudo apparmor_parser -R /etc/apparmor.d/jarvis-dev && sudo rm /etc/apparmor.d/jarvis-dev
```

Option 4:

```bash
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

`--no-sandbox` turns off Chromium's process sandbox for every process of that run, including the view's renderer, which otherwise runs with `sandbox: true`. Use it only for local development of your own checkout. `npm run test:desktop` from a normal terminal needs the same choice: `JARVIS_NO_SANDBOX=1 npm run test:desktop`, or any of options 1, 2 or 4.

### Run a separate instance next to others

A development instance can run alongside the VS Code extension and an installed Jarvis:

- **Single-instance lock.** It is per profile: Electron keeps it as `SingletonLock` in the profile folder. The installed app and `npm run desktop` both default to `~/.config/Jarvis`. A second launch on the same profile only brings the running window forward and exits; the launcher says so and names the PID that holds it. Use `--profile <folder>` (it sets `JARVIS_USER_DATA`) for a separate lock, settings, state and keys. With `--profile`, the PID is also written to `<folder>/jarvis-dev.pid` and removed on exit, and the main process carries `--jarvis-profile=<folder>` in its command line, so `pgrep -f -- "--jarvis-profile=<folder>"` finds exactly that instance. Chromium overwrites `/proc/<pid>/environ` with its process title, so the environment is not a reliable way to tell instances apart.
- **The VS Code extension** has no lock and is not affected: it lives inside VS Code's processes.
- **Ports and lock files.** Jarvis opens no network ports and uses no other lock or PID files. Agents, speech and voice helpers talk over stdio and are children of the instance that started them.
- **Shared on purpose:**
  - **Agent logins and sessions** (`~/.claude`, `~/.codex`, `~/.gemini/antigravity-cli`): do not continue the same conversation in two instances at once.
  - **The extension's speech folder**, when it exists (speech engine, models, and saved Jarvis chats, one file per chat), so nothing is downloaded twice. A separate scratch folder keeps test chats apart from your real projects.

The desktop app shares all of its logic with the extension: `apps/desktop/src` only adds the window, a platform adapter (settings, secrets, files, dialogs), the bridge that gives the view the same messaging API it has in VS Code, and background mode (`background.ts`: tray status, sleep blocking, close-to-tray decision; wired in `main.ts`). Desktop-only settings, such as `runInBackground`, are declared in `settings.ts` and do not appear in VS Code.

## Repositories, phone controls and routines

In Settings, **Allow current folder** approves the open repository for Telegram. **Revoke** removes access and stops its routines. `/folders` lists approved names; `/open <name>` switches the visible project only when its chats are idle with no queued work. Phone messages cannot approve arbitrary paths.

Use `/agent claude|codex|antigravity` and `/mode ask|auto|plan` for the phone chat, and `/account` to see or switch the [account](../vscode/README.md#several-accounts-and-usage-limits) each agent uses (`/account claude work`). Without an argument they report its choices. Auto requires the desktop phone permission ceiling; Full is unavailable. Stop active work and clear queued requests before changing agents or modes.

Create routines from **Routines** above the chats: choose a name, an approved repository, an interval, the agent, the mode and the task, then manage each one with **Run now**, **Pause**/**Resume**, **Stop**, **Edit** and **Remove**. The dialog and Telegram share the same saved routines, owner and permission ceiling. From the phone, create an hourly check with `/routine create repo-watch 1h my-project -- Check repository status and recent commits without modifying files, and send a concise update.` Use the approved name from `/folders`. The first run starts shortly; subsequent checks run while Jarvis is running, awake and connected to Telegram. Routines use separate chats and exact saved prompts, with no repeated prompt-enhancement call. Tool approvals appear on the phone. Schedules and pending reports survive restarts, only one routine runs at a time, and missed intervals after sleep do not become a catch-up flood. Routines are bound to their creating account and approved canonical path. Unpairing pauses them.

From 0.12.0 a routine's schedule can also be a calendar time in your timezone (`weekdays@08:30`, `mon,thu@18:30@Europe/London`, `monthly@1@09:00`); the dialog previews the next runs and keeps a run history with delivery status. Reports can be limited to changes or failures, held during quiet hours, and sent to verified email. **Missions** in the same dialog (or `/mission new`) run an approved multi-step plan with verification Jarvis runs itself; waiting decisions appear under **Waiting for you** and as Telegram buttons. See [jobs](../../docs/guides/jobs.md) and [missions](../../docs/guides/missions.md).

`/routine help` lists create, list/show, pause/resume, run once, stop/remove, agent/mode, interval and task-edit controls. Pause affects future runs; Stop also cancels the active run. A local repository check does not fetch remote commits unless the saved task explicitly requests it. Use **Start Jarvis at login** to start this profile hidden in the tray after signing in. It does not wake the laptop or prevent idle suspend between runs.

See [Work in VS Code, then continue through Telegram](../../docs/guides/telegram.md) for the real-project setup and [live acceptance checks](../../docs/verification/telegram.md). The VS Code extension also includes the bridge. Open **Connections** and choose **Connect this chat** to connect the selected chat, or **Connect existing bot** to transfer an idle bot between hosts without pairing again. The same dialog manages first-time setup and Disconnect; its toolbar button shows a green or red dot while Telegram is on. Only one host polls at a time; routines remain saved in their originating host.

## Checkpoints, browser context and tool connections

The desktop shares code checkpoints, selected-file restore and Telegram checkpoint commands with the extension. The shared review provides a searchable file list, a wrapping line diff, Before/After views and a persistent selected-file restore bar. Binary, permission-only and truncated previews are identified explicitly. Use **More options → This chat → Code checkpoints**; review and confirm before restoring. Coverage excludes ignored files and common credentials, and restore refuses later edits or overlapping tasks. Snapshots do not cover external services or databases.

**Browser preview** in the same menu opens an isolated installed Chrome/Chromium window for a loopback development server. Select an element or attach errors/screenshots to the current chat, review the attachment and send it explicitly. Set **Preview browser** if automatic detection fails. It requires a local graphical host.

**Tool connections (MCP)** is available in the same menu and through **Connections**. Provider CLIs retain configuration/credentials; Jarvis lists names/status and offers supported add/remove/authentication controls. Complete active work before modifying connections. Advanced configuration and Antigravity MCP authentication use native provider tools. VS Code inline editor suggestions are extension-only.

For Telegram/routines without either window, see [always-on executor setup](../../docs/guides/server.md). A chosen host needs its own repository and signed-in provider CLIs; deployment and phone acceptance remain separate.

## Away mode

Use **Away** beside Connections for readiness and a live work dashboard. Connect/pair Telegram to the selected project, review provider/power/sleep checks, acknowledge any warnings and choose **Start Away mode**. Jarvis requests sleep prevention while Away is on, including idle time between routines. Closing its window keeps Telegram running in the tray when a tray is available; **Quit** still stops it.

Away summaries report running/queued work, pending approvals, routines and recent completions to the paired phone using short chat/routine titles and states, without full request/reply bodies. Existing phone permission limits apply. Use **/away**, **/away on**, **/away on-reviewed**, **/away off** and **/away summary** from Telegram. End Away to release its sleep demand; busy chats retain their own blocker. No OS sleep preference or task permission is changed.

Keep the laptop plugged in and the lid open. Manual suspend, shutdown and losing network access still interrupt work. Readiness is a point-in-time check; account availability can change. Away does not restart automatically after quitting or migrate work to a server.

Checkpoint capacity bounds protection rather than blocking the chat: each snapshot holds up to 10,000 files and 64 MB, with files that have uncommitted changes first, then source/configuration files, smallest first. Larger repositories continue with an informational **limited coverage** notice. Review the excluded-file list; excluded files cannot be restored. Genuine snapshot I/O failures still pause the request. These limits do not protect external effects such as changing disks or remote systems.

## Restart recovery

The current source journals ordinary queued/active requests, including their attachment payloads and provider options, in the selected profile. Reopening restores them paused. Interrupted or unacknowledged work requires Review retry and explicit acknowledgement before Resume/Send now; actions may already have happened. The paired phone can inspect/remove/allow/resume through `/queue`. This also works on the executor. See [recovery behavior and limits](../../docs/guides/recovery.md). Older running builds keep their memory-only queues until the updated source is installed and activated.
