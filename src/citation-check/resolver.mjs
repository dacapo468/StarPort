import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { get as httpsGet } from 'node:https';
import { isIP } from 'node:net';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { arxivOf, digest, doiOf, normalize } from './extract.mjs';
import { extractPdfPages, isPdf, MAX_PDF_BYTES } from './pdf-text.mjs';

const unzip = promisify(gunzip);
const USER_AGENT = 'Starport-Citation-Checker/1.0';
const limits = { metadata: 3 * 1024 * 1024, archive: 20 * 1024 * 1024 };
const unique = values => [...new Set(values.filter(Boolean))];
const compact = value => String(value || '').replace(/\s+/g, ' ').trim();
const terms = value => new Set(normalize(value).split(' ').filter(word => word.length > 1));

export async function atomicWrite(file, contents) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try { await writeFile(temp, contents); await rename(temp, file); }
  finally { await rm(temp, { force: true }); }
}

function publicAddress(address) {
  if (isIP(address) === 6) return /^[23]/i.test(address) && !/^(?:2001:|2002:|3fff:)/i.test(address);
  const [a, b, c] = address.split('.').map(Number);
  return isIP(address) === 4 && a > 0 && a < 224 && ![10, 127].includes(a)
    && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && (b === 168 || b === 0 || b === 88)) && !(a === 198 && [18, 19].includes(b))
    && !(a === 198 && b === 51 && c === 100) && !(a === 203 && b === 0 && c === 113);
}

// Publisher URLs come from metadata. Pin the public DNS answers used for the connection.
function publicFetch(url, { signal, headers, maxBytes }) {
  return new Promise((resolve, reject) => {
    const request = httpsGet(url, { signal, headers, lookup(host, options, callback) {
      lookup(host, { ...options, all: true }, (error, addresses) => {
        if (error) return callback(error);
        const safe = addresses.filter(row => publicAddress(row.address));
        if (!safe.length) return callback(Error('全文地址必须指向公开网络'));
        if (options.all) return callback(null, safe);
        callback(null, safe[0].address, safe[0].family);
      });
    } }, async response => {
      const { statusCode, headers: responseHeaders } = response;
      try {
        if (statusCode < 200 || statusCode >= 300) {
          response.destroy();
          resolve(new Response(null, { status: statusCode, headers: responseHeaders }));
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > maxBytes) throw Error('下载文件超过大小限制');
          chunks.push(chunk);
        }
        resolve(new Response(Buffer.concat(chunks), { status: statusCode, headers: responseHeaders }));
      } catch (error) { reject(error); }
    });
    request.on('error', reject);
  });
}

async function download(value, { fetchImpl = globalThis.fetch, signal, maxBytes = limits.metadata, publisher = false } = {}) {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(12000), active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    let address = new URL(value);
    for (let redirects = 0; redirects < 5; redirects++) {
      if (address.protocol !== 'https:' || address.username || address.password || address.port ||
          isIP(address.hostname.replace(/[\[\]]/g, '')) || !address.hostname.includes('.') ||
          /(?:^|\.)(localhost|local|internal)$/i.test(address.hostname)) return null;
      const headers = { 'User-Agent': USER_AGENT };
      const response = (publisher || redirects) && fetchImpl === globalThis.fetch
        ? await publicFetch(address, { signal: active, headers, maxBytes })
        : await fetchImpl(address.href, { signal: active, headers, redirect: 'manual' });
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
        await response.body?.cancel();
        address = new URL(response.headers.get('location'), address);
        continue;
      }
      if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel();
        return null;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body || []) {
        size += chunk.length;
        if (size > maxBytes) return null;
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    }
  } catch (error) { signal?.throwIfAborted(); }
  return null;
}

async function json(url, options) {
  const bytes = await download(url, options);
  try { return JSON.parse(bytes?.toString() || 'null'); } catch { return null; }
}

const xmlText = raw => compact(raw.replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|apos);/g,
  (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]));
const xmlField = (raw, field) => xmlText(new RegExp('<' + field + '\\b[^>]*>([\\s\\S]*?)</' + field + '>','i').exec(raw)?.[1] || '');
const openAlexAbstract = index => index ? Object.entries(index).flatMap(([word, indexes]) => indexes.map(i => [i, word]))
  .sort((a, b) => a[0] - b[0]).map(([, word]) => word).join(' ') : '';

async function fromArxiv(query, options) {
  const bytes = await download('https://export.arxiv.org/api/query?max_results=4&' + query, options);
  return [...(bytes?.toString() || '').matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, raw]) => {
    const arxivId = arxivOf(xmlField(raw, 'id'));
    return {
      title: xmlField(raw, 'title'), authors: [...raw.matchAll(/<author>([\s\S]*?)<\/author>/g)].map(match => xmlField(match[1], 'name')),
      year: xmlField(raw, 'published').slice(0, 4), venue: xmlField(raw, 'arxiv:journal_ref'),
      doi: doiOf(xmlField(raw, 'arxiv:doi')), arxivId, oaPdfUrl: arxivId ? 'https://arxiv.org/pdf/' + arxivId + '.pdf' : '',
      abstract: xmlField(raw, 'summary'), via: 'arxiv'
    };
  }).filter(item => item.arxivId);
}

async function fromCrossRef(doi, query, options) {
  const result = await json('https://api.crossref.org/works' + (doi
    ? '/' + encodeURIComponent(doi) : '?rows=4&query.bibliographic=' + encodeURIComponent(query)), options);
  const records = result?.message?.items || (result?.message?.DOI ? [result.message] : []);
  return records.map(work => ({
    title: work.title?.[0], authors: (work.author || []).map(name => compact([name.given, name.family].filter(Boolean).join(' '))),
    year: String((work.published || work.issued)?.['date-parts']?.[0]?.[0] || ''),
    venue: work['container-title']?.[0], doi: doiOf(work.DOI), arxivId: arxivOf(work.URL), oaPdfUrl: '',
    abstract: xmlText(work.abstract || ''), via: 'crossref'
  }));
}

async function fromOpenAlex(doi, query, options) {
  const key = process.env.STARPORT_OPENALEX_API_KEY;
  const search = new URLSearchParams(doi ? {} : { search: query, 'per-page': '4' });
  if (key) search.set('api_key', key);
  const result = await json('https://api.openalex.org/works' + (doi ? '/https://doi.org/' + encodeURIComponent(doi) : '')
    + (search.size ? '?' + search : ''), options);
  return (result?.results || (result?.id ? [result] : [])).map(work => ({
    title: work.title || work.display_name, authors: (work.authorships || []).map(row => row.author?.display_name).filter(Boolean),
    year: String(work.publication_year || ''), venue: work.primary_location?.source?.display_name,
    doi: doiOf(work.doi), arxivId: arxivOf(work.best_oa_location?.landing_page_url),
    oaPdfUrl: work.best_oa_location?.pdf_url || '', abstract: openAlexAbstract(work.abstract_inverted_index), via: 'openalex'
  }));
}

function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  return [...a].filter(word => b.has(word)).length / Math.max(a.size, b.size);
}
const surname = name => normalize(name).split(' ').at(-1);
const sameArxiv = (a, b) => a && b && a.toLowerCase().replace(/v\d+$/, '') === b.toLowerCase().replace(/v\d+$/, '');
const titleScore = (a, b) => overlap(terms(a), terms(b));

export async function verifyReference(ref, { fetchImpl, signal } = {}) {
  const options = { fetchImpl, signal };
  const doi = doiOf(ref.doi), arxivId = arxivOf(ref.arxivId);
  const query = compact([ref.title || ref.raw, ref.authors?.[0], ref.year].filter(Boolean).join(' ')).slice(0, 450);
  const byArxiv = arxivId ? await fromArxiv('id_list=' + encodeURIComponent(arxivId), options) : [];
  const lookupDoi = doi || byArxiv[0]?.doi;
  const [crossref, openalex] = lookupDoi || query ? await Promise.all([
    fromCrossRef(lookupDoi, query, options), fromOpenAlex(lookupDoi, query, options)
  ]) : [[], []];
  let candidates = [...byArxiv, ...crossref, ...openalex];
  if (!arxivId && query && !candidates.some(item => item.doi === doi && doi || titleScore(ref.title, item.title) >= 0.8)) {
    candidates = candidates.concat(await fromArxiv('search_query=' + encodeURIComponent('ti:"' + (ref.title || query).replace(/"/g, '') + '"'), options));
  }
  const matchesId = row => Boolean(doi && row.doi === doi || sameArxiv(arxivId, row.arxivId));
  const names = new Set((ref.authors || []).map(surname).filter(Boolean));
  const nameMatch = row => row.authors.some(name => names.has(surname(name)));
  const ranked = candidates.map(row => ({ row, score: titleScore(ref.title || ref.raw, row.title) + (nameMatch(row) ? 0.16 : 0)
    + (matchesId(row) ? 3 : 0) + (ref.year && String(ref.year).slice(0, 4) === row.year ? 0.04 : 0) }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0]?.row;
  if (!best || (!matchesId(best) && ranked[0].score < 0.58)) return { status: 'not_found', mismatchDetails: [], canonical: null, checkedVia: [] };
  const linked = candidates.filter(row => row === best || best.doi && row.doi === best.doi || sameArxiv(best.arxivId, row.arxivId)
    || titleScore(best.title, row.title) > 0.92 && row.authors.some(author => best.authors.map(surname).includes(surname(author))));
  const order = doi ? linked.filter(row => row.doi === doi && row.via !== 'arxiv') : [];
  const primary = order[0] || best;
  const first = key => primary[key] || linked.find(row => row[key])?.[key] || '';
  const canonical = { title: first('title'), authors: primary.authors.length ? primary.authors : best.authors,
    year: first('year'), venue: first('venue'), doi: first('doi'), arxivId: first('arxivId'),
    oaPdfUrl: linked.find(row => row.via === 'openalex' && row.oaPdfUrl)?.oaPdfUrl || first('oaPdfUrl'), abstract: first('abstract') };
  const mismatchDetails = [];
  if (ref.title && canonical.title && titleScore(ref.title, canonical.title) < 0.78) mismatchDetails.push('题名不一致');
  if (ref.year && canonical.year && String(ref.year).slice(0, 4) !== canonical.year) mismatchDetails.push('年份不一致（文稿 ' + ref.year + '，来源 ' + canonical.year + '）');
  if (names.size && canonical.authors.length && !canonical.authors.some(author => names.has(surname(author)))) mismatchDetails.push('作者姓氏不一致');
  if (doi && canonical.doi && doi !== canonical.doi) mismatchDetails.push('DOI 不一致');
  if (arxivId && canonical.arxivId && !sameArxiv(arxivId, canonical.arxivId)) mismatchDetails.push('arXiv 编号不一致');
  return { status: mismatchDetails.length ? 'mismatch' : 'verified', mismatchDetails, canonical, checkedVia: unique(linked.map(row => row.via)) };
}

export async function listDocuments(directory, { depth = 3, limit = 1500, pattern = /\.(?:tex|pdf)$/i, signal } = {}) {
  const files = [], pending = [{ dir: directory, level: 0 }];
  let visited = 0;
  while (pending.length && files.length < limit && visited++ < 500) {
    signal?.throwIfAborted();
    const { dir, level } = pending.shift();
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || ['node_modules', '__pycache__'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory() && level < depth) pending.push({ dir: path, level: level + 1 });
      else if (entry.isFile() && pattern.test(entry.name)) files.push(path);
      if (files.length >= limit) break;
    }
  }
  return files;
}

function localScore(file, ref) {
  const name = basename(file).replace(/\.pdf$/i, ''), tokens = terms(name), squeeze = text => normalize(text).replace(/ /g, '');
  const key = squeeze(ref.key);
  if (key && squeeze(name) === key) return 4;
  for (const id of [ref.doi, ref.arxivId, ref.verification?.canonical?.doi, ref.verification?.canonical?.arxivId]) {
    if (id && squeeze(name).includes(squeeze(id))) return 5;
  }
  const title = terms(ref.verification?.canonical?.title || ref.title);
  if (title.size > 1 && overlap(title, tokens) >= 0.66) return 2 + overlap(title, tokens);
  const author = surname(ref.authors?.[0]), year = String(ref.year || '').slice(0, 4);
  return author && tokens.has(author) && year && tokens.has(year) ? 1 : 0;
}

export async function readPdf(file, signal) {
  signal?.throwIfAborted();
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_PDF_BYTES) throw Error('PDF 无效或超过 35 MB');
  const bytes = await readFile(file, { signal });
  if (bytes.length > MAX_PDF_BYTES || !isPdf(bytes)) throw Error('PDF 文件头无效');
  return bytes;
}

export async function extractArchiveTex(bytes) {
  const data = bytes[0] === 0x1f && bytes[1] === 0x8b ? await unzip(bytes, { maxOutputLength: 40 * 1024 * 1024 }) : bytes;
  const output = [];
  let remaining = 2 * 1024 * 1024;
  for (let offset = 0; offset + 512 <= data.length && remaining > 0;) {
    const header = data.subarray(offset, offset + 512);
    if (!header.some(Boolean)) break;
    const name = header.toString('utf8', 0, 100).split('\0')[0];
    const sizeField = header.toString('ascii', 124, 136).replace(/\0/g, '').trim();
    if (!/^[0-7]+$/.test(sizeField)) break;
    const size = parseInt(sizeField, 8), start = offset + 512;
    if (!Number.isSafeInteger(size) || start + size > data.length) break;
    if (/\.tex$/i.test(name) && (header[156] === 0 || header[156] === 48)) {
      const text = data.toString('utf8', start, start + Math.min(size, remaining));
      output.push('% ' + name + '\n' + text);
      remaining -= Math.min(size, remaining);
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  if (!output.length && /\\(?:documentclass|begin\s*\{document\})/.test(data.toString('utf8', 0, 4000))) return data.toString('utf8', 0, remaining);
  return output.join('\n\n');
}

export async function saveSource(paperDir, bytes, sourceStatus, { texSource = '', signal } = {}) {
  const { pages } = await extractPdfPages(bytes, { signal });
  signal?.throwIfAborted();
  const sourceHash = digest(digest(bytes) + '\n' + digest(texSource));
  const pdfPath = join(paperDir, 'source-' + sourceHash + '.pdf');
  await mkdir(paperDir, { recursive: true });
  await atomicWrite(pdfPath, bytes);
  await atomicWrite(join(paperDir, 'source.pdf'), bytes);
  if (texSource) await atomicWrite(join(paperDir, 'arxiv-tex.txt'), texSource);
  const snapshot = { sourceStatus, sourceHash, pages, texSource };
  await atomicWrite(join(paperDir, 'pages.json'), JSON.stringify(snapshot));
  return { ...snapshot, pdfPath, reason: '' };
}

export async function acquireSource(ref, { paperDir, localPdfDir, localFiles, fetchImpl, signal } = {}) {
  const options = { fetchImpl, signal, maxBytes: MAX_PDF_BYTES };
  signal?.throwIfAborted();
  try {
    const cached = JSON.parse(await readFile(join(paperDir, 'pages.json'), 'utf8'));
    if (/^[a-f0-9]{64}$/.test(cached.sourceHash) && Array.isArray(cached.pages)) {
      const pdfPath = join(paperDir, 'source-' + cached.sourceHash + '.pdf');
      if ((await stat(pdfPath)).isFile()) return { ...cached, pdfPath, reason: '' };
    }
  } catch {}
  const save = async (bytes, status, texSource = '') => {
    if (!bytes || !isPdf(bytes)) return null;
    try { return await saveSource(paperDir, bytes, status, { texSource, signal }); }
    catch (error) { signal?.throwIfAborted(); return null; }
  };
  const existing = await readPdf(join(paperDir, 'source.pdf'), signal).catch(() => null);
  const recovered = await save(existing, 'local');
  if (recovered) return recovered;
  const files = localFiles || (localPdfDir ? await listDocuments(localPdfDir, { pattern: /\.pdf$/i, signal }) : []);
  const ranked = files.map(file => ({ file, score: localScore(file, ref) })).filter(row => row.score > 0).sort((a, b) => b.score - a.score);
  if (ranked[0] && ranked[0].score !== ranked[1]?.score) {
    const local = await save(await readPdf(ranked[0].file, signal).catch(() => null), 'local');
    if (local) return local;
  }
  const canonical = ref.verification?.canonical || {};
  const id = arxivOf(ref.arxivId || canonical.arxivId);
  if (id) {
    const bytes = await download('https://arxiv.org/pdf/' + id + '.pdf', options);
    if (bytes && isPdf(bytes)) {
      const archive = await download('https://arxiv.org/e-print/' + id, { ...options, maxBytes: limits.archive });
      const tex = archive ? await extractArchiveTex(archive).catch(() => '') : '';
      const source = await save(bytes, tex ? 'arxiv_tex' : 'arxiv', tex);
      if (source) return source;
    }
  }
  const oa = async url => url ? save(await download(url, { ...options, publisher: true }), 'oa') : null;
  const open = await oa(canonical.oaPdfUrl);
  if (open) return open;
  const doi = doiOf(ref.doi || canonical.doi), email = process.env.STARPORT_UNPAYWALL_EMAIL;
  if (doi && email) {
    const result = await json('https://api.unpaywall.org/v2/' + encodeURIComponent(doi) + '?email=' + encodeURIComponent(email), { fetchImpl, signal });
    const alternate = await oa(result?.best_oa_location?.url_for_pdf);
    if (alternate) return alternate;
  }
  signal?.throwIfAborted();
  return { sourceStatus: 'unavailable', pdfPath: null, pages: [], texSource: '', sourceHash: '',
    reason: '未找到可读的开放获取全文。可拖入本地 PDF 补审。' };
}
