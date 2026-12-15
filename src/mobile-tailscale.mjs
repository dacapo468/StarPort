import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const TAILSCALE_DOWNLOAD = 'https://tailscale.com/download';
const WINGET_ARGS = ['install','--id','Tailscale.Tailscale','--exact','--accept-package-agreements','--accept-source-agreements'];
const FUNNEL_PORTS = [443,8443,10000];
const DNS_URL = 'https://login.tailscale.com/admin/dns';
const permissionDenied = /access (?:is )?denied|administrator|requires elevation|permission denied|拒绝访问|需要提升/i;
const validPort = port => Number.isInteger(port) && port > 0;
const tailDns = /^(?:[a-z0-9-]+\.)+ts\.net$/i;
const targetsPort = (proxy,port) => typeof proxy==='string' &&
  new RegExp(`^http://(?:127\\.0\\.0\\.1|localhost):${port}/?$`).test(proxy);
const funnelError = (error,command=null) => ({phase:'error',error,command});
const activeFunnel = url => ({phase:'active',url,message:'远程通道已开启，可以扫码配对。'});
export const offFunnel = () => ({state:'off',active:false,url:null,httpsPort:null,target:null,occupiedPorts:[],needsElevation:false});

export function funnelAuthUrl(value) {
  if (typeof value!=='string') return null;
  const match=value.match(/https:\/\/login\.tailscale\.com\/(?:f\/funnel|admin\/dns)(?=[/?#\s<>"']|$)[^\s<>"']*/);
  if (!match) return null;
  try { return new URL(match[0]).host==='login.tailscale.com' ? match[0] : null; }
  catch { return null; }
}

function describeFunnel(result,port) {
  const base=offFunnel();
  if (!result.ok) return permissionDenied.test(result.stderr||'')
    ? {...base,state:'access_denied',needsElevation:true} : base;
  let config;
  try { config=JSON.parse(result.stdout); }
  catch { return base; }
  const occupied=new Set(), active=new Map();
  // Private Serve mappings use the same ports and must not become public by accident.
  for (const scope of [config,...Object.values(config?.Foreground||{})]) {
    for (const httpsPort of FUNNEL_PORTS) if (scope?.TCP?.[httpsPort]) occupied.add(httpsPort);
    for (const hostPort of new Set([...Object.keys(scope?.AllowFunnel||{}),...Object.keys(scope?.Web||{})])) {
      const [host,portText,extra]=hostPort.split(':');
      const httpsPort=Number(portText);
      if (extra!==undefined || !tailDns.test(host) || !FUNNEL_PORTS.includes(httpsPort)) continue;
      const target=scope.Web?.[hostPort]?.Handlers?.['/']?.Proxy;
      if (scope===config && scope.AllowFunnel?.[hostPort]===true && targetsPort(target,port)) {
        active.set(httpsPort,{httpsPort,target,url:'https://'+host.toLowerCase()+(httpsPort===443?'':':'+httpsPort)});
      } else {
        occupied.add(httpsPort);
      }
    }
  }
  const mapping=FUNNEL_PORTS.map(port=>active.get(port)).find(Boolean);
  const occupiedPorts=FUNNEL_PORTS.filter(port=>occupied.has(port)&&!active.has(port));
  return mapping ? {...base,...mapping,occupiedPorts,state:'active',active:true} : {...base,occupiedPorts};
}

function quotePowerShell(value) { return "'"+value.replaceAll("'","''")+"'"; }

async function elevatedFunnel(file,{command,signal,onOutput,timeout,port,action}) {
  const directory=await mkdtemp(join(tmpdir(),'starport-funnel-'));
  const stdout=join(directory,'stdout'), stderr=join(directory,'stderr'), stop=join(directory,'stop');
  const status=join(directory,'status.json'), selected=join(directory,'selected');
  const cancel=() => { void writeFile(stop,'').catch(() => {}); };
  signal.addEventListener('abort',cancel,{once:true});
  let polling;
  try {
    if (signal.aborted) return {ok:false,stderr:''};
    const outputArg=quotePowerShell(stdout), errorArg=quotePowerShell(stderr), stopArg=quotePowerShell(stop);
    const deadline=Date.now()+timeout, exe=quotePowerShell(file), statusPath=quotePowerShell(status);
    // The elevated helper reads the live mappings before choosing a port. Only
    // the fixed CLI executable and validated numeric ports can reach RunAs.
    const selection=`
$config = & ${exe} funnel status --json | Out-String
if ($LASTEXITCODE -ne 0) { exit 20 }
try { $config = ConvertFrom-Json -InputObject $config -ErrorAction Stop } catch { exit 20 }
$allowed = @(443,8443,10000)
$occupied = @()
$active = @()
$scopes = @($config)
if ($config.Foreground) { $scopes += @($config.Foreground.PSObject.Properties.Value) }
foreach ($scope in $scopes) {
  $occupied += @($scope.TCP.PSObject.Properties.Name | Where-Object { $allowed -contains [int]$_ })
  foreach ($map in @($scope.AllowFunnel.PSObject.Properties) + @($scope.Web.PSObject.Properties)) {
    if ($map.Name -notmatch '^(?:[a-z0-9-]+\\.)+ts\\.net:(443|8443|10000)$') { continue }
    $https = [int]$Matches[1]
    $key = $map.Name
    $occupied += $https
    if ($scope -eq $config -and $config.AllowFunnel.$key -eq $true -and
        $config.Web.$key.Handlers.'/'.Proxy -cmatch '^http://(?:127\\.0\\.0\\.1|localhost):${port}/?$') {
      $active += $https
    }
  }
}
$https = $allowed | Where-Object { $active -contains $_ } | Select-Object -First 1
if ('${action}' -eq 'enable') {
  if ($https) { Set-Content -LiteralPath ${statusPath} -Value ($config | ConvertTo-Json -Depth 50 -Compress) -Encoding UTF8; exit 0 }
  $https = $allowed | Where-Object { $occupied -notcontains $_ } | Select-Object -First 1
  if (!$https) { exit 21 }
  $cliArgs = "funnel --bg --https=$https http://127.0.0.1:${port}"
} else {
  if (!$https) { Set-Content -LiteralPath ${statusPath} -Value ($config | ConvertTo-Json -Depth 50 -Compress) -Encoding UTF8; exit 0 }
  $cliArgs = "funnel --https=$https off"
}
Set-Content -LiteralPath ${quotePowerShell(selected)} -Value $cliArgs -Encoding UTF8
`;
    const helper=`
if ((Test-Path -LiteralPath ${stopArg}) -or [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge ${deadline}) { exit 1 }
${selection}
if ((Test-Path -LiteralPath ${stopArg}) -or [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge ${deadline}) { exit 1 }
$p=Start-Process -FilePath ${exe} -ArgumentList $cliArgs -WindowStyle Hidden -RedirectStandardOutput ${outputArg} -RedirectStandardError ${errorArg} -PassThru -ErrorAction Stop
$null = $p.Handle
try {
  while (!$p.WaitForExit(200)) {
    if ((Test-Path -LiteralPath ${stopArg}) -or [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge ${deadline}) { exit 1 }
  }
  $code = $p.ExitCode
  if ($code -eq 0) {
    & ${exe} funnel status --json | Set-Content -LiteralPath ${statusPath} -Encoding UTF8
  }
  exit $code
} finally {
  if (!$p.HasExited) { $p.Kill(); $p.WaitForExit() }
}`;
    const encoded=Buffer.from(helper,'utf16le').toString('base64');
    const launch=`$p=Start-Process -FilePath "$PSHOME\\powershell.exe" -Verb RunAs -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${encoded}' -ErrorAction Stop; $null=$p.Handle; $p.WaitForExit(); exit $p.ExitCode`;
    const read=async path => (await readFile(path,'utf8').catch(()=> '')).replace(/^\uFEFF/,'');
    const capture=async () => { for (const output of await Promise.all([read(stdout),read(stderr)])) onOutput(output.slice(-16384)); };
    polling=setInterval(()=>void capture(),250);
    const result=await command('powershell.exe',['-NoProfile','-NonInteractive','-Command',launch],{timeout:timeout+3000});
    clearInterval(polling);
    const output=await read(stdout), errors=await read(stderr);
    onOutput(output,true); onOutput(errors,true);
    return {...result,stdout:output,stderr:errors || result.stderr,configuration:await read(status),selected:(await read(selected)).trim()};
  } finally {
    clearInterval(polling);
    signal.removeEventListener('abort',cancel);
    await rm(directory,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  }
}

function runFunnel(file,args,{spawnProcess,signal,onOutput}) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve({ok:false,stderr:''});
    const child=spawnProcess(file,args,{stdio:['ignore','pipe','pipe'],windowsHide:true});
    const cancel=()=>child.kill('SIGKILL');
    signal.addEventListener('abort',cancel,{once:true});
    const streams=[child.stdout,child.stderr].map(stream => {
      const capture={output:''};
      stream.on('data',chunk => {
        capture.output=(capture.output+chunk).slice(-16384);
        onOutput(capture.output);
      });
      return capture;
    });
    child.once('close',(code)=>{
      signal.removeEventListener('abort',cancel);
      for (const {output} of streams) onOutput(output,true);
      resolve({ok:code===0,stdout:streams[0].output,stderr:streams[1].output || spawnError});
    });
    let spawnError;
    child.once('error',error=>{ spawnError=error.message; });
  });
}
export const isTailscaleIp = ip => isIP(ip) === 4 && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);

export function mobileCommand(file,args,{timeout=3000}={}) {
  return new Promise(resolve => execFile(file,args,{timeout,windowsHide:true,maxBuffer:4*1024*1024},
    (error,stdout,stderr) => resolve({ok:!error,stdout,stderr,error})));
}

function loginUrl(value) {
  if (typeof value !== 'string') return null;
  const match=value.match(/https:\/\/login\.tailscale\.com\/[^\s<>"']+/);
  if (!match) return null;
  try { return new URL(match[0]).hostname==='login.tailscale.com' ? match[0] : null; }
  catch { return null; }
}

function startGui(file,spawnProcess) {
  return new Promise((resolve,reject) => {
    const child=spawnProcess(file,[],{detached:true,stdio:'ignore',windowsHide:true});
    child.once('error',reject);
    child.once('spawn',() => { child.unref(); resolve(); });
  });
}

function interactiveLogin(file,spawnProcess,timeout) {
  return new Promise(resolve => {
    const child=spawnProcess(file,['login'],{stdio:['ignore','pipe','pipe'],windowsHide:true});
    let url=null;
    const stop=() => {
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer=setTimeout(stop,timeout);
    // Wait for a complete line, including when the CLI splits one URL across chunks.
    for (const stream of [child.stdout,child.stderr]) {
      let pending='';
      stream.on('data',chunk => {
        pending=(pending+chunk).slice(-8192);
        const end=pending.lastIndexOf('\n');
        if (end<0) return;
        url ||= loginUrl(pending.slice(0,end));
        pending=pending.slice(end+1);
        if (url) stop();
      });
      stream.on('end',() => { url ||= loginUrl(pending); });
    }
    child.once('error',() => { clearTimeout(timer); resolve(null); });
    child.once('close',() => { clearTimeout(timer); resolve(url); });
  });
}

export function createMobileTailscale({platform=process.platform,env=process.env,exists=existsSync,
  command=mobileCommand,spawnProcess=spawn,sleep=delay,loginTimeout=8000,funnelTimeout=300000,openUrl,
  readFunnel=()=>null,saveFunnel=()=>{}}={}) {
  const windows=platform==='win32';
  const downloadUrl=TAILSCALE_DOWNLOAD+(windows?'/windows':'');
  let funnelWatcher;
  const remembered=(port)=>readFunnel(port) || offFunnel();
  function acceptElevated(result,port) {
    if (!result.configuration) return null;
    const funnel=describeFunnel({ok:true,stdout:result.configuration},port);
    saveFunnel(port,funnel);
    return funnel;
  }
  async function executable(name,paths=[]) {
    const found=paths.find(exists);
    if (found) return found;
    const result=await command(windows?'where.exe':'which',[name]);
    return result.ok ? result.stdout.trim().split(/\r?\n/)[0] || null : null;
  }
  function winget() {
    const alias=env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA,'Microsoft','WindowsApps','winget.exe');
    return windows ? executable('winget.exe',alias?[alias]:[]) : null;
  }
  async function probe({port}={}) {
    const directories=[env.ProgramFiles||'C:\\Program Files',env['ProgramFiles(x86)']||'C:\\Program Files (x86)',env.LOCALAPPDATA].filter(Boolean);
    const paths=windows ? directories.map(dir=>win32.join(dir,'Tailscale','tailscale.exe'))
      : platform==='darwin' ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale'] : [];
    const cliPath=await executable(windows?'tailscale.exe':'tailscale',paths);
    const gui=windows&&cliPath ? win32.join(win32.dirname(cliPath),'tailscale-ipn.exe') : null;
    const guiPath=gui&&exists(gui)?gui:null;
    const base={installed:!!cliPath,state:cliPath?'stopped':'not_installed',tailscaleIp:null,magicDns:null,authUrl:null,hostName:null,cliPath,guiPath};
    if (!cliPath) return {...base,canAutoInstall:!!await winget()};
    const result=await command(cliPath,['status','--json'],{timeout:1500});
    let status;
    try { status=JSON.parse(result.stdout); }
    catch {
      if (validPort(port) && permissionDenied.test(result.stderr||'')) {
        const funnel=remembered(port);
        return {...base,state:'error',funnel:{...funnel,state:funnel.active?'active':'access_denied',needsElevation:true}};
      }
      const unavailable=/connect|daemon|service|stopped|socket/i.test(result.stderr||'');
      return {...base,state:unavailable?'stopped':'error'};
    }
    const states={Running:'running',Starting:'starting',NeedsLogin:'needs_login',NeedsMachineAuth:'needs_login',Stopped:'stopped',NoState:'stopped',InUseOtherUser:'error'};
    const state=states[status?.BackendState]||'error';
    const name=status?.Self?.DNSName?.replace(/\.$/,'');
    let funnel;
    if (state==='running' && validPort(port)) {
      const result=await command(cliPath,['funnel','status','--json'],{timeout:2000});
      funnel=describeFunnel(result,port);
      if (funnel.needsElevation) {
        const previous=remembered(port);
        if (previous.active && new URL(previous.url).hostname===name?.toLowerCase()) funnel={...previous,needsElevation:true};
      } else if (result.ok) saveFunnel(port,funnel);
    }
    return {...base,state,authUrl:loginUrl(status?.AuthURL),hostName:status?.Self?.HostName||null,
      tailscaleIp:state==='running'?(status.TailscaleIPs??status.Self?.TailscaleIPs??[]).find(isTailscaleIp)||null:null,
      magicDns:state==='running'&&name&&tailDns.test(name)?name.toLowerCase():null,
      ...funnel?{funnel}:{}};
  }
  async function download(mobile=false) { await openUrl(mobile?TAILSCALE_DOWNLOAD:downloadUrl); }
  async function setup({action,refresh,report}) {
    let state=await refresh();
    const fallback=async message => { await download(); return {phase:'download',message,fallbackOpened:true}; };
    if (!state.installed) {
      const installer=action==='login'?null:await winget();
      if (!installer) return fallback('已打开官方下载页，请安装后返回。');
      report('installing','正在下载并安装 Tailscale…');
      const install=await command(installer,WINGET_ARGS,{timeout:240000});
      state=await refresh();
      // An installer may return a nonzero code when Tailscale was installed in parallel.
      if (!state.installed) return fallback(install.ok?'请完成安装后返回。':'自动安装未完成，已打开官方下载页。');
    }
    if (state.state==='running') return {phase:'running',message:'Tailscale 已连通。'};
    report('starting','正在启动 Tailscale…');
    if (state.guiPath && ['stopped','needs_login','error','starting'].includes(state.state)) {
      await startGui(state.guiPath,spawnProcess).catch(() => {});
      for (let attempt=0;attempt<4;attempt++) {
        await sleep(600);
        state=await refresh();
        if (!['stopped','error','starting'].includes(state.state)) break;
      }
    }
    if (state.state==='running') return {phase:'running',message:'Tailscale 已连通。'};
    if (!state.cliPath) return fallback('已打开官方下载页，请安装后返回。');
    report('signing-in','正在获取 Tailscale 登录页…');
    const url=state.authUrl||await interactiveLogin(state.cliPath,spawnProcess,loginTimeout);
    state=await refresh();
    if (state.state==='running') return {phase:'running',message:'Tailscale 已连通。'};
    const authUrl=state.authUrl||url;
    if (authUrl) await openUrl(authUrl);
    return {phase:'waiting-login',message:authUrl?'请在浏览器中完成 Tailscale 登录。':'请在 Tailscale 应用中点击登录或连接。'};
  }
  function cancelFunnelWatcher() {
    funnelWatcher?.controller.abort();
    return funnelWatcher?.done;
  }

  async function enableFunnel({port,refresh,report,onStateChange}) {
    if (!validPort(port)||port>65535) return funnelError('请先开启手机连接。');
    if (funnelWatcher) return funnelWatcher.response;
    const controller=new AbortController(), {signal}=controller;
    let respond;
    const response=new Promise(resolve=>{ respond=resolve; });
    const watcher={controller,response};
    funnelWatcher=watcher;
    let pendingAuth=null, manualCommand=null, timer, opening;
    const prompt=(authUrl,message)=>{
      if (pendingAuth || signal.aborted) return;
      pendingAuth={phase:'waiting-funnel-auth',authUrl,message};
      opening=Promise.resolve().then(()=>openUrl(authUrl)).catch(()=>{});
      respond(pendingAuth);
    };
    watcher.done=(async ()=>{
      let state=await refresh();
      if (signal.aborted) return;
      if (state.state!=='running' && !(windows && state.funnel?.needsElevation)) {
        const progress=await setup({action:'auto',refresh,report});
        state=await refresh();
        if (state.state!=='running') return progress;
      }
      if (signal.aborted) return;
      if (state.funnel?.active && !state.funnel.needsElevation && targetsPort(state.funnel.target,port)) return activeFunnel(state.funnel.url);
      const httpsPort=FUNNEL_PORTS.find(port=>!state.funnel?.occupiedPorts.includes(port));
      if (!httpsPort) return funnelError('443、8443 和 10000 端口均被占用，请先释放一个端口。');
      const args=['funnel','--bg',`--https=${httpsPort}`,`http://127.0.0.1:${port}`];
      manualCommand='tailscale '+args.join(' ');
      const onOutput=(output,complete=false)=>{
        const text=complete?output:output.slice(0,output.lastIndexOf('\n')+1);
        const url=funnelAuthUrl(text);
        if (url) prompt(url,url.startsWith(DNS_URL)
          ? '请在 Tailscale DNS 设置中开启 MagicDNS 和 HTTPS Certificates。'
          : '已在浏览器打开 Tailscale 授权页，请点击「Enable Funnel」，完成后将自动继续。');
      };
      timer=setTimeout(()=>controller.abort(),funnelTimeout);
      timer.unref();
      const options={spawnProcess,command,signal,onOutput,timeout:funnelTimeout};
      const needsElevation=windows && state.funnel?.needsElevation;
      let result=needsElevation ? null : await runFunnel(state.cliPath,args,options);
      if (!signal.aborted && windows && (needsElevation || !result.ok && permissionDenied.test(result.stderr||''))) {
        report('elevation','请在 Windows 提示中选择「是」。');
        result=await elevatedFunnel(state.cliPath,{...options,port,action:'enable'});
        if (result.selected) manualCommand='tailscale '+result.selected;
        const funnel=acceptElevated(result,port);
        if (funnel?.active) {
          await refresh();
          return activeFunnel(funnel.url);
        }
        if (result.error?.code===21) return funnelError('443、8443 和 10000 端口均被占用，请先释放一个端口。');
        if (result.error?.code===20) return funnelError('无法读取外网直连状态，请确认电脑上的 Tailscale 已登录。');
        if (!signal.aborted && !result.ok && !pendingAuth) {
          if (needsElevation && !result.selected) return funnelError('Windows 管理员授权未完成。请先检查端口，再运行下面的命令。',manualCommand);
          return funnelError('Windows 管理员授权未完成，请重试或在管理员终端运行下面的命令。',manualCommand);
        }
      }
      if (signal.aborted) return;
      if (!pendingAuth && !result.ok && /magicdns|https (?:certificates?|feature|is not enabled)/i.test(result.stderr||'')) {
        prompt(DNS_URL,'请在 Tailscale DNS 设置中开启 MagicDNS 和 HTTPS Certificates。');
      }
      const updated=await refresh();
      if (updated.funnel?.active && targetsPort(updated.funnel.target,port)) return activeFunnel(updated.funnel.url);
      return pendingAuth || funnelError('未检测到外网直连，请检查 Tailscale 状态后重试。',manualCommand);
    })().catch(()=>funnelError('外网直连配置失败，请检查 Tailscale 状态后重试。',manualCommand))
      .then(async result=>{
        clearTimeout(timer);
        funnelWatcher=null;
        result ||= funnelError('外网直连配置已停止，请重试。',manualCommand);
        if (!pendingAuth) respond(result);
        else await onStateChange?.(result);
        await opening;
      });
    return response;
  }

  async function disableFunnel({port,refresh,report}) {
    if (!validPort(port)||port>65535) return {phase:'off',message:'外网直连已关闭。'};
    await cancelFunnelWatcher();
    const state=await refresh();
    const {httpsPort,target,active}=state.funnel||{};
    const needsElevation=windows && state.funnel?.needsElevation;
    if (needsElevation || active && FUNNEL_PORTS.includes(httpsPort) && targetsPort(target,port)) {
      const args=['funnel',`--https=${httpsPort}`,'off'];
      let result=needsElevation ? null : await command(state.cliPath,args,{timeout:5000});
      let elevated;
      if (windows && (needsElevation || !result.ok && permissionDenied.test(result.stderr||''))) {
        report('elevation','请在 Windows 提示中选择「是」。');
        result=await elevatedFunnel(state.cliPath,{command,signal:new AbortController().signal,onOutput:()=>{},timeout:120000,port,action:'disable'});
        elevated=acceptElevated(result,port);
      }
      const updated=await refresh();
      const funnel=elevated || updated.funnel;
      if (!result.ok || funnel?.active || funnel?.needsElevation) {
        const fallback=result.selected || (active?'':null);
        return funnelError('外网直连未能关闭，请重试或运行下面的命令。',fallback===null?null:'tailscale '+(fallback||args.join(' ')));
      }
    }
    return {phase:'off',message:'外网直连已关闭。'};
  }
  async function openFunnelAuth(url) {
    if (!url || funnelAuthUrl(url)!==url) return false;
    await openUrl(url);
    return true;
  }
  return {probe,setup,download,downloadUrl,enableFunnel,disableFunnel,cancelFunnelWatcher,openFunnelAuth,
    get funnelWatching() { return !!funnelWatcher; }};
}

export const probeTailscale = options => createMobileTailscale(options).probe();
