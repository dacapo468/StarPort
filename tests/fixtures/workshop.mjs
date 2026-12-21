import { catalogEngine, catalogName } from '../../src/workshop/catalog-version.mjs';
import manifest from '../../package.json' with { type: 'json' };
import { generateKeyPairSync } from 'node:crypto';
import { packageBytes } from '../../scripts/workshop/pack.mjs';
import { signed } from '../../scripts/workshop/signing.mjs';
import { mirrorName } from '../../src/workshop/sources.mjs';

export const currentCatalog = catalogName(manifest.version);

export function publisher(engine = catalogEngine(manifest.version)) {
  const pairs = { official: generateKeyPairSync('ed25519'), catalog: generateKeyPairSync('ed25519') };
  const keys = Object.fromEntries(Object.entries(pairs).map(([name, pair]) =>
    [name, pair.publicKey.export({ type: 'spki', format: 'pem' })]));
  const packets = new Map();
  const sign = (kind, value, role = 'catalog') => signed(kind, value, pairs[role].privateKey);
  const catalog = (items, sequence = 1) => sign('catalog', { schema: 1, sequence, items });
  function release(options = {}, files) {
    const { id = 'notes-checker', version = '1.0.0', type = 'plugin', source = 'community' } = options;
    const row = {
      id, version, source, type, title: id, titleEn: id, description: '测试包', descriptionEn: 'Test package',
      author: 'Fixture', license: 'MIT', discussion: 'https://github.com/example/project/discussions/123',
      url: 'https://github.com/example/project/releases/download/v' + version + '/' + id + '.zip',
      engine, dependencies: {}, capabilities: [], entry: 'main.mjs',
      ...(source === 'community' && type === 'plugin' ? { reviewed: true } : {}), ...options,
    };
    const content = files ?? new Map([
      ['main.mjs', Buffer.from(`import {value} from './parts/version.mjs';
export const name=${JSON.stringify(id)};
export const inject=['routes'];
export function apply(ctx){
  ctx.routes.add('/api/user-plugins/'+name+'/version',()=>({data:value}));
}`)],
      ['parts/version.mjs', Buffer.from('export const value=' + JSON.stringify(version) + ';')],
    ]);
    const pkg = packageBytes(row, content);
    const item = sign('package', { ...row, bytes: pkg.bytes.length, sha256: pkg.sha256, manifestSha256: pkg.manifestSha256 },
      row.source === 'official' ? 'official' : 'catalog');
    packets.set('/' + mirrorName(item), pkg.bytes);
    return item;
  }
  return { keys, sign, catalog, release, packets, privateKey: pairs.catalog.privateKey };
}

export const confirmation = ({ version, sha256 }) => ({ version, sha256, confirmed: true });
