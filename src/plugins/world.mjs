// 星港小星球 (Little Planet): MIT-clean 3D room layout, terrain, workstation & external VRM avatar store.
// Layouts live in Starport's SQLite settings per room; external community .vrm files stay in gitignored
// .data/world/avatars/ on the user's machine so the repository remains 100% MIT-clean.
import { DEFAULT_COMPANION_SPECS, BUILTIN_COMPANION_SPECS, reconcileBuiltinGears } from '../workflows/builtin-gears.mjs';
import { ollamaAvatarKind } from '../workflows/retire-ollama.mjs';
import { PortraitGallery } from '../portrait-gallery.mjs';
import { seedBuiltinCompanionAvatars } from '../world-companion-avatars.mjs';
import { createWorldWeather } from '../world-weather.mjs';
import { open } from 'node:fs/promises';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { PROVIDER_IDS, isProviderId } from '../provider-ids.mjs';
import { withTx } from '../intimacy.mjs';
import { orderedCompanionGears, roomGearTuning, worldChatSettings } from '../workflows/records.mjs';
import { isKeepsakeKind, normalizeKeepsakeFootprint, incrementalRouteIssue, roomFurniture, LEGACY_FURNITURE, FLOOR, FURNITURE_2D, PLAYER_RADIUS, PLAYER_SPAWN, furnitureBox, hasReachableHost, legacyRoomFurniture } from '../../public/world/engine/room-geometry.js';
import { confirmedCompanionIdentity } from '../../public/world/catalog.js';
import { WORLD_ART_PACK_ID } from '../../public/world/art-packages.js';
import { clampToFloor, isWalkable } from '../../public/world/engine/collision.js';

const BUILTIN_COMPANION_AVATARS_DIR = fileURLToPath(new URL('../../public/world/companion-avatars', import.meta.url));

const WORLD_KNOWN_PROVIDERS = new Set([
  ...PROVIDER_IDS,
  'codex', 'claude', 'antigravity', 'deepseek', 'ollama',
  'grok', 'kimi', 'qwen', 'codebuddy', 'zcode',
]);
const isValidWorldProvider = id => typeof id === 'string' && (isProviderId(id) || WORLD_KNOWN_PROVIDERS.has(id));

const NON_FILE_WORK_TOOLS = new Set([
  'todowrite', 'todoread', 'update_steps', 'taskcreate', 'taskupdate', 'taskget', 'tasklist',
  'ask_question', 'askuserquestion', 'websearch', 'webfetch', 'search_web', 'read_url_content',
]);

const FILE_WORK_TOOL_NAMES = new Set([
  // Read & inspect operations
  'read', 'readfile', 'read_file', 'read_multiple_files', 'fs/read_text_file',
  'notebookread', 'notebook_read', 'view', 'view_file', 'view_file_outline', 'view_code_item',
  'open_file', 'cat_file', 'inspect_file',
  'glob', 'grep', 'grep_search', 'find_by_name', 'list_dir', 'list_directory', 'ls',
  // Write & edit operations
  'edit', 'multiedit', 'multi_edit', 'write', 'notebookedit', 'notebook_edit',
  'edit_file', 'write_file', 'create_file', 'delete_file',
  'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'insert_edit_into_file',
  'apply_patch', 'patch_file', 'patch', 'str_replace', 'str_replace_editor',
  'str_replace_based_edit_tool', 'text_editor', 'update_file', 'modify_file', 'save_file',
  'rename_file', 'move_file', 'write_text_file', 'fs/write_text_file', 'filechange', 'file_change',
]);

const SHELL_FILE_CMD_RE =
  /\b(?:Get-Content|Select-String|Get-ChildItem|Set-Content|Add-Content|Out-File|apply_patch|cat|head|tail|rg|grep|findstr|sed)\b/i;

export function isFileEditActivityItem(item) {
  if (!item || typeof item !== 'object' || item.status === 'denied') return false;
  if (item.nativeType === 'fileChange' || item.nativeType === 'turnDiff') return true;
  if (item.kind === 'diff') return typeof item.text !== 'string' || item.text.trim().length > 0;
  if (Array.isArray(item.changes) && item.changes.length > 0) return true;

  const rawName = String(item.name || item.tool || item.nativeType || '').trim();
  if (!rawName) return false;
  const clean = rawName.toLowerCase().replace(/^(?:default_api:|functions\.|mcp__[\w-]+__)/, '');
  if (clean.startsWith('starport_') || NON_FILE_WORK_TOOLS.has(clean)) return false;

  if (FILE_WORK_TOOL_NAMES.has(clean)) return true;

  if (item.nativeType === 'commandExecution' || clean === 'commandexecution') {
    const cmdText = typeof item.input === 'string'
      ? item.input
      : JSON.stringify(item.input ?? item.command ?? '');
    if (SHELL_FILE_CMD_RE.test(cmdText)) return true;
  }

  if (/^(?:read|reading|view|viewing|search|searching|grep|glob|list|listing|edit|editing|write|writing|create|creating|modify|modifying|patch|patching)\s+\S+/i.test(clean) &&
      !/\b(?:todo|memory|plan|step|web|url)\b/i.test(clean)) {
    return true;
  }
  if (/^(?:apply\s+patch|读取文件|查看文件|浏览文件|搜索文件|检索代码|编辑文件|修改文件|写入文件|创建文件|新建文件)/i.test(clean)) return true;
  return false;
}

export function messageHasFileEdit(message) {
  if (!message || typeof message !== 'object') return false;
  const details = message.details;
  if (!details || typeof details !== 'object') return false;
  for (const row of details.tools || []) {
    if (isFileEditActivityItem(row)) return true;
  }
  for (const row of details.activity || []) {
    if (isFileEditActivityItem(row)) return true;
  }
  return false;
}

export function resolveHostUsername() {
  try {
    const name = userInfo()?.username;
    if (name && typeof name === 'string' && name.trim()) return name.trim();
  } catch {}
  return (process.env.USERNAME || process.env.USER || 'PC').trim();
}

export function inferWorldProvider(nm = '', vf = '') {
  const h = `${nm || ''} ${vf || ''}`.toLowerCase();
  if (h.includes('claude') || h.includes('opus') || h.includes('sonnet')) return 'claude';
  if (h.includes('gemini') || h.includes('antigravity')) return 'antigravity';
  if (h.includes('gpt') || h.includes('codex') || h.includes('openai')) return 'codex';
  if (h.includes('grok')) return 'grok';
  if (h.includes('kimi') || h.includes('moonshot')) return 'kimi';
  if (h.includes('qwen') || h.includes('千问') || h.includes('通义')) return 'qwen';
  if (h.includes('zcode') || h.includes('glm') || h.includes('zhipu') || h.includes('智谱')) return 'zcode';
  if (h.includes('codebuddy') || h.includes('workbuddy') || h.includes('hunyuan') || h.includes('混元') || h.includes('yuanbao') || h.includes('元宝')) return 'codebuddy';
  if (h.includes('ollama')) return 'ollama';
  if (h.includes('minimax') || h.includes('mcode')) return 'mcode';
  if (h.includes('deepseek')) return 'deepseek';
  return 'codex';
}

const prettyAvatarLabel = stem => {
  const s = String(stem || '').toLowerCase();
  if (s.includes('deepseek-chan')) return '小 DeepSeek';
  if (s.includes('deepseek')) return 'DeepSeek';
  if (s.includes('claude')) return 'Claude';
  if (s.includes('gpt')) return 'GPT';
  if (s.includes('gemini')) return 'Gemini';
  if (s.includes('glm') || s.includes('zcode')) return 'GLM';
  if (s.includes('grok')) return 'Grok';
  if (s.includes('qwen')) return 'Qwen';
  if (s.includes('kimi')) return 'Kimi';
  if (s.includes('minimax') || s.includes('mcode')) return 'MiniMax';
  if (s.includes('codebuddy')) return 'CodeBuddy';
  if (s.includes('hunyuan') || s.includes('yuanbao')) return 'Hunyuan';
  return String(stem || '').replace(/[_-]+/g, ' ');
};
const LAYOUT_KEY = 'world.sceneLayout';
const AVATAR_BINDINGS_KEY = 'world.avatarBindings';
const PORTRAIT_BINDINGS_KEY = 'world.portraitBindings';
const COMPANION_BEHAVIORS_KEY = 'world.companionBehaviors';
const PLAYER_AVATAR_KEY = 'world.playerAvatar';
const DEFAULT_FOLDERS_KEY = 'world.defaultFolders';
const DEFAULT_COMPANIONS_SEEDED_KEY = 'world.defaultCompanionsSeeded';
const HUNYUAN_SEEDED_KEY = 'world.defaultHunyuanSeeded';
const DEFAULT_AVATAR_IMAGES_SEEDED_KEY = 'world.defaultAvatarImagesSeeded';
const ACTIVATED_PROVIDERS_KEY = 'world.activatedProviders';
const DELETED_DEFAULTS_KEY = 'world.deletedDefaultCompanions';
const ACTIVATED_COMPANIONS_KEY = 'world.activatedCompanions';
const WELCOMED_COMPANIONS_KEY = 'world.welcomedCompanions';
const FIRST_ENTRY_HINT_KEY = 'world.firstEntryActivationHintShown';
const CHAT_COMPANIONS_KEY = 'world.chatCompanions';

export { DEFAULT_COMPANION_SPECS, BUILTIN_COMPANION_SPECS } from '../workflows/builtin-gears.mjs';

function companionAppearance(comp, portraits) {
  return { ...comp, provider: comp.defaultProvider || comp.provider, companionId: comp.id, portrait: portraits?.[comp.id] ?? comp.portrait, vrm: undefined };
}

function inferredVrm(vrm, identity) {
  // Earlier versions inferred a DeepSeek VRM even for other characters on its backend.
  return identity !== undefined && identity !== 'deepseek' && /^deepseek.*\.vrm$/i.test(vrm)
    ? undefined : vrm;
}

function companionVrm(comp, avatars, bindings, portraits) {
  const identity = confirmedCompanionIdentity(companionAppearance(comp, portraits));
  const spec = BUILTIN_COMPANION_SPECS.find(spec => spec.id === comp.id);
  const matcher = identity === 'minimax' ? /^minimax_v2\.vrm$/i : spec?.vrmRe;
  return bindings[comp.id] ?? comp.vrm ??
    avatars.find(a => matcher?.test(a.filename))?.filename ?? '';
}

export const PLAYER_PRESET_IDS = [
  'preset:nav-male',
  'preset:nav-female',
];

export const REALMS = ['floating-isle', 'coastal-terrace', 'orbital-deck', 'zen-courtyard'];
export const TERRAIN_KINDS = [
  'terrace-platform',
  'terrain-stairs',
  'water-pond',
  'stone-path',
  'meadow-patch',
  'stepping-stones',
];
export const ITEM_KINDS = [
  'host-pc',
  'desk-standard',
  'desk-scholar',
  'desk-holo',
  'collab-whiteboard',
  'collab-roundtable',
  'collab-tex-screen',
  'lounge-sofa',
  'coffee-table',
  'bookshelf',
  'potted-tree',
  'floor-lamp',
  'partition-screen',
  'rug-rect',
  'stone-lantern',
  'arch-gate',
  'wooden-bench',
  'star-telescope',
  'rockery-waterfall',
  'blossom-tree',
  'moon-bridge',
  'music-speaker',
  'custom-glb',
];

export const RESIDENT_MODES = ['desk', 'stroll', 'stand', 'random', 'pair-comb', 'pair-lap'];

// Default random routine: 30m desk, 10m stroll, 5m stand, 8m mutual hair-combing, 12m lap-pillow, equal probability (1:1:1:1:1)
export const DEFAULT_RANDOM_CONFIG = Object.freeze({
  deskMinutes: 30,
  strollMinutes: 10,
  standMinutes: 5,
  pairCombMinutes: 8,
  pairLapMinutes: 12,
  deskWeight: 1,
  strollWeight: 1,
  standWeight: 1,
  pairCombWeight: 1,
  pairLapWeight: 1,
});

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const clamp = (n, lo, hi, fallback = 0) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v * 1000) / 1000)) : fallback;
};

export function sanitizeRandomConfig(raw, fallback = DEFAULT_RANDOM_CONFIG) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_RANDOM_CONFIG;
  const deskMinutes = clamp(src.deskMinutes, 0.05, 1440, base.deskMinutes ?? 30);
  const strollMinutes = clamp(src.strollMinutes, 0.05, 1440, base.strollMinutes ?? 10);
  const standMinutes = clamp(src.standMinutes, 0.05, 1440, base.standMinutes ?? 5);
  const pairCombMinutes = clamp(src.pairCombMinutes, 0.05, 1440, base.pairCombMinutes ?? 8);
  const pairLapMinutes = clamp(src.pairLapMinutes, 0.05, 1440, base.pairLapMinutes ?? 12);
  let deskWeight = clamp(src.deskWeight, 0, 10000, base.deskWeight ?? 1);
  let strollWeight = clamp(src.strollWeight, 0, 10000, base.strollWeight ?? 1);
  let standWeight = clamp(src.standWeight, 0, 10000, base.standWeight ?? 1);
  let pairCombWeight = clamp(src.pairCombWeight, 0, 10000, base.pairCombWeight ?? 1);
  let pairLapWeight = clamp(src.pairLapWeight, 0, 10000, base.pairLapWeight ?? 1);
  if (deskWeight + strollWeight + standWeight + pairCombWeight + pairLapWeight <= 0) {
    deskWeight = 1;
    strollWeight = 1;
    standWeight = 1;
    pairCombWeight = 1;
    pairLapWeight = 1;
  }
  return {
    deskMinutes,
    strollMinutes,
    standMinutes,
    pairCombMinutes,
    pairLapMinutes,
    deskWeight,
    strollWeight,
    standWeight,
    pairCombWeight,
    pairLapWeight,
  };
}
const safeId = (raw, prefix = 'w_') => {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return /^[\w.-]{1,80}$/.test(s) ? s : prefix + Math.random().toString(36).slice(2, 10);
};
const sceneId = 'default';
const validVrmFilename = raw => {
  const name = basename(String(raw || '').trim());
  if (!name || !/^[\w.\-\u4e00-\u9fa5 ()]{1,120}\.vrm$/i.test(name) || name.includes('..')) {
    throw fail('VRM 文件名无效（仅支持 .vrm 文件）');
  }
  return name;
};
const validPropFilename = raw => {
  const name = basename(String(raw || '').trim());
  if (!name || !/^[\w.\-\u4e00-\u9fa5 ()]{1,120}\.glb$/i.test(name) || name.includes('..')) {
    throw fail('摆件模型文件名无效（仅支持 .glb 二进制 glTF 文件）');
  }
  return name;
};
const validPortraitFilename = raw => {
  const name = basename(String(raw || '').trim());
  if (!name || !/^[\w.\-\u4e00-\u9fa5 ()]{1,120}\.(?:png|webp|jpe?g|gif)$/i.test(name) || name.includes('..')) {
    throw fail('立绘文件名无效（仅支持 png / webp / jpg / gif 图片）');
  }
  return name;
};
const portraitMimeType = name => {
  const ext = extname(String(name || '')).toLowerCase();
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
};
const validPlayerAvatar = raw => {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return 'preset:nav-male';
  if (s === 'vrm:navigator_female_v1.vrm') return 'preset:nav-female';
  if (s === 'vrm:navigator_male_v1.vrm') return 'preset:nav-male';
  if (PLAYER_PRESET_IDS.includes(s)) return s;
  if (s.startsWith('vrm:')) return 'vrm:' + validVrmFilename(s.slice(4));
  throw fail('玩家角色形象标识无效');
};

// Default lounge sofa (the lap-pillow corner) and helpers to place companions around it
const PRESET_SOFA = Object.freeze({ x: 4.4, z: 5.4, rot: -Math.PI * 0.75 });
const sofaLocalToWorld = (lx, lz) => {
  const c = Math.cos(PRESET_SOFA.rot);
  const s = Math.sin(PRESET_SOFA.rot);
  return {
    x: Math.round((PRESET_SOFA.x + lx * c + lz * s) * 100) / 100,
    z: Math.round((PRESET_SOFA.z - lx * s + lz * c) * 100) / 100,
  };
};
// Open-ground starting spots evenly spread across the enlarged (r = 20.3m) plaza & north terrace,
// >= 4.9m apart from each other and clear of furniture, pond water, and player spawn (0, 6.0).
const PRESET_ROAM_SPOTS = [
  [-4.4, 1.8],   // West-central courtyard
  [6.6, -3.6],   // Northeast lower garden
  [0.4, -2.4],   // Central north stone walkway
  [-9.2, 0.6],   // West lush meadow
  [-3.6, -8.4],  // Elevated north terrace (west overlook, y = 0.6)
  [8.2, 7.6],    // Southeast viewing bench garden
  [-8.8, -5.8],  // Northwest blossom garden
  [4.4, -8.2],   // Elevated north terrace (east stargazing side, y = 0.6)
  [-5.2, 8.6],   // Southwest lantern courtyard
  [11.4, -4.6],  // Far east pine & blossom terrace approach
];
const terrainSurfaceY = (terrain, x, z) => {
  let maxH = 0;
  for (const t of terrain || []) {
    if (!t) continue;
    const cos = Math.cos(-(t.rot || 0));
    const sin = Math.sin(-(t.rot || 0));
    const dx = x - (t.x || 0);
    const dz = z - (t.z || 0);
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    const hw = (t.w || 2) * 0.5;
    const hd = (t.d || 2) * 0.5;
    if (t.kind === 'terrain-stairs') {
      if (Math.abs(lx) > hw + 0.04 || lz < -hd - 0.18 || lz > hd + 0.08) continue;
      const u = Math.max(0, Math.min(1, (hd - lz) / Math.max(0.2, 2 * hd)));
      maxH = Math.max(maxH, u * (t.h || 0.6));
      continue;
    }
    if (Math.abs(lx) > hw + 0.04 || Math.abs(lz) > hd + 0.04) continue;
    if (t.kind === 'terrace-platform') {
      maxH = Math.max(maxH, t.h || 0.6);
    } else if (t.kind === 'meadow-patch') {
      const r2 = (lx / hw) ** 2 + (lz / hd) ** 2;
      if (r2 <= 1) maxH = Math.max(maxH, (t.h || 0.1) * (1 - r2 * 0.65));
    } else if (t.kind === 'stone-path' || t.kind === 'stepping-stones') {
      maxH = Math.max(maxH, t.h || 0.04);
    }
  }
  return Math.round(maxH * 1000) / 1000;
};
const presetRoamSpot = (idx, terrain = null) => {
  const i = Math.max(0, Math.floor(Number(idx) || 0));
  const [bx, bz] = PRESET_ROAM_SPOTS[i % PRESET_ROAM_SPOTS.length];
  const ring = Math.floor(i / PRESET_ROAM_SPOTS.length);
  const x = Math.round((bx + ring * 1.1) * 100) / 100;
  const z = Math.round((bz + ring * 0.9) * 100) / 100;
  const y = terrain ? terrainSurfaceY(terrain, x, z) : 0;
  const rot = Math.round(Math.atan2(-x, 2.0 - z) * 100) / 100;
  return { x, y, z, rot };
};
const pickSpreadRoamSpot = (terrain, existingResidents = [], fallbackIdx = 0) => {
  if (!existingResidents.length) return presetRoamSpot(fallbackIdx, terrain);
  let best = null;
  let bestMinDist = -1;
  for (let i = 0; i < PRESET_ROAM_SPOTS.length; i++) {
    const cand = presetRoamSpot(i, terrain);
    let minD = Math.hypot(cand.x - 0, cand.z - 6.0);
    for (const r of existingResidents) {
      minD = Math.min(minD, Math.hypot(cand.x - (r.x || 0), cand.z - (r.z || 0)));
    }
    if (minD > bestMinDist) {
      bestMinDist = minD;
      best = cand;
    }
  }
  return best || presetRoamSpot(fallbackIdx, terrain);
};

// Default room: everyone follows the random routine (strolls & pauses, desk work, resting in pairs),
// with Claude & DeepSeek resting on the sofa (DeepSeek's head on Claude's lap) when both are present.
export function presetLayout(realm = 'floating-isle', avatars = [], { companions = [], bindings = {}, portraits = {}, behaviors = {} } = {}) {
  const chosenRealm = REALMS.includes(realm) ? realm : 'floating-isle';

  // Positions are laid out for the 1.4x enlarged island plaza (walkable radius ~20m)
  const terrain = [
    // Elevated north stargazing & collaboration terrace
    { id: 't_north_terrace', kind: 'terrace-platform', x: 0, z: -9.6, rot: 0, w: 11.6, d: 6.4, h: 0.6 },
    { id: 't_north_stairs', kind: 'terrain-stairs', x: 0, z: -5.5, rot: 0, w: 2.8, d: 1.6, h: 0.6 },
    // East garden pond & stepping stones
    { id: 't_east_pond', kind: 'water-pond', x: 9.4, z: 3.0, rot: 0, w: 5.4, d: 4.4, h: 0.12 },
    { id: 't_pond_stones', kind: 'stepping-stones', x: 6.0, z: 3.0, rot: 0.2, w: 2.0, d: 2.0, h: 0.08 },
    // Central stone walkway & west meadow
    { id: 't_walkway_main', kind: 'stone-path', x: 0, z: 1.0, rot: 0, w: 2.6, d: 11.4, h: 0.04 },
    { id: 't_west_meadow', kind: 'meadow-patch', x: -10.4, z: -1.6, rot: 0, w: 5.6, d: 5.6, h: 0.10 },
  ];

  const hostUser = resolveHostUsername();
  const tea = sofaLocalToWorld(0, 2.0);
  const speakerSpot = sofaLocalToWorld(1.42, 0.35);
  const items = [
    // Host Windows PC terminal (named after this machine's OS username; diegetic exit back to Windows / Starport)
    { id: 'f_host_pc', kind: 'host-pc', x: -5.3, y: 0, z: 5.0, rot: -Math.PI * 0.25, companionId: null, label: hostUser },
    // Central rug & companion workstations
    { id: 'f_rug_main', kind: 'rug-rect', x: -3.9, y: 0, z: -0.8, rot: 0, companionId: null, label: '' },
    { id: 'f_desk_1', kind: 'desk-standard', x: -3.9, y: 0, z: -1.6, rot: 0, companionId: null, label: '一号工位' },
    { id: 'f_desk_2', kind: 'desk-scholar', x: 3.9, y: 0, z: -1.6, rot: 0, companionId: null, label: '二号书案' },
    { id: 'f_desk_3', kind: 'desk-holo', x: -6.6, y: 0, z: -1.6, rot: Math.PI * 0.12, companionId: null, label: '三号全息台' },
    // Collaboration zone & floor-standing LaTeX co-reading smart screen
    { id: 'f_tex_screen', kind: 'collab-tex-screen', x: 2.6, y: 0, z: 2.8, rot: -0.52, companionId: null, label: '立地式电子屏' },
    { id: 'f_collab_board', kind: 'collab-whiteboard', x: -3.0, y: 0.6, z: -11.6, rot: 0.22, companionId: null, label: '协作白板' },
    { id: 'f_collab_table', kind: 'collab-roundtable', x: 1.1, y: 0.6, z: -9.4, rot: 0, companionId: null, label: '研讨圆桌' },
    { id: 'f_telescope', kind: 'star-telescope', x: 4.6, y: 0.6, z: -11.4, rot: -0.45, companionId: null, label: '观星镜' },
    // Lounge corner: the one sofa (lap-pillow spot), tea table & bound music speaker
    { id: 'f_sofa', kind: 'lounge-sofa', x: PRESET_SOFA.x, y: 0, z: PRESET_SOFA.z, rot: PRESET_SOFA.rot, companionId: null, label: '' },
    { id: 'f_tea', kind: 'coffee-table', x: tea.x, y: 0, z: tea.z, rot: Math.PI * 0.25, companionId: null, label: '' },
    { id: 'f_speaker', kind: 'music-speaker', x: speakerSpot.x, y: 0, z: speakerSpot.z, rot: Math.round((PRESET_SOFA.rot - 0.35) * 100) / 100, companionId: null, label: '星韵留声音响' },
    { id: 'f_shelf_1', kind: 'bookshelf', x: -6.2, y: 0, z: -4.5, rot: 0, companionId: null, label: '' },
    { id: 'f_lamp_1', kind: 'floor-lamp', x: -2.0, y: 0, z: -3.6, rot: 0, companionId: null, label: '' },
    { id: 'f_lamp_2', kind: 'stone-lantern', x: 6.3, y: 0, z: 0.4, rot: 0, companionId: null, label: '' },
    { id: 'f_lamp_3', kind: 'stone-lantern', x: -7.6, y: 0, z: 7.4, rot: 0, companionId: null, label: '' },
    { id: 'f_lamp_4', kind: 'stone-lantern', x: 7.6, y: 0, z: 9.4, rot: 0, companionId: null, label: '' },
    { id: 'f_tree_1', kind: 'potted-tree', x: -10.4, y: 0.1, z: -1.6, rot: 0, companionId: null, label: '' },
    { id: 'f_tree_2', kind: 'potted-tree', x: 9.0, y: 0, z: -3.0, rot: 1.1, companionId: null, label: '' },
    { id: 'f_tree_3', kind: 'potted-tree', x: -13.6, y: 0, z: 4.2, rot: 0.6, companionId: null, label: '' },
    { id: 'f_blossom_1', kind: 'blossom-tree', x: -12.0, y: 0, z: -5.6, rot: 0.4, companionId: null, label: '' },
    { id: 'f_blossom_2', kind: 'blossom-tree', x: 11.5, y: 0, z: -8.5, rot: -0.6, companionId: null, label: '' },
    { id: 'f_rockery_1', kind: 'rockery-waterfall', x: 13.2, y: 0, z: 1.0, rot: -0.65, companionId: null, label: '' },
    { id: 'f_gate', kind: 'arch-gate', x: 0, y: 0, z: 9.0, rot: 0, companionId: null, label: '星港壶门' },
    { id: 'f_bench', kind: 'wooden-bench', x: 9.4, y: 0, z: 6.8, rot: Math.PI, companionId: null, label: '' },
  ];

  // Lap-pillow lounge anchor in front of the sofa: both Claude & DeepSeek keep `mode: 'random'`,
  // and on room entry the client immediately seeds an active arrived random lap-pillow session on `f_sofa`.
  const giverStart = sofaLocalToWorld(0.34, 1.0);
  const receiverStart = sofaLocalToWorld(-0.62, 1.0);
  const placeAtSofaLounge = (giver, receiver) => {
    Object.assign(giver, { mode: 'random', deskId: null, ...giverStart, y: 0, rot: Math.round(PRESET_SOFA.rot * 100) / 100 });
    Object.assign(receiver, { mode: 'random', deskId: null, ...receiverStart, y: 0, rot: Math.round(PRESET_SOFA.rot * 100) / 100 });
    delete giver.pairPartnerId;
    delete giver.pairRole;
    delete receiver.pairPartnerId;
    delete receiver.pairRole;
  };

  const residents = [];
  if (companions.length) {
    const hasPrefComp = c => !!(c?.id && behaviors?.[c.id]?.mode);
    const lapClaudeComp = companions.find(c => c.provider === 'claude' && !hasPrefComp(c)) || null;
    const lapDeepseekComp = companions.find(c => c.provider === 'deepseek' && c !== lapClaudeComp && !hasPrefComp(c)) || null;
    const useEntryLapPair = !!(lapClaudeComp && lapDeepseekComp);

    const deskSlots = ['f_desk_1', 'f_desk_2', 'f_desk_3'];
    let deskCursor = 0;
    let roamIdx = 0;
    companions.forEach(comp => {
      const rid = 'comp:' + comp.id;
      const vrm = companionVrm(comp, avatars, bindings, portraits);
      const beh = behaviors?.[comp.id] || null;
      const prefMode = beh?.mode && ['desk', 'stroll', 'stand', 'random'].includes(beh.mode) ? beh.mode : null;
      // Without an explicit preference everyone follows the random routine
      const deskItem = prefMode === 'desk' && deskCursor < deskSlots.length ? items.find(it => it.id === deskSlots[deskCursor++]) : null;
      const chosenMode = prefMode ? (prefMode === 'desk' && !deskItem ? 'random' : prefMode) : 'random';
      if (deskItem) deskItem.companionId = rid;
      const isLapMember = useEntryLapPair && (comp === lapClaudeComp || comp === lapDeepseekComp);
      const spot = isLapMember || deskItem ? { x: 0, y: 0, z: 0, rot: 0 } : presetRoamSpot(roamIdx++, terrain);
      residents.push({
        id: rid,
        kind: 'companion',
        companionId: comp.id,
        name: comp.name,
        provider: comp.provider,
        model: comp.model || '',
        effort: comp.effort || '',
        service: comp.service || '',
        vrm,
        mode: chosenMode,
        deskId: deskItem ? deskItem.id : null,
        ...(deskItem ? { seatIndex: 0 } : {}),
        ...(beh?.randomConfig ? { randomConfig: sanitizeRandomConfig(beh.randomConfig, DEFAULT_RANDOM_CONFIG) } : {}),
        x: deskItem ? deskItem.x : spot.x,
        y: deskItem ? (deskItem.y || 0) : spot.y,
        z: deskItem ? deskItem.z : spot.z,
        rot: deskItem ? deskItem.rot : spot.rot,
      });
    });
    // Position Claude & DeepSeek at the sofa corner while keeping `mode: 'random'`
    if (useEntryLapPair) {
      const claude = residents.find(r => r.companionId === lapClaudeComp.id);
      const deepseek = residents.find(r => r.companionId === lapDeepseekComp.id);
      if (claude && deepseek) placeAtSofaLounge(claude, deepseek);
    }
  }

  return {
    version: 1,
    realm: chosenRealm,
    spawn: { x: 0, z: 6.0, rot: 0 },
    randomDefaults: { ...DEFAULT_RANDOM_CONFIG },
    speakerSeeded: true,
    texScreenSeeded: true,
    terrain,
    items,
    residents,
    updatedAt: new Date().toISOString(),
  };
}

const FLOOR_PLAN_KEY = 'world.sceneFloorPlan';
const room2DFor = (layouts, roomId) => Object.hasOwn(layouts, roomId) ? layouts[roomId] : { positions: {} };

function sanitizeRoom2DPositions(raw) {
  const positions = {};
  for (const key of ['desk_scholar', 'lounge_sofa', 'music_speaker', 'host_pc', 'tex_screen']) {
    const point = raw?.positions?.[key];
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) continue;
    positions[key] = { x: clamp(point.x, 0, 1376, 0), y: clamp(point.y, 322, 753, 322) };
  }
  return { positions };
}

function validateRoom2DRoutes(items) {
  const boxes = items.map(furnitureBox).filter(Boolean);
  if (!isWalkable(PLAYER_SPAWN, PLAYER_RADIUS, FLOOR, boxes)) throw fail('请留出客厅中央的出生点');
  if (!hasReachableHost(items, PLAYER_SPAWN, boxes)) throw fail('请留出从客厅中央走到电脑的通道');
}

function sanitizeRoom2D(raw, previous, keepsakes) {
  const positions = sanitizeRoom2DPositions(raw).positions;
  if (raw.version !== undefined && raw.version !== 1 && raw.version !== 2) {
    throw fail('不支持的 2D 布局版本');
  }
  if (raw.version !== 2 && previous.version !== 2) {
    validateRoom2DRoutes(legacyRoomFurniture(positions));
    return { positions };
  }

  const items = raw.version === 2 ? raw.items : previous.items.map(item => {
    const legacy = LEGACY_FURNITURE.find(base => base.id === item.id && base.kind === item.kind);
    return legacy && positions[item.id] ? { ...item, ...positions[item.id] } : item;
  });
  if (!Array.isArray(items) || items.length > 48) throw fail('2D 客厅最多容纳 48 件家具');
  const ids = new Set();
  const clean = items.map(item => {
    if (typeof item?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(item.id) ||
        ids.has(item.id) || typeof item.kind !== 'string' || (!Object.hasOwn(FURNITURE_2D, item.kind) && !isKeepsakeKind(item.kind)) ||
        !Number.isFinite(item.x) || !Number.isFinite(item.y) ||
        (item.flipX !== undefined && typeof item.flipX !== 'boolean')) {
      throw fail('2D 家具的标识、类型、坐标或朝向无效');
    }
    ids.add(item.id);
    const row = { id: item.id, kind: item.kind, ...clampToFloor(item, 0, FLOOR), flipX: item.flipX === true };
    if (isKeepsakeKind(item.kind)) {
      const old = previous.items?.find(existing => existing.id === item.id && existing.kind === item.kind);
      const unlocked = keepsakes.find(entry => entry.kind === item.kind);
      if (!old && !unlocked) throw fail('该纪念摆件尚未解锁', 403);
      row.footprint = normalizeKeepsakeFootprint(old ? old.footprint : unlocked.footprint);
    }
    return row;
  });
  validateRoom2DRoutes(clean);
  const oldItems = roomFurniture(previous);
  for (const item of clean.filter(row => isKeepsakeKind(row.kind))) {
    const box = furnitureBox(item);
    if (clean.some(other => {
      if (other.id === item.id) return false;
      const bounds = furnitureBox(other);
      return bounds && box.left < bounds.right && box.right > bounds.left && box.top < bounds.bottom && box.bottom > bounds.top;
    })) throw fail('纪念摆件与家具重叠');
  }
  const issue = incrementalRouteIssue(oldItems, clean);
  if (issue === 'seat') throw fail('请留出家具入座通道');
  const compatiblePositions = {};
  for (const item of clean) {
    if (LEGACY_FURNITURE.some(base => base.id === item.id && base.kind === item.kind)) {
      compatiblePositions[item.id] = { x: item.x, y: item.y };
    }
  }
  return { version: 2, rev: (previous.rev ?? 0) + 1, items: clean, positions: compatiblePositions };
}

export function sanitizeLayout(raw, avatars = []) {
  if (!raw || typeof raw !== 'object') throw fail('布局数据无效');
  const realm = REALMS.includes(raw.realm) ? raw.realm : 'floating-isle';
  const randomDefaults = sanitizeRandomConfig(raw.randomDefaults, DEFAULT_RANDOM_CONFIG);

  const terrainIn = Array.isArray(raw.terrain) ? raw.terrain.slice(0, 160) : [];
  const terrain = terrainIn
    .filter(t => t && TERRAIN_KINDS.includes(t.kind))
    .map((t, idx) => ({
      id: safeId(t.id, `t_${idx}_`),
      kind: t.kind,
      x: clamp(t.x, -26, 26, 0),
      z: clamp(t.z, -26, 26, 0),
      rot: clamp(t.rot, -Math.PI * 4, Math.PI * 4, 0),
      w: clamp(t.w, 0.8, 16, 3),
      d: clamp(t.d, 0.8, 16, 3),
      h: clamp(t.h, 0.02, 3.6, 0.4),
    }));

  const itemsIn = Array.isArray(raw.items) ? raw.items.slice(0, 220) : [];
  const items = itemsIn
    .filter(it => it && ITEM_KINDS.includes(it.kind))
    .map((it, idx) => {
      const seats = it.kind === 'collab-roundtable'
        ? Math.round(clamp(it.seats, 2, 8, 4))
        : undefined;
      const maxCap = (it.kind === 'desk-standard' || it.kind === 'desk-scholar' || it.kind === 'desk-holo')
        ? 1
        : it.kind === 'collab-roundtable'
          ? seats
          : (it.kind === 'collab-whiteboard' || it.kind === 'collab-tex-screen')
            ? 2
            : 0;
      const rawIds = Array.isArray(it.companionIds) && it.companionIds.length
        ? it.companionIds
        : (typeof it.companionId === 'string' && it.companionId ? [it.companionId] : []);
      const companionIds = maxCap > 0
        ? [...new Set(rawIds.filter(cid => typeof cid === 'string' && cid.trim() && cid.length <= 140).map(cid => cid.trim()))].slice(0, maxCap)
        : [];
      const isCustomGlb = it.kind === 'custom-glb';
      const glbName = isCustomGlb && typeof it.glb === 'string' && /^[\w.\-\u4e00-\u9fa5 ()]{1,120}\.glb$/i.test(basename(it.glb.trim()))
        ? basename(it.glb.trim())
        : '';
      if (isCustomGlb && !glbName) return null;
      return {
        id: safeId(it.id, `f_${idx}_`),
        kind: it.kind,
        x: clamp(it.x, -26, 26, 0),
        y: clamp(it.y, 0, 5, 0),
        z: clamp(it.z, -26, 26, 0),
        rot: clamp(it.rot, -Math.PI * 4, Math.PI * 4, 0),
        ...(seats !== undefined ? { seats } : {}),
        ...(isCustomGlb ? {
          glb: glbName,
          scale: clamp(it.scale, 0.1, 8, 1),
          elev: clamp(it.elev, -2, 4, 0),
          walkable: Boolean(it.walkable),
        } : {}),
        companionId: companionIds[0] || null,
        ...(maxCap > 1 ? { companionIds } : {}),
        label: typeof it.label === 'string' ? it.label.trim().slice(0, 60) : '',
      };
    })
    .filter(Boolean);

  // Guarantee at least one host-pc exit terminal in every room, defaulting label to OS username
  const hostUser = resolveHostUsername();
  if (!items.some(it => it.kind === 'host-pc')) {
    items.unshift({
      id: 'f_host_pc',
      kind: 'host-pc',
      x: -3.8,
      y: 0,
      z: 3.6,
      rot: -Math.PI * 0.25,
      companionId: null,
      label: hostUser,
    });
  }
  for (const it of items) {
    if (it.kind === 'host-pc' && (!it.label || it.label === '这台电脑')) {
      it.label = hostUser;
    }
  }

  const validVrmSet = new Set(avatars.map(a => a.filename));
  const residentsIn = Array.isArray(raw.residents) ? raw.residents.slice(0, 32) : [];
  const seenIds = new Set();
  const residents = [];
  for (const r of residentsIn) {
    if (!r || typeof r !== 'object') continue;
    const id = typeof r.id === 'string' ? r.id.trim().slice(0, 140) : '';
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const kind = r.kind === 'companion' ? 'companion' : 'vrm';
    const vrm = typeof r.vrm === 'string' && (!validVrmSet.size || validVrmSet.has(r.vrm) || /^[\w.\-\u4e00-\u9fa5 ()]{1,120}\.vrm$/i.test(r.vrm))
      ? basename(r.vrm)
      : '';
    const provider = isValidWorldProvider(r.provider) ? r.provider : inferWorldProvider(r.name, vrm);
    const seatIndex = Number.isInteger(r.seatIndex) && r.seatIndex >= 0 && r.seatIndex < 8 ? r.seatIndex : null;
    const mode = RESIDENT_MODES.includes(r.mode) ? r.mode : 'desk';
    const isPairMode = mode === 'pair-comb' || mode === 'pair-lap';
    const pairPartnerId = isPairMode && typeof r.pairPartnerId === 'string' && r.pairPartnerId.trim().length <= 140
      ? r.pairPartnerId.trim()
      : null;
    const pairRole = isPairMode && r.pairRole === 'receiver' ? 'receiver' : 'giver';
    residents.push({
      id,
      kind,
      companionId: kind === 'companion' && typeof r.companionId === 'string' ? r.companionId.slice(0, 80) : null,
      name: typeof r.name === 'string' ? r.name.trim().slice(0, 60) : '伙伴',
      provider,
      model: typeof r.model === 'string' ? r.model.trim().slice(0, 200) : '',
      effort: typeof r.effort === 'string' && /^[\w-]*$/.test(r.effort) ? r.effort.slice(0, 60) : '',
      service: typeof r.service === 'string' ? r.service.trim().slice(0, 200) : '',
      vrm,
      mode,
      deskId: typeof r.deskId === 'string' && r.deskId.length <= 80 ? r.deskId : null,
      ...(seatIndex !== null ? { seatIndex } : {}),
      ...(isPairMode && pairPartnerId ? { pairPartnerId, pairRole } : {}),
      ...(r.randomConfig && typeof r.randomConfig === 'object'
        ? { randomConfig: sanitizeRandomConfig(r.randomConfig, randomDefaults) }
        : {}),
      x: clamp(r.x, -25, 25, 0),
      y: clamp(r.y, 0, 5, 0),
      z: clamp(r.z, -25, 25, 0),
      rot: clamp(r.rot, -Math.PI * 4, Math.PI * 4, 0),
    });
  }

  const spawn = {
    x: clamp(raw.spawn?.x, -24, 24, 0),
    z: clamp(raw.spawn?.z, -24, 24, 4.2),
    rot: clamp(raw.spawn?.rot, -Math.PI * 4, Math.PI * 4, 0),
  };

  return {
    version: 1,
    realm,
    spawn,
    randomDefaults,
    ...(raw.rosterSynced === true ? { rosterSynced: true } : {}),
    ...(raw.speakerSeeded === true ? { speakerSeeded: true } : {}),
    ...(raw.texScreenSeeded === true ? { texScreenSeeded: true } : {}),
    terrain,
    items,
    residents,
    updatedAt: new Date().toISOString(),
  };
}

export class WorldRealm {
  constructor(store, { rootDir = null, builtinPortraitsDir, weatherOptions, seedBuiltinWorkbenchCompanions = false, workshop } = {}) {
    this.workshop = workshop;
    this.seedBuiltinWorkbenchCompanions = seedBuiltinWorkbenchCompanions || workshop?.managed;
    this.portraitRequests = new Map();
    this.pendingPortraits = new Set();
    this.weather = createWorldWeather(weatherOptions);
    this.store = store;
    this.tempDir = null;
    if (rootDir) {
      this.worldDir = rootDir;
    } else if (store?.dataDir) {
      this.worldDir = join(store.dataDir, 'world');
    } else {
      this.tempDir = mkdtempSync(join(tmpdir(), 'starport-world-'));
      this.worldDir = this.tempDir;
    }
    this.avatarsDir = join(this.worldDir, 'avatars');
    this.portraitsDir = join(this.worldDir, 'portraits');
    this.portraitGallery = new PortraitGallery(store, this.worldDir, builtinPortraitsDir, workshop);
    this.unwatchPortraits = workshop?.onChange?.(({ id, action, item }) => {
      if (action === 'remove' && item?.type === 'portrait') this.portraitGallery.forgetPackage(
        id, this.readCompanionsFromDb(), this.listPortraits(), this.portraitBindings());
    });
    this.companionAvatarsDir = join(this.worldDir, 'companion-avatars');
    this.propsDir = join(this.worldDir, 'props');
    mkdirSync(this.avatarsDir, { recursive: true });
    mkdirSync(this.portraitsDir, { recursive: true });
    mkdirSync(this.companionAvatarsDir, { recursive: true });
    mkdirSync(this.propsDir, { recursive: true });
    this.seedBuiltinCompanionAvatars();
    this.told = new Map();
    ensureStoreChatFoldersSupport(store);
    this.restoreOrdinaryPortraitBindings();
  }

  // The short-lived reward gallery stored even ordinary selections separately.
  // Only a global selection may replace a global binding. Leave old saves intact.
  restoreOrdinaryPortraitBindings() {
    const { store } = this;
    const key = 'world.ordinaryPortraitBindingsRestored';
    if (!this.hasCompanionsTable() || store.setting(key, false) ||
        !store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='companion_portrait_choices'").get()) return;
    withTx(store.db, () => {
      const bindings = { ...this.portraitBindings() };
      const files = new Set(this.listPortraits().map(pt => pt.filename));
      const rows = store.db.prepare(`SELECT companion_id, ordinary_filename FROM companion_portrait_choices
        WHERE scope_id='' AND ordinary_filename IS NOT NULL`).all();
      for (const { companion_id: id, ordinary_filename: file } of rows) {
        if (file === '') delete bindings[id]; // Explicitly restored the original.
        else if (files.has(file)) bindings[id] = file;
      }
      if (rows.length) store.setSetting(PORTRAIT_BINDINGS_KEY, bindings);
      store.setSetting(key, true);
    });
  }

  seedBuiltinCompanionAvatars() {
    if (ollamaAvatarKind(this.companionAvatarsDir) === 'builtin') rmSync(join(this.companionAvatarsDir, 'ollama.png'), { force: true });
    if (!this.workshop?.managed) seedBuiltinCompanionAvatars(BUILTIN_COMPANION_AVATARS_DIR, this.companionAvatarsDir);
  }

  describeWorkspace(chat) {
    if (!chat) return '';
    const chatFolders = this.store?.chatFolders?.(chat.id) || (
      Array.isArray(chat.workspaces) && chat.workspaces.length
        ? chat.workspaces
        : (chat.workspace ? [chat.workspace] : [])
    );
    const extraFolders = chatFolders.filter(f => f && this.normFolderKey(f) !== this.normFolderKey(chat.workspace));
    if (!extraFolders.length) return '';
    return [
      '工作文件夹挂载说明：',
      `- 当前对话主工作文件夹（cwd，默认写入目录）：${chat.workspace}`,
      `- 当前对话额外挂载的工作文件夹：${extraFolders.join(' ； ')}。按本轮权限使用。`,
      '',
    ].join('\n');
  }

  prompt({ chat, resumed, desk }) {
    if (desk || !chat) return '';
    const text = this.describeWorkspace(chat);
    if (!text) { this.told.delete(chat.id); return ''; }
    if (resumed && this.told.get(chat.id) === text) return '';
    this.told.set(chat.id, text);
    return text;
  }

  close() {
    this.closed = true;
    this.unwatchPortraits?.();
    this.weather.close();
    if (this.tempDir) {
      try { rmSync(this.tempDir, { recursive: true, force: true }); } catch {}
      this.tempDir = null;
    }
  }

  listAvatars() {
    let entries = [];
    try { entries = readdirSync(this.avatarsDir, { withFileTypes: true }); } catch { return []; }
    const list = [];
    for (const entry of entries) {
      if (!entry.isFile() || extname(entry.name).toLowerCase() !== '.vrm') continue;
      const full = join(this.avatarsDir, entry.name);
      let info;
      try { info = statSync(full); } catch { continue; }
      const stem = basename(entry.name, extname(entry.name));
      list.push({
        filename: entry.name,
        label: prettyAvatarLabel(stem),
        size: info.size,
        updatedAt: info.mtime.toISOString(),
        url: '/api/world/avatar?name=' + encodeURIComponent(entry.name) + '&t=' + Math.floor(info.mtimeMs),
      });
    }
    return list.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  avatarBindings() {
    return this.store.setting(AVATAR_BINDINGS_KEY, {}) || {};
  }

  portraitBindings() {
    return this.store.setting(PORTRAIT_BINDINGS_KEY, {}) || {};
  }

  listPortraits() {
    let entries = [];
    try { entries = readdirSync(this.portraitsDir, { withFileTypes: true }); } catch { return []; }
    const list = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(?:png|webp|jpe?g|gif)$/i.test(entry.name)) continue;
      const full = join(this.portraitsDir, entry.name);
      let info;
      try { info = statSync(full); } catch { continue; }
      const stem = basename(entry.name, extname(entry.name));
      list.push({
        filename: entry.name,
        label: prettyAvatarLabel(stem),
        size: info.size,
        updatedAt: info.mtime.toISOString(),
        url: '/api/world/portrait?name=' + encodeURIComponent(entry.name) + '&t=' + Math.floor(info.mtimeMs),
      });
    }
    return list.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  setPortraitBinding(companionId, filename) {
    if (typeof companionId !== 'string' || !/^[\w-]{1,80}$/.test(companionId)) throw fail('伙伴标识无效');
    const all = { ...this.portraitBindings() };
    if (!filename) {
      delete all[companionId];
    } else {
      all[companionId] = validPortraitFilename(filename);
    }
    this.store.setSetting(PORTRAIT_BINDINGS_KEY, all);
    return all;
  }

  readPortrait(name) {
    const safe = validPortraitFilename(name);
    const full = resolve(this.portraitsDir, safe);
    const root = resolve(this.portraitsDir);
    if (full !== join(root, safe) && !full.startsWith(root + sep)) throw fail('非法路径', 403);
    let bytes;
    try { bytes = readFileSync(full); } catch { throw fail('立绘文件不存在', 404); }
    return { safe, bytes, mime: portraitMimeType(safe) };
  }

  portraitBytes(dataBase64, filename) {
    if (typeof dataBase64 !== 'string' || !dataBase64.length) throw fail('立绘图片内容为空');
    const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isWebp = buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    const isGif = buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8';
    if (!isPng && !isJpg && !isWebp && !isGif) {
      throw fail('不是有效的 PNG / JPG / WEBP / GIF 图片文件');
    }
    const mime = isPng ? 'image/png' : isJpg ? 'image/jpeg' : isWebp ? 'image/webp' : 'image/gif';
    if (filename && portraitMimeType(filename) !== mime) throw fail('立绘图片格式与文件扩展名不符');
    if (buf.length > 24 * 1024 * 1024) throw fail('立绘图片超过 24 MB 上限', 413);
    return buf;
  }

  savePortrait(name, dataBase64) {
    const safe = validPortraitFilename(name);
    const buf = this.portraitBytes(dataBase64);
    mkdirSync(this.portraitsDir, { recursive: true });
    writeFileSync(join(this.portraitsDir, safe), buf);
    return this.listPortraits().find(p => p.filename === safe);
  }

  async savePortraitGallerySelection({ companionId, selection, upload, sha256, allowDownload = false }) {
    if (typeof allowDownload !== 'boolean' ||
        (sha256 !== undefined && sha256 !== '' && (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)))) {
      throw fail('立绘下载确认参数无效');
    }
    const comp = this.readCompanionsFromDb().find(comp => comp.id === companionId);
    if (!comp) throw fail('伙伴不存在', 404);
    const name = upload && validPortraitFilename(upload.name);
    const image = upload ? { name, bytes: this.portraitBytes(upload.data, name) } : null;
    const request = Symbol();
    this.portraitRequests.set(companionId, request);
    try {
      if (!image) await this.portraitGallery.prepare(comp, this.listPortraits(), this.portraitBindings(), selection,
        { allowDownload, digest: sha256 });
      const current = this.readCompanionsFromDb().find(comp => comp.id === companionId);
      if (!current) throw fail('伙伴不存在', 404);
      if (this.closed || this.portraitRequests.get(companionId) !== request) throw fail('立绘选择已更新', 409);
      return this.portraitGallery.save(current, this.listPortraits(), this.portraitBindings(), selection, image);
    } finally {
      if (this.portraitRequests.get(companionId) === request) this.portraitRequests.delete(companionId);
    }
  }

  deletePortraitUpload(companionId, selection) {
    const comp = this.readCompanionsFromDb().find(comp => comp.id === companionId);
    return this.portraitGallery.removeUpload(comp, this.listPortraits(), this.portraitBindings(), selection);
  }

  deletePortrait(name) {
    const safe = validPortraitFilename(name);
    try { rmSync(join(this.portraitsDir, safe), { force: true }); } catch {}
    return { ok: true, portraits: this.listPortraits() };
  }

  listCompanionAvatars() {
    let entries = [];
    try { entries = readdirSync(this.companionAvatarsDir, { withFileTypes: true }); } catch { return []; }
    const list = [];
    const builtin = new Set(BUILTIN_COMPANION_SPECS.map(spec => spec.avatarImage));
    const append = (filename, full) => {
      let info;
      try { info = statSync(full); } catch { return; }
      const stem = basename(filename, extname(filename));
      list.push({ filename, label: prettyAvatarLabel(stem), size: info.size, updatedAt: info.mtime.toISOString(),
        ...(builtin.has(filename) ? {} : { custom: true }),
        url: '/api/world/companion-avatar?name=' + encodeURIComponent(filename) + '&t=' + Math.floor(info.mtimeMs) });
    };
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(?:png|webp|jpe?g|gif)$/i.test(entry.name)) continue;
      append(entry.name, join(this.companionAvatarsDir, entry.name));
    }
    const local = new Set(list.map(item => item.filename));
    for (const { avatarImage } of BUILTIN_COMPANION_SPECS) {
      if (local.has(avatarImage)) continue;
      const installed = this.workshop?.asset('/world/companion-avatars/' + avatarImage);
      if (installed) append(avatarImage, installed);
      else if (this.workshop?.managed) {
        const version = this.workshop.avatarVersion?.(avatarImage);
        list.push({ filename: avatarImage, label: prettyAvatarLabel(basename(avatarImage, '.png')), size: 0,
          url: '/api/world/companion-avatar?name=' + encodeURIComponent(avatarImage) + (version ? '&v=' + version : '') });
      }
    }
    return list.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  readCompanionAvatar(name) {
    const safe = validPortraitFilename(name);
    const full = resolve(this.companionAvatarsDir, safe);
    const root = resolve(this.companionAvatarsDir);
    if (full !== join(root, safe) && !full.startsWith(root + sep)) throw fail('非法路径', 403);
    let bytes;
    try {
      bytes = readFileSync(full);
    } catch {
      const builtinFull = resolve(BUILTIN_COMPANION_AVATARS_DIR, safe);
      const builtinRoot = resolve(BUILTIN_COMPANION_AVATARS_DIR);
      if (builtinFull !== join(builtinRoot, safe) && !builtinFull.startsWith(builtinRoot + sep)) {
        throw fail('非法路径', 403);
      }
      const installed = this.workshop?.asset('/world/companion-avatars/' + safe);
      if (!installed && this.workshop?.managed) throw fail('头像图片不存在', 404);
      try { bytes = readFileSync(installed || builtinFull); } catch { throw fail('头像图片不存在', 404); }
    }
    return { safe, bytes, mime: portraitMimeType(safe) };
  }

  saveCompanionAvatar(name, dataBase64) {
    const rawSafe = validPortraitFilename(name);
    if (typeof dataBase64 !== 'string' || !dataBase64.length) throw fail('头像图片内容为空');
    const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isWebp = buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    const isGif = buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8';
    if (!isPng && !isJpg && !isWebp && !isGif) {
      throw fail('不是有效的 PNG / JPG / WEBP / GIF 头像图片文件');
    }
    if (buf.length > 12 * 1024 * 1024) throw fail('头像图片超过 12 MB 上限', 413);
    const ext = extname(rawSafe).toLowerCase() || '.png';
    const stem = basename(rawSafe, extname(rawSafe)).slice(0, 80) || 'avatar';
    const safe = `${stem}_${Date.now().toString(36)}${ext}`;
    mkdirSync(this.companionAvatarsDir, { recursive: true });
    writeFileSync(join(this.companionAvatarsDir, safe), buf);
    return this.listCompanionAvatars().find(p => p.filename === safe) || { filename: safe };
  }

  deleteCompanionAvatar(name) {
    const safe = validPortraitFilename(name);
    if (BUILTIN_COMPANION_SPECS.some(spec => spec.avatarImage === safe.toLowerCase())) throw fail('内置头像不能删除');
    rmSync(join(this.companionAvatarsDir, safe), { force: true });
    const db = this.store.db;
    // Everyone still using the picture goes back to the default: a built-in companion's own
    // avatar, otherwise the initial. Project settings follow the companion again.
    const reset = {};
    withTx(db, () => {
      const save = db.prepare('UPDATE companions SET data=?, updated=? WHERE id=?');
      for (const row of db.prepare("SELECT id,data FROM companions WHERE json_extract(data,'$.avatarImage')=?").all(safe)) {
        const data = JSON.parse(row.data);
        data.avatarImage = BUILTIN_COMPANION_SPECS.find(spec => spec.id === data.builtinKey)?.avatarImage || '';
        reset[row.id] = data.avatarImage;
        save.run(JSON.stringify(data), new Date().toISOString(), row.id);
      }
      for (const table of ['room_members', 'project_members']) {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
        db.prepare(`UPDATE ${table} SET member_config=json_remove(member_config,'$.avatarImage')
          WHERE json_valid(member_config) AND json_extract(member_config,'$.avatarImage')=?`).run(safe);
      }
      const configs = this.store.setting('workflows.workbenchConfigs', {}) || {};
      if (Object.values(configs).some(config => config?.avatarImage === safe)) {
        this.store.setSetting('workflows.workbenchConfigs', Object.fromEntries(Object.entries(configs).map(([id, config]) => {
          if (config?.avatarImage !== safe) return [id, config];
          const { avatarImage, ...rest } = config;
          return [id, rest];
        })));
      }
    });
    this.store.intimacy?.broadcast('workflows', { reason: 'workbench' });
    return { ok: true, companionAvatars: this.listCompanionAvatars(), reset };
  }

  companionBehaviors() {
    const raw = this.store.setting(COMPANION_BEHAVIORS_KEY, {}) || {};
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  getCompanionBehavior(companionId) {
    return this.companionBehaviors()[companionId] || null;
  }

  setCompanionBehavior(companionId, raw) {
    if (typeof companionId !== 'string' || !/^[\w-]{1,80}$/.test(companionId)) throw fail('伙伴标识无效');
    const all = { ...this.companionBehaviors() };
    if (!raw || raw.reset === true) {
      delete all[companionId];
    } else {
      const prev = all[companionId] || {};
      const mode = ['desk', 'stroll', 'stand', 'random'].includes(raw.mode) ? raw.mode : (prev.mode || 'desk');
      const randomConfig = sanitizeRandomConfig(raw.randomConfig, prev.randomConfig || DEFAULT_RANDOM_CONFIG);
      all[companionId] = { mode, randomConfig };
    }
    this.store.setSetting(COMPANION_BEHAVIORS_KEY, all);
    return all;
  }

  sceneCompanionConfig(companionId) {
    const configs = this.store.setting('workflows.workbenchConfigs', {});
    return configs?.[companionId] || null;
  }

  effectiveCompanionForRoom(_legacySceneId, comp) {
    if (!comp) return null;
    const ov = this.sceneCompanionConfig(comp.id);
    if (!ov) return comp;
    const provider = isValidWorldProvider(ov.provider) ? ov.provider : comp.provider;
    return {
      ...comp,
      name: typeof ov.name === 'string' && ov.name.trim() ? ov.name.trim() : comp.name,
      avatar: typeof ov.avatar === 'string' && ov.avatar.trim() ? ov.avatar.trim() : comp.avatar,
      avatarImage: ov.avatarImage !== undefined ? ov.avatarImage : (comp.avatarImage || ''),
      persona: ov.persona !== undefined ? ov.persona : (comp.persona || ''),
      provider,
      model: ov.model ?? comp.model ?? '',
      effort: ov.effort ?? comp.effort ?? '',
      service: ov.service ?? comp.service ?? '',
      ...roomGearTuning(comp, ov),
      defaultProvider: comp.provider,
      ...(ov.portrait !== undefined ? { portrait: ov.portrait } : {}),
      ...(ov.vrm !== undefined ? { vrm: ov.vrm } : {}),
      ...(ov.behavior && typeof ov.behavior === 'object' ? { behavior: ov.behavior } : {}),
      hasRoomOverride: true,
    };
  }

  effectiveBindingsForRoom() {
    const avatarBindings = { ...this.avatarBindings() };
    const portraitBindings = { ...this.portraitBindings() };
    const companionBehaviors = { ...this.companionBehaviors() };
    const ids = Object.keys(this.store?.setting?.('workflows.workbenchConfigs', {}) || {});
    for (const cid of ids) {
      const ov = this.sceneCompanionConfig(cid);
      if (!ov) continue;
      if (ov.vrm !== undefined) avatarBindings[cid] = ov.vrm;
      if (ov.portrait !== undefined) portraitBindings[cid] = ov.portrait;
      if (ov.behavior && typeof ov.behavior === 'object') companionBehaviors[cid] = ov.behavior;
    }
    return { avatarBindings, portraitBindings, companionBehaviors };
  }

  chatCompanions() {
    const raw = this.store.setting(CHAT_COMPANIONS_KEY, {}) || {};
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter(([id])=>this.store.chat?.(id)?.world_visible!==0));
  }

  setChatCompanion(chatId, companionId) {
    if (typeof chatId !== 'string' || !/^[\w-]{1,100}$/.test(chatId)) throw fail('对话标识无效');
    if(this.store.chat?.(chatId)?.world_visible===0)throw fail('对话不存在',404);
    const all = { ...this.store.setting(CHAT_COMPANIONS_KEY,{}) };
    if (!companionId) {
      delete all[chatId];
    } else if (typeof companionId === 'string' && /^[\w-]{1,80}$/.test(companionId)) {
      all[chatId] = companionId;
    } else {
      throw fail('伙伴标识无效');
    }
    // Prune deleted chats
    try {
      const validChats = new Set((this.store.list?.("backup")?.chats || []).map(c => c.id));
      validChats.add(chatId);
      for (const k of Object.keys(all)) {
        if (validChats.size > 1 && !validChats.has(k)) delete all[k];
      }
    } catch {}
    this.store.setSetting(CHAT_COMPANIONS_KEY, all);
    return this.chatCompanions();
  }

  hasCompanionsTable() {
    try {
      return !!this.store?.db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='companions'").get();
    } catch {
      return false;
    }
  }

  readCompanionsFromDb() {
    if (!this.hasCompanionsTable()) return [];
    try {
      const inactiveTable = this.store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workshop_data_inactive'").get();
      const active = inactiveTable ? " WHERE id NOT IN (SELECT record_id FROM workshop_data_inactive WHERE type='companion')" : '';
      return this.store.db.prepare('SELECT * FROM companions' + active + ' ORDER BY created, rowid').all().map(row => {
        const companion = JSON.parse(row.data);
        return { id: row.id, ...companion,
          ...(companion.gearVersion===2&&companion.gears?.length===0?{model:'',effort:'',service:''}:{}),
          ...worldChatSettings(companion, orderedCompanionGears(companion)),
          created: row.created, updated: row.updated };
      });
    } catch {
      return [];
    }
  }

  hasDefaultAiGirlPack(avatars = this.listAvatars(), portraits = this.listPortraits()) {
    if (this.seedBuiltinWorkbenchCompanions || portraits.length >= 4) return true;
    let matched = 0;
    for (const spec of DEFAULT_COMPANION_SPECS) {
      if (avatars.some(a => spec.vrmRe.test(a.filename))) matched++;
    }
    return matched >= 4;
  }

  activatedProviders() {
    const saved = this.store.setting(ACTIVATED_PROVIDERS_KEY, []);
    return Array.isArray(saved) ? saved : [];
  }

  ensureDefaultCompanions({ force = false, avatars = this.listAvatars(), portraits = this.listPortraits() } = {}) {
    if (!this.hasCompanionsTable()) return [];
    this.migrateCompanionActivations(avatars, portraits);
    return this.ensureBuiltinCompanions({ force, avatars, portraits });
  }

  ensureBuiltinCompanions({ force = false, providers = new Set(), avatars, portraits }) {
    const existing = this.readCompanionsFromDb();
    const bindings = { ...this.avatarBindings() };
    const portraitBindings = { ...this.portraitBindings() };
    const deleted = new Set(this.store.setting(DELETED_DEFAULTS_KEY, []));
    const seeded = this.store.setting(DEFAULT_COMPANIONS_SEEDED_KEY, false);
    const seedPack = force || (!seeded && this.hasDefaultAiGirlPack(avatars, portraits));
    const addHunyuan = seeded && !this.store.setting(HUNYUAN_SEEDED_KEY, false);
    const stamp = new Date().toISOString();
    let avatarChanged = false;
    let portraitChanged = false;

    for (const spec of BUILTIN_COMPANION_SPECS) {
      if (force) deleted.delete(spec.id);
      if (deleted.has(spec.id)) continue;
      let companion = existing.find(c => c.id === spec.id || c.builtinKey === spec.id);
      if (!companion && (seedPack || this.workshop?.managed || providers.has(spec.provider) ||
          (addHunyuan && spec.id === 'default_codebuddy'))) {
        const id = this.store.intimacy?.allocateCompanionId(spec.id) || spec.id;
        const data = {
          gearVersion: 2, gears: [],
          builtinKey: spec.id, bondPack: null, name: spec.name, avatar: spec.avatar, avatarImage: spec.avatarImage,
          role: spec.role, persona: '', provider: spec.provider, model: '', effort: '', service: '', access: 'workspace', options: {},
        };
        this.store.db.prepare('INSERT INTO companions VALUES(?,?,?,?)').run(id, JSON.stringify(data), stamp, stamp);
        companion = { id, ...data };
        existing.push(companion);
      }
      if (!companion) continue;
      if (companion.gearVersion !== 2) {
        reconcileBuiltinGears(this.store.db, companion.id, spec);
      }
      if (!companion.avatarImage && (force || !this.store.setting(DEFAULT_AVATAR_IMAGES_SEEDED_KEY, false))) {
        const row = this.store.db.prepare('SELECT data FROM companions WHERE id=?').get(companion.id);
        const data = { ...JSON.parse(row.data), avatarImage: spec.avatarImage };
        this.store.db.prepare('UPDATE companions SET data=?, updated=? WHERE id=?').run(JSON.stringify(data), stamp, companion.id);
      }
      const vrm = avatars.find(a => spec.vrmRe.test(a.filename))?.filename;
      const portrait = portraits.find(p => spec.portraitRe.test(p.filename))?.filename;
      if (vrm && !bindings[companion.id]) {
        bindings[companion.id] = vrm;
        avatarChanged = true;
      }
      if (portrait && !portraitBindings[companion.id]) {
        portraitBindings[companion.id] = portrait;
        portraitChanged = true;
      }
    }
    if (avatarChanged) this.store.setSetting(AVATAR_BINDINGS_KEY, bindings);
    if (portraitChanged) this.store.setSetting(PORTRAIT_BINDINGS_KEY, portraitBindings);
    if (seedPack) this.store.setSetting(DEFAULT_COMPANIONS_SEEDED_KEY, true);
    if (seedPack || addHunyuan) this.store.setSetting(HUNYUAN_SEEDED_KEY, true);
    if (existing.length && !this.store.setting(DEFAULT_AVATAR_IMAGES_SEEDED_KEY, false)) {
      this.store.setSetting(DEFAULT_AVATAR_IMAGES_SEEDED_KEY, true);
    }
    if (force) this.store.setSetting(DELETED_DEFAULTS_KEY, [...deleted]);
    return this.readCompanionsFromDb();
  }

  builtinForProvider(companions, provider) {
    const spec = BUILTIN_COMPANION_SPECS.find(item => item.provider === provider);
    return spec && companions.find(c => c.id === spec.id || c.builtinKey === spec.id);
  }

  migrateCompanionActivations(avatars, portraits) {
    if (this.store.setting(ACTIVATED_COMPANIONS_KEY) !== null) return;
    withTx(this.store.db, () => {
      const providers = new Set(this.activatedProviders());
      const builtinProviders = new Set(providers);
      const boundIds = new Set();
      const chatBindings = this.chatCompanions();
      // Earlier versions inferred activation from saved history. Recover only conversation replies,
      // preserving the per-turn companion snapshot even if the chat has since changed gears.
      const rows = this.store.db.prepare(`
        SELECT m.chat_id, m.provider, m.content, m.details, json_extract(c.options, '$.desk') AS desk
        FROM messages m JOIN chats c ON c.id = m.chat_id
        WHERE c.world_visible=1 AND m.role = 'assistant' AND m.status = 'complete' AND m.provider IS NOT NULL
          AND json_extract(m.details, '$.worldConversation') IS NOT 0
          AND (json_extract(c.options, '$.desk') IS NULL OR json_extract(c.options, '$.desk.persistent') = 1)
          AND NOT EXISTS (SELECT 1 FROM history_imports h WHERE h.chat_id = m.chat_id)
          AND NOT EXISTS (
            SELECT 1 FROM messages u WHERE u.chat_id = m.chat_id AND u.role = 'user'
              AND json_extract(u.details, '$.dispatchStep') IS NOT NULL
              AND json_extract(u.details, '$.workId') = json_extract(m.details, '$.workId')
          )
      `).iterate();
      for (const row of rows) {
        const details = JSON.parse(row.details);
        if (!String(details.finalAnswer || row.content || '').trim() || details.workflowRun) continue;
        if (!isValidWorldProvider(row.provider)) continue;
        const desk = row.desk ? JSON.parse(row.desk) : null;
        const companionId = desk?.companionId ?? (Object.hasOwn(details, 'worldCompanionId')
          ? details.worldCompanionId : Object.hasOwn(details, 'companionId')
            ? details.companionId : details.replyAuthor?.id || chatBindings[row.chat_id]);
        if (desk && !companionId) continue;
        providers.add(row.provider);
        if (companionId) boundIds.add(companionId);
        else builtinProviders.add(row.provider);
      }

      const companions = this.ensureBuiltinCompanions({ providers: builtinProviders, avatars, portraits });
      const saved = this.layouts().default;
      const deleted = new Set(this.store.setting(DELETED_DEFAULTS_KEY, []));
      const activated = new Set(companions.filter(c => boundIds.has(c.id) && !deleted.has(c.builtinKey || c.id)).map(c => c.id));
      for (const provider of builtinProviders) {
        const companion = this.builtinForProvider(companions, provider);
        if (companion && !deleted.has(companion.builtinKey || companion.id)) activated.add(companion.id);
      }
      this.store.setSetting(ACTIVATED_PROVIDERS_KEY, [...providers]);
      this.store.setSetting(ACTIVATED_COMPANIONS_KEY, [...activated]);
      // A saved workbench is authoritative, including partners previously put away.
      const welcomed = new Set([...activated, ...(saved?.residents || []).map(r => r.companionId).filter(Boolean)]);
      this.store.setSetting(WELCOMED_COMPANIONS_KEY, [...welcomed]);
      if (!saved && activated.size) {
        const layout = presetLayout('floating-isle', avatars, {
          companions: companions.filter(c => activated.has(c.id)).map(c => this.effectiveCompanionForRoom('default', c)),
          bindings: this.avatarBindings(), portraits: this.portraitBindings(), behaviors: this.companionBehaviors(),
        });
        this.store.setSetting(LAYOUT_KEY, layout);
      }
    });
  }

  activateWorkbenchCompanion({ provider, companionId }) {
    if (!isValidWorldProvider(provider)) return false;
    const current = this.readCompanionsFromDb();
    const companion = companionId ? current.find(c => c.id === companionId)
      : this.builtinForProvider(current, provider) || this.builtinForProvider(this.ensureBuiltinCompanions({
        providers: new Set([provider]), avatars: this.listAvatars(), portraits: this.listPortraits(),
      }), provider);
    if (!companion) return false;
    const welcomed = this.store.setting('workbench.welcomedCompanions', []);
    const newlyWelcomed = !welcomed.includes(companion.id);
    if (newlyWelcomed) {
      this.store.setSetting('workbench.welcomedCompanions', [...welcomed, companion.id]);
      const members = this.store.setting('workbench.personalRoster', []);
      if (!members.includes(companion.id)) this.store.setSetting('workbench.personalRoster', [...members, companion.id]);
    }
    const planetChanged = this.activateCompanion({ provider, companionId: companion.id });
    return newlyWelcomed || planetChanged;
  }

  migrateWorkbenchCompanionActivations() {
    const key = 'world.workbenchActivationsMigrated';
    if (this.store.setting(key, false)) return;
    withTx(this.store.db, () => {
      const chatted = new Set(this.store.setting('workbench.welcomedCompanions', []));
      for (const companion of this.readCompanionsFromDb()) {
        if (chatted.has(companion.id)) this.activateCompanion({ provider: companion.provider, companionId: companion.id, migrating: true });
      }
      this.store.setSetting(key, true);
    });
  }

  migratePortraitDefaults() {
    const key = 'world.workshopPortraitDefaultsMigrated';
    if (!this.workshop?.managed || this.store.setting(key, false)) return;
    withTx(this.store.db, () => {
      const activated = new Set(this.store.setting(ACTIVATED_COMPANIONS_KEY, []));
      const portraits = this.listPortraits();
      const bindings = this.portraitBindings();
      for (const comp of this.readCompanionsFromDb()) {
        if (activated.has(comp.id)) this.portraitGallery.pin(comp, portraits, bindings, { legacy: true });
      }
      this.store.setSetting(key, true);
    });
  }

  schedulePortrait(companionId) {
    if (!this.workshop?.managed || this.pendingPortraits.has(companionId)) return;
    this.pendingPortraits.add(companionId);
    // The runner batches activation with the reply and bond writes in an outer transaction.
    setImmediate(async () => {
      try {
        if (this.closed || !this.store.setting(ACTIVATED_COMPANIONS_KEY, []).includes(companionId)) return;
        const comp = this.readCompanionsFromDb().find(comp => comp.id === companionId);
        if (!comp) return;
        const gallery = this.portraitGallery.all([comp], this.listPortraits(), this.portraitBindings())[companionId];
        const item = gallery.items.find(item => item.id === gallery.recommended);
        if (!item?.packageId || item.src || !item.id.startsWith('builtin:')) return;
        if (this.workshop.get(item.packageId)?.target?.default !== true) return;
        await this.workshop.ensure(item.packageId);
      } catch {
        // The gallery exposes retry from the last committed portrait state.
      } finally {
        this.pendingPortraits.delete(companionId);
      }
    });
  }

  worldArtState() {
    if (!this.workshop?.managed) return null;
    return this.workshop.installed('world')
      .filter(item => item.source === 'official' && WORLD_ART_PACK_ID.test(item.id))
      .map(item => item.id);
  }

  async loadWorldArt({ ids, retry = false }) {
    if (!Array.isArray(ids) || ids.length > 33 || ids.some(id => typeof id !== 'string' || !WORLD_ART_PACK_ID.test(id)) ||
        typeof retry !== 'boolean') throw fail('小星球素材包无效');
    if (!this.workshop?.managed) return { installed: [] };
    const installed = new Set(this.worldArtState());
    await Promise.allSettled([...new Set(ids)].filter(id => !installed.has(id)).map(async id => {
      const record = this.workshop.get(id);
      if (record && (record.type !== 'world' || record.source !== 'official')) return;
      if (retry) await this.workshop.install(id, { version: record?.version, sha256: record?.sha256 });
      else await this.workshop.ensure(id);
    }));
    return { installed: this.worldArtState() };
  }

  activateCompanion({ provider, companionId, migrating = false }) {
    if (!isValidWorldProvider(provider) || !this.hasCompanionsTable()) return false;
    const ids = this.store.setting(ACTIVATED_COMPANIONS_KEY);
    const providers = this.activatedProviders();
    const existing = this.readCompanionsFromDb();
    const known = companionId ? existing.find(c => c.id === companionId) : this.builtinForProvider(existing, provider);
    if (known && ids?.includes(known.id) && providers.includes(provider)) return false;

    return withTx(this.store.db, () => {
      const avatars = this.listAvatars();
      const portraits = this.listPortraits();
      this.migrateCompanionActivations(avatars, portraits);
      const companion = known || (companionId ? null : this.builtinForProvider(
        this.ensureBuiltinCompanions({ providers: new Set([provider]), avatars, portraits }), provider));
      const vendorIds = new Set(this.activatedProviders());
      if (!vendorIds.has(provider)) this.store.setSetting(ACTIVATED_PROVIDERS_KEY, [...vendorIds, provider]);
      if (!companion || this.store.setting(DELETED_DEFAULTS_KEY, []).includes(companion.builtinKey || companion.id)) return false;
      const ids = new Set(this.store.setting(ACTIVATED_COMPANIONS_KEY, []));
      if (ids.has(companion.id)) return false;

      this.store.setSetting(ACTIVATED_COMPANIONS_KEY, [...ids, companion.id]);
      this.portraitGallery.pin(companion, portraits, this.portraitBindings(), { legacy: migrating });
      if (!migrating) this.schedulePortrait(companion.id);
      const welcomed = this.store.setting(WELCOMED_COMPANIONS_KEY, []);
      if (!welcomed.includes(companion.id)) this.setDefaultWorkbenchPresence(companion.id, true);
      return true;
    });
  }

  syncConnectedProviders(connectedIds = []) {
    const valid = [...new Set((Array.isArray(connectedIds) ? connectedIds : []).filter(isValidWorldProvider))];
    this.store.setSetting('world.connectedProviders', valid);
    return this.ensureDefaultCompanions();
  }

  syncCompanionInLayouts({ companionId, deleted = false } = {}) {
    if (!companionId) return;
    const allLayouts = { ...this.layouts() };
    const bindings = { ...this.avatarBindings() };
    let layoutsChanged = false;

    if (deleted) {
      const builtinKey = this.readCompanionsFromDb().find(c => c.id === companionId)?.builtinKey ||
        BUILTIN_COMPANION_SPECS.find(spec => spec.id === companionId)?.id;
      if (builtinKey) {
        const delList = new Set(this.store.setting(DELETED_DEFAULTS_KEY, []) || []);
        delList.add(builtinKey);
        this.store.setSetting(DELETED_DEFAULTS_KEY, [...delList]);
      }
      if (bindings[companionId]) {
        delete bindings[companionId];
        this.store.setSetting(AVATAR_BINDINGS_KEY, bindings);
      }
      this.portraitGallery.forget(companionId);
      const pBindings = { ...this.portraitBindings() };
      if (pBindings[companionId]) {
        delete pBindings[companionId];
        this.store.setSetting(PORTRAIT_BINDINGS_KEY, pBindings);
      }
      const bBindings = { ...this.companionBehaviors() };
      if (bBindings[companionId]) {
        delete bBindings[companionId];
        this.store.setSetting(COMPANION_BEHAVIORS_KEY, bBindings);
      }
      const targetRid = 'comp:' + companionId;
      for (const [roomId, lay] of Object.entries(allLayouts)) {
        if (!lay || !Array.isArray(lay.residents)) continue;
        const beforeLen = lay.residents.length;
        const nextResidents = lay.residents.filter(r => r.id !== targetRid && r.companionId !== companionId);
        if (nextResidents.length !== beforeLen) {
          const nextItems = (lay.items || []).map(it => ({
            ...it,
            companionId: it.companionId === targetRid ? null : it.companionId,
            ...(Array.isArray(it.companionIds) ? { companionIds: it.companionIds.filter(x => x !== targetRid) } : {}),
          }));
          allLayouts[roomId] = { ...lay, items: nextItems, residents: nextResidents };
          layoutsChanged = true;
        }
      }
      if (layoutsChanged) this.store.setSetting(LAYOUT_KEY, allLayouts.default);
      return;
    }

    const comp = this.readCompanionsFromDb().find(c => c.id === companionId);
    if (!comp) return;
    const boundVrm = bindings[companionId] ?? '';
    const targetRid = 'comp:' + companionId;
    for (const [roomId, lay] of Object.entries(allLayouts)) {
      if (!lay || !Array.isArray(lay.residents)) continue;
      const eff = this.effectiveCompanionForRoom(roomId, comp);
      const roomVrm = eff.vrm ?? boundVrm;
      let touched = false;
      const nextResidents = lay.residents.map(r => {
        if (r.id === targetRid || r.companionId === companionId) {
          touched = true;
          return {
            ...r,
            name: eff.name || comp.name,
            provider: eff.provider,
            model: eff.model || '',
            effort: eff.effort || '',
            service: eff.service || '',
            vrm: roomVrm,
          };
        }
        return r;
      });
      if (touched) {
        allLayouts[roomId] = { ...lay, residents: nextResidents };
        layoutsChanged = true;
      }
    }
    if (layoutsChanged) this.store.setSetting(LAYOUT_KEY, allLayouts.default);
  }

  normFolderKey(p) {
    const s = String(p || '').trim();
    return process.platform === 'win32' ? s.replace(/[\\/]+$/, '').toLowerCase() : s.replace(/\/+$/, '');
  }

  mountedFolders(roomId = 'default') {
    const id = sceneId;
    const saved = this.store.setting(DEFAULT_FOLDERS_KEY, null);
    if (saved && typeof saved === 'object' && Array.isArray(saved.folders)) {
      return saved.folders.filter(f => typeof f === 'string' && f.trim());
    }
    const seeded = [];
    const seen = new Set();
    for (const p of this.store.projects?.() || []) {
      if (!p?.workspace || typeof p.workspace !== 'string') continue;
      const k = this.normFolderKey(p.workspace);
      if (k && !seen.has(k)) {
        seen.add(k);
        seeded.push(p.workspace);
      }
    }
    return seeded;
  }

  addMountedFolder(roomId, rawFolder) {
    const id = sceneId;
    const raw = typeof rawFolder === 'string' ? rawFolder.trim() : '';
    if (!raw) throw fail('请选择要挂载的工作文件夹');
    const dir = resolve(raw);
    let info;
    try { info = statSync(dir); } catch { throw fail('文件夹不存在：' + dir, 400); }
    if (!info.isDirectory()) throw fail('所选路径不是文件夹', 400);
    try { this.store.projectFolders?.ensure?.(dir); } catch {}

    const cur = this.mountedFolders('default');
    const targetK = this.normFolderKey(dir);
    const next = cur.some(f => this.normFolderKey(f) === targetK) ? cur : [...cur, dir];
    this.store.setSetting(DEFAULT_FOLDERS_KEY, { initialized: true, folders: next });
    return next;
  }

  removeMountedFolder(roomId, rawFolder) {
    const id = sceneId;
    const raw = typeof rawFolder === 'string' ? rawFolder.trim() : '';
    if (!raw) throw fail('请指定要移除的文件夹');
    const targetK = this.normFolderKey(raw);
    const next = this.mountedFolders('default').filter(f => this.normFolderKey(f) !== targetK);
    this.store.setSetting(DEFAULT_FOLDERS_KEY, { initialized: true, folders: next });
    return next;
  }

  setPrimaryMountedFolder(roomId, rawFolder) {
    const id = sceneId;
    const raw = typeof rawFolder === 'string' ? rawFolder.trim() : '';
    if (!raw) throw fail('请选择要设为主目录的文件夹');
    const dir = resolve(raw);
    let info;
    try { info = statSync(dir); } catch { throw fail('文件夹不存在：' + dir, 400); }
    if (!info.isDirectory()) throw fail('所选路径不是文件夹', 400);
    try { this.store.projectFolders?.ensure?.(dir); } catch {}
    const targetK = this.normFolderKey(dir);
    const rest = this.mountedFolders('default').filter(f => this.normFolderKey(f) !== targetK);
    const next = [dir, ...rest];
    this.store.setSetting(DEFAULT_FOLDERS_KEY, { initialized: true, folders: next });
    return next;
  }

  validateDirectory(rawFolder) {
    const raw = typeof rawFolder === 'string' ? rawFolder.trim() : '';
    if (!raw) throw fail('请选择有效的工作文件夹');
    const dir = resolve(raw);
    let info;
    try { info = statSync(dir); } catch { throw fail('文件夹不存在：' + dir, 400); }
    if (!info.isDirectory()) throw fail('所选路径不是文件夹', 400);
    try { this.store.projectFolders?.ensure?.(dir); } catch {}
    return dir;
  }

  chatMountedFolders(chatId) {
    const id = typeof chatId === 'string' ? chatId.trim() : '';
    if (!id) throw fail('对话标识无效');
    const chat = this.store.chat?.(id);
    if (!chat || chat.world_visible===0) throw fail('对话不存在', 404);
    return this.store.chatFolders ? this.store.chatFolders(id) : (chat.workspace ? [chat.workspace] : []);
  }

  addChatMountedFolder(chatId, rawFolder, { makePrimary = false } = {}) {
    const id = typeof chatId === 'string' ? chatId.trim() : '';
    if (!id || !this.store.chat?.(id) || this.store.chat(id).world_visible===0) throw fail('对话不存在', 404);
    const dir = this.validateDirectory(rawFolder);
    return this.store.addChatFolder(id, dir, { makePrimary: !!makePrimary });
  }

  setChatPrimaryMountedFolder(chatId, rawFolder) {
    const id = typeof chatId === 'string' ? chatId.trim() : '';
    if (!id || !this.store.chat?.(id) || this.store.chat(id).world_visible===0) throw fail('对话不存在', 404);
    const dir = this.validateDirectory(rawFolder);
    return this.store.setChatPrimaryFolder(id, dir);
  }

  removeChatMountedFolder(chatId, rawFolder) {
    const id = typeof chatId === 'string' ? chatId.trim() : '';
    if (!id || !this.store.chat?.(id) || this.store.chat(id).world_visible===0) throw fail('对话不存在', 404);
    const raw = typeof rawFolder === 'string' ? rawFolder.trim() : '';
    if (!raw) throw fail('请指定要移除的文件夹');
    return this.store.removeChatFolder(id, raw);
  }

  playerAvatar(avatars) {
    const saved = this.store.setting(PLAYER_AVATAR_KEY, 'preset:nav-male');
    if (typeof saved === 'string') {
      if (saved === 'vrm:navigator_female_v1.vrm') return 'preset:nav-female';
      if (saved === 'vrm:navigator_male_v1.vrm') return 'preset:nav-male';
      if (PLAYER_PRESET_IDS.includes(saved)) return saved;
      if (saved.startsWith('preset:') && saved.endsWith('-female')) return 'preset:nav-female';
      if (saved.startsWith('vrm:')) {
        const fn = saved.slice(4);
        if ((avatars ?? this.listAvatars()).some(a => a.filename === fn)) return 'vrm:' + fn;
      }
    }
    return 'preset:nav-male';
  }

  setPlayerAvatar(raw) {
    const val = validPlayerAvatar(raw);
    if (val.startsWith('vrm:')) {
      const fn = val.slice(4);
      if (!this.listAvatars().some(a => a.filename === fn)) {
        throw fail('所选玩家 VRM 文件不存在', 404);
      }
    }
    this.store.setSetting(PLAYER_AVATAR_KEY, val);
    return val;
  }

  setAvatarBinding(companionId, filename) {
    if (typeof companionId !== 'string' || !/^[\w-]{1,80}$/.test(companionId)) throw fail('伙伴标识无效');
    const all = { ...this.avatarBindings() };
    if (!filename) {
      delete all[companionId];
    } else {
      const safe = validVrmFilename(filename);
      all[companionId] = safe;
    }
    this.store.setSetting(AVATAR_BINDINGS_KEY, all);
    return all;
  }

  layouts() {
    const layout=this.store.setting(LAYOUT_KEY,null);
    return layout?{default:layout}:{};
  }

  orderLayoutCompanions(residents, ids) {
    const rank = new Map(ids.map((id, index) => [id, index]));
    const orderOf = r => rank.get(r.companionId) ?? ids.length;
    const isMember = r => r.kind === 'companion' && r.companionId;
    const ordered = residents.filter(isMember).sort((a, b) => orderOf(a) - orderOf(b));
    let index = 0;
    return residents.map(r => isMember(r) ? ordered[index++] : r);
  }

  getLayout(roomId, { avatars = this.listAvatars(), companions = this.ensureDefaultCompanions({ avatars }) } = {}) {
    const id = sceneId;
    const compMap = new Map(companions.map(c => [c.id, c]));
    const roomEffective = this.effectiveBindingsForRoom(id);
    const { avatarBindings: bindings, portraitBindings: portraits } = roomEffective;

    const saved = this.layouts()[id];
    if (saved) {
      const clean = sanitizeLayout(saved, avatars);
      let dirty = false;

      // One-time seed of the bound 3D speaker prop into pre-existing saved room layouts
      if (!clean.speakerSeeded) {
        clean.speakerSeeded = true;
        dirty = true;
        if (!clean.items.some(it => it.kind === 'music-speaker')) {
          const sofa = clean.items.find(it => it.kind === 'lounge-sofa');
          let sx = 3.15;
          let sz = 6.16;
          let srot = Math.round((PRESET_SOFA.rot - 0.35) * 100) / 100;
          if (sofa) {
            const c = Math.cos(sofa.rot || 0);
            const s = Math.sin(sofa.rot || 0);
            sx = Math.round((sofa.x + 1.42 * c + 0.35 * s) * 100) / 100;
            sz = Math.round((sofa.z - 1.42 * s + 0.35 * c) * 100) / 100;
            srot = Math.round(((sofa.rot || 0) - 0.35) * 100) / 100;
          }
          clean.items.push({
            id: clean.items.some(it => it.id === 'f_speaker') ? `f_speaker_${Date.now().toString(36)}` : 'f_speaker',
            kind: 'music-speaker',
            x: sx,
            y: 0,
            z: sz,
            rot: srot,
            companionId: null,
            label: '星韵留声音响',
          });
        }
      }

      // One-time seed of the floor-standing LaTeX co-reading display (`立地式电子屏`) into pre-existing saved room layouts
      if (!clean.texScreenSeeded) {
        clean.texScreenSeeded = true;
        dirty = true;
        if (!clean.items.some(it => it.kind === 'collab-tex-screen')) {
          const candidates = [
            { x: 2.6, y: 0, z: 2.8, rot: -0.52 },
            { x: -2.6, y: 0, z: 2.8, rot: 0.52 },
            { x: 3.4, y: 0.6, z: -9.6, rot: -0.35 },
          ];
          const spot = candidates.find(c => !clean.items.some(it => Math.hypot((it.x || 0) - c.x, (it.z || 0) - c.z) < 1.35)) || candidates[0];
          clean.items.push({
            id: clean.items.some(it => it.id === 'f_tex_screen') ? `f_tex_screen_${Date.now().toString(36)}` : 'f_tex_screen',
            kind: 'collab-tex-screen',
            x: spot.x,
            y: spot.y,
            z: spot.z,
            rot: spot.rot,
            companionId: null,
            companionIds: [],
            label: '立地式电子屏',
          });
        }
      }

      // Refresh companion metadata (name, room-effective provider, model, effort, service, VRM)
      for (const r of clean.residents) {
        if (r.kind === 'companion' && r.companionId && compMap.has(r.companionId)) {
          const c = this.effectiveCompanionForRoom(id, compMap.get(r.companionId));
          const identity = confirmedCompanionIdentity(companionAppearance(c, portraits));
          const staleVrm = inferredVrm(r.vrm, identity) !== r.vrm;
          const boundVrm = bindings[c.id] ?? c.vrm ??
            (staleVrm ? companionVrm(c, avatars, bindings, portraits) : undefined);
          if (
            r.name !== c.name ||
            r.provider !== c.provider ||
            (r.model || '') !== (c.model || '') ||
            (r.effort || '') !== (c.effort || '') ||
            (r.service || '') !== (c.service || '') ||
            (boundVrm !== undefined && r.vrm !== boundVrm)
          ) {
            r.name = c.name;
            r.provider = c.provider;
            r.model = c.model || '';
            r.effort = c.effort || '';
            r.service = c.service || '';
            if (boundVrm !== undefined) r.vrm = boundVrm;
            dirty = true;
          }
        }
      }

      const prevLen = clean.residents.length;
      const presentVrms = new Set(
        clean.residents.filter(r => r.kind === 'companion' && r.vrm).map(r => r.vrm)
      );
      const seenDefCompIds = new Set();
      clean.residents = clean.residents.filter(r => {
        if (r.kind === 'companion' && r.companionId) {
          if (!compMap.has(r.companionId) || seenDefCompIds.has(r.companionId)) return false;
          seenDefCompIds.add(r.companionId);
          return true;
        }
        // Drop legacy `vrm:*` duplicates if the corresponding companion VRM is already placed
        if (r.vrm && presentVrms.has(r.vrm)) return false;
        return true;
      });
      if (clean.residents.length !== prevLen) dirty = true;

      // Clean up dangling pairPartnerId or station companionId references
      const activeIds = new Set(clean.residents.map(r => r.id));
      for (const r of clean.residents) {
        if ((r.mode === 'pair-comb' || r.mode === 'pair-lap') && (!r.pairPartnerId || !activeIds.has(r.pairPartnerId))) {
          delete r.pairPartnerId;
          delete r.pairRole;
          r.mode = 'stroll';
          dirty = true;
        }
      }
      for (const it of clean.items) {
        if (Array.isArray(it.companionIds)) it.companionIds = it.companionIds.filter(cid => activeIds.has(cid));
        if (it.companionId && !activeIds.has(it.companionId)) it.companionId = it.companionIds?.[0] || null;
      }

      if (dirty) {
        const all = { ...this.layouts(), [id]: clean };
        this.store.setSetting(LAYOUT_KEY, all.default);
      }
      return clean;
    }

    const migratedRoster = this.store.setting('world.legacySceneArchive', null)?.roster ?? [];
    const residents = migratedRoster.map(cid => this.effectiveCompanionForRoom(id, compMap.get(cid))).filter(Boolean);
    const initial = presetLayout('floating-isle', avatars, {
      companions: residents,
      bindings: roomEffective.avatarBindings,
      portraits: roomEffective.portraitBindings,
      behaviors: roomEffective.companionBehaviors,
    });
    if (residents.length) this.store.setSetting(LAYOUT_KEY, initial);
    return initial;
  }

  moveDefaultWorkbenchMember(companionId, before = null) {
    if (before !== null && typeof before !== 'string') throw fail('目标位置无效');
    const isMember = r => r.kind === 'companion' && r.companionId;
    let layout, members;
    this.store.reorder(() => {
      layout = sanitizeLayout(this.getLayout('default'), this.listAvatars());
      return [...new Set(layout.residents.filter(isMember).map(r => r.companionId))];
    }, companionId, before, '这位伙伴不在个人工作台里', ids => {
      layout.residents = this.orderLayoutCompanions(layout.residents, ids);
      this.store.setSetting(LAYOUT_KEY, layout);
      members = ids;
    });
    return members;
  }

  setDefaultWorkbenchPresence(companionId, present) {
    const comp = this.readCompanionsFromDb().find(c => c.id === companionId);
    if (!comp) throw fail('伙伴不存在', 404);
    const curLayout = this.getLayout('default');
    const clean = sanitizeLayout(curLayout, this.listAvatars());
    clean.rosterSynced = true;

    const rid = 'comp:' + comp.id;
    if (present) {
      const eff = this.effectiveCompanionForRoom('default', comp);
      const beh = this.getCompanionBehavior(comp.id);
      if (!clean.residents.some(r => r.id === rid || r.companionId === comp.id)) {
        const workstations = clean.items.filter(
          it => it.kind === 'desk-standard' || it.kind === 'desk-scholar' || it.kind === 'desk-holo'
        );
        const occupied = new Set(clean.residents.filter(r => r.mode === 'desk' && r.deskId).map(r => r.deskId));
        const freeDesk = workstations.find(d => !occupied.has(d.id)) || null;
        const prefMode = beh?.mode && ['desk', 'stroll', 'stand', 'random'].includes(beh.mode) ? beh.mode : null;
        // Default world: random routine unless the companion has an explicit preference
        const chosenMode = prefMode ? (prefMode === 'desk' && !freeDesk ? 'random' : prefMode) : 'random';
        const onDesk = chosenMode === 'desk' && freeDesk;
        const spot = presetRoamSpot(clean.residents.length);
        const avatars = this.listAvatars();
        const vrm = companionVrm(eff, avatars, this.avatarBindings(), this.portraitBindings());
        clean.residents.push({
          id: rid,
          kind: 'companion',
          companionId: comp.id,
          name: comp.name,
          provider: eff.provider,
          model: eff.model || '',
          effort: eff.effort || '',
          service: eff.service || '',
          vrm,
          mode: chosenMode,
          deskId: onDesk ? freeDesk.id : null,
          ...(onDesk ? { seatIndex: 0 } : {}),
          ...(beh?.randomConfig ? { randomConfig: sanitizeRandomConfig(beh.randomConfig, clean.randomDefaults) } : {}),
          x: onDesk ? freeDesk.x : spot.x,
          y: onDesk ? freeDesk.y : 0,
          z: onDesk ? freeDesk.z : spot.z,
          rot: onDesk ? freeDesk.rot : 0,
        });
      }
    } else {
      clean.residents = clean.residents.filter(r => r.id !== rid && r.companionId !== comp.id);
      const activeIds = new Set(clean.residents.map(r => r.id));
      for (const r of clean.residents) {
        if ((r.mode === 'pair-comb' || r.mode === 'pair-lap') && (!r.pairPartnerId || !activeIds.has(r.pairPartnerId))) {
          delete r.pairPartnerId;
          delete r.pairRole;
          r.mode = 'stroll';
        }
      }
      for (const it of clean.items) {
        if (Array.isArray(it.companionIds)) it.companionIds = it.companionIds.filter(id => activeIds.has(id));
        if (it.companionId && !activeIds.has(it.companionId)) it.companionId = it.companionIds?.[0] || null;
      }
    }

    this.rememberWorkbenchPlacement([companionId]);
    const all = { ...this.layouts(), default: clean };
    this.store.setSetting(LAYOUT_KEY, all.default);
    return clean;
  }

  rememberWorkbenchPlacement(ids) {
    const seen = new Set(this.store.setting(WELCOMED_COMPANIONS_KEY, []));
    const size = seen.size;
    for (const id of ids) if (id) seen.add(id);
    if (seen.size !== size) this.store.setSetting(WELCOMED_COMPANIONS_KEY, [...seen]);
  }

  updateResidentRoutineInRoom(roomId, companionId, { mode, pairPartnerId = null, pairRole = 'giver', randomConfig = null } = {}) {
    const id = sceneId;
    if (!RESIDENT_MODES.includes(mode)) throw fail('小星球动作模式无效');
    const curLayout = this.getLayout(id);
    const clean = sanitizeLayout(curLayout, this.listAvatars());
    const rid = 'comp:' + companionId;
    const res = clean.residents.find(r => r.id === rid || r.companionId === companionId);
    if (!res) return clean;

    res.mode = mode;
    if (mode === 'desk') {
      if (!res.deskId) {
        const workstations = clean.items.filter(
          it => it.kind === 'desk-standard' || it.kind === 'desk-scholar' || it.kind === 'desk-holo'
        );
        const occupied = new Set(clean.residents.filter(r => r.id !== res.id && r.mode === 'desk' && r.deskId).map(r => r.deskId));
        const freeDesk = workstations.find(d => !occupied.has(d.id)) || workstations[0] || null;
        if (freeDesk) {
          res.deskId = freeDesk.id;
          res.seatIndex = 0;
        }
      }
      delete res.pairPartnerId;
      delete res.pairRole;
    } else if (mode === 'pair-comb' || mode === 'pair-lap') {
      res.deskId = null;
      const partner = clean.residents.find(r => r.id !== res.id && (r.id === pairPartnerId || r.companionId === pairPartnerId));
      if (partner) {
        res.pairPartnerId = partner.id;
        res.pairRole = pairRole === 'receiver' ? 'receiver' : 'giver';
        partner.mode = mode;
        partner.deskId = null;
        partner.pairPartnerId = res.id;
        partner.pairRole = res.pairRole === 'giver' ? 'receiver' : 'giver';
      } else {
        res.mode = 'stroll';
        delete res.pairPartnerId;
        delete res.pairRole;
      }
    } else {
      res.deskId = null;
      delete res.pairPartnerId;
      delete res.pairRole;
    }
    if (randomConfig && typeof randomConfig === 'object') {
      res.randomConfig = sanitizeRandomConfig(randomConfig, clean.randomDefaults);
    }

    clean.rosterSynced = true;
    const all = { ...this.layouts(), [id]: clean };
    this.store.setSetting(LAYOUT_KEY, all.default);
    return clean;
  }

  saveLayout(roomId, rawLayout) {
    const id = sceneId;
    const avatars = this.listAvatars();
    const clean = sanitizeLayout(rawLayout, avatars);
    clean.rosterSynced = true;
    clean.speakerSeeded = true;

    const previous = this.layouts().default?.residents || [];
    const ids = previous.filter(r => r.kind === 'companion' && r.companionId).map(r => r.companionId);
    clean.residents = this.orderLayoutCompanions(clean.residents, ids);
    this.rememberWorkbenchPlacement([...ids, ...clean.residents.map(r => r.companionId)]);
    this.store.setSetting(LAYOUT_KEY,clean);
    return clean;
  }

  resetLayout(roomId, realm = 'floating-isle') {
    const id = sceneId;
    const avatars = this.listAvatars();
    const companions = this.ensureDefaultCompanions();
    const compMap = new Map(companions.map(c => [c.id, c]));
    const roomEffective = this.effectiveBindingsForRoom(id);
    const placed = this.getLayout(id, { avatars, companions }).residents.map(r => r.companionId);
    const resetCompanions = placed.map(cid => this.effectiveCompanionForRoom(id, compMap.get(cid))).filter(Boolean);
    const fresh = presetLayout(realm, avatars, {
      companions: resetCompanions,
      bindings: roomEffective.avatarBindings,
      portraits: roomEffective.portraitBindings,
      behaviors: roomEffective.companionBehaviors,
    });
    const all = { ...this.layouts(), [id]: fresh };
    this.store.setSetting(LAYOUT_KEY, all.default);
    return fresh;
  }

  avatarPath(name) {
    const safe = validVrmFilename(name);
    const full = resolve(this.avatarsDir, safe);
    const root = resolve(this.avatarsDir);
    if (full !== join(root, safe) && !full.startsWith(root + sep)) throw fail('非法路径', 403);
    return { safe, full };
  }

  saveAvatar(name, dataBase64) {
    const safe = validVrmFilename(name);
    if (typeof dataBase64 !== 'string' || !dataBase64.length) throw fail('VRM 文件内容为空');
    const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length < 12 || buf.slice(0, 4).toString('ascii') !== 'glTF') {
      throw fail('不是有效的 VRM / glTF 二进制文件');
    }
    if (buf.length > 72 * 1024 * 1024) throw fail('VRM 文件超过 72 MB 上限', 413);
    mkdirSync(this.avatarsDir, { recursive: true });
    writeFileSync(join(this.avatarsDir, safe), buf);
    return this.listAvatars().find(a => a.filename === safe);
  }

  deleteAvatar(name) {
    const safe = validVrmFilename(name);
    const full = join(this.avatarsDir, safe);
    try { rmSync(full, { force: true }); } catch {}
    return { ok: true, avatars: this.listAvatars() };
  }

  listCustomProps() {
    let entries = [];
    try { entries = readdirSync(this.propsDir, { withFileTypes: true }); } catch { return []; }
    const list = [];
    for (const entry of entries) {
      if (!entry.isFile() || extname(entry.name).toLowerCase() !== '.glb') continue;
      const full = join(this.propsDir, entry.name);
      let info;
      try { info = statSync(full); } catch { continue; }
      const stem = basename(entry.name, extname(entry.name));
      list.push({
        filename: entry.name,
        label: stem.replace(/[_-]+/g, ' ').trim() || entry.name,
        size: info.size,
        updatedAt: info.mtime.toISOString(),
        url: '/api/world/prop?name=' + encodeURIComponent(entry.name) + '&t=' + Math.floor(info.mtimeMs),
      });
    }
    return list.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  customPropPath(name) {
    const safe = validPropFilename(name);
    const full = resolve(this.propsDir, safe);
    const root = resolve(this.propsDir);
    if (full !== join(root, safe) && !full.startsWith(root + sep)) throw fail('非法路径', 403);
    return { safe, full };
  }

  saveCustomProp(name, dataBase64) {
    const safe = validPropFilename(name);
    if (typeof dataBase64 !== 'string' || !dataBase64.length) throw fail('摆件 GLB 文件内容为空');
    const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length < 12 || buf.slice(0, 4).toString('ascii') !== 'glTF') {
      throw fail('不是有效的 .glb (glTF 2.0 二进制) 模型文件');
    }
    if (buf.length > 64 * 1024 * 1024) throw fail('摆件 GLB 文件超过 64 MB 上限', 413);
    mkdirSync(this.propsDir, { recursive: true });
    writeFileSync(join(this.propsDir, safe), buf);
    return this.listCustomProps().find(p => p.filename === safe);
  }

  deleteCustomProp(name) {
    const safe = validPropFilename(name);
    const full = join(this.propsDir, safe);
    try { rmSync(full, { force: true }); } catch {}
    // Also clean any dangling custom-glb items referencing the deleted file only if needed, or keep layout safe
    return { ok: true, customProps: this.listCustomProps() };
  }

  activeWorkSnapshot(roomId = 'default') {
    const deskChats = [];
    const activeWork = [];
    if (!this.store?.db) return { deskChats, activeWork };

    try {
      const deskRows = this.store.db.prepare(`
        SELECT d.id AS deskChatId, d.provider,
               json_extract(d.options, '$.desk.companionId') AS companionId,
               json_extract(d.options, '$.desk.parentChatId') AS parentChatId,
               json_extract(d.options, '$.desk.runId') AS runId,
               json_extract(d.options, '$.desk.collabRunId') AS collabRunId
        FROM chats d
        JOIN chats p ON p.id = json_extract(d.options, '$.desk.parentChatId')
        WHERE p.world_visible=1
          AND json_extract(d.options, '$.desk.companionId') IS NOT NULL
      `).all();
      for (const d of deskRows) {
        if (d?.deskChatId && d.companionId) {
          deskChats.push({
            deskChatId: d.deskChatId,
            companionId: d.companionId,
            parentChatId: d.parentChatId || null,
            ...(d.runId && { runId: d.runId }),
            ...(d.collabRunId && { collabRunId: d.collabRunId }),
            provider: d.provider || '',
          });
        }
      }
    } catch {}

    try {
      const runningRows = this.store.db.prepare(`
        SELECT m.id AS messageId, m.chat_id AS chatId, m.provider, m.details,
               t.data AS trace, c.options
        FROM messages m
        JOIN chats c ON c.id = m.chat_id
        LEFT JOIN message_traces t ON t.message_id = m.id
        LEFT JOIN chats p ON p.id = json_extract(c.options, '$.desk.parentChatId')
        WHERE COALESCE(p.world_visible,c.world_visible)=1 AND m.role = 'assistant' AND m.status = 'running'
      `).all();

      for (const r of runningRows) {
        let opts = {};
        try { opts = JSON.parse(r.options || '{}') || {}; } catch {}
        const desk = opts.desk && typeof opts.desk === 'object' ? opts.desk : null;
        if (desk && !desk.parentChatId) continue;

        let details = {};
        try { details = JSON.parse(r.details || '{}') || {}; } catch {}
        if (details.workflowRun) continue;
        if (r.trace) {
          try {
            const parsedTrace = JSON.parse(r.trace);
            if (Array.isArray(parsedTrace?.tools)) details.tools = parsedTrace.tools;
            if (Array.isArray(parsedTrace?.activity)) details.activity = parsedTrace.activity;
          } catch {}
        }
        const chatCompanions = this.chatCompanions();
        // The same wording the text version puts over a running reply: thinking, or compacting context.
        const statusText = details.contextCompaction?.status === 'running' ? '正在压缩上下文…' : '正在思考';
        activeWork.push({
          chatId: r.chatId,
          messageId: r.messageId,
          parentChatId: desk?.parentChatId || null,
          runId: desk?.runId || details.runId || null,
          ...(desk?.collabRunId && { collabRunId: desk.collabRunId }),
          companionId: desk?.companionId || details.companionId || chatCompanions[r.chatId] || null,
          provider: r.provider || '',
          editingFiles: messageHasFileEdit({ details }),
          statusText,
        });
      }
    } catch {}

    return { deskChats, activeWork };
  }

  async modelResponse({ safe, full }, request) {
    const file = await open(full, 'r').catch(() => { throw fail('模型文件不存在', 404); });
    try {
      const info = await file.stat();
      if (!info.isFile()) throw fail('模型文件不存在', 404);
      const tag = JSON.stringify([info.size, info.mtimeMs, info.ctimeMs].join('-'));
      const versioned = request.url?.searchParams.get('t') === String(Math.floor(info.mtimeMs));
      const headers = {
        'Content-Type': 'model/gltf-binary',
        'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(safe),
        'Cache-Control': versioned ? 'private, max-age=86400' : 'private, no-cache',
        'ETag': tag,
      };
      const validators = String(request.headers?.['if-none-match'] || '').split(',');
      if (validators.some(value => ['*', tag].includes(value.trim().replace(/^W\//, '')))) {
        return { status: 304, headers, body: null };
      }
      return { status: 200, headers, body: await file.readFile() };
    } finally {
      await file.close();
    }
  }

  async handle(path, method, read, request = {}) {
    const query = request.url?.searchParams || new URLSearchParams();
    if (path === "/api/world/weather" || path === "/api/world/weather/cities") {
      try { return await this.weather.handle(path, method, query, request.signal); }
      catch (error) {
        if (request.signal?.aborted) throw error;
        console.error('World weather internal processing failed');
        throw fail('天气处理失败', 500);
      }
    }
    try {
      const remoteWorkshop = request.source === 'remote' || Object.keys(request.headers || {}).some(key =>
        key === 'forwarded' || key === 'x-real-ip' || key.startsWith('x-forwarded-'));
      if (remoteWorkshop && ((path === '/api/world/portrait' && ['POST', 'DELETE'].includes(method)) ||
          (this.workshop?.managed && method === 'POST' && path === '/api/world/art'))) {
        throw fail('此操作仅限本机同源请求', 403);
      }
      if (path === '/api/world/state' && method === 'GET') {
        const roomId = sceneId;
        const avatars = this.listAvatars();
        const portraits = this.listPortraits();
        const companions = this.ensureDefaultCompanions({ avatars, portraits });
        const mountedFolders = this.mountedFolders(roomId);
        const activatedProviders = this.activatedProviders();
        const workSnap = this.activeWorkSnapshot(roomId);
        const effBindings = this.effectiveBindingsForRoom(roomId);
        return {
          status: 200,
          data: {
            roomId,
            hostUser: resolveHostUsername(),
            playerAvatar: this.playerAvatar(avatars),
            avatarsDir: this.avatarsDir,
            portraitsDir: this.portraitsDir,
            propsDir: this.propsDir,
            avatars,
            customProps: this.listCustomProps(),
            avatarBindings: effBindings.avatarBindings,
            portraits,
            portraitBindings: effBindings.portraitBindings,
            companionAvatars: this.listCompanionAvatars(),
            companionBehaviors: effBindings.companionBehaviors,
            templateAvatarBindings: this.avatarBindings(),
            templatePortraitBindings: this.portraitBindings(),
            templateCompanionBehaviors: this.companionBehaviors(),
            chatCompanions: this.chatCompanions(),
            activatedProviders,
            firstEntryActivationHintShown: this.store.setting(FIRST_ENTRY_HINT_KEY, false) === true,
            worldArt: this.worldArtState(),
            starterWorldArt: this.workshop?.firstView?.world || [],
            defaultCompanionsSeeded: !!this.store.setting(DEFAULT_COMPANIONS_SEEDED_KEY, false),
            mountedFolders,
            deskChats: workSnap.deskChats,
            activeWork: workSnap.activeWork,
            ...this.store.intimacy?.busySnapshot(),
            ...this.store.intimacy?.keepsakeCatalog(),
            layout: this.getLayout(roomId, { avatars, companions }),
            room2d: this.store.setting(FLOOR_PLAN_KEY,{positions:{}}),
            legacyDraftScope: this.store.setting('world.legacySceneArchive', null)?.floorPlanSource,
            realms: REALMS,
          },
        };
      }
      if (path === '/api/world/first-entry-hint' && method === 'POST') {
        if (this.store.setting(FIRST_ENTRY_HINT_KEY, false) !== true) this.store.setSetting(FIRST_ENTRY_HINT_KEY, true);
        return { status: 200, data: { firstEntryActivationHintShown: true } };
      }
      if (path === '/api/world/art' && method === 'POST') {
        return { status: 200, data: await this.loadWorldArt(await read()) };
      }
      if (path === '/api/world/companions' && method === 'GET') {
        const roomId = sceneId;
        const companions = this.ensureDefaultCompanions();
        const currentLayout = this.getLayout(roomId);
        const portraits = this.listPortraits();
        const portraitBindings = this.portraitBindings();
        return {
          status: 200,
          data: {
            companions,
            avatars: this.listAvatars(),
            avatarBindings: this.avatarBindings(),
            portraits,
            portraitBindings,
            portraitGalleries: this.portraitGallery.all(companions, portraits, portraitBindings),
            worldArt: this.worldArtState(),
            starterWorldArt: this.workshop?.firstView?.world || [],
            companionAvatars: this.listCompanionAvatars(),
            companionBehaviors: this.companionBehaviors(),
            chatCompanions: this.chatCompanions(),
            activatedProviders: this.activatedProviders(),
            defaultSeeded: !!this.store.setting(DEFAULT_COMPANIONS_SEEDED_KEY, false),
            sceneResidents: currentLayout.residents || [],
          },
        };
      }
      if (path === '/api/world/companions/sync-connected' && method === 'POST') {
        const input = await read();
        const companions = this.syncConnectedProviders(input.connectedProviders || input.providers || []);
        const roomId = sceneId;
        const currentLayout = this.getLayout(roomId);
        return {
          status: 200,
          data: {
            ok: true,
            companions,
            avatars: this.listAvatars(),
            avatarBindings: this.avatarBindings(),
            portraits: this.listPortraits(),
            portraitBindings: this.portraitBindings(),
            companionAvatars: this.listCompanionAvatars(),
            companionBehaviors: this.companionBehaviors(),
            chatCompanions: this.chatCompanions(),
            activatedProviders: this.activatedProviders(),
            sceneResidents: currentLayout.residents || [],
          },
        };
      }
      if (path === '/api/world/companions/seed' && method === 'POST') {
        await read();
        const companions = this.ensureDefaultCompanions({ force: true });
        return {
          status: 200,
          data: {
            ok: true,
            companions,
            avatarBindings: this.avatarBindings(),
            portraits: this.listPortraits(),
            portraitBindings: this.portraitBindings(),
            activatedProviders: this.activatedProviders(),
          },
        };
      }
      if (path === '/api/world/companion-sync' && method === 'POST') {
        const input = await read();
        const cid = typeof input.companionId === 'string' ? input.companionId.trim() : '';
        if (!cid) throw fail('伙伴标识无效');
        const deletesPortrait = input.deleted && (Object.hasOwn(this.portraitBindings(), cid) ||
          Object.hasOwn(this.store.setting('world.portraitGallery', {}), cid));
        if (remoteWorkshop && (Object.hasOwn(input, 'portrait') || Object.hasOwn(input, 'portraitBindings') ||
            deletesPortrait && this.readCompanionsFromDb().some(comp => comp.id === cid))) {
          throw fail('此操作仅限本机同源请求', 403);
        }
        const targetRoom = sceneId;
        if (input.deleted) {
          this.syncCompanionInLayouts({ companionId: cid, deleted: true });
        } else {
          if (Object.hasOwn(input, 'vrm')) {
            this.setAvatarBinding(cid, input.vrm || '');
          }
          if (Object.hasOwn(input, 'portrait')) {
            this.setPortraitBinding(cid, input.portrait || '');
          }
          if (Object.hasOwn(input, 'defaultBehavior')) {
            this.setCompanionBehavior(cid, input.defaultBehavior);
          }
          this.syncCompanionInLayouts({ companionId: cid, deleted: false });
          if (input.mode && RESIDENT_MODES.includes(input.mode)) {
            this.updateResidentRoutineInRoom(targetRoom, cid, {
              mode: input.mode,
              pairPartnerId: input.pairPartnerId || null,
              pairRole: input.pairRole || 'giver',
              randomConfig: input.randomConfig || null,
            });
          }
        }
        const effBindings = this.effectiveBindingsForRoom(targetRoom);
        return {
          status: 200,
          data: {
            ok: true,
            avatarBindings: this.avatarBindings(),
            portraitBindings: this.portraitBindings(),
            companionAvatars: this.listCompanionAvatars(),
            companionBehaviors: this.companionBehaviors(),
            roomAvatarBindings: effBindings.avatarBindings,
            roomPortraitBindings: effBindings.portraitBindings,
            roomCompanionBehaviors: effBindings.companionBehaviors,
            activatedProviders: this.activatedProviders(),
            sceneResidents: this.getLayout(targetRoom).residents || [],
          },
        };
      }
      if (path === '/api/world/default-roster' && method === 'POST') {
        const input = await read();
        const cid = typeof input.companionId === 'string' ? input.companionId.trim() : '';
        if (!cid) throw fail('伙伴标识无效');
        if (Object.hasOwn(input, 'before')) {
          const sceneCompanionIds = this.moveDefaultWorkbenchMember(cid, input.before);
          this.store.intimacy?.broadcast('workflows', { reason: 'workbench' });
          return { status: 200, data: { ok: true, sceneCompanionIds } };
        }
        const present = Object.hasOwn(input, 'inRoom') ? !!input.inRoom : input.present !== false;
        const layout = this.setDefaultWorkbenchPresence(cid, present);
        const sceneCompanionIds = (layout.residents || [])
          .filter(r => r.kind === 'companion' && r.companionId)
          .map(r => r.companionId);
        return { status: 200, data: { ok: true, sceneCompanionIds, layout } };
      }
      if (path === '/api/world/chat-companion' && method === 'POST') {
        const input = await read();
        const chatCompanions = this.setChatCompanion(input.chatId, input.companionId || '');
        return { status: 200, data: { ok: true, chatCompanions } };
      }
      if (path === '/api/world/portrait' && method === 'GET') {
        const file = query.get('name');
        const { safe, bytes, mime } = query.has('companion')
          ? { safe: file, bytes: this.portraitGallery.read(query.get('companion'), file), mime: portraitMimeType(file) }
          : this.readPortrait(file);
        return {
          status: 200,
          body: bytes,
          headers: {
            'Content-Type': mime,
            'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(safe)}`,
            'Cache-Control': query.get('t') ? 'private, max-age=86400' : 'private, no-cache',
          },
        };
      }
      if (path === '/api/world/portrait' && method === 'POST') {
        const input = await read();
        if (Object.hasOwn(input, 'selection')) {
          return { status: 200, data: { gallery: await this.savePortraitGallerySelection(input) } };
        }
        const saved = this.savePortrait(input.name, input.data);
        if (input.companionId) this.setPortraitBinding(input.companionId, saved.filename);
        return {
          status: 201,
          data: {
            portrait: saved,
            portraits: this.listPortraits(),
            portraitBindings: this.portraitBindings(),
          },
        };
      }
      if (path === '/api/world/portrait' && method === 'DELETE') {
        const input = await read();
        if (Object.hasOwn(input, 'companionId')) {
          return { status: 200, data: { gallery: this.deletePortraitUpload(input.companionId, input.selection) } };
        }
        return { status: 200, data: this.deletePortrait(input.name) };
      }
      if (path === '/api/world/companion-avatar' && method === 'GET') {
        const name = query.get('name');
        let avatar;
        try { avatar = this.readCompanionAvatar(name); }
        catch (error) {
          if (error.status !== 404 || !this.workshop?.managed) throw error;
          avatar = await this.workshop.avatar(name);
        }
        const { safe, bytes, mime, placeholder } = avatar;
        return {
          status: 200,
          body: bytes,
          headers: {
            'Content-Type': mime,
            'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(safe)}`,
            'Cache-Control': placeholder ? 'no-store' : query.get('t') ? 'private, max-age=86400' : 'private, no-cache',
          },
        };
      }
      if (path === '/api/world/companion-avatar' && method === 'POST') {
        const input = await read();
        const saved = this.saveCompanionAvatar(input.name, input.data);
        return {
          status: 201,
          data: {
            avatarImage: saved,
            companionAvatars: this.listCompanionAvatars(),
          },
        };
      }
      if (path === '/api/world/companion-avatar' && method === 'DELETE') {
        const input = await read();
        return { status: 200, data: this.deleteCompanionAvatar(input.name) };
      }
      if (path === '/api/world/folders' && method === 'GET') {
        const roomId = sceneId;
        const folders = this.mountedFolders(roomId);
        return { status: 200, data: { roomId, folders, workspace: folders[0] || null } };
      }
      if (path === '/api/world/folders' && method === 'POST') {
        const input = await read();
        const roomId = sceneId;
        const folders = input.makePrimary
          ? this.setPrimaryMountedFolder(roomId, input.folder)
          : this.addMountedFolder(roomId, input.folder);
        return { status: 200, data: { ok: true, roomId, folders, workspace: folders[0] || null } };
      }
      if (path === '/api/world/folders' && method === 'PATCH') {
        const input = await read();
        const roomId = sceneId;
        const folders = this.setPrimaryMountedFolder(roomId, input.primary || input.folder || input.workspace);
        return { status: 200, data: { ok: true, roomId, folders, workspace: folders[0] || null } };
      }
      if (path === '/api/world/folders' && method === 'DELETE') {
        const input = await read();
        const roomId = sceneId;
        const folders = this.removeMountedFolder(roomId, input.folder);
        return { status: 200, data: { ok: true, roomId, folders, workspace: folders[0] || null } };
      }
      if (path === '/api/world/chat-folders' && method === 'GET') {
        const chatId = query.get('chatId') || '';
        const folders = this.chatMountedFolders(chatId);
        return { status: 200, data: { chatId, workspace: folders[0] || null, folders } };
      }
      if (path === '/api/world/chat-folders' && method === 'POST') {
        const input = await read();
        const folders = this.addChatMountedFolder(input.chatId, input.folder, { makePrimary: input.makePrimary === true });
        return { status: 200, data: { ok: true, chatId: input.chatId, workspace: folders[0] || null, folders } };
      }
      if (path === '/api/world/chat-folders' && method === 'PATCH') {
        const input = await read();
        const folders = this.setChatPrimaryMountedFolder(input.chatId, input.primary || input.folder || input.workspace);
        return { status: 200, data: { ok: true, chatId: input.chatId, workspace: folders[0] || null, folders } };
      }
      if (path === '/api/world/chat-folders' && method === 'DELETE') {
        const input = await read();
        const folders = this.removeChatMountedFolder(input.chatId, input.folder);
        return { status: 200, data: { ok: true, chatId: input.chatId, workspace: folders[0] || null, folders } };
      }
      if (path === '/api/world/layout' && method === 'PUT') {
        const input = await read();
        const roomId = sceneId;
        if (input.room2d && typeof input.room2d === 'object') return withTx(this.store.db, () => {
          const current = this.store.setting(FLOOR_PLAN_KEY,{positions:{}});
          const expectedRev = input.expectedRev ?? input.room2d.expectedRev;
          if (expectedRev !== undefined && expectedRev !== (current.rev ?? 0)) {
            return { status: 409, data: { roomId, room2d: current, error: '2D 客厅布局已更新' } };
          }
          const room2d = sanitizeRoom2D(input.room2d, current, this.store.intimacy?.keepsakeCatalog().keepsakes || []);
          this.store.setSetting(FLOOR_PLAN_KEY,room2d);
          return { status: 200, data: { roomId, room2d } };
        });
        if (input.avatarBindings && typeof input.avatarBindings === 'object') {
          for (const [cid, vrm] of Object.entries(input.avatarBindings)) {
            this.setAvatarBinding(cid, vrm || '');
          }
        }
        const layout = this.saveLayout(roomId, input.layout);
        return { status: 200, data: { roomId, layout, avatarBindings: this.avatarBindings() } };
      }
      if (path === '/api/world/layout/reset' && method === 'POST') {
        const input = await read();
        const roomId = sceneId;
        const layout = this.resetLayout(roomId, input.realm || 'floating-isle');
        return { status: 200, data: { roomId, layout } };
      }
      if (path === '/api/world/avatar' && method === 'GET') {
        return await this.modelResponse(this.avatarPath(query.get('name')), request);
      }
      if (path === '/api/world/avatar' && method === 'POST') {
        const input = await read();
        const saved = this.saveAvatar(input.name, input.data);
        if (input.companionId) this.setAvatarBinding(input.companionId, saved.filename);
        if (input.asPlayer === true) this.setPlayerAvatar('vrm:' + saved.filename);
        return {
          status: 201,
          data: {
            avatar: saved,
            avatars: this.listAvatars(),
            avatarBindings: this.avatarBindings(),
            playerAvatar: this.playerAvatar(),
          },
        };
      }
      if (path === '/api/world/avatar' && method === 'DELETE') {
        const input = await read();
        return { status: 200, data: this.deleteAvatar(input.name) };
      }
      if (path === '/api/world/prop' && method === 'GET') {
        return await this.modelResponse(this.customPropPath(query.get('name')), request);
      }
      if (path === '/api/world/prop' && method === 'POST') {
        const input = await read();
        const saved = this.saveCustomProp(input.name, input.data);
        return {
          status: 201,
          data: {
            prop: saved,
            customProps: this.listCustomProps(),
          },
        };
      }
      if (path === '/api/world/prop' && method === 'DELETE') {
        const input = await read();
        return { status: 200, data: this.deleteCustomProp(input.name) };
      }
      if (path === '/api/world/avatar-binding' && method === 'PUT') {
        const input = await read();
        return { status: 200, data: { avatarBindings: this.setAvatarBinding(input.companionId, input.vrm || '') } };
      }
      if (path === '/api/world/player-avatar' && method === 'PUT') {
        const input = await read();
        return { status: 200, data: { playerAvatar: this.setPlayerAvatar(input.playerAvatar) } };
      }
      throw fail('请求方法无效', 405);
    } catch (error) {
      if (!error.status) throw error;
      return { status: error.status, data: { error: error.message } };
    }
  }
}

function ensureStoreChatFoldersSupport(store) {
  if (!store || typeof store.chatFolders === 'function') return;
  const normKey = p =>
    process.platform === 'win32'
      ? String(p || '').replace(/[\\/]+$/, '').toLowerCase()
      : String(p || '').replace(/\/+$/, '');
  const dedup = (folders = []) => {
    const seen = new Set(), clean = [];
    for (const item of (Array.isArray(folders) ? folders : [])) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const k = normKey(item);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      clean.push(item);
    }
    return clean;
  };
  store.chatFoldersFromRow = row => {
    if (!row) return [];
    const primary = typeof row.workspace === 'string' && row.workspace.trim() ? row.workspace : '';
    const saved = (store.setting?.('chats.folders', {}) || {})[row.id];
    return dedup([primary, ...(Array.isArray(saved) ? saved : [])]);
  };
  store.chatFoldersMap = () => {
    const rawMap = store.setting?.('chats.folders', {}) || {};
    const out = {};
    for (const [cid, list] of Object.entries(rawMap)) {
      const clean = dedup(list);
      if (clean.length) out[cid] = clean;
    }
    return out;
  };
  store.chatFolders = id => {
    if (!id || typeof id !== 'string' || !store.db) return [];
    const row = store.db.prepare('SELECT id, workspace FROM chats WHERE id=?').get(id);
    return row ? store.chatFoldersFromRow(row) : [];
  };
  const writeSetting = (id, list) => {
    const clean = dedup(list);
    const all = { ...(store.setting?.('chats.folders', {}) || {}) };
    if (clean.length > 1) all[id] = clean;
    else delete all[id];
    store.setSetting?.('chats.folders', all);
    return clean;
  };
  store.setChatFolders = (id, folders = []) => {
    const row = store.db?.prepare('SELECT id, workspace FROM chats WHERE id=?').get(id);
    if (!row) throw fail('对话不存在', 404);
    const clean = dedup(folders);
    if (!clean.length && row.workspace) clean.push(row.workspace);
    writeSetting(id, clean);
    if (clean[0] && normKey(clean[0]) !== normKey(row.workspace)) {
      store.updateChat?.(id, { workspace: clean[0] });
      writeSetting(id, clean);
    }
    return store.chatFolders(id);
  };
  store.addChatFolder = (id, folder, { makePrimary = false } = {}) => {
    if (!folder || typeof folder !== 'string') return store.chatFolders(id);
    const cur = store.chatFolders(id);
    return store.setChatFolders(id, makePrimary ? [folder, ...cur] : [...cur, folder]);
  };
  store.removeChatFolder = (id, folder) => {
    const cur = store.chatFolders(id);
    const target = normKey(folder);
    const next = cur.filter(item => normKey(item) !== target);
    if (!next.length) throw fail('每个对话至少需要保留一个主工作文件夹', 400);
    return store.setChatFolders(id, next);
  };
  store.setChatPrimaryFolder = (id, folder) => {
    if (!folder || typeof folder !== 'string') throw fail('请指定主工作文件夹', 400);
    return store.setChatFolders(id, [folder, ...store.chatFolders(id)]);
  };
  if (typeof store.decodeChat === 'function' && !store._worldDecodeChatWrapped) {
    const origDecode = store.decodeChat.bind(store);
    store.decodeChat = c => {
      const decoded = origDecode(c);
      if (!decoded) return null;
      return Array.isArray(decoded.workspaces) ? decoded : { ...decoded, workspaces: store.chatFoldersFromRow(decoded) };
    };
    store._worldDecodeChatWrapped = true;
  }
}

export const ROUTES = [
  '/api/world/weather',
  '/api/world/weather/cities',
  '/api/world/state',
  '/api/world/first-entry-hint',
  '/api/world/companions',
  '/api/world/companions/sync-connected',
  '/api/world/companions/seed',
  '/api/world/companion-sync',
  '/api/world/default-roster',
  '/api/world/chat-companion',
  '/api/world/folders',
  '/api/world/chat-folders',
  '/api/world/layout',
  '/api/world/layout/reset',
  '/api/world/avatar',
  '/api/world/prop',
  '/api/world/avatar-binding',
  '/api/world/portrait',
  '/api/world/art',
  '/api/world/companion-avatar',
  '/api/world/player-avatar',
];

export const name = 'world';
export const inject = { store: true, routes: true, prompts: true, root: false, worldWeatherOptions: false, seedBuiltinWorkbenchCompanions: false };
export function apply(ctx) {
  const world = new WorldRealm(ctx.store, {
    builtinPortraitsDir: ctx.root ? join(ctx.root, 'public', 'world', 'companion-portraits') : undefined,
    weatherOptions: ctx.worldWeatherOptions, seedBuiltinWorkbenchCompanions: ctx.seedBuiltinWorkbenchCompanions,
    workshop: ctx.reflect?.get('workshop', false),
  });
  ctx.effect(() => {
    const move = (id, before) => world.moveDefaultWorkbenchMember(id, before);
    const activate = turn => world.activateCompanion(turn);
    const activateWorkbench = turn => world.activateWorkbenchCompanion(turn);
    ctx.store.activateWorkbenchCompanion = activateWorkbench;
    ctx.store.moveDefaultWorkbenchMember = move;
    ctx.store.activateWorldCompanion = activate;
    return () => {
      if (ctx.store.moveDefaultWorkbenchMember === move) delete ctx.store.moveDefaultWorkbenchMember;
      if (ctx.store.activateWorkbenchCompanion === activateWorkbench) delete ctx.store.activateWorkbenchCompanion;
      if (ctx.store.activateWorldCompanion === activate) delete ctx.store.activateWorldCompanion;
    };
  }, 'world workbench order');
  if (ctx.store.intimacy) ctx.store.intimacy.sceneRoster = () => world.getLayout('default').residents;
  try {
    world.ensureDefaultCompanions();
    world.migrateWorkbenchCompanionActivations();
    world.migratePortraitDefaults();
  } catch {}
  for (const path of ROUTES) {
    ctx.effect(() => ctx.routes.add(path, (method, read, request) => world.handle(path, method, read, request)), 'route ' + path);
  }
  ctx.effect(() => ctx.prompts.add(info => world.prompt(info)), 'world room prompt');
  ctx.effect(() => () => world.close(), 'world close');
}
