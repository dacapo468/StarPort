import { existsSync, readdirSync, readFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, delimiter, isAbsolute, relative, resolve, sep, extname } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { exec, childEnvironment, redact } from './process.mjs';
import { ModelMenuCache, catalogChanged, catalogKey, watchStamp } from './model-menu-cache.mjs';
import { ModelCatalog } from './models.mjs';
import { CODEX_PERMISSIONS, codexPermissionSelection } from './codex-permissions.mjs';
import { UsageReader } from './usage.mjs';
import { deepseekDesktopRuntime } from './deepseek-desktop.mjs';
import { ContextLimits } from './context-limits.mjs';
import { ExternalTools } from './external-tools/grants.mjs';
import {readClaudeNetworkPolicy,applyClaudeNetworkPolicy,requireClaudeNetworkProtection} from './claude-network.mjs';
import { ollamaHost, ollamaRequest } from './adapters/ollama.mjs';
import { isCustomAcpProviderId, isNativeCliId } from './provider-ids.mjs';
import { customAcpEntry, registeredProviderIds, requireRegisteredProvider, saveCustomAcp, removeCustomAcp, customAcpEntries } from './custom-acp.mjs';
import { AcpRegistry, normalizeRegistry, customAcpFromRegistry } from './acp-registry.mjs';
import { acpHandshake } from './adapters/acp.mjs';
import { discoverNativeCli, nativeCliRuntimes, windowsNpmRuntime } from './native-cli-discovery.mjs';

import { executableFile, realFile, runtimeIdentity } from './cli-identity.mjs';
import { WindowsProviderPath, wingetLinks } from './windows-provider-path.mjs';

const magi = JSON.parse(readFileSync(new URL('./magi-hosts.json', import.meta.url), 'utf8'));
const RESOLVE_REUSE_MS = 10000;
const select = (key, label, values, value = '') => ({ key, label, type: 'select', default: value,
  choices: values.map(v => Array.isArray(v) ? { value: v[0], label: v[1], ...(v[2]?{description:v[2]}:{}) } : { value: v, label: v || '跟随工具默认' }) });
const model = { key: 'model', label: '模型', type: 'text', default: '', placeholder: '请选择模型' };
const effort = {key:'effort',label:'思考强度',type:'effort',default:''};
const permission = (values, fallback='') => select('permissionMode','工具权限',values,fallback);
const mode = {default:'请求批准',plan:'计划模式',auto:'自动审核',yolo:'自动批准',acceptEdits:'允许编辑文件',
  'auto-edit':'允许编辑文件',dontAsk:'拒绝需审批的操作',bypassPermissions:'跳过权限审批',
  build:'构建',edit:'允许编辑文件',guarded:'受保护模式'};
const nativeFields = (modes, fallback='') => [model,effort,permission(['',...modes.map(id=>[id,mode[id]])],fallback)];
const standardAcpFields=nativeFields(['default','plan','auto','acceptEdits','dontAsk','bypassPermissions']);
const nativeNote='使用本机 CLI 的现有登录和模型配置。原工具要求批准时，星港会显示请求。';
export const PROVIDERS = {
  codex: { id: 'codex', name: 'Codex', color: '#367a65', initials: 'CX', transport: 'App Server', fastMode:true,
    description: '原生目标模式、流式对话和权限审批', source: 'https://learn.chatgpt.com/docs/app-server',
    fields: [model, effort,
      select('mode','工作方式',[['chat','对话'],['plan','计划模式'],['goal','目标模式']],'chat'),
      {key:'permissionMode',label:'权限',type:'select',default:'ask',choices:CODEX_PERMISSIONS},
      { key:'objective', label:'目标', type:'textarea', default:'', when:{mode:'goal'}, placeholder:'留空时用本次消息作为目标' },
      { key:'tokenBudget',label:'目标 Token 预算',type:'number',default:'',when:{mode:'goal'},placeholder:'可选；留空不设置预算' }],
    notes: '目标模式使用 Codex 原生目标状态；本应用在目标仍有效时继续推进。关闭服务会停止执行，目标和记录会保留。' },
  claude: { id:'claude', name:magi.hosts.claude.label, color:'#b27354', initials:'CL', transport:'Claude Code CLI', fastMode:true,
    description:'计划模式、思考强度和独立工作树', source:'https://code.claude.com/docs/en/headless',
    fields:[model,effort,
      select('permissionMode','工作方式',[
        ['default','请求批准'],['plan','计划 / 只读分析'],['dontAsk','普通对话（需审批的操作拒绝）'],['acceptEdits','允许编辑文件'],
        ['auto','自动审核','由 Claude Code 原生审核操作，减少批准请求；可用性取决于原工具的账号、模型和设置。'],
        ['bypassPermissions','跳过权限审批','大部分工具操作直接执行，可访问工作目录外的文件；系统权限和原工具的明确限制仍然生效。']
      ],'plan'),
      {key:'worktree',label:'使用独立 Git 工作树',type:'checkbox',default:false}],
    notes:'使用 Claude Code 已有登录。需要审批的操作可在星港中批准或拒绝；原工具的权限规则仍然生效。普通对话（需审批的操作拒绝）会直接拒绝此类操作。' },
  antigravity:{id:'antigravity',name:'Antigravity',color:'#5078c9',initials:'AG',transport:'Antigravity CLI',
    description:'模型、思考强度和 Agent 选择',source:'https://antigravity.google/docs/cli/headless/',
    fields:[model,effort,
      select('mode','工作方式',[['auto','对话'],['accept-edits','允许编辑工作目录'],['plan','计划模式']],'auto'),
      select('permissionMode','工具权限',[['allow-all','允许所有工具'],['configured','遵循原工具权限']],'allow-all'),
      {key:'agent',label:'Agent',type:'text',default:'',placeholder:'可选，使用已有 Agent 名称'},
      {key:'sandbox',label:'启用终端沙箱',type:'checkbox',default:true}],
    notes:'允许所有工具会自动批准命令执行和文件读写；终端沙箱独立控制。选择遵循原工具权限时，无法弹窗审批的操作会被拒绝。' },
  deepseek:{id:'deepseek',name:'DeepSeek Harness',color:'#5b68b5',initials:'DS',transport:'Native SDK JSON-RPC',sessions:true,
    description:'原生 Harness 会话、工具过程和结果',source:'https://github.com/deepseek-ai/deepseek-harness',
    fields:[model,{key:'provider',label:'模型服务',type:'text',default:'',placeholder:'请选择模型服务'},
      effort],
    notes:'通过官方 SDK 使用 Harness 的模型和工具。续聊优先恢复原生会话，旧版 SDK 或本地会话记录无法恢复时，星港会附上上下文交接包并开启新会话。'},
  ollama:{id:'ollama',name:'Ollama',color:'#6f7378',initials:'OL',transport:'Ollama 本地 API',sessions:false,
    description:'在本机运行已下载的开源模型',source:'https://docs.ollama.com/api',
    fields:[model,effort],
    notes:'使用本机 Ollama 服务（默认 http://127.0.0.1:11434，可用 OLLAMA_HOST 修改）。支持工具调用的模型可使用星港工具；文件和终端由所委派的伙伴处理。每轮由星港附带对话记录。模型需要先在终端用 ollama pull 下载。'},
  grok:{id:'grok',name:'Grok Build',color:'#596269',initials:'GK',transport:'Grok ACP',
    description:'Grok Build 本机 CLI',source:'https://docs.x.ai/build/overview',fields:nativeFields(['default','plan','auto','acceptEdits','dontAsk','bypassPermissions']),notes:nativeNote},
  kimi:{id:'kimi',name:'Kimi Code',color:'#4658a8',initials:'KI',transport:'Kimi ACP',
    description:'Kimi Code 本机 CLI',source:'https://moonshotai.github.io/kimi-code/',fields:nativeFields(['default','plan','auto','yolo']),notes:nativeNote},
  qwen:{id:'qwen',name:'Qwen Code',color:'#7557bf',initials:'QW',transport:'Qwen ACP',
    description:'Qwen Code 本机 CLI',source:'https://qwenlm.github.io/qwen-code-docs/',fields:nativeFields(['default','plan','auto-edit','auto','yolo']),notes:nativeNote},
  codebuddy:{id:'codebuddy',name:'CodeBuddy Code',color:'#367bbd',initials:'CB',transport:'CodeBuddy ACP',
    description:'CodeBuddy Code 本机 CLI',source:'https://www.codebuddy.ai/docs/cli/acp',fields:nativeFields(['default','plan','auto','acceptEdits','dontAsk','bypassPermissions']),notes:nativeNote},
  qoder:{id:'qoder',name:'Qoder CLI',color:'#458268',initials:'QD',transport:'Qoder ACP',
    description:'Qoder 本机 CLI',source:'https://docs.qoder.com/cli/acp',fields:nativeFields(['default','auto','acceptEdits','dontAsk','bypassPermissions']),
    notes:'沿用本机 Qoder CLI 的登录和模型。首次使用请在终端运行 qoder login。原工具要求批准时，星港会显示请求。'},
  qodercn:{id:'qodercn',name:'Qoder CLI CN',color:'#3a7d72',initials:'QC',transport:'Qoder CN ACP',
    description:'Qoder CN 本机 CLI',source:'https://qoder.cn',fields:nativeFields(['default','auto','acceptEdits','dontAsk','bypassPermissions']),
    notes:'沿用本机 Qoder CLI CN 的登录和模型。首次使用请在终端运行 qodercn login。原工具要求批准时，星港会显示请求。'},
  mcode:{id:'mcode',name:'MiniMax Code',color:'#b7583e',initials:'MM',transport:'MiniMax ACP',
    description:'MiniMax Code 本机 CLI',source:'https://www.npmjs.com/package/@minimax-ai/code',
    fields:nativeFields(['default','plan','auto','bypassPermissions']),
    notes:'沿用本机 MiniMax Code 的登录和模型。首次使用请在终端运行 mcode login。原工具要求批准时，星港会显示请求。'},
  opencode:{id:'opencode',name:'OpenCode',color:'#90704e',initials:'OC',transport:'OpenCode ACP',
    description:'OpenCode 本机 CLI',source:'https://opencode.ai/docs/acp/',fields:standardAcpFields,
    notes:'沿用本机 OpenCode 登录和 BYOK 配置。需要时在终端运行 opencode auth login。'},
  copilot:{id:'copilot',name:'GitHub Copilot CLI',color:'#646d9d',initials:'CP',transport:'Copilot ACP',
    description:'GitHub Copilot 本机 CLI',source:'https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-copilot-cli',fields:[model,effort,
      select('permissionMode','工作方式',['',['default','常规模式'],['agent','Agent'],['plan','计划模式'],['autopilot','Autopilot'],
        ...['auto','acceptEdits','dontAsk','bypassPermissions'].map(id=>[id,mode[id]])]),
      select('allowAll','工具批准方式',['',['off','询问'],['auto','辅助审核'],['on','允许所有工具']],'')],
    notes:'沿用本机 Copilot 登录或 BYOK 配置。需要时在终端运行 copilot，再输入 /login。'},
  zcode:{id:'zcode',name:'ZCode',color:'#45788f',initials:'ZC',transport:'ZCode Protocol',
    description:'ZCode 本机 CLI',source:'https://zcode.z.ai/cn/docs',fields:nativeFields(['build','edit','plan','guarded','auto','yolo']),notes:nativeNote}
};

export function providerDefinition(id, custom){
  if(!isCustomAcpProviderId(id))return Object.hasOwn(PROVIDERS,id)?PROVIDERS[id]:undefined;
  const name=custom?.name||id;
  const initials=custom?.initials||Array.from(name.split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join('').toUpperCase()).slice(0,2).join('');
  return {id,name,initials,color:custom?.color||'#497987',transport:'ACP',custom:true,fields:standardAcpFields,
    source:custom?.source||'',notes:custom?.notes||'',configuredCommand:custom?.command||'',registryId:custom?.registryId||'',configuredEnv:custom?.env||{},
    configuredPrefixArgs:custom?.prefixArgs||[],acpArgs:custom?.args||['acp']};
}

export function validateOptions(provider, raw = {}) {
  const definition=providerDefinition(provider);
  if (!definition || !raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('工具选项无效');
  const result = {};
  for (const field of definition.fields) {
    let value = raw[field.key] ?? field.default;
    if(field.type==='effort'&&(typeof value!=='string'||value.length>100||value&&!/^[a-zA-Z0-9_-]+$/.test(value)))throw new Error('思考强度格式无效');
    if (field.type === 'select' && !field.choices.some(c => c.value === value)) throw new Error(`${field.label}选项无效`);
    if (['text','textarea'].includes(field.type) && (typeof value !== 'string' || value.length > (field.key === 'objective' ? 4000 : 500))) throw new Error(`${field.label}格式无效`);
    if (field.type === 'checkbox' && typeof value !== 'boolean') throw new Error(`${field.label}格式无效`);
    if (field.type === 'number' && value !== '') {
      value = Number(value); if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${field.label}应为正整数`);
    }
    result[field.key] = value;
  }
  if(definition.fastMode && raw.fastMode!==undefined){
    if(typeof raw.fastMode!=='boolean')throw new Error('快速模式格式无效');
    result.fastMode=raw.fastMode;
  }
  if(provider==='codex')Object.assign(result,codexPermissionSelection(raw));
  return result;
}

function* candidatesOnPath(name, executableOnly, searchPath, watchFiles) {
  const suffixes=process.platform!=='win32'||extname(name)?['']:(executableOnly?['.exe']:['.exe','.cmd']);
  for (const dir of searchPath.split(delimiter)) {
    if(!isAbsolute(dir.replace(/^"|"$/g,'')))continue;
    for (const suffix of suffixes) {
      const candidate = join(dir.replace(/^"|"$/g,''), name + suffix);
      watchFiles?.add(candidate);
      if (executableFile(candidate)) yield candidate;
    }
  }
}
export function findOnPath(name, executableOnly, searchPath, watchFiles) {
  return candidatesOnPath(name,executableOnly,searchPath,watchFiles).next().value??null;
}
function commandRuntime(command,prefixArgs=[],onPath,id){
  if(!command||!executableFile(command))return null;
  if(process.platform==='win32'&&/\.(cmd|bat|ps1)$/i.test(command)){
    const npm=windowsNpmRuntime(command,name=>onPath(name,true),id);
    return npm?{...npm,prefixArgs:[...npm.prefixArgs,...prefixArgs]}:null;
  }
  return {command,prefixArgs};
}
let codexPackage;
const desktopCodexName='codex-desktop';
const desktopCodexPath=/^[a-z]:[\\/](?:[^\\/]+[\\/])*WindowsApps[\\/]OpenAI\.Codex_\d+(?:\.\d+){3}_(?:x64|arm64|x86)__2p2nqsd0c76g0[\\/]app[\\/]resources[\\/]codex\.exe$/i;
function findPackagedCodex() {
  if(codexPackage&&Date.now()<codexPackage.expires&&
    (!codexPackage.command||existsSync(codexPackage.command)))return codexPackage.command;
  let command=null;
  try{
    const powershell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const installed=execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
       $family = 'OpenAI.Codex_2p2nqsd0c76g0'
       try {
         $app = Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop | Where-Object PackageFamilyName -eq $family | Sort-Object Version -Descending | Select-Object -First 1
         if ($app.InstallLocation) { $app.InstallLocation; return }
       } catch {}
       $packages = 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages'
       Get-ChildItem -LiteralPath $packages -ErrorAction SilentlyContinue |
         Where-Object { $_.PSChildName -match '^OpenAI\\.Codex_([0-9]+(?:\\.[0-9]+){3})_(x64|arm64|x86)__2p2nqsd0c76g0$' } |
         Sort-Object { [version]($_.PSChildName.Split('_')[1]) } -Descending |
         ForEach-Object { $_.GetValue('PackageRootFolder') } |
         Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'app/resources/codex.exe') -PathType Leaf) } |
         Select-Object -First 1`
    ],{encoding:'utf8',timeout:2500,windowsHide:true,stdio:['ignore','pipe','ignore']}).trim();
    const candidate=join(installed,'app','resources','codex.exe');
    if(isAbsolute(installed)&&existsSync(candidate))command=candidate;
  }catch{}
  codexPackage={command,expires:Date.now()+5000};
  return command;
}

export function discover(root, id, override = {}, {packagedCodex=findPackagedCodex,searchPath=process.env.PATH||'',watchFiles}={}) {
  const onPath=(name,executableOnly=false)=>findOnPath(name,executableOnly,searchPath,watchFiles);
  if(override.command&&isAbsolute(override.command))watchFiles?.add(override.command);
  if(isCustomAcpProviderId(id)){
    const raw=override.command||'';
    const command=isAbsolute(raw)?raw:raw&&onPath(raw);
    if(process.platform!=='win32'&&/\.(cmd|bat|ps1)$/i.test(command||''))return null;
    const runtime=commandRuntime(command,override.prefixArgs,onPath);
    return runtime?{...runtime,acpArgs:override.args??['acp'],...(override.env&&Object.keys(override.env).length?{env:{...runtime.env,...override.env}}:{})}:null;
  }
  if (override.command) {
    if(id==='codex'&&process.platform==='win32'&&(override.command===desktopCodexName||desktopCodexPath.test(override.command))){
      const installed=packagedCodex();
      return commandRuntime(installed||(desktopCodexPath.test(override.command)?override.command:null),override.prefixArgs,onPath);
    }
    if(isNativeCliId(id))return discoverNativeCli(id,override,onPath,searchPath);
    const command = isAbsolute(override.command) ? override.command : onPath(override.command);
    if(id==='deepseek'&&command){
      const desktop=deepseekDesktopRuntime(command);
      if(desktop){
        const args=override.prefixArgs||[],samePath=(a,b)=>process.platform==='win32'?resolve(a).toLowerCase()===resolve(b).toLowerCase():resolve(a)===resolve(b);
        const nativeEntry=args[0]===desktop.prefixArgs[0]&&typeof args[1]==='string'&&samePath(args[1],desktop.prefixArgs[1]);
        return {...desktop,prefixArgs:nativeEntry?args:[...desktop.prefixArgs,...args]};
      }
    }
    return commandRuntime(command,override.prefixArgs,onPath,id);
  }
  return installedRuntimes(root,id,{packagedCodex,searchPath,watchFiles}).next().value??null;
}

function* installedRuntimes(root,id,{packagedCodex=findPackagedCodex,searchPath,watchFiles,multiple=false}){
  const onPath=(name,executableOnly=false)=>findOnPath(name,executableOnly,searchPath,watchFiles);
  if(isNativeCliId(id)){
    const allOnPath=multiple ? (name,only)=>candidatesOnPath(name,only,searchPath,watchFiles) : undefined;
    yield* nativeCliRuntimes(id,{},onPath,searchPath,allOnPath);
    return;
  }
  const home = homedir(), local = process.env.LOCALAPPDATA || join(home,'AppData','Local');
  const windows=process.platform==='win32';
  const name=id==='antigravity'?'agy':id==='deepseek'?'dsh':id;
  const codexCache=join(local,'OpenAI','Codex','bin');
  const runtimeFor=file=>(id==='deepseek'&&file?deepseekDesktopRuntime(file):null)||commandRuntime(file,[],onPath,id);
  for(const command of candidatesOnPath(name,false,searchPath,watchFiles)){
    const runtime=runtimeFor(command);
    if(!runtime)continue;
    if(id==='codex'&&windows){
      const fromCache=relative(codexCache,command);
      // A desktop helper can add a stale cached copy to PATH.
      if(!isAbsolute(fromCache)&&fromCache!=='..'&&!fromCache.startsWith('..'+sep)){
        const packaged=runtimeFor(packagedCodex());
        if(packaged)yield packaged;
      }
    }
    yield runtime;
  }
  if(id==='codex'&&windows){
    const packaged=runtimeFor(packagedCodex());
    if(packaged)yield packaged;
  }
  if(!windows){
    const userCli=join(home,'.local','bin',name);
    watchFiles?.add(userCli);
    if(executableFile(userCli))yield {command:userCli,prefixArgs:[]};
  }
  const candidates = id === 'claude' ? [join(home,'.local','bin','claude.exe')] : id === 'antigravity' ?
    [join(local,'agy','bin','agy.exe'),join(root,'.runtime','antigravity','agy.exe')] : id === 'ollama' ?
    [join(local,'Programs','Ollama','ollama.exe'),'/Applications/Ollama.app/Contents/Resources/ollama'] : [];
  if (id === 'codex' && windows) {
    candidates.push(join(local,'Programs','OpenAI','Codex','bin','codex.exe'),join(codexCache,'codex.exe'));
    watchFiles?.add(codexCache);
    try{
      for(const entry of readdirSync(codexCache,{withFileTypes:true}).reverse()){
        if(entry.isDirectory())candidates.push(join(codexCache,entry.name,'codex.exe'));
      }
    }catch{}
  }
  for(const file of candidates){
    if(!isAbsolute(file))continue;
    watchFiles?.add(file);
    if(executableFile(file))yield {command:file,prefixArgs:[]};
  }
  if(windows){
    const dirs=wingetLinks(local);
    for(const dir of dirs){
      if(!isAbsolute(dir))continue;
      const file=join(dir,name+'.exe');
      watchFiles?.add(file);
      if(executableFile(file))yield {command:file,prefixArgs:[]};
    }
    if(id==='codex'||id==='claude'||id==='deepseek'){
      const npm=join(process.env.APPDATA||join(home,'AppData','Roaming'),'npm',name+'.cmd');
      if(isAbsolute(npm)){
        watchFiles?.add(npm);
        const runtime=runtimeFor(npm);
        if(runtime)yield runtime;
      }
    }
  }
  if (id === 'deepseek') {
    const entry = join(root,'.runtime','deepseek','node_modules','@deepseek-ai','dsh','lib','bin.js');
    if (existsSync(entry)) yield { command: process.execPath, prefixArgs:[entry] };
    // The desktop installer ships the CLI even when its optional PATH entry is disabled.
    if(windows){
      for(const base of [join(local,'Programs'),process.env.ProgramFiles]){
        if(!base||!isAbsolute(base))continue;
        const dir=join(base,'DeepSeek Harness');
        const exe=join(dir,'DeepSeek Harness.exe');
        watchFiles?.add(exe);
        watchFiles?.add(join(dir,'resources','app.asar'));
        watchFiles?.add(join(dir,'resources','runtime','cli','bin','dsh.cmd'));
        const desktop=deepseekDesktopRuntime(exe);
        if(desktop)yield desktop;
      }
    }
  }
}

export function runtimeFingerprint(runtime) { return runtimeIdentity(runtime); }

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const retryDiscovery=[120,350,850];
const installGapMs=5000;
const temporaryCliError=error=>['ENOENT','EBUSY','ETXTBSY','EPERM'].includes(error.code)||
  /MODULE_NOT_FOUND|Cannot find module/.test(error.stderr||'');

export function claudeCapabilities(version){
  const match=version.match(/\b(\d+)\.(\d+)\.(\d+)\b/),parts=match?.slice(1).map(Number);
  return {nativeNoPrompts:!!parts&&(parts[0]>2||parts[0]===2&&(parts[1]>1||parts[1]===1&&parts[2]>=259))};
}

function verifiedSnapshot(publication,fingerprint,verification){
  const data=publication?.saved?.data;
  return !publication?.pending && data?.runtimeId===fingerprint ? {...data,verification} : null;
}

export class ProviderRegistry {
  constructor(root, dataDir, store, {searchPath=new WindowsProviderPath()}={}) {
    this.root=root; this.dataDir=dataDir; this.store=store; this.searchPath=searchPath;this.cache=new Map();this.probing=new Map();this.resolved=new Map();this.serviceChecks=new Map();this.services=new Map();this.modelCatalog=new ModelCatalog(root);this.menu=new ModelMenuCache(dataDir);this.usageReader=new UsageReader(root);this.contextLimitsReader=new ContextLimits();this.externalTools=new ExternalTools({root,dataDir});this.acpRegistry=new AcpRegistry(dataDir);
    this.installGaps=new Map();
    const saved=store.setting('providers',{}).codex;
    if(process.platform==='win32'&&desktopCodexPath.test(saved?.command))
      this.configure('codex',{command:saved.command,prefixArgs:saved.prefixArgs||[]});
    this.restoreMenuStamps();
  }
  definition(id){return providerDefinition(id,customAcpEntry(this.store,id));}
  createCustom(raw,options){
    const {id}=saveCustomAcp(this.store,raw,undefined,options);
    return this.probe(id,true);
  }
  registryLookup(){
    const searchPath=this.searchPath.current();
    return name=>findOnPath(name,false,searchPath);
  }
  async registryAgents(refresh=false){
    const loaded=await this.acpRegistry.load(refresh);
    const added=new Map(customAcpEntries(this.store).filter(entry=>entry.registryId).map(entry=>[entry.registryId,entry.id]));
    return {agents:normalizeRegistry(loaded.data,{onPath:this.registryLookup(),added}),fetchedAt:loaded.fetchedAt,stale:!!loaded.stale};
  }
  async addFromRegistry(registryId){
    const existing=customAcpEntries(this.store).find(entry=>entry.registryId===registryId);
    if(existing)throw Object.assign(new Error('已添加过这个工具'),{status:409,providerId:existing.id});
    const loaded=await this.acpRegistry.load();
    return this.createCustom(customAcpFromRegistry(loaded.data,registryId,{onPath:this.registryLookup()}),{fromRegistry:true});
  }
  removeCustom(id){
    removeCustomAcp(this.store,id);
    this.installGaps.delete(id);
    this.invalidate(id);
  }
  invalidate(id){
    this.cache.delete(id);this.probing.delete(id);this.resolved.clear();
    this.modelCatalog.invalidate(id);this.menu.invalidate(id);
    this.usageReader.invalidate(id);
  }
  configuration(id){return isCustomAcpProviderId(id)?customAcpEntry(this.store,id):this.store.setting('providers',{})[id];}
  setupPaths(id,active){
    const saved=this.configuration(id);
    const searchPath=this.searchPath.current();
    const pathKey=file=>{
      const path=realFile(file);
      return process.platform==='win32'?path.toLowerCase():path;
    };
    const key=runtime=>runtime?.command ? JSON.stringify([
      pathKey(runtime.command),runtime.prefixArgs.map(arg=>isAbsolute(arg)?pathKey(arg):arg)
    ]) : '';
    const current=key(active);
    const programs=[];
    const seen=new Set();
    for(const runtime of installedRuntimes(this.root,id,{searchPath,multiple:true})){
      const identity=key(runtime);
      if(seen.has(identity))continue;
      seen.add(identity);
      const desktop=id==='deepseek'&&runtime.env?.ELECTRON_RUN_AS_NODE==='1';
      const prefixArgs=desktop?[]:runtime.prefixArgs;
      const entry=prefixArgs.find(arg=>isAbsolute(arg)&&/\.[cm]?js$/i.test(arg));
      programs.push({command:runtime.command,prefixArgs,path:entry||runtime.command,active:identity===current});
    }
    return {
      configured:saved?.command ? {command:saved.command,prefixArgs:saved.prefixArgs||[]} : null,
      active:active?.command ? {command:active.command,prefixArgs:active.prefixArgs} : null,
      programs
    };
  }
  contextLimits(id,cwd,model,refresh=false){return this.contextLimitsReader.get(id,this.resolve(id),cwd,model,refresh);}
  cachedContextLimits(id,cwd,model){return this.contextLimitsReader.peek(id,this.resolve(id),cwd,model);}
  usage(id,cwd,options={}){return this.usageReader.get(id,this.resolve(id),cwd,options);}
  observeCodexUsage(runtime,event,fingerprint){
    if(fingerprint&&this.identity('codex')!==fingerprint)return;
    if(event.type==='account-changed')this.usageReader.invalidate('codex');
    else this.usageReader.observeCodex(runtime,event.snapshot);
  }
  async snapshot(id,cwd,{waitForInstall=false,allowUnreachable=false}={}){
    requireRegisteredProvider(this.store,id);
    const command=this.configuration(id)?.command;
    const searchRequired=!command||!isAbsolute(command)||/\.(cmd|bat|ps1)$/i.test(command);
    if(searchRequired)await this.searchPath.refresh(waitForInstall);
    requireRegisteredProvider(this.store,id);
    let runtime=this.resolve(id,cwd);
    if(waitForInstall)for(const ms of retryDiscovery){
      if(runtime)break;
      await sleep(ms);
      if(ms===retryDiscovery.at(-1)&&searchRequired)await this.searchPath.refresh(true);
      runtime=this.resolve(id,cwd);
    }
    if(id==='ollama'&&runtime){
      let host;
      try{host=ollamaHost(runtime.env);}
      catch(error){
        if(!allowUnreachable)throw error;
        return {runtime,fingerprint:this.identity(id,runtime)};
      }
      let check=this.serviceChecks.get(host);
      if(!check){
        check=ollamaRequest(host,'/api/version',{timeout:4000}).then(result=>{
          if(typeof result.version!=='string'||!result.version)throw new Error('Ollama /api/version 未返回版本');
          this.services.set(host,result.version);
          return result.version;
        }).catch(error=>{this.services.delete(host);throw error;}).finally(()=>this.serviceChecks.delete(host));
        this.serviceChecks.set(host,check);
      }
      try{await check;}catch(error){if(!allowUnreachable)throw error;}
    }
    return {runtime,fingerprint:this.identity(id,runtime)};
  }
  identity(id,runtime=this.resolve(id),watchFiles){
    if(id==='deepseek'&&runtime){
      const home=runtime.env?.DSH_HOME||process.env.DSH_HOME||join(homedir(),'.dsh');
      const configs=[join(home,'settings.yaml'),join(home,'cordis.patch.yml'),...['desktop','sdk'].map(profile=>join(home,'profiles',profile,'cordis.patch.yml'))];
      runtime={...runtime,identityFiles:[...(runtime.identityFiles||[]),...configs]};
    }
    if(!runtime&&isCustomAcpProviderId(id))return runtimeIdentity({configuration:this.configuration(id)});
    if(id!=='ollama'||!runtime)return runtimeIdentity(runtime,[],watchFiles);
    let host;
    try{host=ollamaHost(runtime.env);}catch{return runtimeIdentity(runtime,['invalid-ollama-host']);}
    return runtimeIdentity(runtime,[host,this.services.get(host)||'unreachable']);
  }
  menuScope(id){
    return catalogKey(id,this.configuration(id),id==='deepseek'?process.env.DSH_HOME:'',id==='ollama'?process.env.OLLAMA_HOST:'');
  }
  menuKey(id,cwd){return catalogKey(this.menuScope(id),cwd);}
  restoreMenuStamps(){
    if(!this.menu.disk.size)return;
    const byScope=new Map();
    for(const id of registeredProviderIds(this.store))byScope.set(this.menuScope(id),id);
    const detectors=new Map();
    for(const [key,saved] of this.menu.disk){
      const id=byScope.get(saved.scope);
      if(!id)continue;
      try{
        if(!detectors.has(id)){
          const files=new Set(),runtime=this.resolve(id,undefined,files);
          const fingerprint=this.identity(id,runtime,files);
          const paths=[...files];
          detectors.set(id,{fingerprint,runtime,files:paths,stamp:watchStamp(paths),path:process.env.PATH});
        }
        const detector=detectors.get(id),entry=this.menu.entry(id,key);
        if(entry.needsProbe||entry.data.runtimeId!==detector.fingerprint)continue;
        entry.data={...entry.data,verification:this.verification(id,detector.runtime,detector.fingerprint)};
        Object.assign(entry,{files:detector.files,stamp:detector.stamp,path:detector.path,checkAt:Date.now()+4000});
        // cwd is represented only by a hash on disk. Prime capability fallback on its first strong read.
        entry.fromDisk=true;
      }catch{/* A missing or changing installation is checked by the first menu request. */}
    }
  }
  async modelsForMenu(id,cwd,refresh=false){
    const key=this.menuKey(id,cwd),entry=this.menu.entry(id,key);
    if(refresh||!entry.data||entry.needsProbe)return this.models(id,cwd,refresh);
    const unchanged=entry.files && entry.stamp===watchStamp(entry.files) && entry.path===process.env.PATH;
    if(unchanged&&Date.now()<entry.checkAt)return entry.data;
    if(!entry.pending){
      const previous=entry.data;
      entry.pending=new Promise(resolve=>setImmediate(resolve)).then(async()=>{
        await this.models(id,cwd,false,{menuCheck:true});
        if(this.menu.entries.get(key)===entry&&catalogChanged(previous,entry.data))
          this.onCatalogChange?.({provider:id,cwd,runtimeId:entry.data.runtimeId});
      }).catch(()=>{}).finally(()=>{entry.pending=null;});
    }
    return {...entry.data,stale:true,refreshing:true};
  }
  syncPublished(id,cwd,key,entry,fingerprint) {
    const state=this.menu.published(key);
    if(state?.version===entry.catalogVersion)return state;
    this.modelCatalog.forget(id,fingerprint,cwd);
    const data=state && !state.pending && state.saved?.data.runtimeId===fingerprint ? state.saved.data : null;
    entry.catalogVersion=state?.version;
    entry.data=data;
    entry.fromDisk=!!data;
    entry.needsProbe=!data;
    entry.files=null;
    if(data)this.modelCatalog.recordKnown(id,fingerprint,cwd,data);
    return state;
  }
  async models(id,cwd,refresh=false,{menuCheck=false}={}){
    const key=this.menuKey(id,cwd),entry=this.menu.entry(id,key);
    const initial=await this.snapshot(id,undefined,{allowUnreachable:true});
    const running=entry.loading;
    if(running?.fingerprint===initial.fingerprint &&
      (running.refresh || (!refresh && (!running.menuCheck || menuCheck))))return running.promise;

    if(id!=='ollama')this.syncPublished(id,cwd,key,entry,initial.fingerprint);
    // A shared load owns both its result and its disk transaction. Readers joining
    // a forced probe must await its revocation before they can observe completion.
    const load={fingerprint:initial.fingerprint,refresh,menuCheck};
    entry.loading=load;
    const ownsEntry=()=>entry.loading===load&&this.menu.entries.get(key)===entry&&this.menuKey(id,cwd)===key;
    load.promise=this.readModels(id,cwd,key,entry,initial,load,ownsEntry).finally(()=>{
      if(entry.loading===load)entry.loading=null;
    });
    return load.promise;
  }
  async readModels(id,cwd,key,entry,initial,load,ownsEntry){
    const {refresh,menuCheck}=load;
    for(let attempt=0;attempt<3;attempt++){
      const {runtime,fingerprint}=attempt===0?initial:await this.snapshot(id,undefined,{allowUnreachable:true});
      if(ownsEntry())load.fingerprint=fingerprint;
      const disk=entry.data;
      const reuse=!refresh&&!entry.needsProbe&&id!=='ollama'&&(!entry.files||entry.fromDisk||menuCheck)&&['native','configured','manual'].includes(disk?.source)&&disk.runtimeId===fingerprint;
      let ticket;
      const probing=id==='ollama'?undefined:{
        begin:()=>ticket=this.menu.beginProbe(key,this.menuScope(id),refresh),
        join:shared=>{
          ticket=shared;
          if(refresh)this.menu.forceProbe(key,ticket);
        }
      };
      const result=reuse?disk:await this.modelCatalog.get(id,runtime,cwd,(refresh||entry.needsProbe)&&attempt===0,
        fingerprint,()=>this.identity(id)===fingerprint,probing);
      if(ticket)load.ticket=ticket;
      const files=new Set(),currentRuntime=this.resolve(id,undefined,files);
      const current=id==='ollama'?(await this.snapshot(id,undefined,{allowUnreachable:true})).fingerprint:this.identity(id,currentRuntime,files);
      if(current===fingerprint){
        const data={...result,...result.error?{error:this.definition(id).name+' · '+result.error}:{},
          runtimeId:fingerprint,verification:this.verification(id,runtime,fingerprint)};
        const publication=!ticket ? null : ownsEntry() || result.source==='unavailable'
          ? await this.menu.finishProbe(key,ticket,data)
          : {...this.menu.published(key),accepted:false};
        const lost=publication && !publication.accepted;
        const winner=lost && verifiedSnapshot(publication,fingerprint,data.verification);
        const effective=lost ? winner || {source:'unavailable',models:[],runtimeId:fingerprint,verification:data.verification} : data;
        if(ownsEntry()){
          if(publication){
            entry.catalogVersion=publication.version;
            if(!lost && result.source==='unavailable' && publication.saved?.data.runtimeId===fingerprint)
              this.modelCatalog.recordKnown(id,fingerprint,cwd,publication.saved.data);
            this.modelCatalog.confirm(id,fingerprint,cwd,ticket,lost?effective:result,{
              forgetKnown:!!lost || (ticket.force && !publication.saved),reprobe:!!lost
            });
          }else if(reuse)this.modelCatalog.recordKnown(id,fingerprint,cwd,data);
          entry.needsProbe=!!lost;
          entry.fromDisk=false;
          entry.files=lost ? null : [...files];
          entry.stamp=entry.files ? watchStamp(entry.files) : null;
          entry.path=process.env.PATH;
          entry.checkAt=Date.now()+(id==='ollama'||['unavailable','aliases'].includes(effective.source)?4000:30000);
          entry.data=effective;
        }
        return effective;
      }
    }
    const unavailable={models:[],source:'unavailable',error:'工具正在更新，请稍后重试。',runtimeId:this.identity(id),verification:null};
    const publication=load.ticket && await this.menu.finishProbe(key,load.ticket,unavailable);
    const winner=publication && !publication.accepted && verifiedSnapshot(publication,unavailable.runtimeId,null);
    if(ownsEntry() && (refresh||publication)){
      entry.data=winner || unavailable;
      entry.files=null;
      entry.needsProbe=true;
      if(publication){
        entry.catalogVersion=publication.version;
        this.modelCatalog.forget(id,load.fingerprint,cwd);
        if(winner)this.modelCatalog.recordKnown(id,unavailable.runtimeId,cwd,winner);
      }
    }
    return winner || unavailable;
  }
  knownModels(id,runtime=this.resolve(id),cwd){
    const fingerprint=this.identity(id,runtime);
    if(id!=='ollama' && cwd===undefined){
      for(const workspace of this.modelCatalog.knownWorkspaces(id,fingerprint)){
        const known=this.knownModels(id,runtime,workspace);
        if(known)return known;
      }
      return null;
    }
    if(id!=='ollama'){
      const key=this.menuKey(id,cwd),entry=this.menu.entry(id,key);
      const current=this.syncPublished(id,cwd,key,entry,fingerprint);
      if(current?.pending)return null;
      if(entry.fromDisk && current?.saved?.data.runtimeId===fingerprint)
        this.modelCatalog.recordKnown(id,fingerprint,cwd,current.saved.data);
    }
    return this.modelCatalog.knownCatalog(id,runtime,fingerprint,cwd);
  }

  resolve(id,cwd,watchFiles) {
    if(isCustomAcpProviderId(id)&&!this.configuration(id))return null;
    requireRegisteredProvider(this.store,id);
    const network=id==='claude'?readClaudeNetworkPolicy(this.root,this.dataDir):null;
    const configured=this.configuration(id);
    const discovered=discover(this.root,id,configured,{searchPath:this.searchPath.current(),watchFiles});
    if(id==='ollama')return {...(discovered||{command:'',prefixArgs:[]}),env:{OLLAMA_HOST:process.env.OLLAMA_HOST||'http://127.0.0.1:11434'}};
    let runtime=applyClaudeNetworkPolicy(discovered,id,network);
    if(runtime&&id==='claude'&&cwd){
      const externalTools=network&&existsSync(cwd)
        ?{...this.externalTools.snapshot(cwd),executionPolicy:'claude-client-network-v3-git',dataDir:this.dataDir,sandboxExecutable:this.resolve('codex')?.command,normalPolicy:network}
        :this.externalTools.runtimePolicy(cwd,()=>this.resolve('codex')?.command);
      if(externalTools)runtime={...runtime,externalTools};
    }
    if(runtime){
      // Moving the launcher under the same configuration does not move the native session.
      const {command,prefixArgs,...policy}=runtime;
      const binding={provider:id,configured:configured?.sessionCommand||configured?.command||'',prefixArgs:configured?.prefixArgs||[],...policy};
      if(id==='qoder')binding.nativeOverride=process.env.QODER_CLI_BIN||'';
      if(id==='qodercn')binding.nativeOverride=process.env.QODERCN_CLI_BIN||'';
      Object.defineProperty(runtime,'sessionBinding',{value:binding});
    }
    return runtime;
  }
  // For views. Resolving a Claude run reads the tool grants and rechecks each tool's path on disk
  // (tens of milliseconds); the context meter is recomputed on every push of a running reply and
  // every page's poll, so a view reuses a resolution for a few seconds. Launches resolve afresh.
  cachedResolve(id,cwd) {
    const key=id+'\0'+(cwd||''),hit=this.resolved.get(key),now=Date.now();
    if(hit&&now-hit.at<RESOLVE_REUSE_MS)return hit.runtime;
    const runtime=this.resolve(id,cwd);this.resolved.delete(key);this.resolved.set(key,{at:now,runtime});
    if(this.resolved.size>64)this.resolved.delete(this.resolved.keys().next().value);
    return runtime;
  }
  verification(id,runtime=this.resolve(id),fingerprint=this.identity(id,runtime)) {
    const saved=this.store.setting('verification',{})[id];
    return saved&&runtime&&saved.fingerprint===fingerprint?saved:null;
  }
  // Status reads do not launch a CLI.
  verifications(){
    const saved=this.store.setting('verification',{});
    return Object.fromEntries(Object.keys(saved).filter(id=>registeredProviderIds(this.store).includes(id)).map(id=>[id,this.verification(id)]).filter(([,value])=>value));
  }

  async probe(id, refresh = false, snapshot = null) {
    for(let attempt=0;attempt<3;attempt++){
      const {fingerprint,runtime}=snapshot||await this.snapshot(id,undefined,{
        allowUnreachable:true,waitForInstall:refresh&&attempt===0
      });
      if(runtime?.command)this.installGaps.set(id,null);
      else if(!runtime&&this.installGaps.has(id)){
        const until=this.installGaps.get(id)??Date.now()+installGapMs;
        if(Date.now()<until){
          this.installGaps.set(id,until);
          return this.updatingStatus(id,fingerprint);
        }
        this.installGaps.delete(id);
      }
      const cached=this.cache.get(id);
      if(!refresh&&cached?.fingerprint===fingerprint&&Date.now()<cached.expires)return cached.value;
      const pending=this.probing.get(id);
      let promise=pending?.fingerprint===fingerprint?pending.promise:null;
      if(!promise){
        promise=this.check(id,runtime,fingerprint).then(value=>{
          if(this.identity(id)===fingerprint&&this.probing.get(id)?.promise===promise){
            const expires=value.status!=='installed' ? Date.now()+2500 :
              id==='ollama' ? Date.now()+10000 : Infinity;
            value.verification=this.verification(id,runtime,fingerprint);
            this.cache.set(id,{fingerprint,value,expires});
          }
          return value;
        }).finally(()=>{if(this.probing.get(id)?.promise===promise)this.probing.delete(id);});
        this.probing.set(id,{fingerprint,promise});
      }
      const value=await promise;
      if(snapshot||this.identity(id)===fingerprint)return value;
    }
    return this.updatingStatus(id);
  }
  updatingStatus(id,runtimeId){
    return {...this.definition(id),installed:true,status:'check-failed',temporarilyUnavailable:true,
      statusLabel:'程序暂时不可用 · 请重新检测',version:'',runtimeId};
  }
  async check(id,found,fingerprint) {
    let value = { ...this.definition(id), installed:!!found, command:found?.command || '', prefixArgs:found?.prefixArgs || [],
      status:found ? 'installed' : 'missing', statusLabel:found ? '已安装 · 连接待验证' : '未找到程序', version:'', nativeGoal:false,nativeAutoReview:false,nativePlan:['claude','antigravity'].includes(id) };
    value.runtimeId=fingerprint;
    if(id==='antigravity')value.nativeAcp=false;
    if(!found){
      const configured=value.custom?value.configuredCommand:this.configuration(id)?.command;
      if(/\.(cmd|bat|ps1)$/i.test(configured||'')){
        if(process.platform==='win32'&&!value.custom){
          const file=isAbsolute(configured)?configured:findOnPath(configured,false,this.searchPath.current());
          if(executableFile(file)){
            value.installed=true;
            value.status='check-failed';
            value.statusLabel='已找到启动脚本 · 无法直接运行';
          }
        }
        if(value.installed||value.custom)
          value.error='无法直接启动此 Windows 脚本。请指向 .exe，或使用 node.exe 并填写脚本前置参数。';
      }
    }
    if(id==='ollama'){
      try{value.version=this.services.get(ollamaHost(found?.env))||'';}
      catch{
        value.status='check-failed';
        value.statusLabel='Ollama · 启动 · OLLAMA_HOST 地址无效';
        return value;
      }
      value.installed=!!found?.command||!!value.version;
      value.status=value.installed?'installed':'missing';
      value.statusLabel=value.version?'本机服务运行中':value.installed?'已安装 · 本机服务未运行':'本机服务未运行';
      if(value.version){
        try{
          const tags=await ollamaRequest(ollamaHost(found?.env),'/api/tags',{timeout:3000});
          if(Array.isArray(tags.models))value.hasModels=tags.models.some(model=>model?.name);
        }catch{/* A version alone doesn't establish that any model is available. */}
      }
      return value;
    }
    if (found) {
      let stage='--version';
      try {
        await requireClaudeNetworkProtection(found);
        const versionArgs=[...found.prefixArgs,'--version'];
        const env=childEnvironment(found.env);
        if(id==='copilot')env.COPILOT_AUTO_UPDATE='false';
        const version=()=>exec(found.command,versionArgs,{timeout:12000,maxBuffer:200000,windowsHide:true,env});
        let result;
        for(let attempt=0;;attempt++){
          try{result=await version();break;}
          catch(error){
            const temporary=temporaryCliError(error);
            if(value.custom&&!temporary){
              stage='ACP initialize';
              const response=await acpHandshake(id,found,this.root);
              result={stdout:response.agentInfo?.version||''};
              value.statusLabel='ACP 握手通过';
              break;
            }
            if(!temporary||attempt>=retryDiscovery.length||this.identity(id)!==fingerprint)throw error;
            await sleep(retryDiscovery[attempt]);
          }
        }
        const versionLines=redact(String(result.stdout)).trim().split(/\r?\n/);
        value.version=(id==='copilot'?versionLines.find(line=>/^GitHub Copilot CLI \S+\.$/.test(line))??versionLines.at(-1):versionLines.at(-1)).slice(0,150);
        // Never forward login output. Older versions may not have a status command.
        if(id==='codex'||id==='antigravity'){
          const auth=(...args)=>exec(found.command,[...found.prefixArgs,...args],
            {timeout:4000,maxBuffer:65536,windowsHide:true,env:childEnvironment(found.env)});
          // Some agy versions print help on stderr even on success. Only run
          // the non-interactive flag when the installed CLI advertises it.
          const help=id==='antigravity' ? await auth('help','login').catch(()=>null) : null;
          const supported=id==='codex'||[help?.stdout,help?.stderr].some(text=>/^\s*--status\b/m.test(text||''));
          if(supported){
            try{
              await auth('login',id==='codex'?'status':'--status');
              value.loggedIn=true;
            }catch(error){
              if(error.code===1&&/^\s*(?:error:\s*)?(?:not (?:logged|signed) in|you are not (?:logged|signed) in)\b/im
                .test(error.stderr+'\n'+error.stdout))value.loggedIn=false;
            }
            if(value.loggedIn!=null)value.statusLabel=value.loggedIn?'已登录 · 实际调用待验证':'尚未登录';
          }
        }
        if(id==='antigravity'){
          const help=await exec(found.command,[...found.prefixArgs,'acp','--help'],
            {timeout:2500,maxBuffer:100000,windowsHide:true,env:childEnvironment(found.env)}).catch(()=>null);
          value.nativeAcp=/Agent Client Protocol[\s\S]*stdio server/i.test([help?.stdout,help?.stderr].filter(Boolean).join('\n'));
        }
        if(id==='claude'){
          Object.assign(value,claudeCapabilities(value.version));
          try{
            const result=await exec(found.command,[...found.prefixArgs,'auth','status'],{timeout:12000,maxBuffer:200000,windowsHide:true,env:childEnvironment(found.env)});
            const auth=JSON.parse(result.stdout);
            if(typeof auth.loggedIn==='boolean'){
              value.loggedIn=auth.loggedIn;
              value.statusLabel=auth.loggedIn?'已登录 · 实际调用待验证':'Claude Code 尚未登录';
            }
          }catch(error){
            // CLI exits nonzero when logged out. Older releases may not expose auth status.
            try{if(JSON.parse(error.stdout).loggedIn===false){value.loggedIn=false;value.statusLabel='Claude Code 尚未登录';}}catch{}
          }
        }
        if (id === 'codex') {
          let dir;
          try{
            mkdirSync(this.dataDir,{recursive:true});
            dir=mkdtempSync(join(this.dataDir,'schema-'));
            await exec(found.command,[...found.prefixArgs,'app-server','generate-json-schema','--experimental','--out',dir],{timeout:15000,maxBuffer:200000,windowsHide:true,env:childEnvironment(found.env)});
            value.nativeGoal = existsSync(join(dir,'v2','ThreadGoalSetParams.json'));
            value.nativePlan=existsSync(join(dir,'v2','CollaborationModeListResponse.json'));
            value.nativeAutoReview=['ThreadStartParams.json','ThreadResumeParams.json','TurnStartParams.json'].every(file=>{
              try{return JSON.parse(readFileSync(join(dir,'v2',file),'utf8')).definitions?.ApprovalsReviewer?.enum?.includes('auto_review')===true;}catch{return false;}
            });
          }catch{/* Older CLIs can run even if they cannot export a schema. */}
          finally{if(dir)try{rmSync(dir,{recursive:true,force:true});}catch{}}
          if(value.fields)value.fields=value.fields.map(f=>f.key==='mode'?{...f,choices:f.choices.filter(c=>
            (c.value!=='goal'||value.nativeGoal)&&(c.value!=='plan'||value.nativePlan))}:f);
        }
      } catch(e) {
        value.status='check-failed';value.statusLabel='程序检查失败 · 可重试';
        value.temporarilyUnavailable=temporaryCliError(e);
        value.error=redact(`${value.name} ${value.version||'版本未知'} · ${stage} · ${String(e.stderr||e.message)}`).slice(0,600);
      }
    }
    // Preserve the welcome layout across CLI upgrades, never the verification
    // badge. A removed app, explicit logout or custom executable cannot inherit it.
    if(value.status==='installed' && value.loggedIn==null && !value.custom && !this.configuration(id)?.command){
      const saved=this.store.setting('verification',{})[id];
      if(saved?.ok && saved.fingerprint!==fingerprint)value.previouslyVerified=true;
    }
    return value;
  }
  async list(refresh = false, { cliOnly = false } = {}) {
    const ids=registeredProviderIds(this.store).filter(id=>!cliOnly||id!=='ollama');
    const items=await Promise.all(ids.map(async id=>{
      try{return await this.probe(id,refresh);}catch(error){if(error.status!==404)throw error;return null;}
    }));
    return items.filter(item=>item&&(!item.custom||customAcpEntry(this.store,item.id)));
  }
  record(id,ok,error='',fingerprint=this.identity(id)) {
    const runtime=this.resolve(id);
    if(!runtime||this.identity(id,runtime)!==fingerprint)return;
    if(id==='ollama'){
      try{if(!this.services.has(ollamaHost(runtime.env)))return;}catch{return;}
    }
    const all=this.store.setting('verification',{});
    all[id]={ok,error,date:new Date().toISOString(),revision:(all[id]?.revision||0)+1,fingerprint};
    this.store.setSetting('verification',all);
    const cached=this.cache.get(id);
    if(ok&&cached?.fingerprint===fingerprint)cached.value={...cached.value,verification:all[id]};
    else this.cache.delete(id);
  }
  configure(id, config) {
    if(isCustomAcpProviderId(id)){
      saveCustomAcp(this.store,config,id);
      this.installGaps.delete(id);
      this.invalidate(id);
      return;
    }
    if (!PROVIDERS[id] || typeof config.command!=='string' || config.command.length>2000 || !Array.isArray(config.prefixArgs) || config.prefixArgs.some(x=>typeof x!=='string'||x.length>2000)) throw new Error('程序路径或前置参数无效');
    const all=this.store.setting('providers',{});
    const followDesktop=id==='codex'&&process.platform==='win32'&&(config.command===desktopCodexName||desktopCodexPath.test(config.command));
    const previous=all[id];
    // Existing native session fingerprints include the historical setting. Keep that identity
    // separate from the command used to locate the next installation.
    const sessionCommand=followDesktop&&(previous?.sessionCommand||(desktopCodexPath.test(previous?.command)&&previous.command));
    all[id]={command:followDesktop?desktopCodexName:config.command,prefixArgs:config.prefixArgs,...sessionCommand?{sessionCommand}:{}};
    this.installGaps.delete(id);
    this.store.setSetting('providers',all);
    this.invalidate(id);
    // Returning to a prior configuration may reopen model menus saved before the switch.
    const scope=this.menuScope(id);
    for(const [key,saved] of this.menu.disk){
      if(saved.scope===scope)this.menu.entry(id,key).needsProbe=true;
    }
  }
}
