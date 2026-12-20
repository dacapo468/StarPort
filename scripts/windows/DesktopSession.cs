using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Management;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class WindowRestore
{
    public int Parent { get; set; }
    public int[] Bounds { get; set; }
    public bool Fullscreen { get; set; }
    public bool Maximized { get; set; }
    public bool Minimized { get; set; }
    public bool Immersive { get; set; }
    public string Lease { get; set; }
    public string Url { get; set; }
    public string Name { get; set; }
    public string Title { get; set; }
    public double Zoom { get; set; }
    public Dictionary<string, string> Storage { get; set; }
}

internal sealed class DesktopSession : IDisposable
{
    readonly Options options;
    readonly string data, instance, preferences;
    readonly Control dispatcher = new Control();
    readonly List<DesktopWindow> windows = new List<DesktopWindow>();
    readonly ApplicationContext context = new ApplicationContext();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 1000 };
    readonly Dictionary<string, string> translations =
        StarPort.Json.Deserialize<Dictionary<string, string>>(StarPort.ReadResource("StarPort.Tray.json"));
    readonly string executableHash = FileHash(Application.ExecutablePath);
    NotifyIcon tray;
    Icon icon;
    ContextMenuStrip menu;
    ToolStripMenuItem statusItem, openItem, restartItem, forceItem, exitItem;
    ToolStripSeparator separatorItem;
    TrayMenuRenderer menuRenderer;
    Font regularFont, boldFont, statusFont;
    int menuDpi;
    NamedPipeServerStream listening;
    Mutex owner;
    Dictionary<string, object> status;
    WindowRestore[] restore;
    DesktopWindow lastActive;
    int restoreIndex, exitCode, pipeGeneration;
    string serverIdentity, errorAt, themeName;
    bool stopping, operating, polling, preparing, replacing, reported, chinese, ownsInstance, statusAttention;

    DesktopSession(Options options)
    {
        this.options = options;
        data = Directory.GetParent(options.Profile).FullName;
        instance = InstanceName(data, options.LocalOrigin.Port);
        preferences = Path.Combine(data, "windows-tray-" + options.LocalOrigin.Port + ".json");
        var saved = ReadMap(preferences);
        reported = Flag(saved, "reported");
        chinese = Flag(saved, "chinese");
        themeName = NormalizeTheme(Value(saved, "theme"));
        Directory.CreateDirectory(data);
        var handle = dispatcher.Handle;
        try { serverIdentity = Value(ServerConfig(), "shutdownToken"); }
        catch (IOException) { }
        timer.Tick += async (sender, args) => await Poll();
    }

    internal static string InstanceName(string data, int port)
    {
        using (var hash = SHA256.Create())
        {
            var sid = WindowsIdentity.GetCurrent().User.Value;
            byte[] bytes = Encoding.UTF8.GetBytes(sid + "|" + Path.GetFullPath(data).TrimEnd('\\').ToUpperInvariant() + "|" + port);
            return "StarPort-" + BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").Substring(0, 32);
        }
    }

    static bool Enter(Mutex mutex, int timeout)
    {
        try { return mutex.WaitOne(timeout); }
        catch (AbandonedMutexException) { return true; }
    }

    internal static int Run(Options options)
    {
        using (var session = new DesktopSession(options))
        using (var gate = new Mutex(false, "Local\\" + session.instance + "-handoff"))
        using (var owner = new Mutex(false, "Local\\" + session.instance))
        {
            bool ownsGate = false;
            session.owner = owner;
            try
            {
                if (options.Handoff != null)
                {
                    if (!(ownsGate = Enter(gate, 0))) return 1;
                    session.StartRestore();
                    // Do not claim the instance until the old window set has yielded.
                    session.ownsInstance = Enter(owner, 5000);
                    if (!session.ownsInstance || session.stopping) return 1;
                }
                else
                {
                    var deadline = DateTime.UtcNow.AddSeconds(10);
                    while (DateTime.UtcNow < deadline)
                    {
                        if (Send(session.instance, "open"))
                        {
                            if (options.ReadyFile != null) File.WriteAllText(options.ReadyFile, "ready");
                            return 0;
                        }
                        if (!Enter(gate, 100)) continue;
                        try { session.ownsInstance = Enter(owner, 0); }
                        finally { gate.ReleaseMutex(); }
                        if (session.ownsInstance) break;
                    }
                    if (!session.ownsInstance) throw new IOException("Starport is already starting.");
                    session.Open();
                }
                session.CreateTray();
                session.Listen();
                if (options.Handoff != null) File.WriteAllText(options.Handoff + ".owned", "ready");
                if (ownsGate) { gate.ReleaseMutex(); ownsGate = false; }
                session.timer.Start();
                Application.Run(session.context);
                return session.exitCode;
            }
            finally
            {
                if (session.ownsInstance) owner.ReleaseMutex();
                if (ownsGate) gate.ReleaseMutex();
            }
        }
    }

    internal static bool Send(string name, string command)
    {
        try
        {
            using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.Out))
            {
                pipe.Connect(130);
                int receiver;
                if (GetNamedPipeServerProcessId(pipe.SafePipeHandle, out receiver))
                    Native.AllowSetForegroundWindow(receiver);
                pipe.WriteByte(command == "close" ? (byte)2 : (byte)1);
                return true;
            }
        }
        catch (TimeoutException) { return false; }
        catch (IOException) { return false; }
    }

    [DllImport("kernel32.dll")]
    static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out int processId);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CommandLineToArgvW(string command, out int count);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr pointer);

    // Only the installed launcher's local app window qualifies. A user's
    // normal browser, an unrelated --app, and group windows do not match.
    static bool IsLocalFallback(string command, string profile, int port)
    {
        if (String.IsNullOrEmpty(command)) return false;
        int count;
        var memory = CommandLineToArgvW(command, out count);
        if (memory == IntPtr.Zero) return false;
        try
        {
            int profiles = 0, apps = 0;
            bool noSync = false, firstRun = false;
            for (int i = 1; i < count; i++)
            {
                string arg = Marshal.PtrToStringUni(Marshal.ReadIntPtr(memory, i * IntPtr.Size));
                if (arg == "--disable-sync") noSync = true;
                if (arg == "--no-first-run") firstRun = true;
                if (arg.StartsWith("--type=", StringComparison.Ordinal)) return false;
                if (arg.StartsWith("--user-data-dir", StringComparison.OrdinalIgnoreCase))
                {
                    if (!String.Equals(arg, "--user-data-dir=" + profile, StringComparison.OrdinalIgnoreCase)) return false;
                    profiles++;
                }
                if (arg.StartsWith("--app=", StringComparison.Ordinal))
                {
                    if (arg != "--app=http://127.0.0.1:" + port) return false;
                    apps++;
                }
            }
            return profiles == 1 && apps == 1 && noSync && firstRun;
        }
        finally { LocalFree(memory); }
    }

    static bool CloseLocalFallback(string data, int port)
    {
        string profile = Path.GetFullPath(Path.Combine(data, "edge-window"));
        if (!Directory.Exists(profile)) return true;
        if ((File.GetAttributes(profile) & FileAttributes.ReparsePoint) != 0) return false;
        const string relative = @"Microsoft\Edge\Application\msedge.exe";
        string edge = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), relative);
        string edge86 = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), relative);
        int session;
        using (var self = Process.GetCurrentProcess()) session = self.SessionId;
        var before = DateTime.UtcNow;
        try
        {
            using (var search = new ManagementObjectSearcher(
                "SELECT ProcessId,CommandLine FROM Win32_Process WHERE Name='msedge.exe' AND SessionId=" + session))
            using (var results = search.Get())
            foreach (ManagementObject row in results)
            using (row)
            {
                if (!IsLocalFallback(row["CommandLine"] as string, profile, port)) continue;
                try
                {
                    using (var process = Process.GetProcessById(Convert.ToInt32(row["ProcessId"])))
                    {
                        if (process.HasExited || process.StartTime.ToUniversalTime() > before) continue;
                        string file = process.MainModule.FileName;
                        if (!String.Equals(file, edge, StringComparison.OrdinalIgnoreCase) &&
                            !String.Equals(file, edge86, StringComparison.OrdinalIgnoreCase)) continue;
                        // Let Edge flush its own profile. Do not kill processes,
                        // including if the window refuses or delays closing.
                        var deadline = DateTime.UtcNow.AddSeconds(8);
                        while (!process.HasExited && DateTime.UtcNow < deadline)
                        {
                            process.Refresh();
                            if (process.MainWindowHandle != IntPtr.Zero) process.CloseMainWindow();
                            if (process.WaitForExit(350)) break;
                        }
                        if (!process.HasExited) return false;
                    }
                }
                catch (ArgumentException) { } // Exited before we opened the process.
                catch (InvalidOperationException) { }
            }
        }
        catch (ManagementException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
        catch (System.ComponentModel.Win32Exception) { return false; }
        return true;
    }

    internal static bool CloseInstalled()
    {
        string data = Environment.GetEnvironmentVariable("HARNESS_HUB_DATA");
        if (String.IsNullOrEmpty(data))
            data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StarPort");
        var config = ReadMap(Path.Combine(data, "server.json"));
        int port = Count(config, "port");
        if (port <= 0) port = Count(ReadMap(Path.Combine(data, "package-port.json")), "port");
        if (port <= 0) return true;
        if (!CloseLocalFallback(data, port)) return false;
        var name = InstanceName(data, port);
        using (var gate = new Mutex(false, "Local\\" + name + "-handoff"))
        using (var owner = new Mutex(false, "Local\\" + name))
        {
            if (!Enter(gate, 6000)) return false;
            try
            {
                var deadline = DateTime.UtcNow.AddSeconds(6);
                while (DateTime.UtcNow < deadline)
                {
                    if (Enter(owner, 0)) { owner.ReleaseMutex(); return true; }
                    if (Send(name, "close"))
                    {
                        if (!Enter(owner, 6000)) return false;
                        owner.ReleaseMutex();
                        return true;
                    }
                }
                return false;
            }
            finally { gate.ReleaseMutex(); }
        }
    }

    async void Listen()
    {
        int generation = pipeGeneration;
        var security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
        while (generation == pipeGeneration)
        {
            bool retry = false;
            try
            {
                using (var pipe = new NamedPipeServerStream(instance, PipeDirection.In, 1,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 0, 0, security))
                {
                    listening = pipe;
                    await Task.Factory.FromAsync(pipe.BeginWaitForConnection, pipe.EndWaitForConnection, null);
                    var command = new byte[1];
                    using (var timeout = new CancellationTokenSource(1000))
                    using (timeout.Token.Register(() => pipe.Dispose()))
                        await pipe.ReadAsync(command, 0, 1, timeout.Token);
                    if (command[0] == 1) Open();
                    if (command[0] == 2) Finish();
                }
            }
            catch (ObjectDisposedException) { }
            catch (IOException) { retry = true; }
            catch (OperationCanceledException) { }
            finally { if (generation == pipeGeneration) listening = null; }
            if (retry && generation == pipeGeneration) await Task.Delay(120);
        }
    }

    internal void Track(DesktopWindow window)
    {
        windows.Add(window);
        window.Activated += (sender, args) => { if (!preparing) lastActive = window; };
    }

    DesktopWindow FindWindow()
    {
        return windows.FirstOrDefault(window => window.World && window.Immersive) ??
            windows.FirstOrDefault(window => window.Immersive) ??
            (windows.Contains(lastActive) ? lastActive : windows.FirstOrDefault());
    }

    void Open()
    {
        if (stopping || preparing || replacing) return;
        var window = FindWindow();
        if (window != null) { window.RaiseWindow(); return; }
        window = new DesktopWindow(options, null, this);
        Track(window);
        window.Show();
        window.Start();
    }

    internal void WindowReady(DesktopWindow window)
    {
        if (!preparing && options.ReadyFile != null)
        {
            File.WriteAllText(options.ReadyFile, "ready");
            options.ReadyFile = null;
        }
    }

    internal void WindowFailed(DesktopWindow window, Exception error)
    {
        if (preparing || options.ReadyFile != null || (tray == null && windows.Count == 1))
        {
            exitCode = 1;
            StarPort.ReportStartupError(options, error);
            if (!preparing) dispatcher.BeginInvoke((Action)Finish);
        }
    }

    internal void WindowClosed(DesktopWindow window, CloseReason reason)
    {
        windows.Remove(window);
        if (reason == CloseReason.WindowsShutDown || reason == CloseReason.TaskManagerClosing)
        {
            if (!stopping) dispatcher.BeginInvoke((Action)Finish);
            return;
        }
        if (windows.Count != 0 || stopping || preparing || exitCode != 0 || reported || tray == null) return;
        reported = true;
        SavePreferences();
        Notify("托盘｜星港仍在后台运行");
    }

    static string NormalizeTheme(string value)
    {
        return value == "sea" || value == "port" || value == "deep-space" || value == "light" ? value : "sea";
    }

    internal void SetLanguage(string language)
    {
        if ((language != "en" && language != "zh") || chinese == (language == "zh")) return;
        chinese = language == "zh";
        SavePreferences();
        UpdateMenu();
    }

    internal void SetTheme(string value)
    {
        if (value != "sea" && value != "port" && value != "deep-space" && value != "light") return;
        if (themeName == value) return;
        themeName = value;
        SavePreferences();
        ApplyMenuTheme();
        UpdateMenu();
    }

    void SavePreferences()
    {
        try { File.WriteAllText(preferences, StarPort.Json.Serialize(new { reported, chinese, theme = themeName })); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    string T(string key, int count = 0)
    {
        string translated;
        if (chinese || !translations.TryGetValue(key, out translated))
            translated = key.StartsWith("托盘｜", StringComparison.Ordinal) ? key.Substring(3) : key;
        return translated.Replace("{count}", count.ToString());
    }

    void CreateTray()
    {
        menu = new ContextMenuStrip { ShowImageMargin = false, ShowCheckMargin = false, AutoSize = true };
        menuRenderer = new TrayMenuRenderer(this);
        menu.Renderer = menuRenderer;
        openItem = new TrayMenuItem();
        statusItem = new TrayMenuItem { Enabled = false };
        separatorItem = new TraySeparator();
        restartItem = new TrayMenuItem();
        forceItem = new TrayMenuItem();
        exitItem = new TrayMenuItem();
        EnsureMenuFonts(CurrentTrayDpi());
        openItem.Click += (sender, args) => Open();
        restartItem.Click += async (sender, args) => await Act("restart");
        forceItem.Click += async (sender, args) => await Act("force");
        exitItem.Click += async (sender, args) => await Act("exit");
        menu.Items.AddRange(new ToolStripItem[] { openItem, statusItem, separatorItem, restartItem, forceItem, exitItem });
        menu.HandleCreated += (sender, args) => ApplyMenuWindowChrome();
        using (var stream = typeof(DesktopSession).Assembly.GetManifestResourceStream("StarPort.Icon.ico"))
            icon = new Icon(stream, SystemInformation.SmallIconSize);
        tray = new NotifyIcon { Icon = icon, Text = "Starport", ContextMenuStrip = menu, Visible = true };
        tray.MouseDoubleClick += (sender, args) => { if (args.Button == MouseButtons.Left) Open(); };
        menu.Opening += (sender, args) => {
            EnsureMenuFonts(CurrentTrayDpi());
            ApplyMenuTheme();
            UpdateMenu();
            ApplyMenuWindowChrome();
        };
        ApplyMenuTheme();
        UpdateMenu();
    }

    int CurrentTrayDpi()
    {
        var cursor = Cursor.Position;
        var monitor = Native.MonitorFromPoint(new Native.Point { X = cursor.X, Y = cursor.Y }, 2);
        int dpi = monitor != IntPtr.Zero ? Native.MonitorDpi(monitor) : 96;
        if (menu != null && menu.IsHandleCreated) dpi = Math.Max(dpi, Native.WindowDpi(menu.Handle));
        return Math.Max(96, dpi);
    }

    static Font CreateMenuFont(float pixelSize, FontStyle style)
    {
        try
        {
            var variable = new Font("Segoe UI Variable Text", pixelSize, style, GraphicsUnit.Pixel);
            if (String.Equals(variable.Name, "Segoe UI Variable Text", StringComparison.OrdinalIgnoreCase)) return variable;
            variable.Dispose();
        }
        catch (ArgumentException) { }
        return new Font("Segoe UI", pixelSize, style, GraphicsUnit.Pixel);
    }

    void EnsureMenuFonts(int dpi)
    {
        if (menu == null) return;
        if (dpi == menuDpi && regularFont != null && boldFont != null && statusFont != null) return;
        var oldRegular = regularFont;
        var oldBold = boldFont;
        var oldStatus = statusFont;
        menuDpi = dpi;
        float itemPx = (12.5f * dpi) / 96f;
        float statusPx = (11.5f * dpi) / 96f;
        regularFont = CreateMenuFont(itemPx, FontStyle.Regular);
        boldFont = CreateMenuFont(itemPx, FontStyle.Bold);
        statusFont = CreateMenuFont(statusPx, FontStyle.Regular);
        menu.Font = regularFont;
        openItem.Font = boldFont;
        statusItem.Font = statusFont;
        restartItem.Font = regularFont;
        forceItem.Font = regularFont;
        exitItem.Font = regularFont;
        if (oldRegular != null) oldRegular.Dispose();
        if (oldBold != null) oldBold.Dispose();
        if (oldStatus != null) oldStatus.Dispose();
    }

    internal TrayPalette CurrentPalette { get { return TrayPalette.For(themeName); } }
    internal bool StatusNeedsAttention { get { return statusAttention; } }
    internal int MenuDpi { get { return menuDpi > 0 ? menuDpi : 96; } }
    internal bool IsStatusItem(ToolStripItem item) { return Object.ReferenceEquals(item, statusItem); }
    internal bool IsPrimaryItem(ToolStripItem item) { return Object.ReferenceEquals(item, openItem); }

    void ApplyMenuTheme()
    {
        if (menu == null) return;
        var palette = CurrentPalette;
        menu.BackColor = palette.Surface;
        menu.ForeColor = palette.Ink;
        ApplyMenuWindowChrome();
        menu.Invalidate(true);
    }

    void ApplyMenuWindowChrome()
    {
        if (menu == null || !menu.IsHandleCreated) return;
        var palette = CurrentPalette;
        int dark = palette.Dark ? 1 : 0;
        if (Native.DwmSet(menu.Handle, 20, dark) < 0) Native.DwmSet(menu.Handle, 19, dark);
        int round = Native.DwmSet(menu.Handle, 33, 2); // DWMWCP_ROUND
        int borderColor = palette.Border.R | (palette.Border.G << 8) | (palette.Border.B << 16);
        int border = Native.DwmSet(menu.Handle, 34, borderColor); // DWMWA_BORDER_COLOR
        if (menuRenderer != null) menuRenderer.NativeFrame = round >= 0 && border >= 0;
    }

    void UpdateMenu()
    {
        if (menu == null) return;
        if (regularFont == null) EnsureMenuFonts(CurrentTrayDpi());
        var count = Count(status, "busyCount");
        string restart = Value(Nested(status, "restart"), "state");
        bool hasUpdate = Flag(status, "updateAvailable");
        statusAttention = replacing || restart == "restarting" || restart == "waiting-for-idle" ||
            hasUpdate || count > 0 || status == null;
        openItem.Text = T("托盘｜打开星港");
        restartItem.Text = T(count > 0 ? "空闲后重启" : "重启星港");
        forceItem.Text = T("强制重启");
        exitItem.Text = T("托盘｜退出星港");
        statusItem.Text = T(replacing || restart == "restarting" ? "正在重启…" :
            restart == "waiting-for-idle" ? "等待空闲后自动重启" : hasUpdate ?
            "托盘｜有新版待重启" : count > 0 ? "托盘｜运行中 · {count} 个任务进行中" :
            status == null ? "托盘｜正在连接星港…" : "托盘｜运行中", count);
        openItem.Enabled = !replacing;
        exitItem.Enabled = !operating && !replacing && restart != "restarting";
        restartItem.Enabled = exitItem.Enabled && status != null && restart != "waiting-for-idle";
        forceItem.Enabled = exitItem.Enabled && status != null;
        LayoutMenuItems();
        menu.Invalidate(true);
    }

    void LayoutMenuItems()
    {
        int dpi = MenuDpi;
        int padY = Native.Scale(5, dpi);
        int leftText = Native.Scale(15, dpi);
        int rightText = Native.Scale(18, dpi);
        int dotAdvance = Native.Scale(13, dpi);
        int rowHeight = Native.Scale(30, dpi);
        int statusHeight = Native.Scale(25, dpi);
        int sepHeight = Native.Scale(9, dpi);
        var flags = TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
        int width = Native.Scale(184, dpi);
        foreach (var item in new[] { openItem, restartItem, forceItem, exitItem })
        {
            int measured = TextRenderer.MeasureText(item.Text ?? "", item.Font, Size.Empty, flags).Width + leftText + rightText;
            if (measured > width) width = measured;
        }
        int statusMeasured = TextRenderer.MeasureText(statusItem.Text ?? "", statusItem.Font, Size.Empty, flags).Width + leftText + dotAdvance + rightText;
        if (statusMeasured > width) width = statusMeasured;
        menu.Padding = new Padding(0, padY, 0, padY);
        var itemMargin = new Padding(0, Native.Scale(1, dpi), 0, Native.Scale(1, dpi));
        foreach (var item in new[] { openItem, restartItem, forceItem, exitItem })
        {
            item.Margin = itemMargin;
            ((TrayMenuItem)item).Preferred = new Size(width, rowHeight);
        }
        statusItem.Margin = new Padding(0, 0, 0, Native.Scale(2, dpi));
        ((TrayMenuItem)statusItem).Preferred = new Size(width, statusHeight);
        separatorItem.Margin = Padding.Empty;
        ((TraySeparator)separatorItem).Preferred = new Size(width, sepHeight);
        menu.PerformLayout();
    }

    void Notify(string key)
    {
        if (tray != null) tray.ShowBalloonTip(5000, chinese ? "星港" : "Starport", T(key), ToolTipIcon.None);
    }

    bool Confirm(string title, string detail)
    {
        return MessageBox.Show(FindWindow(), detail, T(title), MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
    }

    async Task Act(string action)
    {
        if (operating || replacing || stopping) return;
        operating = true;
        UpdateMenu();
        try
        {
            bool confirmed = action == "force";
            if (confirmed && !Confirm("强制重启星港？", T("星港将立即重启。任何正在运行的工作都会中断，未完成的进度会丢失。"))) return;
            var config = ServerConfig();
            Dictionary<string, object> reply;
            var code = await Task.Run(() => Request(config, action, confirmed));
            reply = code.Value;
            if (action == "exit")
            {
                if (code.Key == 409)
                {
                    int tasks = Count(reply, "busyCount"), phones = Count(reply, "mobileOnline");
                    var lines = new List<string>();
                    if (tasks > 0) lines.Add(T("托盘｜退出会中断 {count} 个正在运行的任务。", tasks));
                    if (phones > 0) lines.Add(T("托盘｜退出会断开 {count} 台在线手机的连接。", phones));
                    if (lines.Count == 0) lines.Add(T("托盘｜退出会中断正在提交的操作。"));
                    if (!Confirm("托盘｜退出星港？", String.Join("\n", lines))) return;
                    code = await Task.Run(() => Request(config, action, true));
                }
                if (code.Key != 200) throw new IOException();
                int pid = Count(config, "pid");
                bool exited = await Task.Run(() => {
                    try { using (var server = Process.GetProcessById(pid)) return server.WaitForExit(10000); }
                    catch (ArgumentException) { return true; }
                });
                if (!exited) throw new IOException();
                Finish();
            }
            else if (code.Key == 202) status = reply;
            else throw new IOException();
        }
        catch (Exception error)
        {
            Trace.WriteLine(error);
            Notify(action == "exit" ? "托盘｜星港暂时无法退出，请稍后重试。" : "星港重启失败，请重试。");
        }
        finally { operating = false; UpdateMenu(); }
    }

    Dictionary<string, object> ServerConfig()
    {
        var config = ReadMap(Path.Combine(data, "server.json"));
        if (Count(config, "port") != options.LocalOrigin.Port || Count(config, "pid") < 1 ||
            !String.Equals(Value(config, "root"), options.DesktopRoot, StringComparison.OrdinalIgnoreCase) ||
            Value(config, "shutdownToken").Length != 64) throw new IOException("Starport server identity mismatch.");
        return config;
    }

    KeyValuePair<int, Dictionary<string, object>> Request(Dictionary<string, object> config, string action = null, bool confirmed = false)
    {
        var json = new System.Web.Script.Serialization.JavaScriptSerializer();
        var request = (HttpWebRequest)WebRequest.Create(new Uri(options.LocalOrigin, "/api/internal/windows-desktop"));
        request.AllowAutoRedirect = false;
        request.Proxy = null;
        request.Timeout = request.ReadWriteTimeout = 2300;
        request.Headers["X-Shutdown-Token"] = Value(config, "shutdownToken");
        if (action != null)
        {
            request.Method = "POST";
            request.ContentType = "application/json";
            var bytes = Encoding.UTF8.GetBytes(json.Serialize(new { action, confirmed }));
            request.ContentLength = bytes.Length;
            using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
        }
        HttpWebResponse response;
        try { response = (HttpWebResponse)request.GetResponse(); }
        catch (WebException error) { response = error.Response as HttpWebResponse; if (response == null) throw; }
        using (response)
        using (var reader = new StreamReader(response.GetResponseStream()))
            return new KeyValuePair<int, Dictionary<string, object>>((int)response.StatusCode,
                json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd()));
    }

    async Task Poll()
    {
        if (operating || polling || stopping || replacing) return;
        polling = true;
        try
        {
            var config = ServerConfig();
            var result = await Task.Run(() => Request(config));
            if (stopping || operating) return;
            if (result.Key != 200) return;
            status = result.Value;
            string identity = Value(config, "shutdownToken");
            var restart = Nested(status, "restart");
            if (Value(restart, "state") == "error" && errorAt != Value(restart, "at"))
            {
                errorAt = Value(restart, "at");
                Notify("星港重启失败，请重试。");
            }
            var changed = serverIdentity != null && serverIdentity != identity;
            serverIdentity = identity;
            if (changed) await UpdateDesktop();
        }
        catch (IOException) { }
        catch (WebException) { }
        catch (ArgumentException) { }
        finally { polling = false; UpdateMenu(); }
    }

    string Build()
    {
        var start = new ProcessStartInfo(options.DesktopNode, StarPort.Quote(Path.Combine(options.DesktopRoot, "scripts", "build-windows-app.mjs")));
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = start.RedirectStandardError = true;
        start.StandardOutputEncoding = Encoding.UTF8;
        start.WorkingDirectory = options.DesktopRoot;
        start.EnvironmentVariables["HARNESS_HUB_DATA"] = data;
        using (var builder = Process.Start(start))
        {
            var output = builder.StandardOutput.ReadToEndAsync();
            var errors = builder.StandardError.ReadToEndAsync();
            if (!builder.WaitForExit(40000)) { builder.Kill(); throw new IOException("Desktop build timed out."); }
            if (builder.ExitCode != 0) throw new IOException(errors.GetAwaiter().GetResult());
            return output.GetAwaiter().GetResult().Trim();
        }
    }

    async Task UpdateDesktop()
    {
        replacing = true;
        UpdateMenu();
        try
        {
            string candidate = await Task.Run(() => Build());
            if (await Task.Run(() => HasDesktopUpdate(candidate)))
            {
                await Replace(candidate);
                return;
            }
        }
        catch (Exception error)
        {
            Trace.WriteLine(error);
            Notify("托盘｜桌面程序更新失败，当前窗口已保留。");
        }
        finally { replacing = false; }
        foreach (var window in windows.ToArray()) window.ReloadPage();
    }

    bool HasDesktopUpdate(string candidate)
    {
        return !String.Equals(executableHash, FileHash(candidate), StringComparison.Ordinal);
    }

    async Task Replace(string candidate)
    {
        string transfer = Path.Combine(data, "desktop-handoff-" + Guid.NewGuid().ToString("N"));
        var snapshot = windows.Where(window => window.Ready).ToList();
        if (snapshot.Count != windows.Count) throw new IOException("A Starport window is still opening.");
        var active = snapshot.IndexOf(FindWindow());
        File.WriteAllText(transfer, StarPort.Json.Serialize(new {
            active, windows = snapshot.Select(window => window.CaptureRestore(snapshot.IndexOf(window.Opener))).ToArray()
        }));
        Process child = null;
        try
        {
            string command = "--url " + StarPort.Quote(options.Url.AbsoluteUri) + " --user-data-dir " + StarPort.Quote(options.Profile) +
                " --desktop-root " + StarPort.Quote(options.DesktopRoot) + " --desktop-node " + StarPort.Quote(options.DesktopNode) +
                " --handoff " + StarPort.Quote(transfer);
            child = Process.Start(new ProcessStartInfo(candidate, command) { UseShellExecute = false });
            Native.AllowSetForegroundWindow(child.Id);
            DateTime deadline = DateTime.UtcNow.AddSeconds(25);
            while (!File.Exists(transfer + ".shown") && !child.HasExited && DateTime.UtcNow < deadline)
                await Task.Delay(80);
            if (child.HasExited || !File.Exists(transfer + ".shown")) throw new IOException("Replacement windows did not become ready.");
            StopListening();
            owner.ReleaseMutex();
            ownsInstance = false;
            deadline = DateTime.UtcNow.AddSeconds(7);
            while (!File.Exists(transfer + ".owned") && !child.HasExited && DateTime.UtcNow < deadline)
                await Task.Delay(80);
            if (child.HasExited || !File.Exists(transfer + ".owned")) throw new IOException("Replacement tray did not claim the session.");
            Finish();
        }
        finally
        {
            if (child != null)
            {
                if (!stopping && !child.HasExited) { child.Kill(); child.WaitForExit(1000); }
                child.Dispose();
            }
            Delete(transfer);
            Delete(transfer + ".shown");
            Delete(transfer + ".owned");
            if (!stopping && !ownsInstance)
            {
                ownsInstance = Enter(owner, 0);
                if (ownsInstance) Listen();
            }
        }
    }

    void StartRestore()
    {
        string file = options.Handoff;
        if (!String.Equals(Path.GetDirectoryName(file), data, StringComparison.OrdinalIgnoreCase) ||
            !System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(file), @"^desktop-handoff-[a-f0-9]{32}\z"))
            throw new IOException("Invalid desktop handoff.");
        var transfer = StarPort.Json.Deserialize<RestoreSet>(File.ReadAllText(file));
        restore = transfer.windows;
        preparing = true;
        DateTime deadline = DateTime.UtcNow.AddSeconds(22);
        for (restoreIndex = 0; restoreIndex < restore.Length; restoreIndex++)
        {
            var entry = restore[restoreIndex];
            if (!options.IsInternal(Options.HttpUrl(entry.Url))) throw new IOException("Invalid restored URL.");
            var parent = entry.Parent < 0 ? null : windows[entry.Parent];
            if (parent != null) parent.PrepareRestorePopup(entry);
            else
            {
                var window = new DesktopWindow(options, null, this, entry);
                Track(window);
                window.Show();
                window.Start();
            }
            while (exitCode == 0 && DateTime.UtcNow < deadline && (windows.Count <= restoreIndex || !windows[restoreIndex].Ready))
            {
                Application.DoEvents();
                Thread.Sleep(15);
            }
            if (exitCode != 0 || windows.Count <= restoreIndex || !windows[restoreIndex].Ready)
                throw new IOException("A replacement window did not load.");
        }
        foreach (var window in windows) window.RevealRestored();
        if (transfer.active >= 0 && !restore[transfer.active].Minimized)
            windows[transfer.active].RaiseWindow();
        preparing = false;
        File.WriteAllText(file + ".shown", "ready");
    }

    public sealed class RestoreSet
    {
        public int active { get; set; }
        public WindowRestore[] windows { get; set; }
    }

    static void Delete(string path) { try { File.Delete(path); } catch (IOException) { } }

    void Finish()
    {
        if (stopping) return;
        stopping = true;
        StopListening();
        timer.Stop();
        if (tray != null) tray.Visible = false;
        foreach (var window in windows.ToArray()) window.Close();
        context.ExitThread();
    }

    void StopListening()
    {
        pipeGeneration++;
        if (listening != null) listening.Dispose();
        listening = null;
    }

    public void Dispose()
    {
        Finish();
        if (tray != null) tray.Dispose();
        if (menu != null) menu.Dispose();
        if (regularFont != null) regularFont.Dispose();
        if (boldFont != null) boldFont.Dispose();
        if (statusFont != null) statusFont.Dispose();
        if (icon != null) icon.Dispose();
        timer.Dispose();
        dispatcher.Dispose();
        context.Dispose();
    }

    static string FileHash(string file)
    {
        using (var hash = SHA256.Create())
        using (var stream = File.OpenRead(file)) return Convert.ToBase64String(hash.ComputeHash(stream));
    }

    static Dictionary<string, object> ReadMap(string path)
    {
        try { return StarPort.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(path)); }
        catch (IOException) { return null; }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    static object Get(Dictionary<string, object> map, string key)
    {
        object value;
        return map != null && map.TryGetValue(key, out value) ? value : null;
    }

    static Dictionary<string, object> Nested(Dictionary<string, object> map, string key) { return Get(map, key) as Dictionary<string, object>; }
    static bool Flag(Dictionary<string, object> map, string key) { return Object.Equals(Get(map, key), true); }
    static string Value(Dictionary<string, object> map, string key) { return Get(map, key) as string ?? ""; }
    static int Count(Dictionary<string, object> map, string key) { var value = Get(map, key); return value is int ? (int)value : 0; }
}

internal sealed class TrayPalette
{
    internal string Id;
    internal bool Dark;
    internal Color Surface, Border, Hover, Ink, InkStrong, Muted, Disabled, Divider, ReadyDot, BusyDot, TopGlint;

    static readonly TrayPalette Sea = new TrayPalette
    {
        Id = "sea", Dark = true,
        Surface = Color.FromArgb(17, 31, 48),
        Border = Color.FromArgb(44, 68, 92),
        Hover = Color.FromArgb(30, 51, 75),
        Ink = Color.FromArgb(230, 238, 248),
        InkStrong = Color.FromArgb(242, 248, 255),
        Muted = Color.FromArgb(150, 170, 194),
        Disabled = Color.FromArgb(88, 109, 133),
        Divider = Color.FromArgb(33, 52, 74),
        ReadyDot = Color.FromArgb(160, 212, 243),
        BusyDot = Color.FromArgb(242, 200, 121),
        TopGlint = Color.FromArgb(64, 160, 212, 243)
    };

    static readonly TrayPalette Port = new TrayPalette
    {
        Id = "port", Dark = true,
        Surface = Color.FromArgb(13, 21, 31),
        Border = Color.FromArgb(36, 59, 75),
        Hover = Color.FromArgb(22, 41, 56),
        Ink = Color.FromArgb(227, 236, 242),
        InkStrong = Color.FromArgb(239, 250, 255),
        Muted = Color.FromArgb(138, 155, 171),
        Disabled = Color.FromArgb(79, 98, 114),
        Divider = Color.FromArgb(25, 39, 54),
        ReadyDot = Color.FromArgb(95, 216, 255),
        BusyDot = Color.FromArgb(255, 179, 71),
        TopGlint = Color.FromArgb(70, 95, 216, 255)
    };

    static readonly TrayPalette DeepSpace = new TrayPalette
    {
        Id = "deep-space", Dark = true,
        Surface = Color.FromArgb(24, 29, 36),
        Border = Color.FromArgb(54, 60, 69),
        Hover = Color.FromArgb(40, 46, 55),
        Ink = Color.FromArgb(238, 238, 233),
        InkStrong = Color.FromArgb(248, 245, 238),
        Muted = Color.FromArgb(161, 168, 177),
        Disabled = Color.FromArgb(96, 103, 113),
        Divider = Color.FromArgb(41, 47, 56),
        ReadyDot = Color.FromArgb(223, 184, 125),
        BusyDot = Color.FromArgb(245, 196, 107),
        TopGlint = Color.FromArgb(62, 223, 184, 125)
    };

    static readonly TrayPalette Light = new TrayPalette
    {
        Id = "light", Dark = false,
        Surface = Color.FromArgb(253, 252, 251),
        Border = Color.FromArgb(213, 215, 208),
        Hover = Color.FromArgb(235, 234, 229),
        Ink = Color.FromArgb(37, 39, 36),
        InkStrong = Color.FromArgb(24, 26, 23),
        Muted = Color.FromArgb(88, 93, 86),
        Disabled = Color.FromArgb(154, 158, 150),
        Divider = Color.FromArgb(230, 231, 225),
        ReadyDot = Color.FromArgb(36, 95, 146),
        BusyDot = Color.FromArgb(181, 116, 24),
        TopGlint = Color.Transparent
    };

    internal static TrayPalette For(string theme)
    {
        if (theme == "port") return Port;
        if (theme == "deep-space") return DeepSpace;
        if (theme == "light") return Light;
        return Sea;
    }
}

internal sealed class TrayMenuItem : ToolStripMenuItem
{
    internal Size Preferred;
    public override Size GetPreferredSize(Size constrainingSize)
    {
        return Preferred.Width > 0 ? Preferred : base.GetPreferredSize(constrainingSize);
    }
}

internal sealed class TraySeparator : ToolStripSeparator
{
    internal Size Preferred;
    public override Size GetPreferredSize(Size constrainingSize)
    {
        return Preferred.Width > 0 ? Preferred : base.GetPreferredSize(constrainingSize);
    }
}

internal sealed class TrayMenuRenderer : ToolStripRenderer
{
    readonly DesktopSession session;
    internal bool NativeFrame;

    internal TrayMenuRenderer(DesktopSession session) { this.session = session; }

    protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
    {
        var palette = session.CurrentPalette;
        using (var fill = new SolidBrush(palette.Surface)) e.Graphics.FillRectangle(fill, e.AffectedBounds);
        int width = e.ToolStrip.Width;
        if (palette.TopGlint.A > 0 && width > 32)
        {
            int inset = Native.Scale(14, session.MenuDpi);
            var span = new Rectangle(inset, 0, Math.Max(4, width - inset * 2), 1);
            using (var glint = new LinearGradientBrush(span, Color.Transparent, Color.Transparent, LinearGradientMode.Horizontal))
            {
                var blend = new ColorBlend(3);
                blend.Colors = new[] { Color.Transparent, palette.TopGlint, Color.Transparent };
                blend.Positions = new[] { 0f, 0.5f, 1f };
                glint.InterpolationColors = blend;
                e.Graphics.FillRectangle(glint, span);
            }
        }
    }

    protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
    {
        if (NativeFrame && e.ToolStrip.Visible) return;
        using (var pen = new Pen(session.CurrentPalette.Border))
            e.Graphics.DrawRectangle(pen, 0, 0, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1);
    }

    protected override void OnRenderImageMargin(ToolStripRenderEventArgs e) { }

    static int EffectiveWidth(ToolStripItem item)
    {
        var owner = item.Owner;
        if (owner == null || owner.ClientSize.Width <= 0) return item.Width;
        return Math.Min(item.Width, Math.Max(0, owner.ClientSize.Width - item.Bounds.Left * 2));
    }

    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
    {
        var palette = session.CurrentPalette;
        int dpi = session.MenuDpi;
        int width = EffectiveWidth(e.Item);
        var g = e.Graphics;
        using (var bg = new SolidBrush(palette.Surface))
            g.FillRectangle(bg, 0, 0, e.Item.Width, e.Item.Height);
        var previous = g.SmoothingMode;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        try
        {
            if (e.Item.Enabled && e.Item.Selected)
            {
                int inset = Native.Scale(5, dpi);
                var bounds = new Rectangle(inset, 0, Math.Max(4, width - inset * 2 - 1), e.Item.Height - 1);
                using (var path = RoundedRect(bounds, Native.Scale(6, dpi)))
                using (var fill = new SolidBrush(palette.Hover))
                    g.FillPath(fill, path);
            }
            if (session.IsStatusItem(e.Item))
            {
                Color dot = session.StatusNeedsAttention ? palette.BusyDot : palette.ReadyDot;
                float size = Native.Scale(6, dpi);
                float halo = Native.Scale(10, dpi);
                float cx = Native.Scale(15, dpi) + size / 2f;
                float cy = e.Item.Height / 2f;
                using (var glow = new SolidBrush(Color.FromArgb(palette.Dark ? 44 : 30, dot)))
                    g.FillEllipse(glow, cx - halo / 2f, cy - halo / 2f, halo, halo);
                using (var core = new SolidBrush(dot))
                    g.FillEllipse(core, cx - size / 2f, cy - size / 2f, size, size);
            }
        }
        finally { g.SmoothingMode = previous; }
    }

    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
    {
        var palette = session.CurrentPalette;
        int dpi = session.MenuDpi;
        int width = EffectiveWidth(e.Item);
        bool isStatus = session.IsStatusItem(e.Item);
        bool selected = e.Item.Enabled && e.Item.Selected;
        int left = Native.Scale(isStatus ? 28 : 15, dpi);
        int right = Native.Scale(14, dpi);
        Color color = isStatus ? palette.Muted : !e.Item.Enabled ? palette.Disabled :
            (selected || session.IsPrimaryItem(e.Item)) ? palette.InkStrong : palette.Ink;
        Color back = selected ? palette.Hover : palette.Surface;
        var bounds = new Rectangle(left, 0, Math.Max(0, width - left - right), e.Item.Height);
        TextRenderer.DrawText(e.Graphics, e.Text, e.TextFont, bounds, color, back,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine |
            TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
    }

    protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
    {
        int width = EffectiveWidth(e.Item);
        int inset = Native.Scale(12, session.MenuDpi);
        int y = e.Item.Height / 2;
        using (var bg = new SolidBrush(session.CurrentPalette.Surface))
            e.Graphics.FillRectangle(bg, 0, 0, e.Item.Width, e.Item.Height);
        using (var pen = new Pen(session.CurrentPalette.Divider))
            e.Graphics.DrawLine(pen, inset, y, Math.Max(inset, width - inset), y);
    }

    static GraphicsPath RoundedRect(Rectangle bounds, int radius)
    {
        int d = Math.Max(2, Math.Min(radius * 2, Math.Min(bounds.Width, bounds.Height)));
        var path = new GraphicsPath();
        path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
        path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
        path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
        path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
}
