# Wait for Starport to become idle and restart it gracefully.
param([int]$GraceSeconds = 0, [double]$MaxWaitMinutes = 0)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
$data = if ($env:HARNESS_HUB_DATA) { $env:HARNESS_HUB_DATA } else { Join-Path $root '.data' }
New-Item -ItemType Directory -Path $data -Force | Out-Null
$log = Join-Path $data 'restart.log'
function Write-Log([string]$Message) {
    Write-Host $Message
    Add-Content -LiteralPath $log -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
}

$idleArgs = @((Join-Path $PSScriptRoot 'restart-when-idle.mjs'), '--immediate', '--launch-if-stopped')
if ($MaxWaitMinutes -gt 0) {
    $idleArgs += '--max-wait-minutes', $MaxWaitMinutes.ToString([Globalization.CultureInfo]::InvariantCulture)
}
if ($GraceSeconds -gt 0) { Start-Sleep -Seconds $GraceSeconds }

# Windows PowerShell can surface redirected native stderr as error records.
$ErrorActionPreference = 'Continue'
& $node @idleArgs 2>&1 | ForEach-Object { Write-Log "$_" }
$exitCode = $LASTEXITCODE
exit $exitCode
