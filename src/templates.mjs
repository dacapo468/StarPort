// Companion packages and conversion of legacy template bundles.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { customPortraitDirectory, exportedPortrait } from './portrait-gallery.mjs';
import { sanitizeBondPack } from '../public/world/engine/bond-pack.js';
import { BOND_PACK_LIMIT, importedBondAsset, readBondAsset, writeBondAsset } from './bond-assets.mjs';
import { withTx } from './intimacy.mjs';
import { isProviderId } from './provider-ids.mjs';
import { redact } from './process.mjs';
import { companionData, companionOptions, gearId, isReadOnlyRoomConfig, memberConfigData, retargetRoomPermissions, workflowData, triggerData } from './workflows/records.mjs';
import {
  DEFAULT_RANDOM_CONFIG,
  REALMS,
  presetLayout,
  sanitizeRandomConfig,
  sanitizeLayout,
} from './plugins/world.mjs';

// Gear-only records inherit permissions after export, import and room creation.
function templateMemberConfig(raw, fallback) {
  const inherits = raw.gearId != null && !Object.hasOwn(raw, 'access') &&
    !Object.hasOwn(raw, 'options') && raw.readOnlyLocked !== true;
  const clean = memberConfigData(inherits ? { ...raw, options: {} } : raw, fallback, null);
  if (inherits) {
    delete clean.access;
    delete clean.options;
  } else if (raw.permissionProvider === clean.provider) {
    clean.permissionProvider = clean.provider;
  }
  return clean;
}

const ROOM_TEMPLATES_KEY = 'templates.rooms';
const BUILTIN_OVERRIDE_KEY = 'templates.builtinDefaultRoom';

const BUILTIN_STANDARD_PORTRAITS = new Set([
  'claude.png',
  'chatgpt.png',
  'gemini.png',
  'deepseek.png',
  'kimi.png',
  'glm.png',
  'qwen.png',
  'grok.png',
  'hunyuan.png',
  'minimax.png',
]);

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function mappedCompanion(id, slots) {
  if (typeof id !== 'string') return null;
  return slots.get(id) || slots.get(id.replace(/^comp:/, '')) || null;
}

function mapFurnitureCompanions(item, slots) {
  const resident = id => {
    const target = mappedCompanion(id, slots);
    return target ? 'comp:' + target : null;
  };
  const group = Array.isArray(item.companionIds)
    ? [...new Set(item.companionIds.map(resident).filter(Boolean))]
    : null;
  return { ...item, companionId: resident(item.companionId) || group?.[0] || null,
    ...(group ? { companionIds: group } : {}) };
}

function safeImageFilename(raw) {
  const name = basename(String(raw || '').trim());
  if (!name || !/^[\w.\-\u4e00-\u9fa5 ()]{1,160}\.(?:png|webp|jpe?g|gif)$/i.test(name) || name.includes('..')) {
    throw fail('图片文件名无效');
  }
  return name;
}

function safeVrmFilename(raw) {
  const name = basename(String(raw || '').trim());
  if (!name || !/^[\w.\-\u4e00-\u9fa5 ()]{1,160}\.vrm$/i.test(name) || name.includes('..')) {
    throw fail('VRM 文件名无效');
  }
  return name;
}

function safePropFilename(raw) {
  const name = basename(String(raw || '').trim());
  if (!name || !/^[\w.\-\u4e00-\u9fa5 ()]{1,160}\.glb$/i.test(name) || name.includes('..')) {
    throw fail('摆件 GLB 文件名无效');
  }
  return name;
}

function imageMime(filename) {
  const ext = extname(filename).toLowerCase();
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function verifyImageBytes(buf) {
  const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';
  const isGif = buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8';
  return isPng || isJpg || isWebp || isGif;
}

function verifyGlbBytes(buf) {
  return buf.length >= 20 && buf.subarray(0, 4).toString('ascii') === 'glTF';
}

function bondMediaSlots(pack) {
  return new Map([
    ...(pack?.moments || []).map(item => [item.media, 'moment']),
    ...Object.values(pack?.voices || {}).map(path => [path, 'voice']),
    ...Object.values(pack?.expressions || {}).map(path => [path, 'image']),
    ...(pack?.keepsakes || []).filter(item => item.image).map(item => [item.image, 'image']),
  ]);
}

function accountBondBytes(budget, bytes) {
  budget.bytes += bytes;
  if (budget.bytes > BOND_PACK_LIMIT) throw fail('羁绊媒体整包超过 48 MiB', 413);
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function cleanString(v, max = 200, fallback = '') {
  if (typeof v !== 'string') return fallback;
  return redact(v.replace(/\0/g, '').trim()).slice(0, max);
}

export class TemplatesManager {
  constructor({ store, workflows, dataDir }) {
    this.store = store;
    this.workflows = workflows;
    workflows.reconcileTemplateGears = (id, first, removed, nextById) => this.reconcileTemplateGears(id, first, removed, nextById);
    this.dataDir = dataDir;
    this.worldDir = join(dataDir, 'world');
    this.avatarsDir = join(this.worldDir, 'avatars');
    this.portraitsDir = join(this.worldDir, 'portraits');
    this.companionAvatarsDir = join(this.worldDir, 'companion-avatars');
    this.propsDir = join(this.worldDir, 'props');
    this.bondAssetsDir = join(this.worldDir, 'bond-assets');
    mkdirSync(this.avatarsDir, { recursive: true });
    mkdirSync(this.portraitsDir, { recursive: true });
    mkdirSync(this.companionAvatarsDir, { recursive: true });
    mkdirSync(this.propsDir, { recursive: true });
  }

  // --- World Settings Helpers --------------------------------------------------------------
  avatarBindings() {
    return { ...(this.store.setting('world.avatarBindings', {}) || {}) };
  }
  portraitBindings() {
    return { ...(this.store.setting('world.portraitBindings', {}) || {}) };
  }
  companionBehaviors() {
    return { ...(this.store.setting('world.companionBehaviors', {}) || {}) };
  }
  readAssetIfPresent(dir, filename, maxBytes = 48 * 1024 * 1024) {
    if (!filename) return null;
    const base = basename(filename);
    const full = resolve(dir, base);
    const root = resolve(dir);
    if (full !== join(root, base) && !full.startsWith(root + sep)) return null;
    if (!existsSync(full)) return null;
    try {
      const buf = readFileSync(full);
      if (!buf.length || buf.length > maxBytes) return null;
      return {
        filename: base,
        sha256: sha256Hex(buf),
        dataBase64: buf.toString('base64'),
      };
    } catch {
      return null;
    }
  }

  stageImportedAsset(files, dir, rawAsset, { kind = 'image', maxBytes = 48 * 1024 * 1024 } = {}) {
    if (!rawAsset || typeof rawAsset !== 'object' || typeof rawAsset.dataBase64 !== 'string') return '';
    const safeName = kind === 'vrm'
      ? safeVrmFilename(rawAsset.filename)
      : kind === 'prop'
        ? safePropFilename(rawAsset.filename)
        : safeImageFilename(rawAsset.filename);
    const cleanB64 = rawAsset.dataBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (!buf.length || buf.length > maxBytes) throw fail(`导入的资源文件过大或为空：${safeName}`);
    if ((kind === 'vrm' || kind === 'prop') && !verifyGlbBytes(buf)) throw fail(`导入的 3D 模型文件格式无效：${safeName}`);
    if (kind === 'image' && !verifyImageBytes(buf)) throw fail(`导入的图片文件格式无效：${safeName}`);

    const target = join(dir, safeName);
    const existing = files.get(target) || (existsSync(target) ? readFileSync(target) : null);
    if (existing?.equals(buf)) return safeName;
    const ext = extname(safeName);
    const name = existing ? sha256Hex(buf) + ext : safeName;
    files.set(join(dir, name), buf);
    return name;
  }

  commitImport(files, create) {
    const written = [];
    try {
      for (const [file, bytes] of files) {
        if (resolve(file, '..') === resolve(this.bondAssetsDir)) {
          const target = writeBondAsset(this.dataDir, basename(file), bytes.bytes, bytes.slot);
          if (target) written.push(target);
          continue;
        }
        if (existsSync(file) && readFileSync(file).equals(bytes)) continue;
        mkdirSync(resolve(file, '..'), { recursive: true });
        writeFileSync(file, bytes, { flag: 'wx' });
        written.push(file);
      }
      return withTx(this.store.db, create);
    } catch (error) {
      for (const file of written) try { unlinkSync(file); } catch {}
      throw error;
    }
  }

  portableBondAssets(packs, budget = { bytes: 0 }) {
    const paths = new Map();
    for (const pack of packs) {
      for (const [path, slot] of bondMediaSlots(sanitizeBondPack(pack, { strict: false }))) {
        if (paths.get(path) !== 'image') paths.set(path, slot);
      }
    }
    return Object.fromEntries([...paths].flatMap(([path, slot]) => {
      try {
        const filename = basename(path);
        const asset = readBondAsset(this.dataDir, filename, slot);
        if (!asset) return [];
        accountBondBytes(budget, asset.bytes.length);
        return [[path, { filename, dataBase64: asset.bytes.toString('base64') }]];
      } catch (err) {
        if (err.status === 400) return [];
        throw err;
      }
    }));
  }

  importBondPack(raw, assets, files, declared, budget, retiredMedia) {
    const pack = sanitizeBondPack(raw, { retiredMedia });
    const remap = new Map();
    for (const [path, slot] of bondMediaSlots(pack)) {
      const first = !declared.has(path);
      declared.add(path);
      if (!Object.hasOwn(assets, path)) continue;
      const asset = importedBondAsset(basename(path), assets[path]?.dataBase64, slot);
      if (first) accountBondBytes(budget, asset.bytes.length);
      files.set(join(this.bondAssetsDir, asset.name), { bytes: asset.bytes, slot });
      remap.set(path, 'assets/' + asset.name);
    }
    if (pack?.expressions) pack.expressions = Object.fromEntries(Object.entries(pack.expressions)
      .filter(([, path]) => remap.has(path)).map(([slot, path]) => [slot, remap.get(path)]));
    if (pack?.keepsakes) pack.keepsakes = pack.keepsakes.map(item => ({ ...item, image: remap.get(item.image) ?? null }));
    if (pack?.moments) pack.moments = pack.moments.filter(item => remap.has(item.media))
      .map(item => ({ ...item, media: remap.get(item.media) }));
    if (pack?.voices) pack.voices = Object.fromEntries(Object.entries(pack.voices)
      .filter(([, path]) => remap.has(path)).map(([slot, path]) => [slot, remap.get(path)]));
    return pack;
  }

  checkBondAssets(assets, paths, retiredMedia) {
    for (const name of Object.keys(assets)) if (!paths.has(name) && !retiredMedia.has(name)) throw fail('羁绊媒体未登记');
  }

  reconcileTemplateGears(id, first, removed, nextById = null) {
    const rewrite = template => {
      for (const member of template?.members || []) {
        if (member.companionId !== id || !member.config) continue;
        if (nextById && (Array.isArray(member.config.gears) || !first)) {
          Object.assign(member.config, { gears: [...nextById.values()], gearVersion: 2 });
        }
        if (!first) {
          const provider = this.workflows.companion(id).provider;
          const origin = member.config.permissionProvider || member.config.provider;
          if (origin !== provider) retargetRoomPermissions(member.config, origin, provider);
          Object.assign(member.config, { gearId: null, gearProvider: provider, provider, model: '', effort: '', service: '' });
          continue;
        }
        if (!member.config.gearId) continue;
        const target = removed.has(member.config.gearId) ? first : nextById?.get(member.config.gearId);
        if (!target) continue;
        if (removed.has(member.config.gearId) || member.config.provider !== target.provider) {
          const origin = member.config.permissionProvider || member.config.provider;
          if (origin !== target.provider) retargetRoomPermissions(member.config, origin, target.provider);
          Object.assign(member.config, {
            gearId: target.id,
            provider: target.provider,
            model: target.model || '',
            effort: target.effort || '',
            service: target.service || ''
          });
        }
      }
      return template;
    };
    const rooms=this.store.setting(ROOM_TEMPLATES_KEY,null);
    if(Array.isArray(rooms))this.store.setSetting(ROOM_TEMPLATES_KEY,rooms.map(rewrite));
    const builtin=this.store.setting(BUILTIN_OVERRIDE_KEY,null);
    if(builtin)this.store.setSetting(BUILTIN_OVERRIDE_KEY,rewrite(builtin));
  }

  companionTemplateRecord(comp) {
    if (!comp) return null;
    const pBindings = this.portraitBindings();
    const aBindings = this.avatarBindings();
    const bBindings = this.companionBehaviors();
    const beh = bBindings[comp.id] || { mode: 'desk', randomConfig: { ...DEFAULT_RANDOM_CONFIG } };
    return {
      id: comp.id,
      bondPack: sanitizeBondPack(comp.bondPack, { strict: false }),
      name: comp.name,
      avatar: comp.avatar || '🤖',
      avatarImage: comp.avatarImage || '',
      role: comp.role || '',
      persona: comp.persona || '',
      provider: comp.provider,
      model: comp.model || '',
      effort: comp.effort || '',
      service: comp.service || '',
      worldChatProfileId: comp.worldChatProfileId || '',
      worldChatEffort: comp.worldChatEffort || '',
      ...(Array.isArray(comp.gears) ? { gearVersion: comp.gearVersion, gears: comp.gears } : {}),
      access: comp.access || 'workspace',
      options: comp.rawOptions ?? comp.options ?? {},
      ...(comp.legacyReadOnly?{legacyReadOnly:true}:{}),
      portrait: pBindings[comp.id] || '',
      vrm: aBindings[comp.id] || '',
      behavior: {
        mode: ['desk', 'stroll', 'stand', 'random'].includes(beh.mode) ? beh.mode : 'desk',
        randomConfig: sanitizeRandomConfig(beh.randomConfig, DEFAULT_RANDOM_CONFIG),
      },
    };
  }

  listCompanionTemplates() {
    return this.workflows.companions().map(c => this.companionTemplateRecord(c));
  }

  exportCompanionTemplate(id, { includeBuiltinAssets = false, bondBudget } = {}) {
    const comp = this.workflows.companion(id);
    if (!comp) throw fail('伙伴不存在', 404);
    const tpl = this.companionTemplateRecord(comp);
    const { id: _internalId, vrm: _legacyVrm, ...portable } = tpl;
    const assets = {};
    const bond = this.portableBondAssets([portable.bondPack], bondBudget);
    if (Object.keys(bond).length) assets.bond = bond;

    if (portable.avatarImage) {
      const av = this.readAssetIfPresent(this.companionAvatarsDir, portable.avatarImage, 12 * 1024 * 1024);
      if (av) assets.avatarImage = { ...av, mime: imageMime(av.filename) };
    }
    const portrait = exportedPortrait(this.store, id, portable.portrait);
    portable.portrait = portrait.filename;
    if (portable.portrait && (includeBuiltinAssets || !BUILTIN_STANDARD_PORTRAITS.has(portable.portrait))) {
      const dir = portrait.custom ? customPortraitDirectory(this.worldDir, id) : this.portraitsDir;
      const pt = this.readAssetIfPresent(dir, portable.portrait, 24 * 1024 * 1024);
      if (pt) assets.portrait = { ...pt, mime: imageMime(pt.filename) };
    }

    return {
      format: 'starport-companion-template',
      version: 1,
      exportedAt: new Date().toISOString(),
      template: {
        ...portable,
        name: cleanString(portable.name, 40, '伙伴'),
        persona: cleanString(portable.persona, 4000, ''),
        role: cleanString(portable.role, 80, ''),
      },
      assets,
    };
  }

  exportAllCompanionTemplates({ ids = null, includeBuiltinAssets = false } = {}) {
    const list = Array.isArray(ids) && ids.length
      ? ids.map(id => this.workflows.companion(id)).filter(Boolean)
      : this.workflows.companions();
    const bondBudget = { bytes: 0 };
    const items = list.map(c => this.exportCompanionTemplate(c.id, { includeBuiltinAssets, bondBudget }));
    return {
      format: 'starport-companion-pack',
      version: 1,
      exportedAt: new Date().toISOString(),
      items,
    };
  }

  importOneCompanionObject(entry) {
    const files = new Map();
    return this.commitImport(files, this.prepareCompanionImport(entry, files));
  }

  prepareCompanionImport(entry, files, bondBudget = { bytes: 0 }) {
    if (!entry || typeof entry !== 'object') throw fail('伙伴包内容无效');
    const rawTpl = entry.template && typeof entry.template === 'object' ? entry.template : entry;
    const assets = entry.assets && typeof entry.assets === 'object' ? entry.assets : {};

    let avatarImage = cleanString(rawTpl.avatarImage, 200, '');
    if (assets.avatarImage?.dataBase64) {
      avatarImage = this.stageImportedAsset(files, this.companionAvatarsDir, assets.avatarImage, {
        kind: 'image',
        maxBytes: 12 * 1024 * 1024,
      });
    } else if (avatarImage) {
      avatarImage = safeImageFilename(avatarImage);
      if (!existsSync(join(this.companionAvatarsDir, avatarImage))) avatarImage = '';
    }

    let portrait = cleanString(rawTpl.portrait, 200, '');
    if (assets.portrait?.dataBase64) {
      portrait = this.stageImportedAsset(files, this.portraitsDir, assets.portrait, {
        kind: 'image',
        maxBytes: 24 * 1024 * 1024,
      });
    } else if (portrait) {
      portrait = safeImageFilename(portrait);
      if (!existsSync(join(this.portraitsDir, portrait))) portrait = '';
    }

    let vrm = cleanString(rawTpl.vrm, 200, '');
    if (assets.vrm?.dataBase64) {
      vrm = this.stageImportedAsset(files, this.avatarsDir, assets.vrm, {
        kind: 'vrm',
        maxBytes: 48 * 1024 * 1024,
      });
    } else if (vrm) {
      vrm = safeVrmFilename(vrm);
      if (!existsSync(join(this.avatarsDir, vrm))) vrm = '';
    }

    const declared = new Set(), retiredMedia = new Set();
    const bondPack = this.importBondPack(rawTpl.bondPack, assets.bond || {}, files, declared, bondBudget, retiredMedia);
    this.checkBondAssets(assets.bond || {}, declared, retiredMedia);
    const provider = isProviderId(rawTpl.provider) ? rawTpl.provider : 'codex';
    const validated = companionData({
      name: cleanString(rawTpl.name, 40, '导入伙伴'),
      avatar: cleanString(rawTpl.avatar, 16, '🤖') || '🤖',
      avatarImage,
      bondPack,
      role: cleanString(rawTpl.role, 80, ''),
      persona: cleanString(rawTpl.persona, 4000, ''),
      provider,
      model: cleanString(rawTpl.model, 200, ''),
      effort: cleanString(rawTpl.effort, 100, ''),
      service: cleanString(rawTpl.service, 200, ''),
      worldChatProfileId: rawTpl.worldChatProfileId,
      worldChatEffort: rawTpl.worldChatEffort,
      ...(Object.hasOwn(rawTpl, 'gears') && rawTpl.gears !== undefined ? { gearVersion: rawTpl.gearVersion, gears: rawTpl.gears } : {}),
      access: ['readonly', 'workspace', 'full'].includes(rawTpl.access) ? rawTpl.access : 'workspace',
      options: rawTpl.options && typeof rawTpl.options === 'object' ? rawTpl.options : null,
    }, null, { allowLegacyGears: true });

    return () => {
      const created = this.workflows.createCompanion(validated, { allowLegacyGears: true, legacyReadOnly: rawTpl.legacyReadOnly===true });
      if (portrait) {
        const pBindings = this.portraitBindings();
        pBindings[created.id] = portrait;
        this.store.setSetting('world.portraitBindings', pBindings);
      }
      if (vrm) {
        const aBindings = this.avatarBindings();
        aBindings[created.id] = vrm;
        this.store.setSetting('world.avatarBindings', aBindings);
      }
      if (rawTpl.behavior && typeof rawTpl.behavior === 'object') {
        const bBindings = this.companionBehaviors();
        const mode = ['desk', 'stroll', 'stand', 'random'].includes(rawTpl.behavior.mode)
          ? rawTpl.behavior.mode
          : 'desk';
        bBindings[created.id] = {
          mode,
          randomConfig: sanitizeRandomConfig(rawTpl.behavior.randomConfig, DEFAULT_RANDOM_CONFIG),
        };
        this.store.setSetting('world.companionBehaviors', bBindings);
      }
      return this.companionTemplateRecord(created);
    };
  }

  importCompanionTemplates(payload) {
    if (!payload || typeof payload !== 'object') throw fail('请选择有效的星港伙伴包（.json）');
    if (payload.format === 'starport-companion-pack' && Array.isArray(payload.items)) {
      if (!payload.items.length || payload.items.length > 64) throw fail('伙伴包内的伙伴数量超出范围（1–64）');
      const files = new Map();
      const bondBudget = { bytes: 0 };
      const create = payload.items.map(item => this.prepareCompanionImport(item, files, bondBudget));
      const imported = this.commitImport(files, () => create.map(fn => fn()));
      return { imported, templates: this.listCompanionTemplates() };
    }
    if (
      payload.format === 'starport-companion-template' ||
      (payload.template && typeof payload.template === 'object') ||
      typeof payload.name === 'string'
    ) {
      const one = this.importOneCompanionObject(payload);
      return { imported: [one], templates: this.listCompanionTemplates() };
    }
    throw fail('无法识别的伙伴包格式');
  }

  // --- Room Templates ----------------------------------------------------------------------
  sanitizeRoomTemplateInput(raw = {}, previous = null) {
    const next = { ...previous, ...raw };
    const name = cleanString(next.name, 80, '');
    if (!name) throw fail('请输入模板名称');
    const description = cleanString(next.description, 600, '');
    const validRealms = new Set(REALMS);
    const realm = validRealms.has(next.realm) ? next.realm : (previous?.realm || 'floating-isle');

    const rawMembers = Array.isArray(next.members) ? next.members : (previous?.members || []);
    if (rawMembers.length > 32) throw fail('单个模板最多包含 32 位伙伴');
    const seenSlots = new Set();
    const members = [];
    for (let i = 0; i < rawMembers.length; i++) {
      const m = rawMembers[i];
      if (!m || typeof m !== 'object') continue;
      const baseComp = m.companionId ? this.workflows.companion(m.companionId) : null;
      const cfgIn = m.config && typeof m.config === 'object' ? m.config : m;
      const fallback = baseComp ? this.companionTemplateRecord(baseComp) : { provider: 'codex', name: `伙伴 ${i + 1}`, avatar: '🤖' };
      const gearRef = cfgIn.gearId != null ? gearId(cfgIn.gearId) : null;
      const gear = gearRef && baseComp && (baseComp.gears.find(gear => gear.id === gearRef) || baseComp.gears[0]);
      const provider = gear?.provider || cfgIn.provider || fallback.provider || 'codex';
      const permissions = { ...cfgIn };
      const origin = cfgIn.permissionProvider || cfgIn.provider || provider;
      if (origin !== provider) retargetRoomPermissions(permissions, origin, provider);
      const cleanCfg = templateMemberConfig({
        name: cfgIn.name ?? fallback.name,
        avatar: cfgIn.avatar ?? fallback.avatar ?? '🤖',
        avatarImage: cfgIn.avatarImage ?? fallback.avatarImage ?? '',
        role: cfgIn.role ?? fallback.role ?? '',
        persona: cfgIn.persona ?? fallback.persona ?? '',
        provider,
        model: gear?.model ?? cfgIn.model ?? fallback.model ?? '',
        effort: gear?.effort ?? cfgIn.effort ?? fallback.effort ?? '',
        service: gear?.service ?? cfgIn.service ?? fallback.service ?? '',
        ...(gearRef ? {
          gearId: gearRef,
          ...Object.fromEntries(['access', 'options', 'permissionProvider', 'readOnlyLocked']
            .filter(key => Object.hasOwn(permissions, key)).map(key => [key, permissions[key]]))
        } : {
          access: permissions.access || fallback.access || 'workspace',
          options: permissions.options ?? fallback.options ?? {},
          readOnlyLocked: permissions.readOnlyLocked
        }),
        portrait: cfgIn.portrait ?? fallback.portrait ?? '',
        vrm: cfgIn.vrm ?? fallback.vrm ?? '',
        behavior: cfgIn.behavior ?? fallback.behavior ?? { mode: 'desk', randomConfig: { ...DEFAULT_RANDOM_CONFIG } },
      }, fallback);
      if (baseComp && !baseComp.gears.length) Object.assign(cleanCfg, {
        gearId: null, gears: [], gearProvider: baseComp.provider, gearVersion: 2, model: '', effort: '', service: ''
      });
      else if (gearRef) {
        cleanCfg.gearId = gear?.id || gearRef;
        if (gear) Object.assign(cleanCfg, {
          gearVersion: baseComp.gearVersion, gears: baseComp.gears, gearProvider: baseComp.provider
        });
      }
      if (!baseComp && Array.isArray(cfgIn.gears)) {
        const recorded = companionData({
          name: cleanCfg.name, provider: cfgIn.gearProvider || cleanCfg.provider,
          model: cleanCfg.model, effort: cleanCfg.effort, service: cleanCfg.service,
          gearVersion: cfgIn.gearVersion, gears: cfgIn.gears
        }, null, { allowLegacyGears: true });
        Object.assign(cleanCfg, { gearVersion: recorded.gearVersion, gears: recorded.gears, gearProvider: recorded.provider });
      }
      cleanCfg.bondPack = sanitizeBondPack(Object.hasOwn(cfgIn,'bondPack') ? cfgIn.bondPack : fallback.bondPack, { strict: false });
      let slotId = cleanString(m.slotId || m.companionId || `slot_${i + 1}`, 80, `slot_${i + 1}`);
      if (seenSlots.has(slotId)) slotId = `${slotId}_${i + 1}`;
      seenSlots.add(slotId);
      members.push({
        slotId,
        companionId: baseComp ? baseComp.id : (cleanString(m.companionId, 80, '') || null),
        memory: {
          read: m.memory?.read !== false,
          propose: m.memory?.propose !== false,
        },
        config: cleanCfg,
      });
    }

    const slotIds=new Set(members.flatMap(member=>[member.slotId,member.companionId].filter(Boolean)));
    // Sanitize optional embedded workflows
    const rawWorkflows = Array.isArray(next.workflows) ? next.workflows.slice(0, 16) : [];
    const workflows = rawWorkflows.map(wfItem => {
      const def = workflowData(wfItem.definition || wfItem);
      const trigger = triggerData(wfItem.trigger || { type: 'manual' });
      const rawAssign = wfItem.assignments && typeof wfItem.assignments === 'object' ? wfItem.assignments : {};
      const assignments = {};
      for (const st of def.stages) {
        for (const pos of st.positions) {
          const holder = rawAssign[pos.id];
          assignments[pos.id] = slotIds.has(holder) ? holder : null;
        }
      }
      return {
        definition: def,
        trigger,
        enabled: wfItem.enabled === true,
        assignments,
        ...(wfItem.outputMode==='new_chat'?{outputMode:'new_chat'}:{}),
      };
    });

    // Sanitize optional 3D layout snapshot (stripping machine-specific host-pc label)
    let layout = null;
    if (next.layout && typeof next.layout === 'object' && !Array.isArray(next.layout)) {
      const items = Array.isArray(next.layout.items)
        ? next.layout.items.slice(0, 80).map(it => ({
            ...it,
            ...(it?.kind === 'host-pc' ? { label: '' } : {}),
          }))
        : [];
      const terrain = Array.isArray(next.layout.terrain) ? next.layout.terrain.slice(0, 48) : [];
      const residents = Array.isArray(next.layout.residents) ? next.layout.residents.slice(0, 32) : [];
      layout = {
        realm: validRealms.has(next.layout.realm) ? next.layout.realm : realm,
        spawn: next.layout.spawn || { x: 0, z: 4.2, rot: 0 },
        randomDefaults: sanitizeRandomConfig(next.layout.randomDefaults, DEFAULT_RANDOM_CONFIG),
        terrain,
        items,
        residents,
      };
    }

    return {
      name,
      description,
      realm: layout?.realm || realm,
      ...(next.imported===true?{imported:true}:{}),
      members,
      workflows,
      layout,
      updatedAt: new Date().toISOString(),
    };
  }

  remapRoomSlots(tpl) {
    const slots = new Map();
    for (const [i, member] of tpl.members.entries()) {
      const slot = 'slot_' + (i + 1);
      slots.set(member.slotId, slot);
      if (member.companionId) slots.set(member.companionId, slot);
      member.slotId = slot;
      delete member.companionId;
    }
    const reference = id => mappedCompanion(id, slots);
    for (const workflow of tpl.workflows) {
      workflow.assignments = Object.fromEntries(Object.entries(workflow.assignments).map(([id, value]) => [id, reference(value) || null]));
    }
    if (!tpl.layout) return;
    const layout = sanitizeLayout(tpl.layout);
    layout.residents = layout.residents.flatMap(resident => {
      const slot = reference(resident.id) || reference(resident.companionId);
      if (!slot) return [];
      const { companionId: _, pairPartnerId, ...data } = resident;
      const partner = reference(pairPartnerId);
      return [{ ...data, id: 'comp:' + slot, ...(partner?{pairPartnerId:'comp:'+partner}:{}) }];
    });
    layout.items = layout.items.map(item => mapFurnitureCompanions(item, slots));
    tpl.layout = layout;
  }

  prepareRoomImport(entry, files, bondBudget = { bytes: 0 }) {
    if (!entry || typeof entry !== 'object') throw fail('模板文件内容无效');
    const rawTpl = entry.template && typeof entry.template === 'object' ? entry.template : entry;
    const assets = entry.assets && typeof entry.assets === 'object' ? entry.assets : {};

    const avatarMap = new Map();
    for (const [origName, asset] of Object.entries(assets.companionAvatars || {})) {
      const savedName = this.stageImportedAsset(files, this.companionAvatarsDir, asset, { kind: 'image', maxBytes: 12 * 1024 * 1024 });
      if (savedName) avatarMap.set(origName, savedName);
    }
    const portraitMap = new Map();
    for (const [origName, asset] of Object.entries(assets.portraits || {})) {
      const savedName = this.stageImportedAsset(files, this.portraitsDir, asset, { kind: 'image', maxBytes: 24 * 1024 * 1024 });
      if (savedName) portraitMap.set(origName, savedName);
    }
    const vrmMap = new Map();
    for (const [origName, asset] of Object.entries(assets.vrms || {})) {
      const savedName = this.stageImportedAsset(files, this.avatarsDir, asset, { kind: 'vrm', maxBytes: 48 * 1024 * 1024 });
      if (savedName) vrmMap.set(origName, savedName);
    }
    const propMap = new Map();
    for (const [origName, asset] of Object.entries(assets.props || {})) {
      const savedName = this.stageImportedAsset(files, this.propsDir, asset, { kind: 'prop', maxBytes: 48 * 1024 * 1024 });
      if (savedName) propMap.set(origName, savedName);
    }

    const declared = new Set(), retiredMedia = new Set();
    const mappedMembers = (Array.isArray(rawTpl.members) ? rawTpl.members : []).map(m => {
      const cfg = { ...(m.config || m) };
      if (cfg.avatarImage) {
        cfg.avatarImage = avatarMap.get(cfg.avatarImage) || (existsSync(join(this.companionAvatarsDir, basename(cfg.avatarImage))) ? basename(cfg.avatarImage) : '');
      }
      if (cfg.portrait) {
        cfg.portrait = portraitMap.get(cfg.portrait) || (existsSync(join(this.portraitsDir, basename(cfg.portrait))) ? basename(cfg.portrait) : '');
      }
      if (cfg.vrm) {
        cfg.vrm = vrmMap.get(cfg.vrm) || (existsSync(join(this.avatarsDir, basename(cfg.vrm))) ? basename(cfg.vrm) : '');
      }
      cfg.bondPack = this.importBondPack(cfg.bondPack, assets.bond || {}, files, declared, bondBudget, retiredMedia);
      return { slotId: m.slotId, memory: m.memory, config: cfg };
    });

    this.checkBondAssets(assets.bond || {}, declared, retiredMedia);
    let mappedLayout = rawTpl.layout || null;
    if (mappedLayout && typeof mappedLayout === 'object') {
      mappedLayout = {
        ...mappedLayout,
        ...(Array.isArray(mappedLayout.residents) ? {
          residents: mappedLayout.residents.map(r => ({
            ...r,
            vrm: r.vrm ? (vrmMap.get(r.vrm) || (existsSync(join(this.avatarsDir, basename(r.vrm))) ? basename(r.vrm) : '')) : '',
          })),
        } : {}),
        ...(Array.isArray(mappedLayout.items) ? {
          items: mappedLayout.items
            .map(it => {
              if (it?.kind !== 'custom-glb') return it;
              const mappedGlb = it.glb
                ? (propMap.get(it.glb) || (existsSync(join(this.propsDir, basename(it.glb))) ? basename(it.glb) : ''))
                : '';
              return mappedGlb ? { ...it, glb: mappedGlb } : null;
            })
            .filter(Boolean),
        } : {}),
      };
    }

    const tpl = this.sanitizeRoomTemplateInput({
      name: rawTpl.name, description: rawTpl.description, realm: rawTpl.realm,
      workflows: rawTpl.workflows, imported: true,
      members: mappedMembers,
      layout: mappedLayout,
    });
    this.remapRoomSlots(tpl);
    return () => {
      const slots = new Map();
      const companions = tpl.members.map(({slotId,config}) => {
        const provider=config.gears?.[0]?.provider||config.gearProvider||config.provider;
        const created = this.workflows.createCompanion({
          ...config, provider, access: 'readonly',
          options: companionOptions(provider,null,'readonly'), callTargets: [],
        }, { allowLegacyGears: true, legacyReadOnly: true });
        slots.set(slotId,created.id);
        for(const [key,value] of [
          ['world.portraitBindings',config.portrait],['world.avatarBindings',config.vrm],['world.companionBehaviors',config.behavior],
        ]){
          if(value)this.store.setSetting(key,{...this.store.setting(key,{}),[created.id]:value});
        }
        return this.companionTemplateRecord(created);
      });
      const presets = {};
      const workflows = tpl.workflows.map(({definition,assignments,trigger,outputMode}) => {
        const workflow=this.workflows.createWorkflow(definition);
        presets[workflow.id]={trigger,outputMode,assignments:Object.fromEntries(
          Object.entries(assignments).map(([seat,slot])=>[seat,slots.get(slot)||null])
        )};
        return workflow;
      });
      if(workflows.length)this.store.setSetting('templates.importedWorkflowPresets',{
        ...this.store.setting('templates.importedWorkflowPresets',{}),...presets,
      });
      const collaborations = rawTpl.collaborations
        ? this.workflows.collaborationStore.import(rawTpl.collaborations)
        : [];
      let layoutId = null;
      if(tpl.layout){
        layoutId = randomUUID();
        const layout = {
          ...tpl.layout,
          residents: tpl.layout.residents.flatMap(resident=>{
            const id=mappedCompanion(resident.id,slots);
            const partner=mappedCompanion(resident.pairPartnerId,slots);
            return id?[{...resident,id:'comp:'+id,companionId:id,pairPartnerId:partner?'comp:'+partner:undefined}]:[];
          }),
          items: tpl.layout.items.map(item=>mapFurnitureCompanions(item,slots)),
        };
        this.store.setSetting('templates.importedPlanetLayouts',[
          ...this.store.setting('templates.importedPlanetLayouts',[]),
          {id:layoutId,name:tpl.name,layout,sourceLayout:rawTpl.layout},
        ]);
      }
      return {name:tpl.name,companions,workflows,collaborations,layoutId};
    };
  }

  importLegacyTemplateBundle(payload) {
    if(payload.version!==undefined&&payload.version!==1)throw fail('模板版本不受支持');
    const items=payload.format==='starport-room-pack'?payload.items:[payload];
    if(!Array.isArray(items)||!items.length||items.length>32)throw fail('模板包数量超出范围（1–32）');
    const files=new Map(),bondBudget={bytes:0};
    const create=items.map(item=>{
      if(item?.version!==undefined&&item.version!==1)throw fail('模板版本不受支持');
      return this.prepareRoomImport(item,files,bondBudget);
    });
    const bundles=this.commitImport(files,()=>create.map(convert=>convert()));
    return {bundles,imported:bundles.flatMap(bundle=>bundle.companions),templates:this.listCompanionTemplates()};
  }

  // --- HTTP Route Dispatcher ---------------------------------------------------------------
  async handle(method, path, read, local = true) {
    const ok = (data, status = 200) => ({ data, status });
    let m;
    if (path === '/api/templates/companions' && method === 'GET') {
      return ok({ templates: this.listCompanionTemplates() });
    }
    if (path === '/api/templates/companions/export' && method === 'GET') {
      return ok(this.exportAllCompanionTemplates());
    }
    if (path === '/api/templates/companions/export' && method === 'POST') {
      const data = await read(256 * 1024);
      return ok(
        this.exportAllCompanionTemplates({
          ids: data.ids,
          includeBuiltinAssets: data.includeBuiltinAssets === true,
        })
      );
    }
    if ((m = path.match(/^\/api\/templates\/companions\/([\w-]+)\/export$/)) && method === 'GET') {
      return ok(this.exportCompanionTemplate(m[1]));
    }
    if (path === '/api/templates/companions/import' && method === 'POST') {
      const payload=await read(120 * 1024 * 1024);
      const legacy=['starport-room-pack','starport-room-template'].includes(payload?.format)
        || Array.isArray(payload?.template?.members) || Array.isArray(payload?.members);
      if (!local) {
        const pack = legacy ? 'starport-room-pack' : 'starport-companion-pack';
        const entries = payload?.format === pack && Array.isArray(payload.items) ? payload.items : [payload];
        const hasPortrait = entry => {
          const template = entry?.template && typeof entry.template === 'object' ? entry.template : entry;
          return legacy ? Object.keys(entry?.assets?.portraits || {}).length ||
            (Array.isArray(template?.members) && template.members.some(member => (member?.config || member)?.portrait)) :
            template?.portrait || entry?.assets?.portrait?.dataBase64;
        };
        if (entries.some(hasPortrait)) throw fail('此操作仅限本机同源请求', 403);
      }
      return ok(legacy?this.importLegacyTemplateBundle(payload):this.importCompanionTemplates(payload),201);
    }
    if(path==='/api/templates/layouts'&&method==='GET'){
      const archive=this.store.exportPlanetLayoutArchive();
      const media=[...this.store.planetLayoutMedia()].map(([id,{kind,name}])=>
        ({kind,name,download:'/api/templates/layouts/media/'+id}));
      return ok({layouts:archive.imported,migrated:archive.migrated,media});
    }
    if((m=path.match(/^\/api\/templates\/layouts\/media\/([a-f0-9]{64})$/))&&method==='GET'){
      const asset=this.store.readPlanetLayoutMedia(m[1]);
      if(!asset)throw fail('布局归档资源不存在',404);
      return {...ok({format:'starport-planet-layout-media',version:1,asset}),download:'starport-layout-media-'+m[1].slice(0,12)+'.json'};
    }
    return null;
  }
}
