param([string]$Archive,[string]$Destination,[string]$Entries,[switch]$Worker,[switch]$BrowserWindow)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if ($BrowserWindow) {
  Add-Type -Path ([IO.Path]::Combine($PSScriptRoot,'browser-window.cs'))
  $owner=[BrowserWindow]::new()
  while ($null -ne ($line=[Console]::ReadLine())) {
    $msg=ConvertFrom-Json -InputObject $line
    try {
      $result='browser_unavailable'
      if ($msg.command -ceq 'bind') {
        if ($owner.Bind($msg.family,$msg.state,$msg.w,$msg.h,$msg.popupWidth,$msg.popupHeight)) { $result='ok' }
      } elseif ($msg.command -ceq 'focus') {
        $result=$owner.Focus($msg.state,$msg.w,$msg.h)
      } elseif ($msg.command -ceq 'removed') {
        $result=$owner.WaitForRemoval()
      } elseif ($msg.command -ceq 'window') {
        $result=$owner.Apply($msg.action,$msg.state,$msg.w,$msg.h,$msg.width,$msg.height)
      }
      [Console]::WriteLine((ConvertTo-Json -InputObject @{id=$msg.id;data=$result} -Compress))
    } catch {
      [Console]::WriteLine((ConvertTo-Json -InputObject @{id=$msg.id;error='browser_unavailable'} -Compress))
    }
  }
  exit
}
if ($Archive) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $package=[IO.Compression.ZipFile]::OpenRead($Archive)
  try {
    foreach ($name in $Entries.Split(',')) {
      if ($name -cnotmatch '^[A-Za-z0-9_]+\.dll$') { throw 'Invalid DLL name' }
      $matchesFound=@($package.Entries | Where-Object { $_.FullName -ceq ('bin/'+$name) })
      if ($matchesFound.Length -ne 1) { throw 'Invalid driver archive' }
      $entry=$matchesFound[0]
      $mode=($entry.ExternalAttributes -shr 16) -band 0xf000
      if (($mode -ne 0 -and $mode -ne 0x8000) -or ($entry.ExternalAttributes -band 0x410) -or $entry.Length -gt 30000000) {
        throw 'Invalid driver file attributes'
      }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,[IO.Path]::Combine($Destination,$name),$false)
    }
  } finally {$package.Dispose()}
  exit
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Web.Extensions,Accessibility
$refs=@('System.dll','System.Core.dll','System.Web.Extensions.dll',[Accessibility.IAccessible].Assembly.Location,
  [Windows.Automation.AutomationElement].Assembly.Location,
  [Windows.Automation.ControlType].Assembly.Location,
  [Windows.Rect].Assembly.Location)
$native=[IO.File]::ReadAllText([IO.Path]::Combine($PSScriptRoot,'windows-native.cs'))
$maa=[IO.File]::ReadAllText([IO.Path]::Combine($PSScriptRoot,'maa-worker.cs'))
$office=[IO.File]::ReadAllText([IO.Path]::Combine($PSScriptRoot,'office.cs'))
$editor=[IO.File]::ReadAllText([IO.Path]::Combine($PSScriptRoot,'code-editor.cs'))
$actions=[IO.File]::ReadAllText([IO.Path]::Combine($PSScriptRoot,'uia-actions.cs'))+[Environment]::NewLine+[IO.File]::ReadAllText([IO.Path]::Combine($PSScriptRoot,'native-items.cs'))+[Environment]::NewLine+[IO.File]::ReadAllText([IO.Path]::Combine($PSScriptRoot,'uia-tables.cs'))
$source=($native,$maa,$office,$actions,$editor) -join [Environment]::NewLine
$compiled=$false
if ($Worker) {
  # The installed Windows metadata is sufficient. A stripped-down system
  # can still run the existing driver without the optional GPU capture.
  try {
    $frames=[IO.File]::ReadAllText([IO.Path]::Combine($PSScriptRoot,'window-frames.cs'))
    $runtime=[Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
    $extra=@('System.Drawing.dll',[IO.Path]::Combine($runtime,'System.Runtime.WindowsRuntime.dll'),
      [Reflection.Assembly]::Load('System.Runtime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a').Location)
    foreach ($part in 'Graphics','Foundation','Storage','System') {
      $extra+=[IO.Path]::Combine([Environment]::SystemDirectory,'WinMetadata','Windows.'+$part+'.winmd')
    }
    $combined=('#define WINDOW_FRAMES',$source,$frames) -join [Environment]::NewLine
    # Add-Type attempts to load .winmd files as CLR assemblies. Pass their
    # paths directly to the Framework compiler instead.
    $provider=[Microsoft.CSharp.CSharpCodeProvider]::new()
    try {
      $parameters=[CodeDom.Compiler.CompilerParameters]::new([string[]]($refs+$extra))
      $parameters.GenerateInMemory=$true
      $build=$provider.CompileAssemblyFromSource($parameters,[string[]]@($combined))
      if (!$build.Errors.HasErrors) {
        $entry=$build.CompiledAssembly.GetType('StarportWindows',$true)
        $compiled=$true
      }
    } finally { $provider.Dispose() }
  } catch { }
}
if (!$compiled) {
  Add-Type -TypeDefinition $source -ReferencedAssemblies $refs
  $entry=[StarportWindows]
}
$entry::Run([bool]$Worker)
