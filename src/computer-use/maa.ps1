param([string]$Archive,[string]$Destination,[string]$Entries,[switch]$Worker)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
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
Add-Type -TypeDefinition ($native+[Environment]::NewLine+$maa+[Environment]::NewLine+$office+[Environment]::NewLine+$actions+[Environment]::NewLine+$editor) -ReferencedAssemblies $refs
[StarportWindows]::Run([bool]$Worker)
