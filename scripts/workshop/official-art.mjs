import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBuiltinPortraitCatalog } from '../../src/portrait-gallery.mjs';
import { BUILTIN_COMPANION_SPECS } from '../../src/workflows/builtin-gears.mjs';
import { companionWorldPack, worldAssetPack } from '../../public/world/art-packages.js';

const WORLD = 'public/world/';
const CREDIT = WORLD + 'CHARACTER-ART-LICENSE.md';
const GALLERY = WORLD + 'companion-portraits/gallery.json';
const worldFiles = /^(?:public\/)?world\/(?:assets\/[^/]+\.(?:png|webp)|companion-(?:portraits\/(?:gallery\/)?[^/]+|avatars\/[^/]+)\.png|companion-avatars\/default\/[^/]+\.webp)$/;
const license = 'See CHARACTER-ART-LICENSE.md and included notices';
const englishNames = {
  chatgpt: 'ChatGPT', claude: 'Claude', deepseek: 'DeepSeek', gemini: 'Gemini', glm: 'GLM',
  grok: 'Grok', hunyuan: 'Hunyuan', kimi: 'Kimi', minimax: 'MiniMax', qwen: 'Qwen',
};

export function isArtFile(relativePath) {
  return worldFiles.test(relativePath.replaceAll('\\', '/'));
}

export function officialArt(root) {
  const read = path => readFileSync(join(root, path));
  const credit = read(CREDIT);
  const gallery = read(GALLERY);
  const portraitDir = join(root, WORLD, 'companion-portraits');
  const definitions = [];
  const groups = new Map();
  const names = new Map(BUILTIN_COMPANION_SPECS.map(spec => [spec.id, [
    spec.name, englishNames[spec.avatarImage.slice(0, -4)],
  ]]));
  const groupNames = new Map([
    ['planet-room', ['客厅', 'Living Room']],
    ['planet-navigator-male', ['男领航员', 'Male Navigator']],
    ['planet-navigator-female', ['女领航员', 'Female Navigator']],
  ]);
  for (const spec of BUILTIN_COMPANION_SPECS) {
    const [name, en] = names.get(spec.id);
    const characterPack = companionWorldPack(spec.avatarImage);
    const sprite = characterPack.slice('planet-character-'.length);
    groupNames.set(characterPack, [name, en]);
    groupNames.set('planet-hug-male-' + sprite, ['男领航员和' + name + '贴贴', 'Male Navigator and ' + en + ' Hug']);
    groupNames.set('planet-hug-female-' + sprite, ['女领航员和' + name + '贴贴', 'Female Navigator and ' + en + ' Hug']);
  }
  function addWorldFile(id, path, entry = false) {
    let definition = groups.get(id);
    if (!definition) {
      const [name, en] = groupNames.get(id) || [id, id];
      definition = { id, type: 'world', title: '小星球 · ' + name, titleEn: 'Little Planet · ' + en,
        description: '小星球按需美术', descriptionEn: 'On-demand Little Planet artwork',
        target: { group: id.slice('planet-'.length) }, license,
        entry: path, files: new Map([[CREDIT, credit], [GALLERY, gallery]]) };
      groups.set(id, definition);
    }
    if (entry) definition.entry = path;
    definition.files.set(path, read(path));
  }
  for (const [companion, set] of readBuiltinPortraitCatalog(portraitDir, { includeMissing: true })) {
    const [name, en] = names.get(companion);
    for (const item of set.items) {
      const path = 'public' + item.src;
      definitions.push({
        id: item.packageId, type: 'portrait', title: name + ' · ' + item.name, titleEn: en + ' · ' + item.nameEn,
        description: item.credit, descriptionEn: item.credit.replace('原画', 'Illustration')
          .replace('原设', 'Original design').replace('星港绘制', 'Art by StarPort'),
        author: item.credit === '星港绘制' ? 'StarPort' : item.credit.split(' · ').at(-1),
        target: { companion, file: item.file, default: item.id === set.recommended },
        license, entry: path, files: new Map([[CREDIT, credit], [GALLERY, gallery], [path, read(path)]]),
      });
    }
    const avatar = set.original.file;
    addWorldFile(companionWorldPack(avatar), WORLD + 'companion-avatars/' + avatar);
  }
  const manifest = JSON.parse(read(WORLD + 'assets/manifest.json'));
  for (const item of manifest.assets) {
    const group = worldAssetPack(item.id);
    const representative = item.id === 'living_room_floor_topdown' || item.id.endsWith('_idle') || item.id.endsWith('_c1');
    addWorldFile(group, WORLD + 'assets/' + item.file, representative);
    if (item.webp) addWorldFile(group, WORLD + 'assets/' + item.webp);
  }
  for (const definition of groups.values()) {
    const notice = definition.id.startsWith('planet-character-') ? 'companion-avatars/LICENSE.txt' : 'assets/LICENSE.txt';
    definition.files.set(WORLD + notice, read(WORLD + notice));
  }
  return [...definitions, ...groups.values()];
}
