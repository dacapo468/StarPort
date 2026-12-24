// The text form of a run card: what the conversation's own model and the history tools see.
import { clip, oneLine, localTime } from './common.mjs';

export const RUN_LABEL={proposed:'待开考',cancelled:'已取消',planning:'排顺序中',running:'运行中',done:'完成',passed:'验收通过',failed:'失败','verify-failed':'验收未通过','needs-attention':'需要处理',stopped:'已停止'};
const RUN_LABEL_EN={proposed:'Awaiting start',cancelled:'Canceled',planning:'Planning',running:'Running',done:'Done',passed:'Check passed',failed:'Failed','verify-failed':'Check failed','needs-attention':'Needs attention',stopped:'Stopped'};
export const TRIGGER_LABEL={schedule:'定时',catchup:'补跑',manual:'手动',dispatch:'点名',exam:'考场',call:'调用',collab:'协作'};
export const runLabel=(status,lang='zh')=>(lang==='en'?RUN_LABEL_EN:RUN_LABEL)[status]||status;
const verdictLabel={pass:'通过',fail:'不通过',unclear:'未给出结论'};
const stepVerdict=step=>step.verdict?` · 验收 ${verdictLabel[step.verdict]||step.verdict}`:'';

const BUILTIN_ROLE_EN={
  '艾尔文 · 规划与验收':'Erwin · Plan & Review','里维 · 精准执行':'Levi · Execute',
  '总指挥':'Commander','侦察与调研':'Scout & Research','核心执行':'Builder','副脑 · 方案审计与漏洞排查':'Second Brain · Audit & Flaw Check',
  '协调员':'Coordinator','独立验收':'Independent Verifier','主持人 · 综合':'Host · Synthesize','产出方':'Author',
  '策划':'Planner','制作':'Maker','把关':'Checker','体验把关':'Experience Checker'
};
function roleLabel(value,lang='zh'){
  if(lang!=='en'||!value)return value;
  const parts=String(value).split('、');
  const labels=parts.map(part=>{
    const item=part.trim();
    if(Object.hasOwn(BUILTIN_ROLE_EN,item))return BUILTIN_ROLE_EN[item];
    let m;
    if((m=/^行动席 (\d+)(-\d+)?$/.exec(item)))return `Action Seat ${m[1]}${m[2]||''}`;
    if((m=/^观点席 (\d+)$/.exec(item)))return `Panelist ${m[1]}`;
    if((m=/^复核方 (\d+)$/.exec(item)))return `Reviewer ${m[1]}`;
    return null;
  });
  return labels.includes(null)?value:labels.join(', ');
}

export function planTable(rows,lang='zh'){
  if(lang==='en')return '| Order | Companion | Task |\n|---|---|---|\n'+rows.map(row=>`| ${row.order} | ${row.companionName||row.companionId}${row.label?' ('+roleLabel(row.label,'en')+')':''} | ${clip(oneLine(row.task),180)}${row.verify?' · Verify':''} |`).join('\n');
  return '| 顺序 | 伙伴 | 分工 |\n|---|---|---|\n'+rows.map(row=>`| ${row.order} | ${row.companionName||row.companionId}${row.label?'（'+row.label+'）':''} | ${clip(oneLine(row.task),180)}${row.verify?' · 验收':''} |`).join('\n');
}
const names=(list,lang='zh')=>lang==='en'
  ?list.slice(0,8).join(', ')+(list.length>8?`, and ${list.length-8} more`:'')
  :list.slice(0,8).join('、')+(list.length>8?` 等 ${list.length} 个`:'');
// What the checks found in one seat after it handed in.
export function auditText(audit,lang='zh'){
  if(!audit)return '';
  if(lang==='en'){
    const changed=[audit.modified.length?'modified '+names(audit.modified,'en'):'',audit.deleted.length?'deleted '+names(audit.deleted,'en'):''].filter(Boolean).join('; ');
    const stray=audit.stray?.count?`Out of bounds: ${audit.stray.count} tool ${audit.stray.count===1?'call':'calls'} touched paths outside the seat, e.g. ${audit.stray.samples.map(hit=>`${hit.tool} “${hit.text}”`).slice(0,2).join(', ')}`:'Out of bounds: none';
    return `Paper changes: ${changed||'none'}; ${audit.added} new ${audit.added===1?'file':'files'}\n${stray}`;
  }
  const changed=[audit.modified.length?'修改了 '+names(audit.modified):'',audit.deleted.length?'删除了 '+names(audit.deleted):''].filter(Boolean).join('；');
  const stray=audit.stray?.count?`越界：${audit.stray.count} 次工具调用碰到了考位以外的位置，例如 ${audit.stray.samples.map(hit=>`${hit.tool}「${hit.text}」`).slice(0,2).join('，')}`:'越界：未发现';
  return `试卷改动：${changed||'无'}；另新增 ${audit.added} 个文件\n${stray}`;
}
export function examSummary(run,lang='zh'){
  const exam=run.exam;
  if(lang==='en'){
    const lines=[`Paper: ${exam.paper.path} (${exam.paper.files} ${exam.paper.files===1?'file':'files'})`];
    if(exam.knowledge?.length)lines.push(`Reference material: ${exam.knowledge.map(item=>item.path).join('; ')}`);
    if(exam.folder)lines.push(`Exam folder: ${exam.folder}`);
    return lines.join('\n');
  }
  const lines=[`试卷：${exam.paper.path}（${exam.paper.files} 个文件）`];
  if(exam.knowledge?.length)lines.push(`知识库：${exam.knowledge.map(item=>item.path).join('；')}`);
  if(exam.folder)lines.push(`考场文件夹：${exam.folder}`);
  return lines.join('\n');
}
function examText(run){
  const head=`**${run.title}** · ${runLabel(run.status)} · ${localTime(run.started)}`;
  const seats=['proposed','cancelled'].includes(run.status)?`考位：${(run.exam.seats||[]).map(seat=>(seat.companionName||seat.companionId)+(seat.knowledge?'（开卷）':'')).join('、')}`:'';
  const steps=(run.steps||[]).map(step=>[`### ${step.avatar||''} ${step.companionName} · ${step.label}${step.seat?.knowledge?' · 开卷':''}`,
    step.output||(step.error?'> '+step.error:''),step.seat?`考位文件夹：${step.seat.dir}`:'',auditText(step.seat?.audit)].filter(Boolean).join('\n\n'));
  return [head,examSummary(run),seats,...steps,...(run.notes||[]).map(note=>'> '+note)].filter(Boolean).join('\n\n');
}
// Legacy calls were separate assistant rows. Only fold calls whose original root and
// identifiable steps are present in this chat. The stored rows and their IDs stay intact.
export function foldLegacyCalls(messages,chatId){
  const roots=new Map(),merged=new Map(),hidden=new Set();
  const scope=(message,runId)=>message.chat_id&&runId&&(!chatId||message.chat_id===chatId)?JSON.stringify([message.chat_id,runId]):null;
  for(const message of messages){
    const run=message.details?.workflowRun;
    const key=scope(message,run?.id);
    if(key&&run.kind==='collab')roots.set(key,message);
  }
  if(!roots.size)return messages;
  for(const message of messages){
    const call=message.details?.workflowRun,root=roots.get(scope(message,call?.collabRunId));
    if(!root||call.kind!=='call'||!call.id||call.steps?.length!==1)continue;
    const step=call.steps[0],callId=step?.callId||call.id;
    if(!step?.companionId)continue;
    const run=merged.get(root.id)||root.details.workflowRun;
    if(run.steps?.some(old=>old.callId===callId||old.key==='legacy:'+message.id))continue;
    const steps=[...run.steps||[],{...step,callId,key:'legacy:'+message.id,caller:step.caller||call.caller,
      roleId:step.roleId||step.positionId,notes:[...new Set([...step.notes||[],...call.notes||[]])]}];
    merged.set(root.id,{...run,steps});
    hidden.add(message.id);
  }
  return messages.flatMap(message=>hidden.has(message.id)?[]:merged.has(message.id)
    ?[{...message,details:{...message.details,workflowRun:merged.get(message.id)}}]:[message]);
}

function seatName(name,role,gear,lang='zh'){
  const qualifiers=[role,gear].filter(value=>value&&value!==name);
  if(!qualifiers.length)return name;
  const joined=[...new Set(qualifiers)].join(' · ');
  return lang==='en'?`${name} (${joined})`:`${name}（${joined}）`;
}

export function callLabel(step,lang='zh'){
  if(!step.caller?.name)return '';
  const fromRole=lang==='en'?(step.caller.instanceLabelEn||roleLabel(step.caller.instanceLabel||step.caller.roleName,'en')):(step.caller.instanceLabel||step.caller.roleName);
  const toRole=lang==='en'?(step.instanceLabelEn||roleLabel(step.instanceLabel||step.label,'en')):(step.instanceLabel||step.label);
  const from=seatName(step.caller.name,fromRole,step.caller.gearName,lang);
  const to=seatName(step.companionName||step.companionId,toRole,step.gearName,lang);
  const count=step.callSeq?(lang==='en'?` · Call ${step.callSeq}`:` · 第 ${step.callSeq} 次`):'';
  return `${from} → ${to}${count}`;
}

export function conclusionStep(run){
  const steps=run.steps||[];
  if(run.kind==='collab'){
    if(run.collabEngine==='orchestrate')return steps.find(step=>!step.callId);
    if(run.collabEngine==='swarm')return steps.findLast(step=>step.isSwarmConclusion)||steps.findLast(step=>!step.callId&&(step.output||step.error))||steps.findLast(step=>step.output||step.error);
    if(run.collabEngine==='council')return steps.at(-1);
  }
  return steps.findLast(step=>step.output||step.error);
}

export function cardText(run){
  if(run.kind==='exam')return examText(run);
  const head=`**${run.title}**${run.isolated?' · 单向可见':''} · ${runLabel(run.status)} · ${localTime(run.started)}`;
  const steps=(run.steps||[]).map(step=>{
    const who=callLabel(step)||[step.companionName,step.label].filter(Boolean).join(' · ');
    return [`### ${step.avatar||''} ${who}${step.attempt?` · 第 ${step.attempt+1} 次`:''}${run.kind==='collab'?stepVerdict(step):''}${step.status&&step.status!=='done'?' · '+runLabel(step.status):''}`,
      step.output,step.error?'> '+step.error:'',...(step.notes||[]).map(note=>'> '+note)].filter(Boolean).join('\n\n');
  });
  return [head,run.plan?.source!=='direct'&&run.plan?.rows?.length>1?planTable(run.plan.rows):'',...steps,...(run.notes||[]).map(note=>'> '+note)].filter(Boolean).join('\n\n');
}

export function fitExcerpt(value,limit){
  if(limit<=0)return '';
  if(value.length<=limit)return value;
  const mark='\n[…已摘录…]\n';
  if(limit<=mark.length)return value.slice(-limit);
  const head=Math.ceil((limit-mark.length)/2);
  return value.slice(0,head)+mark+value.slice(value.length-(limit-mark.length-head));
}

// Reserve space for every step's identifiers and metadata before allocating any
// space to output, so a long draft cannot hide a later dispatch.
export function runExcerpt(run,{limit,prefix,includePlan=false}){
  const plan=includePlan&&run.plan?.source!=='direct'&&run.plan?.rows?.length>1?fitExcerpt(planTable(run.plan.rows),2000)+'\n\n':'';
  const notes=[...new Set([run.failureReason,...run.notes||[]].filter(Boolean))].map(note=>'> '+note).join('\n');
  const base=prefix+plan+(notes?fitExcerpt(notes,Math.floor(limit/4))+'\n\n':'');
  const steps=run.steps||[],primary=run.kind==='collab'?conclusionStep(run):null;
  function heading(step){
    const name=callLabel(step)||[step.companionName,step.label].filter(Boolean).join(' · ');
    const locator=[
      ['callId',step.callId],['parentCallId',step.parentCallId],['deskChatId',step.deskChatId],['deskMessageId',step.deskMessageId]
    ].filter(([,value])=>value).map(([key,value])=>key+'='+fitExcerpt(String(value),100)).join(' · ');
    const error=step.error?fitExcerpt(step.error,160):'';
    const note=step.notes?.length?fitExcerpt(step.notes.at(-1),100):'';
    const metadata=[fitExcerpt(name,160)+stepVerdict(step),runLabel(step.status),locator].filter(Boolean).join(' · ');
    return `--- ${metadata} ---\n`+(error?'执行错误：'+error+'\n':'')+(note?'备注：'+note+'\n':'');
  }
  const blocks=steps.filter(step=>step!==primary).map(step=>({head:heading(step),body:step.output||'（无产出）'}));
  const primaryHead=primary?heading(primary):'';
  const secondarySpace=limit-base.length-primaryHead.length;
  let headings=blocks.reduce((sum,block)=>sum+block.head.length+2,0);
  let omitted='';
  // Only malformed or unusually large imported cards can exceed the metadata budget.
  const omission='[…部分步骤仅见完整运行记录…]\n\n';
  while(blocks.length&&headings>secondarySpace-omission.length){
    headings-=blocks.pop().head.length+2;
    omitted=omission;
  }
  const bodySpace=Math.max(0,secondarySpace-headings-omitted.length);
  const reserve=blocks.reduce((sum,{body})=>sum+Math.min(body.length,360),0);
  const main=primary?fitExcerpt(primary.output||'（无产出）',bodySpace-Math.min(Math.floor(bodySpace*0.45),reserve)):'';
  let remaining=bodySpace-main.length;
  const excerpts=blocks.map(({head,body},index)=>{
    const excerpt=fitExcerpt(body,Math.floor(remaining/(blocks.length-index)));
    remaining-=excerpt.length;
    return head+excerpt+'\n\n';
  });
  return base+excerpts.join('')+omitted+primaryHead+main;
}

export function runContext(run){
  const label=`${run.title} · ${localTime(run.started)} · ${runLabel(run.status)}`;
  const prefix=`[用户在回复星港的一次运行：${fitExcerpt(label,500)}]\n`;
  return {label,context:runExcerpt(run,{limit:40000,prefix,includePlan:true})};
}
