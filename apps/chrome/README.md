# Jarvis in Chrome

Jarvis in Chrome's side panel: the same chat workspace as the desktop app and the VS Code panel (Claude Code, Codex and Antigravity, approvals, questions, plans, several chats, history, settings), next to the page you are reading.

Status: first version, Linux only, loaded as an unpacked extension.

## How it works

```
 side panel (extension page)      service worker             native messaging host (Node)            your installed CLIs
 ───────────────────────────      ──────────────             ─────────────────────────────           ───────────────────
 the shared Jarvis view     ◄──►  holds the one       ◄──►   ChatWorkspace → JarvisPanel → Chat ──►  claude, codex, agy
 (webview.js, page/pane            native port; relays        (apps/chrome/src/host.ts)
  bridges)                         to the attached page       stdin/stdout, no network listener
```

- **The view** is the bundle the other hosts use (`apps/vscode/dist/webview.js`). `page.js` gives it the same small API the desktop preload provides. Extension pages may not run inline scripts, so chat panes load their scripts from the extension (`pane.js`, the `bridge` option of `renderWorkspace`) instead of inlining them.
- **The service worker** owns the connection to the host, so chats keep working while the side panel is closed. Chrome keeps the service worker alive while it holds the native port. One Jarvis page is connected at a time; a newer one takes over and the older one shows **Use Jarvis here**.
- **The host** is started by Chrome over [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). Only this extension may start it (its id is fixed by the manifest `key`: `dipjcnlmbhmecpnpbpkeoejmcanlhfml`). It opens no port. It implements the same `Platform` interface as the desktop app, without Electron, and keeps its own profile in `~/.local/share/jarvis-chrome` (override: `JARVIS_CHROME_DATA`). Messages over Chrome's 1 MB host limit are sent in pieces and joined in the service worker.

## Install

Requirements: Node.js 22+, Chrome or Chromium 116+, and at least one signed-in agent CLI (`claude`, `codex` or `agy`).

```bash
npm ci
npm run build                 # builds apps/chrome/dist/extension and apps/chrome/dist/host
npm run chrome:install-host   # registers the host for Chrome and Chromium profiles that exist
```

Then open `chrome://extensions`, switch on **Developer mode**, choose **Load unpacked** and select `apps/chrome/dist/extension`. Click the Jarvis toolbar button to open the side panel. To use the whole tab instead, open `chrome-extension://dipjcnlmbhmecpnpbpkeoejmcanlhfml/panel.html`.

The installer writes a launcher to `~/.local/share/jarvis-chrome/bin/` that runs the built host with the Node you installed it with, and `NativeMessagingHosts/dev.saycraft.jarvis.json` in each browser profile folder. A rebuild needs no reinstall; reload the extension in `chrome://extensions` after a rebuild. `node scripts/install-chrome-host.mjs --profile-dir DIR` registers one browser user-data folder only; `--uninstall` removes the manifests and the launcher (chat data stays).

If the panel says **Jarvis cannot reach its host**, run `npm run chrome:install-host` again, then **Try again**.

## Use

- **Open folder** opens a folder browser in the panel: the first row opens the folder shown, `..` goes up, `~` goes home, and typing filters subfolders. Jarvis remembers the last folder.
- **Attach** images and text files by dropping or pasting them into the message box. **Export** saves to `~/Downloads` without overwriting a file.
- Chats, settings, models, accounts, modes, prompt enhancement and Catch-up are the shared workspace, as in the desktop app. Catch-up follows a folder with the same folder browser. Verified in Chrome so far: the panel, settings, the folder browser and a real Claude turn (see below).

## Not in Chrome yet

- **Autopilot, routines, missions, Away mode and the Telegram remote.** They need a host that outlives the browser page and owns the Telegram connection, so they stay in the desktop app, VS Code and the executor; their buttons and settings are hidden here.
- **Saving keys.** The host has no keyring without Electron. An OpenAI voice key comes from `OPENAI_API_KEY` in Chrome's environment only; local speech needs no key.
- **Opening local files** an agent links to, **importing chat files** from disk, and **desktop notifications**.
- **Windows and macOS.** The host itself is portable; the installer writes Linux paths only.
- **Voice** is untested in Chrome. Chrome does not show microphone permission prompts in side panels, so recording in the page may need the whole-tab page.
- **Several Chrome profiles** share one data folder, so only one runs Jarvis at a time; set `JARVIS_CHROME_DATA` per profile to use both.

## Develop and verify

```bash
npm test                      # includes apps/chrome/src/*.test.ts (framing, chunking, folder browser, host)
npm run test:chrome           # loads the extension in Chromium with a throwaway profile; screenshots in .tmp/chrome/
JARVIS_CHROME_LIVE=1 npm run test:chrome   # also one real Claude turn (uses a little of your plan)
```

Google Chrome 137 and later ignore `--load-extension`, so `test:chrome` uses Playwright's Chromium, or the Chromium build named by `JARVIS_EXTENSION_CHROME_PATH`. Host errors go to stderr, which Chrome writes to its own log when started from a terminal.
