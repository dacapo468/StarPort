'use strict';

// Shared connection status and official links. Only probes run on the host.
globalThis.StarportSetup = (() => {
  const { el, avatar, icon } = StarportUI;
  const endpoint = '/providers/setup';
  const profiles = {
    codex: ['ChatGPT', 'chatgpt'], claude: ['Claude', 'claude'], antigravity: ['Gemini', 'gemini'],
    deepseek: ['DeepSeek', 'deepseek'], kimi: ['Kimi', 'kimi'], qwen: ['Qwen', 'qwen'],
    zcode: ['GLM', 'glm'], mcode: ['MiniMax', 'minimax'], grok: ['Grok', 'grok'],
    codebuddy: ['Hunyuan', 'hunyuan'], qoder: ['Qoder'], qodercn: ['Qoder CN'],
    copilot: ['Copilot'], opencode: ['OpenCode'], ollama: ['Ollama']
  };
  // Other tools that can run each companion's model family. The official tool comes first.
  // A connected alternative stays listed only if its own model list confirms the family.
  const channelMap = {
    codex: ['codex', 'copilot', 'opencode'], claude: ['claude', 'copilot', 'opencode'],
    antigravity: ['antigravity', 'copilot', 'opencode'], deepseek: ['deepseek', 'qodercn', 'ollama', 'opencode'],
    kimi: ['kimi', 'opencode'], qwen: ['qwen', 'qodercn', 'ollama', 'opencode'],
    zcode: ['zcode', 'ollama', 'opencode'], mcode: ['mcode', 'opencode'], grok: ['grok', 'copilot', 'opencode']
  };
  const families = {
    codex: /\bgpt[-\s]?\d|\bo[1-9]\b/i, claude: /\bclaude\b|\b(?:sonnet|opus|haiku|fable)[-\s]?\d/i, antigravity: /\bgemini\b|\bgemini\d/i,
    deepseek: /^deepseek/i, kimi: /^(?:kimi|moonshot)/i, qwen: /^(?:qwen|qwq)/i,
    zcode: /^(?:glm|chatglm)/i, mcode: /^minimax/i, grok: /^grok/i
  };
  const say = (zh, en) => i18n.language === 'en' ? en : zh;
  const remote = () => document.querySelector('meta[name="starport-mobile-channel"]')?.content === '1';
  const button = (text, onclick, cls = 'sp-btn') => el('button', { type:'button', class:cls, text, onclick });
  function link(href, text, cls = 'setup-site') {
    const node = el('a', {href, text, class:cls, target:'_blank', rel:'noopener noreferrer'});
    node.append(icon('external'));
    return node;
  }
  const badges = {
    ollama: 'M5 10Q3 1 6 2Q8 2 9 7Q12 6 15 7Q16 2 18 2Q21 1 19 10C24 24 0 24 5 10ZM8 12v1m8-1v1m-5 2h2l-1 1z',
    qoder: 'M19 12a7 7 0 1 1-7-7 7 7 0 0 1 7 7ZM14 14l6 6M8 12l3 0M12 8v3',
    qodercn: 'M19 12a7 7 0 1 1-7-7 7 7 0 0 1 7 7ZM14 14l6 6M9 11l3-2 3 2-3 3z',
    opencode: 'M3 6h18v13H3zM7 10l3 2.5L7 15m6 0h4',
    copilot: 'M4 12a8 8 0 0 1 16 0v4Q12 22 4 16zM4 12H2v3h2m16-3h2v3h-2M8 11v2m8-2v2m-6 2q2 1 4 0'
  };
  function badge(p) {
    const node = mark(p);
    if (badges[p.id]) {
      node.setAttribute('aria-hidden','true');
      node.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="' + badges[p.id] + '"/></svg>';
    }
    return node;
  }
  const settings = () => StarportSettings.open('connections');
  let catalog, loading;
  function loadCatalog() {
    if (!loading) loading = api(endpoint).then(data => {
      catalog = data;
    }).catch(() => { loading = null; });
    return loading;
  }
  // Readiness controls the tool shortcuts. Only a verified reply earns the connected badge.
  function phase(p) {
    if (!p || p.retired || p.status === 'missing') return 'missing';
    if (p.temporarilyUnavailable || p.status === 'check-failed') return 'error';
    if (!p.installed) return 'missing';
    if (p.id === 'ollama') {
      if (!p.version) return 'offline';
      if (p.hasModels === false) return 'empty';
      if (p.hasModels !== true && p.verification?.ok !== true) return 'error';
    } else if (p.loggedIn === false) return 'login';
    if (p.verification?.ok === false) return 'failed';
    return p.verification?.ok === true ? 'connected' : 'pending';
  }
  function connected(p) {
    if (p.retired || !['connected','pending'].includes(phase(p))) return false;
    if (p.id === 'ollama') return p.hasModels ?? !!p.verification?.ok;
    return p.connected === true || p.loggedIn === true || p.verification?.ok === true ||
      (!!p.custom && p.status === 'installed' && !!p.version);
  }
  const needsSetup = p => !!p && !p.retired && ['missing','error','offline','empty','login','failed'].includes(phase(p));
  // For automatic picks, which prefer a tool whose last request did not fail.
  const canSelect = p => ['connected', 'pending'].includes(phase(p));
  // A failed request says nothing about the setup, so the user can still choose this tool.
  const canRun = p => canSelect(p) || phase(p) === 'failed';
  function status(p, key = phase(p)) {
    switch (key) {
      case 'checking': return say('正在检测…','Checking…');
      case 'unavailable': return say('暂时无法检测','Check unavailable');
      case 'error': return p.temporarilyUnavailable ? say('程序暂时不可用','Temporarily unavailable') : p.installed ? say('已找到程序，启动失败','Found, but could not start') : say('暂时无法检测','Check unavailable');
      case 'missing': return say('未找到程序','Program not found');
      case 'offline': return say('已安装，服务未运行','Installed, service offline');
      case 'empty': return say('服务已启动，暂无模型','Service running, no models');
      case 'login': return say('已安装，未登录','Installed, signed out');
      case 'failed': return say('最近一次调用失败','Last request failed');
      case 'connected': return say('已连接','Connected');
      default: return p.loggedIn ? say('已登录，待验证','Signed in, unverified') :
        p.id === 'ollama' ? say('服务已启动，待验证','Service running, unverified') :
        say('已安装，待验证','Installed, unverified');
    }
  }
  function label(p) {
    switch (phase(p)) {
      case 'missing': return say('检测接入','Check setup');
      case 'login': return say('登录指南','Sign-in guide');
      case 'pending': return say('验证连接','Verify connection');
      case 'connected': return t('连接设置');
      default: return say('排查连接','Troubleshoot');
    }
  }
  const toolName = p => p.id === 'ollama' ? say('本地模型','Local models') : p.id === 'opencode' ? 'OpenCode CLI' : p.name;
  function face(p) {
    const [, file] = profiles[p.id] || [p.name];
    return file ? avatar({ avatarImage:file+'.png', avatar:p.initials }) : badge(p);
  }
  function updateRow(row, p) {
    if (p.custom || p.retired) return;
    const key = JSON.stringify([i18n.language, phase(p)]);
    if (row.dataset.setup === key) return;
    row.dataset.setup = key;
    row.querySelector('.setup-actions')?.remove();
    const action = button(label(p), () => open(p.id, {origin:'settings'}), 'room-text-action setup-actions');
    row.dataset.state = phase(p);
    row.querySelector('header').append(action);
  }

  function chat(id, owner = id, companionId, options) {
    document.querySelector('#settings-dialog[open]')?.close();
    return StarportAgentsRoom.startSetupChat(id, profiles[owner]?.[0] || provider(id)?.name, owner, companionId, options);
  }

  const channelProbes = new Map();
  const catalogConfirmed = data => !data?.loading && ['native','configured','manual'].includes(data?.source);
  const fingerprint = p => JSON.stringify([modelWorkspace(), p.runtimeId, p.version, p.missingCommand]);
  function probeChannel(p) {
    const workspace = modelWorkspace();
    const key = fingerprint(p);
    const previous = channelProbes.get(p.id);
    if (previous?.key === key && (previous.pending || Date.now() < previous.retryAt)) return previous;
    const cached = peekProviderModels(p.id);
    const compatible = !p.runtimeId || !cached?.runtimeId || cached.runtimeId === p.runtimeId;
    const entry = { key, state: 'checking', models: null, retryAt: 0 };
    channelProbes.set(p.id, entry);
    if (compatible && catalogConfirmed(cached) && (!previous || previous.key === key && previous.models !== cached.models)) {
      Object.assign(entry, {state: 'confirmed', models: cached.models, retryAt: Date.now() + 30000});
      return entry;
    }

    let timer;
    const current = () => channelProbes.get(p.id) === entry && workspace === modelWorkspace();
    const update = () => { if (current()) StarportAgentsRoom.scheduleRender(); };
    const read = fetchProviderModels(p.id, false, true).then(data => {
      if (!current()) return;
      if (!currentModelCatalog({ provider: p.id, workspace, data })) {
        channelProbes.delete(p.id);
        StarportAgentsRoom.scheduleRender();
        return;
      }
      const runtimeId = provider(p.id)?.runtimeId;
      const confirmed = catalogConfirmed(data) && (!runtimeId || !data.runtimeId || runtimeId === data.runtimeId);
      entry.models = confirmed ? data.models : null;
      entry.state = confirmed ? 'confirmed' : 'unknown';
      entry.retryAt = Date.now() + (confirmed ? 30000 : 5000);
    }).catch(() => {
      if (!current()) return;
      entry.state = 'unknown';
      entry.retryAt = Date.now() + 5000;
    }).finally(() => {
      clearTimeout(timer);
      if (channelProbes.get(p.id) === entry) entry.pending = null;
      update();
    });
    entry.pending = Promise.race([read, new Promise(resolve => {
      timer = setTimeout(() => {
        if (current()) { entry.state = 'timeout'; update(); }
        resolve();
      }, 1500);
    })]);
    return entry;
  }

  function alternatives(owner, sample = probeChannel) {
    return (channelMap[owner] || []).flatMap(id => {
      const p = provider(id);
      return id !== owner && p && connected(p) ? [[id, sample(p)]] : [];
    });
  }
  const match = (owner, entry) => entry.models?.some(row => matchesFamily(owner, row)) === true;

  document.addEventListener('starport-model-catalog-invalidated', ({ detail }) => {
    if (detail.provider) channelProbes.delete(detail.provider);
    else channelProbes.clear();
    globalThis.StarportAgentsRoom?.scheduleRender();
  });

  document.addEventListener('starport-model-catalog', ({detail}) => {
    if (!currentModelCatalog(detail) || !catalogConfirmed(detail.data)) return;
    const p = provider(detail.provider);
    const entry = p && channelProbes.get(p.id);
    if (entry && entry.key === fingerprint(p) && (!p.runtimeId || !detail.data.runtimeId || p.runtimeId === detail.data.runtimeId)) {
      Object.assign(entry, { state: 'confirmed', models: detail.data.models, retryAt: Date.now() + 30000 });
      StarportAgentsRoom.scheduleRender();
    }
  });
  function matchesFamily(owner, row) {
    const family = families[owner];
    const model = (row.resolvedModel || row.id || '').split('/').at(-1);
    return !!family && (family.test(model) || !row.resolvedModel && !/distill/i.test(model) && family.test(row.label || ''));
  }
  async function channelsFor(owner, target) {
    const probes = alternatives(owner);
    await Promise.all(probes.map(([, entry]) => entry.pending));
    const confirmed = new Map(probes);
    const routes = [...new Set([target, ...(channelMap[owner] || [owner])])].filter(id =>
      provider(id) && !provider(id).retired && (id === owner || id === target || confirmed.get(id)?.state !== 'confirmed' || match(owner, confirmed.get(id))));
    const preferred = canRun(provider(target)) ? target : canSelect(provider(owner)) ? owner :
      probes.find(([, entry]) => match(owner, entry))?.[0] ||
      (phase(provider(target)) === 'missing' && routes.find(id => phase(provider(id)) === 'login')) || target;
    return { routes, preferred };
  }

  function readiness(owner, id, gear, keepConfigured = false) {
    const p = provider(id);
    const channels = alternatives(owner);
    const alternate = channels.find(([, entry]) => match(owner, entry))?.[0];
    const key = phase(p);
    const state = gear ? 'ready' : canRun(p) || (!keepConfigured && alternate) ? 'select-model' :
      key === 'missing' ? 'connect' : key === 'login' ? 'login' : 'recheck';
    return { state, phase: key, gear, id, direct: canRun(p), alternate,
      probes: channels.map(([tool, entry]) => [tool, entry.key, entry.state, match(owner, entry)]) };
  }
  function channelTag(owner, id) {
    const p = provider(id);
    const now = connected(p) ? say('已连接','Connected') : phase(p) === 'login' ? say('已安装，未登录','Installed, signed out') :
      p.installed ? say('已安装','Installed') : id !== owner && id !== 'ollama' && say('未安装','Not installed');
    return [id === owner && say('官方（推荐）','Official (recommended)'), id === 'ollama' && say('本机运行','Runs locally'), now]
      .filter(Boolean).join(' · ');
  }

  const para = text => el('p', {text});
  const fold = (title, ...children) => el('details', {class:'sp-disclosure'}, [
    el('summary', {}, [icon('chevron'), title]), el('div', {class:'sp-disclosure-body'}, children)
  ]);

  function controls(p, onReturn, selection) {
    const node = el('span', {class:'setup-links'});
    if (!p || p.retired) return node;
    const add = (title, run) => node.append(button(title, run, 'room-text-action'));
    if (p.custom) add(t('连接设置'), settings);
    else {
      add(label(p), () => open(p.id, {origin:'gear', onReturn, selection}));
    }
    return node;
  }

  function pathForm(p, save) {
    const file = el('input', {type:'text', placeholder:t('可执行文件完整路径'), value:p.missingCommand || '', 'aria-label':t('程序')});
    const args = el('input', {type:'text', value:'[]', 'aria-label':t('前置参数')});
    const submit = button(t('保存并检查'), () => {
      try {
        const command = file.value.trim().replace(/^"(.*)"$/, '$1');
        const prefixArgs = command ? JSON.parse(args.value || '[]') : [];
        if (!Array.isArray(prefixArgs) || prefixArgs.some(v => typeof v !== 'string')) throw Error();
        save({command, prefixArgs});
      } catch { args.closest('details').open = true; args.focus(); args.setCustomValidity(t('参数应为字符串数组')); args.reportValidity(); }
    });
    args.oninput = () => args.setCustomValidity('');
    const path = fold(say('指定程序路径','Set program path'),
      para(say('粘贴可信程序的完整路径，留空恢复自动查找。',
        'Copy the full path of a trusted program. Leave blank for automatic detection.')),
      file, fold(t('前置参数'), args), submit);
    path.classList.add('setup-path');
    for (const input of [file,args]) input.classList.add('sp-mono');
    return path;
  }

  function publish(p) {
    const index = state.providers.findIndex(item => item.id === p.id);
    if (index === -1) return;
    const {paths, ...status} = p;
    state.providers[index] = status;
    StarportProviderCatalog.invalidate(p.id);
    refreshConnectionStatus(status);
    StarportAgentsRoom.scheduleRender();
  }

  const meet = (zh, en) => say([zh, '我就能来星港和你碰头了。'], en);
  const talk = (zh, en) => say([zh, '切回来就能聊。'], en);

  function hint(p, key, service, owner = p.id) {
    const partner = !!profiles[owner]?.[1];
    const name = toolName(p);
    switch (key) {
      case 'missing':
        if (p.missingCommand) return say('指定的程序路径已失效。请更正路径，或清空后保存以恢复自动查找。',
          'The saved path is unavailable. Correct it or clear and save to resume automatic detection.');
        if (p.id === 'ollama') return say('从官网下载并安装 Ollama，切回星港就会重新检测。',
          'Download and install Ollama, then return to Starport to check again.');
        if (p.id === 'deepseek') return meet('去官网装好 DeepSeek Harness，再登录或配置 API Key，',
          'Install DeepSeek Harness, then sign in or set up an API key so we can meet in Starport.');
        if (p.id === 'kimi') return meet('去官网装好命令行版并登录一下，',
          'Install the CLI from the official site and sign in so we can meet in Starport.');
        if (p.id === 'opencode') return say('从官网安装 OpenCode 命令行版并连接模型服务，切回星港就会重新检测。',
          'Install the OpenCode CLI and connect a model provider, then return to Starport to check again.');
        if (owner !== p.id) return meet(`去官网装好并登录 ${name}，`,
          `Install and sign in to ${name} so we can meet in Starport.`);
        return partner ? meet('去官网装好并登录一下，',
          'Install it from the official site and sign in so we can meet in Starport.')
          : say(`去官网装好并登录 ${name}，切回星港就会重新检测。`,
            `Install ${name} from the official site and sign in, then return to Starport to check again.`);
      case 'login':
        if (p.id === 'deepseek' && service === 'deepseek-official') return talk('就差最后一步了——在 DeepSeek Harness 里配好 API Key，',
          'One last step—set up your API key in DeepSeek Harness, then come back to chat.');
        if (p.id === 'deepseek' && (!service || service === 'deepseek')) return talk('就差最后一步了——在 DeepSeek Harness 里登录或配置 API Key，',
          'One last step—sign in or set up an API key in DeepSeek Harness, then come back to chat.');
        if (p.id === 'opencode') return say('在 OpenCode CLI 中连接模型服务，切回星港就会重新检测。',
          'Connect a model provider in the OpenCode CLI, then return to Starport to check again.');
        return partner ? talk(`就差最后一步了——在 ${name} 里登一下账号，`,
          `One last step—sign in to ${name}, then come back to chat.`)
          : say(`在 ${name} 中登录，切回星港就会重新检测。`,
            `Sign in to ${name}, then return to Starport to check again.`);
      case 'offline': return say('请先启动 Ollama，再重新检测。','Start Ollama, then check again.');
      case 'empty': return say('请在 Ollama 中下载一个模型。','Download a model in Ollama.');
      case 'failed': return say('请检查账号和模型权限，再试聊一次。','Check your account and model access, then try chatting again.');
      case 'error': case 'unavailable': return say('请检查程序路径，或稍后重试。','Check the program path or try again later.');
      case 'connected': return t('最近一次对话成功');
      case 'pending': return say('收到回复后即可确认连接。试聊可能产生费用。','Send a message to verify the connection. Usage may be billed.');
      default: return '';
    }
  }

  function hasSelectedGear(id, owner, companionId) {
    const companion = companionId ? StarportWorkflows.companion(companionId) :
      StarportWorkflows.companions().find(c => c.provider === owner);
    return companion?.gears?.some(gear => (gear.provider || companion.provider) === id && gear.model?.trim() &&
      (id !== 'deepseek' || gear.service?.trim()));
  }

  function deepseekHelp(key, service, recipe) {
    if (!['pending','connected','failed','login'].includes(key)) return [];
    const account = link(recipe.url, say('DeepSeek Harness 官网','DeepSeek Harness'));
    const api = service === 'deepseek-official'
      ? link('https://platform.deepseek.com/api_keys', say('获取 API Key','Get an API key'))
      : link('https://platform.deepseek.com/', say('DeepSeek 开放平台','DeepSeek Platform'));
    if (key === 'login') {
      // The primary action already links to the Harness site.
      return !service || service === 'deepseek' || service === 'deepseek-official' ? [api] : [];
    }
    if (service === 'deepseek-account') return [
      para(say('当前档位使用 DeepSeek 账号。请在 DeepSeek Harness 中登录。','This gear uses a DeepSeek account. Sign in to DeepSeek Harness.')),
      account
    ];
    if (service === 'deepseek-official') return [
      para(say('当前档位使用 DeepSeek API。请在 DeepSeek Harness 中配置 API Key。','This gear uses DeepSeek API. Set up your API key in DeepSeek Harness.')),
      api
    ];
    if (service) return [];
    return [el('ul', {class:'setup-services'}, [
      el('li', {}, [para(say('DeepSeek 账号渠道使用 Harness 登录。','The DeepSeek account channel uses Harness sign-in.')), account]),
      el('li', {}, [para(say('DeepSeek API 渠道在开放平台配置。','The DeepSeek API channel is set up on the open platform.')), api])
    ])];
  }

  async function open(id, {origin, onReturn, path = false, switchGear, accepted = false, selection, companion, isCurrent, onSelected, preserveRoute = false} = {}) {
    const current = isCurrent || StarportAgentsRoom.selectionContext({ protectDraft: origin === 'send' || origin === 'enhance' });
    if (provider(id)?.custom) { settings(); return; }
    if (!catalog) await loadCatalog();
    const owner = id;
    let recipe = catalog?.recipes[id];
    if (!recipe || !provider(id)) { toast(t('未能加载接入指南，请重试。')); return; }
    if (document.querySelector('.setup-dialog[open]')) return;
    // Companion entry points can connect through another tool that runs the same model family.
    const family = companion?.defaultProvider || companion?.provider || owner;
    const companionSetup = !!companion;
    const {routes, preferred} = companionSetup ? await channelsFor(family, owner) : {routes:[owner], preferred:owner};
    if (!current() || document.querySelector('.setup-dialog[open]')) return;
    if (catalog.recipes[preferred] && provider(preferred)) {
      id = preferred;
      recipe = catalog.recipes[id];
    }
    let p = provider(id), route = 0, unavailableModel = false;
    const selectionForRoute = () => (id === owner ? (typeof selection === 'function' ? selection() : selection) : null) ||
      (['send', 'enhance'].includes(origin) && state.chat?.provider === id ? state.chat.options?.[id] : null);
    const local = !remote() && catalog.local;
    const canChat = origin !== 'gear' && origin !== 'send';
    const dialog = el('dialog', {class:'sp-dialog sp-dialog-standard setup-dialog', 'aria-labelledby':'setup-title'});
    const close = () => dialog.close();
    const dismiss = button('', close, 'sp-btn sp-btn-ghost sp-btn-icon setup-close');
    dismiss.setAttribute('aria-label', t('关闭'));
    dismiss.append(icon('cross'));
    const [portrait, name] = companion ? [avatar(companion), companion.name] :
      [face(provider(owner)), profiles[owner]?.[0] || provider(owner).name];
    const subtitle = el('small');
    const switcher = routes.length > 1 ? el('button', {type:'button', class:'setup-channel',
      'aria-haspopup':'menu', 'aria-expanded':'false', 'aria-label':say('接入渠道','Connect via'),
      onclick:() => StarportUI.menu(switcher, routes.map(choice => ({
        label:provider(choice).name, hint:channelTag(family, choice), role:'menuitemradio', checked:choice === id,
        action:() => choice === id ? null : switchTo(choice)
      })), 'setup-channel-menu', {heading:say('接入渠道','Connect via'), alignStart:true})}, [subtitle, icon('chevron')]) : subtitle;
    const heading = el('header', {class:'setup-heading'}, [portrait,
      el('div', {}, [el('h2', {id:'setup-title',text:name,tabindex:'-1',autofocus:true}), switcher]), dismiss]);
    const result = el('div', {class:'setup-result', role:'status'});
    const explanation = el('div', {class:'setup-hint'});
    const panel = el('div', {class:'dialog-body'}, [result, explanation]);
    const footer = el('div', {class:'dialog-footer'});
    const pathNode = pathForm(p, config => inspect('save',config));
    const paths = fold(say('当前程序与版本','Program paths'));
    paths.classList.add('setup-programs');
    paths.hidden = true;
    const programs = paths.querySelector('.sp-disclosure-body');
    const [file,args] = pathNode.querySelectorAll('input');
    const pathDraft = () => JSON.stringify([file.value,args.value]);
    let initialPath = pathDraft();
    if (local) {
      pathNode.open = path;
      panel.append(paths,pathNode);
    } else panel.append(para(say('请在运行星港的电脑上完成检测。','Check on the computer running Starport.')));
    if (origin === 'send') panel.append(para(accepted ?
      say('解决后请返回对话，手动重发。','Return to chat and resend when ready.') :
      say('消息尚未发出，草稿已保留。','Message not sent. Your draft is saved.')));
    dialog.append(heading, panel, footer);

    const check = button(say('重新检测','Check again'), () => inspect('manual'), 'sp-btn sp-btn-ghost setup-probe');
    check.prepend(icon('recheck'));
    let busy = false, queued = false, queuedSave, changed = false, saving = false, returned = false;
    let focusTimer, pollTimer, timeout, interval = 10000;
    let shownPaths;
    const notifyReturn = () => {
      if (returned) return;
      returned = true;
      onReturn?.(id,changed);
    };
    const onFocus = () => {
      clearTimeout(focusTimer);
      if (document.hidden) return;
      focusTimer = setTimeout(() => inspect('focus'), 180);
    };
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    });
    dialog.onclose = () => {
      if (switcher !== subtitle && switcher.getAttribute('aria-expanded') === 'true') StarportUI.closeMenu();
      clearTimeout(focusTimer);
      clearTimeout(pollTimer);
      if (!saving) clearTimeout(timeout);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      dialog.remove();
      if (!saving) notifyReturn();
    };
    let startingChat = false;
    async function startChat(selectModel) {
      if (startingChat || !dialog.open) return;
      startingChat = true;
      const revision = viewRevision;
      const inView = () => dialog.open && revision === viewRevision && current();
      try {
        if (!selectModel) {
          await refreshList();
          if (!inView()) return;
          await StarportWorkflows.load({fresh:true});
        } else if (!StarportWorkflows.data) {
          await StarportWorkflows.load();
          if (!inView()) return;
          if (!StarportWorkflows.data) throw Error(t('读取伙伴失败'));
        }
        if (!inView()) return;
        // The setup check has already run. The gear editor loads its model catalog independently.
        close();
        await chat(id, family, companion?.id, { isCurrent: current, onSelected, preserveRoute, selection: selectionForRoute(),
          useCurrentModel: origin === 'send' || origin === 'enhance' });
      } catch (error) {
        toast(error.message);
      } finally {
        startingChat = false;
      }
    }

    function drawPaths(data) {
      const signature = JSON.stringify(data);
      if (!local || signature === shownPaths) return;
      shownPaths = signature;
      const {active, configured, programs: found = []} = data || {};
      paths.hidden = !active && !configured && !found.length;
      if (paths.hidden) return;
      const current = found.find(item => item.active)?.path || active?.command;
      programs.replaceChildren();
      if (current || configured) programs.append(
        para(current ? say('当前程序','Current program') : say('已保存路径','Saved path')),
        el('div', {class:'sp-mono',text:current || configured.command})
      );
      const choices = found.filter(item => !item.active);
      if (choices.length) {
        programs.append(para(say('切换到其他已找到的程序','Switch to another detected program')));
        for (const {command,prefixArgs,path} of choices) {
          const select = button(path, () => inspect('save',{command,prefixArgs}), 'sp-btn setup-program-choice sp-mono');
          select.title = path;
          programs.append(select);
        }
      }
      if (configured) programs.append(button(say('恢复自动查找','Use automatic detection'),
        () => inspect('save',{command:'',prefixArgs:[]}), 'room-text-action'));
    }

    function draw(error, checking = false) {
      const chosen = selectionForRoute();
      const service = chosen?.model ? chosen.service || chosen.provider : '';
      let key = checking ? 'checking' : error ? 'unavailable' : phase(p);
      if (id === 'deepseek' && key === 'connected' && !service) key = 'pending';
      dialog.dataset.state = key;
      subtitle.textContent = [toolName(p), !checking && !error && p.version].filter(Boolean).join(' · ');
      result.textContent = !checking && !error && unavailableModel ? say('未找到适用模型','No matching model found') : status(p, key);
      const currentModel = chosen?.model?.trim() && (id !== 'deepseek' || service?.trim());
      const selectModel = origin !== 'gear' && !(origin === 'send' || origin === 'enhance' ? currentModel : hasSelectedGear(id, family, companion?.id));
      const proceed = canChat || selectModel;
      const help = unavailableModel ? say(`请在 ${toolName(p)} 中配置该伙伴的模型，再重新检测。`,
        `Set up a model for this companion in ${toolName(p)}, then check again.`) : hint(p,key,service,family);
      explanation.replaceChildren();
      if (help && (unavailableModel || !(selectModel && key === 'pending'))) {
        const content = Array.isArray(help)
          ? help.map(text => el('span', {class:'setup-guidance-phrase',text}))
          : [help];
        explanation.append(el('p', {class:'setup-guidance'}, content));
      }
      const failure = key === 'failed' && p.verification?.error;
      const detail = error || (key === 'error' && (p.error || p.statusLabel)) ||
        (id === 'deepseek' && service !== 'deepseek-official' && /api[ _-]?key/i.test(failure || '') ? '' : failure);
      if (detail && /git[ -]?bash|CLAUDE_CODE_GIT_BASH|bash\.exe/i.test(detail)) {
        explanation.replaceChildren(para(say('无法启动 Git Bash。请检查 Git for Windows。','Git Bash failed to start. Check Git for Windows.')),
          link('https://git-scm.com/downloads/win', 'Git for Windows'));
      }
      if (detail) explanation.append(fold(say('查看详情','Details'), el('div', {class:'sp-mono',text:detail})));
      if (id === 'deepseek') explanation.append(...deepseekHelp(key,service,recipe));
      drawPaths(checking || error ? null : p.paths);
      footer.replaceChildren();
      if (switchGear) footer.append(button(t('切换档位'), () => { close(); if (current()) switchGear(); }, 'room-text-action'));
      const external = ['missing','login','offline','empty'].includes(key);
      if (!external) footer.append(link(recipe.guide || recipe.url, say('官方文档','Docs')));
      if (local) footer.append(check);
      if (external) {
        const setupGuide = id === 'opencode' || id === 'deepseek' && service !== 'deepseek-account';
        const text = key === 'missing' ? say('官网安装', id === 'ollama' ? 'Download' : 'Install guide') :
          key === 'login' ? setupGuide ? say('接入指南','Setup guide') : companionSetup && id !== family
            ? say('去登录','Sign in') : say('登录指南','Sign-in guide') :
          say('使用指南','Quickstart');
        footer.append(link(key === 'missing' ? recipe.url : recipe.guide || recipe.url, text, 'sp-btn primary-button'));
      } else if (!unavailableModel && (key === 'connected' || key === 'pending' || key === 'failed')) {
        const text = proceed ? selectModel ? say('选择模型','Select a model') : key === 'connected' ? t('开始对话') : say('去试聊','Try in chat') :
          origin === 'send' ? say('返回对话','Back to chat') : say('返回设置','Back to setup');
        footer.append(button(text, proceed ? () => startChat(selectModel) : close, 'sp-btn primary-button'));
      }
    }

    async function inspect(kind, config) {
      if (!local || !dialog.open) return;
      if (busy) {
        if (config) queuedSave = config;
        if (kind === 'focus' || kind === 'manual') queued = true;
        return;
      }
      clearTimeout(pollTimer);
      busy = true;
      saving = !!config;
      pathNode.querySelector('button').disabled = true;
      if (kind !== 'poll') draw(null,true);
      const asked = route;
      try {
        const probe = config ? api(endpoint+'/path','POST',{id,...config}) : api(endpoint+'/check','POST',{id});
        const guard = new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error(say('检测超时，请重试。','Check timed out. Please retry.'))), 90000);
        });
        const next = await Promise.race([probe,guard]);
        if (asked !== route) {
          if (next?.id && provider(next.id)) publish(next);
          return;
        }
        if (!provider(id) || (!dialog.open && !config)) return;
        if (next?.id !== id) throw Error(say('请重新检测。','Please check again.'));
        if (!dialog.open) {
          changed = true;
          publish(next);
          return;
        }
        const was = p;
        p = next;
        if (config || initialPath === pathDraft()) {
          file.value = p.paths?.configured?.command || p.missingCommand || '';
          args.value = JSON.stringify(p.paths?.configured?.prefixArgs || []);
          initialPath = pathDraft();
        }
        if (config || kind === 'manual' || was.runtimeId !== p.runtimeId || was.missingCommand !== p.missingCommand || phase(was) !== phase(p) ||
            was.status !== p.status || was.version !== p.version || was.loggedIn !== p.loggedIn ||
            was.verification?.revision !== p.verification?.revision || was.error !== p.error) {
          changed = true;
          publish(p);
        }
        if (config) {
          if (p.installed && phase(p) !== 'error') pathNode.open = false;
        }
        if (p.missingCommand && (kind === 'initial' || config)) pathNode.open = true;
        const entry = companionSetup && id !== family && connected(p) ? probeChannel(p) : null;
        if (entry) await entry.pending;
        const noModel = entry?.state === 'confirmed' && !match(family, entry);
        if (!dialog.open || asked !== route) return;
        unavailableModel = noModel;
        draw();
      } catch (error) {
        if (dialog.open && asked === route) draw(error.message);
      } finally {
        clearTimeout(timeout);
        busy = pathNode.querySelector('button').disabled = false;
        if (saving && !dialog.open) notifyReturn();
        saving = false;
        if (dialog.open && queuedSave) {
          const next = queuedSave;
          queuedSave = null;
          inspect('save',next);
        } else if (dialog.open && queued) {
          queued = false;
          inspect('focus');
        } else if (dialog.open && (dialog.dataset.state === 'missing' || p.temporarilyUnavailable)) {
          // Back off while an installer runs. Hidden windows resume on focus.
          pollTimer = setTimeout(() => { if (!document.hidden) inspect('poll'); }, interval);
          interval = Math.min(interval * 2, 60000);
        }
      }
    }

    function switchTo(next) {
      if (!dialog.open || !catalog.recipes[next] || !provider(next)) return;
      route++;
      id = next;
      recipe = catalog.recipes[id];
      p = provider(id);
      unavailableModel = false;
      clearTimeout(pollTimer);
      interval = 10000;
      shownPaths = undefined;
      file.value = p.missingCommand || '';
      args.value = '[]';
      initialPath = pathDraft();
      pathNode.open = false;
      draw(null,local);
      if (!local) return;
      if (busy) queued = true;
      else inspect('initial');
    }

    document.body.append(dialog);
    draw(null,local);
    dialog.showModal();
    if (local) {
      window.addEventListener('focus', onFocus);
      document.addEventListener('visibilitychange', onFocus);
      inspect('initial');
      if (path) pathNode.querySelector('input').focus();
    }
  }

  // A failed submission must never consume the draft or trigger another send.
  function recover(p, accepted = false) {
    if (!p || p.custom || p.retired || !Object.hasOwn(profiles,p.id)) return false;
    const trigger = document.getElementById('composer-provider');
    const companion = StarportAgentsRoom.activeCompanion();
    open(p.id, {origin:'send', accepted, companion,
      selection: () => currentId() === p.id ? opts(p.id) : null, switchGear:trigger && !trigger.disabled && !trigger.hidden ? () => trigger.click() : null});
    return true;
  }
  const connectionError = error => /git[ -]?bash|CLAUDE_CODE_GIT_BASH|未找到程序|未找到这个工具的程序|程序不存在|找不到可执行|未找到原工具|未登录|尚未登录|登录已过期|not logged in|authentication required|executable not found|spawn .*ENOENT|(?:invalid|missing|incorrect|未配置|无效的?)[:\s]*api[ _-]?key|api[ _-]?key.{0,30}(?:not (?:found|set|provided)|is (?:invalid|required)|未配置|无效)/i.test(String(error));
  return { updateRow, face, connected, needsSetup, status, chat, open, controls, recover, connectionError, phase, readiness, canSelect, canRun };
})();
