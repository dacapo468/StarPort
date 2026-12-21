import { createPdfPane } from './pdf-pane.js';

const $ = id => document.getElementById(id);
const fill = (text, values = {}) => String(text ?? '').replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? String(values[key]) : match);
const LOCAL_EN = { '文档': 'Document', '伙伴': 'Companion' };
const SYSTEM_RATIONALES = new Set([
  '缺少被引文献全文或可读文字，无法核实该论断。请上传该文献的可搜索 PDF 后补审。',
  '核查失败，可对本条重试。'
]);
const isEn = () => globalThis.StarportI18n?.language === 'en';
const t = (text, values) => isEn() && Object.hasOwn(LOCAL_EN, text)
  ? fill(LOCAL_EN[text], values)
  : (globalThis.StarportI18n?.t(text, values) ?? fill(text, values));
const translateNotice = text => {
  const value = String(text ?? '');
  if (!isEn()) return value;
  const failed = /^请求失败（(\d+)）$/.exec(value);
  if (failed) return t('请求失败（{status}）', { status: failed[1] });
  return globalThis.StarportI18n?.notice(value) ?? value;
};
const formatMismatch = text => {
  if (!isEn()) return text;
  const year = /^年份不一致（文稿 (.+?)，来源 (.+?)）$/.exec(text);
  return year ? t('年份不一致（文稿 {manuscript}，来源 {source}）', { manuscript: year[1], source: year[2] }) : translateNotice(text);
};
const formatRationale = text => SYSTEM_RATIONALES.has(text) ? t(text) : text;
const chatId = new URLSearchParams(location.search).get('chat') || '';
const meta = document.querySelector('meta[name="hub-token"]');
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('starport-latex') : null;
const phases = { extracting: '抽取引用', resolving: '校验文献', fetching: '查找全文', auditing: '核查中',
  done: '已完成', stopped: '已停止', error: '核查出错' };
const verdicts = { supported: 'Supported', inconclusive: 'Inconclusive', contradicted: 'Contradicted', unverified: 'Unverified' };
const metadata = { verified: 'Verified', mismatch: 'Metadata Mismatch', not_found: 'Not Found' };
const sourceStatus = { arxiv_tex: 'arXiv PDF + TeX', arxiv: 'arXiv PDF', oa: '开放获取 PDF', local: '本地 PDF',
  uploaded: '已补传 PDF', unavailable: '缺少全文', unused: '正文未引用' };
const finished = new Set(['done', 'stopped', 'error']);
const choices = new Map(), quoteIndexes = new Map();
let run, initial, poll, busy = false, tab = 'claims', refFilter = '', currentRef, currentClaim,
  pdfKind = 'manuscript', pdfTurn = 0, pendingUpload, added = 0, lastNotice = '',
  pdfEmpty = { key: '打开文档后在此查看原稿与被引原文。', error: '' };

const pane = createPdfPane({
  container: $('pdf-container'), viewerEl: $('pdf-viewer'), fallback: $('pdf-fallback'), scaleLabel: $('scale'), token: () => meta.content
});
const active = () => Boolean(run && !finished.has(run.progress.phase));
const el = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const button = (text, action, { className = '', disabled = false } = {}) => {
  const node = el('button', text, className);
  node.type = 'button';
  node.disabled = disabled;
  node.addEventListener('click', action);
  return node;
};
const option = (value, label, disabled = false) => Object.assign(el('option', label), { value, disabled });
const addQuery = (route, query) => route + '?' + new URLSearchParams(query);

async function api(route, { method = 'GET', data, retry = true } = {}) {
  const response = await fetch('/api/citation-check/' + route, { method, cache: 'no-store',
    headers: { 'X-Hub-Token': meta.content, ...(data ? { 'Content-Type': 'application/json' } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}) });
  if ((response.status === 401 || response.status === 403) && retry) {
    const page = await fetch('/', { cache: 'no-store' });
    const token = /name="hub-token" content="([a-f0-9]{64})"/.exec(await page.text())?.[1];
    if (token && token !== meta.content) { meta.content = token; return api(route, { method, data, retry: false }); }
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.error || '请求失败（' + response.status + '）');
  return result;
}
const post = (route, data) => api(route, { method: 'POST', data });
function tell(text = '') {
  lastNotice = text ? String(text) : '';
  const shown = lastNotice ? translateNotice(lastNotice) : '';
  $('notice').textContent = shown;
  $('notice').hidden = !shown;
}
function renderPdfEmpty() {
  $('pdf-empty').textContent = pdfEmpty.error
    ? t('PDF 打开失败：{error}', { error: translateNotice(pdfEmpty.error) })
    : t(pdfEmpty.key);
}
async function action(work) {
  if (busy) return;
  busy = true; updateControls(); tell();
  try { await work(); }
  catch (error) { tell(error.message); }
  finally { busy = false; updateControls(); }
}

function addChoice(key, title, value) {
  if (choices.has(key)) return;
  choices.set(key, value);
  $('document').append(option(key, title));
}
function addHistory(items) {
  for (const item of items) addChoice('run:' + item.id, t('记录 · {title} · {time}', { title: item.title, time: item.startedAt.slice(0, 16).replace('T', ' ') }), { historical: item });
}
function selectFiles(items) {
  for (const file of items) addChoice('path:' + file.path, file.relative, file.mode === 'latex'
    ? { mode: 'latex', rootRel: file.relative, chatId } : { mode: 'pdf', pdfPath: file.path, chatId });
}
function fillGears(preferred = '') {
  const { companions, providers } = initial.targets, selected = $('companion').value;
  const person = companions.find(item => item.id === selected);
  const available = person?.gears || [];
  $('gear').replaceChildren(...(person
    ? available.map(gear => option(gear.id, [gear.name, gear.model, gear.effort].filter(Boolean).join(' · '), !gear.available))
    : [option('', providers.some(provider => 'provider:' + provider.id === selected) ? t('工具默认') : t('请选择伙伴'))]));
  const next = available.find(gear => gear.id === preferred && gear.available) || available.find(gear => gear.available);
  if (next) $('gear').value = next.id;
  $('gear').disabled = !person || !next;
  updateControls();
}
function fillTargets(selectedComp, selectedGear) {
  const { targets, settings } = initial, preferred = targets.defaultTarget || {};
  $('companion').replaceChildren(option('', t('请选择执行者')),
    ...targets.companions.map(companion => option(companion.id, companion.name, !companion.gears.some(gear => gear.available))),
    ...targets.providers.filter(provider => provider.available).map(provider => option('provider:' + provider.id, t('{name} · 默认', { name: provider.name }))));
  if (selectedComp === '') {
    $('companion').value = '';
    fillGears('');
    return;
  }
  const wished = selectedComp ?? (settings.defaultCompanionId || preferred.companionId || (preferred.provider && 'provider:' + preferred.provider));
  const enabled = [...$('companion').options].find(item => item.value === wished && !item.disabled);
  if (enabled) $('companion').value = enabled.value;
  else $('companion').value = [...$('companion').options].find(item => item.value && !item.disabled)?.value || '';
  fillGears(selectedGear ?? (settings.defaultGearId || preferred.gearId));
}
function selectedTarget() {
  const id = $('companion').value;
  if (id.startsWith('provider:')) return { provider: id.slice(9) };
  return id ? { companionId: id, gearId: $('gear').value } : {};
}
function updateControls() {
  const choice = choices.get($('document').value), selected = Boolean($('companion').value);
  const supported = choice && (!choice.historical || run?.id === choice.historical.id);
  $('start').disabled = busy || active() || !supported || !selected;
  $('force').disabled = $('start').disabled;
  $('stop').disabled = busy || !active();
  $('start').textContent = t(run && choice ? '增量重审' : '开始核查');
}

function renderProgress() {
  const progress = run?.progress;
  $('progress-text').textContent = progress
    ? [phases[progress.phase] ? t(phases[progress.phase]) : '', progress.total ? progress.current + ' / ' + progress.total : '',
      t('已审阅 {count}', { count: run.claims.filter(item => item.reviewed).length })].filter(Boolean).join(' · ')
    : t(initial ? '等待核查' : '准备中');
  $('progress').max = progress?.total || 1;
  if (active() && !progress.total) $('progress').removeAttribute('value');
  else $('progress').value = progress?.current || 0;
  if (progress?.error) tell(progress.error);
  updateControls();
}

function renderMath(node, text) {
  const value = String(text || '');
  const formulas = /\$\$([^]*?)\$\$|(?<!\\)\$([^$\n]+?)(?<!\\)\$|(?<!\\)\\\(([^]*?)\\\)|(?<!\\)\\\[([^]*?)\\\]/g;
  let cursor = 0;
  for (const match of value.matchAll(formulas)) {
    node.append(document.createTextNode(value.slice(cursor, match.index)));
    const span = el('span');
    if (globalThis.katex) {
      const displayMode = match[1] !== undefined || match[4] !== undefined;
      globalThis.katex.render(match[1] ?? match[2] ?? match[3] ?? match[4], span,
        { displayMode, throwOnError: false, trust: false, maxExpand: 100, maxSize: 8 });
    } else span.textContent = match[0];
    node.append(span);
    cursor = match.index + match[0].length;
  }
  node.append(document.createTextNode(value.slice(cursor)));
}
function field(label, value) {
  const section = el('section', '', 'field');
  const body = el('p', '', 'math');
  renderMath(body, value);
  section.append(el('h4', label), body);
  return section;
}
const badge = (status, descriptions) => el('span', descriptions[status] || t('待处理'), 'badge ' + (status || ''));
const citeTitle = ref => ref?.title || ref?.verification?.canonical?.title || ref?.raw || ref?.key || '';
const sourceFor = refId => run?.references.find(ref => ref.id === refId);
const pdfUrl = (kind, ref) => '/api/citation-check/' + addQuery('pdf', {
  runId: run.id, kind, ...(ref ? { refId: ref.id, v: ref.sourceHash } : {})
});

async function viewPdf(kind, ref) {
  const mine = ++pdfTurn;
  pdfKind = kind;
  if (ref) currentRef = ref.id;
  $('manuscript').setAttribute('aria-pressed', String(kind === 'manuscript'));
  $('source').setAttribute('aria-pressed', String(kind === 'source'));
  $('source').disabled = !sourceFor(currentRef)?.sourceHash;
  $('source-label').textContent = kind === 'source' ? citeTitle(ref) : run?.title || '';
  $('source-label').title = $('source-label').textContent;
  $('reveal').hidden = !currentClaim?.file || !run?.chatId;
  const url = run && (kind === 'manuscript' ? run.manuscriptAvailable : ref?.sourceHash) ? pdfUrl(kind, ref) : null;
  $('pdf-empty').hidden = Boolean(url);
  pdfEmpty = {
    key: run && !url ? (kind === 'manuscript' ? '原稿 PDF 暂不可用。LaTeX 工程可先在编辑器中编译。' : '该文献暂无可显示的 PDF。')
      : '打开文档后在此查看原稿与被引原文。',
    error: ''
  };
  renderPdfEmpty();
  try { return (await pane.open(url, { keepPosition: true })) && mine === pdfTurn; }
  catch (error) {
    if (mine === pdfTurn) {
      pdfEmpty = { key: '', error: error.message };
      $('pdf-empty').hidden = false;
      renderPdfEmpty();
    }
    return false;
  }
}
async function reveal(claim = currentClaim) {
  if (!claim?.file || !run?.chatId || !channel) return;
  const runId = run.id;
  try {
    const target = await post('reveal', { runId, claimId: claim.id });
    if (run?.id === runId && currentClaim === claim) channel.postMessage({ type: 'reveal', ...target, focus: true });
  } catch (error) {
    if (run?.id === runId && currentClaim === claim) tell(error.message);
  }
}
async function locate(claim) {
  currentClaim = claim;
  const id = run.id;
  const opened = await viewPdf('manuscript');
  if (run?.id !== id || currentClaim !== claim || pdfKind !== 'manuscript') return;
  if (!claim.file) {
    if (claim.page && opened) await pane.highlightQuote(claim.snippet, { pageHint: claim.page }).catch(error => tell(error.message));
    return;
  }
  if (!opened) { await reveal(claim); return; }
  try {
    const { boxes } = await post('synctex', { runId: id, claimId: claim.id });
    if (run?.id === id && currentClaim === claim && pdfKind === 'manuscript') {
      if (boxes.length) await pane.showBoxes(boxes);
      else await reveal(claim);
    }
  } catch (error) { tell(error.message); }
}
async function revealQuote(claim, ref) {
  currentClaim = claim;
  const quote = claim.result?.quotes[quoteIndexes.get(claim.id) || 0];
  if (quote && await viewPdf('source', ref)) {
    try { await pane.highlightQuote(quote.text, { pageHint: quote.page }); }
    catch (error) { tell(error.message); }
  }
}

function quotePanel(claim) {
  const panel = el('section', '', 'field quotes'), quote = el('blockquote'), counter = el('span'), quotes = claim.result.quotes;
  let index = Math.min(quotes.length - 1, quoteIndexes.get(claim.id) || 0);
  const back = button('‹', () => advance(-1)), next = button('›', () => advance(1));
  back.setAttribute('aria-label', t('上一条引文'));
  next.setAttribute('aria-label', t('下一条引文'));
  function advance(step) {
    index = Math.max(0, Math.min(quotes.length - 1, index + step));
    quoteIndexes.set(claim.id, index);
    const item = quotes[index];
    quote.textContent = item.text;
    counter.textContent = t('{current} / {total} · 第 {page} 页', { current: index + 1, total: quotes.length, page: item.page }) + (item.section ? ' · ' + item.section : '');
    back.disabled = !index;
    next.disabled = index === quotes.length - 1;
  }
  const nav = el('div', '', 'quote-nav');
  nav.append(back, counter, next);
  panel.append(el('h4', 'SOURCE QUOTE'), quote, nav);
  advance(0);
  return panel;
}

async function encodeFile(file) {
  if (!file || file.size > 35 * 1024 * 1024 || !/\.pdf$/i.test(file.name)) throw Error('请选择不超过 35 MB 的 PDF');
  const reader = new FileReader();
  const { promise, resolve, reject } = Promise.withResolvers();
  reader.onload = () => resolve({ filename: file.name, dataBase64: String(reader.result).split(',', 2)[1] });
  reader.onerror = () => reject(Error('无法读取 PDF 文件'));
  reader.readAsDataURL(file);
  return promise;
}
function upload(ref, file) {
  if (!file || active()) return;
  return action(async () => {
    const loaded = await encodeFile(file);
    setRun(await post('upload', { runId: run.id, refId: ref.id, ...loaded, autoReaudit: true }));
  });
}
function dropTarget(ref) {
  const node = button(t('拖入 PDF 或点击补传'), () => {
    pendingUpload = ref.id;
    $('source-file').value = '';
    $('source-file').click();
  }, { className: 'drop', disabled: active() || !ref.paperKey });
  node.addEventListener('dragover', event => { event.preventDefault(); if (!node.disabled) node.classList.add('drag'); });
  node.addEventListener('dragleave', () => node.classList.remove('drag'));
  node.addEventListener('drop', event => {
    event.preventDefault(); node.classList.remove('drag');
    if (!node.disabled) void upload(ref, event.dataTransfer.files[0]);
  });
  return node;
}
function retry(data) {
  return action(async () => setRun(await post('reaudit', { runId: run.id, target: selectedTarget(), ...data })));
}
function showReference(ref) {
  tab = 'refs'; refFilter = ref.id; $('search').value = ''; $('filter').value = 'all'; renderResults();
}
function claimCard(claim, ref) {
  const article = el('article', '', 'result'), head = el('div', '', 'result-head');
  const place = claim.file ? claim.file + ':' + claim.line : t('第 {page} 页', { page: claim.page });
  const link = button(place, () => void locate(claim), { className: 'position' });
  link.title = place;
  head.append(link, badge(claim.result?.verdict, verdicts));
  const excerpt = el('p', '', 'excerpt math');
  renderMath(excerpt, claim.context || claim.snippet);
  article.append(head, excerpt);
  if (claim.result) article.append(field('ATTRIBUTED CLAIM', claim.result.attributedClaim));
  const refLine = el('div', '', 'reference-line');
  refLine.append(el('p', '[' + ref.key + '] ' + citeTitle(ref)));
  article.append(refLine);
  if (claim.result) {
    article.append(field('RATIONALE', formatRationale(claim.result.rationale)));
    if (claim.result.quotes?.length) article.append(quotePanel(claim));
  }
  if (claim.error) article.append(el('p', translateNotice(claim.error), 'reference-meta'));
  if (ref.sourceReadable === false && ref.sourceStatus !== 'unused') article.append(dropTarget(ref));
  const controls = el('div', '', 'result-actions');
  const reviewed = button(claim.reviewed ? t('已审阅 ✓') : 'Mark as reviewed', () => void action(async () => {
    setRun(await post('review', { runId: run.id, claimId: claim.id, reviewed: !claim.reviewed }));
  }), { disabled: !claim.result });
  reviewed.dataset.reviewed = claim.reviewed;
  controls.append(
    button('View evidence in source', () => void revealQuote(claim, ref), { disabled: !claim.result?.quotes?.length || !ref.sourceHash }),
    button('Go to reference', () => showReference(ref)),
    reviewed, button(t('单条重审'), () => void retry({ claimId: claim.id }), { disabled: active() || !ref.paperKey })
  );
  article.append(controls);
  return article;
}
function referenceCard(ref) {
  const article = el('article', '', 'result'), head = el('div', '', 'result-head');
  head.append(el('h3', '[' + ref.key + '] ' + citeTitle(ref)), badge(ref.verification?.status, metadata));
  const canonical = ref.verification?.canonical, result = canonical || ref;
  const metaText = [result.authors?.join(', '), result.year, result.venue, result.doi].filter(Boolean).join(' · ');
  article.append(head);
  if (metaText) article.append(el('p', metaText, 'reference-meta'));
  if (ref.verification?.mismatchDetails?.length) article.append(el('p', ref.verification.mismatchDetails.map(formatMismatch).join(isEn() ? '; ' : '；')));
  const citedText = ref.count === 1 ? t('引用 1 次') : t('引用 {count} 次', { count: ref.count });
  article.append(el('p', [sourceStatus[ref.sourceStatus] ? t(sourceStatus[ref.sourceStatus]) : '', citedText].filter(Boolean).join(' · '), 'reference-meta'));
  if (ref.sourceReason) article.append(el('p', translateNotice(ref.sourceReason)));
  const actions = el('div', '', 'result-actions');
  actions.append(button(t('查看全文 PDF'), () => void viewPdf('source', ref), { disabled: !ref.sourceHash }),
    button(t('重审这篇文献'), () => void retry({ refId: ref.id }), { disabled: active() || !ref.paperKey || !ref.count }));
  article.append(actions, dropTarget(ref));
  return article;
}
function renderResults() {
  const results = $('results'), refs = run?.references || [], claims = run?.claims || [], byRef = new Map(refs.map(ref => [ref.id, ref]));
  $('claim-count').textContent = claims.length;
  $('ref-count').textContent = refs.length;
  $('claims-tab').setAttribute('aria-pressed', String(tab === 'claims'));
  $('refs-tab').setAttribute('aria-pressed', String(tab === 'refs'));
  const counts = new Map();
  for (const claim of claims) {
    const key = claim.result?.verdict;
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
    if (!claim.reviewed) counts.set('unreviewed', (counts.get('unreviewed') || 0) + 1);
  }
  for (const item of $('filter').options) {
    const label = verdicts[item.value] || t(item.value === 'all' ? '全部' : '未审阅');
    item.textContent = label + ' · ' + (item.value === 'all' ? claims.length : counts.get(item.value) || 0);
  }
  $('filter').disabled = tab === 'refs';
  const state = $('filter').value, search = $('search').value.trim().toLowerCase();
  const matches = values => !search || values.filter(Boolean).join(' ').toLowerCase().includes(search);
  const view = tab === 'claims' ? claims.filter(claim => {
    const ref = byRef.get(claim.refId);
    const visible = state === 'all' || (state === 'unreviewed' ? !claim.reviewed : claim.result?.verdict === state);
    return visible && matches([claim.snippet, claim.context, claim.result?.attributedClaim, claim.refKey, citeTitle(ref)]);
  }).map(claim => claimCard(claim, byRef.get(claim.refId))) : refs.filter(ref =>
    (!refFilter || refFilter === ref.id) && matches([ref.key, citeTitle(ref), ref.authors?.join(' '), ref.doi])).map(referenceCard);
  if (refFilter && tab === 'refs') view.unshift(button(t('显示全部参考文献'), () => { refFilter = ''; renderResults(); }, { className: 'text-action' }));
  const scroll = results.scrollTop, element = document.activeElement, restore = results.contains(element);
  const label = restore ? element.textContent : '';
  results.replaceChildren(...(view.length ? view : [el('p', t(run
    ? active() ? '核查结果将在这里更新。' : '没有匹配的条目。'
    : '选择文档和执行伙伴，开始核查。'), 'empty')]));
  results.scrollTop = scroll;
  if (restore && !element.isConnected) {
    const buttons = Array.from(results.querySelectorAll('button'));
    const visible = buttons.find(node => node.textContent === label && !node.disabled && node.getBoundingClientRect().top >= results.getBoundingClientRect().top);
    (visible || results).focus({ preventScroll: true });
  }
}

function schedulePoll() {
  clearTimeout(poll);
  if (!active()) return;
  const id = run.id;
  poll = setTimeout(async () => {
    try {
      const snapshot = await api(addQuery('run', { runId: id }));
      if (run?.id === id) setRun(snapshot);
    } catch (error) {
      if (run?.id === id) {
        tell(error.message);
        schedulePoll();
      }
    }
  }, 700);
}
function setRun(snapshot) {
  const before = run, changed = before?.id !== snapshot.id;
  if (!changed && before.revision > snapshot.revision) return;
  run = snapshot;
  if (changed) {
    currentRef = currentClaim = null; refFilter = ''; quoteIndexes.clear(); pdfKind = 'manuscript';
    $('results').scrollTop = 0;
  }
  if (changed || before.revision !== run.revision) {
    renderResults();
    const ref = sourceFor(currentRef);
    if (changed || before.manuscriptAvailable !== run.manuscriptAvailable ||
        (pdfKind === 'source' && ref?.sourceHash !== before.references.find(item => item.id === currentRef)?.sourceHash)) {
      void viewPdf(pdfKind, ref);
    }
  }
  renderProgress();
  schedulePoll();
  if (finished.has(run.progress.phase) && (changed || before.progress.phase !== run.progress.phase))
    void api('runs').then(addHistory).catch(() => {});
}

function choosePath(path) {
  if (!/\.pdf$/i.test(path)) { tell('请选择 PDF 文件'); return; }
  const key = 'path:' + path;
  addChoice(key, path.split(/[\\/]/).at(-1), { mode: 'pdf', pdfPath: path, chatId });
  $('document').value = key;
  $('browse').close(); tell(); updateControls();
}
function start(force) {
  return action(async () => {
    const source = choices.get($('document').value);
    if (!source) throw Error('请选择文档');
    const { historical, localFile, ...input } = source;
    if (historical?.mode === 'latex') {
      input.mode = 'latex'; input.fromRunId = historical.id;
    } else if (historical) {
      input.mode = run.mode; input.chatId = run.chatId;
      if (/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(run.path)) input.pdfPath = run.path;
      else input.fromRunId = run.id;
    }
    if (localFile) input.manuscript = await encodeFile(localFile);
    setRun(await post('start', { ...input, target: selectedTarget(), force }));
  });
}

$('document').addEventListener('change', () => {
  const saved = choices.get($('document').value)?.historical;
  if (saved) void action(async () => setRun(await api(addQuery('run', { runId: saved.id }))));
  updateControls();
});
$('companion').addEventListener('change', () => fillGears());
$('start').addEventListener('click', () => void start(false));
$('force').addEventListener('click', () => void start(true));
$('stop').addEventListener('click', () => void action(async () => setRun(await post('stop', { runId: run.id }))));
$('claims-tab').addEventListener('click', () => { tab = 'claims'; refFilter = ''; renderResults(); });
$('refs-tab').addEventListener('click', () => { tab = 'refs'; refFilter = ''; renderResults(); });
$('filter').addEventListener('change', renderResults);
$('search').addEventListener('input', () => { refFilter = ''; renderResults(); });
$('manuscript').addEventListener('click', () => void viewPdf('manuscript'));
$('source').addEventListener('click', () => void viewPdf('source', sourceFor(currentRef)));
$('reveal').addEventListener('click', () => void reveal());
$('zoom-in').addEventListener('click', pane.zoomIn);
$('zoom-out').addEventListener('click', pane.zoomOut);
$('fit').addEventListener('click', pane.fit);
$('pdf-theme').addEventListener('click', () => $('pdf-theme').setAttribute('aria-pressed', String(pane.toggleTheme())));
$('settings-open').addEventListener('click', () => {
  if (!initial) return;
  $('local-dir').value = initial.settings.localPdfDir;
  $('concurrency').value = initial.settings.concurrency;
  $('save-target').checked = false;
  $('settings').showModal();
});
$('settings-form').addEventListener('submit', event => {
  event.preventDefault();
  void action(async () => {
    const target = selectedTarget();
    initial.settings = await api('settings', { method: 'PUT', data: {
      localPdfDir: $('local-dir').value.trim(), concurrency: Number($('concurrency').value),
      ...($('save-target').checked ? { defaultCompanionId: target.companionId || '', defaultGearId: target.gearId || '' } : {})
    } });
    $('settings').close();
  });
});
for (const dismiss of document.querySelectorAll('[data-dismiss]')) dismiss.addEventListener('click', () => dismiss.closest('dialog').close());
$('browse-open').addEventListener('click', () => $('browse').showModal());
$('path-pick').addEventListener('click', () => choosePath($('manual-path').value.trim().replace(/^"|"$/g, '')));
$('file-pick').addEventListener('click', () => { $('manuscript-file').value = ''; $('manuscript-file').click(); });
$('dir-scan').addEventListener('click', () => void action(async () => {
  const files = await api(addQuery('files', { chatId, directory: $('browse-dir').value.trim() }));
  $('browse-list').replaceChildren(...files.filter(file => file.mode === 'pdf').map(file => option(file.path, file.relative)));
  $('browse-list').selectedIndex = $('browse-list').options.length ? 0 : -1;
  $('browse-pick').disabled = !$('browse-list').value;
}));
$('browse-pick').addEventListener('click', () => choosePath($('browse-list').value));
$('manuscript-file').addEventListener('change', () => {
  const localFile = $('manuscript-file').files[0];
  if (!localFile) return;
  const key = 'file:' + ++added;
  addChoice(key, localFile.name, { mode: 'pdf', localFile, chatId });
  $('document').value = key; $('browse').close(); updateControls();
});
$('source-file').addEventListener('change', () => {
  const ref = sourceFor(pendingUpload);
  if (ref) void upload(ref, $('source-file').files[0]);
  pendingUpload = null;
});

const divider = $('divider');
function resize(value) {
  const percent = Math.max(25, Math.min(75, Math.round(value)));
  $('split').style.setProperty('--left', percent + '%');
  divider.setAttribute('aria-valuenow', percent);
}
divider.addEventListener('pointerdown', event => divider.setPointerCapture(event.pointerId));
divider.addEventListener('pointermove', event => {
  if (!divider.hasPointerCapture(event.pointerId)) return;
  const area = $('split').getBoundingClientRect();
  resize((event.clientX - area.left) * 100 / area.width);
});
divider.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  resize(Number(divider.getAttribute('aria-valuenow')) + (event.key === 'ArrowLeft' ? -2 : 2));
});
function translatePage() {
  document.documentElement.lang = isEn() ? 'en' : 'zh-CN';
  document.title = t('引用核查 · 星港');
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);
  for (const node of document.querySelectorAll('[data-i18n-aria-label]')) node.setAttribute('aria-label', t(node.dataset.i18nAriaLabel));
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder);
  if (!$('scale').textContent.endsWith('%')) $('scale').textContent = t('适应宽度');
  const firstOpt = $('document').options[0];
  if (firstOpt && firstOpt.value === '') firstOpt.textContent = t('选择文档');
  if (initial) {
    const docSel = $('document').value, compSel = $('companion').value, gearSel = $('gear').value;
    for (const opt of $('document').options) {
      const item = choices.get(opt.value);
      if (opt.value === 'linked' && initial.latexProject) opt.textContent = t('关联 LaTeX · {path}', { path: initial.latexProject.rootRel });
      else if (item?.historical) opt.textContent = t('记录 · {title} · {time}', { title: item.historical.title, time: item.historical.startedAt.slice(0, 16).replace('T', ' ') });
    }
    $('document').value = docSel;
    fillTargets(compSel, gearSel);
  }
  renderPdfEmpty();
  pane.refreshText();
  if (run) renderResults();
  else {
    const empty = $('results').querySelector('p.empty');
    if (empty) empty.textContent = t('选择文档和执行伙伴，开始核查。');
  }
  if (lastNotice) tell(lastNotice);
  renderProgress();
}
window.addEventListener('storage', event => {
  if (event.key === 'starport-theme') document.documentElement.dataset.theme = event.newValue || 'sea';
  if (event.key === 'starport-language' || event.key === null) globalThis.StarportI18n?.setLanguage(event.newValue);
});
window.addEventListener('starport-language-changed', translatePage);
window.addEventListener('pagehide', event => {
  clearTimeout(poll);
  if (!event.persisted) { channel?.close(); void pane.close(); }
});
window.addEventListener('pageshow', event => { if (event.persisted) schedulePoll(); });

async function boot() {
  translatePage();
  $('document').append(option('', t('选择文档')));
  initial = await api(addQuery('bootstrap', { chatId }));
  if (initial.latexProject) {
    addChoice('linked', t('关联 LaTeX · {path}', { path: initial.latexProject.rootRel }), { mode: 'latex', chatId });
    $('document').value = 'linked';
  }
  selectFiles(initial.workspaceFiles);
  addHistory(initial.recentRuns);
  fillTargets(); renderProgress();
}
void boot().catch(error => tell(error.message));
