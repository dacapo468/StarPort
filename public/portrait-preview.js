let mediaLightboxDialog = null;
let translateViewer;
let disposeViewer;

function ensureMediaLightboxDialog() {
  if (mediaLightboxDialog) return mediaLightboxDialog;
  mediaLightboxDialog = document.createElement('dialog');
  mediaLightboxDialog.className = 'companion-media-lightbox sp-dialog sp-dialog-standard';
  window.addEventListener('starport-language-changed', () => translateViewer?.());
  globalThis.StarportTheme?.subscribe(() => translateViewer?.());
  mediaLightboxDialog.addEventListener('click', e => {
    if (e.target === mediaLightboxDialog) mediaLightboxDialog.close();
  });
  mediaLightboxDialog.addEventListener('close', () => {
    if (!mediaLightboxDialog.open) {
      disposeViewer?.();
      disposeViewer = null;
      mediaLightboxDialog.onkeydown = null;
      translateViewer = null;
      mediaLightboxDialog.replaceChildren();
    }
  });
  document.body.append(mediaLightboxDialog);
  return mediaLightboxDialog;
}

const tr = (text, values) => globalThis.StarportI18n?.t(text, values) || globalThis.t?.(text, values) || String(text).replace(/\{(\w+)\}/g, (match, key) => values?.[key] ?? match);

// The saved name is only a label in the companion's gallery, so an image must not be refused
// because of characters in its file name or an extension that does not match its content.
async function readPortraitUpload(file) {
  if (file.size > 24 * 1024 * 1024) throw new Error(tr('立绘图片超过 24 MB 上限'));
  const head = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  const type = head.startsWith('\x89PNG') ? 'png' : head.startsWith('\xff\xd8\xff') ? 'jpg'
    : head.startsWith('GIF8') ? 'gif' : head.startsWith('RIFF') && head.endsWith('WEBP') ? 'webp' : '';
  if (!type) throw new Error(tr('不是有效的 PNG / JPG / WEBP / GIF 图片文件'));
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(tr('读取立绘图片失败')));
    reader.readAsDataURL(file);
  });
  const image = new Image();
  image.src = data;
  await image.decode().catch(() => { throw new Error(tr('读取立绘图片失败')); });
  const label = file.name.replace(/\.[^.]*$/, '').replace(/[^\w.\-\u4e00-\u9fa5 ()]/g, '')
    .replace(/\.{2,}/g, '.').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100);
  return { name: (label || tr('自定义立绘')) + '.' + type, data };
}

export function openLargePortraitPreviewModal({ src = '', title = '', companionName = '', subtitle = '', visitWorld,
  gallery, readGallery, saveSelection, uploadPortrait, deleteUpload, removePortrait, portrait } = {}) {
  if (!src && !gallery?.items.length && !portrait?.packageId) return;
  const dlg = ensureMediaLightboxDialog();
  disposeViewer?.();
  if (dlg.open) dlg.close();
  dlg.onkeydown = null;
  const workshop = globalThis.StarportWorkshopPortrait;
  const previewViewer = workshop?.viewer();
  const local = workshop?.local() ?? true;
  let syncGallery;
  disposeViewer = () => {
    previewViewer?.reset();
    if (syncGallery) window.removeEventListener('starport-portrait-gallery-changed', syncGallery);
  };

  const shell = document.createElement('div');
  shell.className = 'companion-lightbox-shell';

  const head = document.createElement('header');
  head.className = 'companion-lightbox-head dialog-heading';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'companion-lightbox-titles';
  const h3 = document.createElement('h2');
  titleWrap.append(h3);
  if (subtitle) {
    const sub = document.createElement('span');
    sub.textContent = subtitle;
    titleWrap.append(sub);
  }

  const tools = document.createElement('div');
  tools.className = 'companion-lightbox-tools';

  let scale = 1;
  let panX = 0;
  let panY = 0;

  const stage = document.createElement('div');
  stage.className = 'companion-lightbox-stage portrait-stage';

  const img = document.createElement('img');
  img.className = 'companion-lightbox-img';
  if (src) img.src = src;
  img.alt = companionName || title || tr('立绘预览');
  img.draggable = false;

  const applyTransform = () => {
    img.style.transform = `translate(${Math.round(panX)}px, ${Math.round(panY)}px) scale(${scale.toFixed(3)})`;
    zoomResetBtn.textContent = `${Math.round(scale * 100)}%`;
  };

  const zoomOutBtn = document.createElement('button');
  zoomOutBtn.type = 'button';
  zoomOutBtn.className = 'secondary-button small-action';
  zoomOutBtn.textContent = '－';
  zoomOutBtn.onclick = () => {
    scale = Math.max(0.5, scale - 0.25);
    if (scale <= 1) { panX = 0; panY = 0; }
    applyTransform();
  };

  const zoomResetBtn = document.createElement('button');
  zoomResetBtn.type = 'button';
  zoomResetBtn.className = 'secondary-button small-action';
  zoomResetBtn.textContent = '100%';
  zoomResetBtn.onclick = () => {
    scale = 1;
    panX = 0;
    panY = 0;
    applyTransform();
  };

  const zoomInBtn = document.createElement('button');
  zoomInBtn.type = 'button';
  zoomInBtn.className = 'secondary-button small-action';
  zoomInBtn.textContent = '＋';
  zoomInBtn.onclick = () => {
    scale = Math.min(4, scale + 0.35);
    applyTransform();
  };

  const bgBtn = document.createElement('button');
  bgBtn.type = 'button';
  bgBtn.className = 'secondary-button small-action';
  bgBtn.classList.add('portrait-backdrop-toggle');
  const backdropLabel = document.createElement('span');
  bgBtn.append(backdropLabel);
  const updateBackdrop = () => {
    const contrast = stage.classList.contains('contrast-backdrop');
    const lightBg = (document.documentElement.dataset.theme === 'light') !== contrast;
    backdropLabel.textContent = tr(lightBg ? '深色衬底' : '浅色衬底');
    bgBtn.setAttribute('aria-label', backdropLabel.textContent);
    bgBtn.title = backdropLabel.textContent;
  };
  bgBtn.onclick = () => {
    stage.classList.toggle('contrast-backdrop');
    updateBackdrop();
  };

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'sp-btn sp-btn-icon sp-btn-ghost sp-close';
  closeBtn.onclick = () => dlg.close();

  const visit = document.createElement('button');
  const visitLabel = document.createElement('span');
  if (visitWorld) {
    visit.type = 'button';
    visit.className = 'secondary-button small-action portrait-visit-world';
    const planet = document.querySelector('#theme-cover-button svg');
    if (planet) visit.append(planet.cloneNode(true));
    visit.append(visitLabel);
    visit.onclick = () => { dlg.close(); visitWorld(); };
    tools.append(visit);
  }
  tools.append(zoomOutBtn, zoomResetBtn, zoomInBtn, bgBtn);
  head.append(titleWrap, tools, closeBtn);

  let dragging = false;
  let lx = 0;
  let ly = 0;
  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    dragging = true;
    lx = e.clientX;
    ly = e.clientY;
    stage.setPointerCapture?.(e.pointerId);
  });
  stage.addEventListener('pointermove', e => {
    if (!dragging) return;
    panX += e.clientX - lx;
    panY += e.clientY - ly;
    lx = e.clientX;
    ly = e.clientY;
    applyTransform();
  });
  const stopDrag = e => {
    dragging = false;
    try { stage.releasePointerCapture?.(e.pointerId); } catch {}
  };
  stage.addEventListener('pointerup', stopDrag);
  stage.addEventListener('pointercancel', stopDrag);
  stage.addEventListener(
    'wheel',
    e => {
      e.preventDefault();
      scale = Math.max(0.5, Math.min(4.5, scale - Math.sign(e.deltaY) * 0.2));
      if (scale <= 1) { panX = 0; panY = 0; }
      applyTransform();
    },
    { passive: false }
  );
  stage.addEventListener('dblclick', () => {
    scale = scale > 1.05 ? 1 : 2;
    panX = 0;
    panY = 0;
    applyTransform();
  });

  const hint = document.createElement('span');
  hint.className = 'companion-preview-badge';
  let translateGallery;
  translateViewer = () => {
    h3.textContent = companionName ? companionName + ' · ' + tr('立绘预览') : title || tr('立绘预览');
    dlg.setAttribute('aria-label', h3.textContent);
    zoomOutBtn.title = tr('缩小');
    zoomOutBtn.setAttribute('aria-label', zoomOutBtn.title);
    zoomResetBtn.title = tr('重置缩放与位置');
    zoomInBtn.title = tr('放大查看立绘细节');
    zoomInBtn.setAttribute('aria-label', zoomInBtn.title);
    closeBtn.setAttribute('aria-label', tr('关闭'));
    visit.title = visitLabel.textContent = tr('去小星球见她');
    visit.setAttribute('aria-label', visit.title);
    hint.textContent = tr('滚轮缩放 · 拖拽平移 · 双击切换 200% 特写');
    updateBackdrop();
    translateGallery?.();
  };
  translateViewer();

  const placeholder = document.createElement('span');
  placeholder.className = 'companion-preview-placeholder';
  placeholder.setAttribute('role', 'status');
  placeholder.hidden = Boolean(src);
  img.onerror = () => {
    img.hidden = true;
    hint.hidden = true;
    placeholder.hidden = false;
    placeholder.textContent = tr('立绘预览读取失败');
  };
  stage.append(img, hint, placeholder);
  shell.append(head, stage);
  const room = globalThis.StarportAgentsRoom;
  const previewStatus = document.createElement('span');
  previewStatus.className = 'companion-gallery-status companion-preview-status';
  previewStatus.setAttribute('role', 'status');
  previewStatus.hidden = true;
  if (gallery?.items.length && saveSelection && room) {
    const footer = document.createElement('footer');
    footer.className = 'companion-gallery-footer';
    const caption = document.createElement('div');
    caption.className = 'companion-gallery-caption';
    caption.setAttribute('aria-live', 'polite');
    const controls = document.createElement('div');
    controls.className = 'companion-gallery-controls';
    const actions = document.createElement('div');
    actions.className = 'companion-gallery-actions';
    const status = document.createElement('span');
    status.className = 'companion-gallery-status';
    status.setAttribute('role', 'status');
    const { el, icon } = globalThis.StarportUI;
    let selected = gallery.current;
    let saving = false;
    let thumbnails;

    function updatePhoto(reveal = false) {
      const item = gallery.items.find(item => item.id === selected);
      const source = item?.src || item?.preview;
      if (source) img.src = source;
      else img.removeAttribute('src');
      img.hidden = hint.hidden = !source;
      placeholder.hidden = Boolean(source);
      placeholder.textContent = tr(item?.downloadable ? '立绘待下载' : '立绘预览读取失败');
      scale = 1;
      panX = panY = 0;
      applyTransform();
      img.alt = item ? room.portraitName(item) : h3.textContent;
      caption.replaceChildren(el('span', { text: item ? room.portraitName(item) : tr('头像或名称') }));
      const credit = room.portraitCredit(item);
      if (credit) caption.append(credit);
      thumbnails.select(selected, reveal);
      updateActions();
      previewViewer?.show(item, img, previewStatus, () => {
        img.hidden = hint.hidden = false;
        placeholder.hidden = true;
      });
    }

    function preview(id, reveal = false) {
      if (saving) return;
      selected = id;
      status.textContent = '';
      updatePhoto(reveal);
    }

    function step(direction) {
      const count = gallery.items.length;
      const index = gallery.items.findIndex(item => item.id === selected);
      const next = index < 0 ? (direction === 1 ? 0 : count - 1) : (index + count + direction) % count;
      preview(gallery.items[next].id, true);
    }

    async function save(selection, { remove = false, file, discard } = {}) {
      saving = true;
      removing = remove;
      status.textContent = '';
      updateActions();
      try {
        const item = gallery.items.find(item => item.id === selection);
        if (remove) {
          previewViewer?.reset();
          await removePortrait(item.packageId);
          gallery = readGallery() || gallery;
        } else if (file) {
          gallery = await uploadPortrait(await readPortraitUpload(file));
        } else if (discard) {
          gallery = await deleteUpload(discard) || gallery;
        } else {
          gallery = await saveSelection(selection, item);
        }
        if (!discard || !gallery.items.some(item => item.id === selected)) selected = gallery.current;
        if (dlg.open && shell.isConnected) {
          drawThumbnails();
          updatePhoto(true);
        }
      } catch (error) {
        status.textContent = tr(error.message);
        if (remove && dlg.open && shell.isConnected) {
          gallery = readGallery() || gallery;
          drawThumbnails();
          updatePhoto();
        }
      } finally {
        saving = false;
        updateActions();
      }
    }

    const back = el('button', { type: 'button', class: 'sp-btn sp-btn-icon sp-btn-ghost',
      'aria-label': tr('上一张立绘'), onclick: () => step(-1) }, [icon('chevron')]);
    const next = el('button', { type: 'button', class: 'sp-btn sp-btn-icon sp-btn-ghost',
      'aria-label': tr('下一张立绘'), onclick: () => step(1) }, [icon('chevron')]);
    const restore = el('button', { type: 'button', class: 'room-text-action', text: tr('恢复默认'),
      onclick: () => save(null) });
    const set = el('button', { type: 'button', class: 'primary-button small-action',
      onclick: () => save(selected) });
    const remove = el('button', { type: 'button', class: 'room-text-action',
      onclick: () => save(selected, { remove: true }) });
    const uploadInput = el('input', { type: 'file', accept: 'image/png,image/webp,image/jpeg,image/gif', hidden: true });
    uploadInput.onchange = () => {
      const file = uploadInput.files[0];
      uploadInput.value = '';
      if (file && !saving) save(selected, { file });
    };
    const upload = el('button', { type: 'button', class: 'room-text-action companion-gallery-upload',
      text: tr('上传立绘图片…'), onclick: () => uploadInput.click() });
    upload.hidden = !local || !uploadPortrait;
    let removing = false;
    function updateActions() {
      restore.hidden = !local || (!gallery.explicit && gallery.current === gallery.recommended);
      restore.disabled = saving;
      const item = gallery.items.find(item => item.id === selected);
      const download = !item?.src && item?.downloadable;
      const current = item?.src && selected === gallery.current;
      const busy = item?.removing || item?.status === 'downloading' || workshop?.busy(item?.packageId);
      set.hidden = !local;
      set.disabled = saving || busy || !item || (!download && (!item.src || current));
      set.textContent = saving && download ? tr('正在下载立绘') : download ? workshop?.downloadLabel(item.bytes) || tr('下载并设为立绘')
        : tr(current ? '当前立绘' : '设为立绘');
      remove.hidden = !local || !removePortrait || !item?.removable;
      remove.disabled = saving || busy;
      remove.textContent = tr(saving && removing ? '正在卸载…' : '移除本地文件');
      upload.disabled = saving;
      if (!saving) removing = false;
      back.disabled = next.disabled = saving || gallery.items.length < 2;
      back.hidden = next.hidden = gallery.items.length < 2;
    }

    function drawThumbnails() {
      thumbnails = room.portraitThumbnails(gallery.items, id => preview(id),
        local && deleteUpload ? item => { if (!saving) save(selected, { discard: item }); } : undefined);
      controls.replaceChildren(back, thumbnails.node, next);
    }
    translateGallery = () => {
      back.setAttribute('aria-label', tr('上一张立绘'));
      next.setAttribute('aria-label', tr('下一张立绘'));
      restore.textContent = tr('恢复默认');
      upload.textContent = tr('上传立绘图片…');
      drawThumbnails();
      updatePhoto(true);
    };
    dlg.onkeydown = event => {
      if (event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      step(event.key === 'ArrowLeft' ? -1 : 1);
    };
    syncGallery = () => {
      const snapshot = readGallery?.();
      if (!snapshot?.items.length) return;
      const before = gallery.items.find(item => item.id === selected);
      gallery = snapshot;
      const after = gallery.items.find(item => item.id === selected);
      if (before?.installed && !after?.installed) workshop?.suppressPreview(before.packageId);
      if (!after || (before?.installed && !after.installed)) selected = gallery.current;
      if (saving) return;
      drawThumbnails();
      updatePhoto();
    };
    window.addEventListener('starport-portrait-gallery-changed', syncGallery);
    actions.append(status, restore, remove, upload, set, uploadInput);
    footer.append(caption, controls, previewStatus, actions);
    shell.append(footer);
    drawThumbnails();
    updatePhoto();
    requestAnimationFrame(() => { if (shell.isConnected) thumbnails.select(selected, true); });
  } else if (portrait && room) {
    const credit = room.portraitCredit(portrait);
    if (credit) {
      const caption = document.createElement('div');
      caption.className = 'companion-gallery-caption';
      caption.append(credit);
      translateGallery = () => caption.replaceChildren(room.portraitCredit(portrait));
      shell.append(caption);
    }
    shell.append(previewStatus);
    previewViewer?.show(portrait, img, previewStatus, () => {
      img.hidden = hint.hidden = false;
      placeholder.hidden = true;
    });
  }
  dlg.replaceChildren(shell);
  dlg.showModal();
}

