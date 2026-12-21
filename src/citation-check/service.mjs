import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative } from 'node:path';
import { findTex, synctexView } from '../latex/build.mjs';
import { resolveInside, toPosix } from '../latex/project.mjs';
import { redact } from '../process.mjs';
import { auditClaim } from './auditor.mjs';
import { arxivOf, digest, doiOf, extractFromLatex, extractFromPdf, normalize } from './extract.mjs';
import { isPdf, MAX_PDF_BYTES } from './pdf-text.mjs';
import { acquireSource, atomicWrite, listDocuments, readPdf, saveSource, verifyReference } from './resolver.mjs';

const defaults = { localPdfDir: '', defaultCompanionId: '', defaultGearId: '', concurrency: 3 };
const terminal = new Set(['done', 'stopped', 'error']);
const fail = (message, status = 400) => Object.assign(Error(message), { status });
const cleanError = error => redact(String(error?.message || error)).slice(0, 500);
const fingerprint = ref => digest(JSON.stringify([ref.title, ref.authors, ref.year, ref.doi, ref.arxivId, ref.raw]));
const claimKey = claim => claim.claimHash + ':' + claim.refFingerprint;
const cacheKey = (claim, ref) => digest('v1:' + claimKey(claim) + ':' + ref.sourceHash);
function decodePdf(filename, dataBase64) {
  if (typeof filename !== 'string' || !/\.pdf$/i.test(filename) || typeof dataBase64 !== 'string' ||
      dataBase64.length > Math.ceil(MAX_PDF_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64))
    throw fail('请选择不超过 35 MB 的 PDF');
  const bytes = Buffer.from(dataBase64, 'base64');
  if (!isPdf(bytes) || bytes.length > MAX_PDF_BYTES) throw fail('PDF 文件无效');
  return bytes;
}
const asJson = async (file, fallback) => {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
};
const summary = (run, progress) => ({
  id: run.id, mode: run.mode, chatId: run.chatId, title: run.title, startedAt: run.startedAt,
  progress, reviewed: run.claims.filter(claim => claim.reviewed).length
});

function paperKey(ref) {
  const canonical = ref.verification?.canonical || {};
  const doi = doiOf(ref.doi || canonical.doi), arxiv = arxivOf(ref.arxivId || canonical.arxivId);
  return digest(doi || (arxiv ? 'arxiv:' + arxiv : 'citation:' + normalize(ref.title || ref.raw || ref.key)
    + ':' + normalize(ref.authors?.[0]) + ':' + (ref.year || '')));
}

function targetFields(value) {
  const keys = ['companionId', 'gearId', 'provider', 'model', 'effort', 'service'];
  return Object.fromEntries(keys.filter(key => typeof value?.[key] === 'string' && value[key].length <= 200 && value[key].trim())
    .map(key => [key, value[key].trim()]));
}

async function parallel(items, concurrency, signal, work) {
  let index = 0;
  const workers = Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (index < items.length) {
      signal.throwIfAborted();
      await work(items[index++]);
    }
  });
  const results = await Promise.allSettled(workers);
  signal.throwIfAborted();
  const error = results.find(result => result.status === 'rejected');
  if (error) throw error.reason;
}

export class CitationService {
  constructor({ dataDir, store, ai, fetchImpl }) {
    Object.assign(this, { dataDir, store, ai, fetchImpl });
    this.runsDir = join(dataDir, 'runs');
    this.cachePath = join(dataDir, 'cache', 'claims.json');
    this.settingsPath = join(dataDir, 'settings.json');
    this.runs = new Map();
    this.jobs = new Map();
    this.writes = new Map();
    this.paperJobs = new Map();
    this.aiPending = [];
    this.aiActive = 0;
    this.ready = this.load();
  }

  async load() {
    await Promise.all(['runs', 'papers', 'cache'].map(name => mkdir(join(this.dataDir, name), { recursive: true })));
    this.settings = { ...defaults, ...await asJson(this.settingsPath, {}) };
    this.cache = new Map(Object.entries(await asJson(this.cachePath, {})));
    for (const file of await readdir(this.runsDir)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
      const run = await asJson(join(this.runsDir, file), null).catch(() => null);
      if (run?.id + '.json' !== file || !Array.isArray(run.claims) || !Array.isArray(run.references)) continue;
      if (!terminal.has(run.progress.phase)) {
        run.progress = { ...run.progress, phase: 'stopped', error: '上次运行结束前星港已关闭。' };
        await this.save(run);
      }
      this.runs.set(run.id, run);
    }
  }

  write(file, value) {
    const body = JSON.stringify(value);
    const next = (this.writes.get(file) || Promise.resolve()).catch(() => {}).then(() => atomicWrite(file, body));
    this.writes.set(file, next);
    const forget = () => { if (this.writes.get(file) === next) this.writes.delete(file); };
    void next.then(forget, forget);
    return next;
  }

  save(run) { return this.write(join(this.runsDir, run.id + '.json'), run); }

  async directory(value) {
    if (!value) return '';
    if (typeof value !== 'string' || !isAbsolute(value) || value.length > 2048) throw fail('请输入本地目录的绝对路径');
    const path = await realpath(value).catch(() => '');
    if (!path || !(await stat(path)).isDirectory()) throw fail('本地目录不存在', 404);
    return path;
  }

  async updateSettings(input) {
    const next = { ...this.settings };
    if ('localPdfDir' in input) next.localPdfDir = await this.directory(input.localPdfDir);
    if ('concurrency' in input) {
      const count = Number(input.concurrency);
      if (!Number.isInteger(count) || count < 1 || count > 6) throw fail('并发数须为 1–6');
      next.concurrency = count;
    }
    for (const key of ['defaultCompanionId', 'defaultGearId']) {
      if (key in input) next[key] = typeof input[key] === 'string' ? input[key].slice(0, 200) : '';
    }
    this.settings = next;
    await this.write(this.settingsPath, next);
    this.dispatchAI();
    return next;
  }

  chat(id) {
    if (!id) return null;
    if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) throw fail('对话无效');
    let chat = this.store.chat(id);
    if (!chat) {
      const ownerId = this.store.setting('latex.links', {})?.[id]?.owner;
      const owner = ownerId && this.store.chat(ownerId);
      if (owner) chat = { ...owner, id };
    }
    if (!chat || chat.options?.desk) throw fail('找不到对话', 404);
    return chat;
  }

  async latexProject(chat) {
    if (!chat) return null;
    const link = this.store.setting('latex.links', {})?.[chat.id];
    const workspace = link?.workspace || chat.workspace;
    if (!link?.root || !workspace) return null;
    const root = await resolveInside(workspace, link.root).catch(() => null);
    return root ? { workspace: root.root, rootRel: root.rel } : null;
  }

  async files(chat, directory) {
    const root = directory ? await this.directory(directory) : chat?.workspace;
    const paths = root ? await listDocuments(root, { limit: 400 }) : [];
    return paths.map(path => ({ path, relative: toPosix(relative(root, path)), name: basename(path),
      mode: extname(path).toLowerCase() === '.tex' ? 'latex' : 'pdf' }));
  }

  list() { return [...this.runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(run => summary(run, this.visibleProgress(run))); }
  get(id) {
    const run = this.runs.get(id);
    if (!run) throw fail('核查记录不存在', 404);
    return run;
  }
  visibleProgress(run) {
    return this.jobs.get(run.id)?.finishing?.progress || run.progress;
  }

  view(run) {
    const { workspace, originPdf, localPdfDir, docKey, manuscriptHash, ...publicRun } = run;
    return { ...publicRun, ...this.jobs.get(run.id)?.finishing, manuscriptAvailable: Boolean(manuscriptHash) };
  }

  async bootstrap(chatId) {
    const chat = this.chat(chatId);
    const [targets, latexProject, workspaceFiles] = await Promise.all([this.ai.listTargets(), this.latexProject(chat), this.files(chat)]);
    return { targets, settings: this.settings, latexProject, recentRuns: this.list().slice(0, 60), workspaceFiles };
  }

  async inputTarget(input) {
    const target = targetFields(input);
    if (target.companionId || target.provider) return target;
    if (this.settings.defaultCompanionId) return targetFields({
      companionId: this.settings.defaultCompanionId, gearId: this.settings.defaultGearId
    });
    return targetFields((await this.ai.listTargets()).defaultTarget);
  }

  setProgress(run, phase, current = 0, total = 0, error = '') {
    run.progress = { phase, current, total, error };
    this.touch(run);
  }
  touch(run) { run.revision++; run.updatedAt = new Date().toISOString(); }

  launch(run, work) {
    if (this.closed) throw fail('插件正在卸载', 503);
    if (this.jobs.has(run.id)) throw fail('该记录已有任务运行', 409);
    const controller = new AbortController(), { signal } = controller;
    const job = { controller, done: null, finishing: null };
    const finish = (phase, error = '') => {
      const { current, total } = run.progress;
      // Persist terminal progress while the public phase still reflects the held lock.
      job.finishing = { progress: run.progress, revision: run.revision, updatedAt: run.updatedAt };
      this.setProgress(run, signal.aborted ? 'stopped' : phase, current, total, signal.aborted ? '' : error);
    };
    job.done = Promise.resolve().then(() => work(signal)).then(
      () => finish('done'), error => finish('error', cleanError(error))
    ).then(async () => {
      await Promise.all([this.save(run), this.write(this.cachePath, Object.fromEntries(this.cache))]);
    }).catch(error => {
      this.setProgress(run, 'error', run.progress.current, run.progress.total, cleanError(error));
    }).finally(() => this.jobs.delete(run.id));
    this.jobs.set(run.id, job);
    return this.view(run);
  }

  async start(input) {
    if (!['latex', 'pdf'].includes(input.mode)) throw fail('请选择 LaTeX 或 PDF 文档');
    const priorLatex = input.mode === 'latex' && input.fromRunId ? this.get(input.fromRunId) : null;
    if (priorLatex && (priorLatex.mode !== 'latex' || !priorLatex.workspace)) throw fail('找不到历史 LaTeX 文稿', 404);
    const chat = this.chat(priorLatex ? priorLatex.chatId : input.chatId);
    let workspace = '', path = '', manuscript = null, docKey;
    if (input.mode === 'latex') {
      let project;
      if (priorLatex) project = { workspace: priorLatex.workspace, rootRel: priorLatex.path };
      else if (input.rootRel) project = chat?.workspace && { workspace: chat.workspace, rootRel: input.rootRel };
      else project = await this.latexProject(chat);
      if (!project) throw fail('对话尚未关联 LaTeX 工程');
      const target = await resolveInside(project.workspace, project.rootRel);
      workspace = target.root;
      path = target.rel;
      if (!/\.tex$/i.test(path)) throw fail('请选择 .tex 主文件');
    } else if (input.manuscript) {
      manuscript = decodePdf(input.manuscript.filename, input.manuscript.dataBase64);
      path = basename(input.manuscript.filename);
      docKey = digest(JSON.stringify(['uploaded', chat?.id, path]));
    } else if (input.fromRunId) {
      const prior = this.get(input.fromRunId);
      if (prior.mode !== 'pdf' || !prior.manuscriptHash) throw fail('找不到历史 PDF', 404);
      manuscript = await this.pdf(prior.id, 'manuscript');
      path = prior.path;
      docKey = prior.docKey;
    } else {
      if (typeof input.pdfPath !== 'string' || !/\.pdf$/i.test(input.pdfPath) || input.pdfPath.length > 2048) throw fail('请选择 PDF 文件');
      if (isAbsolute(input.pdfPath)) path = await realpath(input.pdfPath).catch(() => '');
      else if (chat?.workspace) path = (await resolveInside(chat.workspace, input.pdfPath)).file;
      if (!path || !(await stat(path)).isFile()) throw fail('找不到 PDF 文件', 404);
    }
    docKey ||= digest(JSON.stringify([input.mode, workspace, path]));
    if (this.closed) throw fail('插件正在卸载', 503);
    if ([...this.jobs.keys()].some(id => this.runs.get(id)?.docKey === docKey)) throw fail('该文档已有核查任务运行', 409);
    const prior = this.list().filter(row => this.runs.get(row.id).docKey === docKey).map(row => this.runs.get(row.id));
    const now = new Date().toISOString();
    const run = { id: randomUUID(), docKey, chatId: chat?.id || '', workspace, mode: input.mode, path, title: basename(path),
      references: [], claims: [], revision: 0, startedAt: now, updatedAt: now, target: targetFields(input.target) };
    this.setProgress(run, 'extracting');
    this.runs.set(run.id, run);
    return this.launch(run, async signal => {
      run.localPdfDir = input.localPdfDir === undefined ? this.settings.localPdfDir : await this.directory(input.localPdfDir);
      run.target = await this.inputTarget(input.target);
      await this.save(run);
      await this.execute(run, prior, input.force === true, signal, manuscript);
    });
  }

  async execute(run, prior, force, signal, manuscript) {
    const document = run.mode === 'latex'
      ? await extractFromLatex({ workspace: run.workspace, rootRel: run.path, signal })
      : await extractFromPdf({ pdfPath: manuscript || run.path, signal });
    if (document.pdfPath) {
      run.originPdf = run.mode === 'latex' ? document.pdfPath : null;
      const bytes = manuscript || await readPdf(document.pdfPath, signal);
      run.manuscriptHash = digest(bytes);
      await atomicWrite(join(this.runsDir, run.id + '.pdf'), bytes);
    }
    if (document.claims.length > 2500 || document.references.length > 1200) throw fail('文档引用数量超过单次核查上限');
    const olderRefs = new Map(), reviewed = new Map();
    for (const previous of prior) {
      for (const ref of previous.references) {
        if (ref.verification?.canonical && !olderRefs.has(ref.fingerprint)) olderRefs.set(ref.fingerprint, ref.verification);
      }
      const seen = new Map();
      for (const claim of previous.claims) {
        const key = claimKey(claim), index = (seen.get(key) || 0) + 1;
        seen.set(key, index);
        if (!reviewed.has(key + ':' + index)) reviewed.set(key + ':' + index, claim.reviewed);
      }
    }
    run.references = document.references.map((ref, i) => ({ ...ref, id: 'ref-' + (i + 1), fingerprint: fingerprint(ref), count: 0 }));
    const byKey = new Map(run.references.map(ref => [ref.key, ref])), occurrences = new Map();
    run.claims = document.claims.map((claim, i) => {
      const ref = byKey.get(claim.refKey);
      ref.count++;
      const row = { ...claim, id: 'claim-' + (i + 1), refId: ref.id, refFingerprint: ref.fingerprint };
      const key = claimKey(row), index = (occurrences.get(key) || 0) + 1;
      occurrences.set(key, index);
      return { ...row, reviewed: reviewed.get(key + ':' + index) === true, result: null };
    });
    const { concurrency } = this.settings;
    const network = { fetchImpl: this.fetchImpl, signal };
    this.setProgress(run, 'resolving', 0, run.references.length);
    await this.save(run);
    await parallel(run.references, concurrency, signal, async ref => {
      ref.verification = (!force && olderRefs.get(ref.fingerprint)) || await verifyReference(ref, network);
      ref.paperKey = paperKey(ref);
      run.progress.current++; this.touch(run);
    });
    const localFiles = run.localPdfDir ? await listDocuments(run.localPdfDir, { pattern: /\.pdf$/i, signal }) : [];
    this.setProgress(run, 'fetching', 0, run.references.length);
    await this.save(run);
    const sources = new Map();
    await parallel(run.references, concurrency, signal, async ref => {
      const source = ref.count ? await this.source(ref, { ...network, localFiles }) : null;
      if (source) sources.set(ref.id, source);
      this.reflectSource(ref, source);
      run.progress.current++; this.touch(run);
    });
    await this.audit(run, run.claims, sources, { force, signal, target: run.target });
  }

  async withPaper(ref, signal, work) {
    const path = join(this.dataDir, 'papers', ref.paperKey);
    const next = (this.paperJobs.get(path) || Promise.resolve()).catch(() => {}).then(() => {
      signal.throwIfAborted();
      return work(path);
    });
    this.paperJobs.set(path, next);
    try { return await next; } finally { if (this.paperJobs.get(path) === next) this.paperJobs.delete(path); }
  }
  source(ref, options) {
    return this.withPaper(ref, options.signal, paperDir => acquireSource(ref, { ...options, paperDir }));
  }

  reflectSource(ref, source) {
    ref.sourceStatus = source?.sourceStatus || 'unused';
    ref.sourceHash = source?.sourceHash || '';
    ref.sourceReadable = Boolean(source?.pages.some(page => page.text.trim()));
    ref.sourceReason = source?.reason || (source && !ref.sourceReadable ? 'PDF 缺少可提取文字。可补传可搜索的版本。' : '');
  }

  dispatchAI() {
    while (this.aiPending.length && this.aiActive < this.settings.concurrency) {
      const { work, resolve, reject, signal } = this.aiPending.shift();
      if (signal.aborted) { reject(signal.reason); continue; }
      this.aiActive++;
      void Promise.resolve().then(work).then(resolve, reject).finally(() => { this.aiActive--; this.dispatchAI(); });
    }
  }
  useAI(work, signal) {
    return new Promise((resolve, reject) => {
      this.aiPending.push({ work, resolve, reject, signal });
      this.dispatchAI();
    });
  }

  async audit(run, claims, sources, { force, signal, target }) {
    this.setProgress(run, 'auditing', 0, claims.length);
    await this.save(run);
    const refs = new Map(run.references.map(ref => [ref.id, ref])), pending = new Map();
    await parallel(claims, this.settings.concurrency, signal, async claim => {
      const ref = refs.get(claim.refId), source = sources.get(ref.id);
      const key = cacheKey(claim, ref), cached = !force && this.cache.get(key);
      try {
        if (cached) claim.result = cached;
        else {
          if (!pending.has(key)) {
            const work = () => auditClaim({ claim, reference: ref, source, ai: this.ai, target, signal });
            const result = source.pages.some(page => page.text) ? this.useAI(work, signal) : work();
            pending.set(key, result);
          }
          claim.result = await pending.get(key);
          signal.throwIfAborted();
          if (this.cache.size >= 12000) this.cache.delete(this.cache.keys().next().value);
          this.cache.set(key, claim.result);
        }
      } catch (error) {
        signal.throwIfAborted();
        claim.result = { verdict: 'unverified', attributedClaim: claim.snippet, quotes: [], rationale: '核查失败，可对本条重试。' };
        claim.error = cleanError(error);
      }
      run.progress.current++;
      if (claim.result && !claim.error) delete claim.error;
      this.touch(run);
      if (run.progress.current % 12 === 0) await this.save(run);
    });
  }

  async review({ runId, claimId, reviewed }) {
    const run = this.get(runId), claim = run.claims.find(item => item.id === claimId);
    if (!claim) throw fail('论断不存在', 404);
    if (typeof reviewed !== 'boolean') throw fail('审阅状态无效');
    claim.reviewed = reviewed;
    this.touch(run);
    await this.save(run);
    return this.view(run);
  }

  stop(runId) {
    const run = this.get(runId);
    this.jobs.get(runId)?.controller.abort();
    return this.view(run);
  }

  async delete(runId) {
    this.get(runId);
    const job = this.jobs.get(runId);
    job?.controller.abort();
    await job?.done.catch(() => {});
    await this.writes.get(join(this.runsDir, runId + '.json'));
    this.runs.delete(runId);
    await Promise.all(['.json', '.pdf'].map(ext => rm(join(this.runsDir, runId + ext), { force: true })));
    return { deleted: runId };
  }

  async upload({ runId, refId, filename, dataBase64, autoReaudit = true }) {
    const run = this.get(runId), ref = run.references.find(item => item.id === refId);
    if (this.jobs.has(runId)) throw fail('请等待当前任务结束后上传', 409);
    if (!ref?.paperKey) throw fail('参考文献尚未解析', 404);
    const bytes = decodePdf(filename, dataBase64);
    if (this.closed) throw fail('插件正在卸载', 503);
    // Reserve this run while validating the PDF so a concurrent retry cannot use stale evidence.
    const controller = new AbortController(), { signal } = controller;
    const done = this.withPaper(ref, signal, path => saveSource(path, bytes, 'uploaded', { signal })).then(async source => {
      signal.throwIfAborted();
      this.reflectSource(ref, source);
      for (const claim of run.claims.filter(item => item.refId === refId)) {
        claim.result = null; claim.reviewed = false; delete claim.error;
      }
      this.touch(run);
      await this.save(run);
      return source;
    });
    this.jobs.set(runId, { controller, done });
    let source;
    try { source = await done; }
    catch (error) { throw fail(cleanError(error), signal.aborted ? 499 : 400); }
    finally { this.jobs.delete(runId); }
    if (!autoReaudit) return this.view(run);
    const claims = run.claims.filter(claim => claim.refId === refId);
    this.setProgress(run, 'auditing', 0, claims.length);
    return this.launch(run, signal => this.audit(run, claims, new Map([[refId, source]]), { force: false, signal, target: run.target }));
  }

  async reaudit({ runId, claimId, refId, target }) {
    const run = this.get(runId);
    if (this.jobs.has(runId)) throw fail('该记录已有任务运行', 409);
    const claims = run.claims.filter(claim => (!claimId || claimId === claim.id) && (!refId || refId === claim.refId));
    if ((!claimId && !refId) || !claims.length) throw fail('请选择论断或参考文献', 404);
    this.setProgress(run, 'auditing', 0, claims.length);
    return this.launch(run, async signal => {
      const selected = Object.keys(targetFields(target)).length ? await this.inputTarget(target) : run.target;
      const refs = new Set(claims.map(claim => claim.refId)), sources = new Map();
      for (const ref of run.references.filter(item => refs.has(item.id))) {
        const source = await this.source(ref, { localPdfDir: run.localPdfDir, fetchImpl: this.fetchImpl, signal });
        // A new source revision invalidates all results based on the old PDF.
        if (source.sourceHash !== ref.sourceHash) {
          for (const claim of run.claims.filter(item => item.refId === ref.id)) {
            claim.result = null; claim.reviewed = false; delete claim.error;
          }
        }
        sources.set(ref.id, source);
        this.reflectSource(ref, source);
      }
      for (const claim of claims) delete claim.error;
      await this.audit(run, claims, sources, { force: true, signal, target: selected });
    });
  }

  async pdf(runId, kind, refId, signal) {
    const run = this.get(runId);
    if (kind === 'manuscript' && run.manuscriptHash) return readPdf(join(this.runsDir, run.id + '.pdf'), signal);
    const ref = run.references.find(item => item.id === refId);
    if (kind === 'source' && ref?.sourceHash) {
      return readPdf(join(this.dataDir, 'papers', ref.paperKey, 'source-' + ref.sourceHash + '.pdf'), signal);
    }
    throw fail('所选 PDF 暂不可用', 404);
  }

  async revealTarget(runId, claimId) {
    const run = this.get(runId), claim = run.claims.find(item => item.id === claimId);
    if (run.mode !== 'latex' || !claim?.file || !run.chatId) throw fail('文件不存在', 404);
    const chat = this.chat(run.chatId);
    const link = this.store.setting('latex.links', {})?.[chat.id];
    const workspace = link?.workspace || chat.workspace;
    const directory = link?.root && workspace && await realpath(workspace).catch(() => null);
    if (!directory || directory !== run.workspace) throw fail('当前 TeX 项目与这条核查记录的目录不同。', 409);
    return { chatId: chat.id, workspace, path: claim.file, line: claim.line };
  }

  async synctex(runId, claimId) {
    const run = this.get(runId), claim = run.claims.find(item => item.id === claimId);
    if (run.mode !== 'latex' || !claim?.file || !run.originPdf) return { boxes: [] };
    const [file, tools, info] = await Promise.all([
      resolveInside(run.workspace, claim.file), findTex(), stat(run.originPdf).catch(() => null)
    ]);
    if (!info || !tools?.synctex) return { boxes: [] };
    const bytes = await readPdf(run.originPdf).catch(() => null);
    if (!bytes || digest(bytes) !== run.manuscriptHash) return { boxes: [] };
    const boxes = await synctexView({ synctex: tools.synctex, pdf: run.originPdf, file: file.file, line: claim.line }).catch(() => []);
    return { boxes };
  }

  async close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.allSettled([this.ready, ...[...this.jobs.values()].map(job => job.done), ...this.writes.values()]);
  }
}
