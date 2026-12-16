'use strict';

globalThis.StarportModelManager = (() => {
  const panel = document.getElementById('settings-model-manager');
  if (!panel) return null;
  const i18n = globalThis.StarportI18n;
  const { t } = i18n;
  const endpoint = (path, method, data) => api('/runtime/models/' + path, method, data);
  const values = {}, renders = {};
  const loading = new Map(), pendingJobs = new Map();
  let timer, hardwareTimer, sampling = false, hardwareVisible = false, visible = false, revision = null;
  let catalogGeneration = 0;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }
  function label(tag, value, className = '') {
    const element = node(tag, className, t(value));
    element.dataset.i18n = value;
    return element;
  }
  function button(name, action, className = 'secondary-button sp-btn sp-btn-ghost') {
    const element = label('button', name, className);
    element.type = 'button';
    element.addEventListener('click', action);
    return element;
  }
  function section(name, ...actions) {
    const root = node('section'), bar = node('div', 'model-manager-bar');
    const controls = node('div', 'model-manager-actions');
    controls.append(...actions);
    bar.append(label('h3', name), controls);
    const content = node('div', 'model-manager-list');
    root.append(bar, content);
    panel.append(root);
    return { root, controls, content };
  }
  function field(caption) {
    const element = node('label'), input = node('input');
    input.type = 'text';
    input.required = true;
    input.autocomplete = 'off';
    input.spellcheck = false;
    element.append(label('span', caption), input);
    return { element, input };
  }
  function list(items) {
    const element = node('dl', 'model-manager-values');
    for (const [key, value] of items) {
      const entry = node('div');
      entry.append(node('dt', 'muted', key), node('dd', '', value ?? t('未知')));
      element.append(entry);
    }
    return element;
  }
  function row(text, extra, ...actions) {
    const element = node('div', 'model-manager-row');
    const description = node('span');
    description.append(node('b', '', text));
    if (extra) description.append(node('div', 'muted', extra));
    element.append(description);
    if (actions.length) {
      const controls = node('div', 'model-manager-actions');
      controls.append(...actions);
      element.append(controls);
    }
    return element;
  }
  function bytes(value) {
    if (!Number.isFinite(value)) return t('未知');
    if (value < 1024 ** 2) return Math.round(value / 1024) + ' KiB';
    const unit = value < 1024 ** 3 ? 'MiB' : 'GiB';
    const number = value / (unit === 'MiB' ? 1024 ** 2 : 1024 ** 3);
    return new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 }).format(number) + ' ' + unit;
  }
  function errorText(error) {
    const code = error?.code || error?.message;
    if (!globalThis.StarportModelErrors[code]) return error?.message || t('job_failed');
    return i18n.language === 'en' ? t(code) : globalThis.StarportModelErrors[code];
  }
  function notice(text) {
    feedback.textContent = text || '';
    feedback.hidden = !text;
  }
  function invalidate(next) {
    if (next && next !== revision) {
      revision = next;
      catalogGeneration++;
      globalThis.StarportProviderCatalog?.invalidate('ollama');
    }
  }
  function refresh(key, redetect = false) {
    const current = loading.get(key);
    if (current) {
      current.again = true;
      current.redetect ||= redetect;
      return current.done;
    }
    const request = { redetect, again: false };
    loading.set(key, request);
    request.done = (async () => {
      do {
        request.again = false;
        const force = request.redetect;
        request.redetect = false;
        const generation = catalogGeneration;
        try {
          const data = await endpoint(key + (force ? '?refresh=1' : ''));
          if (key === 'ollama' && generation !== catalogGeneration) request.again = true;
          if (request.again) continue;
          if (key === 'ollama') invalidate(data.catalogRevision);
          values[key] = data;
        } catch (error) {
          if (visible && !request.again) notice(errorText(error));
        }
      } while (request.again && visible);
      loading.delete(key);
      if (visible) renders[key]();
    })();
    return request.done;
  }
  async function perform(control, action) {
    control.disabled = true;
    notice('');
    try { await action(); }
    catch (error) { if (visible) notice(errorText(error)); }
    finally { control.disabled = false; }
  }
  function job(path, method = 'POST', body) {
    return async event => perform(event.currentTarget, async () => {
      const result = await endpoint(path, method, body);
      pendingJobs.set(result.id, result);
      clearTimeout(timer);
      timer = undefined;
      await poll();
      schedulePoll();
    });
  }
  function modelMutation(action, item) {
    const method = action === 'delete' ? 'DELETE' : 'POST';
    const path = 'ollama/' + action;
    return async event => {
      const target = event.currentTarget;
      const message = action === 'delete' ? '删除 Ollama 模型 {model}？' : '卸载 Ollama 模型 {model}？';
      const input = { model: item.name };
      if (!confirm(t(message, input))) return;
      if (item.usage === 'unknown') {
        if (!confirm(t('无法确认模型是否正用于对话，仍要继续？'))) return;
        input.confirmed = true;
      }
      // Usage can change since the list was retrieved; honor a new confirmation request.
      const submit = async () => {
        const result = await endpoint(path, method, input);
        pendingJobs.set(result.id, result);
        schedulePoll(0);
      };
      await perform(target, async () => {
        try { await submit(); }
        catch (error) {
          if (error?.code !== 'ollama_confirm_usage' || input.confirmed) throw error;
          if (confirm(t('无法确认模型是否正用于对话，仍要继续？'))) {
            input.confirmed = true;
            await submit();
          }
        }
      });
    };
  }

  const feedback = node('p', 'settings-note');
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  panel.append(feedback);
  const ollama = section('Ollama',
    button('重新检测', event => perform(event.currentTarget, () => refresh('ollama', true))));
  const model = field('模型名称'), pullForm = node('form', 'model-manager-actions');
  model.input.placeholder = 'qwen3:8b';
  model.input.maxLength = 240;
  const pullButton = button('下载模型', () => {});
  pullButton.type = 'submit';
  pullForm.hidden = true;
  pullForm.append(model.element, pullButton);
  pullForm.addEventListener('submit', event => {
    event.preventDefault();
    void job('ollama/pull', 'POST', { model: model.input.value })({ currentTarget: pullButton });
  });
  ollama.root.insertBefore(pullForm, ollama.content);

  const jobs = section('模型任务');
  jobs.root.hidden = true;
  const ace = section('ACE-Music',
    button('重新检测', event => perform(event.currentTarget, () => refresh('ace-music', true))));
  const directory = field('安装目录'), aceForm = node('form', 'model-manager-actions');
  directory.input.maxLength = 4096;
  const save = button('保存目录', () => {});
  save.type = 'submit';
  const suggested = button('使用检测到的目录', () => {
    directory.input.value = values['ace-music'].suggested;
    directory.input.focus();
  });
  const install = button('一键安装（待支持）', () => {});
  install.disabled = true;
  aceForm.append(directory.element, suggested, save, install);
  aceForm.addEventListener('submit', event => {
    event.preventDefault();
    const path = directory.input.value.trim();
    if (!path || !confirm(t('保存并信任此 ACE-Music 安装？\n{directory}', { directory: path }))) return;
    void perform(save, async () => {
      await endpoint('ace-music/directory', 'PUT', { directory: path, confirmed: true });
      directory.input.value = '';
      await Promise.all([refresh('ace-music'), refresh('hardware', true)]);
    });
  });
  ace.root.insertBefore(aceForm, ace.content);
  const cli = section('CLI 工具',
    button('重新检测', event => perform(event.currentTarget, () => refresh('cli', true))),
    button('连接与数据', () => globalThis.StarportSettings.select('connections', true)));
  const environment = section('运行环境',
    button('重新检测', () => Promise.all([refresh('ace-music'), refresh('ollama')])));
  const hardware = section('硬件与资源',
    button('重新检测', event => perform(event.currentTarget, () => refresh('hardware', true))));

  function renderCLI() {
    cli.content.replaceChildren(...(values.cli || []).map(item => row(item.name, [
      item.installed == null ? t('未知') : t(item.installed ? '已安装' : '未安装'),
      t('登录状态') + ' · ' + t(item.loggedIn == null ? '未知' : item.loggedIn ? '已登录' : '未登录'),
      item.version, item.command
    ].filter(Boolean).join(' · '))));
  }

  const residency = { cpu: 'CPU', gpu: 'GPU', mixed: '混合' };
  function renderOllama() {
    const data = values.ollama;
    if (!data) return;
    const writable = data.online && data.writable;
    pullForm.hidden = !writable;
    ollama.content.replaceChildren(row(t(data.online ? '已连接' : '离线'),
      [data.host, data.version, data.configured && !data.writable ? t('远程只读') : ''].filter(Boolean).join(' · ')));
    const running = new Set(data.running.map(item => item.name));
    for (const [items, heading, available, isRunning] of [
      [data.installed, '已安装模型', data.listAvailable, false],
      [data.running, '运行中模型', data.runningAvailable, true]
    ]) {
      ollama.content.append(label('h3', heading));
      if (!items.length) ollama.content.append(label('p', available ? '暂无模型' : '未知', 'muted'));
      for (const item of items) {
        const input = { model: item.name }, actions = [];
        if (writable && isRunning && item.usage !== 'active') actions.push(button('卸载', modelMutation('unload', item)));
        if (writable && !isRunning) {
          if (!running.has(item.name)) actions.push(button('加载', job('ollama/load', 'POST', input)));
          if (item.usage !== 'active') actions.push(button('删除', modelMutation('delete', item),
            'secondary-button sp-btn sp-btn-danger'));
        }
        const detail = isRunning ? [t('模型驻留'), t(residency[item.residence] || '未知')] :
          [t('量化'), item.quantization || t('未知'), t('能力'), item.capabilities?.join(', ') || t('未知')];
        if (item.usage === 'active') detail.push(t('星港对话使用中'));
        ollama.content.append(row(item.name, [bytes(item.size), ...detail].join(' · '), ...actions));
      }
    }
  }

  const ownership = { managed: '星港托管', external: '外部服务 · 只读', starting: '启动中', offline: '离线',
    occupied: '端口被占用', error: '失败', recheck: '需要重新检测' };
  const readiness = { warming: '加载中', loading: '加载中', ready: '已就绪', failed: '失败', cold: '未加载', profiling: '性能分析中' };
  const aceReasons = {
    ace_diagnostic_torch: '缺少 PyTorch',
    ace_diagnostic_module: '缺少 Python 模块 {module}',
    ace_diagnostic_memory: '内存不足',
    ace_port_occupied: 'ACE-Music 端口已被其他服务占用',
    ace_diagnostic_model_missing: '缺少模型文件',
    ace_diagnostic_log: 'ACE-Music 启动失败，详情见日志'
  };
  const aceReason = reason => aceReasons[reason?.code] && t(aceReasons[reason.code], { module: reason.module });
  const torchMetadata = {
    missing: '找不到 CPU PyTorch 元数据',
    denied: 'CPU PyTorch 文件无法被当前用户读取，ACE-Music 可能无法启动，请检查 .cpu-stack 目录权限',
    unknown: '无法验证 CPU PyTorch 元数据'
  };
  function renderAce() {
    const data = values['ace-music'];
    if (!data) return;
    const { installation, service } = data;
    suggested.hidden = !data.suggested;
    directory.input.placeholder = installation.directory || data.suggested || '';
    directory.input.disabled = suggested.disabled = save.disabled = !data.canConfigure;
    const actions = [];
    if (data.canStart && data.supported && installation.exists) {
      actions.push(button('启动', job('ace-music/start')));
    }
    if (data.canStop) actions.push(button('停止', job('ace-music/stop')));
    const title = t(ownership[data.ownership] || '未知');
    const state = [data.error && errorText({ code: data.error }),
      service && t(readiness[service.readiness] || '未知'), service?.busy && t('忙碌'), service?.version]
      .filter(Boolean).join(' · ');
    ace.content.replaceChildren(row(title, state, ...actions));
    const warning = torchMetadata[installation.cpuTorchMetadata];
    if (warning) ace.content.append(label('p', warning, 'settings-note'));
    if (data.diagnostic) {
      const { reason, previous, error, logPath } = data.diagnostic;
      const text = aceReason(reason) || (previous && errorText({ code: error }));
      if (text) ace.content.append(row(t(previous ? '上次失败' : '原因'), text));
      if (logPath) ace.content.append(row(t('日志路径'), logPath));
    }
    if (service) ace.content.append(list([[t('推理设备'), service.device], [t('精度'), service.precision]]));
  }
  function renderEnvironment() {
    const data = values['ace-music']?.installation;
    const facts = [['Ollama', values.ollama?.version], ['ACE-Music Python', data?.pythonVersion || data?.python],
      ['CPU PyTorch', data?.cpuTorch]];
    environment.content.replaceChildren(list(facts));
    if (data?.weights) {
      const checks = { present: '通过基础检查', missing: '文件缺失', invalid: '文件不完整' };
      environment.content.append(label('h3', '权重文件'));
      for (const { path, state } of data.weights) environment.content.append(row(path, t(checks[state])));
    }
  }
  function renderHardware() {
    const data = values.hardware;
    if (!data) return;
    const facts = [[t('系统'), data.os], ['CPU', data.cpu], [t('可用内存'), bytes(data.freeMemory) + ' / ' + bytes(data.totalMemory)]];
    if (data.gpus?.length) {
      for (const gpu of data.gpus) {
        const memory = [t(gpu.unified ? '专用（预留）显存' : '专用显存') + ' · ' + bytes(gpu.vram)];
        if (Number.isFinite(gpu.sharedLimit)) memory.push(t('可共享系统内存上限') + ' · ' + bytes(gpu.sharedLimit));
        else if (gpu.unified) memory.push(t('统一内存，可动态共享'));
        facts.push([gpu.name || 'GPU', memory.join(' · ')]);
      }
    } else facts.push(['GPU', t('未知')]);
    const names = { ace: 'ACE-Music', ollama: 'Ollama' };
    for (const [engine, disk] of Object.entries(data.disks)) {
      facts.push([names[engine] + ' · ' + t('模型磁盘剩余'), bytes(disk.free) + ' · ' + (disk.volumePath ?? disk.path)]);
    }
    hardware.content.replaceChildren(list(facts), label('h3', 'GPU 计算活动'));
    for (const [engine, entry] of Object.entries(data.gpuUsage)) {
      hardware.content.append(row(names[engine], [
        Number.isFinite(entry.compute) ? entry.compute + '%' : t('未知'),
        t('专用显存') + ' ' + bytes(entry.dedicated), t('共享显存') + ' ' + bytes(entry.shared)
      ].join(' · ')));
    }
  }

  const stateLabels = { running: '进行中', cancelling: '取消中', succeeded: '已完成', cancelled: '已取消', failed: '失败' };
  const jobLabels = { pull: '下载', delete: '删除', load: '加载', unload: '卸载', start: '启动', stop: '停止' };
  function renderJobs() {
    const data = (values.jobs || []).slice(0, 15);
    jobs.root.hidden = !data.length;
    const focused = document.activeElement?.dataset.modelCancel;
    const entries = data.map(item => {
      const name = t(jobLabels[item.kind]) + ' · ' + (item.target === 'ace-music' ? 'ACE-Music' : item.target);
      const aceStart = item.target === 'ace-music' && item.kind === 'start';
      const details = [t(stateLabels[item.state]), item.error && errorText(item.error), !aceStart && item.error?.detail];
      if (item.progress?.status && item.progress.status !== 'success') {
        const status = item.progress.status;
        details.push(t(readiness[status] || globalThis.StarportOllamaProgress[status] ||
          (/^pulling [a-f0-9]+$/i.test(status) ? '正在下载模型层' : status)));
      }
      const actions = [];
      if (['pull', 'start'].includes(item.kind) && item.state === 'running') {
        const cancel = button('取消', job('jobs/' + item.id + '/cancel'));
        cancel.dataset.modelCancel = item.id;
        actions.push(cancel);
      }
      const element = row(name, details.filter(Boolean).join(' · '), ...actions);
      const layers = node('div', 'model-manager-layers');
      if (item.state === 'running' || item.state === 'cancelling') {
        for (const layer of item.progress?.layers || []) {
          const name = layer.digest.replace(/^sha256[:-]/, '').slice(0, 12);
          const meter = node('progress');
          meter.setAttribute('aria-label', name);
          if (Number.isFinite(layer.total) && layer.total > 0) {
            meter.max = layer.total;
            if (Number.isFinite(layer.completed)) meter.value = layer.completed;
          }
          layers.append(row(name, bytes(layer.completed) + ' / ' + bytes(layer.total), meter));
        }
      }
      const container = node('div');
      container.append(element);
      const reason = aceStart && aceReason(item.error?.reason);
      if (reason) container.append(row(t('原因'), reason));
      if (item.error?.logPath) container.append(row(t('日志路径'), item.error.logPath));
      if (layers.childElementCount) container.append(layers);
      return container;
    });
    jobs.content.replaceChildren(...entries);
    if (focused) jobs.content.querySelector('[data-model-cancel="' + focused + '"]')?.focus({ preventScroll: true });
  }
  Object.assign(renders, { cli: renderCLI, ollama: () => { renderOllama(); renderEnvironment(); },
    'ace-music': () => { renderAce(); renderEnvironment(); }, hardware: renderHardware });
  let polling = false, pollFailures = 0, lastCompletion = 0;
  function schedulePoll(delay = Math.min(12000, 1500 * 2 ** pollFailures)) {
    if (timer || polling || (!visible && !pendingJobs.size)) return;
    timer = setTimeout(() => { timer = undefined; void poll(); }, delay);
  }
  const engineFor = item => ['start', 'stop'].includes(item.kind) ? 'ace-music' : 'ollama';
  async function poll() {
    if (polling || (!visible && !pendingJobs.size)) return;
    polling = true;
    const watched = new Map(pendingJobs);
    try {
      const data = await endpoint('jobs');
      pollFailures = 0;
      const refreshes = new Set();
      const ids = new Set(data.map(item => item.id));
      for (const item of data) {
        const engine = engineFor(item);
        if (['running', 'cancelling'].includes(item.state)) {
          if (!watched.has(item.id) && engine === 'ace-music') refreshes.add(engine);
          pendingJobs.set(item.id, item);
        } else if (pendingJobs.has(item.id)) {
          pendingJobs.delete(item.id);
          refreshes.add(engine);
        }
      }
      for (const [id, item] of watched) {
        if (ids.has(id)) continue;
        pendingJobs.delete(id);
        refreshes.add(engineFor(item));
      }
      const completed = data.filter(item => item.finishedAt > lastCompletion && item.result?.catalogRevision)
        .sort((one, two) => two.finishedAt - one.finishedAt)[0];
      if (completed) {
        lastCompletion = completed.finishedAt;
        if (completed.result.catalogRevision !== revision) {
          invalidate(completed.result.catalogRevision);
          refreshes.add('ollama');
        }
      }
      values.jobs = data;
      if (visible) {
        renderJobs();
        for (const key of refreshes) void refresh(key);
      }
    } catch (error) {
      pollFailures++;
      if (visible) notice(errorText(error));
      else if (pollFailures >= 3) pendingJobs.clear();
    } finally {
      polling = false;
      schedulePoll();
    }
  }
  function scheduleHardware() {
    if (hardwareTimer || sampling || !visible || !hardwareVisible || document.hidden) return;
    hardwareTimer = setTimeout(async () => {
      hardwareTimer = undefined;
      sampling = true;
      if (visible && hardwareVisible && !document.hidden) await refresh('hardware');
      sampling = false;
      scheduleHardware();
    }, 5000);
  }
  const observer = new IntersectionObserver(([entry]) => {
    hardwareVisible = entry.isIntersecting;
    scheduleHardware();
  });
  observer.observe(hardware.root);
  document.addEventListener('visibilitychange', scheduleHardware);
  addEventListener('starport-language-changed', () => {
    for (const element of panel.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n);
    if (visible) {
      Object.values(renders).forEach(render => render());
      renderJobs();
    }
  });
  return {
    show() {
      if (visible) return;
      visible = true;
      pollFailures = 0;
      notice(values.ollama ? '' : t('正在检测…'));
      void Promise.all(Object.keys(renders).map(key => refresh(key))).then(() => {
        if (feedback.textContent === t('正在检测…')) notice('');
      });
      void poll();
      scheduleHardware();
    },
    hide() {
      visible = false;
      clearTimeout(hardwareTimer);
      hardwareTimer = undefined;
      if (!pendingJobs.size) {
        clearTimeout(timer);
        timer = undefined;
      }
    }
  };
})();
