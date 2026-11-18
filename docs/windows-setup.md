# Windows setup and acceptance

The Windows x64 build of Jarvis 0.9.5 adds an optional-tools page to the desktop NSIS installer. The app does not contain provider accounts or pre-authenticated agents. Install the selected CLIs, then sign in separately from **Jarvis → Accounts**. The same installed CLIs are discoverable by the VS Code extension.

## Installer selections

| Checkbox | Default | What setup does |
| --- | --- | --- |
| Claude Code | Selected | Runs the official native Windows installer if Claude is not already discoverable. |
| Codex CLI | Selected | Installs `@openai/codex@0.170.0` in Jarvis's per-user npm prefix when absent. |
| Gemini CLI | Off | Installs `@google/gemini-cli@0.68.0` in that prefix when absent. |
| Private Node.js 22 | Off | Automatically included for a missing Codex/Gemini; can also be selected independently. |
| Git for Windows / Bash | Off | Uses WinGet `Git.Git`; useful for repositories and Claude's Bash tool. |
| Python 3.12 | Off | Uses WinGet `Python.Python.3.12`; needed for local speech unless compatible Python/uv already exists. |
| Visual Studio Code | Off | Uses WinGet `Microsoft.VisualStudioCode`; installs the editor, not the Jarvis extension. Install the VSIX separately. |

Use **Sources and licenses** on the installer page to review vendor links before accepting the optional package agreements. Uncheck everything for Jarvis only. Silent app installs and updater-triggered installs never implicitly bootstrap third-party tools. Git/Python/VS Code require the separate package/source agreement checkbox; WinGet or Windows may request approval/elevation. If WinGet is missing, setup explains that Microsoft App Installer or a manual installation is needed. It does not disable download integrity checks, change machine execution policy or automatically log in to any provider.

The private runtime is **Node 22.23.5, Windows x64**. Its fixed official ZIP is verified against the SHA-256 in the packaged `tools.json` before execution. npm uses pinned Codex/Gemini versions. Claude uses its vendor-maintained native installer and release behavior. Existing discoverable CLIs are retained rather than upgraded or uninstalled; they may therefore differ from the catalog versions. Keep them updated using their original installation method.

Private tools live in `%LOCALAPPDATA%\Jarvis\tools`, with Node in its `node` subfolder. Jarvis finds these without a terminal/PATH refresh and launches their npm shims with the private Node before trying a system runtime. Python discovery prefers real installed Python over Windows Store aliases. Existing global installs and account files are retained. Jarvis uninstallation does not remove independently installed tools, private tools or provider account data.

## Retry or inspect setup

Use the actual installation directory if you chose a custom location:

```powershell
$jarvisSetup = "$env:LOCALAPPDATA\Programs\Jarvis\resources\setup\Install-Tools.ps1"
& $jarvisSetup -ComponentsCsv 'claude,codex,gemini' -PlanOnly
& $jarvisSetup -ComponentsCsv 'claude,codex,gemini'
# Only after reviewing the optional package/source agreements:
& $jarvisSetup -ComponentsCsv 'python,git' -AcceptPackageAgreements
```

Unknown component IDs are rejected. Failures return a nonzero result and leave a report at `%LOCALAPPDATA%\Jarvis\tools\setup-report.json`; an independent existing tool remains usable. Re-run the chosen components after fixing the network/prerequisite problem. Installer processes and downloads have deadlines. An inaccessible report directory or an early agreement failure may stop before a report can be written. No API key is requested by this setup script.

The private prefix is not added permanently to your Windows PATH. Use Jarvis Accounts to sign in. To use these CLIs directly from a temporary PowerShell session:

```powershell
$env:Path = "$env:LOCALAPPDATA\Jarvis\tools\node;$env:LOCALAPPDATA\Jarvis\tools;$env:Path"
codex --version
codex
```

Provider subscriptions/access and browser/device authentication still need the user's own account. Installing a CLI does not establish model access. Native Windows and WSL keep separate installations and credentials.

## Build and independent verification

```bash
npm ci
npm run check
npm run test:windows-setup
node scripts/package-desktop.mjs --win --require-installer
node scripts/windows-package-check.mjs
```

The setup tests need Windows PowerShell or `pwsh`; set `JARVIS_POWERSHELL` for a portable executable. They do not install software or contact providers: they exercise plans, input validation, hash rejection, argv handling, timeouts, existing-install retention, agreement gating and offline/partial failure reports. Mocked install coordination is distinct from real Windows installation.

On Linux, the installer build requires Wine; a zip alone is insufficient. Wine execution is not native acceptance: this machine's attempted silent install stopped because Wine provides stub PowerShell and the installer could not perform its normal running-process check. `windows-package-check.mjs` compares all app and setup payloads against source and inspects executable versions, architecture and icons. These packages are unsigned.

GitHub's Windows job additionally installs selected CLIs on its disposable runner, checks their versions and a local Codex app-server handshake without a model turn, silently installs Jarvis and runs the installed UI smoke test. Remote execution/results remain pending until an authoritative repository is connected and its workflow actually runs. GitLab's supplied job covers Linux; it does not claim a Windows runner exists.

For a real disposable Windows account/VM:

```powershell
npm run test:windows-setup
& ./apps/desktop/resources/windows/Install-Tools.ps1 -ComponentsCsv 'claude,codex,gemini'
node --import tsx scripts/windows-cli-check.ts
& ./scripts/windows-release-smoke.ps1 -DisposableMachine
```

Do not run the NSIS installer smoke on a normal working account: installers write installation registry entries and may replace a previous Jarvis installation. The flag documents that a disposable machine/account is being used; it does not create a VM.

Native acceptance still requires clicking the setup selections, completing provider sign-in, running harmless real turns, microphone/playback, tray/close/reopen, Telegram pairing/handoff, Windows local ownership pipes, login startup and sleep/wake. CI UI/version tests and Wine checks cannot certify those hardware/account scenarios.

## Official installation references

The setup methods follow [Claude Code setup](https://code.claude.com/docs/en/setup), [OpenAI's Codex CLI installation instructions](https://learn.chatgpt.com/docs/cli), [Gemini CLI installation](https://geminicli.com/docs/get-started/installation/), [Node's official releases](https://nodejs.org/dist/), and [Microsoft's WinGet installation reference](https://learn.microsoft.com/en-us/windows/package-manager/winget/install). These are external tools with their own licenses, availability and update policies.
