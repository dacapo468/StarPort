const tokenCount = value => Number.isSafeInteger(value) && value >= 0;
const reported = (usage, key) => Object.hasOwn(usage, key);
const field = (usage, ...keys) => {
  const key = keys.find(key => reported(usage, key));
  return key === undefined ? 0 : usage[key];
};
const running = row => row.status === 'running' || row.status === 'pending';

function metrics(input, read, write, hasCacheWrite, basis) {
  if (![input, read, write].every(tokenCount)) return null;
  const total = input + read + write;
  if (!tokenCount(total) || !total) return null;
  return {
    percent: read / total * 100, cacheReadTokens: read, cacheWriteTokens: write,
    uncachedInputTokens: input, totalInputTokens: total, hasCacheWrite, basis
  };
}

function included(total, read, write, basis) {
  if (![total, read, write].every(tokenCount) || read > total) return null;
  // Some Codex versions expose a write counter that does not fit inside input.
  const countedWrite = write <= total - read ? write : 0;
  return metrics(total - read - countedWrite, read, countedWrite, countedWrite > 0, basis);
}

function codex(usage, basis) {
  if (!usage || !reported(usage, 'cachedInputTokens')) return null;
  return included(usage.inputTokens, usage.cachedInputTokens, field(usage, 'cacheWriteInputTokens'), basis);
}

export function normalizePromptCache(provider, usage) {
  if (!usage || typeof usage !== 'object') return null;
  if (reported(usage, 'cachedReadTokens') || reported(usage, 'cachedWriteTokens')) {
    const write = usage.cachedWriteTokens ?? 0;
    return metrics(usage.inputTokens, usage.cachedReadTokens ?? 0, write, write > 0, 'acp-turn');
  }
  if (provider === 'codex') return codex(usage.total ?? usage.last, usage.total ? 'codex-total' : 'codex-last');
  if (provider === 'antigravity') {
    const read = ['cache_read_tokens', 'cache_read_input_tokens', 'cached_content_token_count'];
    const write = ['cache_write_tokens', 'cache_creation_input_tokens'];
    if (![...read, ...write].some(key => reported(usage, key))) return null;
    const cached = field(usage, ...read);
    if (usage.input_tokens === 0 && cached === 0) return null;
    const written = field(usage, ...write);
    return metrics(usage.input_tokens, cached, written, written > 0, 'antigravity-total');
  }
  if (provider === 'claude' || reported(usage, 'cache_read_input_tokens') || reported(usage, 'cache_creation_input_tokens')) {
    if (!reported(usage, 'cache_read_input_tokens') && !reported(usage, 'cache_creation_input_tokens')) return null;
    return metrics(usage.input_tokens, field(usage, 'cache_read_input_tokens'), field(usage, 'cache_creation_input_tokens'), true, 'anthropic');
  }
  if (reported(usage, 'cacheReadTokens')) {
    const write = field(usage, 'cacheWriteTokens');
    return metrics(usage.inputTokens, usage.cacheReadTokens, write, write > 0, 'additive');
  }
  if (reported(usage, 'prompt_cache_hit_tokens')) {
    const read = usage.prompt_cache_hit_tokens;
    return reported(usage, 'prompt_cache_miss_tokens')
      ? metrics(usage.prompt_cache_miss_tokens, read, 0, false, 'additive')
      : included(usage.prompt_tokens, read, 0, 'included');
  }
  for (const [details, total] of [[usage.prompt_tokens_details, usage.prompt_tokens], [usage.input_tokens_details, usage.input_tokens]]) {
    if (details && reported(details, 'cached_tokens')) return included(total, details.cached_tokens, 0, 'included');
  }
  if (reported(usage, 'cachedContentTokenCount') || reported(usage, 'cached_content_token_count'))
    return included(usage.promptTokenCount ?? usage.prompt_token_count ?? usage.prompt_tokens ?? usage.input_tokens,
      field(usage, 'cachedContentTokenCount', 'cached_content_token_count'), 0, 'included');
  return null;
}

function difference(current, previous, basis) {
  return metrics(current.uncachedInputTokens - previous.uncachedInputTokens,
    current.cacheReadTokens - previous.cacheReadTokens, current.cacheWriteTokens - previous.cacheWriteTokens,
    current.cacheWriteTokens > previous.cacheWriteTokens, basis);
}

function turnMetrics(row, sessions) {
  const { provider, usage, sessionId } = row;
  if (provider === 'antigravity' && usage?.scope === 'acp-turn') return normalizePromptCache(provider, usage);
  if (provider !== 'codex' && provider !== 'antigravity') return normalizePromptCache(provider, usage);
  const key = sessionId ? JSON.stringify([provider, sessionId]) : null;
  const previous = key && sessions.get(key);
  const current = provider === 'codex' ? codex(usage?.total, 'codex-total') : normalizePromptCache(provider, usage);
  if (provider === 'codex') {
    const last = () => codex(usage?.last, 'codex-last');
    // An unfinished turn with no report leaves the last measured session baseline intact.
    if (previous?.current && !usage && row.status !== 'complete') return null;
    if (key) sessions.set(key, { current });
    // A present but inconsistent report must never be turned into a hit rate.
    if (usage?.total && reported(usage.total, 'cachedInputTokens') && !current) {
      const { inputTokens, cachedInputTokens } = usage.total;
      if (inputTokens !== 0 || cachedInputTokens !== 0 || field(usage.total, 'cacheWriteInputTokens') !== 0) return null;
    }
    if (!current || !key || previous && !previous.current) return last();
    if (!previous) return current;
    const prior = previous.current;
    const delta = difference(current, prior, 'codex-delta');
    if (delta || (current.totalInputTokens === prior.totalInputTokens &&
      current.cacheReadTokens === prior.cacheReadTokens && current.cacheWriteTokens === prior.cacheWriteTokens)) return delta;
    return last();
  }
  // Failed Antigravity calls can report zeroes between two cumulative samples.
  if (!current) return null;
  if (key) sessions.set(key, { current });
  if (!previous) return current;
  const prior = previous.current;
  if (current.uncachedInputTokens < prior.uncachedInputTokens ||
      current.cacheReadTokens < prior.cacheReadTokens || current.cacheWriteTokens < prior.cacheWriteTokens) return current;
  return difference(current, prior, 'antigravity-delta');
}

function noteFor(row, prev, previousAssistant) {
  const prevPercent = prev?.latest.percent ?? null;
  const drop = prevPercent === null ? 0 : prevPercent - row.latest.percent;
  if (row.latest.percent >= 50 && drop < 25) return null;
  const knownModels = row.model && prev?.model;
  const modelMatches = !knownModels || row.model === prev.model;
  const usesSessions = !['deepseek', 'ollama'].includes(row.provider);
  const knownSessions = row.sessionId && prev?.sessionId;
  const sameSession = !usesSessions || knownSessions && row.sessionId === prev.sessionId;
  const gap = prev ? Date.parse(row.created) - Date.parse(prev.created) : NaN;
  const code = !prev && row.latest.percent < 50 ? 'first-turn' :
    previousAssistant?.provider && previousAssistant.provider !== row.provider ? 'provider-switched' :
    row.compacted ? 'compacted' :
    !modelMatches ? 'model-changed' :
    usesSessions && (knownSessions && !sameSession || row.hasContextPack) ? 'session-reset' :
    modelMatches && sameSession && gap >= 300000 ? 'idle-gap' :
    modelMatches && sameSession && gap >= 0 && gap < 300000 && drop >= 25 && row.latest.percent < 60 ? 'prefix-changed' : null;
  return code ? { code, prevPercent } : null;
}

// The complete chat determines session baselines, even when the caller renders a single page.
export function computeChatPromptCache(rows, currentProvider) {
  const sessions = new Map(), byMessageId = new Map();
  let previousAssistant, previousValid, latest, dropNote = null;
  let turns = 0, input = 0, read = 0, write = 0, hasCacheWrite = false;
  for (const row of rows) {
    if (row.isWorkflow) continue;
    const cache = turnMetrics(row, sessions);
    if (cache) {
      if (!running(row)) byMessageId.set(row.id, cache);
      if (row.provider === currentProvider) {
        latest = { messageId: row.id, ...cache, model: row.model ?? null };
        const current = { ...row, latest };
        dropNote = noteFor(current, previousValid, previousAssistant);
        previousValid = current;
        turns++;
        input += cache.uncachedInputTokens;
        read += cache.cacheReadTokens;
        write += cache.cacheWriteTokens;
        hasCacheWrite ||= cache.hasCacheWrite;
      }
    }
    previousAssistant = row;
  }
  const sum = metrics(input, read, write, hasCacheWrite);
  if (!sum || !latest) return { byMessageId, summary: null };
  const { basis, ...cumulative } = sum;
  return { byMessageId, summary: { provider: currentProvider, turns, latest, cumulative: { ...cumulative, turns }, dropNote } };
}
