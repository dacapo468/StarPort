let mediaLightboxDialog = null;

function ensureMediaLightboxDialog() {
  if (mediaLightboxDialog) return mediaLightboxDialog;
  mediaLightboxDialog = document.createElement('dialog');
  mediaLightboxDialog.className = 'companion-media-lightbox sp-dialog sp-dialog-standard';
  mediaLightboxDialog.addEventListener('click', e => {
    if (e.target === mediaLightboxDialog) mediaLightboxDialog.close();
  });
  mediaLightboxDialog.addEventListener('close', () => {
    mediaLightboxDialog.replaceChildren();
  });
  document.body.append(mediaLightboxDialog);
  return mediaLightboxDialog;
}

const tr = (text, values) => globalThis.StarportI18n?.t(text, values) || globalThis.t?.(text, values) || String(text).replace(/\{(\w+)\}/g, (match, key) => values?.[key] ?? match);

export function openLargePortraitPreviewModal({ src = '', title = '', subtitle = '', visitWorld } = {}) {
  if (!src) return;
  title = title || tr('立绘预览');
  const dlg = ensureMediaLightboxDialog();
  if (dlg.open) dlg.close();

  const shell = document.createElement('div');
  shell.className = 'companion-lightbox-shell';

  const head = document.createElement('header');
  head.className = 'companion-lightbox-head dialog-heading';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'companion-lightbox-titles';
  const h3 = document.createElement('h2');
  h3.textContent = title;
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
  let lightBg = false;

  const stage = document.createElement('div');
  stage.className = 'companion-lightbox-stage portrait-stage';

  const img = document.createElement('img');
  img.className = 'companion-lightbox-img';
  img.src = src;
  img.alt = title;
  img.draggable = false;

  const applyTransform = () => {
    img.style.transform = `translate(${Math.round(panX)}px, ${Math.round(panY)}px) scale(${scale.toFixed(3)})`;
    zoomResetBtn.textContent = `${Math.round(scale * 100)}%`;
  };

  const zoomOutBtn = document.createElement('button');
  zoomOutBtn.type = 'button';
  zoomOutBtn.className = 'secondary-button small-action';
  zoomOutBtn.textContent = '－';
  zoomOutBtn.title = tr('缩小');
  zoomOutBtn.onclick = () => {
    scale = Math.max(0.5, scale - 0.25);
    if (scale <= 1) { panX = 0; panY = 0; }
    applyTransform();
  };

  const zoomResetBtn = document.createElement('button');
  zoomResetBtn.type = 'button';
  zoomResetBtn.className = 'secondary-button small-action';
  zoomResetBtn.textContent = '100%';
  zoomResetBtn.title = tr('重置缩放与位置');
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
  zoomInBtn.title = tr('放大查看立绘细节');
  zoomInBtn.onclick = () => {
    scale = Math.min(4, scale + 0.35);
    applyTransform();
  };

  const bgBtn = document.createElement('button');
  bgBtn.type = 'button';
  bgBtn.className = 'secondary-button small-action';
  bgBtn.textContent = tr('浅色衬底');
  bgBtn.title = tr('切换深色 / 浅色透明棋盘衬底以检查边缘');
  bgBtn.onclick = () => {
    lightBg = !lightBg;
    stage.classList.toggle('light-backdrop', lightBg);
    bgBtn.textContent = tr(lightBg ? '深色衬底' : '浅色衬底');
  };

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'sp-btn sp-btn-icon sp-btn-ghost sp-close';
  closeBtn.setAttribute('aria-label', tr('关闭'));
  closeBtn.onclick = () => dlg.close();

  if (visitWorld) {
    const visit = document.createElement('button');
    visit.type = 'button';
    visit.className = 'secondary-button small-action portrait-visit-world';
    visit.textContent = tr('去小星球见她');
    visit.onclick = () => { dlg.close(); visitWorld(); };
    tools.append(visit);
  }
  tools.append(zoomOutBtn, zoomResetBtn, zoomInBtn, bgBtn, closeBtn);
  head.append(titleWrap, tools);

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
  hint.textContent = tr('滚轮缩放 · 拖拽平移 · 双击切换 200% 特写');

  stage.append(img, hint);
  shell.append(head, stage);
  dlg.replaceChildren(shell);
  dlg.showModal();
}

