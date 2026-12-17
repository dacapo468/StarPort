import { isAbsolute, join, win32 } from 'node:path';
import { exec } from './process.mjs';

const ROOTS=[
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
  'HKCU\\Environment'
];
const key=directory=>win32.normalize(directory).toLowerCase().replace(/[\\/]+$/,'');
const paths=value=>String(value||'').split(';').map(dir=>dir.trim().replace(/^"|"$/g,''))
  .filter(dir=>/^(?:[a-z]:[\\/]|\\\\)/i.test(dir)&&!/^\\\\[?.]\\/.test(dir));

export function wingetLinks(local) {
  return [local,process.env.ProgramFiles].filter(dir=>dir&&isAbsolute(dir))
    .map(dir=>join(dir,'Microsoft','WinGet','Links'));
}

export function persistedWindowsDirectories(machine,user,environment=process.env){
  const variables=new Map(Object.entries(environment).map(([name,value])=>[name.toUpperCase(),{value}]));
  const expand=(row,seen=new Set())=>{
    if(!row?.expand)return row?.value||'';
    return row.value.replace(/%([^%]+)%/g,(token,variable)=>{
      const name=variable.toUpperCase();
      if(name==='PATH'||seen.has(name)||seen.size>=8||!variables.has(name))return token;
      return expand(variables.get(name),new Set([...seen,name]));
    });
  };
  for(const [name,row] of machine)if(name!=='PATH')variables.set(name,row);
  const system=paths(expand(machine.get('PATH')));
  for(const [name,row] of user)if(name!=='PATH')variables.set(name,row);
  return [...system,...paths(expand(user.get('PATH')))];
}

async function readEnvironment(registryKey){
  const system=process.env.SystemRoot||'C:\\Windows';
  const systemBin=join(system,'System32');
  const [hive,...segments]=registryKey.split('\\');
  const store=hive==='HKLM'?'LocalMachine':'CurrentUser';
  const subkey=segments.join('\\');
  // The Registry API reads the raw expandable value and preserves Unicode paths.
  // Both arguments come from ROOTS above, never from settings or command input.
  const script=[
    "$ErrorActionPreference='Stop'",
    "$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$key=[Microsoft.Win32.Registry]::"+store+".OpenSubKey('"+subkey+"')",
    '$rows=@()',
    "if ($key) { try { foreach ($name in $key.GetValueNames()) { $kind=$key.GetValueKind($name); if ($kind -in 'String','ExpandString') { $rows+=@{name=$name;value=$key.GetValue($name,'',[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames);expand=($kind -eq 'ExpandString')} } } } finally { $key.Dispose() } }",
    'ConvertTo-Json -InputObject $rows -Compress -Depth 3'
  ].join('; ');
  const program=join(systemBin,'WindowsPowerShell','v1.0','powershell.exe');
  const {stdout}=await exec(program,['-NoProfile','-NonInteractive','-Command',script],{
    cwd:systemBin,env:{SystemRoot:system,PATH:systemBin},windowsHide:true,timeout:5000,maxBuffer:512*1024
  });
  return new Map(JSON.parse(stdout.replace(/^\uFEFF/,'')).map(row=>[row.name.toUpperCase(),{value:row.value,expand:row.expand}]));
}

// A long-lived process inherits PATH once. Keep its launcher-specific entries and
// replace the inherited Windows PATH block with the latest machine/user settings.
// An explicit change to this process's PATH still takes precedence.
export class WindowsProviderPath {
  constructor({platform=process.platform,read=readEnvironment,initialPath=process.env.PATH||'',now=Date.now,ttl=5000}={}){
    this.windows=platform==='win32';
    this.read=read;this.initialPath=initialPath;this.now=now;this.ttl=ttl;
    this.nextRead=0;this.sources=ROOTS.map(()=>new Map());this.persisted=[];
    this.original=paths(initialPath);this.originalKeys=new Set(this.original.map(key));this.inherited=new Set();
  }
  current(processPath=process.env.PATH||''){
    if(!this.windows||processPath!==this.initialPath||!this.loaded)return processPath;
    const local=this.original.filter(directory=>!this.inherited.has(key(directory)));
    const first=this.original.findIndex(directory=>this.inherited.has(key(directory)));
    const ordered=first<0?[...this.persisted,...local]:[...local.slice(0,first),...this.persisted,...local.slice(first)];
    const seen=new Set();
    return ordered.filter(directory=>{
      const id=key(directory);
      if(seen.has(id))return false;
      seen.add(id);return true;
    }).join(';');
  }
  refresh(force=false){
    if(!this.windows)return Promise.resolve();
    if(this.pending)return this.pending;
    if(!force&&this.now()<this.nextRead)return Promise.resolve();
    this.pending=Promise.allSettled(ROOTS.map(root=>Promise.resolve().then(()=>this.read(root)))).then(results=>{
      for(const [index,result] of results.entries())if(result.status==='fulfilled')this.sources[index]=result.value;
      this.loaded||=results.some(result=>result.status==='fulfilled');
      this.persisted=persistedWindowsDirectories(...this.sources);
      for(const directory of this.persisted){
        const id=key(directory);
        if(this.originalKeys.has(id))this.inherited.add(id);
      }
      this.nextRead=this.now()+this.ttl;
    }).finally(()=>{this.pending=null;});
    return this.pending;
  }
}
