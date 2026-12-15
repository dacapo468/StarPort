const hyphen = /[-\u2010-\u2015]/;
const wordChar = /[\p{L}\p{N}]/u;

function mapped(spans) {
  const source = [];
  spans.forEach((text, index) => {
    if (index) source.push({ value: '\n', index: -1 });
    let start = 0;
    for (const value of String(text ?? '')) {
      source.push({ value, index, start, end: start + value.length });
      start += value.length;
    }
  });
  const chars = [], positions = [];
  for (let i = 0; i < source.length; i++) {
    const part = source[i];
    if (part.value === '\u00ad') continue;
    if (hyphen.test(part.value) && wordChar.test(source[i - 1]?.value || '')) {
      let next = i + 1, crossesLine = false;
      while (next < source.length && /\s/.test(source[next].value)) {
        crossesLine ||= source[next].value === '\n';
        next++;
      }
      if (crossesLine && wordChar.test(source[next]?.value || '')) { i = next - 1; continue; }
    }
    const value = part.value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '');
    for (const char of value) {
      if (/['"‘’“”]/.test(char)) continue;
      if (wordChar.test(char)) { chars.push(char); positions.push(part); }
      else if (chars.length && chars.at(-1) !== ' ') { chars.push(' '); positions.push(part); }
    }
  }
  if (chars.at(-1) === ' ') { chars.pop(); positions.pop(); }
  // String offsets and the indexed positions must use the same UTF-16 units.
  return { text: chars.join(''), positions: chars.flatMap((char, i) => Array(char.length).fill(positions[i])) };
}

export const normalizeForMatch = text => mapped([text]).text;

function coverage(haystack, needle) {
  const counts = new Map();
  for (const word of haystack) counts.set(word, (counts.get(word) || 0) + 1);
  let matched = 0;
  for (const word of needle) {
    if (counts.get(word) > 0) {
      counts.set(word, counts.get(word) - 1);
      matched++;
    }
  }
  return matched / Math.max(haystack.length, needle.length);
}

export function findFuzzyMatch(spansTextArray, quoteText) {
  const { text, positions } = mapped(spansTextArray), quote = normalizeForMatch(quoteText);
  if (!quote || !text) return null;
  const result = (start, end, score) => {
    const spans = new Map();
    for (const { index, start: left, end: right } of positions.slice(start, end)) {
      if (index < 0) continue;
      if (spans.has(index)) spans.get(index).end = right;
      else spans.set(index, { index, start: left, end: right });
    }
    if (!spans.size) return null;
    return { matched: true, score, startSpan: spans.keys().next().value, endSpan: [...spans.keys()].at(-1), spans: [...spans.values()] };
  };
  const exact = text.indexOf(quote);
  if (exact >= 0) return result(exact, exact + quote.length, 1);
  if (quote.length >= 12) {
    const joined = text.replace(/ /g, ''), quoted = quote.replace(/ /g, '');
    const start = joined.indexOf(quoted);
    if (start >= 0) {
      const offsets = [...text.matchAll(/[^ ]/g)].map(match => match.index);
      return result(offsets[start], offsets[start + quoted.length - 1] + 1, 0.99);
    }
  }
  const tokens = [...text.matchAll(/\S+/g)], query = quote.split(' ');
  if (query.length >= 4) {
    const anchors = new Set(query.filter(word => word.length > 2));
    let best;
    const leeway = Math.max(1, Math.min(4, Math.floor(query.length / 5)));
    for (let i = 0; i < tokens.length; i++) {
      if (!anchors.has(tokens[i][0])) continue;
      for (let size = query.length - leeway; size <= query.length + leeway; size++) {
        const window = tokens.slice(i, i + size);
        if (window.length < query.length - leeway) continue;
        const score = coverage(window.map(word => word[0]), query);
        if (score >= 0.65 && score > (best?.score ?? 0)) best = {
          score, begin: tokens[i].index, end: window.at(-1).index + window.at(-1)[0].length
        };
      }
    }
    if (best) return result(best.begin, best.end, best.score);
    for (let length = Math.min(query.length - 1, 8); length >= 4; length--) {
      for (let i = 0; i + length <= query.length; i++) {
        const phrase = query.slice(i, i + length).join(' ');
        if (phrase.length < 22) continue;
        const index = text.indexOf(phrase);
        if (index >= 0) return result(index, index + phrase.length, length / query.length);
      }
    }
  }
  return null;
}

export async function findQuotePage(pageCount, readSpans, quote, { pageHint = 1, isCurrent = () => true } = {}) {
  const page = Math.min(pageCount, Math.max(1, Math.floor(Number(pageHint) || 1)));
  const priority = [...new Set([page, page - 1, page + 1, ...Array.from({ length: pageCount }, (_, i) => i + 1)])];
  let best = { page, match: null };
  for (const candidate of priority) {
    if (candidate < 1 || candidate > pageCount) continue;
    if (!isCurrent()) return null;
    const match = findFuzzyMatch(await readSpans(candidate), quote);
    if (!isCurrent()) return null;
    if (match && match.score > (best.match?.score || 0)) best = { page: candidate, match };
    if (best.match?.score >= 0.99) break;
  }
  return best;
}
