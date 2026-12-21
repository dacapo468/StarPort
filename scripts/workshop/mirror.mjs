// Build a static directory and the exact release layout used by the mainland
// client. This command performs no publication and requires no API token.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { bounds, check, sha256 } from '../../src/workshop/archive.mjs';
import { openPackage, parseJson, verifyCatalog } from '../../src/workshop/format.mjs';
import { mirrorName, WorkshopSources } from '../../src/workshop/sources.mjs';
import { validateCatalogEdition } from '../../src/workshop/catalog-version.mjs';
import { regularFile } from '../../src/workshop/storage.mjs';
import { validateData } from '../../src/workshop/manager.mjs';

const root = resolve(import.meta.dirname, '../..');
const add = async (path, bytes) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes, { flag: 'wx' });
};
const escape = text => String(text).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);
const labels = { plugin:'插件', portrait:'立绘', world:'小星球美术', companion:'伙伴包', player:'主角包', workflow:'协作架构', theme:'自由主题' };
async function site(path, doc) {
  for (const name of ['tokens.css', 'theme.js', 'assets/starport-icon-small.svg']) {
    await add(join(path, name), await readFile(join(root, 'public', name)));
  }
  for (const name of ['mirror.css','mirror.js']) {
    await copyFile(join(import.meta.dirname, 'site', name), join(path, name));
  }
  const rows = doc.items.map(item => {
    const picture = item.preview ? '<img loading="lazy" alt="" src="' + mirrorName(item.preview, true) + '">' : '';
    const name = item.id + '-' + item.version + '.zip';
    return '<li data-type="' + item.type + '">' + picture + '<div><h2>' + escape(item.title) +
      '</h2><p>' + [escape(item.titleEn), labels[item.type], item.source === 'community' ? '社区' : '官方',
        'v' + item.version, (item.bytes / 1048576).toFixed(2) + ' MiB'].join(' · ') +
      '</p><details><summary>文件校验与署名</summary><code>SHA-256 ' + item.sha256 + '</code><p>' +
      escape(item.author) + ' · ' + escape(item.license) + '</p></details></div><a download="' + name +
      '" href="' + mirrorName(item) + '">下载</a></li>';
  });
  const template = await readFile(join(import.meta.dirname, 'site/index.html'), 'utf8');
  await add(join(path, 'index.html'), template.replace('<!--ITEMS-->', () => rows.join('\n'))
    .replace('<!--DATE-->', new Date(doc.sequence).toISOString().slice(0, 10))
    .replace('<!--COUNT-->', String(rows.length)));
}

export async function prepareMirror({ source, out, keys, minimum = 0 }) {
  const content = await regularFile(source, 'catalog.json', bounds.catalog);
  const legacy = validateCatalogEdition(verifyCatalog(parseJson(content), keys, minimum), 'catalog.json');
  const v2 = await regularFile(source, 'catalog-v2.json', bounds.catalog).catch(error => { if (error.code !== 'ENOENT') throw error; });
  const doc = v2 ? verifyCatalog(parseJson(v2), keys, minimum) : legacy;
  const targets = new WorkshopSources({ source: 'cn', mirror: '', gitee: true });
  const folder = join(out, 'site');
  const sizes = new Map(), checksums = [], stored = new Set();
  await mkdir(out);
  async function store(file, bytes, preview = false, edition = 'catalog.json') {
    const name = file ? mirrorName(file, preview) : edition;
    if (stored.has(name)) return;
    stored.add(name);
    const url = new URL(targets.locations(file, preview, edition)[0].url);
    const [tag, asset] = url.pathname.split('/').slice(-2);
    const total = (sizes.get(tag) || 0) + bytes.length;
    check(/^(?:assets-[0-9a-f]|catalog)$/.test(tag) && name.endsWith(asset) &&
      total < 1000 * 1000 * 1000 && bytes.length < 100 * 1000 * 1000,
    'Review Gitee attachment size or split the release: ' + tag);
    sizes.set(tag, total);
    await add(join(out, 'gitee', tag, asset), bytes);
    await add(join(folder, name), bytes);
    checksums.push(sha256(bytes) + '  ' + name);
  }
  for (const item of new Map([...legacy.items, ...doc.items].map(item => [item.sha256, item])).values()) {
    const bytes = await regularFile(source, mirrorName(item), item.bytes);
    const { manifest, files } = await openPackage(bytes, item);
    await validateData(item, manifest, files);
    await store(item, bytes);
    if (item.preview) {
      const preview = await regularFile(source, mirrorName(item.preview, true), item.preview.bytes);
      check(preview.length === item.preview.bytes && sha256(preview) === item.preview.sha256, 'Preview hash mismatch.');
      await store(item.preview, preview, true);
    }
  }
  await store(null, content);
  if (v2) await store(null, v2, false, 'catalog-v2.json');
  await site(folder, doc);
  await add(join(folder, 'SHA256SUMS.txt'), checksums.join('\n') + '\n');
  await add(join(out, 'releases.json'), JSON.stringify({ sequence: doc.sequence, bytesByTag: Object.fromEntries(sizes) }, null, 2) + '\n');
  return { packages: doc.items.length, files: stored.size, releases: sizes.size };
}

// Read-only post-publication check. Never follow a successful request from
// another origin and call it a successful test of the selected mirror.
export async function verifyRemote({ source, mirror, keys, minimum, edition = 'catalog.json' }) {
  check(source === 'cn' || source === 'github', 'Use --verify cn or --verify github.');
  const client = new WorkshopSources({ source, mirror, gitee: source === 'cn' });
  const all = client.locations.bind(client);
  client.locations = (...args) => all(...args).filter(entry => entry.source === source);
  const doc = await client.get(null, { edition, validate: bytes => validateCatalogEdition(verifyCatalog(parseJson(bytes), keys, minimum), edition) });
  for (const item of doc.items) {
    const { manifest, files } = await openPackage(await client.get(item), item);
    await validateData(item, manifest, files);
    if (item.preview) await client.get(item.preview, { preview: true });
  }
  return { source, packages: doc.items.length, sequence: doc.sequence };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    from: { type: 'string' }, out: { type: 'string' }, verify: { type: 'string' }, mirror: { type: 'string' }, edition: { type: 'string' },
  } });
  const keys = parseJson(await readFile(join(root, 'src/workshop/keys.json')));
  const seed = verifyCatalog(parseJson(await readFile(join(root, 'src/workshop/catalog.json'))), keys);
  if (values.verify) {
    console.log(await verifyRemote({ source: values.verify, mirror: values.mirror || '', keys, minimum: seed.sequence, edition: values.edition }));
  } else {
    check(values.from && values.out, 'Supply --from SIGNED_DIRECTORY --out NEW_DIRECTORY');
    console.log(await prepareMirror({ source: resolve(values.from), out: resolve(values.out), keys, minimum: seed.sequence }));
  }
}
