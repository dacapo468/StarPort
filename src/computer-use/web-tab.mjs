import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {driverError} from './maa-runtime.mjs';
import {openBrowserWindow} from './maa-driver.mjs';

export const extensionPath=fileURLToPath(new URL('./browser/',import.meta.url));
const secret=()=>randomBytes(24).toString('base64url');
const ensure=(ok,code='web_disconnected')=>{if(!ok)throw driverError(code);};
const errors=new Set(['drop_refused','invalid_control','action_unverified','invalid_coordinates','snapshot_failed','web_disconnected','invalid_parameters',
  'web_changed','web_view_changed','nonempty_document','invalid_write','write_unverified','background_failed',
  'browser_close_guard','browser_in_use','browser_unavailable','browser_tab_count','browser_restore_first','browser_unverified',
  'web_permission','web_at_limit','web_scroll_unverified','web_busy','authorization_revoked','text_changed','control_changed']);
const roles=new Set(['Button','Edit','Hyperlink','CheckBox','RadioButton','ComboBox','List','Text','Document','TreeItem','TabItem','ListItem','Slider','Row']);
function hostName(origin){
  try{
    if(typeof origin!=='string'||origin.length>220)return;
    const url=new URL(origin);
    if(['https:','http:'].includes(url.protocol)&&url.origin===origin)return url.origin;
  }catch{}
}
async function body(req,limit){
  const data=[];
  let total=0;
  for await(const part of req){
    ensure((total+=part.length)<=limit);
    data.push(part);
  }
  const parsed=JSON.parse(Buffer.concat(data).toString('utf8'));
  ensure(parsed&&typeof parsed==='object'&&!Array.isArray(parsed));
  return parsed;
}
const reply=(res,status,data={})=>{
  if(res.destroyed||res.writableEnded)return;
  res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(data));
};

// The listener exists only during an explicit local pairing or a connected tab. It has
// no route for submitting commands. Only the authorized gateway calls execute().
export function createWebTab({changed=()=>{},disconnected=()=>{},pairMs=120000,lifeMs=900000,timeoutMs=10000,openWindow=openBrowserWindow}={}){
  let session;
  function finish(s,notify=false){
    if(!s||session!==s)return;
    session=undefined;
    s.window?.close();
    clearTimeout(s.timer);clearTimeout(s.lost);
    s.waiter?.({stop:true});
    s.pending?.reject(driverError('web_disconnected'));
    s.server.close();
    s.server.closeAllConnections();
    if(notify&&s.authorized)disconnected(s.target);
    changed();
  }
  function touch(s){
    clearTimeout(s.lost);
    s.lost=setTimeout(()=>finish(s,true),30000);
    s.lost.unref();
  }
  function expire(s,ms){
    clearTimeout(s.timer);
    s.until=Date.now()+ms;
    s.timer=setTimeout(()=>finish(s,true),ms);
    s.timer.unref();
  }
  function deliver(s){
    if(s.pending&&!s.pending.issued&&s.waiter){
      const task=s.pending;
      task.issued=true;
      s.waiter({id:task.id,task:task.payload});
    }
  }
  async function handle(s,req,res){
    const ext=req.headers['x-background-extension'];
    ensure(session===s&&s.port&&Date.now()<s.until&&req.method==='POST'&&req.headers.host==='127.0.0.1:'+s.port&&
      /^[a-p]{32}$/.test(ext)&&req.headers.origin==='chrome-extension://'+ext&&
      req.headers['content-type']==='application/json'&&!req.headers['transfer-encoding']);
    if(req.url==='/pair'){
      const payload=await body(req,1024);
      const origin=hostName(payload.origin);
      ensure(session===s&&!s.target&&!s.pairing&&origin&&s.code&&payload.code===s.code&&s.until>Date.now());
      const needsWindow=payload.manageWindow===true||payload.closeWindow===true;
      if(payload.protocol===2&&payload.browserTools===true&&(payload.focusCheck===true||needsWindow)){
        const {state,w,h,popupWidth,popupHeight}=payload.bounds??{};
        ensure(['Chrome','Edge'].includes(payload.family)&&['normal','maximized','fullscreen'].includes(state)&&
          [w,h,popupWidth,popupHeight].every(v=>Number.isSafeInteger(v)&&v>0&&v<=65536));
        s.pairing=true;
        try{
          s.window=openWindow();
          const bound=await s.window.request({command:'bind',family:payload.family,state,w,h,popupWidth,popupHeight},9500);
          ensure(bound==='ok'&&session===s&&s.until>Date.now());
        }catch{
          s.window?.close();s.window=null;
          // Failure to bind a read-only focus probe cannot grant any window
          // actions. Older systems can still use the extension's own guard.
          if(needsWindow){reply(res,200,{error:'browser_unavailable'});return;}
          ensure(session===s&&s.until>Date.now());
        }finally{s.pairing=false;}
      }
      s.code=null;
      s.ext=ext;s.token=secret();
      // Never resolve browser windows by page title. Do not send tab ids, URLs or profile paths to agents.
      const id='web-'+secret();
      s.target={kind:'web',name:payload.family==='Edge'?'Edge':'Chrome',title:origin,
        protocol:payload.protocol===2?2:1,background:payload.protocol===2&&payload.background===true,
        ...payload.protocol===2&&payload.browserTools===true?{browserTools:true,manageWindow:payload.manageWindow===true,allowClose:payload.allowClose===true,closeWindow:payload.closeWindow===true}:{},
        ...payload.protocol===2&&payload.path===true?{path:true}:{},
        ...s.window&&payload.focusCheck===true?{focusCheck:true}:{},
        ...payload.protocol===2&&payload.browserTools===true&&payload.screenOnly===true?{screenOnly:true}:{},
        ...s.window&&payload.manageWindow===true&&payload.resizeOnRestore===true?{resizeOnRestore:true}:{},
        ...payload.protocol===2&&payload.scrollMetrics===true?{scrollMetrics:true}:{},
        ...payload.protocol===2&&payload.passages===true&&payload.textRange===true?{passages:true}:{},
        ...payload.protocol===2&&payload.pageRead===true&&payload.scrollMetrics===true?{pageRead:true}:{},
        ...payload.protocol===2&&payload.textRange===true?{textRange:true}:{},
        ...payload.protocol===2&&payload.cards===true?{cards:true}:{},
        ...payload.protocol===2&&payload.slider===true?{slider:true}:{},
        ...payload.protocol===2&&payload.tree===true?{tree:true}:{},
        ...payload.protocol===2&&payload.inlineText===true&&payload.patch===true?{inlineText:true}:{},
        ...payload.protocol===2&&payload.tableRows===true?{tableRows:true}:{},
        ...payload.protocol===2&&payload.indexedText===true?{indexedText:true}:{},
        ...payload.protocol===2&&payload.patch===true?{patch:true}:{},
        ...payload.protocol===2&&payload.frames===true?{frames:true}:{},
        ...payload.protocol===2&&payload.sameOrigin===true?{sameOrigin:true}:{},
        hwnd:id,pid:0,created:id,documentId:id,klass:'BrowserTab',x:0,y:0,w:0,h:0,enabled:true,owned:false,minimized:false};
      s.canShare=payload.live===true&&s.target.protocol===2;
      expire(s,lifeMs);touch(s);
      reply(res,200,{token:s.token,until:s.until,protocol:s.target.protocol,
        ...s.target.focusCheck?{focusCheck:true}:{},
        ...s.target.resizeOnRestore?{resizeOnRestore:true}:{},
        ...s.target.browserTools?{browserTools:true,manageWindow:s.target.manageWindow,allowClose:s.target.allowClose,closeWindow:s.target.closeWindow}:{},...s.canShare?{live:true}:{},...s.target.textRange?{textRange:true}:{},...s.target.passages?{passages:true}:{},...s.target.tableRows?{tableRows:true}:{},...s.target.inlineText?{inlineText:true}:{},...s.target.cards?{cards:true}:{},...s.target.frames?{frames:true}:{},...s.target.sameOrigin?{sameOrigin:true}:{}});changed();return;
    }
    ensure(s.target&&s.ext===ext&&req.headers.authorization==='Bearer '+s.token);
    const msg=await body(req,req.url==='/result'?13000000:256);
    ensure(session===s&&s.until>Date.now());
    touch(s);
    if(req.url==='/surface'){
      ensure(s.canShare);
      const ready=s.authorized===true&&s.allowImages===true&&!s.pending;
      if(ready&&msg.started===true)s.sharing=true;
      reply(res,200,{ready});
    }else if(req.url==='/poll'){
      if(s.waiter){reply(res,409);return;}
      const complete=data=>{
        if(s.waiter!==complete)return;
        s.waiter=null;clearTimeout(timer);reply(res,200,data);
      };
      const timer=setTimeout(()=>complete({wait:true}),10000);
      res.on('close',()=>{
        if(s.waiter===complete){clearTimeout(timer);s.waiter=null;}
      });
      s.waiter=complete;deliver(s);
    }else if(req.url==='/leave'){
      reply(res,200);if(!s.closing)finish(s,true);
    }else{
      const pending=s.pending;
      ensure(s.authorized&&pending?.issued&&pending.id===msg.id&&!pending.signal.aborted);
      pending.guard();
      if(req.url==='/check'){
        reply(res,200,{allowed:true});return;
      }
      if(req.url==='/focus'){
        const {state,w,h}=msg;
        ensure(s.window&&s.target.focusCheck&&!s.closing&&!pending.checkingFocus&&
          ['normal','maximized','fullscreen'].includes(state)&&
          [w,h].every(v=>Number.isSafeInteger(v)&&v>0&&v<=65536));
        pending.checkingFocus=true;
        try{
          const status=await s.window.request({command:'focus',state,w,h},900).catch(()=>'unknown');
          ensure(s===session&&pending===s.pending&&!pending.signal.aborted);
          pending.guard();
          reply(res,200,{focus:['foreground','background','inactive_desktop','web_view_changed'].includes(status)?status:'unknown'});
        }finally{pending.checkingFocus=false;}
        return;
      }
      if(req.url==='/closing'){
        // Keep the pending call alive across extension shutdown. The helper
        // can only observe the bound HWND disappearing, never close anything.
        ensure(s.window&&!s.closing&&s.target.closeWindow&&pending.payload.op==='browser'&&
          pending.payload.action==='close_window');
        s.closing=true;
        reply(res,200,{allowed:true});
        try{
          const status=await s.window.request({command:'removed'},4600);
          ensure(s===session&&pending===s.pending&&!pending.signal.aborted&&status==='ok');
          pending.guard();
          pending.resolve({confirmed:true,closed:'close_window'});
        }catch{pending.reject(driverError('browser_unverified'));}
        // Let the tool deliver its receipt before revoking the transport.
        setImmediate(()=>finish(s,true));
        return;
      }
      if(req.url==='/window'){
        const task=pending.payload;
        ensure(s.window&&s.target.manageWindow&&task.op==='browser'&&!pending.windowSent&&
          (['restore','maximize','minimize','resize'].includes(task.action)||
           task.action==='resize_on_restore'&&s.target.resizeOnRestore&&msg.state==='minimized'));
        const {state,w,h}=msg;
        const observed=pending.observedBrowser;
        ensure(observed&&!observed.focused&&!observed.pageFullscreen&&
          state===observed.windowState&&w===observed.width&&h===observed.height);
        const exitFull=state==='fullscreen'&&s.target.name==='Edge'&&task.action==='restore';
        ensure((exitFull||['normal','maximized','minimized'].includes(state))&&
          [w,h].every(n=>Number.isSafeInteger(n)&&n>0&&n<=65536));
        pending.windowSent=true;
        try{
          const result=await s.window.request({command:'window',action:task.action,state,w,h,
            width:task.width,height:task.height},3000);
          ensure(s===session&&s.pending===pending&&!pending.signal.aborted);
          pending.guard();
          pending.windowApplied=result==='ok';
          reply(res,200,result==='ok'?{applied:true}:{error:errors.has(result)?result:'browser_unverified'});
        }catch{reply(res,200,{error:'browser_unverified'});}
        return;
      }
      ensure(req.url==='/result');
      reply(res,200);
      if(s.closing)return;
      if(pending.payload.op==='browser'&&pending.payload.action==='close_window'&&msg.ok===true){
        pending.reject(driverError('browser_unverified'));return;
      }
      if(msg.ok===true&&pending.observedBrowser){
        const {action}=pending.payload,from=pending.observedBrowser.windowState;
        const native=action==='resize'||action==='resize_on_restore'||action==='minimize'&&from!=='minimized'||
          action==='maximize'&&from!=='maximized'||
          action==='restore'&&from!=='normal'&&(from!=='fullscreen'||s.target.name==='Edge');
        if(native&&!pending.windowApplied){pending.reject(driverError('browser_unverified'));return;}
      }
      if(msg.ok!==true){
        const code=errors.has(msg.error)?msg.error:'background_failed';
        pending.reject(driverError(code));
        if(['web_changed','web_disconnected','web_permission'].includes(code))finish(s,true);
      }else{
        // The extension may go away without sending /leave. Seal the
        // session now, then let the host deliver the final tool receipt.
        const closed=pending.payload.op==='browser'&&pending.payload.action==='close_tab'&&
          msg.result?.confirmed===true&&msg.result.closed==='close_tab';
        if(closed)s.closing=true;
        pending.resolve(msg.result);
        if(closed)setImmediate(()=>finish(s,true));
      }
    }
  }
  async function pair(owner){
    ensure(!session,'web_busy');
    const s=session={owner,code:secret()};
    const server=s.server=createServer({maxHeaderSize:4096,requestTimeout:12000,headersTimeout:5000},(req,res)=>{
      handle(s,req,res).catch(()=>reply(res,403));
    });
    server.maxConnections=8;
    server.on('error',()=>finish(s,true));
    await new Promise((resolve,reject)=>{
      server.once('error',()=>reject(driverError('web_disconnected')));
      server.listen(0,'127.0.0.1',resolve);
    });
    if(session!==s){server.close();throw driverError('web_disconnected');}
    server.unref();
    s.port=server.address().port;
    expire(s,pairMs);
    return {code:s.port+'.'+s.code,until:s.until,extensionPath};
  }
  function target(){
    if(session&&Date.now()>=session.until)finish(session,true);
    return session?.target;
  }
  function owns(chatId,binding){
    return session?.owner?.chatId===chatId&&session?.owner?.selectionKey===binding?.selectionKey;
  }
  async function execute(identity,payload,guard,signal,observedBrowser){
    const s=session;
    ensure(s?.authorized&&target()?.hwnd===identity.hwnd&&!signal.aborted);
    ensure(!s.pending&&!s.closing,'web_busy');
    guard();
    return new Promise((resolve,reject)=>{
      const interrupt=()=>finish(s,true);
      const extra=identity.browserTools&&payload.op==='drag'&&Number.isSafeInteger(payload.durationMs)?Math.min(10000,payload.durationMs):0;
      const timer=setTimeout(interrupt,timeoutMs+extra);
      const done=fn=>value=>{
        if(s.pending!==task)return;
        clearTimeout(timer);signal.removeEventListener('abort',interrupt);
        s.pending=null;
        fn(value);
      };
      const task=s.pending={id:secret(),payload,guard,signal,observedBrowser,resolve:done(resolve),reject:done(reject)};
      signal.addEventListener('abort',interrupt,{once:true});
      deliver(s);
    });
  }
  return {pair,target,owns,execute,
    state:()=>({connecting:!!session&&!session.target,connected:!!session?.target,until:session?.until,
      ...session?.target?.manageWindow?{manageWindow:true}:{},...session?.target?.allowClose?{allowClose:true}:{},
      ...session?.target?.closeWindow?{closeWindow:true}:{},
      ...session?.target?.frames?{frames:true}:{},...session?.target?.sameOrigin?{sameOrigin:true}:{}}),
    sharing:identity=>session?.target?.hwnd===identity.hwnd&&session?.sharing===true&&session?.allowImages===true,
    authorize(identity,binding){
      if(identity.kind==='web'){
        ensure(target()?.hwnd===identity.hwnd);
        session.allowImages=binding?.observation!=='controls';
        session.authorized=true;
      }else finish(session);
    },
    close(){finish(session);},
    disconnect(){finish(session,true);},
  };
}

// The extension can only supply bounded display strings. Do not forward
// DOM identifiers, cell contents from widgets, or opaque binding data.
export function tableContext(value,role){
  const {table,headings,values,column}=value||{};
  const field=s=>typeof s==='string'&&s.trim()&&s.length<=100&&s.isWellFormed()&&
    !/[\p{Cf}\p{Cc}\p{Zl}\p{Zp}]/u.test(s);
  if(!Number.isSafeInteger(table)||table<1||table>64||!Array.isArray(headings)||!Array.isArray(values)||
      headings.length<2||headings.length>12||headings.length!==values.length||
      ![...headings].every(field)||new Set(headings).size!==headings.length||
      ![...values].every(x=>x===null||field(x))||!values.some(Boolean))return;
  if(role==='Row'){
    if(column!==undefined)return;
  }else if(!['Button','Hyperlink','Edit','ComboBox','RadioButton','CheckBox','Slider'].includes(role)||
      !Number.isSafeInteger(column)||column<1||column>values.length)return;
  const fields=[...headings,...values.filter(Boolean)];
  const size=fields.reduce((n,v)=>n+v.length,0);
  if(size<=480)return {size,fields,data:{table,headings:[...headings],values:[...values],...column?{column}:{}}};
}

export function browserActions(target){
  if(target?.kind!=='web'||target.protocol!==2||!target.browserTools)return [];
  return ['zoom',...target.manageWindow?['minimize','restore','maximize','resize']:[],
    ...target.manageWindow&&target.resizeOnRestore?['resize_on_restore']:[],
    ...target.allowClose?['close_tab']:[],...target.closeWindow?['close_window']:[]];
}
export function browserRequest({action,percent,width,height},allowed){
  ensure(allowed.includes(action),'web_permission');
  if(action==='zoom'){
    ensure(Number.isSafeInteger(percent)&&percent>=25&&percent<=500&&width===undefined&&height===undefined,'invalid_parameters');
    return {action,percent};
  }
  ensure(percent===undefined,'invalid_parameters');
  if(action==='resize'||action==='resize_on_restore'){
    ensure(Number.isSafeInteger(width)&&width>=500&&width<=7680&&Number.isSafeInteger(height)&&height>=360&&height<=4320,'invalid_parameters');
    return {action,width,height};
  }
  ensure(width===undefined&&height===undefined,'invalid_parameters');
  return {action};
}
function decodeBrowser(value){
  const {windowState,focused,active,onlyTab,width,height,zoomPercent}=value??{};
  ensure(['normal','minimized','maximized','fullscreen'].includes(windowState)&&
    [focused,active,onlyTab].every(v=>typeof v==='boolean')&&
    [width,height,zoomPercent].every(v=>Number.isSafeInteger(v)&&v>0&&v<=65536),'browser_unverified');
  return {windowState,focused,active,onlyTab,width,height,zoomPercent,
    ...value.pageFullscreen===true?{pageFullscreen:true}:{},...value.tabCloseGuarded===true?{tabCloseGuarded:true}:{}};
}
function decodeView(value,target,withImage,sharing,scanMore,reader,passages,rowPage){
  ensure(value&&Array.isArray(value.items)&&value.items.length<=(scanMore?320:140)&&typeof value.snapshot==='string'&&
    /^[0-9a-f-]{36}$/.test(value.snapshot),'snapshot_failed');
  const tokens=new Set();
  let optionsLeft=240,passageBudget=3600,rowBudget=3600;
  ensure(passages?value.passages===true&&!value.png&&!value.surface&&value.items.length<=80:
    value.passages===undefined,'snapshot_failed');
  const elements=value.items.map(item=>{
    ensure(roles.has(item?.role)&&/^[0-9a-f-]{36}$/.test(item.key)&&!tokens.has(item.key),'snapshot_failed');
    tokens.add(item.key);
    if(passages){
      ensure(item.role==='Text'&&Object.keys(item).every(k=>['key','text','role','textRange'].includes(k))&&
        (item.textRange===undefined||item.textRange===true)&&typeof item.text==='string'&&item.text.trim()&&
        item.text.isWellFormed()&&item.text.length<=1800&&(passageBudget-=item.text.length)>=0&&
        !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(item.text),'snapshot_failed');
      return {role:'Text',label:'',enabled:true,is_password:false,is_read_only:true,element_token:item.key,
        actions:[],plain_value:item.text,passage:true,text_range:item.textRange===true};
    }
    const editable=item.role==='Edit'&&item.editable===true;
    const point=Number.isSafeInteger(item.x)&&Number.isSafeInteger(item.y)&&item.x>=0&&item.y>=0&&
      item.x<value.width&&item.y<value.height?[item.x,item.y]:undefined;
    const extras={};
    if(item.role==='Row'){
      ensure(target.tableRows&&rowPage?.role?.toLowerCase()==='row'&&scanMore&&item.label===''&&
        Object.keys(item).every(k=>['role','key','label','frame','rowContext'].includes(k)),'snapshot_failed');
    }
    if(item.rowContext!==undefined){
      const parsed=tableContext(item.rowContext,item.role);
      ensure(target.protocol===2&&target.tableRows&&rowPage&&parsed&&(rowBudget-=parsed.size)>=0,'snapshot_failed');
      extras.webRow=parsed.data;
    }
    if(item.frame!==undefined){
      ensure(target.frames&&Number.isInteger(item.frame)&&item.frame>=1&&item.frame<=8,'snapshot_failed');
      extras.webFrame=item.frame;
    }
    if(target.protocol===2){
      if(item.scrollDirections!==undefined){
        const dirs=item.scrollDirections;
        ensure((['List','Document'].includes(item.role)||target.scrollMetrics&&item.role==='Edit')&&Array.isArray(dirs)&&dirs.length<=4&&new Set(dirs).size===dirs.length&&
          dirs.every(d=>['up','down','left','right'].includes(d)),'snapshot_failed');
        extras.scrollDirections=dirs.slice();
      }
      if(item.verticalPercent!==undefined){
        ensure(target.scrollMetrics&&extras.scrollDirections&&Number.isFinite(item.verticalPercent)&&
          item.verticalPercent>=0&&item.verticalPercent<=100,'snapshot_failed');
        extras.verticalPercent=item.verticalPercent;
      }
      if(item.transfer!==undefined){
        ensure(target.cards&&!item.frame&&typeof item.label==='string'&&item.label.trim().length>0&&item.label.length<=120&&
          (item.transfer==='drag'&&item.role==='ListItem'||item.transfer==='drop'&&item.role==='List'),'snapshot_failed');
        extras.transfer=item.transfer;
      }
      if(item.format!==undefined){
        const form=item.format;
        ensure(item.role==='Edit'&&['number','date','time','month','week','datetime-local'].includes(form?.type),'snapshot_failed');
        extras.format={type:form.type};
        for(const field of ['min','max','step'])if(form[field]!==undefined){
          ensure(typeof form[field]==='string'&&(/^[0-9+.:TWeE-]{1,48}$/.test(form[field])||
            field==='step'&&form[field]==='any'),'snapshot_failed');
          extras.format[field]=form[field];
        }
      }
      if(item.role==='Edit'&&typeof item.text==='string'&&item.text.length<=1800)extras.plain_value=item.text;
      if(target.pageRead&&reader&&item.role==='Edit'&&item.canPage===true&&!item.format){
        extras.can_page=true;
        if(reader.readKey===item.key&&typeof item.pageValue==='string'&&item.pageValue.length<=65536)
          extras.page_value=item.pageValue;
      }
      if(item.patchOnly!==undefined){
        ensure(target.inlineText===true&&item.patchOnly===true&&!!extras.plain_value&&editable&&!item.format&&!item.canPage,'snapshot_failed');
        extras.patch_only=true;
      }
      if(item.textRange!==undefined){
        ensure(target.textRange===true&&item.textRange===true&&!!extras.plain_value&&!item.format,'snapshot_failed');
        extras.text_range=true;
      }
      if(Array.isArray(item.keys)&&item.keys.length<=12)extras.keys=item.keys;
      if(typeof item.state==='string'&&/^(?:checked|unchecked|mixed|selected|unselected|selected:-?\d{1,3})$/.test(item.state))extras.state=item.state;
      if(target.tree&&['Button','TreeItem'].includes(item.role)&&['expanded','collapsed'].includes(item.state))
        extras.state=item.state;
      if(item.role==='Slider'){
        const {min,max,value,step,base}=item.range??{};
        ensure(target.slider&&[min,max,value,step,base].every(n=>Number.isFinite(n)&&Math.abs(n)<=1e12)&&
          min<max&&value>=min&&value<=max&&step>=0,'snapshot_failed');
        Object.assign(extras,{provider:'HTML',range:[min,value,max],rangeStep:step,rangeBase:base});
      }
      if(item.role==='ComboBox'&&Array.isArray(item.options)){
        ensure(item.options.length<=100&&(optionsLeft-=item.options.length)>=0,'snapshot_failed');
        extras.options=item.options.map((option,i)=>{
          ensure(option.optionIndex===i&&typeof option.label==='string','snapshot_failed');
          return {optionIndex:i,label:option.label.slice(0,120),disabled:option.disabled===true,selected:option.selected===true};
        });
      }
    }
    const actions=extras.transfer==='drag'?['drag','drop']:extras.transfer==='drop'?['drop']:editable?['set_value']:
      extras.range?['range']:extras.state==='collapsed'?['expand']:extras.state==='expanded'?['collapse']:[];
    if(extras.scrollDirections?.some(d=>d==='up'||d==='down'))actions.push('scroll');
    if(extras.scrollDirections?.some(d=>d==='left'||d==='right'))actions.push('scroll_x');
    return {...extras,role:item.role,label:typeof item.label==='string'?item.label.slice(0,120):'',enabled:true,point,
      is_password:false,is_read_only:!editable,element_token:item.key,actions};
  });
  const width=value.width,height=value.height;
  ensure([width,height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=16384),'snapshot_failed');
  const inactive=target.background===true&&value.inactive===true;
  ensure(!value.inactive||inactive,'web_changed');
  const surface=sharing&&value.surface===true&&(inactive||value.minimized===true);
  const png=withImage&&(surface||!inactive&&!value.minimized)&&value.png;
  if(png)ensure(typeof png==='string'&&png.length<=12582912&&width*height<=10000000&&png.startsWith('iVBORw0KGgo'),'snapshot_failed');
  return {structuredContent:{pid:target.pid,window_id:target.hwnd,coordinate_frame:'window',client_only:true,
    ...target.browserTools&&value.browser?{browser:decodeBrowser(value.browser)}:{},
    elements,scan_limited:value.limited===true||scanMore&&value.scanMore!==true,web_surface:!!(surface&&png),web_snapshot:value.snapshot,inactive_tab:inactive,web_minimized:value.minimized===true,
    screenshot_composited:false,screenshot_width:width,screenshot_height:height,
    window_bounds:{x:0,y:0,width,height}},content:png?[{type:'image',mimeType:'image/png',data:png}]:[]};
}

// A browser page is its own authorization target. It never falls back to a native HWND.
export function withWebTab(native,web,{installed=()=>true}={}){
  return {
    async list(chatId,binding){
      const tab=web.target();
      if(tab&&web.owns(chatId,binding))return [tab];
      return installed()?native.native('list'):[];
    },
    native(command,args){
      if(command==='read'&&typeof args.hwnd==='string'){
        const tab=web.target();
        return Promise.resolve(tab?.hwnd===args.hwnd?tab:null);
      }
      return native.native(command,args);
    },
    onAuthorize(identity,chatId,binding){
      if(identity.kind==='web')ensure(web.owns(chatId,binding),'selection_expired');
      else ensure(installed(),'driver_unavailable');
      web.authorize(identity,binding);
    },
    onRevoke:()=>web.close(),
    warmup:(guard,target)=>target.kind==='web'?guard():native.warmup(guard),
    stop:()=>native.stop(),
    dispose(){web.close();return native.dispose();},
    async call(method,args,identity,guard,verify,signal){
      if(identity.kind!=='web')return native.call(method,args,identity,guard,verify,signal);
      await verify();guard();
      if(method==='get_window_state'){
        if(args.screenOnly===true&&identity.screenOnly){
          ensure(args.include_screenshot===true&&!args.scanMore&&!args.passages&&!args.fieldPage,'invalid_parameters');
          const frame=await web.execute(identity,{op:'inspect',image:true,screenOnly:true},guard,signal);
          ensure(Array.isArray(frame?.items)&&frame.items.length===0,'snapshot_failed');
          return decodeView(frame,identity,true,web.sharing?.(identity));
        }
        const scanMore=identity.protocol===2&&args.scanMore===true;
        const reader=identity.protocol===2&&identity.pageRead&&args.allowRead===true;
        const passages=args.passages===true;
        ensure(!passages||identity.protocol===2&&identity.passages&&identity.textRange&&args.allowRead===true&&
          !args.include_screenshot&&!scanMore&&!args.fieldPage,'invalid_control');
        const value=await web.execute(identity,{op:'inspect',...passages?{passages:true}:{},...reader?{pageRead:true}:{},image:args.include_screenshot===true,...identity.protocol===2&&identity.scrollMetrics?{scrollMetrics:true}:{},...scanMore?{scanMore}:{},
          ...identity.protocol===2&&args.allowRead?{allowRead:true}:{},
          ...scanMore&&args.allowRead&&args.fieldPage?{fieldPage:args.fieldPage}:{},
          ...identity.protocol===2&&args.allowEdit?{allowEdit:true}:{}},guard,signal);
        return decodeView(value,identity,args.include_screenshot,web.sharing?.(identity),scanMore,
          reader&&(scanMore&&args.fieldPage||{}),passages,
          identity.tableRows&&args.allowRead===true&&(scanMore&&args.fieldPage||{}));
      }
      if(method==='browser'){
        ensure(args.delivery_mode==='background'&&typeof args.webSnapshot==='string','invalid_parameters');
        const request=browserRequest(args,browserActions(identity));
        const before=decodeBrowser(args.observedBrowser);
        if(request.action==='resize_on_restore')ensure(before.windowState==='minimized','web_view_changed');
        const result=await web.execute(identity,{op:'browser',snapshot:args.webSnapshot,...request},guard,signal,before);
        const close=request.action.startsWith('close_');
        ensure(result?.confirmed===true&&(!close||result.closed===request.action),'browser_unverified');
        const browser=close?undefined:decodeBrowser(result.browser);
        if(!close){
          ensure(!browser.focused||request.action==='zoom'&&before.focused&&!browser.active,'browser_in_use');
          ensure(!browser.pageFullscreen&&browser.active===before.active,'web_view_changed');
          const expected={minimize:'minimized',maximize:'maximized',restore:'normal',resize:'normal',resize_on_restore:'minimized'};
          ensure(request.action==='zoom'?browser.zoomPercent===request.percent:browser.windowState===expected[request.action]&&
            (request.width===undefined||browser.width===request.width&&browser.height===request.height),'browser_unverified');
        }
        return {structuredContent:{delivery:{mode:'background'},effect:'confirmed',...close?{closed:request.action}:{browser}}};
      }
      ensure(['click','scroll','drag','set_value','press_key'].includes(method)&&args.delivery_mode==='background'&&
        typeof args.webSnapshot==='string','invalid_parameters');
      // An older extension would interpret a horizontal wheel as vertical.
      ensure(identity.protocol===2||(!args.editMode&&!args.axis&&!args.gesture&&args.optionIndex===undefined&&method!=='press_key'),'extension_update_required');
      const slider=method==='drag'&&args.rangeValue!==undefined;
      const selecting=args.selectText!==undefined;
      ensure(!selecting||identity.protocol===2&&identity.textRange===true&&method==='drag'&&args.element_token&&
        !slider&&args.drop_token===undefined&&!args.via&&args.allowRead===true&&typeof args.expected==='string'&&
        typeof args.selectText==='string'&&args.selectText.length>0,'invalid_control');
      ensure(!slider||identity.slider===true&&args.element_token&&Number.isFinite(args.rangeValue),'extension_update_required');
      if(args.drop_token!==undefined)ensure(identity.cards===true&&method==='drag'&&args.element_token&&
        typeof args.drop_token==='string'&&args.element_token!==args.drop_token&&!slider&&!args.via,'extension_update_required');
      const tree=['expand','collapse'].includes(args.gesture);
      ensure(!tree||identity.tree===true&&method==='click'&&args.element_token,'extension_update_required');
      ensure(!args.via||identity.path===true&&method==='drag','extension_update_required');
      ensure(args.editMode!=='patch'||identity.patch===true&&method==='set_value','extension_update_required');
      ensure(!args.editMode||args.allowEdit===true,'edit_not_authorized');
      if(args.matchAt!==undefined){
        ensure(identity.indexedText===true,'extension_update_required');
        ensure((selecting||args.editMode==='patch')&&Number.isSafeInteger(args.matchAt)&&args.matchAt>=0&&args.matchAt<1800,'invalid_parameters');
      }
      const result=await web.execute(identity,{op:method,snapshot:args.webSnapshot,key:args.element_token,
        ...args.drop_token?{toKey:args.drop_token}:{},rangeValue:args.rangeValue,gesture:args.gesture,optionIndex:args.optionIndex,pressKey:args.key,
        ...args.copy&&selecting&&identity.browserTools?{copy:true}:{},
        ...args.paste&&method==='set_value'&&identity.browserTools?{paste:true}:{},...selecting?{selectText:args.selectText}:{},axis:args.axis,editMode:args.editMode,expected:args.expected,match:args.match,matchAt:args.matchAt,
        x:args.x,y:args.y,toX:args.toX,toY:args.toY,durationMs:args.durationMs,via:args.via,steps:args.steps,value:args.value},guard,signal);
      ensure(result?.confirmed===true,method==='set_value'?'write_unverified':'background_failed');
      return {structuredContent:{delivery:{mode:'background'},effect:(method==='click'&&!tree&&args.optionIndex===undefined)||method==='drag'&&!slider&&!selecting||method==='press_key'?'sent':'confirmed'}};
    },
  };
}
