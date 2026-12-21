import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,isAbsolute} from 'node:path';
import {createServer,stdio} from './server.mjs';
import {createOperator} from './operator.mjs';
import {driverFiles,allowedWindows,directPath,powershell} from '../../src/computer-use/maa-runtime.mjs';
import {windowsDriver} from '../../src/computer-use/maa-driver.mjs';

function launchPanel(onAction,onClose){
  // The UI's pipes are distinct from the client's MCP streams. All messages are
  // data, never command fragments. This helper has no socket or global hotkeys.
  const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',
    "$ErrorActionPreference='Stop';"+
    "Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Web.Extensions "+
    "-TypeDefinition ([IO.File]::ReadAllText([IO.Path]::Combine($pwd.Path,'panel.cs')));"+
    "[BackgroundOperatorPanel]::Run()"],
  {cwd:fileURLToPath(new URL('.',import.meta.url)),windowsHide:true,stdio:['pipe','pipe','inherit']});
  child.once('exit',onClose);
  child.once('error',onClose);
  child.stdin.on('error',onClose);
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  lines.on('line',line=>{
    try{
      const msg=JSON.parse(line);
      if(msg.op==='close'){onClose();return;}
      void onAction(msg).catch(onClose);
    }catch{onClose();}
  });
  lines.once('close',onClose);
  return {
    display(data){if(child.stdin.writable)child.stdin.write(JSON.stringify(data)+'\n');},
    close(){child.stdin.end();}
  };
}

// A distinct export makes a mismatched practice client fail at import time
// instead of silently starting an older, unrestricted operator.
export async function startPractice(port){
  if(typeof port!=='string'||!/^[1-9]\d{3,4}$/.test(port)||Number(port)>65535)throw Error('Invalid practice port');
  return start({practiceOrigin:'http://localhost:'+port});
}
export async function start({practiceOrigin,controlsOnly=false,localOCR=false}={}){
  if(localOCR&&(controlsOnly||practiceOrigin))throw Error('Invalid observation mode');
  allowedWindows();
  if(!isAbsolute(process.env.LOCALAPPDATA||''))throw Error('local_data_unavailable');
  const root=join(process.env.LOCALAPPDATA,'StarPort','BackgroundAgent');
  await mkdir(root,{recursive:true});
  await directPath(root,true);
  const files=driverFiles(root,{custom:null});
  let panel,closing;
  const operator=createOperator({files,controlsOnly,localOCR,native:windowsDriver(root,files),practiceOrigin,display:state=>panel?.display(state)});
  const server=createServer({
    controlsOnly,localOCR,call:operator.call,
    connected:name=>{
      if(closing)return;
      panel=launchPanel(operator.local,stop);
      operator.identify(name);
      void operator.local({op:'init'}).catch(stop);
    },
    closed:stop,
  });
  function stop(){
    if(closing)return closing;
    closing=Promise.resolve().then(async()=>{
      const cleanup=operator.close();
      panel?.close();
      await Promise.allSettled([cleanup,server.close()]);
      process.stdin.pause();
    });
    return closing;
  }
  for(const event of ['SIGINT','SIGTERM','SIGHUP'])process.once(event,stop);
  process.stdin.once('end',stop);
  process.stdin.once('error',stop);
  process.stdout.once('error',stop);
  await server.connect(stdio());
}
export const clientConfig=({controlsOnly=false,localOCR=false}={})=>{
  if(localOCR&&controlsOnly)throw Error('Invalid observation mode');
  return {mcpServers:{
    'windows-background':{command:process.execPath,args:[fileURLToPath(import.meta.url),
      ...controlsOnly?['--controls-only']:localOCR?['--local-ocr']:[]]},
  }};
};
export function codexConfig(options){
  const target=clientConfig(options).mcpServers['windows-background'];
  return ['[mcp_servers.windows-background]','command = '+JSON.stringify(target.command),
    'args = '+JSON.stringify(target.args),'startup_timeout_sec = 35','tool_timeout_sec = 60',''].join('\n');
}

if(import.meta.main){
  const flags=process.argv.slice(2),controlsOnly=flags.includes('--controls-only');
  const localOCR=flags.includes('--local-ocr');
  const commands=flags.filter(f=>f!=='--controls-only'&&f!=='--local-ocr');
  if(new Set(flags).size!==flags.length||controlsOnly&&localOCR||commands.length>1||commands.some(f=>!['--config','--config-codex'].includes(f))){
    process.stderr.write('Usage: main.mjs [--config | --config-codex] [--controls-only | --local-ocr]\n');
    process.exitCode=2;
  }else if(commands[0]==='--config')process.stdout.write(JSON.stringify(clientConfig({controlsOnly,localOCR}),null,2)+'\n');
  else if(commands[0]==='--config-codex')process.stdout.write(codexConfig({controlsOnly,localOCR}));
  else start({controlsOnly,localOCR}).catch(()=>{
    process.stderr.write('Unable to start Windows Background Agent. Check Windows x64, Node.js 24 and local data permissions.\n');
    process.exitCode=1;
  });
}
