'use strict';
globalThis.StarportMemory=(()=>{
  const projectDialog=$('#memory-dialog'),settingsPanel=$('#settings-memory');
  let dialog=settingsPanel, scope=null, paneVersion=0, badgeVersion=0;
  let globalCandidateCount=0;
  const ruleDrafts=new Map();
  let refreshProject=null;
  const visible=()=>scope?projectDialog.open:$('#settings-dialog').open&&!settingsPanel.hidden;
  const endpoint=()=>scope?'/workbench/projects/'+encodeURIComponent(scope)+'/memories':'/workbench/long-term-memories';
  const kinds={fact:'基本信息',preference:'偏好',goal:'长期目标',value:'价值观',knowledge:'共同知识'};
  const labels={confirmed:'已确认',candidate:'候选记忆',profile:'用户画像'};
  const reviewReasons={
    manual_review:'提交时项目开着手动审核',global_scope:'全局记忆需要你确认',same_title:'同一范围内已有同名记忆',
    history_scan:'从导入的历史对话中提炼，需核对原话',
    pending_update:'提交时同一条记忆已有待审更新',stale_revision:'提交时原记忆版本已过期',missing_revision:'提交时没带可核验的原记忆版本',
    user_edited:'提交时原记忆已有你的手动编辑',sync_conflict:'提交时存在同步冲突',legacy_project:'提交时旧项目缺少手动审核设置',backup:'从备份恢复'
  };
  let view='confirmed',search='',offset=0,snapshot=null,sequence=0,editor=null,searchTimer;
  const translated=(tag,source,attrs={})=>el(tag,{...attrs,text:t(source),'data-i18n':source});
  function build(){
    dialog.replaceChildren();
    const title=scope?'项目记忆与规范':'长期记忆';
    const heading=el('div',{class:'dialog-heading'},[el('div',{},[translated('h2',title,{id:'memory-heading'})])]);
    dialog.append(heading);
    if(scope){
      heading.firstElementChild.append(el('p',{class:'memory-intro',id:'memory-project-name',text:state.projects.find(p=>p.id===scope)?.name||''}));
      const close=el('button',{type:'button',class: 'icon-button sp-close', 'aria-label':t('关闭'),'data-i18n-aria-label':'关闭'});
      close.onclick=()=>projectDialog.close();heading.append(close);
      projectControls();
    }else{
      globalThis.StarportSharedContext?.mount(dialog);
      globalThis.StarportMemorySync?.mount(dialog);
      const status=el('span',{id:'settings-memory-sync-status',role:'status'});
      dialog.append(el('div',{class:'memory-sync-summary'},[status,translated('span','旧版星港仅同步长期记忆与旧目录资料。工作台项目记忆需两端均使用新版。')]));
      updateSync(status);
      dialog.append(settings());
    }
    const tabs=el('div',{class:'memory-tabs',role:'tablist','aria-label':t(scope?'项目记忆与规范':'长期记忆')});
    for(const [key,label]of Object.entries(activeLabels())){
      const button=el('button',{type:'button',role:'tab',id:'memory-tab-'+key,'data-memory-view':key,'aria-controls':'memory-panel',text:t(label)});
      button.onclick=()=>{view=key;offset=0;load(true).catch(error=>toast(error.message));};
      button.onkeydown=event=>{if(!['ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();const keys=Object.keys(activeLabels()),index=(keys.indexOf(key)+(event.key==='ArrowLeft'?keys.length-1:1))%keys.length;tabs.querySelector('[data-memory-view='+keys[index]+']').click();tabs.querySelector('[data-memory-view='+keys[index]+']').focus();};tabs.append(button);
    }
    const input=el('input',{type:'search',id:'memory-search',placeholder:t('搜索记忆'),'aria-label':t('搜索记忆'),value:search});
    input.oninput=()=>{search=input.value;offset=0;clearTimeout(searchTimer);searchTimer=setTimeout(()=>load(true).catch(error=>toast(error.message)),200);};
    const add=translated('button','添加记忆',{type:'button',class:'secondary-button'});add.onclick=()=>edit();
    dialog.append(tabs,el('div',{class:'memory-toolbar'},[el('label',{class:'memory-search'},[input]),add]),el('section',{id:'memory-panel',class:'memory-body',role:'tabpanel','aria-labelledby':'memory-tab-confirmed'}),el('section',{id:'memory-editor',class:'memory-editor',hidden:true}));
  }
  function activeLabels(){
    return scope?{confirmed:'项目记忆',candidate:'候选记忆'}:labels;
  }
  async function updateSync(status){
    try{
      const data=await api('/memory-sync');
      if(status.isConnected)syncStatus(data);
    }catch(error){status.textContent=notice(error.message);}
  }
  function syncStatus(data){
    if(scope&&projectDialog.open)refreshProject?.().catch(error=>toast(error.message));
    const status=$('#settings-memory-sync-status');
    if(!status)return;
    if(data.error){delete status.dataset.i18n;status.textContent=notice(data.error);return;}
    status.dataset.i18n=data.enabled?'已连接同步文件夹':'同步尚未开启';
    status.textContent=t(status.dataset.i18n);
  }
  function projectControls(){
    const id=scope,version=paneVersion,path='/workbench/projects/'+encodeURIComponent(id);
    const current=()=>version===paneVersion;
    const review=el('input',{id:'project-manual-review',type:'checkbox',role:'switch',disabled:true});
    const help=translated('p','关闭时自动归并保存项目记忆。开启后，每条候选都需要你确认。',{class:'memory-explainer',id:'project-review-help'});
    review.setAttribute('aria-describedby',help.id);
    const toggle=el('label',{class:'project-review-label'},[review,translated('span','项目记忆需手动审核')]);
    review.onchange=async()=>{
      const checked=review.checked;review.disabled=true;
      try{const saved=await api(path,'PATCH',{manual_review:checked});review.checked=!!saved.manual_review;}
      catch(error){review.checked=!checked;toast(error.message);}
      finally{review.disabled=false;}
    };
    api(path).then(data=>{
      if(!current())return;
      $('#memory-project-name').textContent=data.name;review.checked=!!data.manual_review;review.disabled=false;
    }).catch(error=>{if(current())toast(error.message);});
    const limits=el('section',{class:'project-memory-limits',hidden:true});
    const limitsPath=path+'/companion-memory';
    let limitsRequest=0;
    async function syncLimits(){
      const request=++limitsRequest,rows=await api(limitsPath);
      if(!current()||request!==limitsRequest)return;
      limits.hidden=!rows.length;
      limits.replaceChildren(translated('h3','伙伴记忆限制'));
      for(const row of rows){
        const label=!row.read&&!row.propose?'禁止读取和提交记忆':!row.read?'禁止读取记忆':'禁止提交记忆';
        const remove=translated('button','移除限制',{type:'button',class:'secondary-button'});
        remove.setAttribute('aria-label',row.name+' · '+t('移除限制'));
        remove.onclick=async()=>{
          remove.disabled=true;
          try{await api(limitsPath+'/'+encodeURIComponent(row.id),'DELETE');await syncLimits();}
          catch(error){if(current())toast(error.message);}
          finally{remove.disabled=false;}
        };
        limits.append(el('div',{class:'memory-actions'},[el('strong',{text:row.name}),translated('span',label),remove]));
      }
    }
    syncLimits().catch(error=>{if(current())toast(error.message);});
    const preview=el('span',{id:'project-rules-preview'});
    const rules=el('details',{id:'project-rules'},[el('summary',{},[translated('strong','项目规范'),preview])]);
    const area=el('textarea',{id:'project-rules-content',rows:4,maxlength:12000,'aria-label':t('项目规范'),'data-i18n-aria-label':'项目规范',disabled:true});
    const savedHint=translated('p','这些要求从备份恢复，保存后才会生效。',{class:'memory-update',hidden:true});
    const status=el('p',{class:'memory-error',role:'status'});
    const save=translated('button','保存要求',{type:'submit',class:'memory-confirm primary-button',disabled:true});
    const form=el('form',{},[savedHint,area,el('div',{class:'memory-actions'},[save,status])]);
    const sources=el('details',{hidden:true}),changes=el('details',{class:'legacy-rules-review',hidden:true});
    rules.append(form,sources);
    let record,rulesRequest=0,ruleSignature;
    const syncRules=async(force=false)=>{
      const request=++rulesRequest,remote=await api(path+'/requirements');
      if(!current()||request!==rulesRequest)return;
      const signature=JSON.stringify(remote);
      if(!force&&signature===ruleSignature)return;
      ruleSignature=signature;
      const legacy=(remote.legacy_sources||[]).filter(entry=>entry.kind!=='change');
      sources.hidden=!legacy.length;
      sources.replaceChildren(translated('summary','迁移保留的规范原文'));
      for(const entry of legacy){
        sources.append(el('strong',{text:entry.name||entry.old_project_id}));
        for(const value of new Set([entry.content,entry.pending_content].filter(Boolean))){
          sources.append(el('pre',{text:value}));
        }
      }
      StarportLegacyReview.changes(changes,remote,{path,current,refresh:()=>syncRules(true),isEditing:()=>ruleDrafts.has(id)});
      const draft=ruleDrafts.get(id);record=draft?.record||remote;
      area.value=draft?.value??remote.pending_content??remote.content??'';
      preview.textContent=(remote.pending_content??remote.content??'').split('\n')[0];
      savedHint.hidden=remote.pending_content==null;
      save.disabled=false;area.disabled=false;
      if(rules.open && document.activeElement===rules.querySelector('summary'))area.focus();
    };
    syncRules().catch(error=>{if(current())status.textContent=notice(error.message);});
    area.oninput=()=>ruleDrafts.set(id,{record,value:area.value});
    form.onsubmit=async event=>{
      event.preventDefault();if(save.disabled)return;
      save.disabled=true;area.readOnly=true;status.textContent='';
      const draft=ruleDrafts.get(id);
      try{
        const saved=await api(path+'/requirements','PATCH',{content:area.value,revision:record.revision});
        if(ruleDrafts.get(id)===draft)ruleDrafts.delete(id);
        if(current()){record=saved;preview.textContent=(saved.content||'').split('\n')[0];savedHint.hidden=true;toast('要求已保存，下一轮生效。');await syncRules(true);}
      }catch(error){status.textContent=notice(error.message);}
      finally{save.disabled=false;area.readOnly=false;}
    };
    const controls=el('section',{class:'project-memory-controls'},[toggle,help,limits,rules,changes]);
    dialog.append(controls);
    const legacy=el('details',{class:'legacy-project-claims',hidden:true},[translated('summary','认领旧目录资料')]);
    const deleted=el('details',{class:'legacy-deleted-copies',hidden:true});
    const conflicts=el('details',{class:'legacy-memory-conflicts',hidden:true});
    controls.append(conflicts,deleted,legacy);
    let legacyRequest=0,legacySignature;
    async function syncLegacy(force=false){
      const request=++legacyRequest;
      const items=await api('/workbench/legacy-projects?project_id='+encodeURIComponent(id));
      if(!current()||request!==legacyRequest)return;
      const signature=JSON.stringify(items);
      if(!force&&signature===legacySignature)return;
      legacySignature=signature;
      StarportLegacyReview.deletions(deleted,items,{projectId:id,current,refresh:()=>Promise.all([load(),syncLegacy(true)])});
      const disputed=items.filter(entry=>entry.conflict_count>0);
      conflicts.hidden=!disputed.length;
      const conflictList=el('div');
      const resolve=translated('button','核对同步版本',{type:'button',class:'secondary-button'});
      resolve.onclick=()=>StarportMemorySync.open();
      conflicts.replaceChildren(translated('summary','旧目录记忆有同步冲突'),conflictList,resolve);
      const showConflicts=async()=>{
        if(!conflicts.open||!disputed.length)return;
        try{
          const sections=await Promise.all(disputed.map(async source=>{
            const data=await api('/workbench/legacy-projects/'+encodeURIComponent(source.id)+'?project_id='+encodeURIComponent(id));
            const section=el('section',{},[el('h4',{text:source.name||source.workspace})]);
            for(const copy of data.memory_conflicts||[]){
              section.append(el('strong',{text:copy.title}),translated('p',copy.user_edited&&copy.status==='confirmed'
                ?'已保留你在此项目中编辑的记忆。':'来源版本待核对，此副本暂停召回。'));
            }
            return section;
          }));
          if(current()&&conflictList.isConnected)conflictList.replaceChildren(...sections);
        }catch(error){if(current()&&conflictList.isConnected)conflictList.textContent=notice(error.message);}
      };
      conflicts.ontoggle=showConflicts;
      if(conflicts.open)void showConflicts();
      const claimable=items.filter(entry=>entry.confirmed_count||entry.candidate_count||entry.has_requirements);
      legacy.hidden=!claimable.length;
      legacy.replaceChildren(translated('summary','认领旧目录资料'));
      for(const entry of claimable){
        const claim=translated('button','认领到此项目',{type:'button',class:'secondary-button'});
        const preview=el('details',{},[el('summary',{text:entry.workspace||entry.name})]);
        const content=el('section');preview.append(content);
        const row=el('div',{class:'legacy-project'},[preview,claim]);legacy.append(row);
        let revision=0;
        async function inspect(view='confirmed',offset=0){
          const version=++revision;
          try{
            const query=new URLSearchParams({view,offset:String(offset)});
            const data=await api('/workbench/legacy-projects/'+encodeURIComponent(entry.id)+'?'+query);
            if(!current()||version!==revision)return;
            const selection=el('select',{'aria-label':t('记忆范围')},[
              translated('option','已确认',{value:'confirmed'}),translated('option','候选记忆',{value:'candidate'})]);
            selection.value=view;selection.onchange=()=>inspect(selection.value);
            content.replaceChildren(selection);
            const rules=data.requirements;
            if(rules?.content||rules?.pending_content)content.append(translated('h4','项目规范'),el('p',{text:rules.pending_content||rules.content}));
            for(const item of data.memories.items)content.append(el('article',{},[el('strong',{text:item.title}),el('p',{text:item.content})]));
            const page=data.memories;
            if(page.total>page.limit){
              const prev=translated('button','上一页',{type:'button',disabled:!offset});
              const next=translated('button','下一页',{type:'button',disabled:offset+page.limit>=page.total});
              prev.onclick=()=>inspect(view,Math.max(0,offset-page.limit));next.onclick=()=>inspect(view,offset+page.limit);
              content.append(el('div',{class:'memory-actions'},[prev,next]));
            }
          }catch(error){if(current())toast(error.message);}
        }
        preview.ontoggle=()=>{if(preview.open&&!content.childElementCount)inspect();};
        claim.onclick=async()=>{
          claim.disabled=true;
          try{await api('/workbench/legacy-projects/'+encodeURIComponent(entry.id)+'/claim','POST',{project_id:id});
            if(current())await Promise.all([load(),syncRules(true),syncLegacy(true)]);
          }catch(error){toast(error.message);}finally{claim.disabled=false;}
        };
      }
    }
    syncLegacy().catch(error=>{if(current())toast(error.message);});
    refreshProject=()=>Promise.all([syncLegacy(),syncRules(),syncLimits()]);
  }
  function settings(){
    const details=el('details',{class:'memory-settings'});details.append(translated('summary','记忆设置'));
    for(const [key,label]of [['enabled','跨助手共享已确认记忆'],['capture','允许从新对话和手动选择的历史对话提炼候选记忆'],['search','允许助手按需检索历史对话']]){
      const input=el('input',{type:'checkbox','data-memory-setting':key,checked:snapshot?.[key]??true});
      input.onchange=async()=>{input.disabled=true;try{await api('/memories/config','PATCH',{[key]:input.checked});await refresh();}catch(error){input.checked=!input.checked;toast(error.message);}finally{input.disabled=false;}};
      details.append(el('label',{},[input,translated('span',label)]));
    }
    details.append(translated('p','记忆保存在本机。共享时，选中的已确认内容会随请求交给当前助手；修改从下一轮生效。'),translated('p','删除记忆不会删除原对话、附件、备份或原工具的历史。'));return details;
  }
  function counts(){
    for(const button of dialog.querySelectorAll('[data-memory-view]')){const key=button.dataset.memoryView;button.textContent=t(activeLabels()[key])+' · '+(snapshot?.counts?.[key]||0);button.setAttribute('aria-selected',String(view===key));button.tabIndex=view===key?0:-1;}
    for(const input of dialog.querySelectorAll('[data-memory-setting]'))if(!input.disabled)input.checked=snapshot?.[input.dataset.memorySetting]??true;
  }
  async function load(resetScroll=false){
    const request=++sequence,params=new URLSearchParams({view,search,offset:String(offset),limit:'50'});
    const data=await api(endpoint()+'?'+params);
    if(request!==sequence)return;
    snapshot=data;counts();
    if(!scope)updateBadge(data.counts?.candidate||0);
    if(!editor&&dialog.childElementCount){
      if(data.total>0&&offset>=data.total){offset=Math.floor((data.total-1)/50)*50;return load(true);}
      render();if(resetScroll)$('#memory-panel').scrollTop=0;
    }
  }
  function updateBadge(count){
    globalCandidateCount=count;
    const label=t('{count} 条候选等待确认',{count});
    for(const dot of [$('#sidebar-memory-dot'),$('#global-memory-dot')]){
      dot.hidden=!count;
      dot.title=label;
      dot.setAttribute('aria-label',label);
    }
  }
  async function refresh(){
    const version=++badgeVersion, tasks=[];
    if(scope||!visible())tasks.push(api('/workbench/long-term-memories?view=candidate&limit=1').then(data=>{
      if(version===badgeVersion)updateBadge(data.counts?.candidate||0);
    }));
    if(visible()&&dialog.childElementCount)tasks.push(load(),refreshProject?.());
    return Promise.all(tasks);
  }
  function row(item){
    const path=endpoint();
    const meta=el('div',{class:'memory-meta'},[el('span',{class:'memory-kind',text:t(kinds[item.kind])}),el('time',{text:new Date(item.updated).toLocaleDateString(i18n.locale)})]);
    const copy=el('div',{class:'memory-copy'},[el('h3',{text:item.title}),el('p',{text:item.content})]);
    copy.prepend(el('p',{class:'memory-scope-label',text:item.project_id?t('仅用于项目：{name}',{name:state.projects.find(p=>p.id===item.project_id)?.name||t('项目')}):t('长期记忆')}));
    if(item.status==='candidate'&&Object.hasOwn(reviewReasons,item.review_reason)){
      const reason=el('p',{class:'memory-review-reason',text:t('需要确认的原因：{reason}',{reason:t(reviewReasons[item.review_reason])})});
      copy.append(reason);
      if(item.review_reason==='same_title'&&item.review_related_id)api(path+'/'+encodeURIComponent(item.review_related_id)).then(peer=>{
        if(reason.isConnected)reason.textContent=t('需要确认的原因：{reason}',{reason:t('提交时与一条已有记忆同名（现名《{title}》）',{title:peer.title})});
      }).catch(()=>{});
    }
    const source=el('div',{class:'memory-source'});
    const origin=item.origin==='backup'?'从备份恢复，需重新确认':item.origin==='assistant'?'助手提出，引用你的原话':'你手动保存的记忆';source.append(el('span',{text:t(origin)+(item.source_provider?' · '+(provider(item.source_provider)?.name||item.source_provider):'')}));
    if(item.source_title){source.append(document.createTextNode(' · '));if(item.source_chat){const button=el('button',{type:'button',text:item.source_title});button.onclick=()=>{(scope?projectDialog:$('#settings-dialog')).close();openChat(item.source_chat).catch(error=>toast(error.message));};source.append(button);}else source.append(document.createTextNode(item.source_title));}
    if(item.evidence)source.append(el('blockquote',{text:item.evidence}));copy.append(source);
    const actions=el('div',{class:'memory-actions'});
    async function act(button,fn,onError){button.disabled=true;try{await fn();await load();}catch(error){toast(error.message);await onError?.(error);}finally{button.disabled=false;}}
    if(item.status==='candidate'){
      let baseRevision;
      const accept=el('button',{type:'button',class:'memory-confirm primary-button',text:t('确认并共享'),disabled:!!item.supersedes});
      if(item.supersedes){
        const original=el('p',{class:'memory-update',text:t('正在读取原记忆…')});
        copy.insertBefore(original,source);
        api(path+'/'+encodeURIComponent(item.supersedes)).then(old=>{
          if(!original.isConnected)return;
          if(old.status!=='confirmed'||!Number.isSafeInteger(old.revision))throw Error();
          original.textContent=t('当前原记忆：{content}',{content:old.content});
          baseRevision=old.revision;
          accept.disabled=false;
        }).catch(()=>{if(original.isConnected)original.textContent=t('原记忆已改变或删除，请重新核对这项更新');});
      }
      accept.onclick=()=>act(accept,()=>api(path+'/'+item.id,'PATCH',{revision:item.revision,confirm:true,
        ...(baseRevision===undefined?{}:{base_revision:baseRevision})}),error=>{
        if(error.status===409&&accept.isConnected)return load().catch(refreshError=>toast(refreshError.message));
      });
      actions.append(accept);
    }
    const editButton=el('button',{type:'button',class:'secondary-button',text:t('修改')});editButton.onclick=()=>edit(item);actions.append(editButton);
    const remove=el('button',{type:'button',class:'secondary-button',text:t(item.status==='candidate'?'丢弃':'删除')});
    remove.onclick=()=>{
      if(item.status==='candidate'){act(remove,()=>api(endpoint()+'/'+item.id,'DELETE',{revision:item.revision}));return;}
      const confirm=el('button',{type:'button',class:'memory-confirm primary-button',text:t('确认删除这条记忆')});confirm.onclick=()=>act(confirm,()=>api(endpoint()+'/'+item.id,'DELETE',{revision:item.revision}));
      const cancel=el('button',{type:'button',class:'secondary-button',text:t('取消')});cancel.onclick=()=>{confirm.remove();cancel.remove();remove.hidden=false;};remove.hidden=true;actions.append(confirm,cancel);confirm.focus();
    };actions.append(remove);copy.append(actions);return el('article',{class:'memory-row','data-memory-id':item.id},[meta,copy]);
  }
  function render(){
    counts();const panel=$('#memory-panel');if(!panel||editor)return;
    panel.setAttribute('aria-labelledby','memory-tab-'+view);panel.replaceChildren();
    const explanation=view==='candidate'?'这里的内容尚未共享。核对原话，可以先修改，再确认。':view==='profile'?'只包含你确认过的基本信息、偏好、长期目标和价值观。':scope?'同一项目内的对话共用这些记忆。':'已确认的长期记忆供所有助手按需使用。';
    panel.append(el('p',{class:'memory-explainer',text:t(explanation)}));
    const items=snapshot?.items||[];
    if(items.length)for(const item of items)panel.append(row(item));
    else panel.append(el('div',{class:'memory-empty'},[el('strong',{text:t(search?'没有找到相关记忆':view==='candidate'?'等待下一次发现':'从一条你愿意分享的记忆开始')}),el('span',{text:t(view==='candidate'?'助手在新对话中提出候选后，会显示在这里。你确认之前不会用于其他对话。':'你可以添加偏好、目标或共同知识，也可以在对话中告诉助手希望它记住什么。')})]));
    if(snapshot?.total){const total=snapshot.total,prev=el('button',{type:'button',class:'secondary-button',text:t('上一页'),disabled:offset===0}),next=el('button',{type:'button',class:'secondary-button',text:t('下一页'),disabled:offset+50>=total});prev.onclick=()=>{offset=Math.max(0,offset-50);load(true).catch(error=>toast(error.message));};next.onclick=()=>{offset+=50;load(true).catch(error=>toast(error.message));};panel.append(el('div',{class:'memory-pagination'},[el('span',{text:t('第 {start}–{end} 条，共 {total} 条',{start:offset+1,end:Math.min(offset+50,total),total})}),el('div',{},[prev,next])]));}
  }
  function finishEdit(){editor=null;$('#memory-editor').hidden=true;for(const selector of ['.memory-tabs','.memory-toolbar','#memory-panel','.memory-settings']){const node=dialog.querySelector(selector);if(node)node.hidden=false;};load().catch(error=>toast(error.message));}
  function edit(item=null){
    editor={item};const root=$('#memory-editor');root.hidden=false;root.replaceChildren();for(const selector of ['.memory-tabs','.memory-toolbar','#memory-panel','.memory-settings']){const node=dialog.querySelector(selector);if(node)node.hidden=true;};
    const form=el('form');form.append(translated('h3',item?'修改记忆':'添加记忆'));
    const kind=el('select',{name:'kind',id:'memory-edit-kind'});for(const [value,label]of Object.entries(kinds))kind.append(el('option',{value,text:t(label)}));kind.value=item?.kind||'preference';
    const title=el('input',{name:'title',id:'memory-edit-title',maxlength:'120',required:'',value:item?.title||''}),content=el('textarea',{name:'content',id:'memory-edit-content',maxlength:'2000',required:'',value:item?.content||''});
    for(const [label,input]of [['类型',kind],['标题',title],['记忆内容',content]])form.append(el('label',{class:'memory-field'},[translated('span',label),input]));
    const error=el('p',{class:'memory-error',role:'alert'}),save=translated('button',item?.status==='candidate'?'保存修改（仍待确认）':'保存并共享',{type:'submit',class:'memory-confirm primary-button'}),cancel=translated('button','返回列表',{type:'button',class:'secondary-button'});cancel.onclick=finishEdit;
    form.append(error,el('div',{class:'memory-actions'},[save,cancel]));
    form.onsubmit=async event=>{event.preventDefault();save.disabled=true;error.textContent='';try{const data=Object.fromEntries(new FormData(form));if(item)await api(endpoint()+'/'+item.id,'PATCH',{...data,revision:item.revision});else await api(endpoint(),'POST',data);if(form.isConnected)finishEdit();}catch(e){error.textContent=notice(e.message);}finally{save.disabled=false;}};
    root.append(form);title.focus();
  }
  function activate(id){
    clearTimeout(searchTimer);sequence++;paneVersion++;editor=null;snapshot=null;refreshProject=null;
    dialog.replaceChildren();scope=id;dialog=id?projectDialog:settingsPanel;
    view='confirmed';search='';offset=0;build();
  }
  let requestedView=null;
  async function settingsPage(){
    if(scope||!settingsPanel.childElementCount)activate(null);
    if(requestedView){view=requestedView;requestedView=null;offset=0;editor=null;build();}
    if(!editor)await load(true);
  }
  async function open(next='confirmed'){
    if(projectDialog.open)projectDialog.close();
    requestedView=labels[next]?next:'confirmed';
    StarportSettings.open('memory');
  }
  async function project(id,tab=false){
    if(!id)return;
    activate(id);
    if(!projectDialog.open)projectDialog.showModal();
    if(tab==='candidate')view='candidate';
    if(tab===true||tab==='requirements'){
      const details=projectDialog.querySelector('#project-rules');details.open=true;
      details.querySelector('summary').focus();
    }
    await load(true);
  }
  function translate(){
    updateBadge(globalCandidateCount);
    globalThis.StarportSharedContext?.translate();
    globalThis.StarportMemorySync?.translate();
    counts();for(const node of dialog.querySelectorAll('[data-i18n]'))node.textContent=t(node.dataset.i18n);
    for(const node of dialog.querySelectorAll('[data-i18n-aria-label]'))node.setAttribute('aria-label',t(node.dataset.i18nAriaLabel));
    dialog.querySelector('.memory-tabs')?.setAttribute('aria-label',t(scope?'项目记忆与规范':'长期记忆'));
    const searchInput=$('#memory-search');if(searchInput){searchInput.placeholder=t('搜索记忆');searchInput.setAttribute('aria-label',t('搜索记忆'));}
    if(editor){for(const option of dialog.querySelectorAll('#memory-edit-kind option'))option.textContent=t(kinds[option.value]);}else if(visible())render();
  }

  $('.data-actions')?.append(translated('p','记忆与候选也包含在备份中；恢复后需重新确认。',{class:'muted'}));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh().catch(()=>{});});
  refresh().catch(()=>{});
  return {open,project,settings:settingsPage,syncStatus,refresh,translate};
})();
