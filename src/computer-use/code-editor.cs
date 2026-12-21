// The Windows Scintilla control can retain a live document even when its
// parent collapses it to 0 x 0 on minimization. Use its documented numerical
// messages. Only WM_GETTEXT crosses the process boundary with a string buffer.
public static partial class StarportWindows {
  static class CodeEditor {
    [DllImport("user32")] static extern bool EnumChildWindows(IntPtr root,Callback callback,IntPtr data);
    [DllImport("user32")] static extern bool IsWindowUnicode(IntPtr h);
    const uint Length=2006,Pos=2008,Anchor=2009,UndoEnabled=2019,Eol=2030,CancelCompletion=2101,Completing=2102,
      EncodingId=2137,ReadOnly=2140,First=2152,LineCount=2154,Select=2160,ScrollLines=2168,
      Overtype=2187,CallTip=2202,NewLine=2329,Document=2357,SelectionMode=2423,
      Selections=2570,CaretSpace=2581,AnchorSpace=2583;
    static readonly string[] KeyNames={"ArrowDown","ArrowUp","ArrowLeft","ArrowRight","Home","End"};
    static readonly uint[] KeyMessages={2300,2302,2304,2306,2312,2314};
    static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
    const string Prefix="sci3:";
    public static bool Token(string value){return value!=null&&value.StartsWith(Prefix,StringComparison.Ordinal);}
    static IntPtr Message(IntPtr child,uint message,int a=0,int b=0){
      IntPtr result;
      Check(SendScalar(child,message,new IntPtr(a),new IntPtr(b),0x22,500,out result)!=IntPtr.Zero,"background_failed");
      return result;
    }
    static int Query(IntPtr child,uint message,int a=0,int b=0){return Message(child,message,a,b).ToInt32();}
    static IntPtr Single(Identity window,string authorized){
      IntPtr root=new IntPtr(window.hwnd);
      // A split editor can keep its collapsed output pane WS_VISIBLE. Select
      // only an unambiguous pane. A single minimized pane may itself be 0 x 0.
      int count=0;
      var panes=new List<IntPtr>();
      bool safe=true;
      IntPtr found=IntPtr.Zero;
      var name=new StringBuilder(16);
      EnumChildWindows(root,delegate(IntPtr h,IntPtr unused){
        if(++count>512){safe=false;return false;}
        if(GetClassName(h,name,name.Capacity)!=9||name.ToString()!="Scintilla"||!IsWindowVisible(h))return true;
        Rect r;
        if(!GetClientRect(h,out r)){safe=false;return false;}
        if(panes.Count==12){safe=false;return false;}
        panes.Add(h);
        if(r.right<=0||r.bottom<=0)return true;
        if(found!=IntPtr.Zero){safe=false;return false;}
        found=h;
        return true;
      },IntPtr.Zero);
      if(safe&&found==IntPtr.Zero&&IsIconic(root)){
        // An edit may cause layout of the entire minimized window to collapse.
        // Reacquire only the original pane AND document, never by pane order.
        if(panes.Count==1)found=panes[0];
        else if(Token(authorized))foreach(var h in panes){
          uint pid;
          if(GetWindowThreadProcessId(h,out pid)==0||pid!=window.pid)continue;
          var document=Message(h,Document);
          if(document!=IntPtr.Zero&&Fingerprint(h,document)==authorized){found=h;break;}
        }
      }
      return safe&&found!=IntPtr.Zero&&IsWindowEnabled(found)&&IsWindowUnicode(found)?found:IntPtr.Zero;
    }
    static bool DirtyTitle(string before,string after){
      if(String.IsNullOrEmpty(before)||before.Length>=510||before[0]=='*')return false;
      int i=before.LastIndexOf(" - ",StringComparison.Ordinal);
      return after=="*"+before||(i>0&&after==before.Substring(0,i)+" * "+before.Substring(i+3));
    }
    // Treat the provider's document handle as an opaque identity. No memory
    // read or write. Do not export the raw handle or use it as an argument.
    static string Fingerprint(IntPtr child,IntPtr document){
      var bytes=Encoding.ASCII.GetBytes(child.ToInt64().ToString("X")+":"+document.ToInt64().ToString("X"));
      using(var hash=System.Security.Cryptography.SHA256.Create())
        return Prefix+Convert.ToBase64String(hash.ComputeHash(bytes));
    }
    public static string Identify(Identity id,string authorized){
      var h=Single(id,authorized);
      if(h==IntPtr.Zero)return null;
      CheckTarget(id,h);
      if(Query(h,EncodingId)!=65001)return null;
      var doc=Message(h,Document);
      return doc==IntPtr.Zero?null:Fingerprint(h,doc);
    }
    sealed class View {
      public IntPtr h;
      public Identity window;
      IntPtr doc;
      public View(Identity id,string token){
        Check(Token(token)&&token==id.documentId,"window_changed");
        window=id;
        h=Single(id,token);
        CheckTarget(id,h);
        doc=Message(h,Document);
        Check(doc!=IntPtr.Zero&&Fingerprint(h,doc)==token,"window_changed");
        Guard();
      }
      public void Guard(bool writing=false){
        Connected();
        IntPtr root=new IntPtr(window.hwnd);
        Check(GetForegroundWindow()!=root&&IsWindowEnabled(root)&&Single(window,window.documentId)==h,"window_changed");
        Check(doc==Message(h,Document)&&Query(h,EncodingId)==65001,"window_changed");
        if(writing){
          string title=WindowName(root,false);
          if(DirtyTitle(window.title,title))window.title=title;
        }
        CheckTarget(window,h);
      }
      public void Plain(){
        Check(Query(h,SelectionMode)==0&&Query(h,Selections)==1&&Query(h,CaretSpace)==0&&Query(h,AnchorSpace)==0&&
          Query(h,Completing)==0&&Query(h,CallTip)==0,"invalid_control");
      }
      public bool MayWrite(){
        return Query(h,ReadOnly)==0&&Query(h,Overtype)==0&&Query(h,UndoEnabled)==1&&!Fields.Sensitive(window.title);
      }
      public string Value(){return ReadValue(false);}
      public string ReadValue(bool paging){
        Check(!Fields.Sensitive(window.title),"invalid_control");
        int bytes=Query(h,Length);
        int capacity=paging?65536:3600;
        Check(bytes>=0&&bytes<=(paging?196608:5400)&&Query(h,14)<=capacity,"invalid_control");
        IntPtr result;
        var text=new StringBuilder(capacity+2);
        Check(SendMessageTimeout(h,13,new IntPtr(text.Capacity),text,0x22,500,out result)!=IntPtr.Zero,"invalid_control");
        string value=text.ToString();
        Check(Utf8.GetByteCount(value)==bytes&&Query(h,Length)==bytes&&Query(h,14)==value.Length&&
          (paging?value.Length<=capacity:Normalize(value).Length<=1800)&&value.IndexOf('\0')<0,"invalid_control");
        return value;
      }
      public Item Describe(){
        bool write=MayWrite()&&Query(h,Length)<=5400;
        var actions=new List<string>{"scroll"};
        if(write)actions.Add("set_value");
        return new Item{provider="Scintilla",role="Edit",label="Scintilla",automation_id="Scintilla",
          enabled=true,handle=h,element_token=window.documentId,is_password=false,
          is_read_only=!write,text_range=true,keys=KeyNames,actions=actions.ToArray(),
          state="firstDisplayLine:"+Query(h,First)};
      }
      public void Range(string current,int start,int end){
        Guard();Plain();
        Check(Value()==current,"text_changed");
        Message(h,Select,start,end);
        Guard();Plain();
        Check(Query(h,Anchor)==start&&Query(h,Pos)==end&&Value()==current,"action_unverified");
      }
      public void Write(Parameters p){
        Check(MayWrite(),"invalid_control");
        string before=Value(),expected=NextText(p,before,p.value);
        string incoming=Normalize(p.value);
        Check(incoming.IndexOf('\t')<0&&incoming.Length<=64&&Utf8.GetByteCount(incoming)>0,"invalid_write");
        int from=0,to=before.Length;
        if(p.editMode=="append")from=to;
        if(p.editMode=="patch"){
          int offset=PatchIndex(p,Normalize(before));
          from=Raw(before,offset);to=Raw(before,offset+Normalize(p.match).Length);
        }
        string left=before.Substring(0,from),right=before.Substring(to);
        int start=Utf8.GetByteCount(left),end=Utf8.GetByteCount(before.Substring(0,to));
        int eol=Query(h,Eol);
        Check(eol>=0&&eol<=2,"invalid_control");
        string newline=eol==0?"\r\n":eol==1?"\r":"\n";
        Check(Query(h,0x109,65535,1)!=0,"invalid_control");
        Range(before,start,end);
        // WM_SETTEXT and EM_REPLACESEL can interpret UTF-16 as legacy bytes.
        // Keep the real keyboard, global clipboard and input queues untouched.
        try{
          for(int k=0;k<incoming.Length;k++){
            Guard(k>0);Plain();
            Check(MayWrite()&&Query(h,Eol)==eol&&Value()==before&&Query(h,Anchor)==start&&Query(h,Pos)==end,"write_unverified");
            char c=incoming[k];
            if(c=='\r'){
              Message(h,NewLine);left+=newline;
            }else{
              // Deliver a whole scalar value. Never leave a pending high
              // surrogate in the editor if a request is cancelled mid-input.
              int cp=Char.ConvertToUtf32(incoming,k);
              Message(h,0x109,cp,1);
              left+=Char.ConvertFromUtf32(cp);
              if(cp>65535)k++;
            }
            before=left+right;
            start=end=Utf8.GetByteCount(left);
            // A prefix just typed can open the control's own completion list.
            // It must not accept a suggestion on the next line break. Never
            // cancel an existing menu; Plain() required none before this input.
            if(Query(h,Completing)!=0){
              Guard(true);
              Check(Value()==before&&Query(h,Anchor)==start&&Query(h,Pos)==end,"write_unverified");
              Message(h,CancelCompletion);
              Check(Query(h,Completing)==0,"write_unverified");
            }
          }
          Guard(true);
          Check(Normalize(Value())==expected&&Query(h,Anchor)==start&&Query(h,Pos)==end,"write_unverified");
        }catch(InvalidOperationException e){
          if(e.Message=="window_changed")throw;
          throw new InvalidOperationException("write_unverified");
        }
      }
    }
    // The MCP API uses normalized line breaks and UTF-16. Scintilla positions
    // are UTF-8 bytes in the original file, including both halves of CRLF.
    static int Raw(string value,int pos){
      int i=0;
      for(;pos>0;pos--){
        Check(i<value.Length,"invalid_selection");
        if(value[i++]=='\r'&&i<value.Length&&value[i]=='\n')i++;
      }
      return i;
    }
    public static Item Inspect(Identity id,Fields fields){
      var view=new View(id,id.documentId);
      var item=view.Describe();
      if(fields!=null&&!Fields.Sensitive(id.title)){
        fields.Plan(new[]{item});
        fields.Add(item,view.Value,true);
        fields.Reader(item,()=>view.ReadValue(true));
      }
      view.Guard();
      return item;
    }
    public static KeyValuePair<Item,string> Read(Identity id,string token){
      var view=new View(id,token);
      var item=view.Describe();
      Check(!item.is_read_only,"invalid_control");
      string value=view.Value();
      view.Guard();
      return new KeyValuePair<Item,string>(item,value);
    }
    public static void Apply(Identity id,Parameters p,string action){
      var view=new View(id,p.element_token);
      IntPtr h=view.h;
      Check(p.gesture==null&&p.via==null&&!p.optionIndex.HasValue&&!p.rangeValue.HasValue,"invalid_control");
      if(action=="set_value"){view.Write(p);return;}
      if(action=="drag"&&p.selectText!=null){
        string raw=view.Value();
        int pos=SpanIndex(p,raw);
        int start=Raw(raw,pos),end=Raw(raw,pos+Normalize(p.selectText).Length);
        view.Range(raw,Utf8.GetByteCount(raw.Substring(0,start)),Utf8.GetByteCount(raw.Substring(0,end)));
        return;
      }
      if(action=="scroll"){
        Check(p.axis!="x"&&p.steps>=-10&&p.steps<=10&&p.steps!=0,"invalid_control");
        int first=Query(h,First);
        view.Guard();
        Message(h,ScrollLines,0,-3*p.steps);
        view.Guard();
        int next=Query(h,First);
        Check(p.steps<0?next>first:next<first,"action_unverified");
        return;
      }
      Check(action=="press_key","invalid_control");
      int k=Array.IndexOf(KeyNames,p.key);
      Check(k>=0,"invalid_control");
      view.Plain();
      int caret=Query(h,Pos),anchor=Query(h,Anchor),bytes=Query(h,Length);
      view.Guard();
      Message(h,KeyMessages[k]);
      view.Guard();
      int now=Query(h,Pos);
      Check(Query(h,Length)==bytes&&Query(h,Anchor)==now&&(now!=caret||anchor!=caret),"action_unverified");
    }
  }
}
