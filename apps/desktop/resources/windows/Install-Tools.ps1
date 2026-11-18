# Optional per-user tools for Jarvis. No sign-in, credential reads or model calls.
[CmdletBinding()]
param(
    [string]$ComponentsCsv = '',
    [string]$ToolsRoot = '',
    [switch]$PlanOnly,
    [switch]$AcceptPackageAgreements
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Setup-Helpers.ps1')
$catalog = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'tools.json') -Raw | ConvertFrom-Json
$requested = @($ComponentsCsv.Split(',') | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ } | Select-Object -Unique)
$known = @($catalog.components | ForEach-Object { $_.id })
foreach ($id in $requested) { if ($id -notin $known) { throw "Unknown Jarvis setup component: $id" } }
$selected = @($catalog.components | Where-Object { $_.id -in $requested })
$needsNode = @($selected | Where-Object { $_.method -in @('npm','node') }).Count -gt 0
if ($PlanOnly) {
    [pscustomobject]@{ components = @($selected | ForEach-Object { $_.id }); privateNode = $needsNode; accountSignIn = 'manual'; requiresPackageAgreements = @($selected | Where-Object method -eq 'winget').Count -gt 0 } | ConvertTo-Json -Compress
    return
}
if ($env:OS -ne 'Windows_NT') { throw 'Installation requires native Windows. Use -PlanOnly to inspect selections elsewhere.' }
if (!$requested.Count) { Write-Output 'No optional tools selected. Jarvis only.'; return }
if (!$ToolsRoot) { $ToolsRoot = Join-Path $env:LOCALAPPDATA 'Jarvis\tools' }
$ToolsRoot = [IO.Path]::GetFullPath($ToolsRoot)
if (@($selected | Where-Object method -eq 'winget').Count -and !$AcceptPackageAgreements) { throw 'Review the optional package/source agreements and explicitly accept them in setup before installation.' }
# No machine PATH, execution-policy or provider-account changes.
$env:Path = "$ToolsRoot;$(Join-Path $ToolsRoot 'node');$env:USERPROFILE\.local\bin;$env:APPDATA\npm;$env:LOCALAPPDATA\Programs\claude;$env:LOCALAPPDATA\OpenAI\Codex\bin;$env:LOCALAPPDATA\Programs\Python\Python312;$env:Path"
$results = [Collections.Generic.List[object]]::new()
New-Item -ItemType Directory -Path $ToolsRoot -Force | Out-Null
$work = Join-Path ([IO.Path]::GetTempPath()) ('jarvis-tools-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Install-PrivateNode {
    $node = Join-Path $ToolsRoot 'node\node.exe'
    $marker = Join-Path $ToolsRoot 'node\jarvis-runtime-version.txt'
    if ((Test-Path -LiteralPath $node) -and (Test-Path -LiteralPath $marker) -and ((Get-Content -LiteralPath $marker -Raw).Trim() -eq $catalog.node.version)) { return }
    $zip = Join-Path $work 'node.zip'
    Invoke-WebRequest -UseBasicParsing -Uri $catalog.node.url -OutFile $zip -TimeoutSec 300
    Assert-DownloadHash $zip $catalog.node.sha256
    Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $work 'node')
    $source = Join-Path $work ("node\node-v$($catalog.node.version)-win-x64")
    $target = Join-Path $ToolsRoot 'node'
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    Copy-Item -Path (Join-Path $source '*') -Destination $target -Recurse -Force
    Set-Content -LiteralPath $marker -Value $catalog.node.version
    Invoke-ToolProcess $node @('--version') 30
}
function Find-Existing([string]$Name) {
    # Ignore command aliases/functions; retain existing installations and versions.
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command -and !($Name -eq 'python' -and $command.Source -like '*\WindowsApps\*')) { return $command.Source }
    return $null
}
try {
    $nodeError = $null
    $needsNode = ('node' -in $requested) -or @($selected | Where-Object { $_.method -eq 'npm' -and !(Find-Existing $_.command) }).Count -gt 0
    if ($needsNode) {
        try { Install-PrivateNode } catch { $nodeError = $_.Exception.Message }
        if ('node' -notin $requested) {
            if ($nodeError) { $results.Add([pscustomobject]@{ component = 'node'; status = 'failed'; message = $nodeError }) }
            else { $results.Add([pscustomobject]@{ component = 'node'; status = 'installed' }) }
        }
    }
    foreach ($item in $selected) {
        try {
            if ($item.method -eq 'node') { if ($nodeError) { throw $nodeError }; $status = 'installed' }
            elseif (Find-Existing $item.command) { $status = 'existing' }
            elseif ($item.method -eq 'npm') {
                if ($nodeError) { throw $nodeError }
                $node = Join-Path $ToolsRoot 'node\node.exe'
                $npm = Join-Path $ToolsRoot 'node\node_modules\npm\bin\npm-cli.js'
                Invoke-ToolProcess $node @($npm,'install','--global','--prefix',$ToolsRoot,'--registry','https://registry.npmjs.org','--no-audit','--no-fund',"$($item.package)@$($item.version)")
                if (!(Test-Path -LiteralPath (Join-Path $ToolsRoot ($item.command + '.cmd')))) { throw 'npm completed without the expected command shim.' }
                $status = 'installed'
            }
            elseif ($item.method -eq 'native') {
                $script = Join-Path $work 'claude-install.ps1'
                Invoke-WebRequest -UseBasicParsing -Uri $item.url -OutFile $script -TimeoutSec 300
                Invoke-ToolProcess "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$script)
                if (!(Find-Existing $item.command)) { throw 'Claude installer finished but the CLI was not discovered. Open a new terminal and check the vendor install instructions.' }
                $status = 'installed'
            }
            elseif ($item.method -eq 'winget') {
                $winget = Find-Existing 'winget'
                if (!$winget) { throw 'WinGet is unavailable. Install Microsoft App Installer, or install this optional component manually.' }
                Invoke-ToolProcess $winget @('install','--id',$item.package,'--exact','--source','winget','--accept-package-agreements','--accept-source-agreements','--disable-interactivity')
                $status = 'installed'
            }
            $results.Add([pscustomobject]@{ component = $item.id; status = $status })
        } catch { $results.Add([pscustomobject]@{ component = $item.id; status = 'failed'; message = $_.Exception.Message }) }
    }
    $report = Join-Path $ToolsRoot 'setup-report.json'
    ConvertTo-Json -InputObject @($results.ToArray()) -Depth 4 | Set-Content -LiteralPath $report -Encoding UTF8
    $results | Format-Table component,status,message -AutoSize | Out-String | Write-Output
    Write-Output "Setup report: $report. Sign in to each selected provider from Jarvis Accounts. Existing installations and credentials were retained."
    if (@($results | Where-Object status -eq 'failed').Count) { throw 'One or more optional tools failed. Review setup-report.json and retry the selected components.' }
} finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
