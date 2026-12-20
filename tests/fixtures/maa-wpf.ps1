# Standalone synthetic WPF target behind its own shield. No external window handles.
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
  static HwndSource Window(int margin){
    var p=new HwndSourceParameters("Maa WPF "+Guid.NewGuid().ToString("N"),320+2*margin,220+2*margin);
    p.SetPosition(80-margin,80-margin);
    p.WindowStyle=0x00cf0000;
    p.ExtendedWindowStyle=0x08000080;
    return new HwndSource(p);
  }
  public static void Run(){
    using(var shield=Window(10))
    using(var window=Window(0)){
      var edit=new TextBox();
      shield.RootVisual=new Grid{Background=Brushes.Black};
      var panel=new Grid{Background=Brushes.White};
      panel.Children.Add(edit);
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
          Console.ReadLine();
          dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle,(Action)(()=>{
            Console.WriteLine(!activated&&edit.Text==""&&IsWindowEnabled(window.Handle)?"unchanged":"changed");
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
[WpfTarget]::Run()
