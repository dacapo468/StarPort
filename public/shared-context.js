'use strict';
globalThis.StarportSharedContext=(()=>{
  const dialog=el('dialog',{id:'shared-context-dialog',class:'memory-dialog context-dialog sp-dialog sp-dialog-standard','aria-labelledby':'context-heading'});document.body.append(dialog);
  const drafts=new Map();let requestVersion=0,searchState={query:'',scope:'global',offset:0};
  const tr=(tag,label,attrs={})=>el(tag,{...attrs,'data-i18n':label,text:t(label)});
  function memoryReturn(){
    if(!$('#settings-dialog').open || StarportSettings.tab!=='memory')return null;
    const trigger=document.activeElement;
    return ()=>{StarportSettings.open('memory');if(trigger?.isConnected)trigger.focus();};
  }
  function dismiss(back){
    requestVersion++;
    dialog.close();
    back?.();
  }
  function shell(title,back){
    const close=el('button',{type:'button',class: 'icon-button sp-close', 'aria-label':t('关闭'),'data-i18n-aria-label':'关闭'});
    close.onclick=()=>dismiss(back);
    dialog.oncancel=event=>{event.preventDefault();dismiss(back);};
    dialog.replaceChildren(el('div',{class:'dialog-heading'},[el('div',{},[tr('h2',title,{id:'context-heading'})]),close]));
    if(back)$('#settings-dialog').close();
    $('#memory-dialog').close();if(!dialog.open)dialog.showModal();return el('section',{class:'memory-editor context-content'});
  }
  function error(root,message){root.replaceChildren(el('p',{class:'memory-error',role:'alert',text:notice(message)}));}
  function mount(root){
    if(root.querySelector('.context-nav'))return;const nav=el('nav',{class:'context-nav','aria-label':t('偏好、项目与历史')});
    for(const [label,action,id]of [['个人偏好',()=>preferences(),'context-preferences'],['历史检索',()=>history(),'context-history']]){const b=tr('button',label,{type:'button',id});b.onclick=action;nav.append(b);}root.append(nav);
  }
  function editInstructions(record,back){
    const key='global',saved=drafts.get(key),version=requestVersion;
    if(saved)record=saved.record;
    const root=shell('个人偏好',back);dialog.append(root);
    root.append(tr('p','适用于所有助手和对话；当前请求优先，具体项目要求优先于一般偏好。',{class:'memory-explainer'}));
    if(record.pending_content!==null)root.append(tr('p','这些要求从备份恢复，保存后才会生效。',{class:'memory-update'}));
    const area=el('textarea',{id:'context-instructions',maxlength:'12000',rows:'11','aria-label':t('要求内容'),value:saved?.value??record.pending_content??record.content}),errors=el('p',{class:'memory-error',role:'alert'}),save=tr('button','保存要求',{type:'submit',class:'memory-confirm primary-button'});
    area.oninput=()=>drafts.set(key,{record,value:area.value});
    const form=el('form',{},[tr('label','要求内容',{for:'context-instructions',class:'memory-field'}),area,errors,el('div',{class:'memory-actions'},[save])]);
    form.onsubmit=async event=>{
      event.preventDefault();if(save.disabled)return;
      save.disabled=true;area.readOnly=true;errors.textContent='';
      const submitted=drafts.get(key);
      try{
        const updated=await api('/context/preferences','PATCH',{content:area.value,revision:record.revision});
        Object.assign(record,updated);
        if(drafts.get(key)===submitted)drafts.delete(key);
        toast('要求已保存，下一轮生效。');
        if(version===requestVersion&&dialog.open)dismiss(back);
      }catch(e){errors.textContent=notice(e.message);}
      finally{save.disabled=false;area.readOnly=false;}
    };
    root.append(form);area.focus();
  }
  async function preferences(){
    const back=memoryReturn(),version=++requestVersion,root=shell('个人偏好',back);dialog.append(root);try{const record=await api('/context/preferences');if(version===requestVersion&&dialog.open)editInstructions(record,back);}catch(e){if(version===requestVersion)error(root,e.message);}
  }
  function projects(projectId=state.chat?.project_id||state.groupId){
    return projectId ? StarportMemory.project(projectId,true) : toast('请选择项目');
  }
  async function openCitation(citation){
    try {
      const data = new URLSearchParams(String(citation).replace(/^#/, ''));
      const id = data.get('starport-chat'), message = data.get('message');
      if (!id || !/^[\w-]+$/.test(id)) throw Error(t('历史来源无效'));
      requestVersion++;
      dialog.close();
      $('#memory-dialog').close();
      $('#settings-dialog').close();
      if (typeof closeProjectsView === 'function') closeProjectsView();
      if (state.chat?.id !== id) await openChat(id, { includeMessageId: message });
      else if (message && state.messagePage.hasOlder && !state.messages.some(row => row.id === message)) {
        await loadOlderMessages({ includeMessageId: message });
      }
      if (!message || state.chat?.id !== id) return;
      const found = globalThis.findMessageTarget?.(message, { open: true });
      if (!found) return;
      const { row, target } = found;
      globalThis.cancelStickToBottom?.();
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      historyScrollTop = $('#conversation').scrollTop;
      const nodes = new Set([row, target]);
      for (const node of nodes) node.classList.add('history-highlight');
      setTimeout(() => { for (const node of nodes) node.classList.remove('history-highlight'); }, 3000);
    } catch (e) { toast(e.message); }
  }
  function drawScopes(select,selected){
    const projects=Array.isArray(state.projects)?state.projects:[];
    const options=projects.map(project=>{
      const peers=projects.filter(other=>other.id!==project.id&&other.name===project.name);
      const {workspace,name,id}=project;
      if(!workspace)return {value:id,text:name+' · '+t('未关联')};
      if(!peers.length)return {value:id,text:name};
      const parts=workspace.split(/[\\/]+/).filter(Boolean),separator=workspace.includes('\\')?'\\':'/';
      const paths=peers.map(other=>(other.workspace||'').replace(/\\/g,'/').replace(/\/$/,''));
      let start=parts.length-1,suffix=parts.at(-1)||workspace;
      while(start>0&&paths.some(path=>path===suffix||path.endsWith('/'+suffix)))suffix=parts.slice(--start).join('/');
      const tail=separator==='\\'?suffix.replaceAll('/','\\'):suffix;
      const shown=tail.length>68?tail.slice(0,24)+'…'+tail.slice(-40):tail;
      return {value:id,title:workspace,text:name+' · '+(start>0?'…'+separator:'')+shown};
    });
    const projectOptions=options.map(option=>el('option',{
      ...option,text:options.some(other=>other!==option&&other.text===option.text)?option.text+' · '+option.value.slice(-6):option.text
    }));
    select.replaceChildren(tr('option','非项目对话',{value:'global'}),tr('option','所有对话（手动检索）',{value:'all'}),...projectOptions);
    select.value=['global','all'].includes(selected)||projects.some(project=>project.id===selected)?selected:'global';
  }
  async function history(){
    requestVersion++;const root=shell('历史检索',memoryReturn());dialog.append(root);
    const scopes=el('select',{id:'history-scope','aria-label':t('检索范围')});drawScopes(scopes,searchState.scope);
    const query=el('input',{id:'history-query',type:'search',maxlength:'200',required:'',placeholder:t('查找过去的讨论与决定'),value:searchState.query,'aria-label':t('历史关键词')}),submit=tr('button','搜索',{type:'submit',class:'memory-confirm primary-button'}),form=el('form',{class:'history-query'},[scopes,query,submit]),results=el('div',{id:'history-results','aria-live':'polite'}),preview=el('div',{id:'history-preview'});
    root.append(tr('p','助手只检索当前项目；无项目时检索非项目对话。你可以在这里手动选择全部记录。',{class:'memory-explainer'}),form,results,preview);
    async function load(offset=0){
      if(!query.value.trim())return;const version=++requestVersion;searchState={query:query.value,scope:scopes.value,offset};submit.disabled=true;
      try{const all=scopes.value==='all',projectId=['global','all'].includes(scopes.value)?null:scopes.value,data=await api('/context/history/search','POST',{query:query.value,all,projectId,offset,limit:12});if(version!==requestVersion||!dialog.open)return;
        results.replaceChildren(el('p',{class:'memory-explainer',text:t('找到 {count} 条相关消息',{count:data.total})}));preview.replaceChildren();
        for(const item of data.items){const open=el('button',{type:'button',class:'history-source-title',text:item.title});open.onclick=()=>openCitation(item.citation);const read=tr('button','读取原文',{type:'button',class:'secondary-button'});let readStart=0;
          read.onclick=async()=>{read.disabled=true;try{const current=await api('/context/history/read','POST',{chatId:item.chat_id,messageId:item.id,projectId,all,start:readStart,maxChars:12000});if(version!==requestVersion||!dialog.open)return;preview.replaceChildren(el('h3',{text:current.title}),el('pre',{class:'history-original',text:current.text}));if(current.nextStart!==null){const more=tr('button','读取下一段',{type:'button',class:'secondary-button'});more.onclick=()=>{readStart=current.nextStart;read.click();};preview.append(more);}preview.scrollIntoView({block:'nearest'});}catch(e){toast(e.message);}finally{read.disabled=false;}};
          results.append(el('article',{class:'history-result'},[open,el('p',{class:'history-meta',text:(provider(item.provider)?.name||item.provider)+' · '+new Date(item.created).toLocaleDateString(i18n.locale)}),el('p',{class:'history-snippet',text:item.snippet}),read]));}
        if(data.nextOffset!==null||offset){const prev=tr('button','上一页',{type:'button',class:'secondary-button',disabled:!offset}),next=tr('button','下一页',{type:'button',class:'secondary-button',disabled:data.nextOffset===null});prev.onclick=()=>load(Math.max(0,offset-12));next.onclick=()=>load(data.nextOffset);results.append(el('div',{class:'memory-actions'},[prev,next]));}
      }catch(e){if(version===requestVersion)error(results,e.message);}finally{submit.disabled=false;}
    }
    form.onsubmit=event=>{event.preventDefault();load();};scopes.onchange=()=>load();query.focus();
    if(!state.projects?.length){
      try{
        const rows=await api('/workbench/projects');if($('#history-scope')!==scopes||!dialog.open)return;
        state.projects=rows;drawScopes(scopes,scopes.value==='global'?searchState.scope:scopes.value);
      }catch{}
    }
    if(query.value)load(searchState.offset);
  }
  function translate(){
    for(const node of dialog.querySelectorAll('[data-i18n-aria-label]'))node.setAttribute('aria-label',t(node.dataset.i18nAriaLabel));
    for(const node of dialog.querySelectorAll('[data-i18n]'))node.textContent=t(node.dataset.i18n);for(const node of document.querySelectorAll('.context-nav [data-i18n]'))node.textContent=t(node.dataset.i18n);document.querySelector('.context-nav')?.setAttribute('aria-label',t('偏好、项目与历史'));const area=$('#context-instructions');if(area)area.setAttribute('aria-label',t('要求内容'));const scopes=$('#history-scope');if(scopes){scopes.setAttribute('aria-label',t('检索范围'));drawScopes(scopes,scopes.value);}const input=$('#history-query');if(input){input.placeholder=t('查找过去的讨论与决定');input.setAttribute('aria-label',t('历史关键词'));}
  }
  return {mount,preferences,projects,history,openCitation,translate};
})();
