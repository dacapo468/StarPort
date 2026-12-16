param(
  [ValidateSet('probe', 'owner', 'process', 'reap', 'volume', 'sample')] [string]$Mode,
  [int]$AcePort = 0,
  [int]$OllamaPort = 0,
  [int]$RootPid = 0,
  [string]$Started = '',
  [string]$Drive = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Get-Listener([int]$Port, [switch]$Strict) {
  if ($Port -le 0) { return $null }
  try {
    $ids = @(Get-NetTCPConnection -State Listen -ErrorAction Stop |
      Where-Object { $_.LocalPort -eq $Port -and $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::1', '::') } |
      Select-Object -ExpandProperty OwningProcess -Unique)
  } catch {
    if ($Strict -and $_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
    return $null
  }
  if ($ids.Count -eq 1) { return [int]$ids[0] }
  if ($Strict -and $ids.Count -gt 1) { throw 'Ambiguous listener' }
  return $null
}

function Get-Fact($Process) {
  return @{ pid = [int]$Process.ProcessId; exe = $Process.ExecutablePath
    startedAt = $Process.CreationDate.ToUniversalTime().Ticks.ToString()
  }
}

if ($Mode -eq 'probe') {
  [void](Get-Listener $AcePort -Strict)
  $current = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
  if (!$current -or !$current.ExecutablePath) { throw 'Process identity unavailable' }
  'true'
  exit
}

if ($Mode -eq 'volume') {
  if ($Drive -notmatch '^[A-Za-z]:$') { 'false'; exit }
  $type = [IO.DriveInfo]::new($Drive).DriveType
  ConvertTo-Json -InputObject ($type -in @('Fixed', 'Removable', 'Ram'))
  exit
}

if ($Mode -eq 'process') {
  $item = Get-CimInstance Win32_Process -Filter "ProcessId=$RootPid"
  if ($item) { ConvertTo-Json -Compress -InputObject (Get-Fact $item) } else { 'null' }
  exit
}

if ($Mode -eq 'reap') {
  $processes = @(Get-CimInstance Win32_Process)
  $root = $processes | Where-Object ProcessId -eq $RootPid | Select-Object -First 1
  if (!$root -or (Get-Fact $root).startedAt -ne $Started) { 'false'; exit }
  $items = [Collections.Generic.List[object]]::new()
  $items.Add($root)
  for ($i = 0; $i -lt $items.Count; $i++) {
    $parent = $items[$i]
    foreach ($item in $processes) {
      if ($item.ParentProcessId -eq $parent.ProcessId -and $item.CreationDate -ge $parent.CreationDate) {
        $items.Add($item)
      }
    }
  }
  # Open process handles and match creation times again before terminating.
  $ok = $true
  for ($i = $items.Count - 1; $i -ge 0; $i--) {
    $fact = Get-Fact $items[$i]
    try {
      $process = Get-Process -Id $fact.pid -ErrorAction Stop
      try {
        [void]$process.Handle
        $difference = [Math]::Abs($process.StartTime.ToUniversalTime().Ticks - [long]$fact.startedAt)
        # CIM timestamps round to microseconds. Reject any larger difference.
        if ($difference -lt 10 -and !$process.HasExited) { $process.Kill() }
        elseif (!$process.HasExited) { $ok = $false }
      } finally { $process.Dispose() }
    } catch {
      if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { $ok = $false }
    }
  }
  ConvertTo-Json -InputObject $ok
  exit
}

function Get-Tree([int]$Root) {
  $tree = [Collections.Generic.HashSet[int]]::new()
  if ($Root -gt 0) {
    [void]$tree.Add($Root)
    do {
      $count = $tree.Count
      foreach ($item in $processes) {
        if ($tree.Contains([int]$item.ParentProcessId)) { [void]$tree.Add([int]$item.ProcessId) }
      }
    } while ($count -ne $tree.Count)
  }
  return $tree
}

if ($Mode -eq 'owner') {
  $chain = @()
  $ancestor = Get-Listener $AcePort -Strict
  $born = $null
  while ($ancestor -and $chain.Count -lt 32) {
    $item = Get-CimInstance Win32_Process -Filter "ProcessId=$ancestor"
    if (!$item -or ($born -and $item.CreationDate -gt $born)) { break }
    $chain += Get-Fact $item
    $ancestor = [int]$item.ParentProcessId
    $born = $item.CreationDate
  }
  ConvertTo-Json -Compress -InputObject $chain
  exit
}

$ace = Get-Listener $AcePort
$ollama = Get-Listener $OllamaPort
function Test-Listener([int]$Id, [string]$Executable) {
  if (!$Id) { return $false }
  try { return [IO.Path]::GetFileName((Get-Process -Id $Id).Path) -ieq $Executable }
  catch { return $false }
}
if (!(Test-Listener $ace 'acemusic.exe')) { $ace = 0 }
if (!(Test-Listener $ollama 'ollama.exe')) { $ollama = 0 }

function Get-VideoMemory($Properties, [uint64]$Fallback) {
  $wide = $Properties.'HardwareInformation.qwMemorySize'
  if ($wide -is [byte[]] -and $wide.Length -eq 8) { return [BitConverter]::ToUInt64($wide, 0) }
  if ($wide -gt 0) { return [uint64]$wide }
  if ($Fallback -gt 0 -and $Fallback -ne 4294967295) { return $Fallback }
  return $null
}

try {
  $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
    $props = $null
    try {
      $id = $_.PNPDeviceID
      $driver = (Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Enum\$id").Driver
      $props = Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Control\Class\$driver"
    } catch {}
    @{ name = $_.Name; vram = Get-VideoMemory $props ([uint64]$_.AdapterRAM) }
  })
} catch {
  # Keep adapter facts available when WMI or performance counters are restricted.
  $gpus = @(Get-ChildItem -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue |
    Where-Object PSChildName -match '^\d{4}$' |
    ForEach-Object {
      $props = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
      if ($props.DriverDesc -and $props.MatchingDeviceId -like 'pci*') {
        @{ name = $props.DriverDesc; vram = Get-VideoMemory $props 0 }
      }
    })
}
try { $processes = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId) } catch { $processes = @() }
try { $engines = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine) } catch { $engines = @() }
try { $memory = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory) } catch { $memory = @() }

function Get-Usage([int]$Root) {
  $tree = Get-Tree $Root
  $compute = @($engines | Where-Object {
    $_.Name -match '^pid_(\d+)_.*engtype_(Compute.*|3D)$' -and $tree -contains [int]$Matches[1]
  } | Group-Object -Property { $_.Name -replace '^pid_\d+_', '' } | ForEach-Object {
    ($_.Group | Measure-Object UtilizationPercentage -Sum).Sum
  })
  $used = @($memory | Where-Object { $_.Name -match '^pid_(\d+)_' -and $tree -contains [int]$Matches[1] })
  @{
    compute = $(if ($compute.Count) { [Math]::Min(100, ($compute | Measure-Object -Maximum).Maximum) })
    dedicated = $(if ($used.Count) { ($used | Measure-Object DedicatedUsage -Sum).Sum })
    shared = $(if ($used.Count) { ($used | Measure-Object SharedUsage -Sum).Sum })
  }
}

# WDDM publishes shared budgets per adapter, not as a system-wide GPU total.
try {
  $adapters = @(Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUAdapterMemory |
    Where-Object { $_.Name -ne '_Total' })
  if ($gpus.Count -eq 1 -and $adapters.Count -eq 1 -and $adapters[0].SharedLimit -gt 0) {
    $gpus[0].sharedLimit = [uint64]$adapters[0].SharedLimit
  }
} catch {}

@{ gpus = $gpus; ace = Get-Usage $ace; ollama = Get-Usage $ollama } | ConvertTo-Json -Compress -Depth 4
