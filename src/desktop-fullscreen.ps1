param(
  [ValidateSet('enter','exit','status','toggle')][string]$Action,
  [ValidatePattern('^Starport-fs-[a-f0-9]{32}$')][string]$Marker,
  [ValidatePattern('^(none|[0-9]+:[0-9]+:[0-9]+)$')][string]$ExpectedWindow,
  [switch]$Server
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class StarportFullscreen {
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }
    private delegate bool EnumProc(IntPtr window, IntPtr param);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    public sealed class Result {
        public bool ok { get; set; }
        public bool? fullscreen { get; set; }
        public bool changed { get; set; }
        public string reason { get; set; }
        public string windowId { get; set; }
    }

    private static bool HasMarker(IntPtr window, string marker) {
        var title = new StringBuilder(512);
        GetWindowText(window, title, title.Capacity);
        string text = title.ToString();
        // The marker is a one-time random token; browser suffixes vary by locale
        // (" - Microsoft Edge", " 和另外 N 个页面 - ...").
        return text == marker || text.StartsWith(marker + " ", StringComparison.Ordinal);
    }

    private static string BrowserWindowId(IntPtr window) {
        var name = new StringBuilder(64);
        GetClassName(window, name, name.Capacity);
        if (name.ToString() != "Chrome_WidgetWin_1") return null;
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        try {
            using (var process = Process.GetProcessById((int)pid)) {
                if (process.ProcessName != "msedge" && process.ProcessName != "chrome") return null;
                return window.ToInt64() + ":" + pid + ":" + process.StartTime.ToUniversalTime().Ticks;
            }
        } catch (ArgumentException) { return null; }
    }

    private static bool? Measure(IntPtr window) {
        Rect rect;
        var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        if (!GetWindowRect(window, out rect) ||
            !GetMonitorInfo(MonitorFromWindow(window, 2), ref info)) return null;
        return !IsIconic(window) &&
            Math.Abs(rect.Left - info.Monitor.Left) <= 2 &&
            Math.Abs(rect.Top - info.Monitor.Top) <= 2 &&
            Math.Abs(rect.Right - info.Monitor.Right) <= 2 &&
            Math.Abs(rect.Bottom - info.Monitor.Bottom) <= 2;
    }

    public static Result Apply(string action, string marker, string expectedWindow) {
        var result = new Result();
        // Use physical coordinates for both the window and its monitor.
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        var matches = new List<IntPtr>();
        for (int attempt = 0; attempt < 12; attempt++) {
            matches.Clear();
            EnumWindows((window, param) => {
                if (IsWindowVisible(window) && HasMarker(window, marker)) matches.Add(window);
                return true;
            }, IntPtr.Zero);
            if (matches.Count != 0) break;
            Thread.Sleep(75);
        }
        if (matches.Count != 1) {
            result.reason = matches.Count == 0 ? "not_found" : "ambiguous";
            return result;
        }
        IntPtr target = matches[0];
        result.windowId = BrowserWindowId(target);
        if (result.windowId == null || (action == "exit" && result.windowId != expectedWindow)) {
            result.reason = "not_found";
            return result;
        }
        bool? before = Measure(target);
        result.fullscreen = before;
        if (!before.HasValue) {
            result.reason = "measurement_failed";
            return result;
        }
        bool desired = action == "enter" || (action == "toggle" && !before.Value);
        if (action == "status" || desired == before.Value) {
            result.ok = true;
            return result;
        }
        foreach (int key in new[] { 0x10, 0x11, 0x12, 0x5b, 0x5c }) {
            if (GetAsyncKeyState(key) < 0) {
                result.reason = "modifier_pressed";
                return result;
            }
        }
        // Recheck before sending in case a manual F11 already changed the state.
        bool? current = Measure(target);
        if (!current.HasValue) {
            result.fullscreen = null;
            result.reason = "measurement_failed";
            return result;
        }
        if (current == desired) {
            result.ok = true;
            result.fullscreen = desired;
            return result;
        }
        if (!HasMarker(target, marker) || BrowserWindowId(target) != result.windowId) {
            result.reason = "not_found";
            return result;
        }
        // Respect an existing foreground window without stealing focus. On a
        // desktop without one, the message still goes only to the verified HWND.
        IntPtr foreground = GetForegroundWindow();
        if (foreground != IntPtr.Zero && foreground != target) {
            result.reason = "not_foreground";
            return result;
        }
        var f11 = new IntPtr(0x7a);
        if (!PostMessage(target, 0x100, f11, new IntPtr(0x570001))) {
            result.reason = "key_not_sent";
            return result;
        }
        PostMessage(target, 0x101, f11, new IntPtr(unchecked((int)0xc0570001)));
        for (int attempt = 0; attempt < 24; attempt++) {
            Thread.Sleep(75);
            result.fullscreen = Measure(target);
            if (result.fullscreen == desired) {
                result.ok = true;
                result.changed = true;
                return result;
            }
        }
        result.reason = "state_unchanged";
        return result;
    }
}
'@

if (!$Server) {
  [StarportFullscreen]::Apply($Action, $Marker, $ExpectedWindow) | ConvertTo-Json -Compress
  return
}

while ($null -ne ($line = [Console]::ReadLine())) {
  $request = ConvertFrom-Json -InputObject $line
  if ($request.action -cnotin ('enter','exit','status','toggle') -or
      $request.marker -cnotmatch '^Starport-fs-[a-f0-9]{32}$' -or
      $request.expectedWindow -cnotmatch '^(none|[0-9]+:[0-9]+:[0-9]+)$') {
    throw 'Invalid fullscreen helper request'
  }
  $result = [StarportFullscreen]::Apply($request.action, $request.marker, $request.expectedWindow)
  [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{ id = $request.id; result = $result }))
}
