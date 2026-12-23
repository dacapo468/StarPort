// Build an offline display set from the pinned catalog. No publishing keys are
// needed here. Nothing from the publisher's directory is copied wholesale.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import semver from 'semver';
import { check, sha256 } from '../../src/workshop/archive.mjs';
import { openPackage, optionalIds, parseJson, retiredIds } from '../../src/workshop/format.mjs';
import { readSeed } from '../../src/workshop/catalog-version.mjs';
import { WorkshopSources } from '../../src/workshop/sources.mjs';
import { readBuiltinPortraitCatalog } from '../../src/portrait-gallery.mjs';
import { worldAssetPack } from '../../public/world/art-packages.js';

// The name is reserved even in earlier signed directories that predate dictation.
// Continue to require every original plugin and verify voice whenever it is listed.
export function releasePluginIds(catalog, version) {
  const ids = new Set([...optionalIds].filter(id => !retiredIds.has(id)));
  if ((!version || semver.lt(version, '0.5.0')) && !catalog.items.some(item => item.id === 'voice-input')) ids.delete('voice-input');
  return ids;
}

export async function stageFirstView(app, sources = new WorkshopSources({
  localDir: process.env.STARPORT_WORKSHOP_LOCAL_PACKAGES,
})) {
  const dir = join(app, 'first-view');
  const releasePath = join(app, 'starport-release.json');
  const release = parseJson(await readFile(releasePath));
  check(release.app === 'StarPort' && release.workshop === 1, 'Expected a staged StarPort application.');
  const keys = parseJson(await readFile(join(app, 'src/workshop/keys.json')));
  const seed = readSeed(app, release.version, keys).document;
  const art = parseJson(await readFile(join(app, 'public/world/assets/manifest.json')));
  const gallery = readBuiltinPortraitCatalog(join(app, 'public/world/companion-portraits'), { includeMissing: true });
  const expected = new Map([...gallery].flatMap(([companion, group]) =>
    group.items.map(it => [it.packageId, { companion, entry: 'public' + it.src, featured: it.id === group.recommended }])));
  const groups = new Set(art.assets.map(entry => worldAssetPack(entry.id)));
  const plugins = releasePluginIds(seed, release.version);
  const written = new Set();
  let total = 0;
  await mkdir(dir);
  async function add(name, bytes) {
    if (written.has(name)) return;
    await writeFile(join(dir, name), bytes, { flag: 'wx' });
    written.add(name);
    total += bytes.length;
  }

  for (const item of seed.items) {
    if (item.source !== 'official') continue;
    if (item.preview && (expected.has(item.id) || item.id.startsWith('planet-character-'))) {
      const preview = await sources.get(item.preview, { preview: true });
      check(sha256(preview) === item.preview.sha256, 'Invalid preview for ' + item.id);
      await add(item.preview.sha256 + '.webp', preview);
    }
    if (!expected.has(item.id) && !groups.has(item.id) && !plugins.has(item.id)) continue;
    if (item.type === 'portrait' && expected.has(item.id)) {
      const entry = expected.get(item.id);
      check(item.target.companion === entry.companion && item.entry === entry.entry &&
        item.target.default === entry.featured && item.preview, 'Gallery does not match the signed catalog: ' + item.id);
      expected.delete(item.id);
      if (!entry.featured) continue;
    }
    const bytes = await sources.get(item);
    const { metadata, files } = await openPackage(bytes, item);
    if (item.type === 'plugin' && plugins.delete(item.id)) {
      // Read only when the user installs a plugin. Never load code from here.
      await add(item.id + '.zip', bytes);
    } else if (item.type === 'portrait') {
      const png = files.get(item.entry);
      const info = await sharp(png).metadata();
      check(info.hasAlpha && info.format === 'png', 'Expected a transparent portrait: ' + item.id);
      await add(item.id + '.json', metadata);
      await add(item.id + '.png', png);
    } else if (item.type === 'world' && groups.delete(item.id)) {
      await add(item.id + '.json', metadata);
      for (const entry of art.assets.filter(entry => worldAssetPack(entry.id) === item.id)) {
        const image = files.get('public/world/assets/' + entry.webp);
        check(/^[a-z0-9_]+\.webp$/.test(entry.webp) && image, 'Missing planet artwork: ' + entry.id);
        await add(sha256(image) + '.webp', image);
      }
    }
  }
  check(!expected.size && !groups.size && !plugins.size, 'The signed catalog is missing required offline content.');
  return { files: written.size, bytes: total };
}
