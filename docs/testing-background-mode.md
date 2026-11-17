# Testing background mode (Phase 0) by hand

Phase 0 of the [remote control plan](remote-control-plan.md) adds four things to test:
- the tray icon and its status line;
- **Keep running when closed**;
- no idle sleep while a chat works;
- a clean exit on SIGTERM.

The tray's "Waiting for you" line comes from the new `waiting` field on `ChatWorkspace.openChats` (`apps/vscode/src/workspace.ts`).

These steps start a **separate development instance** with its own profile. Running Jarvis panels in VS Code, an installed Jarvis, and their agent processes are not touched. Nothing here kills processes by name: every signal goes to the PID of the instance you started. Why this is safe is explained in [Run a separate instance next to others](../apps/desktop/README.md#run-a-separate-instance-next-to-others).

## 0. Before you start

Use two terminals: **A** runs Jarvis and shows its log; **B** is for the checks. In **both**:

```bash
cd ~/Desktop/Personal/Saycraft
export JARVIS_DEV="$PWD/.tmp/jarvis-dev"   # separate profile: its own lock, settings, state and PID file
```

In **A** only, make a scratch folder for the agents to work in, so test chats stay out of your real projects:

```bash
export SCRATCH=$(mktemp -d /tmp/jarvis-scratch-XXXX); echo "$SCRATCH"
```

In **B**, note what is running now, to compare at the end:

```bash
pgrep -c -f "codex app-server"          # agent helpers of the instances already running
```

## 1. Build and start the development instance (terminal A)

Pick the line that matches where you are:

```bash
# Normal terminal (GNOME Terminal), before any sudo fix: development-only flag, sandbox off for this run
npm run desktop -- --no-sandbox --profile "$JARVIS_DEV" "$SCRATCH"

# VS Code's integrated terminal: its AppArmor profile allows Chromium's sandbox, so no flag is needed
env -u ELECTRON_RUN_AS_NODE npm run desktop -- --profile "$JARVIS_DEV" "$SCRATCH"

# Normal terminal after installing the jarvis-dev AppArmor profile (option 1 in the desktop README): sandbox on
npm run desktop -- --profile "$JARVIS_DEV" "$SCRATCH"
```

Without `--no-sandbox` from a normal terminal you get the `setuid_sandbox_host.cc` FATAL and SIGTRAP; the launcher then prints the options. See [Sandbox on Ubuntu](../apps/desktop/README.md#sandbox-on-ubuntu-development).

Expected in terminal A after the build:

```text
Jarvis dev: PID 12345, profile /home/.../Saycraft/.tmp/jarvis-dev, sandbox OFF (--no-sandbox, development only), PID file /home/.../.tmp/jarvis-dev/jarvis-dev.pid
```

A line like `ERROR:media/gpu/vaapi/vaapi_wrapper.cc ... vaInitialize failed: unknown libva error` may follow. It is harmless: Chromium's GPU process (note its PID differs from the main PID) could not start hardware video decoding (VA-API) on this machine. Jarvis plays no video, so there is nothing to fix.

A window titled `Jarvis · /tmp/jarvis-scratch-XXXX` opens. Keep terminal A open: it reports when this instance exits. If you ran step 0 in this terminal only, open terminal B and repeat the `cd` and `export JARVIS_DEV=...` lines there.

## 2. Make sure you are looking at the new instance (terminal B)

```bash
PID=$(cat "$JARVIS_DEV/jarvis-dev.pid"); echo "$PID"
ps -o pid,lstart,args -p "$PID"                 # .../node_modules/electron/dist/electron .../apps/desktop --jarvis-profile=.../.tmp/jarvis-dev ..., started just now
pgrep -f -- "--jarvis-profile=$JARVIS_DEV"      # finds the same PID by its profile; matches no other Jarvis
pgrep -a -P "$PID" | grep -v electron           # this instance's own agent helpers (codex app-server, gemini --acp, ...)
```

How to tell it apart from the old ones:
- **The VS Code extension instances** run inside VS Code (`/usr/share/code/code ... extensionHost`), and their `codex app-server` processes are children of VS Code, not of `$PID`.
- **The tray icon** belongs to the new instance. The extension has no tray icon, and neither did Jarvis builds before Phase 0.
- **The window title** shows the scratch folder.

## 3. Default: closing still quits

1. Click the Jarvis tray icon in the top bar. The menu shows **Jarvis: Idle**, Open Jarvis, an unticked **Keep running when closed**, a disabled Phone remote (coming soon), and Quit Jarvis.
2. Close the window (X). Terminal A prints `Jarvis dev: PID <PID> exited with code 0`, and `$JARVIS_DEV/jarvis-dev.pid` is gone.
3. Start it again with the same command as in step 1, and refresh the PID in terminal B: `PID=$(cat "$JARVIS_DEV/jarvis-dev.pid")`.

## 4. Turn on Keep running when closed

1. Tick **Keep running when closed** in the tray menu, or switch it on under Settings (gear icon), where it is the first row.
2. Check it was saved in the development profile only:
   ```bash
   cat "$JARVIS_DEV/settings.json"                                    # {"runInBackground": true}
   grep -s runInBackground ~/.config/Jarvis/settings.json || echo "normal profile unchanged"
   ```

## 5. Working and waiting status (the `waiting` field)

1. In the window, choose **Codex** or **Claude**, keep the mode on **Ask first**, and send:
   > Create a file named notes.txt containing the word hello. Then run `sleep 45` four times, as four separate shell commands, one after another. Then say done.
2. When the approval card appears, open the tray menu. The first line reads **Jarvis: Waiting for you**. That is `openChats[].waiting` for this chat.
3. Optional, two chats: click **+ Chat** and send the same request there. With both waiting, the tray reads **Waiting for you in 2 chats**. Answer one: **Waiting for you**. Answer both: **Working on 2 chats**. Keep only one running for step 6, by pressing Esc or Stop in the other.
4. Approve the file creation (and any `sleep` approvals). The tray reads **Jarvis: Working on 1 chat**.

## 6. Close while it works, and come back

1. While the turn runs, close the window (X). The window disappears, but the process stays: `ps -p "$PID"` still lists it, and terminal A prints nothing. The first time, a notification says **Jarvis keeps running**.
2. The tray still reads **Working on 1 chat** (or **Waiting for you** if another approval comes up).
3. Sleep is blocked: `gnome-session-inhibit --list` includes `.../Saycraft/node_modules/electron/dist/electron: Electron (suspend)`. Other apps may list their own entries; this one is identified by its path.
4. Bring the window back in any of these ways:
   - choose **Open Jarvis** in the tray menu;
   - run the step 1 command again: the launcher prints `Jarvis PID <PID> already uses the profile ...; bringing its window forward`, and the PID file is not changed.

   The transcript shows the progress, and later the final answer.
5. When the chat is done, the tray reads **Jarvis: Idle**, and `gnome-session-inhibit --list` no longer lists the Electron entry.

## 7. Quitting still quits, with the setting on

1. Close the window (it hides), then choose **Quit Jarvis** in the tray menu. Terminal A prints `exited with code 0`. Start it again (step 1) and refresh `PID`.
2. With the window open, press **Ctrl+Q**. Same result. Start it again and refresh `PID`.

## 8. SIGTERM exits cleanly, and only this instance (terminal B)

This is what logout and shutdown send.

1. Optionally start another turn from step 5 and close the window to the tray.
2. Record this instance's helpers, then signal exactly its PID:
   ```bash
   PID=$(cat "$JARVIS_DEV/jarvis-dev.pid")
   pgrep -P "$PID" > /tmp/jarvis-dev-children.txt; wc -l < /tmp/jarvis-dev-children.txt
   kill -TERM "$PID"
   ```
3. Terminal A prints `Jarvis dev: PID <PID> exited with code 0` within a second or two, and `$JARVIS_DEV/jarvis-dev.pid` is removed.
4. None of its helpers are left:
   ```bash
   for p in $(cat /tmp/jarvis-dev-children.txt); do ps -p "$p" > /dev/null && echo "still running: $p"; done; echo checked
   ```
   Only `checked` should print.
5. The other instances are untouched: your VS Code Jarvis panels still answer, and `pgrep -c -f "codex app-server"` shows the same count as in step 0.

Do not use `pkill`, `killall` or `kill $(pgrep electron)` for this test. They match by name, and VS Code and other apps are Electron too.

## 9. Optional: a real idle-suspend timeout

This changes a system setting for a few minutes. With the development instance running and **Keep running when closed** on:

```bash
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 120   # suspend after 2 idle minutes on AC
```

Send the step 5 request, approve it, close the window and leave the computer alone. It should not suspend while the chat works, and should suspend about 2 minutes after it is done. The screen may still turn off; that is expected. Then restore the setting:

```bash
gsettings reset org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout
```

Closing the laptop lid still suspends, by design.

## 10. Automated checks (no sudo)

```bash
npm run check                                   # typecheck, unit tests (including openChats.waiting and the background controller), build
node scripts/desktop-test.mjs ui                # from VS Code's terminal; uses its own throwaway profile
JARVIS_NO_SANDBOX=1 node scripts/desktop-test.mjs ui   # the same from a normal terminal without the AppArmor fix
```

The smoke test uses its own temporary profile and folder, so it also runs next to other instances.

## Afterwards: close and clean up

1. Quit the instance: **Quit Jarvis** in the tray menu, Ctrl+Q in the window, or `kill -TERM "$(cat "$JARVIS_DEV/jarvis-dev.pid")"`. Terminal A prints `exited with code 0`, and the launcher removes `$JARVIS_DEV/jarvis-dev.pid` by itself.
2. A PID file is left behind only if the launcher itself was killed (for example with `kill -9`). Remove it only when its process is gone:
   ```bash
   f="$JARVIS_DEV/jarvis-dev.pid"; [ -f "$f" ] && ! ps -p "$(cat "$f")" > /dev/null && rm -- "$f"
   ```
3. Remove the scratch folder (in terminal A, where `$SCRATCH` is set; `/tmp` is also cleared at reboot):
   ```bash
   case "$SCRATCH" in /tmp/jarvis-scratch-*) rm -rf -- "$SCRATCH" ;; esac
   rm -f /tmp/jarvis-dev-children.txt
   ```
4. Keep or remove the development profile. Keeping `.tmp/jarvis-dev` (ignored by git) means the next run keeps its settings. To start fresh, remove it only while no instance uses it, because it holds the lock:
   ```bash
   pgrep -f -- "--jarvis-profile=$JARVIS_DEV" || rm -rf -- "$JARVIS_DEV"
   ```
5. Optional leftovers outside the repository:
   - the agents' sessions for the scratch folder, under `~/.claude/projects/` and Codex's session history;
   - the saved Jarvis chats for that folder, in the shared speech folder.

   They are harmless. They only show up in the conversation picker and the history for that scratch path, which is never reused.

Your normal profile `~/.config/Jarvis` was never used.
