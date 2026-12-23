using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class StarPort
{
    internal static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 32768, RecursionLimit = 8 };

    [STAThread]
    static int Main(string[] args)
    {
        Options options = null;
        try
        {
            string directory = AppDomain.CurrentDomain.BaseDirectory;
            if (File.Exists(Path.Combine(directory, "starport-release.json")))
            {
                if (args.Length == 0) return LaunchInstalled(directory);
                if (args.Length == 1 && args[0] == "--close-windows") return CloseInstalledWindows();
            }
            options = Options.Parse(args);
            options.InstalledTaskbarIdentity = TaskbarPin.RegisterInstalledApp(options.DesktopRoot);
            Native.EnablePerMonitorDpi();
            Application.EnableVisualStyles();
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            if (options.DesktopRoot != null) return DesktopSession.Run(options);
            var window = new DesktopWindow(options);
            window.Show();
            window.Start();
            if (!window.IsDisposed) Application.Run();
            return window.ExitCode;
        }
        catch (Exception error)
        {
            ReportStartupError(options, error);
            return 1;
        }
    }

    static int LaunchInstalled(string directory)
    {
        try
        {
            var start = new ProcessStartInfo(Path.Combine(directory, "runtime", "node.exe"),
                Quote(Path.Combine(directory, "scripts", "launch.mjs")));
            start.WorkingDirectory = directory;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardError = true;
            start.StandardErrorEncoding = System.Text.Encoding.UTF8;
            using (var launcher = Process.Start(start))
            {
                string diagnostics = launcher.StandardError.ReadToEnd().Trim();
                launcher.WaitForExit();
                bool fallback = diagnostics.Contains(Runtime.FallbackMarker);
                if (launcher.ExitCode == 0 && fallback)
                    MessageBox.Show(Runtime.FallbackNotice, "Starport", MessageBoxButtons.OK, MessageBoxIcon.Information);
                else if (launcher.ExitCode != 0)
                    MessageBox.Show(diagnostics.Length == 0 ? "Starport could not start." : diagnostics,
                        "Starport", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return launcher.ExitCode;
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Starport", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    static int CloseInstalledWindows()
    {
        if (!DesktopSession.CloseInstalled()) return 1;
        using (var current = Process.GetCurrentProcess())
        {
            string file = current.MainModule.FileName;
            foreach (var candidate in Process.GetProcessesByName(current.ProcessName))
            {
                using (candidate)
                {
                    if (candidate.Id == current.Id || candidate.HasExited) continue;
                    string candidateFile;
                    try { candidateFile = candidate.MainModule.FileName; }
                    catch (System.ComponentModel.Win32Exception) { continue; }
                    catch (InvalidOperationException) { continue; }
                    if (String.Equals(file, candidateFile, StringComparison.OrdinalIgnoreCase) &&
                        (!candidate.CloseMainWindow() || !candidate.WaitForExit(6000))) return 1;
                }
            }
        }
        return 0;
    }

    internal static void ReportStartupError(Options options, Exception error)
    {
        Trace.WriteLine(error);
        if (options == null || options.ReadyFile == null) return;
        try { File.WriteAllText(options.ReadyFile, "failed: " + error.GetType().Name + " (0x" + error.HResult.ToString("X8") + ") " + error.Message); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    internal static string ReadResource(string name)
    {
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using (var reader = new StreamReader(stream)) return reader.ReadToEnd();
    }

    internal static string Quote(string value)
    {
        // CommandLineToArgvW requires doubling backslashes before quotes and the closing quote.
        return "\"" + Regex.Replace(value, "(\\\\*)(\"|$)", m =>
            new string('\\', 2 * m.Groups[1].Length) + (m.Groups[2].Length != 0 ? "\\\"" : "")) + "\"";
    }
}

internal sealed class Options
{
    internal Uri Url, GroupOrigin, LocalOrigin, AccountOrigin;
    internal string Profile, ReadyFile, Title = "星港 · Starport";
    internal string DesktopRoot, DesktopNode, Handoff;
    internal bool Fullscreen, InstalledTaskbarIdentity;
    internal static readonly Regex Connect = new Regex(@"^#connect=[A-Za-z0-9_-]{43}(?:&room=[a-f0-9-]{36})?\z");
    internal static readonly Regex LocalGroup = new Regex(@"^/group-windows/[A-Za-z0-9_-]{43}\z");

    internal static Options Parse(string[] args)
    {
        var result = new Options();
        for (int i = 0; i < args.Length; i++)
        {
            string name = args[i];
            if (name == "--fullscreen") { result.Fullscreen = true; continue; }
            if (i == 0 && !name.StartsWith("--")) { result.Url = HttpUrl(name); continue; }
            int equals = name.IndexOf('=');
            string value = equals < 0 ? (++i < args.Length ? args[i] : "") : name.Substring(equals + 1);
            if (equals >= 0) name = name.Substring(0, equals);
            switch (name)
            {
                case "--url": result.Url = HttpUrl(value); break;
                case "--group-origin": result.GroupOrigin = Origin(value); break;
                case "--local-origin": result.LocalOrigin = Origin(value); break;
                case "--account-origin": result.AccountOrigin = Origin(value); break;
                case "--user-data-dir": result.Profile = Path.GetFullPath(value); break;
                case "--ready-file": result.ReadyFile = Path.GetFullPath(value); break;
                case "--title": result.Title = CleanTitle(value); break;
                case "--desktop-root": result.DesktopRoot = Path.GetFullPath(value); break;
                case "--desktop-node": result.DesktopNode = Path.GetFullPath(value); break;
                case "--handoff": result.Handoff = Path.GetFullPath(value); break;
                default: throw new ArgumentException("Unknown Starport argument: " + name);
            }
        }
        if (result.Url == null) throw new ArgumentException("--url is required.");
        if (result.LocalOrigin == null && IsLoopback(result.Url)) result.LocalOrigin = new Uri(Authority(result.Url));
        if (result.LocalOrigin != null && !IsLoopback(result.LocalOrigin)) throw new ArgumentException("Invalid local origin.");
        if ((!result.IsLocal(result.Url) && !SameOrigin(result.GroupOrigin, result.Url)) ||
            (result.GroupOrigin != null && !SameOrigin(result.GroupOrigin, result.Url)) ||
            (result.Url.Fragment.Length != 0 && !Connect.IsMatch(result.Url.Fragment)))
            throw new ArgumentException("Invalid Starport start URL.");
        if (result.Url.AbsolutePath.StartsWith("/group-windows/", StringComparison.Ordinal) &&
            (!LocalGroup.IsMatch(result.Url.AbsolutePath) || result.Url.Query.Length != 0 || result.Url.Fragment.Length != 0))
            throw new ArgumentException("Invalid local group window URL.");
        if (result.GroupOrigin != null && result.AccountOrigin == null) result.AccountOrigin = ConfiguredAccount();
        if (result.Profile == null) result.Profile = Path.Combine(AppDataDirectory(), "webview2-window");
        if (result.DesktopRoot != null && (result.DesktopNode == null || !result.IsLocal(result.Url) || result.GroupOrigin != null))
            throw new ArgumentException("Invalid desktop session.");
        return result;
    }

    static string AppDataDirectory()
    {
        for (var dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory); dir != null; dir = dir.Parent)
            if (dir.Name == ".data") return dir.FullName;
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StarPort");
    }

    static Uri ConfiguredAccount()
    {
        string value = Environment.GetEnvironmentVariable("STARPORT_ACCOUNT_URL");
        string path = Path.Combine(AppDataDirectory(), "..", "config", "account-center.json");
        try
        {
            if (String.IsNullOrEmpty(value) && File.Exists(path))
            {
                var config = StarPort.Json.Deserialize<Dictionary<string, string>>(File.ReadAllText(path));
                if (config != null) config.TryGetValue("url", out value);
            }
            return String.IsNullOrEmpty(value) ? null : Origin(value);
        }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
        catch (IOException) { return null; }
    }

    internal static Uri HttpUrl(string value)
    {
        Uri url;
        if (!Uri.TryCreate(value, UriKind.Absolute, out url) || url.Host.Length == 0 || url.UserInfo.Length != 0 ||
            (url.Scheme != "https" && (url.Scheme != "http" || !IsLoopback(url))))
            throw new ArgumentException("Expected HTTPS or a loopback HTTP URL.");
        return url;
    }

    internal static Uri Origin(string value)
    {
        Uri url = HttpUrl(value);
        if (url.AbsolutePath != "/" || url.Query.Length != 0 || url.Fragment.Length != 0)
            throw new ArgumentException("Expected a group or account origin.");
        return url;
    }

    internal static bool IsLoopback(Uri url)
    {
        return url.Host == "127.0.0.1" || url.Host == "localhost" ||
            (url.HostNameType == UriHostNameType.IPv6 && url.IsLoopback);
    }

    internal static bool SameOrigin(Uri first, Uri second)
    {
        return first != null && second != null && first.Scheme == second.Scheme && first.Port == second.Port &&
            String.Equals(first.IdnHost, second.IdnHost, StringComparison.OrdinalIgnoreCase);
    }

    internal bool IsLocal(Uri url)
    {
        return url != null && LocalOrigin != null && IsLoopback(url) &&
            url.Scheme == LocalOrigin.Scheme && url.Port == LocalOrigin.Port;
    }

    internal bool IsInternal(Uri url)
    {
        return url != null && url.UserInfo.Length == 0 && (IsLocal(url) || SameOrigin(GroupOrigin, url) ||
            (GroupOrigin != null && SameOrigin(AccountOrigin, url) &&
             (url.AbsolutePath == "/account" || url.AbsolutePath.StartsWith("/account/", StringComparison.Ordinal))));
    }

    internal string ZoomKey(Uri url)
    {
        if (url == null || (url.Scheme != "http" && url.Scheme != "https") || !IsInternal(url)) return null;
        return IsLocal(url) ? Authority(new UriBuilder(url) { Host = "127.0.0.1" }.Uri) : Authority(url);
    }

    internal static string Authority(Uri url) { return url.GetComponents(UriComponents.SchemeAndServer, UriFormat.UriEscaped); }
    internal static string CleanTitle(string title)
    {
        title = Regex.Replace(Regex.Replace(title ?? "", @"\p{Cc}", "").Trim(), @"\bStarPort\b(?![.-])", "Starport");
        return title.Length > 240 ? title.Substring(0, 240) : title;
    }

    internal bool IsTaskbarPage(Uri url)
    {
        return InstalledTaskbarIdentity && GroupOrigin == null && SameOrigin(Url, url) &&
            url.UserInfo.Length == 0 && url.AbsolutePath == "/" && url.Query.Length == 0 && url.Fragment.Length == 0;
    }

    internal string ChromeConfig(bool fullscreen, string title, string taskbarToken, bool voiceHost)
    {
        var origins = new HashSet<string>();
        if (LocalOrigin != null)
            foreach (var host in new[] { "127.0.0.1", "localhost", "[::1]" })
                origins.Add(Authority(new UriBuilder(LocalOrigin) { Host = host }.Uri));
        if (GroupOrigin != null) origins.Add(Authority(GroupOrigin));
        if (GroupOrigin != null && AccountOrigin != null) origins.Add(Authority(AccountOrigin));
        string taskbarOrigin = taskbarToken == null ? null : Authority(Url);
        return StarPort.Json.Serialize(new { origins, fullscreen, title, taskbarOrigin, taskbarToken, voiceHost,
            managed = DesktopRoot != null, doubleClickTime = SystemInformation.DoubleClickTime,
            doubleClickWidth = SystemInformation.DoubleClickSize.Width, doubleClickHeight = SystemInformation.DoubleClickSize.Height,
            dragWidth = SystemInformation.DragSize.Width, dragHeight = SystemInformation.DragSize.Height });
    }
}

internal sealed class ZoomStore
{
    static readonly int[] Percentages = {
        25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100,
        105, 110, 115, 120, 125, 130, 135, 140, 145, 150, 155, 160, 165, 170, 175, 180, 185, 190, 195, 200,
        210, 220, 230, 240, 250, 260, 270, 280, 290, 300,
        325, 350, 375, 400, 425, 450, 475, 500
    };

    // Keep the edit time with the factor so a failed write retried on close cannot
    // replace a newer edit from another window sharing the same profile.
    public sealed class Entry
    {
        public double Factor { get; set; }
        public long ChangedAt { get; set; }
    }

    readonly string path;
    readonly Dictionary<string, Entry> pending = new Dictionary<string, Entry>();

    internal ZoomStore(string profile) { path = Path.Combine(profile, "starport-zoom.json"); }
    internal static bool IsValid(double factor) { return factor >= 0.25 && factor <= 5.0; }

    internal double InitialFactor = 1.0;

    // WebView2 already applies Windows display scaling. Reserve a usable
    // three-column layout and about 640 CSS pixels of vertical space.
    internal static double Fit(int width, int height, int dpi)
    {
        double scale = 96.0 / Math.Max(1, dpi);
        double fit = Math.Min(width * scale / 1100, height * scale / 640);
        return Math.Max(1.0, Math.Min(1.75, Math.Floor(fit * 20 + 0.5) / 20));
    }

    internal static double Step(double current, int direction)
    {
        const double tolerance = 0.001;
        if (direction > 0)
        {
            foreach (int percent in Percentages)
                if (percent / 100.0 > current + tolerance) return percent / 100.0;
            return 5.0;
        }
        if (direction < 0)
        {
            for (int i = Percentages.Length - 1; i >= 0; i--)
                if (Percentages[i] / 100.0 < current - tolerance) return Percentages[i] / 100.0;
            return 0.25;
        }
        return current;
    }

    Dictionary<string, Entry> Read()
    {
        var records = new Dictionary<string, Entry>();
        try
        {
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var reader = new StreamReader(file))
            {
                if (file.Length > StarPort.Json.MaxJsonLength * 4) return records;
                var json = StarPort.Json.DeserializeObject(reader.ReadToEnd()) as Dictionary<string, object>;
                if (json == null) return records;
                foreach (var item in json)
                {
                    var entry = item.Value as Dictionary<string, object>;
                    object value, time;
                    if (entry == null || !entry.TryGetValue("Factor", out value) || !entry.TryGetValue("ChangedAt", out time) ||
                        !(value is int || value is long || value is decimal || value is double) ||
                        !(time is int || time is long)) continue;
                    double factor = Convert.ToDouble(value);
                    long changedAt = Convert.ToInt64(time);
                    if (IsValid(factor) && changedAt > 0 && changedAt <= DateTime.MaxValue.Ticks)
                        records[item.Key] = new Entry { Factor = factor, ChangedAt = changedAt };
                }
            }
        }
        catch (FileNotFoundException) { }
        catch (DirectoryNotFoundException) { }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        catch (OverflowException) { }
        return records;
    }

    internal double Get(string key)
    {
        Entry entry, saved = null;
        pending.TryGetValue(key, out entry);
        try { Read().TryGetValue(key, out saved); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        if (entry != null && (saved == null || entry.ChangedAt > saved.ChangedAt)) return entry.Factor;
        return saved == null ? InitialFactor : saved.Factor;
    }

    internal void Save(string key, double factor)
    {
        if (!IsValid(factor)) return;
        pending[key] = new Entry { Factor = factor, ChangedAt = DateTime.UtcNow.Ticks };
        Flush();
    }

    internal void Flush()
    {
        if (pending.Count == 0) return;
        for (int attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                using (new FileStream(path + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
                {
                    var records = Read();
                    foreach (var edit in pending)
                    {
                        Entry previous;
                        if (!records.TryGetValue(edit.Key, out previous) || previous.ChangedAt < edit.Value.ChangedAt)
                            records[edit.Key] = edit.Value;
                    }
                    string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
                    try
                    {
                        File.WriteAllText(temp, StarPort.Json.Serialize(records));
                        if (File.Exists(path)) File.Replace(temp, path, null);
                        else File.Move(temp, path);
                    }
                    finally { File.Delete(temp); }
                    pending.Clear();
                    return;
                }
            }
            catch (IOException) { if (attempt < 2) System.Threading.Thread.Sleep(15); }
            catch (UnauthorizedAccessException) { return; }
            catch (InvalidOperationException) { return; }
        }
    }
}

internal sealed class DesktopWindow : Form
{
    readonly Options options;
    readonly DesktopWindow opener;
    readonly DesktopSession session;
    readonly WindowRestore restore;
    WindowRestore nextPopup;
    internal DesktopWindow Opener { get { return opener; } }
    internal bool Ready { get { return ready; } }
    internal bool Immersive { get; private set; }
    internal bool World { get { return CurrentUrl().AbsolutePath == "/world/"; } }
    Dictionary<string, string> sessionStorage = new Dictionary<string, string>();
    string windowName;
    readonly ZoomStore zoomStore;
    string zoomKey;
    ulong? zoomNavigation;
    string pendingZoomKey;
    bool zoomNavigationEdited;
    double currentZoom = 1.0;
    long zoomToken;
    static readonly int[,] ResizeHit = { { 13, 12, 14 }, { 10, 1, 11 }, { 16, 15, 17 } };
    Color theme;
    EnvironmentView environment;
    Controller controller;
    WebView view;
    string chromeScript;
    readonly string taskbarToken;
    VoiceInput voice;
    int taskbarNavigation;
    bool taskbarBusy;
    Action<WebView> attachPopup;
    bool fullscreen, ready, frameUpdatePending;
    bool focusPending;
    int focusRequest;
    const int FocusMessage = 0x8051; // WM_APP + 81
    bool clickActivation;
    Timer focusCheck;
    string lease = "";
    Native.Placement previousPlacement;
    int previousStyle;
    Native.Rect normalFrame;
    int normalFrameDpi;
    bool wasNonNormal, normalRestorePending;
    IntPtr smallIcon, largeIcon;
    internal int ExitCode { get; private set; }

    internal DesktopWindow(Options options, DesktopWindow opener = null) : this(options, opener, null, null) { }

    internal DesktopWindow(Options options, DesktopWindow opener, DesktopSession session, WindowRestore restore = null)
    {
        this.options = options;
        this.opener = opener;
        this.session = session;
        this.restore = restore;
        if (opener == null && session != null && options.IsTaskbarPage(options.Url))
            taskbarToken = Guid.NewGuid().ToString("N");
        if (restore != null)
        {
            Opacity = 0;
            Immersive = restore.Immersive;
            sessionStorage = restore.Storage;
            windowName = restore.Name;
            if (ZoomStore.IsValid(restore.Zoom)) currentZoom = restore.Zoom;
        }
        zoomStore = new ZoomStore(options.Profile);
        Text = restore == null ? options.Title : Options.CleanTitle(restore.Title);
        Icon = SystemIcons.Application;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        BackColor = theme = Color.FromArgb(10, 19, 33);
    }

    protected override void CreateHandle()
    {
        // WinForms installs its own icon during CreateHandle, after OnHandleCreated.
        base.CreateHandle();
        UpdateWindowIcons(Handle, Native.WindowDpi(Handle));
        Native.SetClassIcons(Handle, Native.WindowDpi(Handle));
    }

    protected override void DestroyHandle()
    {
        base.DestroyHandle();
        Native.ReleaseIcon(ref smallIcon);
        Native.ReleaseIcon(ref largeIcon);
    }

    void UpdateWindowIcons(IntPtr handle, int dpi)
    {
        Native.SetWindowIcon(handle, dpi, true, ref smallIcon);
        Native.SetWindowIcon(handle, dpi, false, ref largeIcon);
    }

    protected override void OnLoad(EventArgs e)
    {
        var cursor = Cursor.Position;
        var monitor = opener == null
            ? Native.MonitorFromPoint(new Native.Point { X = cursor.X, Y = cursor.Y }, 2)
            : Native.MonitorFromWindow(opener.Handle, 2);
        var work = Native.FramedWorkArea(Native.MonitorBounds(monitor));
        int dpi = Native.MonitorDpi(monitor);
        int width = Math.Min(Native.Scale(1240, dpi), work.Width);
        int height = Math.Min(Native.Scale(820, dpi), work.Height);
        if (opener == null && options.GroupOrigin == null && options.Url.AbsolutePath == "/")
        {
            // Older profiles with no manual zoom have always used 100%. Remember
            // which profiles started with adaptive sizing before WebView2 opens.
            string marker = Path.Combine(options.Profile, "starport-adaptive-window");
            bool adaptive = File.Exists(marker);
            if (!adaptive && !Directory.Exists(Path.Combine(options.Profile, "EBWebView")) &&
                !File.Exists(Path.Combine(options.Profile, "starport-zoom.json")))
            {
                adaptive = true;
                try
                {
                    Directory.CreateDirectory(options.Profile);
                    File.WriteAllText(marker, "1");
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            if (adaptive)
            {
                width = Math.Max(width, work.Width * 94 / 100);
                height = Math.Max(height, work.Height * 99 / 100);
                zoomStore.InitialFactor = ZoomStore.Fit(width, height, dpi);
            }
        }
        int left = work.Left + (work.Width - width) / 2, top = work.Top + (work.Height - height) / 2;
        Native.Position(Handle, new Native.Rect { Left = left, Top = top, Right = left + width, Bottom = top + height }, 0x14);
        if (restore != null)
        {
            var bounds = restore.Bounds;
            if (bounds.Length == 4 && bounds[2] > bounds[0] && bounds[3] > bounds[1])
            {
                var rect = new Native.Rect { Left = bounds[0], Top = bounds[1], Right = bounds[2], Bottom = bounds[3] };
                if (Native.MonitorFromRect(ref rect, 0) != IntPtr.Zero) Native.Position(Handle, rect, 0x14);
            }
            if (restore.Maximized) Native.ShowWindow(Handle, 3);
            if (restore.Fullscreen) { SetFullscreen(true); lease = restore.Lease; }
        }
        base.OnLoad(e);
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var value = base.CreateParams;
            // Keep DWM caption transitions while WM_NCCALCSIZE supplies the web caption area.
            value.Style |= Native.OverlappedWindow;
            return value;
        }
    }

    internal void Start()
    {
        ApplyTheme(theme);
        if (restore == null && options.Fullscreen) SetFullscreen(true);
        try { Runtime.Load(options.Profile, new Callbacks(this)); }
        catch (Exception error) { Fail(error); }
    }

    internal int Fail(Exception error)
    {
        ExitCode = 1;
        if (session != null) session.WindowFailed(this, error);
        if (opener == null && !ready) StarPort.ReportStartupError(options, error);
        var pending = attachPopup;
        attachPopup = null;
        if (pending != null) pending(null);
        if (IsHandleCreated) BeginInvoke((Action)Close);
        return 0;
    }

    internal void InitController(EnvironmentView value)
    {
        if (IsDisposed) return;
        environment = value;
        environment.CreateController(Handle, new Callbacks(this));
    }

    internal void InitView(Controller value)
    {
        if (IsDisposed) { value.Close(); return; }
        controller = value;
        SetWebBackground();
        controller.GetWebView(out view);
        LayoutWebView();
        var callbacks = new Callbacks(this);
        long token;
        controller.AddAccelerator(callbacks, out token);
        controller.AddZoomChanged(callbacks, out zoomToken);
        view.AddNavigationStarting(callbacks, out token);
        view.AddNavigationCompleted(callbacks, out token);
        view.AddWebMessage(callbacks, out token);
        view.AddNewWindow(callbacks, out token);
        view.AddWindowClose(callbacks, out token);
        chromeScript = StarPort.ReadResource("StarPort.Chrome.js").Replace("/* STARPORT_CONFIG */ null",
            options.ChromeConfig(fullscreen, Text, taskbarToken,
                opener == null && options.GroupOrigin == null && options.IsLocal(options.Url)));
        if (restore != null && sessionStorage.Count != 0)
        {
            string marker = StarPort.Json.Serialize("starport-restored-" + Guid.NewGuid().ToString("N"));
            chromeScript = "if (window === top && location.origin === " + StarPort.Json.Serialize(Options.Authority(new Uri(restore.Url))) +
                " && !sessionStorage.getItem(" + marker + ")) { sessionStorage.setItem(" + marker +
                ",'1'); for (const [key, value] of Object.entries(" + StarPort.Json.Serialize(sessionStorage) +
                ")) sessionStorage.setItem(key, value); }\n" + chromeScript;
        }
        view.AddInitScript(chromeScript, callbacks);
    }

    internal void ScriptReady()
    {
        var pending = attachPopup;
        attachPopup = null;
        if (pending != null) pending(view);
        else view.Navigate(restore == null ? options.Url.AbsoluteUri : restore.Url);
        if (Focused || ContainsFocus || Form.ActiveForm == this) FocusWebView();
    }

    internal void NavigationComplete(int success, ulong navigationId)
    {
        // WebView2 can commit a popup's first document before its init script takes effect.
        if (opener != null && success != 0 && chromeScript != null && CurrentZoomKey() != null)
            view.ExecuteScript(chromeScript, IntPtr.Zero);
        if (zoomNavigation == navigationId)
        {
            string key = CurrentZoomKey();
            zoomKey = success != 0 || key == zoomKey ? key : null;
            if (zoomKey != null && (!zoomNavigationEdited || zoomKey != pendingZoomKey))
                ApplyZoom(!ready && restore != null ? restore.Zoom : zoomStore.Get(zoomKey));
            zoomNavigation = null;
            pendingZoomKey = null;
            zoomNavigationEdited = false;
        }
        if (ready || success == 0 || CurrentZoomKey() == null) return;
        ready = true;
        // The taskbar may have given up on this window while WebView2 was starting.
        UpdateWindowIcons(Handle, Native.WindowDpi(Handle));
        if (session == null && opener == null && options.ReadyFile != null) File.WriteAllText(options.ReadyFile, "ready");
        if (session != null) session.WindowReady(this);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        if (voice != null) { voice.Dispose(); voice = null; }
        CancelFocusRequest();
        var pending = attachPopup;
        attachPopup = null;
        if (pending != null) pending(null);
        if (controller != null)
        {
            zoomStore.Flush();
            controller.RemoveZoomChanged(zoomToken);
            controller.Close();
            controller = null;
            view = null;
        }
        base.OnFormClosed(e);
        if (session != null) session.WindowClosed(this, e.CloseReason);
        else BeginExitIfLastWindow();
    }

    void BeginExitIfLastWindow()
    {
        foreach (Form form in Application.OpenForms) if (form != this && form is DesktopWindow) return;
        Application.ExitThread();
    }

    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        FocusWebView();
    }

    protected override void OnDeactivate(EventArgs e)
    {
        CancelFocusRequest();
        base.OnDeactivate(e);
    }

    void CancelFocusRequest()
    {
        focusPending = false;
        clickActivation = false;
        focusRequest++;
        if (focusCheck != null) { focusCheck.Dispose(); focusCheck = null; }
    }

    bool Minimized { get { return WindowState == FormWindowState.Minimized || Native.IsIconic(Handle); } }

    void FocusWebView()
    {
        int request = ++focusRequest;
        if (focusCheck != null) { focusCheck.Dispose(); focusCheck = null; }
        if (IsDisposed || !IsHandleCreated || !Visible) return;
        // WM_ACTIVATE can arrive before Windows restores the WebView's parent HWND.
        focusPending = Minimized;
        if (focusPending || controller == null) return;
        // WinForms can drain nested BeginInvoke calls in the same dispatch. Always
        // leave the current activation/restore callback before touching WebView2.
        if (!Native.PostMessage(Handle, FocusMessage, new IntPtr(request), IntPtr.Zero))
            ScheduleFocusCheck(request, 1);
    }

    void ScheduleFocusCheck(int request, int pass)
    {
        // WM_TIMER runs after queued input. A client click must get the first
        // chance to establish its own TSF document before a fallback handoff.
        var timer = new Timer { Interval = 30 };
        focusCheck = timer;
        timer.Tick += delegate {
            timer.Dispose();
            if (focusCheck != timer) return;
            focusCheck = null;
            ApplyWebViewFocus(request, pass);
        };
        timer.Start();
    }

    bool CurrentFocusRequest(int request)
    {
        return request == focusRequest && !IsDisposed && IsHandleCreated && Visible &&
            controller != null && !Minimized && Native.GetForegroundWindow() == Handle;
    }

    void ApplyWebViewFocus(int request, int pass)
    {
        if (!CurrentFocusRequest(request) || focusCheck != null) return;
        if (frameUpdatePending || normalRestorePending || (pass == 0 && clickActivation))
        {
            if (pass < 2) ScheduleFocusCheck(request, pass + 1);
            return;
        }
        clickActivation = false;
        // Layout and COM callbacks can re-enter WndProc. Recheck ownership after each.
        LayoutWebView();
        if (!CurrentFocusRequest(request)) return;
        IntPtr focus = Native.ForegroundFocus();
        int processId;
        if (focus != IntPtr.Zero && focus != Handle &&
            (!Native.IsChild(Handle, focus) ||
             Native.GetWindowThreadProcessId(focus, out processId) != Native.GetCurrentThreadId())) return;
        // A transient null or host-side wrapper is common during a restore.
        if (focus != Handle && pass == 0) { ScheduleFocusCheck(request, 1); return; }
        if (!CurrentFocusRequest(request)) return;
        try
        {
            if (controller.MoveFocus(0) == 0) return;
        }
        catch (COMException) { }
        catch (InvalidOperationException) { }
        catch (ArgumentException) { }
        if (pass < 2 && CurrentFocusRequest(request)) ScheduleFocusCheck(request, pass + 1);
    }

    int Grip { get { return fullscreen || Native.IsZoomed(Handle) ? 0 : Math.Max(1, (6 * Native.WindowDpi(Handle) + 48) / 96); } }

    void LayoutWebView()
    {
        if (controller == null || Minimized) return;
        Native.Rect bounds;
        Native.GetClientRect(Handle, out bounds);
        int grip = Grip;
        bounds.Left += grip; bounds.Right = Math.Max(grip, bounds.Right - grip);
        bounds.Top += grip; bounds.Bottom = Math.Max(grip, bounds.Bottom - grip);
        controller.SetBounds(bounds);
        controller.NotifyPosition();
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0312 && voice != null && voice.Hotkey(m.WParam.ToInt32())) return;
        switch (m.Msg)
        {
            case 0x06: // WM_ACTIVATE, low word WA_CLICKACTIVE
                clickActivation = (m.WParam.ToInt64() & 0xffff) == 2;
                break;
            case FocusMessage:
                ApplyWebViewFocus(unchecked((int)m.WParam.ToInt64()), 0);
                return;
            case 0x24: // WM_GETMINMAXINFO: keep the outer maximized frame inside the work area as well.
                base.WndProc(ref m);
                if (!fullscreen && m.LParam != IntPtr.Zero)
                {
                    var monitor = Native.MonitorBounds(Native.MonitorFromWindow(m.HWnd, 2));
                    var work = Native.FramedWorkArea(monitor);
                    int dpi = Native.WindowDpi(m.HWnd);
                    var limits = (Native.MinMaxInfo)Marshal.PtrToStructure(m.LParam, typeof(Native.MinMaxInfo));
                    limits.MaxPosition.X = work.Left - monitor.Screen.Left;
                    limits.MaxPosition.Y = work.Top - monitor.Screen.Top;
                    limits.MaxSize.X = work.Width;
                    limits.MaxSize.Y = work.Height;
                    limits.MinTrack.X = Math.Min(Native.Scale(480, dpi), work.Width);
                    limits.MinTrack.Y = Math.Min(Native.Scale(320, dpi), work.Height);
                    Marshal.StructureToPtr(limits, m.LParam, false);
                }
                return;
            case 0x86: // WM_NCACTIVATE: acknowledge without painting a native caption.
                m.Result = new IntPtr(1);
                return;
            case 0x83: // WM_NCCALCSIZE: make the whole window client area.
            case 0x85: // WM_NCPAINT
            case 0xae: // Undocumented theme caption/frame paint messages.
            case 0xaf:
                m.Result = IntPtr.Zero;
                return;
            case 0x84: // WM_NCHITTEST: invisible resize edges outside the WebView child HWND.
                if (!fullscreen && !Native.IsZoomed(m.HWnd))
                {
                    Native.Rect frame;
                    Native.GetWindowRect(m.HWnd, out frame);
                    int x = (short)(m.LParam.ToInt64() & 0xffff), y = (short)(m.LParam.ToInt64() >> 16), grip = Grip;
                    int column = x < frame.Left + grip ? -1 : x >= frame.Right - grip ? 1 : 0;
                    int row = y < frame.Top + grip ? -1 : y >= frame.Bottom - grip ? 1 : 0;
                    m.Result = new IntPtr(ResizeHit[row + 1, column + 1]);
                    return;
                }
                break;
            case 0x02e0: // WM_DPICHANGED
                UpdateWindowIcons(m.HWnd, (int)(m.WParam.ToInt64() & 0xffff));
                if (!fullscreen)
                {
                    var suggested = (Native.Rect)Marshal.PtrToStructure(m.LParam, typeof(Native.Rect));
                    var monitor = Native.MonitorFromRect(ref suggested, 2);
                    var work = Native.FramedWorkArea(Native.MonitorBounds(monitor));
                    suggested = Native.IsZoomed(m.HWnd) ? work : suggested.FitWithin(work);
                    Native.Position(m.HWnd, suggested, 0x14);
                }
                LayoutWebView();
                m.Result = IntPtr.Zero;
                return;
        }
        if (m.Msg == 0x47 && !fullscreen && IsHandleCreated) TrackNormalFrame(m.HWnd);
        base.WndProc(ref m);
        if (m.Msg == 0x07 && controller != null) // WM_SETFOCUS can follow activation.
        {
            FocusWebView();
        }
        else if (m.Msg == 0x05) // WM_SIZE
        {
            LayoutWebView();
            if (focusPending && m.WParam.ToInt32() != 1 && !Minimized)
            {
                FocusWebView();
            }
            PublishState();
        }
        if ((m.Msg == 0x47 || m.Msg == 0x1a) && !fullscreen && Native.IsZoomed(m.HWnd) &&
            IsHandleCreated && !frameUpdatePending) // WM_WINDOWPOSCHANGED / WM_SETTINGCHANGE
        {
            // Apply the work area after Windows has committed the maximized position.
            frameUpdatePending = true;
            BeginInvoke((Action)FitMaximizedFrame);
        }
        if (m.Msg == 0x03 && controller != null && !Minimized) controller.NotifyPosition(); // WM_MOVE
    }

    void TrackNormalFrame(IntPtr handle)
    {
        if (Native.IsZoomed(handle) || Native.IsIconic(handle))
        {
            wasNonNormal = true;
            return;
        }
        if (normalRestorePending) return;
        if (wasNonNormal && normalFrameDpi > 0)
        {
            wasNonNormal = false;
            normalRestorePending = true;
            BeginInvoke((Action)RestoreNormalFrame);
            return;
        }
        wasNonNormal = false;
        if (Native.GetWindowRect(handle, out normalFrame)) normalFrameDpi = Native.WindowDpi(handle);
    }

    void RestoreNormalFrame()
    {
        normalRestorePending = false;
        if (IsDisposed || fullscreen || Native.IsZoomed(Handle) || Native.IsIconic(Handle)) return;
        var handle = Handle;
        Native.Rect frame;
        if (!Native.GetWindowRect(handle, out frame)) return;
        int dpi = Native.WindowDpi(handle);
        // Windows may add the sizing border to the restored dimensions.
        var restored = frame;
        restored.Right = restored.Left + (normalFrame.Width * dpi + normalFrameDpi / 2) / normalFrameDpi;
        restored.Bottom = restored.Top + (normalFrame.Height * dpi + normalFrameDpi / 2) / normalFrameDpi;
        var work = Native.FramedWorkArea(Native.MonitorBounds(Native.MonitorFromWindow(handle, 2)));
        restored = restored.FitWithin(work);
        if (!frame.Equals(restored))
        {
            Native.Position(handle, restored, 0x14);
            LayoutWebView();
        }
    }

    void FitMaximizedFrame()
    {
        if (!IsDisposed && !fullscreen && Native.IsZoomed(Handle))
        {
            Native.Rect frame;
            Native.GetWindowRect(Handle, out frame);
            var work = Native.FramedWorkArea(Native.MonitorBounds(Native.MonitorFromWindow(Handle, 2)));
            if (!frame.Equals(work))
            {
                // The shell adds a resize border when a captioned HWND is sized
                // exactly onto the work area. Set its size first off that boundary,
                // then move it into place without another size negotiation.
                var offset = work;
                offset.Left++; offset.Right++;
                Native.Position(Handle, offset, 0x414);
                Native.Position(Handle, work, 0x415);
                LayoutWebView();
            }
        }
        frameUpdatePending = false;
    }

    void ApplyTheme(Color value)
    {
        theme = BackColor = value;
        int color = value.R | (value.G << 8) | (value.B << 16);
        if (Native.DwmSet(Handle, 20, 1) < 0) Native.DwmSet(Handle, 19, 1);
        Native.DwmSet(Handle, 33, fullscreen ? 1 : 2);  // DWMWCP_DONOTROUND / DWMWCP_ROUND
        Native.DwmSet(Handle, 34, fullscreen ? -2 : color);
        Native.DwmSet(Handle, 35, color);
        SetWebBackground();
    }

    void SetWebBackground()
    {
        var background = controller as Controller2;
        if (background != null) background.SetBackground(new Native.WebColor { A = 255, R = theme.R, G = theme.G, B = theme.B });
    }

    void SetFullscreen(bool value)
    {
        if (fullscreen == value) return;
        fullscreen = value;
        lease = "";
        if (value)
        {
            previousPlacement = new Native.Placement { Length = Marshal.SizeOf(typeof(Native.Placement)) };
            Native.GetWindowPlacement(Handle, ref previousPlacement);
            previousStyle = Native.GetWindowLong(Handle, -16);
            var bounds = Native.MonitorBounds(Native.MonitorFromWindow(Handle, 2)).Screen;
            if (Native.IsZoomed(Handle)) Native.ShowWindow(Handle, 9);
            Native.SetWindowLong(Handle, -16, (previousStyle & ~Native.OverlappedWindow) | unchecked((int)0x80000000));
            Native.Position(Handle, bounds, 0x30);
        }
        else
        {
            Native.SetWindowLong(Handle, -16, previousStyle);
            Native.FrameChanged(Handle);
            Native.SetWindowPlacement(Handle, ref previousPlacement);
        }
        ApplyTheme(theme);
        LayoutWebView();
        PublishState();
    }

    void Post(object message)
    {
        if (view == null) return;
        try { view.PostJson(StarPort.Json.Serialize(message)); }
        catch (COMException) { } // The document can be between navigations.
    }

    void PublishState()
    {
        if (view != null) Post(new { channel = "starport-window", state = new { fullscreen, maximized = !fullscreen && Native.IsZoomed(Handle) } });
    }

    internal void HandleF11() { Post(new { channel = "starport-window", command = "f11" }); }
    internal void RequestClose() { if (IsHandleCreated) BeginInvoke((Action)Close); }

    internal void RaiseWindow()
    {
        if (Minimized) Native.ShowWindow(Handle, 9);
        Show();
        Activate();
        Native.SetForegroundWindow(Handle);
        FocusWebView();
    }

    internal void ReloadPage()
    {
        // The world dock releases fullscreen only through its in-world computer.
        if (view == null) return;
        if (CurrentUrl().AbsolutePath == "/" && opener == null)
            Post(new { channel = "starport-window", command = "runtimeReady" });
        else if (!Immersive) view.Reload();
    }

    Uri CurrentUrl()
    {
        string value;
        Uri url;
        if (view != null)
        {
            view.GetSource(out value);
            if (Uri.TryCreate(value, UriKind.Absolute, out url) && options.IsInternal(url)) return url;
        }
        return restore == null ? options.Url : new Uri(restore.Url);
    }

    internal WindowRestore CaptureRestore(int parent)
    {
        var placement = new Native.Placement { Length = Marshal.SizeOf(typeof(Native.Placement)) };
        Native.GetWindowPlacement(Handle, ref placement);
        if (fullscreen) placement = previousPlacement;
        var bounds = placement.Normal;
        if (!fullscreen && !Minimized && !Native.IsZoomed(Handle)) Native.GetWindowRect(Handle, out bounds);
        else
        {
            var monitor = Native.MonitorBounds(Native.MonitorFromWindow(Handle, 2));
            int dx = monitor.Work.Left - monitor.Screen.Left, dy = monitor.Work.Top - monitor.Screen.Top;
            bounds.Left += dx; bounds.Right += dx; bounds.Top += dy; bounds.Bottom += dy;
        }
        return new WindowRestore { Url = CurrentUrl().AbsoluteUri, Parent = parent, Name = windowName,
            Bounds = new[] { bounds.Left, bounds.Top, bounds.Right, bounds.Bottom }, Fullscreen = fullscreen,
            Minimized = Minimized, Maximized = placement.Show == 3 || (placement.Flags & 2) != 0, Lease = lease,
            Zoom = currentZoom, Immersive = Immersive, Storage = sessionStorage, Title = Text };
    }

    internal void PrepareRestorePopup(WindowRestore snapshot)
    {
        nextPopup = snapshot;
        view.ExecuteScript("window.open(" + StarPort.Json.Serialize(snapshot.Url) + "," +
            StarPort.Json.Serialize(String.IsNullOrEmpty(snapshot.Name) ? "_blank" : snapshot.Name) + "," +
            StarPort.Json.Serialize(String.IsNullOrEmpty(snapshot.Name) ? "popup,noopener" : "popup") + ")", IntPtr.Zero);
    }

    internal void RevealRestored()
    {
        Opacity = 1;
        if (restore.Minimized) Native.ShowWindow(Handle, 7);
    }

    string CurrentZoomKey()
    {
        string source;
        view.GetSource(out source);
        Uri url;
        return Uri.TryCreate(source, UriKind.Absolute, out url) ? options.ZoomKey(url) : null;
    }

    void ApplyZoom(double factor)
    {
        currentZoom = factor;
        controller.SetZoomFactor(factor);
    }

    internal void ZoomFactorChanged()
    {
        if (controller == null || zoomNavigation.HasValue || zoomKey == null || CurrentZoomKey() != zoomKey) return;
        double factor;
        controller.GetZoomFactor(out factor);
        if (!ZoomStore.IsValid(factor) || Math.Abs(factor - currentZoom) < 0.000001) return;
        currentZoom = factor;
        zoomStore.Save(zoomKey, factor);
        if (Form.ActiveForm == this) PublishZoom(factor);
    }

    void PublishZoom(double factor) { Post(new { channel = "starport-window", zoom = factor }); }

    void SetUserZoom(double factor)
    {
        ApplyZoom(factor);
        if (zoomKey != null && CurrentZoomKey() == zoomKey) zoomStore.Save(zoomKey, factor);
        PublishZoom(factor);
    }

    bool PrepareUserZoom()
    {
        if (controller == null) return false;
        if (!zoomNavigation.HasValue) return true;
        // A committed document can accept input while its subresources are still loading.
        string activeKey = CurrentZoomKey();
        if (activeKey == null || activeKey != pendingZoomKey) return false;
        zoomKey = activeKey;
        zoomNavigationEdited = true;
        return true;
    }

    internal void StepZoom(int direction)
    {
        if (!PrepareUserZoom()) return;
        double factor;
        controller.GetZoomFactor(out factor);
        SetUserZoom(ZoomStore.Step(ZoomStore.IsValid(factor) ? factor : currentZoom, direction));
    }

    internal void ResetZoom()
    {
        if (!PrepareUserZoom()) return;
        SetUserZoom(1.0);
    }

    internal void Navigate(NavigationArgs args)
    {
        string value;
        args.GetUri(out value);
        Uri url;
        if (Uri.TryCreate(value, UriKind.Absolute, out url) && (options.IsInternal(url) ||
            url.Scheme == "blob" || url.AbsoluteUri == "about:blank"))
        {
            ulong id;
            args.GetId(out id);
            taskbarNavigation++;
            if (voice != null) { voice.Dispose(); voice = null; }
            zoomNavigation = id;
            pendingZoomKey = options.ZoomKey(url);
            zoomNavigationEdited = false;
            if (pendingZoomKey != null) ApplyZoom(zoomStore.Get(pendingZoomKey));
            return;
        }
        args.SetCancel(1);
        OpenExternal(url);
    }

    internal void Popup(NewWindowArgs args)
    {
        string value;
        args.GetUri(out value);
        Uri url;
        Uri.TryCreate(value, UriKind.Absolute, out url);
        bool internalPopup = options.IsInternal(url) || String.IsNullOrEmpty(value) || value == "about:blank";
        args.SetHandled(1);
        if (!internalPopup) { OpenExternal(url); return; }
        if (url != null && url.AbsolutePath.StartsWith("/api/", StringComparison.Ordinal))
        {
            BeginInvoke((Action)(() => view.Navigate(url.AbsoluteUri)));
            return;
        }
        Deferral deferral;
        args.GetDeferral(out deferral);
        BeginInvoke((Action)(() => {
            var snapshot = nextPopup;
            nextPopup = null;
            var popup = new DesktopWindow(options, this, session, snapshot);
            if (session != null) session.Track(popup);
            popup.attachPopup = target => {
                try { if (target != null) args.SetNewWindow(target); }
                finally { deferral.Complete(); }
            };
            popup.Show();
            popup.ApplyTheme(theme);
            try { popup.InitController(environment); }
            catch (Exception error) { popup.Fail(error); }
        }));
    }

    static void OpenExternal(Uri url)
    {
        if (url == null || (url.Scheme != "https" && url.Scheme != "http" && url.Scheme != "mailto")) return;
        try { Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception) { }
    }

    static string Field(Dictionary<string, object> message, string name)
    {
        object value;
        return message.TryGetValue(name, out value) ? (value as string ?? "") : "";
    }

    internal void MessageReceived(MessageArgs args)
    {
        string source, actual, json;
        args.GetSource(out source);
        view.GetSource(out actual);
        Uri origin, current;
        if (!Uri.TryCreate(source, UriKind.Absolute, out origin) || !Uri.TryCreate(actual, UriKind.Absolute, out current) ||
            !Options.SameOrigin(origin, current) || !options.IsInternal(origin) || !options.IsInternal(current)) return;
        args.GetJson(out json);
        Dictionary<string, object> message;
        try { message = StarPort.Json.Deserialize<Dictionary<string, object>>(json); }
        catch (ArgumentException) { return; }
        catch (InvalidOperationException) { return; }
        if (message == null || Field(message, "channel") != "starport-window") return;
        string value = Field(message, "value"), id = Field(message, "id");
        switch (Field(message, "action"))
        {
            case "state": PublishState(); break;
            case "voice":
                if (opener != null || options.GroupOrigin != null || !options.IsLocal(current) ||
                    !Options.SameOrigin(options.Url, current) || origin.AbsolutePath != current.AbsolutePath ||
                    (current.AbsolutePath != "/" && current.AbsolutePath != "/index.html")) break;
                if (voice == null && value == "register") voice = new VoiceInput(Handle, Post);
                if (voice != null) voice.Message(value, id, name => Field(message, name));
                break;
            case "session":
                if (session == null || !options.IsLocal(current)) break;
                Immersive = Field(message, "immersive") == "1";
                windowName = Field(message, "name");
                object storage;
                if (message.TryGetValue("storage", out storage) && storage is Dictionary<string, object>)
                {
                    sessionStorage = new Dictionary<string, string>();
                    foreach (var entry in (Dictionary<string, object>)storage)
                        if (entry.Key.StartsWith("starport-world-", StringComparison.Ordinal) && entry.Value is string)
                            sessionStorage[entry.Key] = (string)entry.Value;
                }
                if (current.AbsolutePath == "/")
                {
                    session.SetLanguage(Field(message, "language"));
                    string committedTheme = Field(message, "theme");
                    if (!String.IsNullOrEmpty(committedTheme)) session.SetTheme(committedTheme);
                }
                break;
            case "title":
                var title = Options.CleanTitle(value);
                if (title.Length != 0 && !title.StartsWith("StarPort-fs-", StringComparison.Ordinal)) Text = title;
                break;
            case "setTheme":
                string color = Field(message, "color");
                if (Regex.IsMatch(color, @"^#[A-Fa-f0-9]{6}\z")) ApplyTheme(ColorTranslator.FromHtml(color));
                string themeName = Field(message, "theme");
                if (session != null && options.IsLocal(current) && !String.IsNullOrEmpty(themeName)) session.SetTheme(themeName);
                break;
            case "minimize": Native.PostMessage(Handle, 0x0112, new IntPtr(0xF020), IntPtr.Zero); break;
            case "toggleMaximize": if (!fullscreen) Native.PostMessage(Handle, 0x0112, new IntPtr(Native.IsZoomed(Handle) ? 0xF120 : 0xF030), IntPtr.Zero); break;
            case "close": RequestClose(); break;
            case "resetZoom": ResetZoom(); break;
            case "zoomIn": StepZoom(1); break;
            case "zoomOut": StepZoom(-1); break;
            case "startDrag":
                if (!fullscreen && Native.GetAsyncKeyState(Native.GetSystemMetrics(23) != 0 ? 2 : 1) < 0)
                {
                    Native.Point point;
                    Native.GetCursorPos(out point);
                    Native.ReleaseCapture();
                    Native.PostMessage(Handle, 0xa1, new IntPtr(2), new IntPtr((point.Y << 16) | (point.X & 0xffff)));
                }
                break;
            case "fullscreen":
                bool before = fullscreen;
                string requestedLease = Field(message, "lease");
                if (value == "toggle" && fullscreen) SetFullscreen(false);
                else if ((value == "enter" || value == "toggle") && !fullscreen)
                {
                    SetFullscreen(true);
                    lease = Guid.NewGuid().ToString("N");
                }
                if (value == "exit" && lease.Length != 0 && requestedLease == lease) SetFullscreen(false);
                bool ok = value == "toggle" || value == "enter" || value == "exit" || value == "status";
                bool ownsLease = requestedLease == lease || (!before && fullscreen && (value == "enter" || value == "toggle"));
                Post(new { channel = "starport-window", id, result = new { ok, fullscreen, changed = before != fullscreen, lease = ownsLease ? lease : "" } });
                break;
            case "openGroup":
                bool opened = options.GroupOrigin == null && options.IsLocal(origin) && options.IsLocal(current) &&
                    OpenGroup(Field(message, "url"), Field(message, "launchCode"), Field(message, "roomId"));
                Post(new { channel = "starport-window", id, result = new { ok = opened, opened } });
                break;
            case "taskbarStatus":
            case "taskbarPin":
                if (taskbarToken != null && Field(message, "token") == taskbarToken &&
                    options.IsTaskbarPage(origin) && options.IsTaskbarPage(current))
                    HandleTaskbarRequest(id, Field(message, "action") == "taskbarPin");
                break;
        }
    }

    void HandleTaskbarRequest(string id, bool request)
    {
        if (taskbarBusy || (request && (!Visible || Minimized || Native.GetForegroundWindow() != Handle)))
        {
            Post(new { channel = "starport-window", id, result = new { status = request ? "ready" : "manual" } });
            return;
        }
        taskbarBusy = true;
        int navigation = taskbarNavigation;
        Func<bool> onWelcomePage = () => {
            if (view == null || navigation != taskbarNavigation) return false;
            string source;
            Uri url;
            view.GetSource(out source);
            return Uri.TryCreate(source, UriKind.Absolute, out url) && options.IsTaskbarPage(url);
        };
        BeginInvoke((Action)(async () => {
            try
            {
                if (!onWelcomePage()) return;
                string status = await TaskbarPin.Run(request, () =>
                    onWelcomePage() && Visible && !Minimized && Native.GetForegroundWindow() == Handle);
                if (onWelcomePage()) Post(new { channel = "starport-window", id, result = new { status } });
            }
            catch (COMException) { } // The WebView can close during the asynchronous request.
            finally { taskbarBusy = false; }
        }));
    }

    bool OpenGroup(string value, string code, string room)
    {
        try
        {
            Uri url = Options.HttpUrl(value);
            bool localGroup = options.IsLocal(url) && Options.LocalGroup.IsMatch(url.AbsolutePath);
            if (url.Query.Length != 0 || url.Fragment.Length != 0 || (!localGroup && url.AbsolutePath != "/")) return false;
            if (localGroup && (code.Length != 0 || room.Length != 0)) return false;
            string fragment = code.Length == 0 ? "" : "#connect=" + code + (room.Length == 0 ? "" : "&room=" + room);
            if ((fragment.Length != 0 && !Options.Connect.IsMatch(fragment)) || (room.Length != 0 && fragment.Length == 0)) return false;
            string arguments = "--url " + StarPort.Quote(url.AbsoluteUri + fragment) + " --group-origin " + StarPort.Quote(Options.Authority(url)) +
                " --local-origin " + StarPort.Quote(Options.Authority(options.LocalOrigin)) + " --user-data-dir " + StarPort.Quote(options.Profile);
            Process.Start(new ProcessStartInfo(Application.ExecutablePath, arguments) { UseShellExecute = false });
            return true;
        }
        catch (ArgumentException) { return false; }
        catch (System.ComponentModel.Win32Exception) { return false; }
    }
}

internal static class Runtime
{
    const string Client = @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    internal const string FallbackMarker = "[STARPORT_BROWSER_FALLBACK]";
    internal const string FallbackNotice = "Starport could not start its WebView2 window and opened in browser mode.\n星港未能启动 WebView2 窗口，已切换到浏览器模式。";
    static IntPtr library;

    [UnmanagedFunctionPointer(CallingConvention.StdCall, CharSet = CharSet.Unicode)]
    delegate int CreateEnvironment([MarshalAs(UnmanagedType.I1)] bool checkRunning, int runtimeType,
        string profile, IntPtr options, EnvironmentCompleted callback);

    internal static void Load(string profile, EnvironmentCompleted callback)
    {
        if (library == IntPtr.Zero) library = FindLibrary();
        if (library == IntPtr.Zero) throw new DllNotFoundException("The WebView2 Evergreen Runtime is unavailable.");
        var address = Native.GetProcAddress(library, "CreateWebViewEnvironmentWithOptionsInternal");
        if (address == IntPtr.Zero) throw new EntryPointNotFoundException("The WebView2 environment loader is unavailable.");
        Directory.CreateDirectory(profile);
        var create = (CreateEnvironment)Marshal.GetDelegateForFunctionPointer(address, typeof(CreateEnvironment));
        // Installed (Evergreen) runtime, sharing an existing browser process for the same profile.
        Marshal.ThrowExceptionForHR(create(true, 0, profile, IntPtr.Zero, callback));
    }

    static IntPtr FindLibrary()
    {
        string arch = Native.ProcessArchitecture();
        foreach (var path in LibraryPaths(arch))
        {
            var found = Native.LoadLibraryEx(path, IntPtr.Zero, 0x1100);
            if (found == IntPtr.Zero) continue;
            if (Native.GetProcAddress(found, "CreateWebViewEnvironmentWithOptionsInternal") != IntPtr.Zero) return found;
            Native.FreeLibrary(found);
        }
        return IntPtr.Zero;
    }

    static IEnumerable<string> LibraryPaths(string architecture)
    {
        foreach (var hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
            foreach (var registryView in new[] { RegistryView.Registry32, RegistryView.Registry64 })
                using (var root = RegistryKey.OpenBaseKey(hive, registryView))
                using (var key = root.OpenSubKey(Client))
                {
                    if (key == null) continue;
                    Version version;
                    if (!Version.TryParse(key.GetValue("pv") as string, out version)) continue;
                    var location = key.GetValue("location") as string;
                    if (String.IsNullOrEmpty(location))
                    {
                        var baseFolder = hive == RegistryHive.CurrentUser ? Environment.SpecialFolder.LocalApplicationData : Environment.SpecialFolder.ProgramFilesX86;
                        location = Path.Combine(Environment.GetFolderPath(baseFolder), "Microsoft", "EdgeWebView", "Application");
                    }
                    string path;
                    try
                    {
                        if (!Path.IsPathRooted(location)) continue;
                        path = RuntimeLibrary(Path.Combine(location, version.ToString()), architecture);
                    }
                    catch (ArgumentException) { continue; }
                    if (path != null) yield return path;
                }

        // Edge updates can leave pv behind the files on disk. Only enumerate standard install roots.
        foreach (var path in CandidateLibraries(architecture, StandardRoots())) yield return path;
    }

    static string RuntimeLibrary(string folder, string architecture)
    {
        string dll = Path.Combine(folder, "EBWebView", architecture, "EmbeddedBrowserWebView.dll");
        return File.Exists(Path.Combine(folder, "msedgewebview2.exe")) && File.Exists(dll) ? dll : null;
    }

    static IEnumerable<string> StandardRoots()
    {
        foreach (var folder in new[] { Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles,
            Environment.SpecialFolder.LocalApplicationData })
        {
            string baseFolder = Environment.GetFolderPath(folder);
            if (!String.IsNullOrEmpty(baseFolder)) yield return Path.Combine(baseFolder, "Microsoft", "EdgeWebView", "Application");
        }
    }

    internal static string[] CandidateLibraries(string architecture, IEnumerable<string> roots)
    {
        var candidates = new List<KeyValuePair<Version, string>>();
        foreach (var root in roots)
        {
            if (String.IsNullOrEmpty(root) || !Path.IsPathRooted(root)) continue;
            string[] folders;
            try { folders = Directory.GetDirectories(root); }
            catch (IOException) { continue; }
            catch (UnauthorizedAccessException) { continue; }
            catch (ArgumentException) { continue; }
            catch (NotSupportedException) { continue; }
            foreach (var folder in folders)
            {
                Version version;
                string name = Path.GetFileName(folder);
                if (!Version.TryParse(name, out version) || version.Revision < 0 || version.Major == 0 || version.ToString() != name) continue;
                string path = RuntimeLibrary(folder, architecture);
                if (path != null) candidates.Add(new KeyValuePair<Version, string>(version, path));
            }
        }
        candidates.Sort((left, right) => right.Key.CompareTo(left.Key));
        return candidates.ConvertAll(pair => pair.Value).ToArray();
    }
}

public static class Native
{
    internal const int OverlappedWindow = 0x00cf0000;
    internal const int Caption = 0x00c00000;
    [StructLayout(LayoutKind.Sequential)] public struct Rect
    {
        internal int Left, Top, Right, Bottom;
        internal int Width { get { return Right - Left; } }
        internal int Height { get { return Bottom - Top; } }
        internal Rect FitWithin(Rect area)
        {
            int width = Math.Min(Width, area.Width), height = Math.Min(Height, area.Height);
            int left = Math.Max(area.Left, Math.Min(Left, area.Right - width));
            int top = Math.Max(area.Top, Math.Min(Top, area.Bottom - height));
            return new Rect { Left = left, Top = top, Right = left + width, Bottom = top + height };
        }
    }
    [StructLayout(LayoutKind.Sequential)] internal struct Point { internal int X, Y; }
    [StructLayout(LayoutKind.Sequential)] internal struct MinMaxInfo { internal Point Reserved, MaxSize, MaxPosition, MinTrack, MaxTrack; }
    [StructLayout(LayoutKind.Sequential)] public struct WebColor { internal byte A, R, G, B; }
    [StructLayout(LayoutKind.Sequential)] internal struct Monitor { internal int Size; internal Rect Screen, Work; internal int Flags; }
    [StructLayout(LayoutKind.Sequential)] internal struct Placement { internal int Length, Flags, Show; internal Point Min, Max; internal Rect Normal; }
    [StructLayout(LayoutKind.Sequential)] struct AppBarData
    {
        internal int Size;
        internal IntPtr Window;
        internal uint Callback, Edge;
        internal Rect Bounds;
        internal IntPtr Param;
    }
    [StructLayout(LayoutKind.Sequential)] struct SystemInfo
    {
        internal ushort Architecture, Reserved;
        internal uint PageSize;
        internal IntPtr MinimumAddress, MaximumAddress, ProcessorMask;
        internal uint ProcessorCount, ProcessorType, AllocationGranularity;
        internal ushort ProcessorLevel, ProcessorRevision;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] internal static extern IntPtr LoadLibraryEx(string path, IntPtr file, int flags);
    [DllImport("kernel32.dll")] internal static extern bool FreeLibrary(IntPtr library);
    [DllImport("kernel32.dll", ExactSpelling = true)] internal static extern IntPtr GetProcAddress(IntPtr library, string name);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr handle, int attr, ref int value, int size);
    [DllImport("kernel32.dll")] static extern void GetSystemInfo(out SystemInfo info);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern int GetDpiForWindow(IntPtr handle);
    [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, uint dpi);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadImage(IntPtr module, IntPtr name, uint type, int width, int height, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr handle, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
    [DllImport("user32.dll", EntryPoint = "SetClassLongPtrW")] static extern IntPtr SetClassLongPtr64(IntPtr handle, int index, IntPtr value);
    [DllImport("user32.dll", EntryPoint = "SetClassLongW")] static extern int SetClassLong32(IntPtr handle, int index, int value);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out int x, out int y);
    [DllImport("shell32.dll")] static extern UIntPtr SHAppBarMessage(uint message, ref AppBarData data);
    [DllImport("kernel32.dll")] internal static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] internal static extern bool IsZoomed(IntPtr handle);
    [DllImport("user32.dll")] internal static extern short GetKeyState(int key);
    [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr handle);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr handle);
    [DllImport("user32.dll")] internal static extern bool AllowSetForegroundWindow(int processId);
    [DllImport("user32.dll")] internal static extern IntPtr GetFocus();
    [StructLayout(LayoutKind.Sequential)]
    struct GuiThreadInfo
    {
        internal int Size, Flags;
        internal IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        internal Rect CaretRect;
    }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
    internal static IntPtr ForegroundFocus()
    {
        var info = new GuiThreadInfo { Size = Marshal.SizeOf(typeof(GuiThreadInfo)) };
        return GetGUIThreadInfo(0, ref info) ? info.Focus : GetFocus();
    }
    [DllImport("user32.dll")] internal static extern bool IsChild(IntPtr handle, IntPtr child);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr handle, out int processId);
    [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr handle, out Rect bounds);
    [DllImport("user32.dll")] internal static extern bool GetClientRect(IntPtr handle, out Rect bounds);
    [DllImport("user32.dll")] internal static extern IntPtr MonitorFromRect(ref Rect bounds, int flags);
    [DllImport("user32.dll")] internal static extern IntPtr MonitorFromPoint(Point point, int flags);
    [DllImport("user32.dll")] internal static extern IntPtr MonitorFromWindow(IntPtr handle, int flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr handle, ref Monitor info);
    [DllImport("user32.dll")] internal static extern bool ShowWindow(IntPtr handle, int command);
    [DllImport("user32.dll")] internal static extern bool GetWindowPlacement(IntPtr handle, ref Placement placement);
    [DllImport("user32.dll")] internal static extern bool SetWindowPlacement(IntPtr handle, ref Placement placement);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetWindowLong(IntPtr handle, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int SetWindowLong(IntPtr handle, int index, int value);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr handle, IntPtr after, int x, int y, int width, int height, int flags);
    [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] internal static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] internal static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] internal static extern bool ReleaseCapture();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern bool PostMessage(IntPtr handle, int msg, IntPtr wParam, IntPtr lParam);

    internal static int DwmSet(IntPtr handle, int attr, int value) { return DwmSetWindowAttribute(handle, attr, ref value, 4); }
    internal static void EnablePerMonitorDpi()
    {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; }  // Per-monitor V2
        catch (EntryPointNotFoundException) { }
        SetProcessDPIAware();
    }
    internal static int WindowDpi(IntPtr handle)
    {
        try { return Math.Max(96, GetDpiForWindow(handle)); }
        catch (EntryPointNotFoundException) { return 96; }
    }
    static int IconMetric(int index, int dpi)
    {
        try { return GetSystemMetricsForDpi(index, (uint)dpi); }
        catch (EntryPointNotFoundException) { return GetSystemMetrics(index); }
    }
    static IntPtr LoadAppIcon(int dpi, bool small)
    {
        // csc /win32icon embeds the full ICO as the executable's icon group 32512.
        var module = Marshal.GetHINSTANCE(typeof(StarPort).Module);
        return LoadImage(module, new IntPtr(32512), 1 /* IMAGE_ICON */,
            IconMetric(small ? 49 : 11, dpi), IconMetric(small ? 50 : 12, dpi), 0);
    }
    static IntPtr classSmallIcon, classLargeIcon;
    // The taskbar falls back to the class icon when a busy window does not answer WM_GETICON.
    // Every window of the class shares these handles, so they live as long as the process.
    internal static void SetClassIcons(IntPtr handle, int dpi)
    {
        if (classSmallIcon == IntPtr.Zero) classSmallIcon = LoadAppIcon(dpi, true);
        if (classLargeIcon == IntPtr.Zero) classLargeIcon = LoadAppIcon(dpi, false);
        SetClassIcon(handle, -34 /* GCLP_HICONSM */, classSmallIcon);
        SetClassIcon(handle, -14 /* GCLP_HICON */, classLargeIcon);
    }
    static void SetClassIcon(IntPtr handle, int index, IntPtr icon)
    {
        if (icon == IntPtr.Zero) return;
        if (IntPtr.Size == 8) SetClassLongPtr64(handle, index, icon);
        else SetClassLong32(handle, index, icon.ToInt32());
    }
    internal static void SetWindowIcon(IntPtr handle, int dpi, bool small, ref IntPtr current)
    {
        var icon = LoadAppIcon(dpi, small);
        if (icon == IntPtr.Zero) return;
        SendMessage(handle, 0x0080 /* WM_SETICON */, new IntPtr(small ? 0 : 1), icon);
        ReleaseIcon(ref current);
        current = icon;
    }
    internal static void ReleaseIcon(ref IntPtr icon)
    {
        if (icon != IntPtr.Zero) DestroyIcon(icon);
        icon = IntPtr.Zero;
    }
    internal static int MonitorDpi(IntPtr monitor)
    {
        try
        {
            int x, y;
            if (GetDpiForMonitor(monitor, 0, out x, out y) == 0) return x;
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
        return 96;
    }
    internal static int Scale(int logical, int dpi) { return (logical * dpi + 48) / 96; }
    internal static string ProcessArchitecture()
    {
        if (IntPtr.Size == 4) return "x86";
        SystemInfo info;
        GetSystemInfo(out info);
        return info.Architecture == 12 ? "arm64" : "x64";
    }
    internal static Monitor MonitorBounds(IntPtr handle)
    {
        var info = new Monitor { Size = Marshal.SizeOf(typeof(Monitor)) };
        GetMonitorInfo(handle, ref info);
        return info;
    }
    internal static Rect FramedWorkArea(Monitor monitor)
    {
        var work = monitor.Work;
        if (work.Width != monitor.Screen.Width || work.Height != monitor.Screen.Height) return work;

        // A hidden taskbar may reserve no work area. Keep its reveal edge reachable.
        var data = new AppBarData { Size = Marshal.SizeOf(typeof(AppBarData)) };
        uint primaryEdge = 4;
        if ((SHAppBarMessage(4, ref data).ToUInt64() & 1) != 0 &&
            SHAppBarMessage(5, ref data) != UIntPtr.Zero &&
            data.Bounds.Left < work.Right && data.Bounds.Right > work.Left &&
            data.Bounds.Top < work.Bottom && data.Bounds.Bottom > work.Top)
            primaryEdge = data.Edge;

        for (uint edge = 0; edge < 4; edge++)
        {
            data.Edge = edge;
            data.Bounds = monitor.Screen;
            if (edge != primaryEdge && SHAppBarMessage(0x0b, ref data) == UIntPtr.Zero) continue;
            switch (edge)
            {
                case 0: work.Left += 2; break;
                case 1: work.Top += 2; break;
                case 2: work.Right -= 2; break;
                case 3: work.Bottom -= 2; break;
            }
        }
        return work;
    }
    internal static void Position(IntPtr handle, Rect rect, int flags)
    {
        SetWindowPos(handle, IntPtr.Zero, rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top, flags);
    }
    internal static void FrameChanged(IntPtr handle) { SetWindowPos(handle, IntPtr.Zero, 0, 0, 0, 0, 0x37); }
}

// Minimal Win32 WebView2 COM declarations. Unused slots retain their positions in the SDK ABI.
// https://learn.microsoft.com/microsoft-edge/webview2/reference/win32/webview2-idl
[ComImport, Guid("B96D755E-0319-4E92-A296-23436F46A1FC"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface EnvironmentView { void CreateController(IntPtr handle, ControllerCompleted callback); }

[ComImport, Guid("4D00C0D1-9434-4EB6-8078-8697A560334F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface Controller
{
    void GetVisible(); void SetVisible(); void GetBounds();
    void SetBounds(Native.Rect bounds);
    void GetZoomFactor(out double factor);
    void SetZoomFactor(double factor);
    void AddZoomChanged(ZoomChanged callback, out long token);
    void RemoveZoomChanged(long token);
    void SetBoundsAndZoomFactor(Native.Rect bounds, double factor);
    [PreserveSig] int MoveFocus(int reason);
    void AddMoveFocus(); void RemoveMoveFocus(); void AddGotFocus(); void RemoveGotFocus(); void AddLostFocus(); void RemoveLostFocus();
    void AddAccelerator(AcceleratorEvent callback, out long token);
    void RemoveAccelerator(); void GetParent(); void SetParent();
    void NotifyPosition();
    void Close();
    void GetWebView(out WebView view);
}

[ComImport, Guid("C979903E-D4CA-4228-92EB-47EE3FA96EAB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface Controller2
{
    void _VtblGap1_23();
    void GetBackground();
    void SetBackground(Native.WebColor color);
}

[ComImport, Guid("76ECEACB-0462-4D94-AC83-423A6793775E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface WebView
{
    void GetSettings();
    void GetSource([MarshalAs(UnmanagedType.LPWStr)] out string uri);
    void Navigate([MarshalAs(UnmanagedType.LPWStr)] string uri);
    void NavigateToString();
    void AddNavigationStarting(NavigationStarting callback, out long token);
    void RemoveNavigationStarting(); void AddContentLoading(); void RemoveContentLoading(); void AddSourceChanged();
    void RemoveSourceChanged(); void AddHistoryChanged(); void RemoveHistoryChanged();
    void AddNavigationCompleted(NavigationCompleted callback, out long token);
    void RemoveNavigationCompleted(); void AddFrameNavigationStarting(); void RemoveFrameNavigationStarting();
    void AddFrameNavigationCompleted(); void RemoveFrameNavigationCompleted(); void AddScriptDialogOpening(); void RemoveScriptDialogOpening();
    void AddPermissionRequested(); void RemovePermissionRequested(); void AddProcessFailed(); void RemoveProcessFailed();
    void AddInitScript([MarshalAs(UnmanagedType.LPWStr)] string script, ScriptCompleted callback);
    void RemoveInitScript();
    void ExecuteScript([MarshalAs(UnmanagedType.LPWStr)] string script, IntPtr callback);
    void CapturePreview(); void Reload();
    void PostJson([MarshalAs(UnmanagedType.LPWStr)] string json);
    void PostString();
    void AddWebMessage(WebMessage callback, out long token);
    void RemoveWebMessage(); void CallDevTools(); void GetBrowserPid(); void CanGoBack(); void CanGoForward();
    void GoBack(); void GoForward(); void GetDevToolsReceiver(); void Stop();
    void AddNewWindow(NewWindow callback, out long token);
    void RemoveNewWindow(); void AddTitleChanged(); void RemoveTitleChanged(); void GetTitle();
    void AddHostObject(); void RemoveHostObject();
    void OpenDevTools();
    void AddFullScreenElementChanged(); void RemoveFullScreenElementChanged(); void ContainsFullScreenElement();
    void AddWebResourceRequested(); void RemoveWebResourceRequested(); void AddWebResourceFilter(); void RemoveWebResourceFilter();
    void AddWindowClose(WindowClose callback, out long token);
}

[ComImport, Guid("0F99A40C-E962-4207-9E92-E3D542EFF849"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface MessageArgs
{
    void GetSource([MarshalAs(UnmanagedType.LPWStr)] out string source);
    void GetJson([MarshalAs(UnmanagedType.LPWStr)] out string json);
}

[ComImport, Guid("5B495469-E119-438A-9B18-7604F25F2E49"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface NavigationArgs
{
    void GetUri([MarshalAs(UnmanagedType.LPWStr)] out string uri);
    void GetUserInitiated(); void GetRedirected(); void GetHeaders(); void GetCancel();
    void SetCancel(int value);
    void GetId(out ulong id);
}

[ComImport, Guid("30D68B7D-20D9-4752-A9CA-EC8448FBB5C1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface NavigationCompletedArgs
{
    void GetSuccess(out int success);
    void GetWebErrorStatus(out int status);
    void GetId(out ulong id);
}

[ComImport, Guid("34ACB11C-FC37-4418-9132-F9C21D1EAFB9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface NewWindowArgs
{
    void GetUri([MarshalAs(UnmanagedType.LPWStr)] out string uri);
    void SetNewWindow(WebView window);
    void GetNewWindow();
    void SetHandled(int value);
    void GetHandled(); void GetUserInitiated();
    void GetDeferral(out Deferral deferral);
}

[ComImport, Guid("C10E7F7B-B585-46F0-A623-8BEFBF3E4EE0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface Deferral { void Complete(); }

[ComImport, Guid("9F760F8A-FB79-42BE-9990-7B56900FA9C7"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface AcceleratorArgs
{
    void GetKind(out int kind);
    void GetVirtualKey(out int key);
    void GetKeyLParam(out int value);
    void GetPhysicalKey(); void GetHandled();
    void SetHandled(int value);
}

[ComVisible(true), Guid("4E8A3389-C9D8-4BD2-B6B5-124FEE6CC14D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface EnvironmentCompleted { [PreserveSig] int Invoke(int error, EnvironmentView environment); }
[ComVisible(true), Guid("6C4819F3-C9B7-4260-8127-C9F5BDE7F68C"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ControllerCompleted { [PreserveSig] int Invoke(int error, Controller controller); }
[ComVisible(true), Guid("B99369F3-9B11-47B5-BC6F-8E7895FCEA17"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ScriptCompleted { [PreserveSig] int Invoke(int error, [MarshalAs(UnmanagedType.LPWStr)] string id); }
[ComVisible(true), Guid("9ADBE429-F36D-432B-9DDC-F8881FBD76E3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface NavigationStarting { [PreserveSig] int Invoke(WebView sender, NavigationArgs args); }
[ComVisible(true), Guid("D33A35BF-1C49-4F98-93AB-006E0533FE1C"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface NavigationCompleted { [PreserveSig] int Invoke(WebView sender, NavigationCompletedArgs args); }
[ComVisible(true), Guid("57213F19-00E6-49FA-8E07-898EA01ECBD2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface WebMessage { [PreserveSig] int Invoke(WebView sender, MessageArgs args); }
[ComVisible(true), Guid("D4C185FE-C81C-4989-97AF-2D3FA7AB5651"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface NewWindow { [PreserveSig] int Invoke(WebView sender, NewWindowArgs args); }
[ComVisible(true), Guid("5C19E9E0-092F-486B-AFFA-CA8231913039"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface WindowClose { [PreserveSig] int Invoke(WebView sender, IntPtr args); }
[ComVisible(true), Guid("B29C7E28-FA79-41A8-8E44-65811C76DCB2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface AcceleratorEvent { [PreserveSig] int Invoke(Controller sender, AcceleratorArgs args); }
[ComVisible(true), Guid("B52D71D6-C4DF-4543-A90C-64A3E60F38CB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ZoomChanged { [PreserveSig] int Invoke(Controller sender, IntPtr args); }

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class Callbacks : EnvironmentCompleted, ControllerCompleted, ScriptCompleted, NavigationStarting,
    NavigationCompleted, WebMessage, NewWindow, WindowClose, AcceleratorEvent, ZoomChanged
{
    readonly DesktopWindow window;
    internal Callbacks(DesktopWindow window) { this.window = window; }
    int Run(Action action)
    {
        if (window.IsDisposed) return 0;
        try { action(); return 0; }
        catch (Exception error) { return window.Fail(error); }
    }
    public int Invoke(int error, EnvironmentView result) { return Run(() => { Marshal.ThrowExceptionForHR(error); window.InitController(result); }); }
    public int Invoke(int error, Controller result) { return Run(() => { Marshal.ThrowExceptionForHR(error); window.InitView(result); }); }
    public int Invoke(int error, string id) { return Run(() => { Marshal.ThrowExceptionForHR(error); window.ScriptReady(); }); }
    public int Invoke(WebView sender, NavigationArgs args) { return Run(() => window.Navigate(args)); }
    public int Invoke(WebView sender, NavigationCompletedArgs args)
    {
        return Run(() => {
            int success;
            ulong id;
            args.GetSuccess(out success);
            args.GetId(out id);
            window.NavigationComplete(success, id);
        });
    }
    public int Invoke(WebView sender, MessageArgs args) { return Run(() => window.MessageReceived(args)); }
    public int Invoke(WebView sender, NewWindowArgs args) { return Run(() => window.Popup(args)); }
    public int Invoke(WebView sender, IntPtr args) { return Run(() => window.RequestClose()); }
    public int Invoke(Controller sender, IntPtr args) { return Run(window.ZoomFactorChanged); }
    public int Invoke(Controller sender, AcceleratorArgs args)
    {
        return Run(() => {
            int key, kind, keyFlags;
            args.GetVirtualKey(out key);
            bool zoomModifiers = Native.GetKeyState(0x11) < 0 && Native.GetKeyState(0x12) >= 0 &&
                Native.GetKeyState(0x5b) >= 0 && Native.GetKeyState(0x5c) >= 0;
            bool resetZoom = zoomModifiers && (key == 0x30 || key == 0x60) && Native.GetKeyState(0x10) >= 0;
            bool zoomIn = zoomModifiers && (key == 0xbb || key == 0x6b);
            bool zoomOut = zoomModifiers && (key == 0xbd || key == 0x6d);
            if (key != 0x7a && !resetZoom && !zoomIn && !zoomOut) return;
            args.GetKind(out kind);
            args.GetKeyLParam(out keyFlags);
            args.SetHandled(1);
            if (kind != 0) return;
            // WebView2's accelerator callback cannot itself call back into WebView2.
            if (zoomIn || zoomOut)
                window.BeginInvoke((Action)(() => window.StepZoom(zoomIn ? 1 : -1)));
            else if ((keyFlags & (1 << 30)) == 0)
            {
                window.BeginInvoke(resetZoom ? (Action)window.ResetZoom : window.HandleF11);
            }
        });
    }
}
