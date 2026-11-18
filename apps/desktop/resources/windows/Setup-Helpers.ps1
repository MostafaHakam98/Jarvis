function Quote-Argument([string]$Value) {
    # Win32 argv quoting, without cmd.exe or Invoke-Expression.
    return '"' + [regex]::Replace([regex]::Replace($Value, '(\\*)"', '$1$1\"'), '(\\+)$', '$1$1') + '"'
}
function Invoke-ToolProcess([string]$File, [string[]]$Arguments, [int]$TimeoutSeconds = 900) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $File; $info.Arguments = (($Arguments | ForEach-Object { Quote-Argument $_ }) -join ' ')
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $info
    try {
        if (!$process.Start()) { throw 'Could not start the selected tool installer.' }
        if (!$process.WaitForExit($TimeoutSeconds * 1000)) {
            if ($env:OS -eq 'Windows_NT') { & "$env:SystemRoot\System32\taskkill.exe" /PID $process.Id /T /F | Out-Null } else { $process.Kill($true); $process.WaitForExit() }
            throw 'The selected tool installer timed out. Retry setup when the network is available.'
        }
        if ($process.ExitCode -ne 0) { throw "Selected tool installer exited with code $($process.ExitCode)." }
    } finally { $process.Dispose() }
}
function Assert-DownloadHash([string]$File, [string]$Expected) {
    if ($Expected -notmatch '^[a-fA-F0-9]{64}$' -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Expected.ToLowerInvariant()) { throw 'Download failed SHA-256 verification. Nothing was executed.' }
}
