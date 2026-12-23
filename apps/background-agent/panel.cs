using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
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

  static readonly Color ink=Color.FromArgb(22,47,43), muted=Color.FromArgb(69,96,86);
  static readonly Color blue=Color.FromArgb(8,105,81), red=Color.FromArgb(155,41,53);
  readonly StreamWriter output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true};
  readonly StreamReader input=new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false));
  readonly JavaScriptSerializer json=new JavaScriptSerializer();
  readonly System.Windows.Forms.Timer ticks=new System.Windows.Forms.Timer{Interval=350};
  readonly List<string> ids=new List<string>();
  readonly List<bool> surfaces=new List<bool>();
  readonly Label client,summary,notice,clock,review,caption,help;
  readonly ListBox choices;
  readonly CheckBox auto,readText,edit,preview,canvas,ocr;
  readonly Button fetch,install,pair,grant,stop,allow,deny,copyPath,copyCode;
  readonly TextBox code,path;
  readonly Label footer;
  readonly Button language;
  bool updating,ended,isGuide;
  bool english=CultureInfo.CurrentUICulture.TwoLetterISOLanguageName!="zh";
  string T(string zh,string en){return english?en:zh;}
  void LabelButton(Button b,string caption){b.Text=caption;b.AccessibleName=caption;}
  void Language(bool value){
    english=value;
    LabelButton(language,T("EN","中文"));
    LabelButton(fetch,T("刷新窗口","Refresh"));
    LabelButton(pair,T("连接 Edge / Chrome","Pair Edge / Chrome"));
    LabelButton(grant,T("授权选定目标","Authorize selection"));
    LabelButton(stop,T("紧急停止","Stop now"));
    LabelButton(deny,T("拒绝","Deny"));
    LabelButton(allow,T("允许一次","Allow once"));
    choices.AccessibleName=T("可授权目标","Available targets");
    path.AccessibleName=T("扩展目录","Extension folder");
    code.AccessibleName=T("本机配对码","Local pairing code");
    copyCode.AccessibleName=T("复制本机配对码","Copy pairing code");
    copyPath.AccessibleName=T("复制扩展目录","Copy extension folder");
    copyCode.Text=copyPath.Text=T("复制","Copy");
    auto.Text=T("本次授权自动批准操作（默认逐次确认）","Auto-approve actions until this grant ends");
    readText.Text=T("允许读取网页正文、普通文本框、列表及表格列、Office 可见文字","Read page text, ordinary fields, lists, grids and Office views");
    edit.Text=T("允许核对原文后追加或替换已有文字","Edit existing text after checking the original");
    preview.Text=T("兼容模式，允许短暂透明还原最小化窗口","Allow brief transparent restore of a minimized window");
    canvas.Text=T("自绘画布增强（实验，可能短暂共享目标线程输入状态）","Canvas mode (experimental, may share thread input state)");
    ocr.Text=T("允许本机截图识字，向客户端返回画面文字和位置","Send locally recognized text and positions to the client");
    footer.Text=T("关闭面板即结束此连接。已发出的操作无法撤回。","Closing ends access. Dispatched actions cannot be undone.");
  }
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
    b.FlatAppearance.BorderColor=color==Color.White?Color.FromArgb(196,213,205):color;
    b.EnabledChanged+=delegate{
      b.BackColor=b.Enabled?color:Color.FromArgb(230,237,233);
      b.FlatAppearance.BorderColor=b.Enabled&&color!=Color.White?color:Color.FromArgb(196,213,205);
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

  void CopyExplicit(TextBox source,Button button){
    // Copy only on an explicit local click. Never read, clear or restore
    // unrelated clipboard contents, including at disconnect or timeout.
    if(!source.Visible||!source.Enabled||source.Text.Length==0)return;
    try{
      Clipboard.SetText(source.Text);
      button.Text=isGuide?"已复制 / Copied":T("已复制","Copied");
      var reset=new System.Windows.Forms.Timer{Interval=1600};
      reset.Tick+=delegate{reset.Stop();reset.Dispose();if(!button.IsDisposed)button.Text=isGuide?"复制 Copy":T("复制","Copy");};
      reset.Start();
    }catch{
      source.SelectAll();source.Focus();
      notice.Text=T("无法访问剪贴板，请按 Ctrl+C 复制选中的内容。","Use Ctrl+C to copy the selected text.");
    }
  }

  BackgroundOperatorPanel(){
    SuspendLayout();
    Text="QuietUse";
    Name="BackgroundOperatorPanel";
    FormBorderStyle=FormBorderStyle.FixedSingle;
    MaximizeBox=false;
    AutoScaleMode=AutoScaleMode.Dpi;
    AutoScaleDimensions=new SizeF(96,96);
    ClientSize=new Size(534,566);
    StartPosition=FormStartPosition.CenterScreen;
    Font=new Font("Microsoft YaHei UI",9.5f);
    BackColor=Color.FromArgb(244,248,246);
    ForeColor=ink;
    KeyPreview=true;
    KeyDown+=delegate(object sender,KeyEventArgs e){
      if(e.KeyCode==Keys.Escape){e.SuppressKeyPress=true;Send(new {op="stop"});}
    };
    summary=Line(22,14,352,35,T("本机后台操作","Background actions"),true);
    summary.Font=new Font(Font.FontFamily,13,FontStyle.Bold);
    clock=Line(371,17,141,26,"",false);
    clock.TextAlign=ContentAlignment.MiddleRight;
    client=Line(23,50,400,25,T("等待 MCP 客户端","Waiting for MCP client"),false);
    language=ActionButton(443,46,67,"EN",Color.White,delegate{Send(new {op="language",english=!english});});
    language.Height=32;
    language.Enabled=false;
    fetch=ActionButton(24,88,116,"刷新窗口",Color.White,delegate{Send(new {op="list"});});
    pair=ActionButton(150,88,192,"连接 Edge / Chrome",Color.White,delegate{Send(new {op="pair"});});
    install=ActionButton(352,88,158,T("下载运行库","Get runtime"),Color.White,delegate{Send(new {op="install"});});
    caption=Line(22,137,489,28,T("选择一扇窗口或连接一个网页","Select a window or pair a tab"),true);
    choices=new ListBox{Left=24,Top=170,Width=486,Height=116,AccessibleName="可授权目标",IntegralHeight=false,
      BorderStyle=BorderStyle.FixedSingle,HorizontalScrollbar=true,ForeColor=ink};
    Controls.Add(choices);
    path=DataBox(170,"扩展目录");
    help=Line(23,202,490,62,"",false);
    code=DataBox(275,"本机配对码");
    path.Width=code.Width=395;
    copyPath=ActionButton(429,164,81,"复制",Color.White,delegate{CopyExplicit(path,copyPath);});
    copyCode=ActionButton(429,269,81,"复制",Color.White,delegate{CopyExplicit(code,copyCode);});
    copyCode.AccessibleName="复制本机配对码";copyPath.AccessibleName="复制扩展目录";
    copyCode.Visible=copyPath.Visible=false;
    auto=new CheckBox{Left=24,Top=294,Width=483,Height=28,Text="本次授权自动批准操作（默认逐次确认）",ForeColor=ink};
    auto.CheckedChanged+=delegate{
      if(updating)return;
      int index=choices.SelectedIndex;
      string selected=index>=0&&index<ids.Count?ids[index]:"";
      // Policy changes issue fresh selection tokens. Never allow a click
      // through the old list while the local broker is refreshing it.
      auto.Enabled=choices.Enabled=grant.Enabled=false;
      Send(new {op="policy",auto=auto.Checked,token=selected});
    };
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
      if(!updating)review.Text=canvas.Checked?T("仅用于静态画布。可能重置目标应用的按键状态，操作期间请勿切回目标。","Static canvases only. This may reset the target's key state. Stay off the target until finished."):
        T("授权可读截图和控件，限 15 分钟。默认保持最小化，按布局操作。","Grants allow screenshots and controls for up to 15 minutes. Minimized windows stay minimized by default.");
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
    Shown+=delegate{
      Send(new {op="init",english=english});
      var reader=new Thread(Read){IsBackground=true};
      reader.Start();
    };
    FormClosing+=delegate{Send(new {op="close"});ended=true;ticks.Stop();};
    code.Visible=path.Visible=help.Visible=allow.Visible=deny.Visible=false;
    install.Enabled=fetch.Enabled=grant.Enabled=pair.Enabled=false;
    Language(english);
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
      clock.Text=T("等待确认   ","Confirm in ")+n+T(" 秒"," s");
      if(n<1)allow.Enabled=false;
    }else if(expires>0)clock.Text=T("剩余 ","Time left ")+TimeSpan.FromMilliseconds(Math.Max(0,expires-now)).ToString(@"mm\:ss");
    else clock.Text="";
  }
  void ShowState(string line){
    if(ended)return;
    try{
      updating=true;
      var data=json.Deserialize<Dictionary<string,object>>(line);
      bool busy=Flag(data,"busy"),granted=Flag(data,"granted"),installed=Flag(data,"installed");
      bool connecting=Flag(data,"connecting"),tab=Flag(data,"connected"),practice=Flag(data,"practice");
      bool guided=isGuide=Flag(data,"guided");
      language.Visible=!guided;
      language.Enabled=!busy&&!guided&&!granted;
      if(!guided&&english!=Flag(data,"english"))Language(Flag(data,"english"));
      bool free=!busy&&!granted&&!Flag(data,"stopError");
      expires=Time(data,"until");
      bool controlsOnly=Flag(data,"controlsOnly"),localOCR=Flag(data,"localOCR"),formsOnly=Flag(data,"formsOnly");
      client.Text=(formsOnly?T("精简表单 · 无截图    ","Forms, no images · "):controlsOnly?T("仅控件 · 无截图    ","Controls, no images · "):localOCR?T("本机识字 · 不传图    ","Local OCR, no images · "):"")+T("客户端自报名称   ","Reported client    ")+Field(data,"client");
      summary.Text=granted?T("已授权 · ","Active · ")+Field(data,"authorization"):connecting?T("连接目标网页","Pair a tab"):tab?T("网页已连接，等待授权","Paired, awaiting approval"):T("本机后台操作","Background actions");
      float scale=CurrentAutoScaleDimensions.Width/96f;
      bool offerCanvas=!formsOnly&&!controlsOnly&&!granted&&!connecting&&!tab&&!practice;
      bool offerOCR=localOCR&&!granted&&!connecting&&!practice;
      int offset=offerOCR?28:0;
      int extra=(offerCanvas?28:0)+offset;
      int height=(int)Math.Round((guided?390:granted?400:566+extra)*scale);
      if(ClientSize.Height!=height)ClientSize=new Size(ClientSize.Width,height);
      install.Visible=fetch.Visible=pair.Visible=auto.Visible=!granted;
      if(practice||formsOnly)install.Visible=false;
      if(practice||formsOnly){
        fetch.Visible=tab&&!granted;
        pair.Left=(int)Math.Round((tab?150:24)*scale);
      }
      if(guided)auto.Visible=false;
      if(granted||connecting||tab)preview.Checked=false;
      if(granted||connecting)readText.Checked=edit.Checked=false;
      auto.Top=(int)Math.Round((connecting?319:294)*scale);
      readText.Visible=edit.Visible=!practice&&!granted&&!connecting;
      if(formsOnly)edit.Visible=false;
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
      help.Height=(int)Math.Round(62*scale);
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
      install.Text=installed?T("运行库已就绪","Runtime ready"):T("下载运行库","Get runtime");
      install.AccessibleName=install.Text;
      auto.Enabled=free&&!connecting;
      auto.Checked=Flag(data,"auto");
      choices.Visible=!connecting&&!granted;
      help.Visible=connecting||granted;
      copyCode.Visible=code.Visible=connecting;
      copyPath.Visible=path.Visible=connecting&&!guided;
      copyCode.Enabled=connecting&&Field(data,"code")!="";
      if(path.Text!=Field(data,"extensionPath"))path.Text=Field(data,"extensionPath");
      if(code.Text!=Field(data,"code"))code.Text=Field(data,"code");
      string windowScope=formsOnly?T("仅查看、填空和单击。","Inspect, fill blanks, click. "):(Flag(data,"manageWindow")?T("可调整整窗。","Resize. "):"")+(Flag(data,"allowClose")?T("可关此页。","Close tab. "):"")+
        (Flag(data,"closeWindow")?T("仅剩此页可关窗。","Close single-tab window. "):"");
      help.Text=
        windowScope+(Flag(data,"allowRead")?(formsOnly?T("可读控件文字。","Read text. "):tab?T("可读网页并私有复制。","Read and copy text privately. "):T("可读普通字段和 Office 视图。","Read fields and Office views. ")):"")+
        (Flag(data,"allowEdit")?T("核对原文后可编辑已有文字。","Edit verified text. "):T("只填写空白目标。","Fill blanks only. "))+
        (tab?(Flag(data,"sameOrigin")?T("此标签可同源换页。","Same-origin pages. "):T("仅限已授权网页。","One page. ")):Flag(data,"allowRestore")?T("允许短暂透明还原。","Brief restore. "):T("保持最小化，不主动还原。","Stay minimized. "))+
        (Flag(data,"allowCanvas")?T("已开画布增强，请勿切回目标。","Canvas on. Stay off target."):T("可随时点紧急停止，或在面板中按 Esc。","Stop here or press Esc."));
      caption.Text=connecting?T("加载扩展时选择此目录","Load unpacked from this folder"):granted?(auto.Checked?T("本次自动批准","Actions approved automatically"):T("每次操作单独确认","Confirm each action")):
        practice?T("仅接受命令窗口给出的本机练习页","Use the local practice page printed in the terminal"):tab?T("核对站点后授权   ","Check site. ")+windowScope:T("选择一扇窗口或连接一个网页","Select a window or pair a tab");
      if(connecting){
        help.Text=T("在目标网页打开扩展「QuietUse」，粘贴下方配对码。复制会写入系统剪贴板。请勿把配对码发给助手。","Open the extension on the target tab. Paste the code below. Copy uses your Windows clipboard. Keep the code private.");
      }
      var list=(System.Collections.IEnumerable)data["choices"];
      string selected=choices.SelectedIndex>=0&&choices.SelectedIndex<ids.Count?ids[choices.SelectedIndex]:"";
      choices.BeginUpdate();
      ids.Clear();surfaces.Clear();choices.Items.Clear();
      foreach(Dictionary<string,object> row in list){
        surfaces.Add(Flag(row,"canvasOption"));
        ids.Add(Field(row,"token"));choices.Items.Add(Field(row,"text"));
      }
      choices.SelectedIndex=(practice||tab&&Flag(data,"reselectWeb"))&&ids.Count==1?0:ids.IndexOf(selected);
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
        caption.Text=T("请确认这次操作","Allow this action?");
        notice.Text=T("仅批准下方这一次操作，倒计时结束将自动拒绝。","Only this action is pending. Timeout means deny.");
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
        review.Text=canvas.Checked?T("仅用于静态画布。可能重置目标应用的按键状态，操作期间请勿切回目标。","Static canvases only. This may reset the target's key state. Stay off the target until finished."):
          localOCR&&!connecting&&!granted?T("画面可能包含隐私和跨站内容。识字结果会发送给客户端，可能有误。仅授权可信目标。","Local OCR can read private or cross-site content. Text goes to the client and may contain errors."):
          formsOnly?T("仅操作已授权网页的控件。不会截图、改写已有文字、缩放或关闭窗口。","Web controls only. No screenshots, editing existing text, zoom or window closing."):
          controlsOnly?(Flag(data,"sameOrigin")?T("可在同源页面间换页。","Same-origin pages. "):"")+(Flag(data,"frames")?T("含同源内嵌控件。","Same-origin frames. "):"")+T("仅操作控件，不采集截图。可单独授权读取和改写文字。","Controls only. No images. Reading and editing require separate grants."):
          Flag(data,"frames")?(Flag(data,"sameOrigin")?T("同源换页和同源内嵌控件已授权。","Same-origin pages and frames. "):T("仅当前页面和同源内嵌控件。","One page and its same-origin frames. "))+T("跨站内嵌内容可能出现在截图中。","Screenshots may include cross-site content."):
          Flag(data,"sameOrigin")?T("同一标签页内，协议、域名和端口相同的页面均可操作。跨站或换端口即断开。","Same-origin navigation is on. A change in protocol, host or port disconnects the tab."):
          connecting||tab?T("扩展默认只连接当前页。需要最小化后继续看图，可在授权后从扩展开启后台画面。","One page by default. To see a minimized tab, enable live view in the extension after granting access."):
          granted?T("请勿同时编辑同一个目标。应用自身可能弹出窗口，遇到异常请停止。","Avoid simultaneous edits. Apps can open dialogs. Stop if a prompt appears."):
          T("授权可读截图和控件，限 15 分钟。默认保持最小化，按布局操作。","Grants allow screenshots and controls for up to 15 minutes. Minimized windows stay minimized by default.");
      }
      if(guided){
        client.Text="固定六步练习 / Local six-step practice";
        fetch.Visible=tab&&!granted&&Flag(data,"background")&&ids.Count>0;
        fetch.Text="刷新 / Refresh";
        fetch.Top=(int)Math.Round(122*scale);
        fetch.Left=(int)Math.Round(396*scale);
        pair.Visible=!connecting&&!granted&&!tab;
        pair.Text="重新连接 / Connect";
        pair.Top=(int)Math.Round(126*scale);
        caption.Top=(int)Math.Round(82*scale);
        choices.Visible=tab&&!granted&&ids.Count>0;
        choices.Top=(int)Math.Round(122*scale);
        choices.Width=(int)Math.Round((fetch.Visible?360:486)*scale);
        choices.Height=(int)Math.Round(37*scale);
        help.Top=(int)Math.Round(112*scale);
        code.Top=(int)Math.Round(189*scale);
        copyCode.Top=(int)Math.Round(183*scale);
        notice.Top=(int)Math.Round((connecting?220:163)*scale);
        notice.Height=(int)Math.Round((connecting?28:65)*scale);
        review.Top=(int)Math.Round(244*scale);
        review.Height=(int)Math.Round(54*scale);
        grant.Top=stop.Top=(int)Math.Round(308*scale);
        footer.Top=(int)Math.Round(350*scale);
        footer.Text="关闭面板即停止，已完成操作无法撤回。 / Close to stop. No undo.";
        grant.Visible=tab&&!granted;
        summary.Text=granted?"练习已授权 / Approved":connecting?"连接目标网页 / Pair tab":tab?"网页已连接 / Paired":"本机练习 / Local practice";
        grant.Text="仅允许这六步 / Allow six steps";
        if(connecting){
          caption.Text="配对练习页 / Pair the practice tab";
          help.Text="复制配对码至扩展并允许切换标签。会写入系统剪贴板，勿分享。\nCopy into the extension. Allow tab switching. Keep the code private.";
          if(copyCode.Text!="已复制 / Copied")copyCode.Text="复制 Copy";
          notice.Text="本机配对码两分钟有效 / Expires in two minutes.";
        }else if(granted){
          caption.Text="回到练习页 / Return to the practice tab";
          help.Text="点「打开前台练习页」，在新标签点击开始。可随时按面板的紧急停止。\nOpen the typing tab, then start. Stop here at any time.";
          notice.Text="只允许本次练习 / This local exercise only.";
        }else if(tab){
          caption.Text="核对本机地址 / Check the local address";
          notice.Text="请在 25 秒内核对地址并确认。超时后点刷新再核对。\nCheck the address. After 25 seconds, refresh and check again.";
          if(!Flag(data,"background")||ids.Count==0){
            grant.Enabled=false;
            notice.Text="请在扩展断开，再连接练习页并勾选允许切换标签。\nDisconnect. Pair the practice tab and allow tab switching.";
          }
        }else{
          caption.Text="点击连接以获取新码 / Click Connect for a new code";
        }
        review.Text="仅在匹配的练习页自动输入、选择、点击、按键、滚动及拖动。\nType, select, click, press Enter, scroll and drag on this page only.";
        stop.Text="停止练习 / Stop";
        stop.AccessibleName=stop.Text;
        grant.AccessibleName=grant.Text;
        pair.AccessibleName=pair.Text;
        fetch.AccessibleName=fetch.Text;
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
