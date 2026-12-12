# Telegram remote acceptance test

Use a disposable project folder, one Telegram bot, and your phone on mobile data. Enter the token yourself in Jarvis Settings; never include it in test notes. These checks require a running Jarvis host, a signed-in agent CLI and internet access. Telegram features run in desktop and VS Code; tray and login checks apply only to desktop. Use the updated source build or an updated installed package; a successful build alone does not upgrade installed apps. Automated checks run independently; paired-client, physical playback and mobile-data checks require access to that client/device. Record those results separately.

## Automated checks

```bash
npm run check
npm run test:ui
JARVIS_NO_SANDBOX=1 npm run test:desktop
node scripts/vscode-test.mjs ui
npm run test:voice-note    # Phase 2: the installed speech model reads Telegram's OGG/Opus format
npm run test:voice-reply   # Phase 3: local speech renders and encodes an OGG/Opus sample (no Telegram calls)
```

The sandbox flag is a development workaround for machines where Chromium's sandbox cannot start; see the [desktop development guide](../../apps/desktop/README.md#develop). `test:desktop` uses real Claude and Codex requests and an isolated profile; it removes the Telegram token environment variable and does not connect to your bot. Unit tests use a fake Bot API.

For a UI-only desktop check after building:

```bash
JARVIS_NO_SANDBOX=1 node scripts/desktop-test.mjs ui
```

## Live phone checks

1. Create a bot with BotFather, disable group joining and save its token in Settings. Click **Pair phone**, then send `/start <code>` from your private chat on the phone. Confirm the pairing toast and the paired account in Settings. Verify a wrong code and a second Telegram account cannot issue requests.
2. Send `Reply with PONG without tools`. Confirm a separate phone chat opens without activating it (it starts as **Phone**, then takes the request as its title), the request has a **from Telegram** badge, one status message updates to done, and the phone receives PONG.
3. In the phone chat choose an agent that requests tool approval, select **Ask**, and disable prompt enhancement for this smoke test if desired. Ask from the phone to create `telegram-poc.txt` in the scratch project. Approve on the phone, then inspect the file. Ensure no **Always** button appears.
4. Request another change. Answer its approval on the desktop. Confirm Telegram updates the approval message and removes the buttons. An old button must not execute another action.
5. Ask for a plan and a question (including a multi-select question). Exercise the plan buttons, toggle options and press **Done**; exercise **Other…** followed by a typed answer. Confirm the desktop records the same answers.
6. Send a long-running request and a follow-up. Check `/status`, `/chats` and `/use <number>`. Use `/stop`; pending asks should expire and queued work should remain paused. Try `/new` after the chat is idle.
7. Turn **Keep running when closed** off and leave **Phone remote (Telegram)** on. Close the desktop window and continue from the phone on mobile data. Verify the turn completes while the window remains hidden. Open Jarvis again from the tray.
8. With **Notify when done** on, start a desktop request, then switch to another application. Check completion, failure and waiting-for-approval system notifications. Click one to open its chat. Switch notifications off and confirm the next turn is silent. System Do Not Disturb must be off for this check.
9. Turn Remote off while a request is waiting. New phone commands and old buttons must stop working. Resolve the pending work on the desktop, turn Remote on, and check a new phone request works. Unpair and confirm Remote is off; restart Jarvis and confirm it stays off.
10. Pair again, quit Jarvis from the tray, restart it, and check the pairing persists. Send a new request; previous messages must not replay and old approval buttons must be stale. Test one bot at a time to avoid Telegram polling conflicts.

### Voice notes (Phase 2)

11. Record an English voice note: "Create a file named voice-note.txt containing the word spoken". Confirm the bot replies `Heard: "…"` with your words, the request appears in the phone chat with a **from Telegram** label, and the approval and answer follow as for text. Send a typed message while a note is being transcribed; it must not wait.
12. Record a note mixing Arabic and English, for example "ممكن تشغل الـ tests وتقولي إيه اللي فشل". English terms should stay in English letters. Turn on **Confirm phone voice notes** in Settings, record another note, and check that nothing is queued until **Send**; **Cancel** sends nothing. Record a note longer than two minutes and confirm it is refused.
13. Check the first-use download with a model this computer does not have yet. The desktop app reuses the VS Code extension's speech downloads when they exist, so a fresh profile alone is not enough on a machine that already has them: in Settings set **Local speech model** to one not downloaded (for example **Tiny**, about 75 MB), then send a voice note. The selected-model change replaces the worker automatically; no app restart is required. Confirm the bot says voice notes are getting ready, that a text message works while the model downloads, and that the note is transcribed afterwards. Set the model back to **Small** when done.

Restart is not needed for step 13. If testing a restart separately, **Quit Jarvis** in the tray or **File > Quit** stops the whole app, including Telegram. Closing the window keeps it running in the tray while Remote is on and a tray is available; that does not restart the application. Changing the speech model resets its worker automatically. After quitting, relaunch with the same profile and project. For the development instance used here:

```bash
npm run desktop -- --no-sandbox --profile .tmp/jarvis-dev /tmp/jarvis-telegram-poc
```

The bot token must also be available after restarting. A token supplied through `JARVIS_TELEGRAM_BOT_TOKEN` is not saved: launch from a terminal that still has it exported, or save the same bot's token through **Settings > Phone remote (Telegram) > Save token** using the system keyring. Do not put the token in this guide or test results. Pairing persists in the same profile, so pairing again is unnecessary. Wait for the green dot on **Connections** before sending the first-use voice note. If the dot stays red (**Telegram offline**), check the token source and connection status in Settings first. If confirmation is on, use **Send** after transcription to submit the request.

### Voice replies (Phase 3)

14. Use your normal **Local speech model** (**Small** or your selected **Medium**), keep **Speech language** on automatic for mixed Arabic and English, and wait for the green dot on **Connections**. Leave **Phone voice replies** at **Voice** (the default). Record "Reply briefly that the voice reply works, without using tools." Check that the full text arrives and a separate playable voice bubble follows. Play it on Android and, when available, iOS. Record a short Arabic request too; the spoken reply should follow the written reply's language. Speech recognition quality and correct reply language are separate checks.
15. Send the same request as text. Confirm only text is returned. Set **Phone voice replies** to **Always**, send another typed request and check for text plus a voice bubble. Set it to **Off**, send a voice request and confirm only the transcription and written answer arrive. Restore **Voice**.
16. In **Ask** mode, send a voice request to create `voice-reply.txt` in the scratch project. Confirm the approval buttons appear without waiting for audio, then hear the short approval prompt. Use **Allow** or **Deny** and verify that the desktop records that choice. Exercise plan and question buttons too. If you answer on the desktop before the prompt audio is ready, the stale audio should not arrive. Voice replies never approve an action themselves.
17. Ask for an answer containing a short explanation, a code block and a table. Check the voice note stays brief and leaves the code and table in the full written answer. While a reply's audio is being prepared, send `/status` or another typed request: text must remain usable. Turn Remote off or unpair before audio finishes and check that late audio does not arrive. Restore Remote and the pairing as needed. Do not treat the local encoder check as proof of phone playback.

### Approved repositories, agent/mode controls and routines

18. In desktop Settings, allow the current scratch repository. Check `/folders`, then `/open <name>`. A raw path, unknown name or a folder whose approval was revoked must be refused. Try switching during a visible chat's active or queued work; it must be refused. Approve a second scratch repository and switch by its name while idle. Then move an approved scratch repository that has a commit and a remote (rename its folder): `/open <name>` must be refused as moved or changed, and nothing from the phone may approve it. Open the moved folder on the computer: **Connections** must offer **Re-approve here** for it. Choose it; the entry keeps its name and shows the new path, the offer disappears, and `/open <name>` then works.
19. Use `/agent codex`, `/agent`, `/mode plan` and `/mode`. Confirm the selections reach the phone chat without activating it on the desktop. `/mode full` must be refused. `/mode auto` must be refused with the phone ceiling at Ask. Agent/mode changes during active or queued work must be refused. Restore Ask.
20. Create `/routine create acceptance-check 1m <approved-name> -- Read this repository's README and reply with a short summary. Do not edit files or use network tools.` Check the creation acknowledgement, `/routine list`, `/routine show acceptance-check`, and its first Telegram report. Verify the desktop project does not switch to the routine's repository. A different Telegram account must not control it. Routines use exact stored prompts, with no enhancer call.
21. Test `/routine pause acceptance-check` (future runs pause), `/routine run acceptance-check` (one run while paused), `/routine resume acceptance-check`, `/routine every acceptance-check 1h`, and `/routine task acceptance-check -- Summarize repository status without making changes.` Set its agent and mode through `/routine agent` and `/routine mode`. Full and modes beyond the desktop ceiling must be refused. Changes during an active run must require Stop first.
22. Use a routine that requires a tool approval in Ask mode. Confirm the button arrives with the routine name, only your paired account can answer it, and the correct routine continues. Answer an Other question as typed text. Test `/routine stop acceptance-check` during work and verify it is also paused. Unpairing or revoking its repository must cancel active work and pause future schedules.
23. Create a harmless routine, quit and restart the same profile, and verify its schedule persists. Let Telegram disconnect around completion and confirm the saved report arrives after reconnecting. Suspend longer than one interval, wake the laptop and verify one overdue run instead of a flood. Check that only one routine runs at a time. Remove acceptance routines with `/routine remove <name>` afterwards.
24. Enable Start Jarvis at login, sign out and sign in on the target OS, and verify this profile starts in the tray with its pairing and routines retained. Test disabling the setting. This is a manual Linux/Windows acceptance check; the unit test only verifies entry generation/removal. Keep the laptop awake and online for scheduled execution.
25. In VS Code, install the newly built VSIX, reload the window and open a real repository. Check the cache/context usage strip at sidebar and wide widths, and change a downloaded speech model without restarting. Click a named local README link ending in `:156` and verify the editor opens at line 156. Queue a request behind an active one, click **Edit** or its text, then save and cancel edits; its queue position must stay the same. Expand the panel and check that reply text grows; toggle **More options > Use full panel width** off and reopen the panel to verify the narrower preference persists. Click Connect Telegram in the extension and send a phone request; it must reach the selected existing chat. Switch chats and connect again. Test an idle handoff to desktop and back without pairing again; active work must block the move. Verify Disconnect preserves pairing and Unpair revokes it. Keep the owning host open while using Telegram. Follow [the full walkthrough](../guides/telegram.md).

### Local notifications, reminders, attachments and formatting

26. In desktop Settings enable **Telegram updates for local chats**, or in VS Code Settings enable **Jarvis: Remote Notify Local** (`jarvis.remoteNotifyLocal`). Start a new local request and verify one Telegram completion ping identifies the chat/project, without the full reply. In Ask mode start work requiring approval and answer from Telegram; confirm the correct local chat continues and desktop answers invalidate old buttons. Full-access chats must offer no phone approval buttons. Disable the setting and start another local request; no local-turn pings should arrive. Phone-started requests must continue to work normally.
27. Set **Approval reminder (minutes)** / `jarvis.remoteAskReminderMinutes` to `1`. Leave a new approval waiting and verify exactly one reminder arrives after a minute; its original buttons still work. Answer another approval before a minute passes and verify no reminder. Test cancellation through Stop and disconnect. Restore `0` if reminders are unwanted. Routine approvals use the same setting.
28. Send a photo with a caption, a PNG/JPEG document and a short UTF-8 `.txt`/`.md` file. Verify the caption is the request and the attachment appears in the selected chat; an image reaches the agent as an image, while text is labeled untrusted reference data. Keep an unsent desktop attachment in the composer and verify it is neither sent with the phone request nor removed. Send an oversized image (over 5 MB), oversized text (over 32,000 bytes), or unsupported binary document; expect a readable rejection. Send typed text during a download; text must stay usable. Each media message is a separate request; albums are not combined into one request.
29. Ask for a reply with headings, bold/italic, an HTTPS link, inline code, a code block containing `<`, `>` and `&`, and enough code to span two messages. Verify formatting, complete code and links on the phone. Literal HTML must display as text. Approval commands stay literal. Very long replies still arrive as `answer.md`. Check a routine report too.

## Record results

To exercise the installed Linux desktop binary with an isolated profile, run `JARVIS_DESKTOP_EXECUTABLE=/opt/Jarvis/jarvis node scripts/desktop-test.mjs ui`. This does not connect the smoke test to your real bot. The VS Code UI smoke test additionally exercises native Telegram Connect, selected-chat delivery, authorization and Disconnect with a fake adapter. Unit tests cover cross-host ownership, concurrent startup, handoff, revoked pairing, bot-scoped offsets and long Linux profile paths.

Live status: **basic text requests, voice input and the repaired Telegram connection are user-confirmed. The explicit remaining voice-policy, approval, routine, OS-startup and new steps 26–29 still need recorded results. Automated coverage is not live phone acceptance.**

Record the date, Jarvis version, operating system, agent used, whether the phone used mobile data, checks passed/failed and relevant screenshot paths. Do not include bot tokens, active pairing codes or private message contents. Update the verification notes in `apps/desktop/README.md` and `docs/verification/README.md` only after the live run succeeds.

## Current verification boundaries

Use the [verification register](README.md) for the current open gates and [queue-recovery acceptance](recovery.md) for restart behavior. Existing voice, timed routine, Windows and physical phone checks remain open until their results are recorded. Historical native Linux smoke needed an X11 fallback after a Wayland compositor crash.
