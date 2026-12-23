import { createPublicKey, verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import semver from 'semver';
import { validateWorkshopListingPrivacy } from './privacy.mjs';
import { bounds, themeBounds, check, checkPath, failure, sha256, unpackZip } from './archive.mjs';

const types = new Set(['plugin', 'workflow', 'companion', 'player', 'portrait', 'world', 'theme']);
export const optionalIds = new Set(['citation-check', 'computer-use', 'edge-bridge', 'focus-timer', 'latex', 'voice-input']);
// Signed catalogs and installed receipts keep these IDs, so they stay reserved and
// verifiable. This client no longer lists, installs or starts them.
export const retiredIds = new Map([
  ['computer-use', '电脑操作已从星港下架，插件已停用，可以卸载。'],
]);
const core = new Set(['world', 'music', 'music-library', 'music-toolbar', 'prompt-snippets', 'constructor', 'prototype']);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const label = (value, length) => typeof value === 'string' && !!value.trim() &&
  value.length <= length && !/[\x00-\x1f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
const only = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const common = ['id', 'version', 'type', 'engine', 'entry', 'dependencies', 'capabilities', 'target'];
const metadata = ['title', 'titleEn', 'description', 'descriptionEn', 'author', 'license', 'discussion'];
export const isId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id) &&
  !core.has(id) && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id);
export function parseJson(bytes, limit = bounds.catalog) {
  check(bytes.length <= limit, '工坊清单过大', 413);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw failure('工坊清单不是有效的 UTF-8 JSON'); }
}

// Domain separation prevents a signed package from being reused as a catalog.
// Keys are pinned by the application, never supplied by a download server.
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (record(value)) return '{' + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  check(value === null || ['string', 'number', 'boolean'].includes(typeof value));
  return JSON.stringify(value);
}
export function signable(kind, value) {
  const { signature, ...rest } = value;
  return Buffer.from('StarPort/workshop/v1/' + kind + '\n' + canonical(rest));
}
function verifySignature(kind, value, publicKey) {
  let valid = false;
  try {
    const key = createPublicKey(publicKey);
    valid = key.asymmetricKeyType === 'ed25519' && /^[a-zA-Z0-9+/]{86}==$/.test(value.signature) &&
      verify(null, signable(kind, value), key, Buffer.from(value.signature, 'base64'));
  } catch { /* Do not send key material or crypto errors to the UI. */ }
  check(valid, kind === 'catalog' ? '工坊目录签名校验失败' : '工坊包签名校验失败', 422);
}
export function verifyIdentity(item) {
  check(isId(item.id) && types.has(item.type) && label(item.version, 60) &&
    semver.valid(item.version) === item.version && !/[A-Z+]/.test(item.version) &&
    label(item.engine, 120) && semver.validRange(item.engine), '工坊包标识、类型或版本无效');
  checkPath(item.entry);
  check(Array.isArray(item.capabilities) && item.capabilities.length <= 32 &&
    item.capabilities.every(cap => label(cap, 64)) && record(item.dependencies) &&
    Object.keys(item.dependencies).length <= 24 && Object.entries(item.dependencies).every(([id, range]) =>
      isId(id) && id !== item.id && label(range, 120) && semver.validRange(range)), '工坊包的依赖或能力声明无效');
  if (item.type === 'theme') check(item.entry === 'theme.json' && !item.capabilities.length &&
    !Object.keys(item.dependencies).length && item.target === undefined && !semver.intersects(item.engine, '<0.5.0'), '主题包须使用 0.5.0 或更新版本，且不能声明权限、依赖或目标');
  if (item.type === 'plugin') check(item.entry.endsWith('.mjs'), '代码插件的入口必须是 .mjs');
  if (item.type === 'portrait') {
    check(only(item.target, ['companion', 'file', 'default']) &&
      typeof item.target.companion === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(item.target.companion) &&
      (item.target.file === undefined || /^[\w-]{1,110}\.(png|webp)$/.test(item.target.file)) &&
      (item.target.default === undefined || typeof item.target.default === 'boolean') &&
      /\.(png|webp)$/.test(item.entry), '立绘目标或入口无效');
  } else if (item.target !== undefined) {
    check(only(item.target, ['group', 'file', 'companion', 'default']) &&
      Object.values(item.target).every(value => typeof value === 'boolean' || label(value, 240)), '工坊包目标无效');
  }
}
const githubAsset = /^https:\/\/github\.com\/[a-zA-Z0-9_-]+\/[\w.-]+\/releases\/download\/[\w.+-]+\/[\w.+-]+\.(zip|webp)$/;
const discussion = /^https:\/\/github\.com\/[a-zA-Z0-9_-]+\/[\w.-]+\/discussions\/(?:[1-9]\d*|categories\/[^\s?#/]+)$/;
export function validateListing(item, { pendingReview = false } = {}) {
  check(only(item, [...common, ...metadata, 'url', 'source', 'sha256', 'bytes', 'manifestSha256',
    'preview', 'signature', 'reviewed']), '工坊条目格式无效');
  verifyIdentity(item);
  check(['official', 'community'].includes(item.source) &&
    metadata.every(key => label(item[key], key.startsWith('description') ? 800 : 240)) &&
    discussion.test(item.discussion), '工坊包的来源或说明无效');
  check(githubAsset.test(item.url) && item.url.endsWith('.zip') && item.url === new URL(item.url).href &&
    hash(item.sha256) && hash(item.manifestSha256) && Number.isSafeInteger(item.bytes) &&
    item.bytes > 0 && item.bytes <= (item.type === 'theme' ? themeBounds.zip : bounds.zip), '工坊包下载地址、大小或哈希无效');
  if (item.preview !== undefined) {
    check(only(item.preview, ['url', 'sha256', 'bytes']) && githubAsset.test(item.preview.url) &&
      item.preview.url.endsWith('.webp') && new URL(item.preview.url).href === item.preview.url &&
      hash(item.preview.sha256) && Number.isSafeInteger(item.preview.bytes) &&
      item.preview.bytes > 0 && item.preview.bytes <= bounds.preview, '工坊预览图无效');
  }
  if (item.source === 'community') {
    validateWorkshopListingPrivacy(item);
    check(!optionalIds.has(item.id) && item.type !== 'world' &&
      !(item.type === 'portrait' && (item.target.default || item.target.file)), '社区包不能覆盖官方内容');
    check(item.type !== 'plugin' || item.reviewed === true || pendingReview, '社区代码插件尚未通过人工审核', 403);
  } else if (item.type === 'plugin') {
    check(optionalIds.has(item.id), '未知的官方代码插件');
  }
  return item;
}
export function verifyItem(item, keys) {
  validateListing(item);
  verifySignature('package', item, item.source === 'official' ? keys.official : keys.catalog);
  return item;
}
export function verifyCatalog(document, keys, minimum = 0) {
  check(only(document, ['schema', 'sequence', 'items', 'signature']) && document.schema === 1 &&
    Array.isArray(document.items) && document.items.length <= 2000 &&
    Number.isSafeInteger(document.sequence) && document.sequence > 0 &&
    document.sequence <= 8640000000000000, '工坊目录格式无效');
  verifySignature('catalog', document, keys.catalog);
  check(document.sequence >= minimum, '下载源的目录版本过旧', 409);
  const ids = new Set(), defaults = new Set();
  for (const item of document.items) {
    verifyItem(item, keys);
    check(!ids.has(item.id), '工坊目录含有重复条目');
    ids.add(item.id);
    if (item.type === 'portrait' && item.target.default) {
      check(!defaults.has(item.target.companion), '同一伙伴不能有多张默认立绘');
      defaults.add(item.target.companion);
    }
  }
  return document;
}
export function makeManifest(definition, files) {
  const manifest = { schema: 1, ...Object.fromEntries(common.filter(key =>
    definition[key] !== undefined).map(key => [key, definition[key]])),
    files: Object.fromEntries([...files.keys()].sort().map(path => [path, sha256(files.get(path))])) };
  return manifest;
}
export function verifyManifest(manifest, item) {
  check(only(manifest, ['schema', ...common, 'files']) && manifest.schema === 1 &&
    record(manifest.files), 'starport.json 格式无效');
  verifyIdentity(manifest);
  if (item) check(common.every(key => isDeepStrictEqual(manifest[key], item[key])), '工坊清单与目录条目不一致', 422);
  const paths = Object.keys(manifest.files);
  check(paths.length > 0 && paths.length < bounds.count && Object.hasOwn(manifest.files, manifest.entry) &&
    new Set(paths.map(path => path.toLowerCase())).size === paths.length, '工坊文件清单无效');
  for (const path of paths) {
    checkPath(path);
    check(!/^(?:starport\.json|receipt\.json)$/i.test(path) && hash(manifest.files[path]), '工坊文件清单无效');
    if (manifest.type === 'theme') {
      check(path === 'theme.json' || /\.(?:svg|png|webp|mp4|webm|md|txt)$/.test(path), '主题包包含不支持的文件');
    } else if (manifest.type !== 'plugin') {
      check(/\.(?:png|webp|jpe?g|json|md|txt|ogg|mp3|wav)$/i.test(path), '数据包不允许包含可执行代码');
      if (manifest.type === 'world') {
        check(/^public\/world\//.test(path) || /\.(?:md|txt)$/.test(path), '小星球资源路径无效');
      }
      if (manifest.type === 'portrait') {
        check(path === manifest.entry || /\.(md|txt)$/i.test(path) ||
          item?.source === 'official' && path === 'public/world/companion-portraits/gallery.json',
          '立绘包只能包含一幅图和署名说明');
      }
    }
  }
  return manifest;
}
export async function openPackage(bytes, item, limits) {
  check(bytes.length === item.bytes && sha256(bytes) === item.sha256, '工坊包 SHA-256 校验失败', 422);
  const files = await unpackZip(bytes, item.type === 'theme' ? themeBounds : limits), metadata = files.get('starport.json');
  check(sha256(metadata) === item.manifestSha256, '工坊清单 SHA-256 校验失败', 422);
  const manifest = verifyManifest(parseJson(metadata, bounds.manifest), item);
  files.delete('starport.json');
  check(files.size === Object.keys(manifest.files).length, '工坊包存在未声明或缺失的文件', 422);
  for (const [path, content] of files) {
    check(Object.hasOwn(manifest.files, path) && sha256(content) === manifest.files[path], '工坊包内文件哈希校验失败', 422);
  }
  return { manifest, metadata, files };
}
