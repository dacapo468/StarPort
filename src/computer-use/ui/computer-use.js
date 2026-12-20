const compatibilityText={verified:'已验证',compatible:'兼容模式',native:'原生能力检查',pending:'未经实测',host:'星港逐步确认'};
const explanations={
  version_conflict:'窗口授权已更新，请刷新后重试。',
  selection_expired:'窗口选择已过期，请重选。',
  window_changed:'目标窗口状态已变更，请重新授权。',
  computer_busy:'当前已有电脑操作任务。',
  driver_unavailable:'请先下载驱动。',
  download_failed:'未能下载 MaaFramework，请检查网络并重试。',
  archive_integrity:'压缩包校验失败，未安装驱动。',
  driver_integrity:'驱动文件校验失败，请清理驱动后重新下载。',
  maa_load_failed:'无法加载 MaaFramework，请检查运行库。',
  windows_x64_required:'电脑操作仅支持 Windows x64。',
  partner_unsupported:'当前伙伴暂不支持电脑操作。',
  permission_mode_unsupported:'当前权限模式不支持电脑操作，请换一种权限模式。',
};

export function mount(target,host){
  if(!host.getToken())return;
  const {api,el,t,toast,composer}=host;
  let current,dialog,dialogBody,modalStop,retryCheck,refreshDialog,alive=true,previousContext;
  const button=(label,onclick,className='secondary-button')=>el('button',{type:'button',class:className,text:t(label),onclick});
  const alert=error=>{if(alive)toast(t(explanations[error.message]||error.message));};
  function update(next){
    if(!alive||current&&current.version>next.version)return;
    const wasChecking=current?.target?.checking;
    current=next;render();
    if(wasChecking&&!next.target?.checking&&dialog?.open)void refreshDialog?.();
    clearTimeout(retryCheck);
    if(next.target?.checking)retryCheck=setTimeout(refresh,600);
  }
  const selected=()=>{const {chatId,companionId,gearId,provider}=host.getContext();return {chatId,companionId,gearId,provider};};
  const contextKey=()=>{const c=host.getContext();return JSON.stringify([c.chatId,c.provider,c.companionId,c.gearId,c.model,c.permissionMode,c.mode,c.sandbox,c.allowAll]);};
  async function send(action,params={}){
    const key=contextKey();
    const result=await api('/computer-use','POST',{action,version:current?.version,...selected(),...params});
    if(key===contextKey())update(result);
    return result;
  }
  const refresh=()=>send('state').catch(alert);
  async function stop(){
    try{
      const result=await api('/computer-use/stop','POST',{});
      update(result);toast(t(result.notice));
    }catch(error){alert(error);}
  }
  function open(){
    const statusLine=el('p',{role:'status'});
    const options=el('div');
    const retry=button('刷新窗口',load,'secondary-button sp-computer-refresh');
    const stopButton=modalStop=button('紧急停止',stop,'sp-computer-stop');
    stopButton.hidden=!(current?.active||current?.stopError);
    const body=dialogBody=el('div',{class:'sp-computer-dialog'},[stopButton,statusLine,retry,options]);
    const panel=dialog=composer.openDialog(t('电脑操作'),[body],[]);
    let request=0;
    const visible=()=>alive&&body.isConnected&&panel.open;
    function show(info,context,openingKey){
      const controls=[];
      const custom=context.provider?.startsWith('acp-');
      const customPending=custom&&!info.target?.supported;
      if(!info.supported)controls.push(el('p',{text:t('电脑操作仅支持 Windows x64。')}));
      else if(info.customRuntime&&!info.installed)controls.push(el('p',{text:t('自定义 MaaFramework 目录不可用，请检查目录后重启星港。')}));
      else if(info.downloading){
        controls.push(button('取消下载',()=>send('cancel-install').then(load).catch(alert)));
      }else if(!info.installed&&!customPending){
        const install=button('下载驱动',async()=>{
          install.disabled=true;
          const cancel=button('取消下载',()=>send('cancel-install').catch(alert));
          options.append(cancel);
          try{await send('install');await load();}
          catch(error){alert(error);}
          finally{cancel.remove();install.disabled=false;}
        },'primary-button');
        controls.push(install);
      }else{
        for(const window of info.windows||[]){
          controls.push(button((window.minimized?t('已最小化')+' · ':'')+window.application+' · '+window.title,async()=>{
            try{
              if(contextKey()!==openingKey){await load();return;}
              await send('authorize',{...context,selectionToken:window.selectionToken});
              if(visible())panel.close();
            }catch(error){alert(error);await load();}
          }));
        }
      }
      if(info.supported&&!info.active&&(info.target?.retryable||custom&&info.target?.supported&&!info.target.authorized)){
        const runCheck=async imageCheckId=>{
          if(contextKey()!==openingKey)return load();
          for(const item of controls)item.disabled=true;
          try{
            const result=await send(imageCheckId?'check-image':'retry-compatibility',{...context,imageCheckId});
            if(!visible()||contextKey()!==openingKey)return;
            if(!custom&&result.target?.supported)toast(t('下次授权发送时重新检查 Claude 本机钩子。'));
            if(result.target?.reason&&!result.target?.checking)return show(result,context,openingKey);
            await load();
          }catch(error){alert(error);if(visible())await load();}
        };
        if(info.target.imageCheckId)controls.push(button('检测识图能力（调用模型 1 次）',()=>runCheck(info.target.imageCheckId)));
        controls.push(button(customPending?'检测自定义 ACP':'重新检测',()=>runCheck(),customPending?'primary-button':'secondary-button'));
      }
      if(info.supported&&!info.customRuntime){
        controls.push(button('清理驱动文件',async()=>{
          try{await send('clear');await load();}catch(error){alert(error);}
        }));
        controls.push(button('清理并停用',async()=>{
          try{const result=await api('/computer-use','POST',{action:'clear-and-disable',version:current?.version});
            globalThis.StarportPluginSlots?.receive(result.manifest);}
          catch(error){alert(error);}
        }));
      }
      statusLine.textContent='';
      retry.hidden=!(info.installed&&(info.target?.supported||info.target?.checking));
      const notices=[];
      if(info.supported&&!customPending){
        if(!info.installed&&!info.customRuntime)notices.push('首次下载约 85 MB，驱动仅保存在本机。');
        if(info.installed)notices.push('可操作被遮挡的窗口。最小化窗口会短暂透明还原，操作后重新最小化。部分应用不支持后台操作。');
      }
      if(customPending){
        if(info.target?.retryable)
          notices.push('检测会启动所选 CLI 并创建临时会话，不发送消息，不读取窗口。');
      }else{
        if(!custom)notices.push('伙伴的原生会话可能保留截图和操作参数。','操作期间，部分伙伴的其他工具和后台任务将暂时停用。');
        notices.push(info.target?.approval==='auto'?'当前模式自动批准查看和操作，不再逐次确认。':
          info.target?.approveInspect?'查看和操作均需在本机逐次批准。':'点击、写入、滚动和拖动需在本机逐次批准。');
      }
      if(info.target?.observation==='controls')notices.push('仅控件模式，可点击、写入和滚动，不截图或拖动。');
      if(info.target?.imageCheckId&&!info.target.authorized&&!info.active)
        notices.push('可选的识图检测仅发送随机数字测试图，不读取窗口。');
      if(info.target?.imageCheck==='failed')notices.push('识图检测未通过，仍可按控件操作。');
      if(custom&&info.target?.observation==='image')notices.push('支持窗口截图、坐标点击、滚动和拖动。');
      if(info.target?.observationNotice)notices.push(info.target.observationNotice);
      options.replaceChildren(el('p',{text:`MaaFramework ${info.customRuntime?t('自定义运行库'):info.driverVersion} · LGPL-3.0`}),
        el('a',{text:t('许可声明'),href:'https://github.com/MaaXYZ/MaaFramework/blob/v6.0.0/LICENSE.md',target:'_blank',rel:'noopener noreferrer'}),
        ...(info.target?.customModel?[el('p',{class:'sp-computer-model',text:t('当前模型')+' · '+info.target.customModel})]:[]),
        ...notices.map(notice=>el('p',{text:t(notice)})),
        ...(info.target?.modelRouter?[el('p',{text:t('模型由 {provider} 自动路由。').replace('{provider}',info.target.modelRouter)})]:[]),
        ...(info.target?.compatibility&&!custom?[el('p',{text:t(info.target.compatibility==='compatible'&&info.target.approval!=='auto'?'兼容模式 · 每次查看或操作均需批准':compatibilityText[info.target.compatibility])})]:[]),
        ...(info.target?.reason?[el('p',{text:t(info.target.reason)})]:[]),
        el('div',{class:'sp-computer-options'},controls));
    }
    async function load(){
      if(!visible())return;
      const id=++request,context=selected(),openingKey=contextKey();
      statusLine.textContent=t('正在加载窗口…');
      retry.hidden=false;
      options.replaceChildren();
      try{
        const status=await send('state',context);
        if(!visible()||id!==request)return;
        if(contextKey()!==openingKey){void load();return;}
        const info=status.installed&&status.target?.supported?await send('windows',context):status;
        if(visible()&&id===request){
          if(contextKey()!==openingKey){void load();return;}
          show(info,context,openingKey);
        }
      }catch{
        if(visible()&&id===request)statusLine.textContent=t('无法加载窗口，请刷新重试。');
      }
    }
    refreshDialog=load;
    void load();
  }
  let bar,label,switchWindow,revoke,emergency;
  function render(){
    if(modalStop)modalStop.hidden=!(current?.active||current?.stopError);
    if(host.slot!=='composer-bar')return;
    const auth=current?.authorization;
    const {chatId,companionId,provider}=selected();
    if(!bar){
      label=el('span',{role:'status'});
      switchWindow=button('切换窗口',open);
      revoke=button('取消授权',()=>send('revoke').catch(alert));
      emergency=button('紧急停止',stop,'sp-computer-stop');
      bar=el('div',{class:'sp-computer-bar'},[label,switchWindow,revoke,emergency]);
      target.append(bar);
    }
    const sameChat=!!auth&&auth.chatId===chatId;
    const belongs=sameChat&&current?.target?.authorized!==false&&(!auth.provider||auth.provider===provider)&&
      (companionId===undefined||(auth.companionId??null)===companionId);
    const reason=chatId&&current?.target?.reason;
    if(chatId&&current)bar.dataset.computerChat=chatId;
    else delete bar.dataset.computerChat;
    if(belongs&&!reason&&Number.isSafeInteger(auth.version))bar.dataset.computerAuthorization=String(auth.version);
    else delete bar.dataset.computerAuthorization;
    bar.hidden=!(current?.active||current?.stopping||current?.stopError||belongs||reason);
    switchWindow.hidden=!belongs;
    revoke.hidden=!belongs;
    emergency.hidden=!(current?.active||current?.stopError||belongs);
    label.textContent=current?.stopError?t('权限已撤销，恢复状态待确认。'):
      current?.stopping?t('正在停止电脑操作…'):
      current?.active||belongs&&!reason?((auth?.partnerName?auth.partnerName+' · ':'')+t('已授权')+(auth?.compatibility?' · '+t(compatibilityText[auth.compatibility]):'')+(auth?.approval==='auto'?' · '+t('自动批准'):'')+' '+(auth?.title||'')):
      reason?t(reason):'';
  }
  previousContext=contextKey();
  if(host.slot==='composer-menu'){
    host.registerMenuItem({id:'computer-use',label:'电脑操作',onClick:open,readOnlyAction:true});
  }else{
    host.addStyle(`
      .sp-computer-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 4px}
      .sp-computer-bar[hidden],.sp-computer-stop[hidden]{display:none}
      .sp-computer-bar span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:36ch}
      .sp-computer-model{overflow-wrap:anywhere}
      .sp-computer-stop{background:#a72131;color:#fff;border:1px solid #e17078;border-radius:8px;padding:5px 12px;cursor:pointer}
      .sp-computer-options{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;max-height:45vh;overflow:auto}
    `);
    host.onComposerRender(()=>{
      const next=contextKey();
      if(next!==previousContext){previousContext=next;void refresh();}
      render();
    });
  }
  host.onServerEvent(event=>{if(event.pluginId==='computer-use'&&event.type==='computer-use-changed')void refresh();});
  void refresh();
  host.onDispose(()=>{
    alive=false;
    clearTimeout(retryCheck);
    if(dialog?.contains(dialogBody)){
      if(dialog.open)dialog.close();
      dialog.replaceChildren();
    }
  });
}
