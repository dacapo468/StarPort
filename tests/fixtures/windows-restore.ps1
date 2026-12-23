param($Exe, $Dir, $Origin, [int]$AppPid)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WindowProbe {
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, int w, IntPtr l);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern int GetClassLong(IntPtr h, int index);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr GetFocus();
    [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsChild(IntPtr h, IntPtr child);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
    public static bool BrowserFocused(IntPtr parent) {
        var focus = GetFocus();
        return IsChild(parent, focus) && GetWindowThreadProcessId(parent, IntPtr.Zero)
            != GetWindowThreadProcessId(focus, IntPtr.Zero);
    }
    [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool taskSwitch);
}
'@
function Wait-For($Description, [scriptblock]$Condition) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 15
    } while ($timer.Elapsed.TotalSeconds -lt 12)
    throw "Timed out waiting for $Description"
}
function Activate-Iconic($Handle, $Kind) {
    if (![WindowProbe]::IsIconic($Handle)) { throw 'Expected an iconic HWND' }
    [void][WindowProbe]::SendMessage($Handle, 6, 0x10000, [IntPtr]::Zero)
    [void][WindowProbe]::SendMessage($Handle, 6, (0x10000 -bor $Kind), [IntPtr]::Zero)
}
if ($AppPid) {
    $app = Get-Process -Id $AppPid
    if ($app.Path -ne $Exe) { throw 'Unexpected executable' }
    Wait-For 'standalone WebView ready' { Test-Path (Join-Path $Dir 'ready') }
    $app.Refresh()
    $handle = $app.MainWindowHandle
    if (!$handle.ToInt64()) { throw 'Missing standalone HWND' }
    foreach ($kind in 1,2) {
        [void][WindowProbe]::SendMessage($handle, 6, 0, [IntPtr]::Zero)
        [void][WindowProbe]::ShowWindow($handle, 6)
        Activate-Iconic $handle $kind
        [void][WindowProbe]::ShowWindow($handle, 9)
        if ($app.HasExited -or [WindowProbe]::IsIconic($handle)) { throw 'Standalone restore failed' }
    }
    'Standalone executable survived WA_ACTIVE and WA_CLICKACTIVE'
    return
}

# Host the compiled form on this STA so startup and cancellation can be checked
# between individual messages, including before the first WebView callback.
$assembly = [Reflection.Assembly]::LoadFrom($Exe)
$acceleratorProbe = @'
using System;
using System.Runtime.InteropServices;

public sealed class ZoomAcceleratorProbe : AcceleratorArgs {
    [DllImport("user32.dll", SetLastError = true)] static extern bool GetKeyboardState(byte[] state);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetKeyboardState(byte[] state);

    int key, kind, flags;
    bool handled;
    public void GetVirtualKey(out int value) { value = key; }
    public void GetKind(out int value) { value = kind; }
    public void GetKeyLParam(out int value) { value = flags; }
    public void GetPhysicalKey() { throw new NotSupportedException(); }
    public void GetHandled() { throw new NotSupportedException(); }
    public void SetHandled(int value) { handled = value == 1; }

    // Supply modifier state to this STA only. No input is delivered to the desktop.
    public static bool Invoke(AcceleratorEvent callback, int key, int kind, bool repeat, int[] modifiers) {
        byte[] previous = new byte[256], keys = new byte[256];
        if (!GetKeyboardState(previous)) throw new InvalidOperationException("Cannot read keyboard state");
        foreach (int modifier in modifiers) keys[modifier] = 0x80;
        if (!SetKeyboardState(keys)) throw new InvalidOperationException("Cannot set keyboard state");
        try {
            var args = new ZoomAcceleratorProbe { key = key, kind = kind, flags = repeat ? 1 << 30 : 0 };
            if (callback.Invoke(null, args) != 0) throw new InvalidOperationException("Accelerator failed");
            return args.handled;
        } finally { SetKeyboardState(previous); }
    }
}
'@
$compiler = New-Object Microsoft.CSharp.CSharpCodeProvider
try {
    $parameters = New-Object System.CodeDom.Compiler.CompilerParameters
    $parameters.GenerateInMemory = $true
    [void]$parameters.ReferencedAssemblies.Add($Exe)
    $probe = $compiler.CompileAssemblyFromSource($parameters, $acceleratorProbe)
    if ($probe.Errors.HasErrors) { throw ($probe.Errors | Out-String) }
    $probeType = $probe.CompiledAssembly.GetType('ZoomAcceleratorProbe')
} finally { $compiler.Dispose() }
$instance = [Reflection.BindingFlags]'Instance, NonPublic'
$static = [Reflection.BindingFlags]'Static, NonPublic'
$assembly.GetType('Native').GetMethod('EnablePerMonitorDpi', $static).Invoke($null, $null)
[Windows.Forms.Application]::SetUnhandledExceptionMode('ThrowException')
$type = $assembly.GetType('DesktopWindow')
$pending = $type.GetField('focusPending', $instance)
$post = $type.GetMethod('Post', $instance)
$options = $assembly.GetType('Options').GetMethod('Parse', $static).Invoke($null, @(,([string[]]@(
    '--url', $Origin, '--user-data-dir', (Join-Path $Dir 'hosted'), '--ready-file', (Join-Path $Dir 'hosted-ready')))))
$main = [Activator]::CreateInstance($type, $instance, $null, @($options, $null), $null)
function Check-Restore($Form, $Kind, $Restore, [switch]$Caption) {
    $handle = $Form.Handle
    $size = $Form.ClientSize
    [void][WindowProbe]::SendMessage($handle, 6, 0, [IntPtr]::Zero)
    if ($Caption) {
        $post.Invoke($Form, @('minimize'))
        Wait-For 'caption minimize' { [WindowProbe]::IsIconic($handle) }
    } else { [void][WindowProbe]::ShowWindow($handle, 6) }
    Activate-Iconic $handle $Kind
    if (!$pending.GetValue($Form)) { throw 'Missing deferred focus' }
    switch ($Restore) {
        'system' { [void][WindowProbe]::SendMessage($handle, 0x112, 0xf120, [IntPtr]::Zero) }
        'switch' {
            [void][WindowProbe]::ShowWindow($handle, 9)
            [WindowProbe]::SwitchToThisWindow($handle, $true)
        }
        'show'   { [void][WindowProbe]::ShowWindow($handle, 9) }
    }
    try { Wait-For "restore ($Restore, $size)" {
        !$Form.IsDisposed -and !$pending.GetValue($Form) -and ![WindowProbe]::IsIconic($handle) -and
        $Form.ClientSize -eq $size -and
        (!$interactiveDesktop -or [WindowProbe]::BrowserFocused($handle))
    } } catch {
        throw "$_ actual=$($Form.ClientSize) pending=$($pending.GetValue($Form)) state=$($Form.WindowState) focus=$([WindowProbe]::GetFocus()) parent=$handle active=$([Windows.Forms.Form]::ActiveForm -eq $Form)"
    }
    if ($size.Width -le 160 -or $size.Height -le 28) { throw 'Invalid restored size' }
    "$Restore WA=$Kind $size WebView focus=$([WindowProbe]::BrowserFocused($handle))"
}
try {
    $main.Show()
    # The taskbar uses the class icons when startup is too busy to answer WM_GETICON.
    foreach ($index in -14,-34) {
        if (![WindowProbe]::GetClassLong($main.Handle, $index)) { throw "Missing class icon $index" }
    }
    $startupIcon = [WindowProbe]::SendMessage($main.Handle, 0x7f, 1, [IntPtr]::Zero)
    $interactiveDesktop = [WindowProbe]::GetForegroundWindow() -ne [IntPtr]::Zero
    if (!$interactiveDesktop) { 'No foreground desktop: checking restore geometry and cancellation only' }
    [void][WindowProbe]::ShowWindow($main.Handle, 6)
    Activate-Iconic $main.Handle 1
    if (!$pending.GetValue($main)) { throw "Startup activation missing (visible=$($main.Visible))" }
    $type.GetMethod('Start', $instance).Invoke($main, $null)
    Wait-For 'startup navigation' {
        if (Test-Path (Join-Path $Dir 'hosted-ready')) {
            $status = Get-Content -Raw (Join-Path $Dir 'hosted-ready')
            if ($status -like 'failed:*') { throw $status }
        }
        $type.GetField('ready', $instance).GetValue($main)
    }
    if ([WindowProbe]::SendMessage($main.Handle, 0x7f, 1, [IntPtr]::Zero) -eq $startupIcon) { throw 'Window icon was not refreshed when ready' }
    'Class icon fallback and ready icon refresh passed'
    if (!$pending.GetValue($main) -or ![WindowProbe]::IsIconic($main.Handle)) {
        throw "Startup focus pending=$($pending.GetValue($main)) state=$($main.WindowState) active=$([Windows.Forms.Form]::ActiveForm -eq $main)"
    }
    Activate-Iconic $main.Handle 1
    [void][WindowProbe]::SendMessage($main.Handle, 6, 0x10000, [IntPtr]::Zero)
    if ($pending.GetValue($main)) { throw 'Deactivation retained pending focus' }
    # Exercise click vs keyboard activation and timer invalidation even on a private desktop.
    $click = $type.GetField('clickActivation', $instance)
    $check = $type.GetField('focusCheck', $instance)
    $request = $type.GetField('focusRequest', $instance)
    foreach ($kind in 2,1) {
        Activate-Iconic $main.Handle $kind
        if ($click.GetValue($main) -ne ($kind -eq 2)) { throw "Activation type lost: $kind" }
        $old = $request.GetValue($main)
        $type.GetMethod('ScheduleFocusCheck', $instance).Invoke($main,@($old,1))
        if (!$check.GetValue($main).Enabled) { throw 'No fallback check scheduled' }
        [void][WindowProbe]::SendMessage($main.Handle, 6, 0x10000, [IntPtr]::Zero)
        if ($check.GetValue($main) -or $click.GetValue($main) -or $request.GetValue($main) -eq $old) {
            throw 'Deactivation retained a stale focus check'
        }
    }
    'Click and keyboard activation, cancellation of deferred input handoff passed'
    [void][WindowProbe]::ShowWindow($main.Handle, 4) # SW_SHOWNOACTIVATE
    Wait-For 'background restore' { ![WindowProbe]::IsIconic($main.Handle) }
    if ([WindowProbe]::IsChild($main.Handle, [WindowProbe]::GetFocus())) { throw 'Background restore stole focus' }
    'Minimized ScriptReady and cancellation passed'
    $captionBits = 0x00c00000
    if (([WindowProbe]::GetWindowLong($main.Handle, -16) -band $captionBits) -ne $captionBits) { throw 'Missing WS_CAPTION' }
    $normal = $main.Size
    foreach ($restore in 'system','show','switch','system','show') {
        Check-Restore $main 1 $restore -Caption
    }
    $post.Invoke($main, @('maximize'))
    Wait-For 'caption maximize' { $main.WindowState -eq 'Maximized' }
    Check-Restore $main 2 'show'
    if ($main.WindowState -ne 'Maximized' -or
        ![Windows.Forms.Screen]::FromHandle($main.Handle).WorkingArea.Contains($main.Bounds)) {
        throw "Maximized bounds exceed working area: $($main.Bounds)"
    }
    $work = [Windows.Forms.Screen]::FromHandle($main.Handle).WorkingArea
    if ([Math]::Abs($work.Width - $main.ClientSize.Width) -gt 2 -or [Math]::Abs($work.Height - $main.ClientSize.Height) -gt 2) { throw "Incomplete maximized client: $($main.ClientSize) vs $work" }
    if ($main.ClientSize -ne $main.Size) { throw "Clipped maximized client: $($main.ClientSize) vs $($main.Size)" }
    $maxSize = $main.Size
    $type.GetMethod('HandleF11', $instance).Invoke($main, $null)
    Wait-For 'F11 fullscreen' { ([WindowProbe]::GetWindowLong($main.Handle, -16) -band $captionBits) -eq 0 }
    Check-Restore $main 2 'show'
    $type.GetMethod('HandleF11', $instance).Invoke($main, $null)
    Wait-For 'F11 restored maximized window' { $main.WindowState -eq 'Maximized' -and $main.ClientSize -eq $maxSize }
    if (([WindowProbe]::GetWindowLong($main.Handle, -16) -band $captionBits) -ne $captionBits) { throw 'Fullscreen did not restore WS_CAPTION' }
    [void][WindowProbe]::ShowWindow($main.Handle, 9)
    Wait-For 'original normal size' { $main.Size -eq $normal }
    foreach ($cycle in 1..3) {
        $post.Invoke($main, @('maximize'))
        Wait-For 'repeat maximize' { $main.WindowState -eq 'Maximized' -and $main.ClientSize -eq $maxSize }
        $post.Invoke($main, @('maximize'))
        Wait-For 'repeat restore' { $main.WindowState -eq 'Normal' -and $main.Size -eq $normal }
    }
    $post.Invoke($main, @('popup'))
    Wait-For 'popup' { [Windows.Forms.Application]::OpenForms.Count -eq 2 }
    $popup = [Windows.Forms.Application]::OpenForms | Where-Object { $_ -ne $main }
    Wait-For 'popup navigation' { $type.GetField('zoomKey', $instance).GetValue($popup) -eq $Origin }
    Check-Restore $popup 2 'system'
    if ($interactiveDesktop) {
        # Re-enter the activation callback WinForms uses when switching windows.
        $activate = $type.GetMethod('OnActivated', $instance)
        [void][WindowProbe]::SetFocus($popup.Handle)
        if ([WindowProbe]::GetFocus() -ne $popup.Handle) { throw 'Could not stage parent HWND focus' }
        $activate.Invoke($popup, @([EventArgs]::Empty))
        if ([WindowProbe]::GetFocus() -ne $popup.Handle) { throw 'WebView focus moved inside activation' }
        Wait-For 'posted popup focus' { [WindowProbe]::BrowserFocused($popup.Handle) }
        foreach ($cycle in 1..3) {
            # Queue a handoff on the old parent, then switch before it can run.
            foreach ($pair in @(@($popup, $main), @($main, $popup))) {
                $from = $pair[0]
                $to = $pair[1]
                [void][WindowProbe]::SetFocus($from.Handle)
                $activate.Invoke($from, @([EventArgs]::Empty))
                $to.Activate()
                Wait-For "multiwindow focus cycle $cycle" {
                    [WindowProbe]::BrowserFocused($to.Handle)
                }
            }
        }
        'Switching windows cancels the previous pending WebView focus handoff'
    }
    $callbackConstructor = $assembly.GetType('Callbacks').GetConstructor($instance, $null, [type[]]@($type), $null)
    $callbacks = $callbackConstructor.Invoke([object[]]@($popup.PSObject.BaseObject))
    $zoom = $type.GetField('currentZoom', $instance)
    function Check-Accelerator([int]$Key, [double]$Expected, [int[]]$Modifiers = @(0x11),
                               [bool]$Repeat = $false, [bool]$Handled = $true) {
        $before = $zoom.GetValue($popup)
        if ($probeType::Invoke($callbacks, $Key, 1, $false, $Modifiers) -ne $Handled) {
            throw "Unexpected accelerator key-up handling for $Key"
        }
        [Windows.Forms.Application]::DoEvents()
        if ($zoom.GetValue($popup) -ne $before) { throw 'Key-up changed zoom' }
        if ($probeType::Invoke($callbacks, $Key, 0, $Repeat, $Modifiers) -ne $Handled) {
            throw "Unexpected accelerator key-down handling for $Key"
        }
        if ($zoom.GetValue($popup) -ne $before) { throw 'Accelerator ran inside the callback' }
        [Windows.Forms.Application]::DoEvents()
        if ($zoom.GetValue($popup) -ne $Expected) { throw "Unexpected accelerator zoom for $Key" }
    }
    Check-Accelerator 0x30 1.00
    Check-Accelerator 0xbb 1.05
    Check-Accelerator 0xbb 1.10 @(0x11, 0x10) $true
    Check-Accelerator 0xbd 1.05 @(0x11, 0x10)
    Check-Accelerator 0x6b 1.10
    Check-Accelerator 0x6d 1.05 @(0x11) $true
    Check-Accelerator 0x30 1.05 @(0x11) $true
    Check-Accelerator 0xbb 1.05 @(0x11, 0x12) $false $false
    Check-Accelerator 0xbb 1.05 @(0x11, 0x5b) $false $false
    Check-Accelerator 0xbb 1.05 @(0x11, 0x5c) $false $false
    Check-Accelerator 0x30 1.05 @(0x11, 0x10) $false $false
    Check-Accelerator 0x60 1.00
    Check-Accelerator 0x30 1.00
    'Compiled Win32 accelerator handles both event phases, defers zoom, and applies modifier and repeat rules'
} finally {
    if ($popup -and !$popup.IsDisposed) { $popup.Close() }
    if (!$main.IsDisposed) { $main.Close() }
}
