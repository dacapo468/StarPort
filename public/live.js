'use strict';
globalThis.StarportLive=(()=>{
  const terminal=message=>message&&['complete','error','interrupted'].includes(message.status);
  function orderedMessages(messages){
    const replies=new Map(),moved=new Set();
    for(const message of messages)if(message.role==='user'){
      const id=message.details?.guidance?.runId||message.details?.nativeQuestionReply?.runId;if(!id)continue;
      if(!replies.has(id))replies.set(id,[]);replies.get(id).push(message);
    }
    for(const message of messages)if(message.role==='assistant'&&terminal(message))for(const reply of replies.get(message.details?.runId)||[])moved.add(reply.id);
    return messages.flatMap(message=>moved.has(message.id)?[]:message.role==='assistant'&&terminal(message)?[...(replies.get(message.details?.runId)||[]),message]:[message]);
  }
  function preferMessage(current,incoming){
    if(!current||current.id!==incoming?.id)return incoming;
    if(terminal(current)&&!terminal(incoming))return current;
    if((current.details?.liveRevision||0)>(incoming.details?.liveRevision||0))return current;
    // The same reply sent again without its process log keeps the log this page already read.
    if(incoming.deferredTrace&&!current.deferredTrace&&(current.details?.liveRevision||0)===(incoming.details?.liveRevision||0)){
      incoming.details.activity=current.details?.activity||[];if(current.details?.tools)incoming.details.tools=current.details.tools;
      delete incoming.deferredTrace;
    }
    return incoming;
  }
  function mergeMessagePage(current, incoming, page) {
    if (!page || !incoming.length || !current.length) return { messages: incoming, page };
    const positions = new Map(current.map((row, index) => [row.id, index]));
    const overlap = incoming.findIndex(row => positions.has(row.id));
    if (overlap < 0) return { messages: incoming, page };
    // Incoming rows are contiguous and authoritative back to their cursor. Preserve
    // only the prefix that lies before that cursor.
    const prefixLength = Math.max(0, Math.min(page.olderCount, positions.get(incoming[overlap].id) - overlap));
    const messages = [...current.slice(0, prefixLength),
      ...incoming.map(row => preferMessage(current[positions.get(row.id)], row))];
    const olderCount = page.olderCount - prefixLength;
    return { messages, page: { ...page, olderCount, hasOlder: olderCount > 0, oldestId: messages[0].id } };
  }
  function mergeDeferredMessage(message, deferred) {
    const update = deferred?.get(message.id);
    if (!update) return message;
    deferred.delete(message.id);
    return preferMessage(message, update);
  }
  function prependMessagePage(current, incoming, deferred) {
    const existing = new Map(current.map(row => [row.id, row]));
    const ids = new Set();
    const older = [];
    for (const row of incoming) {
      if (ids.has(row.id)) continue;
      ids.add(row.id);
      const update = existing.get(row.id);
      older.push(mergeDeferredMessage(update ? preferMessage(row, update) : row, deferred));
    }
    return [...older, ...current.filter(row => !ids.has(row.id))];
  }
  function upsertWindowMessage(app, deferred, message, kind, awaitingPage = false) {
    if (!message?.id) return;
    const rows = app.chatMessages, page = app.chatMessagePage;
    const index = rows.findIndex(row => row.id === message.id);
    if (index >= 0) {
      rows[index] = preferMessage(rows[index], message);
      return;
    }
    if (kind === 'followed' || awaitingPage) return;
    const time = Date.parse(message.created);
    const oldest = Date.parse(rows[0]?.created);
    if (kind !== 'confirmed' && page.hasOlder && rows.length) {
      const dated = Number.isFinite(time) && Number.isFinite(oldest);
      const unknownHistory = !dated && (kind === 'input' || (!app.chatLiveRun && message.role === 'assistant'));
      if ((dated && time <= oldest) || unknownHistory) {
        deferred.set(message.id, preferMessage(deferred.get(message.id), message));
        return;
      }
    }
    const next = kind === 'confirmed' ? -1 : rows.findIndex(row => Date.parse(row.created) > time);
    rows.splice(next < 0 ? rows.length : next, 0, message);
    page.oldestId ||= rows[0]?.id ?? null;
    page.totalCount = (page.olderCount || 0) + rows.length;
  }
  function rememberWindowMessage(updates, message, kind) {
    if (!updates || !message?.id) return;
    const rows = updates.messages ||= new Map();
    const previous = rows.get(message.id);
    const keepKind = previous && (kind === 'followed' || previous.kind === 'confirmed');
    rows.set(message.id, {
      message: preferMessage(previous?.message, message),
      kind: keepKind ? previous.kind : kind,
    });
  }
  function replayWindowMessages(app, deferred, updates) {
    for (const { message, kind } of updates.messages?.values() || []) upsertWindowMessage(app, deferred, message, kind);
  }
  function messageAnchor(box, rows) {
    const top = box.getBoundingClientRect().top;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top) return { row, top: rect.top };
    }
    const row = rows[0];
    return row ? { row, top: row.getBoundingClientRect().top } : null;
  }
  function restoreMessageAnchor(box, anchor, onScroll, onFinish) {
    if (!anchor?.row.isConnected) return;
    let top = box.scrollTop;
    const restore = () => {
      box.scrollTo({ top: top + anchor.row.getBoundingClientRect().top - anchor.top, behavior: 'instant' });
      top = box.scrollTop;
      onScroll(top);
    };
    restore();
    // Incoming rows can switch from their intrinsic placeholder to real layout
    // after the first scroll. Correct those size changes before the next paint.
    const observer = new ResizeObserver(() => {
      if (!anchor.row.isConnected || box.scrollTop !== top) { finish(); return; }
      restore();
    });
    let frame;
    const finish = () => {
      if (frame === undefined) return;
      cancelAnimationFrame(frame);
      frame = undefined;
      observer.disconnect();
      onFinish?.();
    };
    let framesLeft = 3;
    const settle = () => {
      if (--framesLeft) frame = requestAnimationFrame(settle);
      else finish();
    };
    const root = anchor.row.parentElement;
    for (const row of root.children) {
      if (row === anchor.row) break;
      observer.observe(row, { box: 'border-box' });
    }
    frame = requestAnimationFrame(settle);
    return finish;
  }
  function stickToBottom(box, { targets = [box], stableFrames = 6, maxMs = 1800, onScroll, onFinish } = {}) {
    const tolerance = 1.5;
    const bottom = () => Math.max(0, box.scrollHeight - box.clientHeight);
    const fonts = globalThis.document?.fonts;
    let lastTop, lastHeight, lastClient, frame, timer;
    let stable = 0, active = true;
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : undefined;
    const listeners = [
      ['scroll', checkUserScroll],
      ['load', sync], ['error', sync],
      ['wheel', event => { if (event.deltaY < 0) finish('user'); }],
      ['touchmove', () => finish('user')],
      ['keydown', event => { if (['PageUp', 'Home', 'ArrowUp'].includes(event.key)) finish('user'); }],
    ];

    function finish(reason) {
      if (!active) return;
      active = false;
      observer?.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      for (const [type, handler] of listeners) box.removeEventListener?.(type, handler, true);
      box.classList?.remove('sticking-bottom');
      onFinish?.(reason);
    }
    function recordTop() {
      lastTop = box.scrollTop;
      onScroll?.(lastTop);
    }
    function checkUserScroll() {
      if (!active || Math.abs(box.scrollTop - lastTop) <= tolerance) return;
      // When content shrinks, the browser clamps scrollTop to the new maximum.
      if (Math.abs(box.scrollTop - bottom()) <= tolerance) recordTop();
      else finish('user');
    }
    function scrollToBottom() {
      const top = bottom();
      if (typeof box.scrollTo === 'function') box.scrollTo({ top, behavior: 'instant' });
      else box.scrollTop = top;
      lastHeight = box.scrollHeight;
      lastClient = box.clientHeight;
      recordTop();
    }
    function sync() {
      checkUserScroll();
      if (!active) return false;
      if (box.scrollHeight === lastHeight && box.clientHeight === lastClient &&
          bottom() - box.scrollTop <= tolerance) return true;
      stable = 0;
      scrollToBottom();
      return false;
    }
    function settle() {
      const unchanged = sync();
      if (!active) return;
      const pendingImages = Array.from(box.querySelectorAll?.('img') || [])
        .some(img => !img.complete || img.hasAttribute?.('data-preview-pending'));
      if (!unchanged || box.clientHeight <= 0 || pendingImages || fonts?.status === 'loading') stable = 0;
      else if (++stable >= stableFrames) { finish('settled'); return; }
      frame = requestAnimationFrame(settle);
    }

    const cancel = () => finish('cancelled');
    cancel.sync = sync;
    box.classList?.add('sticking-bottom');
    scrollToBottom();
    for (const [type, handler] of listeners) box.addEventListener?.(type, handler, { capture: true, passive: true });
    for (const target of typeof targets === 'function' ? targets() : targets) observer?.observe(target);
    if (fonts?.status === 'loading') fonts.ready.then(sync, () => {});
    frame = requestAnimationFrame(settle);
    timer = setTimeout(() => finish('timeout'), maxMs);
    return cancel;
  }
  // A push about a running reply carries what changed since the push before (src/live-patch.mjs).
  // Rows it does not name stay the same objects, so the page redraws only the rows that changed.
  // Returns the updated reply, the same one when it is already newer, or null when this copy is
  // older than the push's starting point and the reply has to be read again.
  function applyPatch(message,patch){
    const revision=message?.details?.liveRevision;
    if(!message||!patch||message.id!==patch.id||message.deferredTrace||!Number.isFinite(revision)||revision<patch.base)return null;
    if(revision>=patch.revision)return message;
    const content=message.content||'';
    if(patch.content&&patch.content.at>content.length)return null;
    const details={...message.details,...patch.details};
    for(const key of patch.unset||[])delete details[key];
    for(const [name,list] of Object.entries(patch.lists||{})){
      const before=message.details[name]||[];let rows;
      if(list.ids){
        const byId=new Map(before.map(row=>[row.id,row]));for(const row of list.rows)byId.set(row.id,row);
        rows=list.ids.map(id=>byId.get(id));if(rows.some(row=>!row))return null;
      }else{
        const at=new Map(before.map((row,index)=>[row.id,index]));rows=before.slice();
        for(const row of list.rows){const index=at.get(row.id);if(index===undefined){at.set(row.id,rows.length);rows.push(row);}else rows[index]=row;}
      }
      if(rows.length!==list.n)return null;
      details[name]=rows;
    }
    return {...message,...patch.fields,content:patch.content?content.slice(0,patch.content.at)+patch.content.text:content,details};
  }
  function mergeChatStatus(current,incoming){
    if(!current)return incoming;
    const next={...current,...incoming};
    const older=(incoming.last_assistant_sequence??0)<(current.last_assistant_sequence??0);
    const regressed=incoming.last_assistant_id===current.last_assistant_id&&current.last_assistant_status==='complete'&&incoming.last_assistant_status==='running';
    if(older||regressed)for(const key of ['last_assistant_id','last_assistant_sequence','last_assistant_status'])next[key]=current[key];
    if(older)for(const key of ['updated','sort_order'])next[key]=current[key];
    if((incoming.read_revision??0)<(current.read_revision??0))for(const key of ['read_message_id','read_revision'])next[key]=current[key];
    if(next.last_assistant_id!==undefined)next.unread=next.last_assistant_status==='complete'&&next.last_assistant_id!==next.read_message_id;
    return next;
  }
  function applyUpdate(state,data){
    const sidebarRuns=()=>JSON.stringify([state.active||[],state.asking||[],state.awaitingApproval||[]]);
    const previousActive=sidebarRuns(),previousRun=state.run?.id;let currentChanged=false,chatChanged=false,sidebarChanged=false,providersChanged=false;
    for(const provider of state.providers||[]){
      const incoming=data.providerVerifications?.[provider.id];
      if(!incoming||provider.runtimeId&&provider.runtimeId!==incoming.fingerprint)continue;
      const incomingDate=Date.parse(incoming.date)||0,currentDate=Date.parse(provider.verification?.date)||0;
      if(incomingDate<currentDate||incomingDate===currentDate&&(incoming.revision||0)<(provider.verification?.revision||0))continue;
      if(JSON.stringify(provider.verification)!==JSON.stringify(incoming)){provider.verification=incoming;providersChanged=true;}
    }
    if(data.chatId===state.chat?.id&&Array.isArray(data.queue)&&Number.isSafeInteger(data.queueVersion)&&data.queueVersion>=(state.queueVersion??-1)){
      const queuePaused=data.queuePaused??data.queue.some(row=>row.state==='held');
      const queuePauseReason=queuePaused?data.queuePauseReason??null:null;
      currentChanged=JSON.stringify(state.queue)!==JSON.stringify(data.queue)||state.queuePaused!==queuePaused||state.queuePauseReason!==queuePauseReason;
      Object.assign(state,{queue:data.queue,queueVersion:data.queueVersion,queuePaused,queuePauseReason});
    }
    let patched=false,resync=false,windowResync=false;
    for(const message of [...data.inputs||[],...data.followed||[]]){
      const change=applyUpdate(state,{chatId:data.chatId,message});
      currentChanged||=change.currentChanged;resync||=change.resync;windowResync||=Boolean(change.windowResync);
    }
    const current=data.chatId===state.chat?.id;
    // A push this page cannot apply leaves its copy as it is until the reply is read again.
    if(current&&data.patch){
      const at=state.messages.findIndex(row=>row.id===data.patch.id),next=at<0?null:applyPatch(state.messages[at],data.patch);
      if(!next)resync=true;
      patched=!!next&&next!==state.messages[at];
      data={...data,message:patched?next:undefined};
    }
    const index=current&&data.message?state.messages.findIndex(row=>row.id===data.message.id):-1;
    const selected=index<0?data.message:preferMessage(state.messages[index],data.message);
    // A late packet from a finished run cannot restore its old running state.
    if(current&&data.message&&selected!==data.message)return {currentChanged,chatChanged:false,activeChanged:false,providersChanged,resync,windowResync};
    // Run cards are not the runner's replies: one added below a running reply (a companion called
    // mid-turn) must not make that reply's own packets look stale.
    const latestIndex=current?state.messages.findLastIndex(row=>row.role==='assistant'&&!row.details?.workflowRun):-1;
    const triggerOf=row=>row?.role==='assistant'?(row.details?.workflowRun?.userMessageId||row.details?.userMessageId||null):null;
    const linkedIndex=current&&index<0&&selected?.role==='user'&&!selected.details?.guidance&&!selected.details?.nativeQuestionReply
      ?state.messages.findIndex(row=>triggerOf(row)===selected.id):-1;
    const pastBoundary=current&&index<0&&data.message&&state.messagePage?.hasOlder&&state.messages.length;
    const incomingTime=Date.parse(data.message?.created),oldestTime=Date.parse(state.messages[0]?.created);
    const linkedInside=linkedIndex>0||(linkedIndex===0&&!pastBoundary);
    const linkedBeforePage=linkedIndex===0&&pastBoundary&&!(incomingTime>oldestTime);
    const outsideWindow=!linkedInside&&(linkedBeforePage||pastBoundary&&incomingTime<oldestTime);
    const boundaryTie=!linkedInside&&!linkedBeforePage&&pastBoundary&&incomingTime===oldestTime;
    if(boundaryTie){resync=true;windowResync=true;}
    if(outsideWindow){
      const deferred=state.deferredMessages||=new Map();
      deferred.set(selected.id,preferMessage(deferred.get(selected.id),selected));
    }
    // An @ round's card can precede its attended reply and still own the turn status.
    const turnCard=data.message?.details?.workflowRun&&data.message.id===data.chat?.last_assistant_id;
    const olderRun=current&&data.runId&&state.run&&data.runId!==state.run.id&&!data.run;
    const olderMessage=current&&data.message&&!turnCard&&(index>=0&&index<latestIndex||
      index<0&&latestIndex>=0&&incomingTime<Date.parse(state.messages[latestIndex].created));
    const older=outsideWindow||boundaryTie||olderRun||olderMessage;
    if(current&&data.message){
      if(index>=0){currentChanged=patched||JSON.stringify(state.messages[index])!==JSON.stringify(selected)||currentChanged;state.messages[index]=selected;}
      else if(linkedInside){state.messages.splice(linkedIndex,0,selected);currentChanged=true;}
      else if(!older){
        const triggerId=triggerOf(selected);
        if(triggerId&&(!state.messagePage?.hasOlder||state.messages.length>0)&&!state.messages.some(row=>row.id===triggerId))resync=true;
        state.messages.push(selected);currentChanged=true;
      }
    }
    if(older)return {currentChanged,chatChanged:false,activeChanged:false,providersChanged,resync,windowResync};
    const previousChat=state.chats?.find(chat=>chat.id===data.chat?.id);
    if(previousChat&&data.chat&&((data.chat.last_assistant_sequence??0)<(previousChat.last_assistant_sequence??0)||data.chat.last_assistant_id===previousChat.last_assistant_id&&previousChat.last_assistant_status==='complete'&&data.chat.last_assistant_status==='running'))return {currentChanged,chatChanged:false,activeChanged:false,providersChanged,resync,windowResync};
    for(const incoming of [...data.chatStatuses||[],...data.chat?[data.chat]:[]]){
      const index=state.chats?.findIndex(chat=>chat.id===incoming.id)??-1;
      if(index>=0){const merged=mergeChatStatus(state.chats[index],incoming);sidebarChanged=JSON.stringify(merged)!==JSON.stringify(state.chats[index])||sidebarChanged;state.chats[index]=merged;}
      if(incoming.id===state.chat?.id){const merged=mergeChatStatus(state.chat,incoming);chatChanged=JSON.stringify(merged)!==JSON.stringify(state.chat)||chatChanged;state.chat=merged;}
    }
    if(Array.isArray(data.active))state.active=[...data.active];
    else if(data.chatId&&Object.hasOwn(data,'run')){const active=new Set(state.active||[]);data.run?active.add(data.chatId):active.delete(data.chatId);state.active=[...active];}
    for(const [key,question] of [['asking',true],['awaitingApproval',false]]){
      if(Array.isArray(data[key]))state[key]=[...data[key]];
      else if(data.chatId&&Object.hasOwn(data,'run')){
        const waiting=new Set(state[key]||[]);
        if(data.run?.approvals?.some(request=>(request.kind==='question')===question))waiting.add(data.chatId);
        else waiting.delete(data.chatId);
        state[key]=[...waiting];
      }
    }
    if(current){
      if(Object.hasOwn(data,'run')){currentChanged=JSON.stringify(state.run)!==JSON.stringify(data.run)||currentChanged;state.run=data.run;}
      if(Object.hasOwn(data,'context')){currentChanged=JSON.stringify(state.context)!==JSON.stringify(data.context)||currentChanged;state.context=data.context;}
    }
    return {currentChanged,chatChanged,sidebarChanged,providersChanged,resync,windowResync,runChanged:previousRun!==state.run?.id,activeChanged:previousActive!==sidebarRuns()};
  }
  function create({state,api,surface,viewRevision,onChange,onConnection,onSync,onProbe,onAuth,onDraft,onRefresh,onError=()=>{},events,createEvents,heartbeatTimeout=35000,reconnectTimeout=18000,now=Date.now,setTimeout:later=globalThis.setTimeout,clearTimeout:cancel=globalThis.clearTimeout,document:doc=globalThis.document,window:win=globalThis.window,interval=5000,setInterval:setTimer=globalThis.setInterval,clearInterval:clearTimer=globalThis.clearInterval}){
    // whole: a push could not be applied, so the next read asks for the whole running reply.
    let revision=0,pending=null,needsSync=true,closed=false,whole=false;
    let source,watchdog,retryTimer,attemptTimer,attempt=0,wait,epoch=0;
    let connectionState='offline', reason='starting', heartbeatGap=null, lastHeartbeat=0, started=null;
    let finished=null, streamOpened=false;
    const diagnostic=()=>({state:connectionState,reason,heartbeatGap,reconnectMs:started===null?0:(finished??now())-started,attempt});
    function transition(value, why) {
      connectionState=value;reason=why;
      if(value!=='reconnecting'&&started!==null&&finished===null)finished=now();
      if(createEvents)onConnection?.(value==='connected',diagnostic());
    }
    function settle(ok, why) {
      const current=wait;
      wait=null;
      if(current)cancel?.(current.deadline);
      current?.resolve({ok,reason:why});
    }
    function classify(error) {
      if(error?.code==='DEVICE_REVOKED'||error?.code==='DEVICE_AUTH_REQUIRED')return 'revoked';
      if(error?.timeout||error?.name==='TimeoutError'||error?.status===504)return 'timeout';
      if(error?.status>=500)return 'server';
      return 'unreachable';
    }
    const online=()=>win?.navigator?.onLine!==false;
    const running=()=>(state.messages||[]).filter(message=>message.role==='assistant'&&message.status==='running');
    const receive=data=>{
      if(closed)return;
      const requests=globalThis.StarportWorkRequests;
      if(data.queueActionClientId)requests?.retireQueued?.(data.chatId,data.queueActionClientId);
      for(const message of [data.message,...data.inputs||[],...data.followed||[]])
        requests?.retireRevisedQueueMessage?.(message);
      const change=applyUpdate(state,data);
      if(change.currentChanged||change.chatChanged||change.sidebarChanged||change.activeChanged||change.providersChanged||change.windowResync)revision++;
      onChange?.({...change,terminal:change.currentChanged&&!state.run});
      if(change.windowResync)onRefresh?.({chatId:data.chatId,windowResync:true});
      else if(change.resync){needsSync=true;whole=true;Promise.resolve().then(reconcile);}
    };
    let historyRevision=0;
    async function reconcile(){
      if(closed||(createEvents&&!online()))return;if(pending)return pending;
      const chatId=state.chat?.id||null,view=viewRevision(),version=revision,history=historyRevision;
      // Every reply still shown as running is read back, not only the latest: a run card above the
      // current companion's answer would otherwise stay "working" after a dropped stream until F5.
      const follow=chatId?running().map(message=>message.id).slice(-20):[];
      // The running reply this page holds is sent back only as what changed since.
      const held=chatId?running().filter(message=>!message.details?.workflowRun&&!message.deferredTrace&&Number.isFinite(message.details?.liveRevision)).at(-1):null;
      const have=held&&!whole?'&have='+encodeURIComponent(held.id+':'+held.details.liveRevision):'';
      pending=(async()=>{
        try{
          const query=chatId?'?chatId='+encodeURIComponent(chatId)+(follow.length?'&follow='+follow.map(encodeURIComponent).join(','):'')+have:'';
          const workbench=surface==='workbench'&&(!chatId||state.chat.project_bound&&!state.chat.options?.desk);
          const data=await api('/live'+query+(workbench?(query?'&':'?')+'surface=workbench':''));
          if(closed)return;
          if(history!==historyRevision||view!==viewRevision()||chatId!==(state.chat?.id||null)){needsSync=true;return;}
          if(data.message)whole=false;
          // Pushes arrived meanwhile, so the rest may be older than what they said. The reply itself
          // is still taken when newer than this page's copy, which pushes alone cannot bring up to date.
          if(version!==revision){needsSync=true;if(data.message&&chatId)receive({chatId,message:data.message});return;}
          receive(data);needsSync=false;return true;
        }catch(error){needsSync=true;onError(error);return {error};}
        finally{pending=null;}
      })();return pending;
    }
    function disconnect(){
      cancel?.(watchdog);cancel?.(retryTimer);cancel?.(attemptTimer);
      const previous=source;source=null;previous?.close();
    }
    function failed(why, probe=false){
      if(closed||!createEvents)return;
      disconnect();
      needsSync=true;
      const current=++epoch;
      transition('offline',why);
      if(!probe||!wait){settle(false,why);scheduleRetry();return;}
      const manual=wait;
      // EventSource hides HTTP status. Check an authenticated lightweight endpoint.
      Promise.resolve().then(()=>onProbe?.()).then(()=>finish(why),error=>finish(classify(error)));
      function finish(result) {
        if(epoch!==current||wait!==manual||closed)return;
        transition('offline',result);
        settle(false,result);
        scheduleRetry();
      }
    }
    function scheduleRetry(){
      if(online())retryTimer=later(()=>reconnect(false),Math.min(1000*2**attempt++,15000));
    }
    function arm(){
      if(!createEvents)return;
      cancel(watchdog);
      watchdog=later(()=>failed('heartbeat'),heartbeatTimeout);
    }
    function attach(stream){
      source=stream;
      const handle=fn=>event=>{
        if(closed||source!==stream)return;
        arm();fn?.(event);
      };
      stream.onopen=handle(async()=>{
        streamOpened=true;
        needsSync=true;
        if(createEvents&&onSync){
          try {
            await onSync({current:()=>!closed&&source===stream});
            if(closed||source!==stream)return;
            attempt=0;
            cancel?.(attemptTimer);
            transition('connected',null);
            settle(true,null);
          } catch(error) {
            const failure=classify(error);
            if(!closed&&source===stream)failed(failure==='revoked'?'revoked':failure==='timeout'?'sync-timeout':'sync');
            return;
          }
        }else{
          attempt=0;
          if(createEvents){cancel?.(attemptTimer);transition('connected',null);settle(true,null);}
          else onConnection?.(true);
          reconcile();
        }
        globalThis.StarportUserProfile?.refresh();globalThis.StarportWorkflows?.receive({reason:'reconnect'});
        globalThis.StarportRuntime?.refresh();globalThis.StarportPluginSlots?.refresh();globalThis.StarportWorkshop?.refresh();
        void globalThis.StarportWorldPlayerSkins?.reloadWorkshopPlayerSkins?.();
        // Pictures that became ready while disconnected are only announced once.
        void globalThis.StarportAgentsRoom?.refreshWorldMeta?.();
      });
      stream.onerror=()=>{
        if(closed||source!==stream)return;
        if(createEvents)failed(online()?'unreachable':'network',online());
        else {onConnection?.(false);needsSync=true;}
      };
      stream.addEventListener('heartbeat',handle(()=>{
        const time=now();
        if(lastHeartbeat)heartbeatGap=time-lastHeartbeat;
        lastHeartbeat=time;
      }));
      stream.addEventListener('draft',handle(event=>{try{onDraft?.(JSON.parse(event.data));}catch(error){onError(error);}}));
      stream.addEventListener('mobile-auth',handle(event=>{try{onAuth?.(JSON.parse(event.data).code);}catch(error){onError(error);}}));
      // Packets about other chats include companions' desks, whose turns show in run cards.
      stream.addEventListener('message',handle(event=>{
        let data;try{data=JSON.parse(event.data);receive(data);}catch(error){needsSync=true;onError(error);return;}
        if((data?.message||data?.patch)&&data.chatId&&data.chatId!==state.chat?.id)try{globalThis.StarportWorkflows?.deskMessage?.(data.chatId,data.message,data.patch);}catch{}
      }));
      stream.addEventListener('refresh',handle(event=>{let data={};try{data=JSON.parse(event.data||'{}')||{};}catch{}
        if(data.truncated&&data.chatId===state.chat?.id){historyRevision++;revision++;}
        onRefresh?.(data);}));
      stream.addEventListener('intimacy',handle(event=>{try{globalThis.StarportWorkflows?.receiveBond(JSON.parse(event.data));}catch(error){onError(error);}}));
      stream.addEventListener('workflows',handle(event=>{try{globalThis.StarportWorkflows?.receive(JSON.parse(event.data));}catch(error){onError(error);}}));
      stream.addEventListener('main-model-fallback',handle(event=>{
        try {
          const { kind } = JSON.parse(event.data);
          if (typeof toast !== 'function') return;
          if (kind === 'summarizer') toast('本次后台整理使用当前对话的伙伴。可在「设置 → 上下文」指定专用模型。');
        } catch(error) { onError(error); }
      }));
      stream.addEventListener('user-profile',handle(event=>globalThis.StarportUserProfile?.receive(JSON.parse(event.data))));
      stream.addEventListener('memory-sync',handle(event=>{try{globalThis.StarportMemorySync?.receive(JSON.parse(event.data));}catch(error){onError(error);}}));
      stream.addEventListener('runtime',handle(event=>{try{globalThis.StarportRuntime?.receive(JSON.parse(event.data));}catch(error){onError(error);}}));
      stream.addEventListener('plugins',handle(event=>{try{globalThis.StarportPluginSlots?.receive(JSON.parse(event.data));}catch(error){onError(error);}}));
      stream.addEventListener('workshop',handle(event=>{
        try{
          const packet=JSON.parse(event.data);
          globalThis.StarportWorkshop?.receive(packet);
          if(packet.id==='voice-input'&&['install','update','remove'].includes(packet.action))globalThis.StarportVoiceSettings?.pluginChanged?.();
          void Promise.resolve(globalThis.StarportAgentsRoom?.refreshWorkshopArt?.(packet)).catch(onError);
          if(packet.item?.type==='player')void globalThis.StarportWorldPlayerSkins?.reloadWorkshopPlayerSkins?.();
        }catch(error){onError(error);}
      }));
      stream.addEventListener('plugin-event',handle(event=>{try{globalThis.StarportPluginSlots?.dispatchEvent(JSON.parse(event.data));}catch(error){onError(error);}}));
      for(const type of ['notification','notifications','notification-open','mobile-auth','mobile-devices'])stream.addEventListener(type,handle());
      arm();
    }
    function reconnect(reset=true, manual=false){
      if(closed)return Promise.resolve({ok:false,reason:connectionState==='revoked'?'revoked':'unreachable'});
      if(!createEvents){needsSync=true;return reconcile();}
      if(wait&&manual)return wait.promise;
      const next={};
      if(manual){
        next.promise=new Promise(resolve=>{next.resolve=resolve;});
        wait=next;
        next.deadline=later(()=>{
          if(wait===next)failed(streamOpened?'sync-timeout':'timeout');
        },reconnectTimeout);
      }
      disconnect();
      epoch++;
      if(reset)attempt=0;
      if(!online()){failed('network');return next.promise;}
      started=now();finished=null;streamOpened=false;lastHeartbeat=0;
      transition('reconnecting',reason);
      try {
        attach(createEvents());
        if(onSync)attemptTimer=later(()=>failed(streamOpened?'sync-timeout':'timeout'),reconnectTimeout);
      } catch { failed('unreachable'); }
      return wait?.promise ?? next.promise;
    }
    if(events||!createEvents)attach(events||new EventSource('/api/events'));
    else reconnect();
    const resume=()=>{if(!doc?.hidden){if(createEvents)reconnect();else reconcile();}};
    const focus=()=>{if(!doc?.hidden)reconcile();};
    const offline=()=>failed('network');
    doc?.addEventListener('visibilitychange',resume);win?.addEventListener('pageshow',resume);win?.addEventListener('focus',focus);
    if(createEvents){win?.addEventListener('online',reconnect);win?.addEventListener('offline',offline);}
    const timer=setTimer(()=>{if(!doc?.hidden&&(needsSync||state.run||state.queue?.length||state.active?.length||state.messages?.at(-1)?.status==='running'||running().length))reconcile();},interval);
    return {receive,reconcile,reconnect,diagnostic,get revision(){return revision;},revoke(){
      transition('revoked','revoked');
      this.close();
    },close(){
      closed=true;settle(false,connectionState==='revoked'?'revoked':'unreachable');clearTimer(timer);disconnect();doc?.removeEventListener('visibilitychange',resume);
      win?.removeEventListener('pageshow',resume);win?.removeEventListener('focus',focus);
      if(createEvents){win?.removeEventListener('online',reconnect);win?.removeEventListener('offline',offline);}
    }};
  }
  return {create,applyUpdate,applyPatch,preferMessage,orderedMessages,mergeChatStatus,mergeMessagePage,
    mergeDeferredMessage,prependMessagePage,upsertWindowMessage,rememberWindowMessage,replayWindowMessages,
    messageAnchor,restoreMessageAnchor,stickToBottom};
})();
