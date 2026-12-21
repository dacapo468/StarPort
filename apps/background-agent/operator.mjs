import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {textView} from './local-ocr.mjs';
import {createComputerGateway} from '../../src/computer-use/agent-gateway.mjs';
import {createWebTab,withWebTab,extensionPath} from '../../src/computer-use/web-tab.mjs';

const text=value=>String(value||'').replace(/[\p{Cc}\p{Cf}]+/gu,' ').trim().slice(0,200);
const failure=code=>({isError:true,content:[{type:'text',text:code}],structuredContent:{summary:{errorCode:code}}});
const reasons={
  version_conflict:'授权已变更，请刷新列表。',selection_expired:'选择已过期，请刷新后重选。',
  window_changed:'窗口已变更，请刷新后重选。',web_busy:'请先停止已有连接。',
  web_disconnected:'网页已断开。',driver_integrity:'本机运行库校验失败。',
  archive_integrity:'安装包校验失败。',download_failed:'下载失败，请检查网络。',
  driver_unavailable:'请先安装 MaaFramework。',office_view_changed:'Office 视图已变化，请重新查看。',
  restore_unconfirmed:'未能确认窗口状态，请检查目标窗口。',process_still_running:'未能确认驱动退出，请检查目标窗口。',
};
function describe({application,toolName,summary},detail){
  const parts=[text(application)+' · '+text(toolName)];
  if(detail?.control)parts.push([text(detail.control.type),text(detail.control.name)].filter(Boolean).join(' '));
  if(detail?.characters)parts.push(detail.characters+' 字符 · '+text(detail.preview));
  if(summary?.key)parts.push(summary.key);
  if(summary?.value!=null)parts.push('目标值 '+summary.value);
  if(summary?.steps)parts.push((summary.axis==='x'?(summary.steps>0?'向右':'向左'):summary.steps>0?'向上':'向下')+Math.abs(summary.steps)+' 格');
  if(summary?.x!=null)parts.push('('+summary.x+', '+summary.y+')'+(summary.toX!=null?' → ('+summary.toX+', '+summary.toY+')':''));
  return parts.join('   ');
}

// The two returned entry points are intentionally separate. The MCP transport
// receives call() only. Window lists, pairing secrets and approvals stay on the
// private parent/child stdio channel of the local Windows panel.
export function createOperator({native,files,display,controlsOnly=false,localOCR=false,lifeMs=900000,approvalMs=35000,practiceOrigin}){
  const practice=practiceOrigin!==undefined;
  if(localOCR&&(controlsOnly||practice))throw Error('Invalid observation mode');
  if(practice&&(!/^http:\/\/localhost:[1-9]\d{3,4}$/.test(practiceOrigin)||new URL(practiceOrigin).origin!==practiceOrigin))
    throw Error('Invalid practice origin');
  const chatId=randomUUID(),selectionKey=randomUUID();
  let installed=false,closed=false,client='',items=[],generation=0,notice='',auto=false;
  let disconnectedGeneration=-1;
  let busy=false,turn,controller,expiry,pairing,prompt,until=0,lastConnected=false,ready=false;
  const web=createWebTab({lifeMs,changed(){
    const connected=web.state().connected;
    if(!web.state().connecting)pairing=undefined;
    if(!connected&&lastConnected)items=[];
    const fresh=connected&&!lastConnected;
    lastConnected=connected;
    if(fresh)void local({op:'list'});
    else show();
  },disconnected:()=>{
    disconnectedGeneration=generation;
    void reset('网页已断开。请检查上次操作结果，重新连接并授权。');
  }});
  const driver=withWebTab(native,web,{installed:()=>installed});
  const gateway=createComputerGateway({driver,sharp,changed:show,limits:{calls:160,images:64}});
  const binding=()=>({provider:'stdio',modelId:selectionKey,mode:'local',approval:auto?'auto':'ask',
    observation:controlsOnly?'controls':'image',selectionKey,persistedKey:selectionKey});
  function show(){
    if(closed)return;
    const state=gateway.publicState(),session=web.state();
    display({client,installed,practice,controlsOnly,localOCR,busy:busy||state.stopping,ready,auto,granted:!!state.authorization,
      allowCanvas:!!state.authorization?.allowCanvas,allowRead:!!state.authorization?.allowRead,allowEdit:!!state.authorization?.allowEdit,allowRestore:!!state.authorization?.allowRestore,
      stopError:!!state.stopError,authorization:text(state.authorization?.title),
      connected:session.connected,frames:session.frames===true,sameOrigin:session.sameOrigin===true,connecting:session.connecting,extensionPath,
      code:session.connecting?pairing?.code:'',until:until||session.until||0,notice,
      choices:items.map(x=>({text:(x.sameOrigin?'同源换页 · ':x.web?'网页 · ':x.minimized?'最小化 · ':'')+text(x.application)+'  /  '+text(x.title),
        token:x.selectionToken,canvasOption:!!x.canvasOption})),
      confirmation:prompt?{id:prompt.id,label:prompt.label,until:prompt.until}:null});
  }
  function requestApproval(card,signal,ms,detail){
    if(closed||signal.aborted||prompt)return false;
    return new Promise(resolve=>{
      const cancel=()=>done(false);
      const timeout=Math.min(ms,approvalMs);
      const done=ok=>{
        if(prompt?.id!==id)return;
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        prompt=undefined;
        resolve(ok);show();
      };
      const id=randomUUID(),timer=setTimeout(cancel,timeout);
      prompt={id,done,until:Date.now()+timeout,label:describe(card,detail)};
      signal.addEventListener('abort',cancel,{once:true});
      show();
    });
  }
  async function reset(message){
    ++generation;
    clearTimeout(expiry);until=0;ready=false;turn=undefined;
    const previous=controller;
    controller=undefined;busy=false;
    prompt?.done(false);
    pairing=undefined;items=[];auto=false;notice=message;
    const stopping=gateway.revoke();
    previous?.abort();
    try{await stopping;}
    catch(e){notice=reasons[e.code]||'无法确认窗口状态，请检查后重试停止。';}
    show();
  }
  function arm(token,policy){
    const key=binding();
    return gateway.authorize(chatId,token,gateway.publicState().version,key,policy).then(async()=>{
      const authorization=gateway.freeze({chatId,binding:key});
      if(!authorization)return;
      const id=generation;
      const abort=controller=new AbortController();
      turn=gateway.prepare({chatId,binding:key,authorization,runId:randomUUID(),transport:'headers',
        signal:abort.signal,requestApproval,stop:()=>abort.abort()});
      items=[];pairing=undefined;
      until=Math.min(Date.now()+lifeMs,web.state().until||Infinity);
      expiry=setTimeout(()=>{void reset('授权已到期。');},Math.max(0,until-Date.now()));
      notice='正在准备后台操作…';show();
      try{await turn.ready();}
      catch{if(id===generation)await reset('启动失败，请核对运行库和窗口。');return;}
      if(id!==generation||abort.signal.aborted)return;
      ready=true;
      notice=auto?'已授权自动操作，可随时停止。':'已授权查看。每次操作将单独询问。';
    });
  }
  async function local(input){
    if(closed)return;
    if(input.op==='answer'){
      if(input.id===prompt?.id&&prompt)prompt.done(input.allow===true&&Date.now()<prompt.until);
      return;
    }
    if(input.op==='stop')return reset('已停止。已发出的操作无法撤回。');
    const state=gateway.publicState();
    if(busy||state.stopping||state.authorization||state.stopError)return;
    const id=generation;
    busy=true;notice='';
    try{
      if(input.op==='init'){
        if(practice)notice='请点「连接 Edge / Chrome」，只配对命令窗口给出的本机练习页。';
        else installed=await files.verified().then(()=>true,()=>false);
      }else if(input.op==='install'){
        if(practice||installed||web.target()||web.state().connecting)return;
        const abort=controller=new AbortController();
        notice='正在下载并校验 MaaFramework 6.0.0…';show();
        await files.install(abort.signal);
        if(id===generation){installed=true;notice='运行库已就绪，请刷新窗口。';}
      }else if(input.op==='pair'){
        items=[];
        const data=await web.pair({chatId,selectionKey});
        if(id===generation){pairing=data;notice='在目标页打开扩展，填入两分钟有效的配对码。';}
      }else if(input.op==='list'||input.op==='policy'){
        if(input.op==='policy')auto=input.auto===true;
        if(web.state().connecting)return;
        items=[];notice='正在读取本机窗口…';show();
        const list=await gateway.list(chatId,binding());
        if(id===generation){
          items=practice?list.filter(row=>row.web&&row.title===practiceOrigin):list;
          notice=items.length?'选中目标后授权。窗口列表有效期 25 秒。':
            practice?(web.target()?'不是本次练习页。请先停止，再连接命令窗口给出的地址。':'请先连接本次练习页。'):'未找到可操作的窗口。';
        }
      }else if(input.op==='use'&&items.some(item=>item.selectionToken===input.token)){
        if(localOCR&&input.allowOCR!==true){notice='请先确认允许本机识字并向客户端返回画面文字。';return;}
        await arm(input.token,practice?{}:{allowRead:input.allowRead===true,allowEdit:input.allowEdit===true,allowRestore:input.allowRestore===true,
          allowCanvas:!controlsOnly&&input.allowCanvas===true});
      }
    }catch(e){
      if(id===generation)notice=reasons[e.code]||'操作未完成，请刷新后重试。';
    }finally{
      if(id===generation){busy=false;show();}
    }
  }
  return {
    local,
    identify(name){client=text(name).slice(0,54);show();},
    async call(name,args,signal){
      if(closed||!ready||!turn||until<=Date.now())return failure('authorization_required');
      if(prompt||busy)return failure('computer_busy');
      const current=turn,id=generation;
      busy=true;show();
      try{
        const reading=localOCR&&name==='computer_inspect';
        let result=await current.call(name,args,signal);
        if(reading&&!result.isError&&current===turn&&!closed&&id===generation){
          const stop=controller.signal;
          try{result=await textView(result,signal?AbortSignal.any([signal,stop]):stop);}
          catch{result=failure(stop.aborted?'authorization_revoked':'recognition_failed');}
        }
        if(id===disconnectedGeneration){
          const reply=failure('web_disconnected');
          reply.content[0].text='网页已断开。上次操作可能已生效，请勿重试。需要用户重新连接并授权。';
          return reply;
        }
        if(closed||id!==generation||current!==turn||reading&&(until<=Date.now()||signal?.aborted||controller?.signal.aborted))
          return failure('authorization_revoked');
        const error=result.structuredContent?.summary?.errorCode;
        if(!gateway.publicState().authorization||error==='call_budget')await reset('本次授权已结束，请重新授权。');
        else notice=error?'上次操作未完成 · '+text(error):'上次请求已处理。';
        return result;
      }finally{
        if(id===generation){busy=false;show();}
      }
    },
    async close(){
      if(closed)return;
      closed=true;++generation;
      clearTimeout(expiry);
      prompt?.done(false);
      const cleanup=gateway.dispose();
      controller?.abort();
      await cleanup;
    },
  };
}
