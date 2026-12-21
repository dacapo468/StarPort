import { assertDirectTarget } from './run-model.mjs';
import { homedir } from 'node:os';
import { dataDirectory, installedRelease } from './install-layout.mjs';
import { beforeSchemaChange, markSchema } from '../scripts/package-data.mjs';
import { createServer } from 'node:http';
import { readRestartStatus, scheduleIdleRestart } from '../scripts/restart-when-idle.mjs';
import { createDesktopFullscreen, desktopFullscreenPath, isDesktopFullscreenSource } from './desktop-fullscreen.mjs';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { createStaticCache, stampHtmlAssets, staticCacheControl } from './static-cache.mjs';

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Store } from './storage.mjs';
import { createModelManager, hubShutdownMs, modelManagerPrefix } from './model-manager/index.mjs';
import { ProviderRegistry, validateOptions } from './providers.mjs';
import { createProviderSetup, SetupProviderPath } from './provider-setup.mjs';
import { SETUP_RECIPES } from './provider-setup-recipes.mjs';
import { isProviderId, isCustomAcpProviderId } from './provider-ids.mjs';
import { requireRegisteredProvider } from './custom-acp.mjs';
import { Runner } from './runner.mjs';
import { WorkbenchDrafts, draftClientId } from './workbench-drafts.mjs';
import { redact } from './process.mjs';
import { browseFolders, createFolder, directoryPath, receiveFile, moveDropped, fetchImage } from './folders.mjs';
import { ProjectFolders } from './projects.mjs';
import { KNOWLEDGE_SCOPES } from './knowledge.mjs';
import { Attachments } from './attachments.mjs';
import { ClipboardActions, clipboardIds, copyAttachments } from './clipboard.mjs';
import { ChatTransfer } from './chat-transfer.mjs';
import { formatChatMarkdown } from './chat-markdown.mjs';
import { formatChatHtml, resolveHtmlTheme } from './chat-html.mjs';
import { CHAT_EXPORT_VERSION, chatExportDownloads, chatExportOptions, makeChatExport, sendChatExport, suggestChatExport } from './chat-export.mjs';
import { HistoryImporter } from './history.mjs';
import { HistoryMemoryScan } from './history-memory-scan.mjs';
import { FileActions } from './files.mjs';
import { MemorySync } from './memory-sync.mjs';
import { mobileDesktop } from './collaboration/mobile-desktop.mjs';
import { DesktopLink } from './collaboration/desktop.mjs';
import { DesktopAccount } from './accounts/desktop.mjs';
import { defaultAccountCenter } from '../scripts/account-config.mjs';
import { GroupWindowLauncher, windowProfile } from './window-launcher.mjs';
import { STORAGE_SETTING, STORAGE_LIMIT, storageEntries, storageSeed, openExternal } from './app-window.mjs';
import { DesktopProfiles } from './accounts/profiles.mjs';
import { GroupWindows } from './group-windows.mjs';
import { StarportHosting } from './hosting.mjs';
import { Workflows } from './workflows.mjs';
import { TemplatesManager } from './templates.mjs';
import { Compactor } from './compaction.mjs';
import { ContextMaintenance } from './context-maintenance.mjs';
import { ContextPacks } from './context-pack.mjs';
import { BOND_ASSET_LIMIT, MEMORY_SNAPSHOT_LIMIT, importedBondAsset, readBondAsset, writeBondAsset } from './bond-assets.mjs';
import { avatarBodyLimit, readAvatar, updateUserProfile, userProfile } from './user-profile.mjs';
import { Intimacy, withTx } from './intimacy.mjs';
import { MAX_CHART_BYTES } from '../public/world/rhythm/chart.js';
import { PluginHost, coreChangedSince } from './plugins.mjs';
import { Themes, handleThemes } from './themes/store.mjs';
import { describeTheme, requireThemeReference } from './themes/turn.mjs';
import { Workshop } from './workshop/manager.mjs';
import { disabledEditor, handleWorkshop, withoutLatex, workshopStatic } from './workshop/http.mjs';
import { createPluginAI } from './plugin-ai.mjs';
import { createPluginTextAI } from './plugin-text-ai.mjs';
import { createVoiceService } from './voice/service.mjs';
import { createPromptEnhancer } from './prompt-enhance.mjs';
import { createWorldLightChat } from './world-light-chat.mjs';
import { Notifications } from './notifications.mjs';
import { WindowsNotifier } from './notifier-windows.mjs';
import { ExternalTools } from './external-tools/grants.mjs';
import { externalApplicationManager } from './external-tools/applications.mjs';
import { handleExternalToolRoutes } from './external-tools/routes.mjs';
import {previewManager} from './previews/manager.mjs';
import { MobileLink, deviceCookie, mobileAdminPath, mobileCredential, mobilePublicPath } from './mobile-link.mjs';

const gzipAsync = promisify(gzip);

export const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
function equal(a,b){const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);}
function remoteRun(packet){
  return packet.run?{...packet,run:{...packet.run,approvals:[],inputReady:false,inputMode:null,steerableQueueIds:[]}}:packet;
}
async function body(req,limit=20*1024*1024,tooLarge){
  if(Number(req.headers['content-length'])>limit){
    req.resume();
    throw Object.assign(new Error(tooLarge||'请求内容过长'),{status:413});
  }
  let size=0;const chunks=[];
  // Keep the socket open long enough to send 413 if a streaming body exceeds its limit.
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    size+=chunk.length;
    if(size>limit){req.resume();throw Object.assign(new Error(tooLarge||`文件超过 ${limit/1024/1024} MB`),{status:413});}
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{throw Object.assign(new Error('请求内容不是有效 JSON'),{code:'INVALID_JSON'});}
}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.ogg':'audio/ogg','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.txt':'text/plain; charset=utf-8','.vrm':'model/gltf-binary','.glb':'model/gltf-binary','.vrma':'model/gltf-binary'};
mime['.pdf']='application/pdf';

function sendBytes(res,status,headers,body,asset){
  const req=res.req;
  const bytes=Buffer.isBuffer(body)?body:Buffer.from(body);
  const compressible=bytes.length>=1024&&/^(text\/(?:html|css|javascript)|application\/(?:json|manifest\+json)|image\/svg\+xml)(?:;|$)/.test(headers['Content-Type']||'');
  const accepted=String(req.headers['accept-encoding']||'').split(',').map(value=>value.trim().toLowerCase());
  const encoding=accepted.find(value=>/^gzip(?:\s*;|$)/.test(value))||accepted.find(value=>/^\*(?:\s*;|$)/.test(value));
  const useGzip=compressible&&req.method!=='HEAD'&&encoding&&!/;\s*q=0(?:\.0*)?(?:\s*;|$)/.test(encoding);
  if(compressible){
    const vary=Object.keys(headers).find(name=>name.toLowerCase()==='vary')||'Vary';
    const values=String(headers[vary]||'').split(',').map(value=>value.trim().toLowerCase());
    if(!values.includes('*')&&!values.includes('accept-encoding')){
      headers[vary]=headers[vary]?headers[vary]+', Accept-Encoding':'Accept-Encoding';
    }
  }
  function finish(buffer,encoded,tag){
    if(res.destroyed)return;
    if(encoded)headers['Content-Encoding']='gzip';
    if(tag){
      tag='"'+tag+'"';
      headers.ETag=tag;
      if(String(req.headers['if-none-match']||'').split(',').some(value=>value.trim()==='*'||value.trim().replace(/^W\//,'')===tag)){
        res.writeHead(304,headers);res.end();return;
      }
    }
    headers['Content-Length']=buffer.length;
    res.writeHead(status,headers);
    res.end(req.method==='HEAD'?undefined:buffer);
  }
  if(useGzip && asset){
    asset.gzip ??= gzipAsync(bytes).then(buffer => ({
      buffer, tag: createHash('sha256').update(buffer).digest('base64url'),
    })).catch(() => { asset.gzip = null; return null; });
    asset.gzip.then(result => result ? finish(result.buffer,true,result.tag) : finish(bytes,false,asset.digest));
  }else if(useGzip)gzip(bytes,(error,buffer)=>error?finish(bytes,false):finish(buffer,true));
  else finish(bytes,false,asset?.digest);
}

const escapeAttribute=value=>String(value).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');

function worldAttentionTargets(store, runner) {
  const targets = [];
  for (const [chatId, run] of runner.foreground()) {
    if (!run.approvals.size) continue;
    const chat = store.chat(chatId);
    const visited = new Set([chatId]);
    let visibleChat = chat;
    while (visibleChat?.options?.desk) {
      const parentId = visibleChat.options.desk.parentChatId;
      if (!parentId || visited.has(parentId)) { visibleChat = null; break; }
      visited.add(parentId);
      visibleChat = store.chat(parentId);
    }
    if (visibleChat?.world_visible===0 || chat?.world_visible===0) continue;
    if(!visibleChat)continue;
    const route = {chatId,parentChatId:chat?.options?.desk?visibleChat.id:null,chatTitle:visibleChat.title};
    const kinds = new Set([...run.approvals.values()].map(request => request.kind === 'question' ? 'question' : 'approval'));
    for (const kind of kinds) targets.push({ ...route, kind });
  }
  return targets;
}

export function createHub({root=ROOT,dataDir=dataDirectory(root),port=Number(process.env.HARNESS_HUB_PORT||3210),mobilePort=port?port+1:0,mobileOptions,registry:customRegistry,antigravitySettingsFile=customRegistry?undefined:join(homedir(),'.gemini','antigravity-cli','settings.json'),implementations,historyConnect,claudeHistory,antigravityHistory,deepseekHistory,fileActions:customFileActions,clipboardActions:customClipboardActions,windowLauncher:customWindowLauncher,openUrl=openExternal,accountCenter=null,notifier:customNotifier=null,nativeNotifications=false,muteAlerts=process.env.STARPORT_MUTE_ALERTS==='1',examRoot=process.env.STARPORT_EXAM_ROOT||null,onShutdown,scheduleRestart=scheduleIdleRestart,hasCoreUpdate,intimacyClock={},pluginDir,pluginAi=null,modelManagerOptions,worldWeatherOptions={},seedBuiltinWorkbenchCompanions=!customRegistry,firstLanguage=false,workshopOptions}={}) {
  const release=installedRelease(root),workspaceDefault=release?homedir():dirname(root);
  const appVersion=release?.version??JSON.parse(readFileSync(join(existsSync(join(root,'package.json'))?root:ROOT,'package.json'),'utf8')).version;
  const versionAttribute=String(appVersion).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  mkdirSync(dataDir,{recursive:true});
  const desktopFullscreen=createDesktopFullscreen();
  const staticFile=createStaticCache();
  const publicRoot=resolve(root,'public');
  const stampAssets=html=>stampHtmlAssets(html,publicRoot,staticFile);
  // The launcher compares this with the code on disk to find a server still running old code.
  const startedAt=Date.now();
  const shutdownToken=randomBytes(32).toString('hex');
  let shutdownRequested=false, shutdownForced=false;
  let pendingMutations=0;
  const database=join(dataDir,'hub.sqlite');
  const newDatabase=!existsSync(database);
  const store=new Store(database);
  if(newDatabase)store.setSetting('workbench.firstTheme',true);
  // Record eligibility at creation so an interrupted first launch can resume after a restart.
  if(newDatabase&&firstLanguage)store.setSetting('workbench.firstLanguage',true);
  const registry=customRegistry||new ProviderRegistry(root,dataDir,store,{searchPath:new SetupProviderPath()});
  const providerSetup=createProviderSetup({registry,recipes:SETUP_RECIPES});
  const attachments=new Attachments(store,dataDir);
  const chatTransfer=new ChatTransfer(store,attachments);
  const fileActions=customFileActions||new FileActions();
  const clipboardActions=customClipboardActions||new ClipboardActions();
  const windowLauncher=customWindowLauncher||new GroupWindowLauncher({profile:windowProfile(dataDir),...release?{nativeApp:join(root,'StarPort.exe')}:{} });
  const history=new HistoryImporter(store,registry,root,historyConnect,claudeHistory,{...antigravityHistory?{antigravity:antigravityHistory}:{},...deepseekHistory?{deepseek:deepseekHistory}:{}});
  const token=randomBytes(32).toString('hex');const clients=new Set();
  let intimacy, worldLightChat, runner;
  const broadcast=(event,data,notificationClient)=>{
    if(event==='refresh'||event==='workflows')runner?.turnMcp.selectionChanged(data?.chatId);
    // Queue edits and run transitions already publish here, after their storage updates.
    if (intimacy && (event==='message'||event==='workflows'||event==='refresh')) {
      try {
        const busy = intimacy.busySnapshot();
        if (data?.roomCompletion) data = { ...data, roomCompletion: { ...data.roomCompletion, busy } };
      } catch (error) { console.warn(redact(error.message)); }
    }
    if(event==='world-busy')worldLightChat?.onBusy(data.busyCompanionIds);
    const payload=`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    // A browser fallback owns both the popup and the audio. Pick one live
    // stream, including when a reconnect briefly overlaps its old stream.
    if(event==='notification'&&!data.native){
      const eligible=[...clients].filter(client=>notifications.validClient(client.page)&&client.writableLength<=2*1024*1024);
      const page=notifications.preferredClient(new Set(eligible.map(client=>client.page)),notificationClient);
      const client=eligible.findLast(client=>client.page===page);
      return client?.write(payload)?payload.length:0;
    }
    for(const client of clients){
      if((event==='mobile-devices'||event==='runtime')&&client.deviceId)continue;
      if(event==='world-busy'&&client.page!=='world-2d')continue;
      if(event==='message'&&client.page==='world-2d'&&data?.chat){
        const parentId=data.chat.options?.desk?.parentChatId;
        if(!(parentId?store.chat(parentId)?.world_visible:data.chat.world_visible))continue;
      }
      if(client.writableLength>2*1024*1024){client.destroy();clients.delete(client);}
      else if(client.deviceId&&data?.run&&runner.active.get(data.chatId||data.chat?.id)?.turnMcp){
        client.write(`event: ${event}\ndata: ${JSON.stringify(remoteRun(data))}\n\n`);
      }else client.write(payload);
    }
    return payload.length;
  };
  const drafts=new WorkbenchDrafts(store,(chatId,revision,source)=>{
    if(!drafts.visible(chatId))return;
    const payload=`event: draft\ndata: ${JSON.stringify({chatId,revision})}\n\n`;
    for(const client of clients)if(client.draftClient&&client.draftClient!==source){
      if(client.writableLength>2*1024*1024)client.destroy();
      else client.write(payload);
    }
  });
  runner=new Runner(store,registry,broadcast,implementations,attachments,history);
  const workflows=new Workflows({store,runner,broadcast,dataDir,registry,antigravitySettingsFile,defaultWorkspace:workspaceDefault,examRoot,recoverOnInit:false});
  intimacy=store.intimacy=workflows.intimacy=runner.intimacy=new Intimacy({store,broadcast,dataDir,...intimacyClock});
  intimacy.busyWorkflowCompanions = () => [...workflows.runs.values()].flatMap(run => [...run.companions]);
  intimacy.providerWorkOwner = provider => {
    const residents = store.setting('world.sceneLayout', {})?.residents ?? [];
    return residents.map(resident => resident.companionId)
      .find(id => id && workflows.companion(id)?.provider === provider);
  };
  intimacy.queuedSeatCompanions = ({workflow,collab},chatId) => Object.values(collab?.snapshot?.assignments ??
    (workflow?workflows.mount(workflow.mountId):collab.mountId?workflows.collaborationStore.mount(chatId,collab.mountId)
      :workflows.collaborationStore.mountForChatAndCollab(chatId,collab.collabId))?.assignments ?? {});
  workflows.recover();
  intimacy.flushPending();
  const templates=new TemplatesManager({store,workflows,dataDir});
  const compactor=new Compactor({store,runner,broadcast});runner.compactor=compactor;
  const memoryScan=new HistoryMemoryScan({store,compactor,broadcast});
  // Derived context views are maintained only while nothing of the user's runs (context-maintenance.mjs).
  const modelManager=createModelManager({root,store,registry,options:modelManagerOptions,
    activeModels:()=>[...runner.active.values()].filter(run=>run.provider==='ollama')
      .map(run=>run.message?.details?.model||run.options?.model)});
  const maintenance=new ContextMaintenance({store,runner,compactor,isBusy:()=>memoryScan.busy||runner.foreground().length>0||workflows.runs.size>0||workflows.starting.size>0});
  const contextPacks=new ContextPacks({store,maintenance});
  runner.contextPack=contextPacks;runner.maintenance=maintenance;
  const aiService=pluginAi||createPluginAI({store,runner,workflows,registry,dataDir});
  const inference=createPluginTextAI({root,dataDir,registry});
  const promptEnhancer=createPromptEnhancer({store,ai:aiService,inference});
  worldLightChat=createWorldLightChat({store,workflows,intimacy,inference});
  const exportDownloads=chatExportDownloads();
  const themes=new Themes({dataDir,store,appVersion:release?.version,notify:snapshot=>broadcast('themes',snapshot)});
  const workshop=new Workshop({root,dataDir,store,release,...workshopOptions,themes});
  const voice=createVoiceService({workshop,workflows,store,inference});
  const plugins=new PluginHost({dir:pluginDir,dataDir,turnMcp:runner.turnMcp,onUiChange:manifest=>broadcast('plugins',manifest),
    services:{store,attachments,root,workshop,voice,computerTarget:(chatId,metadata)=>runner.computerTarget(chatId,metadata),
      computerApprovalDetail:(chatId,id,runId)=>runner.computerApprovalDetail(chatId,id,runId),
      computerSelectionKey:(...args)=>runner.computerSelectionKey(...args),prompts:runner.prompts,ai:aiService,broadcast,worldWeatherOptions,seedBuiltinWorkbenchCompanions,focusTimerOptions:{muteAlerts}}});
  plugins.queue.then(({failed})=>{if(failed.length)console.warn('部分插件未能加载：',failed);});
  workshop.onChange(event=>broadcast('workshop',event));
  workshop.start({plugins,workflows,templates,broadcast});
  // Native popups only for the real desktop server; tests and fixtures pass their own notifier or none.
  // STARPORT_MUTE_ALERTS=1 suppresses native popups and alert audio for isolated runs.
  const notifier=customNotifier||(!muteAlerts&&nativeNotifications?new WindowsNotifier({root,dataDir,url:()=>`http://127.0.0.1:${server.address()?.port||port}/`}):null);
  const notifications=new Notifications({store,dataDir,notifier,muteAlerts,broadcast,
    isBusy:chatId=>runner.active.has(chatId)||workflows.busy(chatId)});
  runner.onFinished=workflows.onFinished=info=>{notifications.finished(info);maintenance.wake(info.chatId);};
  runner.onQuestion=info=>notifications.asked(info);
  let remoteVerification='';
  const mobileHandler=mobileDesktop({store,runner});
  if(!customRegistry)registry.onCatalogChange=data=>broadcast('model-catalog',data);
  const desktopLink=new DesktopLink({registry,dataDir,implementations,mobileHandler,onChange:status=>{broadcast('collaboration',status);const verification=registry.verifications?.()||{},encoded=JSON.stringify(verification);if(encoded!==remoteVerification){remoteVerification=encoded;broadcast('message',{providerVerifications:verification});}}});
  const desktopAccount=new DesktopAccount({issuer:accountCenter,dataDir,desktopLink});
  const hosting=new StarportHosting({root,dataDir});
  desktopLink.request=(base,path,options)=>hosting.request(base,path,{method:'POST',...options});
  const profiles=new DesktopProfiles({dataDir,registry,implementations,legacyLink:desktopLink,mobileHandler,request:hosting.request.bind(hosting),onChange:status=>broadcast('collaboration',status)});
  const groupWindows=new GroupWindows({root,dataDir,profiles,staticFile,defaultServer:()=>hosting.config.enabled?hosting.origin():''});
  const memorySync=new MemorySync(store,{dataDir,onChange:()=>broadcast('memory-sync',memorySync.status())});
  // Legacy conversations retain directory-based project discovery.
  const projectFolders=new ProjectFolders(store,{protectedPaths:()=>[root,dataDir,memorySync.config().folder]});store.projectFolders=projectFolders;
  projectFolders.sync();
  const archiveRepair=store.archives.reconcile();
  if(archiveRepair.errors.length)console.warn('部分历史存档等待迁移：',archiveRepair.errors);
  const isBusy=id=>runner.waiting(id);
  store.knowledge.companionName=id=>workflows.companion(id)?.name??null;
  const externalRoutes={store,registry,isBusy,tools:registry.externalTools||new ExternalTools({root,dataDir}),applications:externalApplicationManager(dataDir),previews:previewManager(dataDir)};
  let updateCache, requestedRestart, shutdownAt;
  const coreUpdate=()=>hasCoreUpdate ? Boolean(hasCoreUpdate(startedAt,{root})) :
    !release&&coreChangedSince(startedAt,{root,skip:join(root,'src','plugins')});
  function runtimeActivity(){
    const activeTasks=runner.foreground().length+Number(memoryScan.busy),runningWorkflows=workflows.runs.size,startingWorkflows=workflows.starting.size;
    const jobIds=new Set([desktopLink.status().jobId,...profiles.status().profiles.map(profile=>profile.connection?.jobId)].filter(Boolean));
    const remoteJobs=jobIds.size,modelJobs=modelManager.activeJobs;
    const busyCount=activeTasks+runningWorkflows+startingWorkflows+remoteJobs+modelJobs+Number(voice.busy)+Number(promptEnhancer.busy);
    return {activeTasks,runningWorkflows,startingWorkflows,remoteJobs,modelJobs,busyCount,busy:busyCount>0};
  }
  function runtimeStatus(port){
    const now=Date.now(),pid=process.pid;
    if(!updateCache||now>=updateCache.until)updateCache={until:now+2500,available:coreUpdate()};
    let restart=readRestartStatus(dataDir,{pid,port,startedAt});
    if(shutdownRequested)restart={scheduled:true,state:'restarting',at:shutdownAt,error:null};
    else if(requestedRestart?.force){
      if(now>=requestedRestart.until)requestedRestart=null;
      else if(!['restarting','error'].includes(restart.state)||Date.parse(restart.at)<Date.parse(requestedRestart.status.at))
        restart=requestedRestart.status;
    }else if(requestedRestart){
      if(now>=requestedRestart.until||Date.parse(restart.at)>=Date.parse(requestedRestart.status.at))requestedRestart=null;
      else if(!restart.scheduled)restart=requestedRestart.status;
    }
    return {pid,startedAt,port,updateAvailable:updateCache.available,...runtimeActivity(),restart};
  }
  function queueRestart(port,immediate,force=false){
    let status=runtimeStatus(port);
    if(force ? !shutdownRequested&&!(requestedRestart?.force&&Date.now()<requestedRestart.until) : !status.restart.scheduled){
      const at=new Date().toISOString();
      const watcherPid=scheduleRestart(root,dataDir,port,force?{immediate:true,force:true}:{immediate});
      if(!watcherPid)throw Object.assign(new Error('无法启动星港重启程序'),{status:503});
      requestedRestart={until:Date.now()+5000,...force?{force:true}:{},status:{scheduled:true,state:immediate?'restarting':'waiting-for-idle',at,error:null}};
      status=runtimeStatus(port);
    }
    broadcast('runtime',status);
    return status;
  }
  runner.localControl={
    status:chatId=>({app:'Starport',startedAt,activeTasks:runner.foreground().length,otherActiveTasks:runner.foreground().map(([id])=>id).filter(id=>id!==chatId).length,
      runningWorkflows:workflows.runs.size,startingWorkflows:workflows.starting.size,
      companionSteps:[...workflows.runs.values()].filter(run=>run.chatId===chatId).flatMap(run=>(run.card?.details?.workflowRun?.steps||[]).map(step=>({companionId:step.companionId,status:step.status,queued:!!step.queued}))).slice(0,32)}),
    // Edited plugins are swapped in at once. The restart, after every task and worker is idle, is still
    // scheduled for any other change, and when no plugin changed at all.
    reload:async()=>{
      const address=server.address();if(!address||typeof address!=='object')throw Error('星港尚未启动');
      const {reloaded,removed,failed}=await plugins.reload(),result={hotReloaded:reloaded,...removed.length?{unloaded:removed}:{},...failed.length?{failedPlugins:failed}:{}};
      if((reloaded.length||removed.length||failed.length)&&!coreUpdate())return {...result,scheduled:false,policy:'hot-reload-plugins',notice:failed.length?'有插件未能更新（见 failedPlugins），它正在运行的版本保持不变；没有重启。':'插件已就地更新，没有重启，进行中的任务不受影响。'};
      const {restart}=queueRestart(address.port,false);
      return {...result,scheduled:restart.scheduled,policy:'wait-for-all-tasks-and-workers-idle',notice:'本次及其他任务结束后才会加载更新，不会中断任务。'};
    }
  };
  const json=(res,data,status=200,headers)=>sendBytes(res,status,{'Content-Type':mime['.json'],'Cache-Control':'no-store',...headers},JSON.stringify(data));
  function sendPlugin(res,{status=200,body,data,headers}){
    if(body!==undefined||status===204||status===304){
      res.writeHead(status,{'Cache-Control':'no-store',...headers});res.end(body);return;
    }
    json(res,data,status,headers);
  }
  function pluginRequest(req,res,url,source='remote',desktop=false){
    const gone=new AbortController();
    res.once('close',()=>{if(!res.writableFinished)gone.abort();});
    return Object.freeze({url,headers:req.headers,signal:gone.signal,source,
      ...(url.pathname.startsWith('/api/latex/')?{desktop,
        ...(desktop&&source==='local'&&url.pathname==='/api/latex/open-reference'?{
          resolveFile:(reference,workspace)=>fileActions.resolve(reference,workspace)
        }:{})
      }:{})});
  }
  async function handle(req,res,isRemoteChannel){
    const address=server.address(), currentPort=typeof address==='object'?address?.port:port;
    const hosts=[`127.0.0.1:${currentPort}`,`localhost:${currentPort}`];
    const channel=isRemoteChannel?mobileLink.requestChannel(req):hosts.includes(req.headers.host)?{base:'http://'+req.headers.host}:null;
    if(!channel){json(res,{error:'非法访问地址或来源'},403);return;}
    const {base}=channel;
    const source=isDesktopFullscreenSource(req,{remote:isRemoteChannel,base})?'local':'remote';
    let url;
    try {
      url=new URL(req.url,base);
      if(!req.url.startsWith('/')||url.origin!==new URL(base).origin)throw Error();
    } catch {json(res,{error:'非法访问地址'},403);return;}
    // Keep plugin paths intact so URL normalization cannot hide a dot segment.
    const rawPath=req.url.split('?',1)[0],pluginPath=/^\/plugins[/\\]/.test(rawPath)||url.pathname.startsWith('/plugins/');
    const path=pluginPath?rawPath:url.pathname;
    const minigamePath=path.match(/^\/api\/intimacy\/minigame\/(begin|pause|resume|cancel|settle)$/);
    const setupRoute=/^\/api\/providers\/setup(?:\/(check|path))?$/.exec(path);
    const setupLocal=!!setupRoute&&!isRemoteChannel&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&
      !Object.keys(req.headers).some(key=>key==='forwarded'||key==='x-real-ip'||key.startsWith('x-forwarded-'));
    if(setupRoute&&req.method==='POST'&&(!setupLocal||!isDesktopFullscreenSource(req,{remote:isRemoteChannel,base}))){
      json(res,{error:'此操作仅限本机同源请求'},403);return;
    }
    if(path===desktopFullscreenPath&&!isDesktopFullscreenSource(req,{remote:isRemoteChannel,base})){
      json(res,{error:'此操作仅限本机同源请求'},403);return;
    }
    if(!isRemoteChannel){
      try{
        const result=await plugins.handleCustom(req.method,path,limit=>body(req,limit),pluginRequest(req,res,url,source));
        if(result){sendPlugin(res,result);return;}
      }catch(error){json(res,{error:redact(error.message)},error.status||400);return;}
    }
    // Unknown non-API mutations have no handler on either channel.
    if(!path.startsWith('/api/')&&!path.startsWith('/group-windows/')&&!['GET','HEAD'].includes(req.method)&&!isRemoteChannel){
      json(res,{error:'资源不存在'},404);return;
    }
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if(!isRemoteChannel&&req.headers.origin && req.headers.origin!==base){json(res,{error:'拒绝跨站请求'},403);return;}
    if(req.headers['sec-fetch-site']==='cross-site' && path.startsWith('/api/')){json(res,{error:'拒绝跨站请求'},403);return;}
    try{
      let deviceId, mobileFile, credential;
      if(isRemoteChannel){
        if(minigamePath||(req.method==='POST'&&(path==='/api/intimacy/assets'||/^\/api\/templates\/companions\/import$/.test(path)))||mobileAdminPath(path)||path==='/api/window-storage'||path.startsWith('/api/internal/')||path==='/health'||path.startsWith('/api/runtime/')){json(res,{error:'此操作仅限电脑端'},403);return;}
        if(path==='/api/mobile/ping'&&req.method==='GET'){
          json(res,{ok:true,app:'starport-mobile',...mobileLink.identity()});return;
        }
        if(path==='/api/mobile/pair'&&req.method==='POST'){
          const result=mobileLink.pair(await body(req,4096),req.socket.remoteAddress);
          res.setHeader('Set-Cookie',deviceCookie(result.deviceToken,channel));
          json(res,{...result,language:drafts.meta().language});return;
        }
        mobileFile=['GET','HEAD'].includes(req.method)?mobilePublicPath(path):null;
        if(!mobileFile){
          credential=mobileCredential(req);
          const device=mobileLink.authorize(credential.value,req.socket.remoteAddress);
          if(!device.deviceId){
            if(path.startsWith('/api/')){json(res,{error:'手机连接已断开',code:device.code},401);return;}
            if(path==='/'||path==='/index.html'){
              const html=await readFile(join(root,'public','mobile','auth.html'),'utf8');
              res.writeHead(401,{'Content-Type':mime['.html'],'Cache-Control':'no-store'});
              res.end(html.replace('__DEVICE_CODE__',device.code));return;
            }
            res.writeHead(401,{'Cache-Control':'no-store'});res.end('Device authorization required');return;
          }
          deviceId=device.deviceId;
          // Native clients use the device header. Browser mutations require a same-origin
          // Origin or a non-simple header in addition to the Strict cookie.
          if(!['GET','HEAD'].includes(req.method)&&!credential.header&&!req.headers.origin&&
            !Object.hasOwn(req.headers,'x-hub-token')){
            json(res,{error:'操作需要同源来源'},403);return;
          }
          if(path==='/api/mobile/status-probe'&&req.method==='GET'){
            void mobileLink.discover();
            json(res,{...mobileLink.identity(),online:true,activeTasks:runner.foreground().length+workflows.runs.size,
              awaitingApproval:runner.awaitingApproval().length,asking:runner.asking().length,chatCount:store.list().chats.length,deviceId,urls:mobileLink.currentUrls()});return;
          }
          if(path==='/api/mobile/session'&&req.method==='POST'){
            if(!credential.header){json(res,{error:'请求需要设备令牌',code:'DEVICE_AUTH_REQUIRED'},401);return;}
            res.setHeader('Set-Cookie',deviceCookie(credential.value,channel));
            json(res,{ok:true,...mobileLink.identity(),deviceId});return;
          }
        }
      }
      if(path==='/health' && req.method==='GET'){json(res,{app:'harness-hub',version:appVersion,port:currentPort,root,pid:process.pid,startedAt,dataDir,...release?{packaged:true}:{}});return;}
      const groupWindowRoute=/^\/group-windows\/([A-Za-z0-9_-]{43})(?:\/api(\/.*))?$/.exec(path);
      if(groupWindowRoute){const[,windowId,route]=groupWindowRoute;if(!route){if(req.method!=='GET')throw Object.assign(Error('请求方法无效'),{status:405});const html=await groupWindows.html(windowId);res.writeHead(200,{'Content-Type':mime['.html'],'Cache-Control':'no-store'});res.end(html);return;}if(!['GET','HEAD'].includes(req.method)&&req.headers.origin!==base)throw Object.assign(Error('操作需要同源来源'),{status:403});const result=await groupWindows.api(windowId,req.headers['x-starport-group-window'],route+url.search,req.method,['GET','HEAD'].includes(req.method)?undefined:await body(req,200000));if(route==='/windows'&&windowLauncher.mode==='windows'){await windowLauncher.openLocal(base+'/group-windows/'+result.windowId);result.opened=true;}json(res,result);return;}
      if(path.startsWith('/api/')) {
        if(!isRemoteChannel){
          if(path==='/api/internal/windows-desktop'){
            if(!equal(req.headers['x-shutdown-token'],shutdownToken)||req.headers.origin||req.headers['sec-fetch-site']){
              json(res,{error:'此操作仅限本机桌面程序'},403);return;
            }
            await modelManager.refreshActivity(req.method === 'POST');
            const status=()=>({...runtimeStatus(currentPort),mobileOnline:mobileLink.devices().filter(device=>device.online).length});
            if(req.method==='GET'){json(res,status());return;}
            if(req.method!=='POST'){json(res,{error:'请求方法无效'},405);return;}
            const {action,confirmed}=await body(req,1024)??{};
            if(shutdownRequested){json(res,{error:'星港正在关闭'},503);return;}
            if(action==='restart'||action==='force'){
              if(action==='force'&&confirmed!==true){json(res,{error:'请确认强制重启'},409);return;}
              json(res,queueRestart(currentPort,action==='force'||!runtimeActivity().busy,action==='force'),202);return;
            }
            if(action!=='exit'){json(res,{error:'桌面操作无效'},400);return;}
            const snapshot=status();
            if(snapshot.restart.state==='restarting'){json(res,snapshot,503);return;}
            if((snapshot.busy||snapshot.mobileOnline||pendingMutations>1)&&confirmed!==true){
              json(res,snapshot,409);return;
            }
            writeFileSync(join(dataDir,'windows-desktop-stop.json'),JSON.stringify({pid:process.pid,startedAt}),{mode:0o600});
            finishShutdown(res,confirmed===true);return;
          }
          const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('hub='))?.slice(4);
          if(!equal(req.headers['x-hub-token'],token)&&!equal(cookie,token)){json(res,{error:'请从首页重新打开应用'},401);return;}
          if(!['GET','HEAD'].includes(req.method)&&!equal(req.headers['x-hub-token'],token)){json(res,{error:'请求令牌无效，请刷新页面'},403);return;}
          if(path===desktopFullscreenPath){
            if(req.method!=='POST'){json(res,{error:'请求方法无效'},405);return;}
            const result=await desktopFullscreen(await body(req,1024));
            json(res,result,result.reason==='invalid_request'?400:200);return;
          }
          if(path.startsWith(modelManagerPrefix)){
            const result=await modelManager.handle(req,url,{base,remote:isRemoteChannel,read:limit=>body(req,limit)});
            json(res,result.data,result.status);return;
          }
          if(path==='/api/runtime/status'&&req.method==='GET'){
            await modelManager.refreshActivity();
            json(res,runtimeStatus(currentPort));return;
          }
          if(path==='/api/runtime/restart'&&req.method==='POST'){
            if(req.headers.origin!==base){json(res,{error:'操作需要同源来源'},403);return;}
            if(!shutdownRequested){
              const mode=(await body(req,1024))?.mode??'auto';
              if(mode!=='force')await modelManager.refreshActivity(true);
              if(!['auto','idle','force'].includes(mode)){json(res,{error:'重启模式无效'},400);return;}
              const status=shutdownRequested ? runtimeStatus(currentPort) :
                queueRestart(currentPort,mode==='force'||mode==='auto'&&!runtimeActivity().busy,mode==='force');
              json(res,{...status,ok:true,mode:mode==='force'||status.restart.state==='restarting'?'restarting':'scheduled',scheduled:true},202);return;
            }
            json(res,{...runtimeStatus(currentPort),ok:true,mode:'restarting',scheduled:true},202);return;
          }
          if(path==='/api/internal/shutdown'&&req.method==='POST'){
            if(!equal(req.headers['x-shutdown-token'],shutdownToken)){json(res,{error:'停服令牌无效'},403);return;}
            if(shutdownRequested){json(res,{ok:true});return;}
            const force=(await body(req,1024))?.force===true;
            if(!force)await modelManager.refreshActivity(true);
            if(shutdownRequested){json(res,{ok:true});return;}
            if(!force&&(pendingMutations>1||runtimeActivity().busy)){
              json(res,{error:'星港仍有任务在运行，请等待任务结束'},409);return;
            }
            finishShutdown(res,force);return;
          }
          if(path==='/api/mobile/config'&&req.method==='GET'){json(res,await mobileLink.status({force:url.searchParams.get('refresh')==='1'}));return;}
          if(path==='/api/mobile/config'&&req.method==='PATCH'){json(res,await mobileLink.update(await body(req,4096)));return;}
          if(path==='/api/mobile/pair-code'&&req.method==='POST'){
            const data=await body(req,4096);
            json(res,await mobileLink.issuePairing({requestId:data?.requestId,previousId:data?.previousId}),201);return;
          }
          if(path==='/api/mobile/pair-code'&&req.method==='DELETE'){
            json(res,mobileLink.revokePairing({id:url.searchParams.get('id')??undefined,
              requestId:url.searchParams.get('requestId')??undefined}));return;
          }
          if(path==='/api/mobile/apk'&&req.method==='GET'){
            const apk=await mobileLink.apk();
            const bytes=apk.available?await readFile(apk.path).catch(error=>{if(error.code!=='ENOENT')throw error;return null;}):null;
            if(!bytes){json(res,{error:'尚未构建星港手机安装包'},404);return;}
            res.writeHead(200,{'Content-Type':'application/vnd.android.package-archive','Content-Disposition':`attachment; filename="${apk.fileName}"`,
              'Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(bytes);return;
          }
          if(path==='/api/mobile/tailscale/setup'&&req.method==='POST'){
            const data=await body(req,4096);
            const result=await mobileLink.setupTailscale(data?.action);
            json(res,{...result,...await mobileLink.status()});return;
          }
          if(path==='/api/mobile/tailscale/open-download'&&req.method==='POST'){
            const data=await body(req,4096);
            await mobileLink.tailscale.download(data?.mobile===true);json(res,{opened:true});return;
          }
          if(path==='/api/mobile/tailscale/funnel'&&req.method==='POST'){
            const data=await body(req,4096);
            if(typeof data?.enabled!=='boolean'){json(res,{error:'外网直连设置无效。'},400);return;}
            const result=await mobileLink.configureFunnel(data.enabled);
            json(res,{...result,...await mobileLink.status()});return;
          }
          if(path==='/api/mobile/tailscale/open-funnel-auth'&&req.method==='POST'){
            if(!await mobileLink.tailscale.openFunnelAuth(mobileLink.funnelProgress.authUrl)){
              json(res,{error:'当前没有待处理的 Tailscale 授权。'},409);return;
            }
            json(res,{opened:true});return;
          }
          if(path==='/api/mobile/firewall'&&req.method==='POST'){
            if(!mobileLink.server.listening){json(res,{error:'请先开启手机连接。'},409);return;}
            json(res,await mobileLink.firewall.allow(mobileLink.currentPort));return;
          }
          const deviceRoute=/^\/api\/mobile\/devices\/([a-z0-9-]+)$/.exec(path);
          if(deviceRoute&&req.method==='DELETE'){json(res,mobileLink.revoke(deviceRoute[1]));return;}
        }
        if(path==='/api/themes'||path.startsWith('/api/themes/')){
          if(!isRemoteChannel&&!['GET','HEAD'].includes(req.method)&&!equal(req.headers['x-hub-token'],token)){
            json(res,{error:'操作需要本机令牌'},403);return;
          }
          await handleThemes({themes,req,res,url,remote:isRemoteChannel,json,body:(limit,tooLarge)=>body(req,limit,tooLarge)});return;
        }
        if(path==='/api/events'&&req.method==='GET'){
          const page=url.searchParams.get('client');
          const busy=page==='world-2d'?intimacy.busySnapshot():null;
          res.deviceId=deviceId;res.page=page;
          const draftClient=url.searchParams.get('draftClient');
          if(draftClientId(draftClient))res.draftClient=draftClient;
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive',...isRemoteChannel?{'X-Accel-Buffering':'no'}:{}});res.write(': connected\n\n');clients.add(res);
          if(deviceId)mobileLink.onChange({connectionChanged:true});
          const timer=setInterval(()=>res.write('event: heartbeat\ndata: {}\n\n'),15000);notifications.connect(page);
          res.write('event: themes\ndata: '+JSON.stringify(themes.snapshot())+'\n\n');
          if(busy)res.write(`event: world-busy\ndata: ${JSON.stringify(busy)}\n\n`);
          res.on('close',()=>{clearInterval(timer);clients.delete(res);if(deviceId)mobileLink.onChange({connectionChanged:true});notifications.disconnect(page);});return;
        }
        if(path==='/api/workbench/draft-meta'){
          if(req.method==='GET'){json(res,drafts.meta());return;}
          if(req.method==='PUT'){
            if(isRemoteChannel){json(res,{error:'此操作仅限电脑端'},403);return;}
            json(res,drafts.updateMeta(await body(req,4096)));return;
          }
        }
        if(path==='/api/workbench/drafts'&&req.method==='GET'){
          const ids=[...new Set(url.searchParams.getAll('chatId'))].slice(0,100);
          json(res,{drafts:Object.fromEntries(ids.map(id=>[id,drafts.read(id)]))});return;
        }
        const draftRoute=/^\/api\/workbench\/drafts\/([\w-]+)$/.exec(path);
        if(draftRoute){
          if(req.method==='GET'){
            const id=draftRoute[1],draft=drafts.read(id);
            const saved=!isRemoteChannel&&!draft.revision?store.setting(STORAGE_SETTING,{}):null;
            const legacy=saved&&!saved['starport-draft-meta:'+id]?saved['hub-draft-'+id]:null;
            json(res,{draft,...typeof legacy==='string'&&legacy?{legacy}:{}});return;
          }
          if(req.method==='PUT'){json(res,drafts.write(draftRoute[1],await body(req,650000)));return;}
        }
        if(path==='/api/state'&&req.method==='GET'){const providers=await registry.list();const workbench=url.searchParams.get('surface')==='workbench',state=store.list(workbench?'workbench':'world'),visible=new Set(state.chats.map(c=>c.id));
          if(url.searchParams.get('surface')==='planet'){
            // The original planet treated this prefix as reserved. Keep that compatibility
            // on its state response only, where old rows have no other desk metadata.
            state.chats=state.chats.map(chat=>chat.title.startsWith('[工位]')&&chat.options?.desk==null
              ? {...chat,options:{...chat.options,desk:{legacy:true}}} : chat);
          }
          if(!workbench){
            // The planet routes approvals for hidden desks through the visible parent chat.
            for(const [id] of runner.foreground()){
              let chat=store.chat(id);
              const visited=new Set();
              while(chat?.world_visible&&chat.options?.desk&&!visited.has(chat.id)){
                visited.add(chat.id);chat=store.chat(chat.options.desk.parentChatId);
              }
              if(chat&&visible.has(chat.id))visible.add(id);
            }
          }
          json(res,{...state,...release?{packaged:true}:{},providers,providerPermissions:runner.preferences.all(),partialProviderPermissions:true,defaultWorkspace:workspaceDefault,active:runner.foreground().map(([id])=>id).filter(id=>visible.has(id)),asking:runner.asking().filter(id=>visible.has(id)),awaitingApproval:runner.awaitingApproval().filter(id=>visible.has(id)),collaboration:desktopLink.status(),magi:{version:'2.8.0',commit:'e95f14a4a1601008cee9a00aa2b5e78c49842794',modules:['宿主注册表','Markdown 渲染','KaTeX 公式资源']}});return;}
        if((path==='/api/notifications/sound'||path==='/api/notifications/chime.wav')&&['GET','HEAD'].includes(req.method)){
          const {bytes,type}=notifications.audio(url.searchParams.get('kind')??'complete',{
            preset:url.searchParams.get('preset'),revision:url.searchParams.get('v')});
          const headers={'Content-Type':type,'Cache-Control':'no-store','Accept-Ranges':'bytes'};
          const range=req.method==='GET'&&!req.headers['if-range']&&req.headers.range;
          if(range){
            const match=/^bytes=(\d*)-(\d*)$/.exec(range), total=bytes.length;
            const start=match?.[1]?Number(match[1]):Math.max(0,total-Number(match?.[2]));
            const end=match?.[1]&&match[2]?Math.min(total-1,Number(match[2])):total-1;
            if(!match||!match[1]&&!match[2]||!Number.isSafeInteger(start)||start>end){
              res.writeHead(416,{...headers,'Content-Range':`bytes */${total}`});res.end();return;
            }
            res.writeHead(206,{...headers,'Content-Range':`bytes ${start}-${end}/${total}`,'Content-Length':end-start+1});
            res.end(bytes.subarray(start,end+1));return;
          }
          res.writeHead(200,{...headers,'Content-Length':bytes.length});
          res.end(req.method==='HEAD'?undefined:bytes);return;
        }
        if(path==='/api/user-profile'||path==='/api/user-profile/avatar'){
          const avatarRoute=path.endsWith('/avatar');
          if(req.method==='GET'){
            if(avatarRoute){
              const asset=readAvatar(store,dataDir,url.searchParams.get('id'));
              res.writeHead(200,{'Content-Type':asset.type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
              res.end(asset.bytes);
            }else json(res,userProfile(store));
            return;
          }
          const action=avatarRoute?({POST:'upload',DELETE:'reset'})[req.method]:req.method==='PATCH'?'name':null;
          if(!action){json(res,{error:'请求方法无效'},405);return;}
          const input=await body(req,action==='upload'?avatarBodyLimit:4096);
          const result=await updateUserProfile(store,dataDir,action,input);
          broadcast('user-profile',result);
          json(res,result);return;
        }
        const notificationResult=await notifications.handle(req.method,path,(limit=16384,tooLarge)=>body(req,limit,tooLarge));
        if(notificationResult){json(res,notificationResult.data,notificationResult.status);return;}
        if((path==='/api/intimacy/asset'||path==='/api/intimacy/voice')&&req.method==='GET'){
          const asset=readBondAsset(dataDir,url.searchParams.get('file'),path.endsWith('/voice')?'voice':'image');
          if(!asset){json(res,{error:'羁绊媒体不存在'},404);return;}
          res.writeHead(200,{'Content-Type':asset.type,'Cache-Control':'private, no-cache','X-Content-Type-Options':'nosniff'});
          res.end(asset.bytes);return;
        }
        if(path==='/api/intimacy/assets'&&req.method==='POST'){
          const input=await body(req,Math.ceil(BOND_ASSET_LIMIT/3)*4+4096);
          const asset=importedBondAsset(input.filename,input.dataBase64);
          writeBondAsset(dataDir,asset.name,asset.bytes);
          json(res,{path:'assets/'+asset.name},201);return;
        }
        if(path==='/api/intimacy/state'&&req.method==='GET'){json(res,intimacy.state());return;}
        const bondPath=path.match(/^\/api\/intimacy\/companions\/([^/]+)$/);
        if(bondPath&&req.method==='GET'){json(res,intimacy.detail(bondPath[1]));return;}
        if(path==='/api/intimacy/interact'&&req.method==='POST'){json(res,intimacy.interact(await body(req,4096)));return;}
        if(path==='/api/intimacy/discover'&&req.method==='POST'){json(res,intimacy.discover(await body(req,Math.ceil(MEMORY_SNAPSHOT_LIMIT/3)*4+8192)));return;}
        if(path==='/api/intimacy/presence'&&req.method==='POST'){json(res,intimacy.presence(await body(req,8192)));return;}
        if(path==='/api/world/light-chat'&&req.method==='POST'){
          const {signal}=pluginRequest(req,res,url);
          const result=await worldLightChat.run(await body(req,4096),signal);
          if(result&&!signal.aborted)json(res,result);
          else if(!res.destroyed)res.end();
          return;
        }
        if(minigamePath&&req.method==='POST'){
          const action=minigamePath[1];
          // JSON string escaping may double the original chart size.
          const limit=action==='begin'?2*MAX_CHART_BYTES+4096:4096;
          json(res,intimacy.worldMinigame(action,await body(req,limit,'玩法开局参数无效')));return;
        }
        const forwarded=Object.keys(req.headers).some(key=>key==='forwarded'||key==='x-real-ip'||key.startsWith('x-forwarded-'));
        const localWorkshop=source==='local'&&!forwarded;
        const workflowPath=path==='/api/workflows/state'&&url.searchParams.get('surface')==='workbench'?'/api/workbench/workflows/state':path;
        let workflowInput;
        const workflowChatId=workflowPath==='/api/workbench/workflows/state'?url.searchParams.get('chatId'):null;
        const workflowResult=await workflows.handle(req.method,workflowPath,async()=>workflowInput=await body(req,400000),workflowChatId,localWorkshop);
        if(workflowResult){
          if(workflowResult.status===202&&workflowInput?.draftReceipt){
            const chatRun=/^\/api\/chats\/([\w-]+)\/(?:dispatch|collab\/run)$/.exec(path);
            const mountRun=/^\/api\/mounts\/([\w-]+)\/run$/.exec(path);
            const chatId=chatRun?.[1]??(mountRun&&workflows.mount(mountRun[1])?.chatId);
            if(chatId)drafts.consume(chatId,workflowInput.draftReceipt);
          }
          json(res,workflowResult.data,workflowResult.status);return;
        }
        const templateResult=await templates.handle(req.method,path,limit=>body(req,limit||4*1024*1024),localWorkshop);
        if(templateResult){
          if(templateResult.download)res.setHeader('Content-Disposition','attachment; filename="'+templateResult.download+'"');
          json(res,templateResult.data,templateResult.status);return;
        }
        const contextResult=await compactor.handle(req.method,path,()=>body(req,16384));
        if(contextResult){json(res,contextResult.data,contextResult.status);return;}
        const maintenanceResult=await maintenance.handle(req.method,path,null,url);
        if(maintenanceResult){json(res,maintenanceResult.data,maintenanceResult.status);return;}
        if(path==='/api/prompt-enhance'){
          if(req.method!=='POST'){json(res,{error:'enhance_request'},405);return;}
          if(!localWorkshop&&!(isRemoteChannel&&deviceId)){json(res,{error:'enhance_request'},403);return;}
          const {signal}=pluginRequest(req,res,url,source);
          json(res,await promptEnhancer.generate(await body(req,90000),signal));
          return;
        }
        if(path.startsWith('/api/voice/')){
          if(req.method!=='POST'){json(res,{error:'voice_request'},405);return;}
          if(!localWorkshop&&!(isRemoteChannel&&deviceId)){json(res,{error:'voice_desktop'},403);return;}
          const action=path.slice('/api/voice/'.length);
          const input=await body(req,action==='audio'?90000:16384);
          const {signal}=pluginRequest(req,res,url,source);
          json(res,await voice.request(action,input,{plugins,signal,device:deviceId}));
          return;
        }
        if(path==='/api/workshop'||path.startsWith('/api/workshop/')){
          const {signal}=pluginRequest(req,res,url,source);
          const result=await handleWorkshop({workshop,path,method:req.method,read:limit=>body(req,limit),local:localWorkshop,signal});
          if(result.body)sendBytes(res,200,{'Content-Type':result.type,'Cache-Control':result.noStore?'no-store':'private, no-cache'},result.body);
          else json(res,result.data);
          return;
        }
        if(!localWorkshop&&((path==='/api/world/portrait'&&['POST','DELETE'].includes(req.method))||
          (workshop.managed&&req.method==='POST'&&path==='/api/world/art'))){
          json(res,{error:'此操作仅限本机同源请求'},403);return;
        }
        if(path==='/api/plugins'&&req.method==='GET'){json(res,await plugins.manifest());return;}
        if(path==='/api/plugins/catalog'&&req.method==='GET'){await plugins.queue;json(res,plugins.listCatalog());return;}
        if(path.startsWith('/api/plugins/user/')){
          if(isRemoteChannel||forwarded){json(res,{error:'此操作仅限电脑端'},403);return;}
          if(path==='/api/plugins/user/import'&&req.method==='POST'){
            // A single UTF-8 byte may occupy six bytes in escaped JSON.
            const input=await body(req,6*1024*1024+4096,'插件请求内容过大');
            if(!input||typeof input!=='object'||Array.isArray(input)){json(res,{error:'插件导入请求无效'},400);return;}
            json(res,{ok:true,...await plugins.importUserPlugin(input)});return;
          }
          if(path==='/api/plugins/user/open'&&req.method==='POST'){
            await mkdir(plugins.userDir,{recursive:true});
            await fileActions.openFolder(plugins.userDir);
            json(res,{ok:true});return;
          }
          if(path==='/api/plugins/user/reload'&&req.method==='POST'){
            const {failed}=await plugins.reload();
            json(res,{ok:true,catalog:plugins.listCatalog(),manifest:plugins.listUi(),failed});return;
          }
          const userPlugin=path.match(/^\/api\/plugins\/user\/([a-z0-9-]{1,41})$/);
          if(userPlugin&&req.method==='DELETE'){
            json(res,{ok:true,...await plugins.removeUserPlugin(userPlugin[1])});return;
          }
          json(res,{error:'插件管理接口不存在'},404);return;
        }
        if(path==='/api/plugins/chat-toolbar/order'&&req.method==='PATCH'){
          if(isRemoteChannel){json(res,{error:'此操作仅限电脑端'},403);return;}
          json(res,await plugins.moveToolbarPlugin((await body(req,4096))||{}));return;
        }
        const pluginToggle=path.match(/^\/api\/plugins\/([a-z0-9-]+)$/);
        if(pluginToggle&&req.method==='PATCH'){
          if(isRemoteChannel||forwarded||(!localWorkshop&&plugins.packages.has(pluginToggle[1]))){
            json(res,{error:'此操作仅限电脑端'},403);return;
          }
          const input=await body(req,4096);
          json(res,{ok:true,...await plugins.setEnabled(pluginToggle[1],input?.enabled,{confirmed:input?.confirmed})});return;
        }
        const pluginBodyLimit=(path==='/api/world/avatar'||path==='/api/world/prop')?96*1024*1024:path==='/api/world/portrait'?33*1024*1024:path==='/api/world/companion-avatar'?16*1024*1024:4*1024*1024;
        const pluginResult=await plugins.handle(req.method,path,limit=>body(req,Math.min(Number(limit)||pluginBodyLimit,96*1024*1024)),
          pluginRequest(req,res,url,source,!isRemoteChannel&&!forwarded));
        if(pluginResult?.status===200&&path==='/api/world/state'&&req.method==='GET'){
          json(res,{...pluginResult.data,attentionTargets:worldAttentionTargets(store,runner)},200,pluginResult.headers);return;
        }
        if(pluginResult){sendPlugin(res,pluginResult);return;}
        if(path==='/api/collaboration/profiles'&&req.method==='GET'){json(res,{...profiles.status(),windowMode:windowLauncher.mode});return;}
        if(['/api/collaboration/profiles/login','/api/collaboration/profiles/register'].includes(path)&&req.method==='POST'){json(res,await profiles.login(await body(req,4096),path.endsWith('/register')));return;}
        if(path==='/api/collaboration/profiles/forget'&&req.method==='POST'){json(res,await profiles.forget((await body(req,4096)).profileId));return;}
        if(path==='/api/collaboration/windows'&&req.method==='POST'){const input=await body(req,4096),result=await groupWindows.create(Object.hasOwn(input,'profileId')?input.profileId:profiles.lastProfile);json(res,{...result,url:base+'/group-windows/'+result.windowId,windowMode:windowLauncher.mode});return;}
        if(path==='/api/collaboration/hosting'&&req.method==='GET'){json(res,await hosting.status());return;}
        if(path==='/api/collaboration/hosting'&&req.method==='PATCH'){json(res,await hosting.configure(await body(req,4096)));return;}
        if(path==='/api/collaboration/hosting/start'&&req.method==='POST'){await body(req,4096);json(res,await hosting.start());return;}
        if(path==='/api/collaboration/hosting/stop'&&req.method==='POST'){await body(req,4096);json(res,await hosting.stop());return;}
        if(path==='/api/collaboration/hosting/accounts'&&req.method==='GET'){json(res,{accounts:hosting.accounts()});return;}
        if(path==='/api/collaboration/hosting/accounts'&&req.method==='POST'){json(res,await hosting.accountAction('create',await body(req,4096)));return;}
        if(['/api/collaboration/hosting/accounts/password','/api/collaboration/hosting/accounts/disabled'].includes(path)&&req.method==='POST'){json(res,await hosting.accountAction(path.endsWith('/password')?'password':'disabled',await body(req,4096)));return;}
        if(path==='/api/collaboration/status'&&req.method==='GET'){json(res,{...desktopLink.status(),accountCenter:desktopAccount.status(),windowMode:windowLauncher.mode});return;}
        if(path==='/api/collaboration/account/login'&&req.method==='POST'){json(res,await desktopAccount.login(await body(req,4096)));return;}
        if(path==='/api/collaboration/account/register'&&req.method==='POST'){json(res,await desktopAccount.login(await body(req,4096),true));return;}
        if(path==='/api/collaboration/account/logout'&&req.method==='POST'){json(res,await desktopAccount.logout());return;}
        if(path==='/api/collaboration/groups'&&req.method==='GET'){json(res,{servers:await desktopAccount.groups()});return;}
        if(path==='/api/collaboration/last-group'&&req.method==='GET'){json(res,await desktopAccount.lastGroup());return;}
        if(path==='/api/collaboration/join'&&req.method==='POST'){json(res,await desktopAccount.join(await body(req,4096)));return;}
        if(path==='/api/collaboration/create'&&req.method==='POST'){json(res,await desktopAccount.create(await body(req,4096)));return;}
        if(path==='/api/collaboration/invite'&&req.method==='POST'){json(res,await desktopAccount.invite(await body(req,4096)));return;}
        if(path==='/api/collaboration/window-ticket'&&req.method==='POST'){json(res,await desktopAccount.window(await body(req,4096)));return;}
        if(path==='/api/collaboration/window'&&req.method==='POST'){const input=await body(req,4096);if(input.windowId){groupWindows.view(input.windowId);json(res,await windowLauncher.openLocal(base+'/group-windows/'+input.windowId));}else json(res,await windowLauncher.open(input.hubUrl,input.launchCode,input.roomId));return;}
        if(path==='/api/collaboration/connect'&&req.method==='POST'){const input=await body(req,20000);json(res,desktopAccount.issuer?await desktopAccount.bind(input):await desktopLink.connect(input));return;}
        if(path==='/api/collaboration/disconnect'&&req.method==='POST'){json(res,await desktopLink.disconnect((await body(req,4096)).server));return;}
        if(path==='/api/live'&&req.method==='GET'){
          const id=url.searchParams.get('chatId');
          const workbench=url.searchParams.get('surface')==='workbench',chat=id&&store.chat(id);
          if(id&&(!/^[\w-]{1,100}$/.test(id)||!chat||(workbench&&(!chat.project_bound||chat.options?.desk))))throw Object.assign(new Error('对话不存在'),{status:404});
          if(id)runner.refreshContext(id).catch(()=>{});
          const follow=id?(url.searchParams.get('follow')||'').split(',').filter(x=>/^[\w-]{1,100}$/.test(x)).slice(0,20):[];
          // have=<id>:<revision>: the page holds the running reply, so it gets only what changed.
          const held=/^([\w-]{1,100}):(\d{1,15})$/.exec(url.searchParams.get('have')||''),have=held?{id:held[1],revision:Number(held[2])}:null;
          const packet=runner.live(id,follow,have);
          const chatStatuses=store.chatStatus.summaries(workbench);
          if(workbench){
            const visible=new Set(chatStatuses.map(row=>row.id));
            for(const key of ['active','asking','awaitingApproval'])packet[key]=packet[key].filter(id=>visible.has(id));
          }
          json(res,{...(isRemoteChannel&&runner.active.get(id)?.turnMcp?remoteRun(packet):packet),chatStatuses});return;
        }
        if(path==='/api/memory-sync'&&req.method==='GET'){json(res,memorySync.status());return;}
        if(path==='/api/memory-sync'&&req.method==='PATCH'){json(res,await memorySync.configure(await body(req,4096)));return;}
        if(path==='/api/memory-sync/run'&&req.method==='POST'){json(res,await memorySync.sync());return;}
        if(path==='/api/memory-sync/resolve'&&req.method==='POST'){const data=await body(req,16384);json(res,await memorySync.resolve(data.key,data));return;}
        if(path==='/api/workbench/memory-scan/chats'&&req.method==='GET'){json(res,memoryScan.chats());return;}
        if(path==='/api/workbench/memory-scan'&&req.method==='GET'){json(res,memoryScan.status());return;}
        if(path==='/api/workbench/memory-scan'&&req.method==='POST'){json(res,memoryScan.start(await body(req,1024*1024)),202);return;}
        if(path==='/api/workbench/memory-scan/stop'&&req.method==='POST'){json(res,memoryScan.stop(await body(req,1024)));return;}
        if(path==='/api/memories'&&req.method==='GET'){
          json(res,store.memory.list({view:url.searchParams.get('view')||'confirmed',search:url.searchParams.get('search')||'',offset:Number(url.searchParams.get('offset')||0),limit:Number(url.searchParams.get('limit')||50),projectId:url.searchParams.has('project')?(url.searchParams.get('project')||null):undefined}));return;
        }
        if(path==='/api/context/preferences'&&req.method==='GET'){json(res,store.instructions.get());return;}
        if(path==='/api/context/preferences'&&req.method==='PATCH'){json(res,store.instructions.update(null,await body(req,30000)));broadcast('refresh',{});return;}
        const ruleChange=path.match(/^\/api\/workbench\/projects\/([\w-]+)\/requirements\/changes\/([\w-]+)$/);
        if(ruleChange&&req.method==='POST'){
          const result=store.workbench.resolveRequirementChange(ruleChange[1],ruleChange[2],await body(req,64000));
          json(res,{...result,legacy_sources:store.workbench.requirementSources(ruleChange[1])});
          broadcast('refresh',{});return;
        }
        const requirementRoute=path.match(/^\/api\/(?:workbench\/)?projects\/([\w-]+)\/requirements$/);
        if(requirementRoute&&path.startsWith('/api/workbench/')&&!store.workbench.get(requirementRoute[1]))throw Object.assign(new Error('项目不存在'),{status:404});
        if(requirementRoute&&req.method==='GET'){
          const id=requirementRoute[1],rules=store.instructions.get(id);
          json(res,path.startsWith('/api/workbench/')?{...rules,legacy_sources:store.workbench.requirementSources(id)}:rules);return;
        }
        if(requirementRoute&&req.method==='PATCH'){json(res,store.instructions.update(requirementRoute[1],await body(req,30000)));broadcast('refresh',{});return;}
        if(path==='/api/context/history/search'&&req.method==='POST'){json(res,store.search.search(await body(req,4096)));return;}
        if(path==='/api/context/history/read'&&req.method==='POST'){const data=await body(req,4096),projectId=data.projectId||null;delete data.projectId;const all=data.all===true;delete data.all;json(res,store.search.read(data,projectId,{all}));return;}
        if(path==='/api/memories'&&req.method==='POST'){
          const data=await body(req,16384);if(data.confirmed!==undefined&&typeof data.confirmed!=='boolean')throw new Error('确认状态无效');
          json(res,store.memory.create(data,{confirmed:data.confirmed===true}),201);broadcast('refresh',{});return;
        }
        if(path==='/api/memories/config'&&req.method==='PATCH'){
          json(res,store.memory.configure(await body(req,1024)));broadcast('refresh',{});return;
        }
        const memoryRoute=path.match(/^\/api\/memories\/([\w-]+)$/);
        if(memoryRoute&&req.method==='GET'){json(res,store.memory.get(memoryRoute[1]));return;}
        if(memoryRoute&&req.method==='PATCH'){json(res,store.memory.update(memoryRoute[1],await body(req,16384)));broadcast('refresh',{});return;}
        if(memoryRoute&&req.method==='DELETE'){json(res,store.memory.remove(memoryRoute[1],(await body(req,1024)).revision));broadcast('refresh',{});return;}
        if(setupRoute){
          const action=setupRoute[1];
          if(req.method!==(action?'POST':'GET')){json(res,{error:'请求方法无效'},405);return;}
          if(url.search){json(res,{error:'接入请求参数无效'},400);return;}
          const result=action?await providerSetup[action](await body(req,action==='path'?256000:4096)):providerSetup.info(setupLocal);
          json(res,result);return;
        }
        if(path==='/api/providers/refresh'&&req.method==='POST'){registry.modelCatalog?.invalidate();const providers=await registry.list(true);json(res,providers);return;}
        const customProviderRoute=path.match(/^\/api\/providers\/custom\/([\w-]+)$/);
        if(path==='/api/providers/acp-registry'&&req.method==='GET'){
          if(isRemoteChannel)throw Object.assign(new Error('此操作仅限电脑端'),{status:403});
          json(res,await registry.registryAgents(url.searchParams.get('refresh')==='1'));return;
        }
        const registryAdd=path.match(/^\/api\/providers\/acp-registry\/([a-z][a-z0-9-]{0,63})$/);
        if(registryAdd&&req.method==='POST'){
          if(isRemoteChannel)throw Object.assign(new Error('此操作仅限电脑端'),{status:403});
          const provider=await registry.addFromRegistry(registryAdd[1]);
          workflows.broadcast('providers');broadcast('refresh',{});json(res,provider,201);return;
        }
        if(path==='/api/providers/custom'&&req.method==='POST'){
          if(isRemoteChannel)throw Object.assign(new Error('此操作仅限电脑端'),{status:403});
          const provider=await registry.createCustom(await body(req,256000));
          workflows.broadcast('providers');broadcast('refresh',{});json(res,provider,201);return;
        }
        if(customProviderRoute&&req.method==='DELETE'){
          if(isRemoteChannel)throw Object.assign(new Error('此操作仅限电脑端'),{status:403});
          const [,id]=customProviderRoute;
          if(!isCustomAcpProviderId(id))throw Object.assign(new Error('自定义 ACP CLI 不存在'),{status:404});
          requireRegisteredProvider(store,id);
          if([...runner.active.values()].some(run=>run.provider===id)||workflows.usesRunningProvider(id))
            throw Object.assign(new Error('该工具有运行中的对话或工位，请等任务结束再删除。'),{status:409});
          registry.removeCustom(id);
          workflows.broadcast('providers');broadcast('refresh',{});json(res,{ok:true});return;
        }
        const permissionPreference=path.match(/^\/api\/providers\/([\w-]+)\/permissions$/);
        if(permissionPreference&&req.method==='PATCH'){
          requireRegisteredProvider(store,permissionPreference[1]);
          const {applyToChats=true,partial=false,...values}=await body(req,4096);
          json(res,workflows.syncProviderPermissions(permissionPreference[1],values,{applyToChats,partial}));
          broadcast('refresh',{});return;
        }
        if(path==='/api/attachments/batch'&&req.method==='POST'){
          const ids=clipboardIds((await body(req,4096))?.ids), found=[], missing=[];
          for(const id of ids){
            const row=attachments.get(id);
            if(row)found.push(row);else missing.push(id);
          }
          json(res,{attachments:found,missing});return;
        }
        if(path==='/api/attachments/clipboard'&&req.method==='POST'||
           path==='/api/attachments/clipboard/sequence'&&req.method==='GET'){
          if(isRemoteChannel){json(res,{error:'此操作仅限电脑端'},403);return;}
          if(process.platform!=='win32'&&!customClipboardActions){json(res,{error:'系统剪贴板文件复制仅支持 Windows'},501);return;}
          res.setHeader('Cache-Control','no-store');
          if(req.method==='GET'){json(res,{ok:true,sequence:await clipboardActions.sequence()});return;}
          const ids=clipboardIds((await body(req,4096))?.ids);
          json(res,await copyAttachments(attachments,ids,clipboardActions));return;
        }
        if(path==='/api/attachments'&&req.method==='POST'){json(res,await attachments.upload(await body(req)),201);return;}
        if(path==='/api/attachments/folder'&&req.method==='POST'){json(res,await attachments.folder((await body(req)).path),201);return;}
        if(path==='/api/files/image'&&['GET','HEAD'].includes(req.method)){
          if(req.headers.origin&&req.headers.origin!==base){json(res,{error:'拒绝跨站请求'},403);return;}
          const chatId=url.searchParams.get('chatId'),chat=chatId?store.chat(chatId):null;
          if(chatId&&!chat)throw Object.assign(new Error('对话不存在'),{status:404});
          if(chat&&!chat.workspace)throw new Error('当前对话没有工作目录');
          const file=await fileActions.readImage(url.searchParams.get('reference'),chat?.workspace||workspaceDefault);
          if(file.ambiguous){json(res,{error:'找到多个匹配文件',resolve:file},409);return;}
          const download=url.searchParams.get('download')==='1';
          const ascii=file.name.replace(/[^\x20-\x7e]|["\\]/g,'_');
          const name=encodeURIComponent(file.name);
          const headers={
            'Content-Type':file.mime,'Cache-Control':'private, no-store',ETag:file.etag,
            'Content-Disposition':`${download?'attachment':'inline'}; filename="${ascii}"; filename*=UTF-8''${name.replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())}`,
            'X-Starport-File-Path':encodeURIComponent(file.path),'X-Starport-File-Name':name
          };
          if(file.mime==='image/svg+xml')headers['Content-Security-Policy']="default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
          if(!download&&String(req.headers['if-none-match']||'').split(',').some(value=>{
            const tag=value.trim();return tag==='*'||tag.replace(/^W\//,'')===file.etag;
          })){
            res.writeHead(304,headers);res.end();return;
          }
          res.writeHead(200,{...headers,'Content-Length':file.bytes.length});
          res.end(req.method==='HEAD'?undefined:file.bytes);return;
        }
        const fileActionRoute=path.match(/^\/api\/files\/(resolve|open|run|reveal|open-with|open-tex-default)$/);
        if(fileActionRoute&&req.method==='POST'){
          if(fileActionRoute[1]==='open-tex-default'&&!localWorkshop)throw Object.assign(new Error('此操作仅限本机同源请求'),{status:403});
          const data=await body(req,16384),chat=data.chatId?store.chat(data.chatId):null;
          if(data.chatId&&!chat)throw Object.assign(new Error('对话不存在'),{status:404});
          if(chat&&!chat.workspace)throw new Error('当前对话没有工作目录');
          const workspace=chat?.workspace||workspaceDefault,action=fileActionRoute[1];
          json(res,action==='resolve'?await fileActions.resolve(data.reference,workspace):await fileActions.perform(action,data.reference,workspace));return;
        }
        const attachmentRoute=path.match(/^\/api\/attachments\/([\w-]+)(?:\/(preview|download))?$/);
        if(attachmentRoute&&req.method==='GET'){
          const row=attachments.raw(attachmentRoute[1]);if(!row)throw new Error('附件不存在，请重新选择');
          if(!attachmentRoute[2]){json(res,attachments.metadata(row));return;}
          if(['folder','web'].includes(row.kind)){json(res,{...attachments.metadata(row),text:row.kind==='web'?row.data:''});return;}
          if(attachmentRoute[2]==='preview'&&row.kind==='file'&&row.mime==='text/plain'&&extname(row.name).toLowerCase()==='.txt'){
            json(res,{...attachments.metadata(row),text:Buffer.from(row.data,'base64').toString('utf8')});return;
          }
          const inline=attachmentRoute[2]==='preview'&&row.mime.startsWith('image/');
          res.writeHead(200,{'Content-Type':inline?row.mime:'application/octet-stream','Content-Disposition':`${inline?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,'Cache-Control':'private, no-store'});res.end(Buffer.from(row.data,'base64'));return;
        }
        const externalResult=await handleExternalToolRoutes(externalRoutes,req.method,path,limit=>body(req,limit));
        if(externalResult){json(res,externalResult.data,externalResult.status);return;}
        const editRoute=path.match(/^\/api\/(workbench\/)?chats\/([\w-]+)\/messages\/([\w-]+)\/edit$/);
        if(editRoute&&req.method==='POST'){
          json(res,await runner.editMessage(editRoute[2],editRoute[3],await body(req),{workbench:!!editRoute[1]}),202);return;
        }
        if(path.startsWith('/api/workbench/')){
          const projects=store.workbench;
          const branchRoute=path.match(/^\/api\/workbench\/chats\/([\w-]+)\/branch$/);
          if(branchRoute&&req.method==='POST'){
            const {messageId}=await body(req,4096);
            const chat=store.branchChat(branchRoute[1],messageId,{workbench:true});
            json(res,chat,201);broadcast('refresh',{chatId:chat.id});return;
          }
          if(path==='/api/workbench/legacy-projects'&&req.method==='GET'){json(res,projects.legacyProjects(url.searchParams.get('project_id')));return;}
          const legacy=path.match(/^\/api\/workbench\/legacy-projects\/([\w-]+)$/);
          if(legacy&&req.method==='GET'){
            const target=url.searchParams.get('project_id');
            const project=projects.legacyProjects(target).find(p=>p.id===legacy[1])||projects.deletedSources(target,legacy[1])[0];
            if(!project)throw Object.assign(new Error('旧目录资料不存在'),{status:404});
            if(project.source_deleted||project.source_unavailable){
              const memories={items:[],counts:{confirmed:0,candidate:0,profile:0},total:0,offset:0,limit:50,epoch:store.memory.epoch,...store.memory.config()};
              json(res,{project,requirements:{content:'',pending_content:null},memories,memory_conflicts:target?projects.memoryConflicts(project.id,target):[],deleted_copies:target?projects.deletedCopies(project.id,target):[]});return;
            }
            const memories=store.memory.list({projectId:project.id,view:url.searchParams.get('view')||'confirmed',search:url.searchParams.get('search')||'',offset:Number(url.searchParams.get('offset')||0)});
            json(res,{project,requirements:store.instructions.get(project.id),memories,memory_conflicts:target?projects.memoryConflicts(project.id,target):[],deleted_copies:target?projects.deletedCopies(project.id,target):[]});return;
          }
          const deletion=path.match(/^\/api\/workbench\/legacy-projects\/([\w-]+)\/resolve-deletion$/);
          if(deletion&&req.method==='POST'){json(res,projects.resolveDeletion(deletion[1],await body(req,4096)));broadcast('refresh',{});return;}
          const claim=path.match(/^\/api\/workbench\/legacy-projects\/([\w-]+)\/claim$/);
          if(claim&&req.method==='POST'){json(res,projects.claim(claim[1],(await body(req,4096)).project_id));broadcast('refresh',{});return;}
          if(path==='/api/workbench/direct-gear'&&req.method==='POST'){
            const {projectId,companionId,gearId}=await body(req,4096);
            if(projectId&&!projects.get(projectId))throw Object.assign(new Error('项目不存在'),{status:404});
            workflows.rememberWorkbenchGear(projectId,companionId,gearId);
            json(res,{lastDirectGearIds:workflows.lastDirectGearIds(true)});
            workflows.broadcast('directGear');return;
          }
          const binding=path.match(/^\/api\/workbench\/chats\/([\w-]+)\/companion$/);
          if(binding&&req.method==='POST'){
            const input=await body(req,4096),chat=store.chat(binding[1]);
            if(!chat?.project_bound||chat.options?.desk)throw Object.assign(new Error('对话不存在'),{status:404});
            if(runner.active.has(chat.id)||workflows.busy(chat.id))throw Object.assign(new Error('请等待本轮结束后再切换档位'),{status:409});
            const updated=workflows.bindWorkbenchCompanion(chat,input);
            json(res,{chat:updated,companionGears:updated.companionGears,chatCompanions:workflows.workbenchBindings(),lastDirectGearIds:workflows.lastDirectGearIds(true)});
            broadcast('refresh',{chatId:chat.id});workflows.broadcast('chat-companion',chat.id);return;
          }
          const memoryScope=path.match(/^\/api\/workbench\/(?:projects\/([\w-]+)\/memories|long-term-memories)(?:\/([\w-]+))?$/);
          if(memoryScope){
            const scope=memoryScope[1]||null,id=memoryScope[2];
            if(scope&&!projects.get(scope))throw Object.assign(new Error('项目不存在'),{status:404});
            if(id&&store.memory.get(id).project_id!==scope)throw Object.assign(new Error('记忆不在当前范围'),{status:404});
            if(req.method==='GET'){
              json(res,id?store.memory.get(id):store.memory.list({projectId:scope,view:url.searchParams.get('view')||'confirmed',search:url.searchParams.get('search')||'',offset:Number(url.searchParams.get('offset')||0),limit:Number(url.searchParams.get('limit')||50)}));return;
            }
            if(!id&&req.method==='POST'){json(res,store.memory.create({...await body(req,16384),project_id:scope},{confirmed:true}),201);broadcast('refresh',{});return;}
            if(id&&req.method==='PATCH'){json(res,store.memory.update(id,await body(req,16384)));broadcast('refresh',{});return;}
            if(id&&req.method==='DELETE'){json(res,store.memory.remove(id,(await body(req,1024)).revision));broadcast('refresh',{});return;}
          }
          const memoryLimits=path.match(/^\/api\/workbench\/projects\/([\w-]+)\/companion-memory(?:\/([\w-]+))?$/);
          if(memoryLimits){
            const [,projectId,companionId]=memoryLimits;
            if(!projects.get(projectId))throw Object.assign(new Error('项目不存在'),{status:404});
            if(req.method==='GET'&&!companionId){
              const limits=store.db.prepare(`SELECT companion_id,memory_read,memory_propose
                FROM project_companion_memory WHERE project_id=? ORDER BY companion_id`).all(projectId);
              json(res,limits.map(row=>({id:row.companion_id,name:workflows.companion(row.companion_id)?.name||row.companion_id,
                read:!!row.memory_read,propose:!!row.memory_propose})));return;
            }
            if(req.method==='DELETE'&&companionId){
              const removed=store.db.prepare('DELETE FROM project_companion_memory WHERE project_id=? AND companion_id=?').run(projectId,companionId);
              if(removed.changes)broadcast('refresh',{});
              json(res,{ok:true});return;
            }
          }
          const route=path.match(/^\/api\/workbench\/projects(?:\/([\w-]+))?$/);
          if(route){
            const id=route[1],method=req.method;
            if(method==='GET'){const result=id?projects.get(id):projects.list();if(!result)throw Object.assign(new Error('项目不存在'),{status:404});json(res,result);return;}
            if(method==='DELETE'&&id){
              const removed=await workflows.stopProject(id,()=>{
                if(store.db.prepare('SELECT id FROM chats WHERE project_id=?').all(id).some(c=>isBusy(c.id)))throw Object.assign(new Error('请等待运行结束后删除项目'),{status:409});
                return projects.remove(id);
              });
              json(res,removed);workflows.broadcast('mounts');broadcast('refresh',{});return;
            }
            if((method==='POST'&&!id)||(method==='PATCH'&&id)){
              const input=await body(req,64000);
              if(input.workspace)input.workspace=await directoryPath(input.workspace);
              if(input.workspaces!==undefined){
                if(!Array.isArray(input.workspaces)||input.workspaces.length>24)throw new Error('文件夹列表无效');
                input.workspaces=await Promise.all(input.workspaces.map(directory=>directoryPath(directory)));
              }
              if((input.workspaces!==undefined||input.workspace!==undefined)&&id&&store.db.prepare('SELECT id FROM chats WHERE project_id=? AND follow_project=1').all(id).some(c=>isBusy(c.id)))throw Object.assign(new Error('请等待运行结束后更换项目目录'),{status:409});
              const result=id?projects.update(id,input):projects.create(input);
              json(res,result,id?200:201);broadcast('refresh',{});return;
            }
          }
          const ordering=path.match(/^\/api\/workbench\/projects\/([\w-]+)\/move$/);
          if(ordering&&req.method==='POST'){projects.reorder(ordering[1],(await body(req,4096)).before??null);json(res,{ok:true});broadcast('refresh',{});return;}
          const assignment=path.match(/^\/api\/workbench\/chats\/([\w-]+)\/project$/);
          if(assignment&&req.method==='PUT'){
            const {project_id}=await body(req,4096);
            if(isBusy(assignment[1]))throw Object.assign(new Error('请等待运行结束后移动对话'),{status:409});
            const moved=projects.moveChat(assignment[1],project_id);
            json(res,moved);workflows.broadcast('mounts',moved.id);broadcast('refresh',{chatId:moved.id});return;
          }
          const move=path.match(/^\/api\/workbench\/chats\/([\w-]+)\/move$/);
          if(move&&req.method==='POST'){store.moveChat(move[1],(await body(req,4096)).before??null,true);json(res,{ok:true});broadcast('refresh',{order:true});return;}
          const folderRoute=path.match(/^\/api\/workbench\/chats\/([\w-]+)\/folders$/);
          if(folderRoute&&req.method==='PUT'){
            const id=folderRoute[1],data=await body(req,64000);
            if(data.follow_project!==true&&(!Array.isArray(data.folders)||data.folders.length>24))throw new Error('文件夹列表无效');
            const dirs=data.follow_project===true?null:await Promise.all(data.folders.map(dir=>directoryPath(dir)));
            const primary=data.workspace?await directoryPath(data.workspace):data.workspace;
            if(isBusy(id))throw Object.assign(new Error('请等待运行结束后更换目录'),{status:409});
            json(res,projects.folders(id,dirs,primary));broadcast('refresh',{chatId:id});return;
          }
        }
        if(path==='/api/projects'&&req.method==='GET'){json(res,projectFolders.list());return;}
        // Explicitly adding a folder remains available before starting its first chat.
        if(path==='/api/projects'&&req.method==='POST'){
          const data=await body(req,16384),result=await projectFolders.mark(data.workspace);
          json(res,{...result.project,created:result.created,warning:result.warning},result.created?201:200);broadcast('refresh',{});return;
        }
        const projectRoute=path.match(/^\/api\/projects\/([\w-]+)\/(unmark|attach)$/);
        if(projectRoute&&req.method==='POST'){
          const data=await body(req,16384),result=projectRoute[2]==='unmark'?projectFolders.unmark(projectRoute[1]):await projectFolders.attach(projectRoute[1],data.workspace);
          json(res,result);broadcast('refresh',{});return;
        }
        // A conversation shows the reference folders inherited from its project.
        if(path==='/api/knowledge'&&req.method==='GET'){
          const scope=url.searchParams.get('scope'),owner=url.searchParams.get('owner')||'';
          if(!KNOWLEDGE_SCOPES.includes(scope)||store.knowledge.ownerName(scope,owner)===null)throw Object.assign(new Error('知识库位置不存在'),{status:404});
          const projectId=scope==='chat'?store.chat(owner)?.project_id:null;
          json(res,{folders:store.knowledge.list(scope,owner),inherited:projectId?{scope:'project',owner:projectId,name:store.knowledge.ownerName('project',projectId),folders:store.knowledge.list('project',projectId)}:null});return;
        }
        if(path==='/api/knowledge'&&req.method==='POST'){const data=await body(req,16384);json(res,store.knowledge.add(data.scope,data.owner,data.path),201);return;}
        const knowledgeRoute=path.match(/^\/api\/knowledge\/([\w-]+)$/);
        if(knowledgeRoute&&req.method==='DELETE'){store.knowledge.remove(knowledgeRoute[1]);json(res,{ok:true});return;}
        if(path==='/api/folders'&&req.method==='GET'){json(res,projectFolders.describe(await browseFolders(url.searchParams.get('path'),dirname(root))));return;}
        if(path==='/api/folders'&&req.method==='POST'){const data=await body(req,16384);json(res,await createFolder(data.parent,data.name),201);return;}
        // Renames the folder on disk together with every Starport reference to it.
        if(path==='/api/folders/rename'&&req.method==='POST'){const data=await body(req,16384);json(res,await projectFolders.renameFolder(data.path,data.name,{isBusy}));broadcast('refresh',{});return;}
        // Things dropped into the folder picker: a file's bytes (a copy), a request to move the original
        // a dropped file came from, or a web image to download. Never overwrites an existing file.
        if(path==='/api/workbench/first-theme'&&req.method==='POST'&&!isRemoteChannel){
          store.setSetting('workbench.firstTheme',false);json(res,{ok:true});return;
        }
        if(path==='/api/window-storage'&&req.method==='PUT'){store.setSetting(STORAGE_SETTING,storageEntries(await body(req,STORAGE_LIMIT)));json(res,{saved:true});return;}
        if(path==='/api/open-external'&&req.method==='POST'){json(res,await openUrl((await body(req,16384)).url));return;}
        if(path==='/api/folders/receive'&&req.method==='POST'){json(res,await receiveFile(url.searchParams.get('folder'),url.searchParams.get('name'),req),201);return;}
        if(path==='/api/folders/move-dropped'&&req.method==='POST'){const data=await body(req,262144);json(res,await moveDropped(data.folder,data.files));return;}
        if(path==='/api/folders/fetch-image'&&req.method==='POST'){const data=await body(req,16384);json(res,await fetchImage(data.folder,data.url),201);return;}
        if(path==='/api/folders/open'&&req.method==='POST'){json(res,await fileActions.openFolder(await directoryPath((await body(req,16384)).path)));return;}
        const runtimeRoute=path.match(/^\/api\/providers\/([\w-]+)\/runtime$/);
        if(runtimeRoute&&isProviderId(runtimeRoute[1])&&req.method==='GET'){
          const id=runtimeRoute[1];
          requireRegisteredProvider(store,id);
          const snapshot=await registry.snapshot?.(id,undefined,{allowUnreachable:true});
          const version=url.searchParams.get('details')==='1'&&snapshot?await registry.probe(id):null;
          const runtimeId=version?.runtimeId||snapshot?.fingerprint;
          const verification=snapshot?(version?version.verification||null:registry.verification(id,snapshot.runtime,snapshot.fingerprint)):null;
          json(res,snapshot?{runtimeId,verification,...version?{details:version}:{}}:{});
          return;
        }
        const modelsRoute=path.match(/^\/api\/providers\/([\w-]+)\/models$/);
        if(modelsRoute&&isProviderId(modelsRoute[1])&&req.method==='GET'){
          requireRegisteredProvider(store,modelsRoute[1]);
          const cwd=await directoryPath(url.searchParams.get('workspace')||workspaceDefault);
          const method=url.searchParams.get('preferCache')==='1'&&registry.modelsForMenu?'modelsForMenu':'models';
          json(res,await registry[method](modelsRoute[1],cwd,url.searchParams.get('refresh')==='1'));return;
        }
        const providerRoute=path.match(/^\/api\/providers\/([\w-]+)$/);
        const usageRoute=path.match(/^\/api\/providers\/([\w-]+)\/usage$/);
        if(usageRoute&&isProviderId(usageRoute[1])&&req.method==='GET'){
          requireRegisteredProvider(store,usageRoute[1]);
          const cwd=await directoryPath(url.searchParams.get('workspace')||workspaceDefault),service=url.searchParams.get('service')||'';
          if(service.length>500)throw new Error('模型服务名称过长');
          json(res,await registry.usage(usageRoute[1],cwd,{provider:service,...url.searchParams.get('refresh')==='1'?{refresh:true}:{}}));return;
        }
        if(providerRoute&&isProviderId(providerRoute[1])&&req.method==='PUT'){
          const [,id]=providerRoute,custom=isCustomAcpProviderId(id);
          if(custom&&isRemoteChannel)throw Object.assign(new Error('此操作仅限电脑端'),{status:403});
          requireRegisteredProvider(store,id);
          registry.configure(id,await body(req,256000));
          const provider=await registry.probe(id,true);
          if(custom){workflows.broadcast('providers');broadcast('refresh',{});}
          json(res,provider);return;
        }
        const projectDeleteRoute=path.match(/^\/api\/workbench\/projects\/([\w-]+)(?:\/(delete))?$/);
        if(projectDeleteRoute&&(req.method==='DELETE'||(projectDeleteRoute[2]==='delete'&&req.method==='POST'))){
          const gid=projectDeleteRoute[1],data=req.method==='POST'?await body(req,16384):{mode:url.searchParams.get('mode')||'move',exportDir:url.searchParams.get('exportDir')||''};
          if(!['delete','export','move'].includes(data.mode))throw new Error('删除方式无效');
          const list=()=>store.list('workbench').chats.filter(c=>c.project_id===gid);
          const getGroup=()=>store.workbench.get(gid);
          if(!getGroup())throw Object.assign(new Error('项目不存在'),{status:404});
          const removeGroup=async()=>{
          const groupChats=list();
          const remove=(id,options)=>{
            const initialIds = new Set(groupChats.map(chat=>chat.id));
            const verifyBeforeDelete=()=>{
              const current=list();
              if(current.length!==initialIds.size||current.some(chat=>!initialIds.has(chat.id)||isBusy(chat.id)))throw Object.assign(new Error('对话已改变，请重试'),{status:409});
              options.verifyBeforeDelete?.();
            };
            const verified={...options,verifyBeforeDelete};
            return store.workbench.remove(id,verified);
          };
          for(const c of groupChats){
            await workflows.stopChat(c.id);
            const run=runner.active.get(c.id);
            if(run){
              await runner.stop(c.id);
              await run.ready;
              await run.done?.catch(()=>{});
            }
          }
          let exportedCount=0,exportedPath='';
          if(data.mode==='export'){
            if(!data.exportDir||typeof data.exportDir!=='string')throw new Error('请选择导出文件夹路径');
            const baseDir=await directoryPath(data.exportDir);
            const group=getGroup();
            if(!group)throw Object.assign(new Error('项目不存在'),{status:404});
            const safeGroup=group.name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'_').trim().slice(0,60)||'project';
            exportedPath=await mkdtemp(join(baseDir,safeGroup+'_导出_'+new Date().toISOString().slice(0,10)+'_'));
            const theme=resolveHtmlTheme(data.theme),lang=data.lang==='en'?'en':'zh';
            const manifest=new Map();
            const exportChat=id=>chatTransfer.export(id,{surface:'workbench'});
            const changed=()=>Object.assign(new Error('导出期间项目或对话内容已变更，原对话已保留，请重新导出。'),{status:409});
            const digest=text=>createHash('sha256').update(text).digest('hex');
            // Compare the complete transcript (including traces), attachments, and chat metadata.
            // The portable file contains a per-export timestamp that changes between reads.
            const sourceDigest=(chat,rows,portable)=>digest(JSON.stringify([chat,rows,{...portable,exported:null},store.queue.snapshot(chat.id)]));
            for(const initial of groupChats){
              const chat=store.chat(initial.id);
              if(!chat||chat.project_id!==gid||chat.options?.desk)throw changed();
              const name=(chat.title.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'_').trim().slice(0,70)||'conversation')+'_'+chat.id;
              const base=join(exportedPath,name),file=base+'.starport.json';
              const rows=store.messages(chat.id,{trace:true}),portable=exportChat(chat.id);
              const serialized=JSON.stringify(portable,null,2);
              manifest.set(chat.id,{file,archive:digest(serialized),source:sourceDigest(chat,rows,portable)});
              const options={encoding:'utf8',flag:'wx'};
              await writeFile(base+'.html',formatChatHtml(chat,rows,{theme,lang,groupName:group.name}),options);
              await writeFile(base+'.md',formatChatMarkdown(chat,rows,{lang,groupName:group.name}),options);
              await writeFile(file,serialized,options);
            }
            remove(gid,{mode:'delete',verifyBeforeDelete(){
              // With the database write lock held, changes cannot slip between verification and deletion.
              const current=list();
              if(current.length!==manifest.size||getGroup()?.name!==group.name)throw changed();
              for(const chat of current){
                const entry=manifest.get(chat.id);
                if(!entry||sourceDigest(chat,store.messages(chat.id,{trace:true}),exportChat(chat.id))!==entry.source)throw changed();
                const bytes=readFileSync(entry.file);
                if(digest(bytes)!==entry.archive||JSON.parse(bytes.toString('utf8')).chat?.id!==chat.id)
                  throw new Error('导出文件校验失败，原对话已保留。');
              }
            }});
            exportedCount=manifest.size;
          }else remove(gid,{mode:data.mode==='move'?'move':'delete'});
          return {ok:true,exportedCount,exportedPath};
          };
          const result=await workflows.stopProject(gid,removeGroup);
          json(res,result);workflows.broadcast('mounts');broadcast('refresh',{});return;
        }
        if((path==='/api/chats'||path==='/api/workbench/chats')&&req.method==='POST'){
          const data=await body(req);requireRegisteredProvider(store,data.provider||'codex');
          const project=data.project_id?store.project(data.project_id):null;if(data.project_id&&!project)throw new Error('项目不存在');
          const normKey=p=>process.platform==='win32'?String(p||'').replace(/[\\/]+$/,'').toLowerCase():String(p||'').replace(/\/+$/,'');
          let workspace,initialWorkspaces=null;
          const workbench=path==='/api/workbench/chats';
          if(!workbench&&project&&store.workbench.get(project.id))throw new Error("请选择工作台项目对话入口");
          const follow=workbench&&!Object.hasOwn(data,'workspaces')&&!Object.hasOwn(data,'workspace');
          if(workbench){
            const p=project&&store.workbench.get(project.id);
            if(project&&!p)throw new Error('工作台项目无效');
            const dirs=follow?(p?.workspaces||[]):data.workspaces??(data.workspace?[data.workspace]:[]);
            if(!Array.isArray(dirs)||dirs.length>24)throw new Error('文件夹列表无效');
            initialWorkspaces=await Promise.all(dirs.map(dir=>directoryPath(dir)));
            workspace=follow?p?.workspace||'':data.workspace===''?'':data.workspace?await directoryPath(data.workspace):initialWorkspaces[0]||'';
          }else if(Array.isArray(data.workspaces)&&data.workspaces.length){
            if(data.workspaces.length>24)throw new Error('文件夹列表无效');
            const clean=[];
            for(const rawDir of data.workspaces){const dir=await directoryPath(rawDir);projectFolders.ensure(dir);clean.push(dir);}
            if(typeof data.workspace==='string'&&data.workspace.trim()){
              const explicitPrimary=await directoryPath(data.workspace);
              projectFolders.ensure(explicitPrimary);
              workspace=explicitPrimary;
              initialWorkspaces=[explicitPrimary,...clean.filter(d=>normKey(d)!==normKey(explicitPrimary))];
            }else{
              workspace=clean[0];
              initialWorkspaces=clean;
            }
          }else{
            const hasExplicitWorkspace=typeof data.workspace==='string'&&data.workspace.trim()!=='';
            workspace=await directoryPath(hasExplicitWorkspace?data.workspace:project?.workspace||workspaceDefault);
            projectFolders.ensure(workspace);

          }
          const options=runner.preferences.newChatOptions(data.options);
          if(workbench&&data.directToolSelected===true)options.directToolSelected=true;
          else if(workbench&&data.placeholderProvider===true&&!data.companionId)options.placeholderProvider=true;
          const provider=data.provider||'codex';
          const {chat,boundCompanionId}=withTx(store.db,()=>{
            requireRegisteredProvider(store,provider);
            if(workbench)workflows.requireCompanion(data.companionId);
            const requested=typeof data.companionId==='string'&&/^[\w-]{1,80}$/.test(data.companionId)
              ? workflows.companion(data.companionId) : null;
            if(!workbench&&data.companionId!=null&&data.companionId!==''&&requested?.provider!==provider){
              throw Object.assign(new Error('草稿伙伴已失效或切换厂商，请重新选择伙伴'),{status:409});
            }
            const boundCompanionId=requested?.id??null;
            const chat=store.newChat({title:typeof data.title==='string'&&data.title.trim()?data.title.trim().slice(0,200):'新对话',provider,workspace,workspaces:initialWorkspaces,options,project_bound:Number(workbench),project_id:workbench?project?.id||null:null,world_visible:Number(!workbench),follow_project:Number(follow&&!!project)});
            if(workbench&&boundCompanionId)return {chat:workflows.bindWorkbenchCompanion(chat,data),boundCompanionId};
            if(workbench)assertDirectTarget(data.expectedTarget,provider,options[provider],null,null);
            if(boundCompanionId)store.setSetting('world.chatCompanions',{
              ...store.setting('world.chatCompanions',{}),[chat.id]:boundCompanionId
            });
            return {chat,boundCompanionId};
          });
          projectFolders.sync([chat.id]);
          json(res,{...store.chat(chat.id),...(workbench?{companionGears:workflows.chatGearIds(chat.id),lastDirectGearIds:workflows.lastDirectGearIds(true)}:{}),...Object.hasOwn(data,'companionId')?{boundCompanionId}:{}},201);
          broadcast('refresh',{chatId:chat.id});return;
        }
        const queueRoute=path.match(/^\/api\/chats\/([\w-]+)\/queue(?:\/([\w-]+)(?:\/(steer|send|edit|cancel-edit|refresh-seats))?)?$/);
        if(queueRoute){
          const[,id,item,action]=queueRoute;if(!store.chat(id))throw Object.assign(new Error('对话不存在'),{status:404});
          if(!action&&req.method==='POST'){
            if(item==='pause'){json(res,runner.pauseQueue(id));return;}
            if(item==='resume'){json(res,await runner.resumeQueue(id));return;}
          }
          if(!item&&req.method==='GET'){json(res,store.queue.snapshot(id));return;}
          if(!item&&req.method==='PATCH'){json(res,runner.moveQueued(id,await body(req)));return;}
          if(!item&&req.method==='POST'){
            const data=await body(req);
            const offlineText=isRemoteChannel&&/^mobile-[a-f0-9]{32}$/.test(data.clientId||'')&&
              !data.runId&&!data.replyTo&&!data.collab&&!data.workflow&&!data.provider&&!data.options&&!data.companion&&!data.attachments?.length;
            const accepted=runner.enqueue(id,data,{offlineText});
            if(!data.replyTo)drafts.consume(id,store.queue.acceptedDraft(id,data));
            json(res,accepted,202);return;
          }
          if(item&&!action&&req.method==='PATCH'){json(res,runner.editQueued(id,item,await body(req)));return;}
          if(item&&!action&&req.method==='DELETE'){json(res,runner.deleteQueued(id,item,await body(req)));return;}
          if(item&&action==='edit'&&req.method==='POST'){json(res,runner.beginQueuedEdit(id,item,await body(req)));return;}
          if(item&&action==='cancel-edit'&&req.method==='POST'){json(res,runner.cancelQueuedEdit(id,item,await body(req)));return;}
          if(item&&action==='refresh-seats'&&req.method==='POST'){json(res,runner.refreshQueuedSeats(id,item,await body(req)));return;}
          if(item&&action==='steer'&&req.method==='POST'){
            const data=await body(req);
            json(res,await runner.steerQueued(id,item,data,{source}));return;
          }
          if(item&&action==='send'&&req.method==='POST'){
            const data=await body(req),row=store.queue.get(id,item);
            await runner.dispatchQueue(id,item,data.revision);
            if(row)runner.publishQueueAction(id,row);
            json(res,store.queue.snapshot(id));return;
          }
        }
        const traceRoute=path.match(/^\/api\/chats\/([\w-]+)\/messages\/([\w-]+)\/trace$/);
        if(traceRoute&&req.method==='GET'){const trace=store.trace(traceRoute[1],traceRoute[2]);if(!trace)throw Object.assign(new Error('这条回复不存在'),{status:404});json(res,trace);return;}
        const exportDownload=/^\/api\/chat-export-download\/([\w-]{32})$/.exec(path);
        if(exportDownload&&req.method==='GET'){
          sendChatExport(res,exportDownloads.read(exportDownload[1],deviceId));return;
        }
        const route=path.match(/^\/api\/chats\/([\w-]+)(?:\/(messages|guidance|stop|approval|goal|export|export-title|reset-session|recover-session|read|question-skip|branch|context|move|folders))?$/);
        if(route){
          const[,id,action]=route,chat=store.chat(id);if(!chat)throw Object.assign(new Error('对话不存在'),{status:404});
          if(action==='folders'){
            if(req.method==='GET'){const folders=store.chatFolders(id);json(res,{chatId:id,workspace:chat.workspace,folders});return;}
            if(runner.active.has(id))throw Object.assign(new Error('请先停止当前任务再修改对话工作文件夹'),{status:409});
            if(workflows.busy(id))throw Object.assign(new Error('这个对话的工作流正在运行，请等它结束后更换文件夹'),{status:409});
            if(req.method==='PUT'){
              const data=await body(req,32768);
              if(!Array.isArray(data.folders)||!data.folders.length||data.folders.length>24)throw new Error('文件夹列表无效');
              const clean=[];for(const rawDir of data.folders){const dir=await directoryPath(rawDir);if(!chat.project_bound)projectFolders.ensure(dir);clean.push(dir);}
              const saved=store.setChatFolders(id,clean);projectFolders.sync([id]);
              json(res,{ok:true,chatId:id,workspace:saved[0]||null,folders:saved});broadcast('refresh',{chatId:id});return;
            }
            if(req.method==='POST'){
              const data=await body(req,16384),dir=await directoryPath(data.folder);
              if(!chat.project_bound)projectFolders.ensure(dir);
              const saved=store.addChatFolder(id,dir,{makePrimary:data.makePrimary===true});projectFolders.sync([id]);
              json(res,{ok:true,chatId:id,folder:dir,workspace:saved[0]||null,folders:saved});broadcast('refresh',{chatId:id});return;
            }
            if(req.method==='PATCH'){
              const data=await body(req,16384),dir=await directoryPath(data.primary||data.workspace);
              if(!chat.project_bound)projectFolders.ensure(dir);
              const saved=store.setChatPrimaryFolder(id,dir);projectFolders.sync([id]);
              json(res,{ok:true,chatId:id,workspace:saved[0]||null,folders:saved});broadcast('refresh',{chatId:id});return;
            }
            if(req.method==='DELETE'){
              const data=await body(req,16384);
              if(typeof data.folder!=='string'||!data.folder)throw new Error('请指定要移除的文件夹');
              const saved=store.removeChatFolder(id,data.folder);projectFolders.sync([id]);
              json(res,{ok:true,chatId:id,workspace:saved[0]||null,folders:saved});broadcast('refresh',{chatId:id});return;
            }
          }
          if(action==='move'&&req.method==='POST'){const data=await body(req,4096);store.moveChat(id,data.before??null);json(res,{ok:true});broadcast('refresh',{order:true});return;}
          if(action==='context'&&req.method==='GET'){json(res,await runner.refreshContext(id,url.searchParams.get('refresh')==='1'));return;}
          if(req.method==='GET'&&(!action||action==='messages')){
            const params=url.searchParams,keys=['before','include','budget','min','max'];
            if(action==='messages'||params.has('paged')||keys.some(key=>params.has(key))){
              const {messages,page}=await runner.messagePage(id,Object.fromEntries(keys.map(key=>[key,params.get(key)])));
              const snapshot=action==='messages'?{chatId:id,messages:runner.withActiveReply(id,messages),page}:{...runner.snapshot(id,messages),page};
              json(res,isRemoteChannel&&runner.active.get(id)?.turnMcp?remoteRun(snapshot):snapshot);
            }else{
              const snapshot=runner.snapshot(id,await runner.messages(id));
              json(res,isRemoteChannel&&runner.active.get(id)?.turnMcp?remoteRun(snapshot):snapshot);
            }
            return;
          }
          if(!action&&req.method==='DELETE'){
            if(runner.active.has(id))throw Object.assign(new Error('请先停止当前任务再删除对话'),{status:409});
            if(workflows.busy(id))throw Object.assign(new Error('这个对话的工作流正在运行，请先停止'),{status:409});
            store.deleteChat(id);
            json(res,{ok:true});workflows.broadcast('mounts',id);broadcast('refresh',{deletedChatId:id});return;
          }
          if(!action&&req.method==='PATCH'){
            const raw=await body(req),patch={};
            if(runner.active.has(id))throw Object.assign(new Error('请先停止当前任务再修改对话设置'),{status:409});
            for(const key of ['title','workspace','provider'])if(key in raw)patch[key]=raw[key];
            if('title' in patch&&(typeof patch.title!=='string'||!patch.title.trim()||patch.title.length>300))throw new Error('标题无效');
            if('workspace' in patch&&(typeof patch.workspace!=='string'||patch.workspace.length>2000))throw new Error('工作目录无效');
            if('workspace' in patch){if(workflows.busy(id))throw Object.assign(new Error('这个对话的工作流正在运行，请等它结束后更换文件夹'),{status:409});patch.workspace=await directoryPath(patch.workspace);}
            if('workspaces' in raw){
              if(!Array.isArray(raw.workspaces)||!raw.workspaces.length||raw.workspaces.length>24)throw new Error('文件夹列表无效');
              if(workflows.busy(id))throw Object.assign(new Error('这个对话的工作流正在运行，请等它结束后更换文件夹'),{status:409});
              const clean=[];for(const item of raw.workspaces){const dir=await directoryPath(item);if(!chat.project_bound)projectFolders.ensure(dir);clean.push(dir);}
              patch.workspaces=clean;
              if(!('workspace' in patch))patch.workspace=clean[0];
            }
            if('provider' in patch||raw.options)requireRegisteredProvider(store,patch.provider??chat.provider);
            const provider=patch.provider||chat.provider;
            if(raw.options){validateOptions(provider,raw.options);patch.options={...chat.options,[provider]:validateOptions(provider,{...chat.options[provider],...raw.options})};}
            else if(patch.provider&&!Object.hasOwn(chat.options,provider))patch.options={...chat.options,[provider]:validateOptions(provider,runner.preferences.all()[provider])};
            if(chat.project_bound&&!chat.options?.desk&&(patch.provider||
              chat.options.placeholderProvider&&typeof raw.options?.model==='string'&&raw.options.model.trim())){
              patch.options={...(patch.options||chat.options),directToolSelected:true};
              delete patch.options.placeholderProvider;
            }
            store.updateChat(id,patch);projectFolders.sync([id]);
            if(raw.options&&raw.rememberPermissions!==false&&!chat.options?.desk&&
              !Object.hasOwn(store.setting('world.chatCompanions',{})||{},id)){
              runner.preferences.rememberEdit(provider,raw.options,chat.options?.[provider]||{},patch.options[provider]);
            }
            const updated=store.chat(id);json(res,updated);broadcast('refresh',{chatId:id});return;
          }
          if(action==='messages'&&req.method==='POST'){
            const data=await body(req);
            const themeBrief=!chat.options?.desk&&!data.replyTo?describeTheme(data.text):null;
            if(themeBrief==='')requireThemeReference(themeBrief,runner.checkAttachments(data.attachments??[]));
            const themeTurn=themeBrief!==null;
            if(source==='local'&&!themeTurn&&data.computerAuthorizationVersion!=null&&!Number.isSafeInteger(data.computerAuthorizationVersion))
              throw Object.assign(new Error('电脑操作授权版本无效。'),{status:400});
            const accepted=await intimacy.request('chat_message',id,data,(workId,receipt)=>runner.start(id,data.text,data.attachments||[],{
              publicDeskSend:!!chat.options?.desk,themeCommand:!chat.options?.desk,replyTo:data.replyTo,companionId:data.companionId,gearId:data.gearId,expectedTarget:data.expectedTarget,disableContextTools:data.disableContextTools===true,workId,receipt,localDirect:source==='local',...data.runRef!=null?{runRef:data.runRef}:{},
              computerAuthorizationVersion:source==='local'&&!themeTurn?(data.computerAuthorizationVersion??null):null,
            }));
            if(!data.replyTo)drafts.consume(id,data.draftReceipt);
            json(res,accepted,202);return;
          }
          if(action==='recover-session'&&req.method==='POST'){const data=await body(req,4096);json(res,await runner.recoverNativeSession(id,data),202);return;}
          if(action==='guidance'&&req.method==='POST'){const data=await body(req);
            const accepted=await runner.guidance(id,data,null,{source});
            if(!data.replyTo&&!['not-delivered','unconfirmed'].includes(accepted.delivery))drafts.consume(id,data.draftReceipt);
            json(res,accepted,202);return;}
          if(action==='stop'&&req.method==='POST'){await runner.stop(id);json(res,{ok:true});return;}
          if(action==='approval'&&req.method==='POST'){const data=await body(req);
            await runner.answer(id,data.id,data,null,{source});json(res,{ok:true});return;}
          if(action==='read'&&req.method==='POST'){const data=await body(req,1024);json(res,store.chatStatus.read(id,data.messageId));broadcast('message',runner.packet(id));return;}
          if(action==='branch'&&req.method==='POST'){const data=await body(req,4096);const branch=store.branchChat(id,data.messageId);json(res,branch,201);broadcast('refresh',{chatId:branch.id});return;}
          if(action==='question-skip'&&req.method==='POST'){const data=await body(req,4096);json(res,runner.skipQuestions(id,data.replyTo));return;}
          if(action==='goal'&&req.method==='POST'){await runner.goal(id,(await body(req)).action);json(res,{ok:true});return;}
          if(action==='reset-session'&&req.method==='POST'){if(runner.active.has(id))throw new Error('请先停止当前任务');store.clearSession(id,chat.provider);json(res,{ok:true});broadcast('refresh',{chatId:id});return;}
          if(action==='export-title'&&req.method==='POST'){
            const options=chatExportOptions(await body(req,8192));
            const controller=new AbortController();
            res.once('close',()=>controller.abort());
            json(res,await suggestChatExport(aiService,chat,store.messages(id),options,controller.signal));return;
          }
          if(action==='export'&&['GET','POST'].includes(req.method)){
            const raw=req.method==='POST'?await body(req,8192):Object.fromEntries(url.searchParams);
            const options=chatExportOptions(raw);
            const format=raw.format||'markdown';
            if(!['html','markdown','starport','png','pdf'].includes(format))throw Object.assign(Error('导出格式无效'),{status:400});
            options.surface = raw.surface === 'workbench' || !chat.world_visible ? 'workbench' : 'world';
            const owner = options.surface === 'workbench'
              ? store.workbench.get(chat.project_id)
              : store.rooms().find(group => group.id === chat.group_id);
            options.groupName = owner?.name || '';
            const controller=new AbortController();
            res.once('close',()=>controller.abort());
            const rows=format==='starport'?[]:store.messages(id,format==='markdown'?{}:{trace:true});
            const file=await makeChatExport({chat,rows,format,options,transfer:chatTransfer,signal:controller.signal});
            if(controller.signal.aborted)return;
            if(raw.download===true){
              json(res,exportDownloads.prepare(file,deviceId),200,{'X-Starport-Export-Version':CHAT_EXPORT_VERSION});
            }else sendChatExport(res,file);
            return;
          }
        }
        if(path==='/api/export'&&req.method==='GET'){res.setHeader('Content-Disposition','attachment; filename="starport-backup.json"');json(res,store.export());return;}
        const historyRoute=/^\/api\/(?:workbench\/)?history\/([^/]+)(?:\/(preview|import))?$/.exec(path);
        if(historyRoute){
          const [,provider,action]=historyRoute;
          const workbench=path.startsWith('/api/workbench/');
          if(!action&&req.method==='GET'){json(res,await history.list(provider,{workbench,cursor:url.searchParams.get('cursor'),search:url.searchParams.get('search')||'',archived:url.searchParams.get('archived')==='true'}));return;}
          if(action==='preview'&&req.method==='GET'){json(res,await history.read(provider,url.searchParams.get('id'),{preview:true}));return;}
          if(action==='import'&&req.method==='POST'){const result=await history.import(provider,await body(req),workbench);if(!workbench)projectFolders.sync();json(res,result);broadcast('refresh',{});return;}
        }
        if(path==='/api/import'&&req.method==='POST'){const result=store.import(await body(req,128*1024*1024),attachments);json(res,result);broadcast('refresh',{});return;}
        if((path==='/api/chat-transfer/preview'||path==='/api/workbench/chat-transfer/preview')&&req.method==='POST'){
          const workbench=path.startsWith('/api/workbench/'), projectId=url.searchParams.get('project_id')||null;
          json(res,chatTransfer.preview(await body(req,128*1024*1024),{workbench,projectId}));return;
        }
        if((path==='/api/chat-transfer/import'||path==='/api/workbench/chat-transfer/import')&&req.method==='POST'){
          const input=await body(req,128*1024*1024);
          const workbench=path.startsWith('/api/workbench/'),project=workbench&&input.project_id?store.workbench.get(input.project_id):null;
          const follow=!!project&&!Object.hasOwn(input,'workspace');
          const workspace=workbench?(follow?project.workspace:input.workspace?await directoryPath(input.workspace):''):await directoryPath(input.workspace||workspaceDefault);
          const result=await chatTransfer.import(input.conversation,{group_id:input.group_id??null,group_name:input.group_name??'',workspace,workbench,project_id:workbench?input.project_id??null:null,follow_project:follow,workspaces:follow?project.workspaces:null});
          projectFolders.sync();json(res,result,201);broadcast('refresh',{chatId:result.chatId});return;
        }
        json(res,{error:'没有这个接口'},404);return;
      }
      if(req.method!=='GET'&&req.method!=='HEAD'){json(res,{error:'不支持的请求'},405);return;}
      let file;
      if(path==='/'||path==='/index.html'){
        // A window profile that has not opened StarPort yet (no hub-storage cookie) gets the saved browser storage.
        const savedStorage=isRemoteChannel?null:store.setting(STORAGE_SETTING);
        const seed=isRemoteChannel||/(?:^|;\s*)hub-storage=1(?:;|$)/.test(req.headers.cookie||'')?'':storageSeed(savedStorage);
        let languageMeta='';
        if(!isRemoteChannel&&store.setting('workbench.firstLanguage',false)){
          const language=[store.setting('workbench.desktopLanguage'),savedStorage?.['starport-language']]
            .find(value=>value==='zh'||value==='en')||'';
          languageMeta=`<meta name="starport-first-language" content="${language}">`;
        }
        let html=(await readFile(join(root,'public','index.html'),'utf8')).replace('__HUB_TOKEN__',isRemoteChannel?'':token).replace('<!--HUB_STORAGE-->',()=>seed)
          .replace('<!--FIRST_LANGUAGE-->',languageMeta)
          .replace('<!--STARPORT_VERSION-->',()=>'<meta name="starport-version" content="'+versionAttribute+'">')
          .replace('<!--FIRST_THEME-->',!isRemoteChannel&&store.setting('workbench.firstTheme',false)?'<meta name="starport-first-theme">':'');
        if(workshop.managed)html=withoutLatex(html);
        if(isRemoteChannel){
          // The inline loading view can paint without waiting for the desktop bootstrap scripts.
          html=html.replace(/<script src="\/(boot-guard|window-profile|theme-engine|theme)\.js"/g,'<script defer src="/$1.js"');
          const inlineBoot=html.match(/<script id="starport-mobile-boot-script">([\s\S]*?)<\/script>/)?.[1];
          if(inlineBoot){
            const hash=createHash('sha256').update(inlineBoot.replace(/\r\n?/g,'\n')).digest('base64');
            const policy=res.getHeader('Content-Security-Policy');
            res.setHeader('Content-Security-Policy',policy.replace("script-src 'self';","script-src 'self' 'sha256-"+hash+"';"));
          }
          if(credential?.header)res.setHeader('Set-Cookie',deviceCookie(credential.value,channel));
          const {computerId,computerName}=mobileLink.identity();
          html=html.replace('<head>',()=>'<head><meta name="starport-mobile-channel" content="1">'+
            '<meta name="starport-computer-id" content="'+escapeAttribute(computerId)+'">'+
            '<meta name="starport-computer-name" content="'+escapeAttribute(computerName)+'">'+
            '<meta name="starport-desktop-language" content="'+(drafts.meta().language==='zh'?'zh':'en')+'">'+
            '<link rel="manifest" href="/mobile/direct.webmanifest"><link rel="apple-touch-icon" href="/mobile/icon-180.png">'+
            '<meta name="apple-mobile-web-app-capable" content="yes">');
        }else{
          html=html.replace(/<!--MOBILE_BOOT-->[\s\S]*?<!--\/MOBILE_BOOT-->/,'');
          res.setHeader('Set-Cookie',`hub=${token}; HttpOnly; SameSite=Strict; Path=/`);
        }
        sendBytes(res,200,{'Content-Type':mime['.html'],'Cache-Control':'no-store'},await stampAssets(html));return;
      }
      // The LaTeX editor page, shown on its own or framed by Starport's own page beside a conversation.
      if(path==='/latex'||path==='/latex/'||path==='/latex/index.html'){
        const manifest=await plugins.manifest();
        const active=manifest.plugins.some(plugin=>plugin.id==='latex');
        const editor=workshop.managed?active&&workshop.file('latex','public/latex/index.html'):join(root,'public','latex','index.html');
        const html=editor?(await readFile(editor,'utf8'))
          .replace('__HUB_TOKEN__',isRemoteChannel?'':token).replace('__LATEX_PAGE_STATE__',active?'':'plugin-disabled'):disabledEditor;
        res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
        sendBytes(res,200,{'Content-Type':mime['.html'],'Cache-Control':'no-store'},await stampAssets(html));return;
      }
      if(path==='/mobile/index.html'||path==='/mobile/remote.html'){
        const html=await readFile(join(publicRoot,path),'utf8');
        sendBytes(res,200,{'Content-Type':mime['.html'],'Cache-Control':'no-store'},await stampAssets(html));return;
      }
      // World pages share the same authentication and content security policy.
      if(/^\/world\/(?:index\.html)?$/.test(path)){
        let html=(await readFile(join(root,'public',path.split('/')[1],'index.html'),'utf8')).replace('__HUB_TOKEN__',isRemoteChannel?'':token);
        if(html.includes('__WORLD_MANIFEST_VERSION__')){
          const manifest=join(root,'public','world','assets','manifest.json');
          const version=await stat(manifest).then(info=>staticFile(manifest,info)).then(asset=>asset.digest).catch(()=>'');
          html=html.replaceAll('__WORLD_MANIFEST_VERSION__',version)
            .replace('__WORLD_MANIFEST_QUERY__',version?'?v='+version:'');
        }
        if(!isRemoteChannel)res.setHeader('Set-Cookie','hub='+token+'; HttpOnly; SameSite=Strict; Path=/');
        res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
        sendBytes(res,200,{'Content-Type':mime['.html'],'Cache-Control':'no-store'},await stampAssets(html));return;
      }
      if(pluginPath){
        const asset=await plugins.resolveStatic(rawPath);
        if(!asset){json(res,{error:'资源不存在'},404);return;}
        if(asset.redirect){res.writeHead(302,{Location:asset.redirect,'Cache-Control':'no-store'});res.end();return;}
        if(asset.isHtml){
          const html=(await readFile(asset.file,'utf8')).replaceAll('__HUB_TOKEN__',isRemoteChannel?'':token);
          if(!isRemoteChannel)res.setHeader('Set-Cookie',`hub=${token}; HttpOnly; SameSite=Strict; Path=/`);
          res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob:; worker-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
          sendBytes(res,200,{'Content-Type':mime['.html'],'Cache-Control':'no-store'},html);return;
        }
        const cached=await staticFile(asset.file,await stat(asset.file));
        const type=mime[extname(asset.file).toLowerCase()]||'application/octet-stream';
        sendBytes(res,200,{'Content-Type':type,'Cache-Control':'private, no-cache'},cached.bytes,cached);return;
      }
      const vendor='/vendor/';
      if(path==='/vendor/purify.min.js')file=join(root,'node_modules','dompurify','dist','purify.min.js');
      else if(path.startsWith(vendor)){
        const name=decodeURIComponent(path.slice(vendor.length));
        if(!/^(marked\.min\.js|katex\.min\.(js|css)|katex-LICENSE\.txt|katex-fonts\/[\w.-]+|fonts\/[\w.-]+|codemirror\.mjs|codemirror-LICENSE\.txt|pdfjs\/[\w.-]+)$/.test(name))throw Object.assign(new Error('资源不存在'),{status:404});
        file=join(root,'public','vendor',name);
      }else{
        file=resolve(publicRoot,'.'+decodeURIComponent(mobileFile||path));
        if (file.toLowerCase().startsWith(join(publicRoot,'vendor','world').toLowerCase()+sep)) {
          throw Object.assign(new Error('\u8d44\u6e90\u4e0d\u5b58\u5728'), { status: 404 });
        }
        if(!file.startsWith(publicRoot+sep))throw Object.assign(new Error('非法路径'),{status:403});
        if(isRemoteChannel&&/^runtime-update-\d+\.json$/i.test(basename(file))){json(res,{error:'此操作仅限电脑端'},403);return;}
      }
      const staticName='/'+file.slice(publicRoot.length+1).split(sep).join('/');
      const icon=workshop.managed&&staticName.match(/^\/world\/companion-avatars\/([a-z]+\.png)$/);
      if(icon&&!workshop.asset(staticName)){
        const avatar=await workshop.avatar(icon[1]);
        sendBytes(res,200,{'Content-Type':avatar.mime,'Cache-Control':'private, no-cache'},avatar.bytes);return;
      }
      const packaged=workshopStatic(workshop,plugins,staticName);
      if(packaged)file=packaged;
      const info=await stat(file);if(!info.isFile())throw Object.assign(new Error('资源不存在'),{status:404});
      if(mobileFile==='/mobile/hub.html'||mobileFile==='/mobile/pair.html'){
        res.setHeader('Content-Security-Policy',res.getHeader('Content-Security-Policy').replace("img-src 'self' data: blob:","img-src 'self' http: https: data: blob:"));
      }
      const type=extname(file)==='.webmanifest'?'application/manifest+json':mime[extname(file)];
      const asset=await staticFile(file,info);
      // Planet imports use unversioned URLs so each dependency revalidates its own ETag.
      const headers={'Content-Type':type||'application/octet-stream',
        'Cache-Control':packaged?'private, no-cache':staticCacheControl(path,asset,url.searchParams.get('v'))};
      sendBytes(res,200,headers,asset.bytes,asset);
    }catch(e){
      if(res.headersSent){res.end();return;}
      const includeCode=e.code==='model_required'||(isRemoteChannel&&String(e.code).startsWith('PAIR_'))||
        (path==='/api/mobile/pair-code'&&['PAIR_CANCELLED','PAIR_SUPERSEDED'].includes(e.code));
      const message=redact(e.code==='ENOENT'?'资源不存在':e.message);
      const error=message;
      json(res,{error,...includeCode?{code:e.code}:{}},
        e.status||(e.code==='ENOENT'?404:400));
    }
  }
  function finishShutdown(res,force){
    shutdownRequested=true;
    shutdownForced=force;
    shutdownAt=new Date().toISOString();
    workflows.closing=runner.closing=true;
    broadcast('runtime',runtimeStatus(server.address().port));
    res.once('finish',()=>{
      Promise.resolve().then(()=>onShutdown ? onShutdown() : hub.close()).catch(error=>console.error(redact(error.message)));
    });
    json(res,{ok:true});
  }
  async function dispatch(req,res,remote){
    const pathname=req.url.split('?',1)[0];
    if(shutdownRequested&&pathname!=='/api/internal/shutdown'&&
      !(shutdownForced&&!remote&&req.method==='GET'&&pathname==='/health')&&
      !(req.method==='POST'&&pathname==='/api/runtime/restart')&&
      !(remote&&pathname.startsWith('/api/runtime/'))){json(res,{error:'星港正在关闭'},503);return;}
    if(['GET','HEAD','OPTIONS'].includes(req.method)||plugins.skipsMutationCount(req.method,pathname,{remote}))return handle(req,res,remote);
    pendingMutations++;
    try{await handle(req,res,remote);}finally{pendingMutations--;}
  }
  const server=createServer((req,res)=>dispatch(req,res,false));
  const mobileServer=createServer((req,res)=>dispatch(req,res,true));
  const mobileLink=new MobileLink({...mobileOptions,root,openUrl,store,server:mobileServer,port:mobilePort,clients,onChange:data=>broadcast('mobile-devices',data||{})});
  const hub={server,mobileServer,mobileLink,workshop,themes,store,registry,runner,workflows,notifications,attachments,token,intimacy,memorySync,desktopLink,profiles,groupWindows,hosting,compactor,maintenance,contextPacks,plugins,modelManager,
    async listen(){
      await workshop.ready;
      await themes.ready();
      await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',ok);});
      await mobileLink.resume().catch(error=>console.warn(error.message));
      memorySync.start();workflows.start();maintenance.start();await hosting.resume();await desktopLink.resume();await profiles.resume();
      const currentPort=server.address().port;
      const configFile=join(dataDir,'server.json');
      if(process.platform!=='win32'){
        try{chmodSync(configFile,0o600);}catch(error){if(error.code!=='ENOENT')throw error;}
      }
      writeFileSync(configFile,JSON.stringify({pid:process.pid,port:currentPort,root,startedAt,shutdownToken}),{mode:0o600});
      return currentPort;
    },
    // One-off desks now run ephemeral. Archive, once, the desk threads earlier versions left in
    // Codex's list; a failed or partial pass is tried again on the next start.
    async archiveCodexDesks(){
      if(!store.db.prepare('SELECT 1 FROM codex_desk_threads LIMIT 1').get()||!registry.resolve('codex'))return null;
      let result;
      try{result=await history.archiveCodexDesks({before:Math.floor(startedAt/1000),keep:store.resumableSessionIds('codex')});result={...result,done:!result.failed};}
      catch(error){result={done:false,error:redact(error.message).slice(0,500)};}
      try{store.setSetting('codexDeskArchive',{...result,at:new Date().toISOString()});}catch{}
      return result;
    },
    async close(){
      workflows.closing=runner.closing=true;
      worldLightChat.close();
      promptEnhancer.close();
      voice.close();
      const maintenanceDone=Promise.allSettled([maintenance.close(),memoryScan.close()]);
      const results=await Promise.allSettled([workflows.close(),runner.close(),modelManager.close()]);
      await mobileLink.close();notifications.close();await profiles.close();await desktopLink.close();await hosting.close();
      await workshop.close();await themes.close();await plugins.close();await memorySync.close();await history.close();for(const c of clients)c.end();server.closeAllConnections();
      await new Promise(ok=>server.close(ok));
      await registry.menu?.writing;
      exportDownloads.clear();
      const failure=[...results,...await maintenanceDone].find(result=>result.status==='rejected');
      store.close();
      if(failure)throw failure.reason;
    }
  };
  return hub;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  let closing=false;
  async function shutdown(){
    if(closing)return;
    closing=true;
    const deadline=setTimeout(()=>process.exit(1),hubShutdownMs);
    deadline.unref();
    try{await hub.close();process.exit(0);}
    catch(error){console.error(redact(error.message));process.exit(1);}
  }
  const release=installedRelease(ROOT),dataDir=dataDirectory(ROOT);
  if(release)beforeSchemaChange(dataDir,release.schema);
  const hub=createHub({dataDir,accountCenter:defaultAccountCenter(ROOT),nativeNotifications:process.platform==='win32',onShutdown:shutdown,firstLanguage:true});
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,shutdown);
  try {const port=await hub.listen();if(release)markSchema(dataDir,release.schema);console.log(`Starport: http://127.0.0.1:${port}`);}
  catch(e){console.error(e.message);process.exit(1);}
  hub.archiveCodexDesks().catch(()=>{});
}
