const compatibilityText={verified:'已验证',compatible:'兼容模式',native:'原生能力检查',pending:'未经实测',host:'星港逐步确认'};
const explanations={
  version_conflict:'窗口授权已更新，请刷新后重试。',
  selection_expired:'窗口选择已过期，请重选。',
  window_changed:'目标窗口状态已变更，请重新授权。',
  computer_busy:'当前已有电脑操作任务。',
  web_busy:'已有网页在等待配对，请先断开。',
  web_disconnected:'网页已断开，请重新连接。',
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
  let current,dialog,dialogBody,modalStop,retryCheck,refreshDialog,refreshProgress,alive=true,previousContext;
  const button=(label,onclick,className='secondary-button')=>el('button',{type:'button',class:className,text:t(label),onclick});
  const alert=error=>{if(alive)toast(t(explanations[error.message]||error.message));};
  function update(next){
    if(!alive||current&&current.version>next.version)return;
    const wasChecking=current?.target?.checking;
    const downloadFinished=current?.downloading&&!next.downloading;
    const webChanged=current?.web&&(current.web.connected!==next.web?.connected||current.web.connecting&&!next.web?.connecting);
    current=next;render();
    if(dialog?.open)refreshProgress?.(next);
    if((downloadFinished||webChanged||wasChecking&&!next.target?.checking)&&dialog?.open)void refreshDialog?.();
    clearTimeout(retryCheck);
    if(next.target?.checking||dialog?.open&&next.downloading)retryCheck=setTimeout(refresh,next.downloading?900:600);
  }
  const selected=()=>{const {chatId,companionId,gearId,provider}=host.getContext();return {chatId,companionId,gearId,provider};};
  const contextKey=()=>{const c=host.getContext();return JSON.stringify([c.chatId,c.provider,c.companionId,c.gearId,c.model,c.permissionMode,c.mode,c.sandbox,c.allowAll]);};
  async function send(action,params={}){
    const key=contextKey();
    const result=await api('/computer-use','POST',{action,version:current?.version,...selected(),...params});
    if(action!=='web-pair'&&key===contextKey())update(result);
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
    const progress=el('progress',{'aria-label':t('MaaFramework 下载进度')});
    const downloadText=el('p',{role:'status'});
    const cancelDownload=button('取消下载',async()=>{
      cancelDownload.disabled=true;
      try{await send('cancel-install');}catch(error){alert(error);cancelDownload.disabled=false;}
    });
    const progressBox=el('div',{class:'sp-computer-download',hidden:true},[progress,downloadText,cancelDownload]);
    const offline=el('details',{class:'sp-disclosure',hidden:true},[
      el('summary',{text:t('离线安装说明')}),
      el('p',{text:t('解压可信的 MaaFramework 运行库，把 STARPORT_MAA_DIR 设为该绝对目录，再重启星港。自定义目录只检查路径和必需 DLL，使用者负责验证来源和版本。')}),
      el('a',{href:'https://github.com/MaaXYZ/MaaFramework/releases/tag/v6.0.0',text:t('MaaFramework v6.0.0 官方发布页'),target:'_blank',rel:'noopener noreferrer'})
    ]);
    const body=dialogBody=el('div',{class:'sp-computer-dialog'},[stopButton,statusLine,retry,progressBox,offline,options]);
    const panel=dialog=composer.openDialog(t('电脑操作'),[body],[]);
    let request=0,pairing,starting=false;
    refreshProgress=info=>{
      const item=info.driverProgress;
      const running=starting||info.downloading;
      progressBox.hidden=!running&&item?.phase!=='failed';
      progress.hidden=!running;
      offline.hidden=!info.supported||info.installed&&!item;
      cancelDownload.hidden=!running;
      cancelDownload.disabled=!info.downloading||item?.phase==='cancelling';
      if(item?.total>0){
        progress.max=item.total;
        progress.value=item.received;
      }else progress.removeAttribute('value');
      const format=value=>(value/1048576).toFixed(1);
      const message=item?.phase==='failed'?t(explanations[item.error]||'未能下载 MaaFramework，请检查网络并重试。'):
        item?.phase==='verify'?t('正在校验 MaaFramework…'):
        item?.total>0?t('已下载 {n} / {size} MiB').replace('{n}',format(item.received)).replace('{size}',format(item.total)):
        t('正在连接下载源…');
      const text=[message,globalThis.StarportDownloads?.detail(item,t)].filter(Boolean).join(' ');
      if(downloadText.textContent!==text)downloadText.textContent=text;
    };
    const visible=()=>alive&&body.isConnected&&panel.open;
    function show(info,context,openingKey){
      const controls=[];
      const read=el('input',{type:'checkbox'});
      const edit=el('input',{type:'checkbox'});
      const restore=el('input',{type:'checkbox'});
      const canvas=el('input',{type:'checkbox'});
      const permission=(input,title)=>el('label',{class:'sp-computer-policy'},[input,el('span',{text:t(title)})]);
      const web=info.web||{},webItems=[];
      const tab=info.windows?.some(win=>win.web);
      const webFlow=web.connected||web.connecting;
      if(!web.connecting||pairing?.until!==web.until||pairing?.key!==openingKey)pairing=undefined;
      if(info.supported&&info.target?.supported&&!info.active&&!info.downloading&&!info.stopping){
        if(web.connected||web.connecting){
          if(pairing){
            const field=(label,value)=>{
              const input=el('input',{type:'text','aria-label':t(label),class:'sp-computer-code',autocomplete:'off'});
              input.value=value;
              input.readOnly=true;
              input.onclick=()=>input.select();
              return el('label',{class:'sp-computer-field'},[el('span',{text:t(label)}),input]);
            };
            webItems.push(el('p',{text:t('首次使用请在 Edge 或 Chrome 的扩展页打开开发人员模式，加载下面的解压扩展目录。')}),
              field('扩展目录',pairing.extensionPath),
              el('p',{text:t('在目标网页点开「后台标签页」扩展，粘贴配对码。配对码两分钟内有效，只供本机扩展使用。')}),
              field('本机配对码',pairing.code));
          }else if(tab)webItems.push(el('p',{text:info.windows.some(win=>win.sameOrigin)?
            t('允许在此标签页内操作同协议、域名和端口的所有页面。跨站、换端口或满 15 分钟即断开。'):t('仅限已配对的网页。默认切换标签会断开，刷新或跳转需重连。要在最小化后看图，请在授权后从扩展开启后台画面。')}));
          else webItems.push(el('p',{text:t('已有网页在等待配对，请先断开。')}));
          if(tab&&info.windows.some(win=>win.frames))
            webItems.push(el('p',{text:t('允许按控件操作同源内嵌页面。跨站内嵌页无法操作，但可见内容可能出现在截图中。')}));
          controls.push(button(web.connected?'断开网页':'取消配对',async()=>{
            try{await send('web-cancel');await load();}catch(error){alert(error);}
          }));
        }else if(!info.authorization){
          const pair=button('连接 Edge / Chrome 标签页',async()=>{
            if(contextKey()!==openingKey)return load();
            pair.disabled=true;
            try{
              const result=await send('web-pair',context);
              if(!visible()||contextKey()!==openingKey)return;
              pairing={...result.webPair,key:openingKey};
              await load();
            }catch(error){alert(error);pair.disabled=false;}
          });
          controls.push(pair);
        }
      }
      const custom=context.provider?.startsWith('acp-');
      const customPending=custom&&!info.target?.supported;
      if(!info.supported)controls.push(el('p',{text:t('电脑操作仅支持 Windows x64。')}));
      else if(info.customRuntime&&!info.installed&&!tab)controls.push(el('p',{text:t('自定义 MaaFramework 目录不可用，请检查目录后重启星港。')}));
      else if(!info.downloading&&!info.installed&&!customPending&&!webFlow){
        const install=button(info.driverProgress?.phase==='failed'?'重新下载':'下载驱动',async()=>{
          starting=true;
          install.disabled=true;
          refreshProgress(current||info);
          clearTimeout(retryCheck);
          retryCheck=setTimeout(refresh,600);
          try{await send('install');}
          catch(error){alert(error);}
          finally{
            starting=false;
            refreshProgress(current||info);
            if(visible())await load();
          }
        },'primary-button');
        controls.push(install);
      }else if(!info.downloading){
        for(const window of web.connecting?[]:info.windows||[]){
          controls.push(button((window.web?t('授权网页')+' · ':window.minimized?t('已最小化')+' · ':'')+window.application+' · '+window.title,async()=>{
            try{
              if(contextKey()!==openingKey){await load();return;}
              await send('authorize',{...context,selectionToken:window.selectionToken,
                ...read.checked?{allowRead:true}:{},...edit.checked?{allowEdit:true}:{},...!window.web&&restore.checked?{allowRestore:true}:{},
                ...window.canvasOption&&canvas.checked?{allowCanvas:true}:{}});
              if(visible())panel.close();
            }catch(error){alert(error);await load();}
          },window.web?'primary-button':'secondary-button'));
        }
      }
      if(!webFlow&&info.supported&&!info.active&&(info.target?.retryable||custom&&info.target?.supported&&!info.target.authorized)){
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
      if(info.supported&&!info.customRuntime&&!webFlow){
        controls.push(button('清理驱动文件',async()=>{
          try{await send('clear');await load();}catch(error){alert(error);}
        }));
        controls.push(button('清理并停用',async()=>{
          try{const result=await api('/computer-use','POST',{action:'clear-and-disable',version:current?.version});
            globalThis.StarportPluginSlots?.receive(result.manifest);}
          catch(error){alert(error);}
        }));
      }
      refreshProgress(info);
      statusLine.textContent='';
      retry.hidden=!!web.connecting||!((info.installed||web.connected)&&(info.target?.supported||info.target?.checking));
      const notices=[];
      if(info.supported&&!customPending&&!web.connected&&!web.connecting){
        if(!info.installed&&!info.customRuntime)notices.push('首次下载约 85 MB，驱动仅保存在本机。');
        if(info.installed)notices.push('默认保持最小化，按控件和布局操作。部分应用不支持后台操作。');
        if(info.installed)notices.push('Word 和 Excel 按两点选中范围。默认仅填写空白目标。网页滚动和填写请连接标签页。');
      }
      if(customPending){
        if(info.target?.retryable)
          notices.push('检测会启动所选 CLI 并创建临时会话，不发送消息，不读取窗口。');
      }else{
        if(!custom)notices.push('伙伴的原生会话可能保留截图和操作参数。','操作期间，部分伙伴的其他工具和后台任务将暂时停用。');
        notices.push(info.target?.approval==='auto'?'当前模式自动批准查看和操作，不再逐次确认。':
          info.target?.approveInspect?'查看和操作均需在本机逐次批准。':'点击、按键、写入、滚动和拖动等操作需在本机逐次批准。');
      }
      if(info.target?.observation==='controls')notices.push('仅控件模式，可按控件点击、输入和滚动，不截图或拖动。');
      if(info.target?.imageCheckId&&!info.target.authorized&&!info.active)
        notices.push('可选的识图检测仅发送随机数字测试图，不读取窗口。');
      if(info.target?.imageCheck==='failed')notices.push('识图检测未通过，仍可按控件操作。');
      if(custom&&info.target?.observation==='image')notices.push('支持窗口截图、坐标点击、滚动和拖动。');
      if(info.target?.observationNotice)notices.push(info.target.observationNotice);
      options.replaceChildren(
        ...webFlow?[]:[el('p',{text:`MaaFramework ${info.customRuntime?t('自定义运行库'):info.driverVersion} · LGPL-3.0`}),
          el('a',{text:t('许可声明'),href:'https://github.com/MaaXYZ/MaaFramework/blob/v6.0.0/LICENSE.md',target:'_blank',rel:'noopener noreferrer'})],
        ...webItems,
        ...(info.target?.customModel?[el('p',{class:'sp-computer-model',text:t('当前模型')+' · '+info.target.customModel})]:[]),
        ...notices.map(notice=>el('p',{text:t(notice)})),
        ...(info.target?.modelRouter?[el('p',{text:t('模型由 {provider} 自动路由。').replace('{provider}',info.target.modelRouter)})]:[]),
        ...(info.target?.compatibility&&!custom?[el('p',{text:t(info.target.compatibility==='compatible'&&info.target.approval!=='auto'?'兼容模式 · 每次查看或操作均需批准':compatibilityText[info.target.compatibility])})]:[]),
        ...(info.target?.reason?[el('p',{text:t(info.target.reason)})]:[]),
        ...(!web.connecting&&info.windows?.length?[
          permission(read,'允许读取网页正文、普通文本框、列表及表格列、Office 可见文字'),
          permission(edit,'允许核对原文后追加或替换已有文字'),
          ...tab?[]:[permission(restore,'兼容模式，允许短暂透明还原最小化窗口')],
          ...!tab&&info.windows.some(item=>item.canvasOption)?[permission(canvas,'增强静态画布操作（实验）。可能短暂共享并重置目标线程的按键状态，操作时请勿切回目标。')]:[]
        ]:[]),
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
        const info=(status.installed||status.web?.connected)&&!status.web?.connecting&&status.target?.supported?await send('windows',context):status;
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
      current?.active||belongs&&!reason?((auth?.partnerName?auth.partnerName+' · ':'')+t('已授权')+(auth?.allowCanvas?' · '+t('画布增强'):'')+(auth?.compatibility?' · '+t(compatibilityText[auth.compatibility]):'')+(auth?.approval==='auto'?' · '+t('自动批准'):'')+' '+(auth?.title||'')):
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
      .sp-computer-field{display:grid;gap:4px;margin:9px 0;font-size:13px}
      .sp-computer-code{width:100%;min-width:0;font:13px/1.5 Consolas,monospace;padding:7px 9px;border-radius:7px}
      .sp-computer-download progress{width:100%}
      .sp-computer-options button{max-width:100%;overflow-wrap:anywhere;white-space:normal}
      .sp-computer-stop{background:#a72131;color:#fff;border:1px solid #e17078;border-radius:8px;padding:5px 12px;cursor:pointer}
      .sp-computer-policy{display:flex;align-items:center;gap:8px;margin-top:9px;cursor:pointer}
      .sp-computer-policy input[type="checkbox"]{width:15px;height:15px;flex:none;margin:0}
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
