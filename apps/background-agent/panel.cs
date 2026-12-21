using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public sealed class BackgroundOperatorPanel : Form {
  [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32")] static extern bool FlashWindow(IntPtr handle,bool invert);
  protected override bool ShowWithoutActivation { get { return true; } }

  static readonly Color ink=Color.FromArgb(29,43,65), muted=Color.FromArgb(77,95,118);
  static readonly Color blue=Color.FromArgb(35,87,157), red=Color.FromArgb(155,41,53);
  readonly StreamWriter output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true};
  readonly StreamReader input=new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false));
  readonly JavaScriptSerializer json=new JavaScriptSerializer();
  readonly System.Windows.Forms.Timer ticks=new System.Windows.Forms.Timer{Interval=350};
  readonly List<string> ids=new List<string>();
  readonly List<bool> surfaces=new List<bool>();
  readonly Label client,summary,notice,clock,review,caption,help;
  readonly ListBox choices;
  readonly CheckBox auto,readText,edit,preview,canvas,ocr;
  readonly Button fetch,install,pair,grant,stop,allow,deny;
  readonly TextBox code,path;
  readonly Label footer;
  bool updating,ended;
  long expires,promptExpiry;
  string promptId="";
  static string Field(Dictionary<string,object> data,string k){
    object obj;
    return data.TryGetValue(k,out obj)?Convert.ToString(obj):"";
  }
  static bool Flag(Dictionary<string,object> data,string k){return Field(data,k)=="True";}
  static long Time(Dictionary<string,object> data,string k){
    long n;
    return Int64.TryParse(Field(data,k),out n)?n:0;
  }
  void Send(object value){
    if(ended)return;
    try{output.WriteLine(json.Serialize(value));}
    catch{ended=true;Close();}
  }
  Label Line(int left,int top,int width,int height,string value,bool heavy){
    var item=new Label{Left=left,Top=top,Width=width,Height=height,Text=value,
      ForeColor=heavy?ink:muted,AutoEllipsis=true,TextAlign=ContentAlignment.MiddleLeft,UseMnemonic=false};
    if(heavy)item.Font=new Font(Font,FontStyle.Bold);
    Controls.Add(item);
    return item;
  }
  Button ActionButton(int l,int t,int width,string title,Color color,EventHandler action){
    var b=new Button{Left=l,Top=t,Width=width,Height=36,Text=title,AccessibleName=title,
      FlatStyle=FlatStyle.Flat,BackColor=color,ForeColor=color==Color.White?ink:Color.White,Cursor=Cursors.Hand};
    b.FlatAppearance.BorderColor=color==Color.White?Color.FromArgb(197,207,222):color;
    b.EnabledChanged+=delegate{
      b.BackColor=b.Enabled?color:Color.FromArgb(230,235,242);
      b.FlatAppearance.BorderColor=b.Enabled&&color!=Color.White?color:Color.FromArgb(197,207,222);
    };
    b.Click+=action;
    Controls.Add(b);
    return b;
  }
  TextBox DataBox(int top,string label){
    var box=new TextBox{Left=24,Top=top,Width=486,ReadOnly=true,AccessibleName=label,TabStop=true,
      BackColor=Color.White,BorderStyle=BorderStyle.FixedSingle,Font=new Font("Consolas",10)};
    box.Click+=delegate{box.SelectAll();};
    Controls.Add(box);
    return box;
  }

  BackgroundOperatorPanel(){
    SuspendLayout();
    Text="星港 · Windows 后台操作";
    Name="BackgroundOperatorPanel";
    FormBorderStyle=FormBorderStyle.FixedSingle;
    MaximizeBox=false;
    AutoScaleMode=AutoScaleMode.Dpi;
    AutoScaleDimensions=new SizeF(96,96);
    ClientSize=new Size(534,566);
    StartPosition=FormStartPosition.CenterScreen;
    Font=new Font("Microsoft YaHei UI",9.5f);
    BackColor=Color.FromArgb(244,247,251);
    ForeColor=ink;
    KeyPreview=true;
    KeyDown+=delegate(object sender,KeyEventArgs e){
      if(e.KeyCode==Keys.Escape){e.SuppressKeyPress=true;Send(new {op="stop"});}
    };
    summary=Line(22,14,352,35,"本机后台操作",true);
    summary.Font=new Font(Font.FontFamily,13,FontStyle.Bold);
    clock=Line(371,17,141,26,"",false);
    clock.TextAlign=ContentAlignment.MiddleRight;
    client=Line(23,50,489,25,"等待 MCP 客户端",false);
    fetch=ActionButton(24,88,116,"刷新窗口",Color.White,delegate{Send(new {op="list"});});
    pair=ActionButton(150,88,192,"连接 Edge / Chrome",Color.White,delegate{Send(new {op="pair"});});
    install=ActionButton(352,88,158,"下载运行库",Color.White,delegate{Send(new {op="install"});});
    caption=Line(22,137,489,28,"选择一扇窗口或连接一个网页",true);
    choices=new ListBox{Left=24,Top=170,Width=486,Height=116,AccessibleName="可授权目标",IntegralHeight=false,
      BorderStyle=BorderStyle.FixedSingle,HorizontalScrollbar=true,ForeColor=ink};
    Controls.Add(choices);
    path=DataBox(170,"扩展目录");
    help=Line(23,202,490,62,"",false);
    code=DataBox(275,"本机配对码");
    auto=new CheckBox{Left=24,Top=294,Width=483,Height=28,Text="本次授权自动批准操作（默认逐次确认）",ForeColor=ink};
    auto.CheckedChanged+=delegate{if(!updating)Send(new {op="policy",auto=auto.Checked});};
    Controls.Add(auto);
    readText=new CheckBox{Left=24,Top=320,Width=483,Height=25,Text="允许读取网页正文、普通文本框、列表及表格列、Office 可见文字",ForeColor=ink};
    Controls.Add(readText);
    edit=new CheckBox{Left=24,Top=345,Width=483,Height=25,Text="允许核对原文后追加或替换已有文字",ForeColor=ink};
    preview=new CheckBox{Left=24,Top=370,Width=483,Height=25,Text="兼容模式，允许短暂透明还原最小化窗口",ForeColor=ink};
    canvas=new CheckBox{Left=24,Top=395,Width=483,Height=25,Text="自绘画布增强（实验，可能短暂共享目标线程输入状态）",ForeColor=ink};
    Controls.Add(edit);Controls.Add(preview);Controls.Add(canvas);
    ocr=new CheckBox{Left=24,Top=420,Width=483,Height=25,Visible=false,Text="允许本机截图识字，向客户端返回画面文字和位置",ForeColor=ink};
    Controls.Add(ocr);
    notice=Line(22,348,492,48,"",false);
    review=Line(22,400,492,71,"",false);
    canvas.CheckedChanged+=delegate{
      if(!updating)review.Text=canvas.Checked?"仅用于静态画布。可能重置目标应用的按键状态，操作期间请勿切回目标。":
        "授权可读截图和控件，限 15 分钟。默认保持最小化，按布局操作。";
    };
    grant=ActionButton(24,490,236,"授权选定目标",blue,delegate{
      int index=choices.SelectedIndex;
      if(index<0||index>=ids.Count)return;
      grant.Enabled=false;
      Send(new {op="use",token=ids[index],allowRead=readText.Checked,allowEdit=edit.Checked,allowRestore=preview.Visible&&preview.Checked,allowCanvas=canvas.Visible&&canvas.Enabled&&canvas.Checked,allowOCR=ocr.Visible&&ocr.Enabled&&ocr.Checked});
    });
    deny=ActionButton(24,490,112,"拒绝",Color.White,delegate{Answer(false);});
    allow=ActionButton(144,490,116,"允许一次",blue,delegate{Answer(true);});
    stop=ActionButton(280,490,230,"紧急停止",red,delegate{Send(new {op="stop"});});
    footer=Line(22,531,493,25,"关闭面板即结束此连接。已发出的操作无法撤回。",false);
    choices.SelectedIndexChanged+=delegate{
      if(!updating){canvas.Checked=false;ocr.Checked=false;}
      grant.Enabled=choices.Enabled&&choices.SelectedIndex>=0;
      canvas.Enabled=grant.Enabled&&choices.SelectedIndex<surfaces.Count&&surfaces[choices.SelectedIndex];
    };
    ticks.Tick+=delegate{Tick();};
    ticks.Start();
    Shown+=delegate{var reader=new Thread(Read){IsBackground=true};reader.Start();};
    FormClosing+=delegate{Send(new {op="close"});ended=true;ticks.Stop();};
    code.Visible=path.Visible=help.Visible=allow.Visible=deny.Visible=false;
    install.Enabled=fetch.Enabled=grant.Enabled=pair.Enabled=false;
    ResumeLayout(false);
  }
  void Answer(bool accepted){
    if(promptId=="")return;
    allow.Enabled=deny.Enabled=false;
    Send(new {op="answer",id=promptId,allow=accepted});
  }
  void Tick(){
    long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    if(promptId!=""){
      int n=(int)Math.Ceiling(Math.Max(0,promptExpiry-now)/1000.0);
      clock.Text="等待确认   "+n+" 秒";
      if(n<1)allow.Enabled=false;
    }else if(expires>0)clock.Text="剩余 "+TimeSpan.FromMilliseconds(Math.Max(0,expires-now)).ToString(@"mm\:ss");
    else clock.Text="";
  }
  void ShowState(string line){
    if(ended)return;
    try{
      updating=true;
      var data=json.Deserialize<Dictionary<string,object>>(line);
      bool busy=Flag(data,"busy"),granted=Flag(data,"granted"),installed=Flag(data,"installed");
      bool connecting=Flag(data,"connecting"),tab=Flag(data,"connected"),practice=Flag(data,"practice");
      bool free=!busy&&!granted&&!Flag(data,"stopError");
      expires=Time(data,"until");
      bool controlsOnly=Flag(data,"controlsOnly"),localOCR=Flag(data,"localOCR");
      client.Text=(controlsOnly?"仅控件 · 无截图    ":localOCR?"本机识字 · 不传图    ":"")+"客户端自报名称   "+Field(data,"client");
      summary.Text=granted?"已授权 · "+Field(data,"authorization"):connecting?"连接目标网页":tab?"网页已连接，等待授权":"本机后台操作";
      float scale=CurrentAutoScaleDimensions.Width/96f;
      bool offerCanvas=!controlsOnly&&!granted&&!connecting&&!tab&&!practice;
      bool offerOCR=localOCR&&!granted&&!connecting&&!practice;
      int offset=offerOCR?28:0;
      int extra=(offerCanvas?28:0)+offset;
      int height=(int)Math.Round((granted?400:566+extra)*scale);
      if(ClientSize.Height!=height)ClientSize=new Size(ClientSize.Width,height);
      install.Visible=fetch.Visible=pair.Visible=auto.Visible=!granted;
      if(practice)install.Visible=false;
      if(granted||connecting||tab)preview.Checked=false;
      if(granted||connecting)readText.Checked=edit.Checked=false;
      auto.Top=(int)Math.Round((connecting?319:294)*scale);
      readText.Visible=edit.Visible=!practice&&!granted&&!connecting;
      preview.Visible=edit.Visible&&!tab;
      ocr.Visible=offerOCR;
      ocr.Top=(int)Math.Round((tab?370:420)*scale);
      ocr.Enabled=free;
      if(!offerOCR)ocr.Checked=false;
      canvas.Visible=offerCanvas;
      if(!offerCanvas)canvas.Checked=false;
      readText.Enabled=edit.Enabled=preview.Enabled=canvas.Enabled=free;
      caption.Top=(int)Math.Round((granted?88:137)*scale);
      help.Top=(int)Math.Round((granted?120:202)*scale);
      notice.Top=(int)Math.Round((granted?190:connecting?348:tab?374+offset:394+extra)*scale);
      notice.Height=(int)Math.Round((granted||tab||connecting?48:36)*scale);
      review.Top=(int)Math.Round((granted?240:connecting?400:430+extra)*scale);
      review.Height=(int)Math.Round((granted||connecting?71:54)*scale);
      grant.Top=allow.Top=deny.Top=stop.Top=(int)Math.Round((granted?324:490+extra)*scale);
      footer.Top=(int)Math.Round((granted?365:531+extra)*scale);
      notice.Text=Field(data,"notice");
      fetch.Enabled=free&&!connecting&&(installed||tab);
      pair.Enabled=free&&!tab&&!connecting;
      install.Enabled=free&&!connecting&&!tab&&!installed;
      install.Text=installed?"运行库已就绪":"下载运行库";
      auto.Enabled=free&&!connecting;
      auto.Checked=Flag(data,"auto");
      choices.Visible=!connecting&&!granted;
      help.Visible=connecting||granted;
      code.Visible=path.Visible=connecting;
      if(path.Text!=Field(data,"extensionPath"))path.Text=Field(data,"extensionPath");
      if(code.Text!=Field(data,"code"))code.Text=Field(data,"code");
      help.Text=connecting?"在扩展管理页加载上方目录。打开目标网页，点「后台标签页」并粘贴下方配对码。只在本机使用。":
        (Flag(data,"allowRead")?"可读普通字段和 Office 视图。":"")+
        (Flag(data,"allowEdit")?"核对原文后可编辑已有文字。":"只填写空白目标。")+
        (tab?(Flag(data,"sameOrigin")?"此标签可同源换页。":"仅限已授权网页。"):Flag(data,"allowRestore")?"允许短暂透明还原。":"保持最小化，不主动还原。")+
        (Flag(data,"allowCanvas")?"已开画布增强，请勿切回目标。":"可随时点紧急停止，或在面板中按 Esc。");
      caption.Text=connecting?"扩展目录  ·  单击文本后按 Ctrl+C":granted?(auto.Checked?"本次自动批准":"每次操作单独确认"):
        practice?"仅接受命令窗口给出的本机练习页":tab?"核对站点后授权":"选择一扇窗口或连接一个网页";
      var list=(System.Collections.IEnumerable)data["choices"];
      string selected=choices.SelectedIndex>=0&&choices.SelectedIndex<ids.Count?ids[choices.SelectedIndex]:"";
      choices.BeginUpdate();
      ids.Clear();surfaces.Clear();choices.Items.Clear();
      foreach(Dictionary<string,object> row in list){
        surfaces.Add(Flag(row,"canvasOption"));
        ids.Add(Field(row,"token"));choices.Items.Add(Field(row,"text"));
      }
      choices.SelectedIndex=practice&&ids.Count==1?0:ids.IndexOf(selected);
      if(choices.SelectedIndex<0){canvas.Checked=false;ocr.Checked=false;}
      choices.EndUpdate();
      choices.Enabled=free&&choices.Visible;
      grant.Visible=!granted&&!connecting;
      grant.Enabled=choices.Enabled&&choices.SelectedIndex>=0;
      canvas.Enabled=grant.Enabled&&surfaces[choices.SelectedIndex];
      if(!canvas.Enabled)canvas.Checked=false;
      var request=data["confirmation"] as Dictionary<string,object>;
      var key=request==null?"":Field(request,"id");
      bool fresh=promptId!=key&&key!="";
      promptId=key;
      allow.Visible=deny.Visible=request!=null;
      if(request!=null){
        promptExpiry=Time(request,"until");
        caption.Text="请确认这次操作";
        notice.Text="仅批准下方这一次操作，倒计时结束将自动拒绝。";
        review.ForeColor=ink;
        review.BackColor=Color.White;
        review.Padding=new Padding(10,0,10,0);
        review.Text=Field(request,"label");
        allow.Enabled=deny.Enabled=true;
        if(fresh)FlashWindow(Handle,true);
      }else{
        review.ForeColor=muted;
        review.BackColor=BackColor;
        review.Padding=Padding.Empty;
        review.Text=canvas.Checked?"仅用于静态画布。可能重置目标应用的按键状态，操作期间请勿切回目标。":
          localOCR&&!connecting&&!granted?"画面可能包含隐私和跨站内容。识字结果会发送给客户端，可能有误。仅授权可信目标。":
          controlsOnly?(Flag(data,"sameOrigin")?"可在同源页面间换页。":"")+(Flag(data,"frames")?"含同源内嵌控件。":"")+"仅操作控件，不采集截图。可单独授权读取和改写文字。":
          Flag(data,"frames")?(Flag(data,"sameOrigin")?"同源换页和同源内嵌控件已授权。":"仅当前页面和同源内嵌控件。")+"跨站内嵌内容可能出现在截图中。":
          Flag(data,"sameOrigin")?"同一标签页内，协议、域名和端口相同的页面均可操作。跨站或换端口即断开。":
          connecting||tab?"扩展默认只连接当前页。需要最小化后继续看图，可在授权后从扩展开启后台画面。":
          granted?"请勿同时编辑同一个目标。应用自身可能弹出窗口，遇到异常请停止。":
          "授权可读截图和控件，限 15 分钟。默认保持最小化，按布局操作。";
      }
      Tick();
    }catch(Exception error){
      Console.Error.WriteLine("Background panel state error: "+error.GetType().Name);
      Close();
    }
    finally{updating=false;}
  }
  void Read(){
    try{
      string line;
      while((line=input.ReadLine())!=null)BeginInvoke(new Action<string>(ShowState),line);
    }catch{}
    finally{try{BeginInvoke(new Action(Close));}catch{}}
  }
  public static void Run(){
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    Application.Run(new BackgroundOperatorPanel());
  }
}
