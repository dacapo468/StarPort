'use strict';
(() => {
  const composer = document.querySelector('#composer');
  const region = composer?.closest('.composer-region');
  if (!region || document.querySelector('meta[name="starport-mobile-channel"]')) return;
  const main = document.querySelector('#main');
  const topbar = main?.querySelector('.topbar');
  const conversation = main.querySelector('#conversation');
  const anchors = [...region.querySelectorAll('#message-queue, #goal-status, #composer-seat-wait, #composer')];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const image = new Image();
  image.id = 'theme-mascot';
  image.alt = '';
  image.hidden = true;
  image.setAttribute('aria-hidden', 'true');
  let mascot, chat, activeRuns = new Set(), mood = 'idle', timer;
  const observer = new ResizeObserver(place);

  function setVisibility(visible, clearance = 0) {
    const value = clearance + 'px';
    if (image.hidden === !visible && conversation.style.getPropertyValue('--theme-mascot-clearance') === value) return;
    const atBottom = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight <= 1.5;
    image.hidden = !visible;
    conversation.style.setProperty('--theme-mascot-clearance', value);
    if (atBottom && conversation.clientHeight) conversation.scrollTo({ top: conversation.scrollHeight, behavior: 'instant' });
  }

  function place() {
    if (!mascot || innerWidth < 720 || !image.naturalWidth) return setVisibility(false);
    const box = composer.getBoundingClientRect(), local = region.getBoundingClientRect();
    const visible = anchors.map(node => node.getBoundingClientRect()).filter(rect => rect.height && rect.width);
    if (!box.width || !visible.length || !main.getClientRects().length) return setVisibility(false);
    const paddingTop = parseFloat(getComputedStyle(composer).paddingTop);
    const maxOverlap = Math.max(0, Math.min(12, paddingTop - 2));
    const baseline = Math.min(...visible.map(rect => rect.top)) + Math.min(maxOverlap, mascot.y);
    const ceiling = Math.max(main.getBoundingClientRect().top, topbar?.getBoundingClientRect().bottom || 0) + 8;
    const ratio = image.naturalWidth / image.naturalHeight;
    const width = Math.min(mascot.size.width, box.width * mascot.size.maxRatio, (baseline - ceiling) * ratio);
    if (width < 48) return setVisibility(false);
    const start = { left: box.left, center: box.left + (box.width - width) / 2, right: box.right - width }[mascot.align];
    const left = Math.max(box.left, Math.min(start + mascot.x, box.right - width));
    const height = width / ratio;
    const top = baseline - height;
    Object.assign(image.style, {
      width: width + 'px', height: height + 'px',
      left: left - local.left + 'px', top: top - local.top + 'px',
    });
    setVisibility(true, Math.ceil(Math.max(height, conversation.getBoundingClientRect().bottom - top)));
  }

  function update() {
    const id = mascot && ((reduce.matches && mascot.still) || mascot.states[mood] || mascot.states.idle);
    if (id) {
      const src = '/api/themes/media/' + id;
      if (src !== image.getAttribute('src')) {
        setVisibility(false);
        image.src = src;
      } else place();
    } else {
      setVisibility(false);
      image.removeAttribute('src');
    }
    image.dataset.mascotState = mood;
  }

  function sync(chatId, busy, ids, messages) {
    if (chat !== chatId) {
      clearTimeout(timer);
      chat = chatId;
      activeRuns.clear();
      mood = 'idle';
    }
    if (busy) {
      clearTimeout(timer);
      activeRuns = new Set(ids.filter(Boolean));
      mood = 'working';
    } else if (activeRuns.size) {
      const reply = messages?.findLast(message => message.role === 'assistant' &&
        (!message.chat_id || message.chat_id === chatId) &&
        (activeRuns.has(message.details?.workflowRun?.id) || activeRuns.has(message.details?.runId)));
      const workflow = reply?.details?.workflowRun;
      const status = activeRuns.has(workflow?.id) ? workflow.status : reply?.status;
      if (['complete', 'done', 'passed'].includes(status)) mood = 'done';
      else if (['error', 'failed', 'verify-failed', 'needs-attention'].includes(status)) mood = 'error';
      else mood = 'idle';
      if (mood !== 'idle') {
        activeRuns.clear();
        timer = setTimeout(() => { mood = 'idle'; update(); }, 3200);
      } else if (['interrupted', 'stopped', 'cancelled'].includes(status)) activeRuns.clear();
    } else if (mood === 'working') {
      mood = 'idle';
    }
    update();
  }
  globalThis.StarportThemeMascot = { get active() { return Boolean(mascot); }, sync };
  function change(theme) {
    const hadMascot = !!mascot;
    mascot = theme?.mascot;
    if (mascot && !hadMascot) {
      region.append(image);
      for (const node of [...anchors, region, main, topbar]) if (node) observer.observe(node);
      window.addEventListener('resize', place);
    } else if (!mascot && hadMascot) {
      observer.disconnect();
      window.removeEventListener('resize', place);
    }
    if (mascot && typeof syncChatBusy === 'function') syncChatBusy();
    else if (mascot || hadMascot) {
      clearTimeout(timer);
      chat = undefined;
      activeRuns.clear();
      mood = 'idle';
      update();
    }
    if (!mascot && hadMascot) image.remove();
  }
  StarportTheme.subscribe(change);
  change(StarportTheme.config);
  image.addEventListener('load', place);
  image.addEventListener('error', () => setVisibility(false));
  reduce.addEventListener('change', update);
})();
