'use strict';
globalThis.StarportLegacyReview=(()=>{
  const tr=(tag,key,attrs={})=>el(tag,{...attrs,text:t(key),'data-i18n':key});
  const action=(label,attrs={})=>tr('button',label,{type:'button',class:'secondary-button',...attrs});
  const alertNode=()=>el('p',{class:'memory-error',role:'status'});
  const drafts=new Map();

  function deletions(root,projects,{projectId,current,refresh}){
    const pending=projects.filter(project=>project.deleted_count>0);
    const expanded=new Set([...root.querySelectorAll('details[open]')].map(node=>node.dataset.source));
    root.hidden=!pending.length;
    root.replaceChildren(tr('summary','源端已删除、待核对副本'));
    for(const source of pending){
      const url='/workbench/legacy-projects/'+encodeURIComponent(source.id);
      const section=el('details',{class:'legacy-deleted-source','data-source':source.id},[el('summary',{text:(source.name||source.workspace)+' · '+source.deleted_count})]);
      const list=el('div'),errors=alertNode();
      root.append(section);section.append(list,errors);
      let sequence=0;
      async function inspect(){
        const request=++sequence;
        try{
          const result=await api(url+'?project_id='+encodeURIComponent(projectId));
          if(!current()||!section.isConnected||request!==sequence)return;
          list.replaceChildren();
          for(const copy of result.deleted_copies||[]){
            const keep=action('保留副本',{'data-review-action':'keep'}),remove=action('删除副本',{'data-review-action':'delete'});
            const confirm=action('确认删除副本',{'data-review-action':'confirm-delete'}),cancel=action('取消');
            const choices=el('div',{class:'memory-actions'},[keep,remove]);
            const confirmation=el('div',{class:'memory-actions',hidden:true},[confirm,cancel]);
            const item=el('article',{class:'legacy-review-item','data-copy-id':copy.id},[el('h4',{text:copy.title}),el('p',{text:copy.content}),choices,confirmation]);
            list.append(item);
            remove.onclick=()=>{choices.hidden=true;confirmation.hidden=false;cancel.focus();};
            cancel.onclick=()=>{choices.hidden=false;confirmation.hidden=true;remove.focus();};
            async function resolve(decision){
              for(const button of item.querySelectorAll('button'))button.disabled=true;
              try{
                const result=await api(url+'/resolve-deletion','POST',{project_id:projectId,old_memory_id:copy.old_memory_id,id:copy.id,revision:copy.revision,action:decision});
                if(!current())return;
                if(decision==='delete'&&!result.deleted)toast('此副本还有其他来源，已保留在项目中。');
                await refresh();
              }catch(error){
                if(!current())return;
                if(error.status===409){toast('副本已改变，请重新核对。');await refresh();}
                else errors.textContent=notice(error.message);
              }finally{for(const button of item.querySelectorAll('button'))button.disabled=false;}
            }
            keep.onclick=()=>resolve('keep');confirm.onclick=()=>resolve('delete');
          }
        }catch(error){if(current()&&section.isConnected)errors.textContent=notice(error.message);}
      }
      section.ontoggle=()=>{if(section.open)void inspect();};
      section.open=expanded.has(source.id);
    }
  }

  function sourceText(title,content,pending,empty){
    const box=el('div',{},[tr('h5',title)]);
    if(content)box.append(el('pre',{text:content}));
    if(pending!=null&&pending!==content)box.append(tr('small','待确认的规范'),pending?el('pre',{text:pending}):tr('p','待确认清空规范'));
    if(!content&&!pending)box.append(tr('p',empty,{class:'legacy-empty-rules'}));
    return box;
  }

  function changes(root,record,{path,current,refresh,isEditing}){
    const entries=(record.legacy_sources||[]).filter(row=>row.kind==='change');
    root.hidden=!entries.length;
    root.replaceChildren(tr('summary','旧目录规范有变更，待核对'));
    if(!entries.length)return;
    root.append(tr('p','项目规范已被单独编辑。你可以保留当前规范，或手动合并来源变更。',{class:'memory-explainer'}));
    for(const entry of entries){
      const key=path+'/'+entry.old_project_id;
      const before=sourceText('来源原规范',entry.previous_content,entry.previous_pending_content,'此前为空');
      const after=sourceText('来源现规范',entry.content,entry.pending_content,'源端已清空规范');
      const local=sourceText('当前项目规范',record.content,record.pending_content,'当前项目规范为空');
      const keep=action('保留当前项目规范',{'data-rule-action':'keep'}),merge=action('手动合并…',{'data-rule-action':'merge'});
      const area=el('textarea',{rows:5,maxlength:12000,'aria-label':t('合并后的完整项目规范'),'data-i18n-aria-label':'合并后的完整项目规范'});
      const submit=tr('button','保存合并结果',{type:'submit',class:'memory-confirm'}),cancel=action('取消');
      const errors=alertNode();
      const form=el('form',{hidden:true},[el('label',{class:'memory-field'},[tr('span','合并后的完整项目规范'),area]),el('div',{class:'memory-actions'},[submit,cancel])]);
      const choices=el('div',{class:'memory-actions'},[keep,merge]);
      const item=el('article',{class:'legacy-review-item','data-rule-source':entry.old_project_id},[el('h4',{text:entry.name||entry.old_project_id}),el('div',{class:'legacy-rule-comparison'},[before,after]),local,choices,form,errors]);
      root.append(item);
      const edit=()=>{area.value=drafts.get(key)??record.pending_content??record.content??'';choices.hidden=true;form.hidden=false;area.focus();};
      area.oninput=()=>drafts.set(key,area.value);
      merge.onclick=edit;
      cancel.onclick=()=>{drafts.delete(key);form.hidden=true;choices.hidden=false;merge.focus();};
      async function resolve(decision){
        if(isEditing()){errors.textContent=t('请先保存上方正在编辑的项目规范。');return;}
        for(const input of item.querySelectorAll('textarea,button'))input.disabled=true;
        try{
          await api(path+'/requirements/changes/'+encodeURIComponent(entry.old_project_id),'POST',{decision,revision:record.revision,change_hash:entry.change_hash,...decision==='merge'?{content:area.value}:{}});
          drafts.delete(key);
          if(current())await refresh();
        }catch(error){
          if(!current())return;
          if(error.status===409){toast('规范已改变，请重新核对。');await refresh();}
          else errors.textContent=notice(error.message);
        }finally{for(const input of item.querySelectorAll('textarea,button'))input.disabled=false;}
      }
      keep.onclick=()=>resolve('keep');form.onsubmit=event=>{event.preventDefault();void resolve('merge');};
    }
  }
  return {deletions,changes};
})();
