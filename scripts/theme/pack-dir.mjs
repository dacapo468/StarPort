import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, checkPath, themeBounds } from '../../src/workshop/archive.mjs';
import { parseJson } from '../../src/workshop/format.mjs';
import { atomicWrite, regularFile } from '../../src/workshop/storage.mjs';
import { engine } from '../../src/themes/engine.mjs';
import { exportThemePack, mediaRefs, validateThemePack } from '../../src/themes/pack.mjs';

export async function packDirectory(path, warn) {
  const dir = await realpath(path);
  const raw = await regularFile(dir, 'theme.json', engine.limits.configBytes);
  const config = engine.validate(parseJson(raw, engine.limits.configBytes), name => !!checkPath(name));
  check(config, 'theme.json 配置或媒体引用无效', 422);
  const names = mediaRefs(config);
  check(names.length + 2 <= themeBounds.count, '主题包包含过多文件', 413);
  const files = new Map([['theme.json', raw]]);
  let size = raw.length;
  for (const name of names) {
    const bytes = await regularFile(dir, name, themeBounds.file);
    size += bytes.length;
    check(size <= themeBounds.expanded, '主题包过大', 413);
    files.set(name, bytes);
  }
  const { theme, media } = await validateThemePack({ type: 'theme' }, files, { normalize: true, warn });
  return exportThemePack(theme, id => media.get(id));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [path, output, ...extra] = process.argv.slice(2);
    check(path && !extra.length, '用法 node scripts/theme/pack-dir.mjs <目录> [输出.zip]');
    const zip = await packDirectory(path, warning => console.warn(warning));
    const out = output ? resolve(output) : resolve(path) + '.zip';
    await atomicWrite(out, zip);
    console.log(out);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
