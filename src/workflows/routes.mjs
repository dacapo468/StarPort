// HTTP routes for companions, workflows, mounts, ledgers and runs.
// Returns {data,status}, or null when the path is not ours.
export async function handleWorkflowRoutes(workflows,method,path,read,chatId=null,local=true){
  let match;const ok=(data,status=200)=>({data,status});
  if(path==='/api/workbench/roster/members'&&method==='POST'){
    const data=await read();
    return ok(workflows.setPersonalPresence(data.companionId,true));
  }
  const personal=path.match(/^\/api\/workbench\/roster\/members\/([\w-]+)\/(remove|move|config)$/);
  if(personal){
    const [,id,action]=personal;
    if(action==='config'&&method==='PATCH'){
      const data=await read();
      const clearsPortrait=(data===null||data?.reset===true)&&Object.hasOwn(workflows.memberConfig('default',id)||{},'portrait');
      if(!local&&(Object.hasOwn(data||{},'portrait')||clearsPortrait))
        throw Object.assign(new Error('此操作仅限本机同源请求'),{status:403});
      return ok(workflows.setMemberConfig('default',id,data));
    }
    if(action==='remove'&&method==='POST')return ok(workflows.setPersonalPresence(id,false));
    if(action==='move'&&method==='POST'){
      const move=await read();
      return ok(workflows.movePersonalMember(id,move.before,move));
    }
  }
  if(path==='/api/workbench/workflows/state'&&method==='GET')return ok(workflows.state(true,chatId));
  if(path==='/api/workflows/state'&&method==='GET')return ok(workflows.state());
  const collaborations=workflows.collaborationStore;
  if((match=path.match(/^\/api\/workbench\/collab-preferences\/([\w-]+)$/))&&method==='PUT'){
    return ok(collaborations.savePreferences(match[1],await read()));
  }
  const request=(scope,owner,data,run)=>workflows.intimacy?workflows.intimacy.request(scope,owner,data,run):run();
  const collabInput=({text,attachments,mountId,collabId,expectedConfig,requestId,clientId}={})=>
    Object.fromEntries(Object.entries({text,attachments,mountId,collabId,expectedConfig,requestId,clientId})
      .filter(([,value])=>value!==undefined));
  const collabRun=(chatId,data)=>request('collab',chatId,data,
    (workId,receipt)=>workflows.runCollab(chatId,{...data,workId,receipt}));
  if(path==='/api/collaborations'){
    if(method==='GET')return ok({collaborations:collaborations.list()});
    if(method==='POST')return ok(collaborations.create(await read()),201);
  }
  if(path==='/api/collaborations/import'&&method==='POST')return ok({collaborations:collaborations.import(await read())},201);
  if(path==='/api/collaborations/export'&&method==='GET')return ok(collaborations.export());
  if((match=path.match(/^\/api\/collaborations\/([\w-]+)\/export$/))&&method==='GET')return ok(collaborations.export(match[1]));
  if((match=path.match(/^\/api\/collaborations\/([\w-]+)$/))){
    if(method==='PATCH')return ok(collaborations.update(match[1],await read()));
    if(method==='DELETE')return ok(workflows.deleteCollaboration(match[1]));
  }
  if((match=path.match(/^\/api\/chats\/([\w-]+)\/collabs$/))&&method==='POST')return ok(workflows.saveCollabMount(match[1],await read()),201);
  if((match=path.match(/^\/api\/collab-mounts\/([\w-]+)$/))){
    if(method==='PATCH')return ok(workflows.updateCollabMount(match[1],await read()));
    if(method==='DELETE')return ok(workflows.deleteCollabMount(match[1]));
  }
  if((match=path.match(/^\/api\/collab-mounts\/([\w-]+)\/run$/))&&method==='POST'){
    const mountId=match[1],data=collabInput(await read());
    const chatId=workflows.intimacy?.collabReceiptOwner(mountId,data.requestId??data.clientId)??collaborations.mountById(mountId)?.chatId;
    if(data.mountId!==undefined&&data.mountId!==mountId)throw Object.assign(new Error('请求中的协作挂载与路径不一致'),{status:409});
    return ok(await (chatId?collabRun(chatId,{...data,mountId}):workflows.runCollabMount(mountId,data)),202);
  }
  if((match=path.match(/^\/api\/chats\/([\w-]+)\/collab$/))){
    if(method==='PUT')return ok(workflows.saveCollabMount(match[1],await read()));
    if(method==='DELETE'){
      const {mountId,collabId}=(await read())||{};
      const target=mountId??(collabId===undefined?null:collaborations.mountForChatAndCollab(match[1],collabId)?.id||'');
      return ok(collaborations.deleteMount(match[1],target));
    }
  }
  if((match=path.match(/^\/api\/chats\/([\w-]+)\/collab\/run$/))&&method==='POST')return ok(await collabRun(match[1],collabInput(await read())),202);
  if(path==='/api/workflows/settings'&&method==='PUT')return ok(workflows.saveSettings(await read()));
  if(path==='/api/workbench/workflows/migrate'&&method==='POST')return ok(await workflows.migrate(await read(),true));
  if(path==='/api/companions'&&method==='POST'){return ok(workflows.createCompanion(await read()),201);}
  if((match=path.match(/^\/api\/companions\/([\w-]+)$/))){
    if(method==='PATCH')return ok(workflows.updateCompanion(match[1],await read()));
    if(method==='DELETE')return ok(workflows.deleteCompanion(match[1],{clearBond:(await read())?.clearBond===true}));
  }
  if(path==='/api/workflows'&&method==='POST')return ok(workflows.createWorkflow(await read()),201);
  if((match=path.match(/^\/api\/workflows\/([\w-]+)$/))){
    if(method==='PATCH')return ok(workflows.updateWorkflow(match[1],await read()));
    if(method==='DELETE')return ok(workflows.deleteWorkflow(match[1]));
  }
  if((match=path.match(/^\/api\/chats\/([\w-]+)\/mounts$/))&&method==='POST')return ok(workflows.createMount(match[1],await read()),201);
  if((match=path.match(/^\/api\/workbench\/projects\/([\w-]+)\/mounts$/))&&method==='POST')return ok(workflows.createProjectMount(match[1],await read()),201);
  if((match=path.match(/^\/api\/chats\/([\w-]+)\/dispatch$/))&&method==='POST'){
    const chatId=match[1],data=await read();
    return ok(await request('dispatch',chatId,data,(workId,receipt)=>workflows.dispatch(chatId,data,workId,receipt)),202);
  }
  // Only the page starts or cancels an exam; the conversation's model can merely propose one.
  if((match=path.match(/^\/api\/chats\/([\w-]+)\/exams\/([\w-]+)\/(start|cancel)$/))&&method==='POST'){
    const data=await read();
    return ok(match[3]==='start'?await workflows.startExam(match[1],match[2],data):workflows.cancelExam(match[1],match[2]),match[3]==='start'?202:200);
  }
  if((match=path.match(/^\/api\/chats\/([\w-]+)\/runs\/([\w-]+)\/save-workflow$/))&&method==='POST')return ok(workflows.saveAsWorkflow(match[1],match[2],await read()),201);
  if((match=path.match(/^\/api\/mounts\/([\w-]+)$/))){
    if(method==='PATCH')return ok(workflows.updateMount(match[1],await read()));
    if(method==='DELETE')return ok(workflows.deleteMount(match[1]));
  }
  if((match=path.match(/^\/api\/mounts\/([\w-]+)\/run$/))&&method==='POST'){const data=await read();const mountId=match[1];return ok(await request('workflow_mount',mountId,data,(workId,receipt)=>workflows.runMount(mountId,{text:data.text,attachments:data.attachments,workId,receipt})),202);}
  if((match=path.match(/^\/api\/mounts\/([\w-]+)\/ledger$/))){
    if(method==='GET')return ok(workflows.ledgerView(match[1]));
    if(method==='PATCH')return ok(await workflows.editLedger(match[1],await read()));
  }
  if((match=path.match(/^\/api\/desks\/([\w-]+)\/turns\/([\w-]+)$/))&&method==='GET')return ok(workflows.deskTurn(match[1],match[2]));
  if((match=path.match(/^\/api\/desks\/([\w-]+)\/turns\/([\w-]+)\/outline$/))&&method==='GET')return ok(workflows.deskTurn(match[1],match[2],{outline:true}));
  if((match=path.match(/^\/api\/workflow-runs\/([\w-]+)\/stop$/))&&method==='POST')return ok(workflows.stopRun(match[1]));
  return null;
}
