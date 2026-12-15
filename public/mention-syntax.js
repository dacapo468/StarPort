'use strict';

// Shared by the workbench and the server. Offsets are UTF-16 indices, like textarea selections.
(() => {
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const letters = /[\p{L}\p{M}\p{N}]/u;
  // Scripts may change at a hyphen or dot. A direct transition, e.g. 看paper,
  // belongs to the task text. Encoded IDN labels retain their reserved xn-- prefix.
  const nonCjk = '(?:(?!' + cjk.source + ')' + letters.source + ')';
  const segment = '(?:' + cjk.source + '+|' + nonCjk + '+)';
  const punycode = /[xX][nN]--[A-Za-z0-9](?:[A-Za-z0-9-]{0,57}[A-Za-z0-9])?/;
  const label = '(?:' + punycode.source + '|' + segment + '(?:-' + segment + ')*)';
  const domain = new RegExp(label + '(?:\\.' + label + ')+(?!' + letters.source + '|-)', 'uy');
  function domainEnd(source, at) {
    const start = at + 1;
    if (source[at] !== '@') return start;
    domain.lastIndex = start;
    return domain.test(source) ? domain.lastIndex : start;
  }

  function mentionStart(source, i) {
    if (source[i] !== '@' && source[i] !== '＠') return false;
    if (i === 0) return true;
    const before = source[i - 1];
    // Chinese prose can touch a mention. Latin/non-CJK identifiers and quoted mailbox local
    // parts require a separator. A surrogate pair may be a supplementary-plane letter.
    const prev = /[\uDC00-\uDFFF]/.test(before) && i > 1 ? source.slice(i - 2, i) : before;
    if (cjk.test(prev))
      return domainEnd(source, i) === i + 1;
    return !/[\p{L}\p{N}\p{M}_+."-]/u.test(prev);
  }

  function scan(source, members, refs = []) {
    const names = members.filter(c => c?.name).sort((a,b) => b.name.length - a.name.length);
    const hits = [];
    const byStart = new Map();
    const invalid = '点名已失效，请从候选列表重新选择伙伴';
    if (!Array.isArray(refs) || refs.length > source.length / 2) return {hits, error:invalid};
    for (const ref of refs) {
      if (!ref || !Number.isInteger(ref.start) || !Number.isInteger(ref.end) ||
          ref.start < 0 || ref.end > source.length || ref.end <= ref.start || byStart.has(ref.start)) return {hits, error:invalid};
      byStart.set(ref.start, ref);
    }
    let error = '';
    for (let i = 0; i < source.length; i++) {
      if (!mentionStart(source, i)) continue;
      const first = names.find(c => source.startsWith(c.name, i + 1));
      if (!first) continue;
      const end = i + 1 + first.name.length;
      if (domainEnd(source, i) > end) continue;
      const matches = names.filter(c => c.name === first.name);
      const ref = byStart.get(i);
      const target = ref ? matches.find(c => c.id === ref.companionId && end === ref.end) : matches.length === 1 ? first : null;
      if (target) hits.push({companion:target, start:i, end});
      else error = ref ? invalid : '有同名伙伴，请从候选列表选择要点名的伙伴';
      byStart.delete(i);
      i = end - 1;
    }
    return {hits, error:byStart.size ? invalid : error};
  }

  // Older drafts can still contain this alias and its saved ID.
  const legacyName = '主模型';
  function scanWithCurrent(source, members, refs, current, fallback) {
    const candidates = current ? [...members.filter(c => c.id !== current.id), { ...current, main:true }] : members;
    const alias = !candidates.some(c => c.name === legacyName);
    const receiver = current ? { ...current, main:true } : fallback;
    const result = scan(source, alias ? [...candidates, { ...fallback, name:legacyName }] : candidates, refs);
    for (const hit of result.hits) if (alias && hit.companion.id === fallback.id) hit.companion = receiver;
    return result;
  }

  globalThis.StarportMentionSyntax = Object.freeze({ mentionStart, scan, scanWithCurrent });
})();
