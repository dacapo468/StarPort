import {runAcp} from './acp.mjs';
import {runCli,runAntigravityAttempts} from './cli.mjs';

export async function runAntigravity(input){
  if(input.nativeAcp!==true)return runCli(input);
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
