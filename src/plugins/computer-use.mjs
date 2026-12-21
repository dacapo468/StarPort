import {COMPUTER_MODE_UNSUPPORTED,COMPUTER_READ_ONLY_UNSUPPORTED,COMPUTER_PARTNER_UNSUPPORTED} from '../computer-use/capabilities.mjs';
import {fileURLToPath} from 'node:url';
import {downloadDetails} from '../net-proxy.mjs';
import {createComputerGateway} from '../computer-use/gateway.mjs';
import {DRIVER_VERSION,driverFiles,driverError} from '../computer-use/maa-runtime.mjs';
import {windowsDriver} from '../computer-use/maa-driver.mjs';
import {createWebTab,withWebTab} from '../computer-use/web-tab.mjs';

export const name='computer-use';
export const inject=['store','pluginDataDir','routes','ui','turnMcp','broadcast','computerTarget','computerSelectionKey','computerApprovalDetail'];
export const meta={title:'电脑操作',description:'授权一扇 Windows 窗口或一个 Edge、Chrome 标签页，后台点击、输入、按键、滚动和拖动。支持的窗口可保持最小化。',optional:true,defaultEnabled:false};

export function apply(ctx){
  const root=ctx.pluginDataDir(name);
  const files=driverFiles(root);
  let download,driverProgress,closed=false,installed=false,clearing=false,disabling=false;
  const changed=()=>{if(!closed)ctx.broadcast('plugin-event',{pluginId:name,type:'computer-use-changed',version:gateway.publicState().version});};
  const web=createWebTab({
    changed:()=>{if(!closed)gateway.publish();},
    disconnected:()=>{void gateway.revoke({targetDisconnected:true}).catch(()=>{});},
  });
  const driver=withWebTab(windowsDriver(root,files),web,{installed:()=>installed});
  const gateway=createComputerGateway({driver,changed,initialVersion:Date.now()*1000});
  const state=()=>({...gateway.publicState(),web:web.state(),driverVersion:DRIVER_VERSION,engine:'MaaFramework',customRuntime:files.custom,installed,downloading:!!download,clearing,driverProgress,
    supported:process.platform==='win32'&&process.arch==='x64'});
  function updateDriver(){return files.verified().then(()=>{installed=true;},()=>{installed=false;});}
  void updateDriver().then(changed);
  const response=(data,status=200)=>({data,status,headers:{'Cache-Control':'no-store'}});
  async function target(args,{retry=false,imageCheckId}={}){
    if(typeof args.chatId!=='string'||args.chatId.length>128)throw driverError('invalid_chat');
    const {companionId,gearId}=args;
    const metadata={
      ...(typeof companionId==='string'||companionId===null?{companionId}:{}),
      ...(typeof gearId==='string'?{gearId}:{}),
      ...(retry?{retryComputerCheck:true}:{}),
      ...(imageCheckId?{customImageCheck:imageCheckId}:{}),
    };
    const selectionKey=ctx.computerSelectionKey(args.chatId,metadata);
    const persistedKey=ctx.computerSelectionKey(args.chatId);
    if(retry&&gateway.publicState().active)throw driverError('computer_busy');
    gateway.observeSelection(args.chatId,(_id,binding)=>!(retry&&binding.compatibility==='host')&&
      binding.selectionKey===selectionKey&&binding.persistedKey===persistedKey);
    const rawSelection=ctx.computerSelectionKey(args.chatId,metadata,false);
    const rawPersisted=ctx.computerSelectionKey(args.chatId,undefined,false);
    const resolved=await ctx.computerTarget(args.chatId,metadata);
    if(rawSelection!==ctx.computerSelectionKey(args.chatId,metadata,false)||rawPersisted!==ctx.computerSelectionKey(args.chatId,undefined,false))
      throw driverError('selection_expired');
    const binding=resolved.binding&&{...resolved.binding,selectionKey:ctx.computerSelectionKey(args.chatId,metadata),
      persistedKey:ctx.computerSelectionKey(args.chatId)};
    return {supported:resolved.supported,reason:resolved.reason,compatibility:resolved.compatibility,approval:resolved.binding?.approval,
      customModel:resolved.compatibility==='host'?binding?.modelId:undefined,
      imageCheckId:resolved.imageCheckId,imageCheck:resolved.imageCheck,
      observation:resolved.binding?.observation,observationNotice:resolved.binding?.observationNotice,
      modelRouter:resolved.binding?.modelRouter,approveInspect:resolved.binding?.approveInspect,
      checking:resolved.checking,retryable:resolved.retryable,binding};
  }
  async function requireTarget(args){
    const resolved=await target(args);
    if(!resolved.supported)throw driverError(resolved.reason===COMPUTER_MODE_UNSUPPORTED||resolved.reason===COMPUTER_READ_ONLY_UNSUPPORTED?'permission_mode_unsupported':'partner_unsupported');
    return resolved.binding;
  }
  function fail(caught){
    const code=typeof caught?.code==='string'&&/^[a-z_]{1,40}$/.test(caught.code)?caught.code:'computer_failed';
    return response({error:code,version:gateway.publicState().version},caught?.status||409);
  }
  async function route(method,read,request){
    if(request.source!=='local')return response({error:'此操作仅限本机同源请求'},403);
    if(method!=='POST')return response({error:'需要 POST'},405);
    try{
      const args=await read(4096);
      switch(args.action){
        case 'check-image':
        case 'retry-compatibility':
        case 'state':{
          const imageCheckId=args.action==='check-image'?args.imageCheckId:undefined;
          if(args.action==='check-image'&&(typeof imageCheckId!=='string'||!imageCheckId||imageCheckId.length>64))
            throw driverError('selection_expired');
          const support=args.chatId?await target(args,{retry:args.action!=='state',imageCheckId}):{supported:false,reason:COMPUTER_PARTNER_UNSUPPORTED};
          const authorized=support.supported&&!!gateway.freeze({chatId:args.chatId,binding:support.binding});
          const {binding,...publicTarget}=support;
          return response({...state(),target:{...publicTarget,authorized}});
        }
        case 'windows':{
          const support=await target(args);
          if(!support.supported)throw driverError(support.reason===COMPUTER_MODE_UNSUPPORTED||support.reason===COMPUTER_READ_ONLY_UNSUPPORTED?'permission_mode_unsupported':'partner_unsupported');
          const authorized=!!gateway.freeze({chatId:args.chatId,binding:support.binding});
          const windows=await gateway.list(args.chatId,support.binding);
          const {binding,...publicTarget}=support;
          return response({...state(),target:{...publicTarget,authorized},windows});
        }
        case 'web-pair':{
          const binding=await requireTarget(args);
          gateway.versioned(args.version);
          const status=state();
          if(!status.supported)throw driverError('windows_x64_required');
          if(status.active||status.authorization||status.stopError||status.stopping||closed||clearing||disabling||download)
            throw driverError('computer_busy');
          const webPair=await web.pair({chatId:args.chatId,selectionKey:binding.selectionKey});
          gateway.publish();
          return response({...state(),webPair});
        }
        case 'web-cancel':{
          gateway.versioned(args.version);
          web.disconnect();
          return response(state());
        }
        case 'authorize':
          const binding=await requireTarget(args);
          if(!installed&&!web.target()||download||clearing||disabling||closed)throw driverError('driver_unavailable');
          await gateway.authorize(args.chatId,args.selectionToken,args.version,binding,
            {allowRead:args.allowRead===true,allowEdit:args.allowEdit===true,allowRestore:args.allowRestore===true,
              allowCanvas:args.allowCanvas===true});
          return response(state());
        case 'approval-detail':
          return response({detail:typeof args.chatId==='string'&&typeof args.id==='string'?
            ctx.computerApprovalDetail?.(args.chatId,args.id,args.runId)??null:null});
        case 'revoke':
          gateway.versioned(args.version);
          await gateway.revoke({stopConversation:true});
          return response(state());
        case 'install':{
          gateway.versioned(args.version);
          if(download||clearing||disabling||gateway.publicState().active)throw driverError('computer_busy');
          const controller=new AbortController();
          const taskId=crypto.randomUUID();
          driverProgress={taskId,phase:'download',received:0,total:0};
          const done=files.install(controller.signal,progress=>{
            driverProgress={taskId,...progress};
          }).then(()=>{
            installed=true;
            driverProgress=undefined;
          },error=>{
            const code=['archive_integrity','driver_integrity','download_too_large'].includes(error?.code)
              ?error.code:'download_failed';
            const reason=code==='archive_integrity'||code==='driver_integrity'?'integrity':'network';
            driverProgress=controller.signal.aborted?undefined:{
              ...driverProgress,taskId,phase:'failed',error:code,
              ...downloadDetails(error,reason,driverProgress?.proxy||'direct')
            };
          }).finally(()=>{download=null;gateway.publish();});
          download={controller,done};
          gateway.publish();
          await done;
          return response(state());
        }
        case 'cancel-install':
          if(download){
            driverProgress={...driverProgress,phase:'cancelling'};
            download.controller.abort();
          }
          return response(state());
        case 'clear-and-disable':
        case 'clear': {
          gateway.versioned(args.version);
          if(clearing||disabling)throw driverError('computer_busy');
          clearing=true;
          gateway.publish();
          try{
            download?.controller.abort();await download?.done;
            await gateway.revoke({stopConversation:true});
            await files.clear();installed=false;driverProgress=undefined;
            if(args.action==='clear-and-disable')return response(await ctx.disableSelf());
          }finally{clearing=false;gateway.publish();}
          return response(state());
        }
        default:return response({error:'无效操作'},400);
      }
    }catch(error){return fail(error);}
  }
  ctx.effect(()=>ctx.routes.add('/api/computer-use',route));
  ctx.effect(()=>ctx.routes.add('/api/computer-use/stop',async(method,read,request)=>{
    if(request.source!=='local')return response({error:'此操作仅限本机同源请求'},403);
    if(method!=='POST')return response({error:'需要 POST'},405);
    const stopping=gateway.revoke({stopConversation:true});
    void stopping.catch(()=>{});
    return response({...state(),notice:'已撤销操作权限。已发出的系统消息无法撤回。'});
  },{immediate:true}));
  ctx.effect(()=>ctx.turnMcp.add(name,context=>(installed||web.target())&&!clearing&&!disabling&&!closed?gateway.prepare({...context,profileDir:root}):null,
    context=>gateway.capture(context)));
  ctx.effect(()=>ctx.turnMcp.onSelectionChange(chatId=>{
    const selections=new Map();
    gateway.observeSelection(chatId,(id,binding)=>{
      if(!selections.has(id))selections.set(id,ctx.computerSelectionKey(id));
      const selected=selections.get(id);
      if(binding.persistedKey===selected)return true;
      if(binding.selectionKey!==selected)return false;
      binding.persistedKey=selected;
      return true;
    });
  }));
  ctx.effect(()=>ctx.beforeDisable(async()=>{
    disabling=true;
    try{
      download?.controller.abort();
      await download?.done;
      await gateway.revoke({stopConversation:true});
    }catch(error){
      disabling=false;
      throw error;
    }
  }));
  ctx.effect(()=>ctx.ui.register({id:name,title:meta.title,staticDir:fileURLToPath(new URL('../computer-use/ui/',import.meta.url)),
    slots:['composer-menu','composer-bar'].map(slot=>({slot,entry:'/plugins/computer-use/computer-use.js'}))}));
  ctx.effect(()=>async()=>{
    closed=true;
    download?.controller.abort();
    await download?.done;
    await gateway.dispose();
  });
}
