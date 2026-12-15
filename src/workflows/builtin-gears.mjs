import { orderedCompanionGears } from './records.mjs';
import { hasCompanionHistory } from './retire-ollama.mjs';

// Built-in companion profiles included in the default pack.
export const DEFAULT_COMPANION_SPECS = Object.freeze([
  { id: 'default_chatgpt', name: 'ChatGPT', avatar: '🟢', avatarImage: 'chatgpt.png', role: '', provider: 'codex', vrmRe: /^gpt/i, portraitRe: /^chatgpt|^gpt/i },
  { id: 'default_gemini', name: 'Gemini', avatar: '♊', avatarImage: 'gemini.png', role: '', provider: 'antigravity', vrmRe: /^gemini/i, portraitRe: /^gemini/i },
  { id: 'default_claude', name: 'Claude', avatar: '🧡', avatarImage: 'claude.png', role: '', provider: 'claude', vrmRe: /^claude/i, portraitRe: /^claude/i },
  { id: 'default_deepseek', name: 'DeepSeek', avatar: '🐋', avatarImage: 'deepseek.png', role: '', provider: 'deepseek', vrmRe: /^deepseek_v|^deepseek(?!-chan)/i, portraitRe: /^deepseek(?!-chan)/i },
  { id: 'default_kimi', name: 'Kimi', avatar: '🌙', avatarImage: 'kimi.png', role: '', provider: 'kimi', vrmRe: /^kimi/i, portraitRe: /^kimi/i },
  { id: 'default_glm', name: 'GLM', avatar: '🔮', avatarImage: 'glm.png', role: '', provider: 'zcode', vrmRe: /^glm/i, portraitRe: /^glm/i },
  { id: 'default_qwen', name: 'Qwen', avatar: '🟣', avatarImage: 'qwen.png', role: '', provider: 'qwen', vrmRe: /^qwen/i, portraitRe: /^qwen/i },
  { id: 'default_grok', name: 'Grok', avatar: '⚡', avatarImage: 'grok.png', role: '', provider: 'grok', vrmRe: /^grok/i, portraitRe: /^grok/i },
  { id: 'default_minimax', name: 'MiniMax', avatar: 'M', avatarImage: 'minimax.png', role: '', provider: 'mcode', vrmRe: /^minimax/i, portraitRe: /^minimax/i },
]);

const EXTRA_CONNECTED_SPECS = Object.freeze([
  { id: 'default_codebuddy', name: '混元', avatar: '🍃', avatarImage: 'hunyuan.png', role: '', provider: 'codebuddy', vrmRe: /^codebuddy|^hunyuan/i, portraitRe: /^hunyuan|^codebuddy/i },
]);

export const BUILTIN_COMPANION_SPECS = Object.freeze([...DEFAULT_COMPANION_SPECS, ...EXTRA_CONNECTED_SPECS]);

export function reconcileBuiltinGears(db, id, spec, connected) {
  const row = db.prepare('SELECT data FROM companions WHERE id=?').get(id);
  const data = JSON.parse(row.data);
  if (data.gearVersion === 2) {
    if (!data.pendingDefaultGear || !connected || data.gears?.length) return;
  } else {
    // Classify the stored record before constructing the legacy implicit first gear.
    const expected = { name: spec.name, provider: spec.provider, builtinKey: spec.id, avatar: spec.avatar,
      avatarImage: spec.avatarImage, role: '', persona: '', model: '', effort: '', service: '',
      options: {}, access: 'workspace', bondPack: null, gears: [], worldChatProfileId: '', worldChatEffort: '' };
    const factory = data.name === spec.name && data.provider === spec.provider &&
      Object.entries(data).every(([key, value]) => Object.hasOwn(expected, key) &&
        JSON.stringify(value) === JSON.stringify(expected[key]));
    let used = !factory;
    if (!used) {
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
      used = hasCompanionHistory(db, tables, id) ||
        !!db.prepare('SELECT 1 FROM room_members WHERE companion_id=? LIMIT 1').get(id) ||
        !!db.prepare(`SELECT 1 FROM settings s, json_tree(s.value) j WHERE
          s.key NOT IN ('world.avatarBindings','world.portraitBindings') AND (j.atom=? OR j.key=?) LIMIT 1`).get(id,id) ||
        ['messages','queued_messages','chats'].some(table => tables.has(table) &&
          !!db.prepare(`SELECT 1 FROM ${table} r, json_tree(r.${table==='chats'?'options':'details'}) j WHERE j.atom=? LIMIT 1`).get(id));
    }
    if (used) {
      data.gears = orderedCompanionGears(data);
      data.gearVersion = 2;
      db.prepare('UPDATE companions SET data=? WHERE id=? AND data=?').run(JSON.stringify(data), id, row.data);
      return;
    }
  }
  data.gears = connected ? orderedCompanionGears({provider: spec.provider}) : [];
  data.gearVersion = 2;
  if (connected) delete data.pendingDefaultGear;
  else data.pendingDefaultGear = true;
  db.prepare('UPDATE companions SET data=? WHERE id=? AND data=?').run(JSON.stringify(data), id, row.data);
}

export function migrateBuiltinGears(store) {
  const connected = new Set(store.setting('world.connectedProviders', []));
  const rows = store.db.prepare(`SELECT id, data FROM companions WHERE
    coalesce(json_extract(data,'$.gearVersion'),0) <> 2`).all();
  for (const row of rows) {
    const data = JSON.parse(row.data);
    const spec = BUILTIN_COMPANION_SPECS.find(item => item.id === (data.builtinKey || row.id));
    if (spec) reconcileBuiltinGears(store.db, row.id, spec, connected.has(spec.provider));
  }
}
