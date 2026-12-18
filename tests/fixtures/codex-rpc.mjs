import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');let goal=null,turn=0;
const computerCase=process.env.STARPORT_CODEX_COMPUTER_CASE;
function override(key,field){
  const entry=process.argv.find(arg=>arg.startsWith('mcp_servers.')&&arg.includes('.'+field+'='));
  if(!entry)return undefined;
  return key?entry.split('.')[1]:JSON.parse(entry.slice(entry.indexOf('=')+1));
}
async function callComputer(name,args){
  const url=override(false,'url'),token=process.env[override(false,'bearer_token_env_var')];
  const rpc=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,
    Accept:'application/json, text/event-stream','Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  return (await rpc.json()).result;
}
const input=createInterface({input:process.stdin});
input.on('line',line=>{const r=JSON.parse(line);if(!r.method)return;
  const result=data=>send({id:r.id,result:data});
  if(r.method==='initialize')result({userAgent:'test'});
  else if(r.method==='config/read'&&computerCase){
    result({config:{agents:{enabled:false,max_depth:0},shell_environment_policy:{
      exclude:[override(false,'bearer_token_env_var')].filter(Boolean)}}});
  }
  else if(r.method==='experimentalFeature/list'&&computerCase){
    // Native computer use stays on unless the turn disabled it (or the build ignores the override).
    const nativeComputer=computerCase==='native-computer-use'||!process.argv.includes('features.computer_use=false');
    result({data:[...['multi_agent','multi_agent_v2'].map(name=>({name,enabled:false})),{name:'computer_use',enabled:nativeComputer}]});
  }
  else if(r.method==='thread/start'||r.method==='thread/resume'){
    result({thread:{id:'native-thread'},model:computerCase==='model-mismatch'?'wrong-model':'test-model',
      approvalPolicy:computerCase==='mode-mismatch'?'untrusted':r.params.approvalPolicy,
      approvalsReviewer:r.params.approvalsReviewer,sandbox:{type:r.params.sandbox==='danger-full-access'?'dangerFullAccess':'workspaceWrite'}});
  }
  else if(r.method==='thread/goal/get')result({goal});
  else if(r.method==='thread/goal/set'){goal={...goal,...r.params,objective:r.params.objective||goal?.objective,tokensUsed:10,timeUsedSeconds:1};result({goal});send({method:'thread/goal/updated',params:{threadId:'native-thread',goal}});}
  else if(r.method==='thread/goal/clear'){goal=null;result({});}
  else if(r.method==='turn/start'){
    turn++;const id='turn-'+turn;result({turn:{id}});
    if(computerCase){
      assert.ok(!['model-mismatch','mode-mismatch'].includes(computerCase));
      void (async()=>{
        const read=await callComputer('computer_inspect',{});
        const token=JSON.parse(read.content[0].text.split('\n')[1]).controls[0].token;
        const write=()=>callComputer('computer_write_text',{token,text:'CODEX'});
        if(computerCase==='rerouted'){
          void write().catch(()=>{});
          setTimeout(()=>send({method:'model/rerouted',params:{threadId:'native-thread',turnId:id,
            fromModel:'test-model',toModel:'unexpected-model'}}),350);
          return;
        }
        // Ask mode keeps the host card: the first write is declined, the second approved.
        // Auto-approving modes write once without a card.
        if(computerCase==='ask')assert.equal((await write()).structuredContent.summary.errorCode,'approval_required');
        assert.equal((await write()).isError,undefined);
        send({method:'item/agentMessage/delta',params:{threadId:'native-thread',itemId:'item-'+turn,delta:'完成'}});
        send({method:'turn/completed',params:{threadId:'native-thread',turn:{id,status:'completed'}}});
      })().catch(error=>{console.error(error.message);process.exitCode=1;input.close();});
      return;
    }
    setTimeout(()=>{
      send({method:'thread/tokenUsage/updated',params:{threadId:'native-thread',tokenUsage:{last:{totalTokens:1234},total:{totalTokens:999999},modelContextWindow:100000}}});
      send({method:'item/agentMessage/delta',params:{threadId:'native-thread',itemId:'item-'+turn,delta:turn===1?'第一步':'完成'}});
      if(goal&&turn===2){goal.status='complete';send({method:'thread/goal/updated',params:{threadId:'native-thread',goal}});}
      send({method:'turn/completed',params:{threadId:'native-thread',turn:{id,status:'completed'}}});
    },10);
  }else if(r.method==='turn/interrupt'){result({});send({method:'turn/completed',params:{threadId:'native-thread',turn:{id:'turn-'+turn,status:'interrupted'}}});}
});
