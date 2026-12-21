'use strict';
globalThis.StarportQueue=(()=>{
  const STORAGE_KEY='starport-queue-collapsed';
  const CATALOG_RETRY_MS=5000,MAX_EDIT_PRESS_MS=1500;
  const keyboardRoots=new WeakSet();
  const drafts=new Map(),busy=new Set(),requestedCatalogs=new Set(),catalogRetryAt=new Map();
  let previous='', renderedRoot, renderedChat, headerActions, runActions=[], composition, drag;
  const moving=new Set(),togglingPause=new Set();
  let collapsed=readCollapsed();
  function readCollapsed(){
    try{return globalThis.localStorage?.getItem(STORAGE_KEY)==='1';}
    catch{return false;}
  }
  function saveCollapsed(next){
    collapsed=!!next;
    try{globalThis.localStorage?.setItem(STORAGE_KEY,collapsed?'1':'0');}
    catch{}
  }
  function queueIcon(className,pathData){
    if(typeof document.createElementNS!=='function')return null;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [k,v] of Object.entries({class:className,viewBox:'0 0 16 16',width:'12',height:'12',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d',pathData);
    svg.appendChild(path);
    return svg;
  }
  function fallbackTargetLabel(row,t){
    if(row?.details?.collab)return t('协作');
    if(row?.details?.workflow)return t('工作流');
    const who=row?.details?.companion?.name||'';
    const model=row?.details?.options?.model||'';
    const effort=row?.details?.options?.effort||'';
    if(!who&&!model&&!effort)return '';
    return [t('对话'),who||row?.provider,model,effort].filter(Boolean).join(' · ');
  }
  function canSteerRow(row,run){
    return run?.inputMode==='steer'&&run.steerableQueueIds?.includes(row.id)===true;
  }
  function previewText(first,t,target){
    if(!first)return '';
    const line=String(first.content||'').replace(/\s+/g,' ').trim();
    const attachCount=first.details?.attachments?.length||0;
    const parts=[];
    if(target)parts.push('['+target+']');
    if(line)parts.push(line);
    if(attachCount)parts.push(t('{count} 个附件',{count:attachCount}));
    return parts.join(' · ');
  }
  function collaborationSeats(seats,el){
    const avatar=globalThis.StarportUI?.avatar;
    if(!seats?.length||!avatar)return null;
    return el('span',{class:'queue-seats'},seats.map(({role,person,gear,capacity})=>{
      const tooltip=[person.name,gear].filter(Boolean).join(' · ');
      const label=[role,tooltip,capacity==null?'':'×'+capacity].filter(Boolean).join(' · ');
      return el('span',{class:'queue-seat',role:'img',title:label,'aria-label':label},[
        el('span',{class:'queue-seat-avatar',title:tooltip},[avatar(person,'queue-avatar')]),
        el('span',{class:'queue-seat-name',text:role})
      ]);
    }));
  }
  function matchingGear(comp, provider, options, preferred) {
    const matches = (comp?.gears || []).filter(g => (g.provider || comp.provider) === provider &&
      (g.model || '') === (options?.model || '') && (g.effort || '') === (options?.effort || '') &&
      (g.service || '') === (options?.provider || ''));
    if (preferred) return matches.find(g => g.id === preferred);
    return matches.find(g => g.id === comp.gearId) || matches[0];
  }
  function applyGear(target, comp, gear) {
    Object.assign(target, { gearId: gear.id, gearName: gear.name, provider: gear.provider || comp.provider,
      model: gear.model || '', effort: gear.effort || '', service: gear.service || '' });
  }
  function selectCompanion(target,comp){
    target.companionId=comp.id;
    target.companionName=comp.name;
    const gear=comp.gears?.find(g=>g.id===comp.gearId)||comp.gears?.[0];
    if(gear)applyGear(target,comp,gear);
    else Object.assign(target,{provider:comp.provider,model:comp.model||'',effort:comp.effort||'',service:comp.service||''});
  }
  function selectProvider(target,id,choices){
    const defaults=choices.defaultOptions?.(id)||{};
    Object.assign(target,{provider:id,companionId:'',companionName:'',model:defaults.model||'',
      effort:defaults.effort||'',service:id==='deepseek'?(defaults.provider||''):''});
  }
  function initialTarget(row,choices){
    if(row.details?.collab){
      return {mode:'collab',mountId:row.details.collab.mountId||'',collabId:row.details.collab.collabId||'',provider:row.provider||'',companionId:'',companionName:'',model:'',effort:'',service:''};
    }
    if(row.details?.workflow){
      return {mode:'workflow',mountId:row.details.workflow.mountId||'',workflowId:row.details.workflow.workflowId||'',provider:row.provider||'',companionId:'',companionName:'',model:'',effort:'',service:''};
    }
    const pid=row.provider||choices?.companions?.[0]?.provider||choices?.providers?.[0]?.id||'';
    const compId=row.details?.companion?.id||'';
    const comp=compId?(choices?.companions||[]).find(c=>c.id===compId):null;
    const o=row.details?.options||{};
    const gear=matchingGear(comp,pid,o,row.details?.companion?.gearId);
    return {
      mode:'chat', gearId:row.details?.companion?.gearId || gear?.id, gearName:row.details?.companion?.gearName || gear?.name, originalOptions:row.details?.options, originalProvider:pid,
      mountId:'',
      provider:pid,
      companionId:comp?.id||compId,
      companionName:comp?.name||row.details?.companion?.name||'',
      model:o.model||'',
      effort:o.effort||'',
      service:pid==='deepseek'?(o.provider||''):''
    };
  }
  function modelKey(model){return model.provider?JSON.stringify([model.provider,model.id]):model.id;}
  function buildTargetPayload(target,choices){
    if(!target)return undefined;
    if(target.mode==='collab'&&(target.mountId||target.collabId)){
      return {mode:'collab',collab:target.mountId?{mountId:target.mountId}:{collabId:target.collabId}};
    }
    if(target.mode==='workflow'&&target.mountId)return {mode:'workflow',workflow:{mountId:target.mountId}};
    const pid=target.provider||choices?.providers?.[0]?.id||'';
    const base=(pid===target.originalProvider && target.originalOptions)||choices?.defaultOptions?.(pid)||{};
    const nextOpts={...base,model:target.model||'',effort:target.effort||'',...(pid==='deepseek'?{provider:target.service||''}:{})};
    return {mode:'chat',provider:pid,options:nextOpts,companion:target.companionId?{id:target.companionId,name:target.companionName||'',...(target.gearId?{gearId:target.gearId,gearName:target.gearName}:{})}:null};
  }
  // The catalog also reports connection and cache metadata. Only these fields affect the editor.
  function catalogKey(catalog){
    const effort=cap=>cap?.choices?.map(({value,label})=>[value,label]);
    return [!!catalog?.loading,
      catalog?.models?.map(m=>[m.id,m.label,m.provider,m.resolvedModel,effort(m.effort)])||[],
      catalog?.hiddenModels?.map(m=>[m.id,m.provider,m.resolvedModel,effort(m.effort)])||[],effort(catalog?.effort)];
  }
  function clearComposition(){
    composition?.press?.abort();
    composition=null;
  }
  function finishCompositionAfterInput(session){
    session.ending=true;
    if(session.press||session.scheduled)return;
    session.scheduled=true;
    setTimeout(()=>{
      session.scheduled=false;
      if(composition!==session||session.press)return;
      clearComposition();
      session.pending?.();
    },0);
  }
  function holdCompositionPress(input,event){
    const session=composition;
    if(session?.input!==input||event.button!==0||!event.isPrimary)return;
    const press=new AbortController(),pointerId=event.pointerId;
    session.press?.abort();
    session.press=press;
    const release=()=>{
      press.abort();
      if(composition!==session||session.press!==press)return;
      session.press=null;
      // The native click follows pointerup. Keep its original button until then.
      if(session.ending)finishCompositionAfterInput(session);
    };
    const releasePointer=event=>{
      if(event.pointerId===pointerId&&(event.type!=='pointermove'||event.buttons===0))release();
    };
    const options={capture:true,signal:press.signal};
    for(const type of ['pointerup','pointercancel','lostpointercapture','pointermove']){
      document.addEventListener(type,releasePointer,options);
    }
    document.addEventListener('visibilitychange',release,{signal:press.signal});
    window.addEventListener('blur',release,{signal:press.signal});
    // A pointer release in an adjacent iframe may never reach this document.
    const timeout=setTimeout(release,MAX_EDIT_PRESS_MS);
    press.signal.addEventListener('abort',()=>clearTimeout(timeout),{once:true});
  }
  function bindQueueKeys(root){
    if(keyboardRoots.has(root))return;
    keyboardRoots.add(root);
    let spaceButton;
    root.addEventListener('keydown',event=>{
      const button=event.target.closest('button');
      if(event.repeat){
        if(button&&(event.key===' '||event.key==='Enter'))event.preventDefault();
      }else if(event.key===' '){
        spaceButton=button;
      }
    },true);
    root.addEventListener('keyup',event=>{
      if(event.key!==' ')return;
      const button=event.target.closest('button');
      if(button&&button!==spaceButton)event.preventDefault();
      spaceButton=null;
    },true);
  }
  function queueRunning(state){
    return !!(state.run||state.collabRunning||state.workflowRunning);
  }
  function bindGrip(grip,list,index,canMove,requestMove,available,version){
    grip.onkeydown=event=>{
      if(!event.altKey||!['ArrowUp','ArrowDown'].includes(event.key))return;
      event.preventDefault();
      if(event.repeat||!available())return;
      const to=index+(event.key==='ArrowUp'?-1:1);
      if(canMove(index,to))void requestMove(index,to,true);
    };
    grip.onpointerdown=event=>{
      if(event.button!==0||!event.isPrimary||drag||!available())return;
      const source=list.children[index], pointer=event.pointerId, startY=event.clientY;
      const listeners=new AbortController(), signal=listeners.signal;
      let y=startY,x=event.clientX,to=index,started=false,marker,frame;
      const mark=()=>{
        const box=list.getBoundingClientRect();
        const inside=x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom;
        const target=inside?[...list.children].findIndex(node=>y<node.getBoundingClientRect().bottom):-1;
        const next=target<0&&inside?list.children.length-1:target;
        const destination=canMove(index,next)?next:index;
        if(to===destination)return;
        marker?.classList.remove('queue-drop-before','queue-drop-after');
        to=destination;
        marker=to!==index?list.children[to]:null;
        marker?.classList.add(to<index?'queue-drop-before':'queue-drop-after');
      };
      const scroll=()=>{
        const box=list.getBoundingClientRect();
        const before=list.scrollTop;
        if(x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom){
          if(y<box.top+18)list.scrollTop-=4;
          else if(y>box.bottom-18)list.scrollTop+=4;
          if(list.scrollTop!==before)mark();
        }
        frame=requestAnimationFrame(scroll);
      };
      const finish=()=>{
        listeners.abort();
        cancelAnimationFrame(frame);
        source.classList.remove('queue-moving');
        marker?.classList.remove('queue-drop-before','queue-drop-after');
        drag=null;
        if(grip.hasPointerCapture(pointer))grip.releasePointerCapture(pointer);
      };
      const update=event=>{
        x=event.clientX;y=event.clientY;
        if(!started&&Math.abs(y-startY)>=5){
          started=true;
          source.classList.add('queue-moving');
          frame=requestAnimationFrame(scroll);
        }
        if(started)mark();
      };
      drag={version,finish};
      grip.setPointerCapture(pointer);
      grip.addEventListener('pointermove',event=>{
        if(event.pointerId===pointer)update(event);
      },{signal});
      grip.addEventListener('pointerup',event=>{
        if(event.pointerId!==pointer)return;
        update(event);
        finish();
        if(started&&to!==index&&available())void requestMove(index,to);
      },{signal});
      for(const type of ['pointercancel','lostpointercapture'])
        grip.addEventListener(type,event=>{if(event.pointerId===pointer)finish();},{signal});
      window.addEventListener('blur',finish,{signal});
      document.addEventListener('visibilitychange',finish,{signal});
      document.addEventListener('keydown',event=>{
        if(event.key==='Escape'){event.preventDefault();finish();}
      },{signal,capture:true});
    };
  }
  function updateRunActions(state,t,el){
    const run=state.run,running=queueRunning(state);
    if(headerActions){
      const {button,hint,paused,chatId}=headerActions;
      button.disabled=togglingPause.has(chatId);
      button.title=t(paused?(running?'恢复队列，当前任务完成后自动继续发送':'恢复队列并立即从第 1 条开始发送'):'暂停队列，当前任务完成后暂不自动发送');
      if(hint)hint.hidden=!running;
    }
    for(const entry of runActions){
      const {row,locked,perform,buttons}=entry;
      const kind=canSteerRow(row,run)?'steer':'';
      const runId=kind==='steer'?run.id:undefined;
      const label=kind?t('引导'):'';
      const disabled=locked||(kind==='steer'&&!run.inputReady);
      const title=kind==='steer'?t(run.provider==='claude'?'在执行间隙加入当前任务，不停止当前操作':'立即加入当前任务'):'';
      let node=entry.node,restoreFocus=false;
      if(entry.kind!==kind||entry.runId!==runId){
        // A pressed key or pointer belongs to the original action and run.
        if(entry.kind!==undefined){
          restoreFocus=node===document.activeElement;
          node.onclick=null;
          entry.node=el('button',{type:'button',class:'queue-action'});
          buttons.replaceChild(entry.node,node);
          node=entry.node;
        }
        entry.kind=kind;
        entry.runId=runId;
        node.onclick=kind?()=>{
          if(state.run?.id!==runId||!state.run?.inputReady||!canSteerRow(row,state.run))return;
          return perform(kind);
        }:null;
      }
      if(node.textContent!==label)node.textContent=label;
      if(node.disabled!==disabled)node.disabled=disabled;
      if(node.title!==title)node.title=title;
      if(node.hidden!==!kind)node.hidden=!kind;
      if(restoreFocus){
        const focus=node.hidden||node.disabled?buttons:node;
        focus.focus({preventScroll:true});
      }
    }
  }
  function renderTargetEditor(draft,choices,catalog,{el,t,locked,draw,onError}){
    const target=draft.target;
    const bar=el('div',{class:'queue-target-editor'});
    const modeOptions=[el('option',{value:'chat',text:t('对话')})];
    const collabs=choices.collabs||[],workflows=choices.workflows||[];
    const collabKey=c=>c.mountId?'collab:'+c.mountId:'collab-id:'+c.collabId;
    const currentCollab=collabs.find(c=>target.mountId?c.mountId===target.mountId:c.collabId===target.collabId)||target;
    for(const c of collabs)modeOptions.push(el('option',{value:collabKey(c),text:t('协作')+' · '+c.name}));
    if(target.mode==='collab'&&!collabs.includes(currentCollab)){
      modeOptions.push(el('option',{value:collabKey(target),text:t('协作')+' · '+(target.collabId||target.mountId)}));
    }
    for(const w of workflows)modeOptions.push(el('option',{value:'workflow:'+w.mountId,text:t('工作流')+' · '+w.name}));
    if(target.mode==='workflow'&&target.mountId&&!workflows.some(w=>w.mountId===target.mountId)){
      modeOptions.push(el('option',{value:'workflow:'+target.mountId,text:t('工作流')+' · '+(target.workflowId||target.mountId)}));
    }
    const modeSelect=el('select',{class:'queue-target-select','aria-label':t('排队目标'),disabled:locked},modeOptions);
    modeSelect.value=target.mode==='collab'?collabKey(currentCollab):target.mode==='workflow'?'workflow:'+target.mountId:'chat';
    modeSelect.onchange=()=>{
      const val=modeSelect.value;
      const selected=collabs.find(c=>collabKey(c)===val);
      if(selected){
        target.mode='collab';target.mountId=selected.mountId||'';target.collabId=selected.collabId||'';
      } else if(val===collabKey(currentCollab)&&target.mode==='collab')return;
      else if(val.startsWith('workflow:')){target.mode='workflow';target.mountId=val.slice(9);}
      else{
        target.mode='chat';target.mountId='';
        if(!target.companionId){
          const comp=choices.companions?.find(c=>c.provider===target.provider)||choices.companions?.[0];
          if(comp)selectCompanion(target,comp);
        }
      }
      draw();
    };
    bar.append(modeSelect);
    if(target.mode==='chat'){
      const companions=choices.companions||[],providers=choices.providers||[];
      const whoOptions=companions.map(c=>el('option',{value:'comp:'+c.id,text:c.name}));
      const matchedComp=target.companionId&&companions.find(c=>c.id===target.companionId);
      const currentWho=matchedComp?'comp:'+matchedComp.id:'prov:'+target.provider;
      if(currentWho&&!whoOptions.some(opt=>opt.attrs?.value===currentWho||opt.value===currentWho)){
        const pName=providers.find(p=>p.id===target.provider)?.name||target.provider;
        whoOptions.push(el('option',{value:currentWho,text:target.companionName||pName}));
      }
      const whoSelect=el('select',{class:'queue-target-select','aria-label':t('对话伙伴或工具'),disabled:locked},whoOptions);
      whoSelect.value=currentWho;
      whoSelect.onchange=()=>{
        const val=whoSelect.value;
        draft.customModel=false;
        delete target.gearId; delete target.gearName; delete draft.customTarget;
        if(val.startsWith('comp:')){
          const c=companions.find(item=>item.id===val.slice(5));
          if(c)selectCompanion(target,c);
        }else if(val.startsWith('prov:')){
          selectProvider(target,val.slice(5),choices);
        }
        draw();
      };
      bar.append(whoSelect);
      if(matchedComp && Array.isArray(matchedComp.gears)){
        const gear=matchingGear(matchedComp,target.provider,{model:target.model,effort:target.effort,provider:target.service},target.gearId);
        if(!gear)draft.customTarget??={...target};
        const options=matchedComp.gears.map(g=>el('option',{value:g.id,text:globalThis.StarportUI?.gearDisplayName?.(g)||g.name}));
        if(!gear)options.unshift(el('option',{value:'',text:t('请选择模型'),disabled:true}));
        const select=el('select',{class:'queue-target-select','aria-label':t('档位'),disabled:locked||!matchedComp.gears.length},options);
        select.value=gear?.id||'';
        select.onchange=()=>{
          const next=matchedComp.gears.find(g=>g.id===select.value);
          if(next)applyGear(target,matchedComp,next);else Object.assign(target,draft.customTarget);
          draw();
        };
        bar.append(select);
        return bar;
      }

      const pid=target.provider;
      const refresh=()=>{if(bar.isConnected)draw();};
      if(pid&&choices.watchModels)choices.watchModels(pid,refresh,()=>bar.isConnected);
      if(pid&&!catalog&&typeof choices.fetchModels==='function'){
        const requestKey=JSON.stringify([choices.workspace,pid]);
        if(!requestedCatalogs.has(requestKey)&&(catalogRetryAt.get(requestKey)||0)<=Date.now()){
          requestedCatalogs.add(requestKey);
          Promise.resolve().then(()=>choices.fetchModels(pid)).then(refresh,error=>{
            const now=Date.now();
            for(const [key,retryAt] of catalogRetryAt)if(retryAt<=now)catalogRetryAt.delete(key);
            catalogRetryAt.set(requestKey,now+CATALOG_RETRY_MS);
            if(bar.isConnected)onError(error);
          }).finally(()=>requestedCatalogs.delete(requestKey));
        }
      }
      const models=catalog?.models||[];
      const selectedModel=models.find(m=>m.id===target.model&&(!m.provider||m.provider===target.service));
      const modelOptions=[
        el('option',{value:'',text: t('请选择模型'), disabled: true}),
        ...models.map(m=>el('option',{value:modelKey(m),text:m.label+(m.provider?' · '+m.provider:'')})),
        target.model&&!selectedModel?el('option',{value:'__saved__',text:target.model+' · '+t('当前设置')}):null,
        el('option',{value:'__custom__',text:t('手动输入模型 ID…')})
      ].filter(Boolean);
      const modelSelect=el('select',{class:'queue-target-select','aria-label':t('模型'),disabled:locked||!!catalog?.loading},modelOptions);
      modelSelect.value=selectedModel?modelKey(selectedModel):target.model?'__saved__':'';
      modelSelect.onchange=()=>{
        if(modelSelect.value==='__saved__')return;
        if(modelSelect.value==='__custom__'){draft.customModel=true;draw();return;}
        draft.customModel=false;
        const chosen=models.find(m=>modelKey(m)===modelSelect.value);
        target.model=chosen?.id||'';
        if(target.provider==='deepseek')target.service=chosen?.provider||'';
        const cap=(chosen?.effort)||catalog?.effort;
        if(target.effort&&cap?.choices&&!cap.choices.some(c=>c.value===target.effort))target.effort='';
        draw();
      };
      bar.append(modelSelect);
      if(draft.customModel){
        modelSelect.value='__custom__';
        const manual=el('input',{type:'text',class:'queue-target-select queue-model-input','aria-label':t('模型 ID'),value:target.model,disabled:locked});
        manual.oninput=()=>{target.model=manual.value.trim();};
        bar.append(manual);
        if(target.provider==='deepseek'){
          const channel=el('input',{type:'text',class:'queue-target-select','aria-label':t('模型服务'),
            placeholder:t('模型服务'),value:target.service||'',disabled:locked});
          channel.oninput=()=>{target.service=channel.value.trim();};
          bar.append(channel);
        }
      }

      const matchModel=m=>(m.id===target.model||m.resolvedModel===target.model)&&(!m.provider||m.provider===target.service);
      const modelEntry=target.model?(models.find(matchModel)||catalog?.hiddenModels?.find(matchModel)):null;
      const capability=modelEntry?.effort||catalog?.effort;
      const effortChoices=capability?.choices||[];
      if(effortChoices.length||target.effort){
        const unavailable=!!target.effort&&!effortChoices.some(c=>c.value===target.effort);
        const effortSelect=el('select',{class:'queue-target-select','aria-label':t('思考强度'),disabled:locked||!!catalog?.loading},[
          el('option',{value:'',text:t('跟随工具默认')}),
          ...effortChoices.map(c=>el('option',{value:c.value,text:t(c.label)})),
          unavailable?el('option',{value:target.effort,text:target.effort+' · '+t('当前不可用'),disabled:true}):null
        ].filter(Boolean));
        effortSelect.value=target.effort||'';
        effortSelect.onchange=()=>{target.effort=effortSelect.value;draw();};
        bar.append(effortSelect);
      }
    }
    return bar;
  }
  function render(root,options){
    if(!root)return;
    bindQueueKeys(root);
    const {state,el,t,language,action,move,togglePause,onError,describeTarget,targetChoices}=options;
    const rows=state.queue||[],chatId=state.chat?.id,version=state.queueVersion;
    const paused=state.queuePaused??rows.some(row=>row.state==='held');
    const reason=paused&&state.queuePauseReason?t(state.queuePauseReason):'';
    const sameChat=renderedRoot===root&&renderedChat===chatId;
    if(drag&&(!sameChat||drag.version!==version))drag.finish();
    if(sameChat&&composition?.input.isConnected&&rows.some(row=>row.id===composition.rowId)){
      // Wait for the input method to commit before detaching its textarea.
      composition.pending=()=>render(root,options);
      updateRunActions(state,t,el);
      return;
    }
    clearComposition();
    const choices=typeof targetChoices==='function'?targetChoices():targetChoices||null;
    const targets=rows.map(row=>{
      const target=typeof describeTarget==='function'?describeTarget(row):fallbackTargetLabel(row,t);
      return typeof target==='string'?{label:target}:target;
    });
    const catalogs=new Map();
    const draftState=collapsed?[]:rows.map(row=>{
      const id=chatId+':'+row.id,draft=drafts.get(id);
      if(!draft)return null;
      if(row.state==='held'&&row.content===draft.original)draft.revision=row.revision;
      const target=draft.target;
      if(target?.mode==='chat'&&choices){
        const companion=choices.companions?.find(c=>c.id===target.companionId);
        if(Array.isArray(companion?.gears)){
          const gear=matchingGear(companion,target.provider,{model:target.model,effort:target.effort,provider:target.service},target.gearId);
          if(gear)applyGear(target,companion,gear);
        }else if(target.provider){
          catalogs.set(row.id,choices.getModels?.(target.provider));
        }
      }
      return [id,target,draft.revision,draft.uploading,draft.customModel,draft.attachments,catalogKey(catalogs.get(row.id))];
    });
    const key=JSON.stringify([chatId,version,language,collapsed,paused,reason,rows,targets,rows.length?choices:null,rows.map(row=>busy.has(chatId+':'+row.id)),draftState]);
    if(renderedRoot===root&&previous===key){
      // Streaming can change which rows can join a turn. Update those buttons in place.
      updateRunActions(state,t,el);
      return;
    }
    drag?.finish();
    const listScroll=sameChat?root.querySelector?.('.queue-items')?.scrollTop:undefined;
    const editorState=new Map(),activeElement=document.activeElement;
    const selection=input=>[input.selectionStart,input.selectionEnd,input.selectionDirection];
    let modelFocus,gripFocus;
    if(sameChat){
      for(const item of root.querySelectorAll('.queue-item')){
        const input=item.querySelector?.('textarea'),model=item.querySelector?.('.queue-model-input');
        if(input)editorState.set(item.dataset.queueId,{
          scroll:input.scrollTop,height:input.style?.height,focused:input===activeElement,selection:selection(input)
        });
        if(model&&model===activeElement)modelFocus={id:item.dataset.queueId,selection:selection(model)};
        if(item.querySelector?.('.queue-grip')===activeElement)gripFocus=item.dataset.queueId;
      }
    }
    const pauseFocus=sameChat&&headerActions?.button===activeElement;
    previous=key;renderedRoot=root;renderedChat=chatId;runActions=[];headerActions=null;
    root.hidden=!rows.length||!chatId;
    root.classList?.toggle('collapsed',collapsed&&!root.hidden);
    root.classList?.toggle('paused',paused&&!root.hidden);
    root.replaceChildren();if(root.hidden)return;
    const draw=()=>render(root,options);
    const toggleLabel=t(collapsed?'展开等待队列':'收起等待队列');
    const summary=collapsed?previewText(rows[0],t,targets[0]?.label):'';
    const titleChildren=[queueIcon('queue-chevron','m4 6 4 4 4-4'),el('span',{class:'queue-title',text:t('等待队列 · {count}',{count:rows.length})})].filter(Boolean);
    const hint=!paused&&!collapsed?el('span',{class:'queue-auto-hint',text:t('当前任务完成后自动发送')}):null;
    if(paused)titleChildren.push(el('span',{class:'queue-paused-badge',text:t('已暂停')}));
    if(reason)titleChildren.push(el('span',{class:'queue-pause-reason',title:reason,text:reason}));
    if(hint)titleChildren.push(hint);
    if(summary)titleChildren.push(el('span',{class:'queue-preview',text:summary}));
    const toggle=el('button',{type:'button',class:'queue-toggle','aria-expanded':String(!collapsed),
      'aria-label':[toggleLabel,paused?t('已暂停'):'',reason].filter(Boolean).join(' · '),title:toggleLabel},[
      el('span',{class:'queue-toggle-main'},titleChildren)
    ]);
    toggle.onclick=()=>{
      const focused=document.activeElement===toggle;
      saveCollapsed(!collapsed);draw();
      if(focused)root.querySelector?.('.queue-toggle')?.focus({preventScroll:true});
    };
    const fold=el('button',{type:'button',class:'queue-toggle-label',tabindex:'-1','aria-hidden':'true',text:t(collapsed?'展开':'收起')});
    fold.onclick=toggle.onclick;
    const pauseButton=el('button',{type:'button',class:'queue-action queue-pause-toggle'+(paused?' is-paused':''),text:t(paused?'继续发送':'暂停队列')});
    pauseButton.addEventListener('pointerdown',event=>{
      if(composition?.input)holdCompositionPress(composition.input,event);
    });
    pauseButton.onclick=async()=>{
      if(!togglePause||state.chat?.id!==chatId||togglingPause.has(chatId))return;
      const focused=document.activeElement===pauseButton;
      togglingPause.add(chatId);
      updateRunActions(state,t,el);
      try{await togglePause(chatId,!paused);}
      catch(error){onError(error);}
      finally{
        togglingPause.delete(chatId);
        if(renderedChat===chatId){
          draw();
          if(focused&&(document.activeElement===document.body||document.activeElement===pauseButton))
            headerActions?.button.focus({preventScroll:true});
        }
      }
    };
    headerActions={chatId,button:pauseButton,hint,paused};
    root.append(el('div',{class:'queue-header'},[toggle,el('div',{class:'queue-header-actions'},[pauseButton,fold])]));
    updateRunActions(state,t,el);
    if(pauseFocus&&!pauseButton.disabled)pauseButton.focus({preventScroll:true});
    if(collapsed)return;
    const list=el('div',{class:'queue-items'});
    const movable=rows.map(row=>['queued','held'].includes(row.state)&&!busy.has(chatId+':'+row.id)&&!drafts.has(chatId+':'+row.id));
    const canMove=(from,to)=>to>=0&&to<rows.length&&from!==to&&movable.slice(Math.min(from,to),Math.max(from,to)+1).every(Boolean);
    const available=()=>state.chat?.id===chatId&&state.queueVersion===version&&!moving.has(chatId);
    async function requestMove(from,to,keyboard=false){
      moving.add(chatId);
      try{
        await move(chatId,{id:rows[from].id,overId:rows[to].id,queueVersion:version});
        if(keyboard&&state.chat?.id===chatId&&document.activeElement?.classList.contains('queue-grip'))
          document.activeElement.scrollIntoView({block:'nearest'});
      }
      catch(error){onError(error);}
      finally{moving.delete(chatId);}
    }
    for(let index=0;index<rows.length;index++){
      const row=rows[index],{label:targetLabel,seats,title}=targets[index];
      const id=chatId+':'+row.id,inFlight=!['queued','held','editing'].includes(row.state),locked=inFlight||busy.has(id),draft=drafts.get(id);
      const item=el('div',{class:'queue-item','data-queue-id':row.id});
      const status=el('small',{class:'queue-status',
        text:row.state==='editing'?t('正在修改，保存前不会发送'):inFlight?t('正在发送…'):''});
      const buttons=el('div',{class:'queue-actions',tabindex:'-1'});
      async function perform(type,payload){
        if(locked||busy.has(id))return;busy.add(id);draw();
        try{await action(type,{...row,revision:draft?.revision??row.revision},payload);drafts.delete(id);}
        catch(error){onError(error);}
        finally{busy.delete(id);draw();}
      }
      const button=(text,handler,disabled=locked)=>{const node=el('button',{type:'button',class:'queue-action',text:t(text),disabled});node.onclick=handler;buttons.append(node);return node;};
      const clipboard=globalThis.StarportMessageClipboard;
      const copy=async(text,rows)=>{
        try{
          const ok=await clipboard.copyMessage(text,rows);
          toast(ok?'已复制':'复制失败');
        }catch(error){onError(error);}
      };
      if(draft){
        if(choices&&draft.target)item.append(renderTargetEditor(draft,choices,catalogs.get(row.id),{el,t,locked,draw,onError}));
        const input=el('textarea',{class:'queue-editor',rows:3,maxlength:100000,'aria-label':t('修改排队消息')});input.value=draft.text;input.disabled=locked;
        item.append(input);
        const beginComposition=()=>{
          const pending=composition?.pending;
          clearComposition();
          composition={input,rowId:row.id,pending};
        };
        input.addEventListener('compositionstart',beginComposition);
        input.addEventListener('beforeinput',event=>{
          if(event.isComposing&&composition?.input!==input)beginComposition();
        });
        const finishAfterInput=()=>{
          // The final input event may follow compositionend. Blur also covers a lost event.
          if(composition?.input===input)finishCompositionAfterInput(composition);
        };
        input.addEventListener('compositionend',finishAfterInput);
        input.addEventListener('blur',finishAfterInput);
        const composer=globalThis.StarportComposer;
        const refresh=()=>{if(state.chat?.id===chatId && drafts.get(id)===draft)draw();};
        const upload=async files=>{
          if(!files.length || draft.uploading || locked || !composer)return;
          const clipboard=globalThis.StarportMessageClipboard;
          if(!clipboard && files.length+draft.attachments.length>16){
            onError(new Error(t('每条消息最多添加 16 个附件')));return;
          }
          draft.text=input.value;
          draft.uploading=true; refresh();
          try {
            if(clipboard){
              const added=await clipboard.upload(draft.attachments,files);
              draft.attachments=clipboard.merge(draft.attachments,added);
            }else{
              draft.attachments.push(...await composer.uploadFilesRaw(files));
            }
          }
          catch(error){onError(error);}
          finally{draft.uploading=false;refresh();}
        };
        input.onpaste=event=>{
          const clipboard=globalThis.StarportMessageClipboard;
          if(!clipboard){
            const files=Array.from(event.clipboardData?.files || []);
            if(files.length){event.preventDefault();void upload(files);}
            return;
          }
          clipboard.paste(event,{
            readRows:()=>draft.attachments,commit:rows=>{draft.attachments=rows;},onError,
            blocked:()=>locked||busy.has(id)?'当前无法编辑这条排队消息。':'',
            busy:async work=>{
              if(draft.uploading)return;
              draft.uploading=true;
              save.disabled=add.disabled=true;
              if(copyDraft)copyDraft.disabled=true;
              try{await work();}
              finally{
                if(input.isConnected)draft.text=input.value;
                draft.uploading=false;
                if(input.isConnected){
                  save.disabled=!canSave();
                  add.disabled=locked;
                  if(copyDraft)copyDraft.disabled=locked;
                }
                refresh();
              }
            }
          });
        };
        item.ondragover=event=>{
          if(event.dataTransfer.types.includes('Files')){event.preventDefault();item.classList.add('drag-over');}
        };
        item.ondragleave=()=>item.classList.remove('drag-over');
        item.ondrop=event=>{
          event.preventDefault();event.stopPropagation();item.classList.remove('drag-over');
          void upload([...event.dataTransfer.files]);
        };
        if(draft.attachments.length&&composer){
          const key=JSON.stringify([language,draft.attachments]);
          if(draft.attachmentView?.key!==key){
            const view={key};
            view.node=composer.attachmentList(draft.attachments,{compact:true,onRemove:row=>view.remove(row)});
            draft.attachmentView=view;
          }
          draft.attachmentView.remove=row=>{
            if(locked||draft.uploading)return;
            draft.attachments=draft.attachments.filter(a=>a.id!==row.id);
            refresh();
          };
          item.append(draft.attachmentView.node);
        }else delete draft.attachmentView;
        const picker=el('input',{type:'file',multiple:true,hidden:true});
        picker.onchange=()=>upload([...picker.files]);
        const add=el('button',{type:'button',class:'queue-action queue-add',text:'+',disabled:locked||draft.uploading,'aria-label':t('添加文件或图片')});
        add.onclick=()=>picker.click();
        const footer=el('div',{class:'queue-footer'},[add,picker,status,buttons]);
        if(draft.uploading)status.textContent=t('正在上传…');
        const targetComp=draft.target?.mode==='chat'&&choices?.companions?.find(c=>c.id===draft.target.companionId);
        const gearValid=!Array.isArray(targetComp?.gears)||!!matchingGear(targetComp,draft.target.provider,{
          model:draft.target.model,effort:draft.target.effort,provider:draft.target.service
        },draft.target.gearId);
        const canSave=()=>gearValid&&!locked&&!draft.uploading&&!!(draft.text.trim()||draft.attachments.length);
        const save=button('保存',()=>perform('edit',{text:draft.text.trim()?draft.text:t('请查看这些附件。'),
          attachments:draft.attachments.map(a=>a.id),...(choices&&draft.target?{target:buildTargetPayload(draft.target,choices)}:{})}),!canSave());
        save.classList.toggle('queue-save',true);
        input.oninput=()=>{draft.text=input.value;save.disabled=!canSave();};
        const copyDraft=clipboard&&button('复制',()=>copy(input.value,draft.attachments),locked||draft.uploading);
        copyDraft?.classList.add('queue-copy');
        const cancel=button('取消',()=>perform('cancel-edit'));
        for(const action of [save,copyDraft,cancel].filter(Boolean)){
          action.addEventListener('pointerdown',event=>holdCompositionPress(input,event));
        }
        item.append(footer);
      }else{
        const attachments=row.details?.attachments?.length&&globalThis.StarportComposer?.attachmentList(row.details.attachments,{compact:true});
        const comp=choices?.companions?.find(c=>c.id===row.details?.companion?.id);
        const avatar=comp && globalThis.StarportUI?.avatar(comp,'queue-avatar');
        const collab=!!row.details?.collab;
        const gripLabel=t('调整顺序（Alt + ↑ / ↓）');
        const grip=move&&rows.length>1?el('button',{type:'button',class:'queue-action queue-grip',
          'aria-label':gripLabel,'aria-keyshortcuts':'Alt+ArrowUp Alt+ArrowDown',title:gripLabel,
          disabled:!canMove(index,index-1)&&!canMove(index,index+1)},[queueIcon('queue-grip-icon','M3 4h10M3 8h10M3 12h10')].filter(Boolean)):null;
        if(grip&&!grip.disabled)bindGrip(grip,list,index,canMove,requestMove,available,version);
        item.append(el('div',{class:'queue-target-row'},[
          grip,
          collab?null:avatar,
          el('span',{class:collab?'queue-target queue-architecture':'queue-target',text:targetLabel,title:title||targetLabel}),
          collab?collaborationSeats(seats,el):null,buttons
        ].filter(Boolean)));
        item.append(el('div',{class:'queue-preview-row'},[el('div',{class:'queue-content',text:row.content}),attachments].filter(Boolean)));
        if(clipboard)button('复制',()=>copy(row.content,row.details?.attachments||[])).classList.add('queue-copy');
        button('修改',async()=>{
          busy.add(id);draw();try{const result=await action('begin-edit',row),updated=result.queue.find(item=>item.id===row.id);if(updated)drafts.set(id,{text:updated.content,original:updated.content,attachments:[...(updated.details?.attachments||[])],revision:updated.revision,target:choices?initialTarget(updated,choices):null});}
          catch(error){onError(error);}finally{busy.delete(id);draw();[...root.querySelectorAll('.queue-item')].find(item=>item.dataset.queueId===row.id)?.querySelector('textarea')?.focus();}
        });
        runActions.push({node:button('',null),row,locked,perform,buttons});
        button('删除',()=>perform('delete')).classList.toggle('queue-delete',true);
        if(row.details?.seatSnapshotInvalid){
          const refresh=el('button',{type:'button',class:'queue-action queue-refresh-seats',
            text:t('改用当前席位'),disabled:locked});
          refresh.onclick=()=>perform('refresh-seats');
          item.append(refresh);
        }
      }
      if(!draft&&status.textContent)item.append(status);
      if(row.details?.error)item.append(el('p',{class:'queue-error',text:t(row.details.error)}));list.append(item);
    }
    updateRunActions(state,t,el);
    root.append(list);
    if(editorState.size||modelFocus){
      for(const item of list.querySelectorAll('.queue-item')){
        if(modelFocus&&modelFocus.id===item.dataset.queueId){
          const model=item.querySelector('.queue-model-input');
          if(model&&!model.disabled){
            model.focus({preventScroll:true});
            model.setSelectionRange(...modelFocus.selection);
          }
        }
        const saved=editorState.get(item.dataset.queueId),input=item.querySelector('textarea');
        if(!saved||!input)continue;
        if(saved.height!==undefined)input.style.height=saved.height;
        if(saved.focused&&!input.disabled){
          input.focus({preventScroll:true});
          input.setSelectionRange(...saved.selection);
        }
        if(saved.scroll!==undefined)input.scrollTop=saved.scroll;
      }
    }
    if(listScroll!==undefined)list.scrollTop=listScroll;
    if(gripFocus){
      const grip=[...list.children].find(item=>item.dataset.queueId===gripFocus)?.querySelector('.queue-grip');
      if(grip&&!grip.disabled)grip.focus({preventScroll:true});
    }
    if(drafts.size>64)drafts.delete(drafts.keys().next().value);
  }
  return {render,matchingGear};
})();
