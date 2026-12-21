# Standalone synthetic WPF target behind its own shield. No external window handles.
param([switch]$Table,[switch]$SlowWrite)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationCore,PresentationFramework,WindowsBase
$refs=@('System.dll','System.Core.dll','System.Xaml.dll',[Windows.Window].Assembly.Location,
  [Windows.Media.Visual].Assembly.Location,[Windows.Point].Assembly.Location)
Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
public static class WpfTarget {
  [DllImport("user32")] static extern bool SetWindowPos(IntPtr w,IntPtr after,int x,int y,int width,int height,int flags);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr w);
  delegate void WinEvent(IntPtr hook,uint id,IntPtr w,int obj,int child,uint thread,uint time);
  [DllImport("user32")] static extern IntPtr SetWinEventHook(uint a,uint b,IntPtr mod,WinEvent cb,uint pid,uint tid,uint flags);
  [DllImport("user32")] static extern bool UnhookWinEvent(IntPtr hook);
  public class Record {
    public string Code {get;set;}
    public string Place {get;set;}
    public string Status {get;set;}
  }
  static HwndSource Window(int margin,bool table){
    var p=new HwndSourceParameters("Maa WPF "+Guid.NewGuid().ToString("N"),(table?760:320)+2*margin,(table?435:220)+2*margin);
    p.SetPosition(80-margin,80-margin);
    p.WindowStyle=0x00cf0000;
    p.ExtendedWindowStyle=0x08000080;
    return new HwndSource(p);
  }
  public static void Run(bool table,bool slowWrite){
    using(var shield=Window(10,table))
    using(var window=Window(0,table)){
      var edit=new TextBox{Height=26,VerticalAlignment=System.Windows.VerticalAlignment.Top};
      int changes=0;
      edit.TextChanged+=(sender,args)=>{
        changes++;
        if(slowWrite)Thread.Sleep(5400);
      };
      var original=String.Join("\r\n",Array.ConvertAll(new int[120],i=>"Demo log line 0042."));
      var log=new TextBox{Margin=new System.Windows.Thickness(0,28,0,0),
        IsReadOnly=true,AcceptsReturn=true,VerticalScrollBarVisibility=ScrollBarVisibility.Visible,Text=original};
      shield.RootVisual=new Grid{Background=Brushes.Black};
      var panel=new Grid{Background=Brushes.White};
      DataGrid orders=null;
      var records=new Record[48];
      if(table){
        for(int i=0;i<records.Length;i++)records[i]=new Record{Code="Same",Place="Harbor "+i,Status="open"};
        orders=new DataGrid{ItemsSource=records,AutoGenerateColumns=true,IsReadOnly=true,CanUserAddRows=false,
          Margin=new System.Windows.Thickness(8),ColumnWidth=new DataGridLength(88),
          SelectionUnit=DataGridSelectionUnit.Cell,SelectionMode=DataGridSelectionMode.Single};
        panel.Children.Add(orders);
      }else{
        panel.Children.Add(edit);
        panel.Children.Add(log);
      }
      window.RootVisual=panel;
      var dispatcher=Dispatcher.CurrentDispatcher;
      bool activated=false;
      WinEvent observe=(h,id,w,obj,child,thread,time)=>{if(w==window.Handle||w==shield.Handle)activated=true;};
      IntPtr hook=SetWinEventHook(3,3,IntPtr.Zero,observe,0,0,0);
      if(hook==IntPtr.Zero)throw new Exception("foreground hook");
      try{
        foreach(var item in new[]{shield,window})
          if(!SetWindowPos(item.Handle,new IntPtr(1),0,0,0,0,0x53))throw new Exception("placement");
        dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle,(Action)(()=>{
          Console.WriteLine(window.Handle.ToInt64());
          Console.Out.Flush();
        }));
        new Thread(()=>{
          if(table&&Console.ReadLine()=="change"){
            dispatcher.Invoke((Action)(()=>{
              if(orders.SelectedCells.Count!=0)throw new Exception("unexpected selection");
              records[2].Status="done";orders.Items.Refresh();
              dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle,(Action)(()=>{
                Console.WriteLine("changed");Console.Out.Flush();
              }));
            }));
            Console.ReadLine();
          }else if(!table)Console.ReadLine();
          dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle,(Action)(()=>{
            bool ok=table?orders.SelectedCells.Count==1&&orders.SelectedCells[0].Item==records[2]&&
              orders.SelectedCells[0].Column.DisplayIndex==2&&records[2].Status=="done"&&!orders.IsKeyboardFocusWithin:
              log.Text==original&&log.VerticalOffset==0&&changes==1&&edit.Text=="Maa 0042";
            Console.WriteLine(!activated&&ok&&IsWindowEnabled(window.Handle)?"verified":"failed");
            Console.Out.Flush();
            dispatcher.BeginInvokeShutdown(DispatcherPriority.Normal);
          }));
        }){IsBackground=true}.Start();
        Dispatcher.Run();
      }finally{UnhookWinEvent(hook);GC.KeepAlive(observe);}
    }
  }
}
'@
[WpfTarget]::Run([bool]$Table,[bool]$SlowWrite)
