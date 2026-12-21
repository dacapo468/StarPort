// Developer/test fixtures only. Production installations never populate the
// application tree. Download exactly the art referenced by this checkout.
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { check, sha256 } from '../../src/workshop/archive.mjs';
import { openPackage, parseJson, verifyCatalog } from '../../src/workshop/format.mjs';
import { WorkshopSources } from '../../src/workshop/sources.mjs';
import { catalogName } from '../../src/workshop/catalog-version.mjs';
import { isArtFile } from './official-art.mjs';

const root = resolve(import.meta.dirname, '../..');
const read = async name => parseJson(await readFile(join(root, 'src/workshop', name)));
const { version } = parseJson(await readFile(join(root, 'package.json')));
const doc = verifyCatalog(await read(catalogName(version)), await read('keys.json'));
const localDir = process.env.STARPORT_WORKSHOP_LOCAL_PACKAGES;
const sources = new WorkshopSources({ localDir });
let restored = 0;
for (const item of doc.items) {
  if (item.source !== 'official' || !['portrait', 'world'].includes(item.type)) continue;
  const entry = join(root, item.entry);
  if (!process.env.STARPORT_WORKSHOP_CHECK_ALL && await lstat(entry).catch(() => null)) continue;
  const { files } = await openPackage(await sources.get(item), item);
  for (const [path, bytes] of files) {
    if (!isArtFile(path)) continue;
    const target = join(root, path);
    const dir = dirname(target);
    await mkdir(dir, { recursive: true });
    check(relative(await realpath(root), await realpath(dir)).replaceAll('\\', '/') === dirname(path).replaceAll('\\', '/'),
      'Refusing to restore artwork through a link');
    const before = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (before) {
      check(before.isFile() && !before.isSymbolicLink() &&
        sha256(await readFile(target)) === sha256(bytes), 'Preserving changed file: ' + path);
      continue;
    }
    await writeFile(target, bytes, { flag: 'wx' });
    restored++;
  }
}
console.log('Restored ' + restored + ' test images from the signed Workshop catalog.');
