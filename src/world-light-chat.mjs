import { stableCompanionIdentity } from '../public/world/catalog.js';
import { createHash, randomUUID } from 'node:crypto';
import { PERSONALITY_META, resolvePersonality } from '../public/world/engine/bond-pack.js';
import { PHASES, WEATHERS } from '../public/world/engine/planet-environment.js';
import { LIGHT_CHAT_ACTIONS, lightChatGentleOnly, localLightChat } from '../public/world/engine/light-chat-fallback.js';
import { lightModelRank } from './plugin-text-ai.mjs';
import { getCustomUserName } from './user-profile.mjs';

export { LIGHT_CHAT_ACTIONS };
const idPattern = /^[\w-]{1,120}$/;
const maxUserChars = 160;
const maxReplyChars = 72;
const maxThreads = 128;
const maxTurns = 4;
const memoryAgeMs = 20 * 60_000;
const defaultTimeoutMs = 4500;
const systemPrompt = '你在小星球客厅里和玩家随口聊天。用玩家的语言说一句自然短话，最多 72 字，不用 Markdown、代码或旁白。'
  + 'JSON 格式 {"text":"一句话","action":"动作名"}。夸张动作只用于双方都在开玩笑的卡通演出，默认 nod_react。'
  + 'go_to_sofa 表示你自己开心跑去沙发坐下等玩家。'
  + '分享饭团用 share_onigiri，派对舞用 chiikawa_pajama_dance。'
  + '动作：' + LIGHT_CHAT_ACTIONS.join(', ');
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const clip = (value, max) => [...value].slice(0, max).join('');
const inline = (value, max) => typeof value === 'string'
  ? clip(value.replace(/[\u0000-\u0020\u007f\u2028\u2029]+/g, ' ').trim(), max) : '';

function speech(value, max) {
  if (typeof value !== 'string') return '';
  return inline(value.replace(/(?:\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\x60{3,}|~{3,}|$)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/[\x60*_~]/g, '').trimStart().replace(/^(?:[#>]+\s*|[-+]\s+)/, ''), max);
}

export function parseLightChatReply(value) {
  if (typeof value !== 'string') return null;
  const raw = value.slice(0, 4096).trim();
  let data;
  const object = raw.match(/\{[\s\S]*/)?.[0];
  if (object) {
    try { data = JSON.parse(object.slice(0, object.lastIndexOf('}') + 1)); }
    catch {
      // A truncated or imperfect object can still contain a complete short line.
      const line = object.match(/"text"\s*:\s*("(?:[^"\\]|\\.)*")/);
      if (line) {
        try { data = { text: JSON.parse(line[1]) }; } catch {}
      }
    }
    if (!data?.text && /^(?:\x60{3,}[^\n]*\n\s*)?\{/.test(raw)) return null;
  }
  const text = speech(data?.text ?? raw, maxReplyChars);
  if (!text) return null;
  return { text, action: LIGHT_CHAT_ACTIONS.includes(data?.action) ? data.action : 'nod_react' };
}

export function selectLightChatGear(companion) {
  const explicit = companion.gears.find(gear => gear.id === companion.worldChatProfileId);
  if (explicit) return { gear: explicit.model?.trim() ? explicit : undefined, automatic: false };
  let best;
  let bestRank = 0;
  for (const gear of companion.gears) {
    if (!gear.model?.trim()) continue;
    const rank = Math.max(lightModelRank(gear.model), lightModelRank(gear.name));
    if (!best || rank > bestRank) {
      best = gear;
      bestRank = rank;
    }
  }
  return { gear: best, automatic: true };
}

export function createWorldLightChat({ store, workflows, intimacy, inference, timeoutMs = defaultTimeoutMs }) {
  const memory = new Map();
  const pending = new Map();
  let closing = false;

  function remember(key, turns, turn) {
    memory.delete(key);
    memory.set(key, [...turns, turn].slice(-maxTurns));
    if (memory.size > maxThreads) memory.delete(memory.keys().next().value);
  }

  function getTurns(key) {
    const now = Date.now();
    for (const [thread, turns] of memory) if (now - turns.at(-1).at > memoryAgeMs) memory.delete(thread);
    return memory.get(key)?.filter(turn => now - turn.at <= memoryAgeMs) || [];
  }

  async function run(input, parentSignal) {
    if (closing || parentSignal?.aborted) return null;
    const { clientSessionId = 'legacy', roleId, weather, timeOfDay, language, clientEventId = randomUUID() } = input || {};
    const text = inline(input?.text, maxUserChars);
    if (!idPattern.test(typeof clientSessionId === 'string' ? clientSessionId : '') ||
        !idPattern.test(typeof roleId === 'string' ? roleId : '') ||
        !idPattern.test(typeof clientEventId === 'string' ? clientEventId : '') || !text) {
      throw fail('小星球轻聊参数无效');
    }
    const companion = workflows.companion(roleId);
    intimacy.requireSceneCompanion(roleId);
    if (!companion) return null;

    const thread = clientSessionId + ':' + roleId;
    const replay = turns => {
      const prior = turns.find(turn => turn.id === clientEventId);
      if (prior && prior.text !== text) throw fail('轻聊请求已绑定其他内容', 409);
      return prior?.response;
    };
    let turns = getTurns(thread);
    const previous = replay(turns);
    if (previous) return previous;
    const inflight = pending.get(roleId);
    if (inflight?.thread === thread && inflight.id === clientEventId) {
      if (inflight.text !== text) throw fail('轻聊请求已绑定其他内容', 409);
      await inflight.finished;
      return run(input, parentSignal);
    }
    const personality = resolvePersonality(companion.bondPack, stableCompanionIdentity(companion));
    const local = reason => ({
      ...localLightChat({ text, personality, language, busy: reason === 'busy',
        recent: getTurns(thread).map(turn => turn.response.text) }),
      source: 'local', reason
    });
    const available = () => intimacy.sceneHasCompanion(roleId) && !!intimacy.activeCompanion(roleId);
    const busy = () => intimacy.busyCompanionIds().includes(roleId);
    const { gear, automatic } = selectLightChatGear(companion);
    const invitation = local('invitation');
    let response;
    if (busy() || inflight || pending.size >= 16) response = local('busy');
    else if (invitation.action === 'go_to_sofa') response = invitation;
    else if (!gear || !inference.supports(gear.provider)) response = local('unsupported');
    else {
      const { level, stageName, callUser } = intimacy.summary(roleId);
      const userName = store ? getCustomUserName(store) : '';
      const prompt = JSON.stringify({
        name: companion.name,
        personality: PERSONALITY_META[personality].name,
        bond: { level, stageName, callUser: userName || speech(callUser, 24) },
        weather: WEATHERS.includes(weather) ? weather : 'clear',
        timeOfDay: PHASES.includes(timeOfDay) ? timeOfDay : 'day',
        recent: turns.map(turn => [turn.text, turn.response.text]),
        text
      });
      const controller = new AbortController();
      const cancellation = Promise.withResolvers();
      const finished = Promise.withResolvers();
      const stop = (reason = 'cancelled') => {
        if (controller.signal.aborted) return;
        cancellation.resolve({ reason });
        controller.abort(reason);
      };
      const disconnected = () => stop('cancelled');
      const deadline = performance.now() + timeoutMs;
      const timer = setTimeout(() => stop('timeout'), timeoutMs);
      const watch = setInterval(() => {
        if (!available()) stop('unavailable');
        else if (busy()) stop('busy');
      }, 150);
      parentSignal?.addEventListener('abort', disconnected, { once: true });
      pending.set(roleId, { thread, id: clientEventId, text, cancel: stop, finished: finished.promise });
      try {
        const result = await Promise.race([cancellation.promise, Promise.resolve().then(() => inference.run({
          provider: gear.provider, model: gear.model || '', service: gear.service || '', effort: companion.worldChatEffort || '',
          automatic, systemPrompt: userName ? systemPrompt + '称呼玩家时优先使用 bond.callUser 中的昵称。' : systemPrompt,
          prompt, signal: controller.signal
        })).then(reply => ({ reply }), () => ({ reason: 'unavailable' }))]);
        const { reply } = result;
        const parsed = parseLightChatReply(reply?.text);
        if (closing || parentSignal?.aborted || result.reason === 'cancelled') return null;
        if (!available()) return local('unavailable');
        if (busy()) response = local('busy');
        else if (result.reason === 'timeout' || performance.now() >= deadline) {
          stop('timeout');
          response = local('timeout');
        } else if (parsed) {
          if (lightChatGentleOnly(text)) parsed.action = 'nod_react';
          response = { ...parsed, source: 'model', provider: gear.provider, model: reply.model,
            profileId: gear.id, effort: reply.effort || '' };
        } else response = local(result.reason || 'unavailable');
      } finally {
        clearTimeout(timer);
        clearInterval(watch);
        parentSignal?.removeEventListener('abort', disconnected);
        pending.delete(roleId);
        finished.resolve();
      }
    }

    if (closing || parentSignal?.aborted) return null;
    turns = getTurns(thread);
    const settled = replay(turns);
    if (settled) return settled;
    const receiptId = 'lc_' + createHash('sha256').update(thread + ':' + clientEventId).digest('hex');
    const receipt = intimacy.interact({ companionId: roleId, action: 'light_chat',
      clientEventId: receiptId }, { lightChat: true });
    response.receipt = receipt;
    remember(thread, turns, { id: clientEventId, text, response, at: Date.now() });
    return response;
  }

  return {
    run,
    onBusy(ids) {
      for (const id of ids) pending.get(id)?.cancel('busy');
    },
    close() {
      closing = true;
      for (const { cancel } of pending.values()) cancel();
      memory.clear();
    }
  };
}
