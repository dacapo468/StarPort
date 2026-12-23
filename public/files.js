'use strict';
globalThis.StarportFiles=(()=>{
  const extensions='md|mdx|txt|pdf|docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|png|jpe?g|gif|webp|bmp|svg|ico|avif|mp3|wav|mp4|mov|mkv|html?|json|ya?ml|toml|tex|ipynb|py|m?js|tsx?|jsx|css|rs|go|cpp|c|h|sql|log|zip|exe|cmd|bat|ps1|sh';
  const suffix=new RegExp('\\.(?:'+extensions+')(?:#L?\\d+(?:[-:]L?\\d+)*|:\\d+(?::\\d+)?)?$','i');
  const folderSuffix=/[/\\]$/;
  function isReference(value,{explicit=false}={}){
    if(typeof value!=='string'||!value.trim()||value.length>8192||/[\x00-\x1f]/.test(value))return false;
    let ref=value.trim();
    try{ref=decodeURIComponent(ref);}catch{}
    if(ref.startsWith('#')||/^https?:|^mailto:|^\/\//i.test(ref))return false;
    if(/^file:\/\/\//i.test(ref)||/^[a-z]:[/\\]/i.test(ref))return true;
    if(/^[a-z][\w+.-]*:/i.test(ref))return false;
    return (explicit&&/^[\p{L}\p{N}_. -]+(?:[/\\][\p{L}\p{N}_. -]+)*$/u.test(ref))||suffix.test(ref)||/^(?:\.{1,2}[/\\]|\/)/.test(ref)||/^(?:README|LICENSE)$/i.test(ref)||/^(?:[\p{L}\p{N}_.-]+[/\\])+$/u.test(ref);
  }
  function plainReferences(text){
    const source=String(text),matches=[];
    const pattern=new RegExp('https?://[^\\s<>]+|(?:file:///|/?[A-Za-z]:[/\\\\])[^\\n<>"`|]*?\\.(?:'+extensions+')(?:#L?\\d+|:\\d+(?::\\d+)?)?(?=$|[\\s，。！？；：、)\\]}>.,;!?:])|(?:[\\p{L}\\p{N}_.-]+[/\\\\])*[\\p{L}\\p{N}_-][\\p{L}\\p{N}_.-]*\\.(?:'+extensions+')(?:#L?\\d+|:\\d+(?::\\d+)?)?(?=$|[^\\p{L}\\p{N}_.-])','giu');
    for(const match of source.matchAll(pattern)){
      if(/^https?:/i.test(match[0])||/[\p{L}\p{N}_@/\\]/u.test(source[match.index-1]||''))continue;
      matches.push({index:match.index,text:match[0],reference:match[0]});
    }
    return matches;
  }
  function referencePath(reference){
    let path=reference.trim();
    if(/^file:\/\/\//i.test(path)){
      try{path=new URL(path).pathname;}catch{return '';}
    }
    try{path=decodeURIComponent(path);}catch{}
    return path.replace(/#L?\d+(?:[-:]L?\d+)*$/i,'').replace(/:\d+(?::\d+)?$/,'');
  }
  const primaryAction=reference=>/\.(?:exe|bat|cmd)$/i.test(referencePath(reference))?'run':'open';
  const isMobileChannel=()=>globalThis.document?.querySelector('meta[name="starport-mobile-channel"]')?.content==='1';
  const isImageReference=reference=>/\.(?:png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i.test(referencePath(reference));
  function texLocation(reference,context){
    if(!context.texLinks||!context.chatId||isMobileChannel()||!/\.tex$/i.test(referencePath(reference)))return null;
    let value=reference.trim(),position=value;
    if(/^file:\/\/\//i.test(value)){
      const url=new URL(value);
      position=url.pathname+url.hash;
    }
    const suffix=/(\.tex)(?:#L?(\d+)(?::(\d+)|-L?\d+)?|:(\d+)(?::(\d+))?)$/i;
    let match=position.match(suffix);
    if(!match&&!/^file:/i.test(value)){
      try{
        const decoded=decodeURIComponent(value);
        match=decoded.match(suffix);
        if(match)value=encodeURIComponent(decoded.slice(0,match.index+match[1].length));
      }catch{}
    }
    const coordinate=raw=>Number.isSafeInteger(Number(raw))&&Number(raw)>0?Number(raw):undefined;
    return {reference:value,line:coordinate(match?.[2]||match?.[4]),column:coordinate(match?.[3]||match?.[5])};
  }
  let menu=null,anchor=null,menuRevision=0;
  const pending=new Set();
  let cancelChoice=null;
  function closeMenu(restore=false){menuRevision++;if(menu)menu.hidden=true;if(restore&&anchor?.isConnected)anchor.focus();anchor=null;}
  // The reply a link sits in lets the server read the folders written next to it.
  function withSource(node,context){
    const host=context.chatId&&node.closest?.('[data-file-source],[data-desk-key],[data-message-id]');
    if(!host)return context;
    const {fileSource,deskKey,messageId}=host.dataset,at=fileSource||deskKey;
    const source=at?{chatId:at.slice(0,at.indexOf(':')),messageId:at.slice(at.indexOf(':')+1)}:{chatId:context.chatId,messageId};
    return {...context,source};
  }
  const filePayload=(reference,context)=>({reference,chatId:context.chatId||null,...context.source?{source:context.source}:{}});
  function fileDialog({title,content,actions=[],focus,signal}){
    cancelChoice?.();
    return new Promise(resolve=>{
      const previous=document.activeElement,dialog=el('dialog',{class:'file-choice-dialog sp-dialog sp-dialog-standard','aria-labelledby':'file-choice-heading'});
      let settled=false;
      const abort=()=>finish(null);
      const finish=file=>{if(settled)return;settled=true;signal?.removeEventListener('abort',abort);cancelChoice=null;dialog.close();dialog.remove();if(previous?.isConnected)previous.focus();resolve(file);};
      cancelChoice=()=>finish(null);
      const close=el('button',{type:'button',class:'icon-button sp-close','aria-label':t('取消')});close.onclick=()=>finish(null);
      dialog.append(el('div',{class:'dialog-heading'},[el('h2',{id:'file-choice-heading',text:t(title)}),close]));
      dialog.append(el('div',{class:'dialog-body'},content(finish)));
      const cancel=el('button',{type:'button',class:'secondary-button',text:t('取消')});cancel.onclick=()=>finish(null);
      dialog.append(el('div',{class:'dialog-footer'},[cancel,...actions.map(({label,value})=>
        el('button',{type:'button',class:'primary-button',text:t(label),onclick:()=>finish(value)}))]));
      dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});dialog.addEventListener('close',()=>finish(null));
      document.body.append(dialog);dialog.showModal();dialog.querySelector(focus)?.focus();
      signal?.addEventListener('abort',abort,{once:true});
    });
  }
  function chooseFile(result,signal){
    const many=result.candidates.length>1&&!result.searchIncomplete&&result.source!=='activity';
    const note=result.source==='activity'?'这些文件来自伙伴这轮的操作记录，可能包含测试副本，请确认后再打开。'
      :result.source==='reply'?'这条回复提到的位置里有同名文件，请选择要打开的那一份。'
      :result.searchIncomplete?'部分目录未能检查，请根据完整路径选择文件。'
      :'这些文件是在工作目录里按名称搜到的，请确认后再打开。';
    return fileDialog({title:many?'找到多个匹配文件':'请确认文件路径',signal,focus:'.file-choice-item',content:finish=>[
      el('p',{class:'muted',text:t(note)}),
      el('p',{class:'file-choice-reference',text:result.reference}),
      el('div',{class:'file-choice-list'},result.candidates.map(file=>
        el('button',{type:'button',class:'file-choice-item',text:file.relativePath||file.path,title:file.path,onclick:()=>finish(file)})))
    ]});
  }
  async function reportFailure(error,reference){
    if(!error.folder){toast(networkFailure(error)?t('星港后台正在重启，请稍后重试'):error.message);return;}
    const open=await fileDialog({title:'没找到这个文件',focus:'.primary-button',actions:[{label:'打开文件夹',value:true}],content:()=>[
      el('p',{class:'file-choice-reference',text:referencePath(reference)}),
      el('p',{class:'muted',text:t(error.searchIncomplete?'工作目录没能全部查完，文件可能在别处。':'文件可能已移动或删除。')}),
      el('p',{text:t(error.folderSource==='reply'?'可以打开这条回复提到的文件夹看看：':'可以打开工作目录看看：')}),
      el('p',{class:'file-choice-reference',text:error.folder})
    ]});
    if(open)await api('/folders/open','POST',{path:error.folder}).catch(failure=>toast(failure.message));
  }
  const networkFailure=error=>!error?.status&&/failed to fetch|networkerror|load failed/i.test(String(error?.message||''));
  // Starport's automatic update briefly stops the local server. A file action pressed in that
  // moment should wait for it to come back instead of reporting a bare "Failed to fetch".
  async function callFileAction(action,payload){
    for(let attempt=0;;attempt++){
      try{return await api('/files/'+action,'POST',payload);}
      catch(error){
        if(!networkFailure(error)||attempt>=2)throw error;
        await new Promise(resolve=>setTimeout(resolve,700*(attempt+1)));
      }
    }
  }
  const latexHintKey='starport-latex-workshop-hint-v1';
  let latexHintShown=false;
  async function showLatexHint(){
    if(isMobileChannel()||latexHintShown)return;
    try{
      if(localStorage.getItem(latexHintKey))return;
    }catch{}
    let catalog;
    try{catalog=await api('/plugins/catalog');}catch{return;}
    if(!Array.isArray(catalog?.plugins)||catalog.plugins.some(plugin=>plugin.id==='latex'))return;
    const show=()=>{
      if(latexHintShown)return;
      try{if(localStorage.getItem(latexHintKey))return;}catch{}
      const note=el('aside',{class:'sp-card file-latex-hint','aria-label':t('安装 LaTeX 编辑器后可在星港内打开')},[
        el('span',{role:'status',text:t('安装 LaTeX 编辑器后可在星港内打开')}),
        el('button',{type:'button',class:'sp-btn secondary-button',text:t('去工坊'),onclick:()=>{
          note.remove();
          globalThis.StarportSettings?.open('plugins',false,'browse');
          globalThis.StarportWorkshop?.focusItem('latex');
        }}),
        el('button',{type:'button',class:'sp-btn sp-btn-ghost',text:t('关闭'),onclick:()=>note.remove()})
      ]);
      document.body.append(note);
      latexHintShown=true;
      try{localStorage.setItem(latexHintKey,'1');}catch{}
    };
    if(navigator.locks?.request)await navigator.locks.request(latexHintKey,show);
    else show();
  }
  async function perform(reference,context,action,offerLatex=false){
    const key=(context.chatId||'')+'\0'+reference;if(pending.has(key))return;
    pending.add(key);
    let failure=null;
    try{
      const payload=filePayload(reference,context);
      if(action==='open-tex-default'){
        const resolved=await callFileAction('resolve',payload);
        const file=resolved.ambiguous?await chooseFile(resolved):resolved;
        if(file){
          const targetAction=!file.directory&&/\.tex$/i.test(file.path)?action:'open';
          const opened=await callFileAction(targetAction,{...payload,reference:encodeURIComponent(file.path)});
          if(offerLatex&&targetAction==='open-tex-default'&&!opened?.ambiguous&&opened?.ok!==false)void showLatexHint().catch(()=>{});
        }
        return;
      }
      const result=await callFileAction(action,payload);
      if(result.ambiguous){const selected=await chooseFile(result);if(selected)await callFileAction(action,{reference:encodeURIComponent(selected.path),chatId:context.chatId||null});}
    }
    catch(error){failure=error;}
    finally{pending.delete(key);}
    if(failure)await reportFailure(failure,reference);
  }
  async function openTex(location,context,offerLatex=false){
    const reference=location.reference,key=context.chatId+'\0'+reference;
    if(pending.has(key))return;
    pending.add(key);
    let fallback=false,fallbackReference=reference,failure=null;
    try{
      const dock=globalThis.StarportLatexDock;
      if(!dock?.canOpenReference?.(context.chatId)){fallback=true;return;}
      const inspect=ref=>api('/latex/open-reference','POST',{...filePayload(ref,context),mode:'inspect'});
      let plan=await inspect(reference);
      if(plan.ambiguous){
        const selected=await chooseFile(plan);
        if(!selected)return;
        fallbackReference=encodeURIComponent(selected.path);
        plan=await inspect(fallbackReference);
      }
      if(plan.fallback||!dock.canOpenReference(context.chatId)){fallback=true;return;}
      await dock.openReference(context.chatId,plan,location);
    }catch(error){
      if(!globalThis.StarportLatexDock?.canOpenReference?.(context.chatId)||
        (error.status===404&&error.message==='没有这个接口'))fallback=true;
      else failure=error;
    }finally{
      pending.delete(key);
      if(failure)await reportFailure(failure,reference);
      if(fallback)await perform(fallbackReference,context,'open-tex-default',offerLatex);
    }
  }
  let preview, previewRequest, previewSource, previewUrl;
  function clearPreviewDownload(save){
    save.hidden=true;
    save.removeAttribute('href');
    save.removeAttribute('download');
  }
  function releasePreviewImage(){
    if(preview)clearPreviewDownload(preview.save);
    if(!previewUrl)return;
    preview.image.removeAttribute('src');
    URL.revokeObjectURL(previewUrl);
    previewUrl=null;
  }
  function closePreview(){
    previewRequest?.abort();previewRequest=null;
    releasePreviewImage();
    if(preview?.dialog.open)preview.dialog.close();
    if(previewSource?.isConnected)previewSource.focus({preventScroll:true});
    previewSource=null;
  }
  function imageUrl(reference,chatId,download=false,source=null){
    const query=new URLSearchParams({reference});
    if(chatId)query.set('chatId',chatId);
    if(source){query.set('sourceChatId',source.chatId);query.set('sourceMessageId',source.messageId);}
    if(download)query.set('download','1');
    return '/api/files/image?'+query;
  }
  function ensurePreview(){
    if(preview)return preview;
    const dialog=el('dialog',{class:'file-image-dialog','aria-labelledby':'file-image-heading'});
    const heading=el('h2',{id:'file-image-heading'}),badge=el('span',{class:'file-image-badge',role:'status'});
    const cross=el('button',{type:'button',class:'icon-button file-image-cross',text:'×',onclick:closePreview});
    const image=el('img',{hidden:true});
    const stage=el('div',{class:'file-image-stage'},[image]);
    const status=el('p',{role:'status'}),retry=el('button',{type:'button',class:'secondary-button',hidden:true});
    const notice=el('div',{class:'file-image-notice'},[status,retry]);
    const info=el('span',{class:'file-image-info'});
    const zoom=el('button',{type:'button',class:'secondary-button',hidden:true});
    const save=el('a',{class:'secondary-button',hidden:true});
    const saveOffline=el('span',{class:'file-image-save-offline',hidden:true});
    const close=el('button',{type:'button',class:'secondary-button',onclick:closePreview});
    const toggleZoom=()=>{
      const enlarged=stage.classList.toggle('is-zoomed');
      zoom.textContent=t(enlarged?'适应屏幕':'放大');
      zoom.setAttribute('aria-pressed',String(enlarged));
      stage.scrollTo(0,0);
    };
    zoom.onclick=image.onclick=toggleZoom;
    dialog.append(el('header',{class:'file-image-header'},[heading,badge,cross]),stage,notice,
      el('footer',{class:'file-image-footer'},[info,el('div',{class:'file-image-controls'},[zoom,save,saveOffline,close])]));
    dialog.addEventListener('cancel',event=>{event.preventDefault();closePreview();});
    dialog.addEventListener('close',()=>{if(!dialog.open)closePreview();});
    dialog.addEventListener('click',event=>{
      if(event.target!==dialog)return;
      const box=dialog.getBoundingClientRect();
      if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)closePreview();
    });
    document.body.append(dialog);
    preview={dialog,heading,badge,cross,image,stage,status,retry,notice,info,zoom,save,saveOffline,close};
    return preview;
  }
  async function openPreview(reference,context,source,selectedPath,forceOnline=false){
    const offline=globalThis.StarportMobileOffline;
    if(offline?.revoked)return;
    previewRequest?.abort();releasePreviewImage();
    const controller=previewRequest=new AbortController(),{signal}=controller;
    const ui=ensurePreview(),chatId=context.chatId;
    previewSource=source;
    const display=selectedPath||referencePath(reference);
    ui.heading.textContent=display.split(/[\\/]/).pop();ui.heading.title=display;
    ui.cross.setAttribute('aria-label',t('关闭'));ui.close.textContent=t('关闭');
    ui.badge.textContent=ui.info.textContent='';
    ui.image.hidden=ui.zoom.hidden=ui.save.hidden=ui.saveOffline.hidden=ui.retry.hidden=true;
    ui.stage.classList.remove('is-zoomed');ui.zoom.setAttribute('aria-pressed','false');ui.zoom.textContent=t('放大');
    ui.notice.hidden=false;ui.status.textContent=t('正在加载图片…');
    ui.retry.textContent=t('重试');
    ui.retry.onclick=()=>openPreview(reference,context,source,selectedPath,true);
    if(!ui.dialog.open){ui.dialog.showModal();ui.cross.focus();}
    const current=()=>previewRequest===controller&&ui.dialog.open&&!offline?.revoked;
    const refKey=offline?.imageRefKey(chatId,reference);
    // The same relative name can mean different files in two replies.
    const replyKey=context.source&&offline?.imageRefKey(chatId,reference+'\n'+context.source.messageId);
    const showError=message=>{
      if(!current())return;
      releasePreviewImage();ui.status.textContent=t(message);ui.retry.hidden=false;
    };
    const show=async (record,local=false)=>{
      if(!current())return false;
      previewUrl=URL.createObjectURL(record.blob);
      ui.image.src=previewUrl;
      try{await ui.image.decode();}catch{showError('无法显示这张图片');return false;}
      if(!current())return false;
      ui.heading.textContent=ui.image.alt=record.name;ui.heading.title=record.path;
      ui.badge.textContent=local?t('本地缓存'):'';
      const width=ui.image.naturalWidth,height=ui.image.naturalHeight;
      ui.image.style.setProperty('--image-width',width+'px');
      const bytes=record.size,unit=bytes>=1024*1024?'MB':bytes>=1024?'KB':'B';
      const count=bytes/({MB:1024*1024,KB:1024,B:1}[unit]);
      const dimensions=width&&height?`${width} × ${height} · `:'';
      ui.info.textContent=`${dimensions}${new Intl.NumberFormat(globalThis.StarportI18n?.locale,{maximumFractionDigits:1}).format(count)} ${unit}`;
      ui.notice.hidden=true;ui.image.hidden=ui.zoom.hidden=false;
      ui.saveOffline.hidden=!local;ui.saveOffline.textContent=t('当前离线，联网后可保存原图');
      if(!local){
        ui.save.href=imageUrl(encodeURIComponent(record.path),chatId,true);
        ui.save.download=record.name;
        ui.save.textContent=t('保存原图');ui.save.hidden=false;
        ui.save.onclick=event=>{
          if(navigator.onLine!==false&&offline?.online!==false)return;
          event.preventDefault();clearPreviewDownload(ui.save);ui.saveOffline.hidden=false;
        };
      }
      return true;
    };
    const cached=await (selectedPath?offline?.readImageByPath(selectedPath):(replyKey&&await offline.readImage(replyKey))||offline?.readImage(refKey));
    if(!current())return;
    if(navigator.onLine===false||(!forceOnline&&offline?.online===false)){
      if(cached)await show(cached,true);else showError('当前离线，这张图片尚未缓存在手机上');
      return;
    }
    const unavailable=()=>{
      if(!current())return;
      if(cached)return show(cached,true);
      showError('连接暂时不可用，稍后将自动同步');
    };
    let response,blob,data;
    const request=new AbortController(),abortRequest=()=>request.abort();
    signal.addEventListener('abort',abortRequest,{once:true});
    const headerTimer=setTimeout(abortRequest,cached?6000:13000);
    try{
      try{
        response=await fetch(imageUrl(reference,chatId,false,context.source),{signal:request.signal,cache:'no-store',headers:cached?.etag?{'If-None-Match':cached.etag}:{}});
      }finally{clearTimeout(headerTimer);}
      if(!current())return;
      if([502,503,504].includes(response.status))return unavailable();
      if(response.ok)blob=await response.blob();
      else if(response.status!==304)data=await response.json().catch(()=>null);
    }catch{return unavailable();}
    finally{signal.removeEventListener('abort',abortRequest);}
    if(!current())return;
    if(!response.ok&&response.status!==304){
      if(response.status===401&&['DEVICE_REVOKED','DEVICE_AUTH_REQUIRED'].includes(data?.code)){
        closePreview();mobileAuthRequired(data.code);return;
      }
      if(response.status===409&&data?.resolve?.ambiguous){
        const selected=await chooseFile(data.resolve,signal);
        if(!current())return;
        if(selected)return openPreview(encodeURIComponent(selected.path),context,source,selected.path);
        closePreview();return;
      }
      showError(data?.error||'无法加载图片');return;
    }
    let path,name;
    try{
      path=decodeURIComponent(response.headers.get('X-Starport-File-Path')||'');
      name=decodeURIComponent(response.headers.get('X-Starport-File-Name')||'');
    }catch{showError('无法加载图片');return;}
    const etag=response.headers.get('ETag');
    if(response.status===304)blob=cached?.blob;
    if(!path||!name||!blob){showError('无法加载图片');return;}
    const record={path,name,mime:blob.type,size:blob.size,etag,blob};
    if(await show(record)&&current()&&(response.status!==304||path!==cached.path||selectedPath)){
      await offline?.saveImage({...record,refKey:replyKey&&response.headers.get('X-Starport-File-Source')==='reply'?replyKey:refKey});
    }
  }
  async function copyImage(image){
    globalThis.StarportMessageClipboard?.clear();
    try{
      if(!navigator.clipboard?.write||typeof ClipboardItem!=='function')throw new Error('Clipboard unavailable');
      const png=globalThis.StarportMessageClipboard?.pngBlob(image) || image.decode().then(()=>new Promise((resolve,reject)=>{
        const canvas=document.createElement('canvas');
        canvas.width=image.naturalWidth;
        canvas.height=image.naturalHeight;
        canvas.getContext('2d').drawImage(image,0,0);
        canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Image encoding failed')),'image/png');
      }));
      await Promise.all([png,navigator.clipboard.write([new ClipboardItem({'image/png':png})])]);
      toast('已复制');
    }catch{toast('复制失败');}
  }
  async function copyPath(path){
    const clipboard=globalThis.StarportMessageClipboard;
    clipboard?.clear();
    let copied=false;
    try{
      if(clipboard)copied=await clipboard.writeText(path);
      else{await navigator.clipboard.writeText(path);copied=true;}
    }catch{}
    toast(copied?'已复制':'复制失败');
  }
  async function resolvePath(reference, context){
    const result=await callFileAction('resolve',filePayload(reference,context));
    return result.ambiguous ? chooseFile(result) : result;
  }
  async function copyReferencePath(reference, context){
    try{
      const file=await resolvePath(reference,context);
      if(file)await copyPath(file.path);
    }catch(error){await reportFailure(error,reference);}
  }
  async function copyReferenceImage(reference, context){
    try{
      const file=await resolvePath(reference,context);
      if(!file)return;
      const image=new Image();
      image.src=imageUrl(encodeURIComponent(file.path),context.chatId);
      await copyImage(image);
    }catch(error){await reportFailure(error,reference);}
  }
  function nativeContext(event){
    const target=event.target instanceof Element ? event.target : event.target?.parentElement;
    if(!target)return false;
    if(target.isContentEditable||target.closest('input, textarea, select, a[href]:not(.local-file-link)'))return true;
    const selection=getSelection();
    if(!selection||selection.isCollapsed||!selection.rangeCount)return false;
    const range=selection.getRangeAt(0);
    if(!range.intersectsNode(target))return false;
    // Keyboard context menus can carry the focused element's coordinates.
    return event.button===-1||!(event.clientX||event.clientY)||[...range.getClientRects()].some(rect=>
      event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom);
  }
  function ensureMenu(){
    if(menu)return;
    menu=el('div',{class:'chat-actions-menu file-actions-menu sp-menu',role:'menu',hidden:true});
    document.addEventListener('pointerdown',event=>{
      if(!menu.hidden&&!menu.contains(event.target))closeMenu();
    });
    document.addEventListener('scroll',()=>closeMenu(),true);window.addEventListener('resize',()=>closeMenu());
    menu.onkeydown=event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);return;}
      if(event.key==='Tab'){closeMenu(true);return;}
      if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
      event.preventDefault();const buttons=[...menu.querySelectorAll('button:not(:disabled)')],i=buttons.indexOf(document.activeElement);
      buttons[event.key==='Home'?0:event.key==='End'?buttons.length-1:(i+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
    };
  }
  function contextMenu(node,event,{id,label,heading,actions,refresh=false}){
    ensureMenu();
    const restoreFocus=!refresh||menu.contains(document.activeElement);
    const focusedAction=refresh&&restoreFocus?document.activeElement.dataset.fileAction:null;
    if(!refresh){
      closeMenu();anchor=node;
      (node.closest('dialog[open]')||document.body).append(menu);
    }
    menu.id=id;
    menu.classList.toggle('file-actions-menu', id==='file-actions-menu');
    menu.setAttribute('aria-label',t(label));
    const buttons=actions.map(({label,action,disabled})=>{
      const button=el('button',{
        type:'button',role:'menuitem',text:t(label),disabled,
        onclick:()=>{closeMenu(true);action();}
      });
      button.dataset.fileAction=label;
      return button;
    });
    menu.replaceChildren(...[heading,...buttons].filter(Boolean));
    menu.hidden=false;
    const box=node.getBoundingClientRect();
    const pointer=event.clientX||event.clientY;
    const x=pointer?event.clientX:box.left,y=pointer?event.clientY:box.bottom;
    menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+'px';
    menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+'px';
    if(restoreFocus){
      const enabled=buttons.filter(button=>!button.disabled);
      (enabled.find(button=>button.dataset.fileAction===focusedAction)||enabled[0])?.focus({preventScroll:true});
    }
  }
  function showMenu(node,reference,context,image,event){
    context=withSource(node,context);
    const display=context.path|| (reference ? referencePath(reference).replace(/^\/([a-z]:)/i,'$1') : '');
    const folder=context.folder||folderSuffix.test(display);
    const name=display.split(/[\\/]/).filter(Boolean).pop()||display;
    const config={
      id:'file-actions-menu',
      label:reference?'文件操作':'图片',
      heading:display?el('div',{class:'file-menu-path',title:display},[
        el('strong',{text:name}),display!==name?el('small',{text:display}):null
      ]):null
    };
    const show=(isFolder,refresh=false)=>{
      const actions=[];
      const add=(label,action)=>actions.push({label,action});
      if(image)add('复制图片',()=>copyImage(image));
      if(reference){
        const copy=()=>context.path?copyPath(context.path):copyReferencePath(reference,context);
        if(isFolder){
          add('打开文件夹',()=>context.folder
            ? api('/folders/open','POST',{path:context.path}).catch(error=>toast(error.message))
            : perform(reference,context,'open'));
          add('复制路径',copy);
        }else{
          const imageLink=isImageReference(reference);
          const previewImage=isMobileChannel()&&imageLink&&!image;
          if(imageLink&&!image)add('复制图片',()=>copyReferenceImage(reference,context));
          if(previewImage)add('查看图片',()=>openPreview(reference,context,node));
          const tex=texLocation(reference,context);
          if(tex&&globalThis.StarportLatexDock?.canOpenReference?.(context.chatId)){
            add('用星港 TeX 编辑器打开',()=>openTex(tex,context));
            add('用系统默认程序打开',()=>perform(tex.reference,context,'open-tex-default'));
          }else{
            add(previewImage?'在电脑上打开':'打开',()=>tex
              ?perform(tex.reference,context,'open-tex-default',true)
              :perform(reference,context,'open'));
            add('打开方式',()=>perform(reference,context,'open-with'));
          }
          add('在文件夹中显示',()=>perform(reference,context,'reveal'));
          add('复制路径',copy);
          if(primaryAction(reference)==='run')add('运行文件',()=>perform(reference,context,'run'));
        }
      }
      contextMenu(node,event,{...config,actions,refresh});
    };
    show(folder);
    // A directory link need not have a trailing slash. Inspect the target without opening it.
    const revision=menuRevision;
    if(reference&&!context.path&&!folder){
      callFileAction('resolve',filePayload(reference,context)).then(result=>{
        if(result.directory&&revision===menuRevision&&node.isConnected)show(true,true);
      }).catch(()=>{});
    }
  }
  function bindMenu(node,reference,context={},image){
    node.setAttribute('aria-haspopup','menu');
    node.oncontextmenu=event=>{
      if(nativeContext(event)){closeMenu();return;}
      event.preventDefault();event.stopPropagation();showMenu(node,reference,context,image,event);
    };
    node.addEventListener('keydown',event=>{
      if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){
        if(nativeContext(event)){closeMenu();return;}
        event.preventDefault();showMenu(node,reference,context,image,event);
      }
    });
    return node;
  }
  function bind(node,reference,context={}){
    node.removeAttribute('target');node.removeAttribute('rel');node.setAttribute('href','#');node.setAttribute('role','button');
    node.classList.add('local-file-link');node.dataset.fileReference=reference;
    const action=primaryAction(reference),run=action==='run',previewImage=isMobileChannel()&&isImageReference(reference);
    const label=t(previewImage?'查看图片 {name}':run?'运行文件 {name}':'打开文件 {name}',{name:node.textContent||reference});
    node.title=reference+'\n'+(previewImage?label:t(run?'点击运行，右键查看更多操作':'点击打开，右键查看更多操作'));
    node.setAttribute('aria-label',label);
    let longPressAt=0;
    if(previewImage){
      node.classList.add('local-image-link');
      let timer,start;
      const cancel=()=>{clearTimeout(timer);start=null;};
      node.addEventListener('pointerdown',event=>{
        if(event.pointerType!=='touch'||!event.isPrimary)return;
        cancel();longPressAt=0;start={x:event.clientX,y:event.clientY};
        timer=setTimeout(()=>{
          if(!node.isConnected)return;
          showMenu(node,reference,context,null,{clientX:start.x,clientY:start.y});
          longPressAt=Date.now();cancel();
        },500);
      });
      node.addEventListener('pointermove',event=>{
        if(start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>10)cancel();
      });
      for(const name of ['pointerup','pointercancel','pointerleave','contextmenu'])node.addEventListener(name,cancel);
    }
    const activate=(offerLatex=false)=>{
      const tex=texLocation(reference,context),here=withSource(node,context);
      if(tex)return openTex(tex,here,offerLatex);
      return previewImage?openPreview(reference,here,node):perform(reference,here,action);
    };
    node.onclick=event=>{event.preventDefault();if(!longPressAt||!event.detail||Date.now()-longPressAt>800)return activate(event.button===0&&event.detail>0);};
    node.addEventListener('keydown',event=>{if(event.key===' '){event.preventDefault();activate();}});
    return bindMenu(node,reference,context);
  }
  function decorate(root,context={}){
    // Single inline-code file names are useful; commands and fenced code stay literal.
    for(const code of root.querySelectorAll('code')){
      if(code.closest('pre,a,.katex,.math-source')||!isReference(code.textContent))continue;
      if(/\s/.test(code.textContent)&&!/^file:\/\/\/|^[a-z]:[/\\]/i.test(code.textContent))continue;
      const link=el('a',{text:code.textContent});code.replaceChildren(bind(link,code.textContent,context));
    }
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),nodes=[];let node;
    while(node=walker.nextNode())if(!node.parentElement?.closest('a,pre,code,.katex,.math-source,script,style'))nodes.push(node);
    for(const textNode of nodes){
      const refs=plainReferences(textNode.data);if(!refs.length)continue;
      const fragment=document.createDocumentFragment();let start=0;
      for(const ref of refs){fragment.append(document.createTextNode(textNode.data.slice(start,ref.index)),bind(el('a',{text:ref.text}),ref.reference,context));start=ref.index+ref.text.length;}
      fragment.append(document.createTextNode(textNode.data.slice(start)));textNode.replaceWith(fragment);
    }
    return root;
  }
  document.addEventListener('contextmenu',event=>{
    if(!event.defaultPrevented&&!nativeContext(event))event.preventDefault();
  });
  return {isReference,plainReferences,bind,bindMenu,decorate,closeMenu,closePreview,copyPath,nativeContext,contextMenu};
})();
