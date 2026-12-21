import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import semver from 'semver';
import { check } from './archive.mjs';
import { parseJson, verifyCatalog } from './format.mjs';

export const legacyVersion = '0.4.0';
export const catalogName = version => semver.gte(version, '0.5.0') ? 'catalog-v2.json' : 'catalog.json';
export const catalogEngine = version => {
  const parsed = semver.parse(version);
  check(parsed, 'Invalid target StarPort version.');
  const lower = parsed.prerelease.length ? version : parsed.major + '.' + parsed.minor + '.0';
  return '>=' + lower + ' <' + parsed.major + '.' + (parsed.minor + 1) + '.0';
};
export function validateCatalogEdition(document, name) {
  check(name === 'catalog-v2.json' || document.items.every(item => item.type !== 'theme'), '旧版工坊目录不能包含自由主题');
  return document;
}
export function readSeed(root, version, keys) {
  const name = catalogName(version);
  let content;
  let loaded = name;
  try { content = readFileSync(join(root, 'src/workshop', name)); }
  catch (error) {
    if (error.code !== 'ENOENT' || name === 'catalog.json') throw error;
    loaded = 'catalog.json';
    content = readFileSync(join(root, 'src/workshop', loaded));
  }
  return { name: loaded, content, document: validateCatalogEdition(verifyCatalog(parseJson(content), keys), loaded) };
}
export function assertCatalogEngine(document, version, requiredIds) {
  for (const id of requiredIds) {
    check(document.items.some(item => item.id === id && item.type === 'plugin' && item.source === 'official'),
      'The signed Workshop directory is missing ' + id);
  }
  for (const item of document.items) {
    check(semver.satisfies(version, item.engine), 'Workshop seed ' + item.id + ' is incompatible with StarPort ' + version + ' (' + item.engine + ')');
  }
  return document;
}
const legacyOfficialPlugins = new Set(['citation-check', 'computer-use', 'edge-bridge', 'focus-timer', 'latex']);
export function legacyEntries(items, prior) {
  const compatible = item => item.type !== 'theme' && semver.satisfies(legacyVersion, item.engine) &&
    (item.type !== 'plugin' || item.source !== 'official' || legacyOfficialPlugins.has(item.id));
  const legacy = new Map(prior.items.filter(compatible).map(item => [item.id, item]));
  for (const item of items) {
    if (compatible(item)) legacy.set(item.id, item);
  }
  return [...legacy.values()].sort((a, b) => a.id.localeCompare(b.id));
}
