import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { officialArt, isArtFile } from './official-art.mjs';
import { officialPlugins } from './official-plugins.mjs';
import { keyFor, signed } from './signing.mjs';
import { packageBytes } from './pack.mjs';
import { check, sha256 } from '../../src/workshop/archive.mjs';
import { openPackage, verifyCatalog, verifyItem } from '../../src/workshop/format.mjs';
import { catalogEngine, catalogName, legacyEntries } from '../../src/workshop/catalog-version.mjs';
import { project, mirrorName, WorkshopSources } from '../../src/workshop/sources.mjs';

const root = resolve(import.meta.dirname, '../..');
const { values } = parseArgs({ options: {
  out: { type: 'string', default: join(root, 'output/workshop') },
  'art-root': { type: 'string', default: root }, embed: { type: 'boolean' },
  'legacy-root': { type: 'string', multiple: true }, sequence: { type: 'string' },
  version: { type: 'string' }, 'legacy-mirror': { type: 'string' },
  // Rebuild these official plugins alone. index.mjs then adds them to the published catalog.
  only: { type: 'string', multiple: true },
} });
const out = resolve(values.out);
const source = join(root, 'src', 'workshop');
const keys = JSON.parse(readFileSync(join(source, 'keys.json')));
check(!values.only || !values.embed && !values['legacy-root'], 'Use --only without --embed or --legacy-root.');
const official = keyFor('official', keys.official), catalog = values.only ? null : keyFor('catalog', keys.catalog);
const version = values.version || JSON.parse(readFileSync(join(root, 'package.json'))).version;
const sequence = Number(values.sequence ?? Date.now());
const release = 'v' + version;
const engine = catalogEngine(version);
const edition = catalogName(version);
const discussion = 'https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-插件分享';
const artRepo = 'dacapo468/StarPort-Art';
const items = [], migration = [];
const write = (path, bytes) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); };
const json = (path, value) => write(path, JSON.stringify(value, null, 2) + '\n');
const normalize = (path, content) => {
  if (/^public\/vendor\//.test(path) || !/\.(?:mjs|js|html|css|md|json|txt|ps1|cs)$/.test(path)) return content;
  return Buffer.from(content.toString('utf8').replace(/\r?\n/g, path.endsWith('.ps1') ? '\r\n' : '\n'));
};
const artRoot = resolve(values['art-root']);
const artMetadata = ['CHARACTER-ART-LICENSE.md', 'companion-portraits/gallery.json', 'assets/manifest.json',
  'assets/LICENSE.txt', 'companion-avatars/LICENSE.txt'];
if (!values.only) for (const path of artMetadata) {
  const file = 'public/world/' + path;
  const bytes = normalize(file, readFileSync(join(artRoot, file)));
  check(bytes.equals(normalize(file, readFileSync(join(root, file)))), 'Sync the client art metadata first: ' + path);
}
const definitions = values.only ? officialPlugins(root).filter(plugin => values.only.includes(plugin.id)) :
  [...officialPlugins(root), ...officialArt(artRoot)];
check(!values.only || definitions.length === new Set(values.only).size, 'Unknown official plugin in --only.');
for (const definition of definitions) {
  const { files, legacy, ...metadata } = definition;
  for (const [path, bytes] of files) {
    files.set(path, normalize(path, bytes));
    // Only the explicitly enumerated, signed inputs belong in the art tree.
    if (definition.type !== 'plugin' && isArtFile(path)) write(join(out, 'art', path), bytes);
  }
  const repo = definition.type === 'plugin' ? project : artRepo;
  const name = definition.id + '-' + version;
  const base = 'https://github.com/' + repo + '/releases/download/' + release + '/';
  const folder = join(out, 'releases', repo.split('/')[1], release);
  const item = { version, engine, capabilities: [], dependencies: {}, author: 'StarPort',
    license: 'MIT', discussion, ...metadata, source: 'official', url: base + name + '.zip' };
  const avatar = [...files.keys()].find(path => path.startsWith('public/world/companion-avatars/') && path.endsWith('.png'));
  if (item.type === 'portrait' || avatar) {
    const bytes = avatar ? await sharp(files.get(avatar)).resize({ width: 144, height: 144,
      fit: 'inside', withoutEnlargement: true }).webp({ quality: 92 }).toBuffer() :
      await sharp(files.get(item.entry)).resize({ width: 236, height: 300,
        fit: 'inside', withoutEnlargement: true }).webp({ quality: 83 }).toBuffer();
    item.preview = { bytes: bytes.length, sha256: sha256(bytes), url: base + name + '.webp' };
    write(join(folder, name + '.webp'), bytes);
    write(join(out, 'StarPort-Workshop', mirrorName(item.preview, true)), bytes);
  }
  const pkg = packageBytes(item, files);
  const full = signed('package', { ...item, bytes: pkg.bytes.length, sha256: pkg.sha256,
    manifestSha256: pkg.manifestSha256 }, official);
  verifyItem(full, keys);
  await openPackage(pkg.bytes, full);
  items.push(full);
  write(join(folder, name + '.zip'), pkg.bytes);
  write(join(out, 'StarPort-Workshop', mirrorName(full)), pkg.bytes);
  json(join(out, 'index', 'official', full.id + '.json'), full);
  if (values['legacy-root']?.length) migration.push({ item: full, files, legacy, manifest: pkg.manifest });
}
if (values.only) {
  console.log(JSON.stringify(items.map(({ id, version, engine, bytes, sha256 }) => ({ id, version, engine, bytes, sha256 }))));
  process.exit();
}
const document = signed('catalog', { schema: 1, sequence, items }, catalog);
verifyCatalog(document, keys);
function outputCatalog(name, doc) {
  json(join(out, 'StarPort-Workshop', name), doc);
  json(join(out, 'releases', 'StarPort-Workshop', release, name), doc);
}
outputCatalog(edition, document);
if (edition === 'catalog-v2.json') {
  const prior = verifyCatalog(JSON.parse(readFileSync(join(source, 'catalog.json'))), keys);
  const compatible = legacyEntries(items, prior);
  const historical = new WorkshopSources({ localDir: values['legacy-mirror'] && resolve(values['legacy-mirror']) });
  const written = new Set(items.flatMap(item => [mirrorName(item), ...(item.preview ? [mirrorName(item.preview, true)] : [])]));
  for (const item of compatible) {
    const name = mirrorName(item);
    if (!written.has(name)) {
      const bytes = await historical.get(item);
      await openPackage(bytes, item);
      write(join(out, 'StarPort-Workshop', name), bytes);
      written.add(name);
    }
    if (item.preview) {
      const preview = mirrorName(item.preview, true);
      if (!written.has(preview)) {
        write(join(out, 'StarPort-Workshop', preview), await historical.get(item.preview, { preview: true }));
        written.add(preview);
      }
    }
  }
  outputCatalog('catalog.json', verifyCatalog(signed('catalog', { schema: 1, sequence, items: compatible }, catalog), keys));
}
json(join(out, 'index', 'keys.json'), keys);
for (const [name, path] of Object.entries({
  'README.md': 'README.md', CODEOWNERS: '.github/CODEOWNERS', 'check.yml': '.github/workflows/check.yml',
})) write(join(out, 'index', path), readFileSync(join(import.meta.dirname, 'index-kit', name)));
write(join(out, 'index', 'LICENSE'), readFileSync(join(root, 'LICENSE')));
write(join(out, 'art', 'README.md'), '# StarPort Art · 星港美术\n\n' +
  '立绘和小星球素材按版本分包，签名和下载地址见星港创意工坊目录。请保留包内各项署名及上游授权。\n\n' +
  '[美术署名及许可 · Artwork credits and licenses](public/world/CHARACTER-ART-LICENSE.md)\n\n' +
  '各项素材适用的许可不同，仅明确标为 MIT 的原创资源采用星港本体的许可。复用和发布前请逐项核对。\n\n' +
  'This repository contains artwork under different licenses. The StarPort MIT license applies only to ' +
  'assets explicitly identified as MIT. Check the terms and attribution of each work before sharing it.\n');
write(join(out, 'art', 'LICENSE-MIT.txt'), readFileSync(join(root, 'LICENSE')));
write(join(out, 'art', '.gitattributes'), '*.png binary\n*.webp binary\n*.json text eol=lf\n*.md text eol=lf\n*.txt text eol=lf\n');
for (const path of artMetadata) {
  write(join(out, 'art', 'public/world', path), readFileSync(join(artRoot, 'public/world', path)));
}
if (values['legacy-root']?.length) {
  const { legacyRecipes } = await import('./legacy-recipes.mjs');
  const recipes = legacyRecipes(migration, values['legacy-root'].map(path => resolve(path)), official);
  if (values.embed) check(['0.3.0','0.3.1','0.3.2','0.3.3','0.3.4','0.3.5'].every(name =>
    recipes.versions[name]?.length), 'Embed a complete migration inventory for all published 0.3.x releases.');
  json(join(out, 'legacy.json'), recipes);
  if (values.embed) json(join(source, 'legacy.json'), recipes);
}
if (values.embed) json(join(source, edition), document);
console.log(JSON.stringify({ version, sequence, count: items.length, bytes: items.reduce((n, item) => n + item.bytes, 0),
  types: Object.fromEntries(Object.entries(Object.groupBy(items, item => item.type)).map(([k, v]) => [k, v.length])) }));
