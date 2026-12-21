'use strict';
const get=id=>document.getElementById(id);
const errors={
  invalid_code:'请完整粘贴刚从本机操作面板取得的配对码。',
  invalid_tab:'请在普通网页上打开扩展，等待页面加载完成。',
  web_busy:'上一个连接正在关闭，请稍后重试。',
  web_changed:'标签页已改变，请重新打开扩展。',
  web_disconnected:'连接失败。请确认本机服务在运行，配对码未过期且未被使用。',
  live_grant:'请先在电脑操作面板授权这个网页。仅控件模式不支持后台画面。',
  live_visible:'请先显示并选中已配对的标签页。',
  live_busy:'正在操作此页，请稍后再试。',
  live_failed:'开启画面失败，已停止本次连接。请重新配对。',
};
let tab,connected=false;
function limits(){
  get('limit').textContent=get('sameOrigin').checked?'授权范围包括本标签中同协议、域名和端口下的所有页面。跨站即断开。':'默认只连接当前页面，刷新或跳转即断开。';
}
get('sameOrigin').onchange=limits;
function frameOptions(){
  const enabled=get('frames').checked;
  get('deeper').hidden=!enabled;
  if(!enabled)get('nested').checked=false;
}
get('frames').onchange=frameOptions;
function hint(code){
  get('hint').hidden=!code;
  get('hint').textContent=code?errors[code]||errors.web_disconnected:'';
}
async function render(message){
  const state=await chrome.runtime.sendMessage(message).catch(()=>({error:'web_disconnected'}));
  if(!state||state.error){hint(state?.error||'web_disconnected');return;}
  connected=state.connected;
  const enabled=tab&&!tab.incognito&&tab.status==='complete'&&/^https?:\/\//.test(tab.url);
  document.body.toggleAttribute('data-connected',connected);
  get('status').textContent=connected?'已连接':enabled?'待配对':'无法连接';
  get('site').textContent=connected?state.origin:enabled?new URL(tab.url).origin:'';
  get('session').hidden=!connected;
  get('pair').hidden=connected||!enabled;
  if(connected){
    get('vision').hidden=!state.canShare;
    get('share').hidden=state.sharing||state.opening||tab?.id!==state.tabId;
    get('visionTitle').textContent=state.sharing?'后台画面已开启':state.opening?'正在开启画面':'后台画面（可选）';
    get('visionHelp').textContent=state.sharing?'可以最小化了。只共享已授权的标签页，不含声音。图片可能传给模型服务。断开即停止。':
      state.opening?'等图标显示 LIVE 后再最小化或切换标签。':
      tab?.id!==state.tabId?'回到已配对的页面可开启后台画面。':
      '在面板授权后开启。只共享已授权的标签页，不含声音。查看时会短暂显示校验色块，图片可能传给模型服务。等扩展显示 LIVE 再最小化。';
    get('code').value='';
    get('scope').textContent=(state.background?'切换标签页后仍只操作已选页面。':'切换同窗标签页会断开。')+
      (state.sameOrigin?'本标签内可同源换页，跨站会断开。':'刷新或跳转后需重新配对。')+(state.nested?'允许操作最多四层同源内嵌控件。':state.frames?'允许操作第一层同源内嵌控件。':'');
    get('frames').checked=false;
    frameOptions();
    get('sameOrigin').checked=false;
    limits();
    get('background').checked=false;
    const time=new Date(state.until).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
    get('timing').textContent=(state.sharing?'':'请在本机面板中确认授权。')+'连接将在 '+time+' 到期。';
  }
  hint(connected||enabled?null:'invalid_tab');
}
get('pair').addEventListener('submit',async e=>{
  e.preventDefault();
  const b=get('connect');
  b.disabled=true;
  try{await render({op:'connect',tabId:tab.id,url:tab.url,code:get('code').value.trim(),background:get('background').checked,frames:get('frames').checked,nested:get('nested').checked,sameOrigin:get('sameOrigin').checked});}
  finally{b.disabled=false;}
});
get('share').onclick=async()=>{
  const b=get('share');
  b.disabled=true;
  try{await render({op:'share',tabId:tab.id,url:tab.url});}
  finally{b.disabled=false;}
};
get('stop').onclick=async()=>{
  const b=get('stop');
  b.disabled=true;
  try{await render({op:'stop'});}
  finally{b.disabled=false;}
};
chrome.tabs.query({active:true,currentWindow:true}).then(async tabs=>{
  tab=tabs[0];
  await render({op:'state'});
  if(!connected&&!get('pair').hidden)get('code').focus();
  setInterval(()=>{if(connected&&!get('stop').disabled)void render({op:'state'});},1500);
});
