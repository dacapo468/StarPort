'use strict';
(() => {
  const main = document.querySelector('#main'), welcome = document.querySelector('#welcome');
  if (!main || !welcome) return;
  const layer = document.createElement('div');
  layer.id = 'theme-wallpaper-layer';
  layer.setAttribute('aria-hidden', 'true');
  main.prepend(layer);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const mobile = Boolean(document.querySelector('meta[name="starport-mobile-channel"]'));
  const media = id => '/api/themes/media/' + id;
  let current, signature, video, canvas, frame = 0, fallback = false, timestamp;
  let seed = 39293;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const points = Array.from({ length: 130 }, () => [random(), random(), random(), random()]);
  const visible = () => !document.hidden && (!welcome.hidden || document.documentElement.dataset.chatWallpaper === 'on' ||
    document.documentElement.dataset.customTheme === 'preview');
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    timestamp = undefined;
    video?.pause();
  }
  function release() {
    stop();
    if (video) {
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      video = null;
    }
    canvas = null;
    layer.replaceChildren();
  }
  function image(id) {
    const node = new Image();
    node.alt = '';
    node.src = media(id);
    layer.append(node);
  }
  function rebuild() {
    release();
    const w = current;
    if (!w || w.kind === 'none') { layer.hidden = true; return; }
    layer.hidden = false;
    if (w.kind === 'image') image(w.asset);
    else if (w.kind === 'video') {
      if (reduce.matches || mobile || fallback) image(w.poster);
      else {
        video = document.createElement('video');
        video.muted = video.defaultMuted = video.loop = video.playsInline = true;
        video.preload = 'metadata';
        video.poster = media(w.poster);
        const instance = video;
        video.onerror = () => {
          if (video !== instance) return;
          fallback = true;
          rebuild();
        };
        video.src = media(w.asset);
        layer.append(video);
      }
    } else if (!mobile) {
      canvas = document.createElement('canvas');
      layer.append(canvas);
    }
    update();
  }
  function draw(time) {
    if (!canvas || !visible()) return;
    const ratio = Math.min(1.5, devicePixelRatio || 1);
    const width = Math.round(layer.clientWidth * ratio), height = Math.round(layer.clientHeight * ratio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const context = canvas.getContext('2d');
    if (!context) return;
    const { effect, strength } = current;
    const accent = StarportTheme.config.colors.accent;
    const t = (time - (timestamp ??= time)) / 1000;
    context.clearRect(0, 0, width, height);
    if (effect === 'aurora') {
      for (let band = 0; band < 4; band++) {
        const center = height * (.36 + band * .04);
        const gradient = context.createLinearGradient(0, center - height * .2, 0, center + height * .28);
        gradient.addColorStop(0, 'transparent');
        gradient.addColorStop(.27, accent + '00');
        gradient.addColorStop(.5, accent + '80');
        gradient.addColorStop(.72, accent + '28');
        gradient.addColorStop(1, 'transparent');
        context.globalAlpha = strength * (.48 - band * .055);
        context.fillStyle = gradient;
        context.beginPath();
        for (let i = 0; i <= 40; i++) {
          const x = width * i / 40;
          const y = center + Math.sin(i / 8 + band * .45 + t * .12) * height * .12 + Math.cos(i / 5 + band) * height * .035;
          if (!i) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
        context.lineTo(width, height);
        context.lineTo(0, height);
        context.fill();
      }
    }
    context.fillStyle = accent;
    context.strokeStyle = accent;
    for (const [x, y, depth, twinkle] of points) {
      const rain = effect === 'rain-neon', snow = effect === 'snowfall', embers = effect === 'embers';
      const speed = rain ? .20 : snow ? .03 : embers ? -.026 : .003;
      const py = ((y + speed * (depth + .3) * t) % 1 + 1) % 1 * height;
      const px = x * width + (snow || embers ? Math.sin(t * .5 + y * 10) * 12 : 0);
      context.globalAlpha = strength * (.15 + depth * .54) * (rain || snow ? 1 : .65 + .35 * Math.sin(t + twinkle * 20));
      context.beginPath();
      if (rain) {
        context.moveTo(px, py);
        context.lineTo(px - 2 - 4 * depth, py + 4 + 20 * depth);
        context.stroke();
      } else {
        context.arc(px, py, (.38 + depth * (snow ? 2.2 : 1.4)) * ratio, 0, Math.PI * 2);
        context.fill();
      }
    }
  }
  function animate(time) {
    frame = 0;
    if (!visible() || reduce.matches) return;
    draw(time);
    frame = requestAnimationFrame(animate);
  }
  function update() {
    if (!visible()) { stop(); return; }
    if (canvas && reduce.matches) draw(0);
    else if (canvas && !frame) frame = requestAnimationFrame(animate);
    if (video) {
      const instance = video;
      video.play().catch(error => {
        if (video === instance && visible() && error.name !== 'AbortError') {
          fallback = true;
          rebuild();
        }
      });
    }
  }
  function change(config) {
    current = config?.wallpaper;
    const next = JSON.stringify(current);
    if (next === signature) { if (canvas && reduce.matches) draw(0); return; }
    signature = next;
    fallback = false;
    rebuild();
  }
  StarportTheme.subscribe(change);
  change(StarportTheme.config);
  const observer = new MutationObserver(update);
  observer.observe(welcome, { attributes: true, attributeFilter: ['hidden'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-chat-wallpaper', 'data-custom-theme'] });
  document.addEventListener('visibilitychange', update);
  reduce.addEventListener('change', rebuild);
  new ResizeObserver(() => { if (canvas && reduce.matches) draw(0); }).observe(layer);
  window.addEventListener('pagehide', release);
  window.addEventListener('pageshow', event => { if (event.persisted) rebuild(); });
})();
