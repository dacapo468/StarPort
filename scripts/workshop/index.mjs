// Run from a trusted StarPort checkout. Never import, install or execute any
// code in the proposed index, including scripts inside a community ZIP.
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import semver from 'semver';
import { bounds, check, sha256 } from '../../src/workshop/archive.mjs';
import { canonical, isId, openPackage, parseJson, validateListing, verifyCatalog, verifyItem } from '../../src/workshop/format.mjs';
import { validateData } from '../../src/workshop/manager.mjs';
import { verifyImage } from '../../src/workshop/data.mjs';
import { mirrorName, WorkshopSources } from '../../src/workshop/sources.mjs';
import { catalogName, legacyEntries } from '../../src/workshop/catalog-version.mjs';
import { regularFile } from '../../src/workshop/storage.mjs';
import { keyFor, signed } from './signing.mjs';

const bundled = async file => parseJson(await readFile(new URL('../../src/workshop/' + file, import.meta.url)));
const itemLimit = 32 * 1024;
const json = doc => JSON.stringify(doc, null, 2) + '\n';
const optionalDir = async (dir, name) => {
  const path = join(dir, name);
  const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  check(!info || (info.isDirectory() && !info.isSymbolicLink()), 'Invalid index directory: ' + name);
  return info ? readdir(path) : [];
};
async function readEntry(root, path) {
  return parseJson(await regularFile(root, path, itemLimit), itemLimit);
}
export function validateGraph(items, previous = []) {
  const before = new Map(previous.map(item => [item.id, item]));
  const byId = new Map(items.map(item => [item.id, item]));
  check(byId.size === items.length && items.length <= 2000, 'Duplicate packages or too many packages.');
  for (const item of items) {
    const old = before.get(item.id);
    if (old) check(item.type === old.type && item.source === old.source &&
      (semver.gt(item.version, old.version) ||
       item.version === old.version && item.sha256 === old.sha256 && item.manifestSha256 === old.manifestSha256),
    'Cannot downgrade, replace a published version, or reassign ' + item.id);
    for (const [id, range] of Object.entries(item.dependencies)) {
      const dependency = byId.get(id);
      check(dependency && semver.satisfies(dependency.version, range), 'Missing compatible dependency: ' + id);
    }
  }
  const open = new Set(), visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    check(!open.has(id), 'Circular dependency: ' + id);
    open.add(id);
    for (const next of Object.keys(byId.get(id).dependencies)) visit(next);
    open.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
}

// A PR may propose packages, never trust roots, approvals, actions, or official
// overrides. Check paths from Git itself to include renamed and deleted files.
export function validateProposal(base, root) {
  check(/^[a-f0-9]{40}$/.test(base), 'Invalid base commit.');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  const paths = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', base, 'HEAD', '--').split('\0').filter(Boolean);
  check(paths.length > 0 && paths.length <= 8 && paths.every(path => /^community\/[a-z0-9][a-z0-9-]{0,40}\.json$/.test(path)),
    'Submit up to eight community/<id>.json files only.');
  return new Set(paths);
}

export async function compileIndex({ root, sources, keys, previous, proposed, signKey, sequence = Date.now(),
  saveAsset, approving = false }) {
  verifyCatalog(previous, keys);
  check(!proposed || !signKey, 'Pull requests cannot sign catalogs.');
  check(await readEntry(root, 'keys.json').then(doc => canonical(doc) === canonical(keys)), 'Unrecognized public keys.');
  const items = [];
  await optionalDir(root, 'reviews');
  for (const source of ['official', 'community']) {
    const names = (await optionalDir(root, source)).sort();
    check(names.length <= 2000, 'Too many listings.');
    for (const name of names) {
      const path = source + '/' + name;
      check(name.endsWith('.json') && isId(name.slice(0, -5)), 'Invalid listing filename.');
      const item = await readEntry(root, path);
      check(name === item.id + '.json' && item.source === source, 'Listing filename or source does not match: ' + name);
      if (source === 'official') verifyItem(item, keys);
      else {
        check(!Object.hasOwn(item, 'signature') && !Object.hasOwn(item, 'reviewed'),
          'Authors cannot sign their own listing or mark their code reviewed.');
        validateListing(item, { pendingReview: true });
        if (item.type === 'plugin' && (approving || signKey)) {
          const review = await readEntry(root, 'reviews/' + name);
          check(review.by === 'dacapo468' && review.sha256 === item.sha256 && review.version === item.version &&
            review.id === item.id && review.listingSha256 === sha256(canonical(item)),
          'Missing owner approval of the exact listing and ZIP: ' + item.id);
          item.reviewed = true;
        }
      }
      items.push(item);
    }
  }
  validateGraph(items, previous.items);
  for (const item of previous.items) {
    if (item.source === 'official') check(items.some(it => it.id === item.id), 'Missing official package: ' + item.id);
  }
  if (proposed) {
    for (const path of proposed) check(items.some(item => item.source + '/' + item.id + '.json' === path),
      'Removing a listing requires maintainer review.');
  }
  let total = 0;
  const validated = [];
  for (const item of items) {
    const changed = !proposed || proposed.has(item.source + '/' + item.id + '.json');
    if (changed) {
      total += item.bytes + (item.preview?.bytes || 0);
      check(total <= (proposed ? 256 : 4096) * 1024 * 1024, 'Index check download budget exceeded.');
      const bytes = await sources.get(item);
      const { manifest, files } = await openPackage(bytes, item);
      await validateData(item, manifest, files);
      if (saveAsset) await saveAsset(mirrorName(item), bytes);
      if (item.preview) {
        const thumb = await sources.get(item.preview, { preview: true });
        check(sha256(thumb) === item.preview.sha256 && thumb.length === item.preview.bytes, 'Invalid preview.');
        if (item.source === 'community') await verifyImage('preview.webp', thumb);
        if (saveAsset) await saveAsset(mirrorName(item.preview, true), thumb);
      }
    }
    const entry = item.source === 'community' && signKey ? signed('package', item, signKey) : item;
    validated.push(entry);
  }
  check(Number.isSafeInteger(sequence) && sequence > previous.sequence, 'Use a newer catalog sequence.');
  // Clients list packages in catalog order. Keep the published order and append new ones.
  const order = new Map(previous.items.map((item, index) => [item.id, index]));
  const position = item => order.get(item.id) ?? order.size;
  validated.sort((a, b) => position(a) - position(b));
  const doc = { schema: 1, sequence, items: validated };
  const result = signKey ? verifyCatalog(signed('catalog', doc, signKey), keys, previous.sequence + 1) : doc;
  check(Buffer.byteLength(json(result)) <= bounds.catalog, 'Catalog is too large.');
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    index: { type: 'string' }, out: { type: 'string' }, previous: { type: 'string' },
    local: { type: 'string' }, online: { type: 'boolean' }, base: { type: 'string' },
    'sign-reviewed': { type: 'boolean' }, sequence: { type: 'string' },
    version: { type: 'string' }, 'legacy-catalog': { type: 'string' },
  } });
  check(values.index && values.out && !!values.online !== !!values.local,
    'Specify --index DIR --out NEW_DIR and either --local MIRROR or --online.');
  const root = resolve(values.index), out = resolve(values.out);
  const keys = await bundled('keys.json');
  const version = values.version || parseJson(await readFile(new URL('../../package.json', import.meta.url))).version;
  const edition = catalogName(version);
  const seed = verifyCatalog(await bundled(edition), keys);
  const previous = values.previous ? parseJson(await readFile(values.previous)) : seed;
  verifyCatalog(previous, keys, seed.sequence);
  const signing = !!values['sign-reviewed'];
  check(!signing || (!values.base && !process.env.GITHUB_ACTIONS && values.previous),
    'Sign only on a trusted local checkout with --previous <current-signed-catalog>.');
  const proposed = values.base ? validateProposal(values.base, root) : undefined;
  const sources = new WorkshopSources(values.local ?
    { localDir: resolve(values.local), fetcher: () => { throw Error('Offline mode'); } } :
    { source: 'github', mirror: '', preferChina: false });
  await mkdir(out);
  const assets = new Set();
  const saveAsset = signing ? async (name, bytes) => {
    if (assets.has(name)) return;
    await mkdir(join(out, name.split('/')[0]), { recursive: true });
    await writeFile(join(out, name), bytes, { flag: 'wx' });
    assets.add(name);
  } : undefined;
  const document = await compileIndex({ root, sources, keys, previous, proposed, saveAsset,
    sequence: Number(values.sequence ?? Math.max(Date.now(), previous.sequence + 1)),
    signKey: signing ? keyFor('catalog', keys.catalog) : null });
  const dual = edition === 'catalog-v2.json' || document.items.some(item => item.type === 'theme');
  const name = (dual ? 'catalog-v2' : 'catalog') + (signing ? '.json' : '.candidate.json');
  await writeFile(join(out, name), json(document), { flag: 'wx' });
  if (dual) {
    const baseline = values['legacy-catalog'] ? parseJson(await readFile(values['legacy-catalog'])) : await bundled('catalog.json');
    verifyCatalog(baseline, keys);
    check(document.sequence > baseline.sequence, 'Use a newer legacy catalog sequence.');
    const legacy = { schema: 1, sequence: document.sequence, items: legacyEntries(document.items, baseline) };
    if (saveAsset) for (const item of legacy.items) {
      const name = mirrorName(item);
      if (!assets.has(name)) {
        const bytes = await sources.get(item);
        const { manifest, files } = await openPackage(bytes, item);
        await validateData(item, manifest, files);
        await saveAsset(name, bytes);
      }
      if (item.preview) {
        const preview = mirrorName(item.preview, true);
        if (!assets.has(preview)) await saveAsset(preview, await sources.get(item.preview, { preview: true }));
      }
    }
    const result = signing ? verifyCatalog(signed('catalog', legacy, keyFor('catalog', keys.catalog)), keys) : legacy;
    await writeFile(join(out, signing ? 'catalog.json' : 'catalog.candidate.json'), json(result), { flag: 'wx' });
  }
  // Report the exact review fingerprint for manual inspection, without granting approval.
  for (const { reviewed, signature, ...item } of document.items) {
    if (item.source === 'community' && item.type === 'plugin') {
      console.log(JSON.stringify({ id: item.id, version: item.version, sha256: item.sha256, listingSha256: sha256(canonical(item)) }));
    }
  }
  console.log(name + ' · ' + document.items.length + ' packages');
}
