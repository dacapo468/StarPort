import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { check, checkPath, packZip, sha256, themeBounds } from '../../src/workshop/archive.mjs';
import { canonical, makeManifest, verifyManifest } from '../../src/workshop/format.mjs';
import { regularFile } from '../../src/workshop/storage.mjs';

// Retired Computer Use receipts already occupy 0.4.0. Never give a different
// package the same version or bump a second time when rebuilding identical bytes.
export function computerPackageVersion(definition, files, previous) {
  if (!previous || semver.gt(definition.version, previous.version)) return definition.version;
  const candidate = packageBytes({ ...definition, version: previous.version }, files);
  return candidate.sha256 === previous.sha256 ? previous.version : semver.inc(previous.version, 'patch');
}

export function packageBytes(definition, files) {
  const identity = { dependencies: {}, capabilities: [], ...definition };
  const manifest = makeManifest(identity, files);
  verifyManifest(manifest, identity);
  const metadata = Buffer.from(canonical(manifest) + '\n');
  if (manifest.type === 'theme') {
    check(files.size < themeBounds.count &&
      [...files.values()].every(content => content.length <= themeBounds.file) &&
      [...files.values()].reduce((size, content) => size + content.length, metadata.length) <= themeBounds.expanded,
    'Theme package exceeds its expanded size limit.');
  }
  const bytes = packZip(new Map([['starport.json', metadata], ...files]));
  if (manifest.type === 'theme') check(bytes.length <= themeBounds.zip, 'Theme package exceeds 24 MiB.');
  return { manifest, metadata, bytes, sha256: sha256(bytes), manifestSha256: sha256(metadata) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, output] = process.argv.slice(2);
  check(folder && output, 'Usage: npm run workshop:pack -- <project> <output.zip>');
  const root = resolve(folder);
  const { files: paths, ...definition } = JSON.parse(readFileSync(resolve(root, 'workshop-package.json'), 'utf8'));
  check(Array.isArray(paths) && new Set(paths).size === paths.length, 'List each file explicitly.');
  const files = new Map();
  for (const path of paths) files.set(checkPath(path), await regularFile(root, path, 40 * 1024 * 1024));
  const { bytes, sha256: digest, manifest, manifestSha256 } = packageBytes(
    { capabilities: [], dependencies: {}, ...definition, source: 'community' }, files);
  if (manifest.type !== 'plugin') {
    check(manifest.type !== 'world', 'The built-in planet is reserved for official releases.');
    const { validateData } = await import('../../src/workshop/manager.mjs');
    await validateData({ type: manifest.type, source: 'community' }, manifest, files);
  }
  writeFileSync(output, bytes, { flag: 'wx' });
  const { files: _, schema, ...entry } = manifest;
  console.log(JSON.stringify({ ...entry, source: 'community', bytes: bytes.length, sha256: digest, manifestSha256 }, null, 2));
}
