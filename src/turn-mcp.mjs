import {randomBytes,timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {CallToolRequestSchema,ListToolsRequestSchema,McpError} from '@modelcontextprotocol/sdk/types.js';
import {REDACTED_MCP_PREFIX} from './redacted-mcp.mjs';

export class TurnMcp {
  #providers=new Map();
  #selectionObservers=new Set();
  onSelectionChange(observer){
    this.#selectionObservers.add(observer);
    return ()=>this.#selectionObservers.delete(observer);
  }
  selectionChanged(chatId){for(const observer of this.#selectionObservers)observer(chatId);}
  add(id,prepare,freeze){
    if(!/^[a-z0-9_-]{1,32}$/.test(id)||this.#providers.has(id)||typeof prepare!=='function')throw Error('轮次工具注册无效');
    this.#providers.set(id,{prepare,freeze});
    return ()=>this.#providers.delete(id);
  }
  capture(context){
    return [...this.#providers].map(([id,provider])=>({id,provider,authorization:provider.freeze?.(context)}));
  }
  async open(context,captured=this.capture(context)){
    for(const {id,provider,authorization} of captured){
      if(this.#providers.get(id)!==provider)continue;
      const spec=provider.prepare({...context,authorization});
      if(!spec)continue;
      try{return await openTurnMcp(id,spec,context.signal);}
      catch(error){spec.close?.();throw error;}
    }
    return null;
  }
}

export async function openTurnMcp(id,spec,signal){
  const nonce=randomBytes(10).toString('hex');
  // Keep the full qualified name, including the longest tool suffix, below native limits.
  const name=REDACTED_MCP_PREFIX+(spec.compactName?nonce.slice(0,16):id.replaceAll('-','_')+'_'+nonce);
  if(spec.transport==='direct'){
    signal.throwIfAborted();
    const lifetime=new AbortController();
    const close=reason=>{
      if(lifetime.signal.aborted)return;
      lifetime.abort();signal.removeEventListener('abort',abort);
      spec.close?.(signal.aborted?'revoke':reason);
    };
    const abort=()=>close('revoke');
    signal.addEventListener('abort',abort,{once:true});
    try{
      spec.bindTransport?.(close);
      await spec.ready?.();
      lifetime.signal.throwIfAborted();
    }catch(error){close('revoke');throw error;}
    return {name,computer:spec.computer,signal:lifetime.signal,observation:spec.observation,instructions:spec.instructions,tools:spec.tools,
      confirmIdentity:spec.confirmIdentity,suspendIdentity:spec.suspendIdentity,close,
      call(tool,args,guard){return spec.call(tool,args,AbortSignal.any([lifetime.signal,guard]));}};
  }
  const envKey='STARPORT_TURN_MCP_'+nonce.toUpperCase();
  const token=randomBytes(32).toString('hex');
  const header='Bearer '+token;
  const secret=Buffer.from(header);
  const controllers=new Set();
  let closed=false,port,targetDisconnected=false;
  let initialized=false,listed=false,confirmed=!spec.requireAcpDiscovery;
  let checkDiscovery;
  const notifyDiscovery=()=>checkDiscovery?.(initialized&&listed&&!closed);
  const close=(reason)=>{
    if(closed)return;
    closed=true;
    targetDisconnected=reason==='target-disconnected'&&spec.computer===true;
    notifyDiscovery();
    signal.removeEventListener('abort',close);
    for(const controller of controllers)controller.abort();
    server.close();
    // Navigation can be the direct result of a click. Reject new work and
    // cancel pending operations immediately, then finish the current RPC with
    // a fixed, non-retryable response. Emergency stops still cut the socket.
    if(targetDisconnected&&controllers.size){
      const drain=setTimeout(()=>server.closeAllConnections(),1200);
      drain.unref();
      server.once('close',()=>clearTimeout(drain));
    }else server.closeAllConnections();
    spec.close?.(signal.aborted?'revoke':reason);
  };
  const server=createServer(async(req,res)=>{
    function fail(status){
      if(!res.headersSent)res.writeHead(status,{'Cache-Control':'no-store'}).end();
      else res.destroy();
    }
    const supplied=Buffer.from(req.headers.authorization||'');
    if(closed||signal.aborted||req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!=='127.0.0.1:'+port||
      req.headers.origin!==undefined||req.url!=='/mcp'||supplied.length!==secret.length||!timingSafeEqual(supplied,secret)){
      req.resume();fail(403);return;
    }
    if(req.method!=='POST'){req.resume();fail(405);return;}
    if(controllers.size>=4){req.resume();fail(429);return;}
    const controller=new AbortController();
    controllers.add(controller);
    const aborted=()=>controller.abort();
    const timeout=setTimeout(()=>{aborted();fail(504);},spec.requestTimeoutMs??12000);
    res.once('close',aborted);
    let mcp;
    try{
      let size=0;const chunks=[];
      for await(const data of req){
        controller.signal.throwIfAborted();
        if((size+=data.length)>24000){fail(413);return;}
        chunks.push(data);
      }
      const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(Array.isArray(parsed)||!parsed||typeof parsed!=='object'){fail(400);return;}
      mcp=new Server({name,version:'1.0.0'},{capabilities:{tools:{}}});
      let listedTools=false;
      mcp.setRequestHandler(ListToolsRequestSchema,()=>{listedTools=true;return {tools:spec.tools};});
      mcp.setRequestHandler(CallToolRequestSchema,async({params})=>{
        if(!confirmed)throw new McpError(-32000,'轮次工具尚未确认');
        controller.signal.throwIfAborted();
        const result=await spec.call(params.name,params.arguments??{},controller.signal);
        if(targetDisconnected)return {isError:true,content:[{type:'text',text:'网页已断开。上次操作可能已生效，请勿重试。需要用户重新连接并授权。'}],
          structuredContent:{summary:{errorCode:'web_disconnected'}}};
        controller.signal.throwIfAborted();
        return result;
      });
      const transport=new StreamableHTTPServerTransport({enableJsonResponse:true});
      await mcp.connect(transport);
      controller.signal.throwIfAborted();
      await transport.handleRequest(req,res,parsed);
      if(res.statusCode===200){
        if(parsed.method==='initialize'&&mcp.getClientVersion())initialized=true;
        if(listedTools)listed=true;
        notifyDiscovery();
      }
    }catch{if(!controller.signal.aborted)fail(400);}
    finally{
      clearTimeout(timeout);
      controllers.delete(controller);
      res.off('close',aborted);
      await mcp?.close();
    }
  });
  server.requestTimeout=12000;
  server.headersTimeout=5000;
  server.maxConnections=12;
  signal.throwIfAborted();
  signal.addEventListener('abort',close,{once:true});
  try{
    await new Promise((done,reject)=>{
      server.once('error',reject);
      server.listen(0,'127.0.0.1',done);
    });
    if(closed||signal.aborted){server.close();throw Error('轮次已结束');}
    port=server.address().port;
    spec.bindTransport?.(close);
    // Keep driver startup outside the individual tool-request deadline.
    await spec.ready?.();
    if(closed)throw Error('轮次工具已撤销');
  }catch(error){close();throw error;}
  const url='http://127.0.0.1:'+port+'/mcp';
  async function confirmAcpMount(){
    if(closed)return false;
    if(!initialized||!listed){
      let timer;
      try{
        const ready=await new Promise(resolve=>{
          checkDiscovery=ready=>{if(ready||closed)resolve(ready);};
          timer=setTimeout(()=>resolve(false),4000).unref();
        });
        if(!ready||closed)return false;
      }finally{clearTimeout(timer);checkDiscovery=undefined;}
    }
    confirmed=true;
    return true;
  }
  const transport=spec.transport==='headers'?{
    http:{name,type:'http',url,headers:[{name:'Authorization',value:header}]},
    profileDir:spec.profileDir,confirmAcpMount,
  }:{envKey,env:{[envKey]:token}};
  return {name,url,...transport,instructions:spec.instructions,computer:spec.computer,requestTimeoutMs:spec.requestTimeoutMs,
    confirmIdentity:spec.confirmIdentity,suspendIdentity:spec.suspendIdentity,compatibility:spec.compatibility,observation:spec.observation,close};
}
