// Visible rows of standard UIA data grids. Avoid GetItem, Realize and
// ScrollIntoView: looking at a table must not change its viewport.
public static partial class StarportWindows {
  static partial class UiActions {
    const int Rows=30062,Cols=30063,RowIndex=30064,ColIndex=30065,RowSpan=30066,ColSpan=30067;
    static bool TableType(string provider,string role,string cls){
      return provider=="WPF"&&role=="DataGrid"&&cls=="DataGrid"||
        provider=="Qt"&&role=="Table"&&(cls=="QTableWidget"||cls=="QTableView");
    }
    public static bool TableToken(string token){return token!=null&&token.StartsWith("g2:",StringComparison.Ordinal);}
    sealed class TablePart {
      public IElement node;
      public double[] box;
      public int type,row,col;
      public bool selectable,selected;
      public string cls,rid;
      public string ReadName(){
        var text=node.GetCurrentPropertyValue(Name) as string;
        Check(TableString(text),"invalid_control");
        return text;
      }
    }
    sealed class TableRow {
      public int index;
      public TablePart target;
      public readonly List<TablePart> cells=new List<TablePart>();
      public Item item;
    }
    sealed class TableView {
      public Item table;
      public IElement grid;
      public string id;
      public List<TableRow> rows=new List<TableRow>();
      public bool qt;
      public double[] area;
      public int count,width,visits;
      public ICache cache;
      public Identity owner;
      public Stopwatch elapsed;
      // Fetch only geometry and state first. Use names only for the visible
      // header and complete rows, only when the user enabled reading.
      public IEnumerable<TablePart> ChildrenOf(IElement parent){
        var family=parent.BuildUpdatedCache(cache).GetCachedChildren();
        int size=family==null?0:family.Length();
        Check(size<=520,"invalid_control");
        for(int i=0;i<size;i++){
          Check(++visits<=800&&elapsed.ElapsedMilliseconds<2200,"uia_unavailable");
          var e=family.GetElement(i);
          Func<int,object> get=e.GetCachedPropertyValue;
          var b=get(Bounds) as double[];
          if(!Object.Equals(get(Offscreen),false)||b==null||b.Length!=4||!Array.TrueForAll(b,Finite)||
             b[2]<1||b[3]<1||b[0]<area[0]-1||b[1]<area[1]-1||
             b[0]+b[2]>area[0]+area[2]+1||b[1]+b[3]>area[1]+area[3]+1)continue;
          if(!Object.Equals(get(Pid),(int)owner.pid)||!Object.Equals(get(Password),false)||
             !Object.Equals(get(Enabled),true)||!Object.Equals(get(Source),table.provider))continue;
          var rid=get(Runtime) as int[];
          if(rid==null||rid.Length<2||rid.Length>64)continue;
          int type=(int)get(TypeId);
          bool cell=qt?type==50029:type==50025;
          if(cell&&(!Object.Equals(get(RowSpan),1)||!Object.Equals(get(ColSpan),1)||
             !(get(RowIndex) is int)||!(get(ColIndex) is int)))continue;
          yield return new TablePart{node=e,box=b,type=type,cls=get(Class) as string,rid=String.Join(".",rid),
            row=cell?(int)get(RowIndex):-1,col=cell?(int)get(ColIndex):-1,
            selectable=Object.Equals(get(Selectable),true)&&get(Selected) is bool,selected=Object.Equals(get(Selected),true)};
        }
      }
      public void Scan(){
        var heads=new List<TablePart>();
        var byIndex=new SortedDictionary<int,TableRow>();
        foreach(var part in ChildrenOf(grid)){
          if(qt){
            if(part.type==50034){heads.Add(part);continue;}
            if(part.type!=50029||part.row<0)continue;
            TableRow row;
            if(!byIndex.TryGetValue(part.row,out row))byIndex[part.row]=row=new TableRow{index=part.row};
            row.cells.Add(part);
          }else if(part.type==50034&&part.cls=="DataGridColumnHeadersPresenter"){
            foreach(var head in ChildrenOf(part.node))
              if(head.type==50035&&head.cls=="DataGridColumnHeader")heads.Add(head);
          }else if(part.type==50029&&part.cls=="DataGridRow"){
            var row=new TableRow{target=part};
            foreach(var cell in ChildrenOf(part.node))
              if(cell.type==50025&&cell.cls=="DataGridCell")row.cells.Add(cell);
            if(row.cells.Count==0)continue;
            row.index=row.cells[0].row;
            Check(!byIndex.ContainsKey(row.index),"invalid_control");
            byIndex[row.index]=row;
          }
        }
        int last=-1;
        double y=area[1];
        foreach(var pair in byIndex){
          var row=pair.Value;
          Check(row.index>=0&&row.index<count&&(last==-1||last+1==row.index)&&row.cells.Count==width,"invalid_control");
          row.cells.Sort((a,b)=>a.col.CompareTo(b.col));
          if(qt)row.target=row.cells[0];
          Check(row.target.box[1]>=y-1,"invalid_control");
          foreach(var cell in row.cells)Check(cell.row==row.index&&Math.Abs(row.cells[0].box[1]-cell.box[1])<=1&&
            (!qt&&row.target.selectable||cell.selectable),"invalid_control");
          rows.Add(row);
          last=row.index;y=row.target.box[1]+row.target.box[3];
        }
        Check(rows.Count>0&&rows.Count<=40,"invalid_control");
        heads.RemoveAll(h=>h.box[1]+h.box[3]>rows[0].cells[0].box[1]+1);
        heads.Sort((a,b)=>a.box[0].CompareTo(b.box[0]));
        Check(heads.Count==width,"invalid_control");
        var labels=new string[width];
        for(int j=0;j<width;j++){
          labels[j]=heads[j].ReadName();
          Check(!String.IsNullOrWhiteSpace(labels[j])&&Array.IndexOf(labels,labels[j])==j,"invalid_control");
        }
        var stamp=new StringBuilder(table.element_token);
        var selected=new StringBuilder();
        stamp.Append("|").Append(count).Append("|").Append(width);
        foreach(var row in rows){
          var columns=new string[width];
          bool choose=qt||!row.target.selectable;
          var fields=choose?new Choice[width]:null;
          for(int j=0;j<width;j++){
            var cell=row.cells[j];var b=cell.box;var h=heads[j].box;
            Check(cell.col==j&&Math.Abs(b[0]-h[0])<=2&&Math.Abs(b[2]-h[2])<=2&&
              (j==0||b[0]>=row.cells[j-1].box[0]+row.cells[j-1].box[2]-1),"invalid_control");
            var text=cell.ReadName();
            columns[j]=labels[j]+"="+text;
            if(choose)fields[j]=new Choice{optionIndex=j,label=labels[j],selected=cell.selected};
            selected.Append((choose?cell.selected:row.target.selected)?'1':'0');
            stamp.Append("|").Append(cell.rid).Append("|").Append(labels[j].Length).Append(":").Append(labels[j])
              .Append("|").Append(text.Length).Append(":").Append(text);
          }
          var detail=String.Join(" · ",columns);
          Check(detail.Length<=320,"invalid_control");
          var start=row.cells[0].box;var end=row.cells[width-1].box;
          var frame=new Frame{x=table.frame.x+(int)Math.Round(start[0]-area[0]),y=table.frame.y+(int)Math.Round(start[1]-area[1]),
            w=(int)Math.Round(end[0]+end[2]-start[0]),h=(int)Math.Round(start[3])};
          int n=row.index+1;
          row.item=new Item{role="ListItem",label="#"+n,provider=table.provider,enabled=true,is_read_only=true,frame=frame,
            report=new RowInfo{number=n,detail=detail,scope=choose?(qt?"cellOrRow":"cell"):"row"},options=fields,
            actions=new[]{choose?"choose":"select"},state=choose?GridSelection(fields):row.target.selected?"selected":"unselected"};
          stamp.Append("|").Append(n).Append("|").Append(row.target.rid).Append("|").Append(frame.x).Append(",").Append(frame.y)
            .Append(",").Append(frame.w).Append(",").Append(frame.h);
        }
        int first=rows[0].index;
        table.report=new RowInfo{first=first+1,last=last+1,total=count};
        table.role="List";
        if(qt&&count>rows.Count)table.vertical=new VerticalView("qt-grid/"+rows.Count,first,0,count-rows.Count);
        table.actions=table.vertical!=null?new[]{"scroll"}:new string[0];
        using(var sha=System.Security.Cryptography.SHA256.Create())
          id="g2:"+String.Join(".",grid.GetRuntimeId())+"|"+Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(stamp.ToString())));
        var current=id+"|"+selected+"|";
        table.element_token=current+"0";
        foreach(var row in rows)row.item.element_token=current+(row.index+1);
      }
    }
    static TableView ReadTable(Identity id,IClient client,IElement grid,Item table,Stopwatch timer){
      var view=new TableView{owner=id,grid=grid,table=table,elapsed=timer,qt=table.provider=="Qt",
        area=grid.GetCurrentPropertyValue(Bounds) as double[],cache=client.CreateCacheRequest()};
      Check(view.area!=null&&view.area.Length==4&&Array.TrueForAll(view.area,Finite)&&
        table.frame.x>=id.x&&table.frame.y>=id.y&&table.frame.x+table.frame.w<=id.x+id.w&&
        table.frame.y+table.frame.h<=id.y+id.h,"invalid_control");
      object height=grid.GetCurrentPropertyValue(Rows),width=grid.GetCurrentPropertyValue(Cols);
      Check(height is int&&width is int&&(int)height>=1&&(int)width>=2&&(int)width<=8&&
        (int)height<=(view.qt?500/(1+(int)width):480)&&!Fields.Sensitive(table.label+table.automation_id),"invalid_control");
      view.count=(int)height;view.width=(int)width;
      view.cache.SetTreeScope(3);view.cache.SetTreeFilter(client.ControlViewCondition());
      foreach(int key in new[]{Runtime,Bounds,TypeId,Class,Source,Enabled,Password,Pid,Offscreen,Selectable,Selected,
        RowIndex,ColIndex,RowSpan,ColSpan})view.cache.AddProperty(key);
      view.Scan();
      return view;
    }
    static TableView CurrentTable(Identity id,IClient client,string token){
      Check(Allowed(id)&&TableToken(token),"invalid_control");
      var rid=Array.ConvertAll(token.Split('|')[0].Substring(3).Split('.'),Int32.Parse);
      Check(rid.Length>1&&rid.Length<=64,"invalid_control");
      var root=client.ElementFromHandle(new IntPtr(id.hwnd));
      var scope=View(id,client,root,false);
      Check(scope!=null&&scope.document==null,"invalid_control");
      var match=scope.root.FindAll(4,client.CreatePropertyCondition(Runtime,rid));
      Check(match!=null&&match.Length()==1,"control_changed");
      var grid=match.GetElement(0);
      bool descend;
      var table=DescribeItem(id,client,scope,grid,client.ControlViewWalker(),false,out descend);
      Check(table!=null&&TableType(table.provider,table.role,grid.GetCurrentPropertyValue(Class) as string),"control_changed");
      var updated=ReadTable(id,client,grid,table,Stopwatch.StartNew());
      Check(client.GetAutoSetFocus()==0,"background_failed");
      Verify(id,true);
      return updated;
    }
    static bool TableAction(Identity id,Parameters p,string action,Action begin){
      Check(p.allowRead&&p.gesture==null,"invalid_control");
      var client=Client();
      var view=CurrentTable(id,client,p.element_token);
      if(action=="click"){
        var row=view.rows.Find(x=>x.item.element_token==p.element_token);
        Check(row!=null,"control_changed");
        var column=ColumnIndex(row.item,p);
        var target=column<0?row.target:row.cells[column];
        var selection=Pattern<ISelect>(target.node,10010);
        Check((selection.Selected()!=0)==target.selected,"control_changed");
        begin();
        selection.Select();
        Check(Applied(()=>selection.Selected()!=0),"action_unverified");
        var next=CurrentTable(id,client,p.element_token);
        Check(next.id==view.id&&next.rows.Exists(r=>r.index==row.index&&ColumnSelected(r.item,column))&&
          !next.rows.Exists(r=>r.index!=row.index&&r.item.state!="unselected"),"action_unverified");
        return true;
      }
      Check(action=="scroll"&&p.axis!="x"&&view.table.vertical!=null,"invalid_control");
      Check(p.element_token==view.table.element_token&&p.verticalStamp==view.table.vertical.stamp,"control_changed");
      var before=view.table.report;
      Check(p.steps<0?before.last<view.count:before.first>1,"scroll_at_limit");
      var frame=view.table.frame;
      if(view.qt){
        begin();
        Scroll(id,new IntPtr(id.hwnd),frame.x-id.x+frame.w/2,frame.y-id.y+frame.h/2,p.steps,false);
      }else{
        var scroll=Pattern<IScroll>(view.grid,10004);
        begin();
        int amount=(int)(p.steps<0?ScrollAmount.SmallIncrement:ScrollAmount.SmallDecrement);
        for(int i=0;i<Math.Abs(p.steps);i++){
          CheckTarget(id,new IntPtr(id.hwnd));scroll.Scroll((int)ScrollAmount.NoAmount,amount);
        }
      }
      var after=CurrentTable(id,client,p.element_token).table.report;
      Check(after.total==before.total&&(p.steps<0?after.first>before.first:after.first<before.first),"scroll_unverified");
      return true;
    }
  }
  static int ColumnIndex(Item item,Parameters p){
    if(item.options==null){Check(!p.optionIndex.HasValue,"invalid_control");return -1;}
    int col=p.optionIndex??-1;
    Check(col>=0&&col<item.options.Length&&item.options[col].optionIndex==col,"invalid_option");
    return col;
  }
  static string GridSelection(Choice[] cells){
    if(!Array.Exists(cells,c=>c.selected))return "unselected";
    return Array.TrueForAll(cells,c=>c.selected)?"selected":"partial";
  }
  static bool ColumnSelected(Item row,int col){
    return col<0?row.state=="selected":
      row.options!=null&&col<row.options.Length&&row.options[col].selected&&
      (row.state=="selected"||Array.TrueForAll(row.options,c=>!c.selected||c.optionIndex==col));
  }
  static bool TableString(string value){
    return value!=null&&value.Length<=96&&!Fields.Sensitive(value)&&
      !System.Text.RegularExpressions.Regex.IsMatch(value,@"[\x00-\x1f\x7f]");
  }
  // The classic WinForms DataGridView exposes a client table through MSAA,
  // not the GridPattern on UIA. The header row and each ordinary row have
  // accessible children. Never request a row's combined value: it may also
  // contain cells outside the visible viewport.
  static partial class NativeItems {
    static bool FormsWindow(IntPtr h){
      return h!=IntPtr.Zero&&WindowName(h,true).StartsWith("WindowsForms10.Window.",StringComparison.OrdinalIgnoreCase);
    }
    static Accessibility.IAccessible GridClient(Identity id,IntPtr h){
      CheckTarget(id,h);
      if(!FormsWindow(h)||!IsWindowEnabled(h)||(Style(h)&0x400000)!=0)return null;
      var guid=typeof(Accessibility.IAccessible).GUID;
      Accessibility.IAccessible table;
      if(AccessibleObjectFromWindow(h,0xfffffffc,ref guid,out table)!=0||table==null||
        !Object.Equals(table.get_accRole(0),24))return null;
      return table;
    }
    static Frame Area(Accessibility.IAccessible node){
      int x,y,w,h;
      node.accLocation(out x,out y,out w,out h,0);
      Check(w>0&&h>0&&w<65536&&h<65536&&x>=-1000000&&x<=1000000&&y>=-1000000&&y<=1000000,"invalid_control");
      return new Frame{x=x,y=y,w=w,h=h};
    }
    static Accessibility.IAccessible Part(Accessibility.IAccessible parent,int index,int role){
      var item=parent.get_accChild(index) as Accessibility.IAccessible;
      int flags;
      Check(item!=null&&Object.Equals(item.get_accRole(0),role)&&Safe(item,0,out flags),"invalid_control");
      return item;
    }
    sealed class GridPanel {
      public Item list;
      public List<Item> rows=new List<Item>();
      public int chosen;
      public string key;
      public Accessibility.IAccessible client;
    }
    static GridPanel PanelRows(Identity id,IntPtr h,Accessibility.IAccessible table,Stopwatch clock,int budget){
      int flags;
      var bounds=new Rect();
      Check(table!=null&&Safe(table,0,out flags)&&GetWindowRect(h,out bounds),"invalid_control");
      var b=Area(table);
      Check(b.x==bounds.left&&b.y==bounds.top&&b.x+b.w==bounds.right&&b.y+b.h==bounds.bottom,"invalid_control");
      var name=table.get_accName(0)??"";
      Check(!Fields.Sensitive(name)&&name.Length<=160,"invalid_control");
      int children=table.accChildCount;
      Check(children>=2&&children<=162,"invalid_control");
      var head=Part(table,1,28);
      var top=Area(head);
      Check(top.x>=b.x&&top.x+top.w<=b.x+b.w&&top.y>=b.y&&top.y+top.h<b.y+b.h,"invalid_control");
      int columns=head.accChildCount;
      Check(columns>=3&&columns<=9,"invalid_control");
      var labels=new string[columns];
      var headers=new Frame[columns];
      for(int i=0;i<columns;i++){
        var title=Part(head,i+1,25);
        var cell=headers[i]=Area(title);
        Check(cell.y==top.y&&cell.h==top.h&&cell.x>=top.x&&cell.x+cell.w<=top.x+top.w&&
          (i==0||cell.x>=headers[i-1].x+headers[i-1].w),"invalid_control");
        if(i>0){
          var label=title.get_accName(0);
          Check(TableString(label)&&!String.IsNullOrWhiteSpace(label)&&Array.IndexOf(labels,label)<0,"invalid_control");
          labels[i]=label;
        }
      }
      int count=children-1;
      var tail=table.get_accChild(children) as Accessibility.IAccessible;
      Check(tail!=null,"invalid_control");
      if(Object.Equals(tail.get_accRole(0),3)){
        var bar=Area(tail);
        Check(bar.h>bar.w&&bar.x>=top.x+top.w,"invalid_control");
        count--;
      }
      var result=new GridPanel{client=table};
      var state=new StringBuilder();
      state.Append(GetDlgCtrlID(h)).Append("|").Append(count).Append("|").Append(name.Length).Append(":").Append(name)
        .Append("|").Append(b.x).Append(",").Append(b.y).Append(",").Append(b.w).Append(",").Append(b.h);
      int first=0,last=0,end=top.y+top.h;
      var marked=new StringBuilder();
      for(int number=1;number<=count;number++){
        Check(clock.ElapsedMilliseconds<budget,"uia_unavailable");
        var row=table.get_accChild(number+1) as Accessibility.IAccessible;
        Check(row!=null&&Object.Equals(row.get_accRole(0),28),"invalid_control");
        object bits=row.get_accState(0);
        Check(bits is int&&((int)bits&0x20008001)==0,"invalid_control");
        bool selected=((int)bits&2)!=0;
        if(selected){Check(result.chosen==0,"invalid_control");result.chosen=number;}
        if(((int)bits&0x10000)!=0)continue;
        var frame=Area(row);
        if(frame.y<top.y+top.h||frame.y+frame.h>b.y+b.h)continue;
        Check(((int)bits&0x200000)!=0&&row.accChildCount==columns&&frame.x==top.x&&frame.w==top.w&&
          (last==0||last+1==number)&&frame.y>=end&&result.rows.Count<40,"invalid_control");
        if(first==0)first=number;
        last=number;end=frame.y+frame.h;
        var values=new string[columns-1];
        var fields=new Choice[columns-1];
        state.Append("|").Append(number).Append(",").Append(frame.y).Append(",").Append(frame.h);
        for(int i=0;i<columns;i++){
          var cell=Part(row,i+1,i==0?26:29);
          var box=Area(cell);
          Check(box.x==headers[i].x&&box.w==headers[i].w&&box.y==frame.y&&box.h==frame.h,"invalid_control");
          if(i==0)continue;
          Check(cell.accChildCount==0,"invalid_control");
          var text=cell.get_accValue(0);
          Check(TableString(text),"invalid_control");
          values[i-1]=labels[i]+"="+text;
          int cellFlags;
          Check(Safe(cell,0,out cellFlags)&&(cellFlags&0x200000)!=0,"invalid_control");
          bool on=(cellFlags&2)!=0;
          fields[i-1]=new Choice{optionIndex=i-1,label=labels[i],selected=on};
          marked.Append(on?'1':'0');
          state.Append("|").Append(labels[i].Length).Append(":").Append(labels[i])
            .Append("|").Append(text.Length).Append(":").Append(text);
        }
        var detail=String.Join(" · ",values);
        Check(detail.Length<=320,"invalid_control");
        result.rows.Add(new Item{role="ListItem",label="#"+number,enabled=true,is_read_only=true,frame=frame,provider="MSAA",
          state=GridSelection(fields),actions=new[]{"choose"},options=fields,
          report=new RowInfo{number=number,detail=detail,scope="cellOrRow"}});
      }
      CheckTarget(id,h);
      Check(first>0&&table.accChildCount==children&&(table.get_accName(0)??"")==name,"control_changed");
      result.key=Prefix+h.ToInt64()+"/grid/"+Digest(state.ToString());
      string stamp=result.key+"|"+result.chosen+"|"+marked+"|";
      int page=result.rows.Count;
      result.list=new Item{role="List",label=name,enabled=true,is_read_only=true,provider="MSAA",frame=b,
        report=new RowInfo{first=first,last=last,total=count},element_token=stamp+"0",
        actions=count>page?new[]{"scroll"}:new string[0],
        vertical=count>page?new VerticalView("forms-grid/"+page,first-1,0,count-page):null};
      foreach(var row in result.rows)row.element_token=stamp+row.report.number;
      return result;
    }
    public static bool AddPanel(Identity id,IntPtr h,bool tableHint,List<Item> output,Stopwatch clock,int limit,int capacity,bool read){
      if(!id.klass.StartsWith("WindowsForms10.",StringComparison.OrdinalIgnoreCase))return false;
      if(h==IntPtr.Zero||h.ToInt64()==id.hwnd||!FormsWindow(h))return tableHint;
      bool found=tableHint;
      try{
        var table=GridClient(id,h);
        if(table==null)return found;
        found=true;
        if(read){
          var result=PanelRows(id,h,table,clock,limit);
          if(output.Count+result.rows.Count+1>capacity)return true;
          output.Add(result.list);output.AddRange(result.rows);
        }
        return true;
      }catch(COMException){return found;}
       catch(ArgumentException){return found;}
       catch(InvalidOperationException){return found;}
    }
    static bool PanelAction(Identity id,IntPtr h,Parameters p,string action){
      Check(p.allowRead&&p.gesture==null&&p.axis!="x","invalid_control");
      var view=PanelRows(id,h,GridClient(id,h),Stopwatch.StartNew(),2400);
      if(action=="scroll"){
        var before=view.list.report;
        Check(p.element_token==view.list.element_token&&view.list.vertical!=null&&
          p.verticalStamp==view.list.vertical.stamp,"control_changed");
        Check(p.steps<0?before.last<before.total:before.first>1,"scroll_at_limit");
        var frame=view.list.frame;
        Scroll(id,h,frame.x-id.x+frame.w/2,frame.y-id.y+frame.h/2,p.steps,false);
        var after=PanelRows(id,h,GridClient(id,h),Stopwatch.StartNew(),2400);
        var now=after.list.report;
        Check(now.total==before.total&&after.chosen==view.chosen&&
          (p.steps<0?now.first>before.first:now.first<before.first),"scroll_unverified");
      }else{
        var row=view.rows.Find(v=>v.element_token==p.element_token);
        Check(action=="click"&&row!=null,"control_changed");
        int column=ColumnIndex(row,p);
        var target=Part(Part(view.client,row.report.number+1,28),column+2,29);
        CheckTarget(id,h);
        target.accSelect(2,0); // TAKESELECTION only, never TAKEFOCUS
        var after=PanelRows(id,h,GridClient(id,h),Stopwatch.StartNew(),2400);
        Check(after.key==view.key&&after.rows.Exists(x=>x.report.number==row.report.number&&ColumnSelected(x,column))&&
          !after.rows.Exists(x=>x.report.number!=row.report.number&&x.state!="unselected"),"action_unverified");
      }
      return true;
    }
  }
}
