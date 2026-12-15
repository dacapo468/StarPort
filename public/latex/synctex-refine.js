// SyncTeX locates a neighborhood. TeX may tag a whole macro argument or display with one line.
const generated = new Set('ref eqref pageref autoref cref Cref vref nameref subref cite citep citet autocite onlinecite citenum textcite parencite citeauthor citeyear'.split(' '));
const hidden = new Set([...generated, ...'label nocite begin end hspace vspace phantom hphantom vphantom color bibliography bibliographystyle index includegraphics'.split(' ')]);
const metadata = new Map(Object.entries({ textcolor: 1, colorbox: 1, fcolorbox: 2, href: 1 }));
const accents = new Set(["'", '"', '`', '^', '~', '=', '.', 'c', 'v', 'u', 'H', 'r', 'k', 'b', 'd', 't']);
const spacing = new Set(['\\', ',', ';', ':', ' ', 'quad', 'qquad', 'enspace', 'thinspace', 'par']);
const escaped = new Set(['%', '$', '#', '&', '_', '{', '}', '|']);
const symbols = new Map(Object.entries({
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', vartheta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
  pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ',
  psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', pm: '±', mp: '∓', div: '÷', le: '≤', leq: '≤', ge: '≥', geq: '≥',
  neq: '≠', ne: '≠', approx: '≈', sim: '∼', equiv: '≡', in: '∈', notin: '∉', to: '→',
  rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐',
  Leftrightarrow: '⇔', mapsto: '↦', infty: '∞', partial: '∂', nabla: '∇',
  sum: '∑', prod: '∏', int: '∫', i: 'i', j: 'j', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', ss: 'ß', o: 'o', O: 'O'
}));
const gap = '\x01';
const formula = '\x02';
const mathEnvs = /^(align(?:ed)?|gather(?:ed)?|multline|split|equation)\*?$/;
const boundary = /^\s*\\(?:(?:begin|end)\s*\{document\}|(?:part|chapter|section|subsection|subsubsection)\b)/;
const cjk = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]`;
const letter = '(?:(?!' + cjk + ')[\\p{L}\\p{N}])';
const tokenPattern = new RegExp(cjk + '|' + letter + '+(?:-' + letter + '+)*|[=+×·±∓÷<>≤≥≠≈∼≡∈∉→←↔⇒⇐⇔↦∞∂∇∑∏∫%$#&\\x01\\x02-]', 'gu');

// All offsets are UTF-16, including characters expanded by normalization.
function projection() {
  let text = '';
  const from = [], to = [];
  return {
    add(value, start, end = start + value.length) {
      const clean = value.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '')
        .replace(/[‐‑−]/g, '-').replace(/[ϵϑϕ]/g, ch => ({ ϵ: 'ε', ϑ: 'θ', ϕ: 'φ' })[ch]);
      text += clean;
      for (let n = 0; n < clean.length; n++) { from.push(start); to.push(end); }
    },
    tokens() {
      return Array.from(text.matchAll(tokenPattern), match => {
        const raw = match[0], start = match.index;
        return { value: raw.replace(/(?<=[\p{L}\p{N}])-(?=\p{L})/gu, '').toLowerCase(),
          from: from[start], to: to[start + raw.length - 1] };
      });
    }
  };
}

function pdfTokens(text) {
  const out = projection();
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    // A break inside a printed word may carry either a discretionary or a real hyphen.
    const continuation = /[-‐‑\u00ad]/.test(ch) && /[\p{L}\p{N}]$/u.test(text.slice(Math.max(0, i - 2), i))
      && /^[ \t]*\r?\n[ \t]*(?=\p{L})/u.exec(text.slice(i + 1));
    if (continuation) { i += 1 + continuation[0].length; continue; }
    if (ch !== '\u00ad') out.add(ch, i);
    i += ch.length;
  }
  return out.tokens();
}

// Braces protect brackets inside optional arguments.
function argument(text, start, open, close, limit = text.length) {
  while (start < limit && /\s/.test(text[start] || '')) start++;
  if (text[start] !== open) return null;
  let depth = 1, braces = 0;
  for (let i = start + 1; i < limit; i++) {
    const ch = text[i];
    if (ch === '\\') i++;
    else if (ch === '%') {
      const eol = text.indexOf('\n', i + 1);
      i = eol < 0 ? text.length : eol;
    } else if (open === '[' && ch === '{') braces++;
    else if (open === '[' && ch === '}') braces--;
    else if (!braces && ch === open) depth++;
    else if (!braces && ch === close && --depth === 0) return { start, end: i + 1 };
  }
  return limit === text.length ? { start, end: limit } : null;
}

function sourceTokens(text) {
  const out = projection(), deferred = new Map(), groups = [], blocks = [], captions = [], environments = [], splitAfter = new Set();
  let math = false, mathDepth = 0;
  const brace = i => argument(text, i, '{', '}');
  function options(i, limit) {
    let option;
    while ((option = argument(text, i, '[', ']', limit))) i = option.end;
    return i;
  }
  const control = /[a-zA-Z]+|[\s\S]/y;
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i)), start = i;
    i += ch.length;
    if (deferred.has(start)) { i = deferred.get(start); continue; }
    if (ch === '%') {
      const eol = text.indexOf('\n', i);
      i = eol < 0 ? text.length : eol + 1;
    } else if (ch === '\\') {
      control.lastIndex = i;
      const command = control.exec(text)?.[0];
      if (!command) break;
      i += command.length;
      const end = i;
      if (text[i] === '*' && /^[a-zA-Z]/.test(command)) i++;
      if (hidden.has(command)) {
        const arg = brace(options(i));
        if (arg) {
          i = arg.end;
          if (command === 'begin' || command === 'end') {
            const env = text.slice(arg.start + 1, arg.end - 1);
            if (command === 'begin') {
              if (!/^(?:theorem|lemma|proposition|corollary|definition|remark|example|proof)\*?$/.test(env)) i = options(i);
              environments.push({ env, start });
              if (mathEnvs.test(env)) mathDepth++;
            } else if (environments.at(-1)?.env === env) {
              blocks.push({ start: environments.pop().start, end: i });
              if (mathEnvs.test(env)) mathDepth--;
            }
          }
        }
        if (generated.has(command)) out.add(gap, start, i);
        else if (command === 'begin' || command === 'end' || command === 'hspace' || command === 'vspace') out.add(' ', start, i);
      } else if (/^(newcommand|renewcommand|providecommand|DeclareRobustCommand)$/.test(command)) {
        const name = brace(i);
        const bare = !name && /^\s*\\[a-zA-Z]+/.exec(text.slice(i));
        i = brace(options(name?.end ?? i + (bare?.[0].length ?? 0)))?.end ?? i;
      } else if (/^(?:g|e|x)?def$/.test(command)) {
        const name = /^[^{\n]*/.exec(text.slice(i))[0];
        i = brace(i + name.length)?.end ?? i;
      } else if (command === 'caption' || command === 'subcaption') {
        i = options(i);
        const body = brace(i);
        if (body) captions.push({ from: start, body: body.start + 1, end: body.end });
      } else if (metadata.has(command)) {
        i = options(i);
        for (let n = 0; n < metadata.get(command); n++) i = brace(i)?.end ?? i;
      } else if (command === 'texorpdfstring') {
        const visible = brace(i), invisible = visible && brace(visible.end);
        if (invisible) deferred.set(visible.end, invisible.end);
      } else if (/^(?:[dtc]?frac|[dt]?binom)$/.test(command)) {
        if (command === 'cfrac') i = options(i);
        const first = /^\s*\{/.exec(text.slice(i));
        if (first) splitAfter.add(i + first[0].length - 1);
      } else if (symbols.has(command)) {
        out.add(symbols.get(command), start, end);
        while (/\s/.test(text[i] || '')) i++;
      } else if (escaped.has(command)) {
        out.add(command, start, end);
      } else if (spacing.has(command) || command === 'footnote' || command === 'footnotetext') {
        out.add(' ', start, end);
        if (command === '\\') {
          if (text[i] === '*') i++;
          i = argument(text, i, '[', ']')?.end ?? i;
        } else if (!spacing.has(command)) i = options(i);
      } else if (accents.has(command) && ((!math && !mathDepth) || text[i] === '{')) {
        while (/\s/.test(text[i] || '')) i++;
      } else if (command.length === 1 && '()[]'.includes(command)) {
        math = command === '(' || command === '[';
        out.add(formula, start, end);
      } else if (!/^(?:[!-]|left|right|nonumber|notag|[bB]igg?[lrm]?)$/.test(command)) {
        // A generic command can have an optional argument before its body. With
        // no braced body, leave literal brackets in the text.
        const after = options(i, Math.min(text.length, i + 512));
        if (after !== i && /^\s*\{/.test(text.slice(after))) i = after;
      }
    } else if (ch === '{') {
      groups.push(start);
    } else if (ch === '}') {
      if (groups.length) {
        const open = groups.pop();
        blocks.push({ start: open, end: i });
        if (splitAfter.delete(open)) out.add(' ', start, i);
      }
    } else if (ch === '$') {
      math = !math;
      if (text[i] === '$') i++;
      out.add(formula, start, i);
    } else if ('_^&'.includes(ch)) {
      out.add(' ', start, i);
    } else if (text.startsWith('--', start)) {
      i += text[start + 2] === '-' ? 2 : 1;
      out.add('—', start, i);
    } else if (text.startsWith("''", start) || text.startsWith('``', start)) {
      i++;
      out.add('"', start, i);
    } else {
      out.add(ch === '~' ? ' ' : ch, start, i);
    }
  }
  return { tokens: out.tokens(), blocks, captions };
}

function resumePdf(pdf, start, step, value, limit) {
  if (value === undefined) return -1;
  for (let skip = 0; skip <= limit; skip++) {
    if (pdf[start + skip * step]?.value === value) return skip;
  }
  return -1;
}

function sideScore(source, s, pdf, p, step) {
  let score = 0, matches = 0;
  for (let n = 0; n < 10; n++, s += step, p += step) {
    if (!source[s] || !pdf[p]) break;
    if (source[s].value === formula) {
      const next = s + step;
      if (source[next]?.value === pdf[p].value) {
        s = next;
      } else {
        // A small inline formula may extract in a different order or split one TeX token.
        let close = next, count = 0;
        while (source[close] && source[close].value !== formula && count++ < 16) close += step;
        if (source[close]?.value !== formula) break;
        s = close + step;
        const skip = resumePdf(pdf, p, step, source[s]?.value, 10);
        if (skip < 0) break;
        p += skip * step;
      }
    } else if (source[s].value === gap) {
      // Generated numbers and citations can introduce tokens absent from source.
      while (source[s]?.value === gap) s += step;
      const skip = resumePdf(pdf, p, step, source[s]?.value, 12);
      if (skip < 0) break;
      p += skip * step;
    }
    if (source[s]?.value !== pdf[p]?.value) {
      // Font substitution and expanded macros can insert or replace a short
      // run. Resume only at two consecutive matching tokens.
      let resume;
      for (let a = 0; a <= 2 && !resume; a++) for (let b = 0; b <= 3; b++) {
        const si = s + a * step, pi = p + b * step;
        if (source[si] && source[si].value === pdf[pi]?.value &&
            source[si + step] && source[si + step].value === pdf[pi + step]?.value) {
          resume = [si, pi, a + b];
          break;
        }
      }
      if (!resume) break;
      const skipped = resume[2];
      [s, p] = resume;
      score -= skipped * 0.35;
      n += skipped;
      if (n >= 10) break;
    }
    matches++;
    score += (1 + Math.min(6, source[s].value.length) / 5) * (1 - n * 0.08);
  }
  return { score, matches };
}

export function refineSyncTex(sourceText, syncLine, context) {
  const fallback = { line: syncLine, refined: false };
  if (typeof sourceText !== 'string' || !sourceText || !Number.isSafeInteger(syncLine) || syncLine < 1
    || typeof context?.text !== 'string' || context.text.length > 512
    || !Number.isSafeInteger(context.offset) || context.offset < 0 || context.offset >= context.text.length) return fallback;
  const pdf = pdfTokens(context.text);
  const at = pdf.findIndex(token => token.from <= context.offset && context.offset < token.to);
  if (!pdf.length) return fallback;
  const lines = sourceText.split(/\r\n?|\n/);
  if (syncLine > lines.length + 15) return fallback;
  const center = Math.min(syncLine - 1, lines.length - 1);

  // Find enclosing blocks and nearby paragraphs inside a bounded section of the file.
  let first = center, last = center;
  if (first > 0 && boundary.test(lines[first])) first--;
  let size = lines[center].length;
  while (first > Math.max(0, center - 384) && !boundary.test(lines[first]) && size < 96_000) size += lines[--first].length + 1;
  while (last < Math.min(lines.length - 1, center + 384) && !boundary.test(lines[last + 1]) && size < 96_000) size += lines[++last].length + 1;
  const local = lines.slice(first, last + 1).join('\n');
  if (local.length > 128_000) return fallback;
  const starts = [0];
  for (let i = 0; i < local.length; i++) if (local[i] === '\n') starts.push(i + 1);
  const lineOf = offset => {
    let low = 0, high = starts.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= offset) low = mid; else high = mid;
    }
    return low + first;
  };
  const { tokens, blocks, captions } = sourceTokens(local);
  let left = Math.max(first, center - 15), right = Math.min(last, center + 15);
  while (left > first && lines[left - 1].trim()) left--;
  while (right < last && lines[right + 1].trim()) right++;
  for (const block of blocks) {
    const start = lineOf(block.start), end = lineOf(block.end - 1);
    if (end - start <= 384 && start <= center + 15 && end >= center - 15) {
      left = Math.min(left, start);
      right = Math.max(right, end);
    }
  }

  const paragraphs = [];
  let paragraph = 0;
  for (let line = first; line <= last; line++) {
    paragraphs.push(paragraph);
    if (!lines[line].trim()) paragraph++;
  }
  function rank(index) {
    let best = null, runnerUp = null, occurrences = 0;
    for (let i = 0; i < tokens.length; i++) {
      const candidate = tokens[i];
      if (candidate.value !== pdf[index].value) continue;
      const line = lineOf(candidate.from);
      if (line < left || line > right) continue;
      occurrences++;
      const before = sideScore(tokens, i - 1, pdf, index - 1, -1);
      const after = sideScore(tokens, i + 1, pdf, index + 1, 1);
      const distance = Math.abs(line - center), sameParagraph = paragraphs[line - first] === paragraphs[center - first];
      const result = { line, candidate, score: before.score + after.score, matches: before.matches + after.matches, distance, sameParagraph };
      const outranks = other => !other || result.score > other.score + 0.15
        || (Math.abs(result.score - other.score) <= 0.15 &&
          (sameParagraph === other.sameParagraph ? distance < other.distance : sameParagraph));
      if (outranks(best)) { runnerUp = best; best = result; }
      else if (outranks(runnerUp)) runnerUp = result;
    }
    const tied = !!runnerUp && Math.abs(best.score - runnerUp.score) <= 0.15;
    return { best, runnerUp, occurrences, tied };
  }

  function location({ line, candidate }, side = 0) {
    const targetLine = side < 0 ? lineOf(candidate.to - 1) : line;
    const start = starts[targetLine - first];
    const end = Math.min(candidate.to, start + lines[targetLine].length);
    const column = (side < 0 ? end : candidate.from) - start;
    return { line: targetLine + 1, column, length: side ? 0 : end - candidate.from, refined: true };
  }
  if (at >= 0) {
    const { best, runnerUp, occurrences, tied } = rank(at);
    if (best) {
      if (tied && best.sameParagraph === runnerUp.sameParagraph && best.distance === runnerUp.distance) return fallback;
      const hit = pdf[at].value;
      // A short caption may have only a generated label beside the clicked word.
      if (occurrences === 1 && /[\p{L}\p{N}]/u.test(hit) && captions.some(caption =>
        best.candidate.from >= caption.body && best.candidate.to < caption.end &&
        center >= lineOf(caption.from) - 1 && center <= lineOf(caption.end - 1) + 1)) return location(best);
      if (best.distance > 30 ? best.matches >= 4 :
        best.matches >= 2 || (best.matches === 1 && hit.length >= 4) ||
        (/^\p{L}{7,}$/u.test(hit) && pdf.length === 1 && occurrences === 1 && best.distance <= 15)) return location(best);
    }
  }

  // A punctuation mark or a glyph run with no literal source token can still
  // be located between neighboring words, provided their context is unambiguous.
  let after = at >= 0 ? at + 1 : pdf.findIndex(token => token.from > context.offset);
  if (after < 0) after = pdf.length;
  const before = at >= 0 ? at - 1 : after - 1;
  const neighbors = Array.from({ length: 8 }, (_, i) => i % 2 ? after + (i >> 1) : before - (i >> 1)).flatMap(index => {
    const token = pdf[index];
    if (!token) return [];
    const side = index <= before ? -1 : 1;
    const distance = side < 0 ? context.offset - token.to : token.from - context.offset;
    return at >= 0 || distance <= 3 || (before >= 0 && after < pdf.length && distance <= 28) ? [{ index, side, distance }] : [];
  }).sort((a, b) => a.distance - b.distance);
  let indirect = null;
  for (const anchor of neighbors) {
    if (indirect && anchor.distance > indirect.distance) break;
    const { best, tied } = rank(anchor.index);
    if (!best || tied || best.matches < (best.distance > 30 ? 4 : 2)) continue;
    if (indirect && Math.abs(best.score - indirect.best.score) <= 0.15 && best.line !== indirect.best.line) return fallback;
    if (!indirect || best.score > indirect.best.score + 0.15) indirect = { ...anchor, best };
  }
  return indirect ? location(indirect.best, indirect.side) : fallback;
}

// Match the caret's source token against PDF rows in the SyncTeX neighborhood.
// A row may participate in the context even if its geometry is outside a box.
export function findPdfToken(sourceText, line, column, pages) {
  const lines = sourceText.split(/\r\n?|\n/);
  const active = lines[line - 1];
  if (!active) return null;
  const first = Math.max(0, line - 5);
  const prefix = lines.slice(first, line - 1).map(text => text + '\n').join('').slice(-3000);
  const start = Math.max(0, column - 3000);
  const end = Math.min(active.length, column + 3000);
  const caret = prefix.length + column - start;
  const local = prefix + active.slice(start, end) + '\n' + lines.slice(line, line + 4).join('\n').slice(0, 3000);
  const { tokens } = sourceTokens(local);
  const inLine = token => token.from >= prefix.length && token.from < prefix.length + end - start;
  let inFormula = false;
  const anchors = tokens.flatMap((token, index) => {
    if (token.value === formula) { inFormula = !inFormula; return []; }
    if (!inLine(token) || token.value === gap) return [];
    const direct = token.from <= caret && (caret < token.to || (column === active.length && caret === token.to));
    if (!direct && !/[\p{L}\p{N}]/u.test(token.value)) return [];
    return [{ index, direct, inFormula, distance: Math.max(token.from - caret, caret - token.to, 0) }];
  }).sort((a, b) => Number(b.direct) - Number(a.direct) || Number(a.inFormula) - Number(b.inFormula) ||
    a.distance - b.distance).slice(0, 12);
  if (!anchors.length) return null;

  const occurrences = new Map(anchors.map(({ index }) => [tokens[index].value, []]));
  for (const { page, rows } of pages) {
    let text = '';
    const offsets = rows.map(row => {
      const offset = text.length;
      text += row.text + '\n';
      return offset;
    });
    const pdf = pdfTokens(text);
    let r = 0;
    for (let p = 0; p < pdf.length; p++) {
      const token = pdf[p];
      while (r + 1 < rows.length && offsets[r + 1] <= token.from) r++;
      occurrences.get(token.value)?.push({ page, row: rows[r], offset: offsets[r], pdf, p });
    }
  }

  let ambiguousCaret = false;
  for (const { index, direct } of anchors) {
    const value = tokens[index].value;
    const candidates = occurrences.get(value);
    // A repeated phrase remains ambiguous unless a nearby distinct word can
    // identify a location. Offset in the PDF stream is insufficient evidence.
    if (ambiguousCaret && !direct && candidates.length !== 1) continue;
    let inside = null, outside = null;
    for (const { page, row, offset, pdf, p } of candidates) {
      const before = sideScore(tokens, index - 1, pdf, p - 1, -1);
      const after = sideScore(tokens, index + 1, pdf, p + 1, 1);
      const matches = before.matches + after.matches;
      const score = before.score + after.score;
      if (row.eligible ? matches < (direct ? (value.length >= 4 ? 0 : 1) : 2) : matches < 4 || score < 4) continue;
      const hit = { page, row, from: pdf[p].from - offset,
        to: Math.min(pdf[p].to - offset, row.text.length), score, matches, tied: false };
      const previous = row.eligible ? inside : outside;
      const best = !previous || score > previous.score ? hit : previous;
      if (previous && Math.abs(score - previous.score) <= 0.35) best.tied = true;
      if (row.eligible) inside = best;
      else outside = best;
    }
    // Geometry breaks a close tie. A match across the box or page boundary
    // needs enough additional context to move the jump away from SyncTeX.
    const best = outside && (!inside || (!outside.tied && outside.score > inside.score + 0.35)) ? outside : inside;
    if (best && !best.tied) return best;
    if (best?.tied && direct) ambiguousCaret = true;
  }
  return null;
}
