(() => {
  const drafts=new Map();
  function remember(root){for(const card of root.querySelectorAll('form[data-approval-key]')){drafts.set(card.dataset.approvalKey,card.approvalDraft?.());if(drafts.size>64)drafts.delete(drafts.keys().next().value);}}
  function render(request,{el,t,answer,onError,scope='',detail}){
    const params=request.params||{},question=request.kind==='question';
    const key=scope+':'+request.id,card=el('form',{class:'approval sp-card native-approval native-'+(request.provider||'codex'),'data-approval-id':request.id,'data-approval-key':key});
    card.append(el('div',{class:'approval-heading'},[el('span',{'aria-hidden':'true',text:question?'?':'◇'}),el('h3',{text:params.title||t(question?'需要你补充信息':'需要你的批准')})]));
    if(params.description||params.reason)card.append(el('p',{text:params.description||params.reason}));
    const fields=[];let submitting=false;
    if(question)for(const q of params.questions||[]){
      const field=el('fieldset',{class:'approval-question'},[el('legend',{text:q.question})]);
      if(q.header)field.append(el('small',{text:q.header}));
      const choices=[];
      for(const [index,raw] of (q.options||[]).entries()){
        const option=typeof raw==='string'?{label:raw}:raw;
        if(!option||typeof option.label!=='string')continue;
        const input=el('input',{type:q.multiSelect?'checkbox':'radio',name:q.id,value:option.label,id:request.id+':'+q.id+':'+index});choices.push(input);
        field.append(el('label',{class:'approval-option'},[input,el('span',{},[el('b',{text:option.label}),option.description?el('small',{text:option.description}):null])]));
      }
      const free=q.allowOther===false?null:el('textarea',{rows:2,'aria-label':q.question,placeholder:t('输入回答或补充说明')});
      if(free){
        free.oninput=()=>{if(!q.multiSelect&&free.value)for(const choice of choices)choice.checked=false;};
        if(!q.multiSelect)for(const choice of choices)choice.onchange=()=>{free.value='';};
        field.append(free);
      }
      card.append(field);fields.push({q,choices,free});
    }else{
      if(params.toolName)card.append(el('strong',{class:'approval-tool',text:request.method==='computer/gateway'?t(params.toolName):params.toolName}));
      if(params.application)card.append(el('p',{class:'approval-path',text:params.application}));
      if(params.compatibility==='host')card.append(el('p',{text:t('自定义 ACP · 仅批准这一步')}));
      if(params.compatibility==='compatible')card.append(el('p',{text:t('兼容模式')}));
      if(params.summary?.characters!=null)card.append(el('p',{text:t('写入字符数：{count}',{count:params.summary.characters})}));
      if(request.method==='computer/gateway'&&params.summary?.key)card.append(el('p',{text:params.summary.key}));
      if(request.method==='computer/gateway'&&params.summary?.value!=null)
        card.append(el('p',{text:t('目标值 {value}',params.summary)}));
      if(params.summary?.steps!=null){
        const right=params.summary.steps>0;
        const label=params.summary.axis==='x'?(right?'向右滚动 {count} 格':'向左滚动 {count} 格'):(right?'向上滚动 {count} 格':'向下滚动 {count} 格');
        card.append(el('p',{text:t(label,{count:Math.abs(params.summary.steps)})}));
        if(params.summary.x!=null)card.append(el('p',{text:t('滚动位置 ({x}, {y})',params.summary)}));
      }else if(params.summary?.toX!=null&&params.summary?.toY!=null)
        card.append(el('p',{text:t('从 ({x}, {y}) 拖到 ({toX}, {toY})，用时 {durationMs} 毫秒',params.summary)}));
      else if(params.summary?.x!=null&&params.summary?.y!=null)
        card.append(el('p',{text:t('点击坐标：{x}, {y}',params.summary)}));
      // Control name and write preview come from a local-only route and are never part of the event.
      if(params.localDetail&&typeof detail==='function'){
        const box=el('div',{class:'approval-local-detail'});card.append(box);
        Promise.resolve().then(detail).then(result=>{
          const info=result?.detail;if(!info||!box.isConnected)return;
          const control=info.control&&[info.control.type&&t(info.control.type),info.control.name].filter(Boolean).join(' · ');
          if(control)box.append(el('p',{text:t('目标控件：{control}',{control})}));
          if(typeof info.preview==='string'&&info.preview)box.append(el('p',{text:t('写入预览：')}),el('blockquote',{class:'approval-preview',text:info.preview}));
        }).catch(()=>{});
      }
      const input=params.input??params.command??params.changes??params;
      if(!params.application)card.append(el('pre',{text:typeof input==='string'?input:JSON.stringify(input,null,2)}));
      if(params.blockedPath||params.cwd)card.append(el('p',{class:'approval-path',text:params.blockedPath||params.cwd}));
    }
    const draft=drafts.get(key);
    for(const {q,choices,free} of fields){for(const choice of choices)choice.checked=!!draft?.[q.id]?.choices.includes(choice.value);if(free)free.value=draft?.[q.id]?.free||'';}
    card.approvalDraft=()=>Object.fromEntries(fields.map(({q,choices,free})=>[q.id,{choices:choices.filter(choice=>choice.checked).map(choice=>choice.value),free:free?.value||''}]));
    const buttons=el('div',{class:'approval-actions'}),status=el('p',{class:'approval-submit-status',role:'status'});
    const expiresAt=Number.isSafeInteger(params.expiresAt)?params.expiresAt:null;
    const expired=()=>expiresAt!==null&&Date.now()>=expiresAt;
    async function submit(decision){
      if(expired()||submitting||params.submitDisabled&&decision!=='skip')return;
      const answers={};
      if(question&&decision==='accept')for(const {q,choices,free} of fields){
        const values=choices.filter(choice=>choice.checked).map(choice=>choice.value);if(free?.value.trim())values.push(free.value.trim());
        if(!values.length){(free||choices[0])?.focus();status.textContent=t(free?'请输入问题的回答':'请选择一个选项');return;}
        answers[q.id]=q.multiSelect?values:values.join('；');
      }
      for(const button of buttons.querySelectorAll('button'))button.disabled=true;
      submitting=true;
      status.textContent=t('正在提交…');
      try{await answer({id:request.id,decision,answers});status.textContent=t('已提交，等待原工具继续');}
      catch(error){submitting=false;status.textContent=error.message;onError(error);for(const button of buttons.querySelectorAll('button'))button.disabled=expired()||button===accept&&!!params.submitDisabled;}
    }
    const accept=el('button',{class:'primary-button sp-btn',type:'submit',text:t(question?'提交回答':'允许这一次')});
    const deny=el('button',{class:'secondary-button sp-btn sp-btn-ghost',type:'button',text:t(question?'取消回答':'拒绝')});deny.onclick=()=>submit('decline');
    if(params.defaultToNo&&!question)buttons.append(deny,accept);else {buttons.append(accept);if(!question)buttons.append(deny);}
    if(question){const skip=el('button',{class:'secondary-button sp-btn sp-btn-ghost',type:'button',text:t('跳过'),title:t('跳过本次提问，不选择任何答案')});skip.onclick=()=>submit('skip');buttons.append(skip);}
    if(params.submitDisabled){accept.disabled=true;status.textContent=t('当前任务暂不接收补充消息；输入已保留，请稍后再试。');}
    if(!question&&!params.defaultToNo&&request.provider==='codex'){
      const native=params.availableDecisions;
      if(!native||native.some(value=>value==='acceptForSession'||value?.decision==='acceptForSession')){
        const session=el('button',{class:'secondary-button sp-btn sp-btn-ghost',type:'button',text:t('本次原生会话内允许')});session.onclick=()=>submit('acceptForSession');buttons.append(session);
      }
    }
    if(params.defaultToNo&&!question){
      accept.type='button';
      accept.onclick=()=>submit('accept');
      queueMicrotask(()=>{if(card.isConnected&&!card.contains(document.activeElement))deny.focus();});
    }
    if(expiresAt!==null){
      const deadline=el('p',{class:'approval-deadline'});
      card.append(deadline);
      const updateDeadline=()=>{
        const seconds=Math.max(0,Math.ceil((expiresAt-Date.now())/1000));
        deadline.textContent=seconds?t('请在 {seconds} 秒内批准',{seconds}):t('批准已超时');
        if(!seconds)for(const button of buttons.querySelectorAll('button'))button.disabled=true;
        return seconds;
      };
      if(updateDeadline()){
        const timer=setInterval(()=>{if(!card.isConnected||!updateDeadline())clearInterval(timer);},250);
      }
    }
    card.onsubmit=event=>{event.preventDefault();if(!params.defaultToNo||question)submit('accept');};card.append(buttons,status);return card;
  }
  globalThis.StarportApprovals={render,remember};
})();
