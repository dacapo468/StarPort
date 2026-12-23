'use strict';
(() => {
  const main = document.querySelector('#main'), welcome = document.querySelector('#welcome');
  if (!main || !welcome) return;
  const shell = main.closest('.app-shell');
  const layer = document.createElement('div');
  layer.id = 'theme-wallpaper-layer';
  layer.setAttribute('aria-hidden', 'true');
  main.prepend(layer);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const engine = globalThis.StarportThemeEngine;
  const mobile = Boolean(document.querySelector('meta[name="starport-mobile-channel"]'));
  const media = id => '/api/themes/media/' + id;
  let config, current, scene, signature, video, canvas, frame = 0, fallback = false, timestamp;
  const sceneVideos = new Set();
  const focusLayers = new Map();
  const warmed = new Map();
  const sidebar = shell?.querySelector(':scope > #sidebar');
  const features = shell?.querySelector(':scope > #features');
  const drawer = matchMedia('(max-width: 650px)');
  const displayAsset = item => (reduce.matches && item.still) ||
    (engine.video(item.asset) && item.poster) || item.asset;
  let rebuildId = 0;
  function warm(id) {
    if (!warmed.has(id)) {
      if (warmed.size >= 24) warmed.delete(warmed.keys().next().value);
      const img = new Image();
      img.src = media(id);
      warmed.set(id, img.decode().then(() => [img.naturalWidth, img.naturalHeight]).catch(() => []));
    }
    return warmed.get(id);
  }
  function placeFocus() {
    if (!focusLayers.size) return;
    const bounds = layer.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const edges = mobile || drawer.matches ? [] : [sidebar, features].flatMap((rail, index) => {
      if (!rail || getComputedStyle(rail).visibility === 'hidden') return [];
      const rect = rail.getBoundingClientRect();
      const edge = (index === 0 ? rect.right : rect.left) - bounds.left;
      return rect.width && edge > 0 && edge < bounds.width ? [edge] : [];
    });
    for (const [node, item] of focusLayers) {
      const dimensions = node.videoWidth ? [node.videoWidth, node.videoHeight] :
        node.naturalWidth ? [node.naturalWidth, node.naturalHeight] : item.dimensions;
      if (!dimensions?.length) continue;
      const { position } = engine.layerPlacement(item, bounds.width, bounds.height, ...dimensions, edges);
      node.style.objectPosition = position + '% ' + item.y + '%';
      if (!node.dataset.themeFocus) requestAnimationFrame(() => { node.dataset.themeFocus = 'ready'; });
    }
  }
  let seed = 39293;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const points = Array.from({ length: 130 }, () => [random(), random(), random(), random()]);
  const backgroundEnabled = () => !welcome.hidden || document.documentElement.dataset.chatWallpaper === 'on' ||
    document.documentElement.dataset.customTheme === 'preview';
  const visible = () => !document.hidden && backgroundEnabled();
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    timestamp = undefined;
    video?.pause();
    for (const player of sceneVideos) player.pause();
  }
  function release() {
    stop();
    if (video) {
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      video = null;
    }
    for (const player of sceneVideos) {
      player.onerror = null;
      player.removeAttribute('src');
      player.load();
    }
    sceneVideos.clear();
    focusLayers.clear();
    canvas = null;
    layer.replaceChildren();
  }
  function image(id) {
    const node = new Image();
    node.alt = '';
    node.src = media(id);
    layer.append(node);
    return node;
  }
  function sceneLayer(item) {
    let node;
    const isVideo = engine.video(item.asset);
    if (reduce.matches || mobile || !isVideo) {
      node = image((reduce.matches && item.still) || (isVideo && item.poster) || item.asset);
    } else {
      node = document.createElement('video');
      node.muted = node.defaultMuted = node.loop = node.playsInline = true;
      node.preload = 'metadata';
      node.poster = media(item.poster);
      node.onerror = () => {
        if (!sceneVideos.delete(node)) return;
        const poster = new Image();
        poster.alt = '';
        poster.src = media(item.poster);
        poster.className = node.className;
        poster.dataset.layerId = item.id;
        poster.style.cssText = node.style.cssText;
        if (focusLayers.delete(node)) {
          focusLayers.set(poster, item);
          poster.addEventListener('load', placeFocus, { once: true });
        }
        node.replaceWith(poster);
        placeFocus();
      };
      sceneVideos.add(node);
      node.src = media(item.asset);
      layer.append(node);
    }
    node.className = 'theme-scene-layer';
    node.dataset.layerId = item.id;
    node.style.objectFit = item.fit;
    node.style.objectPosition = item.x + '% ' + item.y + '%';
    node.style.opacity = item.opacity;
    node.style.filter = item.blur ? 'blur(' + item.blur + 'px)' : 'none';
    node.style.mixBlendMode = item.blend || 'normal';
    if (item.focus && !mobile) {
      focusLayers.set(node, item);
      node.addEventListener(isVideo && node instanceof HTMLVideoElement ? 'loadedmetadata' : 'load', placeFocus, { once: true });
    }
  }
  function rebuild(dimensions) {
    release();
    layer.toggleAttribute('data-theme-scene', !!scene);
    if (scene) {
      layer.hidden = !scene.layers.length;
      for (const [index, item] of scene.layers.entries()) {
        sceneLayer(dimensions ? { ...item, dimensions: dimensions[index] } : item);
      }
      placeFocus();
      update();
      return;
    }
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
    for (const player of sceneVideos) player.play().catch(error => {
      if (error.name !== 'AbortError' && visible()) player.onerror?.();
    });
  }
  function refresh(force = false) {
    const view = welcome.hidden ? 'chat' : 'home';
    const nextScene = engine.sceneForView(config, view);
    const nextWallpaper = config?.wallpaper;
    const next = JSON.stringify({ scene: nextScene, wallpaper: nextScene ? undefined : nextWallpaper });
    const changed = next !== signature;
    if (shell) {
      if (nextScene?.layers.length && backgroundEnabled()) shell.dataset.themeSceneView = view;
      else delete shell.dataset.themeSceneView;
    }
    if (!changed && !force) { placeFocus(); update(); return; }
    signature = next;
    const id = ++rebuildId;
    const keepFrame = nextScene?.layers.length && (nextScene.layers.some(item => item.focus) || focusLayers.size);
    const commit = dimensions => {
      if (id !== rebuildId) return;
      scene = nextScene;
      current = nextWallpaper;
      const parent = scene && shell ? shell : main;
      if (layer.parentElement !== parent) parent.prepend(layer);
      if (changed) fallback = false;
      rebuild(dimensions);
    };
    if (keepFrame) {
      // Keep the current view's art until the next view can be positioned in one frame.
      void Promise.all(nextScene.layers.map(item => warm(displayAsset(item)))).then(commit);
    } else commit();
  }
  function change(theme) {
    config = theme;
    refresh();
  }
  StarportTheme.subscribe(change);
  change(StarportTheme.config);
  const observer = new MutationObserver(() => refresh());
  observer.observe(welcome, { attributes: true, attributeFilter: ['hidden'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-chat-wallpaper', 'data-custom-theme', 'data-sidebar'] });
  document.addEventListener('visibilitychange', update);
  reduce.addEventListener('change', () => refresh(true));
  const resize = new ResizeObserver(() => {
    if (canvas && reduce.matches) draw(0);
    placeFocus();
  });
  for (const element of [layer, sidebar, features]) if (element) resize.observe(element);
  for (const element of [shell, sidebar, features]) if (element) {
    observer.observe(element, { attributes: true, attributeFilter: ['class'] });
  }
  window.addEventListener('pagehide', () => { ++rebuildId; release(); });
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(true); });
})();
