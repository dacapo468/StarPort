import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec, childEnvironment } from './process.mjs';
import { effortChoices } from './effort.mjs';
import {requireClaudeNetworkProtection} from './claude-network.mjs';
import {realFile} from './cli-identity.mjs';

const metadataScript=fileURLToPath(new URL('../scripts/deepseek-desktop-metadata.cjs',import.meta.url));
const cliMetadataScript=fileURLToPath(new URL('../scripts/deepseek-cli-metadata.mjs',import.meta.url));

// Run the official desktop's Node entry directly; never execute a batch shell.
export function deepseekDesktopRuntime(launcher) {
  if(basename(launcher).toLowerCase()==='deepseek harness.exe')
    launcher=join(dirname(launcher),'resources','runtime','cli','bin','dsh.cmd');
  if(basename(launcher).toLowerCase()!=='dsh.cmd'||!existsSync(launcher))return null;
  const bin=dirname(launcher);
  if(!bin.replaceAll('\\','/').toLowerCase().endsWith('/resources/runtime/cli/bin'))return null;
  const root=resolve(bin,'../../../..'),command=join(root,'DeepSeek Harness.exe');
  const archive=join(root,'resources','app.asar');
  if(!existsSync(command)||!existsSync(archive))return null;
  let entry=join(archive,'dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js');
  try{
    const wrapper=readFileSync(launcher,'utf8');
    const target=/^\s*"%~dp0[^"%\r\n]*DeepSeek Harness\.exe"\s+--expose-internals\s+"%~dp0([^"%\r\n]+\.[cm]?js)"\s+%\*\s*$/im.exec(wrapper);
    if(target){
      const candidate=resolve(bin,target[1].replace(/[\\/]/g,sep));
      if(candidate.startsWith(archive+sep))entry=candidate;
    }
  }catch{}
  return {command,prefixArgs:['--expose-internals',entry],env:{ELECTRON_RUN_AS_NODE:'1'}};
}

export function isDeepseekDesktop(runtime) {
  return runtime?.env?.ELECTRON_RUN_AS_NODE==='1'&&runtime.prefixArgs?.[0]==='--expose-internals'&&
    basename(runtime.command).toLowerCase()==='deepseek harness.exe'&&
    (runtime.prefixArgs[1]||'').startsWith(join(dirname(runtime.command),'resources','app.asar')+sep);
}

async function readMetadata(runtime,cwd,command,args,run,signal) {
  await requireClaudeNetworkProtection(runtime);
  const result=await run(command,args,
    {cwd,env:childEnvironment(runtime.env),timeout:15000,maxBuffer:2*1024*1024,windowsHide:true,signal});
  const metadata=JSON.parse(result.stdout);
  return {...metadata,models:metadata.models.map(({reasoning,...model})=>({...model,effort:Array.isArray(reasoning?.efforts)?
    effortChoices(reasoning.efforts.map(e=>({value:e.id,label:e.name,description:e.description})),{defaultLevel:reasoning.defaultEffort}):null}))};
}

export async function deepseekDesktopMetadata(runtime,cwd,run=exec,{provider='',model='',signal}={}) {
  const [,entry,...args]=runtime.prefixArgs;
  return readMetadata(runtime,cwd,runtime.command,['--expose-internals',metadataScript,entry,provider,model,...args],run,signal);
}

export function deepseekCliInvocation(runtime) {
  const command=realFile(runtime.command);
  const args=runtime.prefixArgs||[];
  if(/\.[cm]?js$/i.test(command))return {entry:command,args};
  const index=args.findIndex(arg=>/\.[cm]?js$/i.test(arg));
  return index<0?null:{entry:realFile(args[index]),args:args.slice(index+1)};
}

export async function deepseekCliMetadata(runtime,cwd,{provider='',model='',signal}={}) {
  const invocation=deepseekCliInvocation(runtime);
  if(!invocation)return {models:[],source:'manual'};
  const {entry,args}=invocation;
  return readMetadata(runtime,cwd,process.execPath,[cliMetadataScript,entry,provider,model,...args],exec,signal);
}
