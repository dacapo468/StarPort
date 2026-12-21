import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { bounds, check, failure, sha256 } from './archive.mjs';
import { proxyFetch } from '../net-proxy.mjs';

// Only release assets and the two immutable publisher namespaces are used.
// The static mirror layout is also suitable for a CDN or an offline directory.
export const project = 'dacapo468/StarPort-Workshop';
export const mirrorProject = 'dacapo468/StarPort-Workshop';
export const originCatalog = 'https://github.com/' + project + '/releases/latest/download/catalog.json';
export const chinaCatalog = 'https://gitee.com/' + mirrorProject + '/releases/download/catalog/catalog.json';
export function mirrorName(file, preview = false) {
  return (preview ? 'previews/' : 'packages/') + file.sha256 + (preview ? '.webp' : '.zip');
}
function localUrl(url) {
  return url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
}
function checkOrigin(url) {
  check(!url.username && !url.password && (url.protocol === 'https:' || localUrl(url)), '下载源需要 HTTPS');
  return url;
}
function mainland() {
  const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions();
  return /^(?:Asia\/(?:Shanghai|Chongqing|Urumqi|Harbin)|PRC)$/.test(timeZone) || /^zh-(CN|Hans)/i.test(locale);
}
function redirectAllowed(from, to) {
  if (from.origin === to.origin) return true;
  if (to.protocol !== 'https:' || to.port) return false;
  if (from.hostname === 'github.com') {
    return /^(?:release-assets|objects|github-releases)\.githubusercontent\.com$/.test(to.hostname);
  }
  return from.hostname === 'gitee.com' && /^(?:[a-z0-9-]+\.)+(?:gitee\.com|giteeusercontent\.com|giteeassets\.com|gitee\.io|oschina\.net|gitee\.cn)$/.test(to.hostname);
}
async function download(url, limit, fetcher, signal, kind, watchdog) {
  let next = checkOrigin(new URL(url));
  let response;
  for (let i = 0; i < 5; i++) {
    response = await fetcher(next, {
      signal, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer', refreshProxy: i === 0,
      headers: { Accept: kind === 'catalog' ? 'application/json, application/octet-stream' : 'application/octet-stream, image/webp' },
    });
    if (response.status === 200) break;
    await response.body?.cancel();
    if ([404, 410].includes(response.status)) throw failure('下载源中没有这个文件', 404);
    const location = response.headers.get('location');
    check([301, 302, 303, 307, 308].includes(response.status) && location, '下载源暂时不可用', 502);
    const target = checkOrigin(new URL(location, next));
    check((target.protocol === 'https:' || next.protocol === 'http:' && target.origin === next.origin) &&
      redirectAllowed(next, target), '工坊下载源重定向被拒绝', 403);
    next = target;
  }
  check(response?.status === 200 && response.body, '工坊下载未完成', 502);
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw failure('下载文件超过约定大小', 413);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    check((size += chunk.length) <= limit, '下载文件超过约定大小', 413);
    if (chunk.length > 0) watchdog?.refresh();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
// A link that keeps making progress needs longer than a stalled origin.
// Retain the catalog/preview deadline and cap total occupancy per origin.
async function fetchBounded(url, limit, fetcher, signals, kind) {
  const isPackage = kind === 'package';
  const idle = new AbortController();
  const total = isPackage ? Math.min(600_000, Math.max(60_000, 15_000 + Math.ceil(limit / 32768) * 1000)) : 6500;
  const signal = AbortSignal.any([...signals, idle.signal, AbortSignal.timeout(total)].filter(Boolean));
  const timer = isPackage ? setTimeout(() => idle.abort(), 15_000) : undefined;
  timer?.unref();
  try {
    return await download(url, limit, fetcher, signal, kind, timer);
  } finally {
    clearTimeout(timer);
  }
}
async function localBytes(directory, name, limit) {
  const path = join(directory, name);
  const info = await lstat(path);
  check(info.isFile() && !info.isSymbolicLink() && info.size <= limit &&
    relative(await realpath(directory), await realpath(path)).replaceAll('\\', '/') === name,
  '本地工坊目录包含无效文件');
  return readFile(path);
}
const proxyErrors = new Map([
  ['proxy_unsupported', '当前代理配置不受支持，请检查代理后重试。'],
  ['proxy_auth', '代理认证失败，请检查代理后重试。'],
  ['proxy_unreachable', '无法连接代理，请检查代理后重试。']
]);

export class WorkshopSources {
  constructor({ fetcher = proxyFetch, mirror = process.env.STARPORT_WORKSHOP_MIRROR, localDir, gitee = false,
    preferChina = mainland(), source = 'auto', signal } = {}) {
    this.fetcher = fetcher;
    this.localDir = localDir && isAbsolute(localDir) && !/^[\\/]{2}/.test(localDir) ? localDir : null;
    this.mirror = mirror ? checkOrigin(new URL(mirror.replace(/\/+$/, '') + '/')) : null;
    this.preferChina = preferChina;
    // A private art repository cannot serve anonymous workshop downloads.
    // Keep the release layout available to the publishing and verification tools.
    this.hasMirror = !!this.mirror || gitee;
    this.source = source === 'cn' && !this.hasMirror ? 'auto' : source;
    this.signal = signal;
    this.activeSource = 'bundled';
  }
  locations(file, preview = false, edition = 'catalog.json') {
    check(edition === 'catalog.json' || edition === 'catalog-v2.json');
    const name = file ? mirrorName(file, preview) : edition;
    const targets = {
      github: file?.url ?? originCatalog.replace('catalog.json', edition),
      cn: this.mirror ? new URL(name, this.mirror).href : file ?
        'https://gitee.com/' + mirrorProject + '/releases/download/assets-' + file.sha256.slice(0, 1) + '/' + name.split('/')[1] : chinaCatalog.replace('catalog.json', edition),
    };
    const preferred = this.source === 'auto'
      ? (['cn', 'github'].includes(this.activeSource) ? this.activeSource : this.preferChina || this.mirror ? 'cn' : 'github')
      : this.source;
    const order = preferred === 'cn' ? ['cn', 'github'] : ['github', 'cn'];
    const list = (this.hasMirror ? order : ['github']).map(source => ({ source, url: targets[source] }));
    // A sidecar cannot discover updates. Refresh metadata online first, but
    // always reuse local, content-addressed archives and previews when possible.
    if (this.localDir && this.source === 'auto') {
      const local = { source: 'local', name };
      if (file) list.unshift(local);
      else list.push(local);
    }
    return list;
  }
  async get(file, { preview = false, validate, signal, edition } = {}) {
    const limit = file?.bytes ?? bounds.catalog;
    const kind = !file ? 'catalog' : preview ? 'preview' : 'package';
    let invalid, proxyFailure, missing = 0, remote = 0;
    for (const location of this.locations(file, preview, edition)) {
      if (this.signal?.aborted || signal?.aborted) throw failure('工坊下载已取消', 503);
      if (!location.name && proxyFailure) continue;
      if (!location.name) remote++;
      try {
        const bytes = location.name ? await localBytes(this.localDir, location.name, limit) :
          await fetchBounded(location.url, limit, this.fetcher, [this.signal, signal], kind);
        if (file) check(bytes.length === limit && sha256(bytes) === file.sha256, '工坊包 SHA-256 校验失败', 422);
        const result = validate ? await validate(bytes) : bytes;
        if (kind === 'catalog') this.activeSource = location.source;
        return result;
      } catch (error) {
        if (!location.name && proxyErrors.has(error.reason)) {
          proxyFailure = failure(proxyErrors.get(error.reason), 503);
          continue;
        }
        if (!location.name && error.status === 404) missing++;
        if ([400, 403, 409, 413, 422].includes(error.status)) invalid ??= error;
      }
    }
    if (this.signal?.aborted || signal?.aborted) throw failure('工坊下载已取消', 503);
    if (invalid) throw invalid;
    if (proxyFailure) throw proxyFailure;
    if (remote && missing === remote) throw failure(kind === 'catalog'
      ? '在线目录尚未发布' : '下载源中没有这个版本，请稍后刷新目录。', 404);
    throw failure(this.hasMirror ? '暂时无法连接工坊，请检查网络或切换下载源后重试'
      : '暂时无法连接 GitHub，请检查网络后重试。', 503);
  }
}
