import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { deepseekConfiguredModels } from '../src/models.mjs';
import { effortChoices } from '../src/effort.mjs';

async function metadata(){
  const require=createRequire(process.argv[2]);
  const load=name=>import(pathToFileURL(require.resolve(name)).href);
  const yaml=await load('js-yaml');
  let settings={};
  try{
    const file=join(process.env.DSH_HOME||join(homedir(),'.dsh'),'settings.yaml');
    settings=yaml.load(await readFile(file,'utf8'))||{};
  }catch(error){if(error.code!=='ENOENT')throw error;}
  const adapter=await load('@deepseek-ai/dsh-llm-deepseek');
  const connection=adapter.resolveAdapterOptions(settings['llm-deepseek']||{});
  const native=new adapter.DeepSeekAdapter({options:()=>connection});
  const models=deepseekConfiguredModels(settings,connection.models);
  for(const model of models){
    if(model.provider==='deepseek-official'){
      const {reasoning,context}=await native.resolveModel(model.provider,model.id);
      if(Number.isSafeInteger(connection.models.find(row=>row.id===model.id)?.contextWindow)&&
        Number.isSafeInteger(context?.contextWindow)&&context.contextWindow>0)
        model.contextWindow=context.contextWindow;
      model.effort=reasoning?effortChoices(reasoning.efforts.map(e=>({value:e.id,label:e.name,description:e.description})),{defaultLevel:reasoning.defaultEffort}):effortChoices([]);
    }else{
      const configured=settings['llm-pi-ai']?.providers?.[model.provider]?.models?.find(m=>m.id===model.id);
      model.effort=configured?.reasoningEfforts===false?effortChoices([]):configured?.reasoningEfforts?
        effortChoices(Object.keys(configured.reasoningEfforts),{source:'configured'}):null;
    }
  }
  const saved=settings['agent-default-model']||{};
  const selection=Object.fromEntries(['provider','model','reasoningEffort']
    .filter(key=>typeof saved[key]==='string').map(key=>[key,saved[key]]));
  return {models,source:'configured',selection};
}

try{process.stdout.write(JSON.stringify(await metadata()));}
catch{process.stderr.write('Unable to read installed DeepSeek model configuration.\n');process.exitCode=1;}
