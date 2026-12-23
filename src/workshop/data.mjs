import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { isDeepStrictEqual, TextDecoder } from 'node:util';
import { crc32 } from 'node:zlib';
import semver from 'semver';
import { validateBondAsset } from '../bond-assets.mjs';
import { withTx } from '../intimacy.mjs';
import { publicText } from './privacy.mjs';
import { COLLAB_FORMAT, parsePortableCollaborations, validateCollabTemplateSave } from '../workflows/collab.mjs';
import { fail, newId, now } from '../workflows/common.mjs';
import { companionData, companionOptions } from '../workflows/records.mjs';

const types = ['workflow', 'companion', 'player'];
const idPattern = /^[a-z0-9][a-z0-9-]{0,40}$/;
const filePattern = /^[a-z0-9][a-z0-9_-]{0,39}\.(?:json|png|webp)$/;
const invalidKeys = new Set(['__proto__', 'constructor', 'prototype']);
const decoder = new TextDecoder('utf-8', { fatal: true });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const invalid = () => fail('工坊数据包包含无效或不支持的字段');
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const packageKey = 'workshop.data:';
const companionFields = ['name', 'avatar', 'avatarImage', 'role', 'persona'];
const executionFields = ['engine', 'roles', 'links', 'policy', 'result'];
const seatLayout = data => [data.engine, data.roles.map(({ id, kind }) => [id, kind])];
const validatedPayloads = new WeakMap();
function fields(value, allowed) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) throw invalid();
  return value;
}

export function validateWorkshopPortraitCredits(manifest, files) {
  for (const [name, bytes] of files) {
    if (name === manifest.entry) continue;
    if (!/\.(?:md|txt)$/i.test(name) || bytes.length > 128 * 1024) throw invalid();
    let credit;
    try { credit = decoder.decode(bytes); }
    catch { throw invalid(); }
    publicText(credit, 128 * 1024, false, { creditLinks: true });
  }
}

function parseEntry(bytes) {
  const source = decoder.decode(bytes);
  const value = JSON.parse(source);
  // Inspect the source keys as well so JSON.parse cannot silently discard duplicate fields.
  const scopes = [];
  let previous;
  for (const [token] of source.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:]/g)) {
    if (token === '{' || token === '[') scopes.push(token === '{' ? new Set() : null);
    else if (token === '}' || token === ']') scopes.pop();
    else if (token === ':') {
      const key = JSON.parse(previous);
      const keys = scopes.at(-1);
      if (invalidKeys.has(key) || keys.has(key)) throw invalid();
      keys.add(key);
    }
    previous = token;
  }
  return value;
}

function bounded(value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw invalid();
  return value;
}

function workflowEntry(raw, version) {
  fields(raw, ['format', 'schemaVersion', 'name', 'nameEn', 'description', 'descriptionEn', 'engine', 'roles', 'links', 'policy', 'result']);
  if (raw.format !== COLLAB_FORMAT) throw invalid();
  for (const key of ['name', 'nameEn', 'description', 'descriptionEn']) publicText(raw[key], key.startsWith('name') ? 80 : 4000);
  if (!Array.isArray(raw.roles) || !raw.roles.length || raw.roles.length > 12) throw invalid();
  for (const role of raw.roles) {
    fields(role, ['id', 'name', 'nameEn', 'kind', 'required', 'prompt', 'visibility', 'accessHint', 'maxParallel']);
    if (typeof role.id !== 'string' || invalidKeys.has(role.id) || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(role.id)) throw invalid();
    publicText(role.name, 60, true);
    publicText(role.nameEn, 60);
    publicText(role.prompt, 6000, true);
    if (role.accessHint !== undefined && role.accessHint !== 'readonly') throw fail('工坊席位仅支持只读权限建议');
    if (role.maxParallel !== undefined) bounded(role.maxParallel, 1, 4);
  }
  const policy = fields(raw.policy ?? {}, ['maxCalls', 'maxParallel', 'maxDepth', 'maxRetries', 'isolated', 'blindReview', 'peerReview']);
  for (const [key, max] of Object.entries({ maxCalls: 16, maxParallel: 4, maxDepth: 2, maxRetries: 2 })) {
    if (Object.hasOwn(policy, key)) bounded(policy[key], key === 'maxRetries' ? 0 : 1, max);
  }
  const [record] = parsePortableCollaborations({ ...raw, version });
  record.roles = record.roles.map(role => ({ ...role, accessHint: 'readonly' }));
  if (new Set(record.links.map(link => JSON.stringify(link))).size !== record.links.length) throw invalid();
  return validateCollabTemplateSave(record);
}

function companionEntry(raw) {
  fields(raw, ['format', 'schemaVersion', 'companions']);
  const { companions } = raw;
  if (raw.format !== 'starport-workshop-companions' || raw.schemaVersion !== 1 ||
      !Array.isArray(companions) || !companions.length || companions.length > 12) throw invalid();
  const ids = new Set();
  return companions.map(item => {
    fields(item, ['id', 'name', 'avatar', 'avatarImage', 'portrait', 'role', 'persona']);
    if (typeof item.id !== 'string' || !idPattern.test(item.id) || invalidKeys.has(item.id) || ids.has(item.id)) throw invalid();
    ids.add(item.id);
    return {
      id: item.id, name: publicText(item.name, 40, true), avatar: publicText(item.avatar, 16) || '·',
      role: publicText(item.role, 80), persona: publicText(item.persona, 4000),
      avatarImage: item.avatarImage, portrait: item.portrait,
    };
  });
}

function playerEntry(raw) {
  fields(raw, ['format', 'schemaVersion', 'label', 'labelEn', 'subtitle', 'subtitleEn', 'idle', 'sit', 'avatar']);
  if (raw.format !== 'starport-workshop-player' || raw.schemaVersion !== 1) throw invalid();
  return {
    label: publicText(raw.label, 40, true), labelEn: publicText(raw.labelEn, 40),
    subtitle: publicText(raw.subtitle, 80), subtitleEn: publicText(raw.subtitleEn, 80),
    idle: raw.idle, sit: raw.sit, avatar: raw.avatar,
  };
}

const pngChunks = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'pHYs']);
const webpChunks = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH']);

// libvips attaches a progress percentage to a pipeline timeout.
export function imageOperationError(error) {
  if (error?.name === 'TimeoutError' || error?.code === 'THEME_TIMEOUT') return 'timeout';
  if (error?.code === 'ENOSPC' || error?.status === 507) return 'disk';
  if (/(?:^|\n)timeout: \d+% complete\b/.test(error?.message || '')) {
    error.code = 'THEME_TIMEOUT';
    return 'timeout';
  }
  if (/(?:ENOSPC|no space left on device)/i.test(error?.message || '')) {
    error.code = 'ENOSPC';
    return 'disk';
  }
  return null;
}
export async function verifyImage(name, bytes) {
  validateBondAsset(bytes, name);
  const png = name.endsWith('.png');
  const allowed = png ? pngChunks : webpChunks;
  for (let offset = png ? 8 : 12; offset < bytes.length;) {
    if (offset + (png ? 12 : 8) > bytes.length) throw invalid();
    const length = png ? bytes.readUInt32BE(offset) : bytes.readUInt32LE(offset + 4);
    const type = bytes.toString('latin1', offset + (png ? 4 : 0), offset + (png ? 8 : 4));
    const end = offset + 8 + length;
    if (!allowed.has(type)) throw fail('工坊图片只接受无个人元数据的静态 PNG 或 WebP');
    if (png) {
      if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) throw invalid();
      offset = end + 4;
    } else {
      if (end + (length % 2) > bytes.length) throw invalid();
      offset = end + (length % 2);
    }
  }
  const { default: sharp } = await import('sharp');
  try {
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 4096 * 4096 });
    const { width, height, pages = 1, format } = await image.metadata();
    if (pages !== 1 || format !== (png ? 'png' : 'webp') || width < 1 || height < 1 || width > 4096 || height > 4096) throw invalid();
    await image.timeout({ seconds: 5 }).removeAlpha().greyscale().raw().toBuffer();
    return { width, height };
  } catch (error) {
    if (imageOperationError(error)) throw error;
    throw fail('工坊图片像素数据或尺寸无效');
  }
}

function manifestIdentity(manifest) {
  return {
    schema: manifest.schema, id: manifest.id, type: manifest.type, version: manifest.version, engine: manifest.engine, entry: manifest.entry,
    files: manifest.files, capabilities: manifest.capabilities, dependencies: manifest.dependencies, target: manifest.target,
  };
}

export async function validateWorkshopData(manifest, files, themeOptions) {
  if (manifest.type === 'theme') {
    const { validateThemePack } = await import('../themes/pack.mjs');
    return validateThemePack(manifest, files, themeOptions);
  }
  fields(manifest, ['schema', 'id', 'type', 'version', 'engine', 'entry', 'files', 'capabilities', 'dependencies', 'target']);
  if (manifest.schema !== 1 || !types.includes(manifest.type) ||
      typeof manifest.id !== 'string' || !idPattern.test(manifest.id) ||
      typeof manifest.version !== 'string' || manifest.version.length > 40 || manifest.version.includes('+') || semver.valid(manifest.version) !== manifest.version ||
      typeof manifest.engine !== 'string' || !manifest.engine.trim() || manifest.engine.length > 120 || !semver.validRange(manifest.engine) ||
      typeof manifest.entry !== 'string' || !filePattern.test(manifest.entry) || !manifest.entry.endsWith('.json') || manifest.entry === 'starport.json' ||
      !Array.isArray(manifest.capabilities) || manifest.capabilities.length ||
      !object(manifest.dependencies) || Object.keys(manifest.dependencies).length || manifest.target !== undefined ||
      !(files instanceof Map) || !object(manifest.files) || files.size > 25 || Object.keys(manifest.files).length !== files.size) throw invalid();
  let total = 0;
  for (const [name, bytes] of files) {
    if (typeof name !== 'string' || !filePattern.test(name) || (name.endsWith('.json') && name !== manifest.entry) ||
        !Buffer.isBuffer(bytes) || !Object.hasOwn(manifest.files, name)) throw invalid();
    total += bytes.length;
    if (total > 24 * 1024 * 1024 || bytes.length > (name.endsWith('.json') ? 128 * 1024 : 8 * 1024 * 1024)) throw fail('工坊数据包文件过大', 413);
    if (hash(bytes) !== manifest.files[name]) throw fail('工坊数据包文件校验失败');
  }
  let raw;
  try {
    raw = parseEntry(files.get(manifest.entry));
  } catch { throw invalid(); }

  let data;
  const images = new Map();
  function image(name, required = false) {
    if (name === undefined && !required) return null;
    if (typeof name !== 'string' || name.endsWith('.json') || !files.has(name)) throw fail('工坊图片未登记或不存在');
    if (!images.has(name)) images.set(name, { name, sha256: manifest.files[name], bytes: Buffer.from(files.get(name)) });
    return name;
  }
  if (manifest.type === 'workflow') data = workflowEntry(raw, manifest.version);
  else if (manifest.type === 'companion') data = companionEntry(raw).map(item => ({
    ...item, avatarImage: image(item.avatarImage), portrait: image(item.portrait),
  }));
  else {
    data = playerEntry(raw);
    Object.assign(data, { idle: image(data.idle, true), sit: image(data.sit), avatar: image(data.avatar) });
  }
  if (images.size + 1 !== files.size) throw fail('工坊数据包含有未引用的文件');
  const identity = structuredClone(manifestIdentity(manifest));
  for (const asset of images.values()) Object.assign(asset, await verifyImage(asset.name, asset.bytes));
  const payload = { type: identity.type, data: structuredClone(data) };
  validatedPayloads.set(payload, { ...payload, data, identity, images });
  return payload;
}

function mergeFields(current, baseline, next, allowed) {
  const merged = { ...current };
  for (const key of allowed) if (isDeepStrictEqual(current[key], baseline[key])) merged[key] = next[key];
  return merged;
}

// Media lives in the existing user directories so user copies, bindings and exports continue to work.
function copyImage(root, directory, image, written) {
  let targetDir = realpathSync(root);
  for (const part of ['world', directory]) {
    targetDir = join(targetDir, part);
    try { mkdirSync(targetDir); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = lstatSync(targetDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('工坊图片目录无效');
  }
  const filename = image.sha256 + extname(image.name);
  const target = join(targetDir, filename);
  try {
    writeFileSync(target, image.bytes, { flag: 'wx' });
    written.push(target);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== image.bytes.length || !readFileSync(target).equals(image.bytes)) {
      throw fail('工坊图片文件冲突', 409);
    }
  }
  return filename;
}

export class WorkshopData {
  constructor({ store, workflows, dataDir, broadcast }) {
    this.store = store;
    this.db = store.db;
    this.workflows = workflows;
    this.dataDir = dataDir;
    this.broadcast = broadcast ?? (() => {});
  }

  setInactive(type, id, inactive) {
    const sql = inactive ? 'INSERT OR IGNORE INTO workshop_data_inactive VALUES (?,?)' :
      'DELETE FROM workshop_data_inactive WHERE type=? AND record_id=?';
    this.db.prepare(sql).run(type, id);
  }

  assertIdle(type, id) {
    if ([...this.workflows.runs.values()].some(run => type === 'workflow' ? run.collab?.template.id === id : run.companions?.has(id))) {
      throw fail('此工坊数据正在使用，请先停止当前协作', 409);
    }
    if (type !== 'companion') return;
    const bound = this.store.setting('world.chatCompanions', {});
    for (const [chatId, run] of this.workflows.runner?.active ?? []) {
      if (run.steerCompanionId === id || bound[chatId] === id || this.store.chat(chatId)?.options?.desk?.companionId === id) {
        throw fail('此工坊伙伴正在使用，请先停止当前对话', 409);
      }
    }
  }

  applyWorkflow(next, previous) {
    const id = previous?.id ?? newId('collab_');
    const row = this.db.prepare('SELECT data FROM collaborations WHERE id=?').get(id);
    if (!row && previous?.active) return previous;
    const current = row ? JSON.parse(row.data) : null;
    let baseline = next;
    if (current) {
      const referenced = this.db.prepare('SELECT 1 FROM collaboration_mounts WHERE collab_id=? UNION ALL SELECT 1 FROM last_collab_seats WHERE collab_id=?').get(id, id);
      const edited = executionFields.some(key => !isDeepStrictEqual(current[key], previous.baseline[key]));
      // Hold the installed execution config if an update would invalidate saved seat assignments.
      if (edited || referenced && !isDeepStrictEqual(seatLayout(current), seatLayout(next))) {
        baseline = { ...next, ...Object.fromEntries(executionFields.map(key => [key, previous.baseline[key]])) };
      }
    }
    const merged = current ? mergeFields(current, previous.baseline, baseline, Object.keys(baseline)) : baseline;
    if (!isDeepStrictEqual(current, merged)) {
      this.assertIdle('workflow', id);
      this.workflows.collaborationStore.writeTemplate(id, merged);
    }
    this.setInactive('workflow', id, false);
    return { id, baseline, active: true };
  }

  applyCompanions(items, previous, images, written) {
    const members = { ...previous };
    const bindings = this.store.setting('world.portraitBindings', {});
    const gallery = this.store.setting('world.portraitGallery', {}) || {};
    for (const [alias, member] of Object.entries(members)) {
      if (items.some(item => item.id === alias)) continue;
      this.assertIdle('companion', member.id);
      this.setInactive('companion', member.id, true);
      members[alias] = { ...member, active: false };
    }
    const load = this.db.prepare('SELECT data FROM companions WHERE id=?');
    const save = this.db.prepare('INSERT INTO companions VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated');
    for (const { id: alias, portrait, avatarImage, ...profile } of items) {
      const old = members[alias];
      const row = old ? load.get(old.id) : null;
      if (!row && old?.active) continue;
      const id = row ? old.id : this.workflows.intimacy?.allocateCompanionId(null) ?? newId('c_');
      const avatar = avatarImage ? copyImage(this.dataDir, 'companion-avatars', images.get(avatarImage), written) : '';
      const picture = portrait ? copyImage(this.dataDir, 'portraits', images.get(portrait), written) : '';
      const baseline = { ...profile, avatarImage: avatar };
      const current = row ? JSON.parse(row.data) : null;
      const options = companionOptions('codex', null, 'readonly');
      const merged = current ? mergeFields(current, old.baseline, baseline, companionFields) : {
        ...companionData({ ...baseline, provider: 'codex', access: 'readonly', options, gearVersion: 2, gears: [] }), legacyReadOnly: true,
      };
      if (!isDeepStrictEqual(current, merged)) {
        this.assertIdle('companion', id);
        const time = now();
        save.run(id, JSON.stringify(merged), time, time);
      }
      if (!Object.hasOwn(gallery, id) && (bindings[id] || '') === (old?.portrait || '')) {
        if (picture) bindings[id] = picture;
        else delete bindings[id];
      }
      this.setInactive('companion', id, false);
      members[alias] = { id, baseline, portrait: picture, active: true };
    }
    if (!isDeepStrictEqual(bindings, this.store.setting('world.portraitBindings', {}))) this.store.setSetting('world.portraitBindings', bindings);
    return members;
  }

  async apply(record, validated) {
    const payload = validatedPayloads.get(validated);
    const identity = record.manifest && manifestIdentity(record.manifest);
    if (!payload || !isDeepStrictEqual(identity, payload.identity) || record.id !== identity.id ||
        record.type !== identity.type || record.version !== identity.version) throw invalid();
    const key = packageKey + record.id;
    const written = [];
    let changed;
    try {
      changed = withTx(this.db, () => {
        const prior = this.store.setting(key, null);
        if (prior && prior.type !== record.type) throw fail('工坊包的类型不能更换', 409);
        const state = { type: record.type, active: true };
        if (record.type === 'workflow') state.workflow = this.applyWorkflow(payload.data, prior?.workflow);
        else if (record.type === 'companion') state.members = this.applyCompanions(payload.data, prior?.members, payload.images, written);
        else state.skin = this.playerSkin(record.id, payload);
        if (isDeepStrictEqual(prior, state)) return false;
        this.store.setSetting(key, state);
        return true;
      });
    } catch (error) {
      for (const filename of written) try { unlinkSync(filename); } catch {}
      throw error;
    }
    if (changed) this.refresh(record.type);
  }

  playerSkin(packageId, { data, images }) {
    const assets = new Map();
    const url = asset => '/api/workshop/files/' + packageId + '/' + basename(asset.name) + '?v=' + asset.sha256;
    function pose(name) {
      if (!name) return undefined;
      const asset = images.get(name);
      const id = 'workshop-' + packageId + '-' + asset.sha256;
      assets.set(id, {
        id, url: url(asset), width: asset.width, height: asset.height, category: 'character',
        anchorX: 0.5, anchorY: 1, recommendedHeightPx: 144,
      });
      return id;
    }
    return {
      ...data, id: 'workshop-' + packageId, tier: 1, source: 'workshop',
      idle: pose(data.idle), sit: pose(data.sit) ?? pose(data.idle),
      avatar: url(images.get(data.avatar || data.idle)), workshopAssets: [...assets.values()],
    };
  }

  playerSkins() {
    return this.entries().filter(([, state]) => state.active && state.type === 'player').map(([, state]) => state.skin);
  }

  entries() {
    return this.db.prepare("SELECT key,value FROM settings WHERE key GLOB 'workshop.data:*' ORDER BY key").all()
      .map(row => [row.key.slice(packageKey.length), JSON.parse(row.value)]);
  }

  async reconcile(installed) {
    const active = new Map(installed.map(record => [record.id, record.type]));
    for (const [id, state] of this.entries()) {
      if (state.active && active.get(id) !== state.type) await this.remove({ id, type: state.type });
    }
  }

  async remove(record) {
    const key = packageKey + record.id;
    const changed = withTx(this.db, () => {
      const state = this.store.setting(key, null);
      if (!state?.active || state.type !== record.type) return false;
      if (state.workflow) {
        this.assertIdle('workflow', state.workflow.id);
        this.setInactive('workflow', state.workflow.id, true);
        state.workflow.active = false;
      }
      for (const member of Object.values(state.members ?? {})) {
        this.assertIdle('companion', member.id);
        this.setInactive('companion', member.id, true);
        member.active = false;
      }
      this.store.setSetting(key, { ...state, active: false });
      return true;
    });
    if (changed) this.refresh(record.type);
  }

  refresh(type) {
    if (type === 'player') return;
    this.workflows.broadcast(type === 'workflow' ? 'collaborations' : 'companions');
    this.broadcast('refresh', {});
  }
}
