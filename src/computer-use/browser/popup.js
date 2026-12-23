'use strict';
const get=id=>document.getElementById(id);
let en=false;
try{en=localStorage.getItem('language')==='en';}catch{}
const t=(zh,english)=>en?english:zh;
const messages={
  invalid_code:'Paste the entire code from the Windows panel.',
  invalid_tab:'Open this extension on an ordinary web page in a regular window.',
  loading:'Waiting for this page to finish loading…',
  web_busy:'Previous connection closing. Try again shortly.',
  web_changed:'The page changed. Reopen the extension on the intended tab.',
  browser_unavailable:'Cannot identify the window. Keep this popup open when pairing, or pair again without window permissions.',
  web_disconnected:'Check that the local service is running. Use a fresh code from its panel.',
  live_grant:'Approve this page on the Windows panel first. Controls-only mode cannot share images.',
  live_visible:'Return to the paired tab and make it visible first.',
  live_busy:'This tab is busy. Please try again shortly.',
  live_failed:'Could not share the tab. Disconnected, please pair again.',
};
const errors={
  loading:'正在等待页面加载，完成后会自动显示配对入口。',
  invalid_code:'请完整粘贴刚从本机操作面板取得的配对码。',
  invalid_tab:'请在普通网页上打开扩展，等待页面加载完成。',
  web_busy:'上一个连接正在关闭，请稍后重试。',
  web_changed:'标签页已改变，请重新打开扩展。',
  browser_unavailable:'未能验证此窗口。请保持扩展弹窗打开，或取消调整和关闭窗口的选项后重新配对。',
  web_disconnected:'连接失败。请确认本机服务在运行，配对码未过期且未被使用。',
  live_grant:'请先在电脑操作面板授权这个网页。仅控件模式不支持后台画面。',
  live_visible:'请先显示并选中已配对的标签页。',
  live_busy:'正在操作此页，请稍后再试。',
  live_failed:'开启画面失败，已停止本次连接。请重新配对。',
};
let tab,connected=false,busy=false,refreshing=false,lastState,blocked=false,pending=false,sequence=0;
const labels=[...document.querySelectorAll('[data-en]')].map(el=>[el,el.textContent]);
function translate(){
  document.documentElement.lang=en?'en':'zh-CN';
  for(const [el,zh] of labels)el.textContent=t(zh,el.dataset.en);
  get('lang').textContent=t('EN','中文');
  get('lang').title=t('English','简体中文');
  get('code').placeholder=t('粘贴本机配对码','Paste the code from your panel');
  limits();extra();
  if(lastState)paint(lastState);
}
get('lang').onclick=()=>{
  en=!en;
  try{localStorage.setItem('language',en?'en':'zh');}catch{}
  translate();
};
function extra(){
  const count=get('more').querySelectorAll('input:checked').length;
  get('extra').textContent=count?t('已允许 '+count+' 项',count+' enabled'):t('全部关闭','All off');
}
get('more').addEventListener('change',extra);
function reset(){
  get('pair').reset();
  get('code').value='';
  get('more').open=false;
  limits();frameOptions();extra();
}
function limits(){
  get('limit').textContent=get('sameOrigin').checked?
    t('同协议、域名和端口下的所有页面，跨站即断开。','All pages with the same protocol, host and port. Crossing origins disconnects.') :
    t('仅此页，刷新或跳转即断开。','This page only. Reloading or navigating disconnects.');
}
get('sameOrigin').onchange=limits;
function frameOptions(){
  const enabled=get('frames').checked;
  get('deeper').hidden=!enabled;
  if(!enabled)get('nested').checked=false;
  extra();
}
get('frames').onchange=frameOptions;
function hint(code){
  get('hint').hidden=!code;
  const words=en?messages:errors;
  get('hint').textContent=code?words[code]||words.web_disconnected:'';
}
function paint(state){
  lastState=state;
  connected=state.connected;
  const valid=!blocked&&tab&&!tab.incognito&&/^https?:\/\//.test(tab.url);
  pending=!!valid&&(tab.status!=='complete'||!!tab.pendingUrl);
  const enabled=valid&&!pending;
  document.body.toggleAttribute('data-connected',connected);
  get('status').textContent=connected?t('已连接','Paired'):enabled?t('待配对','Ready'):pending?t('加载中','Loading'):t('无法连接','Unavailable');
  get('site').textContent=connected?state.origin:valid?new URL(tab.url).origin:'';
  get('session').hidden=!connected;
  get('pair').hidden=connected||!enabled;
  if(connected){
    reset();
    get('vision').hidden=!state.canShare;
    get('share').hidden=state.sharing||state.opening||tab?.id!==state.tabId;
    get('visionTitle').textContent=state.sharing?t('后台画面已开启','Live view on'):state.opening?t('正在开启画面','Starting…'):t('后台画面（可选）','Live view (optional)');
    get('visionHelp').textContent=state.sharing?
      t('可以最小化了。只共享此标签，无声音。图片可能传给模型服务。断开即停止。','You can minimize now. Only this tab is shared, without audio. Images may reach the model provider. Disconnect to stop.') :
      state.opening?t('等图标显示 LIVE 再最小化或切换标签。','Wait for LIVE before minimizing or switching tabs.') :
      tab?.id!==state.tabId?t('回到已配对的页面可开启后台画面。','Return to the paired tab to enable live view.') :
      t('授权后开启，只共享此标签，无声音。查看时会短暂显示校验色块。图片可能传给模型服务。等图标显示 LIVE 再最小化。','After approval, share this tab without audio. A small verification marker appears briefly. Images may reach the model provider. Wait for LIVE before minimizing.');
    const scopes=[
      state.background?t('切换后仍只操作已选页面。','Switching tabs keeps this page paired.') :t('切换标签即断开。','Switching tabs disconnects.'),
      state.sameOrigin?t('允许同源换页。','Same-origin navigation allowed.') :t('刷新或跳转即断开。','Reloading or navigating disconnects.'),
      state.nested?t('允许四层同源内嵌页面。','Up to four same-origin frame levels.') :state.frames?t('允许第一层同源内嵌页面。','First-level same-origin frames.'):'',
      state.focusCheck?t('已连接 Windows 焦点核对。','Windows focus check active.') :t('仅由浏览器判断焦点。','Browser focus check only.'),
    ];
    if(state.manageWindow)scopes.push(t('允许调整所在窗口。','May adjust this window.'));
    if(state.allowClose)scopes.push(t('可关闭此标签。','May close this tab.'));
    if(state.closeWindow)scopes.push(t('仅剩此页时可关闭窗口。','May close the window when this is its only tab.'));
    get('scope').textContent=scopes.filter(Boolean).join(t('',' '));
    const time=new Date(state.until).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
    get('timing').textContent=(state.sharing?'':t('请在本机面板确认授权。','Confirm on the Windows panel. '))+t('连接将在 '+time+' 到期。','Expires at '+time+'.');
  }
  hint(connected||enabled?null:blocked?'web_changed':pending?'loading':'invalid_tab');
}
async function render(message){
  const id=++sequence;
  const state=await chrome.runtime.sendMessage(message).catch(()=>null);
  if(sequence!==id)return;
  if(!state||state.error){hint(state?.error||'web_disconnected');return;}
  paint(state);
}
async function refresh(){
  if(busy||refreshing)return;
  refreshing=true;
  const id=sequence;
  try{
    const [now]=await chrome.tabs.query({active:true,currentWindow:true});
    if(busy||id!==sequence)return;
    // Do not transfer a code or checked permissions to a new page.
    if(tab&&(!now||tab.id!==now.id||tab.windowId!==now.windowId||tab.url!==now.url)){
      blocked=true;
      reset();
    }
    const inputHidden=get('pair').hidden;
    tab=now;
    await render({op:'state'});
    if(!get('pair').hidden&&inputHidden)get('code').focus();
  }catch{hint('web_disconnected');}
  finally{refreshing=false;}
}
get('pair').addEventListener('submit',async e=>{
  e.preventDefault();
  if(busy||blocked||pending||!tab||get('pair').hidden)return;
  busy=true;
  get('connect').disabled=true;
  try{
    await render({op:'connect',tabId:tab.id,url:tab.url,code:get('code').value.trim(),background:get('background').checked,
      popupWidth:innerWidth,popupHeight:innerHeight,manageWindow:get('manageWindow').checked,allowClose:get('allowClose').checked,closeWindow:get('closeWindow').checked,
      frames:get('frames').checked,nested:get('nested').checked,sameOrigin:get('sameOrigin').checked});
  }finally{busy=false;get('connect').disabled=false;}
});
for(const op of ['share','stop']){
  get(op).onclick=async()=>{
    // A disconnect takes precedence over the status timer and live-view startup.
    if(busy&&op!=='stop')return;
    busy=true;get(op).disabled=true;
    try{await render(op==='share'?{op,tabId:tab.id,url:tab.url}:{op});}
    finally{get(op).disabled=false;busy=get('stop').disabled||get('share').disabled;}
  };
}
translate();
void refresh();
// A just-opened tab may still have pending subresources. Refresh its status,
// but never carry pairing settings across a navigation.
setInterval(()=>{if(pending||connected)void refresh();},1000);
chrome.tabs.onUpdated?.addListener((id,change)=>{
  if(tab?.id!==id||connected||!('url' in change||change.status==='loading'))return;
  if(!pending||change.url&&change.url!==tab.url){
    blocked=true;reset();paint({connected:false});
  }
});
