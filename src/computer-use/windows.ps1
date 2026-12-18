param([string]$Archive,[string]$Destination)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if ($Archive) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $package=[IO.Compression.ZipFile]::OpenRead($Archive)
  try {
    foreach ($name in @('cua-driver.exe','cua-driver-uia.exe')) {
      $entries=@($package.Entries | Where-Object { $_.FullName -ceq $name })
      if ($entries.Length -ne 1) { throw 'Invalid driver archive' }
      $entry=$entries[0]
      $mode=($entry.ExternalAttributes -shr 16) -band 0xf000
      if (($mode -ne 0 -and $mode -ne 0x8000) -or ($entry.ExternalAttributes -band 0x410) -or $entry.Length -gt 55000000) {
        throw 'Invalid driver file attributes'
      }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,[IO.Path]::Combine($Destination,$name),$false)
    }
  } finally {$package.Dispose()}
  exit
}
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class StarportWindows {
  [StructLayout(LayoutKind.Sequential)] public struct Rect {public int left,top,right,bottom;}
  [StructLayout(LayoutKind.Sequential)] public struct Point {public int x,y;}
  delegate bool Callback(IntPtr window,IntPtr unused);
  [DllImport("user32")] static extern bool EnumWindows(Callback callback,IntPtr value);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32")] static extern bool EnableWindow(IntPtr window,bool enabled);
  [DllImport("user32",EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr window,int index);
  [DllImport("user32",EntryPoint="SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr window,int index,IntPtr value);
  [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr window,uint flag);
  [DllImport("user32")] static extern IntPtr GetWindow(IntPtr window,uint command);
  [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr window,int id);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr window,out Rect rect);
  [DllImport("user32",CharSet=CharSet.Unicode,SetLastError=true)]
  static extern IntPtr SendMessageTimeout(IntPtr window,uint msg,IntPtr count,StringBuilder text,uint flags,uint timeout,out IntPtr result);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window,StringBuilder text,int size);
  [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,StringBuilder text,int size);
  [DllImport("user32")] static extern bool GetClientRect(IntPtr window,out Rect rect);
  [DllImport("user32")] static extern bool ClientToScreen(IntPtr window,ref Point point);
  [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr window,int attr,out int value,int size);
  [DllImport("kernel32")] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
  [DllImport("advapi32")] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
  [DllImport("advapi32")] static extern bool GetTokenInformation(IntPtr token,int cls,IntPtr buffer,int bytes,out int used);
  [DllImport("advapi32")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32")] static extern IntPtr GetSidSubAuthority(IntPtr sid,int index);
  [DllImport("kernel32")] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
  [DllImport("kernel32")] static extern bool SetInformationJobObject(IntPtr job,int type,IntPtr info,uint size);
  [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr job,uint exitCode);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  static IntPtr job;
  static StarportWindows(){SetProcessDpiAwarenessContext(new IntPtr(-4));}

  public class Identity {
    public long hwnd;public uint pid;
    public string created,klass,name,title,documentId;
    public bool enabled,owned;
    public int x,y,w,h;
    public long extendedStyle;
  }
  static bool NormalIntegrity(uint pid){
    var process=OpenProcess(0x1000,false,pid);
    if(process==IntPtr.Zero)return false;
    IntPtr token=IntPtr.Zero,buffer=IntPtr.Zero;
    try{
      if(!OpenProcessToken(process,8,out token))return false;
      int size;
      GetTokenInformation(token,25,IntPtr.Zero,0,out size);
      if(size<=0||size>4096)return false;
      buffer=Marshal.AllocHGlobal(size);
      if(!GetTokenInformation(token,25,buffer,size,out size))return false;
      var sid=Marshal.ReadIntPtr(buffer);
      var count=Marshal.ReadByte(GetSidSubAuthorityCount(sid));
      var level=Marshal.ReadInt32(GetSidSubAuthority(sid,count-1));
      return level>=0x1000&&level<0x3000;
    }finally{
      if(buffer!=IntPtr.Zero)Marshal.FreeHGlobal(buffer);
      if(token!=IntPtr.Zero)CloseHandle(token);
      CloseHandle(process);
    }
  }
  static string WindowName(IntPtr window,bool klass){
    var value=new StringBuilder(512);
    if(klass)GetClassName(window,value,value.Capacity);else GetWindowText(window,value,value.Capacity);
    return value.ToString();
  }
  public static Identity Read(long value,bool findOwned){
    var window=new IntPtr(value);
    if(window==IntPtr.Zero||!IsWindowVisible(window)||IsIconic(window)||
      GetAncestor(window,2)!=window||GetWindow(window,4)!=IntPtr.Zero)return null;
    int cloaked;
    if(DwmGetWindowAttribute(window,14,out cloaked,4)!=0||cloaked!=0)return null;
    uint pid;
    if(GetWindowThreadProcessId(window,out pid)==0||!NormalIntegrity(pid))return null;
    try{
      using(var process=Process.GetProcessById((int)pid)){
        string name=process.ProcessName.ToLowerInvariant();
        string klass=WindowName(window,true),title=WindowName(window,false);
        if(String.IsNullOrWhiteSpace(title)||String.IsNullOrEmpty(klass)||
          name=="starport"||name=="node"||name=="applicationframehost"||name=="systemsettings"||
          name=="shellexperiencehost"||name=="startmenuexperiencehost"||name=="searchhost"||
          name=="textinputhost"||name=="taskmgr"||name=="consent"||name=="lockapp"||
          title.IndexOf("StarPort",StringComparison.OrdinalIgnoreCase)>=0||title.Contains("星港")||
          klass=="Progman"||klass=="WorkerW"||klass=="Shell_TrayWnd")return null;
        Rect client;Point origin=new Point();
        if(!GetClientRect(window,out client)||!ClientToScreen(window,ref origin)||client.right<1||client.bottom<1)return null;
        bool owned=false;
        if(findOwned)EnumWindows(delegate(IntPtr other,IntPtr unused){
          if(IsWindowVisible(other)&&GetAncestor(other,3)==window&&other!=window){owned=true;return false;}return true;
        },IntPtr.Zero);
        var result=new Identity{hwnd=value,pid=pid,created=process.StartTime.ToUniversalTime().Ticks.ToString(),
          klass=klass,name=name,title=title,enabled=IsWindowEnabled(window),owned=owned,x=origin.x,y=origin.y,w=client.right,h=client.bottom,
          extendedStyle=GetWindowLongPtr(window,-20).ToInt64()};
        uint now;
        return GetWindowThreadProcessId(window,out now)!=0&&now==pid?result:null;
      }
    }catch{return null;}
  }
  public static Identity[] List(){
    var windows=new List<Identity>();
    EnumWindows(delegate(IntPtr window,IntPtr unused){
      var identity=Read(window.ToInt64(),false);
      if(identity!=null)windows.Add(identity);
      return windows.Count<96;
    },IntPtr.Zero);
    return windows.ToArray();
  }
  public static bool Matches(Identity current,long window,uint pid,string created,string klass,string name,string title){
    return current!=null&&current.hwnd==window&&current.pid==pid&&current.created==created&&current.klass==klass&&
      current.name==name&&current.title==title&&!current.owned;
  }
  public static long FindEdit(long root,uint pid,int id,int x,int y,int w,int h){
    var parent=new IntPtr(root);
    var edit=GetDlgItem(parent,id);
    uint actual;Rect rect;
    if(edit==IntPtr.Zero||GetAncestor(edit,2)!=parent||GetWindowThreadProcessId(edit,out actual)==0||actual!=pid||
      !IsWindowVisible(edit)||!IsWindowEnabled(edit)||WindowName(edit,true)!="Edit"||(GetWindowLongPtr(edit,-16).ToInt64()&0x0820)!=0||
      !GetWindowRect(edit,out rect)||Math.Abs(rect.left-x)>2||Math.Abs(rect.top-y)>2||
      Math.Abs(rect.right-rect.left-w)>2||Math.Abs(rect.bottom-rect.top-h)>2)return 0;
    return edit.ToInt64();
  }
  public static string EditValue(long edit){
    var buffer=new StringBuilder(2400);
    IntPtr result;
    if(SendMessageTimeout(new IntPtr(edit),13,new IntPtr(buffer.Capacity),buffer,0x22,600,out result)==IntPtr.Zero)
      throw new InvalidOperationException("Control read timed out");
    return buffer.ToString();
  }
  public static bool Restore(long window,uint pid,string created,string klass,string name,string title,bool enabled,long style){
    var current=Read(window,true);
    if(!Matches(current,window,pid,created,klass,name,title))return false;
    var hwnd=new IntPtr(window);
    const long noActivate=0x08000000;
    if((current.extendedStyle&~noActivate)!=(style&~noActivate))return false;
    if((style&noActivate)==0&&(current.extendedStyle&noActivate)!=0)
      SetWindowLongPtr(hwnd,-20,new IntPtr(current.extendedStyle&~noActivate));
    if(enabled&&!current.enabled)EnableWindow(hwnd,true);
    return IsWindowEnabled(hwnd)==enabled&&(GetWindowLongPtr(hwnd,-20).ToInt64()&noActivate)==(style&noActivate);
  }
  public static void Attach(uint pid){
    CloseJob();
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, x64 layout.
    int size=144;
    var process=OpenProcess(0x101,false,pid);
    if(process==IntPtr.Zero)throw new InvalidOperationException("Job process unavailable");
    var buffer=Marshal.AllocHGlobal(size);
    try{
      job=CreateJobObject(IntPtr.Zero,null);
      for(int i=0;i<size;i++)Marshal.WriteByte(buffer,i,0);
      Marshal.WriteInt32(buffer,16,0x2000);
      if(job==IntPtr.Zero||!SetInformationJobObject(job,9,buffer,(uint)size)||!AssignProcessToJobObject(job,process)){
        CloseJob();throw new InvalidOperationException("Job assignment failed");
      }
    }finally{Marshal.FreeHGlobal(buffer);CloseHandle(process);}
  }
  public static void KillJob(){if(job!=IntPtr.Zero&&!TerminateJobObject(job,1))throw new InvalidOperationException("Job termination failed");}
  public static void CloseJob(){if(job!=IntPtr.Zero){CloseHandle(job);job=IntPtr.Zero;}}
}
'@

function Open-NotepadEditor($identity,[bool]$allowDisabled=$false) {
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $window=[Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$identity.hwnd))
  $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ClassNameProperty,'RichEditD2DPT')
  $matches=$window.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)
  $editors=@($matches | Where-Object {$_.Current.ProcessId -eq $identity.pid -and ($allowDisabled -or $_.Current.IsEnabled) -and -not $_.Current.IsOffscreen -and -not $_.Current.IsPassword})
  if($editors.Count -ne 1){throw 'Document not available'}
  $tabType=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::TabItem)
  $selected=@(foreach($tab in $window.FindAll([Windows.Automation.TreeScope]::Descendants,$tabType)){
    $pattern=$null
    if($tab.Current.ProcessId -eq $identity.pid -and $tab.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pattern) -and $pattern.Current.IsSelected){
      $tab.GetRuntimeId() -join '.'
    }
  })
  if($selected.Count -ne 1){throw 'Active tab not available'}
  $identity.documentId=($editors[0].GetRuntimeId() -join '.')+':'+$selected[0]
  return $editors[0]
}
function Get-VerifiedWindow($w){
  $identity=[StarportWindows]::Read([long]$w.hwnd,$true)
  if(-not [StarportWindows]::Matches($identity,[long]$w.hwnd,[uint32]$w.pid,$w.created,$w.klass,$w.name,$w.title)){throw 'Window changed'}
  return $identity
}
function Find-Editor($identity,$selector) {
  if($selector.notepad){
    if($identity.name -ne 'notepad' -or $identity.klass -ne 'Notepad'){return $null}
    $editor=Open-NotepadEditor $identity
  }else{
    if(-not $selector.automationId){return $null}
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $window=[Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$identity.hwnd))
    $edit=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Edit)
    $id=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,[string]$selector.automationId)
    $condition=[Windows.Automation.AndCondition]::new($edit,$id)
    $matches=@($window.FindAll([Windows.Automation.TreeScope]::Descendants,$condition) | Where-Object {
      $_.Current.ProcessId -eq $identity.pid -and $_.Current.IsEnabled -and -not $_.Current.IsOffscreen -and -not $_.Current.IsPassword
    })
    if($matches.Count -ne 1){return $null}
    $editor=$matches[0]
  }
  $f=$selector.frame
  if($null -eq $f){return $null}
  $r=$editor.Current.BoundingRectangle
  if([Math]::Abs($r.X-$f.x) -gt 2 -or [Math]::Abs($r.Y-$f.y) -gt 2 -or
    [Math]::Abs($r.Width-$f.w) -gt 2 -or [Math]::Abs($r.Height-$f.h) -gt 2){return $null}
  return $editor
}
function Find-NativeEdit($w,$selector){
  $id=0
  if($selector.notepad -or $null -eq $selector.frame -or -not [int]::TryParse($selector.automationId,[ref]$id)){return 0L}
  $f=$selector.frame
  return [StarportWindows]::FindEdit($w.hwnd,$w.pid,$id,$f.x,$f.y,$f.w,$f.h)
}
try {
  while ($null -ne ($line=[Console]::ReadLine())) {
    try {
      $request=ConvertFrom-Json -InputObject $line
      $data=$null
      switch ($request.command) {
        'list' {$data=@([StarportWindows]::List())}
        'read' {
          $data=[StarportWindows]::Read([long]$request.hwnd,$true)
          if($null -ne $data -and $data.name -eq 'notepad' -and $data.enabled -and -not $data.owned){
            $null=Open-NotepadEditor $data
          }
        }
        'identify_controls' {
          $identity=Get-VerifiedWindow $request.identity
          $data=@(foreach($selector in $request.selectors){
            $native=Find-NativeEdit $identity $selector
            if($native){"hwnd:$native"}
            else{
              $editor=Find-Editor $identity $selector
              if($null -eq $editor){$null}else{$editor.GetRuntimeId() -join '.'}
            }
          })
          if($identity.documentId -cne $request.identity.documentId){throw 'Document changed'}
        }
        'read_control' {
          $identity=Get-VerifiedWindow $request.identity
          if($request.runtimeId -clike 'hwnd:*'){
            $native=Find-NativeEdit $identity $request.selector
            if(-not $native -or "hwnd:$native" -cne $request.runtimeId){throw 'Control changed'}
            $data=[StarportWindows]::EditValue($native)
            break
          }
          $editor=Find-Editor $identity $request.selector
          if($null -eq $editor -or ($editor.GetRuntimeId() -join '.') -cne $request.runtimeId -or
            $identity.documentId -cne $request.identity.documentId){throw 'Control changed'}
          if($request.selector.notepad){
            $pattern=$editor.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern)
            $data=$pattern.DocumentRange.GetText(2400)
          }else{
            $pattern=$editor.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
            if($pattern.Current.IsReadOnly){throw 'Control is read only'}
            $data=$pattern.Current.Value
          }
        }
        'attach' {[StarportWindows]::Attach([uint32]$request.pid)}
        'kill' {[StarportWindows]::KillJob()}
        'restore' {
          $w=$request.identity
          $identity=Get-VerifiedWindow $w
          if($identity.name -eq 'notepad'){
            $null=Open-NotepadEditor $identity $true
            if($identity.documentId -cne $w.documentId){throw 'Document changed'}
          }
          $data=[StarportWindows]::Restore([long]$w.hwnd,[uint32]$w.pid,$w.created,$w.klass,$w.name,$w.title,[bool]$w.enabled,[long]$w.extendedStyle)
        }
        default {throw 'Invalid command'}
      }
      [Console]::WriteLine((ConvertTo-Json -Compress -Depth 5 -InputObject @{id=$request.id;data=$data}))
    } catch {
      [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{id=$request.id;error='windows_failed'}))
    }
  }
} finally {[StarportWindows]::CloseJob()}
