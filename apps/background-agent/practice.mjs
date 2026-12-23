// Interactive local acceptance check. Exercise the exact public stdio tool
// surface. Model calls require a separate explicit --ollama run.
import {version} from './version.mjs';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createInterface} from 'node:readline/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {startPractice} from './main.mjs';

export function practiceDocuments({parallel=false}={}){
  const id=randomBytes(12).toString('hex');
  const load=name=>readFileSync(new URL(name,import.meta.url),'utf8').replaceAll('__PRACTICE_ID__',id).replaceAll('__VERSION__',version);
  const page=load('practice.html').replace('__PARALLEL__',parallel?'yes':'no');
  const front=parallel?load('parallel.html'):null;
  return {id,page,front};
}

export async function practicePage({parallel=false}={}){
  const {id,page,front}=practiceDocuments({parallel});
  const route='/'+randomBytes(14).toString('hex')+'/';
  const server=createServer({requestTimeout:3500,headersTimeout:3000,keepAliveTimeout:1200,maxHeaderSize:8192},(req,res)=>{
    const content=req.url===route?page:req.url===route+'front'?front:null;
    const allowed=req.method==='GET'&&content&&req.headers.host==='localhost:'+server.address()?.port&&
      !req.headers['content-length']&&!req.headers['transfer-encoding']&&
      (!req.headers['sec-fetch-site']||['none','same-origin'].includes(req.headers['sec-fetch-site']));
    res.writeHead(allowed?200:404,{
      'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
      'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Connection':'close',
    });
    res.end(allowed?content:'');
  });
  server.maxConnections=8;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  const close=()=>{server.close();server.closeAllConnections();};
  return {id,port,url:'http://localhost:'+port+route,close};
}

const steps=[
  ['输入','write_text','草稿标题',{text:'星港 0042'}],
  ['选择','click','存放位置',{optionIndex:1}],
  ['点击','click','盖章',{}],
  ['按键','press_key','回车确认',{key:'Enter'}],
  ['滚动','scroll','滚动列表',{steps:-2}],
  ['拖动','drag','端点 A',{}],
];
const fail=message=>{throw Object.assign(new Error('Practice stopped'),{publicMessage:message});};
function one(observation,label,role='Button'){
  const matches=observation.controls.filter(c=>c.label===label&&c.role===role);
  if(matches.length!==1)fail('找不到唯一的练习控件。请增大练习窗口，或缩小页面比例，重新开始。');
  return matches[0];
}
export async function exercise(call,id,report,{parallel=false}={}){
  async function tool(kind,args){
    const r=await call('computer_'+kind,args);
    if(r.isError){
      const code=r.structuredContent?.summary?.errorCode;
      if(code==='authorization_required')fail('尚未授权本次练习页。请按说明完成配对和授权后再开始。');
      fail('操作未完成。请核对网页和面板状态。已发出的动作不会自动重试。');
    }
    return r.structuredContent?.observation;
  }
  async function inspect(done){
    const obs=await tool('inspect',{});
    const stamp='练习-'+id+'-'+'1'.repeat(done)+'0'.repeat(steps.length-done);
    if(!obs?.page||!obs.snapshot||!Array.isArray(obs.controls)||
      obs.controls.filter(c=>c.role==='Text'&&c.label===stamp).length!==1)
      fail('未收到本次练习页的预期回执。请检查是否为刚打开的页面，以及上一步的实际结果。');
    if(parallel&&(!obs.inactiveTab||obs.browser?.active!==false||!obs.via||
      !(obs.dragLimits?.durationMs>=9000&&obs.dragLimits.via>=64)))
      fail('并行练习需要新版扩展和同窗前台页。请勾选允许切换标签，保留后台练习页并切到前台练习页。');
    return obs;
  }
  let obs=await inspect(0);
  const modes=new Set();
  const mark=()=>modes.add(obs.minimized?'窗口最小化':obs.inactiveTab?'标签页未激活':'普通窗口');
  mark();
  for(const [i,[title,op,label,args]] of steps.entries()){
    const role=op==='write_text'?'Edit':op==='scroll'?'List':args.optionIndex!==undefined?'ComboBox':'Button';
    const target=one(obs,label,role);
    if(!target.token)fail('练习控件已变化。');
    let payload={token:target.token,...args};
    if(op==='write_text'&&!target.editable)fail('标题框需要保持空白。');
    if(args.optionIndex!==undefined&&!target.options?.some(o=>o.optionIndex===1&&o.label==='本机草稿'&&!o.disabled))
      fail('选项已变化。');
    if(op==='drag'){
      const end=one(obs,'端点 B');
      if(!target.point||!end.point)fail('无法定位拖动端点。');
      payload={snapshot:obs.snapshot,x:target.point[0],y:target.point[1],toX:end.point[0],toY:end.point[1],durationMs:520};
      if(parallel){
        const {x,y,toX,toY}=payload;
        if(toY-y<110)fail('练习页显示不全，请放大窗口后重开练习。');
        payload.durationMs=9000;
        payload.via=Array.from({length:64},(_,i)=>{
          const f=(i+1)/65;
          return {x:Math.round(x+(toX-x)*f+Math.min(32,(toY-y)*.18)*Math.sin(4*Math.PI*f)),
            y:Math.round(y+(toY-y)*f)};
        });
      }
    }
    await tool(op,payload);
    obs=await inspect(i+1);
    mark();
    report((i+1)+' / '+steps.length+'   '+title+'已回读');
  }
  return [...modes];
}

async function demo(pageOnly,model,parallel=false){
  const page=await practicePage({parallel});
  let client,reader,finished=false;
  const lifetime=new AbortController();
  const expire=setTimeout(()=>lifetime.abort(),900000);
  const cancel=()=>lifetime.abort();
  process.once('SIGINT',cancel);
  try{
    console.log('\nQuietUse   /   本机练习\n');
    let infer,agent;
    if(model!==undefined){
      console.log('本次练习使用本机 Ollama 模型 '+model+'。只处理练习页控件与任务文字，不传截图。');
      agent=await import('./practice.ollama.mjs');
      infer=await agent.localModel(model,lifetime.signal);
    }
    console.log('请在 Edge 或 Chrome 的新窗口中打开以下网址。\n');
    console.log(page.url);
    console.log('\n练习页仅在本机提供，15 分钟后关闭服务。按 Ctrl+C 可提前结束。');
    if(pageOnly){
      console.log('使用自己的 MCP 客户端连接练习页，按页面说明操作。');
      await once(lifetime.signal,'abort');
      return;
    }
    console.log('\n1. 在操作面板点「连接 Edge / Chrome」。首次使用请按面板提示加载扩展。');
    if(parallel){
      console.log('2. 在练习页打开扩展，勾选「切到其他标签页后，仍允许操作此页」，输入配对码连接。');
      console.log('3. 在面板核对本机练习站点后授权。默认逐次确认，想连续打字可以仅为本次练习选择自动批准。');
      console.log('4. 点击练习页的「打开前台练习页」，保留两个标签。回到这里按回车，5 秒内切回前台练习页。\n');
    }else{
      console.log('2. 在练习页打开扩展，输入配对码。在面板核对本机站点并授权。');
      console.log('3. 保持练习页为当前标签，遮住或最小化浏览器窗口，再回到这里。');
      console.log('   练习只操作本页。默认每一步都要在面板上允许一次。\n');
    }
    client=new Client({name:'Windows 本机练习',version});
    const transport=new StdioClientTransport({command:process.execPath,
      args:[fileURLToPath(import.meta.url),'--local-server',String(page.port)],stderr:'ignore',
      env:{LOCALAPPDATA:process.env.LOCALAPPDATA,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,
        USERPROFILE:process.env.USERPROFILE,TEMP:process.env.TEMP,TMP:process.env.TMP,PATH:process.env.PATH,ComSpec:process.env.ComSpec}});
    client.onclose=()=>{if(!finished)cancel();};
    await client.connect(transport,{signal:lifetime.signal});
    reader=createInterface({input:process.stdin,output:process.stdout});
    reader.on('SIGINT',cancel);
    await reader.question(parallel?'按回车开始并行练习。\n':'授权并放好窗口后，按回车开始六步练习。\n',{signal:lifetime.signal});
    reader.close();
    if(parallel)console.log('请切回前台练习页，边打字边移动鼠标。5 秒后开始后台操作。');
    await delay(parallel?5000:400,undefined,{signal:lifetime.signal});
    const tool=(name,args)=>client.callTool({name,arguments:args},undefined,{signal:lifetime.signal,timeout:60000});
    const log=msg=>console.log(msg);
    const modes=infer?await agent.modelExercise(tool,page.id,log,infer,(await client.listTools()).tools)
      :await exercise(tool,page.id,log,{parallel});
    console.log('\n后台六步全部通过。查看时的状态为「'+modes.join('、')+'」。'+
      (parallel?'是否同时操作，请在前台练习页核对。':'可回到页面核对结果。'));
  }finally{
    finished=true;
    clearTimeout(expire);
    reader?.close();
    page.close();
    process.off('SIGINT',cancel);
    if(client)await client.close().catch(()=>{});
  }
}
if(import.meta.main){
  try{
    if(process.argv[2]==='--local-server'){
      await startPractice(process.argv[3]);
    }else if(process.argv[2]==='--ollama')await demo(false,process.argv[3]||'qwen3.5:4b');
    else await demo(process.argv[2]==='--page-only',undefined,process.argv[2]==='--parallel');
  }catch(e){
    console.error(e?.publicMessage||'本机练习已停止。请核对面板和页面状态，重新打开练习。');
    process.exitCode=1;
  }
}
