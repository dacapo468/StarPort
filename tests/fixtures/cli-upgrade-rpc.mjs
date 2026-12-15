import { writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [version, model, calls, ...args]=process.argv.slice(2);
if(args.includes('--version')){
  console.log('fixture '+version);
  process.exit(0);
}
if(args.includes('--help')&&model==='buddy-native'){
  console.error('fixture: optional help is unavailable');
  process.exit(1);
}
if(args.includes('generate-json-schema')){
  const dir=join(args[args.indexOf('--out')+1],'v2');
  mkdirSync(dir,{recursive:true});
  if(model==='old')writeFileSync(join(dir,'ThreadGoalSetParams.json'),'{}');
  process.exit(0);
}
const acp=args.includes('--acp');
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
createInterface({input:process.stdin}).on('line',line=>{
  const request=JSON.parse(line);
  const result=value=>send({id:request.id,result:value});
  if(request.method==='initialize')return result(acp?{protocolVersion:model==='wrong-acp'?2:1,agentInfo:{version}}:{userAgent:'fixture/'+version});
  if(request.method==='model/list'){
    if(model==='broken')return send({id:request.id,error:{code:-32603,message:'provider unavailable'}});
    const reply=()=>result({data:[{model,displayName:model}]});
    if(model==='slow'){
      writeFileSync(calls+'.catalog-started','');
      void (async()=>{
        for(;;){
          try{await access(calls+'.catalog-release');break;}
          catch(error){if(error.code!=='ENOENT')throw error;}
          await delay(15);
        }
        reply();
      })();
    }else reply();
  }
  if(request.method==='session/new')return result({sessionId:'acp-fixture',...model==='manual'?{}:{models:{currentModelId:model,availableModels:[{modelId:model,name:model}]}}});
  if(request.method==='thread/start'||request.method==='thread/resume'){
    appendFileSync(calls,request.method+' '+model+'\n');
    return result({thread:{id:'upgrade-thread'},model});
  }
  if(request.method==='thread/name/set')return result({});
  if(request.method==='thread/goal/get')return result({goal:null});
  if(request.method==='config/read')return result({config:{}});
  if(request.method==='turn/start'){
    appendFileSync(calls,'turn/start '+model+'\n');
    result({turn:{id:'turn'}});
    setTimeout(()=>{
      send({method:'item/agentMessage/delta',params:{threadId:'upgrade-thread',itemId:'item',delta:model}});
      send({method:'turn/completed',params:{threadId:'upgrade-thread',turn:{id:'turn',status:'completed'}}});
    },request.params.input?.some(input=>input.text?.includes('slow'))?900:5);
  }
});
