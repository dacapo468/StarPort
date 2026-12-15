'use strict';
globalThis.StarportActivityModel=(()=>{
  const levels=['hidden','overview','full'],key='starport-activity-level';
  let level='overview';try{const saved=localStorage.getItem(key);if(levels.includes(saved))level=saved;}catch{}
  function setLevel(value){if(!levels.includes(value))return;level=value;try{localStorage.setItem(key,value);}catch{}}
  function status(item,message){
    let value=item.status;
    if(item.kind==='plan'&&item.plan?.length)value=item.plan.some(step=>step.status==='inProgress')?'running':item.plan.every(step=>step.status==='completed')?'complete':'unknown';
    return ['running','pending','paused'].includes(value)&&message.status!=='running'?(message.status==='interrupted'?'interrupted':'unknown'):value||'unknown';
  }
  const normalize=value=>String(value||'').replace(/\s+/g,' ').trim();
  function rows(message){return message.details?.activity?.length?message.details.activity:message.details?.tools||[];}
  function answer(message){
    const all=rows(message),texts=all.filter(row=>row.kind==='text'&&!row.scope&&row.text);
    if(message.status!=='running'&&typeof message.details?.finalAnswer==='string')
      return {text:message.details.finalAnswer,ids:texts.filter(row=>normalize(row.text)===normalize(message.details.finalAnswer)).map(row=>row.id)};
    const explicit=texts.filter(row=>row.phase==='final_answer');
    if(explicit.length){
      const last=explicit.at(-1);let final=explicit;
      if(last.turnId)final=explicit.filter(row=>row.turnId===last.turnId);
      else{
        const end=all.indexOf(last);let start=end;
        while(start>0&&(all[start-1].scope||all[start-1].kind==='text'&&all[start-1].phase==='final_answer'))start--;
        final=all.slice(start,end+1).filter(row=>row.kind==='text'&&!row.scope&&row.phase==='final_answer');
      }
      return {text:final.map(row=>row.text).join('\n\n'),ids:final.map(row=>row.id)};
    }
    if(!texts.length)return {text:message.content||'',ids:[]};
    const saved=normalize(message.content),combined=texts.map(row=>row.text);
    // Honor an authoritative replacement, which may differ from commentary.
    if(saved&&saved!==normalize(combined.join('\n\n'))&&saved!==normalize(combined.join('')))
      return {text:message.content,ids:texts.filter(row=>normalize(row.text)===saved).map(row=>row.id)};
    let boundary=-1;
    all.forEach((row,index)=>{if(!row.scope&&row.kind!=='text')boundary=index;});
    let tail=all.slice(boundary+1).filter(row=>row.kind==='text'&&!row.scope&&row.text);
    // Late tool metadata may follow a multi-block final response. Preserve
    // the saved text when a legacy record has no reliable final boundary.
    if(boundary>=0&&!tail.length)return {text:message.content||combined.join('\n\n'),ids:texts.map(row=>row.id)};
    if(boundary<0||!tail.length)tail=texts.slice(-1);
    return {text:tail.map(row=>row.text).join('\n\n'),ids:tail.map(row=>row.id)};
  }
  function entries(message){
    const all=rows(message),final=new Set(answer(message).ids),agents=new Map(),scopes=new Map();
    const saved=message.details?.subagents||[];
    const fromCodex=agent=>agent.source==='codex-app-server'||message.provider==='codex'&&!agent.source;
    const codexRoot=message.details?.sessionId||saved.find(agent=>fromCodex(agent)&&agent.name==='/root')?.id;
    for(const agent of saved){
      // Older versions stored the caller itself when a child messaged /root.
      if(!agent.id||fromCodex(agent)&&(agent.id===codexRoot||agent.name==='/root'))continue;
      agents.set(agent.id,{...agents.get(agent.id),...agent});
    }
    const byId=new Map(all.map(record=>[record.id,record]));
    const delegatedScopes=new Set([...agents.values()].map(agent=>agent.scope));
    for(const record of all){
      // Some Claude versions have tool output before they report a local_agent task ID.
      const delegate=byId.get(record.scope);
      if(delegate?.kind!=='tool'||delegate.nativeType!=='tool_use'||!['Agent','Task'].includes(delegate.name)||delegatedScopes.has(delegate.id)||agents.has(delegate.id))continue;
      agents.set(delegate.id,{id:delegate.id,name:delegate.input?.subagent_type||delegate.name,task:delegate.input?.prompt||delegate.input?.description});
    }
    const paths=new Map();
    const aliases=new Map();
    for(const agent of agents.values()){
      Object.assign(agent,{records:[],children:[],order:Infinity});
      scopes.set(agent.id,agent.id);
      if(agent.scope)aliases.set(agent.scope,aliases.has(agent.scope)?null:agent.id);
      if(fromCodex(agent)&&agent.name?.startsWith('/root/'))paths.set(agent.name,paths.has(agent.name)?null:agent.id);
    }
    for(const [scope,id] of aliases)if(id&&!scopes.has(scope))scopes.set(scope,id);
    for(const agent of agents.values()){
      if(fromCodex(agent)&&agent.name?.startsWith('/root/')){
        const parentPath=agent.name.slice(0,agent.name.lastIndexOf('/'));
        // The canonical path also repairs sibling-to-sibling edges in older records.
        const pathParent=parentPath==='/root'?codexRoot:paths.get(parentPath);
        const savedParent=agents.get(scopes.get(agent.parentId));
        const mismatched=savedParent&&fromCodex(savedParent)&&
          savedParent.name?.startsWith('/root/')&&savedParent.name!==parentPath;
        if(pathParent&&(!agent.parentId||mismatched))agent.parentId=pathParent;
      }
      if(!agent.parentId){
        const owner=scopes.get(byId.get(agent.scope||agent.id)?.scope);
        if(owner&&owner!==agent.id)agent.parentId=owner;
      }
    }
    const main=[];
    all.forEach((record,index)=>{
      // A response step that only called tools (agy reports one before each call) has nothing to show.
      if(record.kind==='text'&&!record.text)return;
      const taskId=record.id?.startsWith('claude-task:')?record.id.slice('claude-task:'.length):null;
      const id=(agents.has(taskId)?taskId:null)||scopes.get(record.scope)||scopes.get(record.id);
      if(id){
        const agent=agents.get(id);agent.order=Math.min(agent.order,index);agent.records.push(record);
      }else if(!final.has(record.id))main.push({type:'record',record,order:index,key:record.id});
    });
    const children=new Set();
    for(const agent of agents.values()){
      const replies=agent.records.filter(record=>record.kind==='text'&&record.phase==='final_answer'&&
        (!agent.turnId||!record.turnId||record.turnId===agent.turnId));
      if(fromCodex(agent)&&message.status!=='running'&&[undefined,'running','unknown'].includes(agent.status)&&
        replies.some(record=>record.status==='complete'))agent.status='complete';
      agent.status=status(agent,message);
      if(agent.result&&!replies.some(record=>normalize(record.text))){
        agent.records.push({id:'subagent-result:'+agent.id,kind:'text',phase:'final_answer',status:'complete',text:agent.result});
      }
      const parent=agents.get(scopes.get(agent.parentId));
      let cursor=parent,visited=new Set([agent.id]);
      while(cursor&&!visited.has(cursor.id)){visited.add(cursor.id);cursor=agents.get(scopes.get(cursor.parentId));}
      if(parent&&!cursor){parent.children.push(agent);children.add(agent.id);}
    }
    return [...main,...[...agents.values()].filter(agent=>!children.has(agent.id)).map(agent=>({type:'agent',agent,key:'agent:'+agent.id,order:agent.order}))].sort((a,b)=>a.order-b.order);
  }
  class DisclosureState {
    constructor(){this.opened=new Map();this.running=new Map();}
    root(key,messageStatus,autoOpen=true){
      const running=messageStatus==='running',previous=this.running.get(key);
      if(previous===true&&!running)this.opened.set(key,false);
      this.running.set(key,running);return this.opened.get(key)??(autoOpen&&running);
    }
    set(key,value){this.opened.set(key,!!value);}
    get(key,fallback=false){return this.opened.get(key)??fallback;}
  }
  return {rows,answer,entries,status,setLevel,get level(){return level;},DisclosureState};
})();
