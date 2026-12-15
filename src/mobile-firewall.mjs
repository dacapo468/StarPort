import { mobileCommand } from './mobile-tailscale.mjs';

const RULE='StarPort Mobile Direct';
const SHOW=['advfirewall','firewall','show','rule',`name=${RULE}`];

export function createMobileFirewall({platform=process.platform,command=mobileCommand,now=Date.now}={}) {
  let cached, checking, changing;
  const supported=platform==='win32';
  const describe=(port,values)=>({platform,supported,checked:false,allowed:false,port,...values});
  async function inspect(port) {
    const found=await command('netsh.exe',SHOW);
    if (!found.ok) return describe(port,{checked:Number.isInteger(found.error?.code)});
    // Netsh labels are localized. Inspect the effective port, direction and scope by property name.
    const filter=`$r = Get-NetFirewallRule -PolicyStore ActiveStore -DisplayName '${RULE}' -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' -and $_.Profile -eq 'Any' };
foreach ($item in $r) { $p = $item | Get-NetFirewallPortFilter; $a = @($item | Get-NetFirewallAddressFilter | Select-Object -ExpandProperty RemoteAddress);
if ($p.Protocol -eq 'TCP' -and (@($p.LocalPort) -join ',') -eq '${port}' -and $a.Count -eq 2 -and $a -contains 'LocalSubnet' -and ($a -contains '100.64.0.0/10' -or $a -contains '100.64.0.0/255.192.0.0')) { Write-Output 'allowed'; break } }`;
    const result=await command('powershell.exe',['-NoProfile','-NonInteractive','-Command',filter],{timeout:6000});
    return describe(port,{checked:result.ok,allowed:result.ok&&result.stdout.trim()==='allowed'});
  }
  async function status(port,{force=false}={}) {
    if (!supported||!port) return describe(port);
    if (checking?.port===port&&!force) return checking.promise;
    if (!force&&cached?.result.port===port&&now()-cached.at<15000) return cached.result;
    const check={port,promise:inspect(port).then(result => {
      if (checking===check) cached={result,at:now()};
      return result;
    }).finally(() => { if (checking===check) checking=null; })};
    checking=check;
    return check.promise;
  }
  function allow(port) {
    if (!supported) throw Object.assign(Error('仅 Windows 支持自动放行防火墙。'),{status:400});
    if (!Number.isInteger(port)||port<1||port>65535) throw Object.assign(Error('请先开启手机连接。'),{status:409});
    if (changing) return changing;
    const prefix=`advfirewall firewall`;
    const add=`${prefix} add rule name="${RULE}" dir=in action=allow protocol=TCP localport=${port} remoteip=localsubnet,100.64.0.0/10 profile=any`;
    // One elevated helper performs both operations, so Windows prompts only once.
    const elevated=`& "$env:SystemRoot\\System32\\netsh.exe" ${prefix} delete rule name="${RULE}" | Out-Null; & "$env:SystemRoot\\System32\\netsh.exe" ${add} | Out-Null; exit $LASTEXITCODE`;
    const encoded=Buffer.from(elevated,'utf16le').toString('base64');
    const launch=`$p=Start-Process -FilePath "$PSHOME\\powershell.exe" -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${encoded}' -ErrorAction Stop; exit $p.ExitCode`;
    changing=(async () => {
      const result=await command('powershell.exe',['-NoProfile','-NonInteractive','-Command',launch],{timeout:120000});
      if (!result.ok) throw Object.assign(Error('防火墙设置未完成。请在 Windows 提示中选择「是」后重试。'),{status:409});
      const checked=await status(port,{force:true});
      if (!checked.allowed) throw Object.assign(Error('未检测到生效的防火墙规则，请检查 Windows 防火墙。'),{status:409});
      return checked;
    })().finally(() => { changing=null; });
    return changing;
  }
  return {status,allow};
}
