'use strict';

globalThis.StarportPromptCache = (() => {
  const valid = value => Number.isFinite(value) && value >= 0 && value <= 100;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const locale = () => globalThis.StarportI18n?.locale;
  const t = (text, values) => globalThis.StarportI18n.t(text, values);

  function formatPercent(percent, precision = 'compact') {
    const edge = (percent > 0 && percent < 1) || (percent > 99 && percent < 100);
    const rounded = edge ? Math.min(99.9, Math.max(0.1, Math.round(percent * 10) / 10)) : percent;
    return rounded.toLocaleString(locale(), {
      minimumFractionDigits: precision === 'detail' || (precision === 'compact' && edge) ? 1 : 0,
      maximumFractionDigits: precision !== 'compact' || edge ? 1 : 0
    }) + '%';
  }

  // An older server may still serve this page. Only read per-turn reports whose
  // input semantics are known. Session totals require the server's full history.
  function legacy({ provider, details }) {
    const usage = details?.usage;
    if (!usage || typeof usage !== 'object') return null;
    let input, read, write = 0, hasCacheWrite = false;
    const optional = key => Object.hasOwn(usage, key) ? usage[key] : 0;
    if (provider === 'claude' &&
        (Object.hasOwn(usage, 'cache_read_input_tokens') || Object.hasOwn(usage, 'cache_creation_input_tokens'))) {
      input = usage.input_tokens;
      read = optional('cache_read_input_tokens');
      write = optional('cache_creation_input_tokens');
      hasCacheWrite = true;
    } else if (provider === 'deepseek' && Object.hasOwn(usage, 'cacheReadTokens')) {
      input = usage.inputTokens;
      read = usage.cacheReadTokens;
      write = optional('cacheWriteTokens');
      hasCacheWrite = write > 0;
    } else if (provider === 'deepseek' && Object.hasOwn(usage, 'prompt_cache_hit_tokens')) {
      read = usage.prompt_cache_hit_tokens;
      input = Object.hasOwn(usage, 'prompt_cache_miss_tokens') ? usage.prompt_cache_miss_tokens
        : count(usage.prompt_tokens) && count(read) ? usage.prompt_tokens - read : null;
    } else return null;
    if (![input, read, write].every(count)) return null;
    const total = input + read + write;
    return total > 0 && count(total) ? {
      percent: read / total * 100, cacheReadTokens: read, cacheWriteTokens: write,
      uncachedInputTokens: input, totalInputTokens: total, hasCacheWrite
    } : null;
  }

  function stat(cache, el) {
    if (!valid(cache?.percent)) return null;
    const tokens = value => value.toLocaleString(locale()) + (value === 1 ? ' token' : ' tokens');
    const lines = [t('缓存命中：{percent}', { percent: formatPercent(cache.percent, 'detail') })];
    for (const [key, value] of [
      ['缓存读：{tokens}', cache.cacheReadTokens],
      ['缓存写：{tokens}', cache.hasCacheWrite ? cache.cacheWriteTokens : null],
      ['新输入：{tokens}', cache.uncachedInputTokens],
      ['总输入：{tokens}', cache.totalInputTokens]
    ]) if (count(value)) lines.push(t(key, { tokens: tokens(value) }));
    return el('span', {
      class: 'message-cache-stat', tabindex: '0', title: lines.join('\n'), 'aria-label': lines.join(' · '),
      text: t('缓存 {percent}', { percent: formatPercent(cache.percent) })
    });
  }

  return { valid, formatPercent, legacy, stat };
})();
