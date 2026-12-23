import { readFile, realpath } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { browserPaths, withBrowser } from '../headless-browser.mjs';

const root = fileURLToPath(new URL('../../public/', import.meta.url));
const origin = 'https://starport-preview.invalid';
const mime = {
  '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp4': 'video/mp4', '.webm': 'video/webm'
};
const policy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";
const companions = ['Observer', 'Navigator', 'Archivist'].map(name => ({ id: name.toLowerCase(), name, provider: 'codex',
  gears: [{ id: 'default', name: 'Example model', provider: 'codex', model: 'example' }] }));
const responses = new Map([
  ['/api/workflows/state', { companions, templates: [], mounts: [], runs: [] }],
  ['/api/themes/active', { revision: 0, activeId: 'sea' }],
  ['/api/themes', { revision: 0, activeId: 'sea', local: [], workshop: [] }]
]);

export function previewRoute(page, media, staticRoot = root) {
  return async ({ url, method, headers }) => {
    if (method !== 'GET' || !url.startsWith(origin + '/')) return null;
    // Match only literal paths before URL normalization can erase a dot segment.
    const path = url.slice(origin.length).split('?')[0];
    if (!/^\/[a-zA-Z0-9/_.-]*$/.test(path) || path.split('/').some(part => part === '.' || part === '..')) return null;
    if (path === '/') return { body: page, type: 'text/html; charset=utf-8', policy };
    if (responses.has(path)) return { body: Buffer.from(JSON.stringify(responses.get(path))), type: 'application/json' };
    if (path === '/vendor/purify.min.js' && staticRoot === root) {
      return { body: await readFile(new URL('../../node_modules/dompurify/dist/purify.min.js', import.meta.url)), type: mime['.js'] };
    }
    const item = /^\/api\/themes\/media\/([a-f0-9]{64}\.(?:svg|png|webp|mp4|webm))$/.exec(path);
    if (item) {
      const body = media.get(item[1]);
      if (!body) return null;
      const type = mime[extname(path)];
      const range = Object.entries(headers || {}).find(([key]) => key.toLowerCase() === 'range')?.[1];
      if (!range) return { body, type };
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = match ? Number(match[1]) : body.length;
      const end = match?.[2] ? Math.min(body.length - 1, Number(match[2])) : body.length - 1;
      if (start > end || start >= body.length) return { body: Buffer.alloc(0), type, code: 416, range: 'bytes */' + body.length };
      return { body: body.subarray(start, end + 1), type, code: 206, range: 'bytes ' + start + '-' + end + '/' + body.length };
    }
    if (path.startsWith('/api/') || path.split('/').some(part => part.startsWith('.')) ||
        !mime[extname(path)] || /\.(?:webm|mp4)$/i.test(path)) return null;
    try {
      const file = await realpath(join(staticRoot, path.slice(1)));
      const location = relative(staticRoot, file);
      if (!location || location.startsWith('..' + sep) || location === '..' || location.includes(':')) return null;
      return { body: await readFile(file), type: mime[extname(path)] };
    } catch { return null; }
  };
}

export async function installPreviewNetwork(call, on, route) {
  on('Fetch.requestPaused', async ({ requestId, request }) => {
    const file = await route(request);
    if (!file) return call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    const headers = { 'Content-Type': file.type, 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin' };
    if (file.policy) headers['Content-Security-Policy'] = file.policy;
    if (file.range) headers['Content-Range'] = file.range;
    return call('Fetch.fulfillRequest', { requestId, responseCode: file.code || 200,
      responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })), body: file.body.toString('base64') });
  });
  await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
}

// The real workbench renders fixed example records with its production layouts, message
// renderer and theme controllers. Its startup, event stream and workspace bootstrap are omitted.
async function fixture(theme, chat, closed) {
  const root = document.documentElement;
  const shell = document.querySelector('.app-shell');
  root.dataset.sidebar = closed ? 'collapsed' : 'expanded';
  shell.classList.toggle('features-closed', closed);
  const phone = matchMedia('(max-width: 650px)').matches;
  document.querySelector('#sidebar').classList.toggle('open', !closed && phone && !chat);
  const features = document.querySelector('#features');
  features.classList.toggle('closed', closed);
  features.classList.toggle('open', !closed && (phone ? chat : matchMedia('(max-width: 950px)').matches));
  const created = '2025-05-18T18:42:00.000Z';
  const provider = { id: 'codex', name: 'Example', label: 'Example', installed: true, loggedIn: true, fields: [] };
  const sample = { id: 'example', title: 'Harbor observation', provider: 'codex', options: {}, created };
  Object.assign(state, { loaded: true, providers: [provider], chats: [sample], chat: chat ? sample : null, selected: 'codex', options: {} });
  state.messages = chat ? [
    { id: 'sample-a', role: 'user', provider: 'codex', created, status: 'complete',
      content: 'Could you summarize the evening conditions at the harbor?', details: {} },
    { id: 'sample-b', role: 'assistant', provider: 'codex', created, status: 'complete',
      content: 'The wind weakened around sunset, leaving two low, parallel swells. A narrow strip of clear sky remained over the west breakwater.\n\nKeep the next observation at the same position so the two readings can be compared.\n\n~~~text\n18:42   SE wind       2.4 m/s\n18:50   Swell height  0.6 m\n~~~',
      details: { replyAuthor: { name: 'Harbor Observer' } } }
  ] : [];
  await StarportWorkflows.load();
  renderView();
  document.querySelector('#welcome').hidden = chat;
  renderWelcome();
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  document.querySelector('#composer-provider').textContent = 'Example model';
  globalThis.StarportTheme.preview(theme);
}

function readView(theme) {
  const scene = document.querySelector('#theme-wallpaper-layer');
  const edges = ['#sidebar', '#features'].flatMap((sel, index) => {
    const el = document.querySelector(sel), r = el.getBoundingClientRect();
    const x = index ? r.left : r.right;
    return r.width && x > 0 && x < innerWidth && getComputedStyle(el).visibility !== 'hidden' ? [{ x, top: r.top, bottom: r.bottom }] : [];
  });
  const view = document.querySelector('#welcome').hidden ? 'chat' : 'home';
  const focus = (StarportThemeEngine.sceneForView(theme, view)?.layers || []).filter(row => row.focus).map(row => {
    const el = [...scene.children].find(node => node.dataset.layerId === row.id);
    const rect = el?.getBoundingClientRect();
    const w = el?.videoWidth || el?.naturalWidth, h = el?.videoHeight || el?.naturalHeight;
    if (!w || !h || !rect?.width) return { layer: row.id, unavailable: true };
    const scale = row.fit === 'none' ? 1 : Math[row.fit === 'cover' ? 'max' : 'min'](rect.width / w, rect.height / h);
    const width = w * scale, height = h * scale;
    const [x, y] = getComputedStyle(el).objectPosition.split(' ').map(parseFloat);
    const left = rect.left + (rect.width - width) * x / 100 + width * row.focus.x / 100;
    const top = rect.top + (rect.height - height) * y / 100 + height * row.focus.y / 100;
    const right = left + width * row.focus.width / 100, bottom = top + height * row.focus.height / 100;
    return { layer: row.id, cut: edges.some(edge => edge.x > left + 0.5 && edge.x < right - 0.5 && edge.top < bottom && edge.bottom > top) };
  });
  const selectors = { leftRail: '#sidebar', rightRail: '#features', topbar: '.topbar', homeCard: '.welcome-companion-card',
    userMessage: '#messages .message.user .message-body', assistantMessage: '#messages .message:not(.user)',
    codeBlock: '#messages pre', composer: '#composer' };
  const styles = Object.fromEntries(Object.entries(selectors).flatMap(([key, value]) => {
    const node = document.querySelector(value);
    if (!node?.getClientRects().length || getComputedStyle(node).visibility === 'hidden') return [];
    const { color, backgroundColor, borderRadius, backdropFilter } = getComputedStyle(node);
    return [[key, { color, backgroundColor, borderRadius, backdropFilter }]];
  }));
  return { focus, styles, mediaErrors: [...scene.children].filter(node => node instanceof HTMLImageElement &&
    (!node.complete || !node.naturalWidth) || node instanceof HTMLVideoElement && !node.videoWidth)
    .map(node => node.dataset.layerId || 'wallpaper'), hasToken: !!document.querySelector('meta[name=hub-token]')?.content };
}

export async function renderThemePreview(theme, media, viewport, signal, { browsers = browserPaths, capture = true } = {}) {
  const executables = browsers();
  if (!executables.length) return null;
  const html = (await readFile(join(root, 'index.html'), 'utf8')).replace('__HUB_TOKEN__', '')
    .replace(/<script\b[^>]*src="\/(?:app-start|boot-guard|window-profile)\.js"[^>]*><\/script>/g, '');
  const route = previewRoute(Buffer.from(html), media);
  const width = Math.round(viewport.cssW), height = Math.round(viewport.cssH);
  const scale = Math.min(viewport.dpr, 1600 / Math.max(width, height));
  let lastError;
  for (const exe of executables) {
    try {
      return await withBrowser(exe, signal, async (call, on) => {
        await installPreviewNetwork(call, on, route);
        const run = async (fn, ...params) => {
          const result = await call('Runtime.evaluate', { expression: '(' + fn + ')(...'+JSON.stringify(params)+')', awaitPromise: true, returnByValue: true });
          if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || '预览页面渲染失败');
          return result.result.value;
        };
        await call('Emulation.setDeviceMetricsOverride', { width: Math.max(1, width), height: Math.max(1, height), deviceScaleFactor: scale, mobile: false });
        await call('Page.navigate', { url: origin + '/' });
        while (!await run(() => document.readyState === 'complete' && typeof renderView === 'function')) await pause(30, undefined, { signal });
        const views = [];
        for (const [name, chat, closed] of [['home-open', false, false], ['chat-open', true, false],
          ['chat-closed', true, true], ['home-closed', false, true]]) {
          await run(fixture, theme, chat, closed);
          await run(async () => {
            await document.fonts.ready;
            await new Promise(resolve => setTimeout(resolve, 300));
            const media = [...document.querySelectorAll('#theme-wallpaper-layer img, #theme-wallpaper-layer video')];
            await Promise.race([Promise.all(media.map(el => el.decode?.().catch(() => {}) ||
              (el.readyState >= 2 ? null : new Promise(ok => el.addEventListener('loadeddata', ok, { once: true }))))),
            new Promise(resolve => setTimeout(resolve, 1500))]);
          });
          const info = await run(readView, theme);
          let image;
          if (capture) {
            const { data } = await call('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: true,
              clip: { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height), scale: 1 } });
            image = Buffer.from(data, 'base64');
          }
          views.push({ name, ...info, screenshotDpr: scale, image });
        }
        return views;
      }, { prefix: 'starport-theme-preview-', args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server',
        '--disable-component-update', '--disable-sync', '--disable-default-apps'] });
    } catch (error) {
      signal.throwIfAborted();
      lastError = error;
    }
  }
  throw lastError;
}
