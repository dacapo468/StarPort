import { validateOptions } from './providers.mjs';
import { isNativeCliId } from './provider-ids.mjs';
import { registeredProviderIds, isRegisteredProvider, requireRegisteredProvider } from './custom-acp.mjs';

const KEY = 'provider.permissions';
const permissionKeys = provider => provider === 'codex' || provider === 'antigravity'
  ? ['permissionMode', 'sandbox'] : provider === 'claude' || isNativeCliId(provider) ? ['permissionMode'] : [];

const CODEX_SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'];
const CODEX_APPROVALS = ['ask', 'auto-review', 'full-access'];
const NATIVE_PERMISSION_LEVELS = [
  ['plan'], ['dontAsk'], ['default', 'guarded'], ['acceptEdits', 'auto-edit', 'auto', 'edit', 'build'],
  ['bypassPermissions', 'yolo'], ['']
];
const moreRestrictive = (levels, first, second) => levels.indexOf(first) <= levels.indexOf(second) ? first : second;

export function intersectCompanionPermissions(provider, chat, companion) {
  if (provider === 'codex') return {
    permissionMode: moreRestrictive(CODEX_APPROVALS, chat.permissionMode, companion.permissionMode),
    sandbox: moreRestrictive(CODEX_SANDBOXES, chat.sandbox, companion.sandbox),
    mode: chat.mode === 'plan' || companion.mode === 'plan' ? 'plan' : chat.mode
  };
  if (provider === 'antigravity') return {
    permissionMode: chat.permissionMode === 'configured' || companion.permissionMode === 'configured' ? 'configured' : 'allow-all',
    sandbox: chat.sandbox || companion.sandbox,
    mode: moreRestrictive(['plan', 'accept-edits', 'auto'], chat.mode, companion.mode)
  };
  if (!permissionKeys(provider).length) return {};

  const first = chat.permissionMode, second = companion.permissionMode;
  if (first === second) return { permissionMode: first };
  const firstLevel = NATIVE_PERMISSION_LEVELS.findIndex(modes => modes.includes(first));
  const secondLevel = NATIVE_PERMISSION_LEVELS.findIndex(modes => modes.includes(second));
  // Automatic review and edit approvals can allow different operations. Use ordinary approval
  // when those profiles meet, or ZCode's guarded mode for its corresponding profiles.
  return { permissionMode: firstLevel === secondLevel ? (provider === 'zcode' ? 'guarded' : 'default')
    : firstLevel < secondLevel ? first : second };
}

// Personal defaults contain only permissions. Goals, worktrees, models and
// conversation-specific state must not leak into a fresh conversation.
export class ProviderPreferences {
  constructor(store, onChange) {
    this.store = store;
    this.onChange = onChange;
    if (store.setting(KEY) !== null) return;
    const initial = {};
    const transfers = store.db.prepare("SELECT name FROM sqlite_master WHERE name='chat_transfers'").get();
    for (const provider of registeredProviderIds(this.store)) {
      const recent = store.db.prepare(`SELECT c.options FROM messages m JOIN chats c ON c.id=m.chat_id
        WHERE m.role='user' AND m.status='complete' AND m.provider=?
          AND json_extract(c.options,'$.desk') IS NULL
          AND json_type(c.options,?)='object'
          AND NOT EXISTS (SELECT 1 FROM history_imports h WHERE h.chat_id=c.id)
          ${transfers ? 'AND NOT EXISTS (SELECT 1 FROM chat_transfers t WHERE t.chat_id=c.id)' : ''}
        ORDER BY m.created DESC,m.rowid DESC LIMIT 1`).get(provider, '$.' + provider);
      if (recent) try { initial[provider] = this.selection(provider, JSON.parse(recent.options)[provider]); } catch {}
    }
    store.setSetting(KEY, initial);
  }
  selection(provider, raw) {
    const values = validateOptions(provider, provider === 'codex' && raw?.permissionMode === 'read-only'
      ? { ...raw, permissionMode: 'ask', sandbox: 'read-only' } : raw);
    const selection = Object.fromEntries(permissionKeys(provider).map(key => [key, values[key]]));
    if ((provider === 'codex' && values.mode === 'plan') ||
      (provider === 'antigravity' && values.mode !== 'auto')) selection.mode = values.mode;
    if (values.fastMode === true) selection.fastMode = true;
    return selection;
  }
  all() {
    const saved = this.store.setting(KEY, {}), result = {};
    for (const provider of registeredProviderIds(this.store)) {
      try { result[provider] = this.selection(provider, saved[provider] || this.fallback(provider)); }
      catch { result[provider] = this.selection(provider, this.fallback(provider)); }
    }
    return result;
  }
  fallback(provider) { return provider === 'codex' ? { permissionMode: 'ask', sandbox: 'workspace-write' } : {}; }
  remember(provider, raw, { updateFastMode = true } = {}) {
    requireRegisteredProvider(this.store,provider);
    const selection = this.selection(provider, raw);
    if (permissionKeys(provider).length) {
      const saved = this.store.setting(KEY, {});
      if (!updateFastMode) {
        if (saved[provider]?.fastMode === true) selection.fastMode = true;
        else delete selection.fastMode;
      }
      this.store.setSetting(KEY, { ...saved, [provider]: selection });
      if (JSON.stringify(saved[provider]) !== JSON.stringify(selection)) this.onChange?.();
    }
    return selection;
  }
  rememberEdit(provider, raw, before, after) {
    const keys = [...permissionKeys(provider), ...(['codex', 'antigravity'].includes(provider) ? ['mode'] : [])];
    const edited = keys.filter(key => Object.hasOwn(raw, key));
    if (!edited.length) return;
    let previous = before;
    try { previous = validateOptions(provider, before); } catch {}
    const isCodexPermissionEdit = provider === 'codex' && edited.some(key => key === 'permissionMode' || key === 'sandbox');
    if (isCodexPermissionEdit) {
      for (const key of ['permissionMode', 'sandbox']) if (!edited.includes(key)) edited.push(key);
    }
    const changed = edited.filter(key => previous[key] !== after[key]);
    if (!changed.length) return;
    if (provider === 'codex' && (changed.includes('permissionMode') || changed.includes('sandbox'))) {
      for (const key of ['permissionMode', 'sandbox']) if (!changed.includes(key)) changed.push(key);
    }
    this.remember(provider, {
      ...this.all()[provider],
      ...Object.fromEntries(changed.map(key => [key, after[key]]))
    }, { updateFastMode: false });
  }
  newChatOptions(raw = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(id => !isRegisteredProvider(this.store,id)))
      throw new Error('工具选项无效');
    const defaults = this.all();
    return Object.fromEntries(registeredProviderIds(this.store).map(id => {
      if (Object.hasOwn(raw, id)) validateOptions(id, raw[id]);
      return [id, validateOptions(id, { ...defaults[id], ...raw[id] })];
    }));
  }
}
