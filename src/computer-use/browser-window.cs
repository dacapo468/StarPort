// One short-lived process per browser pairing. The active extension
// popup identifies its owner while the user is still clicking Connect.
// No HWND, window title, tab id or process id crosses this process boundary.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public sealed class BrowserWindow {
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
  [StructLayout(LayoutKind.Sequential)] struct Info {
    public int size, flags;
    public IntPtr active, focus, capture, menu, move, caret;
    public Rect rect;
  }
  [StructLayout(LayoutKind.Sequential)] struct Placement {
    public int length, flags, show, minX,minY,maxX,maxY;
    public Rect normal;
  }
  delegate bool Visitor(IntPtr h,IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visitor,IntPtr data);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,int flag);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,int flag);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
  [DllImport("user32.dll",EntryPoint="GetUserObjectInformationW")] static extern bool GetUserObjectInformation(IntPtr desktop,int index,out int value,int length,out int needed);
  [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr h,int index);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread,ref Info info);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int size);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect rect);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h,ref Placement place);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int command);
  [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr h,ref Placement place);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,int flags);
  IntPtr owner;
  int pid;
  uint thread;
  long started;
  bool attempted, edge;

  static bool Widget(IntPtr h) {
    var buffer=new StringBuilder(64);
    return h!=IntPtr.Zero && IsWindowVisible(h) && IsWindowEnabled(h) &&
      GetClassName(h,buffer,64)>0 && buffer.ToString()=="Chrome_WidgetWin_1";
  }
  static string State(IntPtr h) {
    return IsIconic(h)?"minimized":IsZoomed(h)?"maximized":"normal";
  }
  static int Pixels(int units,uint dpi) {
    return (int)Math.Round(units*dpi/96.0,MidpointRounding.AwayFromZero);
  }
  static bool Bounds(IntPtr h,int width,int height,bool popup) {
    Rect r;
    uint dpi=GetDpiForWindow(h);
    if(dpi<48 || dpi>960 || !GetWindowRect(h,out r))return false;
    // Popup content excludes the Chromium border and shadow.
    int delta=Pixels(popup?48:3,dpi);
    return Math.Abs(r.right-r.left-Pixels(width,dpi))<=delta &&
      Math.Abs(r.bottom-r.top-Pixels(height,dpi))<=delta;
  }
  public bool Bind(string family,string state,int width,int height,int popupWidth,int popupHeight) {
    if(attempted || (family!="Edge" && family!="Chrome") || (state!="normal" && state!="maximized" && state!="fullscreen"))return false;
    attempted=true; edge=family=="Edge";
    IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
    try {
      int candidates=0;
      var foreground=GetForegroundWindow();
      bool done=EnumWindows(delegate(IntPtr popup,IntPtr unused) {
        IntPtr parent=GetWindow(popup,4); // GW_OWNER
        if(parent==IntPtr.Zero || (foreground!=IntPtr.Zero && foreground!=popup) ||
           GetWindow(parent,4)!=IntPtr.Zero || !Widget(popup) || !Widget(parent) ||
           (state=="fullscreen"?IsIconic(parent):State(parent)!=state))return true;
        int process,child;
        uint tid=GetWindowThreadProcessId(parent,out process);
        var gui=new Info(); gui.size=Marshal.SizeOf(gui);
        if(tid==0 || GetWindowThreadProcessId(popup,out child)!=tid || process!=child ||
           !GetGUIThreadInfo(tid,ref gui) || gui.active!=popup ||
           GetAncestor(gui.focus,2)!=popup || !Bounds(parent,width,height,false) ||
           !Bounds(popup,popupWidth,popupHeight,true))return true;
        try {
          using(var proc=Process.GetProcessById(process)){
            if(!String.Equals(proc.ProcessName,family=="Edge"?"msedge":"chrome",StringComparison.OrdinalIgnoreCase))return true;
            started=proc.StartTime.ToFileTimeUtc();
          }
        } catch {return true;}
        owner=parent; thread=tid; pid=process; candidates++;
        return true;
      },IntPtr.Zero);
      if(!done || candidates!=1 || GetForegroundWindow()!=foreground)owner=IntPtr.Zero;
      return owner!=IntPtr.Zero;
    } finally {SetThreadDpiAwarenessContext(previous);}
  }
  bool Same() {
    int process;
    if(owner==IntPtr.Zero || GetWindowThreadProcessId(owner,out process)!=thread || process!=pid ||
       !Widget(owner) || GetWindow(owner,4)!=IntPtr.Zero)return false;
    using(var proc=Process.GetProcessById(pid))return proc.StartTime.ToFileTimeUtc()==started;
  }
  bool Belongs(IntPtr h) {
    return h!=IntPtr.Zero && (h==owner || GetAncestor(h,3)==owner); // GA_ROOTOWNER
  }
  bool OffInputDesktop() {
    int input,needed;
    var desktop=GetThreadDesktop(thread);
    return desktop!=IntPtr.Zero && GetUserObjectInformation(desktop,6,out input,4,out needed) && input==0; // UOI_IO
  }
  // On a non-input desktop GetForegroundWindow can remain NULL even when
  // another app has taken the top spot. Only count an active, fully covering
  // window in another process. Never use Z order as proof on the input desktop.
  bool Covered() {
    Rect target;
    if(!GetWindowRect(owner,out target))return false;
    IntPtr next=owner;
    for(int i=0;i<128;i++){
      next=GetWindow(next,3); // GW_HWNDPREV
      if(next==IntPtr.Zero)break;
      if(!IsWindowVisible(next) || !IsWindowEnabled(next) || IsIconic(next) ||
         (GetWindowLong(next,-20)&0x08080020)!=0 || GetWindow(next,4)!=IntPtr.Zero)continue;
      int process;
      uint tid=GetWindowThreadProcessId(next,out process);
      if(tid==0 || process==pid)continue;
      Rect r;
      var gui=new Info(); gui.size=Marshal.SizeOf(gui);
      if(GetWindowRect(next,out r) && r.left<=target.left && r.top<=target.top &&
         r.right>=target.right && r.bottom>=target.bottom && GetGUIThreadInfo(tid,ref gui) &&
         gui.active==next && gui.focus!=IntPtr.Zero && GetAncestor(gui.focus,2)==next)return true;
    }
    return false;
  }
  // This query never changes focus, Z order or placement. Return only the
  // verdict about the paired window, never another app's identity.
  public string Focus(string state,int w,int h) {
    IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
    try {
      if(!Same() || IsIconic(owner) || (state!="fullscreen" && state!=State(owner)) ||
         !Bounds(owner,w,h,false))return "web_view_changed";
      var front=GetForegroundWindow();
      if(Belongs(front))return "foreground";
      if(front==IntPtr.Zero){
        if(!OffInputDesktop())return "unknown";
        bool covered=Covered();
        if(GetForegroundWindow()!=IntPtr.Zero || !OffInputDesktop() || !Same())return "unknown";
        return covered?"background":"inactive_desktop";
      }
      var gui=new Info();gui.size=Marshal.SizeOf(gui);
      if(!GetGUIThreadInfo(0,ref gui) || gui.active!=front || Belongs(gui.focus) ||
         Belongs(gui.capture) || Belongs(gui.menu) || Belongs(gui.move) ||
         GetForegroundWindow()!=front || !Same())return "unknown";
      return "background";
    } finally {SetThreadDpiAwarenessContext(previous);}
  }
  // Closing the last tab can terminate the extension before it responds.
  // A hidden/minimized/disabled window is still present, never "closed".
  public string WaitForRemoval() {
    if(owner==IntPtr.Zero)return "browser_unavailable";
    var timer=Stopwatch.StartNew();
    while(timer.ElapsedMilliseconds<3800){
      int current;
      if(GetWindowThreadProcessId(owner,out current)!=thread || current!=pid)return "ok";
      System.Threading.Thread.Sleep(40);
    }
    return "browser_unverified";
  }
  public string Apply(string action,string state,int w,int h,int width,int height) {
    IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
    try {
      bool exitFull=edge && action=="restore" && state=="fullscreen";
      if(!Same() || (exitFull?IsIconic(owner):state!=State(owner)) ||
         (state!="minimized" && !Bounds(owner,w,h,false)))return "web_view_changed";
      var place=new Placement(); place.length=Marshal.SizeOf(place);
      if(!GetWindowPlacement(owner,ref place))return "browser_unavailable";
      var foreground=GetForegroundWindow();
      if(Belongs(foreground) || (foreground==IntPtr.Zero && !OffInputDesktop()))return "browser_in_use";
      if(exitFull){
        // Edge activates on a direct fullscreen exit, even with focused:false.
        // Only minimize here. The extension rechecks the grant and the
        // selected tab before asking Edge to leave browser fullscreen.
        place.flags=0;place.show=7; // SW_SHOWMINNOACTIVE
        return SetWindowPlacement(owner,ref place) && Same() && IsIconic(owner)?"ok":"browser_unverified";
      }
      if(action=="resize" || action=="resize_on_restore"){
        bool deferred=action=="resize_on_restore";
        if(state!=(deferred?"minimized":"normal") || width<500 || width>7680 || height<360 || height>4320)return "invalid_parameters";
        uint dpi=GetDpiForWindow(owner);
        if(dpi==0)return "browser_unavailable";
        int cx=Pixels(width,dpi),cy=Pixels(height,dpi);
        if(deferred){
          // Change the normal rectangle without showing the window. Preserve
          // WPF_RESTORETOMAXIMIZED when the user minimized a maximized window.
          if(Math.Abs(place.normal.right-place.normal.left-Pixels(w,dpi))>2 ||
             Math.Abs(place.normal.bottom-place.normal.top-Pixels(h,dpi))>2)return "web_view_changed";
          place.flags&=2; place.show=7;
          place.normal.right=place.normal.left+cx;
          place.normal.bottom=place.normal.top+cy;
          if(!Same() || !IsIconic(owner) || Belongs(GetForegroundWindow()))return "browser_in_use";
          var check=new Placement(); check.length=Marshal.SizeOf(check);
          return SetWindowPlacement(owner,ref place) && Same() && IsIconic(owner) &&
            !Belongs(GetForegroundWindow()) && GetWindowPlacement(owner,ref check) &&
            (check.flags&2)==place.flags && check.normal.right-check.normal.left==cx &&
            check.normal.bottom-check.normal.top==cy?"ok":"browser_unverified";
        }
        // SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER
        return SetWindowPos(owner,IntPtr.Zero,0,0,cx,cy,0x216)?"ok":"browser_unverified";
      }
      if(action=="minimize"){place.flags=state=="maximized"?2:0;place.show=7;} // SW_SHOWMINNOACTIVE
      else if(action=="restore"){place.flags=0;place.show=4;} // SW_SHOWNOACTIVATE
      else if(action=="maximize"){
        if(state=="minimized"){
          // Direct SW_SHOWMAXIMIZED from iconic activates Chromium. Change
          // only its restore target, then use SW_SHOWNOACTIVATE.
          place.flags=2;place.show=7; // WPF_RESTORETOMAXIMIZED, SW_SHOWMINNOACTIVE
          if(!SetWindowPlacement(owner,ref place) || !Same() || !IsIconic(owner))return "browser_unverified";
          ShowWindow(owner,4);
          return "ok";
        }
        place.flags=0;place.show=3;
      }
      else return "invalid_parameters";
      return SetWindowPlacement(owner,ref place)?"ok":"browser_unverified";
    } finally {SetThreadDpiAwarenessContext(previous);}
  }
}
