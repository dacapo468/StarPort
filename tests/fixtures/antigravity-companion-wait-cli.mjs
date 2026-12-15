import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const command=fileURLToPath(new URL('../../scripts/context-tool.mjs',import.meta.url));
const tool=async(name,...args)=>JSON.parse((await promisify(execFile)(process.execPath,[command,name,...args])).stdout);
const send=event=>console.log(JSON.stringify(event));
const args=process.argv.slice(2),conversation=args[args.indexOf('--conversation')+1];
const {mode}=JSON.parse(readFileSync('scenario.json','utf8'));
const lines=createInterface({input:process.stdin});
for await(const line of lines){
  const prompt=JSON.parse(line).message.content;
  appendFileSync('turns.ndjson',JSON.stringify({prompt,args,pid:process.pid})+'\n');
  let response='正在等待';
  if(!prompt.startsWith('（星港）以下伙伴调用')){
    if(mode==='exhausted'||mode==='settled'){
      const audit=await tool('starport_companion_call','--companion','inspector','--task','审查');
      assert.equal((await tool('starport_companion_wait','--callId',audit.callId,'--seconds','5')).status,'done');
    }
    const work=await tool('starport_companion_call','--companion','builder','--task','执行');
    if(mode==='running'){
      const wait=await tool('starport_companion_wait','--callId',work.callId,'--seconds','1');
      assert.equal(wait.status,'running');
    }
    if(mode==='settled'||mode==='stop'){
      while(!existsSync('lead-ready'))await delay(20);
    }
  }else if(!['exhausted','settled'].includes(mode)){
    if(mode==='exit')assert.equal(conversation,'mock-wait-session');
    const [,callId]=prompt.match(/^- (call_\w+) · Sol/m)||[];
    assert.ok(callId);
    let result;
    do{result=await tool('starport_companion_wait','--callId',callId,'--seconds','3');}while(result.status==='running');
    assert.equal(result.status,'done');
    response='终稿：'+result.output;
  }
  const result={conversation_id:'mock-wait-session',status:'SUCCESS',response};
  if(mode==='exit'&&response==='正在等待'){
    // Exit without consuming another input, after flushing the result.
    lines.close();process.stdin.pause();
    process.stdout.write(JSON.stringify({event:'result',result})+'\n',()=>process.exit(0));
    break;
  }
  send({event:'result',result});
}
