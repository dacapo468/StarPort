// Some WinForms wrappers expose only a pane to UI Automation. For standard
// common controls, MSAA supplies labels and hit rectangles, and documented
// scalar messages supply selection and expansion. No remote buffers or keys.
public static partial class StarportWindows {
  static partial class NativeItems {
    [DllImport("oleacc.dll")]
    static extern int AccessibleObjectFromWindow(IntPtr window,uint id,ref Guid iid,
      [MarshalAs(UnmanagedType.Interface)]out Accessibility.IAccessible client);
    const uint Next=0x110a,MapAcc=0x112a,MapItem=0x112b,GetState=0x1127;
    const uint TabCount=0x1304,TabSelected=0x130b;
    // A closed CBS_DROPDOWNLIST has a separate list HWND. GetComboBoxInfo
    // identifies it without opening a popup. Use only its accessibility
    // labels. Never select, click or send input to an unowned list window.
    [StructLayout(LayoutKind.Sequential)]
    struct ComboInfo {
      public uint size;
      public int itemX,itemY,itemR,itemB,buttonX,buttonY,buttonR,buttonB,buttonState;
      public IntPtr combo,edit,list;
    }
    [DllImport("user32")] static extern bool GetComboBoxInfo(IntPtr h,ref ComboInfo info);
    [DllImport("user32")] static extern int GetDlgCtrlID(IntPtr h);
    // A screen of native buttons can spend its entire scan budget just
    // constructing UIA wrappers. For flat Windows Forms sibling groups use
    // MSAA for real, visible pushbuttons only. Keep ordinary UIA inspection
    // for edits, labels, toggles, virtual children and other providers.
    const string ButtonPrefix="button3:";
    static List<IntPtr> ButtonGroup(Identity id,IntPtr parent){
      if(parent==IntPtr.Zero||!WindowName(parent,true).StartsWith("WindowsForms10.Window.",StringComparison.OrdinalIgnoreCase))return null;
      var seen=new HashSet<IntPtr>();
      var children=new List<IntPtr>();
      int buttons=0;
      for(var h=GetWindow(parent,5);h!=IntPtr.Zero;h=GetWindow(h,2)){
        uint pid;
        if(!seen.Add(h)||seen.Count>400||GetWindowThreadProcessId(h,out pid)==0||pid!=id.pid||
           GetAncestor(h,1)!=parent||GetAncestor(h,2).ToInt64()!=id.hwnd)return null;
        if(!IsWindowVisible(h))continue;
        if(GetWindow(h,5)!=IntPtr.Zero)return null;
        string cls=WindowName(h,true);
        if(FormsClass(cls,"BUTTON"))buttons++;
        else if(!FormsClass(cls,"STATIC")&&!FormsEdit(cls))return null;
        children.Add(h);
      }
      return buttons>=16?children:null;
    }
    static Item Button(Identity id,IntPtr h,out bool blocked){
      blocked=false;
      uint pid;
      var thread=GetWindowThreadProcessId(h,out pid);
      if(thread==0||pid!=id.pid||GetAncestor(h,2).ToInt64()!=id.hwnd||GetWindow(h,5)!=IntPtr.Zero||
         !IsWindowEnabled(h)||!IsWindowVisible(h)||!FormsClass(WindowName(h,true),"BUTTON"))return null;
      var iid=typeof(Accessibility.IAccessible).GUID;
      Accessibility.IAccessible acc;
      if(AccessibleObjectFromWindow(h,0xfffffffc,ref iid,out acc)!=0||acc==null)return null;
      try{
        // ROLE_SYSTEM_PUSHBUTTON, CHILDID_SELF. Do not ask for any value.
        if(!Object.Equals(acc.get_accRole(0),43))return null;
        var flags=acc.get_accState(0);
        if(!(flags is int)||((int)flags&0x20018001)!=0){blocked=true;return null;}
        Rect rect;
        if(!GetWindowRect(h,out rect))return null;
        int w=rect.right-rect.left,b=rect.bottom-rect.top,x=rect.left-id.x,y=rect.top-id.y;
        if(w<2||b<2||w>32767||b>32767||x+w/2<0||y+b/2<0||x+w/2>=id.w||y+b/2>=id.h)return null;
        string name=acc.get_accName(0);
        if(String.IsNullOrWhiteSpace(name)||name.Length>160)return null;
        return new Item{role="Button",enabled=true,is_read_only=true,label=name,handle=h,actions=new string[0],
          frame=new Frame{x=rect.left,y=rect.top,w=w,h=b},element_token=ButtonPrefix+h.ToInt64()+"|"+
            thread+"|"+GetAncestor(h,1).ToInt64()+"|"+GetDlgCtrlID(h)+"|"+x+","+y+","+w+","+b+"|"+name};
      }finally{if(Marshal.IsComObject(acc))Marshal.ReleaseComObject(acc);}
    }
    public static bool IsButton(string token){return token.StartsWith(ButtonPrefix,StringComparison.Ordinal);}
    public static Item ResolveButton(Identity id,string token,string mismatch){
      long raw;
      if(!Int64.TryParse(token.Substring(ButtonPrefix.Length).Split('|')[0],out raw)||raw==0)
        throw new InvalidOperationException(mismatch);
      var h=new IntPtr(raw);
      CheckTarget(id,h);
      bool blocked;
      var item=Button(id,h,out blocked);
      Check(item!=null&&item.element_token==token,mismatch);
      // The fast enumeration is not an input authority. Independently
      // resolve the actual element and its role before routing a click.
      var live=Describe(AutomationElement.FromHandle(h),id);
      Check(live!=null&&live.role=="Button"&&live.handle==h&&!live.is_password&&live.enabled&&live.label==item.label&&
        live.frame.x==item.frame.x&&live.frame.y==item.frame.y&&live.frame.w==item.frame.w&&live.frame.h==item.frame.h,mismatch);
      return item;
    }
    public struct Sibling {
      public AutomationElement element;
      public Item button;
    }
    public static IEnumerable<Sibling> Siblings(Identity id,AutomationElement parent,IntPtr handle,TreeWalker walk,CacheRequest cache){
      var group=handle==IntPtr.Zero?null:ButtonGroup(id,handle);
      if(group==null){
        for(var e=cache!=null?walk.GetFirstChild(parent,cache):walk.GetFirstChild(parent);e!=null;
            e=cache!=null?walk.GetNextSibling(e,cache):walk.GetNextSibling(e))
          yield return new Sibling{element=e};
        yield break;
      }
      foreach(var h in group){
        Item button=null;
        bool blocked=false;
        try{button=Button(id,h,out blocked);}
        catch(COMException){}
        catch(InvalidCastException){}
        if(blocked)continue;
        if(button!=null){yield return new Sibling{button=button};continue;}
        if(!IsWindowVisible(h)||!IsWindowEnabled(h)||GetAncestor(h,1)!=handle)continue;
        AutomationElement child;
        using(cache.Activate())child=AutomationElement.FromHandle(h);
        if(child!=null&&new IntPtr(child.Cached.NativeWindowHandle)==h)yield return new Sibling{element=child};
      }
    }
    static bool ChoicesSupported(IntPtr h,bool combo){
      int style=(int)GetWindowLongPtr(h,-16).ToInt64();
      string cls=WindowName(h,true);
      // Drop-down list only, no editable, owner-drawn, virtual, multi or
      // non-selectable list. Defer to the application for custom controls.
      return combo?Kind(cls,"ComboBox")&&(style&0x33)==3&&Send(h,0x157,0,0)==IntPtr.Zero:
        Kind(cls,"ListBox")&&(style&0x6838)==0;
    }
    static Choice[] Choices(Identity id,Item item,int selected,out string signature){
      signature=null;
      bool combo=item.role=="ComboBox";
      var h=item.handle;
      if(item.is_password||item.keys==null||!combo&&item.role!="List"||
          Fields.Sensitive(item.automation_id+" "+item.label)||!ChoicesSupported(h,combo))return null;
      CheckTarget(id,h);
      int count=Send(h,combo?0x146u:0x18bu,0,0).ToInt32();
      if(count<1||count>80||selected>=count||selected< -1)return null;
      var list=h;
      if(combo){
        var info=new ComboInfo();
        info.size=(uint)Marshal.SizeOf(info);
        uint owner,other;
        if(!GetComboBoxInfo(h,ref info)||info.combo!=h||info.list==IntPtr.Zero||info.list==h||
           GetWindowThreadProcessId(info.list,out owner)!=GetWindowThreadProcessId(h,out other)||
           owner!=id.pid||other!=id.pid||IsWindowVisible(info.list))return null;
        list=info.list;
      }
      var iid=typeof(Accessibility.IAccessible).GUID;
      Accessibility.IAccessible acc;
      if(AccessibleObjectFromWindow(list,0xfffffffc,ref iid,out acc)!=0||acc==null||
        !Object.Equals(acc.get_accRole(0),33)||acc.accChildCount!=count)return null;
      var entries=new List<Choice>();
      var key=new StringBuilder("|options:").Append(list.ToInt64()).Append('/').Append(count);
      var timer=Stopwatch.StartNew();
      for(int i=0;i<count;i++){
        if(timer.ElapsedMilliseconds>260)return null;
        int aid=i+1;
        if(!Object.Equals(acc.get_accRole(aid),34))return null;
        var raw=acc.get_accState(aid);
        if(!(raw is int)||((int)raw&0x20000001)!=0||(((int)raw&2)!=0)!=(i==selected))return null;
        // The hidden popup of a *closed* combo is expected. For an ordinary
        // scrolling list expose only rows its provider marks visible.
        if(!combo&&((int)raw&0x18000)!=0)continue;
        string name=acc.get_accName(aid);
        if(String.IsNullOrWhiteSpace(name)||name.Length>120||Fields.Sensitive(name)||
           Array.Exists(name.ToCharArray(),Char.IsControl))return null;
        entries.Add(new Choice{optionIndex=i,label=name,selected=i==selected,disabled=false});
        key.Append('/').Append(i).Append(':').Append(name.Length).Append(':').Append(name);
        if(key.Length>3600)return null;
      }
      if(entries.Count==0||acc.accChildCount!=count||!ChoicesSupported(h,combo)||
        Send(h,combo?0x147u:0x188u,0,0).ToInt32()!=selected)return null;
      signature=key.ToString();
      return entries.ToArray();
    }
    public static void Options(Identity id,Item item,int selected){
      try{
        string signature;
        var options=Choices(id,item,selected,out signature);
        if(options==null)return;
        item.options=options;
        item.actions=new[]{"choose"};
        item.element_token+=signature;
      }catch(COMException){}catch(ArgumentException){}catch(OverflowException){}catch(InvalidOperationException){}
    }
    public static void Choose(Identity id,Parameters p,string lease){
      var item=Find(id,p.element_token,"choice_changed");
      int index=p.optionIndex.Value;
      Check(item.provider=="Win32"&&item.options!=null&&index>=0&&index<80&&
        Array.Exists(item.options,option=>option.optionIndex==index&&!option.disabled),"control_changed");
      bool combo=item.role=="ComboBox";
      var h=item.handle;
      uint selected=combo?0x147u:0x188u;
      var parent=GetAncestor(h,1);
      int number=GetDlgCtrlID(h);
      Action validate=delegate(){
        CheckTarget(id,h);CheckTarget(id,parent);
        Check(IsWindowEnabled(h)&&GetAncestor(h,1)==parent&&GetDlgCtrlID(h)==number&&
          ChoicesSupported(h,combo),"control_changed");
      };
      validate();
      int before=Send(h,selected,0,0).ToInt32();
      Check(item.state=="selected:"+before,"control_changed");
      if(before==index)return;
      GuardInput(id,lease);
      validate();
      Check(Send(h,selected,0,0).ToInt32()==before,"control_changed");
      // Neither CB_SETCURSEL nor LB_SETCURSEL sends a change notification.
      // Notify just this control's actual parent once, after readback.
      Check(Send(h,combo?0x14eu:0x186u,index,0).ToInt32()==index,"action_unverified");
      validate();
      Check(Send(h,selected,0,0).ToInt32()==index,"action_unverified");
      Send(parent,0x111,(number&0xffff)|0x10000,h.ToInt64());
      validate();
      Check(Send(h,selected,0,0).ToInt32()==index,"action_unverified");
    }
    const string Prefix="msaa/";
    public static bool IsToken(string token){
      return token!=null&&token.StartsWith(Prefix,StringComparison.Ordinal);
    }
    static bool Kind(string cls,string name){
      return String.Equals(cls,name,StringComparison.OrdinalIgnoreCase)||FormsClass(cls,name);
    }
    static IntPtr Send(IntPtr h,uint message,long w,long l){
      IntPtr value;
      Check(SendScalar(h,message,new IntPtr(w),new IntPtr(l),0x22,500,out value)!=IntPtr.Zero,"action_unverified");
      return value;
    }
    static bool Expanded(IntPtr h,long item){return (Send(h,GetState,item,32).ToInt64()&32)!=0;}
    static long Nav(IntPtr h,int direction,long from=0){return Send(h,Next,direction,from).ToInt64();}
    // TVM_EXPAND need not send a second change notification after the first
    // expansion. With unambiguous native disclosure buttons use their real
    // gutter. Images, state columns, RTL and custom layouts are not guessed.
    static int Gutter(IntPtr h){
      int style=(int)GetWindowLongPtr(h,-16).ToInt64();
      if((style&0x107)!=7||(Style(h)&0x400000)!=0||Send(h,0x1108,0,0)!=IntPtr.Zero||
        Send(h,0x1108,2,0)!=IntPtr.Zero)return 0;
      int indent=Send(h,0x1106,0,0).ToInt32();
      return indent>=10&&indent<=64?indent/2:0;
    }
    static Item Entry(Identity id,IntPtr h,Accessibility.IAccessible client,bool tree,long child,int index){
      int aid=tree?Send(h,MapItem,child,0).ToInt32():index+1;
      if(aid<=0||tree&&Send(h,MapAcc,aid,0).ToInt64()!=child)return null;
      if(!Object.Equals(client.get_accRole(aid),tree?36:37))return null;
      var raw=client.get_accState(aid);
      // Do not read names of disabled, hidden, offscreen or protected items.
      if(!(raw is int)||((int)raw&0x20018001)!=0)return null;
      int left,top,width,height;
      client.accLocation(out left,out top,out width,out height,aid);
      if(width<2||height<2||width>32767||height>32767||left<id.x||top<id.y||
          (long)left+width>id.x+id.w||(long)top+height>id.y+id.h)return null;
      int cx=left-id.x+width/2,cy=top-id.y+height/2;
      if(At(id,cx,cy)!=h)return null;
      var label=client.get_accName(aid);
      if(String.IsNullOrWhiteSpace(label)||label.Length>160)return null;
      bool selected=tree?Nav(h,9)==child:Send(h,TabSelected,0,0).ToInt32()==index;
      if(selected!=(((int)raw&2)!=0))return null;
      string state=selected?"selected":"unselected";
      var actions=new List<string>{"select"};
      if(tree&&(((int)raw&0x600)!=0||Nav(h,4,child)!=0)){
        bool open=Expanded(h,child);
        if((((int)raw&0x600)!=0)&&(((int)raw&0x600)!=(open?0x200:0x400)))return null;
        int dx=Gutter(h);
        if(dx!=0&&left-id.x>dx&&At(id,left-id.x-dx,cy)==h)actions.Add(open?"collapse":"expand");
      }
      string role=tree?"TreeItem":"TabItem";
      return new Item{
        provider="MSAA",role=role,label=label,enabled=true,is_read_only=true,handle=h,
        nativeIndex=index,accessibleId=aid,nativeChild=child,state=state,actions=actions.ToArray(),
        frame=new Frame{x=left,y=top,w=width,h=height},
        element_token=Prefix+h.ToInt64()+"/"+role+"/"+index+"/"+child+"/"+aid+"/"+state+"/"+
          String.Join(",",actions)+"/"+(left-id.x)+"/"+(top-id.y)+"/"+width+"/"+height+"/"+label
      };
    }
    // Standard report-mode list views. MSAA maps item i to child i+1
    // while LVM_* uses zero-based indices. Never fetch pointer parameters,
    // focus the list, open a row, or apply selection to an owner-data view.
    const uint LvCount=0x1004,LvTop=0x1027,LvPage=0x1028,LvState=0x102c,LvSelected=0x1032,
      LvNext=0x100c,LvScroll=0x1014,LvHeader=0x101f,LvWidth=0x101d,LvExtended=0x1037,LvGroups=0x10af;
    static string Digest(string value){
      using(var hash=System.Security.Cryptography.SHA256.Create())
        return Convert.ToBase64String(hash.ComputeHash(Encoding.Unicode.GetBytes(value)));
    }
    sealed class Report {
      public Item list;
      public List<Item> rows=new List<Item>();
      public int first,count,page,height,selected;
      public string identity;
      public bool details;
      public Accessibility.IAccessible client;
    }
    static bool Safe(Accessibility.IAccessible client,int aid,out int flags){
      object bits=client.get_accState(aid);
      flags=bits is int?(int)bits:-1;
      return (flags&0x20018001)==0;
    }
    public static bool ReportMode(IntPtr h){
      return h!=IntPtr.Zero&&Kind(WindowName(h,true),"SysListView32")&&(GetWindowLongPtr(h,-16).ToInt64()&3)==1;
    }
    static string RowDetail(Report r,string label,int aid){
      if(!r.details||Fields.Sensitive(label))return null;
      var value=r.client.get_accDescription(aid);
      return value!=null&&value.Length<=320&&!Fields.Sensitive(value)?value:null;
    }
    static Report ReadReport(Identity id,IntPtr h,bool read){
      CheckTarget(id,h);
      if(!Kind(WindowName(h,true),"SysListView32")||!IsWindowEnabled(h)||!IsWindowVisible(h))return null;
      long style=GetWindowLongPtr(h,-16).ToInt64();
      // Details layout, no hidden headings, group view, check boxes,
      // owner drawing, virtual rows or mirrored columns.
      if((style&0x5403)!=1||(Style(h)&0x407000)!=0||Send(h,LvGroups,0,0)!=IntPtr.Zero||
         (Send(h,LvExtended,0,0).ToInt64()&4)!=0)return null;
      int count=Send(h,LvCount,0,0).ToInt32(),first=Send(h,LvTop,0,0).ToInt32(),
        page=Send(h,LvPage,0,0).ToInt32(),selected=Send(h,LvSelected,0,0).ToInt32();
      if(count<1||count>1000000||first<0||first>=count||page<1||page>80||
         first>Math.Max(0,count-page)||selected<0||selected>1)return null;
      var header=Send(h,LvHeader,0,0);
      if(header==IntPtr.Zero||GetAncestor(header,1)!=h||!Kind(WindowName(header,true),"SysHeader32")||
        !IsWindowVisible(header))return null;
      CheckTarget(id,header);
      int n=Send(header,0x1200,0,0).ToInt32(); // HDM_GETITEMCOUNT
      Rect bounds;
      var origin=new Point();
      if(n<1||n>32||!GetClientRect(h,out bounds)||!ClientToScreen(h,ref origin))return null;
      int width=bounds.right,height=bounds.bottom;
      if(width<10||height<10||width>32767||height>32767)return null;
      var columns=new int[n];
      int total=0;
      for(int j=0;j<n;j++){
        int pixels=Send(h,LvWidth,j,0).ToInt32();
        if(pixels<8||pixels>width||total+pixels>width)return null;
        columns[j]=pixels;total+=pixels;
      }
      var guid=typeof(Accessibility.IAccessible).GUID;
      Accessibility.IAccessible client;
      int flags;
      if(AccessibleObjectFromWindow(h,0xfffffffc,ref guid,out client)!=0||client==null||
         !Object.Equals(client.get_accRole(0),33)||!Safe(client,0,out flags))return null;
      int children=client.accChildCount;
      if(children!=count&&children!=count+1)return null;
      int chosen=Send(h,LvNext,-1,2).ToInt32();
      if(selected==0?chosen!=-1:chosen<0||chosen>=count)return null;
      string caption=client.get_accName(0)??"";
      if(caption.Length>160)return null;
      var result=new Report{client=client,first=first,count=count,page=page,selected=chosen,
        details=read&&n>1&&!Fields.Sensitive(caption)};
      int last=Math.Min(first+page,count);
      var text=new StringBuilder();
      int previous=0;
      for(int i=first;i<last;i++){
        int aid=i+1;
        if(!Object.Equals(client.get_accRole(aid),34)||!Safe(client,aid,out flags))return null;
        bool on=Send(h,LvState,i,2).ToInt32()==2;
        if(on!=(chosen==i)||on!=((flags&2)!=0))return null;
        int x,y,w,b;
        client.accLocation(out x,out y,out w,out b,aid);
        if(b<2||w<2||x<origin.x||y<origin.y||(long)x+w>origin.x+width||(long)y+b>origin.y+height||
           x<id.x||y<id.y||(long)x+w>id.x+id.w||(long)y+b>id.y+id.h||
           i>first&&(result.height!=b||y!=previous)||At(id,x-id.x+w/2,y-id.y+b/2)!=h)return null;
        previous=y+b;
        result.height=b;
        string label=client.get_accName(aid);
        if(String.IsNullOrWhiteSpace(label)||label.Length>160)return null;
        string detail=RowDetail(result,label,aid);
        text.Append(label.Length).Append(':').Append(label).Append('|').Append((detail??"").Length).Append(':').Append(detail)
          .Append('|').Append(x-id.x).Append(',').Append(y-id.y).Append(',').Append(w).Append(',').Append(b).Append('|');
        result.rows.Add(new Item{provider="MSAA",role="ListItem",label=label,enabled=true,is_read_only=true,
          state=on?"selected":"unselected",actions=new[]{"select"},handle=h,nativeIndex=i,accessibleId=aid,
          report=new RowInfo{number=aid,detail=detail},frame=new Frame{x=x,y=y,w=w,h=b}});
      }
      CheckTarget(id,h);
      if(count!=Send(h,LvCount,0,0).ToInt32()||first!=Send(h,LvTop,0,0).ToInt32()||
        selected!=Send(h,LvSelected,0,0).ToInt32()||chosen!=Send(h,LvNext,-1,2).ToInt32())return null;
      for(int j=0;j<n;j++)if(Send(h,LvWidth,j,0).ToInt32()!=columns[j])return null;
      result.identity=Prefix+h.ToInt64()+"/report/"+GetDlgCtrlID(h)+"/"+(origin.x-id.x)+"/"+(origin.y-id.y)+"/"+
        width+"/"+height+"/"+String.Join(",",columns)+"/"+count+"/"+page+"/"+Digest(caption);
      string revision=result.identity+"/"+first+"/"+chosen+"/"+Digest(text.ToString());
      foreach(var row in result.rows)row.element_token=revision+"/"+row.nativeIndex;
      result.list=new Item{provider="MSAA",role="List",label=caption,enabled=true,is_read_only=true,
        handle=h,element_token=revision+"/view",actions=count>page?new[]{"scroll"}:new string[0],
        report=new RowInfo{first=first+1,last=last,total=count},
        vertical=count>page?new VerticalView("report/"+page,first,0,count-page):null,
        frame=new Frame{x=origin.x,y=origin.y,w=width,h=height}};
      return result;
    }
    static bool ApplyReport(Identity id,IntPtr h,Parameters p,string action,string lease){
      Check(p.gesture==null&&(action=="scroll"||action=="click"),"invalid_control");
      var r=ReadReport(id,h,p.allowRead);
      Check(r!=null,"control_changed");
      if(action=="scroll"){
        Check(p.axis!="x"&&p.steps>=-10&&p.steps<=10&&p.steps!=0&&r.list.vertical!=null&&
          r.list.vertical.stamp==p.verticalStamp&&p.element_token==r.list.element_token,"control_changed");
        int target=Math.Min(r.count-r.page,Math.Max(0,r.first-p.steps));
        Check(target!=r.first,"scroll_at_limit");
        GuardInput(id,lease);CheckTarget(id,h);
        Check(Send(h,LvTop,0,0).ToInt32()==r.first&&Send(h,LvCount,0,0).ToInt32()==r.count,"control_changed");
        Check(Send(h,LvScroll,0,(target-r.first)*r.height)!=IntPtr.Zero,"scroll_unverified");
        var after=ReadReport(id,h,p.allowRead);
        Check(after!=null&&after.identity==r.identity&&after.first==target&&after.selected==r.selected,"scroll_unverified");
      }else{
        var item=r.rows.Find(v=>v.element_token==p.element_token);
        Check(item!=null,"control_changed");
        if(item.state=="selected")return true;
        GuardInput(id,lease);CheckTarget(id,h);
        int aid=item.accessibleId,flags;
        Check(Safe(r.client,aid,out flags)&&(flags&2)==0&&r.client.get_accName(aid)==item.label&&
          RowDetail(r,item.label,aid)==item.report.detail&&Send(h,LvTop,0,0).ToInt32()==r.first&&
          Send(h,LvCount,0,0).ToInt32()==r.count&&Send(h,LvNext,-1,2).ToInt32()==r.selected,"control_changed");
        CheckTarget(id,h);Connected();
        r.client.accSelect(2,aid); // SELFLAG_TAKESELECTION, without TAKEFOCUS.
        var after=ReadReport(id,h,p.allowRead);
        Check(after!=null&&after.identity==r.identity&&after.selected==item.nativeIndex&&after.rows.Exists(v=>
          v.nativeIndex==item.nativeIndex&&v.label==item.label&&v.report.detail==item.report.detail&&v.state=="selected"),"action_unverified");
      }
      return true;
    }
    static bool Read(Identity id,IntPtr h,List<Item> output,Stopwatch timer,int limit,int maxItems=140,bool details=false){
      if(h==IntPtr.Zero||id.hwnd==h.ToInt64()||Office.Known(id)||id.name=="notepad")return false;
      var cls=WindowName(h,true);
      if(Kind(cls,"SysListView32")){
        var report=ReadReport(id,h,details);
        if(report==null||output.Count>=maxItems)return false;
        output.Add(report.list);
        foreach(var row in report.rows)if(output.Count<maxItems)output.Add(row);
        return true;
      }
      bool tree=Kind(cls,"SysTreeView32");
      if(!tree&&!Kind(cls,"SysTabControl32"))return false;
      CheckTarget(id,h);
      if(!IsWindowEnabled(h))return false;
      var iid=typeof(Accessibility.IAccessible).GUID;
      Accessibility.IAccessible client;
      if(AccessibleObjectFromWindow(h,0xfffffffc,ref iid,out client)!=0||client==null)return false;
      if(!Object.Equals(client.get_accRole(0),tree?35:60))return false;
      int count=Math.Min(80,Send(h,tree?0x1110:TabCount,0,0).ToInt32());
      long child=tree?Nav(h,5):0;
      int before=output.Count;
      for(int i=0;i<count&&output.Count<maxItems&&timer.ElapsedMilliseconds<limit;i++){
        if(tree&&child==0)break;
        CheckTarget(id,h);
        var item=Entry(id,h,client,tree,child,i);
        if(item!=null)output.Add(item);
        if(tree)child=Nav(h,6,child);
      }
      return output.Count>before;
    }
    public static bool Add(Identity id,IntPtr h,List<Item> output,Stopwatch timer,int limit,int maxItems,bool details){
      try{return Read(id,h,output,timer,limit,maxItems,details);}
      catch(COMException){return false;}
      catch(ArgumentException){return false;}
      catch(OverflowException){return false;}
      catch(InvalidOperationException){return false;}
    }
    public static bool Apply(Identity id,Parameters p,string action,string lease){
      long value=0;
      var parts=p.element_token.Split(new[]{'/'},3);
      Check(parts.Length==3&&Int64.TryParse(parts[1],out value)&&value>0,"invalid_control");
      var h=new IntPtr(value);
      if(parts[2].StartsWith("grid/",StringComparison.Ordinal))return PanelAction(id,h,p,action);
      if(parts[2].StartsWith("report/",StringComparison.Ordinal))
        return ApplyReport(id,h,p,action,lease);
      Check(action=="click"&&(p.gesture==null||p.gesture=="expand"||p.gesture=="collapse"),"invalid_control");
      var matches=new List<Item>();
      Read(id,h,matches,Stopwatch.StartNew(),2000);
      Item e=matches.Find(c=>c.element_token==p.element_token);
      Check(e!=null&&Array.IndexOf(e.actions,p.gesture??"select")>=0,"control_changed");
      int x=e.frame.x-id.x+e.frame.w/2,y=e.frame.y-id.y+e.frame.h/2;
      CheckTarget(id,h);
      Check(At(id,x,y)==h&&IsWindowEnabled(h),"invalid_control");
      if(e.role=="TabItem"){
        Check(p.gesture==null&&Kind(WindowName(h,true),"SysTabControl32"),"invalid_control");
        if(e.state!="selected"){
          // TCM_SETCURSEL would change the header without notifying the app.
          // Use a full click on the validated tab header instead.
          var pt=ClientPoint(id,h,x,y);
          Maa.Input(id,lease,h,"click",pt,pt,0,null);
        }
        CheckTarget(id,h);
        Check(Send(h,TabSelected,0,0).ToInt32()==e.nativeIndex,"action_unverified");
        return true;
      }
      long child=e.nativeChild;
      CheckTarget(id,h);
      Check(Kind(WindowName(h,true),"SysTreeView32")&&IsWindowEnabled(h)&&child!=0&&
        Send(h,MapAcc,e.accessibleId,0).ToInt64()==child,"control_changed");
      if(p.gesture==null){
        GuardInput(id,lease);
        CheckTarget(id,h);
        Check(Send(h,MapAcc,e.accessibleId,0).ToInt64()==child,"control_changed");
        if(Nav(h,9)!=child)Send(h,0x110b,9,child);
        CheckTarget(id,h);
        Check(Nav(h,9)==child,"action_unverified");
      }else{
        bool open=p.gesture=="expand";
        Check(Expanded(h,child)!=open,"control_changed");
        int dx=Gutter(h);
        x=e.frame.x-id.x-dx;
        Check(dx>0&&At(id,x,y)==h,"control_changed");
        var pt=ClientPoint(id,h,x,y);
        Maa.Input(id,lease,h,"click",pt,pt,0,null);
        CheckTarget(id,h);
        Check(Send(h,MapAcc,e.accessibleId,0).ToInt64()==child&&Expanded(h,child)==open,"action_unverified");
      }
      return true;
    }
  }
}
