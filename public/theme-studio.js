'use strict';
globalThis.StarportThemeStudio = (() => {
  const host = document.querySelector('#my-themes');
  const theme = globalThis.StarportTheme;
  const engine = globalThis.StarportThemeEngine;
  if (!host || !engine || document.querySelector('meta[name="starport-mobile-channel"]')) return;
  const settings = document.querySelector('#settings-dialog');
  const panel = document.querySelector('#theme-studio');
  const token = () => document.querySelector('meta[name="hub-token"]')?.content;
  const fileAccept = 'image/png,image/jpeg,image/webp';
  let library, draft, sourceId, previous, history = [], previewCard, busy = false, generation = 0;
  let status, saveButton, fields, palette, opener, pendingVideo, wallpaperChoice;
  const wallpaperChoices = new Map();
  function chatWallpaperChoice(config) {
    const input = el('input', { type: 'checkbox' });
    input.checked = true;
    const label = el('label', { class: 'theme-wallpaper-choice', hidden: config.wallpaper.kind === 'none' }, [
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
  function clearCard() {
    previewCard = null;
    for (const card of document.querySelectorAll('[data-theme-proposal]')) {
      const control = card.querySelector('[data-preview-toggle]');
      if (control) { control.textContent = t('试穿'); control.setAttribute('aria-pressed', 'false'); }
    }
  }
  function renderList() {
    const current = document.activeElement?.dataset.customThemeControl;
    const rows = [];
    for (const [id, config] of Object.entries({ ...library?.local, ...library?.installed })) {
      const installed = id.startsWith('workshop-');
      const active = theme.activeId === id;
      rows.push(el('li', { class: 'my-theme-row' }, [
        swatches(config), el('strong', { text: config.name }),
        el('span', { class: 'my-theme-actions' }, [
          button(active ? '使用中' : '应用', () => perform(() => mutate('activate', { id }), listStatus), {
            attributes: { disabled: active, 'data-custom-theme-control': id + '-activate' }
          }),
          button(installed ? '复制并编辑' : '编辑', () => open(config, installed ? null : id), {
            attributes: { 'data-custom-theme-control': id + '-edit' }
          }),
          button('导出', () => perform(() => download({ id }), listStatus)),
          installed ? null : button('删除', () => {
            if (window.confirm(t('删除此主题？'))) void perform(() => mutate('delete', { id }), listStatus);
          })
        ])
      ]));
    }
    host.replaceChildren(
      el('div', { class: 'my-theme-heading' }, [
        el('h3', { text: t('我的主题') }),
        button('新建', () => { const config = theme.config || sample(theme.theme === 'light' ? 2 : 0); open({ ...config, name: t('未命名主题') }); }, { secondary: true }),
        button('导入', () => chooseFile('.zip', file => perform(async () => {
          const next = await request('/import?revision=' + (library?.revision ?? theme.revision), { method: 'POST', file });
          applyLibrary(next);
        }, listStatus))),
        button('聊天创作', () => {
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
        })
      ]),
      el('h4', { class: 'my-theme-samples-heading', text: t('从示例开始') }),
      el('p', { class: 'my-theme-samples-note', text: t('选一个示例试编，保存后会加入我的主题。') }),
      el('div', { class: 'my-theme-samples' }, [0, 1, 2].map(index => {
        const config = sample(index);
        return el('button', { type: 'button', class: 'my-theme-sample', onclick: () => open(sample(index)) },
          [swatches(config), el('span', { text: config.name })]);
      })),
      el('ul', { class: 'my-theme-list' }, rows),
      listStatus
    );
    if (current) host.querySelector('[data-custom-theme-control="' + CSS.escape(current) + '"]')?.focus();
  }
  function remember() {
    history.push(structuredClone(draft));
    if (history.length > 40) history.shift();
  }
  function setDraft(next, render = false, track = true) {
    if (track) remember();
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
    wallpaperChoice.label.hidden = w.kind === 'none';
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
      w.kind === 'none' ? null : el('div', { class: 'theme-ranges' }, [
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
      select('壁纸', w.effect || w.kind, { none: '纯色', ...(w.kind === 'image' ? { image: '静态图' } :
        w.kind === 'video' ? { video: '循环视频' } : {}), ...Object.fromEntries(engine.effects.map(id => [id, labels[id]])) }, value => {
        if (value === w.kind || value === w.effect) return;
        setDraft({ ...draft, wallpaper: value === 'none' ? { kind: 'none' } : { kind: 'animated', effect: value, strength: .65, ...geometry } }, true);
      }),
      w.kind === 'animated' ? range('动效强度', w.strength, .1, 1, .05, (value, track) => changeWall('strength', value, track)) : null,
      el('div', { class: 'theme-studio-actions' }, [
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
  function open(config, id = null) {
    opener = document.activeElement;
    if (settings.open) settings.close();
    generation++;
    sourceId = id;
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
      const checked = wallpaperChoice.input.checked;
      await mutate('save', { id: copy ? null : sourceId, theme: valid, activate: !copy });
      if (before !== generation) return;
      if (copy) status.textContent = t('已另存');
      else {
        if (valid.wallpaper.kind !== 'none') theme.setChatWallpaper(checked);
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
  function syncPreview(chatId, root) {
    if (!previewCard) return;
    if (previewCard.chatId === chatId &&
        root.querySelector('[data-theme-proposal="' + CSS.escape(previewCard.messageId) + '"]')) return;
    generation++;
    clearCard();
    theme.cancel();
  }
  function card(message, chatId) {
    const proposal = message.details?.themeProposal;
    if (message.role !== 'assistant' || message.status !== 'complete' ||
        proposal?.assistantMessageId !== message.id || proposal.runId !== message.details.runId || !proposal.userMessageId) return null;
    const config = engine.validate(proposal.theme);
    if (!config) return null;
    const pressed = previewCard?.chatId === chatId && previewCard.messageId === message.id && theme.previewing;
    const choice = chatWallpaperChoice(config);
    choice.input.checked = wallpaperChoices.get(message.id) ?? true;
    choice.input.onchange = () => {
      if (choice.input.checked) wallpaperChoices.delete(message.id);
      else wallpaperChoices.set(message.id, false);
    };
    const error = el('p', { class: 'theme-status', role: 'status' });
    const instance = el('section', { class: 'theme-proposal sp-card', 'data-theme-proposal': message.id }, [
      el('div', { class: 'my-theme-heading' }, [swatches(config), el('strong', { text: config.name })]),
      el('div', { class: 'theme-studio-actions' }, [
        button(pressed ? '撤销试穿' : '试穿', event => {
          if (!panel.hidden) close();
          generation++;
          if (previewCard?.chatId === chatId && previewCard.messageId === message.id) { theme.cancel(); clearCard(); }
          else {
            clearCard();
            theme.preview(config);
            previewCard = { chatId, messageId: message.id };
            event.target.textContent = t('撤销试穿');
            event.target.setAttribute('aria-pressed', 'true');
          }
        }, { attributes: { 'data-preview-toggle': '', 'aria-pressed': String(pressed) } }),
        button('微调', () => open(config)),
        choice.label,
        button('保存并应用', () => perform(async () => {
          const before = generation, checked = choice.input.checked;
          await mutate('save', { theme: config, activate: true });
          if (before !== generation) return;
          if (config.wallpaper.kind !== 'none') theme.setChatWallpaper(checked);
          close();
        }, error), { primary: true })
      ]),
      error
    ]);
    return instance;
  }
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
  new MutationObserver(() => { if (settings.open) void refresh().catch(() => {}); })
    .observe(settings, { attributes: true, attributeFilter: ['open'] });
  window.addEventListener('starport-language-changed', renderList);
  theme.subscribe(() => {
    if (!theme.previewing) {
      clearCard();
      if (settings.open && library?.revision !== theme.revision) void refresh().catch(() => {});
    }
  });
  renderList();
  void refresh().catch(() => {});
  return { card, open, syncPreview };
})();
