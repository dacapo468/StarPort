// Loaded by DSH's SDK profile for one process only. Keep this file standalone:
// the SDK's loader runs under the CLI's own Node/Electron, outside StarPort.
export const name='starport-computer';
export const inject=['tools','llm','agents','permissionPresets','planMode','approval'];
const channel='starport.computer/1';
const allowed=new Set(['read','write','edit','apply_patch','glob','grep','read_image','pwsh','bash','todo_write','web_search','web_fetch']);
const actions=['computer_inspect','computer_click','computer_write_text','computer_scroll','computer_press_key'];
const unavailable=()=>new Error('StarPort computer access is unavailable.');
const check=condition=>{if(!condition)throw unavailable();};

export function apply(ctx){
  let config,identity,agent,armed=false,started=false,ended=false,sequence=0,requestSeen=false,headerSeen=false;
  const pending=new Map(),owned=new Set();
  const send=(kind,data={})=>{
    if(process.connected)process.send({channel,kind,...data},error=>{if(error)stop();});
  };
  function stop(){
    if(ended)return;
    ended=true;
    for(const request of pending.values())request.reject(unavailable());
    pending.clear();
  }
  function revoke(){
    if(!ended)send('revoke');
    stop();
  }
  function permission(preset){
    const {sandbox,approval}=ctx.permissionPresets.resolve(preset);
    return {preset,sandbox,approval};
  }
  function route(selection){
    return selection?.provider===config.provider&&selection.model===config.model;
  }
  function verify(current,executing=false){
    check(!ended&&agent===current&&agent.id===config.sessionId&&agent.session.id===config.sessionId&&
      ctx.agents.get(config.sessionId)===agent&&!agent.parent);
    const {header}=agent.session;
    const plan=ctx.planMode.get(agent);
    check(header?.id===agent.id&&header.origin!=='subagent'&&!header.delegationDepth&&
      plan?.active===false&&!plan.pending);
    // Older SDKs expose the selection through options. Both must still report
    // the resolved request header and the effective policy on the live session.
    check(route(agent.model?.current?agent.model.current():agent.options));
    const live=permission(ctx.permissionPresets.current(agent.session));
    check(live.preset===identity.preset&&live.sandbox===identity.sandbox&&live.approval===identity.approval&&
      ctx.approval.overrideOf(agent.session)===identity.approval);
    if(executing)check(started&&requestSeen&&headerSeen&&route(agent.session.requestHeader()?.config));
  }
  async function execute(tool,args,exec){
    try{
      verify(exec.agent,true);
      check(!exec.parent&&(!exec.rootCallId||exec.rootCallId===exec.callId)&&exec.name===config.prefix+tool);
    }catch(error){revoke();throw error;}
    const {signal}=exec;
    signal.throwIfAborted();
    const id=++sequence;
    const abort=()=>{
      if(!pending.has(id))return;
      send('cancel',{id});
      pending.get(id).reject(unavailable());
      pending.delete(id);
    };
    signal.addEventListener('abort',abort,{once:true});
    let content;
    try{
      content=await new Promise((resolve,reject)=>{
        pending.set(id,{resolve,reject});
        send('call',{id,sessionId:agent.id,tool,args,identity});
      });
    }finally{
      signal.removeEventListener('abort',abort);
      pending.delete(id);
    }
    signal.throwIfAborted();
    const blocks=[];
    for(const part of content){
      if(part.type==='text')blocks.push({type:'text',text:part.text});
      if(part.type==='image'&&identity.observation==='image'){
        const [attachment]=await ctx.get('attachments').saveImages([{data:Buffer.from(part.data,'base64'),mediaType:part.mimeType}]);
        blocks.push({type:'image',attachment});
      }
    }
    try{verify(exec.agent,true);}catch(error){revoke();throw error;}
    signal.throwIfAborted();
    return blocks;
  }
  function bind(current){
    check(!agent&&!started&&!ended);
    agent=current;
    verify(agent);
    const global=ctx.tools.schemas().map(tool=>tool.name);
    const scoped=agent.ctx.tools;
    scoped.restrict({allow:global.filter(n=>allowed.has(n))});
    const available=[...actions,'computer_drag'];
    for(const tool of config.tools){
      const name=config.prefix+tool.name;
      check(available.includes(tool.name)&&!owned.has(name));
      const description=tool.description,parameters=tool.inputSchema;
      if(identity.observation==='controls'&&['computer_click','computer_scroll','computer_drag'].includes(tool.name)){
        // The gateway already specializes the schema for the authorized app.
        // Never attach a pixel schema to a text-only host, even after a reload.
        const safe=['token','gesture','optionIndex','steps','axis','value','snapshot','cell','toCell'];
        check(Object.keys(parameters.properties).every(k=>safe.includes(k)));
      }
      scoped.register({name,description,parameters,timeoutMs:55000,
        output:{schema:{type:'array',items:{}},render:(_args,value)=>value},
        execute:(args,exec)=>execute(tool.name,args,exec)});
      owned.add(name);
    }
    const local=ctx.tools.schemas(agent).map(tool=>tool.name);
    check(owned.size===available.length&&[...owned].every(n=>local.includes(n))&&local.includes('write')&&
      local.every(n=>allowed.has(n)||owned.has(n))&&!ctx.tools.schemas().some(t=>owned.has(t.name)));
    send('bound',{sessionId:agent.id,identity});
  }
  async function configure(message){
    check(!config&&!ended);
    config=message;
    const {provider,model,sessionId}=config;
    const resolved=await ctx.llm.resolveCallConfig({provider,model});
    const info=await ctx.llm.resolveModelInfo(provider,model);
    check(route(resolved)&&info?.id===model&&info.provider===provider&&
      typeof ctx.tools.register==='function'&&typeof ctx.tools.restrict==='function'&&
      ctx.tools.schemas().some(tool=>tool.name==='write'));
    identity={provider,model,...permission(ctx.permissionPresets.defaultPreset),
      observation:info.inputModalities?.includes('image')&&typeof ctx.get('attachments')?.saveImages==='function'?'image':'controls'};
    if(!sessionId){send('probe',{identity});return;}
    check(Object.keys(identity).every(key=>identity[key]===config.expected[key]));
    const current=ctx.agents.get(sessionId);
    if(current)bind(current);
    else check(config.lazy===true);
    armed=true;
    send('armed',{identity,bound:!!agent});
  }
  // The older JSON-RPC profile creates the agent inside session/prompt.
  // Installation must remain synchronous for that profile.
  ctx.on('agent/created',({agent:current})=>{
    if(!armed||ended)return;
    try{
      if(current.id===config.sessionId)bind(current);
      else check(!ctx.tools.schemas(current).some(t=>owned.has(t.name)));
    }catch{revoke();}
  });
  ctx.on('agent/request',async({agent:current},next)=>{
    const request=await next();
    try{
      check(armed&&started&&route(request));
      verify(current);
      requestSeen=true;
      return request;
    }catch(error){revoke();throw error;}
  });
  ctx.on('session/event',(session,event)=>{
    if(!armed||ended||session.id!==config.sessionId)return;
    const {type,data}=event;
    try{
      if(type==='turn/start'){check(!started);verify(agent);started=true;}
      if(type==='request/header'){
        check(started&&requestSeen&&route(data.header?.config));
        const names=data.header.tools?.map(tool=>tool.name)??[];
        check([...owned].every(n=>names.includes(n))&&names.every(n=>owned.has(n)||allowed.has(n)));
        if(!headerSeen)send('verified',{sessionId:agent.id,identity});
        headerSeen=true;
      }
      if(type==='model/selection')check(route(data));
      if(type==='permission/preset')check(data.preset===identity.preset);
      if(type==='sandbox/mode')check(data.mode===identity.sandbox);
      if(type==='approval/policy')check(data.policy===identity.approval);
      if(type==='plan/mode')check(data.active===false);
      if(type==='turn/end'){send('end');stop();}
    }catch{revoke();}
  });
  process.once('disconnect',stop);
  process.on('message',message=>{
    if(message?.channel!==channel||ended)return;
    if(message.kind==='configure')void configure(message).catch(revoke);
    if(message.kind==='result'){
      const request=pending.get(message.id);
      if(!request)return;
      pending.delete(message.id);
      if(message.error)request.reject(unavailable());
      else request.resolve(message.content);
    }
  });
}
