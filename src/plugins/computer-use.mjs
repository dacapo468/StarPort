import {COMPUTER_MODE_UNSUPPORTED,COMPUTER_PARTNER_UNSUPPORTED} from '../computer-use/capabilities.mjs';
import {fileURLToPath} from 'node:url';
import {createComputerGateway} from '../computer-use/gateway.mjs';
import {DRIVER_VERSION,driverFiles,windowsDriver,driverError} from '../computer-use/driver.mjs';

export const name='computer-use';
export const inject=['store','pluginDataDir','routes','ui','turnMcp','broadcast','computerTarget'];
export const meta={title:'电脑操作',description:'授权支持的伙伴在后台操作一扇 Windows 窗口。',optional:true,defaultEnabled:false};

export function apply(ctx){
  const root=ctx.pluginDataDir(name);
  const files=driverFiles(root),driver=windowsDriver(root,files);
  let download,closed=false,installed=false,clearing=false,disabling=false;
  const changed=()=>{if(!closed)ctx.broadcast('plugin-event',{pluginId:name,type:'computer-use-changed',version:gateway.publicState().version});};
  const gateway=createComputerGateway({driver,changed,initialVersion:Date.now()*1000});
  const state=()=>({...gateway.publicState(),driverVersion:DRIVER_VERSION,installed,downloading:!!download,clearing,
    supported:process.platform==='win32'&&process.arch==='x64'});
  function updateDriver(){return files.verified().then(()=>{installed=true;},()=>{installed=false;});}
  void updateDriver().then(changed);
  const response=(data,status=200)=>({data,status,headers:{'Cache-Control':'no-store'}});
  async function target(args){
    if(typeof args.chatId!=='string'||args.chatId.length>128)throw driverError('invalid_chat');
    const {companionId,gearId}=args;
    const resolved=await ctx.computerTarget(args.chatId,{
      ...(typeof companionId==='string'||companionId===null?{companionId}:{}),
      ...(typeof gearId==='string'?{gearId}:{}),
    });
    return {supported:resolved.supported,reason:resolved.reason,binding:resolved.binding};
  }
  async function requireTarget(args){
    const resolved=await target(args);
    if(!resolved.supported)throw driverError(resolved.reason===COMPUTER_MODE_UNSUPPORTED?'permission_mode_unsupported':'partner_unsupported');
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
        case 'state':{
          const support=args.chatId?await target(args):{supported:false,reason:COMPUTER_PARTNER_UNSUPPORTED};
          return response({...state(),target:{supported:support.supported,reason:support.reason,
            authorized:support.supported&&!!gateway.freeze({chatId:args.chatId,binding:support.binding})}});
        }
        case 'windows':
          return response({...state(),target:{supported:true},windows:await gateway.list(args.chatId,await requireTarget(args))});
        case 'authorize':
          const binding=await requireTarget(args);
          if(!installed||download||clearing||disabling)throw driverError('driver_unavailable');
          await gateway.authorize(args.chatId,args.selectionToken,args.version,binding);
          return response(state());
        case 'revoke':
          gateway.versioned(args.version);
          await gateway.revoke({stopConversation:true});
          return response(state());
        case 'install':{
          gateway.versioned(args.version);
          if(download||clearing||disabling||gateway.publicState().active)throw driverError('computer_busy');
          const controller=new AbortController();
          const done=files.install(controller.signal).then(()=>{installed=true;},error=>{
            if(!controller.signal.aborted)return fail(error);
          });
          download={controller,done};
          gateway.publish();
          const result=await done;
          download=null;gateway.publish();
          return result||response(state());
        }
        case 'cancel-install':
          download?.controller.abort();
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
            await files.clear();installed=false;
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
  ctx.effect(()=>ctx.turnMcp.add(name,context=>installed&&!clearing&&!disabling?gateway.prepare({...context,profileDir:root}):null,
    context=>gateway.capture(context)));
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
