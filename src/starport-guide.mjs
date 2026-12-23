// What a companion can look up about Starport itself. Fixed features are short notes kept here so
// they ship with every release; whatever the user can change is read live. Reading never grants
// anything: starting a collaboration still needs this turn's own tools.
import {prepareCollaboration} from './workflows/collab-run.mjs';
import {providerDefinition} from './providers.mjs';

const ENGINES={orchestrate:'编排',swarm:'蜂群',council:'会诊',review:'复核'};
const MODES={
  architecture:'当前是「仅限协作架构」：伙伴不能自行发起协作，由用户在输入框选好架构后发送。',
  explicit:'当前是「明确要求时协作」：用户在消息里明确要求用某套架构或某位伙伴时，伙伴才能发起；只是询问或讨论时只介绍，不启动。',
  auto:'当前是「自主协作」：伙伴判断有必要时可以自行发起协作。'
};
const LIVE_LIMIT=6000,DESCRIPTION_LIMIT=140;
const clip=(value,max=DESCRIPTION_LIMIT)=>{
  const text=String(value||'').replace(/\s+/g,' ').trim(),chars=Array.from(text);
  return chars.length>max?chars.slice(0,max).join('')+'…':text;
};

// aliases are matched against what the model typed, so an ordinary Chinese word finds its topic.
export const GUIDE_TOPICS=[
  {id:'collaboration',title:'协作架构',summary:'有哪些架构、席位上是谁、现在能不能用、怎么启动',aliases:['架构','协作','席位','蜂群','会诊','编排','复核','协作模板','多伙伴调度'],
    text:`协作架构让多位伙伴按席位分工，过程和结果收在同一张卡片里。四种引擎：编排（指挥拆解、委派并验收）、蜂群（多个行动席在隔离工作区并行施工，验收后写回）、会诊（各自独立作答，再由主持人归纳共识与分歧）、复核（独立复核方找错，不通过可打回修订）。
怎么启动：在输入框的发送模式里把「对话」换成某套架构，再发送任务；或在消息里明确要求伙伴用某套架构做某件事。
在哪里设置：右栏的「协作架构」可选架构、给席位安排伙伴和档位、改规则；「模板库」可新建、编辑、导入和导出架构。伙伴能否自行发起协作，在「设置 → 多伙伴调度」。`},
  {id:'companions',title:'伙伴与档位',summary:'现有伙伴、各自的档位，以及点名、换人和调用',aliases:['伙伴','档位','成员','模型','点名','工位','人格','立绘'],
    text:`伙伴是用户配置的 AI 角色，每位可有多个档位，档位由工具、模型和思考强度组成。普通对话和协作席位可以各选各的档位。
同一个对话可以随时换伙伴或档位，记录会保留。在输入框用 @ 点名伙伴，一条消息可以点名多位，分别交代任务。
在哪里设置：右栏的「伙伴」可切换伙伴和档位，「角色设置」可改头像、立绘等；左下角用户菜单的「伙伴」管理全部伙伴。接入或登录 AI 工具在「设置 → AI接入」。`},
  {id:'workflows',title:'工作流',summary:'可重复或定时运行的多阶段任务，以及本项目已添加的工作流',aliases:['工作流','定时','定时任务','台账','自动运行'],
    text:`工作流把固定流程拆成几个阶段，阶段依次运行，同一阶段的位置并行。可设验收位，不通过时重做；可手动运行，也可按星期或间隔定时运行。星港关闭时不会运行，错过的可在开机后补跑一次。
协作架构适合临时交办一件事，工作流适合重复做的事。
在哪里设置：左下角用户菜单的「工作流」管理模板；在项目的菜单里选「工作流」，把模板添加到项目、安排伙伴并设置运行时间。`},
  {id:'projects',title:'项目与对话',summary:'项目、工作文件夹、搜索、导入、导出与手机连接',aliases:['项目','对话','文件夹','工作目录','搜索','导入','导出','手机','手机连接','群聊','房间'],
    text:`项目把一组对话放在一起，共用工作文件夹、项目记忆、知识库和工作流。左栏可新建对话（Ctrl N）、搜索（Ctrl K）和打开项目；对话的菜单里可重命名、移动到项目、导出对话、设置工作文件夹和知识库。
左下角用户菜单的「导入对话」可导入 Codex、Claude Code、Antigravity、DeepSeek、Kimi Code、Qwen Code、OpenCode 和 GitHub Copilot CLI 的本机历史。
「手机连接」用扫码把手机连到这台电脑，电脑上的星港要保持运行；星港不提供公共中继。
自建服务器的群聊仍在实验阶段。`},
  {id:'memory',title:'长期记忆',summary:'全局记忆、项目记忆和候选确认',aliases:['记忆','长期记忆','全局记忆','项目记忆','偏好','同步','项目要求'],
    text:`记忆保存在用户自己的电脑上，不同厂商的伙伴共用。全局记忆跨项目生效，伙伴提出后先成为候选，用户确认才生效；项目记忆只在该项目使用，直接保存，用户可随时修改或删除。
用户还可以写个人偏好和项目要求，伙伴会直接遵守。
在哪里设置：左下角用户菜单的「全局记忆」；项目菜单的「项目记忆」；提炼和检索的开关在「设置 → 长期记忆」。可选用自己的网盘或同步文件夹在多台电脑间同步。`},
  {id:'knowledge',title:'知识库',summary:'给项目、对话或伙伴挂上只读资料文件夹',aliases:['知识库','资料','参考资料','文献'],
    text:`知识库是挂给项目、对话或伙伴的资料文件夹。资料留在原处，不会复制，伙伴可以读，默认不写。每处最多挂 12 个文件夹。用户明确要求把某个文件存进知识库时，伙伴才可以存。
在哪里设置：项目或对话菜单里的「知识库」；伙伴自己的知识库在该伙伴的编辑页。
知识库放原始资料，长期记忆放简短的事实和偏好。`},
  {id:'exam',title:'考场',summary:'让多位伙伴在隔离环境里独立作答，用于盲测和对比',aliases:['考场','盲测','考试','对比','评测'],
    text:`考场让几位伙伴各自在隔离的考位里做同一份题，考生看不到对话、长期记忆和彼此，适合盲测、红蓝对抗和模型对比。可设每个考位的时限，也可附上开卷资料。此功能仍在实验阶段。
怎么用：把试卷放进一个文件夹（不要放答案和评分脚本），请当前对话的伙伴提议考场。对话里会出现提议卡片，用户核对后点「开考」才会开始，结果回到本对话。`},
  {id:'world',title:'小星球',summary:'伙伴们的家：互动、小游戏、羁绊',aliases:['小星球','羁绊','小游戏','家园','世界','亲密度'],
    text:`聊过的伙伴会住进小星球，可以日常互动、玩小游戏、积累羁绊和回忆。羁绊只影响相处，不影响伙伴的工作能力和认真程度。
在哪里打开：对话顶栏的「小星球」；选项在「设置 → 小星球」。`},
  {id:'themes',title:'主题与外观',summary:'内置主题，以及用一句话创作新主题',aliases:['主题','外观','配色','壁纸','皮肤'],
    text:`内置晴空、蔚蓝、星港、深空四套主题，在「设置 → 通用」切换。
在输入框用 /theme 加描述或参考图，可在对话中创作主题，试穿满意后再应用；也可以到「主题工作室」细调。`},
  {id:'workshop',title:'插件与创意工坊',summary:'安装插件、架构、伙伴包和立绘',aliases:['插件','工坊','创意工坊','扩展','专注钟','latex','tex','音乐','引用核查','字幕'],
    text:`左栏「创意工坊」可浏览并安装插件、协作架构、伙伴包、主角包、立绘和小星球美术；左栏「插件」管理已安装的插件，可开关、卸载或导入本地插件。
官方可选插件：引用核查、专注钟、Microsoft Edge 与视频字幕、LaTeX 编辑器、离线语音输入。装上 LaTeX 编辑器后，从对话顶栏打开，可编辑、编译和预览 PDF。音乐播放器是内置功能，也在顶栏。
代码插件以本机账号的完整权限运行，没有沙箱，安装社区插件前要先确认来源。
插件是否已安装，以「插件」页为准。`},
  {id:'composer',title:'输入框与排队',summary:'排队、引导、提示词收纳、增强提示词和语音',aliases:['输入框','排队','队列','引导','提示词','增强提示词','语音','语音输入','附件','快捷键'],
    text:`伙伴工作时可以继续发消息，新消息会排队。所用工具支持时，排队的消息旁有「引导」，点了会让消息在当前这一步做完后加入正在进行的任务，不用等整个任务结束。
输入框还可以添加附件、用 @ 点名伙伴、插入收纳的常用提示词，用「增强提示词」改写草稿（确认后才发送），以及「语音输入」（先装离线语音插件）。`}
];
const topicById=new Map(GUIDE_TOPICS.map(topic=>[topic.id,topic]));
const normal=value=>String(value||'').trim().toLowerCase().replace(/[「」《》\s]/g,'');

function findTopic(raw){
  const wanted=normal(raw);
  if(!wanted)return null;
  const names=topic=>[topic.id,topic.title,...topic.aliases].map(normal);
  return GUIDE_TOPICS.find(topic=>names(topic).includes(wanted))||
    GUIDE_TOPICS.map(topic=>({topic,score:Math.max(0,...names(topic).filter(name=>wanted.includes(name)).map(name=>name.length))}))
      .filter(row=>row.score).sort((a,b)=>b.score-a.score)[0]?.topic||null;
}

// Long lists stay inside one answer; anything left out is counted and can be asked for by name.
function fit(rows,name,label){
  const wanted=normal(name);
  const matched=wanted?rows.filter(row=>[row.id,row.name].some(value=>normal(value).includes(wanted))):rows;
  const kept=[];let size=0;
  for(const row of matched){
    size+=JSON.stringify(row).length;
    if(kept.length&&size>LIVE_LIMIT)break;
    kept.push(row);
  }
  const notes=[];
  if(wanted&&!matched.length)notes.push(`没有名称包含「${clip(name,40)}」的${label}。现有：${clip(rows.map(row=>row.name).join('、'),600)||'无'}`);
  if(kept.length<matched.length)notes.push(`还有 ${matched.length-kept.length} 项未列出：${clip(matched.slice(kept.length).map(row=>row.name).join('、'),600)}。用 name 查看其中某一项。`);
  return {rows:kept,note:notes.join('')};
}

const toolName=(workflows,provider)=>{
  try{return workflows.registry?.definition?.(provider)?.name||providerDefinition(provider)?.name||provider;}
  catch{return provider;}
};
const readable=error=>error?.status>=400&&error.status<500;

function architecture(workflows,chat,template){
  const records=workflows.collaborationStore,reasons=[];
    // The run check is the one a real launch uses, so what is called ready here can be started.
  try{prepareCollaboration(workflows,chat.id,{collabId:template.id});}
  catch(error){
    if(!readable(error))throw error;
    const mount=records.mountForChatAndCollab(chat.id,template.id);
    if(mount?.id&&workflows.running(mount.id))reasons.push('正在运行');
    else reasons.push(error.status===404?'这个对话还没有添加这套架构，请在右栏的「协作架构」里设置':error.message);
  }
  const chosen=records.resolvedSeats(template.id,{chat});
  const {seats}=records.seatSnapshot({id:null,overrides:{},...chosen,collabId:template.id},chat);
  const filled=new Map(seats.map(seat=>[seat.roleId,seat]));
  for(const seat of seats){
    const gear=records.effectiveSeatGear(seat.companionId,chosen.seatGears[seat.roleId],chat);
    const provider=workflows.snapshotSpec(seat.companionId,gear,chat)?.provider;
    if(provider&&!workflows.callProviderReady(provider))reasons.push(`「${seat.roleName}」使用的 ${toolName(workflows,provider)} 现在不可用`);
  }
  return {id:template.id,name:template.name,engine:ENGINES[template.engine]||template.engine,
    source:template.builtin?(template.customized?'内置，用户改过':'内置'):'用户添加',
    description:clip(template.description),
    seats:template.roles.map(role=>{
      const seat=filled.get(role.id);
      return `${role.name}：${seat?`${seat.companionName}${seat.gearName?`（${seat.gearName}）`:''}`:role.required?'未安排':'未安排（可选）'}`;
    }),
    available:!reasons.length,...(reasons.length?{reason:[...new Set(reasons)].join('；')}:{})};
}

function companionRow(workflows,companion){
  const gears=companion.gears.map(gear=>{
    const provider=gear.provider||companion.provider;
    return [gear.name,toolName(workflows,provider),gear.model,gear.effort].filter(Boolean).join(' · ')+
      (workflows.callProviderReady(provider)?'':'（工具现在不可用）');
  });
  return {id:companion.id,name:companion.name,...(companion.role?{role:clip(companion.role,60)}:{}),gears:gears.length?gears:['还没有档位']};
}

const WEEKDAYS=['','周一','周二','周三','周四','周五','周六','周日'];
function schedule(mount){
  const {trigger,enabled}=mount;
  if(!trigger||trigger.type==='manual')return '手动运行';
  const when=trigger.type==='daily'
    ?`${trigger.days.length===7?'每天':trigger.days.map(day=>WEEKDAYS[day]).join('、')} ${trigger.time}`
    :`每 ${trigger.every} ${trigger.unit==='hours'?'小时':'分钟'}`;
  return when+(enabled?'':'（定时已关闭）');
}
function workflowRow(workflows,workflow,mounts){
  const here=mounts.filter(mount=>mount.workflowId===workflow.id);
  return {id:workflow.id,name:workflow.name,...(workflow.description?{description:clip(workflow.description)}:{}),
    stages:workflow.stages.map(stage=>`${stage.name}：${stage.positions.map(position=>position.name).join('、')}`),
    here:here.length?here.map(schedule):['未添加']};
}

export function starportGuide(workflows,chatId,{topic='',name=''}={}){
  if(typeof topic!=='string'||typeof name!=='string'||topic.length>200||name.length>200)
    throw Object.assign(Error('指南主题应为简短文字'),{status:400});
  const chat=workflows.store.chat(chatId);
  if(!chat)throw Object.assign(Error('对话不存在'),{status:404});
  const found=findTopic(topic);
  if(!found){
    return {...(topic.trim()?{notice:`没有「${clip(topic,40)}」这个主题，请从目录里选。目录里也没有时，如实告诉用户指南未收录，不要猜测。`}:{}),
      topics:GUIDE_TOPICS.map(({id,title,summary})=>({topic:id,title,summary})),
      architectures:clip(workflows.collaborationStore.list().map(template=>template.name).join('、'),400),
      companions:clip(workflows.companions().map(companion=>companion.name).join('、'),400)};
  }
  const result={topic:found.id,title:found.title,guide:topicById.get(found.id).text};
  const live=(key,rows,label)=>{
    const {rows:kept,note}=fit(rows,name,label);
    result[key]=kept;
    if(note)result.note=note;
  };
  if(found.id==='collaboration'){
    result.mode=MODES[workflows.settings().companionCallMode]||'';
    result.launch='本指南只供查看，不代表获准启动。只有本轮提供了 starport_collaboration_run，且符合上面的协作模式时，伙伴才能启动；否则告诉用户怎么启动。伙伴代为启动时，席位上的伙伴和档位还须在「设置 → 多伙伴调度」允许调用。';
    live('architectures',workflows.collaborationStore.list().map(template=>architecture(workflows,chat,template)),'协作架构');
  }else if(found.id==='companions')live('companions',workflows.companions().map(companion=>companionRow(workflows,companion)),'伙伴');
  else if(found.id==='workflows'){
    const mounts=workflows.mounts().filter(mount=>chat.project_id&&mount.projectId?mount.projectId===chat.project_id:mount.chatId===chat.id);
    live('workflows',workflows.workflows().map(workflow=>workflowRow(workflows,workflow,mounts)),'工作流');
  }
  return result;
}
