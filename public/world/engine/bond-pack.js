import { dialogueLine } from './bond-dialogue.js';
import { POCKET_ITEMS } from './pocket-items.js';

const pocketItems = Object.values(POCKET_ITEMS);

export const BOND_LEVELS = Object.freeze(
  [0, 100, 400, 1000, 2200].map((points, index) =>
    Object.freeze({ level: index + 1, points, name: ['初识', '熟络', '默契', '亲密', '羁绊'][index] })),
);

export const BOND_ACTION_LEVELS = Object.freeze({
  patBack: 1, shareOnigiri: 2, whiteOnigiri: 2, stepPractice: 2, pajamaDance: 3, friendTrain: 3,
  pat: 1, greet: 1, nudge: 1, familiarGreeting: 2, tietie: 4, inviteMusic: 5, inviteGames: 5,
  maxPat: 5, closeup: 5, highFive: 2, syncMusic: 3, reversePat: 4,
  sofaInvite: 5, lateNightCare: 5, tailWag: 5, rainyTide: 3,
  ...Object.fromEntries(pocketItems.map(item => [item.memory, 2])),
});

export const BOND_DISCOVERIES = Object.freeze({
  ...Object.fromEntries(pocketItems.map(item => [item.memory, item.discovery])),
  pat: ["落于发梢的温度", "掌心落下时，发梢也安静了。", "她稍稍低下了头。", "第一次摸头", 5],
  greet: ["初次问候", "有人在回来的路上等你。", "那一声招呼很轻。", "与伙伴第一次问候", 3],
  highFive: ["漂亮收工", "最后一下，留给两只手。", "清脆的一声，事情做完了。", "完成工作后与伙伴击掌", 8],
  syncMusic: ["同一段旋律", "同一拍里有两个人。", "谁也没急着换下一首。", "与伙伴在音响旁同频听歌", 10],
  tietie: ["停泊", "贴近一点，就有了落脚的地方。", "这一会儿，哪里也不用去。", "摸头后再次互动，一起贴贴", 15],
  reversePat: ["回赠的暖意", "手掌上的温度也会回来。", "这次换她伸手。", "等伙伴主动摸摸你的头", 15],
  sofaInvite: ["一隅柔软", "沙发上留着半张空位。", "她往旁边让了让。", "收到伙伴的沙发邀坐", 20],
  lateNightCare: ["早点休息喔", "夜深了，还有人看见灯亮着。", "夜里最轻的一句叮嘱。", "深夜收到伙伴的休息提醒", 20],
  inviteMusic: ["一起听歌（邀约）", "她想分你一首歌的时间。", "她把下一首留给你。", "收到伙伴的一起听歌邀约", 20],
  inviteGames: ["一起玩（邀约）", "今天还有一点可以拿来玩的时间。", "这局她想和你一起玩。", "收到伙伴的一起玩邀约", 20],
  tailWag: ["不再躲闪的尾尖", "尾巴先一步说了实话。", "她转了过去，尾尖却藏不住好心情。", "Lv.5 时摸摸空闲站立的小肥鱼", 25],
  rainyTide: ["雨夜听潮", "在某个海边城市的雨夜里，和她听同一首歌。", "窗外是雨声，屋里只有同一段旋律。", "现实同步的沿海城市雨夜，与小肥鱼同频听歌", 35],
  patBack: ["轻轻拍背", "她抬起了头。", "她抬起了头。", "在伙伴有心事时轻轻拍背", 8],
  shareOnigiri: ["分享热饭团", "把口袋里的饭团分给身边的伙伴。", "热气还没散。", "靠近空闲伙伴，使用随身口袋里的饭团", 12],
  whiteOnigiri: ["大白饭团", "尾巴先摇了起来。", "尾巴先摇了起来。", "和小肥鱼一起吃白饭团", 20],
  stepPractice: ["跟我踩两拍", "最后两步正好合拍。", "最后两步正好合拍。", "在播放音乐的音响旁和伙伴互动", 10],
  pajamaDance: ["睡衣派对舞", "帽尖也跟着摇。", "帽尖也跟着摇。", "播放音乐时和三位伙伴在音响旁互动", 15],
  friendTrain: ["朋友小火车", "到站了，手还牵着。", "到站了，手还牵着。", "牵着至少三位伙伴时长按副互动键", 15],
});

export const BOND_MEMORY_CLUES = Object.freeze({
  ...Object.fromEntries(pocketItems.map(item => [item.memory, item.discovery[3]])),
  pat: "靠近并面向伙伴，按互动键摸摸她的头。",
  greet: "进入客厅后，给附近空闲的伙伴一点时间，她可能会先打招呼。",
  highFive: "在文字版与她完成一项工作。回到客厅后，在她身边站定接住击掌。",
  syncMusic: "播放音乐，和空闲的伙伴一起在音响附近停留，等两个人摇摆起来。",
  tietie: "站着摸完她的头再按一次互动键，或长按互动键。她反摸头或主动邀请时也可以回应。",
  reversePat: "双方空闲时，在她附近停一会儿，等她走过来摸你的头。热闹氛围下更易遇到。",
  sofaInvite: "她独自坐在还有空位的沙发上时，走到附近等她招手。",
  lateNightCare: "让星球时间跨过深夜或凌晨的整点，留在空闲伙伴附近，等她来提醒你休息。",
  inviteMusic: "双方空闲时，在她附近站一会儿。她提议听歌时，按互动键响应。",
  inviteGames: "双方空闲时，在她附近站一会儿。她提议一起玩时，按互动键响应。",
  tailWag: "在小肥鱼空闲站立时摸摸她的头，留意她转身时的尾尖。",
  rainyTide: "将星球设为现实同步，选一个沿海城市。雨夜里在音响旁和小肥鱼一起摇摆。",
  patBack: "在伙伴有心事时轻轻拍背",
  shareOnigiri: "靠近空闲伙伴，使用随身口袋里的饭团",
  whiteOnigiri: "和小肥鱼一起吃白饭团",
  stepPractice: "在播放音乐的音响旁和伙伴互动",
  pajamaDance: "播放音乐时和三位伙伴在音响旁互动",
  friendTrain: "牵着至少三位伙伴时长按副互动键",
});

const exclusiveIdentities = {
  whiteOnigiri: 'deepseek', tailWag: 'deepseek', rainyTide: 'deepseek',
  ...Object.fromEntries(pocketItems.map(item => [item.memory, item.identity])),
};
export const MEMORY_PHASES = Object.freeze({ dawn: '清晨', day: '日间', evening: '黄昏', night: '夜晚' });
export const MEMORY_WEATHER = Object.freeze({ clear: '晴天', cloudy: '多云', rain: '下雨', storm: '雷雨', snow: '下雪', meteor: '流星雨' });
export const memoryBase = key => ['hug', 'nuzzle'].includes(key) ? 'tietie' : key;
export const isExclusiveMemory = key => Object.hasOwn(exclusiveIdentities, key);
export function canCollectMemory(key, identity, personality) {
  return Object.hasOwn(BOND_DISCOVERIES, key) &&
    (!isExclusiveMemory(key) || exclusiveIdentities[key] === identity) &&
    (key !== 'comfort' || ['clingy', 'tsundere'].includes(personality));
}
export function recordedMemory(keys, key) {
  return keys?.find(record => memoryBase(record) === key);
}

const categories = ['greet', 'pet', 'nudge', 'workDone', 'tietie', 'nuzzle', 'hug', 'hugDodge', 'comforted', 'maxPat', 'maxHug', 'inviteMusic', 'inviteGames',
  'busyPet', 'pensivePet'];
export const PERSONALITY_META = Object.freeze({
  gentle: { name: '温柔' },
  clingy: { name: '软萌粘人' },
  tsundere: { name: '傲娇' },
  energetic: { name: '元气' },
  cool: { name: '高冷沉稳' },
  chill: { name: '随性' },
});
export const BOND_PERSONALITIES = Object.freeze(Object.keys(PERSONALITY_META));
export const DEFAULT_COMPANION_PERSONALITIES = Object.freeze({
  deepseek: 'clingy', claude: 'gentle', codex: 'tsundere', antigravity: 'energetic', kimi: 'cool',
  glm: 'gentle', qwen: 'chill', grok: 'tsundere', hunyuan: 'chill', minimax: 'energetic',
});
export function defaultPersonalityFor(identity) {
  return Object.hasOwn(DEFAULT_COMPANION_PERSONALITIES, identity)
    ? DEFAULT_COMPANION_PERSONALITIES[identity] : 'gentle';
}
export function resolvePersonality(pack, identity) {
  return Object.hasOwn(PERSONALITY_META, pack?.personality)
    ? pack.personality : defaultPersonalityFor(identity);
}
export const keepsakeKind = (companionId, id) => 'keepsake:' + companionId + ':' + id;
export function parseKeepsakeKind(kind) {
  const match = typeof kind === 'string' && /^keepsake:([\w-]{1,120}):([\w-]{1,64})$/.exec(kind);
  return match ? { companionId: match[1], id: match[2] } : null;
}
export function normalizeKeepsakeFootprint(footprint) {
  return [0, 1].map(i => Number.isFinite(footprint?.[i]) ? Math.min(1.5, Math.max(.4, footprint[i])) : .7);
}
export function companionKeepsakes(companion) {
  const items = sanitizeBondPack(companion.bondPack, { strict: false })?.keepsakes || [];
  if (!items.some(item => item.unlockLevel === 3)) {
    let id = 'starport_emblem';
    while (items.some(item => item.id === id)) id += '_';
    items.push({ id, name: companion.name + '的星光徽章', unlockLevel: 3, image: null, footprint: [.7, .7],
      desc: '共同奔赴星海的专属纪念摆件。', builtinFallback: true });
  }
  return items.map(item => ({ ...item, image: item.image ?? null, footprint: normalizeKeepsakeFootprint(item.footprint) }));
}
export function isBuiltinEmblem(item) {
  if (!item) return false;
  if (item.builtinFallback) return true;
  return item.id === 'starport_emblem' && typeof item.companionName === 'string' &&
    item.name === item.companionName + '的星光徽章';
}
function interpolateText(text, values) {
  return String(text ?? '').replace(/\{(\w+)\}/g, (match, key) =>
    values && Object.hasOwn(values, key) ? String(values[key]) : match);
}
export function keepsakeLabel(item, translate = interpolateText) {
  if (!item) return translate('星光纪念摆件');
  if (isBuiltinEmblem(item) && item.companionName) {
    return translate('{name}的星光徽章', { name: item.companionName });
  }
  if (item.builtinFallback && typeof item.name === 'string' && item.name.endsWith('的星光徽章')) {
    return translate('{name}的星光徽章', { name: item.name.slice(0, -'的星光徽章'.length) });
  }
  return item.name || translate('星光纪念摆件');
}
export function keepsakeDescription(item, translate = text => text) {
  if (!item?.desc) return '';
  return isBuiltinEmblem(item) ? translate(item.desc) : item.desc;
}

const image = 'png|webp|gif';
const animation = image + '|mp4|webm';
const audio = 'm4a|mp3|wav|ogg';

function invalid() {
  throw Object.assign(new Error('羁绊内容包格式无效'), { status: 400 });
}

function fields(value, allowed) {
  if (!value || typeof value !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) invalid();
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!allowed.includes(key) || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
  }
  return Object.entries(value);
}

function list(value, max, convert) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > max ||
      Reflect.ownKeys(value).length !== value.length + 1) invalid();
  return Array.from({ length: value.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    return convert(descriptor.value);
  });
}

function string(value, max) {
  if (typeof value !== 'string') invalid();
  const cleaned = value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  if (!cleaned || [...cleaned].length > max || /(?:[a-z][a-z\d+.-]*:\/\/|(?:https?|data|javascript):|^\s*\/\/)/i.test(cleaned)) invalid();
  return cleaned;
}

function choice(value, allowed) {
  if (!allowed.includes(value)) invalid();
  return value;
}

function path(value, extensions, media) {
  if (typeof value !== 'string' || value.includes('..') ||
      !new RegExp('^assets/[a-zA-Z0-9._-]{1,120}\\.(' + extensions + ')$', 'i').test(value)) invalid();
  media?.add(value);
  return value;
}

export function sanitizeBondPack(raw, { media, strict = true, retiredMedia } = {}) {
  if (raw == null) return null;
  const entries = fields(raw, ['schemaVersion', 'personality', 'unlockPolicy', 'spoilerShieldOnImport',
    'stages', 'expressions', 'moments', 'keepsakes', 'voices', 'portraits']);
  if (!Object.hasOwn(raw, 'schemaVersion') || raw.schemaVersion !== 1) invalid();
  const pack = { schemaVersion: 1, personality: 'gentle', unlockPolicy: 'progression', spoilerShieldOnImport: true };
  for (const [key, value] of entries) {
    // Older packs can contain retired portrait rewards. Never load their assets.
    if (key === 'portraits') {
      list(value, 32, item => {
        const entry = Object.fromEntries(fields(item, ['id', 'title', 'quote', 'titleEn', 'quoteEn', 'unlockLevel', 'image', 'memory']));
        return path(entry.image, 'png|webp', retiredMedia);
      });
      continue;
    }
    if (key === 'personality') pack[key] = choice(value, BOND_PERSONALITIES);
    if (key === 'unlockPolicy') pack[key] = choice(value, ['progression', 'free_preview']);
    if (key === 'spoilerShieldOnImport') pack[key] = choice(value, [true, false]);
    if (key === 'stages') pack.stages = Object.fromEntries(fields(value, ['1', '2', '3', '4', '5']).map(([level, stage]) => [
      level, Object.fromEntries(fields(stage, ['callUser', 'toneHint', 'bubbles']).map(([name, content]) => {
        if (name !== 'bubbles') return [name, string(content, name === 'callUser' ? 20 : 160)];
        const bubbles = {};
        for (const [action, lines] of fields(content, [...categories, 'pat'])) {
          const category = action === 'pat' ? 'pet' : action;
          if (Object.hasOwn(bubbles, category)) invalid();
          bubbles[category] = list(lines, 8, line => string(line, 48));
        }
        return [name, bubbles];
      })),
    ]));
    if (key === 'expressions' || key === 'voices') {
      const allowed = key === 'expressions' ? ['happy', 'shy', 'cry', 'pout'] :
        ['greet', 'pet', 'nudge', 'cry', 'levelUp'];
      pack[key] = Object.fromEntries(fields(value, allowed).map(([slot, file]) =>
        [slot, path(file, key === 'expressions' ? image : audio, media)]));
    }
    if (key === 'moments' || key === 'keepsakes') {
      const moment = key === 'moments';
      const allowed = moment ? ['id', 'title', 'unlockLevel', 'trigger', 'media', 'caption'] :
        ['id', 'name', 'unlockLevel', 'image', 'footprint', 'desc'];
      const ids = new Set();
      pack[key] = list(value, 32, item => {
        const entry = Object.fromEntries(fields(item, allowed).map(([slot, field]) => {
          if (slot === 'image' && field === null) return [slot, null];
          if (slot === 'media' || slot === 'image') return [slot, path(field, moment ? animation : image, media)];
          if (slot === 'unlockLevel') return [slot, choice(field, moment ? [2, 3, 4, 5] : [3, 4, 5])];
          if (slot === 'footprint') {
            if (field?.length !== 2) invalid();
            return [slot, list(field, 2, size => {
              if (!Number.isFinite(size) || (strict && (size < .4 || size > 1.5))) invalid();
              return Math.min(1.5, Math.max(.4, size));
            })];
          }
          if (slot === 'id' && !/^[\w-]{1,64}$/.test(field)) invalid();
          return [slot, string(field, 160)];
        }));
        if (!entry.id || !entry.unlockLevel || !(moment ? entry.title && entry.media : entry.name)) invalid();
        if (ids.has(entry.id)) {
          if (strict) invalid();
          return null;
        }
        ids.add(entry.id);
        return entry;
      }).filter(Boolean);
    }
  }
  return pack;
}

const callUserByPersonality = {
  gentle: ['你', '搭档', '搭档', '老搭档', '老搭档'],
  clingy: ['你', '搭档', '伙伴', '你呀', '我的搭档'],
  tsundere: ['你', '搭档', '搭档', '老搭档', '老搭档'],
  energetic: ['你', '搭档', '队友', '好队友', '好队友'],
  cool: ['你', '搭档', '搭档', '老搭档', '老搭档'],
  chill: ['你', '搭档', '搭档', '老搭档', '老搭档'],
};
const defaultCallUserEnglish = Object.freeze({
  '你': 'You', '搭档': 'Partner', '伙伴': 'Companion', '你呀': 'You',
  '我的搭档': 'My partner', '队友': 'Teammate', '好队友': 'Best teammate', '老搭档': 'Trusted partner',
});
const voiceSlots = {
  pat: 'pet', maxPat: 'pet', tietie: 'pet', greet: 'greet', social: 'greet', inviteMusic: 'greet', inviteGames: 'greet',
  workDone: 'greet', nudge: 'nudge', nudge_blocked: 'nudge', contest: 'nudge', levelUp: 'levelUp',
};
export const bondVoicePath = (pack, action) => pack?.voices?.[voiceSlots[action]];

function effectiveLevel(level) {
  return BOND_LEVELS.some(stage => stage.level === level) ? level : 1;
}

export function hasCustomCallUser(pack, level) {
  for (let stage = effectiveLevel(level); stage > 0; stage--) {
    if (pack?.stages?.[stage]?.callUser) return true;
  }
  return false;
}

export function localizeCallUser(callUser, { custom = false, language, translate } = {}) {
  if (!callUser || custom) return callUser || '';
  const english = language
    ? language === 'en'
    : Boolean(translate && translate('称呼你「{name}」', { name: 'x' }) !== '称呼你「x」');
  if (!english) return callUser;
  return Object.hasOwn(defaultCallUserEnglish, callUser) ? defaultCallUserEnglish[callUser] : callUser;
}

export function resolveCallUser(pack, level, identity) {
  for (let stage = effectiveLevel(level); stage > 0; stage--) {
    if (pack?.stages?.[stage]?.callUser) return pack.stages[stage].callUser;
  }
  return callUserByPersonality[resolvePersonality(pack, identity)][effectiveLevel(level) - 1];
}

export function resolveBondBubble(pack, level, category, { index = 0, user, fallback, identity, language, translate } = {}) {
  const max = effectiveLevel(level);
  const action = category === 'pat' ? 'pet' : category;
  const turn = Math.abs(Math.trunc(index) || 0);
  let line;
  let customLine = false;
  for (let stage = max; stage > 0; stage--) {
    const lines = pack?.stages?.[stage]?.bubbles?.[action];
    if (lines?.length) {
      line = lines[turn % lines.length];
      customLine = true;
      break;
    }
  }
  const personality = resolvePersonality(pack, identity);
  if (!line && !identity && personality === 'gentle' && max === 2 && action === 'greet' && !turn) {
    line = '{callUser}，你回来啦。';
  }
  line ||= fallback || dialogueLine(personality, identity, max, action, turn);
  if (!line) return '';
  const template = !customLine && translate ? translate(line) : line;
  const rawCallUser = resolveCallUser(pack, max, identity);
  const callUser = customLine
    ? rawCallUser
    : localizeCallUser(rawCallUser, { custom: hasCustomCallUser(pack, max), language, translate });
  return [...template.replace(/\{(user|callUser)\}/g, (_, key) => key === 'user' ? user || callUser : callUser)]
    .slice(0, 48).join('');
}

const pushLines = {
  gentle: { playful: ['推着我好玩吗？', '你推上瘾了是吧？'], workLift: ['先借过一下哦，我还在忙。', '真拿你没办法，先陪你挪两步。'] },
  clingy: { playful: ['怎么还在推嘛～', '把我当购物车推呢？'], workLift: ['呜，我待会儿还得回去呢。', '陪你晃两步就得回去了哦。'] },
  tsundere: { playful: ['没完没了是吧？', '你是不是闲得发慌？'], workLift: ['干嘛啦，正做事呢！', '就挪一下啊，我还没忙完。'] },
  energetic: { playful: ['哈哈，你推得挺起劲嘛！', '再来一圈？别累着啊！'], workLift: ['等等，别把我拖太远！', '溜达两步就回去啊！'] },
  cool: { playful: ['推够了没。', '这么喜欢推人？'], workLift: ['别耽误我干活。', '就两步，别太远。'] },
  chill: { playful: ['这都推到客厅另一头了。', '你体力是真好啊。'], workLift: ['起来喘口气也行。', '逛一圈就回去啊。'] },
};

const pushAlternates = {
  playful: [['又推我一下。', '真拿你没办法。'], ['把我当行李箱呢？', '还没推够呀？']],
  workLift: [['等会儿我还得回去。', '别推太远呀。'], ['就离开一小会儿啊。', '活还没干完呢。']],
};

const pushIdentity = {
  deepseek: { playful: '哎呀，转得有点晕了～' },
  claude: { workLift: '等我收个尾就陪你。' },
  codex: { playful: '还没转够呢？我都快晕了。' },
  antigravity: { playful: '绕两圈了，你想去哪儿？' },
  minimax: { playful: '镜头跟上！我们绕客厅一周。', workLift: '停一下，我还在收音，待会儿陪你走。' },
};

export function resolvePushBubble(pack, level, scene, index = 0, identity, options = {}) {
  if (scene !== 'playful' && scene !== 'workLift') return '';
  const tier = effectiveLevel(level) >= 3 ? 1 : 0;
  const fallback = pushLines[resolvePersonality(pack, identity)][scene][tier];
  const official = pushIdentity[identity]?.[scene];
  const pool = [fallback, official, ...pushAlternates[scene][tier]].filter(Boolean);
  const turn = Math.abs(Math.trunc(index) || 0);
  return resolveBondBubble(pack, level, 'nudge', { ...options, index: turn, identity, fallback: pool[turn % pool.length] });
}

export function mergeKeepsakeCatalog(target, incoming) {
  const version = incoming?.keepsakeCatalogVersion;
  if (!Number.isSafeInteger(version) || version <= target.keepsakeCatalogVersion || !Array.isArray(incoming.keepsakes)) return false;
  target.keepsakeCatalogVersion = version;
  target.keepsakes = incoming.keepsakes;
  return true;
}

export function mergeBonds(current, incoming) {
  for (const [id, bond] of Object.entries(incoming || {})) {
    if (bond && (!current[id] || bond.revision >= current[id].revision)) current[id] = bond;
  }
  return current;
}
