import { randomUUID } from 'node:crypto';
import { NotificationSounds, SOUND_LIMIT } from './notification-sounds.mjs';

export { chimeWav, QUESTION_CHIME } from './notification-sounds.mjs';

// Task-finished notifications. This module decides whether to notify and what
// the popup says; the notifier (notifier-windows.mjs on Windows) draws the
// popup, plays the chime and flashes the taskbar button.
const OPEN_WINDOW_MS=60000,THEMES=['sea','port','deep-space','light'];
const COMPLETION_HISTORY_LIMIT=256;
const FAILURE_STATES=new Set(['error','failed','verify-failed','partial']);
const COMPLETION_STATES=new Set(['complete','done','passed',...FAILURE_STATES]);
const TEXT={
  zh:{app:'星港',complete:'已完成',error:'出错了',passed:'验收通过',done:'已完成',failed:'运行失败','verify-failed':'验收未通过',partial:'部分未完成',
    testTitle:'通知测试',testBody:'任务做完时，星港会这样提醒你。点这里回到对话。',code:'[代码]',formula:'[公式]',errorBody:'任务没有完成',
    partialBody:'部分参与者没有完成任务',question:'等你回答',questionBody:'有个问题等你选择',moreQuestions:'（另有 {count} 个问题）'},
  en:{app:'Starport',complete:'Done',error:'Failed',passed:'Verified',done:'Done',failed:'Run failed','verify-failed':'Verification failed',partial:'Partially complete',
    testTitle:'Test notification',testBody:'This is how Starport tells you a task is done. Click here to return to the conversation.',code:'[code]',formula:'[formula]',errorBody:'The task did not finish',
    partialBody:'Some participants did not finish',question:'Needs your answer',questionBody:'A question is waiting for your response',moreQuestions:' (+{count} more)'}
};
const TEX={'\\alpha':'α','\\beta':'β','\\gamma':'γ','\\delta':'δ','\\epsilon':'ϵ','\\varepsilon':'ε','\\lambda':'λ','\\mu':'μ','\\pi':'π','\\sigma':'σ',
  '\\tau':'τ','\\phi':'φ','\\omega':'ω','\\Delta':'Δ','\\Sigma':'Σ','\\Omega':'Ω','\\times':'×','\\cdot':'·','\\approx':'≈','\\leq':'≤','\\geq':'≥','\\le':'≤','\\ge':'≥','\\neq':'≠','\\to':'→','\\infty':'∞','\\pm':'±'};
const SUPERSCRIPT={'0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','-':'⁻','+':'⁺',n:'ⁿ'};
const fail=(message,status=400)=>Object.assign(new Error(message),{status});

// A plain-text summary of a Markdown reply, short enough for two popup lines.
export function excerpt(text,limit=120,language='en'){
  const words=TEXT[language]||TEXT.en;
  const plain=String(text||'')
    .replace(/```[\s\S]*?(?:```|$)/g,` ${words.code} `)
    .replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g,` ${words.formula} `)
    .replace(/\$([^$\n]+)\$/g,'$1')
    .replace(/\\[a-zA-Z]+/g,command=>TEX[command]??'')
    .replace(/\^(?:\{([-+]?[0-9n]+)\}|([0-9n]))/g,(_,group,single)=>[...group??single].map(c=>SUPERSCRIPT[c]).join(''))
    .replace(/[{}]/g,'')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
    .replace(/`([^`\n]*)`/g,'$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm,'')
    .replace(/(\*\*|__|~~)(.+?)\1/g,'$2').replace(/\*([^*\n]+)\*/g,'$1')
    .replace(/<[^>]+>/g,' ')
    .replace(/\s+/g,' ').trim();
  const chars=[...plain];
  return chars.length>limit?chars.slice(0,limit-1).join('').trimEnd()+'…':plain;
}

export class Notifications{
  constructor({store,dataDir,notifier=null,muteAlerts=false,broadcast=()=>{},isBusy=()=>false,now=Date.now}){
    Object.assign(this,{store,notifier:muteAlerts?null:notifier,muteAlerts,broadcast,isBusy,now});
    this.pages=new Map();this.pending=null;this.completionEvents=new Map();
    this.sounds=new NotificationSounds(store,dataDir);
    const look=store.setting('notifications-look',{})||{};
    this.look={theme:THEMES.includes(look.theme)?look.theme:'sea',language:look.language==='zh'?'zh':'en'};
    if(this.notifier)this.notifier.onOpen=event=>this.opened(event);
  }
  get native(){return !!this.notifier?.available;}
  settings(){const saved=this.store.setting('notifications',{})||{};return {enabled:saved.enabled!==false,sound:saved.sound!==false};}
  status(){
    const {enabled,sound}=this.settings();
    return {enabled,sound:sound&&!this.muteAlerts,native:this.native,sounds:this.sounds.status()};
  }
  changed(){const status=this.status();this.broadcast('notifications',status);return status;}
  audio(kind,options){return this.sounds.audio(kind,options);}
  update(input={}){
    if(!input||typeof input!=='object')throw fail('通知设置无效');
    const next=this.settings();
    for(const key of ['enabled','sound'])if(Object.hasOwn(input,key)){if(typeof input[key]!=='boolean')throw fail('通知设置无效');next[key]=input[key];}
    this.store.setSetting('notifications',next);
    if(!next.enabled)this.notifier?.dismiss?.();
    else if(!next.sound)this.notifier?.mute?.();
    return this.changed();
  }
  // Pages are counted while their event stream is open, so a closed window
  // never keeps notifications quiet. Reports say what the page is showing.
  connect(client){if(!this.validClient(client))return;const page=this.page(client);page.streams++;}
  disconnect(client){const page=this.pages.get(client);if(page&&--page.streams<=0)this.pages.delete(client);}
  report(client,input={}){
    if(!this.validClient(client))throw fail('页面标识无效');
    const page=this.page(client);
    Object.assign(page,{focused:input.focused===true,visible:input.visible!==false,chatId:typeof input.chatId==='string'&&input.chatId?input.chatId:null,at:this.now()});
    const look={theme:THEMES.includes(input.theme)?input.theme:this.look.theme,language:input.language==='en'?'en':input.language==='zh'?'zh':this.look.language};
    if(look.theme!==this.look.theme||look.language!==this.look.language){this.look=look;this.store.setSetting('notifications-look',look);}
    return {ok:true};
  }
  validClient(client){return typeof client==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(client);}
  page(client){let page=this.pages.get(client);if(!page){page={streams:0,focused:false,visible:false,chatId:null,at:0};this.pages.set(client,page);}return page;}
  live(){return [...this.pages.values()].filter(page=>page.streams>0);}
  preferredClient(eligible,requested){
    if(eligible.has(requested))return requested;
    const priority=page=>!page.visible?0:page.focused?2:1;
    const live=[...this.pages].filter(([id,page])=>eligible.has(id)&&page.streams>0);
    live.sort(([,a],[,b])=>priority(b)-priority(a)||b.at-a.at);
    return live[0]?.[0];
  }
  watching(chatId){return this.live().some(page=>page.focused&&page.visible&&page.chatId===chatId);}
  focused(){return this.live().some(page=>page.focused&&page.visible);}
  // Called by the runner and workflows when a task ends on its own.
  finished({chatId,completionId,status='complete',kind='chat',text='',label=''}={}){
    if(completionId&&this.completionEvents.has(completionId))return null;
    const record=decision=>{
      if(completionId){
        this.completionEvents.set(completionId,{chatId,status,kind,decision,at:this.now()});
        if(this.completionEvents.size>COMPLETION_HISTORY_LIMIT)
          this.completionEvents.delete(this.completionEvents.keys().next().value);
      }
      return null;
    };
    if(!COMPLETION_STATES.has(status))return record('canceled');
    const chat=chatId&&this.store.chat(chatId);
    if(!chat||chat.options?.desk)return record('internal');
    const head=this.store.queue?.list(chatId)[0];
    if(head?.state==='queued'||head?.state==='dispatching')return record('queue-continuing');
    if(this.isBusy(chatId))return record('participants-active');
    const settings=this.settings();
    if(!settings.enabled)return record('disabled');
    if(this.watching(chatId))return record('watching');
    const words=TEXT[this.look.language],failed=FAILURE_STATES.has(status);
    const summary=(status==='partial'?words.partialBody:excerpt(text,120,this.look.language))||(failed?words.errorBody:'');
    record('delivered');
    return this.deliver({id:completionId,chatId,kind,tone:failed?'error':'complete',
      source:this.source(chat,words),state:words[status]||words[failed?'error':'complete'],
      title:excerpt(chat.title,60,this.look.language),body:label?`${label}${summary?(this.look.language==='en'?': ':'：')+summary:''}`:summary},
      {sound:settings.sound,flash:!this.focused()});
  }
  // Called by the runner when a conversation's own model stops to ask the user a question
  // (Claude's AskUserQuestion, Codex's request for input). The task waits until it is answered,
  // so this is told apart from "done": its own state, colour and chime.
  asked({chatId,request}={}){
    const settings=this.settings();
    if(!settings.enabled||!chatId||this.watching(chatId))return null;
    const chat=this.store.chat(chatId);if(!chat||chat.options?.desk)return null;
    const words=TEXT[this.look.language],questions=Array.isArray(request?.params?.questions)?request.params.questions:[];
    const text=excerpt(questions[0]?.question||questions[0]?.header||'',110,this.look.language)||words.questionBody;
    const more=questions.length>1?words.moreQuestions.replace('{count}',questions.length-1):'';
    return this.deliver({chatId,kind:'question',tone:'question',source:this.source(chat,words),state:words.question,
      title:excerpt(chat.title,60,this.look.language),body:text+more},{sound:settings.sound,flash:!this.focused()});
  }
  source(chat,words){
    const room=chat.group_id?this.store.db.prepare('SELECT name FROM groups WHERE id=?').get(chat.group_id)?.name:'';
    return room?`${words.app} · ${room}`:words.app;
  }
  test(chatId=null,client=null){
    const settings=this.settings(),words=TEXT[this.look.language],chat=typeof chatId==='string'?this.store.chat(chatId):null;
    return this.deliver({chatId:chat&&!chat.options?.desk?chat.id:null,kind:'test',tone:'complete',source:words.app,state:words.complete,title:words.testTitle,body:words.testBody},
      {sound:settings.enabled&&settings.sound,flash:false,client:this.validClient(client)?client:null});
  }
  deliver({id=randomUUID(),...item},{sound,flash,client=null}){
    sound=sound&&!this.muteAlerts;
    const notification={id,...item,theme:this.look.theme,language:this.look.language,at:this.now()};
    const soundKind=item.tone;
    const audio=sound?this.audio(soundKind):null;
    const soundRevision=audio?.revision??null;
    let native=this.native;
    if(native)try{this.notifier.show({...notification,sound,flash,soundKind},audio);}catch{native=false;}
    this.broadcast('notification',{...notification,sound,soundKind,soundRevision,native},client);
    return notification;
  }
  // The popup body was clicked. The helper has already raised an open
  // Starport window, or started a new one that picks the chat up on boot.
  opened({chatId,raised}={}){
    if(typeof chatId!=='string'||!this.store.chat(chatId))return;
    if(raised&&this.live().length)this.broadcast('notification-open',{chatId});
    else this.pending={chatId,at:this.now()};
  }
  take(){const pending=this.pending;this.pending=null;return pending&&this.now()-pending.at<OPEN_WINDOW_MS?pending.chatId:null;}
  async handle(method,path,read){
    if(path==='/api/notifications'&&method==='GET')return {data:{...this.status(),open:this.take()}};
    if(path==='/api/notifications'&&method==='PUT')return {data:this.update(await read())};
    if(path==='/api/notifications/test'&&method==='POST'){const input=await read();return {data:{ok:true,notification:this.test(input.chatId,input.client)}};}
    const route=/^\/api\/notifications\/sound\/(complete|question)(\/preview)?$/.exec(path);
    if(route){
      const [,kind,preview]=route;
      if(preview&&method==='POST'){
        const {preset=null,revision=null}=(await read())??{};
        const {enabled,sound}=this.settings();
        if(this.muteAlerts||!enabled||!sound)throw fail('开启通知和提示音后可试听',409);
        const audio=this.audio(kind,{preset,revision});
        if(this.native&&this.notifier.preview)try{this.notifier.preview(audio);return {data:{native:true}};}catch{}
        return {data:{native:false}};
      }
      if(!preview){
        if(method==='PUT')this.sounds.select(kind,(await read())??{});
        else if(method==='POST')this.sounds.upload(kind,await read(Math.ceil(SOUND_LIMIT/3)*4+4096,'音频文件不能超过 2 MB'));
        else if(method==='DELETE')this.sounds.replace(kind,null);
        else return null;
        return {data:this.changed(),status:method==='POST'?201:200};
      }
    }
    if(path==='/api/presence'&&method==='POST'){const input=await read();return {data:this.report(input.client,input)};}
    return null;
  }
  close(){this.notifier?.close?.();}
}
