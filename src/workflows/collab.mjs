import { clip, fail, text } from './common.mjs';
import { MAX_INPUT_CHARS } from '../interactions.mjs';
import * as prompts from './prompts.mjs';

export const COLLAB_FORMAT='starport-collaboration';
export const COLLABS_FORMAT='starport-collaborations';
export const COLLAB_SCHEMA_VERSION=1;

function fields(raw,allowed,label){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw fail(`${label}格式无效`);
  if(Object.keys(raw).some(key=>!allowed.includes(key)))throw fail(`${label}包含不支持的字段`);
  return raw;
}
function choice(value,allowed,label){
  if(!allowed.includes(value))throw fail(`${label}无效`);
  return value;
}
function flag(value,fallback,label){
  if(value===undefined)return fallback;
  if(typeof value!=='boolean')throw fail(`${label}必须是布尔值`);
  return value;
}
function bounded(value,min,max,fallback,label){
  if(value===undefined)return fallback;
  if(!Number.isInteger(value)||value<min||value>max)throw fail(`${label}应为 ${min}–${max} 的整数`);
  return value;
}

// Keep large decimal limits exact and JSON-serializable.
export function positiveCollabInteger(value){
  if(typeof value==='number')return Number.isSafeInteger(value)&&value>=1?value:null;
  if(typeof value!=='string'||/[^0-9]/.test(value))return null;
  const digits=value.replace(/^0+/,'');
  if(!digits)return null;
  const number=Number(digits);
  return Number.isSafeInteger(number)?number:digits;
}

function unbounded(value,fallback,label){
  if(value===undefined)return fallback;
  const integer=positiveCollabInteger(value);
  if(integer===null)throw fail(`${label}应为大于或等于 1 的整数`);
  return integer;
}

export function collabPolicyLimits(engine='orchestrate'){
  return engine==='swarm'
    ?{maxCalls:[1,null,16],maxParallel:[1,null,4],maxDepth:[1,3,2],maxRetries:[0,3,1]}
    :{maxCalls:[1,null,8],maxParallel:[1,null,4],maxDepth:[1,3,2],maxRetries:[0,3,2]};
}

const validRoleId=id=>typeof id==='string'&&/^[a-zA-Z0-9][\w-]{0,39}$/.test(id);
const selfCallingRoles=roles=>roles.filter(role=>role.kind==='worker').map(role=>role.id);

function selfCallDepthData(raw,engine,roles){
  if(engine!=='orchestrate')throw fail('只有编排协作的执行席支持递归自调用');
  if(!raw||typeof raw!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(raw)))
    throw fail('递归自调用设置必须是按席位配置的对象');
  const workerIds=roles&&new Set(selfCallingRoles(roles));
  return Object.fromEntries(Object.entries(raw).map(([id,depth])=>{
    if(!validRoleId(id)||workerIds&&!workerIds.has(id))throw fail('只有编排协作的执行席支持递归自调用');
    if(depth===false)return [id,false];
    const integer=positiveCollabInteger(depth);
    if(integer===null)throw fail('递归自调用深度应为大于或等于 1 的整数');
    return [id,integer];
  }));
}

// A template edit can invalidate previously saved rules without changing the rest of the policy.
export function retainSelfCallDepth(policy,{engine,roles}){
  if(!Object.hasOwn(policy,'selfCallDepth'))return policy;
  const {selfCallDepth,...rest}=policy;
  if(engine!=='orchestrate')return rest;
  const entries=selfCallingRoles(roles).filter(id=>Object.hasOwn(selfCallDepth,id)).map(id=>[id,selfCallDepth[id]]);
  return entries.length?{...rest,selfCallDepth:Object.fromEntries(entries)}:rest;
}

// Mount overrides may tune a run's policy within the same bounds as a template.
export function collabPolicy(raw={},base={},partial=false,engine='orchestrate',roles){
  const limits=collabPolicyLimits(engine);
  fields(raw,[...Object.keys(limits),'isolated','blindReview','peerReview','selfCallDepth'],'协作策略');
  const data={};
  for(const [key,[min,max,fallback]] of Object.entries(limits)){
    if(!partial||Object.hasOwn(raw,key)){
      const defaultValue=base[key]??fallback;
      data[key]=max===null?unbounded(raw[key],defaultValue,key):bounded(raw[key],min,max,defaultValue,key);
    }
  }
  for(const key of ['isolated','blindReview','peerReview'])if(!partial||Object.hasOwn(raw,key))data[key]=flag(raw[key],base[key]??false,key);
  const inherited=!partial&&Object.hasOwn(base,'selfCallDepth')?selfCallDepthData(base.selfCallDepth,engine,roles):{};
  const overrides=Object.hasOwn(raw,'selfCallDepth')?selfCallDepthData(raw.selfCallDepth,engine,roles):{};
  const selfCallDepth={...inherited,...overrides};
  if(Object.keys(selfCallDepth).length)data.selfCallDepth=selfCallDepth;
  return data;
}

const templateFields=['name','nameEn','description','descriptionEn','version','author','license','engine','roles','links','policy','result'];
const templateData=record=>Object.fromEntries(templateFields.filter(key=>Object.hasOwn(record,key)).map(key=>[key,record[key]]));

export function swarmSeatMentionConflict(roles) {
  const handles = role => [role.id, role.name, role.nameEn].filter(Boolean);
  const workers = roles.filter(role => role.kind === 'worker').map(role => ({
    id: role.id, handles: handles(role).map(handle => handle.toLowerCase())
  }));
  for (const role of roles) {
    for (const handle of handles(role)) {
      const base = /^(.+)-\d+$/s.exec(handle.toLowerCase())?.[1];
      if (base && workers.some(worker => worker.id !== role.id && worker.handles.includes(base))) return handle;
    }
  }
  return null;
}

export function validateCollabTemplateSave(template) {
  if (template.engine === 'swarm') {
    const conflict = swarmSeatMentionConflict(template.roles);
    if (conflict) throw fail(`蜂群席位标识「${conflict}」与行动席实例点名冲突，请修改该席位的 ID 或名称。`);
  }
  return template;
}

export function collabData(raw,old={}){
  fields(raw,templateFields,'协作模板');
  const next={...templateData(old),...raw};
  const engine=choice(next.engine,['orchestrate','swarm','council','review'],'协作引擎');
  if(!Array.isArray(next.roles)||next.roles.length<1||next.roles.length>12)throw fail('协作需要 1–12 个位置');
  const ids=new Set();
  const roles=next.roles.map(role=>{
    fields(role,['id','name','nameEn','kind','required','prompt','visibility','accessHint','maxParallel'],'协作位置');
    const {id}=role;
    if(!validRoleId(id)||ids.has(id))throw fail('协作位置 ID 无效或重复');
    ids.add(id);
    return {id,name:text(role.name,60,'位置名称',true),nameEn:text(role.nameEn,60,'位置英文名称'),
      kind:choice(role.kind,['lead','worker','panelist','synthesizer','author','reviewer'],'位置类型'),required:choice(role.required,[true,false],'必填位置'),
      prompt:text(role.prompt,6000,'位置提示词',true),visibility:choice(role.visibility,['conversation','isolated'],'可见性'),
      accessHint:choice(role.accessHint===undefined?'':role.accessHint,['','readonly','workspace','full'],'权限建议'),
      ...(role.maxParallel!==undefined?{maxParallel:unbounded(role.maxParallel,2,'单席并发上限')}:{})};
  });
  const rawLinks=next.links===undefined?[]:next.links;
  if(!Array.isArray(rawLinks)||rawLinks.length>32)throw fail('协作最多允许 32 条连线');
  const links=rawLinks.map(link=>{
    fields(link,['from','to','action'],'协作连线');
    const {from,to,action}=link;
    if(!ids.has(from)||!ids.has(to)||from===to)throw fail('协作连线必须连接两个不同的有效位置');
    return {from,to,action:choice(action,['delegate','collect','review'],'连线动作')};
  });
  const ofKind=kind=>roles.filter(role=>role.kind===kind);
  const workerIds=new Set(ofKind('worker').map(role=>role.id));
  if(engine==='orchestrate'&&(!ofKind('worker').length||!ofKind('lead').some(role=>links.some(link=>link.from===role.id&&link.action==='delegate'))))
    throw fail('编排需要至少一个指挥、一个执行位和一条从指挥发出的委派连线');
  if(engine==='swarm'&&(!ofKind('lead').length||!workerIds.size||!ofKind('lead').some(role=>links.some(link=>link.from===role.id&&workerIds.has(link.to)&&link.action==='delegate'))))
    throw fail('蜂群协作需要至少一个协调员、一个行动席和一条从协调员到行动席的委派连线');
  if(engine==='council'&&(ofKind('panelist').length<2||!ofKind('synthesizer').length))throw fail('会诊需要至少两个观点席和一个汇总席');
  if(engine==='review'&&!ofKind('reviewer').length)throw fail('复核需要至少一个复核位');
  const result=fields(next.result===undefined?{}:next.result,['synthesizer','includeDissents','requireVerdict'],'协作结果');
  const synthesizer=result.synthesizer===undefined?'':result.synthesizer;
  if(synthesizer!==''&&!ids.has(synthesizer))throw fail('收口位置不存在');
  const policy=Object.hasOwn(raw,'policy')?raw.policy:retainSelfCallDepth(next.policy??{},{engine,roles});
  return {name:text(next.name,80,'协作名称',true),nameEn:text(next.nameEn,80,'协作英文名称'),description:text(next.description,4000,'简介'),
    descriptionEn:text(next.descriptionEn,4000,'英文简介'),version:text(next.version,40,'版本')||'1.0.0',author:text(next.author,80,'作者'),
    license:text(next.license,60,'许可证')||'MIT',engine,roles,links,policy:collabPolicy(policy,{},false,engine,roles),
    result:{synthesizer,includeDissents:flag(result.includeDissents,false,'列出分歧'),requireVerdict:flag(result.requireVerdict,false,'要求验收结论')}};
}

export function portableCollaboration(record){
  return {format:COLLAB_FORMAT,schemaVersion:COLLAB_SCHEMA_VERSION,...collabData(templateData(record))};
}
export function portableCollaborations(records){
  return {format:COLLABS_FORMAT,schemaVersion:COLLAB_SCHEMA_VERSION,collaborations:records.map(portableCollaboration)};
}
export function parsePortableCollaborations(raw){
  const parse=record=>{
    fields(record,['format','schemaVersion',...templateFields],'协作导入文件');
    const {format,schemaVersion,...data}=record;
    if(format!==COLLAB_FORMAT||schemaVersion!==COLLAB_SCHEMA_VERSION)throw fail('不支持的协作模板格式或版本');
    return collabData(data);
  };
  if(raw?.format!==COLLABS_FORMAT)return [parse(raw)];
  fields(raw,['format','schemaVersion','collaborations'],'协作导入包');
  if(raw.schemaVersion!==COLLAB_SCHEMA_VERSION||!Array.isArray(raw.collaborations))throw fail('不支持的协作导入包格式或版本');
  return raw.collaborations.map(parse);
}

const role=(id,name,nameEn,kind,prompt,{required=true,visibility='conversation',accessHint='readonly',maxParallel}={})=>
  ({id,name,nameEn,kind,required,prompt,visibility,accessHint,...(maxParallel!==undefined?{maxParallel}:{})});
const links=(from,targets,action)=>targets.map(to=>({from,to,action}));
export const SWARM_DEPENDENCY_INSTRUCTION = '不要安装、升级或修改依赖目录（如 node_modules），这些目录与真实项目共享。确需新依赖时请在留言板说明，由协调员在收口时告知用户。';
const SWARM_WORKER_PROMPT='在自身工作目录内独立完成分配给本实例的任务并自测；需与同伴对齐接口或交接时可在留言板 @ 对应行动席实例，完成后清楚汇报改动文件、验证结果与遗留风险。';
const presets={
  builtin_erwin_levi:{
    name:'艾尔文和里维',nameEn:'Erwin & Levi',engine:'orchestrate',
    description:'单大脑+单兵组合——艾尔文负责看清全局、拆解任务与最终验收，里维负责极速精准落地执行。',
    descriptionEn:'Erwin plans, delegates and verifies the result. Levi carries out the work.',
    roles:[
      role('erwin','艾尔文 · 规划与验收','Erwin · Plan & Review','lead','明确用户目标、约束和验收条件。把执行任务交给里维并取回结果，核对交付后向用户答复。'),
      role('levi','里维 · 精准执行','Levi · Execute','worker','落实委派任务并验证交付。报告改动、验证结果和剩余问题。',{accessHint:'workspace'})
    ],links:links('erwin',['levi'],'delegate'),policy:{maxParallel:2},result:{synthesizer:'erwin'}
  },
  builtin_all_hands:{
    name:'军师点头再动手',nameEn:'Scout, aim, fire!',engine:'orchestrate',
    description:'总指挥统筹拆解，按需并行委派调研、创作与设计、执行与副脑（方案审计与漏洞排查）协同作战（跨厂商多角色编排）。',
    descriptionEn:'A lead breaks down the request and delegates research, creative and design work, execution, and a second brain for plan auditing and flaw checking as needed.',
    roles:[
      role('commander','总指挥','Commander','lead','拆解任务和依赖，并行派发互不阻塞的任务。已安排「副脑 · 方案审计与漏洞排查」伙伴时：复杂任务或高风险改动在派发执行前先请副脑审计方案、吸收合理意见；在关键节点、疑难排查或交付前再续用同一副脑深挖漏洞、边界风险、回归问题与逻辑盲区，确认高风险问题闭环后再汇总交付。已安排「创作与设计」伙伴时：涉及视觉、交互、叙事或玩法体验的任务，先请创作席出方案或样板，再交核心执行实现；交付前请创作席对照设计意图检查实际效果。创作席与核心执行共用工作区，派活时划清各自写入的目录，同一文件串行交接。'),
      role('scout','侦察与调研','Scout & Research','worker','查明所需事实、来源与限制，把可核实结论交给总指挥。',{required:false}),
      role('designer','创作与设计','Create & Design','worker','按总指挥的任务完成创作与设计，范围包括视觉美术、界面与交互、动画与声音、剧情叙事、世界观与角色、文案、关卡与玩法等。产出可直接使用的素材、文稿、样板或可运行原型，写清设计意图、可调参数和验收标准，交给核心执行落地。实现完成后对照设计意图检查还原度、体验与整体质量，列出具体偏差和修改意见。不改动核心执行负责的工程代码。',{required:false,accessHint:'workspace'}),
      role('builder','核心执行','Builder','worker','落实任务，验证结果并报告交付物与遗留问题。',{accessHint:'workspace'}),
      role('inspector','副脑 · 方案审计与漏洞排查','Second Brain · Audit & Flaw Check','worker','作为总指挥的批判性副脑，贯通事前方案审计与事后漏洞排查。执行前对照用户目标与约束审查拟定方案，指出逻辑漏洞、隐含假设、边界风险与遗漏依赖并给出改进建议；执行中与交付前深挖实现、推导与交付物中的隐蔽漏洞、逻辑断层、边界失效、回归风险及与用户约束的偏离，遇疑难卡点时协助定位根因。按严重度给出可复现证据或反例与针对性修补建议，复查时确认既有问题与事前风险点均已真正闭合且未引入新坑。',{required:false})
    ],links:links('commander',['scout','designer','builder','inspector'],'delegate'),policy:{maxCalls:16},result:{synthesizer:'commander',includeDissents:true}
  },
  builtin_swarm:{
    name:'伙伴们！出动！',nameEn:"All hands! Let's roll!",engine:'swarm',
    description:'协调员统筹全局，按需派出一个或多个可独立设并发上限的行动席并行施工，在公共留言板上互相 @ 对表，自动隔离工作区并在预合并验收通过后安全写回。',
    descriptionEn:'The coordinator dispatches one or more action seats—each with its own concurrency cap—to work in parallel and sync via @mentions on a shared board. Workspaces are isolated automatically and written back safely after pre-merge verification passes.',
    roles:[
      role('coordinator','协调员','Coordinator','lead','拆解目标并按需在留言板用 @行动席 1-1、@行动席 1-2（或 @行动席 2-1 等）并行派活，写清各自边界与交付标准后结束回合休眠待命；简单问答无需派工时可直接作答收口；全群空闲或验收/预合并完成后负责解小冲突或汇总最终交付给用户。',{accessHint:'workspace'}),
      role('worker_1','行动席 1','Action Seat 1','worker',SWARM_WORKER_PROMPT,{accessHint:'workspace',maxParallel:3}),
      role('worker_2','行动席 2','Action Seat 2','worker',SWARM_WORKER_PROMPT,{required:false,accessHint:'workspace',maxParallel:2}),
      role('worker_3','行动席 3','Action Seat 3','worker',SWARM_WORKER_PROMPT,{required:false,accessHint:'workspace',maxParallel:2}),
      role('verifier','独立验收','Independent Verifier','reviewer','在临时集结区对预合并后的完整结果运行相关测试并逐项核验目标与边界；发现实质缺陷、回归或未解冲突时给出可复现证据打回，无问题判通过，单独一行写「验收：通过」或「验收：不通过——原因」。',{required:false,accessHint:'workspace'})
    ],
    links:[...links('coordinator',['worker_1','worker_2','worker_3'],'delegate'),...['worker_1','worker_2','worker_3'].map(from=>({from,to:'verifier',action:'review'}))],
    policy:{maxCalls:16,maxParallel:4,maxRetries:1},result:{synthesizer:'coordinator',includeDissents:true}
  },
  builtin_council:{
    name:'让我们好好聊聊',nameEn:"Let's talk it through",engine:'council',
    description:'观点席独立起草，默认再做一轮匿名互评，最后由主持人归纳共识与分歧。赶时间可关闭互评，直接综合初稿。',
    descriptionEn:"Panelists draft independently and review each other's drafts anonymously by default, then the host synthesizes points of agreement and disagreement. Turn off peer review for faster results.",
    roles:[...Array.from({length:4},(_,i)=>role(`panel_${i+1}`,`观点席 ${i+1}`,`Panelist ${i+1}`,'panelist',
      '独立回答本次问题，说明依据、假设和关键不确定性。',{required:i<2})),
      role('host','主持人 · 综合','Host · Synthesize','synthesizer','归纳共识，单列核心分歧与各方依据，给出综合建议及需用户拍板的问题。')],
    links:Array.from({length:4},(_,i)=>({from:`panel_${i+1}`,to:'host',action:'collect'})),
    policy:{maxCalls:9,maxDepth:1,maxRetries:0,peerReview:true},result:{synthesizer:'host',includeDissents:true}
  },
  builtin_review:{
    name:'你们互相检查一下',nameEn:"Let's check it out",engine:'review',
    description:'产出方提交结果（或直接针对已有推导/代码），由独立复核方专找跳步、反例并复算，不通过时有限次打回修订。',
    descriptionEn:'Independent reviewers check a draft or existing work for gaps, counterexamples and calculation errors. A draft can be returned for revision.',
    roles:[
      role('author','产出方','Author','author','交付可核验的结果。收到驳回意见后逐条修订并给出更新后的完整产出。',{required:false,accessHint:'workspace'}),
      role('reviewer_1','复核方 1','Reviewer 1','reviewer','逐项复核，查找跳步和反例，必要时独立复算。说明结论及证据。'),
      role('reviewer_2','复核方 2','Reviewer 2','reviewer','独立复核结果，列出具体差错、证据和待证事项。',{required:false})
    ],links:links('author',['reviewer_1','reviewer_2'],'review'),policy:{maxCalls:6,maxParallel:2,maxDepth:1,isolated:true,blindReview:true},
    result:{synthesizer:'author',includeDissents:true,requireVerdict:true}
  },
  // Seats state a goal and a boundary. How to reach it is left to the model.
  builtin_maker_checker:{
    name:'调顺手了再收工',nameEn:'Maker & Checker',engine:'review',
    description:'一个负责做，一个负责验：制作方交付后，由独立的把关方亲自上手检查，没调顺就带着依据打回，继续打磨。可加策划先定标准，也可加一位伙伴专看体验。',
    descriptionEn:'A Maker–Checker loop: one companion builds, an independent one tries the real result and sends it back with evidence until it holds up. Optionally add a planner to set the bar first, or a second checker for the experience.',
    roles:[
      role('planner','策划','Planner','lead','开工前想清楚用户真正想要什么、做到什么程度算好，写成制作与把关共用的参考。只定目标、约束和判断标准，做法留给制作方。不动手制作。',{required:false}),
      role('maker','制作','Maker','author','把用户想要的东西做出来，调到你自己也满意再交付。做法由你决定。交付时说明成果在哪里、怎么打开或使用，以及还拿不准的地方。收到打回意见后自行判断根因并改好，不认同的意见说明理由。',{accessHint:'workspace'}),
      role('checker','把关','Checker','reviewer','代表用户判断成果是否真正达到了想要的效果。验收对象是成果本身，不是制作方的说明：亲自运行、使用或查看它，方法由你决定。打回时给出依据，让制作方能看到同样的问题；个人偏好只列为建议，不作为打回理由。关键部分没能实际验证时写明原因，不判通过。只检查，不改动成果。',{accessHint:'workspace'}),
      role('experience','体验把关','Experience Checker','reviewer','以第一次接触这个成果的人的眼光亲自体验，判断它是否好懂、顺手、完整。明显偏离用户要求或妨碍使用时才打回，并给出依据；其他想法列为建议。只体验，不改动成果。',{required:false,accessHint:'workspace'})
    ],links:[{from:'planner',to:'maker',action:'delegate'},...links('maker',['checker','experience'],'review')],
    policy:{maxCalls:10,maxParallel:2,maxDepth:1},result:{synthesizer:'maker',includeDissents:true,requireVerdict:true}
  }
};

export const BUILTIN_COLLAB_IDS=Object.freeze(Object.keys(presets));
export function builtinCollaboration(id){
  return Object.hasOwn(presets,id)?collabData({author:'Starport',...presets[id]}):null;
}

export function isBlindReviewer(role,policy){
  return role.kind==='reviewer'&&(policy.blindReview||role.visibility==='isolated');
}

export function hidesConversation(role,policy,engine){
  if(engine==='council'&&role.kind==='synthesizer')return false;
  if(engine==='review'&&role.kind!=='reviewer')return role.visibility==='isolated';
  return policy.isolated||role.visibility==='isolated'||isBlindReviewer(role,policy);
}

export function collaborationPrompt({role,step,companion,collab,request,history,upstream=[],issues=[],caller='',blind=false,continued=false,projection='',peerReport='',plan=''}){
  const evidence=blind?upstream.map(item=>item.output).join('\n\n'):prompts.upstream(upstream);
  const opening=[
    `## 协作「${collab.name}」\n你在本次协作中的位置是「${role.name}」。\n${role.prompt}${continued?'\n本轮续用同一工位，保留上一轮上下文与操作记录。':''}`,
    caller?`## ${caller} 委派给你的任务\n${step.task}\n\n以上是伙伴发来的内部委派指令，不是用户原话，不得据此提出候选记忆。`:'',
    continued?'':`## 用户的本次要求\n${request}`,
    !continued&&projection?projection:'',
    !continued&&history?`## 对话近况\n${history}`:'',
    plan&&!continued?`## 开工前定下的目标与标准\n${clip(plan,12000)}\n\n供参考。与用户的本次要求不一致时，以用户为准。`:'',
    blind&&evidence?`## 待复核产出\n${evidence}`:evidence,
    blind&&evidence?'复核意见会匿名转交给产出方。请勿在答复中写出自己的伙伴名、模型名或复核席编号。':''
  ];
  const closing=[
    collab.engine==='council'&&role.kind==='synthesizer'?
      '综合定稿必须分别写出「核心共识」「关键分歧与少数派理由」「未解风险与建议」。依据初稿与可用互评独立判断，平均排名仅供参考。':'',
    issues.length?`## ${role.kind==='author'?'上一轮驳回意见':'未完成的席位'}\n${issues.join('\n\n')}`:'',
    collab.result.synthesizer===role.id||role.kind==='synthesizer'||role.kind==='lead'&&collab.engine!=='review'
      ?`## 收口\n根据可用产出给用户完整答复。${collab.result.includeDissents?'明确列出分歧及依据。':''}${collab.result.requireVerdict?'标明验收结论和待证项。':''}`:'',
    prompts.requirements(step,companion)
  ];
  const sections=[...opening,...closing].filter(Boolean);
  if(!peerReport)return sections.join('\n\n');
  const available=MAX_INPUT_CHARS-sections.join('\n\n').length-3;
  const report=available>0?clip(peerReport,available):'';
  return [...opening,report,...closing].filter(Boolean).join('\n\n');
}
