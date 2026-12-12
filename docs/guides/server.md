# Always-on Jarvis executor

The optional executor runs Jarvis's existing chat, Telegram, approval, checkpoint and routine engine under Node without an Electron or VS Code window. Run it on a machine that stays powered and online to work from Telegram while your laptop is off.

This is a self-hosted worker, not a hosted subscription or VM provisioning system. It starts no public HTTP listener. It does not copy laptop files, credentials or live sessions to a server. Work happens in the selected host's checkout; uncommitted laptop changes are not automatically present.

## Prepare the chosen host

Use a Linux server with Node 22+, Git and enough storage/RAM for your project and any local speech models. Install and sign in to the provider CLIs you want on **that host**, under the service's user account. Claude Code, Codex and Antigravity (`agy`) use their normal CLI authentication; Jarvis does not copy their credentials from the laptop. Existing provider setup instructions and the Windows optional-tool selections remain applicable to their platforms.

Clone your real repository, preserve its agent instructions, and install/test its dependencies. Start with the phone permission ceiling set to **ask**. Telegram can change the selected provider with **/agent claude**, **/agent codex** or **/agent antigravity**, and **/mode ask|auto|plan** stays within the configured ceiling.

Use a separate Telegram bot for the server initially. If reusing the laptop's bot, stop its old poller first: machine-local ownership cannot coordinate two different machines. Pair the phone once on the server. Cross-machine session migration and automatic repository synchronization are not implemented.

## Build and package

From the Jarvis checkout:

~~~bash
npm ci
npm run check
npm run package:executor
~~~

The archive is under **apps/executor/release/**. Extract it into a stable location on the selected host. It contains the built Node entry, Agent SDK and helper resources, with no profile data, bot token or CLI credentials. It requires the host's Node and provider CLIs.

## Configure and pair once

Create a private environment file and edit it locally. Keep it outside repositories:

~~~bash
install -d -m 700 "$HOME/.config/jarvis-executor"
touch "$HOME/.config/jarvis-executor/telegram.env"
chmod 600 "$HOME/.config/jarvis-executor/telegram.env"
~~~

Put **JARVIS_TELEGRAM_BOT_TOKEN=your_bot_token** in that file. Do not send it in a chat. Then, replacing the example paths with your actual installation and checkout:

~~~bash
node --env-file "$HOME/.config/jarvis-executor/telegram.env" \
  /opt/jarvis-executor/dist/main.cjs \
  --folder "$HOME/code/my-project" \
  --data "$HOME/.local/share/jarvis-executor" --pair
~~~

Send the printed one-time **/start <code>** command in your bot's private Telegram chat. Pairing and routing persist in the private data directory; subsequent starts do not need **--pair**. Select your provider with **/agent** and inspect **/status** before requesting work.

Settings are in the data directory's **settings.json**. They use the same keys without the **jarvis.** prefix, for example **remoteModeCeiling**, **localSpeechModel**, **speechLanguage** and CLI paths. The environment holds the bot token; it is not written to settings/state or the ownership cache. Local voice resources prepare on demand, not at startup.

## Run as a Linux user service

Print a unit using the same Node executable and stable installation paths:

~~~bash
install -d -m 700 "$HOME/.config/systemd/user"
node /opt/jarvis-executor/dist/main.cjs \
  --folder "$HOME/code/my-project" \
  --data "$HOME/.local/share/jarvis-executor" \
  --print-service --environment-file "$HOME/.config/jarvis-executor/telegram.env" \
  > "$HOME/.config/systemd/user/jarvis-executor.service"
systemctl --user daemon-reload
systemctl --user enable --now jarvis-executor
systemctl --user status jarvis-executor
journalctl --user -u jarvis-executor -n 50
~~~

Stop the foreground pairing process before starting this service. Ensure the service environment's PATH includes your provider CLI installations, or set their absolute paths in settings. For operation after logging out, arrange user lingering with the host administrator; a user service alone does not guarantee it survives logout. See the [systemd service reference](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html).

The unit restarts failed processes, limits stop time and terminates its child process group on shutdown. SIGINT/SIGTERM stop polling and agents. With the queue-recovery source changes, ordinary queued/active requests are recovered paused. Review them through `/chats`, `/use` and `/queue`; uncertain work requires explicit retry confirmation. See [restart recovery](recovery.md). Older builds report an unclean shutdown without preserving ordinary queue payloads. Jobs record runs interrupted by the restart and report them without rerunning; missions stop at the step boundary and ask before retrying. Undelivered reports stay in the outbox. The service does not override laptop lid/sleep policy; its host must stay awake. The boot folder is the explicit **--folder** argument; approved repository choices remain persisted for **/folders** and **/open**.

## Acceptance still required

Development tests use fake Telegram and provider adapters, temporary repositories and isolated ownership paths. No real bot is taken over and no cloud machine is deployed by those tests. Verify real phone delivery, provider login, sleep/logout/restart behavior and voice on the chosen server before relying on unattended work. Existing Windows and phone acceptance gates remain unchanged.

## Jobs, missions and email

From 0.12.0 the executor runs [calendar and interval jobs](jobs.md) with timezone-aware schedules, run history, change-aware reports and a durable outbox, and runs [missions](missions.md) with Jarvis-run verification and a Telegram decision queue. Set the default timezone once with `/routine tz Area/City`, because servers usually run in UTC. To send reports by email, add `JARVIS_SMTP_URL` (and `JARVIS_SMTP_FROM` when needed) to the same private environment file as the bot token, restart the service, then verify each address with `/email add`. `/agenda` previews what the server will do next.

Jobs and missions share one work slot on the host and use the executor's selected checkout. WhatsApp is not implemented.
