// One local walkthrough. The web page can request a pairing panel or the
// pre-set exercise. It cannot grant access, read the code, or send tool calls.
import {createServer as http} from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {clientConfig,codexConfig,launchPanel} from './main.mjs';
import {createServer} from './server.mjs';
import {createOperator} from './operator.mjs';
import {practiceDocuments,exercise} from './practice.mjs';
import {extensionPath} from '../../src/computer-use/web-tab.mjs';
import {allowedWindows,powershell} from '../../src/computer-use/maa-runtime.mjs';
import {version} from './version.mjs';

const asset=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const configs=()=>Object.fromEntries(Object.entries({
  forms:{formsOnly:true},general:{},controls:{controlsOnly:true},ocr:{localOCR:true},
}).map(([mode,opts])=>[mode,{json:JSON.stringify(clientConfig(opts),null,2),toml:codexConfig(opts)}]));

export function prerequisites(){
  const ext=JSON.parse(readFileSync(join(extensionPath,'manifest.json'),'utf8'));
  const checks={
    platform:process.platform==='win32'&&process.arch==='x64',
    runtime:parseInt(process.versions.node)>=24&&typeof import.meta.main==='boolean',
    panel:existsSync(powershell)&&existsSync(fileURLToPath(new URL('panel.cs',import.meta.url))),
    extension:['page.js','worker.js','share.js','live.html','live.js','popup.html','popup.js','popup.css'].every(f=>existsSync(join(extensionPath,f))),
  };
  return {version,extensionVersion:ext.version,checks,ok:Object.values(checks).every(Boolean)};
}

async function localTrial({origin,changed,exit}){
  const client=new Client({name:'QuietUse · Local demo',version});
  const [left,right]=InMemoryTransport.createLinkedPair();
  let panel,closed=false;
  // No native backend and no general-purpose MCP transport in this process.
  const operator=createOperator({
    practiceOrigin:origin,guided:true,native:{async stop(){},async dispose(){}},
    display(state){
      if(closed)return;
      panel?.display(state);
      const phase=state.ready?'ready':state.connecting?'pairing':
        state.connected&&!state.background?'allowSwitch':
        state.connected&&state.choices.length?'confirm':
        state.connected&&!state.busy&&!state.granted?'wrongPage':'waiting';
      changed(phase);
    },
  });
  const server=createServer({call:operator.call});
  async function close(){
    if(closed)return;
    closed=true;
    panel?.close();
    await operator.close().catch(()=>{});
    await Promise.allSettled([client.close(),server.close()]);
  }
  try{
    await server.connect(right);
    await client.connect(left);
    panel=launchPanel(async input=>{
      if(input.op==='stop'){exit();return;}
      await operator.local(input);
      if(input.op==='init'&&!closed)await operator.local({op:'pair'});
    },()=>{if(!closed)exit();});
    operator.identify('QuietUse · Local demo');
    return {close,call:(name,args,signal)=>client.callTool({name,arguments:args},undefined,{signal,timeout:30000})};
  }catch(e){await close();throw e;}
}

export async function guide({trial=localTrial}={}){
  const path='/'+randomBytes(20).toString('hex')+'/';
  const setup=asset('welcome.html');
  const code=asset('guided.js');
  const info=JSON.stringify({...prerequisites(),extensionPath,configs:configs()});
  let current,phase='idle',step=0,origin,ended=false,statusPath;
  async function finish(s,result){
    if(s!==current||s.stopping)return;
    s.stopping=true;
    s.lifetime.abort();
    phase='closing';
    try{await s.connection?.close();}catch{result='failed';}
    if(current===s){phase=result;current=null;}
  }
  async function prepare(){
    const s=current={...practiceDocuments({parallel:true}),lifetime:new AbortController(),
      path:path+randomBytes(14).toString('hex')+'/'};
    statusPath=s.path+'state';
    step=0;
    phase='waiting';
    try{
      const connection=await trial({origin,changed(next){
        if(current!==s||s.stopping||s.running)return;
        if(phase==='ready'&&next!=='ready'){void finish(s,'stopped');return;}
        phase=next;
      },exit:()=>void finish(s,'stopped')});
      if(current!==s||s.stopping){await connection.close();return;}
      s.connection=connection;
      return s.path;
    }catch{await finish(s,'stopped');}
  }
  async function run(s){
    phase='running';s.running=true;
    try{
      await exercise((name,args)=>s.connection.call(name,args,s.lifetime.signal),s.id,()=>{
        if(current===s&&!s.stopping)step++;
      },{parallel:true});
      await finish(s,'done');
    }catch{await finish(s,'failed');}
  }
  const server=http({maxHeaderSize:8192,requestTimeout:3000,headersTimeout:2500,keepAliveTimeout:1500},(req,res)=>{
    const reply=(status,body='',type='application/json')=>{
      if(res.destroyed||res.writableEnded)return;
      const nonce=randomBytes(18).toString('base64');
      if(type==='text/html')body=body.replaceAll('<script>', '<script nonce="'+nonce+'">');
      res.writeHead(status,{
        'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; connect-src 'self'; script-src 'self' 'nonce-"+nonce+"'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff','Connection':'close',
      });
      res.end(body);
    };
    const h=req.headers,p=req.url,s=current;
    if(ended||!origin||h.host!==origin.slice(7)||h['transfer-encoding']||
       h['content-length']&&h['content-length']!=='0'||h['sec-fetch-site']&&!['same-origin','none'].includes(h['sec-fetch-site'])||
       h.origin&&h.origin!==origin||!p?.startsWith(path))return reply(404);
    if(req.method==='GET'){
      if(p===path)return reply(200,setup,'text/html');
      if(p===path+'info')return reply(200,info);
      if(p===statusPath)return reply(200,JSON.stringify({phase,step}));
      if(p===path+'guided.js')return reply(200,code,'text/javascript');
      if(s&&(p===s.path||p===s.path+'front')){
        const doc=p===s.path?s.page:s.front;
        return reply(200,doc.replace('</html>','<script src="../guided.js"></script></html>'),'text/html');
      }
    }
    if(req.method!=='POST'||h.origin!==origin||h['x-local-demo']!=='1'||h['sec-fetch-site']!=='same-origin')return reply(404);
    if(p===path+'prepare'&&!s){
      void prepare().then(location=>location?reply(200,JSON.stringify({location})):reply(409),()=>reply(500));
      return;
    }
    if(s?.connection&&p===s.path+'run'&&phase==='ready'&&!s.running&&!s.stopping){
      void run(s);
      return reply(202);
    }
    reply(409);
  });
  server.maxConnections=12;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  origin='http://localhost:'+server.address().port;
  const close=async()=>{
    if(ended)return;
    ended=true;
    server.close();server.closeAllConnections();
    if(current)await finish(current,'stopped');
  };
  return {url:origin+path,close};
}

async function main(){
  const args=process.argv.slice(2);
  if(args.length>1||args.length&&!['--check','--no-open'].includes(args[0]))throw Error('usage');
  const report=prerequisites();
  if(args[0]==='--check'){
    console.log(JSON.stringify(report));
    if(!report.ok)process.exitCode=1;
    return;
  }
  allowedWindows();
  if(!report.ok)throw Error('missing');
  const app=await guide();
  console.log('QuietUse '+version+'\n\n'+app.url+
    '\n\n请在 Edge 或 Chrome 中打开上面的地址。保留此窗口，按 Ctrl+C 退出。\nOpen in Edge or Chrome. Leave this window open. Ctrl+C stops the local guide.');
  const timer=setTimeout(stop,15*60*1000);
  async function stop(){clearTimeout(timer);await app.close();}
  for(const event of ['SIGINT','SIGTERM','SIGHUP'])process.once(event,stop);
  // A double click on Start.cmd requests a visible guide in the default browser.
  if(!args.length)execFile(powershell,['-NoProfile','-NonInteractive','-Command',
    "Start-Process -FilePath '"+app.url+"'"],{windowsHide:true,timeout:8000},error=>{
    if(error)console.error('请手动打开上面的本机地址。Open the local URL above manually.');
  });
}

if(import.meta.main)main().catch(()=>{
  console.error('启动失败。请完整解压便携包，检查 Windows x64、PowerShell 和 Node.js 24。\nExtract the entire Windows x64 archive. Check Windows PowerShell and Node.js 24.');
  process.exitCode=1;
});
