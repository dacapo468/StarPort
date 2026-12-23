// This file only runs in Start.cmd's disposable practice pages.
// No key events, text or mouse positions are sent to the local service.
(()=>{
  'use strict';
  const en=location.hash==='#en';
  const tr=(zh,english)=>en?english:zh;
  const byId=id=>document.getElementById(id);
  const front=!!byId('pad');
  const home='../#'+(en?'en':'zh');
  const connect=tr('在本机面板复制配对码，打开扩展，勾选允许切换标签，再连接此页。','Copy the code from the Windows panel. Open the extension, enable background tabs and connect this page.');
  const text={
    pairing:connect,
    waiting:tr('请查看本机授权面板。若配对码已过期，请重新连接。','Check the Windows panel. Select Connect if your code expired.'),
    allowSwitch:tr('未允许切换标签。请在扩展断开，再重新配对并勾选第一项。','Disconnect in the extension and pair again with the first checkbox enabled.'),
    confirm:tr('已连接。请在本机面板核对地址并授权六步练习。','Connected. Check the address on the Windows panel and approve the six steps.'),
    wrongPage:tr('请在扩展中断开连接，回到这一个练习页，重新配对。','Disconnect in the extension. Pair only this practice page.'),
    ready:tr('已授权。请保持此页打开。','Authorized. Keep this tab open.'),
    running:tr('请留在前台练习页，后台正在操作。','Stay in the typing tab while the exercise runs.'),
    closing:tr('正在断开…','Disconnecting…'),
    done:tr('六步均已回读。','All six steps verified.'),
    failed:tr('六步练习未完成。请检查切换标签权限、网页缩放和窗口大小，再重新练习。','Stopped before step six was verified. Check tab switching, zoom and window size, then start a fresh trial.'),
    stopped:tr('本次练习已停止。','Practice stopped.'),
    offline:tr('本机向导已退出。重新打开 Start.cmd 即可再试。','Local guide closed. Reopen Start.cmd to try again.'),
  };
  const exit=document.createElement('a');
  exit.textContent=tr('回到向导','Back to guide');exit.href=home;
  const nav=document.createElement('div');
  nav.style.cssText='display:flex;align-items:center;flex-wrap:wrap;gap:14px;font-size:14px;margin:14px 0';
  const status=document.createElement('span');
  status.setAttribute('role','status');status.id='result';
  nav.append(status,exit);
  document.querySelector('main').append(nav);
  const button=document.createElement('button');
  let submitted=false;
  if(front){
    byId('note').textContent=tr('点击开始，随后在下面打字并移动鼠标。绿线移动时保持本页在前台。','Start, then type and move the mouse as the green line moves. Stay on this tab.');
    button.id='run';button.type='button';button.disabled=true;
    button.textContent=tr('开始并行练习','Start practice');
    button.style.cssText='border:none;background:#086a53;color:white;font:600 15px "Segoe UI","Microsoft YaHei UI",sans-serif;cursor:pointer;border-radius:9px;padding:12px 20px';
    byId('note').before(button);
    button.onclick=async()=>{
      if(submitted||document.hidden||!document.hasFocus())return;
      submitted=true;
      button.hidden=true;
      byId('pad').focus();
      byId('note').textContent=tr('现在可以打字。请在绿线移动时继续输入并移动鼠标。','Type here. Keep typing and moving the mouse while the green line moves.');
      try{
        const r=await fetch('run',{method:'POST',headers:{'X-Local-Demo':'1'}});
        if(!r.ok)status.textContent=tr('无法开始，请回到向导重新练习。','Could not start. Return to the guide.');
      }catch{status.textContent=text.offline;}
    };
  }
  let last;
  async function update(){
    let phase;
    try{
      const r=await fetch('state');
      phase=r.status===404?'stopped':(await r.json()).phase;
    }catch{phase='offline';}
    const complete=['done','failed','stopped','idle','offline'].includes(phase);
    if(phase!==last){
      last=phase;
      if(front){
        button.disabled=phase!=='ready';
        if(complete)button.hidden=true;
        if(complete||phase==='running')status.textContent=text[phase]||text.stopped;
        if(complete&&phase!=='done'&&byId('moves').textContent==='0'){
          byId('stage').textContent=tr('练习已停止','Practice stopped');
          byId('note').textContent=text[phase]||text.stopped;
        }
      }else{
        const step=byId('guide');
        step.textContent=text[phase]||text.stopped;
        if(phase==='ready'){
          const link=document.createElement('a');
          link.id='openFront';link.target='_blank';link.rel='noopener';
          link.href='front#'+(en?'en':'zh');
          link.textContent=tr('打开前台练习页','Open typing tab');step.append(' ',link);
        }
      }
      exit.hidden=!complete||phase==='offline';
    }
    if(!complete)setTimeout(update,450);
  }
  if(!front)byId('guide').textContent=connect;
  update();
})();
