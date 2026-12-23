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
  browser_close_guard:'网页可能有未保存内容，已保留。',
  browser_in_use:'目标在前台或焦点不明，请先切到其他窗口。',browser_unverified:'浏览器状态未确认，请核对后再决定。',
  web_image_unavailable:'未取得可验证的新图，已停止坐标操作。',web_image_limit:'已用完本轮截图次数。',
  browser_restore_first:'请先还原为普通窗口。',browser_tab_count:'标签数不符合关闭条件。',clipboard_empty:'私有剪贴板为空。',
  web_disconnected:'网页已断开。',driver_integrity:'本机运行库校验失败。',
  archive_integrity:'安装包校验失败。',download_failed:'下载失败，请检查网络。',
  driver_unavailable:'请先安装 MaaFramework。',office_view_changed:'Office 视图已变化，请重新查看。',
  restore_unconfirmed:'未能确认窗口状态，请检查目标窗口。',process_still_running:'未能确认驱动退出，请检查目标窗口。',
};
const englishNotices=new Map([
  ['授权已变更，请刷新列表。','Grant changed. Refresh the list.'],
  ['选择已过期，请刷新后重选。','Selection expired. Refresh and reselect.'],
  ['窗口已变更，请刷新后重选。','Window changed. Refresh and reselect.'],
  ['请先停止已有连接。','Stop the existing connection first.'],
  ['网页可能有未保存内容，已保留。','Page kept open. It may have unsaved changes.'],
  ['目标在前台或焦点不明，请先切到其他窗口。','The target may be in use. Switch to another window.'],
  ['浏览器状态未确认，请核对后再决定。','Browser state unverified. Check before continuing.'],
  ['未取得可验证的新图，已停止坐标操作。','No verified new image. Coordinate actions stopped.'],
  ['已用完本轮截图次数。','Screenshot limit reached.'],
  ['请先还原为普通窗口。','Restore a normal window first.'],
  ['标签数不符合关闭条件。','The tab count does not allow closing.'],
  ['私有剪贴板为空。','Private clipboard empty.'],
  ['网页已断开。','Tab disconnected.'],
  ['本机运行库校验失败。','Runtime verification failed.'],
  ['安装包校验失败。','Download verification failed.'],
  ['下载失败，请检查网络。','Download failed. Check your network.'],
  ['请先安装 MaaFramework。','Install MaaFramework first for desktop apps.'],
  ['Office 视图已变化，请重新查看。','Office view changed. Inspect again.'],
  ['未能确认窗口状态，请检查目标窗口。','Window state unverified. Check the target.'],
  ['未能确认驱动退出，请检查目标窗口。','Driver exit unverified. Check the target.'],
  ['配对码已失效。点「连接 Edge / Chrome」获取新码。','Code expired. Select Pair Edge / Chrome to get a new one.'],
  ['网页连接已结束。如需继续，请重新连接并授权。','Disconnected. Pair again and approve to continue.'],
  ['无法确认窗口状态，请检查后重试停止。','Check the window state before trying to stop again.'],
  ['授权已到期。','Grant expired.'],
  ['正在准备后台操作…','Preparing background actions…'],
  ['启动失败，请核对运行库和窗口。','Could not start. Check the runtime and target.'],
  ['已授权自动操作，可随时停止。','Auto-approval active. You can stop at any time.'],
  ['已授权查看。每次操作将单独询问。','Inspection allowed. Actions require approval.'],
  ['已停止。已发出的操作无法撤回。','Stopped. Dispatched actions cannot be undone.'],
  ['精简表单仅用于网页。请点「连接 Edge / Chrome」。','Forms mode works on web pages. Select Pair Edge / Chrome.'],
  ['请点「连接 Edge / Chrome」，只配对命令窗口给出的本机练习页。','Pair Edge / Chrome on the local exercise page only.'],
  ['正在下载并校验 MaaFramework 6.0.0…','Downloading and verifying MaaFramework 6.0.0…'],
  ['运行库已就绪，请刷新窗口。','Runtime ready. Refresh the list.'],
  ['在目标页打开扩展，填入两分钟有效的配对码。','Enter the code in the extension within two minutes.'],
  ['正在读取本机窗口…','Reading local windows…'],
  ['选中目标后授权。窗口列表有效期 25 秒。','Select a target and approve. The list expires in 25 seconds.'],
  ['不是本次练习页。请先停止，再连接命令窗口给出的地址。','Wrong page. Stop and pair the address printed in your terminal.'],
  ['请先连接本次练习页。','Pair this practice page first.'],
  ['未找到可操作的窗口。','No eligible windows found.'],
  ['请先确认允许本机识字并向客户端返回画面文字。','Allow local OCR and returning recognized text first.'],
  ['操作未完成，请刷新后重试。','Incomplete. Refresh and check the result before continuing.'],
  ['本次授权已结束，请重新授权。','Access ended. A new grant is required.'],
  ['上次请求已处理。','Last request processed.'],
]);
function englishStatus(notice){
  const prefix='上次操作未完成 · ';
  const failure=notice.startsWith(prefix);
  const value=failure?notice.slice(prefix.length):notice;
  return (failure?'Incomplete · ':'')+(englishNotices.get(value)??value);
}
function describe({application,toolName,summary},detail,en){
  const parts=[text(application)+' · '+text(toolName)];
  if(detail?.control)parts.push([text(detail.control.type),text(detail.control.name)].filter(Boolean).join(' '));
  if(detail?.characters)parts.push(detail.characters+(en?' chars · ':' 字符 · ')+text(detail.preview));
  if(summary?.key)parts.push(summary.key==='Enter'?(en?'Enter (may submit the form)':'Enter（可能提交表单）'):summary.key);
  if(summary?.value!=null)parts.push((en?'Value ':'目标值 ')+summary.value);
  if(summary?.steps){
    const [right,left,up,down]=en?['Right ','Left ','Up ','Down ']:['向右','向左','向上','向下'];
    parts.push((summary.axis==='x'?(summary.steps>0?right:left):summary.steps>0?up:down)+Math.abs(summary.steps)+(en?' steps':' 格'));
  }
  if(summary?.x!=null)parts.push('('+summary.x+', '+summary.y+')'+(summary.toX!=null?' → ('+summary.toX+', '+summary.toY+')':''));
  return parts.join('   ');
}

// The two returned entry points are intentionally separate. The MCP transport
// receives call() only. Window lists, pairing secrets and approvals stay on the
// private parent/child stdio channel of the local Windows panel.
export function createOperator({native,files,display,controlsOnly=false,localOCR=false,formsOnly=false,lifeMs=900000,approvalMs=35000,practiceOrigin,guided=false}){
  const practice=practiceOrigin!==undefined;
  // Only the private, in-process client that runs the six fixed steps can opt
  // into a single local confirmation. The stdio entry has no such option.
  if(guided&&!practice)throw Error('Missing practice origin');
  if((formsOnly||localOCR)&&practice||[formsOnly,controlsOnly,localOCR].filter(Boolean).length>1)throw Error('Invalid observation mode');
  if(practice&&(!/^http:\/\/localhost:[1-9]\d{3,4}$/.test(practiceOrigin)||new URL(practiceOrigin).origin!==practiceOrigin))
    throw Error('Invalid practice origin');
  const chatId=randomUUID(),selectionKey=randomUUID();
  let english=false,installed=false,closed=false,client='',items=[],generation=0,notice='',auto=false;
  let disconnectedGeneration=-1;
  let busy=false,turn,controller,expiry,pairing,prompt,until=0,lastConnected=false,ready=false;
  const web=createWebTab({lifeMs,changed(){
    const connected=web.state().connected;
    if(!web.state().connecting&&pairing){
      if(!connected)notice='配对码已失效。点「连接 Edge / Chrome」获取新码。';
      pairing=undefined;
    }
    if(!connected&&lastConnected)items=[];
    const fresh=connected&&!lastConnected;
    lastConnected=connected;
    if(fresh)void local({op:'list'});
    else show();
  },disconnected:()=>{
    disconnectedGeneration=generation;
    void reset('网页连接已结束。如需继续，请重新连接并授权。');
  }});
  const driver=withWebTab(native,web,{installed:()=>installed});
  const gateway=createComputerGateway({driver,sharp,changed:show,limits:{calls:160,images:64}});
  const binding=()=>({provider:'stdio',modelId:selectionKey,mode:'local',approval:auto?'auto':'ask',
    observation:controlsOnly||formsOnly?'controls':'image',selectionKey,persistedKey:selectionKey});
  function show(reselectWeb=false){
    if(closed)return;
    const state=gateway.publicState(),session=web.state();
    display({client,english,installed,practice,guided,background:!!web.target()?.background,controlsOnly,localOCR,formsOnly,reselectWeb:reselectWeb===true,busy:busy||state.stopping,ready,auto,granted:!!state.authorization,
      allowCanvas:!!state.authorization?.allowCanvas,allowRead:!!state.authorization?.allowRead,allowEdit:!!state.authorization?.allowEdit,allowRestore:!!state.authorization?.allowRestore,
      stopError:!!state.stopError,authorization:text(state.authorization?.title),
      connected:session.connected,manageWindow:session.manageWindow===true,allowClose:session.allowClose===true,closeWindow:session.closeWindow===true,
      frames:session.frames===true,sameOrigin:session.sameOrigin===true,connecting:session.connecting,extensionPath,
      code:session.connecting?pairing?.code:'',until:until||session.until||0,notice:english?englishStatus(notice):notice,
      choices:items.map(x=>({text:(x.sameOrigin?(english?'Same origin · ':'同源换页 · '):x.web?(english?'Web · ':'网页 · '):x.minimized?(english?'Minimized · ':'最小化 · '):'')+text(x.application)+'  /  '+text(x.title),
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
      prompt={id,done,until:Date.now()+timeout,label:describe(card,detail,english)};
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
    if(guided&&!['stop','init','pair','use','list'].includes(input.op))return;
    if(input.op==='answer'){
      if(input.id===prompt?.id&&prompt)prompt.done(input.allow===true&&Date.now()<prompt.until);
      return;
    }
    if(input.op==='stop')return reset('已停止。已发出的操作无法撤回。');
    const state=gateway.publicState();
    if(busy||state.stopping||state.authorization||state.stopError)return;
    if(input.op==='language'){
      // Local display only. Never mint a fresh selection or touch grant policy.
      if(typeof input.english==='boolean'){english=input.english;show();}
      return;
    }
    const id=generation;
    let reselectWeb=false;
    busy=true;notice='';
    try{
      if(input.op==='init'){
        if(!guided&&typeof input.english==='boolean')english=input.english;
        if(guided)auto=true;
        if(formsOnly)notice='精简表单仅用于网页。请点「连接 Edge / Chrome」。';
        else if(practice)notice='请点「连接 Edge / Chrome」，只配对命令窗口给出的本机练习页。';
        else installed=await files.verified().then(()=>true,()=>false);
      }else if(input.op==='install'){
        if(formsOnly||practice||installed||web.target()||web.state().connecting)return;
        const abort=controller=new AbortController();
        notice='正在下载并校验 MaaFramework 6.0.0…';show();
        await files.install(abort.signal);
        if(id===generation){installed=true;notice='运行库已就绪，请刷新窗口。';}
      }else if(input.op==='pair'){
        if(web.state().connecting||web.target())return;
        if(guided)auto=true;
        items=[];
        const data=await web.pair({chatId,selectionKey});
        if(id===generation){pairing=data;notice='在目标页打开扩展，填入两分钟有效的配对码。';}
      }else if(input.op==='list'||input.op==='policy'){
        const selected=input.op==='policy'&&items.length===1&&items[0].web&&items[0].selectionToken===input.token?
          web.target()?.hwnd:undefined;
        if(input.op==='policy')auto=input.auto===true;
        if(web.state().connecting||formsOnly&&!web.target())return;
        items=[];notice='正在读取本机窗口…';show();
        const list=await gateway.list(chatId,binding());
        if(id===generation){
          items=practice?list.filter(row=>row.web&&row.title===practiceOrigin):formsOnly?list.filter(row=>row.web):list;
          // Carry only the visual selection across the same pairing. The
          // local user must explicitly grant the new policy with a new token.
          reselectWeb=!!selected&&selected===web.target()?.hwnd&&items.length===1&&items[0].web===true;
          notice=items.length?(guided?'请核对练习站点，只授权这次本机练习。':'选中目标后授权。窗口列表有效期 25 秒。'):
            practice?(web.target()?'不是本次练习页。请先停止，再连接命令窗口给出的地址。':'请先连接本次练习页。'):'未找到可操作的窗口。';
        }
      }else if(input.op==='use'&&items.some(item=>item.selectionToken===input.token)){
        if(guided&&(!auto||!web.target()?.background||web.target()?.title!==practiceOrigin)){
          notice='请断开后重新配对本机练习页，并允许切换标签。';
          return;
        }
        if(localOCR&&input.allowOCR!==true){notice='请先确认允许本机识字并向客户端返回画面文字。';return;}
        await arm(input.token,practice?{}:formsOnly?{formsOnly:true,allowRead:input.allowRead===true}:{allowRead:input.allowRead===true,allowEdit:input.allowEdit===true,allowRestore:input.allowRestore===true,
          allowCanvas:!controlsOnly&&input.allowCanvas===true});
      }
    }catch(e){
      if(id===generation)notice=reasons[e.code]||'操作未完成，请刷新后重试。';
    }finally{
      if(id===generation){busy=false;show(reselectWeb);}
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
        const summary=result.structuredContent?.summary,error=summary?.errorCode;
        const ended=name==='computer_browser'&&!result.isError&&summary?.confirmed===true&&
          ['close_tab','close_window'].includes(summary.closed);
        if(ended||!gateway.publicState().authorization||error==='call_budget')await reset('本次授权已结束，请重新授权。');
        else notice=error?'上次操作未完成 · '+(reasons[error]||text(error)):'上次请求已处理。';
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
