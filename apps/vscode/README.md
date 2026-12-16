# Jarvis

Talk to **Claude Code**, **Codex**, or **Antigravity** from a side panel in VS Code. Speak or type what you want, watch the agent work, and approve changes, all in one place. No terminal windows.

## Start in one minute

1. Install the CLI for the agent you want: Claude Code, Codex, or the Antigravity CLI (`agy`). Click the account name below the provider tabs to sign in from **Accounts**. Existing CLI logins also work.
2. Open a folder in VS Code, then click **Jarvis** in the status bar or the Jarvis icon in the right sidebar.
3. Pick **Claude**, **Codex**, or **Antigravity** at the top, type a request, and press **Enter**.

To dictate, click the microphone (or press **Ctrl+Alt+Space**). **No speech API key is required.** First use prepares an isolated local Whisper installation and downloads a multilingual model (the default `small` model is roughly 500 MB). On machines with `uv`, Python 3.12 is selected automatically; otherwise Python with `venv` and `pip` is needed. Setup is cancellable and cached across restarts. Talk, then pause: on Linux with PipeWire, the recording stops and the request is sent.

Click **Voice chat** for a hands-free conversation. Jarvis fills the panel with a living orb that follows your voice while you talk, swirls while it thinks and pulses with its own voice while it answers, with captions of what you said and what it is saying. It talks like a colleague on a call: a quick "on it" as soon as you finish, the agent's own "let me check X" lines as they happen, a short update if it has been quiet for a while, then the first few sentences of its answer. Tables, code, lists and file paths stay on screen and are not read aloud. The microphone reopens when it is done; talk over it to cut in.

This is a sequence of recorded turns with spoken replies. It does not connect to Claude or Codex's private native live audio service or provide simultaneous speaking/listening. Local transcription latency depends on your CPU and selected model. Whisper supports many languages, with varying accuracy; code-switching and dialect recognition are imperfect. Set `jarvis.speechLanguage` to an ISO code such as `ar` when automatic detection struggles.

Spoken replies use a natural local voice (Kokoro for English after background setup, Piper for other languages) and play through your computer's speakers (PipeWire, PulseAudio or ALSA), so a reply always plays, however the conversation was started. Arabic and English inside one reply are each read by a native voice. The first voice chat installs the voice engine and downloads about 60 MB per language; until it is ready, the basic eSpeak voice fills in. Set `jarvis.replyVoice` to `system` to always use eSpeak. In remote workspaces, audio plays in the view instead.

When you mix Arabic and English, the speech model may write English words in Arabic letters. The prompt enhancer turns them back into English before the agent sees them. `jarvis.localSpeechModel: "large-v3-turbo"` keeps more of them in English, but takes 4 to 5 times longer on a CPU.

Browser microphone capture requires clicking to end each recording; automatic pause detection uses Linux PipeWire.

## Accounts and Antigravity

Click the account name under the provider tabs to open **Accounts**. Sign in or sign out there; use **Continue in browser** if the login page does not open automatically. You can cancel sign-in and retry. Account changes affect the CLI and all panes. Finish or stop active work first; paused queues can stay while you sign out and sign in, even immediately after a recent sign-in. Their requests are kept and wait for **Resume queue**. Credentials remain with each CLI. Environment-based credentials must be changed in the environment.

### Several accounts and usage limits

Claude and Codex can keep several logins, for example a personal and a work subscription. In **Accounts**, name another account and choose **Add account**: with nothing running, the provider's normal browser sign-in starts at once for that account only (otherwise choose **Sign in** on it later). Signing in does not change the account in use; **Use** switches between accounts instantly, with no sign-out and no browser. The header shows the account new requests use, and when it is out of quota. A running request keeps its account until it ends; every chat and both hosts (desktop and VS Code) follow the same choice. From Telegram, `/account` lists the logins and `/account claude work` switches; signing in still needs the desktop's browser.

Each account line says where it stands: in use, signed in and ready, needs a sign-in, out of quota until a time, or waiting for the browser. The result of each change appears in the status line at the top of the sheet. **Remove** asks before it deletes an account's sign-in.

Jarvis never reads or stores a credential. Each added account is a private folder (only you can read it) that the CLI uses as its home through its own documented variable: `CLAUDE_CONFIG_DIR` for Claude Code, `CODEX_HOME` for Codex. The CLI signs in, keeps and refreshes its credentials there as it does in `~/.claude` or `~/.codex`. The **Main login** is the CLI's usual home, unchanged. An added account links your settings, instructions (`CLAUDE.md`, `AGENTS.md`), skills, agents, commands, hooks and plugins from the main home, so it behaves the same. The folders live in `~/.local/share/jarvis/accounts` (Windows: `%LOCALAPPDATA%\Jarvis\accounts`; macOS: `~/Library/Application Support/Jarvis/accounts`). **Remove** deletes that folder and the sign-in it holds; the linked settings stay untouched.

When a usage limit refuses a request, Jarvis switches by itself (both switches are in **Accounts** and on by default):

1. **Another account of the same agent.** The next signed-in account that is not out of quota becomes active and the refused request runs again at once. Claude accounts share your saved sessions (the `projects` folder is linked), so the same conversation continues. Codex keeps thread databases per home, so the other account starts a new thread that receives a summary of the conversation.
2. **The next agent.** With no account left, the next ready agent in `jarvis.providerFailoverOrder` (default `claude, codex`) takes over with a summary of the conversation, like choosing another agent yourself.
3. **Wait.** With nothing free, the request stays queued until the earliest reset, as before.

Accounts that need a sign-in are skipped. A login stays marked as out of quota until its reported reset, or for 20 minutes doubling up to 4 hours when the provider gives no reset time; Accounts shows until when. Jarvis remembers this across restarts and between the desktop app and VS Code, so a request is sent to a free login straight away instead of being refused first. When a login turns out to be signed out or expired before a request has started, the next signed-in account of the same agent takes the request and the expired one is marked as needing a sign-in; a request that had already started is reported, never silently repeated. Routines, missions and Autopilot only switch accounts, never agents: they choose agents (and a different reviewer) themselves.

Antigravity and Gemini keep one login each: Antigravity stores its sign-in in the system keyring under one fixed name, and Gemini CLI does not read its home variable consistently, so Jarvis cannot keep two apart. They still take part as agents in step 2. Account-specific Claude settings that live in its `.claude.json` (user-scope MCP servers added with `claude mcp add --scope user`, onboarding state) belong to each account; add such MCP servers per account or in the project's `.mcp.json`. On Windows without permission to create file links, an added account keeps its own copy of `settings.json`; folders use junctions, which need no special rights.

Install the [Antigravity CLI](https://antigravity.google/docs/cli/) (`agy`), sign in once by running `agy`, then select **Antigravity**. Jarvis runs [`agy acp`](https://antigravity.google/docs/cli/acp/) for streaming, approvals, images, model discovery, cancellation, session resume and the native session list; set the path with `jarvis.antigravityPath` and a default model with `jarvis.antigravityModel`. Modes map to agy's: **Ask first** `default` (agy still edits workspace files without asking, and asks before commands), **Auto** `accept-edits`, **Full access** `auto` with Jarvis allowing the remaining requests, **Plan** `plan`. Mid-turn steering and tool-free enhancement are not supported; use Claude or Codex to enhance requests, or **Send as written**. Chats saved while Gemini was the third provider open as Antigravity chats, but their Gemini sessions cannot be resumed. A real agy 1.5.25 handshake, streamed turn, command approval, plan mode and session list/load were verified; sign-in and sign-out from Accounts were not.

**Listen** under an answer reads clean prose, skipping code blocks and tables. Click again or press Escape to stop. English speech upgrades to Kokoro in the background (about 115 MB once), with a choice of `af_heart`, `af_bella`, `bf_emma` or `am_michael` under `jarvis.kokoroVoice`. `jarvis.replyVoice: "light"` uses Piper only, and `"system"` uses eSpeak. Panes share one warm voice worker; starting host playback in another pane stops the previous reply. Windows and remote browser audio keep their existing fallbacks.

## Work in several chats

Click **New chat** in the workspace bar to open another independent chat (up to eight). The **Chats** picker switches between open chats and marks chats that are working or waiting for an answer. Open it to read full, wrapped titles. Use the arrow keys to navigate, Enter to select and Escape to close; typing a title's beginning jumps to it. Hidden chats keep running. **Split** shows open chats side by side; a narrow panel stacks them vertically. Turn Split off to focus on one chat. Clicking inside a pane makes it the target for native commands and shortcuts.

The workspace bar shows the open-chat count and a **New chat** button. Split panes have a clear gutter and a subtle outline on the active pane. Headers and composer controls have more space, with model/skill options in two columns in narrow panes. Short panes keep a usable message list and let you scroll to the rest of the controls. Scrollbars use thin, themed thumbs with transparent tracks. Chat switches, new panes and split layout changes use brief fades and small movements; existing chats stay mounted, and streamed updates do not replay their entrance animation. Reduced-motion preferences disable these effects, including when changed while the app is open.

Each chat has its own transcript, draft, pasted images, queued requests, permission mode, model/effort choices, enhancement settings, scroll position and agent adapters/processes. Scrolling up pauses following only in that pane. Stop affects that pane. The close button closes the selected idle chat; stop generation, finish/remove queued requests and wait for uploads/recording before closing a working chat. Closing a chat keeps its saved history. The plus button inside a chat starts a fresh conversation in that pane; **New chat** keeps the current conversation open.

Open chats and layout reopen per workspace, along with each chat's saved history and draft. Unsent composer image/file payloads remain in memory while switching; portable history exports retain attachment labels. The current source separately journals queued/active request payloads for paused restart recovery. Restarts do not automatically restart interrupted agent work. Opening an already-open archive or native session switches to its existing pane, so two panes cannot run the same session concurrently.

Model and enhancement controls apply to their chat. New chats inherit the configured defaults; VS Code's Settings editor sets defaults for new chats. CLI paths, voice configuration and credentials remain shared. Voice workers start on demand. All chats work in the same selected folder, so their file edits use the same working tree. Compatibility IDs, legacy session keys for the original pane, and the Jarvis archive format are unchanged.

**Dashboard** in the workspace bar shows plan usage for every login, the open chats, and this folder's chat activity, beside the chats or in their place in a narrow panel. It is the same as in the desktop app; see [Dashboard](https://github.com/MostafaHakam98/Jarvis/blob/devel/apps/desktop/README.md#dashboard).

## Agent views and reading options

**More options** groups controls under **This chat**, **Display**, **Appearance** and **Voice**. Click a heading (or focus it and press Enter/Space) to expand or collapse that category. Each chat remembers its expanded categories.

Choose **More options → Appearance** for **Follow host**, **Midnight**, **Paper** or **Forest**. Follow host uses VS Code's theme or the desktop's system appearance; named palettes style Jarvis independently. The palette applies to the workspace bar and all chat panes, including new chats, and is remembered when the view reopens. It changes appearance only, not the selected agent or model.

Under **More options**, choose **Subagents: Automatic** to let Claude or Codex delegate when useful, or **Off** to disable native delegation for the next request. This choice is saved per chat and captured when a request is queued. Automatic does not force a provider to spawn workers. Antigravity ACP exposes no subagent control in Jarvis.

When a provider reports workers, open **Agents** above the transcript and select the main agent or a worker. Nested workers appear under their parents; each view shows its own reported activity, prompt and result. Approvals remain reachable in every view, and the composer continues to address the main agent. Completed workers remain in saved Jarvis history. Older Claude versions can fall back to status/results only. **No live updates** means completion was not reported before the run or connection ended; it does not claim that a worker finished or was stopped. Native history imports do not reconstruct worker trees.

Enable **Final response only after completion** under **More options → Display** to keep the last main-agent reply after a successful run. Active work, pending approvals, failures and stopped runs remain visible. Turn it off to recover the full transcript; this is a display preference and deletes nothing.

Drag the right edge of a reply table's column header to change its width. Drag the gutter between side-by-side chat panes to resize adjacent columns. Focus either handle and use **Left/Right** (hold **Shift** for larger steps); **Home** or double-click resets the table or pane columns. Widths are saved in the view, and narrow split layouts still stack vertically.

## Code checkpoints

In Git repositories, Jarvis captures a bounded snapshot immediately before an agent task and records the workspace state after it settles. Click **Review changes from last task**, or **More options → This chat → Code checkpoints**. Compare before/after, select files, then click **Review selected restore** and **Confirm restore selected files**. Restoration keeps your conversation and restores your pre-task edits rather than the last Git commit.

The review opens a searchable file list and one line-numbered comparison. Added and removed lines are highlighted, unchanged sections are folded, and **Wrap lines** is on by default. Choose **Before task** or **After task** to inspect the available text preview. **Select visible** selects only eligible files matching the filter; filtering keeps earlier selections. The restore bar stays reachable as the panel resizes. Binary files, permission changes and truncated previews are labeled explicitly. Text previews stop at 40,000 characters per version; restoration uses the complete saved file. If restoration fails, reopen the checkpoint before trying again because some selected files may already have been restored.

Telegram supports **/checkpoints**, **/changes <id>** and **/restore <id> 1,2** (file numbers from the review). The preparation returns a separate, one-use **/restore-confirm <token>** command valid for five minutes in that chat. Folder changes invalidate confirmations.

Checkpoints live outside the repository and do not change its Git history or index. Coverage includes tracked and nonignored untracked files, with common credential files, symlinks and files over 1 MB excluded. Ignored files are not protected. Each snapshot captures at most 10,000 files and 64 MB. When a workspace is larger, files with uncommitted changes are captured first, then committed files; within each group source/configuration comes before documentation and binary assets, smaller files first. Each file version is stored once and shared by every checkpoint of the workspace, so repeated tasks only store what changed; ten inactive checkpoints are retained, and versions no retained checkpoint uses are deleted. Larger repositories continue with a visible **limited coverage** notice and an excluded-file list. Excluded files cannot be restored, including files that only fit after the task. Genuine enumeration/storage failures still pause and retain the request before execution. Git must be installed.

Review covers all workspace changes during the task, including external edits. Concurrent checkpoint-enabled tasks share repository leases across desktop/extension hosts; overlapping tasks are review-only. Restoration requires idle chats and unchanged post-task files. It cannot undo databases, remote services or changes outside the selected folder. Hosts running older Jarvis builds or with checkpoints disabled do not register leases; finish their work before restoring. A stopped task remains incomplete until its provider actually settles.

## Browser preview

Open **More options → This chat → Browser preview**, enter a loopback development URL such as **http://localhost:3000**, and choose **Open preview**. Start your development server separately. Jarvis opens an isolated installed Chrome/Chromium window with a small toolbar: **Select element**, **Attach errors** and **Attach screenshot**. Captured context is attached to the owning chat; review it and send your request when ready.

Preview uses an ephemeral browser context, blocks navigation away from the selected origin (including redirects), and blocks popups/downloads. It does not reuse your browser login. Text capture omits form contents and hidden/script text; screenshots can include whatever is visible. Error output may include application data, so review attachments before sending. URL query strings/fragments are omitted from text context.

Set **jarvis.browserPath** if Chrome/Chromium is not found; changing it applies the next time a preview opens. No browser download is performed. Local graphical hosts are supported; remote/headless hosts can use normal screenshot/file attachments. Closing a chat closes its preview.

## Follow up while it works

Every queued message has a **Send now** button. Use it to steer the active run with that message and its attachments. Codex uses [`turn/steer`](https://developers.openai.com/codex/app-server#steer-an-active-turn), including the active turn ID as a precondition. Claude uses the SDK's [`interrupt()` control](https://code.claude.com/docs/en/agent-sdk/typescript#query-object), waits for query cleanup, and resumes the same session with your update and the work already done. Live updates and Claude continuations are sent as written, without waiting for prompt enhancement, and retain the active run's model and access settings. Other queued messages keep their order.

While delivery is pending, that message cannot be removed or sent twice. Once accepted it leaves the queue and appears in the transcript. If a turn has ended or the installed adapter cannot inject live input, the selected message runs next in the same conversation using the normal queue path. Uncertain delivery keeps the message and attachments paused and requires review before retry. If a forced continuation fails or is stopped, its request and image bytes stay in the paused queue. Send now on a paused, idle queue starts an allowed item first. Stop keeps the remaining queue paused; finish or remove queued work before closing a chat. All queue actions apply only to their owning chat.

**Enter** sends a request or queues a follow-up while the agent is busy; **Shift+Enter** adds a new line. Enter and the microphone never stop the agent. Up to ten requests wait in order above the composer, each with its own attachments, voice flag and permission mode captured when sent. Remove an unwanted request with its × button.

**Background work.** When Claude replies but leaves a background shell or monitor running (for example a test suite it promises to act on "once it is green"), the chat stays busy. A note names the work, and the status line reads "Waiting for …". Claude continues by itself when the work finishes; Jarvis shows that follow-up and ends the turn after it. Queued requests wait meanwhile. **Send now** or **Stop** ends the wait and stops that work. Background subagents already held the turn open the same way.

**Edit a sent prompt.** Hover a prompt you sent and choose the pencil to change it. Jarvis cuts the chat back to just before that prompt and sends the new text in its place, as ChatGPT does. With Claude, the saved session is branched just before that prompt, so the original session is untouched. Other agents start a new conversation that carries the earlier messages as text. The chat's version before the edit stays in History. Files changed after that prompt stay as they are; use **Review changes** checkpoints to restore them. Attachments of the original prompt are not sent again. Editing needs an idle chat with an empty queue.

The separate **Stop current request** button cancels the current turn and pauses queued work. Errors and cancelled prompt reviews also pause the queue. Inspect the result, remove unwanted follow-ups, then choose **Resume queue**. The current source saves queued/active requests and attachments in private host-local recovery files; reopening restores them paused. Interrupted requests require **Review retry**, explicit acknowledgement, then Resume or Send now. Inspect existing work first because actions may already have happened. Old approvals are expired. A failed save blocks execution, and corrupt recovery data is preserved. Composer attachments that were never queued are outside recovery. Finish or remove queued requests before switching folder or conversation; paused or quota-limited queues can switch directly to another provider or account (carrying queued items and context over). Older running builds retain their memory-only queues until upgraded/reloaded.

From a paired phone, `/queue` lists saved work, `/queue remove <id>` discards an item, `/queue retry <id>` prepares a one-time confirmation for interrupted work, and `/queue resume` starts allowed requests within the current Ask/Auto ceiling. Confirmation alone does not start work. These commands also work with the self-hosted executor.

During **Voice chat**, approval cards, plans, questions and editable enhanced prompts appear directly below the orb. Answer them there; the voice session stays connected, and listening resumes after the agent finishes and spoken replies end. **Stop current request** is also available inside voice mode. **Esc** ends voice chat without cancelling the agent; outside voice chat it cancels recording or stops the current request.

## Skills and model controls

The lower composer row contains **Skills**, **Model: …**, **Enhance model** and **Effort**.

- **Skills** lists the skills discovered by the selected installed CLI, with descriptions and source paths where available. Type `/` at the start of a request to search them. Use the arrow keys and Enter or Tab to choose; choosing fills the composer without sending. Enter again sends the request. Escape closes suggestions without stopping a run.
- Claude discovery uses the Agent SDK's `supportedCommands()` and `supportedModels()` in this workspace with user/project/local settings; interactive built-in commands are excluded. Codex discovery uses app-server `skills/list` with `forceReload`, `model/list` and `config/read`. User, project and installed plugin skills are included when the CLI reports them. **Refresh from CLI** rescans; With **Shared skills and handoff** enabled (the default), Jarvis also reads shared skill folders and native catalog paths, making file-backed skills available to all three agents. Badges show native or Jarvis delivery. Non-native skills expose descriptions and paths for discovery; explicitly selecting one includes its instructions for that request. Referenced helpers stay in their original folder. Jarvis does not copy or modify the skill files.
- **Model: …** shows the selected execution model. Click it, choose a model from the dropdown and click **Save**. The list comes directly from the installed Claude Code SDK's `supportedModels()` or Codex app-server's `model/list`; **CLI default** uses your CLI configuration. Each chat remembers separate Claude and Codex choices, and changing the agent in the picker restores its saved choice. Codex also lists provider IDs already configured in its `model_providers`; Claude retains its existing native provider/gateway configuration. Saved model IDs stay selectable if absent from the catalog or discovery is unavailable. **Refresh CLI catalogs** rescans. **Use a configured model ID** retains support for custom gateway aliases; Jarvis does not invent model names or assume another provider offers the startup provider's models. Changes apply to new requests in this chat; active runs and queued requests keep their original model, provider, effort and selected skill.
- **Enhance model** independently selects Claude or Codex, a model and, for Codex, a configured provider. The existing **Enhance / Review / As written** control still determines whether enhancement runs. **Same as execution agent** follows the active agent and keeps the chosen enhancement model/provider. The model is a dropdown populated from that CLI's catalog, with a Default option; previously saved model IDs remain selectable when absent from the catalog. A custom provider shows Default and its saved model because the startup catalog describes only the startup provider.
- **Effort** offers only levels reported for the chosen model by the CLI. Antigravity thinking variants appear as one model plus independent effort choices; older saved per-effort model IDs are migrated in the chooser. If Antigravity reports no GPT models, the model list includes a separate **GPT · runs on Codex** group. Saving one explicitly switches the chat to Codex using its existing login, with a conversation brief. Unknown model aliases or a different provider use default effort until their capabilities are known.

The conversation title opens a searchable menu inside the chat, with **New conversation**, inline session **Rename**, current-session highlighting and a link to all saved chats. It no longer opens a host quick-pick. Jarvis also distills concise session names automatically instead of using raw first prompts, and keeps manual renames across agent switches and restarts.

The gauge beside account usage opens **Usage across agents**, available from any tab. It shows all signed-in Claude and Codex accounts plus Antigravity, quota windows, reset times and the account with most remaining headroom, with one-click switching to any ready provider or account (including while requests are queued or paused on a usage limit). **Use** changes the login for new requests. **Refresh all** reads plan usage without a model turn; readings are shared between panes and cached for three minutes. Quota families and reporting differ between providers, so headroom compares the highest reported utilization per account, not equivalent token allowances.

Jarvis supplies the shared handoff convention through Claude system instructions, Codex developer instructions and Antigravity's system-prompt append capability. Older Antigravity versions receive a once-per-session message fallback, including resumed sessions. Existing global handoff instructions are detected to avoid repeating the receipt. This is prompt-level guidance, not a validator of model compliance. Disable the layer with `jarvis.sharedLayer` if you prefer native-only behavior.

When switching agents, Jarvis keeps the full transcript in History and sends a brief capped at 6,000 characters, retaining the original goal, latest messages, edited files and latest task receipt when available. Returning to an agent resumes its own session and sends only intervening messages. Tool output, reasoning and worker chatter are excluded. Divider labels show estimated transfer tokens; these estimates use four characters per token and are not billing measurements. After an app restart, only the current native session is restored.

A model catalog is not proof of account access; the actual request validates availability. Native Claude and ChatGPT sign-ins do not exchange model families. Codex needs a compatible configured Responses provider to run a gateway's Sonnet alias. Anthropic does not support routing Claude Code to OpenAI models through a gateway; Jarvis does not install a protocol bridge or invent credentials. See the [Codex provider configuration](https://developers.openai.com/codex/config-advanced/) and [Claude gateway compatibility limits](https://code.claude.com/docs/en/llm-gateway).

After installing an updated VSIX, run **Developer: Reload Window** in the VS Code command palette, then open **Jarvis**.

## Your words become an optimized prompt

Before a request reaches the agent, Jarvis rewrites it into the prompt you would have written with time to polish it: self-corrections applied, filler removed, the goal, constraints and expected result stated, references such as "this file" resolved from the conversation and attachments, and a reply-language line when you spoke another language. Paths, identifiers, numbers and negations ("don't", "only") are kept verbatim, and nothing new is added. Your original words are sent along with the enhanced prompt, so nothing you said is lost.

Choose the behaviour from the **✦** pill in the composer:

| Setting | What happens |
| --- | --- |
| Enhance (default) | Enhances and sends. Click **Enhanced by …** under your message to see what was sent. |
| Review | Shows the enhanced prompt in an editable card: **Send enhanced**, **Send my words** or **Cancel**. |
| As written | Sends your exact words. |

Short replies (fewer than four words, such as "yes, go on") and slash commands are always sent as written. If enhancing fails, the request is sent as written with a note.

By default **Claude Sonnet** enhances prompts for both agents, using your Claude Code login with no tools and no saved session. Choose it from **Enhance model** in the composer (or the model chooser in desktop settings). Existing `jarvis.refineWith` and `jarvis.refineModel` settings continue to work. Codex enhances in an ephemeral, read-only thread with low reasoning effort, so it never appears in your conversation list. Enhancing adds a few seconds to each request.

## What you see

- **Replies** stream in as the agent writes them, with clear speaker labels and **Copy code** buttons on code blocks.
- **Thinking** is folded by default, separate from replies. Toggle each section, or use **More options → Display → Expand thinking by default**. Thinking streams in as it is written. Claude shares a summary of its thinking (Jarvis asks the CLI for it with `--thinking-display summarized`; the API does not provide Claude's full chain of thought). Codex shares its reasoning summary (Jarvis requests `summary: auto`) and, for models that expose it, its own reasoning under **Full reasoning**. Antigravity streamed no thinking in testing. A step with no shared reasoning says so when the turn ends instead of waiting. Conversation history loaded from a CLI contains replies only.
- **More options → Display** also offers **Compact spacing** and **Follow latest messages**. Your choices and unsent draft are remembered by the view. Scrolling up pauses following; **Jump to latest** takes you back.
- **Activity cards** group the agent's steps (Read, Run, Edit, Search). While it works you see the latest steps live; once it moves on they fold into one line such as "Read 3 files · Ran 2 commands". Click to open it, then click a step to see its output. Commands are shown relative to your folder.
- **Approval cards** appear when the agent wants to change something: **Allow**, **Always allow** (for this conversation) or **Deny**.
- **Questions and plans** from the agent appear as cards you answer in place.
- **Connection status** confirms the existing signed-in account. Refresh it with **↻** after signing in elsewhere; Jarvis does not copy tokens out of the other extensions.
- **Usage** shows quota percentages and reset times (hover), token counts, context percentage and estimated API-equivalent cost when the provider supplies them. Cost estimates are not subscription charges. Codex can report quota immediately; Claude reports it during a request when its CLI supports the structured usage API or emits rate-limit events. Missing quota data is labelled unavailable.
- **Cache** in the usage bar shows the percentage of reported input tokens reused from the provider's prompt cache. Hover for exact read/write counts. Cache writes are included in total input but are not hits; the percentage does not represent subscription quota saved. Claude reports at the end of a turn; Codex reports thread totals as usage updates arrive. The indicator is hidden when cache counts are unavailable (including Antigravity's current integration), and resets when changing conversations. It works in every permission mode and for typed or voice requests in desktop and VS Code.

## Choose how much it may do

| Mode | Claude | Codex |
| --- | --- | --- |
| Plan only | Reads and proposes a plan; you approve before it works | Read-only, never runs changes |
| Ask before changes (default) | Asks before every edit and command | Read-only sandbox, asks before anything else |
| Edit automatically | Edits files without asking, asks before other commands | Can write inside the folder, asks to go beyond it |
| Full access | Never asks for approval; questions and plan reviews still reach you | No sandbox and no approvals (`danger-full-access`, `never`) |

Pick the mode from the coloured pill in the composer. **Full access** lets the agent run any command and change any file your user account can, including outside the folder and over the network, without asking. Use it in projects you trust; the separate stop button ends the current turn and pauses its queue. Outside voice chat, **Esc** does the same.

Switching to **Full access** during an active run immediately allows its pending command/file permission requests and automatically allows later permission callbacks in that run. Answered cards show **Allowed**, without saving an **Always allow** rule in the CLI. Questions, plan approval and enhancement review still wait for you; expired cards stay expired. The run continues with its existing work and sandbox, which was chosen when it started. Switching back restores prompts for later callbacks from a run that started with approvals. Other chats and requests already captured in the queue keep their own permissions.

## Conversations

Switch between **Claude** and **Codex** at any point and the other one picks up the same conversation: the transcript stays on screen, and your next message carries what was said so far (the latest 16 messages), so you can, for example, plan with Claude and implement with Codex. Switching with an empty panel reopens that agent's own last conversation instead.


Jarvis continues the conversation you used last in this folder. Click its title to switch to any earlier conversation (including ones started in the terminal or the official extensions), or click **+** for a new one. History is shown so you know where you left off.

## Saved history and imports

Click the **Chat history** book beside connection status to search and reopen saved chats. Jarvis automatically archives messages, thinking, tool activity and approval results in its local storage, separately for each workspace, and restores the last chat after a restart. Long conversations initially show the latest 400 entries; **Load earlier messages** pages older entries into view. Export retains the full archived transcript.

- **From Claude… / From Codex…** copies a session in this workspace through the installed SDK/app-server's existing session reader. The title picker still resumes native provider conversations directly.
- **Import chat file…** accepts Claude session `.jsonl`, Codex rollout `.jsonl`, or a Jarvis chat `.json` export, up to 20 MB. It validates the whole file before saving anything. Reimporting an identical file does not create a second archive.
- **Export** writes a portable versioned Jarvis JSON archive. Import it in either the desktop app or extension to transfer a conversation.

Claude's default native transcripts live under `~/.claude/projects/<encoded-workspace>/*.jsonl`; Codex rollouts live under `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (or the configured Codex home). Their root `history.jsonl` files are prompt indexes and do not contain complete chats. Older Jarvis versions saved the native session ID rather than a separate transcript; those chats can be found using the matching provider's session picker or rollout file.

File imports copy user/assistant prose, excluding system instructions, tools and sidechains. A Jarvis export also preserves the displayed tool/thinking details and enhancement metadata. Stale approvals expire when reopened. Imports open as context in the current workspace, and only run when you send a new request; they never write to the provider's original session files. Attachment names are retained in Jarvis archives, while image/file payloads are not reattached automatically. Archives are plain JSON in `<host storage>/chats/<workspace hash>/`, with private file permissions where supported.

## Add code context

Everything you add appears as a chip above the message box. Click a chip to see exactly what will be sent, or its × to remove it. Nothing from the editor reaches an agent until you add it.

**Drag and drop.** Drop files, folders or images anywhere on Jarvis:

- From your file manager, just drop. Each file is read and checked like a picked file. A folder becomes one attachment holding its small UTF-8 files (hidden, dependency and build folders are skipped) and a list of what was left out.
- From the VS Code Explorer or an editor tab, **hold Shift while you drop**. VS Code only lets a drag reach an extension's view while Shift is held. Jarvis then reads the files itself: workspace files are labelled by their workspace path, unsaved editors are attached as shown, and a folder becomes a listing of its files (contents not included, so the agent opens what it needs). This also works in remote windows.

**Type `@`** in the message box to mention context. Open tabs and the items below appear at once; files, folders and symbols from the whole workspace appear as you type. Choose with the arrow keys and Enter or Tab, or press Escape to close the list.

| Mention | Adds |
|---|---|
| a file or open tab | its contents (or its path when too large, see below) |
| a folder | a listing of its files |
| a symbol | its whole definition, found through the language server |
| `@selection` | the code selected in the editor |
| `@problems`, `@workspace-problems` | errors and warnings VS Code reports, in this file or everywhere |
| `@tabs` | the list of open editor tabs |
| `@git` | uncommitted changes: `git status`, the diff against HEAD, untracked file names |
| `@terminal` | the last command in the active terminal and its output (needs terminal shell integration, which is on by default) |

**Suggestions.** While you write, Jarvis suggests the current file, the selection and the file's problems as dashed chips above the message box. Click one to add it.

**From the editor.** **Add to Jarvis Chat** (<kbd>Ctrl+Alt+J</kbd>, <kbd>Cmd+Alt+J</kbd> on macOS) adds the selection, or the current file when nothing is selected. It is also in the editor, editor tab and Explorer context menus (several Explorer files at once work too). **Fix with Jarvis** appears as a quick fix on errors and warnings: it adds the problem and the code around it, and drafts a request for you to send. The Source Control **…** menu has **Add Git Changes to Jarvis Chat**, and the terminal context menu has **Add Last Terminal Command to Jarvis Chat**. The paperclip offers the same, plus **Files or images…** for a file picker.

**Limits.** Ten attachments per message, 5 MB per image, 32 KB per text file. PNG, JPEG, WebP and GIF images are sent as native vision inputs. A workspace file that is larger than 32 KB, binary or not UTF-8 is attached as its path instead, and Jarvis tells you so: the agent works in the same folder and can open it. A file from your file manager has no such fallback (its path is not available to the view), so it is refused with a reason. Invalid files are reported by name, and valid files in the same batch stay attached. Adding a text file with an existing name replaces that attachment.

## Settings

Settings moved from `saycraft.*` to `jarvis.*` with the rename. Explicit settings are copied before the panel starts, without overwriting values already set under `jarvis.*`. Migration respects the declared scope: application/machine settings migrate at user level; unsupported legacy workspace entries remain untouched and do not block other settings.


All optional, under **Settings → Jarvis**: CLI paths (`jarvis.claudePath`, `jarvis.codexPath`), agent models, prompt enhancement (`jarvis.refinePrompts`, `jarvis.refineWith`, `jarvis.refineModel`), microphone, auto-stop on silence, speech provider (`local` by default), local speech model, and speech language (empty detects it automatically). Changing the local speech model replaces its worker automatically; no VS Code restart is required.

OpenAI transcription remains optional: select `openai` as the speech provider and use **Jarvis: Set voice key (OpenAI)**, or an existing `OPENAI_API_KEY` in the extension host environment. Agent subscription sign-ins are not used as credentials for that separate API.

Telegram also supports local-chat completion/approval pings (`jarvis.remoteNotifyLocal`, off by default), one-shot approval reminders (`jarvis.remoteAskReminderMinutes`, zero/off by default), incoming photos/text files and formatted answers. See [Telegram remote](#telegram-remote) for limits and usage. These additions have automated coverage; live phone acceptance remains pending.

## Telegram remote

Open **Connections** above the chats and choose **Connect this chat** to continue the selected conversation. Configure the bot token and pair your phone there once; subsequent connections reuse pairing. The **Connections** button shows a green or red dot while Telegram is on, and is tinted while Telegram serves the selected chat. One bot controls one Jarvis host at a time. Connecting another idle desktop or VS Code host transfers ownership; active work blocks the move.

Keep the owning VS Code window running and the laptop awake and online when leaving home. Start with `/status`, `/agent codex` and `/mode ask`; `/chats` and `/use <number>` switch the phone's target chat. In Connections approve repository names before using `/folders`, `/open <name>` or routines. Create routines from **Routines** above the chats, or with `/routine create repo-watch 1h <approved-name> -- Summarize repository status without changing files`. Routine schedules stay with their host/profile.

Local-chat Telegram pings are optional (`jarvis.remoteNotifyLocal`). Approval reminders are off at zero minutes (`jarvis.remoteAskReminderMinutes`). Send photos or supported image documents up to 5 MB, or UTF-8 text/code files up to 32,000 bytes, with the task in the caption. Attachments stay separate from unsent local drafts. Each media message becomes a separate request. Full access is unavailable from Telegram; approval controls respect the phone ceiling. Answers support emphasis, links and code; very long answers arrive as Markdown files.

## Privacy

- Agent requests go through your own Claude Code or Codex installation and account, exactly as if you ran them in a terminal.
- With local speech, recordings stay in memory on the extension host and are transcribed there. Initial setup downloads Python packages/model weights. Local spoken replies are rendered on the host and played in the view. Browser voices may be provided by your operating system or its speech service.
- With optional OpenAI speech selected, recordings are sent to OpenAI after you stop speaking. The optional key is kept in VS Code's secret storage.
- Attached code is sent only when you attach it.
- Suggestions and @-mention lists show names only. File contents, diffs and terminal output are read when you add them, and each one stays visible and removable until you send.
- To offer `@terminal`, Jarvis keeps the last command of each terminal and the end of its output (up to 64 KB) in memory. It is never written to disk or sent unless you add it. Turn it off with `jarvis.terminalCapture`; turn off the **Fix with Jarvis** quick fix with `jarvis.problemQuickFix`.
- Prompt enhancement sends your request, attachments and the last few messages to the enhancing agent (Claude Code or Codex, under your own login) before the main request.


## Compatibility identifiers

The public project name, UI, commands and audio workspace package use Jarvis. The VS Code package ID remains `saycraft-local.saycraft-vscode`, and its view IDs and internal state keys retain their original names: changing those would detach existing secret storage, chat archives, downloaded speech models and sidebar layout. New commands use `jarvis.*`; `saycraft.*` command aliases keep existing shortcuts and integrations working. The desktop installer application ID `dev.saycraft.jarvis` is also retained for upgrades. These are compatibility identifiers, not visible branding. Test and evaluation scripts accept `JARVIS_*` environment variables, with the old `SAYCRAFT_*` overrides as fallbacks. The GitHub repository is [`MostafaHakam98/Jarvis`](https://github.com/MostafaHakam98/Jarvis); GitHub redirects the former `MostafaHakam98/Saycraft` URL. See [compatibility identifiers](https://github.com/MostafaHakam98/Jarvis/blob/devel/docs/development/identifiers.md) for what each identifier would detach and the costed migration options.

During streaming, scrolling up pauses automatic following until you return to the bottom or use **Jump to latest**. Disabling **Follow latest messages** in the display menu keeps following off even after returning to the bottom.

Your **Last sent** message stays available in a compact, two-line header once its original has scrolled fully above the message list. Click it, or focus it and press **Enter** or **Space**, to scroll smoothly back to the original and move keyboard focus there. Reduced-motion preferences skip the animation. Attachment-only requests show their file names. Queued messages replace the header only after they appear as sent messages.

The header and **Jump to latest** float over the list without resizing it. Each open chat keeps its own navigation and follow state. Streaming, growing queue/composer controls, resized panes and loading older messages preserve the visible paragraph where possible; refreshed history keeps expanded content open. Focus the message list to use **Home**, **End**, **Page Up** and **Page Down**. **End** jumps to the latest output. Scrolling stays within the chat rather than spilling into surrounding split panes.

## Continue from your phone

Telegram is included in the extension. Open **Connections** above the chats and choose **Connect this chat** to continue the selected conversation from your phone, including text, voice notes, approvals and hourly routines. Setup is once per bot; later sessions reuse the saved token and pairing. **Connect this chat** (or **Connect existing bot** on a new host) can transfer the bot from desktop or another VS Code window when its work is idle. Keep this VS Code window running while using its connection. **Connections** manages setup, pairing, approved folders and Disconnect. In the source checkout, follow `docs/guides/telegram.md` for the complete setup and hourly routine examples.

## Windows agent setup

The Jarvis desktop installer can install Claude Code and Codex CLI (selected by default), a private Node runtime, Git, Python and VS Code. The extension finds the per-user tools automatically, including their private runtime; provider account sign-in remains separate under Accounts. The VS Code checkbox installs the editor; install the Jarvis VSIX separately. Existing CLI versions and accounts are retained. You can uncheck all options for an app-only install. The installer does not offer the Antigravity CLI; install it with Google's instructions.

For manual CLI setup, use the [official Claude guide](https://code.claude.com/docs/en/setup), [official OpenAI Codex guide](https://learn.chatgpt.com/docs/cli), and [official Antigravity CLI guide](https://antigravity.google/docs/cli/). Native Windows and WSL have separate tools and credentials.

## Tool connections (MCP)

Open **More options → This chat → Tool connections (MCP)**, or use the same action inside **Connections**. Select Claude, Codex or Antigravity and refresh its server inventory. Add a named user-scoped HTTP or stdio connection, remove one with confirmation, or open the provider's native configuration for advanced settings. **Reload provider connections** reconnects Jarvis's idle chats after a configuration change. All chats must be idle before connection mutations.

Provider CLIs own configuration and credentials. Jarvis displays only server names/status, not raw environment variables, headers or CLI output. Claude/Codex authentication uses their native login flow and an explicit browser link; callback URLs stay in a temporary password field. Antigravity has no MCP sign-in command (add the server with its headers instead) and provides enable/disable controls here; its servers are always global. Project/managed entries and custom configuration locations may need the provider's native tools. Supported flat, non-secret Codex MCP forms appear as questions whose answers are explicitly sent to that server; unsupported schemas and secret requests are declined.

## Inline code suggestions (VS Code)

Suggestions are **off by default**. Run **Jarvis: Suggest code at cursor** and choose **Enable manual suggestions**, then run the command while editing a file. Accept ghost text with **Tab** or dismiss it with **Escape**. Set **Jarvis: Inline Completion Mode** to **automatic** for suggestions after a pause, or **off** to disable them. **Inline Completion Model** selects a Claude model separately from chat; an empty value uses the CLI default.

This first version uses a dedicated Claude CLI/SDK connection with tools disabled, no project settings and no persistent chat. It uses your signed-in Claude account and quota. Context is limited to 3,000 characters on each side of the cursor in the current file. Common credential files, generated directories and Git-ignored files are excluded; this is not a general secret scanner. Trusted, file-backed workspaces only. Pending suggestions are canceled when the document, cursor or configuration changes. Automatic requests are debounced and rate-limited. Files change only when you accept an insertion. Cross-file next-edit prediction and Codex/Antigravity inline adapters are not included.

## Away mode

Click **Away** (the shield beside Connections) to inspect the current host before leaving. Readiness checks cover paired online Telegram, its selected project/chat, native provider account status, host lifetime, power source and known automatic-sleep settings. **Start Away mode** requires essential checks to pass; explicitly review any remaining warnings. It does not change provider permissions or routine schedules.

The dashboard shows working/queued chats, pending approvals, routines with their next runs and undelivered reports, and recent task outcomes from this Away session. **Send summary to Telegram** sends these headings using short chat/routine titles and states, without full request/reply bodies or raw provider errors. While Away is on, changed summaries are coalesced, unchanged summaries are suppressed, and failed deliveries retry after a transient connection outage. Existing local approval controls become available on the paired phone within its permission ceiling, including approvals already pending when Away starts.

### Routines

Click **Routines** (the clock beside Away) to list, create, edit, run, pause, resume, stop and remove scheduled repository tasks. **New routine** asks for a name, an approved repository, an interval from 1 minute to 30 days, the agent, the mode and the task. New routines start with the agent and mode of the chat connected to Telegram; **Auto** is offered only when **Phone requests may** allows it. Routines belong to the paired Telegram account and send their results there, so the dialog asks you to pair first. They are the same routines as `/routine` in Telegram: a routine created in either place appears in both. Removing a routine needs a second click.

Telegram commands: **/away** or **/away summary** for the current readiness/work report; **/away on** to start; **/away on-reviewed** to explicitly accept displayed warnings; **/away off** to end. Ending Away leaves tasks and routine schedules intact.

Desktop Away holds a sleep inhibitor even between routine runs. VS Code cannot enforce sleep prevention: keep its owning window running and disable automatic suspend locally. GNOME automatic-sleep settings and Linux power supply information are checked when available; other or unverifiable settings show a warning. Manual suspend, lid closure, shutdown and network loss can still interrupt work. Away is session-scoped and ends on disconnect, project/host changes or shutdown; it is not a cloud service and does not resume itself after restart.
