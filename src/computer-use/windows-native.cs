using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Web.Script.Serialization;

// Compiled in a dedicated Windows PowerShell process, never in the application host.

public static partial class StarportWindows {
  [StructLayout(LayoutKind.Sequential)] public struct Rect {public int left,top,right,bottom;}
  [StructLayout(LayoutKind.Sequential)] public struct Point {public int x,y;}
  delegate bool Callback(IntPtr window,IntPtr unused);
  [DllImport("user32")] static extern bool EnumWindows(Callback callback,IntPtr value);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32")] static extern bool EnableWindow(IntPtr window,bool enabled);
  [DllImport("user32",EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr window,int index);
  [DllImport("user32",EntryPoint="SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr window,int index,IntPtr value);
  [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr window,uint flag);
  [DllImport("user32")] static extern IntPtr GetWindow(IntPtr window,uint command);

  [DllImport("user32")] static extern bool GetWindowRect(IntPtr window,out Rect rect);
  [DllImport("user32",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr SendMessageTimeout(IntPtr window,uint msg,IntPtr count,StringBuilder text,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window,StringBuilder text,int size);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,StringBuilder text,int size);
  [DllImport("user32")] static extern bool GetClientRect(IntPtr window,out Rect rect);
  [DllImport("user32")] static extern bool ClientToScreen(IntPtr window,ref Point point);
  [DllImport("user32")] static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32")] static extern IntPtr GetMenu(IntPtr window);
  [DllImport("user32")] static extern bool AdjustWindowRectExForDpi(ref Rect rect,uint style,bool menu,uint exStyle,uint dpi);
  [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr window,int attr,out int value,int size);
  [DllImport("kernel32")] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
  [DllImport("advapi32")] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
  [DllImport("advapi32")] static extern bool GetTokenInformation(IntPtr token,int cls,IntPtr buffer,int bytes,out int used);
  [DllImport("advapi32")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32")] static extern IntPtr GetSidSubAuthority(IntPtr sid,int index);
  [DllImport("kernel32")] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
  [DllImport("kernel32")] static extern bool SetInformationJobObject(IntPtr job,int type,IntPtr info,uint size);
  [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr job,uint exitCode);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  static IntPtr job;
  static StarportWindows(){SetProcessDpiAwarenessContext(new IntPtr(-4));}

  public class Identity {
    public long hwnd;public uint pid;
    public string created,klass,name,title,documentId,placement;
    public bool enabled,owned,minimized;
    public int x,y,w,h;
    public long extendedStyle;
  }
  static bool NormalIntegrity(uint pid){
    var process=OpenProcess(0x1000,false,pid);
    if(process==IntPtr.Zero)return false;
    IntPtr token=IntPtr.Zero,buffer=IntPtr.Zero;
    try{
      if(!OpenProcessToken(process,8,out token))return false;
      int size;
      GetTokenInformation(token,25,IntPtr.Zero,0,out size);
      if(size<=0||size>4096)return false;
      buffer=Marshal.AllocHGlobal(size);
      if(!GetTokenInformation(token,25,buffer,size,out size))return false;
      var sid=Marshal.ReadIntPtr(buffer);
      var count=Marshal.ReadByte(GetSidSubAuthorityCount(sid));
      var level=Marshal.ReadInt32(GetSidSubAuthority(sid,count-1));
      return level>=0x1000&&level<0x3000;
    }finally{
      if(buffer!=IntPtr.Zero)Marshal.FreeHGlobal(buffer);
      if(token!=IntPtr.Zero)CloseHandle(token);
      CloseHandle(process);
    }
  }
  static string WindowName(IntPtr window,bool klass){
    var value=new StringBuilder(512);
    if(klass)GetClassName(window,value,value.Capacity);else GetWindowText(window,value,value.Capacity);
    return value.ToString();
  }
  public static Identity Read(long value,bool findOwned,string documentHint=null){
    var window=new IntPtr(value);
    if(window==IntPtr.Zero||!IsWindowVisible(window)||
      GetAncestor(window,2)!=window||GetWindow(window,4)!=IntPtr.Zero)return null;
    int cloaked;
    if(DwmGetWindowAttribute(window,14,out cloaked,4)!=0||cloaked!=0)return null;
    uint pid;
    if(GetWindowThreadProcessId(window,out pid)==0||!NormalIntegrity(pid))return null;
    try{
      using(var process=Process.GetProcessById((int)pid)){
        string name=process.ProcessName.ToLowerInvariant();
        string klass=WindowName(window,true),title=WindowName(window,false);
        if(String.IsNullOrWhiteSpace(title)||String.IsNullOrEmpty(klass)||
          name=="starport"||name=="node"||name=="applicationframehost"||name=="systemsettings"||
          name=="shellexperiencehost"||name=="startmenuexperiencehost"||name=="searchhost"||
          name=="textinputhost"||name=="taskmgr"||name=="consent"||name=="lockapp"||
          title.IndexOf("StarPort",StringComparison.OrdinalIgnoreCase)>=0||title.Contains("\u661f\u6e2f")||
          klass=="Progman"||klass=="WorkerW"||klass=="Shell_TrayWnd")return null;
        bool iconic=IsIconic(window);
        Rect client;Point origin=new Point();string normal=null;
        if(iconic){
          var placement=new Placement{size=Marshal.SizeOf(typeof(Placement))};
          if(!GetWindowPlacement(window,ref placement))return null;
          client=placement.normal;
          normal=client.left+","+client.top+","+client.right+","+client.bottom+","+placement.flags;
          // An iconic HWND can have a zero client rect. Its child windows, UIA providers
          // and Office still use ClientToScreen, not the normal placement's workspace origin.
          if(!ClientToScreen(window,ref origin))return null;
          client.right-=client.left;client.bottom-=client.top;
          // Reconstruct the normal client dimensions on classic framed windows.
          // A custom non-client area may differ. Always check actual child bounds too.
          Rect border=new Rect();
          uint style=unchecked((uint)GetWindowLongPtr(window,-16).ToInt64())&~0x21000000u;
          if(name!="winword"&&name!="excel"&&AdjustWindowRectExForDpi(ref border,style,
              GetMenu(window)!=IntPtr.Zero,unchecked((uint)Style(window)),GetDpiForWindow(window))){
            client.right-=border.right-border.left;client.bottom-=border.bottom-border.top;
          }
        }else if(!GetClientRect(window,out client)||!ClientToScreen(window,ref origin))return null;
        if(client.right<1||client.bottom<1)return null;
        bool owned=false;
        if(findOwned)EnumWindows(delegate(IntPtr other,IntPtr unused){
          if(other!=window&&IsWindowVisible(other)&&GetAncestor(other,3)==window){owned=true;return false;}return true;
        },IntPtr.Zero);
        var result=new Identity{hwnd=value,pid=pid,created=process.StartTime.ToUniversalTime().Ticks.ToString(),
          klass=klass,name=name,title=title,enabled=IsWindowEnabled(window),owned=owned,x=origin.x,y=origin.y,w=client.right,h=client.bottom,
          minimized=iconic,placement=normal,extendedStyle=GetWindowLongPtr(window,-20).ToInt64()};
        if(findOwned&&name=="notepad"&&!owned&&result.enabled)
          result.documentId=Document(window,pid);
        else if(findOwned&&!owned&&result.enabled&&name!="winword"&&name!="excel"&&
          !klass.StartsWith("Chrome_WidgetWin_",StringComparison.Ordinal))
          result.documentId=CodeEditor.Identify(result,documentHint);
        uint now;
        return GetWindowThreadProcessId(window,out now)!=0&&now==pid?result:null;
      }
    }catch{return null;}
  }
  public static Identity[] List(){
    var windows=new List<Identity>();
    EnumWindows(delegate(IntPtr window,IntPtr unused){
      var identity=Read(window.ToInt64(),false);
      if(identity!=null)windows.Add(identity);
      return windows.Count<96;
    },IntPtr.Zero);
    return windows.ToArray();
  }
  public static void Attach(uint pid){
    CloseJob();
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, x64 layout.
    int size=144;
    var process=OpenProcess(0x101,false,pid);
    if(process==IntPtr.Zero)throw new InvalidOperationException("Job process unavailable");
    var buffer=Marshal.AllocHGlobal(size);
    try{
      job=CreateJobObject(IntPtr.Zero,null);
      for(int i=0;i<size;i++)Marshal.WriteByte(buffer,i,0);
      Marshal.WriteInt32(buffer,16,0x2000);
      if(job==IntPtr.Zero||!SetInformationJobObject(job,9,buffer,(uint)size)||!AssignProcessToJobObject(job,process)){
        CloseJob();throw new InvalidOperationException("Job assignment failed");
      }
    }finally{Marshal.FreeHGlobal(buffer);CloseHandle(process);}
  }
  public static void KillJob(){if(job!=IntPtr.Zero&&!TerminateJobObject(job,1))throw new InvalidOperationException("Job termination failed");}
  public static void CloseJob(){if(job!=IntPtr.Zero){CloseHandle(job);job=IntPtr.Zero;}}

  [StructLayout(LayoutKind.Sequential)] struct Placement {
    public int size,flags,show;
    public Point min,max;
    public Rect normal;
  }
  [DllImport("user32")] static extern bool GetWindowPlacement(IntPtr w,ref Placement p);
  [DllImport("user32")] static extern bool ShowWindow(IntPtr w,int mode);
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern bool SetLayeredWindowAttributes(IntPtr w,uint color,byte alpha,int flags);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern bool SetProp(IntPtr w,string key,IntPtr value);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern IntPtr GetProp(IntPtr w,string key);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern IntPtr RemoveProp(IntPtr w,string key);
  [DllImport("user32")] static extern IntPtr GetLastActivePopup(IntPtr w);
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32")] static extern bool PeekNamedPipe(IntPtr handle,IntPtr data,int size,IntPtr read,IntPtr avail,IntPtr left);
  const long NoActivate=0x08000000,Layered=0x80000,Transparent=0x20;
  static void Check(bool ok,string code){
    if(!ok)throw new InvalidOperationException(code);
  }
  static void Connected(){
    Check(PeekNamedPipe(GetStdHandle(-10),IntPtr.Zero,0,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero),"process_closed");
  }
  static bool Same(Identity a,Identity b){
    return a!=null&&b!=null&&a.hwnd==b.hwnd&&a.pid==b.pid&&a.created==b.created&&
      a.klass==b.klass&&a.name==b.name&&a.title==b.title&&a.documentId==b.documentId;
  }
  static Identity Verify(Identity expected,bool geometry){
    Connected();
    var id=Read(expected.hwnd,true,expected.documentId);
    Check(Same(id,expected)&&id.enabled&&!id.owned,"window_changed");
    if(geometry)Check(id.minimized==expected.minimized&&id.w==expected.w&&id.h==expected.h&&
      id.x==expected.x&&id.y==expected.y&&id.placement==expected.placement,"window_changed");
    return id;
  }
  static string RuntimeId(AutomationElement item){
    var parts=item.GetRuntimeId();
    Check(parts!=null&&parts.Length>0,"invalid_control");
    return String.Join(".",parts);
  }
  static string Document(IntPtr window,uint pid){
    var root=AutomationElement.FromHandle(window);
    var editors=root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ClassNameProperty,"RichEditD2DPT"));
    string editor=null,tab=null;
    foreach(AutomationElement field in editors){
      var info=field.Current;
      if(info.ProcessId!=pid||!info.IsEnabled||info.IsPassword||(info.IsOffscreen&&!IsIconic(window)))continue;
      if(editor!=null)return null;
      editor=RuntimeId(field);
    }
    foreach(AutomationElement item in root.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.TabItem))){
      object selection;
      if(item.Current.ProcessId==pid&&item.TryGetCurrentPattern(SelectionItemPattern.Pattern,out selection)&&
          ((SelectionItemPattern)selection).Current.IsSelected){
        if(tab!=null)return null;
        tab=RuntimeId(item);
      }
    }
    return editor!=null&&tab!=null?editor+":"+tab:null;
  }

  // The job owner can undo just our changes after a crash or a hung target.
  // A property on the exact HWND disappears on destruction, even if the handle is reused.
  static string Tag(string lease){return "StarPort.Maa."+lease;}
  static void Mark(IntPtr w,string lease,int flags){
    Check(SetProp(w,Tag(lease),new IntPtr(flags)),"window_guard_failed");
  }
  static long Style(IntPtr w){return GetWindowLongPtr(w,-20).ToInt64();}
  static void ChangeStyle(IntPtr w,long style){
    SetWindowLongPtr(w,-20,new IntPtr(style));
    Check(Style(w)==style,"window_guard_failed");
  }
  static Identity OpenTarget(Identity original,string lease,bool allowRestore){
    var id=Verify(original,true);
    if(!id.minimized||!allowRestore)return id;
    var w=new IntPtr(id.hwnd);
    // A per-pixel layered window may not have recoverable alpha / color-key state.
    Check(id.extendedStyle==original.extendedStyle&&(id.extendedStyle&Layered)==0,"minimized_unsupported");
    Mark(w,lease,1);
    ChangeStyle(w,id.extendedStyle|Layered|Transparent|NoActivate);
    Check(SetLayeredWindowAttributes(w,0,0,2),"minimized_unsupported");
    ShowWindow(w,4); // SW_SHOWNOACTIVATE, while fully transparent and click-through
    var current=Verify(original,false);
    Check(!current.minimized&&GetForegroundWindow()!=w,"minimized_unsupported");
    return current;
  }
  static void GuardInput(Identity id,string lease){
    var w=new IntPtr(id.hwnd);
    var current=Verify(id,true);
    Check(current.extendedStyle==id.extendedStyle,"window_changed");
    if(GetForegroundWindow()==w)return;
    // A background button may call SetFocus on WM_LBUTTONDOWN. WS_EX_NOACTIVATE alone
    // does not prevent a Win32 Button from raising its owner in that case.
    int flags=GetProp(w,Tag(lease)).ToInt32();
    Mark(w,lease,flags|2);
    ChangeStyle(w,current.extendedStyle|NoActivate);
    Mark(w,lease,flags|2|4);
    EnableWindow(w,false);
    Check(!IsWindowEnabled(w),"window_guard_failed");
  }
  public static bool Recover(Identity id,string lease){
    if(id==null||String.IsNullOrEmpty(lease))return true;
    var w=new IntPtr(id.hwnd);
    int flags=GetProp(w,Tag(lease)).ToInt32();
    if(flags==0)return true;
    uint current;
    if(GetWindowThreadProcessId(w,out current)==0)return true;
    if(id.pid!=current||WindowName(w,true)!=id.klass)return false;
    using(var process=Process.GetProcessById((int)id.pid)){
      if(id.created!=process.StartTime.ToUniversalTime().Ticks.ToString())return false;
    }
    if((flags&1)!=0&&!IsIconic(w))ShowWindow(w,7); // SW_SHOWMINNOACTIVE, before removing invisibility
    long mask=(flags&1)!=0?NoActivate|Layered|Transparent:NoActivate;
    long before=Style(w),after=(before&~mask)|(id.extendedStyle&mask);
    if(before!=after)SetWindowLongPtr(w,-20,new IntPtr(after));
    if((flags&4)!=0&&id.enabled&&!IsWindowEnabled(w))EnableWindow(w,true);
    if((Style(w)&mask)!=(id.extendedStyle&mask)||((flags&4)!=0&&IsWindowEnabled(w)!=id.enabled)||
      ((flags&1)!=0&&!IsIconic(w)))return false;
    RemoveProp(w,Tag(lease));
    return true;
  }

  public class FieldPage {
    public string caption,role,readKey,webSnapshot;
    public int offset,limit;
  }
  public class Parameters {
    public FieldPage fieldPage;
    public string verticalStamp;
    public bool include_screenshot,allowRestore,allowEdit,allowRead,allowCanvas,scanMore,confirmField;
    public double? rangeValue;
    public int? optionIndex,matchAt;
    public string canvasFrame,canvasMode,editMode,expected,match,selectText,axis,cell,toCell,key,gesture;
    public Point[] via;
    public int x,y,toX,toY,steps,durationMs,width,height;
    public string element_token,text,value,runtimeId,delivery_mode,officeKey;
  }
  public class Request {
    public int id;
    public long hwnd;
    public uint pid;
    public string command,directory,action,lease,documentHint;
    public Identity identity;
    public Parameters options;
  }
  // No intermediate logs or file transport. Errors exposed to the parent are fixed codes only.
  public static void Run(bool worker){
    var serializer=new JavaScriptSerializer{MaxJsonLength=15*1024*1024,RecursionLimit=16};
    Request armed=null;
    string line;
    try{
      while((line=Console.ReadLine())!=null){
        Request r=null;
        try{
          Check(line.Length<=65536,"invalid_parameters");
          r=serializer.Deserialize<Request>(line);
          object data=null;
          switch(r.command){
            case "list":data=List();break;
            case "read":data=Read(r.hwnd,true,r.documentHint);break;
            case "attach":Check(!worker,"invalid_command");Attach(r.pid);break;
            case "kill":KillJob();break;
            case "arm":
              Check(!worker&&armed==null&&r.identity!=null&&!String.IsNullOrEmpty(r.lease),"window_guard_failed");
              armed=r;
              break;
            case "restore":
              Check(!worker&&r.identity!=null,"window_guard_failed");
              data=Recover(r.identity,r.lease);
              if((bool)data&&armed!=null&&armed.lease==r.lease)armed=null;
              break;
            case "load":
              Check(worker,"invalid_command");
              data=Maa.Load(r.directory);
              break;
            case "execute":
              Check(worker&&r.identity!=null&&!String.IsNullOrEmpty(r.lease),"invalid_command");
              try{data=Execute(r);}
              finally{Check(Recover(r.identity,r.lease),"restore_unconfirmed");}
              break;
            default:throw new InvalidOperationException("invalid_command");
          }
          Console.WriteLine(serializer.Serialize(new {id=r.id,data=data}));
        }catch(Exception e){
          var code=e is InvalidOperationException&&System.Text.RegularExpressions.Regex.IsMatch(e.Message,"^[a-z_]{1,40}$")
            ?e.Message:"windows_failed";
          Console.WriteLine(serializer.Serialize(new {id=r==null?0:r.id,error=code}));
        }
      }
    }finally{
      // If the host died mid-call, terminate the job before restoring window properties.
      CloseJob();
      if(armed!=null)Recover(armed.identity,armed.lease);
    }
  }
}
