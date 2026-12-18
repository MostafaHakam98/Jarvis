# Jarvis in Yonder

Jarvis can run as a stdio ACP agent. The bridge reuses Jarvis's Claude, Codex and Antigravity adapters and prompt enhancement. It exposes chat, tool approvals, provider switching and native conversation resume. Autopilot, Catch-up and Telegram remain in the Jarvis hosts; the bridge shows Autopilot status with `/autopilot`, answers a waiting Autopilot decision with `/autopilot decide`, and with `/autopilot notify here` posts and asks each new Autopilot question in a thread.

## Build and configure

Run `npm run build` in this repository. The executor output includes `apps/executor/dist/acp.cjs` and its sibling `claude-agent-sdk.mjs`. Keep both files together when installing to a stable directory outside the build tree. Run `node /absolute/path/acp.cjs --help` for the CLI options.

On a machine already set up like this one, `npm run install:local` does the whole update: it runs `npm run check`, installs the extension and bridge only where the built bytes differ (backing up the previous bridge to `<dir>.backup-<time>`), starts the installed bridge with a throwaway data folder to check that `/jarvis` answers, and restarts the `yonder-hub` user service only when the bridge changed and every hub thread is idle. It writes a report to `.tmp/install-local.json`. Options: `--skip-check`, `--no-extension`, `--no-bridge`, `--no-restart`, `--bridge-dir DIR` and `--hub-service NAME`. Reloading VS Code windows stays a manual step. A Yonder editor window starts its own bridge for its Jarvis threads, which the hub restart does not replace; the installer lists any bridge still running the previous code, so restart that window (or stop that process and start a new Jarvis chat).

Add a custom server to Yonder's `agent_servers` setting, using absolute paths for Node and the installed bridge:

```json
{
  "agent_servers": {
    "jarvis": {
      "type": "custom",
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/acp.cjs", "--agent", "claude", "--enhance", "auto"],
      "env": {
        "JARVIS_CLAUDE_PATH": "/absolute/path/to/claude",
        "JARVIS_CODEX_PATH": "/absolute/path/to/codex",
        "JARVIS_ANTIGRAVITY_PATH": "/absolute/path/to/agy"
      }
    }
  }
}
```

Sign in through the provider CLIs on the hub machine. A hub runs the configured agent on the selected machine. Configuring Jarvis on this laptop does not install it on SSH machines; select the local machine unless a remote installation has been separately authorized.

The existing laptop setup uses `~/.local/lib/jarvis-acp`, `~/.config/yonder/settings.json` and the `yonder-hub` systemd user service. The editor connects to the hub at `100.83.195.54:7766`. The hub token stays in Yonder's private token file and editor keyring.

## Thread controls and boundaries

- `/jarvis` shows this thread's provider, mode, enhancement setting and native conversation ID.
- `/agent claude`, `/agent codex` or `/agent antigravity` switches provider. The new provider starts a new conversation and receives a handoff brief with your next request: the previous provider's saved history (or this process's recent turns when that history cannot be read), within the same budget the Jarvis chat uses. The brief is saved with the thread and is sent again until a turn completes. Switching again before the new provider has answered keeps the existing brief.
- `/autopilot` lists the running and paused Autopilots with their progress, current item and how many decisions wait for you; `/autopilot <name>` (or `/autopilot show <name>`) shows one Autopilot with each waiting decision, its options, its id and what to type to answer it. `/autopilot decide <id> <option>` answers one decision, for example `/autopilot decide 1a2b3c4d done` for a gate. The bridge answers these without a provider turn. Start, pause, resume and stop an Autopilot in Telegram or the Autopilot pane; the bridge refuses those actions.
  - **Answering a decision.** The option is the word shown after `Answer:` (`done`, `skip`, `apply`, `fix`, `retry` and so on), not the button label. The host that holds Telegram takes the answer through the same path as a Telegram button, as the paired owner: the Autopilot must be yours, the decision must still be waiting and must offer that option, so a repeated or late answer, an unknown id or an option the decision does not offer is refused with the reason and changes nothing. The bridge answers what `/autopilot <name>` lists, an Autopilot's own decisions (gates, roadmap changes, reviews, the endpoint, time limits) and the mission decisions it passed to you, and nothing else: the phone check, report deliveries and plain missions stay in Telegram and the pane. Instructions with a retry (`/decide <id> retry -- <text>` in Telegram) are not taken from the bridge. After an answer, the question's message in Telegram loses its buttons and shows the outcome with "(Answered from the Yonder bridge.)", as after a tap. A reply that does not arrive within a minute is reported as possibly taken: check with `/autopilot <name>`. To receive new questions without asking, turn on notices (next item).
  - **Autopilot notices.** `/autopilot notify here` makes the thread receive Autopilot questions; `/autopilot notify` says where they go and `/autopilot notify off` stops them. The choice is kept in `notices.json` beside `sessions.json`. Every 15 seconds, and after each turn in that thread, the bridge reads the host's status (read-only, as `/autopilot` does) and posts each new decision of a running or paused Autopilot in the thread: what it asks, its options and what to type. A decision with one or two options also asks with the thread's approval buttons, between turns, which Yonder shows on the phone and pushes as "<thread> needs you". Dispatch only offers **Approve once** and **Reject**, so Approve once is the first option and Reject the second, and the question ends with that mapping (for a gate: Approve once is "Done, continue", Reject is "Skip it"). The chosen option takes the `/autopilot decide` path above. A decision with three options, such as a failed mission step (retry, skip, abort), is posted as text only, without a push: answer it with the `/autopilot decide` line it shows, from another thread while the buttons of another question wait, because Yonder holds replies to a thread that waits for an approval. One question asks with the buttons at a time; the next follows when it is answered. Telegram and the Autopilot pane keep asking exactly as before, and the first valid answer wins: an answer from the phone retires the Telegram buttons, and a question answered in Telegram or the pane (or by its wait running out) is withdrawn from the thread and marked "no longer waiting". A late tap on a withdrawn question changes nothing. Notices wait while a turn runs in that thread. The bridge runs only while a Yonder client keeps it open; to receive notices while no Yonder window or phone is attached, run `npm run install:local -- --notice-thread <hub thread id>` (the id from `yonder hub list`), which adds a `jarvis-notices` user service that follows the thread through the hub and restarts with it (`--notice-thread off` stops it). While a notice waits, the thread counts as busy, so `npm run install:local` does not restart the hub until it is answered.
  - **No live host.** When no host on this machine holds Telegram, or the one that does is an older build, `/autopilot` adds a snapshot of the Autopilots the hosts saved (VS Code's per-folder state in its global storage, the desktop app's `~/.config/Jarvis/state.json` and the executor's `~/.local/share/jarvis-executor/state.json`), read from disk without changing them. It is marked as not live: a saved "running" Autopilot may belong to a closed host, and its decisions are answered in the host that runs it.
  - **Where status and answers go.** The bridge asks the Jarvis host that holds the Telegram connection on this machine (desktop app, VS Code window or executor), because that host runs the Autopilots. It uses that host's existing local owner socket, authenticated by the private owner file in `~/.jarvis/connections/telegram`; no listener is added, and a request without that file's secret is denied. So the bridge must run on the same machine and as the same user as the host. The status is read live on each request; only Autopilots of the host that holds Telegram are shown (Autopilots defined in another VS Code window run only while that window holds Telegram).
  - **When it cannot answer.** With no host holding Telegram (none started, or the last one quit or crashed), it says no Autopilot is running here. A host from before these commands answers that it does not offer the status, or does not accept the answer; update and reload it. A newer or older status format is reported rather than misread.
- `/enhance on` and `/enhance off` control enhancement. The default enhancer is Claude; `--enhance-with same` uses the selected provider. Enhancement failures fall back to the original request. Antigravity does not provide tool-free enhancement; choose Claude or Codex as the enhancer, or turn enhancement off.
- Ask first, Auto and Plan are offered. Full access and persistent Always allow approvals are excluded. Provider support for Plan still applies.
- State and provider conversation IDs are stored in `~/.local/share/jarvis-acp/sessions.json`. Provider-native history supplies replay; this is separate from Jarvis desktop history.

Each thread owns its provider adapters, including threads sharing a folder. For independent ACP server processes, give each a separate `--data` directory; the state file does not coordinate concurrent writers. A single Yonder hub can host multiple threads in one bridge process. ACP v1 is negotiated; Yonder's v2 initialization also enables its state/title updates and reply IDs so hub listings and CLI turn completion work.

## Enable HTTPS for phone Dispatch

The installed Yonder version uses a separate native HTTPS listener for phone Dispatch. The editor's hub transport on port 7766 stays separate; changing its address to an HTTPS URL does not enable the phone page. HTTPS was activated on this laptop on 3 December 2026 using `~/.config/yonder/dispatch-tls` and the systemd drop-in `~/.config/systemd/user/yonder-hub.service.d/dispatch-https.conf`. The following steps document the setup and certificate renewal.

1. Open the Tailscale admin console's [DNS page](https://login.tailscale.com/admin/dns). MagicDNS is already enabled on this tailnet. Under **HTTPS Certificates**, choose **Enable HTTPS** and review the consent prompt. Issued certificate hostnames appear in the public Certificate Transparency ledger. See [Tailscale's HTTPS instructions](https://tailscale.com/docs/how-to/set-up-https-certificates).
2. On this laptop, create private Dispatch files and obtain a certificate for its full MagicDNS hostname. The account currently has no unprivileged Tailscale operator configured, so certificate issuance may need `sudo`:

```bash
umask 077
install -d -m 700 "$HOME/.config/yonder/dispatch-tls"
cd "$HOME/.config/yonder/dispatch-tls"
test -s pairing-code || openssl rand -hex 32 > pairing-code
sudo tailscale cert --cert-file "$PWD/cert.pem" --key-file "$PWD/key.pem" loq.tail39a90f.ts.net
sudo chown "$USER:$(id -gn)" cert.pem key.pem
chmod 600 cert.pem key.pem pairing-code
```

3. Run `systemctl --user edit yonder-hub` and add this override. It preserves the existing hub and Codex Dispatch settings while enabling the phone listener:

```ini
[Service]
ExecStart=
ExecStart=/usr/lib/yonder/libexec/yonder-editor hub serve --listen 100.83.195.54:7766 --local-name loq --dispatch-codex %h/.local/bin/codex --dispatch-web-listen 100.83.195.54:8443 --dispatch-web-origin https://loq.tail39a90f.ts.net:8443 --dispatch-web-directory %h/.config/yonder/dispatch-tls
```

4. Check `yonder hub --hub 100.83.195.54:7766 list`. Once no threads are running or waiting for input, apply the service change:

```bash
systemctl --user daemon-reload
systemctl --user restart yonder-hub
systemctl --user status yonder-hub --no-pager
```

5. Connect the phone to Tailscale and open **https://loq.tail39a90f.ts.net:8443/dispatch**. Pair with the contents of the local `pairing-code` file, then allow microphone access for **Talk to Dispatch**. This code is separate from the hub token. Tailnet policy must permit the phone to reach TCP 8443; changes to shared policy require the tailnet owner's agreement.

The listener binds to this laptop's Tailscale IP. Public internet sharing is a separate Tailscale Funnel feature and is unnecessary here. Certificates obtained with `tailscale cert` need renewal: rerun the certificate command before expiry, restore user ownership/private permissions, then restart the hub when idle. Keep the pairing code across renewals; replacing it revokes existing browser pairings.

Local activation checks passed: trusted TLS 1.3, page loading, rejection of unpaired access and incorrect codes/origins, successful pairing, and authenticated thread listing. The current certificate expires on **3 March 2027 at 19:34:48 UTC**; renew it before then. Phone-browser microphone/voice and phone-to-laptop connectivity still need acceptance on the actual phone. See the [activation record](../verification/yonder.md#https-activation).
