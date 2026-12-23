'use strict';

globalThis.StarportWorkshop = (() => {
  const browser = $('#workshop-browser');
  if (!browser) return;
  const tools = $('#workshop-tools');
  const search = $('#workshop-search');
  const origin = $('#workshop-origin');
  const type = $('#workshop-type');
  const source = $('#workshop-source');
  const activeSource = $('#workshop-source-active');
  const refreshButton = $('#workshop-refresh');
  const note = $('#workshop-note');
  const results = $('#workshop-results');
  const portraits = globalThis.StarportWorkshopPortrait;
  const remote = !portraits.local();
  const largePreview = portraits.viewer();

  const origins = { all: '全部来源', official: '官方', community: '社区', installed: '已安装', updates: '可更新' };
  const types = {
    all: '全部类型', plugin: '插件', workflow: '协作架构', companion: '伙伴包',
    player: '主角包', portrait: '立绘', world: '小星球美术', theme: '自由主题'
  };
  const sources = { auto: '自动', cn: '中国镜像', github: 'GitHub' };
  const itemPath = id => '/workshop/' + encodeURIComponent(id);
  const title = item => (i18n.language === 'en' && item.titleEn) || item.title || item.titleEn || item.id;
  const description = item => (i18n.language === 'en' && item.descriptionEn) || item.description || item.descriptionEn || '';
  const checksum = item => typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(item.sha256);
  const isCommunityCode = item => item.source === 'community' && item.type === 'plugin';

  let catalog, loadError = '', sourceError = '';
  let visible = false, selectedId = null, catalogAction = null;
  let reading = false, readAgain = false, catalogRevision = 0, timer;
  const failures = new Map();
  // One job per item, in click order. Jobs beyond the limit wait here, where they can be cancelled.
  const jobs = new Map();
  const parallelJobs = 2;
  const previewObserver = globalThis.IntersectionObserver && new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      previewObserver.unobserve(target);
      if (target.isConnected) target.src = target.dataset.preview;
    }
  }, { rootMargin: '60px' });
  const sizes = new Map();
  function fileSize(bytes) {
    if (!(bytes > 0)) return '';
    if (!sizes.has(i18n.locale)) sizes.set(i18n.locale, new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 }));
    return sizes.get(i18n.locale).format(bytes / (bytes >= 1048576 ? 1048576 : 1024)) + (bytes >= 1048576 ? ' MiB' : ' KiB');
  }
  function visual(item) {
    const official = { 'focus-timer': 'clock', 'citation-check': 'book', latex: 'exam', 'edge-bridge': 'external' };
    const symbols = { workflow: 'flow', companion: 'collab', player: 'heart', portrait: 'star', world: 'star', theme: 'star', plugin: 'process' };
    const symbol = item.source === 'official' && Object.hasOwn(official, item.id) ? official[item.id] : symbols[item.type];
    const icon = StarportUI.icon(symbol, 'workshop-symbol');
    if (item.type !== 'portrait' || item.preview?.split('?')[0] !== '/api/workshop/preview/' + encodeURIComponent(item.id)) return icon;
    // Only request a thumbnail when the row enters the scrolling list.
    const image = el('img', { alt: '', decoding: 'async', 'data-preview': item.preview,
      onerror: event => event.currentTarget.remove() });
    if (previewObserver) previewObserver.observe(image);
    else { image.loading = 'lazy'; image.src = item.preview; }
    return el('button', { type: 'button', class: 'workshop-thumbnail', tabindex: '-1',
      'aria-label': title(item), onclick: () => showDetails(item.id) }, [icon, image]);
  }

  function options(select, labels) {
    const value = select.value;
    select.replaceChildren(...Object.entries(labels).map(([key, label]) =>
      el('option', { value: key, text: t(label) })));
    if (Object.hasOwn(labels, value)) select.value = value;
  }

  function button(label, key, action, { primary = false, danger = false, disabled = false } = {}) {
    return el('button', {
      type: 'button', text: t(label), disabled, 'data-workshop-focus': key, onclick: action,
      class: 'sp-btn ' + (primary ? 'primary-button' : 'sp-btn-ghost') + (danger ? ' sp-btn-danger' : '')
    });
  }

  function matches(item, words) {
    if (origin.value === 'installed' && !item.installed && !item.cleanupPending) return false;
    if (origin.value === 'updates' && !item.updateAvailable) return false;
    if (['official', 'community'].includes(origin.value) && origin.value !== item.source) return false;
    if (type.value !== 'all' && type.value !== item.type) return false;
    const fields = [item.title, item.titleEn, item.description, item.descriptionEn, item.id, item.author];
    return words.every(word => fields.some(field => String(field ?? '').normalize('NFKC').toLowerCase().includes(word)));
  }

  function itemStatus(item) {
    const job = jobs.get(item.id);
    if (job && !job.running) return '排队中…';
    if (item.removing || job?.action === 'remove') return '正在卸载…';
    if (job?.action === 'portrait') return job.label;
    if (job || item.status === 'downloading') return item.offlineInstall ? '正在安装…' : '正在下载…';
    if (item.local) return '本地源码';
    if (!item.compatible) return '当前星港版本不兼容';
    if (item.repair) return '需要修复';
    if (item.updateAvailable) return '可更新';
    if (item.included) return '已内置';
    if (item.installed) return '已安装';
    if (item.offlineInstall) return '可离线安装';
    return '';
  }

  function jobButton(item, action, label, key, run, { primary = false, danger = false, disabled = false } = {}) {
    const job = jobs.get(item.id);
    if (job?.action === action && !job.running) {
      // The second half of a double-click must not undo the first.
      return button('取消排队', key, event => { if (event.detail < 2) cancelJob(item.id); });
    }
    return button(label, key, run, {
      primary, danger, disabled: disabled || !!job || item.removing || portraits.busy(item.id) || item.status === 'downloading'
    });
  }

  function primaryAction(item, primary = false) {
    if (remote) return null;
    if (item.cleanupPending) return removeAction(item, '重试清理', primary);
    if (item.retired) return removeAction(item, '卸载', primary);
    if (item.local || !item.compatible || !item.version || !checksum(item)) return null;
    if (item.included && !item.repair && !item.updateAvailable) return null;
    if (item.installed && !item.updateAvailable && !item.repair) return null;
    const retry = failures.get(item.id)?.action === 'install' || item.status === 'error';
    const label = retry ? '重试' : item.installed ? '更新'
      : item.type === 'portrait' || item.type === 'world' ? '下载' : '安装';
    return jobButton(item, 'install', label, 'install:' + item.id, () => install(item), { primary });
  }

  function renderRow(item) {
    const name = el('button', {
      type: 'button', class: 'workshop-item-title', text: title(item),
      'data-workshop-focus': 'details:' + item.id, onclick: () => showDetails(item.id)
    });
    const state = itemStatus(item);
    const error = failures.get(item.id)?.error || item.error;
    const choice = portraitChoice(item);
    const action = combinesDownload(item, choice) ? portraitAction(item, choice) : primaryAction(item);
    return el('li', { class: 'workshop-item' }, [
      visual(item),
      el('div', { class: 'workshop-copy' }, [
        name,
        description(item) ? el('p', { class: 'workshop-summary', text: description(item) }) : null,
        el('p', { class: 'workshop-meta', text: [t(origins[item.source]), t(types[item.type]),
          item.target?.default && t('本版默认'), (item.type === 'portrait' ? portraits.size : fileSize)(item.bytes),
          state && t(state)].filter(Boolean).join(' · ') }),
        error ? el('p', { class: 'workshop-error', text: notice(error) }) : null
      ]),
      action
    ]);
  }

  function discussionLink(item) {
    let url;
    try { url = new URL(item.discussion); }
    catch { return null; }
    if (url.origin !== 'https://github.com' || url.username || url.password ||
        !/^\/[^/]+\/[^/]+\/discussions\/(?:[1-9]\d*|categories\/[^/]+)\/?$/.test(url.pathname)) return null;
    return el('a', {
      class: 'workshop-link', href: url.href, target: '_blank', rel: 'noopener noreferrer',
      text: t('讨论'), 'data-workshop-focus': 'discussion'
    });
  }

  function portraitPreview(item, portrait) {
    if (item.type !== 'portrait') return null;
    const thumbnail = '/api/workshop/preview/' + encodeURIComponent(item.id);
    const hasThumbnail = (item.preview || item.thumbnail)?.split('?')[0] === thumbnail;
    let path = portrait?.src;
    const image = el('img', {
      class: 'workshop-preview', alt: '',
      onerror: ({ currentTarget: image }) => {
        if (path && hasThumbnail) { path = null; image.src = item.preview || item.thumbnail; }
        else image.removeAttribute('src');
      }
    });
    if (path || hasThumbnail) image.src = path || item.preview || item.thumbnail;
    const status = el('p', { class: 'workshop-meta', role: 'status', hidden: true });
    largePreview.show(item.cleanupPending ? null : { ...item, packageId: item.id, src: portrait?.src }, image, status);
    return el('div', { class: 'workshop-portrait-preview' }, [image, status]);
  }

  function portraitChoice(item) {
    return item.type === 'portrait' && !item.cleanupPending
      ? globalThis.StarportAgentsRoom?.workshopPortrait(item.id, item.target?.companion) : null;
  }

  function combinesDownload(item, choice) {
    return !remote && choice?.portrait.downloadable && !choice.portrait.src &&
      !item.installed && !item.included && !item.repair && !item.updateAvailable;
  }

  function portraitAction(item, choice) {
    if (remote || !choice) return null;
    const { companionId, portrait } = choice;
    const download = !portrait.src && portrait.downloadable;
    const current = !!portrait.src && portrait.id === choice.current;
    const job = jobs.get(item.id);
    const own = job?.action === 'portrait';
    const action = jobButton(item, 'portrait', own ? job.label : current ? '当前立绘' : '设为立绘',
      'portrait:' + item.id, () => enqueue('portrait', item, { companionId, portrait, download }), {
        primary: true, disabled: current || (!portrait.src && !download)
      });
    if (!own && download) action.textContent = portraits.downloadLabel(item.bytes);
    return action;
  }

  function removeAction(item, label, primary = false) {
    return jobButton(item, 'remove', label, 'remove:' + item.id, () => enqueue('remove', item), { primary, danger: true });
  }

  function renderDetails(item) {
    const size = item.included ? '' : (item.type === 'portrait' ? portraits.size : fileSize)(item.bytes);
    const artNotice = item.source === 'official' && item.license === 'See CHARACTER-ART-LICENSE.md and included notices';
    const fields = [
      ['作者', item.author], ['许可证', artNotice ? t('见素材包内的署名与授权说明') : item.license], ['版本', item.version],
      ['已装版本', item.installedVersion !== item.version && item.installedVersion],
      ['适用版本', item.engine], [item.offlineInstall ? '安装包大小' : '下载大小', size]
    ].filter(([, value]) => value);
    const state = itemStatus(item);
    const error = failures.get(item.id);
    const remove = item.installed && !item.retired && !item.cleanupPending && !item.local && !remote && !(item.type === 'portrait' && item.included)
      ? removeAction(item, item.type === 'portrait' ? '移除本地文件' : error?.action === 'remove' ? '重试卸载' : '卸载') : null;
    const choice = portraitChoice(item);
    const usePortrait = portraitAction(item, choice);
    const combined = combinesDownload(item, choice);
    const actions = [usePortrait, combined ? null : primaryAction(item, !usePortrait), remove, discussionLink(item)].filter(Boolean);

    return el('article', { class: 'workshop-detail', 'aria-labelledby': 'workshop-item-name' }, [
      button('返回列表', 'back', () => showDetails(null)),
      el('div', { class: 'workshop-detail-main' }, [
        portraitPreview(item, choice?.portrait),
        el('div', { class: 'workshop-detail-copy' }, [
          el('h3', { id: 'workshop-item-name', tabindex: '-1', text: title(item) }),
          el('p', { class: 'workshop-meta', text: [t(origins[item.source]), t(types[item.type]),
            item.target?.default && t('本版默认'), state && t(state)].filter(Boolean).join(' · ') }),
          description(item) ? el('p', { class: 'workshop-description', text: description(item) }) : null,
          fields.length ? el('dl', { class: 'workshop-properties' }, fields.flatMap(([label, value]) =>
            [el('dt', { text: t(label) }), el('dd', { text: value })])) : null
        ])
      ]),
      error || item.error ? el('p', { class: 'workshop-error', role: 'status', text: notice(error?.error || item.error) }) : null,
      actions.length ? el('div', { class: 'workshop-detail-actions' }, actions) : null
    ]);
  }

  function showDetails(id) {
    const previous = selectedId;
    selectedId = id;
    render();
    if (catalog?.items.find(item => item.id === id)?.type === 'portrait') {
      void globalThis.StarportAgentsRoom?.refreshWorldMeta();
    }
    if (id) $('#workshop-item-name')?.focus();
    else (focusTarget('details:' + previous) || search).focus();
  }

  function focusTarget(key) {
    return [...results.querySelectorAll('[data-workshop-focus]')]
      .find(node => node.dataset.workshopFocus === key && !node.disabled);
  }

  let itemToFocus;
  function render() {
    if (!visible) return;
    const focusItem = itemToFocus && catalog?.items.some(item => item.id === itemToFocus);
    if (focusItem) { selectedId = itemToFocus; itemToFocus = null; }
    previewObserver?.disconnect();
    const githubOnly = catalog?.mirrorAvailable === false && !catalog.localAvailable;
    source.hidden = githubOnly;
    source.value = catalog?.source || 'auto';
    source.disabled = remote || !catalog || !!catalogAction || jobs.size > 0;
    const resolved = catalog?.activeSource;
    activeSource.hidden = !githubOnly && (!['cn', 'github', 'local'].includes(resolved) || resolved === catalog.source);
    activeSource.textContent = githubOnly ? 'GitHub' : activeSource.hidden ? '' : t('当前使用 {source}', {
      source: t(resolved === 'local' ? '本机离线目录' : sources[resolved])
    });
    refreshButton.disabled = remote || !!catalogAction || jobs.size > 0 || !!catalog?.refreshing;
    const notices = [
      (loadError || sourceError || catalog?.error) && notice(loadError || sourceError || catalog.error),
      catalog?.offline && t(catalog.items.some(item => item.offlineInstall)
        ? '本版官方插件可离线安装。' : '正在使用离线目录。'),
      catalogAction && t('正在刷新目录…'),
      remote && t('请在电脑端管理工坊内容。')
    ].filter(Boolean);
    note.replaceChildren(...notices.map(message => el('span', { text: message })));
    note.hidden = !notices.length;
    note.title = catalog?.cachedAt ? t('目录缓存于 {time}', { time: new Date(catalog.cachedAt).toLocaleString(i18n.locale) }) : '';

    const focused = document.activeElement;
    const focusKey = focused?.dataset.workshopFocus;
    const item = catalog?.items.find(entry => entry.id === selectedId);
    if (!item) selectedId = null;
    tools.hidden = search.hidden = !!item;
    if (item) {
      if (item.type !== 'portrait') largePreview.reset();
      results.replaceChildren(renderDetails(item));
      if (focusItem) $('#workshop-item-name')?.focus({ preventScroll: true });
    } else {
      largePreview.reset();
      const words = search.value.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
      const entries = catalog?.items.filter(entry => matches(entry, words)) ?? [];
      if (entries.length) {
        results.replaceChildren(el('ul', { class: 'workshop-list' }, entries.map(renderRow)));
      } else {
        const label = !catalog ? (loadError ? '工坊目录暂不可用。' : '正在加载目录…')
          : catalog.items.length ? '没有匹配的内容。' : '暂无工坊内容。';
        results.replaceChildren(el('p', { class: 'workshop-empty', text: t(label) }));
        if (loadError) results.append(button('重试', 'retry', refresh));
      }
    }
    if (focusKey && !focused.isConnected && document.activeElement === document.body) {
      const itemTitle = focusTarget(focusKey.replace(/^(?:install|portrait|remove):/, 'details:'));
      (focusTarget(focusKey) || itemTitle || $('#workshop-item-name') || search).focus({ preventScroll: true });
    }
  }

  function scheduleRefresh() {
    clearTimeout(timer);
    if (visible && (catalog?.refreshing || catalog?.items.some(item => item.status === 'downloading'))) {
      timer = setTimeout(refresh, 1800);
    }
  }

  function saveCatalog(result) {
    if (!Array.isArray(result?.items)) throw Error(t('工坊目录暂不可用。'));
    const updateSources = catalog?.mirrorAvailable !== result.mirrorAvailable;
    catalog = result;
    if (updateSources) sourceOptions();
    loadError = '';
  }

  async function refresh() {
    if (!visible) return;
    if (reading) { readAgain = true; return; }
    reading = true;
    const revision = catalogRevision;
    try {
      const result = await api('/workshop');
      if (revision === catalogRevision) saveCatalog(result);
      else readAgain = true;
    } catch (error) {
      if (revision === catalogRevision) loadError = error.status === 404 ? '工坊目录暂不可用。' : error.message;
    } finally {
      reading = false;
      render();
      if (readAgain) {
        readAgain = false;
        void refresh();
      } else scheduleRefresh();
    }
  }

  async function changeCatalog(action, data) {
    if (remote || catalogAction || jobs.size) return;
    catalogAction = action;
    sourceError = '';
    render();
    try {
      const result = await (action === 'source' ? api('/workshop/source', 'PATCH', data) : api('/workshop/refresh', 'POST', {}));
      catalogRevision++;
      saveCatalog(result);
    } catch (error) {
      sourceError = error.message;
    } finally {
      catalogAction = null;
      startJobs();
      render();
      scheduleRefresh();
    }
  }

  function enqueue(action, item, data) {
    if (remote || jobs.has(item.id)) return;
    const label = action !== 'portrait' ? '' : data.download ? '正在下载立绘' : '正在保存…';
    jobs.set(item.id, { action, item, data, label, running: false });
    failures.delete(item.id);
    startJobs();
    render();
  }

  function cancelJob(id) {
    if (!jobs.get(id) || jobs.get(id).running) return;
    jobs.delete(id);
    startJobs();
    render();
  }

  // Order matters between a package and its dependency, and between two portraits for one companion.
  function related(a, b) {
    return Object.hasOwn(a.item.dependencies ?? {}, b.item.id) || Object.hasOwn(b.item.dependencies ?? {}, a.item.id) ||
      a.action === 'portrait' && b.action === 'portrait' && a.data.companionId === b.data.companionId;
  }

  function startJobs() {
    if (catalogAction) return;
    const earlier = [];
    let running = [...jobs.values()].filter(job => job.running).length;
    for (const job of jobs.values()) {
      if (!job.running && running < parallelJobs && !earlier.some(other => related(job, other))) {
        job.running = true;
        running++;
        void runJob(job);
      }
      earlier.push(job);
    }
  }

  async function runJob({ action, item, data }) {
    try {
      if (action === 'portrait') {
        await globalThis.StarportAgentsRoom.savePortraitSelection(data.companionId, data.portrait.id, undefined, data.portrait,
          data.download ? data.portrait.sha256 : undefined);
        catalogRevision++;
        await refresh();
      } else {
        const path = itemPath(item.id);
        const result = await (action === 'install' ? api(path + '/install', 'POST', data)
          : item.type === 'portrait' ? globalThis.StarportAgentsRoom.removePortraitFiles(item.id) : api(path, 'DELETE'));
        catalogRevision++;
        saveCatalog(result);
        if (item.type === 'portrait') await globalThis.StarportAgentsRoom?.refreshWorldMeta();
      }
    } catch (error) {
      failures.set(item.id, { action, error: error.message });
      if (action === 'remove' && error.status === 409) await refresh();
    } finally {
      jobs.delete(item.id);
      startJobs();
      render();
      scheduleRefresh();
    }
  }

  function install(item) {
    const { version, sha256 } = item;
    if (remote || jobs.has(item.id) || !version || !checksum(item)) return;
    const apply = confirmed => {
      const current = catalog?.items.find(entry => entry.id === item.id);
      if (!current || current.version !== version || current.sha256 !== sha256 ||
          current.source !== item.source || current.type !== item.type) {
        toast('目录中的版本或校验值已变更，请重新确认。');
        return;
      }
      enqueue('install', current, { version, sha256, confirmed });
    };
    if (!isCommunityCode(item)) return apply(false);
    const name = title(item) + ' ' + version;
    const ui = globalThis.StarportUI;
    const cancel = el('button', { type: 'button', class: 'secondary-button sp-btn sp-btn-ghost',
      text: t('取消'), 'aria-describedby': 'workshop-code-risk workshop-code-access', onclick: () => ui.closeDialog() });
    const confirm = el('button', { type: 'submit', class: 'danger-button sp-btn sp-btn-danger',
      text: t(item.installed ? '确认更新' : '确认安装') });
    ui.showDialog({
      size: 'sp-dialog workshop-consent',
      title: t(item.installed ? '更新「{name}」' : '安装「{name}」', { name }),
      body: [
        el('strong', { id: 'workshop-code-risk', text: t('此插件以本机账号完整权限运行。') }),
        el('p', { id: 'workshop-code-access',
          text: t('它可以读写本机文件、查看对话、访问网络和运行程序。请只安装你信任的插件。') }),
        el('details', {}, [
          el('summary', { text: [item.author, item.id, 'SHA-256'].filter(Boolean).join(' · ') }),
          el('code', { dir: 'ltr', text: sha256 })
        ])
      ],
      footer: [cancel, confirm],
      focus: cancel,
      onsubmit: () => {
        ui.closeDialog();
        apply(true);
      }
    });
  }

  function sourceOptions() {
    options(source, catalog?.mirrorAvailable === false ? { auto: sources.auto, github: sources.github } : sources);
  }

  function relabel() {
    options(origin, origins);
    options(type, types);
    sourceOptions();
    render();
  }

  search.addEventListener('input', render);
  for (const filter of [origin, type]) filter.addEventListener('change', render);
  source.addEventListener('change', () => {
    if (source.value !== catalog?.source) void changeCatalog('source', { source: source.value });
  });
  refreshButton.addEventListener('click', () => {
    if (loadError) void refresh();
    else void changeCatalog('refresh');
  });
  window.addEventListener('starport-language-changed', relabel);
  relabel();

  return {
    setVisible(value, category = 'all') {
      browser.hidden = !value;
      if (visible === value) return;
      visible = value;
      selectedId = itemToFocus = null;
      if (visible) {
        search.value = '';
        origin.value = 'all';
        type.value = category;
        render();
        void refresh();
      } else {
        previewObserver?.disconnect();
        largePreview.reset();
        clearTimeout(timer);
      }
    },
    focusItem(id) {
      if (!visible) return;
      itemToFocus = id;
      render();
      if (itemToFocus) void refresh();
    },
    refresh,
    renderPortraitDetails() {
      if (!selectedId || catalog?.items.find(item => item.id === selectedId)?.type === 'portrait') render();
    },
    receive({ id, action } = {}) {
      if (id && action === 'remove') {
        globalThis.StarportWorkshopPortrait.suppressPreview(id);
        if (selectedId === id) largePreview.reset();
      }
      if (id && ['install', 'update'].includes(action)) globalThis.StarportWorkshopPortrait.restorePreview(id);
      if (id && failures.get(id)?.action !== 'portrait' && !['error', 'downloading'].includes(action)) failures.delete(id);
      void refresh();
    }
  };
})();
