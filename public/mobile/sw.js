'use strict';

const CACHE = 'starport-mobile-shell-v16';
const SHELL = ['/', '/mobile/app.js', '/mobile/invitation.js', '/mobile/composer.js', '/mobile/style.css',
  '/mobile/icon.svg', '/mobile/icon-180.png', '/mobile/icon-192.png', '/mobile/icon-512.png', '/mobile/icon-maskable-512.png',
  '/manifest.webmanifest', '/manifest.en.webmanifest', '/vendor/marked.min.js', '/vendor/purify.min.js'];
let saving;

function saveShell(response) {
  // Publish the offline document only when its referenced assets are available at their exact URLs.
  if (saving) return saving;
  saving = (async () => {
    const cache = await caches.open(CACHE);
    const html = await response.clone().text();
    const previous = await cache.match('/');
    if (previous && html === await previous.text()) return;
    const files = new Map(SHELL.slice(1).map(path => [path, path]));
    for (const [, path, version] of html.matchAll(/(?:src|href)="(\/[^"?]+)\?v=([a-f0-9]{16})"/g)) {
      if (files.has(path)) files.set(path, path + '?v=' + version);
    }
    const assets = await Promise.all([...files.values()].map(async url => {
      const asset = await fetch(url, { cache: 'reload' });
      if (!asset.ok || (url.includes('?') && !asset.headers.get('Cache-Control')?.includes('immutable'))) {
        throw new Error('Shell asset changed during download: ' + url);
      }
      return [url, asset];
    }));
    await Promise.all(assets.map(([url, asset]) => cache.put(url, asset)));
    await cache.put('/', response);
    const retained = new Set(['/', ...files.values()].map(path => new URL(path, self.location.origin).href));
    await Promise.all((await cache.keys()).filter(request => !retained.has(request.url)).map(request => cache.delete(request)));
  })().finally(() => { saving = null; });
  return saving;
}

self.addEventListener('install', event => {
  event.waitUntil(fetch('/', { cache: 'reload' }).then(response => {
    if (!response.ok) throw new Error('Could not download the offline shell');
    return saveShell(response);
  }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('starport-mobile-shell-') && key !== CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !SHELL.includes(url.pathname) ||
      (url.search && !/^\?v=[a-f0-9]{16}$/.test(url.search))) return;

  const network = fetch(request);
  if (url.pathname === '/' && !url.search) {
    event.waitUntil(network.then(response => {
      if (response.ok) return saveShell(response.clone());
    }).catch(() => {}));
  }
  event.respondWith(network.catch(async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(request) || Response.error();
  }));
});
