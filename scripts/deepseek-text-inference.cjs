// Runs inside the installed desktop's Electron Node runtime so official ASAR
// packages resolve. Compose only the LLM service and the selected native route.
const { readFile } = require('node:fs/promises');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');

const routePlugins = {
  'deepseek-account': ['llm-deepseek-account', 'dsh-llm-deepseek-account'],
  'deepseek-official': ['llm-deepseek', 'dsh-llm-deepseek-api-key']
};

async function readProfile(yaml, home) {
  // Treat expressions as unsupported configuration. Never execute profile
  // code or load arbitrary profile plugins in a light-chat process.
  const expression = Symbol('profile expression');
  const schema = yaml.DEFAULT_SCHEMA.extend(new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: () => expression }));
  const allowed = new Set(['credentials', 'deepseek-account', ...Object.values(routePlugins).map(([id]) => id)]);
  const settings = new Map();
  for (const profile of ['desktop', 'sdk']) {
    let raw;
    try { raw = await readFile(join(home, 'profiles', profile, 'cordis.patch.yml'), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const entries = yaml.load(raw, { schema });
    for (const item of Array.isArray(entries) ? entries : []) {
      if (!allowed.has(item?.id)) continue;
      const prior = settings.get(item.id);
      const config = { ...prior?.config, ...item.config };
      settings.set(item.id, { config, disabled: item.disabled ?? prior?.disabled, replacement: item.name || prior?.replacement });
    }
  }
  function hasExpression(value, visited = new Set()) {
    if (value === expression) return true;
    if (!value || typeof value !== 'object' || visited.has(value)) return false;
    visited.add(value);
    return Object.values(value).some(child => hasExpression(child, visited));
  }
  return (id, names = []) => {
    const entry = settings.get(id);
    if (entry?.disabled || (entry?.replacement && !names.includes(entry.replacement)) || hasExpression(entry?.config)) {
      throw Error('Incompatible DeepSeek profile');
    }
    return entry?.config || {};
  };
}

async function completeDeepseekText(llm, provider, input) {
  const { chooseLightEffort } = await import('../src/plugin-text-ai.mjs');
  const model = input.model;
  if (!provider?.trim() || !model?.trim()) return null;
  const info = await llm.resolveModelInfo(provider, model);
  const supported = info.reasoning?.efforts.map(row => row.id) || [];
  const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].filter(level => supported.includes(level));
  if (supported.length && !levels.length && !supported.includes(input.effort)) return null;
  const effort = chooseLightEffort(supported.includes(input.effort) ? supported : levels, input.effort);
  let text = '';
  for await (const chunk of llm.stream({
    provider, model, system: input.systemPrompt,
    messages: [{ role: 'user', content: [{ type: 'text', text: input.prompt }] }],
    tools: [], maxTokens: Number.isInteger(input.maxTokens) ? Math.min(6144, Math.max(128, input.maxTokens))
      : effort && effort !== 'off' ? 512 : 160,
    ...(effort && { reasoningEffort: effort })
  })) {
    if (chunk.type === 'tool-call-delta' || chunk.blockType === 'tool-call' || chunk.block?.type === 'tool-call') return null;
    if (chunk.type === 'text-delta') text += chunk.text;
    if (text.length > (input.maxTokens ? 12288 : 4096)) return null;
    if (chunk.type === 'finish') {
      return ['stop', 'max-tokens'].includes(chunk.reason?.kind) && text.trim() ? { text, model, effort } : null;
    }
  }
  return null;
}

async function run(entry, input) {
  const provider = input.service;
  if (!Object.hasOwn(routePlugins, provider) || !input.model?.trim()) return null;
  const native = createRequire(entry);
  const load = name => import(pathToFileURL(native.resolve('@deepseek-ai/' + name)).href);
  const yaml = await import(pathToFileURL(native.resolve('js-yaml')).href);
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const config = await readProfile(yaml, home);
  const [pluginId, moduleName] = routePlugins[provider];
  const options = config(pluginId, ['@deepseek-ai/' + moduleName]);
  const [cordis, { LlmRuntime }, credentials, adapter, boot, proxy] = await Promise.all(
    ['cordis', 'dsh-llm', 'dsh-credentials-local', moduleName, 'dsh-app-boot', 'dsh-http-proxy'].map(load)
  );
  const environment = boot.loadLayeredEnv('dsh', process.cwd(), () => {});
  let invalidProxy = false;
  const restoreProxy = await proxy.installProxyFromEnvironment(environment, () => { invalidProxy = true; });
  if (invalidProxy) {
    await restoreProxy();
    return null;
  }
  const ctx = new cordis.Context();
  ctx.provide('launchEnvironment', environment);
  // Native services keep credentials inside the vendor packages, including
  // endpoint validation and the account provider's sign-in flow.
  await ctx.plugin(credentials.default, {
    path: join(home, '.credentials.yaml'), dshHome: home,
    ...config('credentials', ['@deepseek-ai/dsh-credentials-local']), watch: false
  });
  if (provider === 'deepseek-account') {
    const accountModule = ['dsh-deepseek-account', 'dsh-deepseek-account-platform'].find(name => {
      try { native.resolve('@deepseek-ai/' + name); return true; }
      catch (error) { if (error.code === 'MODULE_NOT_FOUND') return false; throw error; }
    });
    if (!accountModule) return null;
    const [authorization, platform] = await Promise.all([load('dsh-authorization'), load(accountModule)]);
    await ctx.plugin(authorization.default);
    await ctx.plugin(platform.default, {
      desktopPlatform: process.platform,
      ...config('deepseek-account', ['@deepseek-ai/' + accountModule])
    });
  }
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(adapter, options);
  try { return await completeDeepseekText(ctx.llm, provider, input); }
  finally { await restoreProxy(); }
}

if (require.main === module) {
  (async () => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    for await (const part of process.stdin) {
      raw += part;
      // Allow the bounded draft and six recent excerpts, including nested JSON escaping.
      if (raw.length > 96 * 1024) return null;
    }
    return run(process.argv[2], JSON.parse(raw));
  })().then(result => process.stdout.write('\n' + JSON.stringify(result) + '\n', () => process.exit(0)),
    () => process.exit(1));
}

module.exports = { completeDeepseekText };
