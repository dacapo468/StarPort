import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, sha256 } from '../../src/workshop/archive.mjs';
import { canonical, verifyItem, verifyManifest } from '../../src/workshop/format.mjs';
import { signed } from './signing.mjs';
import { packageBytes } from './pack.mjs';
import { isOptionalFile } from './official-plugins.mjs';
import { isArtFile } from './official-art.mjs';

// Small copy/insert recipes repair import locations in already-shipped modules.
// Never put a new module or an image in the installer to reconstruct a package.
function edits(before, after) {
  const chunks = [];
  let start = 0, inserted = 0;
  const insert = end => {
    if (end > start) {
      chunks.push(after.subarray(start, end).toString('base64'));
      inserted += end - start;
    }
  };
  for (let offset = 0; offset + 12 <= after.length;) {
    const from = before.indexOf(after.subarray(offset, offset + 12));
    if (from < 0) { offset++; continue; }
    insert(offset);
    let length = 12;
    while (from + length < before.length && offset + length < after.length &&
           before[from + length] === after[offset + length]) length++;
    chunks.push([from, length]);
    offset += length;
    start = offset;
  }
  insert(after.length);
  check(inserted < 16384 && inserted < before.length * 0.6, 'Upgrade delta exceeds the size limit.');
  check(Buffer.concat(chunks.map(part => typeof part === 'string' ? Buffer.from(part, 'base64') :
    before.subarray(part[0], part[0] + part[1]))).equals(after), 'Invalid legacy recipe');
  return chunks;
}

export function legacyRecipes(packages, roots, signer) {
  const versions = {}, plans = {}, notices = {};
  for (const root of roots) {
    const release = JSON.parse(readFileSync(join(root, 'starport-release.json')));
    check(release.app === 'StarPort' && /^0\.3\.[0-5]$/.test(release.version), 'Use an original unpacked 0.3.x release.');
    const active = [];
    for (const pack of packages) {
      const { item, manifest, files, legacy = {} } = pack;
      if (item.id === 'voice-input') continue; // No speech plugin shipped with 0.3.x.
      if (release.version < '0.3.4' && item.id === 'computer-use') continue;
      if (release.version < '0.3.3' && item.type === 'portrait' && item.entry.includes('/gallery/')) continue;
      const patches = {}, inputs = {}, carried = new Map();
      // The original Cua package is retired. Preserve the existing signed offline
      // migration for removal or update, never insert new Maa modules in an old installer.
      if (item.id === 'computer-use' && files.has('src/computer-use/maa-runtime.mjs')) {
        const prior = JSON.parse(readFileSync(new URL('../../src/workshop/legacy.json', import.meta.url)));
        const id = prior.versions[release.version].find(key => prior.plans[key].item.id === item.id);
        const previous = prior.plans[id];
        check(previous && Object.hasOwn(previous.manifest.files, 'src/computer-use/driver.mjs') &&
          id === sha256(JSON.stringify(previous)).slice(0, 24), 'Missing original Computer Use migration.');
        verifyItem(previous.item, JSON.parse(readFileSync(new URL('../../src/workshop/keys.json', import.meta.url))));
        verifyManifest(previous.manifest, previous.item);
        check(previous.item.manifestSha256 === sha256(canonical(previous.manifest) + '\n'),
          'Invalid legacy Computer Use manifest.');
        plans[id] = previous;
        active.push(id);
        continue;
      }
      for (const [path, bytes] of files) {
        const name = legacy[path] || path;
        const filename = join(root, name);
        if (/^public\/world\/(?:CHARACTER-ART-LICENSE\.md|companion-portraits\/gallery\.json|(?:assets|companion-avatars)\/LICENSE\.txt)$/.test(path)) {
          notices[manifest.files[path]] = bytes.toString('base64');
          inputs[path] = { name, digest: manifest.files[path], remove: false };
          carried.set(path, bytes);
          continue;
        }
        if (!existsSync(filename) && name.startsWith('extensions/edge/')) continue;
        const old = readFileSync(filename);
        const digest = sha256(old);
        const remove = isArtFile(name) || isOptionalFile(name);
        if (name !== path || digest !== manifest.files[path] || !remove) {
          inputs[path] = { name, digest, remove };
          if (digest !== manifest.files[path]) {
            check(/\.(?:html|js|mjs|css|ps1|txt|md|json)$/.test(path), 'A legacy image cannot be patched.');
            patches[path] = edits(old, bytes);
          }
        }
        carried.set(path, bytes);
      }
      let receipt = item, result = manifest;
      if (carried.size !== files.size) {
        // Old Windows releases never shipped the browser extension directory.
        // Preserve the existing bridge and expose the full package as an update.
        const prior = { ...item, version: release.version, url: item.url.replaceAll(item.version, release.version) };
        const pkg = packageBytes(prior, carried);
        receipt = signed('package', { ...prior, bytes: pkg.bytes.length, sha256: pkg.sha256,
          manifestSha256: pkg.manifestSha256 }, signer);
        result = pkg.manifest;
      }
      const plan = { item: receipt, manifest: result, inputs, patches };
      const id = sha256(JSON.stringify(plan)).slice(0, 24);
      active.push(id);
      plans[id] = plan;
    }
    versions[release.version] = active;
  }
  return { schema: 1, versions, plans, notices };
}
