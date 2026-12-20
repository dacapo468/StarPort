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
    public static string Capture(Identity window,bool restored){
      Check(!window.minimized&&(long)window.w*window.h<=10000000,"snapshot_failed");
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
        using(var hash=System.Security.Cryptography.SHA256.Create()){
          for(int i=0;i<5&&(i==0||timer.ElapsedMilliseconds<750);i++){
            if(i>0){
              Thread.Sleep(32);
              Verify(window,true);
            }
            var frame=Frame(c,window);
            if(frame==null)continue;
            string key=Convert.ToBase64String(hash.ComputeHash(frame));
            int count;
            counts.TryGetValue(key,out count);
            counts[key]=++count;
            if(count>=bestCount){best=frame;bestCount=count;}
            if(count==3)break;
          }
        }
        Check(best!=null,"snapshot_failed");
        return Convert.ToBase64String(best);
      }finally{MaaControllerDestroy(c);}
    }
    static void Drag(IntPtr c,Identity window,IntPtr target,Point start,Point end,int ms){
      // Check the host pipe during the gesture. Always release after cancellation.
      Wait(c,MaaControllerPostTouchDown(c,0,start.x,start.y,1));
      try{
        var timer=Stopwatch.StartNew();
        int steps=Math.Max(2,ms/20);
        for(int i=1;i<=steps;i++){
          int delay=(int)(ms*i/steps-timer.ElapsedMilliseconds);
          if(delay>0)Thread.Sleep(delay);
          CheckTarget(window,target);
          int x=start.x+(int)Math.Round((double)(end.x-start.x)*i/steps);
          int y=start.y+(int)Math.Round((double)(end.y-start.y)*i/steps);
          Wait(c,MaaControllerPostTouchMove(c,0,x,y,1));
        }
      }finally{Wait(c,MaaControllerPostTouchUp(c,0));}
    }
    public static void Input(Identity window,string lease,IntPtr target,string action,Point start,Point end,int ms,string text,Item field=null){
      var c=Open(target,false);
      try{
        if(field!=null)Check(ReadText(window,field)=="","nonempty_document");
        GuardInput(window,lease);
        CheckTarget(window,target);
        if(action=="click")Wait(c,MaaControllerPostClick(c,start.x,start.y));
        else if(action=="drag")Drag(c,window,target,start,end,ms);
        else if(action=="write"){
          // Maa v6 sleeps 50 ms per UTF-16 unit. Long pastes would time out mid-field.
          // EM_REPLACESEL preserves native undo and never reads or writes the clipboard.
          if(text.Length>16){
            IntPtr result;
            string value=WindowName(target,true)=="Edit"?text.Replace("\r","\r\n"):text;
            Check(Insert(target,0xC2,new IntPtr(1),value,0x22,1800,out result)!=IntPtr.Zero,"background_failed");
          }else Wait(c,MaaControllerPostInputText(c,Encoding.UTF8.GetBytes(text+"\0")));
        }
        else throw new InvalidOperationException("invalid_command");
      }finally{MaaControllerDestroy(c);}
    }
  }

  [DllImport("user32")] static extern bool ScreenToClient(IntPtr w,ref Point pt);
  [DllImport("user32",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")]
  static extern IntPtr SendWheel(IntPtr w,uint message,IntPtr delta,IntPtr point,uint flags,uint timeout,out IntPtr result);
  static void CheckTarget(Identity id,IntPtr child){
    var w=new IntPtr(id.hwnd);
    uint pid;
    IntPtr popup=GetLastActivePopup(w);
    Check(child!=IntPtr.Zero&&GetAncestor(child,2)==w&&GetWindowThreadProcessId(child,out pid)!=0&&pid==id.pid&&
      IsWindowVisible(child)&&(popup==IntPtr.Zero||popup==w||!IsWindowVisible(popup))&&!IsIconic(w),"window_changed");
    Check(WindowName(w,false)==id.title,"window_changed");
    Connected();
  }
  static Point ClientPoint(Identity id,IntPtr child,int x,int y){
    Check(x>=0&&y>=0&&x<id.w&&y<id.h,"invalid_coordinates");
    var p=new Point{x=x+id.x,y=y+id.y};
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
  static void Scroll(Identity id,IntPtr target,int x,int y,int steps){
    Check(steps>=-10&&steps<=10&&steps!=0,"invalid_parameters");
    // v6 PostScroll moves with MK_LBUTTON to (0,0) first. Address just this child instead.
    int sx=id.x+x,sy=id.y+y;
    Check(sx>=short.MinValue&&sx<=short.MaxValue&&sy>=short.MinValue&&sy<=short.MaxValue,"invalid_coordinates");
    IntPtr ignored;
    CheckTarget(id,target);
    Check(SendWheel(target,0x20A,new IntPtr((steps*120)<<16),new IntPtr((sy<<16)|(sx&65535)),
      0x22,1000,out ignored)!=IntPtr.Zero,"background_failed");
  }
  public class Frame {public int x,y,w,h;}
  public class Item {
    public string role,label,element_token,automation_id;
    public bool enabled,is_read_only,is_password;
    public string[] actions;
    public Frame frame;
    [ScriptIgnore] public AutomationElement element;
    [ScriptIgnore] public IntPtr handle;
  }
  static Item Describe(AutomationElement element,Identity id){
    var a=element.Current;
    if(a.ProcessId!=id.pid||!a.IsEnabled||a.IsOffscreen)return null;
    string role=a.ControlType.ProgrammaticName.Replace("ControlType.","");
    if(role=="Window"||role=="TitleBar"||role=="Pane"||role=="MenuBar"||role=="SystemMenu")return null;
    var rect=a.BoundingRectangle;
    if(rect.IsEmpty||rect.Width<1||rect.Height<1)return null;
    int x=(int)Math.Round(rect.X)-id.x,y=(int)Math.Round(rect.Y)-id.y;
    int w=(int)Math.Round(rect.Width),h=(int)Math.Round(rect.Height);
    if(x+w/2<0||y+h/2<0||x+w/2>=id.w||y+h/2>=id.h)return null;
    bool password=a.IsPassword,editable=false;
    IntPtr handle=new IntPtr(a.NativeWindowHandle);
    string runtime=RuntimeId(element);
    if(!password&&(role=="Edit"||role=="Document")){
      string cls=handle==IntPtr.Zero?"":WindowName(handle,true);
      // Windows UIA sometimes reports a multiline Win32 Edit as a Document.
      if(role=="Document"&&cls=="Edit")role="Edit";
      bool native=cls=="Edit"||cls.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase);
      if(native&&(GetWindowLongPtr(handle,-16).ToInt64()&0x0820)!=0)password=true;
      if(!password&&role=="Document")editable=id.name=="notepad"&&id.klass=="Notepad"&&cls=="RichEditD2DPT"&&
        id.documentId!=null&&id.documentId.StartsWith(runtime+":");
      // UIA ValuePattern.SetValue can activate the owner even with WS_EX_NOACTIVATE.
      // Offer writes only on independently addressable, native edit controls.
      if(!password&&role=="Edit")editable=native;
    }
    // A native Edit may return its value as its UIA Name. Do not use user text
    // as an identifier or expose it as a control label on a later inspection.
    string label=password||role=="Edit"||role=="Document"?"":a.Name??"";
    if(label.Length>160)label=label.Substring(0,160);
    string kind=a.AutomationId??"";
    // Private selector. Re-resolve the same element, role, bounds and visible label at dispatch.
    string token=runtime+"|"+handle.ToInt64()+"|"+role+"|"+x+","+y+","+w+","+h+"|"+kind+"|"+label;
    return new Item{role=role,label=label,element_token=token,automation_id=kind,enabled=true,is_password=password,
      is_read_only=!editable,actions=editable?new[]{"set_value"}:new string[0],element=element,handle=handle,
      frame=new Frame{x=id.x+x,y=id.y+y,w=w,h=h}};
  }
  static List<Item> Items(Identity id){
    var output=new List<Item>();
    var walk=TreeWalker.ControlViewWalker;
    var queue=new Queue<AutomationElement>();
    var root=AutomationElement.FromHandle(new IntPtr(id.hwnd));
    queue.Enqueue(root);
    int seen=0;
    var time=Stopwatch.StartNew();
    while(queue.Count>0&&seen<400&&output.Count<140&&time.ElapsedMilliseconds<2000){
      var current=queue.Dequeue();
      try{
        for(var child=walk.GetFirstChild(current);child!=null&&seen<400&&output.Count<140&&time.ElapsedMilliseconds<2000;
          child=walk.GetNextSibling(child)){
          seen++;
          try{
            if(child.Current.ProcessId!=id.pid)continue;
            var item=Describe(child,id);
            if(item!=null)output.Add(item);
            if(item==null||!item.is_password)queue.Enqueue(child);
          }catch(ElementNotAvailableException){}
        }
      }catch(ElementNotAvailableException){}
    }
    return output;
  }
  static Item Find(Identity id,string token){
    Check(!String.IsNullOrEmpty(token),"invalid_control");
    // Reduce round-trips to UIA for large trees. Never accept a handle without
    // rechecking its owner and the complete selector, including the UIA runtime ID.
    var parts=token.Split(new[]{'|'},3);
    long raw;
    if(parts.Length==3&&Int64.TryParse(parts[1],out raw)&&raw!=0){
      var handle=new IntPtr(raw);
      CheckTarget(id,handle);
      var direct=Describe(AutomationElement.FromHandle(handle),id);
      if(direct!=null&&direct.element_token==token)return direct;
    }
    var matches=Items(id).FindAll(item=>item.element_token==token);
    Check(matches.Count==1,"invalid_control");
    return matches[0];
  }
  static bool NativeEdit(Item field){
    if(field.handle==IntPtr.Zero)return false;
    var cls=WindowName(field.handle,true);
    return cls=="Edit"||cls.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase);
  }
  static string ReadText(Identity id,Item field){
    Check(!field.is_password&&field.enabled&&!field.is_read_only,"invalid_control");
    if(field.role=="Document"){
      var text=(TextPattern)field.element.GetCurrentPattern(TextPattern.Pattern);
      return text.DocumentRange.GetText(3602);
    }
    Check(field.role=="Edit"&&NativeEdit(field),"invalid_control");
    CheckTarget(id,field.handle);
    var buffer=new StringBuilder(3602);
    IntPtr result;
    Check(SendMessageTimeout(field.handle,13,new IntPtr(buffer.Capacity),buffer,0x22,600,out result)!=IntPtr.Zero,"invalid_control");
    return buffer.ToString();
  }

  static object Execute(Request req){
    var id=OpenTarget(req.identity,req.lease);
    var p=req.options;
    if(req.action=="get_window_state"){
      // Re-resolve and read only the requested field under the same temporary
      // restoration. Normal inspections never read an editor's value.
      List<Item> controls;
      string readback=null;
      if(p.runtimeId!=null){
        Check(!p.include_screenshot,"invalid_parameters");
        var field=Find(id,p.runtimeId);
        controls=new List<Item>{field};
        readback=ReadText(id,field);
      }else controls=Items(id);
      string image=null;
      if(p.include_screenshot){
        Verify(id,true);
        try{image=Maa.Capture(id,req.identity.minimized);}
        catch(InvalidOperationException e){
          if(e.Message!="snapshot_failed"&&e.Message!="background_failed")throw;
        }
      }
      Verify(id,true);
      return new {
        readback=readback,structuredContent=new {window_id=id.hwnd,id.pid,coordinate_frame="window",client_only=true,
          elements=controls,screenshot_composited=false,screenshot_width=id.w,screenshot_height=id.h,
          window_bounds=new {id.x,id.y,width=id.w,height=id.h}},
        content=image==null?new object[0]:new object[]{new {type="image",mimeType="image/png",data=image}}
      };
    }
    Check(p.delivery_mode=="background","background_failed");
    if(req.action=="type_text"||req.action=="set_value"){
      var item=Find(id,p.element_token);
      var text=req.action=="type_text"?p.text:p.value;
      Check(!String.IsNullOrEmpty(text)&&text.Length<=1800&&!text.Contains("\0"),"invalid_write");
      Check(ReadText(id,item)=="","nonempty_document");
      Check(NativeEdit(item),"invalid_control");
      CheckTarget(id,item.handle);
      Maa.Input(id,req.lease,item.handle,"write",new Point(),new Point(),0,
        text.Replace("\r\n","\r").Replace("\n","\r"),item);
    }else{
      int x=p.x,y=p.y;
      if(p.element_token!=null){
        Check(req.action=="click"||req.action=="scroll","invalid_control");
        var field=Find(id,p.element_token);
        x=field.frame.x-id.x+field.frame.w/2;
        y=field.frame.y-id.y+field.frame.h/2;
      }else Check(p.width==id.w&&p.height==id.h,"window_changed");
      var target=At(id,x,y);
      var start=ClientPoint(id,target,x,y);
      var end=start;
      if(req.action=="drag"){
        Check(p.durationMs>=100&&p.durationMs<=1200&&At(id,p.toX,p.toY)==target,"invalid_coordinates");
        end=ClientPoint(id,target,p.toX,p.toY);
      }
      if(req.action=="scroll"){
        Verify(id,true);
        Scroll(id,target,x,y,p.steps);
      }else{
        Check(req.action=="drag"||req.action=="click","invalid_command");
        Maa.Input(id,req.lease,target,req.action,start,end,p.durationMs,null);
      }
    }
    return new {structuredContent=new {delivery=new {mode="background"},effect="sent"}};
  }
}
