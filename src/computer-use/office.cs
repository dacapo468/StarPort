// Late-bound, in the same short-lived STA worker as the native controller.
// No active-object lookup, file open/save, selection of a different window, clipboard or keystrokes.
public static partial class StarportWindows {
  static class Office {
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(
      IntPtr hwnd,uint id,ref Guid iid,[MarshalAs(UnmanagedType.IDispatch)] out object result);
    [DllImport("user32")] static extern bool EnumChildWindows(IntPtr h,Callback cb,IntPtr data);
    sealed class Excerpt {
      public int start;
      public string text;
      public bool complete;
    }
    sealed class View {
      public Excerpt excerpt;
      public string key,layout,cell;
      public IntPtr pane;
      public object window,document,sheet;
      public Identity id;
      public Frame bounds;
      public bool word,editable,allowEdit;
    }
    static View last;
    const System.Reflection.BindingFlags Get=System.Reflection.BindingFlags.GetProperty;
    const System.Reflection.BindingFlags Set=System.Reflection.BindingFlags.SetProperty;
    const System.Reflection.BindingFlags Call=System.Reflection.BindingFlags.InvokeMethod;
    static object Invoke(object o,string name,System.Reflection.BindingFlags how,params object[] args){
      return o.GetType().InvokeMember(name,how,null,o,args,System.Globalization.CultureInfo.GetCultureInfo(1033));
    }
    static object Prop(object o,string name,params object[] args){return Invoke(o,name,Get,args);}
    static int Num(object o,string name){return Convert.ToInt32(Prop(o,name));}
    static bool Flag(object o,string name){return Convert.ToBoolean(Prop(o,name));}
    static string Str(object o,string name){return (string)Prop(o,name);}
    static bool Equal(object a,object b){
      if(a==null||b==null)return false;
      IntPtr x=Marshal.GetIUnknownForObject(a);
      try{
        IntPtr y=Marshal.GetIUnknownForObject(b);
        try{return x==y;}finally{Marshal.Release(y);}
      }finally{Marshal.Release(x);}
    }
    public static bool Known(Identity id){
      return id.name=="winword"&&id.klass=="OpusApp"||id.name=="excel"&&id.klass=="XLMAIN";
    }
    static object Bind(IntPtr pane){
      var iid=new Guid("00020400-0000-0000-C000-000000000046");
      object window;
      Check(AccessibleObjectFromWindow(pane,0xfffffff0,ref iid,out window)==0&&window!=null,"office_unavailable");
      return window;
    }
    static string Layout(View v){
      object win=v.window;
      if(v.word){
        var view=Prop(win,"View");
        return Num(Prop(view,"Zoom"),"Percentage")+":"+Num(view,"Type")+":"+Num(win,"VerticalPercentScrolled")+":"+
          Num(win,"HorizontalPercentScrolled")+":"+Num(Prop(v.document,"Content"),"End");
      }
      return Num(win,"Zoom")+":"+Num(win,"ScrollColumn")+":"+Num(win,"ScrollRow")+":"+Num(win,"SplitRow")+":"+Num(win,"SplitColumn");
    }
    // Pin COM identity in addition to the HWND. A workbook, sheet or view can change without a title change.
    static void Validate(View v,Identity id,bool geometry){
      Verify(id,true);
      uint pid;
      Check(Same(v.id,id)&&GetAncestor(v.pane,2)==new IntPtr(id.hwnd)&&GetWindowThreadProcessId(v.pane,out pid)!=0&&
        pid==id.pid&&IsWindowVisible(v.pane)&&IsWindowEnabled(v.pane),"window_changed");
      object win=Bind(v.pane);
      // Excel returns a fresh Window proxy on each accessibility lookup. Match both
      // handles, then compare the stable Sheet and Workbook COM identities.
      Check(Num(win,"Hwnd")==id.hwnd&&Num(v.window,"Hwnd")==id.hwnd,"window_changed");
      if(v.word)Check(Equal(v.document,Prop(win,"Document")),"window_changed");
      else{
        var sheet=Prop(win,"ActiveSheet");
        Check(Equal(v.sheet,sheet)&&Equal(v.document,Prop(sheet,"Parent"))&&
          Num(Prop(win,"SelectedSheets"),"Count")==1,"window_changed");
      }
      if(geometry)Check(v.layout==Layout(v),"office_view_changed");
      Connected();
    }
    // Address only a single, visible cell of the current worksheet. This cannot
    // look up defined names, external links, other sheets or arbitrary expressions.
    static bool LocalAddress(string address){
      if(address==null||address.Length>10)return false;
      var match=System.Text.RegularExpressions.Regex.Match(address,@"\A([A-Z]{1,3})([1-9][0-9]{0,6})\z");
      return match.Success&&Int32.Parse(match.Groups[2].Value)<=1048576&&
        (match.Groups[1].Length<3||String.CompareOrdinal(match.Groups[1].Value,"XFD")<=0);
    }
    static string Address(object cell){return Str(cell,"Address").Replace("$","");}
    static object Cell(View v,string address){
      Check(!v.word&&LocalAddress(address),"invalid_reference");
      var cell=Prop(v.sheet,"Range",address);
      Check(Address(cell)==address&&Equal(Prop(cell,"Parent"),v.sheet)&&Convert.ToDouble(Prop(cell,"CountLarge"))==1&&
        !Flag(cell,"MergeCells")&&!Flag(Prop(cell,"EntireRow"),"Hidden")&&!Flag(Prop(cell,"EntireColumn"),"Hidden"),"invalid_reference");
      var area=Prop(v.window,"VisibleRange");
      int r=Num(area,"Row"),c=Num(area,"Column"),row=Num(cell,"Row"),col=Num(cell,"Column");
      Check(Num(Prop(area,"Areas"),"Count")==1&&row>=r&&row-r<Num(Prop(area,"Rows"),"Count")&&
        col>=c&&col-c<Num(Prop(area,"Columns"),"Count"),"invalid_reference");
      return cell;
    }
    static bool CanWrite(View v){
      if(Flag(v.document,"ReadOnly"))return false;
      if(v.word){
        if(Num(v.document,"ProtectionType")!=-1||Flag(v.document,"TrackRevisions"))return false;
        var body=Prop(v.document,"Content");
        if(Num(body,"End")>1801||Num(Prop(v.document,"ContentControls"),"Count")!=0||
          Num(Prop(v.document,"Shapes"),"Count")!=0||Num(Prop(body,"Tables"),"Count")!=0||
          Num(Prop(body,"Fields"),"Count")!=0||Num(Prop(body,"InlineShapes"),"Count")!=0)return false;
        if(Num(body,"End")==1)return Str(body,"Text")=="\r";
        if(!v.allowEdit||Num(Prop(body,"Font"),"Hidden")!=0||Num(Prop(body,"Revisions"),"Count")!=0||
          Num(Prop(body,"Comments"),"Count")!=0||Num(Prop(body,"Bookmarks"),"Count")!=0)return false;
        string text=Str(body,"Text");
        return text!=null&&text.Length<=1801&&text.EndsWith("\r",StringComparison.Ordinal)&&
          !System.Text.RegularExpressions.Regex.IsMatch(text,@"[\x00-\x08\x0B\x0C\x0E-\x1F]");
      }
      var selection=Prop(v.window,"Selection");
      if(!Equal(Prop(selection,"Parent"),v.sheet)||Convert.ToDouble(Prop(selection,"CountLarge"))!=1||
        Flag(v.sheet,"ProtectContents"))return false;
      string address=Address(selection);
      if(!LocalAddress(address)||v.cell!=null&&v.cell!=address)return false;
      var cell=Cell(v,address);
      if(Flag(cell,"HasFormula")||Flag(cell,"HasArray")||Num(Prop(cell,"Hyperlinks"),"Count")!=0)return false;
      var value=Prop(cell,"Value2");
      if(value!=null&&(!v.allowEdit||!(value is string)||((string)value).Length>1800))return false;
      v.cell=address;
      return true;
    }
    // Word offsets refer to the main story. Verify that the *whole* range
    // has a rectangle inside this pane, even when the window is iconic.
    static string VisibleText(View v,int lo,int hi){
      if(lo<0||hi<=lo||hi-lo>1800)return null;
      var range=Invoke(v.document,"Range",Call,lo,hi);
      if(Num(range,"StoryType")!=1||Num(Prop(range,"Font"),"Hidden")!=0||
         Num(Prop(range,"Fields"),"Count")!=0||Num(Prop(range,"Revisions"),"Count")!=0||
         Num(Prop(range,"Tables"),"Count")!=0||Num(Prop(range,"ContentControls"),"Count")!=0)return null;
      var args=new object[]{0,0,0,0,range};
      var mod=new System.Reflection.ParameterModifier(args.Length);
      for(int i=0;i<4;i++)mod[i]=true;
      v.window.GetType().InvokeMember("GetPoint",Call,null,v.window,args,new[]{mod},
        System.Globalization.CultureInfo.GetCultureInfo(1033),null);
      int x=Convert.ToInt32(args[0])-v.id.x,y=Convert.ToInt32(args[1])-v.id.y;
      int w=Convert.ToInt32(args[2]),h=Convert.ToInt32(args[3]);
      if(w<1||h<1||!Inside(v,x,y)||!Inside(v,x+w-1,y+h-1))return null;
      var text=Str(range,"Text");
      if(text==null||text.Length>1800||System.Text.RegularExpressions.Regex.IsMatch(text,@"[\x00-\x08\x0B\x0C\x0E-\x1F]"))return null;
      return text.Replace("\r","\n");
    }
    static Excerpt WordExcerpt(View v,List<int> offsets){
      if(Num(v.document,"ProtectionType")!=-1||Flag(v.document,"TrackRevisions")||
        Num(Prop(v.document,"ContentControls"),"Count")!=0)return null;
      int end=Num(Prop(v.document,"Content"),"End")-1;
      if(end>0&&end<=1800){
        try{var all=VisibleText(v,0,end);if(all!=null)return new Excerpt{start=0,text=all,complete=true};}
        catch(System.Reflection.TargetInvocationException){}
      }
      if(offsets.Count==0)return null;
      // Multiline ranges include the width of paragraph marks. Validate each
      // visible paragraph without its mark. Do not bridge a gap or hidden text.
      var timer=Stopwatch.StartNew();
      int first=-1,previous=-1,last=-1;
      var result=new StringBuilder();
      foreach(int position in offsets){
        if(timer.ElapsedMilliseconds>1100||position<0||position>=end)break;
        try{
          var hit=Invoke(v.document,"Range",Call,position,position);
          var paragraph=Prop(Prop(Prop(hit,"Paragraphs"),"First"),"Range");
          int lo=Num(paragraph,"Start"),hi=Num(paragraph,"End")-1;
          if(lo==previous)continue;
          previous=lo;
          if(first>=0&&lo!=last+1)break;
          var text=VisibleText(v,lo,hi);
          if(text==null||result.Length+text.Length+(first<0?0:1)>1800)continue;
          if(first<0)first=lo;else result.Append('\n');
          result.Append(text);
          last=hi;
        }catch(System.Reflection.TargetInvocationException){}
      }
      if(first>=0)return new Excerpt{start=first,text=result.ToString(),complete=first==0&&last==end};
      // A long paragraph can fill more than a page. Use the middle of the
      // sampled interval only when its rectangle also fits in the view.
      for(int i=0;i<3&&offsets.Count>1+2*i&&timer.ElapsedMilliseconds<1350;i++){
        int lo=offsets[i],hi=Math.Min(Math.Min(offsets[offsets.Count-1-i],lo+1800),end);
        try{
          var text=VisibleText(v,lo,hi);
          if(text!=null)return new Excerpt{start=lo,text=text,complete=lo==0&&hi==end};
        }catch(System.Reflection.TargetInvocationException){}
      }
      return null;
    }
    // Read only the displayed text of individual, visible cells. Never ask
    // for a whole sheet, formulas, or the contents of hidden rows/columns.
    static List<object> VisibleCells(View v,object area,string selected){
      if(Flag(v.sheet,"ProtectContents"))return null;
      var cells=new List<object>();
      var visited=new HashSet<string>();
      int budget=1800;
      Action<object> add=delegate(object item){
        string address=Address(item);
        if(!LocalAddress(address)||!visited.Add(address)||Flag(item,"MergeCells")||
          Flag(Prop(item,"EntireRow"),"Hidden")||Flag(Prop(item,"EntireColumn"),"Hidden"))return;
        string text=Str(item,"Text");
        if(String.IsNullOrEmpty(text)||text.Length>budget||text.Length>1800)return;
        cells.Add(new {cell=address,text=text.Replace("\r\n","\n").Replace("\r","\n")});
        budget-=text.Length;
      };
      var timer=Stopwatch.StartNew();
      if(LocalAddress(selected))try{add(Cell(v,selected));}catch(InvalidOperationException){}
      int rows=Math.Min(6,Num(Prop(area,"Rows"),"Count")),cols=Math.Min(4,Num(Prop(area,"Columns"),"Count"));
      for(int i=1;i<=rows&&budget>0;i++)for(int j=1;j<=cols&&budget>0;j++){
        if(timer.ElapsedMilliseconds>950)return cells;
        add(Prop(area,"Item",i,j));
      }
      return cells;
    }
    static object DescribeView(View v,bool allowRead){
      var b=v.bounds;var win=v.window;
      if(!v.word){
        object area=Prop(win,"VisibleRange");
        string visible=Address(area);
        if(visible.Length>60||Num(Prop(area,"Areas"),"Count")!=1)return null;
        string selected=Address(Prop(win,"Selection"));
        List<object> cells=null;
        if(allowRead)try{cells=VisibleCells(v,area,selected);}catch{cells=null;}
        return new {kind="excel",bounds=b,visible=visible,selected=selected.Length<=60?selected:null,
          firstRow=Num(win,"ScrollRow"),firstColumn=Num(win,"ScrollColumn"),cells=cells};
      }
      var selection=Prop(win,"Selection");
      var samples=new List<object>();
      int previous=-1;
      var offsets=new List<int>();
      // Sample the center line of the visible document. Each point is resolved
      // again when acting. Do not expose text outside the pane or private raw IDs.
      for(int index=0;index<16;index++){
        int x=b.x+b.w/2,y=b.y+(int)Math.Round(b.h*(index+.5)/16.0);
        try{
          int offset=Num(AtPoint(v,x,y),"Start");
          if(offset!=previous&&offset>=0)offsets.Add(offset);
          if(offset!=previous)samples.Add(new {x=x,y=y,offset=offset});
          previous=offset;
        }catch(InvalidOperationException e){if(e.Message!="invalid_coordinates")throw;}
        catch(System.Reflection.TargetInvocationException){}
      }
      v.excerpt=null;
      if(allowRead)try{v.excerpt=WordExcerpt(v,offsets);}catch{v.excerpt=null;}
      return new {kind="word",bounds=b,percent=Num(win,"VerticalPercentScrolled"),start=Num(selection,"Start"),
        end=Num(selection,"End"),points=samples,excerpt=v.excerpt};
    }
    public static string Inspect(Identity id,List<Item> items,bool allowEdit,bool allowRead,out object info){
      info=null;
      last=null;
      if(!Known(id))return null;
      try{
        bool word=id.name=="winword";
        IntPtr parent=new IntPtr(id.hwnd),pane=IntPtr.Zero;
        int count=0;
        EnumChildWindows(parent,delegate(IntPtr hwnd,IntPtr unused){
          if(IsWindowVisible(hwnd)&&WindowName(hwnd,true)==(word?"_WwG":"EXCEL7")){pane=hwnd;count++;}
          return true;
        },IntPtr.Zero);
        uint pid;
        if(count!=1||GetWindowThreadProcessId(pane,out pid)==0||pid!=id.pid)return null;
        object win=Bind(pane);
        var v=new View{word=word,allowEdit=allowEdit,pane=pane,window=win,id=id,key="office-"+Guid.NewGuid().ToString("N")};
        if(word)v.document=Prop(win,"Document");
        else{
          v.sheet=Prop(win,"ActiveSheet");v.document=Prop(v.sheet,"Parent");
          // Reject chart sheets, dialogs, grouped sheets and ambiguous selections.
          if(Num(v.sheet,"Type")!=-4167||Num(Prop(win,"SelectedSheets"),"Count")!=1)return null;
        }
        Validate(v,id,false);
        Rect r;
        Check(GetWindowRect(pane,out r),"office_unavailable");
        v.bounds=new Frame{x=r.left-id.x,y=r.top-id.y,w=r.right-r.left,h=r.bottom-r.top};
        v.layout=Layout(v);
        try{v.editable=CanWrite(v);}catch{v.editable=false;}
        try{info=DescribeView(v,allowRead);}catch{info=null;}
        Validate(v,id,true);
        bool selectable=word&&allowRead&&info!=null&&v.excerpt!=null&&!String.IsNullOrEmpty(v.excerpt.text);
        if(v.editable||selectable)items.Insert(0,new Item{role=word?"Document":"DataItem",office=word?"word":"excel",
          enabled=true,is_read_only=!v.editable,text_range=selectable,element_token=v.key,label=word?"Word \u6b63\u6587":"Excel "+v.cell,
          actions=v.editable?new[]{"office_write"}:new string[0]});
        items.Add(new Item{role="ScrollViewer",element_token=v.key+"/view",label=word?"Word":"Excel",
          enabled=true,is_read_only=true,actions=new[]{"scroll","scroll_x"},frame=new Frame{x=r.left,y=r.top,w=r.right-r.left,h=r.bottom-r.top}});
        last=v;return v.key;
      }catch{info=null;return null;}
    }
    static void Write(View v,Identity id,Parameters p){
      Check(v.editable&&(p.expected==null||v.allowEdit),"invalid_write");
      Validate(v,id,true);
      Check(CanWrite(v),"nonempty_document");
      if(v.word){
        string current=Str(Prop(v.document,"Content"),"Text");
        Check(current!=null&&current.EndsWith("\r",StringComparison.Ordinal),"invalid_write");
        string next=NextText(p,current.Substring(0,current.Length-1),p.text);
        int end=Num(Prop(v.document,"Content"),"End")-1;
        bool append=p.editMode=="append",patch=p.editMode=="patch";
        int start=append?end:0;
        if(patch){
          start=PatchIndex(p,current.Substring(0,current.Length-1));
          end=start+Normalize(p.match).Length;
        }
        var place=Invoke(v.document,"Range",Call,start,end);
        // Document positions can count fields and embedded objects differently.
        if(patch)Check(Str(place,"Text")==Normalize(p.match)&&
          (start==0||Str(Invoke(v.document,"Range",Call,0,start),"Text")==current.Substring(0,start)),"control_changed");
        Validate(v,id,true);
        Check(CanWrite(v)&&Str(Prop(v.document,"Content"),"Text")==current,"text_changed");
        Connected();
        Invoke(place,"Text",Set,append||patch?Normalize(p.text):next);
        Validate(v,id,false);
        Check(Str(Prop(v.document,"Content"),"Text")==next+"\r","write_unverified");
      }else{
        var cell=Cell(v,v.cell);
        object current=Prop(cell,"Value2");
        Check(current==null||current is string,"invalid_write");
        string value=NextText(p,(string)current??"",p.text).Replace("\r","\n");
        // Never pass expressions to Excel. Prefix literal text to preserve dates and leading zeros.
        Check(!System.Text.RegularExpressions.Regex.IsMatch(value,@"^[\s\p{Cf}]*[=+@\-]"),"invalid_write");
        Validate(v,id,true);
        Check(CanWrite(v)&&Object.Equals(Prop(cell,"Value2"),current)&&!Flag(cell,"HasFormula"),"text_changed");
        Connected();
        Invoke(cell,"Value2",Set,"'"+value);
        Validate(v,id,false);
        object read=Prop(v.sheet,"Range",v.cell);
        Check(!Flag(read,"HasFormula")&&Prop(read,"Value2") as string==value,"write_unverified");
      }
    }
    static void Scroll(View v,Identity id,Parameters p){
      Validate(v,id,true);
      Check(p.steps!=0&&Math.Abs(p.steps)<=10,"invalid_parameters");
      bool horizontal=p.axis=="x";
      string property=v.word?(horizontal?"HorizontalPercentScrolled":"VerticalPercentScrolled"):(horizontal?"ScrollColumn":"ScrollRow");
      int old=Num(v.window,property);
      int delta=horizontal?p.steps:-p.steps;
      int down=horizontal?0:delta,right=horizontal?delta:0;
      Connected();
      Invoke(v.window,"SmallScroll",Call,Math.Max(0,down),Math.Max(0,-down),Math.Max(0,right),Math.Max(0,-right));
      Validate(v,id,false);
      int actual=Num(v.window,property);
      Check(delta>0?actual>old:actual<old,"scroll_unverified");
    }
    static bool Inside(View v,int x,int y){
      var b=v.bounds;
      return x>=1&&y>=1&&x<v.id.w-1&&y<v.id.h-1&&x>=b.x&&x<b.x+b.w&&y>=b.y&&y<b.y+b.h;
    }
    static object AtPoint(View v,int x,int y){
      // ClientToScreen still gives the Office coordinate origin while the top-level window is iconic.
      var point=new Point{x=x,y=y};
      Check(Inside(v,x,y)&&ClientToScreen(new IntPtr(v.id.hwnd),ref point),"invalid_coordinates");
      var r=Invoke(v.window,"RangeFromPoint",Call,point.x,point.y);
      Check(r!=null,"invalid_coordinates");
      if(v.word)Check(Num(r,"StoryType")==1&&Equal(Prop(r,"Document"),v.document),"invalid_coordinates");
      else Check(Equal(Prop(r,"Parent"),v.sheet)&&Convert.ToDouble(Prop(r,"CountLarge"))==1&&!Flag(r,"MergeCells"),"invalid_coordinates");
      return r;
    }
    static void SelectWords(View v,Identity id,Parameters p){
      Validate(v,id,true);
      var old=v.excerpt;
      Check(v.word&&p.allowRead&&old!=null&&p.element_token==v.key&&p.cell==null&&p.toCell==null,"invalid_control");
      int offset=SpanIndex(p,old.text);
      // Build the visible excerpt again. Its start can change without a
      // change to the total story length or vertical scroll percentage.
      DescribeView(v,true);
      var current=v.excerpt;
      Check(current!=null&&current.start==old.start&&current.complete==old.complete&&current.text==old.text,"text_changed");
      var selection=Prop(v.window,"Selection");
      Check(Num(selection,"StoryType")==1&&Equal(Prop(selection,"Document"),v.document),"office_view_changed");
      int from=current.start+offset,to=from+Normalize(p.selectText).Length;
      var before=Invoke(v.document,"Range",Call,current.start,from);
      var piece=Invoke(v.document,"Range",Call,from,to);
      string expected=Normalize(current.text);
      Check((offset==0||Str(before,"Text")==expected.Substring(0,offset))&&
        Str(piece,"Text")==Normalize(p.selectText)&&Num(piece,"StoryType")==1,"invalid_selection");
      Validate(v,id,true);
      Check(Str(Invoke(v.document,"Range",Call,current.start,current.start+expected.Length),"Text")==expected&&
        Num(selection,"StoryType")==1,"text_changed");
      Connected();
      Invoke(selection,"SetRange",Call,from,to);
      Validate(v,id,false);
      selection=Prop(v.window,"Selection");
      Check(Num(selection,"StoryType")==1&&Num(selection,"Start")==from&&Num(selection,"End")==to&&
        Str(selection,"Text")==Normalize(p.selectText)&&
        Str(Invoke(v.document,"Range",Call,current.start,current.start+expected.Length),"Text")==expected,"selection_unverified");
    }
    static void Select(View v,Identity id,Parameters p,bool drag){
      Validate(v,id,true);
      bool reference=p.cell!=null;
      if(!reference)Check(p.width==v.id.w&&p.height==v.id.h,"office_view_changed");
      object start=reference?Cell(v,p.cell):AtPoint(v,p.x,p.y);
      object end=drag?(reference?Cell(v,p.toCell):AtPoint(v,p.toX,p.toY)):start;
      if(v.word){
        int a=Num(start,"Start"),b=Num(end,"Start");
        Check(!drag||a!=b,"invalid_coordinates");
        int lo=Math.Min(a,b),hi=Math.Max(a,b);
        object range=Invoke(v.document,"Range",Call,lo,hi);
        Validate(v,id,true);
        Invoke(range,"Select",Call);
        var selection=Prop(v.window,"Selection");
        if(drag)Invoke(selection,"StartIsActive",Set,a>b);
        Validate(v,id,false);
        selection=Prop(v.window,"Selection");
        Check(Num(selection,"Start")==lo&&Num(selection,"End")==hi&&(!drag||Flag(selection,"StartIsActive")==(a>b)),"selection_unverified");
      }else{
        string anchor=Str(start,"Address"),finish=Str(end,"Address");
        Check(!drag||anchor!=finish,"invalid_coordinates");
        var range=Prop(v.sheet,"Range",anchor,finish);
        var expected=Str(range,"Address");
        Validate(v,id,true);
        Invoke(range,"Select",Call);
        Validate(v,id,false);
        Check(Str(Prop(v.window,"Selection"),"Address")==expected,"selection_unverified");
        if(Str(Prop(v.window,"ActiveCell"),"Address")!=anchor)Invoke(start,"Activate",Call);
        Validate(v,id,false);
        Check(Str(Prop(v.window,"Selection"),"Address")==expected&&Str(Prop(v.window,"ActiveCell"),"Address")==anchor,
          "selection_unverified");
      }
    }
    public static bool Operate(Request req){
      var v=last;last=null;
      var p=req.options;
      if(!Known(req.identity))return false;
      bool write=req.action=="office_write";
      bool drag=req.action=="drag";
      bool scroll=req.action=="scroll";
      if(!write&&!drag&&!scroll&&(req.action!="click"||p.element_token!=null))return false;
      if(!write&&!drag&&p.officeKey==null&&p.cell==null)return false;
      Check(v!=null&&p.officeKey==v.key&&Same(v.id,req.identity),"office_view_changed");
      bool pane=scroll&&p.element_token==v.key+"/view";
      if(!write&&!pane&&p.cell==null&&!Inside(v,p.x,p.y)&&!drag)return false;
      Check(p.delivery_mode=="background","background_failed");
      try{
        if(write){
          Check(p.element_token==v.key,"invalid_control");
          Write(v,req.identity,p);
        }else if(drag&&p.selectText!=null)SelectWords(v,req.identity,p);
        else if(scroll)Scroll(v,req.identity,p);
        else Select(v,req.identity,p,drag);
        return true;
      }catch(InvalidOperationException){throw;}
      catch{throw new InvalidOperationException("office_unavailable");}
    }
  }
}
