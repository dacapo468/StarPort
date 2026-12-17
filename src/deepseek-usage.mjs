import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {parseEnv} from 'node:util';
import {isDeepseekDesktop,deepseekCliInvocation} from './deepseek-desktop.mjs';
import {readConfig} from '../scripts/deepseek-desktop-metadata.cjs';

const optional=async path=>{try{return await readFile(path,'utf8');}catch(error){if(error.code==='ENOENT')return '';throw error;}};

// Credentials remain in memory for a single request to DeepSeek's official host.
export async function deepseekBalance(runtime,cwd,_root,options={},request=fetch,loadNative){
  const provider=options.provider;
  if(!provider)return {status:'unsupported',reason:'请先选择 DeepSeek 服务渠道以查看用量'};
  if(provider==='deepseek-account')return {status:'unsupported',reason:'请在 DeepSeek Harness 查看账号用量；该账号额度与 API 余额不同'};
  if(provider!=='deepseek-official')return {status:'unsupported',reason:'请在当前模型服务的官方页面查询用量'};
  if(isDeepseekDesktop(runtime))return {status:'unsupported',reason:'当前桌面运行时的余额查询暂未接入，请在 DeepSeek 官方平台查看用量'};
  const invocation=deepseekCliInvocation(runtime);
  if(!invocation)return {status:'unsupported',reason:'无法识别当前 DeepSeek CLI 的安装位置，请前往官方平台查看用量'};
  const {entry,args}=invocation;
  const require=createRequire(entry),load=loadNative||(async name=>import(pathToFileURL(require.resolve(name)).href));
  const modernAdapter='@deepseek-ai/dsh-llm-deepseek-api-key';
  let modern=false;
  try{require.resolve(modernAdapter);modern=true;}catch(error){if(error.code!=='MODULE_NOT_FOUND')throw error;}
  const yaml=await load('js-yaml');
  const home=resolve(cwd,runtime.env?.DSH_HOME||process.env.DSH_HOME||join(homedir(),'.dsh'));
  const config=await readConfig(yaml,home,args,!modern,cwd);
  const route=config('llm-deepseek');
  if(!route)return {status:'unsupported',reason:'当前 DeepSeek 官方 API 渠道已禁用或使用了自定义配置'};
  const envModule=await load('@deepseek-ai/dsh-launch-environment');
  const environment=envModule.createLaunchEnvironmentSnapshot([
    {source:'process',values:{...process.env,...runtime.env}},
    {source:'project-env',path:join(cwd,'.env'),values:parseEnv(await optional(join(cwd,'.env')))},
    {source:'user-env',path:join(home,'.env'),values:parseEnv(await optional(join(home,'.env')))}]);
  const adapter=await load(modern?modernAdapter:'@deepseek-ai/dsh-llm-deepseek');
  const connection=adapter.resolveAdapterOptions(route,environment);
  const endpoint=new URL(connection.baseURL);
  if(endpoint.origin!=='https://api.deepseek.com'||endpoint.username||endpoint.password||!['/','/v1','/v1/','/beta','/beta/','/anthropic','/anthropic/'].includes(endpoint.pathname))
    return {status:'unsupported',reason:'当前配置使用自定义服务地址，星港不会将其凭据发送到其他服务'};
  const credentials=await load('@deepseek-ai/dsh-credentials-local');
  const credentialOptions=config('credentials');
  let stored;
  const ref=connection.apiKeyEnv;
  if(credentialOptions){
    const spec=credentials.resolveSpec({...credentialOptions,dshHome:home,
      ...typeof credentialOptions.path==='string'?{path:resolve(cwd,credentialOptions.path)}:{}});
    const raw=await optional(spec.filename);
    // Parse legacy layout in memory only. Querying must not migrate credential files.
    stored=credentials.parseCredentialsDocument(credentials.renderFlatLayoutMigration(raw)||raw,spec.filename).refs.get(ref);
  }
  const inherited=environment.getFrom(ref,['process'])?.value;
  const fallback=environment.getFrom(ref,['project-env','user-env'])?.value;
  const key=modern?stored||inherited||fallback:inherited||stored||fallback;
  if(!key)return {status:'login_required',reason:'请先在 DeepSeek Harness 中配置官方服务的 API Key'};
  const response=await request('https://api.deepseek.com/user/balance',{headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok){if([401,403].includes(response.status))return {status:'login_required',reason:'DeepSeek 官方服务未接受当前凭据，请在原工具中检查配置'};throw new Error('DeepSeek 用量查询失败 (HTTP '+response.status+')');}
  const native=await response.json();
  if(typeof native.is_available!=='boolean'||!Array.isArray(native.balance_infos))throw new Error('厂商返回了无法识别的用量格式');
  return {status:'ok',native};
}
