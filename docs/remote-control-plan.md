# Jarvis Remote: phone and messaging control plan

Status: Telegram text and voice input are implemented and user-confirmed after connection fixes. Voice replies are implemented; full playback/approval acceptance remains recorded below. Phase 4 adds approved repositories, phone agent/mode controls, persistent routines, login startup, and the speech/UI reliability fixes. Automated verification and remaining live checks are listed per item.
Scope: Telegram and routines run natively in both desktop and VS Code. Login startup remains desktop-only. A shared session connection action selects the existing chat and an authenticated local owner transfers the saved bot/pairing between idle hosts without competing pollers. WhatsApp and a Jarvis app remain future adapters. See [the connection walkthrough](using-vscode-and-telegram.md).
Current development: 0.10.0 adds Telegram-accessible code checkpoints and an optional self-hosted executor, shared browser/MCP controls and opt-in VS Code inline suggestions. See [the ordered implementation record](competitor-implementation-plan.md) and [executor setup](always-on-executor.md). Normal installed desktop/extension remain 0.9.6; this work does not reload active sessions or infer any phone acceptance.

Historical release check: 2026-11-18 (0.9.5 source/packages; normal installed desktop/extension remain 0.9.4). Earlier installation/source records below are historical. Current release verification is in the component audit.

Installation verification on 2026-11-16: upgraded the machine's `.deb` installation from 0.8.0 to 0.9.1, installed extension 0.9.0 and verified installed bundle hashes. Existing desktop data was backed up before importing the encrypted development-profile token and pairing. The installed desktop passed its isolated UI smoke test without `--no-sandbox`, then started on the Bespoke repository and recorded successful Telegram polling. Typecheck, build, 270 unit tests, browser/workspace UI checks and the native extension-host connection test passed; real local OGG/Opus transcription and voice encoding checks passed too. Native extension protocol tests use a fake Telegram adapter and paired fixture; phone playback and the remaining live acceptance items below are not inferred from those tests. Reload VS Code to activate the installed extension.

## Acceptance and Windows setup — 0.9.5, 2026-11-18

The four next-step recommendations are tracked in [the current verification record](component-audit-0.9.5.md): independent Telegram/voice/host regressions passed, CI definitions now include native Windows CLI/bootstrap/installed-app checks, the Windows setup offers optional provider/developer tools, and current release documentation is reconciled. Source has 317 passing unit tests plus PowerShell, browser, native Linux host and package verification. Normal installed apps remain 0.9.4; active work was not reloaded.

Physical paired-client acceptance and native Windows provider/hardware behavior are not inferred from fakes, local speech or cross-built packages. No authenticated Telegram client/phone was accessible. There is no configured remote or remote pipeline run; the authoritative destination URL is pending. Items 2.4/2.5 and all existing manual gates below remain unchanged. See [Windows setup](windows-setup.md) for selections, manual provider sign-in, retries and disposable-machine verification. The picomatch exception remains temporary and expires 2026-12-18.

## Audit hardening — 0.9.3, 2026-11-18

Codex control requests now have cancellation/deadlines, neural speech workers have readiness/render watchdogs and recover on retry, and damaged profile state is preserved before defaults are used. Shared views now surface chats waiting for an answer and keep keyboard-accessible code-copy controls outside horizontal scrolling. Client version metadata follows the package version.

Compatible dependency updates resolved the earlier Hono/Azure/minimatch findings. A fresh scan additionally found GHSA-fc5q-39xc-vjpf in packaging-only picomatch, with no patched release available. A hash-checked install-time mitigation rejects repeated extglobs; the time-limited audit policy keeps the raw findings visible and rejects other advisories. Runtime audit is clean. See [current component grades, evidence and limitations](component-audit-0.9.3.md) and [development/recovery instructions](development.md).

Local source history and GitHub/GitLab CI definitions are now present, including a native Windows packaging job. No remote or remote pipeline result is claimed. Phone acceptance items, including **2.4 and 2.5**, remain unchanged. [The feature catalog](jarvis-feature-ideas.md) contains proposals, not approved scope or shipped capabilities. The recommended next product bet is an explicit Away mode combining readiness checks, bounded repository missions and meaningful Telegram updates.

## Installed release and audit — 2026-11-17

Desktop and extension 0.9.2 are packaged and installed. Twenty installed payload files match source; installed native smoke tests, local voice decoding/encoding, typecheck/build and 289 unit tests passed. Existing VS Code windows/agent processes were not restarted. A history schema fix retains Telegram/voice provenance; the packaged extension README is now self-contained. See [the full component audit and grades](component-audit-2026-11-17.md) for evidence, dependency advisories and tracked follow-ups F2–F6. Phone acceptance remains open, including 2.4 and 2.5. Reload regular VS Code windows when idle to activate 0.9.2.

## Source verification — 2026-11-17

The five agreed tasks were implemented and reviewed in sequence: local-turn Telegram notifications, one-shot approval reminders, incoming photos/text files, formatted replies, and plan/guide reconciliation. Review added protections for stale approval acknowledgements after a folder change, delayed attachments after a chat switch, and cleanup of timers/approval tokens after completion.

Passed `npm run check` (typecheck, **288 unit tests**, extension/desktop build), the browser view and workspace suites in both hosts and dark/light themes, native VS Code UI/connection checks (including attachment routing and opt-in notifications), and the isolated desktop UI smoke test. Telegram protocol checks use fake adapters; no new real-phone acceptance was performed. Desktop smoke assertions passed; two screenshot captures were skipped because the window was not painting. Logs are `.tmp/remote-five-{check,browser,workspace,vscode,desktop}.log`.

This records the source build, not an upgrade of installed desktop/extension packages. Manual acceptance stays deferred; steps 26–29 cover the new features. Items 2.4 and 2.5 remain unchecked.

## Goal

Text Jarvis from the phone (Telegram first, WhatsApp later), send it a voice note, or call it, and have it read or listen to the request and do the work on the computer, with the same agents, approvals, queue and prompt enhancement as the desktop app.

The first step is a **proof of concept**: a Telegram bot that acts as a remote control for the desktop app that is already running. It is not a new product, a server, or a phone app. Everything after the POC is marked **Next level** and builds on the same bridge without a rewrite.

| Phase | Name                                                           | Level                                  |
| ----- | -------------------------------------------------------------- | -------------------------------------- |
| 0     | Background mode (tray, keep running, no sleep while busy)      | POC prerequisite                       |
| 1     | Telegram text remote control with approvals                    | **POC**                                |
| 2     | Voice notes in: transcribe, then act                           | Next level                             |
| 3     | Voice replies: walkie-talkie conversation                      | Next level                             |
| 4     | Hardening and comfort (folders, files, notifications, Windows) | Next level                             |
| 5     | WhatsApp adapter                                               | Next level, gated on a policy decision |
| 6     | Live calling                                                   | Next level, research spike first       |

## What exists today (verified in code)

Facts the design relies on. File references are to the current tree.

- **The engine is message-driven.** `ChatWorkspace` (`apps/vscode/src/workspace.ts`) owns up to 8 chat panes (`MAX_CHATS`). Input arrives through `receive(raw)` as `WorkspaceClientSchema` messages, for example `{type:'pane', id, message:{type:'send', text}}`. The pane validates `message` against `ClientMessageSchema` (`apps/vscode/src/protocol.ts`) and `JarvisPanel.handle` (`apps/vscode/src/panel.ts`) runs it. Output leaves through the constructor's `send` callback as `WorkspaceHostMessage`: `{type:'pane', id, message: HostMessage}`, where `HostMessage` includes the chat patches `state`, `entries`, `entry`, `append`, plus `toast` and `view`.
- **Transcript entries** (`Entry` in `apps/vscode/src/chat.ts`): `user`, `assistant`, `thinking`, `tool`, `ask` (`pending` / `answered` / `expired`), `notice` (`info` / `error`), `done` ("Done" or "Done in ..."), `divider`. Status text lives in `ChatState.status` ("On it…", "Working…", "Waiting for you", tool activity) and arrives in `state` patches.
- **Approvals** are `Ask` values (`apps/vscode/src/agents/types.ts`): `permission` (allow / always / deny), `plan` (approve or not), `questions` (options, multiSelect), `refine` (send refined / original / cancel). `Chat.ask` adds a pending `ask` entry and sets status "Waiting for you". `Chat.answer(id, answer)` resolves it **once**: a second answer for the same id is ignored. `Chat.stop()` and aborts mark pending asks `expired` and resolve them as declined.
- **Modes** (`Mode`): `ask`, `auto`, `full`, `plan`. `full` makes Claude's `canUseTool` return allow (`apps/vscode/src/agents/claude.ts`) and gives Codex `approvalPolicy: 'never'` with `danger-full-access` (`apps/vscode/src/agents/codex.ts`). `Chat.send` queues the request with the chat's **current** mode; there is no per-request mode. `Chat.setMode('full')` during a run auto-allows pending permission asks. `Chat.forceQueued` ("Send now") steers into the active run using the **active run's** mode.
- **Queue:** `Chat.send` holds at most 10 queued requests and throws `ActionFailure` beyond that; `JarvisPanel.run` turns such errors into a `toast`.
- **Output gating:** `ChatWorkspace` forwards pane output only after the webview sends `workspaceReady` (`workspace-view.ts`). Each `JarvisPanel.post` forwards only after its pane's view sent `ready`; before that it **drops** `view`, `entries`, `entry`, `append`, `state` and `level` messages and queues the rest. Every pane, hidden or not, gets an iframe and sends `ready` once the page loads.
- **Desktop lifecycle** (`apps/desktop/src/main.ts`): one window, one folder; `open(path)` disposes and recreates the workspace and is refused while busy or queued. `window-all-closed` quits the app. `app.requestSingleInstanceLock()` guarantees one running instance. Since Phase 0: a tray icon, closing to the tray with "Keep running when closed", and `main.ts` passes the `changed` callback (third `ChatWorkspace` constructor argument) to drive the sleep blocker and tray status.
- **Hiding the window** fires `onHidden` (`apps/desktop/src/platform.ts`, Electron `hide` event), which cancels voice capture and stops speech.
- **Secrets:** `DesktopSecrets` encrypts with Electron `safeStorage` and refuses to store a secret when no system keyring is available.
- **Desktop settings** are built from the VS Code extension's `contributes.configuration.properties` (`apps/desktop/src/settings.ts`), plus desktop-only settings declared there (since Phase 0: `runInBackground`).
- **Voice:** `Voice` (`apps/vscode/src/voice.ts`) is tied to the microphone lifecycle and posts `{type:'transcript', text, send}` to the view; the **view** then sends it. `LocalSpeech.transcribe(audio, language, signal)` (`apps/vscode/src/local-speech.ts`) takes raw audio bytes and decodes them in memory in a warm faster-whisper 1.2.1 + PyAV 17.1.0 worker; it handles one request at a time per instance, and every `JarvisPanel` creates its own instance.
- **Speech out:** `Speaker.renderAll(text, language)` (`apps/vscode/src/speaker.ts`) returns base64 WAV for up to 4000 characters; `spokenText` / `readAloudText` (`apps/vscode/src/speech-text.ts`) turn Markdown into speakable prose.
- **Tests:** `scripts/test.mjs` runs every `*.test.ts` under `apps/desktop/src` with `node:test`; `workspace.test.ts` already injects fake panels through the `createPanel` constructor argument.

## System design

### Components

```text
 Phone                        Desktop app (Electron main process)
 ─────                        ────────────────────────────────────────────────────────────────
 Telegram app  ─► Telegram ─► TelegramAdapter ─┐
 (later)          Bot API     (long polling,   │   RemoteBridge (channel-agnostic)
 WhatsApp app ─► Cloud API ─► WhatsAppAdapter ─┼─► auth + pairing, command parser,
                                               │   pane routing, ask mapping,
                                               │   reply rendering, rate limits,
                                               │   mode ceiling, RemoteSpeech (Phase 2+)
                                               │          │ remote API (new)       ▲ observe (new)
                                               │          ▼                        │
                                               │   ChatWorkspace ── JarvisPanel ── Chat ── Agents
                                               │          ▲                              (Claude, Codex, Gemini)
                                               │          │ existing message protocol
 Desktop window (webview) ─────────────────────┴──────────┘
 Tray (new): Open, Remote on/off, Quit
```

- **`ChannelAdapter`** (new interface, `apps/desktop/src/remote/types.ts`): only knows its platform. It turns platform updates into normalized inbound events and normalized outbound messages into platform calls. Telegram is the first adapter.
- **`RemoteBridge`** (new, `apps/desktop/src/remote/bridge.ts`): the single place for authorization, commands, routing, approval mapping, status throttling, reply chunking and the mode ceiling. It talks to `ChatWorkspace` through the new remote API and observer hook, never through the webview.
- **`TelegramAdapter`** (new, `apps/desktop/src/remote/telegram.ts`): Bot API over HTTPS with `fetch` long polling (`getUpdates`). No new npm dependency, no webhook, no listening port.
- **Tray and background controller** (new, in `apps/desktop/src/main.ts`, Phase 0).
- **`RemoteSpeech`** (Phase 2): one bridge-owned `LocalSpeech` instance with a serial queue, so voice notes never compete with a pane's microphone.

### Channel-agnostic contracts

These keep WhatsApp and calling from needing a rewrite.

```ts
// apps/desktop/src/remote/types.ts (sketch, not final code)
type Sender = {
  channel: "telegram" | "whatsapp";
  userId: string;
  chatId: string;
};
type Inbound =
  | { kind: "text"; from: Sender; text: string; messageId: string }
  | { kind: "command"; from: Sender; name: string; args: string }
  | { kind: "choice"; from: Sender; token: string } // button press
  | {
      kind: "voice";
      from: Sender;
      mimeType: string;
      seconds: number;
      audio(signal): Promise<Uint8Array>;
    } // Phase 2: fetched only after the sender and length checks
  | {
      kind: "ignored";
      from?: Sender;
      reason: "group" | "forward" | "edited" | "unsupported";
    };
type Outbound =
  | { kind: "text"; text: string }
  | { kind: "status"; key: string; text: string } // created once, then edited
  | {
      kind: "ask";
      key: string;
      text: string;
      choices: { label: string; token: string }[];
    }
  | { kind: "resolve"; key: string; text: string } // edit an ask: answered or expired
  | { kind: "file"; name: string; bytes: Uint8Array; caption?: string }
  | { kind: "voice"; audio: Uint8Array; mimeType: string }; // Phase 3
interface ChannelAdapter {
  readonly capabilities: {
    buttons: boolean;
    edits: boolean;
    maxText: number;
    voiceIn: boolean;
    voiceOut: boolean;
    files: boolean;
  };
  start(
    onInbound: (event: Inbound) => void,
    signal: AbortSignal,
  ): Promise<void>;
  send(to: Sender, message: Outbound): Promise<void>;
}
```

The bridge degrades by capability: without `buttons`, asks become numbered replies ("reply 1 to allow, 2 to deny"); without `edits`, status updates are sent as fewer new messages.

### Flow: a text request from the phone

1. The phone sends "run the tests and fix what fails" to the bot.
2. `TelegramAdapter` receives it from `getUpdates` and emits `{kind:'text', from, text}`. It stores the update offset so a restart never replays old messages.
3. `RemoteBridge` checks the sender against the paired identity (see Security). Anyone else is ignored without a reply.
4. The bridge resolves the target pane (see Pane mapping) and calls the new remote API: `workspace.remote.send(paneId, text, { via: 'telegram', modeCeiling })`.
5. That reaches the same `JarvisPanel` and `Chat.send` path as a typed message, except that `Chat.send` clamps the queued request's mode to the ceiling and marks the `user` entry `via: 'telegram'`. The desktop transcript shows the request with a "from Telegram" badge.
6. `Chat` publishes patches. The new observer hook delivers them to the bridge for every pane, whether or not the webview is loaded.
7. The bridge follows the remote turn:
   - `state` patches update one status message, edited at most every 3 seconds ("Working: Run npm test…").
   - Pending `ask` entries become approval messages with buttons (next section).
   - `notice` entries and pane `toast`s that belong to the turn (for example "The queue is full") are forwarded as short texts.
   - On the `done` entry, the bridge sends the assistant text of that turn (the `assistant` entries after the remote `user` entry) and edits the status message to "Done in ...".
8. Long answers: up to 3 messages of about 3500 characters each, otherwise a short summary line plus `answer.md` as a document. The original POC sent plain text. Phase 4.8 now formats agent answers using escaped Telegram HTML with balanced splitting; status and approval commands remain literal.

### Flow: approvals from the phone

| `Ask` kind                                                   | Phone message                       | Buttons                                                                                              | Answer sent to `Chat.answer`                                                 |
| ------------------------------------------------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `permission`                                                 | Title and detail ("Run: npm test")  | Allow, Deny                                                                                          | `{kind:'permission', decision:'allow' or 'deny'}`. **No "Always" remotely.** |
| `plan`                                                       | Plan text (chunked or as `plan.md`) | Approve, Keep planning                                                                               | `{kind:'plan', approve}`                                                     |
| `questions`                                                  | One message per question            | One button per option; for multiSelect, toggle buttons plus Done; "Other" by replying to the message | `{kind:'questions', answers}` once all are answered                          |
| `refine` (only when the pane's enhancement mode is `review`) | Original and enhanced text          | Send enhanced, Send original, Cancel                                                                 | `{kind:'refine', send}`                                                      |

- **Button tokens:** Telegram callback data is limited to 64 bytes, so buttons carry a short random token. The bridge maps it in memory to `(paneId, askId, answer)`. Tokens die when the ask resolves or the app restarts; a stale press gets "This request is no longer waiting."
- **Answered elsewhere:** if the ask is answered on the desktop, or expires, the observer sees the replaced `ask` entry. The bridge then edits the phone message to "Answered on desktop: Allow" or "Expired" and removes the buttons. Double answers are already harmless because `Chat.answer` resolves once.
- **No remote timeout in the POC.** Asks wait like they do on the desktop; `/stop` expires them.

### Pane mapping and sessions

- **POC:** phone messages go to one **remote chat** pane. On the first remote message the bridge creates a pane titled "Phone" without activating it on the desktop (new hook), and remembers its id in desktop state. `/chats` lists the open panes with numbers, title, and busy or waiting status. `/use <n>` retargets the remote chat. `/new` starts a new conversation in the remote chat (the existing `newConversation` message). If the pane limit of 8 is reached, the bridge says so instead of closing anything.
- **Conversation continuity** comes from the pane itself: the agent session, history and queue are the existing `Chat` ones, so the same conversation is visible and continuable on both sides.
- **Folder:** the POC works only in the folder open in the desktop window. With no folder open, the bridge replies "No project folder is open on the desktop." Switching folders from the phone is Phase 4 and limited to an allowlist.

### Commands (POC)

| Command              | Effect                                                                    |
| -------------------- | ------------------------------------------------------------------------- |
| `/start <code>`      | Pairing (only accepted while a code is shown on the desktop)              |
| `/help`              | Commands and the current folder                                           |
| `/status`            | Folder, remote chat, agent, busy or waiting, queue length, usage if known |
| `/chats`, `/use <n>` | List panes, retarget the remote chat                                      |
| `/new`               | New conversation in the remote chat                                       |
| `/stop`              | `stop` in the remote chat: aborts the run, pauses the queue, expires asks |
| any other text       | A request to the remote chat                                              |

Changing the agent or mode from the phone is not in the POC (Phase 4).

### Notifications for desktop-started work

Off by default in the POC. Phase 4 adds "Ping me on Telegram when a desktop chat finishes or is waiting for me", sending only a one-line ping with buttons for asks, not the full reply.

## Hooks

### Existing integration points (verified)

| Where                                                                                                   | Hook                        | Used for                                                                                  |
| ------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------- |
| `workspace.ts` `ChatWorkspace` constructor `send`                                                       | Output of all panes         | Today only the window. Not used by the bridge because of the ready gating described above |
| `workspace.ts` constructor `changed(busy, recording)`                                                   | Busy signal                 | Phase 0: power-save blocker and tray state (unused by `main.ts` today)                    |
| `workspace.ts` `receive(raw)` / `handle(message)`                                                       | Input                       | The remote API reuses the same pane paths                                                 |
| `workspace.ts` `openChats`, `busy`, `queued`, `ChatPane` type, `createPanel` injection                  | Pane summary, test seam     | `/chats`, `/status`, bridge unit tests                                                    |
| `chat.ts` `Chat.ask`, `Chat.answer`, `Chat.stop`, `done` / `notice` / `ask` entries, `ChatState.status` | Approval and turn lifecycle | Phone approvals, status, completion                                                       |
| `local-speech.ts` `LocalSpeech.transcribe`                                                              | Audio to text               | Phase 2 voice notes                                                                       |
| `speaker.ts` `Speaker.renderAll`, `speech-text.ts` `spokenText`                                         | Text to WAV                 | Phase 3 voice replies                                                                     |
| `desktop/src/platform.ts` `DesktopSecrets`                                                              | Encrypted secret storage    | Bot token                                                                                 |
| `main.ts` `requestSingleInstanceLock`                                                                   | One instance                | Guarantees a single `getUpdates` consumer (Telegram returns 409 Conflict otherwise)       |

### New hooks this design needs

Each is small and is its own backlog item.

| Id  | Where                     | Hook                                                                                                                                                                         | Why                                                                                  |
| --- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| H1  | `panel.ts` + `ChatPane`   | `observe(listener)`: every chat patch and pane toast, regardless of view readiness                                                                                           | The bridge must not depend on the webview being loaded or a pane being mounted       |
| H2  | `workspace.ts`            | `observe((paneId, message) => …)` aggregating H1 over all panes                                                                                                              | One subscription point for the bridge                                                |
| H3  | `workspace.ts`            | `remote` API: `send(paneId, text, request)`, `answer(paneId, askId, answer)`, `stop(paneId)`, `newConversation(paneId)`, `createChat({ activate: false, title })`, `chats()` | Typed entry point that reuses the pane paths without going through the view's schema |
| H4  | `chat.ts`                 | `send(text, voice, options, request?: { via?: string; modeCeiling?: Mode })`: clamps the queued `mode`, stores `via` on the `user` entry                                     | Remote turns can never run in `full`, and the origin is visible                      |
| H5  | `webview.ts`              | Small "from Telegram" badge on `user` entries with `via`                                                                                                                     | Visibility of remote actions on the desktop                                          |
| H6  | `desktop/src/settings.ts` | Desktop-only settings (not in the extension's `package.json`)                                                                                                                | Remote on/off and ceiling without showing them in VS Code                            |
| H7  | `desktop/src/main.ts`     | Tray, close-to-tray, power-save blocker driven by `changed`                                                                                                                  | The app must stay reachable                                                          |
| H8  | `remote/speech.ts`        | Bridge-owned `LocalSpeech` with a serial queue                                                                                                                               | Phase 2, no clash with pane microphones                                              |

**Mode clamp rule (H4):** order by permissiveness `plan < ask < auto < full`. A remote request runs in the chat's mode if that is at or below the ceiling, otherwise in the ceiling. A chat in `plan` stays in `plan`. The bridge never calls `forceQueued` (Send now) for remote requests, because steering uses the active run's mode, which may be `full`.

## Security and safety

Threat: anyone who can make the bot accept a message gets an agent with file and shell access on this computer.

**Who may command Jarvis**

- Exactly one paired identity: the Telegram user id plus a private chat id. Pairing works like this: the desktop shows a 6-digit one-time code valid for 10 minutes; the user sends `/start <code>`; the code is compared in constant time and is single-use. Unpairing is available from the desktop settings and the tray.
- Ignored without a reply: unknown senders, group and channel messages, forwarded messages, edited messages, inline or via-bot messages. Ignoring silently avoids confirming that the bot is live.
- Bot settings (done by the user in BotFather): disable joining groups. Telegram two-step verification on the user's account is strongly recommended, because a stolen Telegram session can command Jarvis.

**Authentication and secrets**

- The bot token is stored with `DesktopSecrets` (`safeStorage`). Without a system keyring, Remote cannot be turned on, which is consistent with the existing voice-key behavior. The token is never logged or shown again after saving.
- Outbound HTTPS to `api.telegram.org` only. No webhook, no open port, no tunnel. On start, the adapter calls `deleteWebhook` so long polling works.

**Permissions and approvals remotely**

- **Mode ceiling** (H4), default `ask`. `full` is never reachable from the phone, whatever the chat's mode. No "Always allow" button remotely, so the phone cannot persist allow rules in the CLI.
- The desktop user keeps full control: local answers, Stop, and mode changes still work. `Chat.setMode('full')` on the desktop during a remote run still auto-allows, as it does today; that is a local action.
- Kill switches: `/stop` from the phone, "Remote: off" in the tray, Remote off in settings. Remote is **off by default**.
- Inbound rate limit (for example 20 messages per minute) on top of the existing 10-request queue limit.

**Content and privacy**

- Telegram bot chats are **not end-to-end encrypted**. Requests, replies, plans and code snippets pass through Telegram's servers. State this in the settings description.
- Prompt injection: only the paired user's own text is accepted; forwards are ignored. Files and images from the phone are Phase 4 and will be labeled as untrusted content.
- Audit: the `via` badge in the transcript, plus a metadata-only log (time, command or request length, approvals) in the app's user data folder. Message content is not logged.

**Platform policies and limits**

- Telegram Bot API: free and official. A bot cannot message a user who has not started it. Message text is limited to 4096 characters and button callback data to 64 bytes. Bots can download files up to 20 MB and upload up to 50 MB. Flood limits return HTTP 429 with `retry_after`, which the adapter must honor. **Bots cannot make or receive voice calls.**
- WhatsApp: since 2026-01-15 the WhatsApp Business API terms bar "AI providers" whose main offering is a general-purpose assistant. Whether a personal bridge to your own coding agent counts is not defined, and Meta keeps discretion. The Cloud API needs a Meta business setup, a dedicated phone number, a public HTTPS webhook, and template messages outside the 24-hour customer-service window. Unofficial WhatsApp Web libraries (Baileys, whatsapp-web.js) break the terms and risk a ban on the number. **This plan never uses unofficial WhatsApp libraries.**
- WhatsApp Cloud API calling: user-initiated calls are available wherever the Cloud API is (WebRTC with Opus, or SIP) and are free to the business. Business-initiated calls are restricted in some countries (Meta lists the US and Canada; a third-party guide adds Egypt). Verify before Phase 6.

## Backlog

Order is by dependency within each phase. A checked item has met its stated verification; unchecked items may already be implemented and still await live acceptance. Manual checks are deferred to the user’s next test session; do not infer acceptance from automated results.

### Phase 0: Background mode (POC prerequisite)

Done on 2026-11-15. Code: `apps/desktop/src/background.ts` (decisions, unit-tested in `background.test.ts`), `apps/desktop/src/main.ts` (wiring), `apps/desktop/src/settings.ts` (desktop-only `runInBackground`), `apps/vscode/src/workspace.ts` (`openChats` now reports `waiting`).

- [x] **0.1 Tray icon.** Electron `Tray` with a status line, Open Jarvis, Keep running when closed, Phone remote (disabled until Phase 1), Quit Jarvis. Verified: the desktop smoke test reads the tray menu; on Ubuntu GNOME the icon registers as a StatusNotifierItem (shown by the AppIndicator extension).
- [x] **0.2 Close to tray.** Per D2, closing hides the window when "Keep running when closed" is on and a tray exists; otherwise closing quits as before. Quit from the tray, File > Quit, Ctrl+Q and SIGTERM (logout) really quit. A one-time notification explains it the first time. Verified: smoke test (closing hides; window and chats survive; showing works); SIGTERM with the setting on exits cleanly.
- [x] **0.3 Keep the process alive while hidden.** The window is hidden, not closed, so `window-all-closed` does not fire and the workspace is not disposed. Verified: the full desktop smoke test hides the window during a real Claude turn; the turn finishes hidden and the reply renders when the window returns.
- [x] **0.4 Power-save blocker.** `main.ts` passes an activity callback to `ChatWorkspace`; `Background` holds one `prevent-app-suspension` blocker while any pane is busy, including while it waits for an approval. Verified: unit tests; the smoke test asserts the blocker during the hidden turn and its release after; on this machine the blocker appears as an "Electron (suspend)" GNOME inhibitor and disappears on release. Waiting through a real idle-suspend timeout is left to the manual check.
- [x] **0.5 Tray status.** Tooltip and the first menu line show Idle, Working on N chats, or Waiting for you (waiting first). Verified: unit tests for the status text and for updating the tray only when it changes.
- [x] **0.6 Docs.** `apps/desktop/README.md` section "Keep working in the background" (usage and limits), root `README.md`. Manual test guide: [testing-background-mode.md](testing-background-mode.md). It runs a separate development instance next to existing ones and covers the sandbox workaround for `npm run desktop` on Ubuntu.

### Phase 1: Telegram POC (text remote control)

Implemented on 2026-11-15. Code: `apps/desktop/src/remote/` (bridge, controller, Telegram adapter, contracts), `apps/desktop/src/turns.ts` (turn watcher and desktop notifications), `apps/desktop/src/main.ts` (wiring), and the hooks in `apps/vscode/src/chat.ts`, `panel.ts` and `workspace.ts`. `npm run check`, `npm run test:ui` and the desktop UI smoke test pass. The basic live run in 1.20 is recorded as complete; the additional acceptance scenarios remain tracked separately below.

Core hooks in the shared code:

- [x] **1.1 H4 mode ceiling and `via`.** `Chat.send` accepts `{ via, modeCeiling }`; queued mode is clamped; the `user` entry carries `via`; remote requests skip a `review` enhancement step and enhance as in `auto` (D4). Verify: unit tests in `chat.test.ts` (a chat in `full` with ceiling `ask` runs in `ask`; `plan` stays `plan`; no ceiling keeps today's behavior; a remote request in a `review` pane produces no `refine` ask). Verified: `chat.test.ts` (ceiling clamping, `plan` stays `plan`, no ceiling unchanged, no `refine` ask for a phone request in a `review` pane).
- [x] **1.2 H1 panel observer.** `JarvisPanel.observe(listener)` emits chat patches and toasts regardless of `ready`. Verify: unit test where the pane never sent `ready` but the observer still sees `entry`, `state` and `done`. Verified: `panel.test.ts` (observers see patches and toasts before the view is ready).
- [x] **1.3 H2 and H3 workspace remote API and observer.** `remote.send/answer/stop/newConversation/createChat({activate:false})/chats` and `observe`. Verify: `workspace.test.ts` with fake panels (`createChat` does not change `active`; unknown pane ids are rejected). Verified: `workspace.test.ts` (opens a chat without switching to it, reports patches with no view, refuses closed chats).
- [x] **1.4 H5 badge.** "from Telegram" on `user` entries with `via`. Verify: `npm run test:ui` screenshot. Verified: `npm run test:ui` asserts "You · from Telegram" and saves `.tmp/ui/desktop-<theme>-telegram-badge.png`.

Bridge core (channel-agnostic):

- [x] **1.5 Contracts.** `remote/types.ts` with `Sender`, `Inbound`, `Outbound`, `ChannelAdapter`, capabilities. Verify: typecheck. Verified: typecheck; code in `apps/desktop/src/remote/types.ts`.
- [x] **1.6 Pairing and authorization.** One-time 6-digit code (10 minutes, single use, constant-time compare); paired identity stored in desktop state; all other senders and kinds ignored. Verify: unit tests for wrong code, expired code, reuse, a group chat, a forward, and a second user. Verified: `bridge.test.ts` (wrong code, expiry after 10 minutes, reuse, group chat, forward, stranger).
- [x] **1.7 Command parser and routing.** `/help`, `/status`, `/chats`, `/use`, `/new`, `/stop`, plain text to the remote chat; lazy creation of the "Phone" pane; the pane-limit message. Verify: unit tests with a fake workspace. Verified: `bridge.test.ts` (commands, lazy Phone pane, reuse, pane limit).
- [x] **1.8 Turn tracker.** Follow a remote turn from its `user` entry through `state`, `ask`, `notice`, `toast` and `done`; collect the turn's assistant text. Verify: unit tests replaying recorded patch sequences (simple answer, tool use, usage-limit notice, stopped turn). Verified: `bridge.test.ts` (status, answer, stopped turn) and `turns.test.ts` (usage-limit notice ends as failed).
- [x] **1.9 Status throttling.** One status message per turn, edited at most every 3 seconds, final "Done in ...". Verify: unit test with fake timers. Verified: `bridge.test.ts` with a fake clock.
- [x] **1.10 Ask mapping.** `permission`, `plan`, `questions` (including multiSelect and "Other"), `refine` to buttons; tokens map to `Chat.answer`; answered-elsewhere and expired edits; stale tokens. Verify: unit tests for each kind and for answering on both sides. Verified: `bridge.test.ts` (permission, plan, single and multiple choice, Other, refine, desktop answer, stale buttons, folder change).
- [x] **1.11 Reply rendering.** Plain text, chunking up to 3 messages of about 3500 characters, otherwise a summary plus `answer.md`. Verify: unit tests at the boundaries. Verified: `bridge.test.ts` (split at line breaks, `answer.md` beyond three messages).
- [x] **1.12 Inbound rate limit.** Verify: unit test. Verified: `bridge.test.ts` (more than 20 messages a minute, one warning).

Telegram adapter:

- [x] **1.13 Long polling.** `getUpdates` with timeout, a persisted offset, `deleteWebhook` on start, backoff on network errors, abort on Remote off. `fetch` is injected for tests. Verify: unit tests with a fake Bot API (offset persistence, 409 handling, 429 `retry_after`). Verified: `telegram.test.ts` (webhook removal, offset, 409, 429, offline start, abort on Remote off) and `controller.test.ts` (offset per bot).
- [x] **1.14 Normalization.** Telegram update to `Inbound` (private text, commands, `callback_query`, ignored kinds). Verify: unit tests with fixture updates. Verified: `telegram.test.ts` with fixture updates.
- [x] **1.15 Sending.** `sendMessage`, `editMessageText`, inline keyboards, `answerCallbackQuery`, `sendDocument`, honoring 429. Verify: unit tests against the fake API. Verified: `telegram.test.ts` against the fake Bot API.

Desktop wiring and settings:

- [x] **1.16 H6 desktop-only settings.** Remote on/off and mode ceiling (`ask` / `auto`). The mechanism exists since Phase 0 (`desktopOnly` in `apps/desktop/src/settings.ts`); this item adds the two settings and makes closing hide to the tray while Remote is on (D2). Verify: `apps/desktop/src/settings.test.ts`. Verified: `settings.test.ts` (phone mode never `full`) and the desktop smoke test (Remote on keeps the window in the tray).
- [x] **1.17 Token and pairing UI.** Settings sheet: save or remove the bot token (encrypted), "Pair phone" shows the code, "Unpair". Verify: `npm run test:desktop` screenshots. Verified: desktop smoke test (masked token field) and `npm run test:ui` (`.tmp/ui/desktop-<theme>-telegram-pairing.png`). An empty token removes the saved one.
- [x] **1.18 Bridge lifecycle in `main.ts`.** Start the bridge when Remote is on and a token exists; stop it on off, unpair, quit, or folder change; re-attach to the new workspace after `open(path)`. Verify: unit test of the lifecycle plus a desktop smoke run with Remote off (no network calls). Verified: `controller.test.ts` (starts only when on with a token, restarts on token change, stops on off and unpair) and the desktop smoke test with no token.
- [x] **1.19 Metadata audit log.** Verify: unit test that no message content is written. Verified: `controller.test.ts` sends a request through the real log file and checks that only its length, never its text or the pairing code, is written.

POC verification and docs:

- [x] **1.20 Live end-to-end with a real bot.** Pair; send a request; approve a command from the phone; answer the same ask on the desktop to see the phone message update; `/stop` mid-run; close the window and keep working from the phone. Record the results in the desktop README's verification notes.
- [x] **1.21 Docs.** `apps/desktop/README.md`: setup (BotFather, disable groups, two-step verification), commands, security model, limits. Root `README.md`: one paragraph. Done: `apps/desktop/README.md` section "Phone remote with Telegram", root `README.md`, and the live test guide [testing-telegram-remote.md](testing-telegram-remote.md).

**POC definition of done:** 1.1 to 1.21 are checked, `npm run check`, `npm run test:ui` and `npm run test:desktop` pass, and the live run in 1.20 succeeds from a phone on mobile data while the desktop window is closed to the tray.

### Phase 2: Voice notes in (Next level)

Implemented on 2026-11-15. Code: `apps/desktop/src/remote/speech.ts` (`RemoteSpeech`), voice handling in `remote/bridge.ts` and `remote/telegram.ts`, the desktop-only setting `remoteVoiceConfirm` in `settings.ts`, wiring in `main.ts`, and two small shared hooks: `LocalSpeech.installed()` and `RemoteRequest.voice` (passed to `Chat.send` by `JarvisPanel.sendRemote`). Open: the live checks of 2.4 and 2.5 (steps 11 to 13 of [testing-telegram-remote.md](testing-telegram-remote.md)).

- [x] **2.1 Decode check.** Confirm the speech worker transcribes a real Telegram voice note (OGG container, Opus audio) through PyAV. If not, convert in the worker. Verify: a recorded fixture through `LocalSpeech.transcribe`. Verified: `npm run test:voice-note` runs the real worker (faster-whisper 1.2.1, PyAV 17.1.0, model `small`) on `apps/desktop/src/remote/fixtures/voice-note-en.ogg` (OGG/Opus, 48 kHz mono, 32 kbps, as Telegram records; synthesized with Piper and encoded with libopus) and heard "Run the tests and fix what fails." in about 4 s including model load. No conversion is needed. The same script takes a real voice note: `npm run test:voice-note -- note.ogg "expected words"`.
- [x] **2.2 H8 `RemoteSpeech`.** One bridge-owned `LocalSpeech` with a serial queue, prepared on demand; uses the existing `speechLanguage` and `localSpeechModel` settings. Verify: unit test of serialization with a fake worker. Verified: `remote/speech.test.ts` (one note at a time in order, the language read per note, a cancelled or failed note does not block the next).
- [x] **2.3 Adapter voice in.** `getFile` plus download (20 MB limit), `Inbound` `voice` with duration; reject over a set duration (for example 2 minutes). Verify: unit tests with the fake API. Verified: `telegram.test.ts` (voice notes normalized, nothing fetched until asked, `getFile` then the file URL, the 20 MB limit before and after downloading, no token in errors) and `bridge.test.ts` (notes over 2 minutes are refused before downloading; notes from anyone but the paired phone are never fetched).
- [ ] **2.4 Transcribe, then act.** Reply "Heard: ..." with the transcript, then send it as a request with `voice: true`. Prompt enhancement already treats voice input specially. Add an option to confirm before sending (buttons Send / Cancel). Verify: unit test plus a live voice note in English and in mixed Arabic and English. Implemented and unit-tested: `bridge.test.ts` (Heard, then a voice request in arrival order while text keeps working; Send / Cancel with "Confirm phone voice notes" on; stale buttons; silence and failures explained) and `panel.test.ts` (the voice flag reaches the agent). Live English input and basic remote execution were confirmed by the user; Tiny misidentified one Arabic note. Small was restored after the incomplete Medium download was diagnosed. The full mixed-language and Send/Cancel acceptance checklist still needs explicit results.
- [ ] **2.5 First-use download.** If the speech model is not downloaded, reply that voice is being prepared, without blocking text use (slow network). Verify: manual check on a fresh profile. Implemented and unit-tested: `bridge.test.ts` (the first note says voice is getting ready, text requests go through meanwhile, the note is transcribed once ready). The user confirmed the first-use path and supplied its preparation/transcription screenshot. Readiness now verifies the selected snapshot's nonempty model.bin, config.json and tokenizer.json, rather than the cache folder alone. Explicit confirmation of text responsiveness during download remains open.

### Phase 3: Voice replies, walkie-talkie conversation (Next level)

Implemented on 2026-11-15. `remote/replies.ts` reuses the existing `spokenPart`/`spokenText` cleanup and local `Speaker.renderAll`; `resources/encode-voice.py` uses the speech environment's PyAV 17.1.0 to encode WAV as OGG/Opus in memory. The bridge sends written replies and approval buttons before rendering audio, discards stale approval prompts and cancelled audio, and never plays phone audio on the host. `Entry.voice` and `Turn.voice` retain each queued request's input kind. Live playback and approval checks remain in steps 14 to 17 of [testing-telegram-remote.md](testing-telegram-remote.md).

- [x] **3.1 Spoken summary.** Turn the turn's reply into speakable text with `spokenText`, kept short (a summary, not the code). Verify: unit tests. Verified: `replies.test.ts` covers opening prose, Arabic and English, fenced and indented code, tables and a strict 600-character budget.
- [ ] **3.2 Encode for Telegram.** `Speaker.renderAll` gives WAV. Telegram voice bubbles need OGG/Opus, so find an encoder (PyAV in the speech environment, or the `audio` fallback via `sendAudio`). Verify: a voice reply plays as a bubble on Android and iOS. Implemented: `sendVoice` uploads OGG/Opus; fake API tests verify upload bytes, MIME type and retries. `npm run test:voice-reply` rendered and encoded a real local voice sample, independently inspected as Opus, 48 kHz mono. Android and iOS playback pending.
- [x] **3.3 Reply policy.** Voice note in gives a voice note plus text out; text in gives text out. Setting to override. Verify: unit tests. Verified: `bridge.test.ts` covers the default, Always and Off policies, slow or failed rendering, stopped work, changed folders, unpairing and stale approvals. `turns.test.ts` verifies queued voice and typed requests through a real chat. The desktop-only setting is **Phone voice replies** (`remoteVoiceReplies`).
- [ ] **3.4 Spoken approvals.** Approval asks still use buttons; the voice reply says what is waiting. Optionally, a voice "yes" or "no" answers a pending permission ask after transcription, reusing the voice-approval idea from the desktop. Verify: live test. Implemented and unit-tested: permission, plan, question and enhancement prompts; buttons remain the only phone approval mechanism. Live check pending. Voice approval recognition is not enabled.

### Phase 4: Hardening and comfort (Next level)

- [x] **4.1 Folder allowlist.** Implemented: Settings has Allow current folder and Revoke controls; `/folders` lists names and `/open <name>` opens only an approved canonical path while visible chats are idle with no queued work. Repository tests cover duplicate names, revocation and symlink replacement. No path supplied in a phone message is opened. Live multi-project exercise remains in the test guide.
- [x] **4.2 Agent and mode from the phone.** Implemented: `/agent [claude|codex|gemini]` and `/mode [ask|auto|plan]`; no argument reports the selection. Busy or queued chats reject changes. Auto requires the desktop ceiling; Full is refused. Bridge tests cover creation, selection, authorization and ceilings. Routines capture their own choices and reapply the current ceiling for every execution.
- [ ] **4.3 Local-turn Telegram notifications.** Implemented in the shared bridge for desktop and VS Code. `remoteNotifyLocal` is off by default. New local turns produce one completion/failure ping, without forwarding full answers or error bodies; intentional stops are silent. Approval messages name the chat and folder; buttons are offered only within the phone ceiling, rechecked when answered. Full/unknown access requires a local answer. Unit tests cover opt-in, duplicates, routing, ceiling changes and stale events. Live delivery remains pending (step 26).
- [x] **4.4 Photos and files in.** Implemented: photos and image documents (PNG/JPEG/WebP/GIF, at most 5 MB), UTF-8 text documents (at most 32,000 bytes), and captions. Downloads start only after pairing/authorization and enforce limits on metadata and streamed bytes. File names and actual image/text data are validated. Each message submits one independent request with an untrusted-data label, preserving local drafts. Unit tests cover normalization, authorization, oversized/invalid files, cancellation, responsiveness, and delivery through a real panel/chat to agent inputs. Phone presentation remains a separate live check (step 28).
- [x] **4.5 Ask reminders.** Implemented: `remoteAskReminderMinutes` (0/off by default; maximum 1440) schedules one reminder per new unanswered approval, including routine approvals. Fake-clock tests verify delay, one-shot delivery, retained buttons and cancellation on answer, completion, detach, unpair or setting disable. Local reminders also respect notification opt-in and the access ceiling. Phone acceptance is step 27.
- [ ] **4.6 Start at login.** Implemented: off-by-default Start Jarvis at login setting, Linux autostart entry and Windows login item, profile-preserving arguments and hidden-to-tray startup (visible fallback when no tray exists). Unit coverage verifies path quoting and removal. A real Linux/Windows login cycle remains a manual acceptance check.
- [ ] **4.7 Windows run.** Tray, close-to-tray and Telegram on real Windows. Verify: manual record.
- [x] **4.8 Richer formatting.** Implemented for agent answers and routine reports: supported Markdown becomes escaped Telegram HTML (emphasis, headings, HTTP(S) links, quotes and code). Raw HTML stays literal. Visible-length splitting reopens formatting per message without cutting entities or emoji; very long answers still attach as Markdown files. Parse rejection falls back to plain text. Unit tests cover hostile/malformed Markdown, unsafe links, chunk boundaries, code preservation and fake API behavior. Status/approval text remains literal to preserve exact commands. Live presentation is step 29.

### Phase 4 additions: routines and reliability

- [ ] **4.9 Persistent routines.** Implemented in `remote/routines.ts`, `remote/routine-session.ts` and the controller. `/routine create <name> <interval> <approved-repository> -- <task>` accepts 1m to 30d. List/show, pause/resume, run once, stop/remove, agent/mode, every and task-edit commands are available. Each routine is pinned to its creating account and canonical approved repository; it uses a separate chat without changing the visible project. Saved prompts are sent as written, without repeated enhancement. Current remote ceilings and Telegram approval buttons apply on every run. Schedules and undelivered completion reports persist; execution is serial, missed intervals are coalesced, and interrupted runs are not immediately replayed after restart. Unpairing pauses schedules; repository revocation cancels associated work. Unit/integration coverage exercises scheduling, restart, outbox, cancellation, ownership and routed approvals. Live timed Telegram acceptance remains pending.
- [x] **4.10 Speech lifecycle fixes.** Selected-model changes replace warm workers without restarting Jarvis; in-flight setup is cancelled and late events from old workers are ignored. Cancelling a non-returning voice renderer releases its queue and replaces the phone-owned synthesizer without stopping desktop speech. Regression tests cover both preceding review findings.
- [x] **4.11 Usage and settings layout.** The shared interface separates quota and context/token details, with a green Cache % reused meter, a valid zero-percent bar, responsive grouping and settings scroll containment. Cache is token reuse, not subscription quota saved. Browser checks cover dark/light themes and sidebar/wide layouts; repository approval/revocation controls live in desktop Settings.
- [x] **4.12 Connection resilience.** Desktop Telegram uses Electron native networking, bounded transport/body/server retries, immediate catch-up polling after failures and an outage indicator that tolerates one isolated dropped poll. Conflicts and persistent failures remain visible; delayed getMe results cannot overwrite offline polling health. Token-safe diagnostics record connection codes and timestamps. The user confirmed the connection/voice repair. Tests cover recovery, cancellation, voice downloads and status races.
- [x] **4.12a VS Code usability follow-up.** Extension 0.8.1 packages the existing clickable local file references and queue editor, which were absent from the installed 0.8.0 build. Queued requests now expose an Edit label and clickable text. Replies grow with the panel by default, with a saved optional reading-width limit. Unit and browser regressions cover named README links with line numbers, queue editing and resize/persistence behavior. Reload the VS Code window after installing the update. The real-project and away-from-home walkthrough remains in `using-vscode-and-telegram.md`.
- [x] **4.12b Session connections in both hosts.** Connect Telegram targets the selected existing chat. Native extension-host text, voice, approvals, approved repositories and routines reuse the desktop-tested bridge. A private authenticated OS socket transfers credentials directly to the receiving secret store; shared metadata contains pairing/offset only. Ownership prevents duplicate pollers, refuses handoff during active/queued work or pending voice/approvals, and recovers stale process locks. Disconnect preserves pairing; Unpair revokes it. Shared session/channel contracts leave room for later providers, without presenting WhatsApp or a Jarvis app as available. Unit, browser and native-host checks cover connection actions, selected-chat delivery, authorization, handoff and persistence.
- [x] **4.12c Compact VS Code view and Connections.** Extension 0.9.1 replaces the wide Telegram action and duplicate status badge with one compact pill and status dot. The workspace toolbar stays on one row at the reported panel width; a single chat no longer receives split framing. Connections uses padded, scrolling setup/pairing/repository sections, folded saved-token controls, and inline actions. Status updates preserve token drafts, caret and disclosure state. The last-sent row reserves space instead of covering reply text, including resize and End-key navigation. Dark/light, 320/650 px connection views, split layouts, keyboard access and native connection paths are regression-tested.
- [ ] **4.13 Live acceptance and documentation reconciliation.** Documentation reconciled on 2026-11-17; the remaining live gate stays open. Run the new repository/agent/routine/login and notification/attachment checks in `testing-telegram-remote.md`. Basic text/voice success does not establish every approval, language, playback or OS-startup combination. Existing 2.4, 2.5, 3.2 and 3.4 checkboxes remain open until their specific remaining checks are confirmed.

### Phase 5: WhatsApp adapter (Next level, gated)

- [ ] **5.0 Decision.** Accept or reject the WhatsApp Business API policy risk for a personal bridge (see Decisions). Stop here if rejected.
- [ ] **5.1 Meta setup.** Business portfolio, app, dedicated number, permanent token; document the steps. Verify: a test message from the Graph API.
- [ ] **5.2 Inbound path.** The Cloud API needs a public HTTPS webhook, which conflicts with the "no open port" rule of the POC. Choose a small relay (for example a serverless function that queues events for the desktop to pull) or a tunnel; design its authentication (signature check of Meta's `X-Hub-Signature-256`). Verify: a design note plus a relay unit test.
- [ ] **5.3 `WhatsAppAdapter`.** Normalization, reply buttons (WhatsApp interactive messages allow at most 3 buttons; use lists beyond that), text limits, the 24-hour window. Verify: unit tests against a fake Graph API.
- [ ] **5.4 Voice notes.** WhatsApp voice notes through Phase 2's `RemoteSpeech`. Verify: live test.
- [ ] **5.5 Docs and live verification.**

### Phase 6: Live calling (Next level, research spike first)

- [ ] **6.0 Spike and decision** between:
  - **A. Walkie-talkie** (Phases 2 and 3, already delivered): half-duplex, works on Telegram and WhatsApp, no new infrastructure.
  - **B. Own call page:** the desktop serves the existing voice-conversation view over a private network (for example Tailscale) with WebRTC microphone audio from the phone browser. Needs authentication and TLS.
  - **C. WhatsApp Cloud API calling:** user-initiated calls over WebRTC with Opus or SIP; needs a media endpoint, streaming speech recognition and speech output; carries the Phase 5 policy risk.
  - **D. Telephony provider** (for example a phone number with media streaming): costs money, needs a public webhook.
    Telegram bots cannot take calls, and user-account automation is excluded.
    Verify: a written comparison with measured latency for the chosen path.
- [ ] **6.1 Streaming or chunked recognition.** Today's local Whisper is batch-only: about 2 seconds for a 4.5-second clip with `small` on this machine. Decide whether that is acceptable for turn-based calls or whether streaming is needed.
- [ ] **6.2 Implement the chosen path** as a new channel adapter with `voiceIn` and `voiceOut` capabilities.

## Risks

| Risk                                        | Impact                                          | Mitigation                                                                                                           |
| ------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Stolen Telegram session or leaked bot token | Remote command execution                        | Pairing to one user id, ceiling `ask`, no Always, kill switches, two-step verification, token encrypted              |
| Desktop asleep, lid closed, or app quit     | Unreachable                                     | Tray and power blocker cover idle sleep only; document the limits; Phase 4 start at login                            |
| Telegram not end-to-end encrypted           | Code and replies on Telegram servers            | State it in settings; keep replies to answers, not file dumps                                                        |
| Shared code changes (H1, H3, H4)            | Regressions in the extension                    | Small hooks with unit tests; extension behavior unchanged when unused; `node scripts/vscode-test.mjs` before merging |
| Webview dependency                          | Lost updates if the bridge used the `send` path | H1 observer independent of view readiness                                                                            |
| Telegram flood limits                       | Delayed or dropped edits                        | 3-second status throttle, honor `retry_after`                                                                        |
| WhatsApp policy                             | Number or app banned                            | Official API only, explicit decision 5.0, never unofficial libraries                                                 |
| Ubuntu tray support                         | No tray icon on some desktops                   | Verify on the target machine; fall back to a minimized window                                                        |
| Voice note format or encoder                | Phase 2 or 3 blocked                            | Items 2.1 and 3.2 are explicit checks before building on them                                                        |
| Windows                                     | Untested platform                               | Item 4.7                                                                                                             |

## Verification questions and resolved implementation assumptions

- OGG/Opus decoding and encoding are verified with the real local worker (2.1 and the encoder check in 3.2); phone playback remains pending.
- Linux tray registration and close-to-tray behavior are covered by recorded smoke checks. Real login/suspend and Windows behavior remain separate manual checks.
- Remote enhancement uses Auto rather than Review (D4), implemented and unit-tested.
- Telegram retry/backoff and isolated polling-failure recovery are covered by fake API tests. Real network conditions remain part of live acceptance.
- New Phase 4 phone scenarios are in steps 26–29; they are not prerequisites for implementing or automatically testing those features.

## Decisions

D1 to D6 were decided on 2026-11-15 by taking the recommended defaults. D7 stays open until the POC is done.

| #   | Decision                                          | Options considered                                                            | Decided                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Remote mode ceiling                               | `ask` only, or allow `auto` as an opt-in setting                              | **`ask` by default; `auto` available as an opt-in setting. `full` is never reachable remotely.**                                                                                                                                                                                                  |
| D2  | Window close behavior                             | Close to tray only when Remote is on, or always                               | **Close to the tray only when running in the background is wanted; otherwise closing quits as before.** Phase 0 has no Remote yet, so it adds an opt-in setting, "Keep running when closed" (`runInBackground`, off by default). From Phase 1, closing also hides to the tray while Remote is on. |
| D3  | Which pane the phone uses                         | Dedicated "Phone" pane created without activating, or the active desktop pane | **Dedicated "Phone" pane, created without activating it on the desktop; `/use` switches to another pane.**                                                                                                                                                                                        |
| D4  | Refine review asks on the phone (open question 6) | Show them, or force `auto` for remote turns                                   | **Force `auto` enhancement for remote turns, so the phone never gets a refine review.** This needs the small extra hook noted in open question 6.                                                                                                                                                 |
| D5  | Audit log                                         | Metadata only, or include content                                             | **Metadata only; message content is never logged.**                                                                                                                                                                                                                                               |
| D6  | Version and name                                  | Ship the POC as 0.9.0 "Jarvis Remote"                                         | **0.9.0 "Jarvis Remote"**                                                                                                                                                                                                                                                                         |
| D7  | WhatsApp policy risk (Phase 5)                    | Accept with the official API, or stay Telegram-only                           | Open: decide after the POC                                                                                                                                                                                                                                                                        |

## What you need to provide

- A Telegram bot token, created with BotFather (`/newbot`), and group joining disabled (`/setjoingroups`). Enter it in the Jarvis settings sheet yourself once item 1.17 exists; it does not need to be shared in a chat. Unit tests use a fake Bot API, so the token is only needed for item 1.20.
- Two-step verification turned on in your Telegram account (recommended).
- A phone with Telegram for the live run, ideally on mobile data, not the same Wi-Fi.

## Readiness checklist

- [x] Goal and POC boundary agreed (Telegram remote control of the running desktop app).
- [x] Current code re-checked; integration points and gaps documented with file references.
- [x] Channel-agnostic design so WhatsApp, voice notes and calling are new adapters and bridge features, not rewrites.
- [x] Security model defined (pairing, allowlist, mode ceiling, no Always, kill switches, secret storage, no open ports).
- [x] Platform limits and policies captured (Telegram Bot API limits, no bot calls, WhatsApp Business API policy).
- [x] Backlog split into independently verifiable items with a POC definition of done.
- [x] Test approach defined (fake panels, fake Bot API, recorded patch sequences, existing UI and desktop smoke tests, one live run).
- [x] Decisions D1 to D6 answered (recommended defaults, 2026-11-15).
- [x] Bot token created and paired for the previously confirmed live Telegram text/voice run; never record the token here.

**Current next step:** finish live acceptance in 4.13, including the new checks 26–29. Telegram notifications, reminders, incoming attachments and formatted answers are implemented and automated checks are recorded in the 2026-11-17 source verification above. Keep 2.4, 2.5, 3.2, 3.4, 4.3, 4.6, 4.7 and 4.9 open until their remaining live/platform checks pass. WhatsApp (Phase 5) and live calling (Phase 6) remain future gated work.

## References

- Telegram Bot API: <https://core.telegram.org/bots/api>
- Claude Code channels (Telegram, Discord): <https://code.claude.com/docs/en/channels.md>
- Dispatch in Claude Cowork: <https://claude.com/resources/tutorials/dispatch-in-claude-cowork>
- WhatsApp Business API general-purpose chatbot policy: <https://respond.io/blog/whatsapp-general-purpose-chatbots-ban>, <https://techradar.com/ai-platforms-assistants/meta-will-ban-rival-ai-chatbots-from-whatsapp>
- WhatsApp Cloud API calling: <https://developers.facebook.com/documentation/business-messaging/whatsapp/calling>, <https://www.twilio.com/docs/voice/whatsapp-business-calling>, <https://chakrahq.com/article/whatsapp-cloud-api-calling-feature-details/amp/>

## Away mode — 0.11.0 source, 19 November 2026

User confirmed text delivery from Telegram after installing 0.10.0. Installed apps remain 0.10.0 during this development; earlier installation statements above are historical.

Implemented shared readiness/oversight for desktop, VS Code and the executor command path: paired online Telegram, selected project/chat, provider account checks, power source and available automatic-sleep settings. A shared dashboard shows working/queued chats, pending approvals, routine schedules/report delivery and recent outcomes. /away status/on/on-reviewed/off/summary uses the existing paired-sender boundary. Session-scoped local approval notifications reuse existing ceiling checks; no mode escalation or schedule changes.

Desktop Away holds its sleep blocker between tasks and releases its demand on stop/disconnect/shutdown. VS Code and executor hosts report their sleep/lifetime limitations rather than claiming enforcement. Unknown power/settings require warning review. Summaries are bounded metadata, coalesced/deduplicated and retried while the same session is active; they do not replace the durable routine outbox. No automatic cloud provisioning, cross-host task migration or restart recovery is claimed.

See [Away implementation and verification](away-mode-plan.md). Existing 2.4/2.5 and other manual acceptance checkboxes remain unchanged.

## Checkpoint capacity — 0.11.1 source

Workspace size/file-count limits no longer prevent tasks from running. Bounded partial snapshots prioritize source/configuration, explicitly disclose exclusions in chat/UI/Telegram, and refuse restoration of excluded files. Genuine enumeration/storage errors remain blocking. Verification and the real Bespoke read-only reproduction are in the competitor implementation record; manual phone and voice acceptance items are unchanged.

Installation follow-up: desktop and extension 0.11.1 are installed and payload-verified; existing windows/processes were preserved. Activation still requires desktop restart or VS Code Reload Window. Queues are in memory and were not resumed or migrated. Manual acceptance gates are unchanged.
