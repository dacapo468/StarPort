// Isolated local UI verification. No native harnesses, credentials or model calls.
import {createHub} from '../src/server.mjs';
import {PROVIDERS} from '../src/providers.mjs';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const registry={resolve:()=>({command:process.execPath,prefixArgs:[]}),probe:async()=>({}),record:()=>{},models:async()=>({models:[]}),list:async()=>Object.values(PROVIDERS).map(p=>({...p,installed:true,statusLabel:'隔离测试环境 · 模拟视频'}))};
const fake=async({prompt,emit})=>emit({type:'replace',text:prompt.includes('模拟字幕：回购和分红')?'模拟模型已收到带时间戳的视频字幕。':'模拟模型未收到字幕。'});
const hub=createHub({port:0,dataDir:mkdtempSync(join(tmpdir(),'starport-video-ui-')),registry,implementations:Object.fromEntries(Object.keys(PROVIDERS).map(p=>[p,fake]))});
console.log('Video UI fixture: http://127.0.0.1:'+await hub.listen()+' (all providers simulated)');
