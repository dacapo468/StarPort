param(
    [string]$Repository,
    [int]$Port = 45330,
    [switch]$NoScreenshot,
    [string]$ReleaseDirectory,
    [string]$CandidateVersion,
    [string]$PrivateMarkers
)
$ErrorActionPreference = 'Stop'
if (-not $Repository) { $Repository = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path }
$Repository = (Resolve-Path $Repository).Path
if ($Port -le 3211 -or $Port -ge 65534) { throw 'Use an isolated port above 3211 with space for two following ports.' }

$release = if ($ReleaseDirectory) { (Resolve-Path $ReleaseDirectory).Path } else { Join-Path $Repository 'output\release' }
$drill = Join-Path $release ('windows-drill-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfff'))
$installation = Join-Path $drill 'install'
$data = Join-Path $drill 'data'
$fixture = Join-Path $drill 'fixture.json'
$workspace = Join-Path $drill 'synthetic-project'
$helper = Join-Path $Repository 'scripts\release\smoke.mjs'
$node = Join-Path $installation 'runtime\node.exe'
$launcher = Join-Path $installation 'scripts\launch.mjs'
$control = Join-Path $installation 'scripts\package-control.mjs'
$hostExe = Join-Path $installation 'StarPort.exe'
$group = 'StarPort release drill'
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) "$group\StarPort.lnk"
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{2210CAA7-3F6C-44F9-94EA-51E20F566D72}_is1'
$version1 = if ($CandidateVersion) { $CandidateVersion } else { '0.3.0-rc.1' }
$version2 = '0.3.0-rc.2'
$operation = 0
$aclDenied = $false
$owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$python = if ($CandidateVersion) { (Get-Command python.exe -ErrorAction Stop).Source }

function Require-FreePorts {
    foreach ($testPort in @($Port, ($Port + 1), ($Port + 2))) {
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $testPort)
        $listener.ExclusiveAddressUse = $true
        try { $listener.Start() } finally { $listener.Stop() }
    }
}
function Run-Node {
    & $node @args
    if ($LASTEXITCODE -ne 0) { throw "Bundled Node command exited $LASTEXITCODE." }
}
function Run-Installer($file, [string[]]$options) {
    $script:operation++
    $log = Join-Path $drill "inno-$script:operation.log"
    $command = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/LOG="{0}"' -f $log)) + $options
    $process = Start-Process -FilePath $file -ArgumentList $command -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Installer exited $($process.ExitCode). See $log" }
}
function Install-StarPort($version) {
    $file = Join-Path $release "dist\StarPort-$version-win-x64-setup.exe"
    Run-Installer $file @('/CURRENTUSER', ('/DIR="{0}"' -f $installation), ('/GROUP="{0}"' -f $group), '/TASKS=""', '/LANG=zh')
    if (-not (Test-Path $node)) { throw 'Installer did not install bundled Node.' }
    if (-not (Test-Path $menu)) { throw 'Installer did not register the Start menu shortcut.' }
}
function Uninstall-StarPort([switch]$Purge) {
    $uninstaller = Get-ChildItem -LiteralPath $installation -Filter 'unins*.exe' | Select-Object -First 1
    if (-not $uninstaller) { throw 'Expected an Inno uninstaller.' }
    $options = if ($Purge) { @('/PURGE') } else { @() }
    Run-Installer $uninstaller.FullName $options
    for ($attempt=0; $attempt -lt 100 -and (Test-Path $node); $attempt++) { Start-Sleep -Milliseconds 100 }
    if (Test-Path $node) { throw 'Uninstall left the bundled Node executable.' }
    if (Test-Path $menu) { throw 'Uninstall left the Start menu shortcut.' }
    if (Test-Path $registry) { throw 'Uninstall left the registry entry.' }
}
function Smoke($action, $version) {
    Run-Node $helper $action $version $fixture $workspace
}
function Open-NativeAndCapture {
    if ($NoScreenshot) { return }
    $savedArguments = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
    $savedDebugPort = $env:STARPORT_DRILL_CDP_PORT
    try {
        $env:STARPORT_DRILL_CDP_PORT = [string]($Port + 2)
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--mute-audio --remote-debugging-port=$env:STARPORT_DRILL_CDP_PORT --remote-debugging-address=127.0.0.1 --disable-background-networking"
        Start-Process -FilePath $hostExe -WorkingDirectory $installation
        Run-Node $helper capture-native $version1 (Join-Path $drill 'native-first-start.png')
        Write-Host 'Native window screenshot saved.'
    } catch { Write-Warning "Screenshot failed: $_" }
    finally {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $savedArguments
        $env:STARPORT_DRILL_CDP_PORT = $savedDebugPort
    }
}
function Release-ReadOnlyAcl {
    if ($script:aclDenied) {
        & icacls.exe $installation /remove:d $owner /Q
        if ($LASTEXITCODE -ne 0) { throw 'Could not remove the isolated write denial.' }
        $script:aclDenied = $false
    }
}
if ((Test-Path $registry) -or (Test-Path $menu)) { throw 'An installed Starport or a drill shortcut already exists.' }
Require-FreePorts
$defaultData = Join-Path $env:LOCALAPPDATA 'StarPort'
Write-Host "Default data directory exists: $(Test-Path -LiteralPath $defaultData). Drill data: $data"
New-Item -ItemType Directory -Path $drill | Out-Null
$savedPath = $env:PATH
$savedPort = $env:HARNESS_HUB_PORT
$savedData = $env:HARNESS_HUB_DATA
$savedMuteAlerts = $env:STARPORT_MUTE_ALERTS
$savedNpm = $env:npm_config_registry
$savedNetwork = @{}
foreach ($name in @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY')) {
    $savedNetwork[$name] = [Environment]::GetEnvironmentVariable($name)
}
try {
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
    $env:HARNESS_HUB_PORT = [string]$Port
    $env:HARNESS_HUB_DATA = $data
    $env:STARPORT_MUTE_ALERTS = '1'
    $env:npm_config_registry = 'http://127.0.0.1:1'
    $env:HTTP_PROXY = $env:HTTPS_PROXY = $env:ALL_PROXY = 'http://127.0.0.1:1'
    $env:NO_PROXY = '127.0.0.1,localhost'
    $env:NODE_USE_ENV_PROXY = '1'
    foreach ($command in @('node.exe', 'npm.cmd', 'git.exe', 'python.exe')) {
        if (Get-Command $command -ErrorAction SilentlyContinue) { throw "$command is still on PATH." }
    }

    Install-StarPort $version1
    if ($CandidateVersion) {
        $arguments = @((Join-Path $Repository 'scripts\release\public-snapshot.py'),
            '--inventory', (Join-Path $release 'windows-installed-files.json'))
        if ($PrivateMarkers) { $arguments += @('--private-markers', $PrivateMarkers) }
        & $python @arguments scan $installation --installed --inno-installed
        if ($LASTEXITCODE) { throw 'The installed candidate failed its content scan.' }
    }
    if (Test-Path (Join-Path $installation 'node_modules\@anthropic-ai')) { throw 'The package contains the Claude SDK.' }
    $nodeVersion = Run-Node --version
    if ($nodeVersion -ne 'v24.24.0') { throw "Wrong bundled Node version: $nodeVersion" }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    Run-Node $launcher --no-open
    Smoke quiet $version1
    Write-Host ('First start with bundled {0}: {1:F3} s.' -f $nodeVersion, $watch.Elapsed.TotalSeconds)
    $oldPid = (Get-Content (Join-Path $data 'server.json') -Raw | ConvertFrom-Json).pid
    Open-NativeAndCapture
    if ($CandidateVersion) {
        if (-not $NoScreenshot -and -not (Test-Path (Join-Path $drill 'native-first-start.png'))) { throw 'Native screenshot missing.' }
        Smoke seed $version1
        Uninstall-StarPort -Purge
        if (Test-Path $data) { throw 'Purge did not delete user data.' }
        Require-FreePorts
        Write-Host "Candidate drill passed. Evidence: $drill"
        return
    }
    Smoke seed $version1
    Smoke claude-failure $version1

    Set-Content -LiteralPath (Join-Path $data 'package-schema.json') -Encoding ascii -Value '{"schema":0}'
    Install-StarPort $version2
    if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) { throw 'Upgrade left the old server running.' }
    Run-Node $launcher --no-open
    Smoke quiet $version2
    Smoke verify $version2

    Run-Node $control stop
    & icacls.exe $installation /deny ('{0}:(OI)(CI)(WD,AD,WEA,WA,DC,DE)' -f $owner) /Q
    if ($LASTEXITCODE -ne 0) { throw 'Could not apply the isolated read-only ACL.' }
    $aclDenied = $true
    $denied = $false
    try { [IO.File]::WriteAllText((Join-Path $installation '.write-probe'), 'blocked') }
    catch { $denied = $true }
    if (-not $denied) { throw 'Write probe unexpectedly succeeded in the read-only installation.' }
    Run-Node $launcher --no-open
    Smoke quiet $version2
    Smoke verify $version2
    Run-Node $control stop
    Release-ReadOnlyAcl

    $backup = Get-ChildItem -LiteralPath (Join-Path $data 'backups') -Filter 'schema-0-to-1-*' -Directory | Select-Object -First 1
    if (-not $backup) { throw 'Upgrade failed to create the pre-migration backup.' }
    Run-Node $control restore-data $backup.FullName
    Run-Node $launcher --no-open
    Smoke quiet $version2
    Smoke verify $version2

    Uninstall-StarPort
    if (-not (Test-Path (Join-Path $data 'hub.sqlite'))) { throw 'Uninstall deleted user data.' }
    Install-StarPort $version2
    Run-Node $launcher --no-open
    Smoke quiet $version2
    Smoke verify $version2
    Uninstall-StarPort -Purge
    if (Test-Path $data) { throw 'Purge did not delete user data.' }
    Require-FreePorts
    foreach ($previous in Get-ChildItem -LiteralPath $drill -Directory -Filter 'data-previous-*') {
        if ($previous.Parent.FullName -ne $drill -or $previous.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'Unexpected path for the synthetic recovery data.'
        }
        Remove-Item -LiteralPath $previous.FullName -Recurse -Force
    }
    Write-Host "Windows drill passed. Evidence: $drill"
} finally {
    Release-ReadOnlyAcl
    if (Test-Path $node) {
        try { Run-Node $control stop; Uninstall-StarPort } catch { Write-Warning "Cleanup needs attention: $_" }
    }
    $env:PATH = $savedPath
    $env:HARNESS_HUB_PORT = $savedPort
    $env:HARNESS_HUB_DATA = $savedData
    $env:STARPORT_MUTE_ALERTS = $savedMuteAlerts
    $env:npm_config_registry = $savedNpm
    foreach ($name in $savedNetwork.Keys) { [Environment]::SetEnvironmentVariable($name, $savedNetwork[$name]) }
}
