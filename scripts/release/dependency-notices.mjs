import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const json = file => JSON.parse(readFileSync(file, 'utf8'));
const slash = path => path.split(sep).join('/');

function packages(modules) {
  return readdirSync(modules, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isDirectory() || entry.name.startsWith('.')) return [];
    const path = join(modules, entry.name);
    if (entry.name.startsWith('@')) return packages(path);
    return [path];
  });
}

export function writeDependencyNotices(app, { includeNpm = true } = {}) {
  const directories = [join(app, 'node_modules'), join(app, 'runtime', 'npm')];
  const inventory = [];
  const native = [];
  if (includeNpm) inspect(directories[1]);
  for (const path of packages(directories[0])) inspect(path);

  function inspect(path) {
    const entries = readdirSync(path);
    const pkg = json(join(path, 'package.json'));
    if (pkg.name.startsWith('@anthropic-ai/')) throw Error('Unexpected Claude package in the payload');
    const files = entries.filter(name => /^(licen[cs]e|copying|notice|third[-_]party)/i.test(name));
    const location = slash(relative(app, path));
    inventory.push({ name: pkg.name, version: pkg.version, license: pkg.license ?? pkg.licenses ?? null,
      path: location, notices: files });
    if (pkg.name.startsWith('@img/sharp-') && entries.includes('versions.json')) {
      native.push({ package: pkg.name, version: pkg.version, libraries: json(join(path, 'versions.json')) });
    }
    if (entries.includes('node_modules')) {
      for (const child of packages(join(path, 'node_modules'))) inspect(child);
    }
  }

  if (native.length !== 1 || !native[0].libraries.vips) throw Error('Missing target libvips version metadata');
  inventory.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  writeFileSync(join(app, 'DEPENDENCY-LICENSES.json'), JSON.stringify(inventory, null, 2) + '\n');

  const destination = join(app, 'licenses');
  mkdirSync(destination);
  for (const file of ['GPL-3.0.txt', 'LGPL-3.0.txt', 'sharp-libvips-v1.3.5-NOTICES.md']) {
    copyFileSync(new URL('./licenses/' + file, import.meta.url), join(destination, file));
  }
  const target = native[0];
  const packagingVersion = target.package.startsWith('@img/sharp-libvips-') ? target.version : '1.3.5';
  if (packagingVersion !== '1.3.5' || target.libraries.vips !== '8.18.8') {
    throw Error('Refresh the pinned libvips notices and source links for the upgraded native package.');
  }
  writeFileSync(join(destination, 'LIBVIPS-SOURCE.md'), `# libvips and codecs in this installer

- Binary package: ${target.package}@${target.version}, with libvips ${target.libraries.vips}.
- libvips source: https://github.com/libvips/libvips/releases/tag/v${target.libraries.vips}
- Exact binary build recipe, dependency sources, pins, and patches: https://github.com/lovell/sharp-libvips/tree/v${packagingVersion}
- Windows build recipe for the Windows "web" DLL: https://github.com/libvips/build-win64-mxe/tree/v${target.libraries.vips}
- sharp source and binding: https://github.com/lovell/sharp/releases/tag/v${inventory.find(entry => entry.name === 'sharp').version}
- See the upstream third-party notices in this directory and the license files in the npm packages. libvips is available under LGPL 2.1 or later. This distribution provides the LGPL 3.0 and GPL 3.0 texts.

The sharp binding loads libvips as a shared library. Users may replace it with an ABI-compatible build at the corresponding library path under \`node_modules/@img/\`. Modification for personal use and reverse engineering to debug library modifications are permitted under the applicable licenses.

| Component | Version |
| --- | --- |
${Object.entries(target.libraries).map(([name, version]) => `| ${name} | ${version} |`).join('\n')}
`);
}
