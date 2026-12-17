// Both launchers use this worker. Electron runs it in Node mode so ASAR
// modules resolve. Catalog discovery mounts only the installed LLM adapters.
const { readFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { homedir } = require('node:os');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');

const plugins = {
  credentials: ['dsh-credentials-local'],
  'deepseek-account': ['dsh-deepseek-account', 'dsh-deepseek-account-platform'],
  'llm-deepseek': ['dsh-llm-deepseek-api-key', 'dsh-llm-deepseek'],
  'llm-deepseek-account': ['dsh-llm-deepseek-account'],
  'llm-pi-ai': ['dsh-llm-pi-ai']
};

async function readOptional(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
}

async function readConfig(yaml, home, args, legacy, cwd = process.cwd()) {
  const expression = Symbol('profile expression');
  const schema = yaml.DEFAULT_SCHEMA.extend(new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar', construct: () => expression
  }));
  const entries = new Map();
  if (legacy) {
    const settings = yaml.load(await readOptional(join(home, 'settings.yaml')), { schema }) || {};
    for (const id of Object.keys(plugins)) {
      const key = id === 'credentials' ? 'credentials-local' : id;
      if (settings[key]) entries.set(id, { config: settings[key] });
    }
  }
  function apply(rows) {
    for (const row of Array.isArray(rows) ? rows : []) {
      if (Array.isArray(row?.insert)) apply(row.insert);
      if (!Object.hasOwn(plugins, row?.id)) continue;
      const prior = entries.get(row.id);
      entries.set(row.id, {
        config: { ...prior?.config, ...row.config },
        disabled: row.disabled ?? prior?.disabled,
        name: row.name ?? prior?.name
      });
    }
  }
  const sdk = join(home, 'profiles', 'sdk');
  for (const file of ['cordis.yml', 'cordis.patch.yml']) {
    apply(yaml.load(await readOptional(join(sdk, file)), { schema }));
  }
  for (const [index, arg] of args.entries()) {
    const file = arg === '--patch' ? args[index + 1] : arg.startsWith('--patch=') ? arg.slice(8) : '';
    if (file) apply(yaml.load(await readFile(resolve(cwd, file), 'utf8'), { schema }));
  }
  function hasExpression(value, visited = new Set()) {
    if (value === expression) return true;
    if (!value || typeof value !== 'object' || visited.has(value)) return false;
    visited.add(value);
    return Object.values(value).some(child => hasExpression(child, visited));
  }
  return id => {
    const row = entries.get(id);
    if (row?.disabled === true || row?.disabled === expression || hasExpression(row?.config)) return null;
    if (row?.name && !plugins[id].some(name => row.name === '@deepseek-ai/' + name)) return null;
    return row?.config || {};
  };
}

async function metadata(entry, provider, model, args = []) {
  const native = createRequire(entry);
  const load = name => import(pathToFileURL(native.resolve(name)).href);
  const vendor = name => load('@deepseek-ai/' + name);
  async function available(names) {
    for (const name of names) {
      try { native.resolve('@deepseek-ai/' + name); }
      catch (error) { if (error.code === 'MODULE_NOT_FOUND') continue; throw error; }
      return vendor(name);
    }
    return null;
  }
  const modern = await available(['dsh-llm-deepseek-api-key']);
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const [yaml, cordis, { LlmRuntime }, boot, credentials, proxy] = await Promise.all([
    load('js-yaml'), ...['cordis', 'dsh-llm', 'dsh-app-boot', 'dsh-credentials-local', 'dsh-http-proxy'].map(vendor)
  ]);
  const config = await readConfig(yaml, home, args, !modern);
  const environment = boot.loadLayeredEnv('dsh', process.cwd(), () => {});
  const ctx = new cordis.Context();
  ctx.provide('launchEnvironment', environment);
  const credentialOptions = config('credentials');
  if (credentialOptions) {
    // The native credential plugin can migrate its file on startup. Expose
    // native parsing and read operations without mounting any writer or watcher.
    const { filename } = credentials.resolveSpec({ ...credentialOptions, dshHome: home });
    const raw = await readOptional(filename);
    const { refs, records } = credentials.parseCredentialsDocument(
      credentials.renderFlatLayoutMigration(raw) || raw, filename
    );
    ctx.provide('credentials', {
      async resolve(ref) {
        const inherited = environment.getFrom(ref, ['process'])?.value;
        const stored = refs.get(ref);
        const fallback = environment.getFrom(ref, ['project-env', 'user-env'])?.value;
        const value = modern ? stored || inherited || fallback : inherited || stored || fallback;
        return value ? { value } : undefined;
      },
      async readRecord(key) { return records?.get(key); }
    });
  }
  let invalidProxy = false;
  const restoreProxy = await proxy.installProxyFromEnvironment(environment, () => { invalidProxy = true; });
  try {
    if (invalidProxy) return { models: [], source: 'manual' };
    await ctx.plugin(LlmRuntime);
    // DSH 0.3 gates both native adapters on deepseekAuth. Cordis silently
    // leaves them inactive when the service is missing. Older DSH lacks it.
    const deepseekAuth = await available(['dsh-deepseek-auth']);
    if (deepseekAuth) await ctx.plugin(deepseekAuth.default);
    const routes = [
      ['llm-deepseek', 'deepseek-official'],
      ['llm-deepseek-account', 'deepseek-account'],
      ['llm-pi-ai', '']
    ];
    for (const [id, channel] of routes) {
      if (provider && channel && provider !== channel) continue;
      const options = config(id);
      if (!options) continue;
      if (provider && id === 'llm-pi-ai' && !Object.hasOwn(options.providers || {}, provider)) continue;
      try {
        const adapter = id === 'llm-deepseek' && modern ? modern : await available(plugins[id]);
        if (!adapter) continue;
        if (id === 'llm-deepseek-account' && config('deepseek-account')) {
          const [auth, account] = await Promise.all([vendor('dsh-authorization'), available(plugins['deepseek-account'])]);
          if (account) {
            await ctx.plugin(auth.default);
            await ctx.plugin(account.default, config('deepseek-account'));
          }
        }
        await ctx.plugin(adapter, options);
      } catch {
        // A bad configuration for one channel must not hide other channels.
      }
    }
    const channels = ctx.llm.listProviders().filter(row => !provider || row.id === provider);
    const catalogs = await Promise.allSettled(channels.map(async ({ id: channel }) => {
      const rows = await ctx.llm.listModels(channel);
      const selected = model ? rows.filter(row => row.id === model) : rows;
      return Promise.all(selected.map(async row => {
        const info = await ctx.llm.resolveModelInfo(channel, row.id).catch(() => null);
        const window = info?.context?.contextWindow;
        return {
          id: row.id, label: row.name || row.id, provider: channel,
          ...(info?.reasoning ? { reasoning: info.reasoning } : {}),
          ...(Number.isSafeInteger(window) && window > 0 ? { contextWindow: window } : {})
        };
      }));
    }));
    return { models: catalogs.flatMap(result => result.status === 'fulfilled' ? result.value : []), source: 'native' };
  } finally {
    await restoreProxy();
  }
}

function report(task) {
  task.then(result => {
    process.stdout.write(JSON.stringify(result), () => process.exit(0));
  }, () => {
    // Native loaders can include configuration values in errors.
    process.stderr.write('Unable to read installed DeepSeek model configuration.\n', () => process.exit(1));
  });
}

if (require.main === module) report(metadata(process.argv[2], process.argv[3], process.argv[4], process.argv.slice(5)));

module.exports = { metadata, readConfig, report };
