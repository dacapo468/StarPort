import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, posix } from 'node:path';
import { buildFolder } from '../latex/build.mjs';
import { inside, resolveInside } from '../latex/project.mjs';
import { extractPdfPages } from './pdf-text.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');
export const normalize = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const doiOf = value => /10\.\d{4,9}\/[^\s"'<>}{]+/i.exec(value || '')?.[0].replace(/[.,;:)]+$/, '').toLowerCase() || '';
export const arxivOf = value => /(?:arxiv:\s*|arxiv\.org\/(?:abs|pdf|e-print)\/|^)((?:\d{4}\.\d{4,5}|[a-z][a-z.-]*\/\d{7})(?:v\d+)?)(?![\w/])/i.exec(value || '')?.[1] || '';
const compact = text => text.replace(/\s+/g, ' ').trim();
const withoutComment = line => line.replace(/(?<!\\)(?:\\\\)*%.*$/, '');
const texText = text => compact(String(text || '').replace(/\\['"^~=.uvHckbrd]\s*\{?([A-Za-z])\}?/g, '$1')
  .replace(/\\(?:textit|textbf|emph|url|textsc|protect)\b\s*/g, '').replace(/\\([&_%#])/g, '$1')
  .replace(/[{}]/g, '').replace(/~/g, ' '));
const names = text => String(text || '').split(/\s+and\s+|;\s*/i).map(name => {
  const [last, first] = name.split(',').map(s => s.trim());
  return texText(first ? first + ' ' + last : last);
}).filter(Boolean);

function enclosed(text, start, end) {
  const open = text[start];
  let depth = 0;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '{') depth++;
    else if (ch === '}' && depth) depth--;
    else if (ch === end && !depth) return i;
    else if (open === '(' && ch === '(') depth++;
    else if (open === '(' && ch === ')' && depth) depth--;
    if (i - start > 500000) break;
  }
  return -1;
}

function parseBib(text, refs) {
  const strings = new Map();
  let position = 0;
  const entries = /@([a-z]+)\s*([{(])/gi;
  for (const match of text.matchAll(entries)) {
    if (match.index < position) continue;
    const open = match.index + match[0].length - 1;
    const end = enclosed(text, open, text[open] === '{' ? '}' : ')');
    if (end < 0) continue;
    position = end + 1;
    const kind = match[1].toLowerCase(), body = text.slice(open + 1, end);
    if (kind === 'comment' || kind === 'preamble') continue;
    const comma = body.indexOf(',');
    if (kind !== 'string' && comma < 0) continue;
    const key = body.slice(0, comma).trim(), fields = new Map();
    let offset = kind === 'string' ? 0 : comma + 1;
    while (offset < body.length) {
      const field = /^[\s,]*([\w-]+)\s*=\s*/.exec(body.slice(offset));
      if (!field) break;
      offset += field[0].length;
      let value = '';
      do {
        while (/\s/.test(body[offset] || '')) offset++;
        const ch = body[offset];
        if (ch === '{' || ch === '"') {
          const close = enclosed(body, offset, ch === '{' ? '}' : '"');
          if (close < 0) { offset = body.length; break; }
          value += body.slice(offset + 1, close);
          offset = close + 1;
        } else {
          const word = /^[^,\s#]+/.exec(body.slice(offset))?.[0];
          if (!word) break;
          value += strings.get(word.toLowerCase()) ?? word;
          offset += word.length;
        }
        while (/\s/.test(body[offset] || '')) offset++;
        if (body[offset] !== '#') break;
        offset++;
      } while (offset < body.length);
      fields.set(field[1].toLowerCase(), value);
    }
    if (kind === 'string') {
      for (const [name, value] of fields) strings.set(name, value);
    } else if (key) {
      const get = field => fields.get(field) || '';
      refs.set(key, { key, title: texText(get('title')), authors: names(get('author')), year: /\b\d{4}\b/.exec(get('year'))?.[0] || '',
        venue: texText(get('journal') || get('booktitle')), doi: doiOf(get('doi') || get('url')), url: texText(get('url')),
        arxivId: arxivOf(get('eprint')) || arxivOf(get('url')), archivePrefix: get('archiveprefix'), eprint: get('eprint') });
    }
  }
}

function referenceText(key, raw) {
  const text = compact(raw), year = /\b(?:18|19|20)\d{2}[a-z]?\b/i.exec(text);
  const quoted = /[“"]([^”"]{5,})[”"]/.exec(text)?.[1];
  const lead = /^(.*?)(?:(?<!\b[A-Z])(?<!\bet al)[.?!]\s+(?=[A-Z]{2}|[A-Z][a-z]{2})|\s*\(\d{4}[a-z]?\)\.?\s*)/.exec(text);
  const authorText = lead?.[1] || (year ? text.slice(0, year.index) : '');
  let remainder = lead ? text.slice(lead[0].length) : text.slice((year?.index || 0) + (year?.[0].length || 0));
  remainder = remainder.replace(/^[\s,.;:()]+/, '');
  const title = quoted || remainder.split(/\.\s+|\s*,\s*(?=(?:Phys|J\.|Proc|Nature|Science|arXiv|Vol\b|\d))/)[0];
  const authors = names(authorText.replace(/\s+et al\.?$/i, '').replace(/[.,;(\s]+$/, '').replace(/\s+&\s+/g, ' and '));
  return { key, raw: text, title: texText(title), authors, year: year?.[0] || '', doi: doiOf(text), arxivId: arxivOf(text) };
}

function parseItems(text, refs) {
  const parts = [...text.matchAll(/\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)];
  for (const [i, match] of parts.entries()) {
    const key = match[1].trim();
    const raw = text.slice(match.index + match[0].length, parts[i + 1]?.index)
      .split(/\\end\s*\{thebibliography\}/)[0].replace(/\\newblock\b/g, '. ');
    if (!refs.has(key)) refs.set(key, referenceText(key, texText(raw)));
  }
}

const cite = /\\(?:cite(?:alt|alp|author|year|p|t|num)?|autocite|textcite|parencite|onlinecite|footcite)\*?(?![A-Za-z])\s*(?:\[[^\]]*\]\s*){0,2}\{([^{}]+)\}/g;
function sentences(text, ignored = []) {
  const ranges = [...ignored, ...text.matchAll(/\$\$?[^$]+\$\$?|\\\([^]*?\\\)|\\\[[^]*?\\\]|\bet al\.|\b[A-Z]\.(?=\s+[A-Z][\w.-]+)/g)]
    .sort((a, b) => a.index - b.index);
  const masked = [];
  let offset = 0;
  for (const range of ranges) {
    if (range.index < offset) continue;
    masked.push(text.slice(offset, range.index), 'x'.repeat(range[0].length));
    offset = range.index + range[0].length;
  }
  masked.push(text.slice(offset));
  const ends = [...masked.join('').matchAll(/(?:[.!?。！？](?=\s|$)|\n\s*\n)/g)].map(match => match.index + match[0].length);
  return [0, ...ends, text.length];
}

function claimRows(text, matches, locate) {
  const bounds = sentences(text, matches), rows = [], ranges = [];
  for (let i = 1; i < bounds.length; i++) {
    if (text.slice(bounds[i - 1], bounds[i]).trim()) ranges.push({ start: bounds[i - 1], end: bounds[i] });
  }
  let sentence = 0;
  for (const { index, rawCite, keys } of matches) {
    while (sentence < ranges.length - 1 && index >= ranges[sentence].end) sentence++;
    const snippet = compact(text.slice(ranges[sentence].start, ranges[sentence].end));
    const context = compact(text.slice(ranges[Math.max(0, sentence - 1)].start, ranges[Math.min(ranges.length - 1, sentence + 1)].end));
    const { page, file, line } = locate(index);
    for (const refKey of new Set(keys.filter(Boolean))) {
      rows.push({ ...(page ? { page } : { file, line }), snippet, context, rawCite, refKey, claimHash: digest(snippet) });
    }
  }
  return rows;
}

export async function extractFromLatex({ workspace, rootRel, signal }) {
  const main = await resolveInside(workspace, rootRel);
  const rootBase = posix.dirname(main.rel), segments = [], seen = new Set(), refs = new Map();
  let length = 0, budget = 4 * 1024 * 1024, includes = 0;
  async function read(target) {
    signal?.throwIfAborted();
    const size = (await stat(target.file)).size;
    if (size > budget) throw Error('LaTeX 工程的可读取文本超过 4 MB');
    budget -= size;
    return readFile(target.file, { encoding: 'utf8', signal });
  }
  async function find(dir, name, ext) {
    if (!name || /[\\:{}]/.test(name) || name.startsWith('/')) return null;
    const rel = name.endsWith(ext) ? name : name + ext;
    for (const base of new Set([dir, rootBase])) {
      try { return await resolveInside(main.root, posix.join(base, rel)); }
      catch (error) { if (error.status !== 404) throw error; }
    }
    return null;
  }
  const append = (file, line, text) => {
    if (!text) return;
    segments.push({ offset: length, file, line, text });
    length += text.length;
  };
  async function expand(target, depth) {
    if (depth > 8 || ++includes > 120) throw Error('LaTeX 引用的子文件过多或嵌套过深');
    if (seen.has(target.file)) return;
    seen.add(target.file);
    const lines = (await read(target)).split(/\r?\n/), dir = posix.dirname(target.rel);
    for (const [i, raw] of lines.entries()) {
      const text = withoutComment(raw);
      let prev = 0;
      for (const match of text.matchAll(/\\(?:input|include|subfile)\s*\{([^{}]+)\}/g)) {
        append(target.rel, i + 1, text.slice(prev, match.index));
        const child = await find(dir, match[1].trim(), '.tex');
        if (child) await expand(child, depth + 1);
        prev = match.index + match[0].length;
      }
      append(target.rel, i + 1, text.slice(prev) + '\n');
    }
    seen.delete(target.file);
  }
  await expand(main, 0);
  const all = segments.map(item => item.text).join('');
  let cursor = 0;
  const locate = index => {
    while (segments[cursor + 1]?.offset <= index) cursor++;
    return segments[cursor];
  };
  const bibFiles = new Set();
  for (const match of all.matchAll(/\\(?:bibliography|addbibresource)(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g)) {
    const dir = posix.dirname(locate(match.index).file);
    for (const name of match[1].split(',')) {
      const target = await find(dir, name.trim(), '.bib');
      if (target && !bibFiles.has(target.file)) {
        bibFiles.add(target.file);
        parseBib((await read(target)).split(/\r?\n/).map(withoutComment).join('\n'), refs);
      }
    }
  }
  parseItems(all, refs);
  const bbl = await find(rootBase, basename(main.rel, extname(main.rel)), '.bbl');
  if (bbl) parseItems(await read(bbl), refs);
  const begin = /\\begin\s*\{document\}/.exec(all);
  const body = all.replace(/\\begin\s*\{thebibliography\}[\s\S]*?\\end\s*\{thebibliography\}/g, value => ' '.repeat(value.length))
    .replace(/\\(?:end\s*\{document\}|bibliography\s*\{[^}]*\}|printbibliography)/g, value => ' '.repeat(value.length));
  const from = begin ? begin.index + begin[0].length : 0;
  const content = body.slice(from);
  cursor = 0;
  const matches = [...content.matchAll(cite)].map(match => ({
    0: match[0], index: match.index, rawCite: match[0], keys: match[1].split(',').map(key => key.trim())
  }));
  const claims = claimRows(content, matches, index => locate(index + from));
  for (const { refKey } of claims) if (!refs.has(refKey)) refs.set(refKey, { key: refKey, title: '', authors: [], year: '' });
  const candidate = join(buildFolder(main.root, main.rel), basename(main.rel, '.tex') + '.pdf');
  const pdfPath = await realpath(candidate).then(async file => inside(main.root, file) && (await stat(file)).isFile() ? file : null).catch(() => null);
  return { references: [...refs.values()], claims, pdfPath };
}

export async function extractFromPdf({ pdfPath, signal }) {
  const { pages } = await extractPdfPages(pdfPath, { signal });
  const body = [], bibliography = [];
  let found = false;
  for (const page of pages) {
    const heading = /(?:^|\n)\s*(?:\d+\.?\s+)?(?:References|Bibliography)\s*(?=\n|$)/i.exec(page.text);
    if (!found && heading) {
      body.push({ ...page, text: page.text.slice(0, heading.index) });
      bibliography.push(page.text.slice(heading.index + heading[0].length).trim());
      found = true;
    } else if (found) bibliography.push(page.text);
    else body.push(page);
  }
  const tail = bibliography.join('\n').split(/\n\s*(?:Appendix\b|Acknowledg(?:e)?ments\b|Supplemental Material\b)/i)[0];
  let entries = [...tail.matchAll(/(?:^|\n)\s*(?:\[(\d{1,4})\]|(\d{1,4})\.)\s+/g)];
  if (!entries.length) entries = [...tail.matchAll(/(?:^|\n)(?=\s*[\p{Lu}][\p{L}'’ -]+[, .].{1,150}\b(?:18|19|20)\d{2}[a-z]?\b)/gu)];
  if (!entries.length && tail.trim()) entries = [{ index: 0, 0: '' }];
  const references = entries.map((entry, i) => referenceText(entry[1] || entry[2] || 'ref-' + (i + 1),
    tail.slice(entry.index + entry[0].length, entries[i + 1]?.index).trim()));
  const keys = new Set(references.map(ref => ref.key));
  const claims = body.flatMap(({ page, text }) => {
    const matches = [];
    for (const match of text.matchAll(/\[([\d\s,;–—-]+)\]|\(([^()]{1,220}\b(?:18|19|20)\d{2}[a-z]?[^()]*)\)/g)) {
      const refKeys = match[1] ? match[1].split(/[,;]/).flatMap(part => {
        const range = /^\s*(\d+)\s*[-–—]\s*(\d+)\s*$/.exec(part);
        if (!range) return [part.trim()];
        const low = Number(range[1]), high = Number(range[2]);
        return high >= low && high - low <= 15 ? Array.from({ length: high - low + 1 }, (_, i) => String(low + i)) : [];
      }) : references.filter(ref => ref.year && match[2].split(';').some(part => {
        const surname = normalize(ref.authors[0]).split(' ').at(-1);
        return surname && new RegExp('\\b' + ref.year + '\\b', 'i').test(part)
          && normalize(part).split(' ').includes(surname);
      })).map(ref => ref.key);
      const valid = refKeys.filter(key => keys.has(key));
      if (valid.length) matches.push({ 0: match[0], index: match.index, rawCite: match[0], keys: valid });
    }
    return claimRows(text, matches, () => ({ page }));
  });
  return { references, claims, pdfPath };
}
