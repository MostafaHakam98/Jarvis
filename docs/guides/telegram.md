# Connect a Jarvis session to Telegram

Both Jarvis desktop and the VS Code extension include Telegram text, voice notes, approvals and routines. Open **Connections** above the chats and choose **Connect this chat** to connect the selected chat, including its current conversation. Switching to another chat and choosing **Connect this chat** again moves future phone requests there without restarting the bot. The **Connections** button shows a green or red dot while Telegram is on and is tinted while Telegram serves the selected chat.

## Install or upgrade

Build and install the extension from the Jarvis checkout:

```bash
npm run package:extension
code --install-extension apps/vscode/jarvis-0.12.0.vsix --force
```

Run **Developer: Reload Window** after installing. Open your real repository with **File > Open Folder**, then open Jarvis. The commands **Jarvis: Connect this chat to Telegram** and **Jarvis: Connections** are also in the command palette. Telegram requires a trusted, file-backed workspace. In a remote VS Code workspace, the connection and agents run on that remote machine, which has its own credentials and local owner.

Build Linux desktop packages with `npm run build` followed by `node scripts/package-desktop.mjs --linux`. Install the resulting `.deb`, or run the AppImage. The installed desktop app appears as **Jarvis** in the application launcher.

## Connect once, then use one click

If a configured Jarvis session is already connected on this computer, choosing **Connect existing bot** in **Connections** transfers its bot token and pairing to the selected session. There is no new token entry or phone pairing. Credentials cross an authenticated local OS socket and are saved using the receiving host's secret storage. The previous host disconnects before the new host polls; it does not automatically take the connection back.

A move is refused while the old host has active or queued work, a voice note being transcribed, a voice confirmation, an unanswered approval, or an active routine. Finish or stop that work first. One bot controls one host at a time. The desktop window and different VS Code windows can each offer a session, but only an explicit click transfers ownership.

For a new bot:

1. Click **Connections** above the chats.
2. Create a bot once with Telegram's **@BotFather**, disable group joining, and save its token in the password field. The token stays in encrypted secret storage.
3. Use **Open Telegram to pair**, or send the displayed `/start <code>` to your bot from your phone. Codes expire after ten minutes.
4. Once paired, future sessions use the header button. **Connections** separates status, pairing and approved repositories. Saved bot-token controls are folded under **Bot token**; expand that section to replace or remove a token. Disconnect and Unpair remain available alongside the session controls. Disconnect preserves pairing; Unpair revokes it.

If the old host has already closed, its token must have been saved in the new host once before. The shared routing metadata deliberately contains no recoverable bot token. Reopen the configured host to transfer it, or save the same token in the new host. A conflicting environment token override is refused rather than silently replaced.

## Work on a real repository

Open the repository root, select Claude, Codex or Antigravity, and start with **Ask first**. Use the repository root rather than an incidental subfolder. Select the chat you want to continue from the phone, then choose **Connect this chat** in **Connections**.

From Telegram, send `/status`, then a harmless request such as "Read the README and report the test command without modifying files." The request appears in the same chat. Try `/agent codex`, `/mode ask`, `/chats` and `/use <number>`. Full access is never available remotely; Auto requires **Phone requests may** / `jarvis.remoteModeCeiling` to allow it.

The usage strip separates provider quota from context and token usage. **Cache: N% reused** means reused input tokens. File references open at their referenced line. Click a queued message or **Edit** to change it in place; Save (Ctrl+Enter) preserves its position and Cancel (Escape) discards the edit. Replies grow with the panel; **More options > Use full panel width** saves your width preference.

For Arabic recognition, use the downloaded Small model or a larger selected model, and set **Speech language** to `ar` if automatic detection struggles. Model changes replace the worker without restarting the host.

## Leave home while the laptop keeps working

Leave the laptop plugged in, awake and online. Disable automatic suspend while plugged in if you need hourly checks; closing the lid may still suspend it.

If Telegram is connected to **VS Code**, keep that VS Code window running. Hiding its Jarvis panel is fine; closing VS Code stops its connection and routines. No desktop companion is required.

If Telegram is connected to **desktop**, close its window to the tray. Do not choose **Quit Jarvis**. Optional **Start Jarvis at login** starts that profile after login; it does not wake the computer.

The VS Code connection is stored per folder path. If you move the project folder, the extension offers once to copy it, with the folder's chats and saved work, to the new location; the old copy stays in place. That move does not change approved repositories; a moved approved repository is re-approved separately in **Connections** (see [hourly repository updates](#hourly-repository-updates)). See [after you move a project folder](recovery.md#after-you-move-a-project-folder) for the conditions, including opening the folder once with a current build before the move.

Test `/status` from mobile data before leaving. Switching hosts preserves the bot and pairing, but does not copy one host's chat history into another. If changing hosts, open the same repository and paste a short handoff into the destination chat before clicking Connect. Avoid concurrent edits to the same files from separate agents.

## Updates, approvals and attachments from the phone

Enable **Telegram updates for local chats** in desktop Settings, or `jarvis.remoteNotifyLocal` in VS Code Settings, to receive completion/failure pings and approval buttons for new work started locally. It is off by default. Pings identify the chat/project without forwarding full answers. Full-access chats require approval in Jarvis; phone buttons respect the configured ceiling and expire when answered or disconnected.

Set **Approval reminder (minutes)** / `jarvis.remoteAskReminderMinutes` above zero for one reminder per new unanswered approval, including routines. Zero (the default) disables reminders. Answering, stopping or disconnecting cancels the reminder.

Send photos or PNG/JPEG/WebP/GIF documents up to 5 MB and UTF-8 text/code documents up to 32,000 bytes. Add a caption to describe the task; without one Jarvis is asked to inspect the attachment. Files are labeled untrusted reference data and belong only to that request. Unsent local drafts stay untouched. Each media message is a separate request, including album items. Unsupported binaries are rejected.

Agent answers and routine reports support emphasis, links and code formatting. Large replies split safely; very long replies remain Markdown attachments. Status and approval commands remain literal. These features are implemented with automated coverage; phone acceptance is recorded separately in steps 26–29 of the test guide.

## Hourly repository updates

In **Connections**, click **Allow current folder** once. Telegram addresses approved names, never arbitrary paths.

An approval names the folder's real path. If you move or rename an approved repository, Jarvis refuses it (`/open`, routines, missions and Autopilots report that the approved repository moved or changed) until you open the moved folder on the computer and choose **Re-approve here** in **Connections**. The approval then keeps its name and points at the new folder (source only, not yet in an installed build). The offer appears only when:

- the open folder has the same first commits and remote as the repository recorded at approval;
- exactly one approved repository matches it, and its old path no longer holds the repository (a linked worktree or a second clone that still exists is not a move);
- the open folder is not approved already.

Telegram and the phone can never approve or re-approve a repository; there is no command for it. Re-approval changes only the approval: routines, missions and Autopilots created at the old path still refuse to run and must be recreated for the moved folder.

Approvals made before this build have no recorded identity. Each one learns it the next time Jarvis on the computer opens a folder (when it starts with a folder or you switch folders; any folder will do), as long as the approved folder is still at its old path. Open Jarvis once with this build before you move an approved repository. A repository without commits or without a remote has no such identity: it is never offered re-approval and must be allowed again with **Allow current folder** after a move (remove the old entry yourself).

On the computer, click **Routines** above the chats, choose **New routine**, pick the approved repository, set **Every** to `1 hours`, enter the task and choose **Create routine**. The list then offers **Run now**, **Pause**/**Resume**, **Stop**, **Edit** and **Remove**.

From the phone, check `/folders` for the exact name. For a repository named `bespoke`:

```text
/routine create repo-watch 1h bespoke -- Check git status and recent commits. Do not fetch, pull, edit, commit or push. Send a concise update even if nothing changed.
/routine show repo-watch
```

The first run starts shortly, then runs hourly while its host is awake and connected. A local check does not fetch remote commits unless you explicitly request and approve that. Routines use separate agent chats and the exact saved task, with the current phone permission ceiling applied on each run.

```text
/routine list
/routine pause repo-watch
/routine run repo-watch
/routine resume repo-watch
/routine stop repo-watch
/routine every repo-watch 2h
/routine agent repo-watch codex
/routine mode repo-watch plan
/routine task repo-watch -- Summarize repository changes without modifying files.
/routine remove repo-watch
```

Schedules and pending reports persist within their host/profile. Transferring the bot does not transfer schedules; inactive hosts do not run them. After sleep, one overdue run is coalesced instead of replaying every missed hour. Failed deliveries are retained for retry. Test a harmless `1m` routine before relying on hourly updates.

## Other connections

The shared session-connection interface and channel adapter contract separate host/session selection from messaging transport. A future WhatsApp or Jarvis app integration can use this entry point. Those providers are not implemented or offered as working connections yet.

## Away mode

Away requires a current build. Reload VS Code or restart desktop when idle to activate an installed update. Older builds have memory-only queues; the new [recovery implementation](recovery.md) protects work queued after activation. Click **Away** beside Connections, resolve blocked checks and review warnings. Start it before leaving, then use **/away** on mobile data to inspect the host. Desktop Away holds its sleep blocker between jobs; VS Code reports its sleep/window limitations and requires the window to stay running. No existing routine needs to be recreated.

**/away summary** reports running work, pending approvals, routines and recent completions. Changes are sent automatically while Away is on; unchanged summaries are suppressed. **/away off** ends oversight and releases the desktop Away blocker without canceling work. The current session's recent outcomes are kept in memory; existing chat history and routine report persistence are separate. Explicit disconnect, project changes and host shutdown end Away. Closing the laptop lid or manually suspending can still stop work.

User confirmed Telegram text delivery on 19 November 2026. This does not mark the separate voice, timed routine, Windows or remote CI acceptance checks complete.
