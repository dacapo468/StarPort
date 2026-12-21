using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

// Only a registered, native hotkey creates an external delivery ticket. A web
// message cannot name a window, start a ticket, or choose a different target.
internal sealed class VoiceInput : IDisposable
{
    const int StartId = 0x4a31, EscapeId = 0x4a32, HoldMs = 320;
    const uint NoRepeat = 0x4000;
    readonly IntPtr host;
    readonly Action<object> post;
    readonly Timer timer = new Timer { Interval = 40 };
    readonly Stopwatch clock = new Stopwatch();
    int key;
    string ticket, theme;
    bool english, held, stopping, external, escapeRegistered;
    VoiceTarget target;
    Task<string> initial, final;
    string pending;
    long lastUpdate, waitStarted, hideAt;
    VoicePanel panel;
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

    internal VoiceInput(IntPtr window, Action<object> send)
    {
        host = window;
        post = send;
        timer.Tick += (s, e) => Tick();
    }

    bool Register(string shortcut)
    {
        Reset();
        if (key != 0) { UnregisterHotKey(host, StartId); key = 0; }
        if (shortcut.Length == 0) return true;
        if (!Regex.IsMatch(shortcut, @"\ACtrl\+(Alt|Shift)\+[A-Z]\z") ||
            Regex.IsMatch(shortcut, @"Shift\+[NTWQ]$")) return false;
        uint modifiers = 2u | (shortcut.Contains("Alt") ? 1u : 4u) | NoRepeat;
        int candidate = shortcut[shortcut.Length - 1];
        if (!RegisterHotKey(host, StartId, modifiers, (uint)candidate)) return false;
        key = candidate;
        return true;
    }

    internal void Message(string action, string id, Func<string, string> field)
    {
        if (action == "register")
        {
            if (ticket != null) Abort();
            english = field("language") != "zh";
            theme = field("theme");
            bool ok = Register(field("key"));
            post(new { channel = "starport-voice", type = "registered", id, ok });
            return;
        }
        if (ticket == null || ticket != id) return;
        if (action == "cancel")
        {
            string reason = field("text");
            if (external && reason.Length != 0) Notice(reason);
            else Reset();
        }
        else if (action == "progress" && pending == null)
        {
            lastUpdate = clock.ElapsedMilliseconds;
            if (panel == null) return;
            float level;
            if (!Single.TryParse(field("level"), NumberStyles.Float, CultureInfo.InvariantCulture, out level) ||
                Single.IsNaN(level) || level < 0 || level > 1) level = 0;
            panel.UpdateText(field("state"), field("mode"), field("text"), level);
        }
        else if (action == "result" && external && pending == null)
        {
            string text = field("text");
            if (!stopping || target == null || !target.SameFocus() || text.Length == 0 || text.Length > 16000)
            {
                Delivered(false);
                return;
            }
            pending = text;
            waitStarted = clock.ElapsedMilliseconds;
        }
    }

    internal bool Hotkey(int id)
    {
        if (id == EscapeId && escapeRegistered) { Abort(); return true; }
        if (id != StartId || key == 0) return false;
        if (ticket != null) { Stop(); return true; }
        Reset();
        IntPtr window = GetForegroundWindow();
        if (window == IntPtr.Zero) return true;
        external = window != host;
        if (external)
        {
            target = VoiceTarget.Capture(window);
            if (target == null) return true;
            // UI Automation may call a slow application. Never block the shell
            // waiting for an accessibility provider or read the field contents.
            initial = Task.Run(() => VoiceTarget.EditableId());
            panel = new VoicePanel(window, theme);
            panel.UpdateText(english ? "Starting dictation…" : "准备听写…", "Esc", "", 0);
            panel.Present();
        }
        escapeRegistered = RegisterHotKey(host, EscapeId, NoRepeat, 27);
        ticket = Guid.NewGuid().ToString("N");
        held = true;
        clock.Restart();
        timer.Start();
        post(new { channel = "starport-voice", type = "start", id = ticket, external });
        return true;
    }

    static bool Down(int code) { return (GetAsyncKeyState(code) & 0x8000) != 0; }
    bool KeysDown() { return Down(16) || Down(17) || Down(18) || Down(91) || Down(92) || Down(key); }
    void Tick()
    {
        long ms = clock.ElapsedMilliseconds;
        if (ticket == null)
        {
            if (ms >= hideAt) Reset();
            return;
        }
        if ((!escapeRegistered && Down(27)) || ms > 690000 || ms - lastUpdate > 15000)
        {
            Abort();
            return;
        }
        if (external && !target.SameFocus())
        {
            if (pending != null) Delivered(false);
            else Abort();
            return;
        }
        if (held && !Down(key))
        {
            held = false;
            if (ms >= HoldMs) Stop();
        }
        if (pending == null) return;
        if (ms - waitStarted > 2200) { Delivered(false); return; }
        if (KeysDown() || !initial.IsCompleted) return;
        if (initial.Status != TaskStatus.RanToCompletion || initial.Result == null)
        {
            Delivered(false);
            return;
        }
        if (final == null) { final = Task.Run(() => VoiceTarget.EditableId()); return; }
        if (!final.IsCompleted) return;
        bool same = final.Status == TaskStatus.RanToCompletion && initial.Result == final.Result;
        Delivered(same && !KeysDown() && target.Type(pending));
    }

    void Stop()
    {
        if (stopping) return;
        stopping = true;
        post(new { channel = "starport-voice", type = "stop", id = ticket });
    }
    void Abort()
    {
        if (ticket != null)
        {
            if (pending != null) post(new { channel = "starport-voice", type = "delivered", id = ticket, ok = false });
            else post(new { channel = "starport-voice", type = "cancel", id = ticket });
        }
        Reset();
    }
    void Delivered(bool ok)
    {
        post(new { channel = "starport-voice", type = "delivered", id = ticket, ok });
        if (ok) Reset();
        else Notice(english ? "Check the field. Copy your text in StarPort." : "请检查输入框，可回到星港复制听写结果。");
    }
    void Release()
    {
        if (escapeRegistered) UnregisterHotKey(host, EscapeId);
        escapeRegistered = false;
        ticket = pending = null;
        initial = final = null;
        target = null;
        held = stopping = external = false;
        lastUpdate = 0;
    }
    void Notice(string message)
    {
        Release();
        hideAt = clock.ElapsedMilliseconds + 3300;
        if (panel != null) panel.UpdateText(english ? "Dictation" : "语音输入", "", message, 0);
    }
    void Reset()
    {
        timer.Stop();
        clock.Reset();
        Release();
        if (panel != null) { panel.Dispose(); panel = null; }
    }
    public void Dispose()
    {
        Register("");
        timer.Dispose();
    }
}

internal sealed class VoiceTarget
{
    [StructLayout(LayoutKind.Sequential)]
    struct ThreadInfo
    {
        public int size, flags;
        public IntPtr active, focus, capture, menuOwner, moveSize, caret;
        public int left, top, right, bottom;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Key { public ushort code, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct Mouse { public int x, y; public uint data, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)]
    struct Payload
    {
        [FieldOffset(0)] public Key keyboard;
        [FieldOffset(0)] public Mouse mouse;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint type; public Payload data; }

    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref ThreadInfo info);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint SendInput(uint count, [In] Input[] inputs, int size);
    readonly IntPtr window, focus;
    readonly uint thread, process;
    VoiceTarget(IntPtr window, IntPtr focus, uint thread, uint process)
    {
        this.window = window;
        this.focus = focus;
        this.thread = thread;
        this.process = process;
    }
    internal static VoiceTarget Capture(IntPtr window)
    {
        uint process;
        uint thread = GetWindowThreadProcessId(window, out process);
        var info = new ThreadInfo { size = Marshal.SizeOf(typeof(ThreadInfo)) };
        if (thread == 0 || !GetGUIThreadInfo(thread, ref info) || info.focus == IntPtr.Zero ||
            info.active != window || info.menuOwner != IntPtr.Zero || info.moveSize != IntPtr.Zero) return null;
        return new VoiceTarget(window, info.focus, thread, process);
    }
    internal bool SameFocus()
    {
        if (GetForegroundWindow() != window) return false;
        var other = Capture(window);
        return other != null && other.focus == focus && other.thread == thread && other.process == process;
    }

    // Require affirmative evidence of a writable, non-password field. Two
    // controls may share a single browser HWND. Compare UIA runtime IDs too.
    internal static string EditableId()
    {
        try
        {
            var element = AutomationElement.FocusedElement;
            if (element == null || !element.Current.IsEnabled || !element.Current.HasKeyboardFocus ||
                !Object.Equals(element.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true), false)) return null;
            var type = element.Current.ControlType;
            if (type != ControlType.Edit && type != ControlType.Document && type != ControlType.ComboBox) return null;
            object value;
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out value))
            {
                if (((ValuePattern)value).Current.IsReadOnly) return null;
            }
            else if (element.TryGetCurrentPattern(TextPattern.Pattern, out value))
            {
                var range = ((TextPattern)value).DocumentRange;
                if (!Object.Equals(range.GetAttributeValue(TextPattern.IsReadOnlyAttribute), false)) return null;
            }
            else return null;
            int[] id = element.GetRuntimeId();
            if (id == null || id.Length == 0) return null;
            return element.Current.ProcessId.ToString(CultureInfo.InvariantCulture) + ":" + String.Join(".", id);
        }
        catch (Exception) { return null; }
    }

    internal bool Type(string text)
    {
        // Only Unicode character packets, sent as one batch. Never synthesize
        // virtual shortcuts, Tab, Enter or clipboard operations.
        var line = new StringBuilder();
        foreach (char c in text)
        {
            if (Char.IsControl(c) || c == '\u2028' || c == '\u2029') line.Append(' ');
            else line.Append(c);
        }
        if (String.IsNullOrWhiteSpace(line.ToString())) return false;
        var keys = new Input[line.Length * 2];
        for (int i = 0; i < line.Length; ++i)
        {
            keys[2 * i].type = keys[2 * i + 1].type = 1;
            keys[2 * i].data.keyboard = new Key { scan = line[i], flags = 4 };
            keys[2 * i + 1].data.keyboard = new Key { scan = line[i], flags = 6 };
        }
        return SameFocus() && SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(Input))) == keys.Length;
    }
}

internal sealed class VoicePanel : Form
{
    readonly Color accent, ink;
    readonly float scale;
    string status = "", mode = "", preview = "";
    readonly float[] levels = new float[12];

    internal VoicePanel(IntPtr window, string theme)
    {
        bool light = theme == "light";
        BackColor = light ? Color.FromArgb(250, 249, 247) : theme == "deep-space" ? Color.FromArgb(21, 26, 33) :
            theme == "port" ? Color.FromArgb(11, 16, 24) : Color.FromArgb(14, 28, 45);
        accent = light ? Color.FromArgb(20, 93, 152) : theme == "deep-space" ? Color.FromArgb(223, 184, 125) :
            theme == "port" ? Color.FromArgb(95, 216, 255) : Color.FromArgb(139, 203, 246);
        ink = light ? Color.FromArgb(37, 43, 48) : Color.FromArgb(229, 237, 245);
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        DoubleBuffered = true;
        AutoScaleMode = AutoScaleMode.None;
        var area = Screen.FromHandle(window).WorkingArea;
        using (var g = Graphics.FromHwnd(window)) scale = Math.Max(1, g.DpiX / 96f);
        int width = Math.Min(Px(380), area.Width - Px(16));
        Bounds = new Rectangle(area.Left + (area.Width - width) / 2, area.Bottom - Px(106), width, Px(70));
    }
    int Px(int n) { return (int)Math.Round(scale * n); }
    // Form.Show can activate a topmost window even with WS_EX_NOACTIVATE.
    // Bring up the HWND directly with SWP_NOACTIVATE and never take focus.
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
    internal void Present()
    {
        SetWindowPos(Handle, new IntPtr(-1), Left, Top, Width, Height, 0x10 | 0x40);
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x21) { m.Result = new IntPtr(4); return; } // MA_NOACTIVATEANDEAT
        if (m.Msg == 0x84) { m.Result = new IntPtr(-1); return; } // HTTRANSPARENT
        base.WndProc(ref m);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams p = base.CreateParams;
            p.ExStyle |= 0x08000000 | 0x80 | 0x20; // NOACTIVATE | TOOLWINDOW | TRANSPARENT
            return p;
        }
    }
    internal void UpdateText(string state, string kind, string last, float level)
    {
        status = state;
        mode = kind;
        preview = last;
        Array.Copy(levels, 1, levels, 0, levels.Length - 1);
        levels[levels.Length - 1] = level;
        Invalidate();
    }
    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        using (var brush = new SolidBrush(accent))
        using (var border = new Pen(Color.FromArgb(90, accent)))
        {
            e.Graphics.DrawRectangle(border, 0, 0, ClientSize.Width - 1, ClientSize.Height - 1);
            for (int i = 0; i < levels.Length; i++)
            {
                int h = Px(3 + (int)(levels[i] * 14));
                e.Graphics.FillRectangle(brush, Px(14 + i * 4), Px(20) - h / 2, Px(2), h);
            }
        }
        var flags = TextFormatFlags.NoPrefix | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine;
        int w = ClientSize.Width;
        TextRenderer.DrawText(e.Graphics, status, SystemFonts.MessageBoxFont,
            new Rectangle(Px(71), Px(6), w - Px(176), Px(28)), ink, flags | TextFormatFlags.EndEllipsis);
        TextRenderer.DrawText(e.Graphics, mode, SystemFonts.MessageBoxFont,
            new Rectangle(w - Px(105), Px(6), Px(92), Px(28)), accent, flags | TextFormatFlags.Right);
        TextRenderer.DrawText(e.Graphics, preview, SystemFonts.MessageBoxFont,
            new Rectangle(Px(12), Px(32), w - Px(24), Px(28)), ink, flags | TextFormatFlags.Right);
    }
}
