# Saycraft compatibility identifiers

The project is named Jarvis. A small set of machine-facing identifiers still carry the Saycraft name on purpose: VS Code, Electron and the operating system key installed data on them, so renaming one detaches that data from existing installations. This file lists each remaining identifier, what is keyed on it and what a migration would cost. It changes nothing. Whether and when to migrate is the owner's decision.

Facts below cite the file and symbol they come from. Statements about VS Code, Electron or operating system behavior that the repository does not prove are marked **Assumption**.

## Inventory

### 1. VS Code package ID `saycraft-local.saycraft-vscode`

**Value.** `name: "saycraft-vscode"` and `publisher: "saycraft-local"` in `apps/vscode/package.json`; VS Code forms the extension ID `<publisher>.<name>` = `saycraft-local.saycraft-vscode`. The display name is already `Jarvis`.

**What is keyed on it.**

| Surface | Where Jarvis uses it | What it holds |
| --- | --- | --- |
| `context.secrets` (VS Code SecretStorage) | `apps/vscode/src/extension.ts` (`setVoiceKey`, `secrets: context.secrets` in `vscodePlatform`); `apps/vscode/src/connections/vscode.ts` (`secrets: context.secrets` for `TelegramConnection`) | OpenAI voice key under `speech.openai` (`VOICE_KEY`, `apps/vscode/src/voice.ts`); Telegram bot token under `remote.telegram` (`TELEGRAM_TOKEN_KEY`, `apps/desktop/src/remote/controller.ts`) |
| `context.globalState` | `vscodePlatform` in `extension.ts`, `chatScope()` in `apps/vscode/src/workspace.ts` | Global keys listed in subsection 3 (`saycraft.mode`, `saycraft.autoSend`, `jarvis.catchup.resume`, `jarvis.migrated.v2`, per-pane copies) |
| `context.workspaceState` | same | Per-folder keys listed in subsection 3, including the chat pane layout `jarvis.openChats` |
| `context.globalStorageUri` folder, on disk `<VS Code user data>/User/globalStorage/saycraft-local.saycraft-vscode/` | `storage: context.globalStorageUri.fsPath` in `extension.ts` (`prepareStores`, `vscodePlatform`); `workStorage` defaults to the same folder | See the table below |
| Status bar item ID `saycraft` | `vscode.window.createStatusBarItem('saycraft', ...)` in `extension.ts` | **Assumption:** VS Code remembers a user's "hide this entry" choice per extension ID plus item ID, so it is lost if either changes. |
| `vscode.extensions.getExtension('saycraft-local.saycraft-vscode')` | `scripts/vscode-smoke.cjs` | Smoke test lookup |

Files under the globalStorage folder:

| Path under globalStorage | Defined in | Content |
| --- | --- | --- |
| `chats/<sha256(real path)>/` | `chatStoreDirectory()` in `apps/vscode/src/workspace-stores.ts` | Chat archives per workspace |
| `work/<sha256(real path)>/` | `workStoreDirectory()` in `workspace-stores.ts` | Work records (queued and active requests) |
| `telegram-<sha256(folder as opened), 24 hex>.json` | `telegramStoreFile()` in `workspace-stores.ts`, opened in `connections/vscode.ts` | Per-window Telegram connection state |
| `workspace-identities.json` | `IDENTITY_INDEX_FILE` in `workspace-stores.ts` | Repository identity index used by the J2 folder-move offer. Each entry (`IdentityEntrySchema`) is keyed by the repository's real path and holds `path`, `folderPath`, `key`, `rootCommits` and `remote` (plus `subpath`, `seenAt` and the move markers `movedTo`, `movedAt`, `declinedFor`, `contested`). No field names the globalStorage folder, so the file stays valid when copied as-is into another extension's folder. |
| `checkpoints/<hash(real path)>/` | `Checkpoints.init()` in `apps/vscode/src/checkpoints.ts` | Code checkpoints and their blobs |
| `speech-env/`, `speech-models/` | `LocalSpeech` in `apps/vscode/src/local-speech.ts` | Local speech engine and downloaded speech models (Whisper) |
| `voice-env/`, `voices/` | `NaturalVoice` in `apps/vscode/src/natural-voice.ts` | Natural reply voice engine and voices |
| `catchup/ledger.json` | `CatchupService` in `apps/vscode/src/catchup/service.ts` (`new LedgerStore(join(deps.storage, 'catchup'))`), `LedgerStore` in `apps/vscode/src/catchup/store.ts`; created by `catchupFor()` in `workspace.ts` with `storage: this.base.workStorage ?? this.base.storage`, so it is under globalStorage by default | The Catch-up ledger: one ledger for all followed projects, not one per workspace. Catch-up also reads the chat archives (`archiveRoot: join(this.base.storage, 'chats')`) but keeps no copy of them. |
| `workspace-stores.move` (on disk the lock directory `workspace-stores.move.lock`) | `MOVE_LOCK` in `workspace-stores.ts`, taken by `moveStores()` | Transient lock, held only while a folder move copies stores. Like the other lock directories (`workspace-identities.json.lock`, `catchup/ledger.lock`) and temporary `*.tmp` files, it must never be exported or copied. |

Code outside the extension that hard-codes this folder name:

- `speechStorage()` in `apps/desktop/src/platform.ts`: the desktop app reuses `<appData>/Code/User/globalStorage/saycraft-local.saycraft-vscode` for speech and voice engines when the extension already downloaded them.
- `scripts/voice-note-check.ts` and `scripts/voice-reply-check.ts`: default `JARVIS_SPEECH_STORAGE` to `~/.config/Code/User/globalStorage/saycraft-local.saycraft-vscode`.
- `skills/project-catchup/scripts/install.py`: archive roots include `.../globalStorage/saycraft-local.saycraft-vscode/chats`.

**Not keyed on it.** Settings are already `jarvis.*` (`contributes.configuration`); `migrateSettings()` in `extension.ts` copied old `saycraft.*` settings once. The keybinding in `contributes.keybindings` references the command `jarvis.record`, not the extension ID. The shared Telegram connection directory `~/.jarvis/connections/telegram` (`LocalConnectionOwner` in `apps/vscode/src/connections/local-owner.ts`) and the checkpoint lock root `~/.cache/jarvis-checkpoint-locks` do not depend on the ID.

**Upgrade path.** A VSIX or Marketplace upgrade replaces an installed extension only when the ID matches. **Assumption:** a VSIX with a new ID installs as a second extension beside the old one; both would contribute and register the same `jarvis.*` commands and settings, so the old extension must be uninstalled first, and VS Code would keep the old globalStorage folder and secrets until it cleans up after the uninstall.

### 2. View container `saycraft` and view `saycraft.voice`

**Values.** `contributes.viewsContainers.secondarySidebar[0].id = "saycraft"` (title `Jarvis`) and `contributes.views.saycraft[0].id = "saycraft.voice"` (webview, name `Jarvis`) in `apps/vscode/package.json`. `extension.ts` registers the provider with `registerWebviewViewProvider('saycraft.voice', ...)` and opens it with `executeCommand('saycraft.voice.focus')` in `open()`.

**What is keyed on it.**

- **Assumption (VS Code behavior):** VS Code saves per view and view container ID where the user placed it (secondary sidebar, primary sidebar or panel, or moved into another container), whether it is visible or collapsed, its order among other views and its size. A new ID starts from the manifest default (`secondarySidebar`), so a user who moved Jarvis loses that placement.
- Generated commands: `saycraft.voice.focus` (used by `open()`) and `workbench.view.extension.saycraft` (opens the container). User keybindings or tasks that call either break on rename; the repository itself references only `saycraft.voice.focus`.
- `when` clauses: the manifest has none that name the view (`focusedView == saycraft.voice` or `activeViewlet` style clauses); user keybindings could have them.

### 3. State keys

`saycraft.*` keys still in use (all in `apps/vscode/src/panel.ts`):

| Key | Store | Meaning |
| --- | --- | --- |
| `saycraft.archive` | workspaceState | Last active chat archive ID, reopened at start |
| `saycraft.agent` | workspaceState | Selected agent (default `claude`) |
| `saycraft.subagents` | workspaceState | Subagent mode (default `auto`) |
| `saycraft.conversation.<agent>` | workspaceState | Remembered provider conversation per agent (`memoryKey`) |
| `saycraft.mode` | globalState | Ask or auto mode (default `ask`) |
| `saycraft.autoSend` | globalState | Send transcripts without review (default `true`) |

Pane scoping (`chatScope()` in `apps/vscode/src/workspace.ts`): the pane `main` reads and writes these keys unprefixed, "so existing installations reopen as before". Every other pane prefixes them as `jarvis.pane.<id>.saycraft.archive` and so on, in both workspaceState and globalState. Routine sessions keep their own copies inside the Telegram state file (`routineSession` in `connections/vscode.ts`), not in VS Code state.

`jarvis.*` keys that are already Jarvis:

| Key | Store | Defined in |
| --- | --- | --- |
| `jarvis.openChats` | workspaceState | `STATE` in `workspace.ts`: chat pane layout (ids, active, split) |
| `jarvis.pane.<id>.settings` and `jarvis.pane.<id>.*` | workspaceState, globalState | `chatScope()` in `workspace.ts` |
| `jarvis.lastCheckpoint` | workspaceState (per pane scope) | `panel.ts` |
| `jarvis.catchup.resume` | globalState | `RESUME` in `workspace.ts` |
| `jarvis.migrated.v2` | globalState and workspaceState | `migrateSettings()` in `extension.ts` |

Related compatibility surfaces:

- Command aliases `saycraft.open`, `saycraft.record`, `saycraft.askSelection`, `saycraft.attachFile`, `saycraft.newConversation`, `saycraft.pickConversation`, `saycraft.setVoiceKey`, registered at the end of `activate()` in `extension.ts`, each forwarding to its `jarvis.*` command. `scripts/vscode-smoke.cjs` asserts them. They are not in `contributes.commands`, so they do not appear in the Command Palette; they keep user keybindings and integrations working.
- Legacy settings section `saycraft` read once by `migrateSettings()`; `scripts/vscode-test.mjs` seeds `saycraft.*` settings to test it.
- `SAYCRAFT_*` environment fallbacks beside the `JARVIS_*` names: `SAYCRAFT_CHROME_PATH` (`scripts/ui-test.ts`, `scripts/workspace-ui-test.ts`, `scripts/desktop-icon.mjs`), `SAYCRAFT_CODE_PATH` (`scripts/vscode-test.mjs`), `SAYCRAFT_EVAL_SPEECH_KEY` and `SAYCRAFT_EVAL_TRANSCRIPTION_MODEL` (`evals/audio.ts`). These are developer conveniences, not installed data.

### 4. Desktop application ID `dev.saycraft.jarvis`

**Value and definitions.**

- `build.appId: "dev.saycraft.jarvis"` in `apps/desktop/package.json`.
- `app.setAppUserModelId('dev.saycraft.jarvis')` on Windows, near the end of `apps/desktop/src/main.ts`.
- Linux autostart file `<appData>/autostart/dev.saycraft.jarvis.desktop`, written or removed by `linuxStartup()` (`apps/desktop/src/startup.ts`) from `configureStartup()` in `main.ts` when **Start at login** changes, and at launch when it is on.

**What is keyed on it.**

- **Windows taskbar and notifications.** The AppUserModelID groups windows, identifies pinned taskbar items and Start menu shortcuts, and attributes toast notifications. **Assumption:** electron-builder writes the same ID into the NSIS shortcuts, so pins and notification settings follow the ID; a new ID leaves old pins pointing at an identity the app no longer uses.
- **Windows installer upgrade identity.** Fact from the installed toolchain: `node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js` sets `guid = options.guid || UUID.v5(appInfo.id, ELECTRON_BUILDER_NS_UUID)`, and the build sets no `nsis.guid`. The current GUID is `48f793e5-8f8b-5bce-b839-7c102e59c3d3` (computed with the same function), used for the uninstall registry key `Software\Microsoft\Windows\CurrentVersion\Uninstall\<guid>`. **Assumption:** the installer finds and replaces the previous version through that key, so a new appId installs Jarvis a second time beside the old one instead of upgrading it.
- **Linux autostart.** The file name is the only Linux use. Renaming it leaves the old file in place; the single-instance lock (`app.requestSingleInstanceLock()` in `main.ts`) stops a second instance, but the stale entry would keep starting Jarvis after the user turned **Start at login** off.
- **macOS bundle identifier.** `appInfo.macBundleIdentifier` in `app-builder-lib/out/appInfo.js` derives it from appId. The build has no `mac` target, so no macOS bundle ships today; the ID would apply if one were added.

**What does not depend on it.**

- **userData.** `main.ts` never calls `app.setName`; it overrides userData only with `JARVIS_USER_DATA` or `--jarvis-profile=`. Otherwise Electron uses `<appData>/<app name>`, and **Assumption (Electron behavior):** the app name comes from `productName: "Jarvis"` in `apps/desktop/package.json`, not from appId. `settings.json`, `state.json`, `secrets.json`, `remote.log` and the `speech` fallback live there (`main.ts`, `platform.ts`, `remote/controller.ts`).
- **Desktop secret storage.** `DesktopSecrets` in `apps/desktop/src/platform.ts` stores values in `<userData>/secrets.json`, each encrypted with Electron `safeStorage`. **Assumption:** the safeStorage key is held by the OS keyring (Linux libsecret or KWallet, Windows DPAPI per user) under the app name, not the appId. Renaming appId alone therefore keeps desktop secrets readable; renaming `productName` would not.
- Linux `.deb` and AppImage names use `executableName: "jarvis"` and `artifactName`, not appId.

## Relation to the J2 folder move

None of these identifiers is path-keyed, so moving `~/Desktop/Personal/Saycraft` to another folder does not change them, and secrets, globalState, speech models and the desktop identity survive the move unchanged. The one exception is VS Code workspaceState, which VS Code keys by the folder URI (**Assumption** on the exact workspace storage hash). After a move, `jarvis.openChats` is rebuilt by `restoreOpenChats()` (`workspace.ts`) for the panes whose work records `moveStores()` copied; every other workspaceState key (`saycraft.archive`, `saycraft.agent`, `saycraft.subagents`, `saycraft.conversation.<agent>`, `jarvis.pane.<id>.*`, `jarvis.lastCheckpoint`) starts empty at the new path. Chats still open from their copied archives; the last active chat, agent choice and per-pane settings return to defaults.

Separately, Code checkpoints in `checkpoints/<sha256(real path)>/` in globalStorage are deliberately not moved: `moveStores()` does not copy them, and `Checkpoints.load()` checks each record's `root` against the current real path, refusing review or restore from another folder. The old checkpoints stay at the old path and the new location's list starts empty; see [recovery after a project folder move](../guides/recovery.md#after-you-move-a-project-folder) for how to use or remove them.

## What a rename would detach

One row per identifier group from the inventory. "Detached" means the data or setting stays on disk under the old identifier but the renamed build no longer finds it. Nothing is deleted by a rename itself.

| Identifier | Secret storage | Chat archives and work records | Speech models | Layout and per-pane state | Autostart and OS integration | Upgrade path |
| --- | --- | --- | --- | --- | --- | --- |
| VS Code package ID `saycraft-local.saycraft-vscode` | **Detached**: SecretStorage is scoped to the extension ID, so the voice key (`speech.openai`) and Telegram token (`remote.telegram`) are unreachable | **Detached**: `chats/`, `work/`, `telegram-*.json`, `workspace-identities.json`, `checkpoints/` and `catchup/` live in the globalStorage folder named after the ID | **Detached** for the extension (`speech-models/`, `speech-env/`, `voices/`, `voice-env/` are in the same folder); the desktop app keeps finding them through `speechStorage()` only while the old folder exists | **Detached**: globalState and workspaceState are scoped to the extension ID, so `jarvis.openChats`, `jarvis.pane.<id>.*` and every `saycraft.*` key start empty; status bar visibility is lost (**Assumption**) | **Not affected**: the extension registers no autostart; user keybindings call `jarvis.*` commands, not the ID | **Detached**: a VSIX or Marketplace update replaces only the same ID, so the new ID installs beside the old one |
| View container `saycraft` and view `saycraft.voice` | Not affected: secrets are keyed by extension ID, not view ID | Not affected: files on disk | Not affected | **Detached** for layout: saved placement, visibility, order and size of the view (**Assumption** on VS Code behavior). Not affected for per-pane state: Mementos are not keyed by view ID | **Detached** for user keybindings or tasks that call `saycraft.voice.focus` or `workbench.view.extension.saycraft`; no OS integration | Not affected: same extension ID, normal update |
| State keys `saycraft.archive`, `saycraft.agent`, `saycraft.subagents`, `saycraft.conversation.<agent>`, `saycraft.mode`, `saycraft.autoSend` and their `jarvis.pane.<id>.` copies | Not affected: secrets use `speech.openai` and `remote.telegram`, not these keys | Not affected for the files; without dual-read the pointer to the last active chat (`saycraft.archive`) and the remembered provider conversation (`saycraft.conversation.<agent>`) are lost, so the archive still exists but is not reopened or resumed | Not affected | **Detached** without dual-read: agent choice, subagent mode, ask or auto mode and auto send return to defaults. **Not affected** with dual-read | Not affected | Not affected: same extension, in-place update |
| Command aliases `saycraft.*` and `SAYCRAFT_*` environment fallbacks | Not affected | Not affected | Not affected | Not affected | **Detached** only for user keybindings, tasks or scripts that still call the old names | Not affected |
| Desktop appId `dev.saycraft.jarvis` | Not affected: `secrets.json` lives in userData, which is named from `productName` (**Assumption** on Electron and safeStorage behavior, see the inventory) | Not affected: desktop `state.json` and `settings.json` are in userData; chat archives are the VS Code extension's | Not affected: `speechStorage()` uses the VS Code folder or `<userData>/speech` | Not affected: window and pane state are in userData | **Detached**: Linux autostart file `dev.saycraft.jarvis.desktop`; Windows taskbar pins, Start menu shortcut identity, notification settings and the login item (**Assumption:** Electron names the Windows `Run` registry value after the AppUserModelID by default); macOS bundle ID if a mac target is added | **Detached on Windows**: the NSIS GUID is derived from appId, so a new appId installs a second Jarvis. Not affected on Linux (`.deb` and AppImage names come from `executableName` and `artifactName`) |

## Export and import path

### VS Code package ID

Fact that drives the design: an extension has no API to read another extension's SecretStorage, globalState or workspaceState. The new ID can only see what the old ID hands over, or what it can read as plain files on disk.

There are two ways to carry data over:

1. **Bridge release plus import (complete, more work).**
   - Ship a last release under `saycraft-local.saycraft-vscode` whose manifest contributes only an export command and no views, settings or `jarvis.*` commands, so it can stay installed next to the new ID without conflicts.
   - The export command writes one file containing globalState, the workspaceState of the folder that is open, and the list of stores (`chats/<hash>`, `work/<hash>`, `checkpoints/<hash>`, `telegram-*.json`, `catchup/` and `workspace-identities.json`). The list excludes the transient move lock `workspace-stores.move` (`workspace-stores.move.lock` on disk), the other `*.lock` directories and `*.tmp` files. The identity index must be carried over: the J2 move offer (`findMovedStore()` in `workspace-stores.ts`) reads only this index, so without it a folder moved after the migration is not offered its chats, work records and Telegram connection. Secrets go into that file only after an explicit consent prompt that names each secret, the file is created with mode `0600` (private to the user), and the import deletes it as soon as the secrets are stored in the new SecretStorage.
   - workspaceState is per folder: the bridge can export it only for folders the user opens while the bridge is installed. Folders never reopened lose their per-pane state (the archives themselves are still copied).
   - The new ID offers an import command, and runs it once on first activation if it finds the export file: it copies the listed stores (including `catchup/ledger.json` and `workspace-identities.json`, the index as-is since its entries are keyed by repository real paths) from the sibling folder `../saycraft-local.saycraft-vscode/`, writes the state keys, stores the secrets, then sets a `jarvis.migrated.packageId` flag.
2. **One-time file import only (simpler, partial).**
   - The new ID reads `../saycraft-local.saycraft-vscode/` from disk on first activation and copies the same set of stores as option 1 (`chats/<hash>`, `work/<hash>`, `checkpoints/<hash>`, `telegram-*.json`, `catchup/` and `workspace-identities.json`), skipping `workspace-stores.move.lock`, the other `*.lock` directories and `*.tmp` files. It cannot read secrets (they are not plain files), and it should not read VS Code's internal state database for globalState or workspaceState (**Assumption:** possible but undocumented and fragile).
   - The user re-enters the voice key and the Telegram token, and agent choice, modes and pane layout return to defaults. Chats, work records, checkpoints, the Catch-up ledger and the identity index survive, so a folder moved after the import is still offered its stores.

Speech models: **copy or link versus re-download.** The `speech-models/`, `speech-env/`, `voices/` and `voice-env/` folders are large (**Assumption:** hundreds of megabytes). Options, in order of preference:
- Leave them where they are and have the new ID, `speechStorage()` in `apps/desktop/src/platform.ts`, `scripts/voice-note-check.ts` and `scripts/voice-reply-check.ts` look in both folder names, new first. No copy, no download, but the old folder must not be removed.
- Move or hard link them into the new folder on import (same file system, instant, no extra disk). A Python virtual environment in `speech-env/` or `voice-env/` may contain absolute paths (**Assumption**), so moving it can break it; models can move, environments are safer rebuilt.
- Re-download on first use: no migration code, but costs bandwidth and time and needs network access.

Parallel install, uninstall order and rollback:
- Keep both IDs installed only while the old one is the export-only bridge. Two full builds side by side register the same `jarvis.*` commands, settings and keybinding and conflict.
- Order: update to the bridge release, run export in each folder that matters, install the new ID (it imports), check chats, Telegram and speech, then uninstall the old ID.
- The import copies and never moves or deletes the old folder or the old SecretStorage, so **rollback** is: uninstall the new ID, reinstall the last full release under the old ID, and its data is still there (minus anything created after the switch). **Assumption:** VS Code may remove an uninstalled extension's globalStorage folder at some point, so the old folder is only guaranteed until the old ID is uninstalled; rollback after that needs a reverse export.
- `skills/project-catchup/scripts/install.py` and the catch-up docs must list both archive roots during the transition.

### View IDs

No export is possible: VS Code has no API to read or move a user's saved view placement. The cost is that each user who moved the Jarvis view rearranges it once; everyone else sees it in the manifest default (secondary sidebar). To update with the rename:
- `contributes.viewsContainers.secondarySidebar[0].id` and `contributes.views.<container>` in `apps/vscode/package.json`.
- `registerWebviewViewProvider('saycraft.voice', ...)` and `executeCommand('saycraft.voice.focus')` in `apps/vscode/src/extension.ts`.
- `when` contexts: the manifest has none that name the view; the two `when` clauses it has (`!terminalFocus`, `editorHasSelection && resourceScheme == file`) are unaffected. User keybindings using `focusedView == saycraft.voice`, `saycraft.voice.focus` or `workbench.view.extension.saycraft` must be edited by the user; release notes should say so.
- The `jarvis.record` keybinding and the `saycraft.*` command aliases do not reference the view ID and need no change.

### State keys

No export is needed: the extension ID stays the same, so the old values remain readable. Use **dual-read**, new key first and old key as fallback:
- Wrap the Memento in `chatScope()` (`apps/vscode/src/workspace.ts`), the one place every pane reads state through, so `get(key)` returns `jarvis.<name>` if set, otherwise `saycraft.<name>`, for both the `main` pane (unprefixed) and other panes (`jarvis.pane.<id>.` prefix).
- Writes go to the new key. For one release also write the old key (dual-write) so a rollback to the previous version sees current values; after that, writes go to the new key only and the old keys are left untouched.
- workspaceState migrates folder by folder as each is opened, which dual-read handles without a sweep.

Tests that would cover it, run with `node --import tsx --test <file>`:
- `apps/vscode/src/workspace.test.ts`: new key wins over old; old key is returned when the new one is unset; writes land on the new key (and the old one during the dual-write release); same for a non-`main` pane prefix; the existing pane isolation test (`saycraft.agent` set on the base is not seen by a second pane) keeps passing.
- `apps/vscode/src/panel.test.ts`: the existing `saycraft.subagents` assertion moves to the new key, plus one case seeded with only the old key that still restores the agent, mode and last archive.

### Desktop appId

No data export is needed for userData (see below); the cost is OS integration:
- **Windows:** a new appId gives a new NSIS GUID, so the installer treats it as a separate app. The old Jarvis must be uninstalled (or the new installer must run the old uninstaller), taskbar pins and Start menu pins point at the old identity, and per-app notification settings are lost. Pinning `nsis.guid` to the current value `48f793e5-8f8b-5bce-b839-7c102e59c3d3` keeps the upgrade path. The login item needs a one-time cleanup: call `app.setLoginItemSettings({ openAtLogin: false, name: 'dev.saycraft.jarvis' })` once, then register under the new name (**Assumption** on the default value name).
- **Linux:** a rename-on-start migration in `configureStartup()`: if `<appData>/autostart/dev.saycraft.jarvis.desktop` exists and its content is one `startupEntry()` would write (so a user's own file is never touched), write the new file with the same enabled state and remove the old one. Without it, turning **Start at login** off would leave the old file starting Jarvis.
- **macOS:** no mac target ships, so nothing changes today. If one is added later, choose the final bundle ID before the first mac release, because changing it afterwards resets macOS permissions (microphone, notifications) and preferences for the app.
- **userData survives:** it is named from `productName: "Jarvis"`, not appId (**Assumption** on Electron behavior, consistent with `main.ts` never calling `app.setName`). Desktop secrets, settings, state and the speech fallback stay readable as long as `productName` is unchanged.

## Cost

Counts come from these greps, run from the repository root excluding `node_modules`, `.git`, `dist`, `out`, `.tmp` and `release`, and excluding this file:

```bash
X='--exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist --exclude-dir=out --exclude-dir=.tmp --exclude-dir=release'
grep -rln $X -e 'saycraft-local' -e 'saycraft-vscode' .                       # package ID: 11 files
grep -rlnE $X "'saycraft\.voice|\"saycraft\.voice|workbench\.view\.extension\.saycraft|viewsContainers" .   # view IDs: 2 files
grep -rlnE $X "saycraft\.(archive|agent|subagents|conversation|mode|autoSend)" .   # state keys: 3 files
grep -o "saycraft\.[a-zA-Z]*" apps/vscode/src/panel.ts | wc -l                # 13 key uses in panel.ts
grep -rln $X -e 'dev.saycraft.jarvis' .                                       # desktop appId: 3 files
```

Sizes are estimates (**Assumption**): S is under a day, M is one to three days, L is more, each including tests and a manual upgrade check on a real profile.

| Identifier | Files and tests touched | Size | User-visible effects | Risk | Revertible |
| --- | --- | --- | --- | --- | --- |
| VS Code package ID | 7 code files from the grep (`apps/vscode/package.json`, `package-lock.json`, `scripts/vscode-smoke.cjs`, `apps/desktop/src/platform.ts`, `scripts/voice-note-check.ts`, `scripts/voice-reply-check.ts`, `skills/project-catchup/scripts/install.py`) and 4 docs (`apps/vscode/README.md`, `docs/guides/project-catchup.md`, `docs/verification/catch-up.md`, `docs/verification/jobs-missions.md`); plus new export and import code in `apps/vscode/src` with its own test file (it must cover copying `catchup/ledger.json` and `workspace-identities.json`, skipping the lock directories, and that a folder moved after the import is still offered its chats, work records and Telegram connection by `findMovedStore()`), a bridge manifest and release, and a speech storage lookup test | L | Install a bridge, run export per folder, install the new extension, uninstall the old one; possibly re-enter secrets; view placement resets; a period with two archive roots | High: secrets pass through a file; folders not reopened during the bridge lose per-pane state; two full installs conflict; the old folder can be removed by VS Code after uninstall | Yes while the old ID and its folder are kept (import copies, never moves); harder after the old ID is uninstalled |
| View IDs | 2 files (`apps/vscode/package.json`, `apps/vscode/src/extension.ts`); tests: `scripts/vscode-smoke.cjs` opens the view through `saycraft.open`, no test change expected beyond a manual check | S | The Jarvis view returns to the secondary sidebar once; user keybindings to the old focus command stop working | Low: cosmetic, the user drags the view back | Yes, but reverting resets placement a second time |
| State keys | 3 files from the grep: `apps/vscode/src/panel.ts` (13 key uses), `apps/vscode/src/panel.test.ts`, `apps/vscode/src/workspace.test.ts` (6 key uses between them); plus `apps/vscode/src/workspace.ts` for the dual-read wrapper in `chatScope()` | S | None if dual-read works; a bug would reset agent, mode and last chat to defaults | Low: no data moves, old keys stay | Yes: old keys are never deleted, and the dual-write release keeps them current |
| Command aliases and `SAYCRAFT_*` fallbacks | `apps/vscode/src/extension.ts`, `scripts/vscode-smoke.cjs`, `scripts/vscode-test.mjs`, `scripts/ui-test.ts`, `scripts/workspace-ui-test.ts`, `scripts/desktop-icon.mjs`, `evals/audio.ts` (from the inventory) | S | Old keybindings and scripts that use the old names stop working | Low | Yes |
| Desktop appId | 3 files from the grep (`apps/desktop/package.json`, `apps/desktop/src/main.ts` at the autostart path and `setAppUserModelId`, `apps/vscode/README.md`); plus `apps/desktop/src/startup.ts` and `apps/desktop/src/startup.test.ts` for the Linux rename-on-start migration | S without Windows, M with a Windows upgrade test | Windows: re-pin, re-allow notifications, possibly uninstall a second Jarvis; Linux: none if the migration runs | Medium: a Windows installer mistake leaves two installs, and there is no Windows test machine in this repository's checks | Partly: the Linux file can be renamed back; Windows pins and notification settings are lost again on revert |

## Options for the owner

| Option | What changes | Trade-offs |
| --- | --- | --- |
| 1. Keep everything (the current default) | Nothing; the identifiers stay as documented compatibility names | No cost and no risk. The Saycraft name stays visible to anyone who looks at the extension ID, the globalStorage path, Windows app details or the Linux autostart file, and each new feature that adds a key must decide which prefix to use. |
| 2. Migrate only the internal state keys through dual-read | `saycraft.*` Memento keys become `jarvis.*`, read with fallback | Small, in place, revertible, testable with unit tests. Removes Saycraft from code that changes often (`panel.ts`), but changes nothing a user sees, so the benefit is code hygiene only. |
| 3. Migrate the view IDs | `saycraft` container and `saycraft.voice` view get Jarvis IDs | Two files, low risk, but every user who moved the view rearranges it once and custom keybindings break. Little benefit because the view title is already `Jarvis`. |
| 4. Full migration with export and import | Package ID, view IDs, state keys, aliases and desktop appId | Removes the old name everywhere, at L size and high risk: a bridge release, secrets through a file, per-folder state that can be missed, a Windows second install unless `nsis.guid` is pinned. Mostly invisible benefit, since the display name, commands and settings are already Jarvis. |

**Recommendation:** option 1 now, optionally with option 2 when `panel.ts` or `chatScope()` is next changed for another reason, because it is the only migration that is cheap, fully revertible and loses nothing. Do not rename the VS Code package ID or the desktop appId unless there is a concrete reason, such as publishing to the Marketplace under a new publisher; if that happens, plan option 4 around it and pin `nsis.guid` first.

The decision belongs to the owner. This document changes no identifier, manifest or source file, and nothing changes until the owner chooses an option.
