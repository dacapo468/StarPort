import { randomInt } from 'node:crypto';
import { clip, fail } from './common.mjs';
import { collabPolicy, hidesConversation, isBlindReviewer } from './collab.mjs';
import { progressSince, upstream } from './prompts.mjs';
import { runSwarmCollaboration } from './swarm-run.mjs';
import { COLLAB_CONSECUTIVE_FAILURE_LIMIT } from '../companion-limits.mjs';
import { withTx } from '../intimacy.mjs';

function entryFor(roles,kind,preferred){
  return roles.find(role=>role.kind===kind&&role.id===preferred)||roles.find(role=>role.kind===kind);
}

export function recordAbandonedCall(session,call,wasRunning){
  if(!session.abandonedOnExit.some(entry=>entry.callId===call.id))
    session.abandonedOnExit.push({callId:call.id,name:call.callee.name,label:call.step.label,wasRunning});
}

// The path includes the current seat. A repeated tail consumes self-call depth,
// and each change of seat consumes one ordinary delegation edge.
export function collaborationCallRestriction(session,chain,target){
  const {template,policy}=session,caller=chain.at(-1);
  if(template.engine!=='orchestrate')return '当前协作不支持编排委派';
  if(target===caller){
    const depth=Object.hasOwn(policy.selfCallDepth??{},caller)?policy.selfCallDepth[caller]:false;
    if(session.seats.get(caller)?.role.kind!=='worker'||!depth)return '当前席位未开启递归自调用';
    const first=chain.findLastIndex(roleId=>roleId!==caller)+1;
    const used=chain.length-1-first;
    if(used>=depth)return `当前席位的递归自调用最多 ${depth} 层`;
  }else{
    if(chain.includes(target))return '不能委派给当前调用链上的上级席位';
    if(!template.links.some(link=>link.from===caller&&link.to===target&&link.action==='delegate'))
      return '当前席位没有通往目标席位的委派连线';
    if(new Set(chain).size>policy.maxDepth)return `协作的调用嵌套最多 ${policy.maxDepth} 层`;
  }
  return null;
}

export function collaborationCallees(session,chain){
  return [...session.seats.values()].filter(seat=>!collaborationCallRestriction(session,chain,seat.role.id))
    .map(({role,companionId,spec})=>({id:companionId,name:spec.name,avatar:spec.avatar,roleId:role.id,role:role.name,prompt:role.prompt,gearName:spec.gearName,provider:spec.provider,model:spec.model,
      ...(role.id===chain.at(-1)?{selfCall:true}:{}),isolated:hidesConversation(role,session.policy,session.template.engine)}));
}

function stepRow(seat,order,verify=false,task=seat.role.prompt){
  return {key:seat.role.id,positionId:seat.role.id,order,label:seat.role.name,companionId:seat.companionId,spec:seat.spec,task,verify};
}

const COUNCIL_STAGES=['第 1 阶段 · 独立初稿','第 2 阶段 · 匿名互评','第 3 阶段 · 综合定稿'];

function councilAnonymizer(seats,drafts){
  const identities=new Set(drafts.map(step=>step.model));
  for(const {role,spec} of seats.values()){
    for(const identity of [role.id,role.name,role.nameEn,spec.name,spec.provider,spec.model])identities.add(identity);
  }
  const patterns=[...identities].filter(Boolean).sort((a,b)=>b.length-a.length).map(identity=>{
    const escaped=identity.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    return /^[\x20-\x7e]+$/.test(identity)?`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`:escaped;
  });
  const pattern=patterns.length?new RegExp(patterns.join('|'),'giu'):null;
  return output=>pattern?output.replace(pattern,'[匿去身份]'):output;
}

function anonymousDrafts(drafts){
  const shuffled=[...drafts];
  for(let i=shuffled.length-1;i>0;i--){
    const j=randomInt(i+1);
    [shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];
  }
  return shuffled.map((draft,index)=>({label:String.fromCharCode(65+index),draft}));
}

export function councilRanking(labels,reviews){
  const totals=new Map(labels.map(label=>[label,0]));
  let count=0;
  for(const review of reviews){
    const lines=review.replace(/\*/g,'').split('\n');
    const ranking=lines.findLast(line=>/^\s*(?:[-–]\s*)?(?:最终排名|FINAL RANKING)\s*[:：]/i.test(line))?.split(/[:：]/,2)[1];
    if(!ranking)continue;
    const order=ranking.split(/[>＞]/).map(part=>part.trim().replace(/^(?:回答|answer)\s*/i,'').toUpperCase());
    if(order.length!==labels.length||new Set(order).size!==labels.length||order.some(label=>!totals.has(label)))continue;
    count++;
    order.forEach((label,index)=>totals.set(label,totals.get(label)+index+1));
  }
  return count?[...totals].map(([label,total])=>({label,average:Math.round(total/count*100)/100,reviews:count}))
    .sort((a,b)=>a.average-b.average||a.label.localeCompare(b.label)):[];
}

export function prepareCollaboration(workflows,chatId,{mountId,collabId,expectedConfig,frozen,modelGrant}={}){
  const records=workflows.collaborationStore;
  const {chat,mount}=frozen?records.checkedSnapshotMount(chatId,frozen):
    records.checkedRunMount(chatId,{mountId,collabId,expectedConfig});
  if(mount.id&&workflows.running(mount.id))throw fail('协作正在运行，请先停止',409);
  const template=records.requireTemplate(mount.collabId);
  const policy=collabPolicy(mount.overrides,template.policy,false,template.engine,template.roles);
  const seats=new Map(template.roles.filter(role=>mount.assignments[role.id]).map(role=>{
    const companionId=mount.assignments[role.id];
    return [role.id,{role,companionId,spec:workflows.snapshotSpec(companionId,mount.seatGears?.[role.id],chat)}];
  }));
  const roles=[...seats.values()].map(seat=>seat.role),preferred=template.result.synthesizer;
  const delegators=new Set(template.links.filter(link=>link.action==='delegate').map(link=>link.from));
  const workerRoleIds=new Set(template.roles.filter(role=>role.kind==='worker').map(role=>role.id));
  const swarmDelegators=new Set(template.links.filter(link=>link.action==='delegate'&&workerRoleIds.has(link.to)).map(link=>link.from));
  const lead=entryFor(roles.filter(role=>delegators.has(role.id)),'lead',preferred),host=entryFor(roles,'synthesizer',preferred),author=entryFor(roles,'author',preferred);
  const swarmLead=entryFor(roles.filter(role=>swarmDelegators.has(role.id)),'lead',preferred);
  const swarmWorkers=roles.filter(role=>role.kind==='worker'&&template.links.some(link=>link.from===swarmLead?.id&&link.to===role.id&&link.action==='delegate'));
  const panelists=roles.filter(role=>role.kind==='panelist'),reviewers=roles.filter(role=>role.kind==='reviewer');
  if(template.engine==='orchestrate'&&!lead)throw fail('请安排一个拥有委派连线的指挥位置',409);
  if(template.engine==='swarm'&&!swarmLead)throw fail('请安排一个拥有委派连线的协调员位置',409);
  if(template.engine==='swarm'&&!swarmWorkers.length)throw fail('请至少安排一个行动席',409);
  if(template.engine==='council'&&(!host||panelists.length<2))throw fail('请安排主持人和至少两个观点席',409);
  if(template.engine==='review'&&!reviewers.length)throw fail('请安排至少一个复核方',409);
  if(modelGrant){
    for(const seat of seats.values())workflows.assertModelCollabSeat(modelGrant,seat);
  }
  // In a review, a lead sets the goal and the bar once before work starts.
  const planner=template.engine==='review'?entryFor(roles,'lead',preferred):null;
  return {chat,mount,template,policy,seats,lead,host,author,panelists,reviewers,planner};
}

// modelGrant is internal capability data from the tool session. API and queue inputs never supply it.
export async function runCollaboration(workflows,chatId,{text:request='',attachments=[],mountId,collabId,expectedConfig,queued=null,workId=null,receipt}={},edit,modelGrant){
  if(request!=null&&(typeof request!=='string'||request.length>100000))throw fail('本次要求最多 100000 字符');
  request=(request||'').trim();
  const attached=await workflows.resolveRunAttachments(attachments);
  if(!request&&!attached.ids.length)throw fail('请输入消息或添加附件');
  const syntheticRequest=!request;
  if(syntheticRequest)request='请查看这些附件。';

  const records=workflows.collaborationStore;
  if(queued){
    const current=workflows.store.queue.get(chatId,queued.id);
    const target=current?.details.collab;
    if(queued.chat_id!==chatId||current?.state!=='dispatching'||current.revision!==queued.revision||
      !target||target.mountId!==mountId||target.collabId!==collabId)
      throw fail('排队消息已改变',409);
    queued=current;
  }
  modelGrant?.assertActive();
  const frozen=queued?.details.collab.snapshot?queued.details.collab:null;
  const selection=prepareCollaboration(workflows,chatId,{mountId,collabId,expectedConfig,frozen,modelGrant});
  let {chat,mount}=selection;
  const {template,policy,seats,lead,host,author,panelists,reviewers,planner}=selection;

  const history=progressSince(edit?.prior??workflows.store.messages(chat.id),null);
  // A draft queued earlier keeps one receipt: the queued row becomes the user message it waited as.
  workId ||= queued?.details?.workId || (queued?'queue:'+queued.chat_id+':'+(queued.client_id||queued.id):null);
  const run=withTx(workflows.db,()=>{
    if(!mount.id&&!modelGrant)mount=records.materializeRunMount(mount);
    const dispatch={collabId:template.id,collabMountId:mount.id,...syntheticRequest?{syntheticRequest}:{}};
    const makeUser=workId=>{
      const user=queued?workflows.store.queue.consume(queued,{...attached.details,dispatch})
        :workflows.store.message(chat.id,'user',null,request,'complete',{...attached.details,dispatch,workId},{editId:edit?.messageId});
      if(chat.title==='新对话')chat=workflows.store.updateChat(chat.id,{title:request.replace(/\s+/g,' ').slice(0,36)});
      return user;
    };
    return workflows.createRun(chat,{kind:'collab',workId,title:`协作「${template.name}」`,mountId:mount.id,collabMountId:mount.id,
      collabId:template.id,collabName:template.name,collabEngine:template.engine,trigger:modelGrant?'call':'collab',
      ...modelGrant?{caller:{id:modelGrant.callerId,name:modelGrant.callerName},userMessageId:modelGrant.userMessageId}:{}
    },{makeUser:modelGrant?undefined:makeUser,receipt,deferPublish:true,edit,targets:{mountId:mount.id,collabId:template.id,
        seats:[...seats].map(([roleId,{companionId}])=>({roleId,companionId}))}});
  });
  run.seatSummary=records.seatSnapshot(mount,chat);
  run.seatVersion=records.seatVersion(run.seatSummary);
  for(const {companionId} of seats.values())run.companions.add(companionId);
  workflows.publishRun(run,{truncated:!!edit});
  const session={template,policy,seats,request,history,userMessageId:run.user?.id||modelGrant?.userMessageId,modelGrant,attachmentIds:attached.ids,children:new Set(),seatDesks:new Map(),companionHealth:new Map(),abandonedOnExit:[],callCount:0,callSeq:new Map(),closing:false};
  run.collab=session;
  const card=run.card.details.workflowRun;
  const markFailure=(status,reason)=>{card.status=status;card.failureReason=reason;};
  const stepFailure=step=>step.error||`「${step.label}」未完成。`;
  const context={mode:'collab',collabRunId:run.id,session,attachmentIds:attached.ids};
  function add(role,order,attempt=0,verify=false,phase=0){
    const row=stepRow(seats.get(role.id),order,verify);
    if(phase)row.stageName=COUNCIL_STAGES[phase-1];
    if(phase===2){row.key='peer-review:'+row.key;row.task=COUNCIL_STAGES[1];}
    return workflows.addStep(run,row,attempt);
  }
  function execute(step,extra){return workflows.runStep(run,chat,step,{...context,...extra});}
  async function parallel(steps,extra){
    let next=0;
    await Promise.all(Array.from({length:Math.min(policy.maxParallel,steps.length)},async()=>{
      while(next<steps.length){
        const step=steps[next++];
        if(run.stopped)step.status='stopped';else await execute(step,extra);
      }
    }));
  }
  workflows.launch(run,async()=>{
    if(template.engine==='swarm'){
      await runSwarmCollaboration({workflows,run,chat,mount,session});
      return;
    }
    if(template.engine==='orchestrate'){
      const step=add(lead,1);
      try{await execute(step);}
      finally{
        session.closing=true;
        const children=[...session.children];
        for(const child of children){
          if(!run.stopped&&child.parent===run&&!child.settled&&!child.stopped)recordAbandonedCall(session,child,true);
          workflows.stopCollabCall(child,'指挥工位已结束，未完成的调用已停止');
        }
        await Promise.allSettled(children.map(child=>child.promise));
      }
      if(run.stopped)return;
      if(step.status!=='done'){markFailure('failed',stepFailure(step));return;}
      if(session.abandonedOnExit.length){
        const running=session.abandonedOnExit.some(entry=>entry.wasRunning);
        const seats=[...new Set(session.abandonedOnExit.map(({name,label})=>label&&label!==name?`${name} · ${label}`:name))].join('、');
        const reason=`指挥席在未取回${running?'在途':'已派发'}伙伴（${seats}）结果前结束了回合，${running?'未完成的调用已被停止，':''}协作未完成。`;
        markFailure('failed',reason);
        card.notes.push(reason);
        return;
      }
      const entries=[...session.companionHealth.values()];
      const exhausted=entries.filter(health=>health.disabled);
      const abandoned=entries.filter(health=>!health.disabled&&health.consecutiveFailures>0);
      const budgetExhausted=session.callCount>=BigInt(policy.maxCalls),hadFailure=entries.some(health=>health.failures>0);
      const names=partners=>partners.map(({name})=>`「${name}」`).join('、');
      const limit=COLLAB_CONSECUTIVE_FAILURE_LIMIT;
      if(session.delegationCollected){
        if(exhausted.length)card.notes.push(`伙伴${names(exhausted)}连续失败 ${limit} 次，已停止继续调用。`);
        if(abandoned.length&&!budgetExhausted)card.notes.push(`伙伴${names(abandoned)}失败后未重试满 ${limit} 次即停止调用。`);
      }else if(exhausted.length&&!abandoned.length){
        card.notes.push(`伙伴${names(exhausted)}连续失败 ${limit} 次，已停止继续调用，由指挥席兜底完成。`);
      }else if(hadFailure&&budgetExhausted){
        card.notes.push(`本次协作已达到调用上限（${policy.maxCalls} 次）且未取得伙伴完成结果，由指挥席兜底完成。`);
      }else{
        const reason=abandoned.length?`，且对失败伙伴${names(abandoned)}未重试满 ${limit} 次即放弃`:'';
        markFailure('failed',`指挥席未通过星港调用工具取得任何伙伴的完成结果${reason}，协作未完成。`);
        card.notes.push(card.failureReason);
      }
    }else if(template.engine==='council'){
      const steps=panelists.map(role=>add(role,1,0,false,1));
      await parallel(steps);
      if(run.stopped)return;
      const successes=steps.filter(step=>step.status==='done');
      const issues=steps.filter(step=>step.status!=='done').map(step=>`${step.label}（${step.companionName}）失败：${step.error||'没有完成'}`);
      card.notes.push(...issues);
      if(!successes.length){markFailure('failed','观点席均未完成，无法汇总。');return;}
      let peerReport='';
      let order=2;
      if(policy.peerReview&&successes.length>=2){
        if(steps.length+panelists.length+1<=BigInt(policy.maxCalls)){
          const anonymize=councilAnonymizer(seats,successes);
          const drafts=anonymousDrafts(successes);
          const peerEvidence=drafts.map(({label,draft})=>`### 回答 ${label}\n${clip(anonymize(draft.output),6000)}`).join('\n\n');
          const reviewSteps=panelists.map(role=>add(role,2,0,false,2));
          await parallel(reviewSteps,{peerEvidence,anonymize});
          if(run.stopped)return;
          const reviews=reviewSteps.filter(step=>step.status==='done').map(step=>step.output);
          card.councilRanking=councilRanking(drafts.map(entry=>entry.label),reviews);
          const mapping=drafts.map(({label,draft})=>`${label} = ${draft.label}（${draft.companionName}）`).join('、');
          const averages=card.councilRanking.map(({label,average,reviews})=>`${label}: ${average}（${reviews} 份有效排名）`).join('、');
          peerReport=['## 匿名互评','回答对应：'+mapping,averages&&'平均排名：'+averages,
            ...reviews.map((review,index)=>`### 匿名点评 ${index+1}\n${review}`)].filter(Boolean).join('\n\n');
          if(reviews.length<reviewSteps.length)issues.push('部分匿名互评未完成，请根据已有初稿和点评汇总。');
          order=3;
        }else card.notes.push('调用上限不足以完成匿名互评，已直接综合初稿。');
      }
      const step=add(host,order,0,false,3);
      await execute(step,{upstream:successes,issues,peerReport});
      if(!run.stopped&&step.status!=='done')markFailure('failed',stepFailure(step));
    }else{
      let issues=[],plan='';
      if(planner){
        const step=add(planner,1);
        await execute(step);
        if(run.stopped)return;
        if(step.status==='done')plan=step.output;
        else if(planner.required){markFailure('failed',stepFailure(step));return;}
        else card.notes.push('目标与标准没有定成，已按用户要求直接开始。');
      }
      const first=planner?2:1;
      for(let attempt=0;!run.stopped;attempt++){
        const draft=author?add(author,2*attempt+first,attempt):null;
        if(draft){
          await execute(draft,{issues,plan});
          if(run.stopped)return;
          if(draft.status!=='done'){markFailure('failed',stepFailure(draft));return;}
        }
        const steps=reviewers.map(role=>add(role,draft?draft.order+1:first,attempt,true));
        await parallel(steps,{upstream:draft?[draft]:[],directReview:!draft,plan});
        if(run.stopped)return;
        const rejected=steps.filter(step=>step.verdict==='fail');
        if(rejected.length&&author&&attempt<policy.maxRetries){
          const visible=rejected.filter(step=>!isBlindReviewer(seats.get(step.positionId).role,policy));
          const blind=rejected.filter(step=>!visible.includes(step));
          issues=[upstream(visible),...blind.map(step=>clip(step.output,8000))].filter(Boolean);
          card.notes.push(`第 ${attempt+1} 轮验收未通过，已打回修订。`);
          continue;
        }
        const failed=steps.find(step=>step.status!=='done');
        if(failed)markFailure('failed',stepFailure(failed));
        else if(rejected.length)markFailure('verify-failed',`复核未通过：${rejected.map(step=>step.label).join('、')}。`);
        else if(template.result.requireVerdict&&steps.some(step=>step.verdict!=='pass'))
          markFailure('verify-failed','复核方没有给出明确验收结论。');
        else if(steps.every(step=>step.verdict==='pass'))card.status='passed';
        else card.status='done';
        return;
      }
    }
  });
  return modelGrant?run:run.response;
}
