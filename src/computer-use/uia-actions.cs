// Client-side UI Automation, with focus changes disabled before resolving the target.
// The managed UIAutomationClient action wrappers enable automatic focus by default.
public static partial class StarportWindows {
  static partial class NativeItems {
    [DllImport("oleacc.dll")]
    static extern int WindowFromAccessibleObject([MarshalAs(UnmanagedType.Interface)]Accessibility.IAccessible item,out IntPtr window);

    // Limit MSAA traversal to the shell of this HWND. Stop at the document.
    // Never ask MSAA for a name, value, selection, default action or focus.
    public static Accessibility.IAccessible AppDocument(Identity id,double[] box){
      var h=new IntPtr(id.hwnd);
      CheckTarget(id,h);
      var guid=typeof(Accessibility.IAccessible).GUID;
      Accessibility.IAccessible root,doc=null;
      Check(AccessibleObjectFromWindow(h,0xfffffffc,ref guid,out root)==0&&root!=null,"minimized_stale");
      var queue=new Queue<Accessibility.IAccessible>();
      queue.Enqueue(root);
      int remaining=48;
      while(queue.Count>0){
        var e=queue.Dequeue();
        var role=e.get_accRole(0);
        if(Object.Equals(role,15)){ // ROLE_SYSTEM_DOCUMENT
          IntPtr owner;
          Check(doc==null&&WindowFromAccessibleObject(e,out owner)==0&&owner==h,"minimized_stale");
          doc=e;
          continue;
        }
        // Custom title bars may publish the window buttons as sibling
        // leaves. Do not visit anything inside them or offer them to agents.
        if(Object.Equals(role,43)&&e.accChildCount==0)continue;
        Check(Object.Equals(role,16)||Object.Equals(role,10),"minimized_stale");
        int n=e.accChildCount;
        Check(n>=0&&n<=remaining,"minimized_stale");
        remaining-=n;
        for(int i=1;i<=n;i++){
          var child=e.get_accChild(i) as Accessibility.IAccessible;
          Check(child!=null,"minimized_stale");
          queue.Enqueue(child);
        }
      }
      Check(doc!=null,"minimized_stale");
      int x,y,w,l;
      doc.accLocation(out x,out y,out w,out l,0);
      Check(x==box[0]&&y==box[1]&&w==box[2]&&l==box[3],"minimized_stale");
      return doc;
    }
  }
  static partial class UiActions {
    // Minimal declarations in Windows SDK UIAutomationClient.h vtable order (after IUnknown).
    // Unused methods occupy one slot each and must never be called.
    [ComImport,Guid("352ffba8-0973-437c-a61f-f64cafd81df9"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICondition {}
    [ComImport,Guid("34723aff-0c9d-49d0-9896-7ab52df8cd8a"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IClient {
      void Skip0();void Skip1();void Skip2();
      IElement ElementFromHandle(IntPtr hwnd);
      void Skip4();void Skip5();void Skip6();void Skip7();void Skip8();void Skip9();
      void Skip10();IWalker ControlViewWalker();void Skip12();void Skip13();void Skip14();
      ICondition ControlViewCondition();void Skip16();ICache CreateCacheRequest();void Skip18();void Skip19();
      ICondition CreatePropertyCondition(int property,[MarshalAs(UnmanagedType.Struct)] object value);
      void Skip21();void Skip22();void Skip23();void Skip24();
      void Skip25();void Skip26();void Skip27();void Skip28();void Skip29();
      void Skip30();void Skip31();void Skip32();void Skip33();void Skip34();
      void Skip35();void Skip36();void Skip37();void Skip38();void Skip39();
      void Skip40();void Skip41();void Skip42();void Skip43();void Skip44();
      void Skip45();void Skip46();void Skip47();void Skip48();void Skip49();
      void Skip50();void Skip51();void Skip52();void Skip53();void Skip54();
      int GetAutoSetFocus();
      void SetAutoSetFocus(int enabled);
      void Skip57();void SetConnectionTimeout(uint ms);
      void Skip59();void SetTransactionTimeout(uint ms);
    }
    [ComImport,Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IElement {
      void Skip0();
      [return:MarshalAs(UnmanagedType.SafeArray,SafeArraySubType=VarEnum.VT_I4)]
      int[] GetRuntimeId();
      void Skip2();
      IElements FindAll(int scope,ICondition condition);
      void Skip4();void Skip5();IElement BuildUpdatedCache(ICache request);
      [return:MarshalAs(UnmanagedType.Struct)]
      object GetCurrentPropertyValue(int property);
      void Skip8();
      [return:MarshalAs(UnmanagedType.Struct)]
      object GetCachedPropertyValue(int property);
      void Skip10();void Skip11();void Skip12();
      [return:MarshalAs(UnmanagedType.IUnknown)]
      object GetCurrentPattern(int pattern);
      void Skip14();void Skip15();IElements GetCachedChildren();
    }
    [ComImport,Guid("14314595-b4bc-4055-95f2-58f2e42c9855"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IElements {int Length();IElement GetElement(int index);}
    [ComImport,Guid("a94cd8b1-0844-4cd6-9d2d-640537ab39e9"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IValue {void SetValue([MarshalAs(UnmanagedType.BStr)]string value);[return:MarshalAs(UnmanagedType.BStr)]string Value();int ReadOnly();}
    [ComImport,Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IInvoke {void Invoke();}
    [ComImport,Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IToggle {void Toggle();int State();}
    [ComImport,Guid("59213f4f-7346-49e5-b120-80555987a148"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IRange {void SetValue(double value);double Value();int ReadOnly();double Maximum();double Minimum();void Skip5();double Small();}
    [ComImport,Guid("a8efa66a-0fda-421a-9194-38021f3578ea"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ISelect {void Select();void Skip1();void Skip2();int Selected();}
    [ComImport,Guid("619be086-1f4e-4ee4-bafa-210128738730"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IExpand {void Expand();void Collapse();int State();}
    [ComImport,Guid("414c3cdc-856b-4f5b-8538-3131c6302550"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IGrid {IElement Item(int row,int column);}
    [ComImport,Guid("88f4d42a-e881-459d-a77c-73bbbb7e02dc"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IScroll {
      void Scroll(int horizontal,int vertical);void Skip1();
      double HorizontalPercent();double VerticalPercent();void Skip4();void Skip5();
      int HorizontallyScrollable();int VerticallyScrollable();
    }

    [ComImport,Guid("4042c624-389c-4afc-a630-9df854a541fc"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IWalker {
      IElement Parent(IElement start);void Skip1();void Skip2();void Skip3();void Skip4();void Skip5();void Skip6();
      IElement First(IElement start,ICache request);void Skip8();
      IElement Next(IElement start,ICache request);
    }
    [ComImport,Guid("b32a92b5-bc25-4078-9c08-d7ee95c48e03"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICache {
      void AddProperty(int number);void Skip1();void Skip2();void Skip3();
      void SetTreeScope(int scope);void Skip5();void SetTreeFilter(ICondition filter);
    }

    static bool Finite(double value){return !Double.IsNaN(value)&&!Double.IsInfinity(value);}
    // Use the provider's declared patterns. Classic HWNDs keep their native
    // path. A Chromium document additionally needs a scoped root (see View).
    static bool PatternProvider(string name){
      return !String.IsNullOrWhiteSpace(name)&&name.Length<=80&&
        name!="Win32"&&name!="WinForm"&&name!="WinForms"&&name!="MSAA"&&name!="Chrome";
    }
    public static bool IsToken(string text){return TableToken(text)||text!=null&&text.StartsWith("u2:",StringComparison.Ordinal);}
    static bool Allowed(Identity id){
      return !Office.Known(id)&&id.name!="notepad"&&id.name!="chrome"&&id.name!="msedge";
    }
    static IClient Client(){
      var client=(IClient)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("e22ad333-b25f-460c-83d0-0581107395c9"),true));
      client.SetAutoSetFocus(0);
      // A busy provider can spend several seconds answering WM_GETOBJECT or
      // finishing its change notification. Allow one bounded call, not a
      // second delivery. The supervisor still bounds the whole request.
      client.SetConnectionTimeout(3200);client.SetTransactionTimeout(3200);
      Check(client.GetAutoSetFocus()==0,"background_failed");
      return client;
    }
    static T Mta<T>(Func<T> run){
      T result=default(T);
      Exception failure=null;
      var worker=new Thread(delegate(){
        try{result=run();}
        catch(InvalidOperationException ex){failure=ex;}
        catch{failure=new InvalidOperationException("uia_unavailable");}
      });
      worker.IsBackground=true;worker.SetApartmentState(ApartmentState.MTA);worker.Start();worker.Join();
      if(failure!=null)throw failure;
      return result;
    }
    [ComImport,Guid("32eba289-3583-42c9-9c59-3b6d9a1e9b6a"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IText {
      void Skip0();void Skip1();ITextRanges Selection();void Skip3();
      ITextSpan Document();int SupportedSelection();
    }
    [ComImport,Guid("ce4ae76a-e717-4c98-81ea-47371d028eb6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ITextRanges {int Length();ITextSpan Item(int index);}
    [ComImport,Guid("a543cc6a-f4ae-494b-8239-c814481187a8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ITextSpan {
      ITextSpan Clone();void Skip1();void Skip2();void Skip3();void Skip4();
      ITextSpan Find([MarshalAs(UnmanagedType.BStr)]string text,int backward,int ignoreCase);
      void Skip6();void Skip7();IElement EnclosingElement();
      [return:MarshalAs(UnmanagedType.BStr)]string Text(int max);
      void Skip10();int MoveEnd(int endpoint,int unit,int count);
      void SetEnd(int endpoint,ITextSpan target,int targetEndpoint);
      void Select();
    }
    // UIA property IDs. Cache only metadata. In particular never request the Value
    // or Name of every descendant as a side effect of traversing the tree.
    const int Runtime=30000,Bounds=30001,Pid=30002,TypeId=30003,Name=30005,Enabled=30010,AutomationId=30011,
      Class=30012,HelpText=30013,Password=30019,Offscreen=30022,Source=30024,Expandable=30028,Expansion=30070,Invokable=30031,HasRange=30033,HasScroll=30034,
      Selectable=30036,Toggleable=30041,HasValue=30043,ValueLocked=30046,Number=30047,RangeLocked=30048,
      Minimum=30049,Maximum=30050,VerticalPosition=30055,VerticalSize=30056,CanScrollX=30057,CanScrollY=30058,Selected=30079,CheckState=30086,AriaRole=30101,AriaProperties=30102;
    static readonly int[] Metadata={Runtime,Bounds,Pid,TypeId,Enabled,AutomationId,Class,Password,Offscreen,Source,
      Expandable,Expansion,Invokable,HasRange,HasScroll,Selectable,Toggleable,HasValue,ValueLocked,Number,RangeLocked,Minimum,
      Maximum,VerticalPosition,VerticalSize,CanScrollX,CanScrollY,Selected,CheckState,AriaRole,AriaProperties};
    // Control type IDs start at 50000. Avoid loading the other client to populate
    // its lazy ControlType registry.
    static readonly string[] Roles=("Button Calendar CheckBox ComboBox Edit Hyperlink Image ListItem List Menu "+
      "MenuBar MenuItem ProgressBar RadioButton ScrollBar Slider Spinner StatusBar Tab TabItem "+
      "Text ToolBar ToolTip Tree TreeItem Custom Group Thumb DataGrid DataItem "+
      "Document SplitButton Window Pane Header HeaderItem Table TitleBar Separator SemanticZoom AppBar").Split(' ');
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int size;public Rect monitor,work;public uint flags; }
    [DllImport("user32")] static extern IntPtr MonitorFromWindow(IntPtr hwnd,uint flags);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
    // Qt's provider continues to use the normal client origin while iconic.
    // Map those rectangles to our virtual client space, never to screen input.
    static Point QtOrigin(Identity id){
      IntPtr hwnd=new IntPtr(id.hwnd);
      var placement=new Placement{size=Marshal.SizeOf(typeof(Placement))};
      var monitor=new MonitorInfo{size=Marshal.SizeOf(typeof(MonitorInfo))};
      var border=new Rect();
      uint style=unchecked((uint)GetWindowLongPtr(hwnd,-16).ToInt64())&~0x21000000u;
      uint ex=unchecked((uint)Style(hwnd));
      Check(GetWindowPlacement(hwnd,ref placement)&&GetMonitorInfo(MonitorFromWindow(hwnd,2),ref monitor)&&
        AdjustWindowRectExForDpi(ref border,style,GetMenu(hwnd)!=IntPtr.Zero,ex,GetDpiForWindow(hwnd)),"window_changed");
      int dx=(ex&0x80)!=0?0:monitor.work.left-monitor.monitor.left;
      int dy=(ex&0x80)!=0?0:monitor.work.top-monitor.monitor.top;
      return new Point{x=placement.normal.left+dx-border.left,y=placement.normal.top+dy-border.top};
    }
    sealed class Scope {
      public IElement root;
      public bool partial,live;
      public Action refresh;
      public string document;
      public int height;
      public Point origin;
    }
    // Some multiline controls expose no ScrollPattern but do publish a
    // child scrollbar with RangeValuePattern. Follow the UIA hierarchy, not
    // the system pointer. Never operate an adjacent or ambiguous scrollbar.
    static VerticalView ChildScroll(Identity id,IClient client,IElement edit,double[] frame,out IRange range){
      range=null;
      var controls=edit.FindAll(4,client.CreatePropertyCondition(TypeId,50014));
      if(controls==null||controls.Length()!=1)return null;
      var bar=controls.GetElement(0);
      if(!Object.Equals(bar.GetCurrentPropertyValue(Pid),(int)id.pid)||
        !Object.Equals(bar.GetCurrentPropertyValue(Enabled),true)||
        !Object.Equals(bar.GetCurrentPropertyValue(Password),false)||
        !Object.Equals(bar.GetCurrentPropertyValue(Offscreen),false)||
        !Object.Equals(bar.GetCurrentPropertyValue(HasRange),true))return null;
      var orientation=bar.GetCurrentPropertyValue(30023);
      var a=bar.GetCurrentPropertyValue(Bounds) as double[];
      if(frame==null||frame.Length!=4||!Array.TrueForAll(frame,Finite)||a==null||a.Length!=4||!Array.TrueForAll(a,Finite)||
          a[2]<1||a[3]<a[2]*2||a[0]<frame[0]||a[1]<frame[1]||
          a[0]+a[2]>frame[0]+frame[2]||a[1]+a[3]>frame[1]+frame[3]||
          a[3]<frame[3]*0.6||Math.Min(a[0]-frame[0],frame[0]+frame[2]-a[0]-a[2])>a[2]||
          !(Object.Equals(orientation,0)||Object.Equals(orientation,2)))return null;
      var rid=bar.GetRuntimeId();
      if(rid==null||rid.Length<2||rid.Length>64)return null;
      var handle=Pattern<IRange>(bar,10003);
      if(handle.ReadOnly()!=0)return null;
      double lo=handle.Minimum(),hi=handle.Maximum(),now=handle.Value(),step=handle.Small();
      if(!Finite(lo)||!Finite(hi)||!Finite(now)||!Finite(step)||lo<0||hi>Int32.MaxValue||
        lo>=hi||now<lo||now>hi||step<=0||step>hi-lo)return null;
      range=handle;
      return new VerticalView("bar/"+String.Join(".",rid)+"/"+VerticalView.Bits(step),now,lo,hi);
    }
    static VerticalView ScrollMark(double position,double extent){
      if(!Finite(position)||!Finite(extent)||position<0||position>100||extent<=0||extent>=100)return null;
      return new VerticalView("pattern/"+VerticalView.Bits(extent),position,0,100);
    }
    static string BindingHash(string text){
      using(var hash=System.Security.Cryptography.SHA256.Create())
        return Convert.ToBase64String(hash.ComputeHash(Encoding.Unicode.GetBytes(text)));
    }
    // Code editors can present just a sliding screen-reader or IME
    // buffer through ValuePattern. Even a short, empty buffer gives no
    // evidence that overwriting the document would be safe.
    static bool TextBuffer(string cls){
      foreach(string part in cls.Split((char[])null,StringSplitOptions.RemoveEmptyEntries)){
        switch(part){
          case "native-edit-context":case "inputarea":case "ace_text-input":
          case "cm-content":case "CodeMirror-code":case "xterm-helper-textarea":return true;
        }
      }
      return false;
    }
    // A small fixed vocabulary only. Do not surface arbitrary names,
    // placeholders, help text or IDs. A separate read grant is required.
    static string Purpose(string name,string help){
      if(String.IsNullOrEmpty(help)||help.Length>12)return null;
      if(!(name.StartsWith(help+":",StringComparison.Ordinal)||
           name.StartsWith(help+"：",StringComparison.Ordinal)))return null;
      switch(help){
        case "Search":case "Find":case "Replace":case "Filter":
        case "搜索":case "查找":case "替换":case "筛选":case "过滤":return help;
        default:return null;
      }
    }
    static Item DescribeItem(Identity id,IClient client,Scope scope,IElement e,IWalker walk,bool cached,out bool descend){
      descend=false;
      Func<int,object> get=(key)=>cached?e.GetCachedPropertyValue(key):e.GetCurrentPropertyValue(key);
      if(!Object.Equals(get(Pid),(int)id.pid)||!Object.Equals(get(Password),false))return null;
      int type=(int)get(TypeId);
      string role=type>=50000&&type<50000+Roles.Length?Roles[type-50000]:"Custom";
      if(role=="TitleBar"||role=="MenuBar"||role=="Window"||role=="Menu")return null;
      string cls=get(Class) as string??"";
      if(cls=="PasswordBox"||!Object.Equals(get(Enabled),true))return null;
      descend=true;
      var framework=get(Source) as string;
      bool hosted=scope.document!=null;
      if(!hosted&&TableType(framework,role,cls))descend=false;
      if(scope.live&&Object.Equals(get(AutomationId),MarkerId)){descend=false;return null;}
      if(hosted&&role=="Document"){descend=false;return null;}
      if(!(hosted?framework=="Chrome":PatternProvider(framework))||!Object.Equals(get(Offscreen),false))return null;
      if(role=="Pane"&&cls=="ScrollViewer")role="ScrollViewer";
      if(role=="Pane"||role=="Thumb")return null;
      var rect=get(Bounds) as double[];
      if(rect==null||rect.Length!=4||!Array.TrueForAll(rect,Finite)||rect[2]<1||rect[3]<1)return null;
      // A provider may keep the selected row off the top of the viewport with
      // IsOffscreen=false. Filter it before reading its name or issuing a token.
      if(framework=="Qt"&&role=="ListItem"){
        var parent=walk.Parent(e);
        if(parent==null||!Object.Equals(parent.GetCurrentPropertyValue(Pid),(int)id.pid))return null;
        var area=parent.GetCurrentPropertyValue(Bounds) as double[];
        double cx=rect[0]+rect[2]/2,cy=rect[1]+rect[3]/2;
        if(area==null||area.Length!=4||!Array.TrueForAll(area,Finite)||
           cx<area[0]||cy<area[1]||cx>=area[0]+area[2]||cy>=area[1]+area[3])return null;
      }
      if(framework=="Qt"&&role=="TreeItem"){
        double[] current;
        try{QtTreeParent(id,e,walk,out current);}catch{descend=false;return null;}
        for(int k=0;k<4;k++)if(rect[k]!=current[k])return null;
      }
      var origin=hosted?scope.origin:framework=="Qt"&&id.minimized?QtOrigin(id):new Point{x=id.x,y=id.y};
      int x=(int)Math.Round(rect[0])-origin.x,y=(int)Math.Round(rect[1])-origin.y;
      int w=(int)Math.Round(rect[2]),h=(int)Math.Round(rect[3]);
      if(x+w/2<0||y+h/2<0||x+w/2>=id.w||y+h/2>=(hosted?scope.height:id.h))return null;
      var methods=new List<string>();
      var item=new Item{role=role,enabled=true,is_read_only=true,provider=framework,automation_id=get(AutomationId) as string??"",
        frame=new Frame{x=id.x+x,y=id.y+y,w=w,h=h}};
      switch(role){
        case "Edit":
          bool plain=framework=="Qt"?(cls=="QLineEdit"||cls=="QPlainTextEdit"):cls=="TextBox";
          if(hosted||!plain){
            string aria=get(AriaRole) as string,props=get(AriaProperties) as string??"";
            plain=(aria=="textbox"||aria=="searchbox")&&props.IndexOf("readonly=true",StringComparison.OrdinalIgnoreCase)<0;
            if(plain){
              string name=e.GetCurrentPropertyValue(Name) as string??"";
              string hints=item.automation_id+" "+name;
              if(Fields.Sensitive(hints))return null;
              if(hosted){
                // Bind the accessible name and role without publishing the name
                // (a provider may put the value in it). Keep the CSS class as
                // a separate precondition for every action, including writes.
                string help=e.GetCurrentPropertyValue(HelpText) as string??"";
                if(Fields.Sensitive(help))return null;
                if(TextBuffer(cls)){
                  // A terminal input helper can contain command text.
                  if(cls.Contains("xterm-helper-textarea"))return null;
                  item.context_only=true;
                }else item.purpose=Purpose(name,help);
                item.styleStamp=BindingHash(cls);
                cls=aria+"/"+BindingHash(name)+"/"+BindingHash(help);
              }
              item.multiline=Array.IndexOf(props.Split(';'),"multiline=true")>=0;
            }
          }
          if(item.context_only){
            if(!Object.Equals(get(HasValue),true))return null;
            item.multiline=true;
          }else if(plain&&Object.Equals(get(HasValue),true)&&Object.Equals(get(ValueLocked),false)){
            item.multiline=item.multiline||framework=="WPF"||cls=="QPlainTextEdit";
            methods.Add("set_value");item.is_read_only=false;
            item.text_range=Object.Equals(e.GetCurrentPropertyValue(30040),true);
          }else if(!hosted&&plain&&(framework=="WPF"&&cls=="TextBox"||framework=="Qt"&&cls=="QPlainTextEdit")&&
            Object.Equals(get(HasValue),true)&&Object.Equals(get(ValueLocked),true)){
            // Restrict read-only logs to recognized plain editors. A
            // scrollable viewport is required before offering a reader.
            item.readOnlyLog=item.multiline=true;
          }
          break;
        case "Button":case "Hyperlink":
          if(Object.Equals(get(Invokable),true))methods.Add("invoke");
          break;
        case "CheckBox":
          if(Object.Equals(get(Toggleable),true)){
            methods.Add("toggle");item.state=((ToggleState)(int)get(CheckState)).ToString();
          }
          break;
        case "TreeItem":case "DataItem":case "ListItem":case "RadioButton":case "TabItem":
          if((role=="TreeItem"||role=="DataItem")&&Object.Equals(get(Expandable),true)){
            object state=get(Expansion);
            if(Object.Equals(state,0))methods.Add("expand");
            if(Object.Equals(state,1))methods.Add("collapse");
          }
          if(Object.Equals(get(Selectable),true)&&!(framework=="Qt"&&role=="TreeItem"&&Object.Equals(get(Toggleable),true))){
            methods.Add("select");item.state=(bool)get(Selected)?"selected":"unselected";
          }
          break;
        case "Slider":case "ScrollBar":case "Spinner":
          if(Object.Equals(get(HasRange),true)&&Object.Equals(get(RangeLocked),false)){
            var range=new[]{(double)get(Minimum),(double)get(Number),(double)get(Maximum)};
            if(Array.TrueForAll(range,Finite)&&range[0]<range[2]){
              item.range=range;methods.Add("range");
            }
          }
          break;
      }
      if(!item.context_only&&Object.Equals(get(HasScroll),true)){
        if(Object.Equals(get(CanScrollY),true)){
          methods.Add("scroll");
          object pos=get(VerticalPosition),extent=get(VerticalSize);
          if(pos is double&&extent is double)item.vertical=ScrollMark((double)pos,(double)extent);
        }
        if(Object.Equals(get(CanScrollX),true))methods.Add("scroll_x");
      }
      if(!hosted&&item.role=="Edit"&&h>=32&&!Object.Equals(get(HasScroll),true)&&
         (item.multiline||framework!="Qt"&&cls!="TextBox")){
        IRange bar;
        try{item.vertical=ChildScroll(id,client,e,rect,out bar);}
        catch(COMException){}
        catch(InvalidOperationException){}
        if(item.vertical!=null)methods.Add("scroll");
      }
      // Qt's native item views can omit ScrollPattern. Ask their own HWND to
      // deliver a wheel to the center of this list, never to the cursor.
      if(framework=="Qt"&&role=="List"&&(cls=="QListView"||cls=="QListWidget")&&!methods.Contains("scroll"))
        methods.Add("scroll");
      if(role=="Edit"||role=="Document"||role=="ComboBox"||role=="Slider"||role=="ScrollBar"||methods.Contains("invoke")||
        methods.Contains("toggle")||methods.Contains("select"))descend=false;
      // The provider owns the tree. Do not advertise descendants hidden
      // behind collapsed nodes or return stale virtualized rows.
      if(role=="TreeItem")descend=methods.Contains("collapse");
      if(role=="TabItem")descend=item.state=="selected";
      item.actions=methods.ToArray();
      string label=role=="Edit"||role=="Document"?"":e.GetCurrentPropertyValue(Name) as string??"";
      if(label.Length>160)label=label.Substring(0,160);
      item.label=label;
      var rid=(cached?get(Runtime) as int[]:null)??e.GetRuntimeId();
      Check(rid!=null&&rid.Length>1&&rid.Length<=64,"invalid_control");
      // A successful multi-line edit may create or remove a scrollbar. This
      // changes ScrollPattern availability, not the identity of the editor.
      // Scroll still requires a fresh, currently supported pattern in Run.
      var signature=role=="Edit"?methods.FindAll(a=>a!="scroll"&&a!="scroll_x").ToArray():item.actions;
      item.element_token="u2:"+String.Join(".",rid)+"|"+type+"|"+x+","+y+","+w+","+h+"|"+framework+"|"+cls.Length+":"+cls+"|"+
        item.automation_id.Length+":"+item.automation_id+"|"+label.Length+":"+label+"|"+item.state+"|"+
        String.Join(",",signature)+"|"+(item.range!=null?String.Join(",",item.range):"")+"|"+scope.document+"|"+item.multiline;
      return item;
    }
    // A participating app announces itself in its native title and through
    // its single document. This is a freshness check, never an authorization.
    const string MarkerId="wba-live-v1";
    static string LiveDocument(Identity id,IClient client,IElement doc){
      string session=null;
      long first=0;
      var watch=System.Diagnostics.Stopwatch.StartNew();
      long start=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
      var byId=client.CreatePropertyCondition(AutomationId,MarkerId);
      while(watch.ElapsedMilliseconds<950){
        var nodes=doc.FindAll(4,byId);
        Check(nodes!=null&&nodes.Length()==1,"minimized_stale");
        var e=nodes.GetElement(0);
        Check(Object.Equals(e.GetCurrentPropertyValue(Pid),(int)id.pid)&&
          Object.Equals(e.GetCurrentPropertyValue(TypeId),50026)&&
          Object.Equals(e.GetCurrentPropertyValue(Source),"Chrome")&&
          Object.Equals(e.GetCurrentPropertyValue(Password),false)&&
          Object.Equals(e.GetCurrentPropertyValue(Enabled),true)&&
          Object.Equals(e.GetCurrentPropertyValue(Offscreen),false),"minimized_stale");
        string label=e.GetCurrentPropertyValue(Name) as string;
        Check(label!=null&&label.Length==42&&System.Text.RegularExpressions.Regex.IsMatch(label,@"\AWB1-[a-f0-9]{24}-[0-9]{13}\z"),"minimized_stale");
        // Compare the eight visible session digits in [WBA Live ........].
        Check(String.CompareOrdinal(label,4,id.title,10,8)==0,"minimized_stale");
        long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        long stamp=Int64.Parse(label.Substring(29),System.Globalization.CultureInfo.InvariantCulture);
        var rid=e.GetRuntimeId();
        Check(rid!=null&&rid.Length>1&&rid.Length<=64&&now>=start&&stamp<=now&&stamp>=now-1250,"minimized_stale");
        string current=label.Substring(4,24)+"."+String.Join(".",rid);
        if(session==null){session=current;first=stamp;}
        else{
          Check(session==current&&stamp>=first,"minimized_stale");
          if(stamp>first&&stamp>start&&now-stamp<=350&&watch.ElapsedMilliseconds<950){
            Verify(id,true);
            return session;
          }
        }
        Thread.Sleep(36);
      }
      throw new InvalidOperationException("minimized_stale");
    }
    // Minimized Chromium may indefinitely expose the last AX tree. Never
    // authorize an edit on a cached empty string. A document-scoped MSAA
    // hit test queues a renderer round trip without moving the pointer.
    // For a corner followed by repeated tests at one control the middle
    // reply can be the document, a containing group or the glyph inside
    // the button. Require this observable round trip twice. A fixed
    // result, missing document or different behavior is not evidence of life.
    // This is a compatibility probe, not a documented Chromium guarantee.
    static int Hit(Accessibility.IAccessible doc,Point p,double[] box){
      var value=doc.accHitTest(p.x,p.y);
      if(Object.Equals(value,0))return 0;
      var item=value as Accessibility.IAccessible;
      if(item==null)return -1;
      object role=item.get_accRole(0);
      if(!(role is int)||(int)role<=0)return -1;
      int x,y,w,h;
      item.accLocation(out x,out y,out w,out h,0);
      if(p.x<x||p.y<y||p.x-x>=w||p.y-y>=h)return -1;
      if((int)role==43&&(x!=box[0]||y!=box[1]||w!=box[2]||h!=box[3]))return -1;
      return (int)role;
    }
    static Action ProbeDocument(Identity id,IClient client,IElement doc,double[] box){
      var elapsed=Stopwatch.StartNew();
      try{
        var markers=doc.FindAll(4,client.CreatePropertyCondition(AutomationId,MarkerId));
        Check(markers!=null&&markers.Length()==0,"minimized_stale");
        var app=NativeItems.AppDocument(id,box);
        foreach(var type in new[]{50000,50004,50020,50002,50008,50015}){
          var rows=doc.FindAll(4,client.CreatePropertyCondition(TypeId,type));
          if(rows==null)continue;
          for(int i=0;i<Math.Min(12,rows.Length());i++){
            Check(elapsed.ElapsedMilliseconds<1750,"minimized_stale");
            var e=rows.GetElement(i);
            if(!Object.Equals(e.GetCurrentPropertyValue(Pid),(int)id.pid)||
               !Object.Equals(e.GetCurrentPropertyValue(Password),false)||
               !Object.Equals(e.GetCurrentPropertyValue(Source),"Chrome")||
               !Object.Equals(e.GetCurrentPropertyValue(Offscreen),false))continue;
            var b=e.GetCurrentPropertyValue(Bounds) as double[];
            if(b==null||b.Length!=4||!Array.TrueForAll(b,Finite)||b[2]<4||b[3]<4)continue;
            var target=new Point{x=(int)(b[0]+b[2]/2),y=(int)(b[1]+b[3]/2)};
            if(target.x<box[0]+6||target.x>=box[0]+box[2]-6||
               target.y<box[1]+6||target.y>=box[1]+box[3]-6)continue;
            int previous=-1;
            for(int n=0;n<4;n++){
              CheckTarget(id,new IntPtr(id.hwnd));
              Check(elapsed.ElapsedMilliseconds<1750,"minimized_stale");
              int right=(int)box[0]+(int)box[2]-3;
              var origin=new Point{x=target.x<(int)box[0]+box[2]/2?right:(int)box[0]+3,y=(int)box[1]+2+n};
              app.accHitTest(origin.x,origin.y);Thread.Sleep(95);
              int a=Hit(app,target,b);Thread.Sleep(100);
              int mid=Hit(app,target,b);Thread.Sleep(100);
              int end=Hit(app,target,b);
              if((a>0&&mid==0&&end>0)||
                 (type==50000&&a==43&&(mid==20||mid==41)&&end==43)){
                if(previous==mid){
                  Verify(id,true);
                  Check(elapsed.ElapsedMilliseconds<1900,"minimized_stale");
                  // Subsequent poll requests after a write must also flush
                  // AX updates. Only readbacks are polled, never the action.
                  return delegate(){Connected();app.accHitTest(target.x,target.y);};
                }
                previous=mid;
              }else{
                previous=-1;
                if(n>0)break;
              }
            }
          }
        }
      }catch(COMException){}
      throw new InvalidOperationException("minimized_stale");
    }
    // A custom title bar is part of the client. AdjustWindowRectExForDpi
    // subtracts a system caption even though the app renders it. Require
    // exact independent agreement with the side and bottom resize borders.
    static bool CaptionInClient(Identity id,double[] b){
      if(!id.minimized||!id.klass.StartsWith("Chrome_WidgetWin_",StringComparison.Ordinal)||
         b[0]!=0||b[1]!=0||b[2]!=id.w||b[3]<=id.h)return false;
      var h=new IntPtr(id.hwnd);
      var p=new Placement{size=Marshal.SizeOf(typeof(Placement))};
      if(!GetWindowPlacement(h,ref p))return false;
      int dx=p.normal.right-p.normal.left-id.w;
      return dx>0&&dx<=128&&dx%2==0&&b[3]==p.normal.bottom-p.normal.top-dx/2;
    }
    // A single document filling the window can supply its own client origin
    // while minimized. Never traverse a browser's tab bar, multiple documents,
    // or another process. A replaced root invalidates all previous controls.
    static Scope View(Identity id,IClient client,IElement root,bool probe){
      Check(root!=null&&Object.Equals(root.GetCurrentPropertyValue(Pid),(int)id.pid),"window_changed");
      string source=root.GetCurrentPropertyValue(Source) as string;
      if(id.klass.StartsWith("Chrome_WidgetWin_",StringComparison.Ordinal)||source=="Chrome"){
        // The renderer can accept a write while returning its PREVIOUS value
        // through UIA indefinitely when iconic. A stale empty value cannot
        // authorize an overwrite. Opt-in transparent restore happens upstream.
        bool live=id.title!=null&&System.Text.RegularExpressions.Regex.IsMatch(id.title,@"\A\[WBA Live [0-9a-f]{8}\] ");
        bool checkFrame=id.minimized&&!live;
        var condition=client.CreatePropertyCondition(TypeId,50030);
        var docs=root.FindAll(4,condition);
        for(int i=0;probe&&i<6&&docs!=null&&docs.Length()==0;i++){
          Thread.Sleep(100);
          Verify(id,true);
          docs=root.FindAll(4,condition);
        }
        string unavailable=id.minimized?"minimized_stale":"uia_unavailable";
        Check(docs!=null&&docs.Length()==1,unavailable);
        var doc=docs.GetElement(0);
        var b=doc.GetCurrentPropertyValue(Bounds) as double[];
        Check(Object.Equals(doc.GetCurrentPropertyValue(Pid),(int)id.pid)&&
          Object.Equals(doc.GetCurrentPropertyValue(Source),"Chrome")&&
          Object.Equals(doc.GetCurrentPropertyValue(Enabled),true)&&
          Object.Equals(doc.GetCurrentPropertyValue(Offscreen),false)&&
          b!=null&&b.Length==4&&Array.TrueForAll(b,Finite)&&
          (Math.Abs(b[2]-id.w)<=3&&Math.Abs(b[3]-id.h)<=3||CaptionInClient(id,b))&&
          (Math.Abs(b[0]-id.x)<=3&&Math.Abs(b[1]-id.y)<=3||id.minimized&&b[0]==0&&b[1]==0),unavailable);
        int[] rid=doc.GetRuntimeId();
        Check(rid!=null&&rid.Length>1&&rid.Length<=64,"uia_unavailable");
        string session=live?"/"+LiveDocument(id,client,doc):"";
        Action refresh=checkFrame?ProbeDocument(id,client,doc,b):null;
        if(live||checkFrame){
          var current=root.FindAll(4,condition);
          Check(current!=null&&current.Length()==1&&String.Join(".",current.GetElement(0).GetRuntimeId())==String.Join(".",rid),"minimized_stale");
          if(checkFrame){
            var latest=current.GetElement(0);
            var area=latest.GetCurrentPropertyValue(Bounds) as double[];
            Check(area!=null&&area.Length==4&&Object.Equals(latest.GetCurrentPropertyValue(Pid),(int)id.pid)&&
              Object.Equals(latest.GetCurrentPropertyValue(Source),"Chrome")&&
              Object.Equals(latest.GetCurrentPropertyValue(Enabled),true)&&
              Object.Equals(latest.GetCurrentPropertyValue(Offscreen),false),"minimized_stale");
            for(int j=0;j<4;j++)Check(area[j]==b[j],"minimized_stale");
            doc=latest;
          }
        }
        return new Scope{root=doc,live=live,refresh=refresh,height=id.minimized?(int)Math.Round(b[3]):id.h,document=String.Join(".",rid)+session,origin=new Point{x=(int)Math.Round(b[0]),y=(int)Math.Round(b[1])}};
      }
      if(PatternProvider(source)||id.klass.StartsWith("HwndWrapper[",StringComparison.Ordinal)||id.klass=="WinUIDesktopWin32WindowClass")
        return new Scope{root=root};
      return null;
    }
    // Use this client from the first contact with a WPF provider. Mixing it
    // with managed pattern wrappers in the same process can re-enable focus.
    public static List<Item> Inspect(Identity id,Fields fields,out string document,bool scanMore,out bool limited,out int layoutHeight){
      int height=id.h;
      document=null;limited=false;layoutHeight=height;
      if(!Allowed(id))return null;
      string context=null;
      bool partial=false;
      var result=Mta<List<Item>>(delegate(){
        var client=Client();
        var root=client.ElementFromHandle(new IntPtr(id.hwnd));
        var scope=View(id,client,root,true);
        if(scope==null)return null;
        context=scope.document;
        if(context!=null)height=scope.height;
        var view=InspectView(id,client,scope,fields,scanMore?320:140);
        partial=scope.partial;
        return view;
      });
      document=context;limited=partial;layoutHeight=height;
      return result;
    }
    static IEnumerable<IElement> Children(IElement parent,IWalker walk,ICache cache,ICache siblings){
      if(siblings!=null){
        // One level of control-view metadata per trip. Names and values
        // still require the usual per-element eligibility checks.
        var family=parent.BuildUpdatedCache(siblings).GetCachedChildren();
        int count=family!=null?family.Length():0;
        for(int i=0;i<count;i++)yield return family.GetElement(i);
      }else{
        for(var e=walk.First(parent,cache);e!=null;e=walk.Next(e,cache))yield return e;
      }
    }
    static List<Item> InspectView(Identity id,IClient client,Scope scope,Fields fields,int maxItems){
      var nodes=new Queue<IElement>();
      var output=new List<Item>();
      var cache=client.CreateCacheRequest();
      foreach(int key in Metadata)cache.AddProperty(key);
      var walk=client.ControlViewWalker();
      ICache siblings=null;
      if(maxItems>140){
        siblings=client.CreateCacheRequest();
        siblings.SetTreeScope(3); // Element | Children
        siblings.SetTreeFilter(client.ControlViewCondition());
        foreach(int key in Metadata)siblings.AddProperty(key);
      }
      nodes.Enqueue(scope.root);
      int visited=0,group=0;
      var editors=new Dictionary<Item,IElement>();
      var timer=Stopwatch.StartNew();
      while(nodes.Count!=0&&visited<400&&output.Count<maxItems&&timer.ElapsedMilliseconds<2300){
        var parent=nodes.Dequeue();group++;
        foreach(var e in Children(parent,walk,cache,siblings)){
          if(visited>=400||output.Count>=maxItems||timer.ElapsedMilliseconds>=2300){scope.partial=true;break;}
          visited++;
          bool descend;
          var item=DescribeItem(id,client,scope,e,walk,true,out descend);
          if(item!=null){
            item.group=group;
            if(scope.document==null&&TableType(item.provider,item.role,e.GetCachedPropertyValue(Class) as string)){
              // Never return cell names through generic label enumeration.
              if(fields!=null&&fields.TableRead)try{
                var grid=ReadTable(id,client,e,item,timer);
                if(output.Count+grid.rows.Count+1>maxItems){scope.partial=true;continue;}
                output.Add(grid.table);
                foreach(var row in grid.rows){row.item.group=group;output.Add(row.item);}
                continue;
              }catch(InvalidOperationException){scope.partial=true;}
               catch(COMException){scope.partial=true;}
              // With no grant or an unverifiable grid expose the container alone.
              item.actions=new string[0];item.vertical=null;item.report=null;
            }
            if(item.role=="Text")item.captionId=item.element_token.Split('|')[0].Substring(3);
            if(item.role=="Edit"){
              try{
                var caption=e.GetCurrentPropertyValue(30018) as IElement; // UIA_LabeledByPropertyId
                if(caption!=null)item.labelId=String.Join(".",caption.GetRuntimeId());
              }catch(COMException){scope.partial=true;continue;}
              editors[item]=e;
            }
            output.Add(item);
          }
          if(descend)nodes.Enqueue(e);
        }
      }
      if(nodes.Count!=0)scope.partial=true;
      Fields.Link(output,scope.document==null&&!scope.partial);
      // Append this after any LabeledBy binding. The independent reread
      // must still compare the exact label and label source.
      foreach(var field in editors.Keys)if(field.styleStamp!=null)field.element_token+="|css:"+field.styleStamp;
      if(fields!=null){
        foreach(var field in editors.Keys){
          if(!field.is_password&&field.purpose!=null&&String.IsNullOrEmpty(field.label)&&field.labelId==null){
            field.label=field.purpose;field.labelSource="purpose";
          }
        }
        fields.Plan(output);
        foreach(var pair in editors){
          Func<string> read=()=>{
            Check(Object.Equals(pair.Value.GetCurrentPropertyValue(Password),false),"invalid_control");
            var value=Pattern<IValue>(pair.Value,10002);
            if(pair.Key.readOnlyLog){
              Check(value.ReadOnly()!=0&&Object.Equals(pair.Value.GetCurrentPropertyValue(ValueLocked),true)&&
                Object.Equals(pair.Value.GetCurrentPropertyValue(AutomationId),pair.Key.automation_id)&&
                Object.Equals(pair.Value.GetCurrentPropertyValue(Source),pair.Key.provider),"invalid_control");
              var log=value.Value();
              Check(log!=null&&(log.IndexOf('\n')>=0||log.IndexOf('\r')>=0),"invalid_control");
              return log;
            }
            return value.Value();
          };
          fields.Add(pair.Key,read);
          if(pair.Key.multiline&&(pair.Key.context_only||!pair.Key.is_read_only||pair.Key.readOnlyLog&&pair.Key.vertical!=null))
            fields.Reader(pair.Key,read);
        }
      }
      return output;
    }
    // A Chromium input may stop being styled as empty after a successful
    // edit. For the independent readback ONLY, validate all but the final
    // fixed-size class digest. Never reuse this match to perform an action.
    static bool SameEdit(Item current,string token,bool confirmField){
      if(current.element_token==token)return true;
      if(!confirmField||current.role!="Edit"||current.provider!="Chrome"||current.styleStamp==null)return false;
      string next=current.element_token;
      int end=next.Length-current.styleStamp.Length;
      return next.Length==token.Length&&next.EndsWith("|css:"+current.styleStamp,StringComparison.Ordinal)&&
        String.CompareOrdinal(next,0,token,0,end)==0;
    }
    static IElement Resolve(Identity id,string token,out Item item,out Action refresh,bool confirmField=false){
      Check(Allowed(id)&&IsToken(token),"invalid_control");
      var rid=Array.ConvertAll(token.Split('|')[0].Substring(3).Split('.'),Int32.Parse);
      Check(rid.Length>1&&rid.Length<=64,"invalid_control");
      var client=Client();
      var root=client.ElementFromHandle(new IntPtr(id.hwnd));
      var scope=View(id,client,root,false);
      Check(scope!=null,"invalid_control");
      refresh=scope.refresh;
      var matches=scope.root.FindAll(4,client.CreatePropertyCondition(Runtime,rid));
      Check(matches!=null&&matches.Length()==1,"invalid_control");
      var e=matches.GetElement(0);
      bool descend;
      item=DescribeItem(id,client,scope,e,client.ControlViewWalker(),false,out descend);
      if(item!=null&&item.role=="Edit"){
        var linked=InspectView(id,client,scope,null,320).FindAll(x=>x.role=="Edit"&&!x.is_password&&SameEdit(x,token,confirmField));
        Check(linked.Count==1,"control_changed");
        item=linked[0];
      }
      Check(item!=null&&SameEdit(item,token,confirmField)&&client.GetAutoSetFocus()==0,"control_changed");
      Verify(id,true);
      return e;
    }
    public static KeyValuePair<Item,string> Read(Identity id,string token,bool confirmField){
      return Mta<KeyValuePair<Item,string>>(delegate(){
        Item item;
        Action ignored;
        var e=Resolve(id,token,out item,out ignored,confirmField);
        Check(Contains(item,"set_value"),"invalid_control");
        var value=Pattern<IValue>(e,10002);
        Check(value.ReadOnly()==0,"invalid_control");
        string text=value.Value();
        // Echo only the caller's binding in this one-time check. Issuing a
        // new actionable token always requires a new inspection.
        if(confirmField)item.element_token=token;
        return new KeyValuePair<Item,string>(item,text.Length<=3602?text:text.Substring(0,3602));
      });
    }
    static T Pattern<T>(IElement e,int number) where T:class{
      var p=e.GetCurrentPattern(number) as T;
      Check(p!=null,"invalid_control");return p;
    }
    static bool Contains(Item field,string action){
      return field!=null&&field.actions!=null&&Array.IndexOf(field.actions,action)>=0;
    }
    static bool Applied(Func<bool> read,Action refresh=null){
      // Providers may discard a row while updating the tree. Only poll the
      // readback here. The input was already dispatched exactly once.
      var watch=System.Diagnostics.Stopwatch.StartNew();
      for(int i=0;i<10;i++){
        if(i>0){
          if(watch.ElapsedMilliseconds>=400)break;
          Thread.Sleep(35);
        }
        try{if(refresh!=null)refresh();if(read())return true;}
        catch(COMException){/* An unavailable result is not a negative acknowledgement. */}
      }
      return false;
    }
    // Qt 6 can advertise ExpandCollapse on a QTreeView but implement only
    // the combo-box "show menu" action. Use the row's disclosure gutter on
    // a single-column tree only. No double click, menu action or key input.
    static IElement QtTreeParent(Identity id,IElement row,IWalker walk,out double[] b){
      var grid=walk.Parent(row);
      Check(grid!=null&&Object.Equals(grid.GetCurrentPropertyValue(Pid),(int)id.pid)&&
        Object.Equals(grid.GetCurrentPropertyValue(TypeId),50023)&&Object.Equals(grid.GetCurrentPropertyValue(Source),"Qt")&&
        Object.Equals(grid.GetCurrentPropertyValue(Offscreen),false)&&Object.Equals(grid.GetCurrentPropertyValue(Enabled),true)&&
        Object.Equals(grid.GetCurrentPropertyValue(30063),1)&&Object.Equals(row.GetCurrentPropertyValue(30065),0),"invalid_control");
      string cls=grid.GetCurrentPropertyValue(Class) as string;
      Check(cls=="QTreeView"||cls=="QTreeWidget","invalid_control");
      var area=grid.GetCurrentPropertyValue(Bounds) as double[];
      b=row.GetCurrentPropertyValue(Bounds) as double[];
      Check(area!=null&&area.Length==4&&b!=null&&b.Length==4&&Array.TrueForAll(area,Finite)&&Array.TrueForAll(b,Finite)&&
        b[0]-area[0]>=12&&b[2]>36&&b[3]>=10&&b[3]<=96&&Math.Abs(area[0]+area[2]-b[0]-b[2])<=36&&
        b[1]>=area[1]&&b[1]+b[3]<=area[1]+area[3],"invalid_coordinates");
      return grid;
    }
    static void QtTree(Identity id,Item field,IElement row,string lease,bool? open,Action begin){
      double[] b;
      var grid=QtTreeParent(id,row,Client().ControlViewWalker(),out b);
      // Qt's SelectionItem provider can select the parent of a nested
      // item. Hit the label (not the expander or a checkbox) instead.
      if(!open.HasValue)Check(!Object.Equals(row.GetCurrentPropertyValue(Toggleable),true),"invalid_control");
      int dx=open.HasValue?-Math.Min(9,field.frame.h/2):Math.Min(40,field.frame.w/2);
      int x=field.frame.x-id.x+dx,y=field.frame.y-id.y+field.frame.h/2;
      Check(x>=1&&x<id.w-1&&y>=1&&y<id.h-1,"invalid_coordinates");
      var cells=Pattern<IGrid>(grid,10006);
      var number=row.GetCurrentPropertyValue(30064);
      Check(number is int&&(int)number>=0&&(int)number<100000,"invalid_control");
      string label=row.GetCurrentPropertyValue(Name) as string;
      Check(!String.IsNullOrWhiteSpace(label)&&label.Length<=160,"invalid_control");
      // This provider can recreate every row and runtime ID on expansion.
      // Resolve the same slot in the same grid, before and after, for readback
      // only. Never retry a click if a model change makes the result ambiguous.
      Func<bool,bool> verified=after=>{
        IElement now=cells.Item((int)number,0);
        if(now==null||!Object.Equals(now.GetCurrentPropertyValue(Pid),(int)id.pid)||
          !Object.Equals(now.GetCurrentPropertyValue(TypeId),50024)||
          !Object.Equals(now.GetCurrentPropertyValue(Name),label))return false;
        double[] box=now.GetCurrentPropertyValue(Bounds) as double[];
        if(box==null||box.Length!=4||box[0]!=b[0]||box[1]!=b[1])return false;
        if(!open.HasValue)return Object.Equals(now.GetCurrentPropertyValue(Selected),after||field.state=="selected");
        return Object.Equals(now.GetCurrentPropertyValue(Expansion),after==open.Value?1:0);
      };
      Check(verified(false),"control_changed");
      if(!open.HasValue&&field.state=="selected")return;
      begin();Maa.TreeClick(id,lease,new Point{x=x,y=y});
      Check(Applied(()=>verified(true)),"action_unverified");
    }
    // The provider's document, the value and the selected span must all
    // describe the same edit control. Never simulate Shift or clipboard keys.
    static int RawTextIndex(string text,int normalized){
      int offset=0;
      for(int i=0;i<normalized;i++){
        Check(offset<text.Length,"invalid_selection");
        if(text[offset++]=='\r'&&offset<text.Length&&text[offset]=='\n')offset++;
      }
      return offset;
    }
    static bool SelectSpan(Identity id,IElement e,Item field,Parameters p,Action begin,Action refresh){
      Check(field.text_range&&Contains(field,"set_value")&&!field.is_password&&!Fields.Sensitive(field.automation_id),"invalid_control");
      var value=Pattern<IValue>(e,10002);
      var text=Pattern<IText>(e,10014);
      Check(value.ReadOnly()==0&&text.SupportedSelection()==1,"invalid_control");
      int start=SpanIndex(p,value.Value());
      string match=Normalize(p.selectText);
      var whole=text.Document();
      string raw=whole.Text(3602);
      SpanIndex(p,raw);
      // Locate the requested occurrence by its complete prefix. Providers
      // count CRLF and surrogate pairs differently, so never trust the unit
      // count or the returned text alone to identify a repeated phrase.
      string before=Normalize(p.expected).Substring(0,start);
      int offset=RawTextIndex(raw,start),end=RawTextIndex(raw,start+match.Length);
      string piece=raw.Substring(offset,end-offset);
      Check(Normalize(piece)==match,"invalid_selection");
      ITextSpan range=null;
      try{
        var search=whole.Clone();
        bool ready=offset==0||!p.matchAt.HasValue;
        if(!ready){
          var head=whole.Find(raw.Substring(0,offset),0,0);
          if(head!=null){search.SetEnd(0,head,1);ready=true;}
        }
        if(ready)range=search.Find(piece,0,0);
      }catch(COMException){}
      if(range==null){
        // Some providers expose character endpoints but no FindText.
        range=whole.Clone();
        range.SetEnd(1,whole,0);
        Check(range.MoveEnd(1,0,end)==end&&
          (offset==0||range.MoveEnd(0,0,offset)==offset),"invalid_selection");
      }
      var prefix=whole.Clone();
      prefix.SetEnd(1,range,0);
      var owner=range.EnclosingElement();
      Check(owner!=null&&Object.Equals(owner.GetCurrentPropertyValue(Pid),(int)id.pid)&&
        String.Join(".",owner.GetRuntimeId())==String.Join(".",e.GetRuntimeId())&&
        Normalize(prefix.Text(3602))==before&&
        Normalize(range.Text(3602))==match,"invalid_selection");
      Verify(id,true);
      SpanIndex(p,value.Value());
      begin();
      range.Select();
      Check(Applied(delegate(){
        var actual=text.Selection();
        if(actual==null||actual.Length()!=1)return false;
        var selected=actual.Item(0);
        var head=text.Document();
        head.SetEnd(1,selected,0);
        return Normalize(head.Text(3602))==before&&Normalize(selected.Text(3602))==match&&
          Normalize(value.Value())==Normalize(p.expected);
      },refresh),"action_unverified");
      return true;
    }
    // Electron's Chromium provider may acknowledge Scroll before a frame
    // has reached the accessibility tree. A second fast call can be folded
    // into the first, or land after the next inspection. Wait for each
    // individual change. Do not issue a compensating step on timeout.
    static bool StepScroll(Identity id,IScroll pattern,Func<double> position,int dx,int dy,double previous,int count,bool forward,Action refresh){
      Check(Finite(previous)&&previous>=0&&previous<=100,"scroll_unverified");
      var clock=Stopwatch.StartNew();
      for(int i=0;i<count;i++){
        if(forward?previous>=100:previous<=0)break;
        Check(clock.ElapsedMilliseconds<5600&&position()==previous,"scroll_unverified");
        CheckTarget(id,new IntPtr(id.hwnd));
        pattern.Scroll(dx,dy);
        long end=Math.Min(6700L,clock.ElapsedMilliseconds+1550);
        double now;
        do{
          Connected();
          if(refresh!=null)refresh();
          now=position();
          Check(Finite(now)&&now>=0&&now<=100&&(forward?now>=previous:now<=previous),"scroll_unverified");
          if(now!=previous)break;
          Check(clock.ElapsedMilliseconds<end,"scroll_unverified");
          Thread.Sleep(32);
        }while(true);
        previous=now;
      }
      return true;
    }
    static bool Run(Identity id,Parameters p,string action,string lease,Action begin){
      Item field;
      if(TableToken(p.element_token))return TableAction(id,p,action,begin);
      Action refresh;
      var e=Resolve(id,p.element_token,out field,out refresh);
      if(action=="drag"&&p.selectText!=null)return SelectSpan(id,e,field,p,begin,refresh);
      if(action=="set_value"&&Contains(field,"set_value")){
        var pattern=Pattern<IValue>(e,10002);
        Check(pattern.ReadOnly()==0,"invalid_control");
        string next=NextText(p,pattern.Value(),p.value);
        Check(next.IndexOf('\n')<0&&next.IndexOf('\r')<0||field.multiline,"invalid_write");
        begin();
        pattern.SetValue(next.Replace("\r",field.provider=="Qt"?"\n":"\r\n"));
        Check(Applied(()=>Normalize(pattern.Value())==next,refresh),"write_unverified");return true;
      }
      if(action=="click"){
        if(p.gesture!=null){
          bool open=p.gesture=="expand";
          Check((open||p.gesture=="collapse")&&Contains(field,p.gesture),"invalid_control");
          var tree=Pattern<IExpand>(e,10005);
          Check(tree.State()==(open?0:1),"control_changed");
          if(field.provider=="Qt"&&field.role=="TreeItem"){
            QtTree(id,field,e,lease,open,begin);return true;
          }
          begin();
          if(open)tree.Expand();else tree.Collapse();
          Check(Applied(()=>tree.State()==(open?1:0),refresh),"action_unverified");return true;
        }
        if(Contains(field,"toggle")){
          var toggle=Pattern<IToggle>(e,10015);int start=toggle.State();
          Check(((ToggleState)start).ToString()==field.state,"control_changed");
          begin();toggle.Toggle();
          Check(Applied(()=>toggle.State()!=start,refresh),"action_unverified");return true;
        }
        if(Contains(field,"select")){
          if(field.provider=="Qt"&&field.role=="TreeItem"){
            QtTree(id,field,e,lease,null,begin);return true;
          }
          var selection=Pattern<ISelect>(e,10010);
          begin();selection.Select();
          Check(Applied(()=>selection.Selected()!=0,refresh),"action_unverified");return true;
        }
        if(Contains(field,"invoke")){
          var invoke=Pattern<IInvoke>(e,10000);
          begin();invoke.Invoke();return false;
        }
      }
      if(action=="drag"&&p.rangeValue.HasValue&&Contains(field,"range")){
        var range=Pattern<IRange>(e,10003);
        double value=p.rangeValue.Value;
        Check(range.ReadOnly()==0&&Finite(value)&&value>=range.Minimum()&&value<=range.Maximum(),"invalid_parameters");
        Check(range.Value()==field.range[1],"control_changed");
        begin();range.SetValue(value);
        Check(Applied(()=>Math.Abs(range.Value()-value)<0.00001,refresh),"action_unverified");return true;
      }
      if(action=="scroll"&&Contains(field,p.axis=="x"?"scroll_x":"scroll")){
        Check(p.steps>=-10&&p.steps<=10&&p.steps!=0,"invalid_parameters");
        bool x=p.axis=="x";
        if(!x&&p.verticalStamp!=null){
          var v=field.vertical;
          Check(v!=null&&v.stamp==p.verticalStamp,"control_changed");
          Check(p.steps<0?v.percent<100:v.percent>0,"scroll_at_limit");
          if(v.stamp.StartsWith("bar/",StringComparison.Ordinal)){
            IRange bar;
            var client=Client();
            var live=ChildScroll(id,client,e,e.GetCurrentPropertyValue(Bounds) as double[],out bar);
            Check(live!=null&&live.stamp==v.stamp,"control_changed");
            double beforeBar=bar.Value(),lo=bar.Minimum(),hi=bar.Maximum(),step=bar.Small();
            double next=Math.Max(lo,Math.Min(hi,beforeBar-step*p.steps));
            Check(Finite(next)&&next!=beforeBar,"scroll_at_limit");
            CheckTarget(id,new IntPtr(id.hwnd));
            Check(bar.ReadOnly()==0&&bar.Value()==beforeBar&&bar.Minimum()==lo&&bar.Maximum()==hi&&bar.Small()==step&&
              Math.Abs(100*(beforeBar-lo)/(hi-lo)-live.percent)<0.00001,"control_changed");
            begin();
            bar.SetValue(next);
            Check(Applied(()=>Math.Abs(bar.Value()-next)<0.00001),"scroll_unverified");
            var after=ChildScroll(id,client,e,e.GetCurrentPropertyValue(Bounds) as double[],out bar);
            Check(live.SameExtent(after)&&Math.Abs(bar.Value()-next)<0.00001,"scroll_unverified");
            return true;
          }
        }
        if(field.provider=="Qt"&&field.role=="List"&&p.axis!="x"&&
            !Object.Equals(e.GetCurrentPropertyValue(CanScrollY),true)){
          int cx=field.frame.x-id.x+field.frame.w/2,cy=field.frame.y-id.y+field.frame.h/2;
          Check(cx>=0&&cy>=0&&cx<id.w&&cy<id.h,"invalid_coordinates");
          begin();
          Scroll(id,new IntPtr(id.hwnd),cx,cy,p.steps,false);
          return false; // Only the next inspection can confirm movement.
        }
        var scroll=Pattern<IScroll>(e,10004);
        Check((x?scroll.HorizontallyScrollable():scroll.VerticallyScrollable())!=0,"invalid_control");
        Func<double> position=()=>x?scroll.HorizontalPercent():scroll.VerticalPercent();
        double before=position();
        if(!x&&p.verticalStamp!=null){
          object extent=e.GetCurrentPropertyValue(VerticalSize);
          var mark=extent is double?ScrollMark(before,(double)extent):null;
          Check(mark!=null&&mark.stamp==p.verticalStamp,"control_changed");
        }
        bool forward=x?p.steps>0:p.steps<0;
        int amount=(int)(forward?ScrollAmount.SmallIncrement:ScrollAmount.SmallDecrement);
        int none=(int)ScrollAmount.NoAmount;
        if(field.provider=="Chrome"){
          Check(Finite(before)&&before>=0&&before<=100,"invalid_control");
          Check(forward?before<100:before>0,"scroll_at_limit");
          begin();
          return StepScroll(id,scroll,position,x?amount:none,x?none:amount,before,Math.Abs(p.steps),forward,refresh);
        }
        begin();
        for(int i=0;i<Math.Abs(p.steps);i++){
          CheckTarget(id,new IntPtr(id.hwnd));scroll.Scroll(x?amount:none,x?none:amount);
        }
        Check(Applied(()=>forward?position()>before:position()<before),"scroll_unverified");return true;
      }
      throw new InvalidOperationException("invalid_control");
    }
    public static bool Apply(Identity id,Parameters p,string action,string lease){
      return Mta<bool>(delegate(){
        // A provider can time out while handling a notification after it
        // changed the UI. Never report that as a precondition failure.
        bool sent=false;
        Action begin=delegate(){Verify(id,true);sent=true;};
        try{return Run(id,p,action,lease,begin);}
        catch(Exception e){
          if(!sent||e is InvalidOperationException&&
              (e.Message=="window_changed"||e.Message=="process_closed"||e.Message=="window_guard_failed"||
               e.Message=="restore_unconfirmed"))throw;
          throw new InvalidOperationException(action=="set_value"?"write_unverified":
            action=="scroll"?"scroll_unverified":"action_unverified");
        }
      });
    }
  }
}
