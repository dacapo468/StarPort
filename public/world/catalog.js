import '../world-player-skins.js';
export { FURNITURE_2D, DEFAULT_FURNITURE, furnitureSlots } from './engine/room-geometry.js';

export const REALM_CATALOG = [
  { id: 'floating-isle', name: '浮空星屿', desc: '云海与星穹间的浮空庭院' },
  { id: 'coastal-terrace', name: '星海露台', desc: '临海石阶与微光海面' },
  { id: 'orbital-deck', name: '航站甲板', desc: '全景舷窗与轨道观测坪' },
  { id: 'zen-courtyard', name: '静谧庭院', desc: '暖木回廊与青石庭院' },
];

export const TERRAIN_CATALOG = [
  { kind: 'terrace-platform', name: '高台石坪', desc: '可登高的平台，上方可摆工位与设施', defaultSize: { w: 6.0, d: 4.5, h: 0.6 } },
  { kind: 'terrain-stairs', name: '石阶坡道', desc: '连接地面与高台的缓坡石阶', defaultSize: { w: 2.4, d: 1.6, h: 0.6 } },
  { kind: 'water-pond', name: '星辉水池', desc: '带石砌池岸的微光水景', defaultSize: { w: 4.0, d: 3.2, h: 0.12 } },
  { kind: 'stone-path', name: '石板步道', desc: '铺装庭院小径', defaultSize: { w: 2.2, d: 5.0, h: 0.04 } },
  { kind: 'meadow-patch', name: '翠苔草坪', desc: '柔和起伏的草地地貌', defaultSize: { w: 4.2, d: 4.2, h: 0.10 } },
  { kind: 'stepping-stones', name: '浮空踏石', desc: '错落铺设的景观踏石', defaultSize: { w: 1.8, d: 1.8, h: 0.08 } },
];

export const FACILITY_CATALOG = [
  { kind: 'desk-standard', name: '标准工位', desc: '笔记本电脑与人体工学低背椅', category: 'desk', footprint: [1.2, 1.1] },
  { kind: 'desk-scholar', name: '学术书案', desc: '原木宽案、台灯、典籍与笔记本', category: 'desk', footprint: [1.3, 1.1] },
  { kind: 'desk-holo', name: '双屏研发台', desc: '双联显示屏与笔记本工作站', category: 'desk', footprint: [1.4, 1.1] },
  { kind: 'collab-whiteboard', name: '协作白板', desc: '至多容纳两人：一人思考推导、两人讨论', category: 'collab', footprint: [1.6, 0.7] },
  { kind: 'collab-tex-screen', name: '立地式电子屏', desc: '与伙伴一起查看和修改 TeX 论文，走近按 F 打开共阅窗口', category: 'collab', footprint: [1.36, 0.62] },
  { kind: 'collab-roundtable', name: '研讨圆桌', desc: '按凳子数量安排多位伙伴围坐研讨', category: 'collab', footprint: [2.2, 2.2] },
  { kind: 'host-pc', name: '这台电脑', desc: '本机 Windows 终端，走近按 F 离开小星球', category: 'special', footprint: [1.4, 1.1] },
  { kind: 'lounge-sofa', name: '双人沙发', desc: '供休息与闲谈的软垫长椅', category: 'decor', footprint: [1.8, 0.9] },
  { kind: 'coffee-table', name: '茶几茶具', desc: '矮木茶几与清茶托盘', category: 'decor', footprint: [1.1, 0.7] },
  { kind: 'bookshelf', name: '高挑书架', desc: '收纳论文与藏书的双层书柜', category: 'decor', footprint: [1.2, 0.45] },
  { kind: 'potted-tree', name: '星叶盆栽', desc: '微光点缀的庭院常青树', category: 'decor', footprint: [1.0, 1.0] },
  { kind: 'floor-lamp', name: '落地阅读灯', desc: '暖光柔和照明灯柱', category: 'decor', footprint: [0.5, 0.5] },
  { kind: 'stone-lantern', name: '庭院石灯', desc: '点亮步道与池畔的石灯笼', category: 'decor', footprint: [0.55, 0.55] },
  { kind: 'partition-screen', name: '木格屏风', desc: '划分工位与休息区的半透隔断', category: 'decor', footprint: [1.6, 0.3] },
  { kind: 'rug-rect', name: '织物地毯', desc: '铺垫在工位或沙发下的暖绒地毯', category: 'decor', footprint: [3.2, 2.4] },
  { kind: 'arch-gate', name: '庭院拱门', desc: '庭院入口木石门廊', category: 'decor', footprint: [3.0, 0.8] },
  { kind: 'wooden-bench', name: '观景长椅', desc: '面向星海远眺的木制长凳', category: 'decor', footprint: [1.5, 0.6] },
  { kind: 'star-telescope', name: '观星望远镜', desc: '架设在高台上的黄铜折射望远镜', category: 'decor', footprint: [0.9, 0.9] },
  { kind: 'rockery-waterfall', name: '叠石流水假山', desc: '太湖奇石、飞泉水钵与迎客矮松', category: 'decor', footprint: [1.8, 1.4] },
  { kind: 'blossom-tree', name: '流光花树', desc: '繁花似锦的庭院古树与落英石栏', category: 'decor', footprint: [1.2, 1.2] },
  { kind: 'moon-bridge', name: '青石月拱桥', desc: '可拾级穿行的江南月牙石拱桥', category: 'decor', footprint: [1.6, 2.8] },
  { kind: 'music-speaker', name: '星韵留声音响', desc: '走近后可播放或暂停音乐。歌单可在音乐播放器里管理。', category: 'decor', footprint: [0.68, 0.54] },
];

export { KEYBIND_STORAGE_KEY, DEFAULT_KEYBINDS, KEYBIND_ACTIONS, RESERVED_KEY_CODES,
  formatKeyCodeLabel, normalizeKeybinds, bindKeyAction, parseSavedKeybinds, serializeKeybinds } from './keybinds.js';
export const MOVEMENT_STORAGE_KEY = 'starport-world-2d-movement';
export const normalizeMovementStyle = value => value === 'classic' ? 'classic' : 'arcade';

export const isWorkstationKind = kind => kind === 'desk-standard' || kind === 'desk-scholar' || kind === 'desk-holo';
export const isAssignableStationKind = kind =>
  isWorkstationKind(kind) || kind === 'collab-roundtable' || kind === 'collab-whiteboard' || kind === 'collab-tex-screen';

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

export function patchHasFileEdit(patch) {
  if (!patch || typeof patch !== 'object') return false;
  const lists = patch.lists;
  if (!lists || typeof lists !== 'object') return false;
  for (const row of lists.tools?.rows || []) {
    if (isFileEditActivityItem(row)) return true;
  }
  for (const row of lists.activity?.rows || []) {
    if (isFileEditActivityItem(row)) return true;
  }
  return false;
}
export const RANDOM_ACTIONS = ['desk', 'stroll', 'stand', 'pairComb', 'pairLap'];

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

const clampNum = (n, lo, hi, fallback) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v * 1000) / 1000)) : fallback;
};

export function normalizeRandomConfig(raw, fallback = DEFAULT_RANDOM_CONFIG) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_RANDOM_CONFIG;
  const deskMinutes = clampNum(src.deskMinutes, 0.05, 1440, base.deskMinutes ?? 30);
  const strollMinutes = clampNum(src.strollMinutes, 0.05, 1440, base.strollMinutes ?? 10);
  const standMinutes = clampNum(src.standMinutes, 0.05, 1440, base.standMinutes ?? 5);
  const pairCombMinutes = clampNum(src.pairCombMinutes, 0.05, 1440, base.pairCombMinutes ?? 8);
  const pairLapMinutes = clampNum(src.pairLapMinutes, 0.05, 1440, base.pairLapMinutes ?? 12);
  let deskWeight = clampNum(src.deskWeight, 0, 10000, base.deskWeight ?? 1);
  let strollWeight = clampNum(src.strollWeight, 0, 10000, base.strollWeight ?? 1);
  let standWeight = clampNum(src.standWeight, 0, 10000, base.standWeight ?? 1);
  let pairCombWeight = clampNum(src.pairCombWeight, 0, 10000, base.pairCombWeight ?? 1);
  let pairLapWeight = clampNum(src.pairLapWeight, 0, 10000, base.pairLapWeight ?? 1);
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

export function getRandomActionProbabilities(rawConfig, { allowPair = true } = {}) {
  const cfg = normalizeRandomConfig(rawConfig);
  let wDesk = cfg.deskWeight;
  let wStroll = cfg.strollWeight;
  let wStand = cfg.standWeight;
  let wComb = allowPair ? cfg.pairCombWeight : 0;
  let wLap = allowPair ? cfg.pairLapWeight : 0;
  let sum = wDesk + wStroll + wStand + wComb + wLap;
  if (sum <= 0) {
    if (allowPair) {
      wDesk = 1; wStroll = 1; wStand = 1; wComb = 1; wLap = 1; sum = 5;
    } else {
      wDesk = 1; wStroll = 1; wStand = 1; wComb = 0; wLap = 0; sum = 3;
    }
  }
  return {
    desk: wDesk / sum,
    stroll: wStroll / sum,
    stand: wStand / sum,
    pairComb: wComb / sum,
    pairLap: wLap / sum,
  };
}

export function pickWeightedRandomAction(rawConfig, rng = Math.random, { allowPair = true } = {}) {
  const probs = getRandomActionProbabilities(rawConfig, { allowPair });
  const rawU = Number(rng());
  const u = Number.isFinite(rawU) ? Math.max(0, Math.min(0.999999999, rawU)) : 0;
  const order = ['desk', 'stroll', 'stand', 'pairComb', 'pairLap'];
  let acc = 0;
  let lastPositive = 'desk';
  for (const act of order) {
    const p = probs[act] || 0;
    if (p <= 0) continue;
    lastPositive = act;
    acc += p;
    if (u < acc) return act;
  }
  return lastPositive;
}

export function getRandomActionDurationSec(rawConfig, action) {
  const cfg = normalizeRandomConfig(rawConfig);
  if (action === 'desk') return cfg.deskMinutes * 60;
  if (action === 'stroll') return cfg.strollMinutes * 60;
  if (action === 'pairComb') return cfg.pairCombMinutes * 60;
  if (action === 'pairLap') return cfg.pairLapMinutes * 60;
  return cfg.standMinutes * 60;
}

export function stepResidentRandomSchedule(state, rawConfig, nowSec, rng = Math.random, { allowPair = true } = {}) {
  const cfg = normalizeRandomConfig(rawConfig);
  const probs = getRandomActionProbabilities(cfg, { allowPair });
  const validCurrent =
    state &&
    typeof state === 'object' &&
    RANDOM_ACTIONS.includes(state.action) &&
    Number.isFinite(state.startedAt) &&
    probs[state.action] > 0;

  if (validCurrent) {
    const endsAt = state.startedAt + getRandomActionDurationSec(cfg, state.action);
    if (nowSec < endsAt) {
      return {
        action: state.action,
        startedAt: state.startedAt,
        endsAt,
        remainingSec: endsAt - nowSec,
        changed: false,
      };
    }
  }

  const nextAction = pickWeightedRandomAction(cfg, rng, { allowPair });
  const durSec = getRandomActionDurationSec(cfg, nextAction);
  return {
    action: nextAction,
    startedAt: nowSec,
    endsAt: nowSec + durSec,
    remainingSec: durSec,
    changed: true,
  };
}

function wrapAnglePi(rad) {
  let d = rad;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export const CHAT_STATUS_ORDER = Object.freeze(['awaiting-approval', 'asking', 'running', 'unread']);

export const CHAT_STATUS_LABELS = Object.freeze({
  'awaiting-approval': '等待批准',
  asking: '等你回答问题',
  running: '正在执行任务',
  unread: '回答完成，待查看',
});

export function resolveWorldChatStatus(
  chat,
  { active = [], asking = [], awaitingApproval = [], wfRunning = [], deskChats = [] } = {}
) {
  if (!chat || !chat.id) return { status: '', label: '' };
  const activeSet = active instanceof Set ? active : new Set(active || []);
  const askingSet = asking instanceof Set ? asking : new Set(asking || []);
  const approvalSet = awaitingApproval instanceof Set ? awaitingApproval : new Set(awaitingApproval || []);
  const wfChatSet = new Set((wfRunning || []).map(r => r?.chatId).filter(Boolean));

  const relatedIds = [chat.id];
  for (const d of deskChats || []) {
    if (d && d.parentChatId === chat.id && d.deskChatId) {
      relatedIds.push(d.deskChatId);
    }
  }

  let status = '';
  if (relatedIds.some(id => approvalSet.has(id))) {
    status = 'awaiting-approval';
  } else if (relatedIds.some(id => askingSet.has(id))) {
    status = 'asking';
  } else if (relatedIds.some(id => activeSet.has(id)) || wfChatSet.has(chat.id)) {
    status = 'running';
  } else if (chat.unread) {
    status = 'unread';
  }
  return { status, label: CHAT_STATUS_LABELS[status] || '' };
}

export const { PLAYER_SKIN_STORAGE_KEY, DEFAULT_PLAYER_SKIN_ID, FEMALE_PLAYER_SKIN_ID, PLAYER_SKIN_CATALOG,
  registerPlayerSkin, unregisterPlayerSkin, getPlayerSkins, resolvePlayerSkin, readPlayerSkinId, mountPlayerSkinCards
} = globalThis.StarportWorldPlayerSkins;

export function resolveCharacterRig(set, rigs, rigId = set?.idle) {
  if (!set || set.tier === 1) return undefined;
  return typeof set.rig === 'object' && set.rig ? set.rig : rigs?.get(set.rig ?? rigId);
}

export const FIRST_TIER_COMPANIONS = Object.freeze({
  deepseek: '小肥鱼', claude: 'Claude', codex: 'GPT', antigravity: 'Gemini',
});
const companionSprites = new Map();
const builtinSpriteSets = new Map();
export function registerCompanionSpriteSet(key, spec) {
  key = keyOf(key);
  if (!key || typeof spec?.idle !== 'string' || !spec.idle.trim() ||
      (spec.tier !== undefined && ![1, 2, 3].includes(spec.tier))) throw new TypeError('Invalid companion sprite set');
  const set = Object.freeze({ ...spec });
  companionSprites.set(key, set);
  return set;
}

export function unregisterCompanionSpriteSet(key) {
  key = keyOf(key);
  const builtin = builtinSpriteSets.get(key);
  if (!builtin) return companionSprites.delete(key);
  if (companionSprites.get(key) === builtin) return false;
  companionSprites.set(key, builtin);
  return true;
}
const builtinCompanions = {
  deepseek: { sprite: 'xiaofeiyu', ids: ['default_deepseek'],
    names: ['小肥鱼', '小 DeepSeek', 'DeepSeek'], providers: ['deepseek_harness'],
    files: ['deepseek-chan.vrm', 'deepseek_v7.vrm', 'deepseek.png', 'deepseek-chan.png'] },
  claude: { ids: ['default_claude'], names: ['Claude'], files: ['claude_v3.vrm', 'claude.png'] },
  codex: { sprite: 'gpt', ids: ['default_chatgpt'], names: ['GPT', 'ChatGPT', 'GPT 龙娘'], providers: ['gpt', 'chatgpt'],
    files: ['gpt_v2.vrm', 'chatgpt.png', 'gpt.png'] },
  antigravity: { sprite: 'gemini', ids: ['default_gemini'], names: ['Gemini'], providers: ['gemini'],
    files: ['gemini_v2.vrm', 'gemini.png'] },
  kimi: { ids: ['default_kimi'], names: ['Kimi'], files: ['kimi_v1.vrm', 'kimi.png'] },
  glm: { ids: ['default_glm', 'default_zcode'], names: ['智谱', 'GLM', '智谱 GLM', 'ZCode'], providers: ['zcode'],
    files: ['glm_v1.vrm', 'glm.png', 'zcode.png'] },
  qwen: { ids: ['default_qwen'], names: ['千问', '通义', '通义千问', 'Qwen'], files: ['qwen_v1.vrm', 'qwen.png'] },
  grok: { ids: ['default_grok'], names: ['Grok'], files: ['grok_v1.vrm', 'grok.png'] },
  hunyuan: { ids: ['default_codebuddy', 'default_hunyuan'], names: ['混元', '元宝', 'Hunyuan', 'CodeBuddy'],
    providers: ['codebuddy'], files: ['hunyuan_v1.vrm', 'hunyuan.png', 'codebuddy.png'] },
  minimax: { ids: ['default_minimax'], names: ['MiniMax'], providers: ['mcode'], files: ['minimax_v2.vrm', 'minimax.png'] },
};

const keyOf = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const pairSources = ['independent-pack', 'character-pack', 'builtin'];
const tietiePairs = new Map();
const pairKey = (player, companion) => JSON.stringify([player, companion]);
const validPair = pair => typeof pair?.c1 === 'string' && pair.c1.trim() && typeof pair?.c2 === 'string' && pair.c2.trim();
const companionPairKey = key => appearanceKeys.get(keyOf(key)) ?? keyOf(key);

export function registerTietiePair(playerSkinId, companionKey, pair) {
  const source = pair?.source ?? 'independent-pack';
  companionKey = companionPairKey(companionKey);
  if (typeof playerSkinId !== 'string' || !playerSkinId.trim() || !companionKey ||
      !validPair(pair) || !pairSources.includes(source)) throw new TypeError('Invalid tietie pair');
  const id = pairKey(playerSkinId, companionKey);
  const pairs = tietiePairs.get(id) ?? new Map();
  const spec = Object.freeze({ c1: pair.c1, c2: pair.c2, source });
  pairs.set(source, spec);
  tietiePairs.set(id, pairs);
  return spec;
}

export function unregisterTietiePair(playerSkinId, companionKey, source = 'independent-pack') {
  const id = pairKey(playerSkinId, companionPairKey(companionKey));
  const pairs = tietiePairs.get(id);
  const removed = pairs?.delete(source) ?? false;
  if (!pairs?.size) tietiePairs.delete(id);
  return removed;
}

export function listTietiePairs() {
  return [...tietiePairs].flatMap(([id, sources]) => {
    const [playerSkinId, companionKey] = JSON.parse(id);
    return [...sources.values()].map(pair => ({ playerSkinId, companionKey, ...pair }));
  });
}
const builtinIds = new Map();
const builtinNames = new Map();
const builtinFiles = new Map();
const builtinProviders = new Map();
const appearanceKeys = new Map();
for (const [key, spec] of Object.entries(builtinCompanions)) {
  const sprite = spec.sprite ?? key;
  const set = registerCompanionSpriteSet(key, { idle: sprite + '_idle', happy: sprite + '_happy', sit: sprite + '_sit',
    tietieC1: sprite + '_tietie_c1', tietieC2: sprite + '_tietie_c2' });
  builtinSpriteSets.set(key, set);
  for (const id of spec.ids) builtinIds.set(id, key);
  for (const name of spec.names) builtinNames.set(keyOf(name), key);
  for (const file of spec.files) builtinFiles.set(file, key);
  for (const provider of [key, ...(spec.providers ?? [])]) builtinProviders.set(provider, key);
  for (const alias of [key, sprite, ...spec.names, ...(spec.providers ?? [])]) appearanceKeys.set(keyOf(alias), key);
  registerTietiePair(DEFAULT_PLAYER_SKIN_ID, key, { c1: set.tietieC1, c2: set.tietieC2, source: 'builtin' });
  registerTietiePair(FEMALE_PLAYER_SKIN_ID, key, {
    c1: 'protagonist_female_' + set.tietieC1, c2: 'protagonist_female_' + set.tietieC2, source: 'builtin',
  });
}

const companionIdKey = resident => builtinIds.get(keyOf(resident?.builtinKey)) || builtinIds.get(keyOf(resident?.companionId)) || builtinIds.get(keyOf(resident?.id)) ||
  appearanceKeys.get(keyOf(resident?.companionId));

function appearanceKey(resident) {
  return [resident?.appearance2d, resident?.appearance2D, resident?.spriteSetId, resident?.skin2d]
    .map(keyOf)
    .map(key => appearanceKeys.get(key) ?? (companionSprites.has(key) ? key : undefined))
    .find(Boolean);
}

const portraitFile = value =>
  typeof value === 'string' && /^[^/\\]+\.(png|webp|gif|jpe?g)$/i.test(value) ? value : '';

// Dialogue and voices follow the official record even if the user changes its appearance.
export function stableCompanionIdentity(resident) {
  return builtinIds.get(keyOf(resident?.builtinKey)) || builtinIds.get(keyOf(resident?.companionId)) ||
    builtinIds.get(keyOf(resident?.id));
}

export function confirmedCompanionIdentity(resident) {
  const known = appearanceKey(resident) || companionIdKey(resident);
  if (known) return known;
  const images = [resident?.portrait, resident?.avatarImage].map(keyOf).filter(Boolean);
  if (images.some(file => !portraitFile(file) || !builtinFiles.has(file))) return null;
  const imageOrName = builtinFiles.get(images[0]) || builtinNames.get(keyOf(resident?.name));
  if (imageOrName) return imageOrName;
  const vrm = keyOf(resident?.vrm);
  return vrm ? (vrm.endsWith('.vrm') ? builtinFiles.get(vrm) ?? null : null) : undefined;
}

function identityKey(resident) {
  const confirmed = confirmedCompanionIdentity(resident);
  if (confirmed !== undefined) return confirmed;
  const id = keyOf(resident?.companionId);
  if (companionSprites.has(id)) return id;
  // Named companion records have their own identity. Keep the provider-only
  // fallback for older generic records, including the nameless "custom" slot.
  if (id && (id !== 'custom' || keyOf(resident?.name))) return null;
  if (resident?.kind === 'companion' && keyOf(resident.name)) return null;
  return builtinProviders.get(keyOf(resident?.appearanceProvider ?? resident?.provider));
}

export function resolveCompanionSpriteSet(resident) {
  return companionSprites.get(identityKey(resident)) || null;
}

export function resolveTietiePair(playerSkinOrId, companionOrSpriteSet) {
  const player = typeof playerSkinOrId === 'string' ? PLAYER_SKIN_CATALOG.get(playerSkinOrId) : playerSkinOrId;
  if (!player?.id || !companionOrSpriteSet) return null;
  const companionKey = typeof companionOrSpriteSet === 'string' ? companionPairKey(companionOrSpriteSet) :
    [...companionSprites].find(([, set]) => set === companionOrSpriteSet)?.[0] ??
      identityKey(companionOrSpriteSet) ?? keyOf(companionOrSpriteSet.companionId ?? companionOrSpriteSet.id);
  if (!companionKey) return null;
  const companion = companionSprites.get(companionKey);
  const sources = tietiePairs.get(pairKey(player.id, companionKey));
  if (sources?.has('independent-pack')) return sources.get('independent-pack');
  if (sources?.has('character-pack')) return sources.get('character-pack');
  const attached = [player.pairs?.[companionKey], companion?.pairs?.[player.id]].find(validPair);
  if (attached) return { c1: attached.c1, c2: attached.c2, source: 'character-pack' };
  // An official pair only matches the official artwork on both sides.
  if (companion !== builtinSpriteSets.get(companionKey) || player.source !== 'builtin') return null;
  return sources?.get('builtin') ?? null;
}

export function companionRigBase(resident) {
  const set = companionSprites.get(confirmedCompanionIdentity(resident) ?? keyOf(resident?.companionId));
  return !set || set.tier === 1 ? undefined : typeof set.rig === 'string' ? set.rig : set.idle;
}

export function companionPortrait(resident, bindings = {}, catalog = {}) {
  const portrait = portraitFile(bindings?.[resident?.companionId]) || portraitFile(resident?.portrait);
  if (portrait) {
    const local = catalog.portraits?.find(item => item.filename === portrait);
    if (local || !Array.isArray(catalog.worldArt)) return local?.url || '/api/world/portrait?name=' + encodeURIComponent(portrait);
  }
  const avatar = portraitFile(resident?.avatarImage);
  if (avatar) {
    const uploaded = catalog.companionAvatars?.find(item => item.filename === avatar);
    if (!uploaded && (avatar === 'ollama.png' || Array.isArray(catalog.worldArt))) return '';
    return uploaded?.url || '/api/world/companion-avatar?name=' + encodeURIComponent(avatar);
  }
  const key = identityKey(resident);
  const builtin = builtinCompanions[key]?.files.find(file => file.endsWith('.png'));
  return builtin && !Array.isArray(catalog.worldArt) ? '/world/companion-avatars/' + builtin : '';
}
