import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const fileLimit = 2 * 1024 * 1024;
const cacheLimit = 32 * 1024 * 1024;
const entryLimit = 512;

const codeAsset = /^(?:\.m?js|\.css)$/;
const sharedAssetPath = /^\/(?:assets|vendor)\//;
const staleWhileRevalidate = 'private, max-age=86400, stale-while-revalidate=604800';

export function staticCacheControl(path, asset, version) {
  if (!version && sharedAssetPath.test(path)) return staleWhileRevalidate;
  if (version === asset.digest || version === asset.hex16) {
    const extension = extname(path).toLowerCase();
    if (codeAsset.test(extension)) return 'private, max-age=86400, immutable';
    if (/^\.(?:json|webp|png|svg|ogg)$/.test(extension) || sharedAssetPath.test(path)) {
      return staleWhileRevalidate;
    }
  }
  return 'private, no-cache';
}

export async function stampHtmlAssets(html, publicRoot, staticFile) {
  const origin = 'http://starport.invalid';
  const tags = [...html.matchAll(/<!--[\s\S]*?-->|<(script|link)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)];
  const stamped = await Promise.all(tags.map(async ([tag, name]) => {
    if (!name) return tag;
    const attribute = name.toLowerCase() === 'script' ? 'src' : 'href';
    const attributes = /\s+([^\s="'<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
    for (const match of tag.matchAll(attributes)) {
      if (match[1].toLowerCase() !== attribute) continue;
      const raw = match[2] ?? match[3] ?? match[4];
      if (!raw?.startsWith('/') || raw.startsWith('//')) return tag;
      try {
        const url = new URL(raw.replaceAll('&amp;', '&'), origin);
        if (url.origin !== origin || url.pathname.startsWith('/vendor/') ||
            !codeAsset.test(extname(url.pathname).toLowerCase())) return tag;
        const file = resolve(publicRoot, '.' + decodeURIComponent(url.pathname));
        if (!file.startsWith(publicRoot + sep)) return tag;
        const info = await stat(file);
        if (!info.isFile()) return tag;
        const { hex16 } = await staticFile(file, info);
        url.searchParams.set('v', hex16);
        const value = (url.pathname + url.search + url.hash).replaceAll('&', '&amp;').replaceAll("'", '&#39;');
        const replacement = match[0].slice(0, match[0].indexOf('=')) + '="' + value.replaceAll('"', '&quot;') + '"';
        return tag.slice(0, match.index) + replacement + tag.slice(match.index + match[0].length);
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error instanceof URIError || error.code === 'ERR_INVALID_URL') return tag;
        throw error;
      }
    }
    return tag;
  }));
  let offset = 0;
  let output = '';
  for (const [index, tag] of tags.entries()) {
    output += html.slice(offset, tag.index) + stamped[index];
    offset = tag.index + tag[0].length;
  }
  return output + html.slice(offset);
}

export function createStaticCache() {
  const files = new Map();
  let reserved = 0;

  function drop(file, entry) {
    files.delete(file);
    reserved -= entry.cost;
  }

  return async function staticFile(file, info) {
    const cached = files.get(file);
    if (cached) {
      if (cached.mtimeMs === info.mtimeMs && cached.ctimeMs === info.ctimeMs &&
          cached.size === info.size && cached.ino === info.ino) {
        files.delete(file);
        files.set(file, cached);
        return cached.result;
      }
      drop(file, cached);
    }
    const result = readFile(file).then(bytes => {
      const hash = createHash('sha256').update(bytes).digest();
      return { bytes, digest: hash.toString('base64url'), hex16: hash.subarray(0, 8).toString('hex'), gzip: null };
    });
    if (info.size > fileLimit) return result;
    // Reserve room for both representations, including gzip framing and the map entry.
    const entry = { mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, size: info.size, ino: info.ino,
      cost: info.size * 2 + 1024, result };
    files.set(file, entry);
    reserved += entry.cost;
    while (reserved > cacheLimit || files.size > entryLimit) drop(...files.entries().next().value);
    result.catch(() => { if (files.get(file) === entry) drop(file, entry); });
    return result;
  };
}
