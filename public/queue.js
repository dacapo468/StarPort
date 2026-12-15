'use strict';
globalThis.StarportQueue=(()=>{
  const STORAGE_KEY='starport-queue-collapsed';
  const drafts=new Map(),busy=new Set(),requestedCatalogs=new Set();
  let previous='';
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
  function chevronIcon(){
    if(typeof document.createElementNS!=='function')return null;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [k,v] of Object.entries({class:'queue-chevron',viewBox:'0 0 16 16',width:'12',height:'12',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d','m4 6 4 4 4-4');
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
  function participantAvatars(people,el,t){
    const avatar=globalThis.StarportUI?.avatar;
    if(!people?.length||!avatar)return null;
    const visible=people.slice(0,3),extra=people.length-visible.length;
    const names=people.map(person=>person.name).join(t('、'));
    return el('span',{class:'queue-participants',role:'img',title:names,'aria-label':names},[
      ...visible.map(person=>avatar(person,'queue-avatar')),
      extra?el('span',{class:'queue-participants-more',text:'+'+extra,'aria-hidden':'true'}):null
    ].filter(Boolean));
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
  function renderTargetEditor(draft,choices,{el,t,locked,draw}){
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
        if(gear)applyGear(target,matchedComp,gear);
        else draft.customTarget??={...target};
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

      const catalog=target.provider?choices.getModels?.(target.provider):null;
      if(target.provider&&choices.watchModels){
        choices.watchModels(target.provider,()=>{if(bar.isConnected)draw();},()=>bar.isConnected);
      }
      if(target.provider&&!catalog&&typeof choices.fetchModels==='function'&&!requestedCatalogs.has(target.provider)){
        requestedCatalogs.add(target.provider);
        Promise.resolve(choices.fetchModels(target.provider)).finally(()=>{requestedCatalogs.delete(target.provider);draw();});
      }
      const models=catalog?.models||[];
      const selectedModel=models.find(m=>m.id===target.model&&(!m.provider||m.provider===target.service));
      const modelOptions=[
        el('option',{value:'',text:t('跟随工具默认')}),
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
        const manual=el('input',{type:'text',class:'queue-target-select','aria-label':t('模型 ID'),value:target.model,disabled:locked});
        manual.oninput=()=>{target.model=manual.value.trim();};
        bar.append(manual);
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
  function render(root,{state,el,t,language,action,onError,describeTarget,targetChoices}){
    if(!root)return;
    const rows=state.queue||[],chatId=state.chat?.id,collab=!!state.collabRunning,wfBusy=!!state.workflowRunning,running=!!state.run||collab||wfBusy;
    const choices=typeof targetChoices==='function'?targetChoices():targetChoices||null;
    const targets=rows.map(row=>{
      const target=typeof describeTarget==='function'?describeTarget(row):fallbackTargetLabel(row,t);
      return typeof target==='string'?{label:target}:target;
    });
    const draftState=[...drafts.entries()].map(([k,d])=>[k,d.target,d.revision,d.uploading,d.attachments?.map(a=>a.id)]);
    const key=JSON.stringify([chatId,language,collapsed,rows,targets,rows.length ? choices : null,state.run?.id,state.run?.provider,state.run?.inputMode,state.run?.inputReady,state.run?.steerableQueueIds,collab,wfBusy,[...busy],draftState]);
    if(previous===key)return;previous=key;
    const focused=root.contains(document.activeElement)&&document.activeElement.matches('.queue-editor')?{id:document.activeElement.closest('.queue-item').dataset.queueId,start:document.activeElement.selectionStart,end:document.activeElement.selectionEnd,direction:document.activeElement.selectionDirection}:null;
    root.hidden=!rows.length||!chatId;root.classList?.toggle('collapsed',collapsed&&!root.hidden);root.replaceChildren();if(root.hidden)return;
    const draw=()=>{previous='';render(root,{state,el,t,language,action,onError,describeTarget,targetChoices});};
    const toggleLabel=t(collapsed?'展开等待队列':'收起等待队列');
    const summary=collapsed?previewText(rows[0],t,targets[0]?.label):'';
    const titleChildren=[chevronIcon(),el('span',{class:'queue-title',text:t('等待队列 · {count}',{count:rows.length})})].filter(Boolean);
    if(summary)titleChildren.push(el('span',{class:'queue-preview',text:summary}));
    const toggle=el('button',{type:'button',class:'queue-toggle','aria-expanded':String(!collapsed),'aria-label':toggleLabel,title:toggleLabel},[
      el('span',{class:'queue-toggle-main'},titleChildren),
      el('span',{class:'queue-toggle-label',text:t(collapsed?'展开':'收起')})
    ]);
    toggle.onclick=()=>{saveCollapsed(!collapsed);draw();};
    root.append(toggle);
    if(collapsed)return;
    const list=el('div',{class:'queue-items'});
    for(let index=0;index<rows.length;index++){
      const row=rows[index],{label:targetLabel,people,seats,title}=targets[index];
      const id=chatId+':'+row.id,inFlight=!['queued','held','editing'].includes(row.state),locked=inFlight||busy.has(id),draft=drafts.get(id);
      if(draft&&row.state==='held'&&row.content===draft.original)draft.revision=row.revision;
      const item=el('div',{class:'queue-item','data-queue-id':row.id}),status=el('small',{class:'queue-status',text:row.state==='queued'?'':t(row.state==='held'?'等待你继续':row.state==='editing'?'正在修改，保存前不会发送':'正在发送…')});
      const buttons=el('div',{class:'queue-actions'}),attachments=row.details?.attachments?.length&&globalThis.StarportComposer?.attachmentList(row.details.attachments,{compact:true});
      async function perform(type,payload){
        if(locked||busy.has(id))return;busy.add(id);draw();
        try{await action(type,{...row,revision:draft?.revision??row.revision},payload);drafts.delete(id);}
        catch(error){onError(error);}
        finally{busy.delete(id);draw();}
      }
      const button=(text,handler,disabled=locked)=>{const node=el('button',{type:'button',class:'queue-action',text:t(text),disabled});node.onclick=handler;buttons.append(node);return node;};
      if(draft){
        if(choices&&draft.target)item.append(renderTargetEditor(draft,choices,{el,t,locked,draw}));
        const input=el('textarea',{class:'queue-editor',rows:3,maxlength:100000,'aria-label':t('修改排队消息')});input.value=draft.text;input.disabled=locked;
        item.append(input);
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
              try{await work();}
              finally{
                if(input.isConnected)draft.text=input.value;
                draft.uploading=false;
                const focused=document.activeElement===input;
                const selection=[input.selectionStart,input.selectionEnd];
                refresh();
                if(focused){
                  const editor=[...root.querySelectorAll('.queue-item')].find(item=>item.dataset.queueId===row.id)?.querySelector('.queue-editor');
                  editor?.focus({preventScroll:true});
                  editor?.setSelectionRange(...selection);
                }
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
        if(draft.attachments.length && composer)item.append(composer.attachmentList(draft.attachments,{compact:true,onRemove:row=>{
          if(locked||draft.uploading)return;
          draft.attachments=draft.attachments.filter(a=>a.id!==row.id);refresh();
        }}));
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
        button('取消',()=>perform('cancel-edit'));
        item.append(footer);
      }else{
        const comp=choices?.companions?.find(c=>c.id===row.details?.companion?.id);
        const avatar=comp && globalThis.StarportUI?.avatar(comp,'queue-avatar');
        item.append(el('div',{class:'queue-target-row'},[
          avatar,el('span',{class:'queue-target',text:seats||targetLabel,title:title||targetLabel}),
          participantAvatars(people,el,t),buttons
        ].filter(Boolean)));
        item.append(el('div',{class:'queue-preview-row'},[el('div',{class:'queue-content',text:row.content}),attachments].filter(Boolean)));
        button('修改',async()=>{
          busy.add(id);draw();try{const result=await action('begin-edit',row),updated=result.queue.find(item=>item.id===row.id);if(updated)drafts.set(id,{text:updated.content,original:updated.content,attachments:[...(updated.details?.attachments||[])],revision:updated.revision,target:choices?initialTarget(updated,choices):null});}
          catch(error){onError(error);}finally{busy.delete(id);draw();[...root.querySelectorAll('.queue-item')].find(item=>item.dataset.queueId===row.id)?.querySelector('textarea')?.focus();}
        });
        if(canSteerRow(row,state.run)){
          const steer=button('引导',()=>perform('steer'),locked||!state.run.inputReady);steer.title=t(state.run.provider==='claude'?'在执行间隙加入当前任务，不停止当前操作':'立即加入当前任务');
        }else if(!running)button('发送',()=>perform('send'));
        button('删除',()=>perform('delete')).classList.toggle('queue-delete',true);
        if(row.state==='held'&&row.details?.seatSnapshotInvalid){
          const refresh=el('button',{type:'button',class:'queue-action queue-refresh-seats',
            text:t('改用当前席位'),disabled:locked});
          refresh.onclick=()=>perform('refresh-seats');
          item.append(refresh);
        }
      }
      if(!draft&&status.textContent)item.append(status);
      if(row.details?.error)item.append(el('p',{class:'queue-error',text:t(row.details.error)}));list.append(item);
    }
    root.append(list);
    if(focused){const input=[...root.querySelectorAll('.queue-item')].find(item=>item.dataset.queueId===focused.id)?.querySelector('textarea');if(input&&!input.disabled){input.focus({preventScroll:true});input.setSelectionRange(focused.start,focused.end,focused.direction);}}
    if(drafts.size>64)drafts.delete(drafts.keys().next().value);
  }
  return {render,matchingGear};
})();
