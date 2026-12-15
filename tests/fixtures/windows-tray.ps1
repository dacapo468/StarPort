param($Exe, $Directory, $Node)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$assembly = [Reflection.Assembly]::LoadFrom($Exe)
$instance = [Reflection.BindingFlags]'Instance,NonPublic,Public'
$static = [Reflection.BindingFlags]'Static,NonPublic,Public'
$sessionType = $assembly.GetType('DesktopSession')
$windowType = $assembly.GetType('DesktopWindow')
$optionsType = $assembly.GetType('Options')
$restoreType = $assembly.GetType('WindowRestore')
$null = $assembly.GetType('Native').GetMethod('EnablePerMonitorDpi', $static).Invoke($null, @())
[Windows.Forms.Application]::EnableVisualStyles()

function Assert($value, $message) { if (!$value) { throw $message } }
function Call($target, $method, [object[]]$parameters = @()) {
    for ($i = 0; $i -lt $parameters.Length; $i++) {
        if ($null -ne $parameters[$i]) { $parameters[$i] = $parameters[$i].PSObject.BaseObject }
    }
    if ($null -eq $target) { throw "Missing target for $method" }
    $member = $target.GetType().GetMethod($method, $instance)
    if ($null -eq $member) { throw "Missing $method on $($target.GetType().FullName)" }
    return $member.Invoke($target, $parameters)
}
function Field($target, $field) {
    return $target.GetType().GetField($field, $instance).GetValue($target)
}
function New-Session {
    return [Activator]::CreateInstance($sessionType, $instance, $null, @($options), $null)
}
function New-Window($session, $opener, $restore) {
    $window = [Activator]::CreateInstance($windowType, $instance, $null, @($options, $opener, $session, $restore), $null)
    $null = Call $session Track @($window)
    $window.Show()
    [Windows.Forms.Application]::DoEvents()
    return ,$window
}
function Snapshot($window, $parent) {
    return Call $window CaptureRestore @([int]$parent)
}
function Instance($path, $port) {
    return $sessionType.GetMethod('InstanceName', $static).Invoke($null, @($path.PSObject.BaseObject, [int]$port))
}

# No network connection is made. This fixture drives the WinForms forms and menu on an STA.
$port = 56429
$profile = Join-Path $Directory 'profile'
$options = $optionsType.GetMethod('Parse', $static).Invoke($null, (, [string[]]@(
    '--url', "http://127.0.0.1:$port", '--user-data-dir', $profile, '--desktop-root', $Directory, '--desktop-node', $Node
)))
Assert ((Instance $Directory $port) -ne (Instance $Directory ($port + 1))) 'Port must scope instance ownership'
Assert ((Instance $Directory $port) -ne (Instance (Join-Path $Directory 'other') $port)) 'Profile must scope instance ownership'

$session = New-Session
try {
    Call $session CreateTray
    Call $session SetLanguage @('en')
    Assert ((Field $session openItem).Font.Bold) 'Open StarPort must be bold'
    Assert (!(Field $session statusItem).Enabled) 'Tray status must be disabled'
    Assert ((Field $session forceItem).Text -eq 'Force restart') 'Force restart must be localized'
    $menu = Field $session menu
    Assert ((Field $session themeName) -eq 'sea') 'Tray theme must default to Azure (sea)'
    $seenSurfaces = [Collections.Generic.HashSet[string]]::new()
    foreach ($theme in @('sea', 'port', 'deep-space', 'light')) {
        Call $session SetTheme @($theme)
        Assert ((Field $session themeName) -eq $theme) "Tray theme must switch to $theme"
        $null = $seenSurfaces.Add("$($menu.BackColor.R),$($menu.BackColor.G),$($menu.BackColor.B)")
    }
    Assert ($seenSurfaces.Count -eq 4) 'Each of the 4 themes must apply its own distinct tray surface palette'
    Call $session SetTheme @('invalid-theme')
    Assert ((Field $session themeName) -eq 'light') 'Unknown theme names must be ignored'
    Call $session SetTheme @('port')
    $ownExe = [Windows.Forms.Application]::ExecutablePath
    $copy = Join-Path $Directory 'same.exe'
    Copy-Item -LiteralPath $ownExe -Destination $copy
    Assert (!(Call $session HasDesktopUpdate @($copy))) 'Byte-identical binaries must only reload'
    Assert (Call $session HasDesktopUpdate @($Exe)) 'Different binaries must request a handoff'

    $first = New-Window $session $null $null
    $initial = Snapshot $first -1
    $monitor = [Windows.Forms.Screen]::FromHandle($first.Handle).WorkingArea
    $initial.Bounds = @(($monitor.Left + 80), ($monitor.Top + 90), ($monitor.Left + 900), ($monitor.Top + 700))
    $initial.Zoom = 1.25
    $first.Close()
    Assert ((Field $session tray).Visible) 'The tray must remain after closing the last form'
    $preferences = Field $session preferences
    Assert ((Get-Content -Raw -LiteralPath $preferences | ConvertFrom-Json).reported) 'The first notice must be persisted'

    $restored = New-Window $session $null $initial
    $normal = Snapshot $restored -1
    Assert (($normal.Bounds -join ',') -eq ($initial.Bounds -join ',')) 'Restored bounds must match normal bounds'
    Assert ($normal.Zoom -eq 1.25) 'Restored zoom must match the captured zoom'
    $worldState = [Activator]::CreateInstance($restoreType)
    $worldState.Url = "http://127.0.0.1:$port/world/?place=window"
    $worldState.Bounds = $initial.Bounds
    $worldState.Fullscreen = $true
    $worldState.Maximized = $true
    $worldState.Immersive = $true
    $worldState.Lease = 'world-lease'
    $worldState.Name = 'starport-world-realm'
    $worldState.Storage = [Collections.Generic.Dictionary[string,string]]::new()
    $world = New-Window $session $restored $worldState
    $tex = New-Window $session $restored $null
    $worldSnapshot = Snapshot $world 0
    Assert ($worldSnapshot.Fullscreen -and $worldSnapshot.Maximized -and $worldSnapshot.Immersive) 'World fullscreen and maximize must survive together'
    Assert ($worldSnapshot.Lease -eq 'world-lease' -and $worldSnapshot.Parent -eq 0) 'The world must retain its fullscreen lease and opener'
    Assert ([object]::ReferenceEquals($world, (Call $session FindWindow))) 'Open StarPort must select the immersive world instead of the latest form'
    $tex.Close()
    $world.Close()
    $restored.Close()
    $before = (Get-Item -LiteralPath $preferences).LastWriteTimeUtc
    $again = New-Window $session $null $null
    $again.Close()
    Assert ((Get-Item -LiteralPath $preferences).LastWriteTimeUtc -eq $before) 'Later last-window closes must not repeat the notice'
} finally { $session.Dispose() }
$restarted = New-Session
try {
    Assert (Field $restarted reported) 'The notice must remain dismissed across processes'
    Assert ((Field $restarted themeName) -eq 'port') 'The selected tray theme must persist across processes'
} finally { $restarted.Dispose() }
