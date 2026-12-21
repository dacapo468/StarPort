// A single local task bound to one user grant. Reuse the portable MCP
// server, its authorization panel and the original Windows drivers.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdir} from 'node:fs/promises';
import {join,isAbsolute,resolve} from 'node:path';
import {Client} from '../BackgroundAgent/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {InMemoryTransport} from '../BackgroundAgent/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';
import {createServer} from '../BackgroundAgent/apps/background-agent/server.mjs';
import {createOperator} from '../BackgroundAgent/apps/background-agent/operator.mjs';
import {driverFiles,allowedWindows,directPath,powershell} from '../BackgroundAgent/src/computer-use/maa-runtime.mjs';
import {windowsDriver} from '../BackgroundAgent/src/computer-use/maa-driver.mjs';

function launch(receive,stop){
  const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',
    "$ErrorActionPreference='Stop';"+
    "Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Web.Extensions "+
    "-TypeDefinition ([IO.File]::ReadAllText([IO.Path]::Combine($pwd.Path,'panel.cs')));"+
    "[BackgroundOperatorPanel]::Run()"],
    {cwd:resolve(import.meta.dirname,'../BackgroundAgent/apps/background-agent'),windowsHide:true,stdio:['pipe','pipe','ignore']});
  child.once('exit',stop);child.once('error',stop);child.stdin.on('error',stop);
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  lines.once('close',stop);
  lines.on('line',line=>{
    try{
      const m=JSON.parse(line);
      if(m.op==='close')return stop();
      void receive(m).catch(stop);
    }catch{stop();}
  });
  return {
    show(state){if(child.stdin.writable)child.stdin.write(JSON.stringify(state)+'\n');},
    close(){child.stdin.end();}
  };
}
export function oneGrant({stop,show,local,unlock}){
  let locked=false,released=false;
  const end=()=>{if(!released){released=true;stop();}};
  return {
    async receive(m){
      if(released)return;
      if(m.op==='stop'){end();return;}
      if(locked&&m.op!=='answer')return;
      // This example is strict about keeping the window minimized.
      if(m.op==='use'&&m.allowRestore){end();return;}
      await local(m);
    },
    display(state){
      if(released)return;
      if(locked&&(!state.ready||!state.granted||state.stopping||state.stopError))return end();
      show(state);
      if(!locked&&state.granted&&state.ready){
        locked=true;
        unlock({auto:!!state.auto,read:!!state.allowRead,edit:!!state.allowEdit});
      }
    }
  };
}

export async function openSession(signal,stop,{controlsOnly=false}={}){
  allowedWindows();
  if(!isAbsolute(process.env.LOCALAPPDATA||''))throw Error('Local data unavailable');
  const root=join(process.env.LOCALAPPDATA,'StarPort','BackgroundAgent');
  await mkdir(root,{recursive:true});
  await directPath(root,true);
  const files=driverFiles(root,{custom:null});
  signal.throwIfAborted();
  const [a,b]=InMemoryTransport.createLinkedPair();
  const connected=Promise.withResolvers(),ready=Promise.withResolvers();
  let panel,cleaning;
  const operator=createOperator({files,native:windowsDriver(root,files),controlsOnly,display:state=>scope.display(state)});
  const scope=oneGrant({stop,local:operator.local,show:s=>panel?.show(s),unlock:ready.resolve});
  const client=new Client({name:'本机指令 · Ollama',version:'0.3.0'});
  const server=createServer({call:operator.call,closed:stop,controlsOnly,connected:name=>connected.resolve(name)});
  client.onclose=stop;
  const onAbort=()=>{void close().catch(()=>{});};
  function close(){
    if(cleaning)return cleaning;
    return cleaning=Promise.resolve().then(async()=>{
      signal.removeEventListener('abort',onAbort);
      const cleanup=operator.close();
      panel?.close();
      const states=await Promise.allSettled([cleanup,client.close(),server.close()]);
      if(states.some(s=>s.status==='rejected'))throw Error('Close unconfirmed');
    });
  }
  signal.addEventListener('abort',onAbort,{once:true});
  const aborted=new Promise(resolve=>signal.addEventListener('abort',()=>resolve(null),{once:true}));
  try{
    await server.connect(b);
    await client.connect(a,{signal});
    const name=await Promise.race([connected.promise,aborted]);
    signal.throwIfAborted();
    const list=(await client.listTools({},{signal})).tools;
    signal.throwIfAborted();
    panel=launch(scope.receive,stop);
    operator.identify(name);
    await scope.receive({op:'init'});
    return {list,close,ready:Promise.race([ready.promise,aborted]),
      call:(name,args)=>{
        signal.throwIfAborted();
        return client.callTool({name,arguments:args},undefined,{signal,timeout:60000});
      }};
  }catch(e){
    await close();
    throw e;
  }
}
