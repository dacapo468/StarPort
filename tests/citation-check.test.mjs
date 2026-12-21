import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { createHub } from '../src/server.mjs';
import { CitationService } from '../src/citation-check/service.mjs';
import { extractFromLatex, extractFromPdf } from '../src/citation-check/extract.mjs';
import { extractPdfPages } from '../src/citation-check/pdf-text.mjs';
import { acquireSource, verifyReference } from '../src/citation-check/resolver.mjs';
import { auditClaim, selectRelevantPassages } from '../src/citation-check/auditor.mjs';
import { findFuzzyMatch, findQuotePage, normalizeForMatch } from '../src/citation-check/ui/highlight.js';

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'starport-citations-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

// True multipage PDF with a text operator per line and an explicit cross-reference table.
function pdf(pages) {
  const refs = pages.map((_, i) => 4 + 2 * i);
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + refs.map(i => i + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const [i, lines] of pages.entries()) {
    const stream = 'BT /F1 12 Tf 72 735 Td 18 TL\n' + lines.map(line =>
      '(' + line.replace(/[\\()]/g, '\\$&') + ') Tj T*').join('\n') + '\nET\n';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + (refs[i] + 1) + ' 0 R >>',
      '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + 'endstream');
  }
  let text = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(text));
    text += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = Buffer.byteLength(text);
  text += 'xref\n0 ' + offsets.length + '\n0000000000 65535 f \n' + offsets.slice(1)
    .map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
    + 'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(text);
}

function sourceArchive(source) {
  const file = Buffer.from(source);
  const header = Buffer.alloc(512);
  header.write('paper.tex', 0);
  header.write(file.length.toString(8).padStart(11, '0'), 124);
  header[156] = 48;
  return gzipSync(Buffer.concat([header, file, Buffer.alloc((512 - file.length % 512) % 512 + 1024)]));
}

const firstQuote = 'The response is linear at small fields.';
const secondQuote = 'The gap closes at the measured transition.';
const thirdQuote = 'The trend needs further numerical data.';
const uploadQuote = 'We find a crossover in the measured response.';
const evidenceA = pdf([[firstQuote, secondQuote], ['The appendix gives additional data.']]);
const evidenceB = pdf([[thirdQuote]]);
const evidenceC = pdf([[uploadQuote]]);
const manuscript = pdf([['An independent result is reported [1].', 'Two papers establish this result [1-2].'],
  ['A separate observation concerns scaling (Jones et al., 2022).', 'References', '[1] A. Smith. Linear response under weak fields. 2020.',
    '[2] B. Jones. Numerical data for the transition. 2022.']]);

function mockFetch(input) {
  const url = new URL(input), doi = decodeURIComponent(url.pathname);
  if (url.hostname === 'export.arxiv.org' && url.searchParams.get('id_list') === '2401.12345') return new Response(
    '<feed><entry><id>https://arxiv.org/abs/2401.12345v2</id><title>Linear response under weak fields</title>'
    + '<published>2024-01-10T00:00:00Z</published><author><name>Alice Smith</name></author><summary>Linear response.</summary></entry></feed>');
  if (url.hostname === 'arxiv.org' && url.pathname.startsWith('/pdf/2401.12345')) return new Response(evidenceA);
  if (url.hostname === 'arxiv.org' && url.pathname.startsWith('/e-print/2401.12345')) return new Response(sourceArchive('We obtain $H=-t\\sum_i n_i$.\n'));
  if (url.hostname === 'api.crossref.org' && doi.endsWith('10.1234/data')) return Response.json({
    message: { DOI: '10.1234/data', title: ['Numerical data for the transition'], author: [{ given: 'Bob', family: 'Jones' }],
      published: { 'date-parts': [[2022]] }, 'container-title': ['Journal of Physics'] }
  });
  if (url.hostname === 'api.openalex.org' && doi.endsWith('10.1234/data')) return Response.json({
    id: 'https://openalex.org/W1', title: 'Numerical data for the transition', doi: 'https://doi.org/10.1234/data', publication_year: 2022,
    authorships: [{ author: { display_name: 'Bob Jones' } }], best_oa_location: { pdf_url: 'https://example.org/source.pdf' }
  });
  if (url.href === 'https://example.org/source.pdf') return new Response(evidenceB);
  return new Response(null, { status: 404 });
}

async function latex(root) {
  await mkdir(join(root, 'parts'));
  await writeFile(join(root, 'paper.tex'), '\\documentclass{article}\n\\addbibresource{refs.bib}\n\\begin{document}\n'
    + 'We study transport.\n\\input{parts/results}\nHere we report the crossover \\footcite{c}.\n'
    + '\\begin{thebibliography}{9}\n\\bibitem{c} C. Lee. A crossover at finite temperature. 2021. doi:10.1234/closed\n'
    + '\\end{thebibliography}\n\\end{document}\n');
  await writeFile(join(root, 'parts', 'results.tex'), '% \\cite{nope}\n'
    + 'The response is linear for $H = -t\\sum_i n_i$ \\citep[see][Eq. 2]{a,b}.\n'
    + 'The gap remains finite \\citet{a}.\n\n');
  await writeFile(join(root, 'refs.bib'), '@string{journal = "Journal of " # {Physics}}\n'
    + '@article{a, title={Linear {response} under weak fields}, author={Smith, Alice}, year=2024, eprint="2401.12345", archivePrefix={arXiv}}\n'
    + '@article(b, title="Numerical data for the transition", author={Jones, Bob and Garc{\\\'i}a, C.}, '
    + 'year={2022}, journal=journal, doi={10.1234/data})\n');
  await writeFile(join(root, 'paper.pdf'), manuscript);
}

test('LaTeX expands child files with citation line mapping, BibTeX strings and bibliography items', async t => {
  const root = await temporary(t);
  await latex(root);
  const result = await extractFromLatex({ workspace: root, rootRel: 'paper.tex' });
  assert.equal(result.pdfPath, join(root, 'paper.pdf'));
  assert.deepEqual(result.references.map(ref => ref.key), ['a', 'b', 'c']);
  assert.equal(result.references[0].title, 'Linear response under weak fields');
  assert.equal(result.references[0].arxivId, '2401.12345');
  assert.deepEqual(result.references[1].authors, ['Bob Jones', 'C. Garcia']);
  assert.equal(result.references[1].venue, 'Journal of Physics');
  assert.equal(result.references[2].doi, '10.1234/closed');
  assert.deepEqual(result.claims.map(ref => [ref.refKey, ref.file, ref.line]), [
    ['a', 'parts/results.tex', 2], ['b', 'parts/results.tex', 2], ['a', 'parts/results.tex', 3], ['c', 'paper.tex', 6]
  ]);
  assert.match(result.claims[0].snippet, /\$H = -t\\sum_i n_i\$/);
  assert.match(result.claims[0].context, /We study transport\..*The gap remains finite/);
  assert.equal(result.claims[0].claimHash, result.claims[1].claimHash);
});

test('vendored PDF.js reads real pages and extracts numeric ranges and author-year claims', async t => {
  const root = await temporary(t), path = join(root, 'manuscript.pdf');
  await writeFile(path, manuscript);
  const { pages, numPages } = await extractPdfPages(manuscript);
  assert.equal(numPages, 2);
  assert.match(pages[0].text, /\[1\]\.\nTwo papers/);
  const result = await extractFromPdf({ pdfPath: path });
  assert.deepEqual(result.references.map(ref => ref.key), ['1', '2']);
  assert.deepEqual(result.claims.map(claim => [claim.page, claim.refKey]), [[1, '1'], [1, '1'], [1, '2'], [2, '2']]);
  assert.equal(result.references[0].title, 'Linear response under weak fields');
  const authorYear = pdf([['The result was replicated (Smith, 2020).', 'References',
    'Smith, A. (2020). Linear response under weak fields.', 'Jones, B. (2022). Numerical data for the transition.']]);
  const byAuthor = await extractFromPdf({ pdfPath: authorYear });
  assert.deepEqual(byAuthor.references.map(ref => ref.key), ['ref-1', 'ref-2']);
  assert.deepEqual(byAuthor.claims.map(claim => claim.refKey), ['ref-1']);
});

test('resolver verifies references offline and acquires local, arXiv TeX, OA and unavailable states', async t => {
  const root = await temporary(t), local = join(root, 'local');
  await mkdir(join(local, 'nested'), { recursive: true });
  await writeFile(join(local, 'nested', 'cite-local.pdf'), evidenceC);
  const a = { key: 'a', title: 'Linear response under weak fields', authors: ['Alice Smith'], year: '2024', arxivId: '2401.12345' };
  const b = { key: 'b', title: 'Numerical data for the transition', authors: ['Bob Jones'], year: '1999', doi: '10.1234/data' };
  const c = { key: 'c', title: 'Unindexed manuscript', doi: '10.1234/closed' };
  const options = { fetchImpl: mockFetch };
  a.verification = await verifyReference(a, options);
  b.verification = await verifyReference(b, options);
  c.verification = await verifyReference(c, options);
  assert.equal(a.verification.status, 'verified');
  assert.deepEqual(a.verification.checkedVia, ['arxiv']);
  assert.equal(b.verification.status, 'mismatch');
  assert.match(b.verification.mismatchDetails[0], /年份不一致/);
  assert.deepEqual(b.verification.checkedVia, ['crossref', 'openalex']);
  assert.equal(c.verification.status, 'not_found');
  assert.equal((await acquireSource({ key: 'cite-local' }, { ...options, paperDir: join(root, 'l'), localPdfDir: local })).sourceStatus, 'local');
  const arxiv = await acquireSource(a, { ...options, paperDir: join(root, 'a') });
  assert.equal(arxiv.sourceStatus, 'arxiv_tex');
  assert.match(arxiv.texSource, /H=-t/);
  assert.match(arxiv.pages[0].text, /linear/);
  assert.equal((await acquireSource(a, { paperDir: join(root, 'a'), fetchImpl: () => assert.fail('cached PDF should be used') })).sourceHash, arxiv.sourceHash);
  assert.equal((await acquireSource(b, { ...options, paperDir: join(root, 'b') })).sourceStatus, 'oa');
  assert.equal((await acquireSource(c, { ...options, paperDir: join(root, 'c') })).sourceStatus, 'unavailable');
});

test('auditor reserves relevant pages, retries malformed responses and rejects invented quotes', async () => {
  const pages = [{ page: 1, text: firstQuote }, { page: 2, text: 'Filler '.repeat(100) },
    { page: 3, text: 'Scaling exponent 2.31 is measured. '.repeat(10) }, { page: 4, text: 'Conclusion' }];
  const selected = selectRelevantPassages(pages, 'The scaling exponent 2.31', { maxChars: 290, texSource: '$x=2.31$' });
  assert.ok(selected.length <= 290);
  for (const page of [1, 3, 4]) assert.match(selected, new RegExp('\\[Page ' + page + '\\]'));
  assert.match(selected, /x=2.31/);
  const claim = { snippet: 'The response is linear.', context: 'Response at weak fields.' }, reference = { key: 'smith' };
  const source = { sourceStatus: 'local', pages: [pages[0]] };
  let calls = 0;
  const signal = new AbortController().signal;
  const result = await auditClaim({ claim, reference, source, signal, target: { provider: 'codex' }, ai: {
    async runOnce(input) {
      assert.equal(input.signal, signal);
      calls++;
      if (calls === 1) return { text: 'not json' };
      assert.match(input.prompt, /上一次/);
      return { text: 'Here is the answer:\n' + JSON.stringify({
        verdict: 'supported', attributedClaim: claim.snippet, rationale: 'Direct statement.', quotes: [{ text: firstQuote, page: 1, section: '' }]
      }) };
    }
  } });
  assert.equal(calls, 2);
  assert.equal(result.quotes[0].page, 1);
  const normalizedQuote = 'The paper calls it "near-linear" and says it isn\'t exact.';
  const otherPage = { page: 2, text: 'The paper calls it “near—linear” and says it isn’t exact.' };
  const corrected = await auditClaim({ claim, reference, source: { ...source, pages: [...source.pages, otherPage] },
    ai: { runOnce: async () => ({ text: JSON.stringify({ ...result, quotes: [
      { text: normalizedQuote, page: 1 }, { text: firstQuote, page: 1, section: null }
    ] }) }) } });
  assert.deepEqual(corrected.quotes, [
    { text: normalizedQuote, page: 2, section: '' }, { text: firstQuote, page: 1, section: '' }
  ]);
  assert.equal((await auditClaim({ claim, reference, source: { sourceStatus: 'unavailable' }, ai: null })).verdict, 'unverified');
  await assert.rejects(auditClaim({ claim, reference, source, ai: { runOnce: async () => ({ text: JSON.stringify({
    ...result, quotes: [{ text: 'This text is fabricated.', page: 1, section: '' }]
  }) }) } }), /引文无法/);
});

test('quote matching maps ligatures, line hyphens and fuzzy word windows back to spans and falls back by page', async () => {
  assert.equal(normalizeForMatch('The ﬁeld — “ﬂat”'), 'the field flat');
  const exact = findFuzzyMatch(['Prefix: The inter-', 'ference of ﬁelds – is measurable.'], 'The interference of fields is measurable');
  assert.equal(exact.score, 1);
  assert.deepEqual([exact.startSpan, exact.endSpan, exact.spans[0].start], [0, 1, 8]);
  const fuzzy = findFuzzyMatch(['The stationary state has a finite energy gap'], 'The stationary state exhibits a finite excitation gap');
  assert.ok(fuzzy.score >= 0.65);
  const pages = [['irrelevant'], ['Still irrelevant'], ['The coherent oscillation remains visible in the field.']];
  const readSpans = async page => pages[page - 1];
  assert.equal((await findQuotePage(3, readSpans, 'coherent oscillation remains visible', { pageHint: 1 })).page, 3);
  assert.deepEqual(await findQuotePage(3, readSpans, 'Citation not present', { pageHint: 2 }), { page: 2, match: null });
});

test('audit completion stays private until persistence releases the job', async t => {
  const service = new CitationService({ dataDir: await temporary(t) });
  await service.ready;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const write = service.write.bind(service);
  service.write = async (file, value) => {
    if (file === service.cachePath) {
      entered.resolve();
      await release.promise;
    }
    return write(file, value);
  };
  const run = { id: 'finishing', claims: [], references: [], revision: 0 };
  service.setProgress(run, 'auditing', 1, 1);
  service.runs.set(run.id, run);
  service.launch(run, async () => {});
  const done = service.jobs.get(run.id).done;
  try {
    await entered.promise;
    assert.equal(service.view(run).progress.phase, 'auditing');
    assert.equal(service.list()[0].progress.phase, 'auditing');
  } finally {
    release.resolve();
    await done;
  }
  assert.equal(service.view(run).progress.phase, 'done');
  assert.equal(service.jobs.has(run.id), false);
});

test('linked LaTeX checks and historical reruns keep same-named manuscripts in their own folders', async t => {
  const folder = await temporary(t);
  const workspace = join(folder, 'chat'), linkedWorkspace = join(folder, 'linked');
  for (const [directory, key] of [[workspace, 'original'], [linkedWorkspace, 'linked']]) {
    await mkdir(directory);
    await writeFile(join(directory, 'main.tex'), `A claim \\cite{${key}}.\n`);
  }
  const chat = { id: 'chat', workspace }, editorId = 'tex-independent';
  const links = { [chat.id]: { root: 'main.tex' } };
  const service = new CitationService({
    dataDir: join(folder, 'data'),
    store: { chat: id => id === chat.id ? chat : null, setting: () => links },
    ai: { listTargets: async () => ({}) }, fetchImpl: mockFetch
  });
  const input = { mode: 'latex', chatId: chat.id };
  const check = async (request, key) => {
    const { id } = await service.start(request);
    await service.jobs.get(id).done;
    const run = service.get(id);
    assert.equal(run.progress.phase, 'done', run.progress.error);
    assert.deepEqual(run.references.map(ref => ref.key), [key]);
    return id;
  };
  try {
    await service.ready;
    const originalRun = await check(input, 'original');
    links[chat.id] = { root: 'main.tex', workspace: linkedWorkspace };
    const boot = await service.bootstrap(chat.id);
    assert.equal(boot.latexProject.rootRel, 'main.tex');
    assert.deepEqual(boot.workspaceFiles.map(file => file.path), [join(workspace, 'main.tex')]);
    const linkedRun = await check({ ...input, workspace }, 'linked');
    await check({ ...input, rootRel: 'main.tex', workspace: linkedWorkspace }, 'original');
    await check({ mode: 'latex', fromRunId: originalRun }, 'original');

    links[editorId] = { ...links[chat.id], owner: chat.id };
    await check({ ...input, chatId: editorId }, 'linked');
    links[chat.id] = { root: 'main.tex' };
    await check({ mode: 'latex', fromRunId: linkedRun }, 'linked');
    await unlink(join(linkedWorkspace, 'main.tex'));
    await assert.rejects(service.start({ mode: 'latex', fromRunId: linkedRun }), { status: 404 });
    assert.equal((await service.bootstrap(editorId)).latexProject, null);
    await assert.rejects(service.start({ ...input, chatId: editorId }), { status: 400 });
  } finally {
    await service.close();
  }
});

test('isolated hub persists review, reuses audits, accepts PDF evidence and unloads a running plugin', { timeout: 15000 }, async t => {
  const folder = await temporary(t), dataDir = join(folder, 'data'), pluginDir = join(folder, 'plugins'), workspace = join(folder, 'workspace');
  await mkdir(pluginDir);
  await mkdir(workspace);
  await latex(workspace);
  const pluginFile = join(pluginDir, 'citation-check.mjs');
  const pluginUrl = new URL('../src/plugins/citation-check.mjs', import.meta.url).href;
  await writeFile(pluginFile, 'import { registerCitationCheck } from ' + JSON.stringify(pluginUrl) + ';\n'
    + 'export { name, inject } from ' + JSON.stringify(pluginUrl) + ';\n'
    + 'export function apply(ctx) { return registerCitationCheck(ctx, { fetchImpl: globalThis.__citationFetch }); }\n');
  globalThis.__citationFetch = mockFetch;
  let aiCalls = 0, block = false, aborted = 0;
  const entered = Promise.withResolvers();
  const hub = createHub({ port: 0, dataDir, pluginDir, registry: { list: async () => [], resolve: () => null }, pluginAi: {
    listTargets: async () => ({ companions: [], providers: [{ id: 'codex', name: 'Codex', available: true }], defaultTarget: { provider: 'codex' } }),
    async runOnce({ prompt, signal }) {
      aiCalls++;
      if (block) {
        signal.throwIfAborted();
        entered.resolve();
        await new Promise((_, reject) => signal.addEventListener('abort', () => { aborted++; reject(signal.reason); }, { once: true }));
      }
      const snippet = prompt.split('\n')[1];
      const negative = snippet.includes('remains finite'), numerical = prompt.includes('Numerical data for the transition');
      const text = negative ? secondQuote : numerical ? thirdQuote : snippet.includes('crossover') ? uploadQuote : firstQuote;
      return { text: JSON.stringify({ verdict: negative ? 'contradicted' : numerical ? 'inconclusive' : 'supported',
        attributedClaim: snippet, rationale: 'Compared to the text.', quotes: [{ text, page: 1, section: '' }] }) };
    }
  } });
  try {
    const port = await hub.listen(), base = 'http://127.0.0.1:' + port;
    const chat = hub.store.newChat({ workspace });
    hub.store.setSetting('latex.links', { [chat.id]: { root: 'paper.tex' } });
    const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
    const get = path => fetch(base + path, { headers });
    const api = async (path, data, status = 200) => {
      const response = await fetch(base + '/api/citation-check/' + path, {
        method: data ? 'POST' : 'GET', headers, body: data ? JSON.stringify(data) : undefined
      });
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    };
    const wait = async id => {
      for (let i = 0; i < 250; i++) {
        const run = await api('run?runId=' + id);
        if (run.progress.phase === 'done') return run;
        assert.notEqual(run.progress.phase, 'error', run.progress.error);
        await delay(20);
      }
      assert.fail('audit did not finish');
    };
    assert.deepEqual((await hub.plugins.manifest()).plugins.map(plugin => plugin.id), ['citation-check']);
    const page = await get('/plugins/citation-check/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /引用核查/);
    assert.equal((await get('/plugins/citation-check/pdf-pane.js')).status, 200);
    const initial = await api('bootstrap?chatId=' + chat.id);
    assert.equal(initial.latexProject.rootRel, 'paper.tex');
    assert.equal(initial.targets.defaultTarget.provider, 'codex');
    assert.ok(initial.workspaceFiles.some(file => file.name === 'paper.pdf'));
    const start = { mode: 'latex', chatId: chat.id };
    const first = await wait((await api('start', start, 202)).id);
    assert.deepEqual(first.claims.map(claim => claim.result?.verdict), ['supported', 'inconclusive', 'contradicted', 'unverified']);
    assert.deepEqual(first.claims[0].result.quotes, [{ text: firstQuote, page: 1, section: '' }]);
    const claim = first.claims[0], location = { runId: first.id, claimId: claim.id };
    const binding = { root: 'paper.tex' };
    assert.deepEqual(await api('reveal', location), { chatId: chat.id, workspace, path: claim.file, line: claim.line });
    const another = join(folder, 'another');
    await mkdir(another);
    await latex(another);
    hub.store.setSetting('latex.links', { [chat.id]: { ...binding, workspace: another } });
    await api('reveal', location, 409);
    assert.deepEqual(hub.store.setting('latex.links')[chat.id], { ...binding, workspace: another });
    hub.store.setSetting('latex.links', { [chat.id]: binding });
    assert.equal(aiCalls, 3);
    await api('review', { runId: first.id, claimId: first.claims[0].id, reviewed: true });
    const saved = JSON.parse(await readFile(join(dataDir, 'plugins', 'citation-check', 'runs', first.id + '.json'), 'utf8'));
    assert.equal(saved.claims[0].reviewed, true);
    const increment = await wait((await api('start', start, 202)).id);
    assert.equal(increment.claims[0].reviewed, true);
    assert.equal(aiCalls, 3);
    const ref = increment.references.find(item => item.key === 'c');
    assert.equal(ref.sourceStatus, 'unavailable');
    await api('upload', { runId: increment.id, refId: ref.id, filename: 'evidence.pdf', dataBase64: evidenceC.toString('base64') }, 202);
    const repaired = await wait(increment.id);
    assert.equal(repaired.claims.at(-1).result.verdict, 'supported');
    assert.equal(aiCalls, 4);
    const response = await get('/api/citation-check/pdf?kind=source&runId=' + increment.id + '&refId=' + ref.id);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), evidenceC);
    block = true;
    const inflight = await api('start', { ...start, force: true }, 202);
    await Promise.race([entered.promise, delay(4500, undefined, { ref: false }).then(() => assert.fail('model did not start'))]);
    await unlink(pluginFile);
    assert.deepEqual((await hub.plugins.reload()).removed, ['citation-check']);
    assert.ok(aborted > 0);
    const interrupted = JSON.parse(await readFile(join(dataDir, 'plugins', 'citation-check', 'runs', inflight.id + '.json'), 'utf8'));
    assert.equal(interrupted.progress.phase, 'stopped');
    assert.deepEqual((await (await get('/api/plugins')).json()).plugins, []);
    for (const path of ['/api/citation-check/bootstrap', '/api/citation-check/pdf', '/plugins/citation-check/', '/plugins/citation-check/slot.js'])
      assert.equal((await get(path)).status, 404);
  } finally {
    await hub.close();
    delete globalThis.__citationFetch;
  }
});
