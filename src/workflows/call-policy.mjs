import { fail } from './common.mjs';
import { gearId } from './records.mjs';

export const CALL_MODES = ['architecture', 'explicit', 'auto'];

export function readCallPolicy(saved, companions) {
  const mode = CALL_MODES.includes(saved.companionCallMode) ? saved.companionCallMode
    : saved.companionCallsEnabled === false ? 'architecture' : 'explicit';
  if (Object.hasOwn(saved, 'companionCallAllowlist')) {
    const allowlist = saved.companionCallAllowlist;
    return { companionCallMode: mode, companionCallAllowlist: allowlist === null ? null
      : allowlist && typeof allowlist === 'object' && !Array.isArray(allowlist) ? allowlist : {} };
  }
  const custom = companions.filter(person => Array.isArray(person.callTargets));
  const allowlist = custom.length ? Object.fromEntries(companions.filter(person =>
    custom.every(caller => caller.callTargets.includes(person.id))
  ).map(person => [person.id, person.gears.map(gear => gear.id)])) : null;
  return { companionCallMode: mode, companionCallAllowlist: allowlist };
}

export function validateCallAllowlist(raw, companion) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('可调用伙伴名单无效');
  return Object.fromEntries(Object.entries(raw).map(([id, ids]) => {
    const person = companion(id);
    if (!person || !Array.isArray(ids) || ids.some(value => !person.gears.some(gear => gear.id === gearId(value))))
      throw fail('可调用名单包含不存在的伙伴或档位');
    return [id, [...new Set(ids)]];
  }).filter(([, ids]) => ids.length));
}

export function gearAllowed(allowlist, companionId, id) {
  if (allowlist === null) return true;
  return !!id && Object.hasOwn(allowlist, companionId) && Array.isArray(allowlist[companionId])
    && allowlist[companionId].includes(id);
}

export { requestsCollaboration } from './collaboration-request.mjs';
