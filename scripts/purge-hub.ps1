# Checkpoint and VACUUM the database after Starport has stopped.
# Run this only AFTER deleting the conversations in the Starport UI.
param([int]$GraceSeconds = 0, [double]$MaxWaitMinutes = 0)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
$data = if ($env:HARNESS_HUB_DATA) { $env:HARNESS_HUB_DATA } else { Join-Path $root '.data' }
New-Item -ItemType Directory -Path $data -Force | Out-Null
$log = Join-Path $data 'purge.log'
function Write-Log([string]$Message) {
    Write-Host $Message
    Add-Content -LiteralPath $log -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
}

$idleArgs = @((Join-Path $PSScriptRoot 'restart-when-idle.mjs'), '--immediate', '--stop-only')
if ($MaxWaitMinutes -gt 0) {
    $idleArgs += '--max-wait-minutes', $MaxWaitMinutes.ToString([Globalization.CultureInfo]::InvariantCulture)
}
if ($GraceSeconds -gt 0) { Start-Sleep -Seconds $GraceSeconds }

# Windows PowerShell can surface redirected native stderr as error records.
$ErrorActionPreference = 'Continue'
& $node @idleArgs 2>&1 | ForEach-Object { Write-Log "$_" }
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) {
    Write-Log 'Database cleanup aborted. Starport shutdown could not be confirmed.'
    exit $exitCode
}

$configFile = Join-Path $data 'server.json'
if (Test-Path -LiteralPath $configFile) {
    $config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
    if ($config.port) { $env:HARNESS_HUB_PORT = [string]$config.port }
}

Write-Log 'Cleaning the database (checkpoint and VACUUM)...'
& $node (Join-Path $PSScriptRoot 'purge-db.mjs') (Join-Path $data 'hub.sqlite') 2>&1 | ForEach-Object { Write-Log "$_" }
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) { exit $exitCode }

Write-Log 'Starting Starport...'
& $node (Join-Path $PSScriptRoot 'launch.mjs') --no-open 2>&1 | ForEach-Object { Write-Log "$_" }
$exitCode = $LASTEXITCODE
if ($exitCode -eq 0) { Write-Log 'Database cleanup and startup completed.' }
exit $exitCode
