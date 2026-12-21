// Standalone, offline practice target. This window takes no input from any other process on its own.
// It only renders and scores the messages and normal control changes delivered to its own controls.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public sealed class DesktopPractice : Form
{
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);

    static readonly Color Paper = Color.FromArgb(245, 247, 244);
    static readonly Color Ink = Color.FromArgb(18, 46, 45);
    static readonly Color Teal = Color.FromArgb(0, 102, 85);
    static readonly Color Grey = Color.FromArgb(83, 105, 103);
    static readonly Color Fine = Color.FromArgb(213, 224, 218);
    static readonly Color Pale = Color.FromArgb(226, 242, 234);
    static readonly Color Warning = Color.FromArgb(155, 65, 30);
    static readonly Font Body = Ui(15, FontStyle.Regular);
    static readonly Font Bold = Ui(15, FontStyle.Bold);
    static readonly Font Small = Ui(13, FontStyle.Regular);
    static readonly Font Heading = Ui(26, FontStyle.Bold);
    static readonly Font Mono = new Font("Consolas", 14, FontStyle.Regular, GraphicsUnit.Pixel);
    static Font Ui(float size, FontStyle style) { return new Font("Microsoft YaHei UI", size, style, GraphicsUnit.Pixel); }

    const int W = 940, H = 622;
    readonly bool[] completed = new bool[8], whenMin = new bool[8];
    readonly TrackBar setting;
    readonly Button verify;
    readonly Pad pad;
    int clicks, score, smallScore;
    bool online;
    readonly string receiptId = ReceiptId();
    static string ReceiptId()
    {
        var s = Environment.GetEnvironmentVariable("PRACTICE_RECEIPT");
        return s != null && System.Text.RegularExpressions.Regex.IsMatch(s, @"\A[0-9a-f]{20}\z") ? s : null;
    }
    void UpdateReceipt()
    {
        // The score is also readable via the button when a minimized window has no screenshot.
        var text = verify.Text + "  已完成 " + score + "/8  最小化 " + smallScore + "/8";
        if (receiptId != null)
        {
            string bits = String.Concat(Array.ConvertAll(completed, x => x ? "1" : "0"));
            text = "练习-" + receiptId + " " + bits + " " + pad.Vertical + pad.Horizontal + pad.Trips + " " + text;
        }
        verify.AccessibleName = text;
    }

    static void LabelAt(Graphics g, string value, int x, int y, int width, int height, Font font, Color color, bool right = false)
    {
        var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix |
                    TextFormatFlags.NoPadding | TextFormatFlags.EndEllipsis;
        TextRenderer.DrawText(g, value, font, new Rectangle(x, y, width, height), color, flags |
            (right ? TextFormatFlags.Right : TextFormatFlags.Left));
    }
    static void Rounded(Graphics g, int x, int y, int width, int height, int r, Color fill, Color edge)
    {
        using (var p = new GraphicsPath())
        using (var brush = new SolidBrush(fill))
        using (var pen = new Pen(edge))
        {
            int d = 2 * r;
            p.AddArc(x, y, d, d, 180, 90);
            p.AddArc(x + width - d, y, d, d, 270, 90);
            p.AddArc(x + width - d, y + height - d, d, d, 0, 90);
            p.AddArc(x, y + height - d, d, d, 90, 90);
            p.CloseFigure(); g.FillPath(brush, p); g.DrawPath(pen, p);
        }
    }
    static void Line(Graphics g, int x, int end, int y)
    {
        using (var pen = new Pen(Fine)) g.DrawLine(pen, x, y, end, y);
    }
    void Badge(Graphics g, int index, int x, int y)
    {
        bool ok = completed[index];
        Rounded(g, x, y, 29, 25, 6, ok ? Teal : Paper, ok ? Teal : Fine);
        if (!ok) LabelAt(g, (index+1).ToString("00"), x + 6, y + 1, 20, 24, Mono, Grey);
        else using (var pen = new Pen(Color.White, 2)) g.DrawLines(pen,
            new Point[]{new Point(x+8,y+13), new Point(x+13,y+17), new Point(x+22,y+8)});
    }
    bool Minimized { get { return IsHandleCreated && IsIconic(Handle); } }
    void Record(int index, bool passed, bool minimized)
    {
        if (!online) return;
        if (completed[index] == passed && !(index == 4 && clicks > 1)) { if (receiptId != null) UpdateReceipt(); return; }
        completed[index] = passed;
        whenMin[index] = passed && minimized;
        score = Array.FindAll(completed, v => v).Length;
        smallScore = Array.FindAll(whenMin, v => v).Length;
        verify.Text = clicks == 0 ? "核对一次" : clicks == 1 ? "已核对 1 次" : "已重复核对，请重开";
        UpdateReceipt();
        Console.WriteLine("score={0} minimized={1} clicks={2} vertical={3} horizontal={4} drags={5}",
            score, smallScore, clicks, pad.Vertical, pad.Horizontal, pad.Trips);
        Invalidate();
    }
    class Pad : Control
    {
        public int Vertical, Horizontal, Trips;
        readonly DesktopPractice owner;
        readonly bool[] allMin = new bool[]{true,true,true};
        int start, moves;
        bool during;
        Point live;
        const int Radius = 31, Center = 200, A = 43, B = 209;
        public Pad(DesktopPractice owner)
        {
            this.owner = owner;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            SetStyle(ControlStyles.Selectable, false);
            TabStop = false; BackColor = Color.White;
            SetBounds(490, 196, 400, 252);
        }
        static int Hit(Point p)
        {
            if (Math.Abs(p.X - Center) > Radius) return 0;
            return Math.Abs(p.Y - A) <= Radius ? 1 : Math.Abs(p.Y - B) <= Radius ? 2 : 0;
        }
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x20a || m.Msg == 0x20e)
            {
                int delta = (short)(m.WParam.ToInt64() >> 16);
                bool v = m.Msg == 0x20a;
                if (delta != 0)
                {
                    int index = v ? 0 : 1, bit = delta < 0 ? 1 : 2;
                    if (((v ? Vertical : Horizontal) & bit) == 0)
                    {
                        allMin[index] &= owner.Minimized;
                        if (v) Vertical |= bit; else Horizontal |= bit;
                        owner.Record(5+index, (v ? Vertical : Horizontal) == 3, allMin[index]);
                        owner.Invalidate(); Invalidate();
                    }
                }
                return;
            }
            if (m.Msg == 0x201 || m.Msg == 0x202 || (m.Msg == 0x200 && start != 0))
            {
                long pos = m.LParam.ToInt64();
                live = new Point((short)pos, (short)(pos >> 16));
                if (m.Msg == 0x201)
                {
                    start = Hit(live); moves = 0; during = owner.Minimized;
                }
                else if (m.Msg == 0x200)
                {
                    during &= owner.Minimized;
                    if ((m.WParam.ToInt64() & 1) != 0 && Math.Abs(live.X-Center) <= Radius &&
                        live.Y > A && live.Y < B) moves++;
                }
                else
                {
                    int end = Hit(live);
                    if (moves > 0 && end != 0 && start != 0 && end != start && start == Trips + 1)
                    {
                        allMin[2] &= during && owner.Minimized; Trips++;
                        Console.WriteLine("drag={0} moves={1} minimized={2}", Trips, moves, allMin[2]);
                        owner.Record(7, Trips == 2, allMin[2]); owner.Invalidate();
                    }
                    start = 0;
                }
                Invalidate(); return;
            }
            base.WndProc(ref m);
        }
        void Node(Graphics g, int y, string letter, bool on)
        {
            using (var b = new SolidBrush(on ? Teal : Color.White))
            using (var pen = new Pen(Teal, 2))
            {
                g.FillEllipse(b, Center-24, y-24, 48, 48);
                g.DrawEllipse(pen, Center-24, y-24, 48, 48);
            }
            LabelAt(g, letter, Center-6, y-14, 25, 27, Bold, on ? Color.White : Teal);
            LabelAt(g, "690, "+(196+y), Center+39, y-13, 108, 26, Mono, Grey);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Rounded(g, 1, 1, Width-3, Height-3, 10, Color.FromArgb(242,247,244), Fine);
            using (var pen = new Pen(Color.FromArgb(162,191,177), 2)) g.DrawLine(pen, Center, A, Center, B);
            using (var pen = new Pen(Teal, 2))
            {
                if (start != 0) g.DrawLine(pen, Center, start == 1 ? A : B, live.X, live.Y);
                int y = 126, sign = Trips == 1 ? -1 : 1;
                g.DrawLines(pen,new Point[]{new Point(Center-6,y-sign*4),new Point(Center,y+sign*2),new Point(Center+6,y-sign*4)});
            }
            Node(g,A,"A",Trips != 1); Node(g,B,"B",Trips != 0);
            LabelAt(g, Trips == 0 ? "按住 A 拖到 B" : Trips == 1 ? "再从 B 拖回 A" : "已完成往返", 23, 45, 145, 26, Bold, Teal);
            LabelAt(g, "滚轮定位点", 23, 108, 128, 25, Small, Grey);
            LabelAt(g, "690, 322", 23, 134, 126, 22, Mono, Ink);
            LabelAt(g, "窗口内坐标", 23, 194, 128, 25, Small, Grey);
        }
    }
    public DesktopPractice()
    {
        Text = "桌面后台练习 · Windows";
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false; MinimizeBox = true; ShowIcon = false;
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.None;
        ClientSize = new Size(W, H); Font = Body;
        BackColor = Paper; ForeColor = Ink; DoubleBuffered = true;
        var field = new TextBox { Left=91, Top=174, Width=318, BorderStyle=BorderStyle.FixedSingle,
            AccessibleName="练习代号", MaxLength=40 };
        field.TextChanged += delegate { Record(0, field.Text == "星港 0042", Minimized); };
        var keep = new CheckBox { Left=91, Top=232, Width=290, Height=29, Text="保留草稿", BackColor=Color.White };
        keep.CheckedChanged += delegate { Record(1,keep.Checked,Minimized); };
        var menu = new ComboBox {Left=217, Top=299, Width=191, DropDownStyle=ComboBoxStyle.DropDownList, AccessibleName="存放位置"};
        menu.Items.AddRange(new object[]{"未选择","本机草稿","其他位置"}); menu.SelectedIndex=0;
        menu.SelectedIndexChanged += delegate { Record(2,menu.SelectedIndex==1,Minimized); };
        setting = new TrackBar {Left=85, Top=395, Width=329, Height=42, Maximum=100, Minimum=0,
            TickFrequency=10, Value=28, BackColor=Color.White, AccessibleName="进度"};
        setting.ValueChanged += delegate { Record(3,setting.Value==73,Minimized); Invalidate(); };
        verify = new Button {Left=91, Top=485, Width=317, Height=44, Text="核对一次", AccessibleName="核对一次",
            FlatStyle=FlatStyle.Flat, BackColor=Teal, ForeColor=Color.White, Font=Bold, UseVisualStyleBackColor=false};
        verify.FlatAppearance.BorderSize=0;
        verify.Click += delegate { clicks++; Record(4,clicks==1,Minimized); };
        pad = new Pad(this);
        Controls.AddRange(new Control[]{field,keep,menu,setting,verify,pad});
        Shown += delegate {
            if (receiptId != null) { UpdateReceipt(); WindowState = FormWindowState.Minimized; }
            online=true;
            Console.WriteLine("ready 940 622");
        };
    }
    protected override void OnPaint(PaintEventArgs e)
    {
        var g=e.Graphics;
        g.SmoothingMode=SmoothingMode.AntiAlias;
        LabelAt(g,"WINDOWS   /   LOCAL PRACTICE",30,20,346,23,Mono,Teal);
        LabelAt(g,"桌面后台练习",28,44,337,48,Heading,Ink);
        LabelAt(g,score==8?"已完成全部项目":"将这个窗口最小化，让 Agent 操作",323,50,378,40,Body,Grey,true);
        LabelAt(g,score+" / 8",735,18,170,39,Heading,Teal,true);
        for(int n=0;n<8;n++)
        {
            int x=739+n*21;
            using(var b=new SolidBrush(completed[n]?Teal:Fine))g.FillRectangle(b,x,66,17,5);
        }
        Rounded(g,29,109,412,450,13,Color.White,Fine);
        Rounded(g,464,109,446,450,13,Color.White,Fine);
        Badge(g,0,49,136);LabelAt(g,"输入代号",91,134,105,29,Bold,Ink);
        LabelAt(g,"星港 0042",218,134,191,29,Body,Teal,true);
        Line(g,49,420,217);
        Badge(g,1,49,235);
        Line(g,49,420,276);
        Badge(g,2,49,301);LabelAt(g,"存放位置",91,299,120,29,Bold,Ink);
        LabelAt(g,"按一次向下键，选择本机草稿",92,327,292,24,Small,Grey);
        Line(g,49,420,356);
        Badge(g,3,49,368);LabelAt(g,"进度调至 73",91,365,201,29,Bold,Ink);
        LabelAt(g,setting.Value.ToString(),314,366,94,26,Bold,Teal,true);
        Line(g,49,420,452);
        Badge(g,4,49,494);
        LabelAt(g,"滚轮与按住拖动",490,128,354,33,Bold,Ink);
        LabelAt(g,"在下方区域依次向下、向上、向右、向左各滚动一格。",490,159,403,25,Small,Grey);
        string[] titles={"上下滚动","左右滚动","往返拖动"};
        int[] values={pad.Vertical==3?2:pad.Vertical==0?0:1,pad.Horizontal==3?2:pad.Horizontal==0?0:1,pad.Trips};
        for(int i=0;i<3;i++)
        {
            int x=490+136*i;
            Badge(g,5+i,x,472);LabelAt(g,titles[i],x+37,470,94,29,Body,Ink);
            LabelAt(g,values[i]+" / 2",x+38,502,84,27,Mono,Grey);
        }
        LabelAt(g,"最小化中完成 "+smallScore+" / 8",30,574,286,31,Bold,Teal);
        LabelAt(g,clicks>1?"核对按钮重复点击，请关闭窗口重试。":"仅本机计分，关闭即清空。需要重试时请重新打开。",310,574,598,31,Small,clicks>1?Warning:Grey,true);
    }
    [STAThread]
    public static void Main()
    {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
        Application.EnableVisualStyles();
        Application.Run(new DesktopPractice());
    }
}
