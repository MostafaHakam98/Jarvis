!include nsDialogs.nsh
!include LogicLib.nsh
!ifndef BUILD_UNINSTALLER
Var JarvisSelectedTools
Var JarvisAgreements
Var JarvisClaude
Var JarvisCodex
Var JarvisGemini
Var JarvisNode
Var JarvisGit
Var JarvisPython
Var JarvisCode
Var JarvisConsent
Var JarvisSources
!endif

!macro customInstallMode
  ; Tools belong to the interactive user's profile, never an elevated all-users account.
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro JarvisToolBox variable x y width label
  ${NSD_CreateCheckbox} ${x} ${y}u ${width} 12u "${label}"
  Pop ${variable}
!macroend

!macro JarvisReadTool variable id
  ${NSD_GetState} ${variable} $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $JarvisSelectedTools "$JarvisSelectedTools${id},"
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  Page custom JarvisToolsPage JarvisToolsLeave
Function JarvisToolsPage
  ${If} ${Silent}
    Abort
  ${EndIf}
  ${If} ${isUpdated}
    Abort
  ${EndIf}
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Optional agent tools" "Choose the tools Jarvis should install for this Windows user."
  ${NSD_CreateLabel} 0 0 100% 24u "Existing CLIs are kept. Internet needed; sign in later. Extra packages may request Windows approval."
  Pop $0
  !insertmacro JarvisToolBox $JarvisClaude 0 30 48% "Claude Code (recommended)"
  !insertmacro JarvisToolBox $JarvisCodex 0 48 48% "Codex CLI (recommended)"
  !insertmacro JarvisToolBox $JarvisGemini 0 66 48% "Gemini CLI"
  !insertmacro JarvisToolBox $JarvisGit 52% 30 48% "Git for Windows / Bash"
  !insertmacro JarvisToolBox $JarvisPython 52% 48 48% "Python 3.12 (local voice)"
  !insertmacro JarvisToolBox $JarvisCode 52% 66 48% "Visual Studio Code"
  !insertmacro JarvisToolBox $JarvisNode 0 86 100% "Private Node.js 22 (automatic for Codex/Gemini)"
  ${NSD_SetState} $JarvisClaude ${BST_CHECKED}
  ${NSD_SetState} $JarvisCodex ${BST_CHECKED}
  ${NSD_CreateCheckbox} 0 102u 100% 24u "I accept the selected WinGet packages' source and license agreements (Git, Python, VS Code)."
  Pop $JarvisConsent
  ${NSD_CreateLabel} 0 129u 50% 12u "Uncheck all: Jarvis only."
  Pop $0
  ${NSD_CreateButton} 52% 126u 48% 14u "Sources and licenses"
  Pop $JarvisSources
  ${NSD_OnClick} $JarvisSources JarvisOpenSources
  nsDialogs::Show
FunctionEnd



Function JarvisOpenSources
  Pop $0
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=tool-sources.html "${BUILD_RESOURCES_DIR}\windows\tool-sources.html"
  ExecShell "open" "$PLUGINSDIR\tool-sources.html"
FunctionEnd

Function JarvisToolsLeave
  StrCpy $JarvisSelectedTools ""
  StrCpy $JarvisAgreements ""
  !insertmacro JarvisReadTool $JarvisClaude "claude"
  !insertmacro JarvisReadTool $JarvisCodex "codex"
  !insertmacro JarvisReadTool $JarvisGemini "gemini"
  !insertmacro JarvisReadTool $JarvisNode "node"
  !insertmacro JarvisReadTool $JarvisGit "git"
  !insertmacro JarvisReadTool $JarvisPython "python"
  !insertmacro JarvisReadTool $JarvisCode "vscode"
  ${NSD_GetState} $JarvisConsent $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $JarvisAgreements "-AcceptPackageAgreements"
  ${Else}
    ${NSD_GetState} $JarvisGit $0
    ${NSD_GetState} $JarvisPython $1
    ${NSD_GetState} $JarvisCode $2
    ${If} $0 == ${BST_CHECKED}
    ${OrIf} $1 == ${BST_CHECKED}
    ${OrIf} $2 == ${BST_CHECKED}
      MessageBox MB_OK|MB_ICONINFORMATION "Review the selected optional packages' license/source agreements and tick the agreement box, or deselect Git, Python and VS Code. Package details are linked in the Windows setup guide."
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd
!macroend

!macro customInstall
  ; Silent installs and app updates never implicitly install third-party tools.
  ${If} $JarvisSelectedTools != ""
    ${If} $installMode == "all"
      DetailPrint "Optional per-user tools skipped for an all-users installation. Run Install-Tools.ps1 from your regular account."
    ${Else}
      DetailPrint "Installing selected optional tools. This may take several minutes."
      ${If} ${RunningX64}
        StrCpy $R0 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
      ${Else}
        StrCpy $R0 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
      ${EndIf}
      nsExec::ExecToLog '"$R0" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\setup\Install-Tools.ps1" -ComponentsCsv "$JarvisSelectedTools" $JarvisAgreements'
      Pop $0
      ${If} $0 != 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "Jarvis is installed, but optional tool setup needs attention. Check %LOCALAPPDATA%\Jarvis\tools\setup-report.json, then retry Install-Tools.ps1 from the app's resources\setup folder. Provider sign-in is still required."
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
