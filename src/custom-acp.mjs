import { isAbsolute } from 'node:path';
import { isCustomAcpProviderId, PROVIDER_IDS } from './provider-ids.mjs';

const key='providers.customAcp';
const colors=['#497987','#81649e','#8d6a48','#567c59','#a65e78','#596ca1'];
const limit=32;

export const customAcpEntries=store=>store.setting(key,[])||[];
export const customAcpEntry=(store,id)=>isCustomAcpProviderId(id)?customAcpEntries(store).find(entry=>entry.id===id):undefined;
export const registeredProviderIds=store=>[...PROVIDER_IDS,...customAcpEntries(store).map(entry=>entry.id)];
export const isRegisteredProvider=(store,id)=>PROVIDER_IDS.includes(id)||!!customAcpEntry(store,id);

const fail=(message,status=400)=>Object.assign(new Error(message),{status});
export function requireRegisteredProvider(store,id){
  if(!isRegisteredProvider(store,id))throw fail(isCustomAcpProviderId(id)?'自定义 ACP CLI 已删除或尚未添加，请选择可用工具。':'未知工具',isCustomAcpProviderId(id)?404:400);
}

function checkedText(value,label,max,required=false){
  if(typeof value!=='string'||value.length>max||/[\0\r\n]/.test(value)||required&&!value.trim())throw fail(label+'格式无效');
  return value.trim();
}
function checkedEnv(value){
  if(value==null)return {};
  if(typeof value!=='object'||Array.isArray(value))throw fail('环境变量应为键值对');
  const entries=Object.entries(value);
  if(entries.length>32||entries.some(([key,val])=>!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)||typeof val!=='string'||val.length>2000||val.includes('\0')))
    throw fail('环境变量格式无效');
  return Object.fromEntries(entries);
}
function checkedArgs(value){
  if(!Array.isArray(value)||value.length>64||value.some(arg=>typeof arg!=='string'||arg.length>2000||arg.includes('\0')))throw fail('参数应为字符串数组');
  return [...value];
}

// `fromRegistry` entries are built server-side from the ACP registry; only they may carry
// env (registry runtime flags) and registryId. Hand-entered settings never store env.
export function saveCustomAcp(store,raw,id,{fromRegistry=false}={}){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||
    Object.keys(raw).some(field=>!['name','command','args','prefixArgs','color','initials','source','notes',...(fromRegistry?['env','registryId']:[])].includes(field)))throw fail('自定义 ACP CLI 设置无效');
  const entries=customAcpEntries(store);
  const previous=id?customAcpEntry(store,id):null;
  if(id&&!previous)requireRegisteredProvider(store,id);
  if(!id&&entries.length>=limit)throw fail('最多可添加 32 个自定义 ACP CLI');
  const next={name:'',command:'',args:['acp'],prefixArgs:[],env:{},registryId:'',color:colors[entries.length%colors.length],initials:'',source:'',notes:'',...previous,...raw};
  const name=checkedText(next.name,'名称',60,true);
  const command=checkedText(next.command,'程序路径或命令名',2000,true);
  if(!isAbsolute(command)&&(!/^[^\s\\/:]+$/.test(command)||command==='.'||command==='..'))throw fail('请填写完整程序路径或 PATH 中的命令名');
  const source=checkedText(next.source,'说明链接',2000);
  if(source){
    let url;
    try{url=new URL(source);}catch{throw fail('说明链接必须是 HTTP 或 HTTPS URL');}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw fail('说明链接必须是 HTTP 或 HTTPS URL');
  }
  const color=checkedText(next.color,'颜色',7)||previous?.color||colors[entries.length%colors.length];
  if(!/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(color))throw fail('颜色应为十六进制颜色');
  const initials=checkedText(next.initials,'简称',4);
  if(Array.from(initials).length>2)throw fail('简称应为 1–2 个字符');
  const registryId=checkedText(next.registryId,'注册表编号',64);
  if(registryId&&!/^[a-z][a-z0-9-]*$/.test(registryId))throw fail('注册表编号格式无效');
  const entry={id,name,command,args:checkedArgs(next.args),prefixArgs:checkedArgs(next.prefixArgs),env:checkedEnv(next.env),registryId,color,initials,source,notes:checkedText(next.notes,'说明',400)};
  if(!id){
    const slug=name.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48)||'cli';
    // Keep retired IDs reserved so old conversations never point to a different executable.
    const taken=new Set([...store.setting('providers.retiredAcpIds',[]),...entries.map(item=>item.id)]);
    entry.id='acp-'+slug;
    for(let n=2;taken.has(entry.id);n++){
      const suffix='-'+n;
      entry.id='acp-'+slug.slice(0,48-suffix.length)+suffix;
    }
  }
  store.setSetting(key,previous?entries.map(item=>item.id===id?entry:item):[...entries,entry]);
  return entry;
}

export function removeCustomAcp(store,id){
  if(!customAcpEntry(store,id))throw fail('自定义 ACP CLI 不存在',404);
  store.db.exec('SAVEPOINT remove_custom_acp');
  try{
    store.setSetting(key,customAcpEntries(store).filter(entry=>entry.id!==id));
    store.setSetting('providers.retiredAcpIds',[...store.setting('providers.retiredAcpIds',[]),id]);
    for(const setting of ['providers','verification','provider.permissions']){
      const values=store.setting(setting,{});
      if(Object.hasOwn(values,id)){delete values[id];store.setSetting(setting,values);}
    }
    store.db.exec('RELEASE remove_custom_acp');
  }catch(error){
    store.db.exec('ROLLBACK TO remove_custom_acp; RELEASE remove_custom_acp');
    throw error;
  }
}
