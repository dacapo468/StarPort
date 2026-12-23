// MaaFramework 6, Windows x64 C ABI. Nothing is loaded by the reader or job supervisor.
public static partial class StarportWindows {
  static class Maa {
    const string Api="MaaFramework.dll";
    const ulong PrintWindow=16,SendMessage=2;
    [DllImport("kernel32")] static extern bool SetDefaultDllDirectories(uint flags);
    [DllImport("kernel32",CharSet=CharSet.Unicode)] static extern IntPtr AddDllDirectory(string path);
    [DllImport("kernel32",CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string path,IntPtr file,uint flags);
    [DllImport(Api)] static extern IntPtr MaaVersion();
    [DllImport(Api)] static extern byte MaaGlobalSetOption(int key,ref int value,ulong size);
    [DllImport(Api)] static extern IntPtr MaaWin32ControllerCreate(IntPtr w,ulong capture,ulong mouse,ulong keyboard);
    [DllImport(Api)] static extern byte MaaControllerSetOption(IntPtr c,int key,ref byte value,ulong size);
    [DllImport(Api)] static extern long MaaControllerPostConnection(IntPtr c);
    [DllImport(Api)] static extern long MaaControllerPostClick(IntPtr c,int x,int y);
    [DllImport(Api)] static extern long MaaControllerPostTouchDown(IntPtr c,int contact,int x,int y,int pressure);
    [DllImport(Api)] static extern long MaaControllerPostTouchMove(IntPtr c,int contact,int x,int y,int pressure);
    [DllImport(Api)] static extern long MaaControllerPostTouchUp(IntPtr c,int contact);
    [DllImport("user32",EntryPoint="SendMessageTimeoutW",CharSet=CharSet.Unicode)]
    static extern IntPtr Insert(IntPtr w,uint msg,IntPtr undo,string text,uint flags,uint timeout,out IntPtr result);
    [DllImport(Api)] static extern long MaaControllerPostInputText(IntPtr c,byte[] utf8);
    [DllImport(Api)] static extern long MaaControllerPostScreencap(IntPtr c);
    [DllImport(Api)] static extern int MaaControllerWait(IntPtr c,long id);
    [DllImport(Api)] static extern void MaaControllerDestroy(IntPtr c);
    [DllImport(Api)] static extern IntPtr MaaImageBufferCreate();
    [DllImport(Api)] static extern byte MaaControllerCachedImage(IntPtr c,IntPtr img);
    [DllImport(Api)] static extern IntPtr MaaImageBufferGetRawData(IntPtr img);
    [DllImport(Api)] static extern int MaaImageBufferType(IntPtr img);
    [DllImport(Api)] static extern int MaaImageBufferWidth(IntPtr img);
    [DllImport(Api)] static extern int MaaImageBufferHeight(IntPtr img);
    [DllImport(Api)] static extern ulong MaaImageBufferGetEncodedSize(IntPtr img);
    [DllImport(Api)] static extern IntPtr MaaImageBufferGetEncoded(IntPtr img);
    [DllImport(Api)] static extern void MaaImageBufferDestroy(IntPtr img);
    static bool loaded;
    public static string Load(string path){
      Check(!loaded&&IntPtr.Size==8&&System.IO.Path.IsPathRooted(path),"maa_load_failed");
      Check(SetDefaultDllDirectories(0xC00)&&AddDllDirectory(path)!=IntPtr.Zero,"maa_load_failed");
      foreach(string file in new[]{"MaaFramework.dll","MaaWin32ControlUnit.dll"}){
        Check(LoadLibraryEx(System.IO.Path.Combine(path,file),IntPtr.Zero,0x1100)!=IntPtr.Zero,"maa_load_failed");
      }
      string version=Marshal.PtrToStringAnsi(MaaVersion());
      Check(version!=null&&version.TrimStart('v').StartsWith("6."),"maa_version");
      int zero=0;
      Check(MaaGlobalSetOption(4,ref zero,4)!=0,"maa_load_failed"); // stdout off
      foreach(int key in new[]{2,6,7})Check(MaaGlobalSetOption(key,ref zero,1)!=0,"maa_load_failed");
      loaded=true;
      return version;
    }
    static void Wait(IntPtr controller,long task){
      Check(task>0&&MaaControllerWait(controller,task)==3000,"background_failed");
    }
    static IntPtr Open(IntPtr w,bool capture){
      Check(loaded&&w!=IntPtr.Zero,"maa_load_failed");
      // No desktop capture, cursor positioning, Seize or global input. Input sessions never capture.
      var c=MaaWin32ControllerCreate(w,capture?PrintWindow:0,capture?0:SendMessage,capture?0:SendMessage);
      Check(c!=IntPtr.Zero,"maa_load_failed");
      try{
        byte raw=1;
        Check(MaaControllerSetOption(c,3,ref raw,1)!=0,"maa_load_failed");
        Wait(c,MaaControllerPostConnection(c));
        return c;
      }catch{MaaControllerDestroy(c);throw;}
    }
    [DllImport("user32")] static extern bool RedrawWindow(IntPtr w,IntPtr area,IntPtr region,uint flags);
    static bool HasPixels(IntPtr img,int width,int height){
      // A solid client often comes back while a window is being restored.
      // Sample standard BGR8 buffers only. The gateway also checks the decoded PNG.
      if(MaaImageBufferType(img)!=16)return true; // CV_8UC3
      var data=MaaImageBufferGetRawData(img);
      Check(data!=IntPtr.Zero,"snapshot_failed");
      for(int y=0;y<height;y+=Math.Max(1,height/48))
        for(int x=0;x<width;x+=Math.Max(1,width/64)){
          int offset=3*(y*width+x);
          for(int i=0;i<3;i++)if(Marshal.ReadByte(data,offset+i)!=Marshal.ReadByte(data,i))return true;
        }
      return false;
    }
    static byte[] Frame(IntPtr c,Identity window){
      Wait(c,MaaControllerPostScreencap(c));
      var img=MaaImageBufferCreate();
      Check(img!=IntPtr.Zero,"snapshot_failed");
      try{
        Check(MaaControllerCachedImage(c,img)!=0&&MaaImageBufferWidth(img)==window.w&&
          MaaImageBufferHeight(img)==window.h,"snapshot_failed");
        if(!HasPixels(img,window.w,window.h))return null;
        ulong size=MaaImageBufferGetEncodedSize(img);
        Check(size>8&&size<=9*1024*1024,"snapshot_failed");
        var ptr=MaaImageBufferGetEncoded(img);
        Check(ptr!=IntPtr.Zero,"snapshot_failed");
        byte[] data=new byte[(int)size];
        Marshal.Copy(ptr,data,0,data.Length);
        return data;
      }finally{MaaImageBufferDestroy(img);}
    }
    public static string Capture(Identity window,bool restored,bool stable=false){
      Check(!window.minimized&&(long)window.w*window.h<=10000000,"snapshot_failed");
      string result=PrintClient(window,restored,stable);
#if WINDOW_FRAMES
      // Only a successfully completed but blank PrintWindow pass qualifies.
      // Keep all existing identity, permission, stability and controller failures.
      if(result==null){
        result=GraphicsClient(window,restored);
        if(stable&&result!=null){
          Thread.Sleep(32);
          Check(String.Equals(result,GraphicsClient(window,restored),StringComparison.Ordinal),"snapshot_failed");
        }
      }
#endif
      Check(result!=null,"snapshot_failed");
      return result;
    }
#if WINDOW_FRAMES
    static string GraphicsClient(Identity original,bool restored){
      var window=Verify(original,true);
      var handle=new IntPtr(window.hwnd);
      if(window.minimized||window.extendedStyle!=original.extendedStyle||
        (!restored&&(window.extendedStyle&Layered)!=0))return null;
      if(restored&&GetForegroundWindow()==handle)return null;
      string frame;
      try{frame=WindowPixels.Capture.Read(handle,window.x,window.y,window.w,window.h);}
      catch(Exception){frame=null;}
      var current=Verify(original,true);
      Check(current.extendedStyle==window.extendedStyle&&(!restored||GetForegroundWindow()!=handle),"window_changed");
      return frame;
    }
#endif
    static string PrintClient(Identity window,bool restored,bool stable){
      var c=Open(new IntPtr(window.hwnd),true);
      try{
        if(restored){
          // Restored windows can have a valid background while child controls still
          // wait for WM_PAINT. Invalidate and paint them before PrintWindow.
          Check(RedrawWindow(new IntPtr(window.hwnd),IntPtr.Zero,IntPtr.Zero,0x181),"snapshot_failed");
          Verify(window,true);
        }
        // PrintWindow can report success with only part of the client painted.
        // Sample within this one dispatch. Prefer the most frequent exact frame
        // (latest wins ties), so isolated partial paints cannot replace it.
        // Keep only one candidate image. Moving content and slow windows have a budget.
        var timer=Stopwatch.StartNew();
        var counts=new Dictionary<string,int>();
        byte[] best=null;
        int bestCount=0;
        string previous=null;
        bool received=false;
        using(var hash=System.Security.Cryptography.SHA256.Create()){
          for(int i=0;i<5&&(i==0||timer.ElapsedMilliseconds<750);i++){
            if(i>0){
              Thread.Sleep(32);
              Verify(window,true);
            }
            var frame=Frame(c,window);
            if(frame==null){previous=null;continue;}
            received=true;
            string key=Convert.ToBase64String(hash.ComputeHash(frame));
            if(stable){
              if(previous==key)return Convert.ToBase64String(frame);
              previous=key;continue;
            }
            int count;
            counts.TryGetValue(key,out count);
            counts[key]=++count;
            if(count>=bestCount){best=frame;bestCount=count;}
            if(count==3)break;
          }
        }
        if(!received)return null;
        Check(best!=null,"snapshot_failed");
        return Convert.ToBase64String(best);
      }finally{MaaControllerDestroy(c);}
    }
    static void Drag(IntPtr c,Identity window,IntPtr target,Point start,Point end,int ms,Point[] via,bool canvas){
      // Check the host pipe during the gesture. Always release after cancellation.
      Wait(c,MaaControllerPostTouchDown(c,0,start.x,start.y,1));
      try{
        var timer=Stopwatch.StartNew();
        int segments=1+(via==null?0:via.Length);
        int steps=Math.Max(2,ms/(20*segments));
        for(int k=0;k<segments;k++){
          Point next=k==segments-1?end:via[k];
          for(int i=1;i<=steps;i++){
            int delay=(int)(ms*(k*steps+i)/(steps*segments)-timer.ElapsedMilliseconds);
            if(delay>0)Thread.Sleep(delay);
            CheckTarget(window,target);
            if(canvas)Canvas.Background(window,target,true);
            int x=start.x+(int)Math.Round((double)(next.x-start.x)*i/steps);
            int y=start.y+(int)Math.Round((double)(next.y-start.y)*i/steps);
            Wait(c,MaaControllerPostTouchMove(c,0,x,y,1));
          }
          start=next;
        }
      }finally{Wait(c,MaaControllerPostTouchUp(c,0));}
    }
    [DllImport("user32",EntryPoint="GetClassLongPtrW")]
    static extern IntPtr ClassStyle(IntPtr hwnd,int index);
    static IntPtr Packed(Point point){
      Check(point.x>=0&&point.x<32768&&point.y>=0&&point.y<32768,"invalid_coordinates");
      return new IntPtr((point.y<<16)|point.x);
    }
    static void SendPointer(IntPtr target,uint msg,int buttons,IntPtr point){
      IntPtr ignored;
      Check(SendScalar(target,msg,new IntPtr(buttons),point,0x22,650,out ignored)!=IntPtr.Zero,"background_failed");
    }
    public static void TreeClick(Identity id,string lease,Point point){
      var target=new IntPtr(id.hwnd);
      GuardInput(id,lease);
      CheckTarget(id,target);
      var pos=Packed(point);
      try{SendPointer(target,0x201,1,pos);}
      finally{
        uint pid;
        if(GetWindowThreadProcessId(target,out pid)!=0&&pid==id.pid)
          SendPointer(target,0x202,0,pos);
      }
    }
    // A double click has a dedicated Windows message. Do not replace it with
    // two potentially destructive single clicks on a class without CS_DBLCLKS.
    static void Gesture(Identity id,IntPtr target,Point start,string gesture){
      IntPtr packed=Packed(start);
      if(gesture=="hover"){SendPointer(target,0x200,0,packed);return;}
      Check(gesture=="double"&&(ClassStyle(target,-26).ToInt64()&8)!=0,"invalid_control");
      for(int i=0;i<2;i++){
        if(i!=0)Thread.Sleep(35);
        CheckTarget(id,target);
        try {SendPointer(target,i==0?0x201u:0x203u,1,packed);}
        finally {
          uint pid;
          if(GetWindowThreadProcessId(target,out pid)!=0&&pid==id.pid&&GetAncestor(target,2).ToInt64()==id.hwnd)
            SendPointer(target,0x202,0,packed);
        }
      }
    }
    public static void Input(Identity window,string lease,IntPtr target,string action,Point start,Point end,int ms,string text,Item field=null,Parameters p=null){
      var c=Open(target,false);
      try{
        if(field!=null)NextText(p,ReadText(window,field),text);
        GuardInput(window,lease);
        CheckTarget(window,target);
        if(p!=null&&p.allowCanvas)Canvas.Background(window,target,false);
        if(action=="click"&&p!=null&&p.gesture!=null)Gesture(window,target,start,p.gesture);
        else if(action=="click"&&FormsClass(WindowName(target,true),"BUTTON")){
          // WinForms hit-tests the live desktop on mouse-up. Its own BM_CLICK
          // handler can perform the button's default action while covered.
          IntPtr ignored;
          Check(SendScalar(target,0xf5,IntPtr.Zero,IntPtr.Zero,0x22,1500,out ignored)!=IntPtr.Zero,"background_failed");
        }
        else if(action=="click")Wait(c,MaaControllerPostClick(c,start.x,start.y));
        else if(action=="drag")Drag(c,window,target,start,end,ms,p==null?null:p.via,p!=null&&p.allowCanvas);
        else if(action=="write"){
          // Maa v6 sleeps 50 ms per UTF-16 unit. Long pastes would time out mid-field.
          // EM_REPLACESEL preserves native undo and never reads or writes the clipboard.
          string cls=WindowName(target,true);
          if(p.editMode=="append"||p.editMode=="replace"||p.editMode=="patch"){
            string value=Normalize(ReadText(window,field));
            NextText(p,value,text);
            int from=p.editMode=="append"?value.Length:0,to=value.Length;
            if(p.editMode=="patch"){
              from=PatchIndex(p,value);
              to=from+Normalize(p.match).Length;
            }
            NativeRange(window,field,value,from,to);
            // Application handlers can edit the text during EM_SETSEL.
            NextText(p,ReadText(window,field),text);
          }
          if(text.Length>16||FormsEdit(cls)||p.expected!=null){
            IntPtr result;
            string value=cls=="Edit"||FormsClass(cls,"EDIT")?text.Replace("\r","\r\n"):text;
            Check(Insert(target,0xC2,new IntPtr(1),value,0x22,1800,out result)!=IntPtr.Zero,"background_failed");
          }else Wait(c,MaaControllerPostInputText(c,Encoding.UTF8.GetBytes(text+"\0")));
        }
        else throw new InvalidOperationException("invalid_command");
      }finally{MaaControllerDestroy(c);}
    }
  }

  [DllImport("user32")] static extern bool ScreenToClient(IntPtr w,ref Point pt);
  [DllImport("user32",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr SendScalar(IntPtr w,uint message,IntPtr delta,IntPtr point,uint flags,uint timeout,out IntPtr result);
  static void CheckTarget(Identity id,IntPtr child){
    var w=new IntPtr(id.hwnd);
    uint pid;
    IntPtr popup=GetLastActivePopup(w);
    Check(child!=IntPtr.Zero&&GetAncestor(child,2)==w&&GetWindowThreadProcessId(child,out pid)!=0&&pid==id.pid&&
      IsWindowVisible(child)&&(popup==IntPtr.Zero||popup==w||!IsWindowVisible(popup))&&IsIconic(w)==id.minimized,"window_changed");
    Check(WindowName(w,false)==id.title,"window_changed");
    Connected();
  }
  static Point ClientPoint(Identity id,IntPtr child,int x,int y){
    Check(x>=0&&y>=0&&x<id.w&&y<id.h,"invalid_coordinates");
    var p=new Point{x=x+id.x,y=y+id.y};
    if(id.minimized&&child.ToInt64()==id.hwnd)return new Point{x=x,y=y};
    Rect rect;
    Check(ScreenToClient(child,ref p)&&GetClientRect(child,out rect)&&
      p.x>=0&&p.y>=0&&p.x<rect.right&&p.y<rect.bottom,"invalid_coordinates");
    return p;
  }
  static IntPtr At(Identity id,int x,int y){
    var target=new IntPtr(id.hwnd);
    for(int level=0;level<24;level++){
      ClientPoint(id,target,x,y);
      // Hit-test only the authorized hierarchy. WindowFromPoint sees the covering window,
      // and ChildWindowFromPointEx can fail for a fully transparent restored parent.
      var child=GetWindow(target,5); // GW_CHILD, then GW_HWNDNEXT in Z order
      int count=0;
      for(;child!=IntPtr.Zero;child=GetWindow(child,2)){
        Check(++count<=512,"invalid_control");
        Rect rect;
        if(!IsWindowVisible(child)||(Style(child)&Transparent)!=0)continue;
        Check(GetWindowRect(child,out rect),"window_changed");
        if(x+id.x>=rect.left&&x+id.x<rect.right&&y+id.y>=rect.top&&y+id.y<rect.bottom)break;
      }
      if(child==IntPtr.Zero){
        CheckTarget(id,target);
        return target;
      }
      Check(IsWindowEnabled(child),"control_disabled");
      target=child;
    }
    throw new InvalidOperationException("invalid_control");
  }
  static void Scroll(Identity id,IntPtr target,int x,int y,int steps,bool horizontal){
    Check(steps>=-10&&steps<=10&&steps!=0,"invalid_parameters");
    // v6 PostScroll moves with MK_LBUTTON to (0,0) first. Address just this child instead.
    int sx=id.x+x,sy=id.y+y;
    Check(sx>=short.MinValue&&sx<=short.MaxValue&&sy>=short.MinValue&&sy<=short.MaxValue,"invalid_coordinates");
    IntPtr ignored;
    CheckTarget(id,target);
    Check(SendScalar(target,horizontal?0x20Eu:0x20Au,new IntPtr((steps*120)<<16),new IntPtr((sy<<16)|(sx&65535)),
      0x22,1000,out ignored)!=IntPtr.Zero,"background_failed");
  }
  public class Frame {public int x,y,w,h;}
  public class Choice {
    public int optionIndex;
    public string label;
    public bool selected,disabled;
  }
  // A scroll position belongs to the observed view, not the editor's
  // identity. Scrolling a stale view must not invalidate a later value read.
  public class VerticalView {
    public double percent;
    public string stamp;
    readonly string extent;
    public VerticalView(string part,double value,double lo,double hi){
      percent=(value-lo)*100/(hi-lo);
      extent=part+"|"+Bits(lo)+"|"+Bits(hi);
      stamp=extent+"|"+Bits(value);
    }
    public bool SameExtent(VerticalView other){return other!=null&&extent==other.extent;}
    public static long Bits(double value){return BitConverter.DoubleToInt64Bits(value);}
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ScrollMetrics {
    public uint size,mask;
    public int minimum,maximum;
    public uint page;
    public int position,track;
  }
  [DllImport("user32")] static extern bool GetScrollInfo(IntPtr window,int bar,ref ScrollMetrics metrics);
  static VerticalView EditorView(IntPtr h,string cls){
    // These messages have only numeric parameters. Restrict them to a
    // native multiline edit with an actual, measurable vertical scrollbar.
    if(!(cls=="Edit"||cls=="RichEdit20W"||cls=="RichEdit50W"||FormsEdit(cls)))return null;
    long flags=GetWindowLongPtr(h,-16).ToInt64();
    if((flags&0x200024)!=0x200004)return null; // WS_VSCROLL, ES_MULTILINE, no ES_PASSWORD
    int mask;
    if(!TryNumber(h,0xD2,out mask)||mask!=0)return null;
    var m=new ScrollMetrics{size=(uint)Marshal.SizeOf(typeof(ScrollMetrics)),mask=7};
    if(!GetScrollInfo(h,1,ref m)||m.page==0||m.page>Int32.MaxValue||m.minimum<0||m.maximum<=m.minimum)return null;
    int last=m.maximum-((int)m.page-1);
    if(last<=m.minimum||m.position<m.minimum||m.position>last)return null;
    return new VerticalView("edit/"+m.page,m.position,m.minimum,last);
  }
  static void ScrollEditor(Identity id,string lease,Item item,Parameters p){
    Check(item.role=="Edit"&&item.provider=="Win32"&&item.vertical!=null&&
      !item.is_password&&p.axis!="x"&&p.steps!=0&&p.steps>=-10&&p.steps<=10,"invalid_control");
    Check(item.vertical.stamp==p.verticalStamp,"control_changed");
    var h=item.handle;
    CheckTarget(id,h);
    GuardInput(id,lease);
    CheckTarget(id,h);
    string cls=WindowName(h,true);
    var before=EditorView(h,cls);
    Check(before!=null&&before.stamp==p.verticalStamp,"control_changed");
    Check(p.steps<0?before.percent<100:before.percent>0,"scroll_at_limit");
    IntPtr ignored;
    Connected();
    Check(SendScalar(h,0xb6,IntPtr.Zero,new IntPtr(-p.steps),0x22,900,out ignored)!=IntPtr.Zero,"scroll_unverified");
    CheckTarget(id,h);
    var after=EditorView(h,WindowName(h,true));
    Check(before.SameExtent(after)&&(p.steps<0?after.percent>before.percent:after.percent<before.percent),"scroll_unverified");
  }
  public class RowInfo {
    public int number,first,last,total;
    public string detail,scope;
  }
  public class Item {
    public RowInfo report;
    public VerticalView vertical;
    public Choice[] options;
    public string role,label,element_token,automation_id,office,provider,state,plain_value;
    public bool can_page,context_only;
    public string page_value;
    public double[] range;
    public bool enabled,is_read_only,is_password,text_range;
    public string[] actions,keys;
    public Frame frame;
    public string labelSource;
    [ScriptIgnore] public int group;
    [ScriptIgnore] public string captionId,labelId,styleStamp,purpose;
    [ScriptIgnore] public bool multiline,readOnlyLog;
    [ScriptIgnore] public AutomationElement element;
    [ScriptIgnore] public IntPtr handle;
    [ScriptIgnore] public int nativeIndex,accessibleId;
    [ScriptIgnore] public long nativeChild;
  }
  static bool FormsClass(string cls,string component){
    return cls.StartsWith("WindowsForms10."+component+".app.",StringComparison.OrdinalIgnoreCase);
  }
  static bool FormsEdit(string cls){
    return FormsClass(cls,"EDIT")||FormsClass(cls,"RichEdit20W")||FormsClass(cls,"RichEdit50W");
  }
  static bool EditClass(string cls){
    return cls=="Edit"||cls.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase)||FormsEdit(cls);
  }
  // Only navigation keys on supported HWND controls. Never use
  // keyboard focus, a global keyboard hook, or a system-wide input queue.
  static readonly string[] NavKeys={"PageUp","PageDown","End","Home","ArrowLeft","ArrowUp","ArrowRight","ArrowDown"};
  [DllImport("user32",EntryPoint="MapVirtualKeyW")]
  static extern uint ScanCode(uint code,uint mapping);
  static void NavigationKey(Identity id,string lease,Item item,string key){
    int index=Array.IndexOf(NavKeys,key);
    Check(index>=0&&item.keys!=null&&Array.IndexOf(item.keys,key)>=0&&!item.is_password&&item.handle!=IntPtr.Zero&&
      item.handle.ToInt64()!=id.hwnd,"invalid_control");
    int vk=0x21+index; // VK_PRIOR through VK_DOWN
    int flags=1|(int)((ScanCode((uint)vk,0)&255)<<16)|0x1000000;
    CheckTarget(id,item.handle);
    GuardInput(id,lease);
    CheckTarget(id,item.handle);
    IntPtr result;
    Check(SendScalar(item.handle,0x100,new IntPtr(vk),new IntPtr(flags),0x22,800,out result)!=IntPtr.Zero,"background_failed");
    CheckTarget(id,item.handle);
    Check(SendScalar(item.handle,0x101,new IntPtr(vk),new IntPtr(flags|unchecked((int)0xc0000000)),0x22,800,out result)!=IntPtr.Zero,"background_failed");
  }
  // Query only controls with a known native class, in their own process and
  // hierarchy. These messages take scalars, never a cross-process pointer.
  static bool TryNumber(IntPtr h,uint msg,out int value){
    IntPtr result;
    bool ok=SendScalar(h,msg,IntPtr.Zero,IntPtr.Zero,0x22,220,out result)!=IntPtr.Zero;
    value=unchecked((int)result.ToInt64());return ok;
  }
  static bool TrackClass(string cls){
    return String.Equals(cls,"msctls_trackbar32",StringComparison.OrdinalIgnoreCase)||FormsClass(cls,"msctls_trackbar32");
  }
  static bool TrackValues(IntPtr h,string cls,out bool vertical,out bool reverse,out double[] range){
    int flags=(int)GetWindowLongPtr(h,-16).ToInt64();
    vertical=(flags&2)!=0;
    // WinForms reflects the physical vertical position for its Value property.
    reverse=vertical&&FormsClass(cls,"msctls_trackbar32");
    range=null;
    // No inferred orientation for mirrored, RTL, reversed or custom ranges.
    if(!TrackClass(cls)||(flags&0x200)!=0||(Style(h)&0x407000)!=0)return false;
    int lo,hi,pos;
    if(!TryNumber(h,0x401,out lo)||!TryNumber(h,0x402,out hi)||!TryNumber(h,0x400,out pos)||
      lo<0||lo>=hi||hi>65535||pos<lo||pos>hi)return false;
    range=new double[]{lo,reverse?lo+hi-pos:pos,hi};
    return true;
  }
  static void ControlState(Identity id,Item item,string cls){
    var h=item.handle;
    if(h==IntPtr.Zero||item.is_password)return;
    int flags=(int)GetWindowLongPtr(h,-16).ToInt64(),value;
    bool list=cls=="ListBox"||FormsClass(cls,"LISTBOX");
    bool combo=cls=="ComboBox"||FormsClass(cls,"COMBOBOX");
    if(item.role=="Edit"&&id.name!="notepad"&&(item.vertical=EditorView(h,cls))!=null){
      item.provider="Win32";
      item.actions=item.is_read_only?new[]{"scroll"}:new[]{"set_value","scroll"};
    }else if(item.role=="List"&&list&&(flags&0x4808)==0&&TryNumber(h,0x188,out value)){
      item.keys=NavKeys;item.state="selected:"+value;
      NativeItems.Options(id,item,value);
    }else if(item.role=="ComboBox"&&combo&&(flags&3)==3&&
      TryNumber(h,0x157,out value)&&value==0&&TryNumber(h,0x147,out value)){
      item.keys=new[]{"Home","End","ArrowUp","ArrowDown"};
      item.state="selected:"+value;
      NativeItems.Options(id,item,value);
    }else if(item.role=="Slider"&&TrackClass(cls)){
      bool vertical,reverse;
      if(TrackValues(h,cls,out vertical,out reverse,out item.range)){
        item.actions=new[]{"range"};
        item.state=vertical?"vertical":"horizontal";
      }
    }else if((item.role=="CheckBox"||item.role=="RadioButton")&&(cls=="Button"||FormsClass(cls,"BUTTON"))){
      // Owner-drawn WinForms checkboxes can report 0 for BM_GETCHECK even when checked.
      bool radio=item.role=="RadioButton";
      object selected=null;
      try{selected=item.element.GetCurrentPropertyValue(radio?SelectionItemPattern.IsSelectedProperty:TogglePattern.ToggleStateProperty,true);}
      catch(InvalidOperationException){}
      catch(COMException){}
      if(radio&&selected is bool)item.state=(bool)selected?"selected":"unselected";
      else if(!radio&&selected is ToggleState)item.state=selected.ToString();
      else if(cls=="Button"&&(flags&15)!=11&&TryNumber(h,0xf0,out value)&&value>=0&&value<=2)
        item.state=radio?(value==1?"selected":"unselected"):((ToggleState)value).ToString();
      item.actions=new[]{radio?"select":"toggle"};
    }
    if(item.state!=null){
      item.provider="Win32";
      item.element_token+="|"+item.state+(item.range==null?"":"|"+String.Join(",",item.range));
    }
  }
  static void SetTrack(Identity id,string lease,Item item,double next){
    var h=item.handle;
    Check(item.range!=null&&item.provider=="Win32"&&item.role=="Slider"&&h!=IntPtr.Zero&&
      next==Math.Truncate(next)&&next>=item.range[0]&&next<=item.range[2],"invalid_control");
    var parent=GetAncestor(h,1);
    var cls=WindowName(h,true);
    Action guard=delegate(){
      CheckTarget(id,h);CheckTarget(id,parent);
      // GuardInput temporarily disables only the root. No other parent may
      // be disabled and the marker must belong to this exact operation.
      bool guarded=parent.ToInt64()==id.hwnd&&(GetProp(parent,Tag(lease)).ToInt32()&4)!=0;
      Check(GetAncestor(h,1)==parent&&IsWindowEnabled(h)&&IsWindowEnabled(parent)!=guarded&&
        WindowName(h,true)==cls,"control_changed");
    };
    guard();GuardInput(id,lease);guard();
    bool vertical,reverse;
    double[] now;
    Check(TrackValues(h,cls,out vertical,out reverse,out now)&&item.state==(vertical?"vertical":"horizontal")&&
      now[0]==item.range[0]&&now[1]==item.range[1]&&now[2]==item.range[2],"control_changed");
    if(now[1]==next)return;
    int raw=(int)(reverse?now[0]+now[2]-next:next);
    IntPtr unused;
    guard();
    Check(SendScalar(h,0x405,new IntPtr(1),new IntPtr(raw),0x22,900,out unused)!=IntPtr.Zero,"background_failed");
    uint notify=vertical?0x115u:0x114u;
    // TBM_SETPOS does not notify the owner. Notify only this control's
    // validated parent, as a release (TB_THUMBPOSITION and TB_ENDTRACK).
    guard();
    int actual;
    Check(TryNumber(h,0x400,out actual)&&actual==raw,"action_unverified");
    Check(SendScalar(parent,notify,new IntPtr(((long)raw<<16)|4L),h,0x22,900,out unused)!=IntPtr.Zero,"action_unverified");
    guard();
    Check(SendScalar(parent,notify,new IntPtr(8),h,0x22,900,out unused)!=IntPtr.Zero,"action_unverified");
    guard();
    Check(TrackValues(h,cls,out vertical,out reverse,out now)&&now[0]==item.range[0]&&now[1]==next&&now[2]==item.range[2],
      "action_unverified");
  }
  static Item Describe(AutomationElement element,Identity id,bool cached=false){
    var a=cached?element.Cached:element.Current;
    if(a.ProcessId!=id.pid||!a.IsEnabled)return null;
    string role=a.ControlType.ProgrammaticName.Replace("ControlType.","");
    IntPtr handle=new IntPtr(a.NativeWindowHandle);
    string cls=handle==IntPtr.Zero?"":WindowName(handle,true);
    bool native=EditClass(cls),fallback=a.ControlType==ControlType.Pane;
    // UIA can report ordinary WinForms controls as panes. Check the native class,
    // actual PID and HWND ancestor before offering any operation on such a control.
    if(handle!=IntPtr.Zero){
      uint pid;
      if(GetWindowThreadProcessId(handle,out pid)==0||pid!=id.pid||GetAncestor(handle,2)!=new IntPtr(id.hwnd)||
        !IsWindowVisible(handle)||!IsWindowEnabled(handle))return null;
      if(role=="Pane"&&native)role="Edit";
      if(role=="Pane"&&FormsClass(cls,"BUTTON"))role="Button";
      if(role=="Pane"&&FormsClass(cls,"LISTBOX"))role="List";
      if(role=="Pane"&&FormsClass(cls,"COMBOBOX"))role="ComboBox";
      if(role=="Pane"&&TrackClass(cls))role="Slider";
    }
    if(a.IsOffscreen&&!(id.minimized&&handle!=IntPtr.Zero&&handle.ToInt64()!=id.hwnd))return null;
    if(role=="Window"||role=="TitleBar"||role=="Pane"||role=="MenuBar"||role=="SystemMenu")return null;
    var rect=a.BoundingRectangle;
    if(rect.IsEmpty||rect.Width<1||rect.Height<1)return null;
    int x=(int)Math.Round(rect.X)-id.x,y=(int)Math.Round(rect.Y)-id.y;
    int w=(int)Math.Round(rect.Width),h=(int)Math.Round(rect.Height);
    if(x+w/2<0||y+h/2<0||x+w/2>=id.w||y+h/2>=id.h)return null;
    bool password=a.IsPassword,editable=false;
    string runtime=RuntimeId(element);
    if(!password&&(role=="Edit"||role=="Document")){
      if(role=="Document"&&(cls=="Edit"||FormsEdit(cls)))role="Edit";
      long style=native?GetWindowLongPtr(handle,-16).ToInt64():0;
      if(native&&(style&0x20)!=0)password=true;
      if(!password&&role=="Document")editable=id.name=="notepad"&&id.klass=="Notepad"&&cls=="RichEditD2DPT"&&
        id.documentId!=null&&id.documentId.StartsWith(runtime+":");
      if(!password&&role=="Edit"&&native){
        IntPtr mask;
        if((style&0x0800)==0&&SendScalar(handle,0xD2,IntPtr.Zero,IntPtr.Zero,0x22,500,out mask)!=IntPtr.Zero){
          password=mask!=IntPtr.Zero;editable=!password;
        }
      }
    }
    // Edit controls sometimes expose user content as their UIA Name.
    bool comboValue=role=="ComboBox"&&(fallback||handle==IntPtr.Zero||(GetWindowLongPtr(handle,-16).ToInt64()&3)!=3);
    string label=password||role=="Edit"||role=="Document"||comboValue?"":element.Current.Name??"";
    if(label.Length>160)label=label.Substring(0,160);
    string kind=a.AutomationId??"";
    var item=new Item{role=role,label=label,automation_id=kind,enabled=true,is_password=password,
      text_range=!password&&editable&&role=="Edit"&&native,
      keys=!password&&editable&&role=="Edit"?NavKeys:null,
      is_read_only=!editable,actions=editable?new[]{"set_value"}:new string[0],element=element,handle=handle,
      frame=new Frame{x=id.x+x,y=id.y+y,w=w,h=h}};
    // Include the role, bounds, visible label and state in our private selector.
    item.element_token=runtime+"|"+handle.ToInt64()+"|"+role+"|"+x+","+y+","+w+","+h+"|"+
      kind.Length+":"+kind+"|"+label.Length+":"+label;
    if(!Office.Known(id)&&handle!=IntPtr.Zero&&handle.ToInt64()!=id.hwnd)ControlState(id,item,cls);
    return item;
  }
  static List<Item> Items(Identity id,bool office=false,int budgetMs=2000,int maxItems=140,Action truncated=null,bool details=false){
    // Batch UIA metadata for one inspection only. Do not batch labels or
    // values. Re-read live state and identity before dispatching any input.
    // Keep caption discovery independent of metadata caching. An Edit's
    // LabeledBy relation is read live only after its identity checks.
    bool batchMetadata=id.name!="notepad";
    CacheRequest cache=null;
    if(batchMetadata){
      cache=new CacheRequest();
      cache.TreeScope=TreeScope.Element;
      cache.Add(AutomationElement.ProcessIdProperty);
      cache.Add(AutomationElement.IsEnabledProperty);
      cache.Add(AutomationElement.IsOffscreenProperty);
      cache.Add(AutomationElement.ControlTypeProperty);
      cache.Add(AutomationElement.BoundingRectangleProperty);
      cache.Add(AutomationElement.IsPasswordProperty);
      cache.Add(AutomationElement.NativeWindowHandleProperty);
      cache.Add(AutomationElement.AutomationIdProperty);
    }
    var output=new List<Item>();
    var walk=TreeWalker.ControlViewWalker;
    var queue=new Queue<AutomationElement>();
    var headers=new HashSet<AutomationElement>();
    var root=AutomationElement.FromHandle(new IntPtr(id.hwnd));
    queue.Enqueue(root);
    int seen=0,group=0;
    bool skippedReport=false;
    var time=Stopwatch.StartNew();
    while(queue.Count>0&&seen<400&&output.Count<maxItems&&time.ElapsedMilliseconds<budgetMs){
      var current=queue.Dequeue();group++;
      try{
        var groupHandle=IntPtr.Zero;
        if(!office&&batchMetadata&&id.klass.StartsWith("WindowsForms10.",StringComparison.OrdinalIgnoreCase))
          groupHandle=group==1?new IntPtr(id.hwnd):new IntPtr(current.Cached.NativeWindowHandle);
        foreach(var sibling in NativeItems.Siblings(id,current,groupHandle,walk,cache)){
          if(seen>=400||output.Count>=maxItems||time.ElapsedMilliseconds>=budgetMs)break;
          seen++;
          if(sibling.button!=null){
            sibling.button.group=group;output.Add(sibling.button);continue;
          }
          var child=sibling.element;
          try{
            var metadata=batchMetadata?child.Cached:child.Current;
            if(metadata.ProcessId!=id.pid||metadata.ControlType==ControlType.TitleBar||
              metadata.ControlType==ControlType.MenuBar||metadata.ControlType==ControlType.Window||metadata.IsPassword)continue;
            if(metadata.ControlType==ControlType.TabItem&&headers.Contains(current)){queue.Enqueue(child);continue;}
            var hwnd=new IntPtr(metadata.NativeWindowHandle);
            if(!office&&id.name!="notepad"&&NativeItems.AddPanel(id,hwnd,metadata.ControlType==ControlType.Table,
              output,time,budgetMs,maxItems,details))continue;
            bool virtualItems=NativeItems.Add(id,hwnd,output,time,budgetMs,maxItems,details);
            if(virtualItems){
              if(output[output.Count-1].role=="TabItem"){headers.Add(child);queue.Enqueue(child);}
              continue;
            }
            // A report rejected for hidden columns, custom data or an
            // ambiguous layout must not reappear as unlabeled UIA cells.
            if(!office&&id.name!="notepad"&&NativeItems.ReportMode(hwnd)){
              skippedReport=true;continue;
            }
            if(output.Count>=maxItems)break;
            var item=Describe(child,id,batchMetadata);
            if(item!=null){
              item.group=group;
              if(!office&&item.role=="Text")item.captionId=item.element_token.Split('|')[0];
              if(!office&&item.role=="Edit"&&!item.is_password&&id.name!="notepad"){
                try{
                  var caption=child.Current.LabeledBy;
                  if(caption!=null)item.labelId=RuntimeId(caption);
                }catch(ElementNotAvailableException){continue;}
                 catch(COMException){continue;}
                 catch(InvalidOperationException){continue;}
              }
              output.Add(item);
            }
            if(item==null||!item.is_password)queue.Enqueue(child);
          }catch(ElementNotAvailableException){}
        }
      }catch(ElementNotAvailableException){}
    }
    bool limited=skippedReport||queue.Count!=0||output.Count>=maxItems||seen>=400||time.ElapsedMilliseconds>=budgetMs;
    if(limited&&truncated!=null)truncated();
    if(!office&&id.name!="notepad"&&!Office.Known(id))Fields.Link(output,!limited);
    return output;
  }
  static Item Find(Identity id,string token,string mismatch="invalid_control"){
    Check(!String.IsNullOrEmpty(token),"invalid_control");
    if(NativeItems.IsButton(token))return NativeItems.ResolveButton(id,token,mismatch);
    // Reduce round-trips to UIA for large trees. Never accept a handle without
    // rechecking its owner and the complete selector, including the UIA runtime ID.
    var parts=token.Split(new[]{'|'},3);
    long raw;
    if(parts.Length==3&&Int64.TryParse(parts[1],out raw)&&raw!=0){
      var handle=new IntPtr(raw);
      CheckTarget(id,handle);
      var direct=Describe(AutomationElement.FromHandle(handle),id);
      // Re-scan even an unlabelled editor. It might have gained a caption
      // or become a sensitive field while the user considered a request.
      if(direct!=null&&direct.role!="Edit"&&direct.element_token==token)return direct;
    }
    var matches=Items(id,false,2000,320).FindAll(item=>!item.is_password&&item.element_token==token);
    Check(matches.Count==1,mismatch);
    return matches[0];
  }
  static bool NativeEdit(Item field){
    if(field.handle==IntPtr.Zero)return false;
    var cls=WindowName(field.handle,true);
    return EditClass(cls);
  }
  sealed class Fields {
    int left=4,characters=3600;
    readonly FieldPage page;
    public bool TableRead {get{return page==null||page.readKey==null;}}
    readonly HashSet<Item> selected=new HashSet<Item>();
    public Fields(Parameters p){
      page=p.scanMore?p.fieldPage:null;
      if(page!=null)Check(page.offset>=0&&page.offset<=319&&page.limit>=1&&page.limit<=100&&
        page.caption!=null&&page.caption.Length<=80&&page.role!=null&&page.role.Length<=40,"invalid_parameters");
    }
    public void Plan(IList<Item> items){
      if(page==null)return;
      if(page.readKey!=null){
        Check(page.readKey.Length>=1&&page.readKey.Length<=4096&&page.role=="Edit"&&page.limit==1,"invalid_parameters");
        foreach(var item in items)
          if(item.role=="Edit"&&item.element_token==page.readKey)selected.Add(item);
        return;
      }
      // Filter only releasable labels. Skip all other value providers.
      int seen=0;
      var term=page.caption.Normalize().ToLowerInvariant();
      foreach(var item in items){
        if(!item.enabled||item.is_password||item.element_token==null||item.role==null||
           page.role.Length>0&&!String.Equals(item.role,page.role,StringComparison.OrdinalIgnoreCase))continue;
        string label=item.label??"";
        if(label.Length>160)label=label.Substring(0,160);
        if(term.Length>0){
          try{if(!label.Normalize().ToLowerInvariant().Contains(term))continue;}
          catch(ArgumentException){continue;} // Truncation may have split a surrogate pair.
        }
        if(seen++<page.offset)continue;
        selected.Add(item);
        if(selected.Count==page.limit)break;
      }
    }
    public static bool Sensitive(string hint){
      return System.Text.RegularExpressions.Regex.IsMatch(hint??"",
        @"(?i)pass(?:word|code)?|token|secret|(?:^|\W)(otp|pin|cvv|cvc)(?:$|\W)|card.?number|密码|密钥|口令|验证码|银行卡");
    }
    // A title is eligible only if it is a visible Text node that the same
    // inspection already returned. Never use Edit.Name (often the value),
    // value patterns, tooltips, a neighboring control's content or an ID.
    static bool LeftOf(Item title,Item input){
      if(title.group<=0||title.group!=input.group||title.frame==null||input.frame==null)return false;
      Frame a=title.frame,b=input.frame;
      long gap=(long)b.x-a.x-a.w;
      long dy=Math.Abs(((long)b.y-a.y)*2+b.h-a.h);
      return gap>=0&&gap<=Math.Min(112,Math.Max(40,a.h*3))&&dy<=Math.Max(6,Math.Min(a.h,b.h)*2/3)&&
        a.h<=2*b.h&&b.h<=3*a.h&&a.w>2&&a.h>2;
    }
    static bool Title(Item t){
      return t.role=="Text"&&t.enabled&&!t.is_password&&!String.IsNullOrEmpty(t.captionId)&&
        !String.IsNullOrWhiteSpace(t.label)&&t.label.Length<=80&&!Array.Exists(t.label.ToCharArray(),c=>
          Char.IsControl(c)||Char.GetUnicodeCategory(c)==System.Globalization.UnicodeCategory.Format);
    }
    public static void Link(List<Item> items,bool geometry){
      var titles=items.FindAll(Title);
      if(titles.Count==0)return;
      var inputs=items.FindAll(t=>t.role=="Edit"&&t.enabled&&!t.is_password&&t.frame!=null);
      foreach(var input in inputs){
        bool referenced=input.labelId!=null;
        if(!geometry&&!referenced)continue;
        var matches=titles.FindAll(t=>referenced?t.captionId==input.labelId:LeftOf(t,input));
        if(matches.Exists(t=>Sensitive(t.label))){
          input.is_password=true;input.is_read_only=true;input.plain_value=null;
          input.keys=null;input.actions=new string[0];continue;
        }
        if(matches.Count!=1)continue;
        Item title=matches[0];
        if(!referenced&&(inputs.Exists(e=>e!=input&&(e.labelId==title.captionId||LeftOf(title,e)))||
           items.Exists(a=>a!=title&&a!=input&&a.frame!=null&&a.group==input.group&&
             a.frame.x>=title.frame.x+title.frame.w&&LeftOf(a,input))))continue;
        input.label=title.label;
        input.labelSource=referenced?"labeledBy":"left";
        // Bind even a geometric hint to the exact caption and recheck before
        // dispatch. Do not silently retarget a form that has been recycled.
        input.element_token+="|l3:"+input.labelSource+":"+title.element_token;
      }
    }
    // Ordinary inspections advertise a reader without transporting a long
    // value. A subsequent explicit inspection names exactly one editor. The
    // full value only crosses the private local pipe for segmentation and
    // revision checks. Never use it as a short write or selection preview.
    public void Reader(Item item,Func<string> read){
      if(!item.enabled||item.is_password||item.role!="Edit"||item.element_token==null||
         Sensitive(item.automation_id)||Sensitive(item.label)||page!=null&&!selected.Contains(item))return;
      item.can_page=true;
      if(page==null||page.readKey==null||selected.Count!=1||item.element_token!=page.readKey)return;
      try{
        var text=read();
        if(text==null||text.Length>65536||text.IndexOf('\0')>=0)return;
        item.page_value=text;
      }catch{/* Unavailable or too large. Do not fall back to the clipboard. */}
    }
    public void Add(Item item,Func<string> read,bool allowReadOnly=false){
      if(page!=null&&page.readKey!=null)return;
      if(left<=0||characters<=0||item.role!="Edit"||item.is_password||(item.is_read_only&&!allowReadOnly)||!item.enabled)return;
      if(page!=null&&!selected.Contains(item)||Sensitive(item.automation_id))return;
      try{
        var text=read();
        if(text==null||text.Length>3602)return;
        text=text.Replace("\r\n","\n").Replace("\r","\n");
        if(text.Length>1800||text.Length>characters||text.IndexOf('\0')>=0)return;
        item.plain_value=text;left--;characters-=text.Length;
      }catch{ /* A value provider is optional. Never fall back to keystrokes. */ }
    }
  }
  static string ReadLong(Identity id,Item field){
    var h=field.handle;
    Check(field.role=="Edit"&&NativeEdit(field)&&!field.is_password&&field.enabled,"invalid_control");
    CheckTarget(id,h);
    IntPtr before=IntPtr.Zero,after,mask,result;
    Check((GetWindowLongPtr(h,-16).ToInt64()&0x24)==4&&
      SendScalar(h,0xD2,IntPtr.Zero,IntPtr.Zero,0x22,600,out mask)!=IntPtr.Zero&&mask==IntPtr.Zero&&
      SendScalar(h,14,IntPtr.Zero,IntPtr.Zero,0x22,600,out before)!=IntPtr.Zero&&
      before.ToInt64()>=0&&before.ToInt64()<=65536,"invalid_control");
    var buffer=new StringBuilder(before.ToInt32()+2);
    Check(SendMessageTimeout(h,13,new IntPtr(buffer.Capacity),buffer,0x22,600,out result)!=IntPtr.Zero&&
      result==before&&buffer.Length==before.ToInt32()&&
      SendScalar(h,14,IntPtr.Zero,IntPtr.Zero,0x22,600,out after)!=IntPtr.Zero&&after==before,"invalid_control");
    CheckTarget(id,h);
    return buffer.ToString();
  }
  static string ReadText(Identity id,Item field){
    Check(!field.is_password&&field.enabled&&!field.is_read_only,"invalid_control");
    if(field.role=="Document"){
      var text=(TextPattern)field.element.GetCurrentPattern(TextPattern.Pattern);
      return text.DocumentRange.GetText(3602);
    }
    Check(field.role=="Edit"&&NativeEdit(field),"invalid_control");
    CheckTarget(id,field.handle);
    Check((GetWindowLongPtr(field.handle,-16).ToInt64()&0x0820)==0,"invalid_control");
    IntPtr mask;
    Check(SendScalar(field.handle,0xD2,IntPtr.Zero,IntPtr.Zero,0x22,600,out mask)!=IntPtr.Zero&&mask==IntPtr.Zero,"invalid_control");
    var buffer=new StringBuilder(3602);
    IntPtr result;
    Check(SendMessageTimeout(field.handle,13,new IntPtr(buffer.Capacity),buffer,0x22,600,out result)!=IntPtr.Zero,"invalid_control");
    return buffer.ToString();
  }

  static string Normalize(string text){return text.Replace("\r\n","\r").Replace("\n","\r");}
  // matchAt is the gateway's validated UTF-16 start within the normalized,
  // fully matched text. An older request without it must still be unambiguous.
  static int MatchStart(Parameters p,string value,string piece,string error){
    int start=p.matchAt??value.IndexOf(piece,StringComparison.Ordinal);
    Check(start>=0&&start<=value.Length-piece.Length&&
      (p.matchAt.HasValue?String.CompareOrdinal(value,start,piece,0,piece.Length)==0:
        value.LastIndexOf(piece,StringComparison.Ordinal)==start),error);
    return start;
  }
  static int SpanIndex(Parameters p,string raw){
    Check(p.allowRead&&!String.IsNullOrEmpty(p.selectText)&&p.selectText.Length<=1800&&
      !String.IsNullOrEmpty(p.expected)&&p.expected.Length<=1800,"invalid_control");
    string value=Normalize(p.expected),piece=Normalize(p.selectText);
    Check(raw!=null&&Normalize(raw)==value,"text_changed");
    return MatchStart(p,value,piece,"invalid_selection");
  }
  // Standard Edit counts CRLF as two positions. Modern RichEdit counts a
  // paragraph break as one, even if WM_GETTEXT expands it to two characters.
  static void NativeRange(Identity window,Item field,string value,int from,int to){
    var target=field.handle;
    CheckTarget(window,target);
    string cls=WindowName(target,true);
    if(cls=="Edit"||FormsClass(cls,"EDIT")){
      to=value.Substring(0,to).Replace("\r","\r\n").Length;
      from=value.Substring(0,from).Replace("\r","\r\n").Length;
    }
    IntPtr ignored,selection;
    Connected();
    Check(SendScalar(target,0xb1,new IntPtr(from),new IntPtr(to),0x22,1000,out ignored)!=IntPtr.Zero,"background_failed");
    CheckTarget(window,target);
    Check(Normalize(ReadText(window,field))==value,"text_changed");
    Check(SendScalar(target,0xb0,IntPtr.Zero,IntPtr.Zero,0x22,1000,out selection)!=IntPtr.Zero&&
      (int)(selection.ToInt64()&0xffff)==from&&(int)((selection.ToInt64()>>16)&0xffff)==to,"control_changed");
    CheckTarget(window,target);
  }
  static int PatchIndex(Parameters p,string value){
    Check(p.editMode=="patch"&&!String.IsNullOrEmpty(p.match)&&p.match.Length<=1800,"invalid_write");
    string piece=Normalize(p.match);
    Check(piece.Length<value.Length,"invalid_write");
    return MatchStart(p,value,piece,"invalid_write");
  }
  static string NextText(Parameters p,string current,string text){
    Check(current!=null&&!String.IsNullOrEmpty(text)&&text.Length<=1800&&!text.Contains("\0"),"invalid_write");
    string mode=p.editMode??"empty";
    Check(p.match==null&&!p.matchAt.HasValue||mode=="patch","invalid_write");
    if(mode=="empty"){
      Check(p.expected==null,"invalid_write");
      Check(current=="","nonempty_document");
    }else{
      Check(p.allowEdit&&(mode=="append"||mode=="replace"||mode=="patch")&&!String.IsNullOrEmpty(p.expected)&&p.expected.Length<=1800,"invalid_write");
      Check(Normalize(current)==Normalize(p.expected),"text_changed");
    }
    string before=Normalize(current),result=Normalize(text);
    if(mode=="append")result=before+result;
    if(mode=="patch"){
      int start=PatchIndex(p,before);
      result=before.Substring(0,start)+result+before.Substring(start+Normalize(p.match).Length);
      Check(result!=before,"invalid_write");
    }
    Check(result.Length<=1800,"invalid_write");
    return result;
  }
  // An optional pointer path for static drawing surfaces which expose no
  // actionable controls. It is never enabled by an MCP argument. WinForms
  // and Tk sample the queue's button state instead of WM_MOUSEMOVE.wParam.
  static class Canvas {
    [StructLayout(LayoutKind.Sequential)]
    struct Info {
      public uint size,flags;
      public IntPtr active,focus,capture,menu,move,caret;
      public Rect area;
    }
    [DllImport("user32")] static extern bool GetGUIThreadInfo(uint thread,ref Info value);
    [DllImport("kernel32")] static extern uint GetCurrentThreadId();
    [DllImport("user32")] static extern uint GetQueueStatus(uint flags);
    [DllImport("user32")] static extern bool AttachThreadInput(uint source,uint destination,bool on);
    [DllImport("user32")] static extern bool GetKeyboardState([Out] byte[] state);
    [DllImport("user32")] static extern bool SetKeyboardState([In] byte[] state);
    public static bool Allowed(Identity id){
      return !Office.Known(id)&&id.name!="notepad"&&id.name!="msedge"&&id.name!="chrome"&&
        !id.klass.StartsWith("Chrome_WidgetWin_",StringComparison.Ordinal);
    }
    public static string Mode(Identity id,bool semantic,string document,bool limited,int count){
      if(!Allowed(id)||id.minimized||limited||count!=0||document!=null)return null;
      if(id.klass=="TkTopLevel")return !semantic&&TkSurface(id)!=IntPtr.Zero?"tk":null;
      // One handle, no ambiguous child subwindows or virtual controls.
      if(GetWindow(new IntPtr(id.hwnd),5)!=IntPtr.Zero)return null;
      if(id.klass.StartsWith("WindowsForms10.Window.",StringComparison.Ordinal)&&!semantic)return "forms";
      return "surface";
    }
    // A Tk frame can hold many unrelated widgets. Accept just one
    // unambiguous surface filling the client, with no sibling controls.
    static IntPtr TkSurface(Identity id){
      var z=new IntPtr(id.hwnd);
      for(int depth=0;depth<12;depth++){
        var next=GetWindow(z,5);
        if(next==IntPtr.Zero)return depth==0?IntPtr.Zero:z;
        if(GetWindow(next,2)!=IntPtr.Zero||WindowName(next,true)!="TkChild"||
          !IsWindowVisible(next)||!IsWindowEnabled(next)||!SameClient(id,next))return IntPtr.Zero;
        z=next;
      }
      return IntPtr.Zero;
    }
    static bool SameClient(Identity id,IntPtr hwnd){
      var pt=new Point();
      Rect rect;
      return GetClientRect(hwnd,out rect)&&rect.right==id.w&&rect.bottom==id.h&&
        ClientToScreen(hwnd,ref pt)&&pt.x==id.x&&pt.y==id.y;
    }
    public static uint Background(Identity id,IntPtr child,bool pressed){
      uint pid,other;
      var root=new IntPtr(id.hwnd);
      uint thread=GetWindowThreadProcessId(child,out pid);
      Check(thread!=0&&pid==id.pid&&GetWindowThreadProcessId(root,out other)==thread&&other==pid,"window_changed");
      Check(SameClient(id,root)&&(child==root||SameClient(id,child)),"window_changed");
      var front=GetForegroundWindow();
      Check(front==IntPtr.Zero||GetWindowThreadProcessId(front,out other)!=0&&other!=pid,"canvas_in_use");
      var g=new Info{size=(uint)Marshal.SizeOf(typeof(Info))};
      Check(GetGUIThreadInfo(thread,ref g)&&(g.flags&30)==0&&g.menu==IntPtr.Zero&&g.move==IntPtr.Zero&&
        (g.capture==IntPtr.Zero||pressed&&g.capture==child)&&
        (g.active==IntPtr.Zero||g.active==root)&&(g.focus==IntPtr.Zero||GetAncestor(g.focus,2)==root),"canvas_in_use");
      return thread;
    }
    public static string Validate(Request req,Identity id){
      var p=req.options;
      Check(p.allowCanvas&&Allowed(id)&&!id.minimized&&p.canvasFrame!=null&&p.canvasFrame.Length==44&&
        p.width==id.w&&p.height==id.h&&p.element_token==null&&p.gesture==null&&p.officeKey==null&&
        p.selectText==null&&!p.rangeValue.HasValue&&!p.optionIndex.HasValue&&
        (req.action=="click"||req.action=="drag"||req.action=="scroll"),"invalid_control");
      var root=new IntPtr(id.hwnd);
      Background(id,root,false);
      string document;
      bool limited;int height;
      var list=UiActions.Inspect(id,null,out document,false,out limited,out height);
      bool semantic=list!=null;
      if(!semantic)list=Items(id,false,1800,140,delegate{limited=true;});
      var mode=Mode(id,semantic,document,limited,list.Count);
      Check(mode!=null&&mode==p.canvasMode,"canvas_changed");
      Check(mode!="tk"||req.action!="scroll","invalid_control");
      // Compare the original encoded client image. No comparison of a
      // thumbnail or a desktop composite and no transmission of the digest.
      var image=Maa.Capture(id,req.identity.minimized,true);
      using(var hash=System.Security.Cryptography.SHA256.Create()){
        Check(Convert.ToBase64String(hash.ComputeHash(Convert.FromBase64String(image)))==p.canvasFrame,"canvas_changed");
      }
      Verify(id,true);
      Background(id,root,false);
      return mode;
    }
    static void Left(bool pressed){
      // Set just VK_LBUTTON in this input queue. No global input or keyboard
      // messages. Keep all other state unchanged and never persist the buffer.
      var state=new byte[256];
      try{
        Check(GetKeyboardState(state),"canvas_state_unavailable");
        state[1]=(byte)((state[1]&0x7f)|(pressed?0x80:0));
        Check(SetKeyboardState(state),"canvas_state_unavailable");
      }finally{Array.Clear(state,0,state.Length);}
    }
    [DllImport("user32",EntryPoint="PostMessageW")]
    static extern bool Wake(IntPtr child,uint message,IntPtr wp,IntPtr lp);
    static void Button(IntPtr child,uint message,Point point){
      IntPtr ignored;
      Check(point.x>=0&&point.y>=0&&point.x<32768&&point.y<32768,"invalid_coordinates");
      var loc=new IntPtr((point.y<<16)|point.x);
      Check(SendScalar(child,message,new IntPtr(message==0x202?0:1),loc,0x22,450,out ignored)!=IntPtr.Zero,"action_unverified");
      // A sent window message can leave Tcl waiting with events in its own queue.
      if(WindowName(child,true)=="TkChild")Wake(child,0,IntPtr.Zero,IntPtr.Zero);
    }
    static void Hold(Identity id,IntPtr child,Point start,Point end,Parameters p,bool drag,uint tid){
      // A fresh worker thread has no windows. Never join the foreground queue.
      uint mine=GetCurrentThreadId();
      GetQueueStatus(0x407);
      CheckTarget(id,child);
      Check(mine!=tid&&Background(id,child,false)==tid,"canvas_in_use");
      Check(AttachThreadInput(mine,tid,true),"canvas_state_unavailable");
      bool down=false;
      var last=start;
      try{
        CheckTarget(id,child);
        Check(Background(id,child,false)==tid&&!IsWindowEnabled(new IntPtr(id.hwnd)),"canvas_in_use");
        Left(true);
        down=true;
        Button(child,0x201,start);
        if(drag){
          var timer=Stopwatch.StartNew();
          int segments=(p.via==null?0:p.via.Length)+1;
          int steps=Math.Max(2,p.durationMs/(20*segments));
          for(int i=0;i<segments;i++){
            var next=i+1==segments?end:p.via[i];
            for(int j=1;j<=steps;j++){
              int delay=(int)(p.durationMs*(i*steps+j)/(segments*steps)-timer.ElapsedMilliseconds);
              if(delay>0)Thread.Sleep(delay);
              CheckTarget(id,child);
              Check(Background(id,child,true)==tid&&timer.ElapsedMilliseconds<p.durationMs+400,"action_unverified");
              last=new Point{x=start.x+(int)Math.Round((double)(next.x-start.x)*j/steps),
                y=start.y+(int)Math.Round((double)(next.y-start.y)*j/steps)};
              Left(true);
              Button(child,0x200,last);
            }
            start=next;
          }
        }
      }finally{
        try{
          if(down){
            uint pid;
            try{Left(false);}
            finally{
              if(GetWindowThreadProcessId(child,out pid)==tid&&pid==id.pid&&GetAncestor(child,2).ToInt64()==id.hwnd)
                Button(child,0x202,last);
            }
          }
        }finally{Check(AttachThreadInput(mine,tid,false),"action_unverified");}
      }
    }
    public static void Input(Identity id,string lease,IntPtr child,Point start,Point end,Parameters p,bool drag,string mode){
      Check(mode=="tk"?child!=IntPtr.Zero&&child==TkSurface(id):mode=="forms"&&child.ToInt64()==id.hwnd,"invalid_control");
      uint tid=Background(id,child,false);
      GuardInput(id,lease);
      Exception failure=null;
      var worker=new Thread((ThreadStart)delegate{
        try{Hold(id,child,start,end,p,drag,tid);}catch(Exception e){failure=e;}
      });
      worker.IsBackground=true;
      worker.SetApartmentState(ApartmentState.MTA);
      worker.Start();
      worker.Join(); // bounded by the outer job watchdog
      if(failure!=null)throw failure;
      CheckTarget(id,child);
      Check(Background(id,child,false)==tid,"action_unverified");
    }
  }
  static object Execute(Request req){
    if(req.options.allowCanvas||req.options.canvasFrame!=null||req.options.canvasMode!=null){
      Check(req.options.allowCanvas&&Canvas.Allowed(req.identity)&&
        (req.action=="get_window_state"?req.options.include_screenshot&&req.options.runtimeId==null:
         req.options.canvasMode!=null&&req.options.canvasFrame!=null&&req.options.officeKey==null&&
         (req.action=="click"||req.action=="scroll"||req.action=="drag")),"invalid_control");
    }
    if(req.options.selectText!=null){
      Check(req.action=="drag"&&req.options.element_token!=null&&req.options.allowRead&&
        (!Office.Known(req.identity)||req.identity.name=="winword"&&req.options.officeKey==req.options.element_token)&&
        req.identity.name!="notepad"&&!NativeItems.IsToken(req.options.element_token)&&req.options.gesture==null&&
        !req.options.rangeValue.HasValue&&!req.options.optionIndex.HasValue&&req.options.editMode==null&&
        req.options.via==null&&req.options.value==null&&req.options.text==null,"invalid_control");
    }
    if(req.options.optionIndex.HasValue){
      Check(req.action=="click"&&req.options.gesture==null&&req.options.via==null&&
        !Office.Known(req.identity)&&req.options.element_token!=null,"invalid_control");
    }else if(req.options.gesture=="expand"||req.options.gesture=="collapse"){
      Check(req.action=="click"&&req.options.via==null&&!Office.Known(req.identity)&&
        (UiActions.IsToken(req.options.element_token)||NativeItems.IsToken(req.options.element_token)),"invalid_control");
    }else if(req.options.via!=null||req.options.gesture!=null){
      Check(!Office.Known(req.identity)&&req.identity.name!="notepad"&&!UiActions.IsToken(req.options.element_token),"invalid_control");
      Check(req.options.via==null||req.action=="drag"&&req.options.element_token==null&&
        req.options.via.Length>0&&req.options.via.Length<=12,"invalid_coordinates");
      Check(req.options.gesture==null||req.action=="click"&&(req.options.gesture=="hover"||req.options.gesture=="double"),"invalid_parameters");
    }
    if(req.action!="get_window_state"&&Office.Operate(req)){
      return new {structuredContent=new {delivery=new {mode="background"},effect="confirmed"}};
    }
    var p=req.options;
    var id=OpenTarget(req.identity,req.lease,p.allowRestore);
    bool confirmed=false;
    if(req.action=="get_window_state"){
      // Re-resolve only the requested field on write. Include short text in an
      // inspection only when the user independently granted plain-text access.
      List<Item> controls;
      string office=null,readback=null,context=null;
      bool semantic=false,limited=false;
      int layoutHeight=id.h;
      object officeView=null;
      if(p.runtimeId!=null){
        Check(!p.include_screenshot,"invalid_parameters");
        if(CodeEditor.Token(p.runtimeId)){
          var result=CodeEditor.Read(id,p.runtimeId);
          controls=new List<Item>{result.Key};readback=result.Value;
        }else if(UiActions.IsToken(p.runtimeId)){
          var result=UiActions.Read(id,p.runtimeId,p.confirmField);
          controls=new List<Item>{result.Key};readback=result.Value;semantic=true;
        }else{
          var field=Find(id,p.runtimeId);
          controls=new List<Item>{field};
          readback=ReadText(id,field);
        }
      }else{
        var fields=p.allowRead?new Fields(p):null;
        controls=UiActions.Inspect(id,fields,out context,p.scanMore,out limited,out layoutHeight);
        semantic=controls!=null;
        if(!semantic){
          controls=new List<Item>();
          office=Office.Inspect(id,controls,p.allowEdit,p.allowRead,out officeView);
          if(office==null&&CodeEditor.Token(id.documentId))controls.Add(CodeEditor.Inspect(id,fields));
          // On large Office views the ribbon alone can consume the entire
          // traversal budget. Prioritize document and cell identity. Keep the
          // full metadata budget when a screenshot was not requested.
          if(!id.minimized||office==null)controls.AddRange(Items(id,office!=null,office!=null&&p.include_screenshot?600:p.scanMore?4400:2000,p.scanMore?320:140,()=>limited=true,
            p.allowRead&&(p.fieldPage==null||p.fieldPage.readKey==null)));
          if(fields!=null&&!Office.Known(id)&&id.name!="notepad"){
            fields.Plan(controls);
            foreach(var field in controls)if(NativeEdit(field)){
              fields.Add(field,()=>ReadText(id,field));
              if(field.role=="Edit"&&(field.vertical!=null||
                 !field.is_read_only&&(GetWindowLongPtr(field.handle,-16).ToInt64()&0x24)==4))
                fields.Reader(field,()=>ReadLong(id,field));
            }
          }
        }
      }
      string image=null;
      string canvas=p.allowCanvas?Canvas.Mode(id,semantic,context,limited,controls.Count):null;
      if(p.include_screenshot&&!id.minimized){
        Verify(id,true);
        try{image=Maa.Capture(id,req.identity.minimized,canvas!=null);}
        catch(InvalidOperationException e){
          if(e.Message!="snapshot_failed"&&e.Message!="background_failed")throw;
        }
      }
      Verify(id,true);
      return new {
        readback=readback,structuredContent=new {window_id=id.hwnd,id.pid,coordinate_frame="window",client_only=true,
          canvas_mode=canvas,elements=controls,scan_limited=limited,office_key=office,office_view=officeView,semantic_view=semantic,semantic_scope=context,layout_only=id.minimized,screenshot_composited=false,screenshot_width=id.w,screenshot_height=layoutHeight,
          window_bounds=new {id.x,id.y,width=id.w,height=layoutHeight}},
        content=image==null?new object[0]:new object[]{new {type="image",mimeType="image/png",data=image}}
      };
    }
    Check(p.delivery_mode=="background"&&req.action!="office_write","background_failed");
    string route=p.allowCanvas?Canvas.Validate(req,id):null;
    if(CodeEditor.Token(p.element_token)){
      CodeEditor.Apply(id,p,req.action);confirmed=true;
    }else if(p.optionIndex.HasValue&&NativeItems.IsToken(p.element_token)){
      Check(p.element_token.Contains("/grid/"),"invalid_control");
      confirmed=NativeItems.Apply(id,p,req.action,req.lease);
    }else if(p.optionIndex.HasValue&&UiActions.TableToken(p.element_token)){
      confirmed=UiActions.Apply(id,p,req.action,req.lease);
    }else if(p.optionIndex.HasValue){
      NativeItems.Choose(id,p,req.lease);confirmed=true;
    }else if(NativeItems.IsToken(p.element_token)){
      confirmed=NativeItems.Apply(id,p,req.action,req.lease);
    }else if(UiActions.IsToken(p.element_token)){
      confirmed=UiActions.Apply(id,p,req.action,req.lease);
    }else if(req.action=="scroll"&&p.verticalStamp!=null){
      ScrollEditor(id,req.lease,Find(id,p.element_token),p);
      confirmed=true;
    }else if(req.action=="drag"&&p.selectText!=null){
      var item=Find(id,p.element_token);
      Check(item.text_range&&NativeEdit(item)&&!Fields.Sensitive(item.automation_id),"invalid_control");
      SpanIndex(p,ReadText(id,item));
      GuardInput(id,req.lease);
      string value=Normalize(ReadText(id,item));
      int start=SpanIndex(p,value);
      NativeRange(id,item,value,start,start+Normalize(p.selectText).Length);
      confirmed=true;
    }else if(req.action=="drag"&&p.rangeValue.HasValue){
      SetTrack(id,req.lease,Find(id,p.element_token),p.rangeValue.Value);
      confirmed=true;
    }else if(req.action=="press_key"){
      NavigationKey(id,req.lease,Find(id,p.element_token),p.key);
    }else if(req.action=="type_text"||req.action=="set_value"){
      var item=Find(id,p.element_token);
      var text=req.action=="type_text"?p.text:p.value;
      Check(!String.IsNullOrEmpty(text)&&text.Length<=1800&&!text.Contains("\0"),"invalid_write");
      NextText(p,ReadText(id,item),text);
      Check(NativeEdit(item),"invalid_control");
      CheckTarget(id,item.handle);
      Maa.Input(id,req.lease,item.handle,"write",new Point(),new Point(),0,Normalize(text),item,p);
    }else{
      int x=p.x,y=p.y;
      Item field=null;
      if(p.element_token!=null){
        field=Find(id,p.element_token);
        Check(!field.is_password,"invalid_control");
        Check(req.action=="click"||req.action=="scroll","invalid_control");
        x=field.frame.x-id.x+field.frame.w/2;
        y=field.frame.y-id.y+field.frame.h/2;
      }else Check(p.width==id.w&&p.height==id.h,"window_changed");
      var target=At(id,x,y);
      if(field!=null&&field.handle!=IntPtr.Zero)Check(target==field.handle,"invalid_control");
      var start=ClientPoint(id,target,x,y);
      var end=start;
      if(req.action=="drag"){
        Check(p.durationMs>=100&&p.durationMs<=1200&&At(id,p.toX,p.toY)==target,"invalid_coordinates");
        end=ClientPoint(id,target,p.toX,p.toY);
        if(p.via!=null)for(int i=0;i<p.via.Length;i++){
          var via=p.via[i];
          Check(At(id,via.x,via.y)==target,"invalid_coordinates");
          p.via[i]=ClientPoint(id,target,via.x,via.y);
        }
      }
      if(req.action=="scroll"){
        // Tk routes its wheel by the window at the screen point, which can
        // be a completely different app when this one is covered.
        Check(id.klass!="TkTopLevel","invalid_control");
        Verify(id,true);
        if(route!=null)Canvas.Background(id,target,false);
        Scroll(id,target,x,y,p.steps,p.axis=="x");
      }else{
        Check(req.action=="drag"||req.action=="click","invalid_command");
        if(route=="tk"||route=="forms")Canvas.Input(id,req.lease,target,start,end,p,req.action=="drag",route);
        else Maa.Input(id,req.lease,target,req.action,start,end,p.durationMs,null,null,p);
      }
    }
    return new {structuredContent=new {delivery=new {mode="background"},effect=confirmed?"confirmed":"sent"}};
  }
}
