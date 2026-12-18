import {runAcp} from './acp.mjs';
import {runCli,runAntigravityAttempts} from './cli.mjs';
import {antigravitySettings} from './antigravity-startup.mjs';

export async function runAntigravity(input){
  if(input.turnMcp?.computer&&input.nativeAcp!==true)throw Object.assign(new Error('电脑操作需要 Antigravity 原生 ACP。'),{beforeLaunch:true});
  if(input.nativeAcp!==true)return runCli(input);
  if(input.options.sandbox===false&&input.antigravitySettingsFile&&
    antigravitySettings(input.antigravitySettingsFile).enableTerminalSandbox===true)
    throw new Error('Antigravity 用户级终端沙箱仍处于开启状态。请在星港的 Antigravity 全局权限中关闭终端沙箱。');
  if(input.turnMcp?.computer)return runAcp(input);
  let opened=false;
  const emit=event=>{if(event.type==='session')opened=true;input.emit(event);};
  try{return await runAntigravityAttempts({...input,emit},runAcp);}
  catch(error){
    // A legacy conversation may be absent from the ACP session store. This
    // fallback is only marked by the adapter before it sends any prompt.
    if(opened||!error.antigravityLegacySession||input.signal?.aborted)throw error;
    return runCli(input);
  }
}
