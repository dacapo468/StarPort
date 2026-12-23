'use strict';
globalThis.StarportThemeStudio = (() => {
  const host = document.querySelector('#my-themes');
  const theme = globalThis.StarportTheme;
  const engine = globalThis.StarportThemeEngine;
  const hasChatBackground = config => engine.hasChatBackground(config);
  if (!host || !engine || document.querySelector('meta[name="starport-mobile-channel"]')) return;
  const settings = document.querySelector('#settings-dialog');
  const panel = document.querySelector('#theme-studio');
  const token = () => document.querySelector('meta[name="hub-token"]')?.content;
  const fileAccept = 'image/png,image/jpeg,image/webp';
  let library, draft, sourceId, editing, previous, history = [], previewCard, busy = false, generation = 0;
  let status, saveButton, fields, palette, opener, pendingVideo, wallpaperChoice;
  const wallpaperChoices = new Map();
  function chatWallpaperChoice(config) {
    const input = el('input', { type: 'checkbox' });
    input.checked = true;
    const label = el('label', { class: 'theme-wallpaper-choice', hidden: !hasChatBackground(config) }, [
      input, el('span', { text: t('同时在对话中显示壁纸') })
    ]);
    return { label, input };
  }
  const labels = {
    canvas: '画布', rail: '侧栏', card: '卡片', text: '正文', muted: '次要文字', accent: '强调色',
    code: '代码底色', codeText: '代码文字', success: '成功色', warning: '警告色', danger: '危险色',
    starfield: '星海微尘', 'rain-neon': '雨夜微澜', aurora: '极光流雾', embers: '余烬微光', snowfall: '静雪飘落'
  };
  const mainColors = ['canvas', 'rail', 'text', 'accent'];
  const button = (label, action, options = {}) => el('button', {
    type: 'button', class: options.primary ? 'sp-btn primary-button' : options.secondary ? 'sp-btn secondary-button' : 'sp-btn sp-btn-ghost',
    text: t(label), onclick: action, ...options.attributes
  });
  const listStatus = el('p', { class: 'theme-status', role: 'status' });
  const chooseFile = (accept, action) => {
    const input = el('input', { type: 'file', accept });
    input.onchange = () => { if (input.files[0]) action(input.files[0]); };
    input.click();
  };
  async function request(path = '', { method = 'GET', data, file } = {}) {
    const response = await fetch('/api/themes' + path, {
      method, cache: 'no-store', headers: { 'X-Hub-Token': token(), ...(data ? { 'Content-Type': 'application/json' } :
        file ? { 'Content-Type': 'application/octet-stream' } : {}) },
      body: file || (data ? JSON.stringify(data) : undefined)
    });
    if (response.ok && path === '/export') return response.blob();
    const payload = await response.json();
    if (!response.ok) throw Object.assign(Error(payload.error), { status: response.status });
    return payload;
  }
  function applyLibrary(next) {
    if (library && next.revision < library.revision) return;
    library = next;
    theme.accept(next);
    renderList();
  }
  async function refresh() { applyLibrary(await request()); }
  async function perform(operation, output = status || listStatus) {
    if (busy) return;
    busy = true;
    if (saveButton) saveButton.disabled = true;
    output.textContent = '';
    try { await operation(); }
    catch (error) {
      output.textContent = t(error.message || '主题操作失败');
      if (error.status === 409) await refresh().catch(() => {});
    } finally {
      busy = false;
      if (saveButton) saveButton.disabled = false;
    }
  }
  async function mutate(action, data) {
    const next = await request('', { method: 'PUT', data: { revision: library?.revision ?? theme.revision, action, ...data } });
    applyLibrary(next);
    return next;
  }
  function sample(index) {
    const config = engine.sample(index);
    return { ...config, name: t(config.name) };
  }
  async function download(data) {
    const blob = await request('/export', { method: 'POST', data });
    const url = URL.createObjectURL(blob);
    el('a', { href: url, download: 'starport-theme.zip' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function swatches(config) {
    return el('span', { class: 'theme-swatches', 'aria-hidden': 'true' }, ['canvas', 'card', 'accent'].map(key => {
      const node = el('i');
      node.style.setProperty('--theme-swatch', config.colors[key]);
      return node;
    }));
  }
  // The home wallpaper at card size: stacked scene layers, one picture, or a hint of the built-in animation.
  function thumbnail(config, className) {
    const node = el('span', { class: className, 'aria-hidden': 'true' });
    for (const [name, value] of [['canvas', config.colors.canvas], ['rail', config.colors.rail],
      ['ink', config.colors.text], ['accent', config.colors.accent]]) node.style.setProperty('--theme-card-' + name, value);
    const scene = engine.sceneForView(config, 'home') || engine.sceneForView(config, 'chat');
    const wallpaper = config.wallpaper;
    if (!scene && wallpaper.kind === 'animated') node.append(el('span', { class: 'theme-swatch-art' }));
    const layers = scene?.layers || (wallpaper.asset ? [{ ...wallpaper, fit: 'cover', opacity: 1 }] : []);
    for (const layer of layers) {
      const id = engine.video(layer.asset) ? layer.poster : layer.asset;
      if (!engine.asset.test(id)) continue;
      const image = el('img', { class: 'theme-swatch-art', alt: '', loading: 'lazy', decoding: 'async', draggable: 'false',
        src: '/api/themes/' + (id.endsWith('.svg') ? 'media/' : 'previews/') + id });
      image.onerror = () => image.remove();
      image.style.objectFit = layer.fit === 'none' ? 'contain' : layer.fit;
      image.style.objectPosition = layer.x + '% ' + layer.y + '%';
      image.style.opacity = layer.opacity;
      image.style.mixBlendMode = layer.blend || 'normal';
      if (layer.blur) image.style.filter = 'blur(' + layer.blur / 8 + 'px)';
      node.append(image);
    }
    return node;
  }
  function clearCard() {
    previewCard = null;
    for (const card of document.querySelectorAll('[data-theme-proposal][data-phase="previewing"]')) updatePreviewCard(card, false);
  }
  function createInChat() {
    settings.close();
    const input = document.querySelector('#prompt');
    if (!input) return;
    const prefix = '/theme ';
    if (!/^\/theme(?:[ \t]|$)/u.test(input.value)) {
      input.value = prefix + input.value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.setSelectionRange(prefix.length, prefix.length);
    }
    input.focus();
  }
  function importPack() {
    chooseFile('.zip', file => perform(async () => {
      applyLibrary(await request('/import?revision=' + (library?.revision ?? theme.revision), { method: 'POST', file }));
    }, listStatus));
  }
  function createMenu(event) {
    const current = theme.config, anchor = event.currentTarget;
    const alignStart = anchor.getBoundingClientRect().left + 200 <= host.getBoundingClientRect().right;
    StarportUI.menu(anchor, [
      { label: t('聊天创作'), value: 'chat', action: createInChat },
      // A built-in theme has no editable copy; the examples below cover that start.
      current ? { label: t('从当前主题开始'), value: 'current', action: () => open({ ...current, name: t('未命名主题') }) } : null,
      '-',
      { heading: t('示例') },
      ...[0, 1, 2].map(index => {
        const config = sample(index);
        return { label: config.name, value: 'sample-' + index, className: 'theme-menu-sample',
          lead: thumbnail(config, 'theme-menu-swatch'), action: () => open(config) };
      }),
      '-',
      { label: t('导入主题包'), value: 'import', action: importPack }
    ], 'theme-menu', { alignStart });
  }
  function themeMenu(event, id, config) {
    const installed = id.startsWith('workshop-');
    StarportUI.menu(event.currentTarget, [
      { label: t(installed ? '复制并编辑' : '编辑'), value: 'edit', action: () => open(config, installed ? null : id, true) },
      { label: t('导出'), value: 'export', action: () => perform(() => download({ id }), listStatus) },
      ...installed ? [] : ['-', { label: t('删除'), value: 'delete', danger: true, action: () => {
        if (window.confirm(t('删除此主题？'))) return perform(() => mutate('delete', { id }), listStatus);
      } }]
    ], 'theme-menu theme-card-menu');
  }
  function markActive() {
    for (const card of host.querySelectorAll('[data-custom-theme-id]')) {
      card.setAttribute('aria-pressed', String(theme.activeId === card.dataset.customThemeId));
    }
  }
  function renderList() {
    const current = document.activeElement?.dataset.customThemeControl;
    const cards = Object.entries({ ...library?.local, ...library?.installed }).map(([id, config]) => {
      const more = StarportUI.iconButton('more', t('更多操作') + ' · ' + config.name, event => themeMenu(event, id, config), 'my-theme-more');
      more.dataset.customThemeControl = id + '-more';
      more.setAttribute('aria-haspopup', 'menu');
      return el('li', { class: 'my-theme' }, [
        el('button', { type: 'button', class: 'theme-card', title: config.name, 'data-custom-theme-id': id,
          'data-custom-theme-control': id + '-activate',
          onclick: () => { if (theme.activeId !== id) void perform(() => mutate('activate', { id }), listStatus); }
        }, [thumbnail(config, 'theme-swatch'), el('b', { text: config.name })]),
        more
      ]);
    });
    host.replaceChildren(
      el('h4', { class: 'my-theme-heading', text: t('我的主题') }),
      el('ul', { class: 'my-theme-list theme-cards' }, [...cards, el('li', { class: 'my-theme' }, [
        el('button', { type: 'button', class: 'theme-card my-theme-create', 'aria-haspopup': 'menu',
          'data-custom-theme-control': 'create', onclick: createMenu },
        [el('span', { class: 'my-theme-new' }, [StarportUI.icon('plus')]), el('b', { text: t('新建主题') })])
      ])]),
      listStatus
    );
    markActive();
    if (current) (host.querySelector('[data-custom-theme-control="' + CSS.escape(current) + '"]') ||
      host.querySelector('.my-theme-create')).focus();
  }
  function remember() {
    history.push(structuredClone(draft));
    if (history.length > 40) history.shift();
  }
  function setDraft(next, render = false, track = true) {
    if (track) remember();
    if (next.wallpaper !== draft.wallpaper || next.scene !== draft.scene ||
        next.colors.canvas !== draft.colors.canvas || next.colors.card !== draft.colors.card ||
        next.colors.rail !== draft.colors.rail || next.colors.code !== draft.colors.code ||
        next.surfaces !== draft.surfaces || next.surfaceOverrides !== draft.surfaceOverrides ||
        next.typography !== draft.typography) {
      next = engine.withoutBackdrops(next);
    }
    draft = next;
    theme.preview(draft);
    if (render) renderFields();
  }
  function change(key, value, track) { setDraft({ ...draft, [key]: value }, false, track); }
  function changeWall(key, value, track) { change('wallpaper', { ...draft.wallpaper, [key]: value }, track); }
  function field(label, input) { return el('label', { class: 'theme-field' }, [el('span', { text: t(label) }), input]); }
  function select(label, value, options, update) {
    const node = el('select', { onchange: event => update(event.target.value) },
      Object.entries(options).map(([id, title]) => el('option', { value: id, text: t(title) })));
    node.value = value;
    return field(label, node);
  }
  function color(key) {
    const input = el('input', { type: 'color', value: draft.colors[key] });
    input.oninput = () => {
      draft = { ...draft, colors: { ...draft.colors, [key]: input.value } };
      theme.preview(draft);
      palette.replaceChildren(swatches(draft));
    };
    input.onfocus = remember;
    return field(labels[key], input);
  }
  function range(label, value, min, max, step, update) {
    const node = el('input', { type: 'range', min, max, step, value });
    let dragging = false;
    node.oninput = () => {
      update(Number(node.value), !dragging);
      dragging = true;
    };
    node.onchange = node.onblur = () => { dragging = false; };
    return field(label, node);
  }
  async function uploadImage(file, auto = false) {
    const value = await request('/media?type=image', { method: 'POST', file });
    return auto ? value : value.id;
  }
  async function videoPoster(file) {
    const src = URL.createObjectURL(file);
    const video = el('video', { muted: true, playsinline: true, preload: 'auto' });
    video.muted = true;
    let timer;
    try {
      const loaded = await new Promise(resolve => {
        timer = setTimeout(() => resolve(false), 4000);
        video.onloadeddata = () => resolve(true);
        video.onerror = () => resolve(false);
        video.src = src;
      });
      if (!loaded || !video.videoWidth || !video.videoHeight) return null;
      const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
      const canvas = el('canvas', { width: Math.max(1, Math.round(video.videoWidth * scale)),
        height: Math.max(1, Math.round(video.videoHeight * scale)) });
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      return await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .86));
    } finally {
      clearTimeout(timer);
      video.onloadeddata = video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(src);
    }
  }
  async function finishVideo(video, poster, before) {
    if (before !== generation) return;
    const posterId = await uploadImage(poster);
    if (before !== generation) return;
    if (!video) {
      changeWall('poster', posterId);
      return;
    }
    const ext = video.name.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4';
    const result = await request('/media?type=' + ext + '&poster=' + posterId, { method: 'POST', file: video });
    if (before !== generation) return;
    pendingVideo = null;
    setDraft({ ...draft, wallpaper: { kind: 'video', asset: result.id, poster: result.poster, x: 50, y: 50, blur: 0 } }, true);
  }
  function renderFields() {
    const name = el('input', { maxlength: 64, value: draft.name, required: true });
    name.onfocus = remember;
    name.oninput = () => { draft.name = name.value; theme.preview(draft); };
    const description = el('input', { maxlength: 240, value: draft.description });
    description.onfocus = remember;
    description.oninput = () => { draft.description = description.value; theme.preview(draft); };
    const w = draft.wallpaper;
    const sceneWallpaper = !!(draft.scene?.home && draft.scene?.chat);
    wallpaperChoice.label.hidden = editing || !hasChatBackground(draft);
    const geometry = { x: 50, y: 50, blur: 0 };
    const upload = auto => chooseFile(fileAccept, file => perform(async () => {
      const before = generation;
      const result = await uploadImage(file, true);
      if (before !== generation) return;
      setDraft({ ...draft, ...(auto ? { base: result.base, colors: result.colors } : {}),
        wallpaper: { kind: 'image', asset: result.id, ...geometry } }, true);
    }));
    const uploadVideo = () => chooseFile('video/mp4,video/webm,.mp4,.webm', video => perform(async () => {
      const before = generation;
      if (video.size > 16 * 1024 * 1024) throw Error('视频超过 16 MiB');
      pendingVideo = video;
      renderFields();
      const poster = await videoPoster(video).catch(() => null);
      if (before !== generation) return;
      if (poster) await finishVideo(video, poster, before);
      else status.textContent = t('无法提取首帧，请选择海报');
    }));
    const choosePoster = () => chooseFile(fileAccept, poster => perform(() => finishVideo(pendingVideo, poster, generation)));
    const advanced = el('details', { class: 'sp-disclosure theme-advanced' }, [
      el('summary', { text: t('高级配色') }),
      field('说明', description),
      el('div', { class: 'theme-colors' }, engine.keys.filter(key => !mainColors.includes(key)).map(color)),
      select('圆角', draft.radius, { crisp: '利落', standard: '标准', soft: '柔和' }, value => change('radius', value)),
      sceneWallpaper || w.kind === 'none' ? null : el('div', { class: 'theme-ranges' }, [
        range('遮罩', draft.shade, .6, .98, .01, (value, track) => change('shade', value, track)),
        range('模糊', w.blur, 0, 16, 1, (value, track) => changeWall('blur', value, track)),
        range('横向焦点', w.x, 0, 100, 1, (value, track) => changeWall('x', value, track)),
        range('纵向焦点', w.y, 0, 100, 1, (value, track) => changeWall('y', value, track))
      ])
    ]);
    advanced.open = fields.querySelector('details')?.open || false;
    fields.replaceChildren(...[
      field('名称', name),
      select('明暗底座', draft.base, { dark: '深色', light: '浅色' }, value => change('base', value)),
      el('div', { class: 'theme-divider' }),
      sceneWallpaper ? null : select('壁纸', w.effect || w.kind, { none: '纯色', ...(w.kind === 'image' ? { image: '静态图' } :
        w.kind === 'video' ? { video: '循环视频' } : {}), ...Object.fromEntries(engine.effects.map(id => [id, labels[id]])) }, value => {
        if (value === w.kind || value === w.effect) return;
        setDraft({ ...draft, wallpaper: value === 'none' ? { kind: 'none' } : { kind: 'animated', effect: value, strength: .65, ...geometry } }, true);
      }),
      !sceneWallpaper && w.kind === 'animated' ? range('动效强度', w.strength, .1, 1, .05, (value, track) => changeWall('strength', value, track)) : null,
      sceneWallpaper ? null : el('div', { class: 'theme-studio-actions' }, [
        button('传图提色', () => upload(true)), button('上传图片', () => upload(false)),
        button('上传视频', uploadVideo), pendingVideo || w.kind === 'video' ? button('选择海报', choosePoster) : null
      ]),
      el('div', { class: 'theme-colors' }, mainColors.map(color)),
      advanced
    ].filter(Boolean));
    palette.replaceChildren(swatches(draft));
  }
  function close() {
    generation++;
    panel.hidden = true;
    draft = sourceId = pendingVideo = null;
    previous = null;
    history = [];
    saveButton = status = null;
    theme.cancel();
    clearCard();
    if (opener && document.contains(opener) && !opener.closest('dialog')) opener.focus();
  }
  function open(config, id = null, existing = false, sourceMessageId = null) {
    opener = document.activeElement;
    if (settings.open) settings.close();
    generation++;
    sourceId = id;
    editing = existing;
    pendingVideo = null;
    draft = structuredClone(config);
    previous = structuredClone(config);
    history = [];
    clearCard();
    if (!theme.preview(draft)) return;
    panel.hidden = false;
    status = el('p', { class: 'theme-status', role: 'status' });
    fields = el('div', { class: 'theme-fields' });
    palette = el('span');
    wallpaperChoice = chatWallpaperChoice(draft);
    const save = copy => perform(async () => {
      const valid = engine.validate(draft);
      if (!valid) throw Error('主题名称或配色无效');
      const before = generation;
      const checked = wallpaperChoice.label.hidden ? undefined : wallpaperChoice.input.checked;
      await mutate('save', { id: copy ? null : sourceId, theme: valid, activate: !copy,
        ...(sourceMessageId ? { sourceMessageId } : copy && sourceId ? { sourceThemeId: sourceId } : {}) });
      if (before !== generation) return;
      if (copy) status.textContent = t('已另存');
      else {
        if (checked !== undefined && hasChatBackground(valid)) theme.setChatWallpaper(checked);
        close();
      }
    });
    saveButton = button('保存并应用', () => save(false), { primary: true });
    panel.replaceChildren(el('header', { class: 'theme-studio-heading' }, [
      palette, el('h2', { id: 'theme-studio-title', text: t('主题工作室') }), button('取消', close)
    ]), fields, status,
    el('footer', { class: 'theme-studio-actions theme-studio-footer' }, [
      button('撤销', () => { draft = history.pop() || structuredClone(previous); theme.preview(draft); renderFields(); }),
      button('另存为', () => save(true)),
      button('导出', () => perform(() => download({ theme: draft }))),
      wallpaperChoice.label, saveButton
    ]));
    renderFields();
    const name = fields.querySelector('input');
    name.focus({ preventScroll: true });
  }
  const cardModels = new WeakMap();
  const seenRuns = new Set();
  let viewChat, eligibleRun, reviewOnEntry = false;
  const seenLimit = 256;
  const failureText = {
    files: '壁纸文件没找到或格式不支持，当前主题未受影响。',
    limit: '壁纸尺寸或文件体积超过了上限，没能载入。',
    safety: '动态素材没通过安全检查，已拦截，当前主题未受影响。',
    config: '主题配置不完整，没能拼出预览。',
    scope: '无法确认只修改了指定内容，请明确要改的图层和属性。',
    disk: '本机储存空间不足，整理不了壁纸。清理空间后可以重试。',
    busy: '还有其他主题在整理，稍等片刻再试。',
    timeout: '整理壁纸用时太长，请减少素材后重试。',
    other: '整理壁纸时出了点问题，当前主题未受影响。'
  };
  function replyForDisplay(message) {
    const reason = failureText[message.details?.themeIssue];
    if (!reason) return message;
    const suffix = '未生成主题提案：' + reason;
    const trim = text => text?.endsWith(suffix) ? text.slice(0, -suffix.length).trimEnd() : text;
    return { ...message, content: trim(message.content),
      details: { ...message.details, finalAnswer: trim(message.details.finalAnswer) } };
  }
  const displaySize = value => value?.width && value?.height ? value.width + '×' + value.height : '';
  const artwork = (config, view) => {
    const scene = engine.sceneForView(config, view);
    return scene ? scene.layers[0] : config.wallpaper;
  };
  const dimensionsLine = (label, output, original) =>
    (output ? output + ' · ' : '') + t(label, { size: original });
  function sourceLine(layer, asset) {
    if (layer?.asset?.endsWith('.svg')) return t('矢量画面 · 随窗口清晰缩放');
    if (layer?.kind === 'animated') {
      return t('内置动效') + ' · ' + t(labels[layer.effect]);
    }
    const output = displaySize(asset?.output), original = displaySize(asset?.original);
    if (engine.video(layer?.asset)) return dimensionsLine('动态画面', output);
    const partner = asset?.partner?.method;
    if (partner === 'partner-redraw' && original) return dimensionsLine('重绘自 {size}', output, original);
    if (partner === 'partner-sr' && original) return dimensionsLine('超清修复自 {size}', output, original);
    if (partner?.startsWith('partner-')) return dimensionsLine(original ? '增强自 {size}' : '伙伴增强', output, original);
    if (asset?.method === 'cubic-sharpen' && original) return dimensionsLine('放大自 {size}', output, original);
    if (asset?.method === 'lanczos3-downscale' && original) return dimensionsLine('适配自 {size}', output, original);
    if (layer?.asset) return dimensionsLine('原图直出', output);
    return t('纯色配色');
  }
  const diffLabels = {
    wallpaper: { home: '首页壁纸', chat: '对话壁纸', both: '壁纸' },
    visibility: {
      added: {
        home: ['已新增首页壁纸', '新增首页壁纸'], chat: ['已新增对话壁纸', '新增对话壁纸'],
        both: ['已新增壁纸', '新增壁纸'], builtIn: ['已开启内置动效背景', '开启内置动效背景']
      },
      removed: {
        home: ['首页壁纸已移除', '移除首页壁纸'], chat: ['对话壁纸已移除', '移除对话壁纸'],
        both: ['壁纸已移除', '移除壁纸'], builtIn: ['内置动效背景已关闭', '关闭内置动效背景']
      },
      hidden: {
        home: ['首页壁纸已隐藏', '隐藏首页壁纸'], chat: ['对话壁纸已隐藏', '隐藏对话壁纸'],
        both: ['壁纸已隐藏', '隐藏壁纸']
      },
      shown: {
        home: ['首页壁纸已恢复显示', '恢复首页壁纸'], chat: ['对话壁纸已恢复显示', '恢复对话壁纸'],
        both: ['壁纸已恢复显示', '恢复壁纸显示']
      }
    },
    enhancement: { 'partner-redraw': '壁纸改用重绘增强', 'partner-sr': '壁纸改用超清修复' },
    layer: {
      home: { added: '新增首页图层', removed: '移除首页图层' },
      chat: { added: '新增对话图层', removed: '移除对话图层' }
    },
    motion: [
      [/fish/i, '鱼群动效'], [/jelly/i, '水母动效'], [/bubble/i, '气泡动效'],
      [/caustic|ray|light/i, '光束动效'], [/star/i, '星光动效'], [/petal|leaf|snow|rain/i, '飘落动效']
    ]
  };
  function diffLine(diff, config) {
    const { background, fields, media } = diff;
    const visibleMedia = media.filter(item => item.change !== 'changed' || item.bytesChanged !== false);
    const changedPaths = [...fields, ...visibleMedia.map(item => item.path)];
    const has = pattern => changedPaths.some(path => pattern.test(path));
    const views = ['home', 'chat'];
    const viewChanges = views.map(view => {
      const delta = background.views[view];
      const baseSlots = delta.paths.map(path => path.slice(0, -'.asset'.length));
      const tweaks = changedPaths.filter(path => baseSlots.some(slot =>
        path.startsWith(slot + '.') || path.startsWith('scene.' + slot.replace('.', '.layers.') + '.')));
      const replaced = !delta.visibilityChanged && (delta.bytesChanged ||
        (delta.sourceChanged ?? tweaks.some(path => /\.(?:kind|effect)$/.test(path))));
      return { view, delta, baseSlots, tweaks, replaced };
    });
    const replacements = viewChanges.filter(view => view.replaced);
    const sameSource = replacements.length > 0 && replacements.every(({ delta }) =>
      delta.sameOriginal && (delta.mainBytesChanged ?? delta.bytesChanged));
    const backdrop = [];
    if (replacements.length) {
      backdrop.push(sameSource ? '壁纸清晰度' :
        diffLabels.wallpaper[replacements.length === 2 ? 'both' : replacements[0].view]);
    }
    const visibility = viewChanges.filter(({ delta }) => delta.visibilityChanged).map(({ view, delta }) => ({
      view, builtIn: delta.builtIn, kind: delta.visibilityKind || (delta.visible ? 'added' : 'removed')
    }));
    const combined = visibility.length === 2 && visibility[0].kind === visibility[1].kind;
    const visibilityLabels = combined ?
      [diffLabels.visibility[visibility[0].kind][visibility.every(change => change.builtIn) ? 'builtIn' : 'both']] :
      visibility.map(({ view, kind }) => diffLabels.visibility[kind][view]);
    backdrop.push(...visibilityLabels.map(([, listLabel]) => listLabel));
    const unchangedSources = viewChanges.filter(({ replaced, delta }) => !replaced && !delta.visibilityChanged);
    if (unchangedSources.some(({ delta, tweaks }) => delta.framingChanged ?? tweaks.some(path => /\.(?:x|y|fit)$/.test(path)))) backdrop.push('壁纸构图');
    if (unchangedSources.some(({ delta, tweaks }) => delta.softnessChanged ?? tweaks.some(path => /\.(?:blur|opacity|blend|strength)$/.test(path)))) backdrop.push('壁纸柔化');
    const recordChanged = unchangedSources.some(({ delta }) => delta.methodChanged || delta.originalChanged);

    const foreground = [];
    const layerEdits = media.flatMap(item => {
      const match = /^(home|chat)\.([^.]+)\.asset$/.exec(item.path);
      if (!match || item.change === 'changed' || viewChanges.some(({ baseSlots }) =>
        baseSlots.includes(match[1] + '.' + match[2]))) return [];
      return [{ slot: match[1] + '.' + match[2], label: diffLabels.layer[match[1]][item.change] }];
    });
    if (layerEdits.length) foreground.push(layerEdits.length === 1 ? layerEdits[0].label : '画面图层');
    const motion = new Set();
    for (const path of changedPaths) {
      const match = /^(?:scene\.)?(home|chat)\.(?:layers\.)?([^.]+)\.[^.]+$/.exec(path);
      if (!match) continue;
      const slot = match[1] + '.' + match[2];
      if (viewChanges.some(({ baseSlots }) => baseSlots.includes(slot)) ||
          layerEdits.some(edit => edit.slot === slot)) continue;
      motion.add(diffLabels.motion.find(([word]) => word.test(match[2]))?.[1] ?? '前景动效');
    }
    foreground.push(...diffLabels.motion.map(([, label]) => label).concat('前景动效').filter(label => motion.has(label)));
    if (!foreground.length && viewChanges.some(({ view, replaced, delta }) =>
      !replaced && !delta.visibilityChanged && fields.includes('scene.' + view + '.order'))) foreground.push('画面图层');

    const mascot = [];
    if (fields.includes('mascot.anchor')) mascot.push(config.mascot ? '新增挂件' : '移除挂件');
    else {
      if (has(/^mascot\.(?:align|x|y)$/)) mascot.push('挂件位置');
      if (has(/^mascot\.size\./)) mascot.push('挂件大小');
      if (has(/^mascot\.(?:states\.|still$)/)) mascot.push('挂件状态图');
    }
    const style = [];
    const colors = has(/^colors\./), base = fields.includes('base');
    if (colors || base) style.push(colors && base ? '明暗与配色' : colors ? '配色' : '明暗模式');
    if (has(/^(?:surfaces\.[^.]+\.opacity|shade)$/)) style.push('面板透明度');
    else if (has(/^surfaces\.[^.]+\.blur$/)) style.push('面板模糊度');
    if (fields.includes('radius')) style.push('圆角');
    const surfaceChanges = fields.filter(path => /^(surfaces|surfaceOverrides)\./.test(path));
    if (surfaceChanges.some(path => /^(surfaceOverrides\.|surfaces\.(?!(rail|card|composer)\.))|\.(color|border|shadow|radius)(\.|$)/.test(path)))
      style.push('分区面板样式');
    if (has(/^typography\./)) style.push('字体样式');
    if (has(/^scene\..*\.focus\./)) backdrop.push('焦点避让');
    const text = [];
    if (fields.includes('name')) text.push('名称');
    if (fields.includes('description')) text.push('说明');

    if (mascot.length >= 2 && backdrop.length + foreground.length + mascot.length + style.length + text.length > 3)
      mascot.splice(0, mascot.length, '挂件');
    const labels = [...backdrop, ...foreground, ...mascot, ...style, ...text];
    if (!labels.length) {
      if (diff.enhancementUnchanged) return t('这次没能让画面更清楚，壁纸和上一版相同');
      return t(recordChanged ? '处理记录已更新，画面相同' : '和上一版相同');
    }
    const onlyReplacement = labels.length === 1 && replacements.length > 0;
    if (onlyReplacement && sameSource) {
      const method = replacements[0].delta.partnerMethod;
      if (replacements.every(({ delta }) => delta.partnerMethod === method))
        labels[0] = diffLabels.enhancement[method] || labels[0];
    }
    const changes = labels.slice(0, 3).map(label => t(label)).join(i18n.language === 'en' ? ', ' : '、');
    const list = labels.length > 3 ? t('{changes}等 {count} 项', { changes, count: labels.length }) : changes;
    if (diff.enhancementUnchanged) return t(backdrop.length ?
      '这次没能让画面更清楚（仅改动了{changes}）' : '这次没能让画面更清楚（壁纸未变，仅改动了{changes}）', { changes: list });
    const onlyVisibility = visibilityLabels.length === labels.length;
    const summary = onlyVisibility && labels.length === 1 ? t(visibilityLabels[0][0]) : t('本次改动：{changes}', { changes: list });
    if (onlyReplacement || onlyVisibility) return summary + ' · ' + t('其余未变');
    if (!backdrop.length && !background.bytesChanged && background.presentInBoth) return summary + ' · ' + t('壁纸未变');
    return summary;
  }
  function canEnhance(asset, proposal) {
    if (!asset?.originalId || !/\.(?:png|webp)$/.test(asset.id) || asset.animated) return false;
    if (asset.method === 'cubic-sharpen' || asset.partner?.method?.startsWith('partner-')) return true;
    const { cssW = 1920, cssH = 1080, dpr = 1 } = proposal.viewport || {};
    return !!asset.original && (asset.original.width < Math.max(2560, Math.ceil(cssW * dpr)) ||
      asset.original.height < Math.max(1440, Math.ceil(cssH * dpr)));
  }
  function prefill(text) {
    const input = document.querySelector('#prompt');
    if (!input) return;
    const current = input.value.trim();
    input.focus();
    if (current && globalThis.StarportThemeCommand?.describe(current) == null) {
      toast('输入框里还有未发送的内容，请先清空或发送');
      return;
    }
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function cardTitle(config, meta, tag = null) {
    return el('div', { class: 'theme-proposal-head' }, [
      swatches(config),
      el('div', { class: 'theme-proposal-title-group' }, [
        el('div', { class: 'theme-proposal-title-row' }, [
          el('strong', { text: config.name }), tag ? el('span', { class: 'theme-proposal-tag', text: t(tag) }) : null
        ]),
        meta
      ])
    ]);
  }
  const metaText = text => el('p', { class: 'theme-proposal-meta', text: t(text) });
  function isVisible() {
    return document.visibilityState === 'visible' && !state.openingChat && !globalThis.StarportWorldDock?.coversMainView &&
      !document.querySelector('#conversation')?.hidden;
  }
  function updatePreviewCard(card, pressed) {
    card.dataset.phase = pressed ? 'previewing' : 'ready';
    const control = card.querySelector('[data-preview-toggle]');
    control.textContent = t(pressed ? '撤销试穿' : '试穿');
    control.setAttribute('aria-pressed', String(pressed));
    const hit = card.querySelector('.theme-proposal-preview-hit');
    if (hit) {
      hit.setAttribute('aria-pressed', String(pressed));
      hit.setAttribute('aria-label', t(pressed ? '撤销试穿' : '试穿'));
      hit.querySelector('.theme-proposal-hover-cue').textContent = t(pressed ? '点击撤销试穿' : '点击试穿');
      card.querySelector('.theme-proposal-live-pill').hidden = !pressed;
    }
  }
  function activatePreview(card, item) {
    clearCard();
    if (!theme.preview(item.config)) return;
    previewCard = { chatId: item.chatId, messageId: item.id };
    updatePreviewCard(card, true);
  }
  function syncPreview(chatId, root, rendered = false) {
    if (viewChat !== chatId) {
      eligibleRun = null;
      reviewOnEntry = true;
    }
    viewChat = chatId;
    if (previewCard && (previewCard.chatId !== chatId ||
        !root.querySelector('[data-theme-proposal="' + CSS.escape(previewCard.messageId) + '"]'))) {
      generation++;
      clearCard();
      theme.cancel();
    }
    if (!rendered) return;
    const cards = [...root.querySelectorAll('[data-theme-proposal]')];
    const recheck = reviewOnEntry;
    reviewOnEntry = false;
    for (const card of cards) {
      const item = cardModels.get(card);
      if (item?.available === null || (recheck && item?.available)) void item.review(recheck);
      const runId = card.dataset.themeRunning;
      if (!runId || seenRuns.has(runId)) continue;
      seenRuns.add(runId);
      if (seenRuns.size > seenLimit) seenRuns.delete(seenRuns.values().next().value);
      if (!recheck && isVisible()) eligibleRun = runId;
    }
    const candidate = cards.findLast(card => {
      const item = cardModels.get(card);
      return item && item.available !== false;
    });
    const newest = cardModels.get(candidate)?.available ? candidate : null;
    for (const card of cards) {
      const quick = card.querySelector('.theme-proposal-quickbar');
      if (quick) quick.hidden = card !== newest;
    }
    const completed = cards.find(card => eligibleRun && card.dataset.themeSettled === eligibleRun);
    if (!completed) return;
    const item = cardModels.get(completed);
    if (item?.available === null) return;
    eligibleRun = null;
    if (completed !== newest || !item?.available || !isVisible() || !panel.hidden || settings.open ||
        (theme.previewing && (!previewCard || previewCard.messageId !== item.baseMessageId))) return;
    generation++;
    activatePreview(completed, item);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') eligibleRun = null;
  });
  document.addEventListener('starport-world-coverage', () => {
    if (!isVisible()) eligibleRun = null;
  });
  function card(message, chatId) {
    if (!chatId || message.role !== 'assistant') return null;
    const details = message.details || {};
    const proposal = details.themeProposal;
    const instance = el('section', { class: 'theme-proposal sp-card', 'data-theme-proposal': message.id });
    if (details.themeTurn && message.status === 'running') {
      const progress = details.themeProgress;
      const label = progress ? '正在整理高清壁纸…' : '正在绘制壁纸…';
      instance.dataset.phase = progress ? 'ingesting' : 'generating';
      instance.dataset.themeRunning = details.runId;
      instance.setAttribute('aria-busy', 'true');
      const stage = el('div', { class: 'theme-proposal-wait', role: 'status' }, [
        StarportUI.icon('star', 'theme-proposal-state-icon'), t(label)
      ]);
      if (progress) {
        stage.dataset.base = progress.base;
        stage.style.setProperty('--proposal-tint', progress.colors.accent);
      }
      instance.append(stage, el('div', { class: 'theme-proposal-body' }, [
        progress ? cardTitle(progress, metaText('马上就好，不会改动当前主题')) : el('div', {}, [
          el('strong', { class: 'theme-proposal-generating-title', text: t('正在设计主题和壁纸…') }),
          metaText('完成后会自动展示高清预览，你可以随时停止')
        ])
      ]));
      return instance;
    }
    if (details.themeTurn && (details.themeIssue || message.status === 'error')) {
      instance.dataset.phase = 'failed';
      instance.dataset.themeSettled = details.runId;
      const user = state.messages.find(row => row.id === details.userMessageId);
      const brief = globalThis.StarportThemeCommand?.describe(user?.content) ?? details.themeRetry ?? '';
      instance.append(el('div', { class: 'theme-proposal-warning', role: 'status' }, [
        el('strong', {}, [StarportUI.icon('alert', 'theme-proposal-state-icon'), t('这次没能生成可用主题')]),
        metaText(failureText[details.themeIssue] || failureText.other)
      ]), el('div', { class: 'theme-proposal-body' }, [
        button('再试一次', () => prefill('/theme ' + brief), { secondary: true })
      ]));
      return instance;
    }
    if (message.status !== 'complete' || proposal?.assistantMessageId !== message.id ||
        proposal.runId !== details.runId || !proposal.userMessageId) return null;
    const config = engine.validate(proposal.theme);
    if (!config) return null;
    const hasMedia = !!engine.mediaRefs(config).length;
    const item = { id: message.id, chatId, config, baseMessageId: proposal.baseMessageId, available: hasMedia ? null : true };
    instance.dataset.themeSettled = proposal.runId;
    cardModels.set(instance, item);
    const isCurrent = () => instance.isConnected && state.chat?.id === chatId;
    const samePreview = () => previewCard?.chatId === chatId && previewCard.messageId === message.id;
    function expire() {
      if (item.available === false) return;
      item.available = false;
      instance.dataset.phase = 'expired';
      if (samePreview()) {
        generation++;
        clearCard();
        theme.cancel();
      }
      instance.style.setProperty('--proposal-tint', config.colors.canvas);
      instance.replaceChildren(el('div', { class: 'theme-proposal-expired-stage', role: 'status' }, [
        StarportUI.icon('clock', 'theme-proposal-state-icon'), t('临时壁纸已过期')
      ]),
        el('div', { class: 'theme-proposal-body' }, [
          cardTitle(config, metaText('未保存的预览素材已自动清理。如之前保存过，可在设置「我的主题」里找到。')),
          button('按这套风格重画', () => prefill('/theme ' +
            t('照「{name}」这套配色和风格重新画一张高清壁纸', { name: config.name })), { secondary: true })
        ]));
      if (isCurrent()) syncPreview(chatId, document.querySelector('#messages'), true);
    }
    let review;
    item.review = (force = false) => {
      if (!hasMedia || item.available === false || !force && item.available === true) return Promise.resolve(item.available);
      return review ??= request('/proposals/' + encodeURIComponent(chatId) + '/' + encodeURIComponent(item.id))
        .then(result => {
          if (result.available !== true || item.available === false) { expire(); return false; }
          item.available = true;
          return true;
        }).catch(() => false).finally(() => {
          review = null;
          if (item.available !== null && isCurrent()) syncPreview(chatId, document.querySelector('#messages'), true);
        });
    };
    const toggle = async () => {
      eligibleRun = null;
      if (samePreview()) {
        generation++;
        clearCard();
        theme.cancel();
        return;
      }
      const before = generation;
      if (!await item.review(true) || !isCurrent() || before !== generation) return;
      if (!panel.hidden) close();
      generation++;
      activatePreview(instance, item);
    };
    const viewThumb = view => {
      const legacy = artwork(config, 'home')?.asset === artwork(config, 'chat')?.asset ||
        view === (artwork(config, 'home')?.asset ? 'home' : 'chat');
      const id = proposal.thumbnails?.[view] || (legacy ? proposal.thumbnail : null);
      return engine.asset.test(id) && /\.(?:webp|png)$/.test(id) ? id : null;
    };
    const firstView = viewThumb('home') || !viewThumb('chat') ? 'home' : 'chat';
    const homeArt = artwork(config, 'home'), chatArt = artwork(config, 'chat');
    const hasView = (view, layer) => viewThumb(view) || layer?.kind === 'animated';
    const switched = hasView('home', homeArt) && hasView('chat', chatArt) && homeArt?.asset !== chatArt?.asset;
    const info = metaText('');
    const quickAction = (label, prompt, icon) => el('button', {
      type: 'button', class: 'sp-btn theme-proposal-quick', title: t('填入输入框，可补充要求后回车发送'),
      onclick: () => prefill('/theme ' + t(prompt))
    }, [StarportUI.icon(icon), t(label)]);
    const sharper = quickAction('再清楚一点', '再清楚一点，换一种方式增强细节', 'star');
    const pureColor = config.wallpaper.kind === 'none' && !config.scene;
    const another = pureColor ? quickAction('换一套配色', '换一套配色，保留现在的风格', 'recheck') :
      quickAction('换一张', '换一张壁纸，保留现在的配色和风格', 'recheck');
    const image = viewThumb(firstView) ? el('img', { class: 'theme-proposal-thumb', loading: 'lazy', decoding: 'async',
      alt: '' }) : null;
    const fallbackArt = el('span', { class: 'theme-proposal-fallback', hidden: true });
    const tabs = [];
    const pick = view => {
      const layer = artwork(config, view);
      const asset = proposal.assets?.find(asset => asset.id === layer?.asset);
      info.textContent = sourceLine(layer, asset);
      sharper.hidden = !canEnhance(asset, proposal);
      for (const [name, control] of tabs) control.setAttribute('aria-pressed', String(name === view));
      if (image) {
        const thumb = viewThumb(view);
        stage.hidden = false;
        image.hidden = !thumb;
        fallbackArt.hidden = !!thumb;
        fallbackArt.textContent = thumb ? '' : info.textContent;
        if (!thumb) {
          image.removeAttribute('src');
          return;
        }
        image.style.objectPosition = (layer?.x ?? 50) + '% ' + (layer?.y ?? 50) + '%';
        const url = '/api/themes/media/' + thumb;
        if (image.getAttribute('src') !== url) image.src = url;
      }
    };
    if (switched) for (const [view, label] of [['home', '首页'], ['chat', '对话']]) {
      tabs.push([view, button(label, () => pick(view))]);
    }
    const stage = image ? el('div', { class: 'theme-proposal-stage' }, [
      el('button', { type: 'button', class: 'theme-proposal-preview-hit', onclick: toggle }, [
        image, fallbackArt, el('span', { class: 'theme-proposal-hover-cue' })
      ]),
      el('span', { class: 'theme-proposal-live-pill', hidden: true, text: t('正在试穿') }),
      tabs.length ? el('div', { class: 'theme-proposal-views', role: 'group', 'aria-label': t('壁纸预览') },
        tabs.map(([, control]) => control)) : null
    ]) : null;
    if (image) {
      stage.style.setProperty('--proposal-canvas', config.colors.canvas);
      const retried = new Set();
      image.onerror = async () => {
        const src = image.getAttribute('src');
        if (!src) return;
        try {
          const url = '/proposals/' + encodeURIComponent(chatId) + '/' + encodeURIComponent(item.id);
          const result = await request(url + '?repairThumbnail=1');
          if (!result.available) { expire(); return; }
          if (image.getAttribute('src') !== src) return;
          const base = src.split('?')[0];
          if (retried.has(base)) { stage.hidden = true; return; }
          retried.add(base);
          image.src = base + '?retry=1';
        } catch { if (image.getAttribute('src') === src) stage.hidden = true; }
      };
    }
    const choice = chatWallpaperChoice(config);
    choice.input.checked = wallpaperChoices.get(message.id) ?? true;
    choice.input.onchange = () => {
      if (choice.input.checked) wallpaperChoices.delete(message.id);
      else wallpaperChoices.set(message.id, false);
    };
    const status = el('p', { class: 'theme-status', role: 'status' });
    const moving = config.wallpaper.kind === 'animated' || proposal.assets?.some(asset => asset.animated);
    const tag = moving ? (config.mascot ? '含动效与挂件' : '含动效') : config.mascot ? '含挂件' : null;
    const adjustments = engine.resolve(config)?.adjustments || [];
    const opacityChanges = adjustments.filter(change => change.field === 'opacity');
    const surfaceNames = { leftRail: '左栏', rightRail: '右栏', topbar: '顶栏', homeCard: '首页卡片',
      userMessage: '我的消息', assistantMessage: '伙伴消息', composer: '输入框',
      codeBlock: '伙伴代码块', userCodeBlock: '我的代码块', welcomeTitle: '首页标题',
      welcomeLinks: '首页链接', timestamp: '对话时间戳', composerFooter: '输入区工具栏' };
    const percent = value => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value);
    const legibility = opacityChanges.length ? t('为保持文字清晰，已调整以下表面的不透明度：{changes}。', {
      changes: opacityChanges.map(({ view, surface, requested, actual }) =>
        t(view === 'home' ? '首页' : '对话') + ' · ' + t(surfaceNames[surface]) +
        ' ' + percent(requested) + ' → ' + percent(actual)).join(' / ')
    }) : adjustments.length ? t('已调整部分表面的文字颜色或阴影，以保持文字清晰。') : null;
    const limited = adjustments.filter(change => change.field === 'contrast');
    const contrastNote = limited.length ? t('部分壁纸上的文字已加阴影，对比度仍低于 4.5:1：{areas}。', {
      areas: limited.map(({ view, surface }) => t(view === 'home' ? '首页' : '对话') + ' · ' + t(surfaceNames[surface])).join(' / ')
    }) : null;
    instance.append(...[stage, el('div', { class: 'theme-proposal-body' }, [
      cardTitle(config, el('div', {}, [info, proposal.diff ? el('p', {
        class: 'theme-proposal-diff', 'data-tone': proposal.diff.enhancementUnchanged ? 'notice' : null,
        text: diffLine(proposal.diff, config)
      }) : null, legibility ? el('p', { class: 'theme-proposal-diff', text: legibility }) : null,
      contrastNote ? el('p', { class: 'theme-proposal-diff', text: contrastNote }) : null]), tag),
      choice.label,
      el('div', { class: 'theme-proposal-actions' }, [
        button('保存并应用', () => perform(async () => {
          delete status.dataset.saved;
          eligibleRun = null;
          const before = generation, checked = choice.input.checked;
          if (!await item.review(true) || !isCurrent() || before !== generation) return;
          await mutate('save', { theme: config, activate: true, sourceMessageId: message.id });
          if (before !== generation) return;
          if (hasChatBackground(config)) theme.setChatWallpaper(checked);
          close();
          status.textContent = t('已保存到「我的主题」并应用');
          status.dataset.saved = 'true';
        }, status), { primary: true }),
        button('试穿', toggle, { secondary: true, attributes: { 'data-preview-toggle': '' } }),
        button('微调', async () => {
          eligibleRun = null;
          const before = generation;
          if (await item.review(true) && isCurrent() && before === generation) open(config, null, false, message.id);
        })
      ]),
      el('div', { class: 'theme-proposal-quickbar', hidden: true }, [
        another, sharper
      ]),
      status
    ])].filter(Boolean));
    updatePreviewCard(instance, samePreview() && theme.previewing);
    pick(firstView);
    if (details.themeExpired === true || proposal.expired === true) expire();
    return instance;
  }
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
  new MutationObserver(() => { if (settings.open) void refresh().catch(() => {}); })
    .observe(settings, { attributes: true, attributeFilter: ['open'] });
  window.addEventListener('starport-language-changed', renderList);
  theme.subscribe(() => {
    markActive();
    if (!theme.previewing) {
      clearCard();
      if (settings.open && library?.revision !== theme.revision) void refresh().catch(() => {});
    }
  });
  renderList();
  void refresh().catch(() => {});
  return { card, open, replyForDisplay, syncPreview };
})();
