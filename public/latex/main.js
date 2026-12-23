// LaTeX editor page, for one conversation (?chat=<id>). Starport shows it docked beside the
// conversation (in a frame, ?embed=1&place=left|right) or in its own window. Files are saved to disk
// as you type and built with the computer's TeX; a selection goes to the conversation's composer as a
// quote card, over a BroadcastChannel shared with Starport's page (public/latex-dock.js).
import { createSource } from './source.js?v=0.2.22';
import { mergeLines } from './diff.js';
import { createPdf, pdfToImage } from './pdf-view.js?v=12';
import { refineSyncTex } from './synctex-refine.js?v=6';
import { createSnip } from './pdf-snip.js';
import { createVisual } from './visual.js?v=0.2.4';
import { buildTree, byName, createTree } from './tree.js?v=1';

import { createLatexWindows, DOCK_SIDE_KEY, DOCK_UNAVAILABLE, findLatexDock, POPUP_BLOCKED, requestId, waitForLatexMessage } from './windows.js';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const chatId = params.get('chat') || '';
const standalone = params.get('standalone') === '1' && /^tex-[\da-f-]{36}$/.test(chatId);
const embedded = params.get('embed') === '1' && window.parent !== window;
const inWorld = embedded && params.get('world') === '1';
const windowId = !embedded ? requestId() : null;
const moveCursor = new URLSearchParams(location.hash.slice(1));
let initialReference = null;
if (moveCursor.has('open')) {
  try { initialReference = JSON.parse(moveCursor.get('open')); } catch {}
  history.replaceState(null, '', location.pathname + location.search);
}
let place = embedded ? (params.get('place') === 'left' ? 'left' : 'right') : 'window';
let token = document.querySelector('meta[name="hub-token"]')?.content || '';
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('starport-latex') : null;
const fill = (text, values = {}) => String(text).replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');
const t = (text, values) => globalThis.StarportI18n?.t(text, values) ?? fill(text, values);
document.documentElement.classList.toggle('embedded', embedded);
document.documentElement.classList.toggle('in-world', inWorld);

const store = {
  get: (key, fallback = null) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } },
  set: (key, value) => { try { localStorage.setItem(key, value); } catch {} }
};
const pdfThemeKey = 'starport-latex-pdf-theme';
const state = {
  project: null, path: null, file: null, dirty: false, saving: null, conflict: null,
  build: null, shownBuild: 0, pdfId: 0, auto: store.get('starport-latex-auto') !== '0', view: store.get('starport-latex-view', 'split'), visual: store.get('starport-latex-visual') !== '0'
};
let source = null, pdf = null, tree = null, visual = null, saveTimer = null, cursorTimer = null, selectionTimer = null, lastLine = 1;
let pendingWorldEditorFocus = false, editorReady = null;
let pluginEnabled = !document.body.classList.contains('plugin-disabled'), booted = false;
const latexKeys = globalThis.StarportLatexKeybinds;
let toPdfBinding = latexKeys.readKeybind();

function updateToPdfTitle() {
  $('#to-pdf').title = t('在 PDF 中找到光标所在的位置 · {shortcut}', {
    shortcut: latexKeys.formatLatexShortcut(toPdfBinding)
  });
}

function refreshToPdfBinding() {
  toPdfBinding = latexKeys.readKeybind();
  updateToPdfTitle();
}

function openEditorSearch() {
  if (!pluginEnabled || !source || !state.path || $('#work').hidden || !$('#setup').hidden ||
      document.body.classList.contains('choosing')) return false;
  if (state.view === 'pdf') setView('split');
  source.openSearch();
  return true;
}

window.addEventListener('keydown', event => {
  if (!pluginEnabled || document.hidden ||
      event.isComposing || event.keyCode === 229 || event.key === 'Process') return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
      !event.getModifierState?.('AltGraph') &&
      (event.code === 'KeyF' || (typeof event.key === 'string' && event.key.toLowerCase() === 'f'))) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    if (!event.repeat) openEditorSearch();
  }
}, true);

window.addEventListener('message', ({ origin, data }) => {
  if (origin === location.origin && data?.type === 'starport-latex-search') openEditorSearch();
});

// Own the shortcut before CodeMirror, form controls or the browser can act on it.
window.addEventListener('keydown', event => {
  if (!pluginEnabled || document.hidden || !document.hasFocus() ||
      event.isComposing || event.keyCode === 229 || event.key === 'Process' ||
      !latexKeys.matchesLatexShortcut(event, toPdfBinding)) return;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation?.();
  if (!event.repeat && state.path && state.view !== 'pdf' &&
      !$('#work').hidden && $('#setup').hidden && !document.body.classList.contains('choosing') &&
      source?.isSourceFocused(event.target)) void toPdf();
}, true);
addEventListener('storage', event => {
  if (event.key === latexKeys.KEYBIND_STORAGE_KEY || event.key === null) refreshToPdfBinding();
  if (event.key === 'starport-language') {
    globalThis.StarportI18n?.setLanguage(event.newValue);
    translatePage();
  }
});
channel?.addEventListener('message', ({ data }) => {
  if (data?.type === 'keybinds') refreshToPdfBinding();
});

function focusWorldTalkFromTex() {
  if (!inWorld) return;
  pendingWorldEditorFocus = false;
  try { document.activeElement?.blur?.(); } catch {}
  window.parent.postMessage({ type: 'starport-world-tex-switch', targetPane: 'talk', chatId }, location.origin);
}

function requestLocalEditorFocus() {
  try { window.focus(); } catch {}
  if (source) {
    pendingWorldEditorFocus = false;
    source.focus();
  } else {
    pendingWorldEditorFocus = true;
  }
}

if (inWorld) {
  window.addEventListener('keydown', event => {
    if (!pluginEnabled || event.ctrlKey || event.metaKey || event.altKey ||
        event.isComposing || event.keyCode === 229 || event.key === 'Process') return;
    const isShiftTab = event.shiftKey && (event.key === 'Tab' || event.code === 'Tab');
    const isEscape = event.key === 'Escape' && !event.shiftKey;
    if (!isShiftTab && !isEscape) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    if (event.repeat) return;
    if (isEscape && embedded && window.parent && window.parent !== window) {
      // Embedded co-read pane: Esc closes the whole world talk drawer (handled by the parent world page).
      try { document.activeElement?.blur?.(); } catch {}
      try { window.parent.postMessage({ type: 'starport-world-tex-escape', chatId }, location.origin); return; } catch {}
    }
    focusWorldTalkFromTex();
  }, true);
}

// The zoom box: shows the PDF's zoom, and takes a typed one.
let shownZoom = '100%';
function showZoom(scale) {
  const box = $('#zoom-level'), typing = box.value !== shownZoom;
  shownZoom = Math.round(scale * 100) + '%';
  if (!typing) box.value = shownZoom;
}
function applyZoom() {
  const box = $('#zoom-level');
  if (box.value === shownZoom) return;
  // NFKC: a Chinese input method may type full-width digits.
  const [, percent] = /^(\d+(?:\.\d+)?)\s*%?$/.exec(box.value.normalize('NFKC').trim()) || [];
  if (percent) pdf?.zoomTo(percent / 100);
  box.value = shownZoom;
}

function translatePage() {
  if (!embedded) document.documentElement.lang = globalThis.StarportI18n?.language === 'en' ? 'en' : 'zh-CN';
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);
  for (const node of document.querySelectorAll('[data-i18n-aria-label]')) node.setAttribute('aria-label', t(node.dataset.i18nAriaLabel));
  updateToPdfTitle();
}
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter(Boolean));
  return node;
}
let toastTimer = null;
function toast(message) {
  let node = $('.toast');
  if (!node) document.body.append((node = el('div', { class: 'toast', role: 'status' })));
  node.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 3200);
}

// Starport changes its token when it restarts; the page fetches the new one once and tries again.
let refreshingToken = null;
async function refreshToken(previous = token) {
  if (previous !== token) return true;
  refreshingToken ??= (async () => {
    const response = await fetch(location.pathname + location.search, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) return false;
    const fresh = /name="hub-token" content="([^"]+)"/.exec(await response.text())?.[1];
    if (!fresh || fresh === token) return false;
    token = fresh;
    const meta = $('meta[name="hub-token"]');
    if (meta) meta.content = fresh;
    state.pdfId = 0; state.shownBuild = 0; pdfFailed = null;
    return true;
  })().finally(() => { refreshingToken = null; });
  return refreshingToken;
}
async function request(path, { method = 'GET', body, query = {}, keepalive = false }, binary = false, retried = false) {
  const url = new URL('/api/latex/' + path, location.origin);
  const workspace = state.project?.workspace;
  if (workspace && path !== 'project' && path !== 'open-reference') {
    if (method === 'GET') query = { ...query, workspace: query.workspace ?? workspace };
    else body = { ...body, workspace: body?.workspace ?? workspace };
  }
  if (method === 'GET') { url.searchParams.set('chatId', chatId); for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value); }
  const sentToken = token;
  const response = await fetch(url, {
    method, keepalive, cache: 'no-store',
    ...(keepalive ? {} : { signal: AbortSignal.timeout(path === 'figure' ? 60000 : 15000) }),
    headers: { 'X-Hub-Token': sentToken, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify({ chatId, ...body }) })
  });
  if ((response.status === 401 || response.status === 403) && !retried && !keepalive && (await refreshToken(sentToken).catch(() => false)))
    return request(path, { method, body, query, keepalive }, binary, true);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(new Error(t(data.error || '请求失败 ({status})', { status: response.status })), { status: response.status, data, needsLua: !!data.needsLua });
  }
  return binary ? { type: response.headers.get('content-type') || '', data: await response.arrayBuffer(), sentToken } : response.json();
}
const api = (path, options = {}) => request(path, options);
const bytes = (path, options = {}) => request(path, options, true);
const post = (message) => channel?.postMessage({ chatId, ...message });

// --- choosing the main file ------------------------------------------------------------------
function mainFilePicker(files, current, pick) {
  const breadcrumbs = el('nav', { class: 'picker-path', 'aria-label': t('主文件路径') });
  const entries = el('ul', { class: 'candidates' });
  function showFolder(trail, focus = false) {
    const folder = trail.at(-1);
    const crumbs = trail.map((dir, index) => {
      const name = dir.name || t('工作目录');
      return dir === folder
        ? el('span', { text: name, 'aria-current': 'location', tabindex: '-1' })
        : el('button', { type: 'button', text: name, onclick: () => showFolder(trail.slice(0, index + 1), true) });
    });
    const folders = [...folder.dirs.values()].sort(byName).map(dir => el('li', {}, [
      el('button', { type: 'button', class: 'tree-row folder', onclick: () => showFolder([...trail, dir], true) }, [
        el('span', { class: 'chevron', 'aria-hidden': 'true' }),
        el('span', { class: 'tree-name', text: dir.name })
      ])
    ]));
    const tex = folder.files.sort(byName).map(file => {
      const active = file.path === current;
      return el('li', {}, [
        el('button', { type: 'button', class: 'tree-row file' + (active ? ' current' : ''), title: file.path, onclick: () => pick(file.path) }, [
          el('span', { class: 'chevron', 'aria-hidden': 'true' }),
          el('span', { class: 'tree-name', text: file.name }),
          active ? el('span', { class: 'tree-badge', text: t('主文件') }) : null
        ])
      ]);
    });
    breadcrumbs.replaceChildren(...crumbs);
    entries.replaceChildren(...folders, ...tex);
    entries.scrollTop = 0;
    if (focus) crumbs.at(-1).focus();
  }
  showFolder([buildTree(files)]);
  return el('div', { class: 'main-file-picker' }, [breadcrumbs, entries]);
}
function renderSetup(data) {
  const setup = $('#setup');
  $('#work').hidden = true; $('#problems').hidden = true; setup.hidden = false;
  document.body.classList.add('choosing');
  const pick = async root => {
    try {
      await save();
      if (state.dirty || state.conflict) { toast(state.conflict ? t('请先处理文件冲突') : t('未保存')); return; }
      const project = await buildRequest('link', { root });
      if (project) { state.project = project; await start(); }
    }
    catch (error) { toast(error.message); }
  };
  const input = el('input', { type: 'text', placeholder: 'paper/main.tex', 'aria-label': t('主文件路径') });
  setup.replaceChildren(...[
    el('h1', { text: t('选择这个对话的主文件') }),
    el('p', { text: data.missing ? t('原来的主文件 {path} 找不到了，请重新选择。', { path: data.missing }) : t('主文件是含 \\documentclass 的那个 .tex 文件。编译、预览和跳转都从它开始。') }),
    el('p', { class: 'workspace', text: data.workspace }),
    data.candidates?.length
      ? mainFilePicker(data.candidates, data.root, pick)
      : el('p', { text: t('工作目录里没有找到含 \\documentclass 的 .tex 文件。可以在下面填写路径，或先让模型建一个。') }),
    el('form', { class: 'other', onsubmit: event => { event.preventDefault(); if (input.value.trim()) pick(input.value.trim()); } }, [
      input, el('button', { type: 'submit', class: 'action', text: t('使用这个文件') }),
      data.current ? el('button', { type: 'button', class: 'action subtle', text: t('取消'), onclick: () => { setup.hidden = true; document.body.classList.remove('choosing'); $('#work').hidden = false; renderProblems(); } }) : null
    ]),
    data.tex === false ? el('p', { text: t('本机还没有找到 TeX（latexmk）。可以先编辑源码；要编译，请安装 TeX Live 或 MiKTeX。') }) : null
  ].filter(Boolean));
}

// --- files -------------------------------------------------------------------------------------
// The tree shows the whole working folder; the folders down to the file being edited open by
// themselves. Beside a narrow source pane it opens over the source
// and closes once a file is picked; on a wide one it stays open beside it if the user left it so.
const treeOpenKey = 'starport-latex-tree';
const treeWidthKey = 'starport-latex-tree-width';
const defaultTreeWidth = 220;
const minTreeWidth = 150;
const minSourceWidth = 260;
const treeHandleWidth = 6;
const sourceWidth = () => $('.source-pane').clientWidth;
const overlay = () => sourceWidth() < 560;
let wideTreeOpen = store.get(treeOpenKey, '1') === '1';
let treeWidth = Number(store.get(treeWidthKey)) || defaultTreeWidth;
function applyTreeWidth(width = treeWidth) {
  const max = Math.max(minTreeWidth, Math.min(600, sourceWidth() - minSourceWidth - treeHandleWidth));
  const fitted = Math.min(max, Math.max(minTreeWidth, Math.round(width)));
  $('#tree-pane').style.setProperty('--tree-width', fitted + 'px');
  const handle = $('#tree-resize');
  handle.setAttribute('aria-valuemin', minTreeWidth);
  handle.setAttribute('aria-valuemax', max);
  handle.setAttribute('aria-valuenow', fitted);
  return fitted;
}
function renderFiles() {
  const project = state.project;
  if (!project?.root || !tree) return;
  const files = project.files || [];
  tree.render({
    base: '', root: project.root, current: state.path,
    files: !state.path || files.includes(state.path) ? files : [state.path, ...files],
    errors: new Set((state.build?.state === 'idle' && state.build.errors || []).map(e => e.file).filter(Boolean))
  });
  $('#tree-title').textContent = String(project.workspace || '').split(/[\\/]/).filter(Boolean).pop() || t('工作目录');
  $('#tree-title').title = project.workspace || '';
  const parts = (state.path || '').split('/');
  $('#file-label').textContent = parts.length > 2 ? '…/' + parts.slice(-2).join('/') : state.path || '';
  $('#tree-toggle').title = (state.path ? state.path + '\n' : '') + t('显示或收起文件列表');
  $('#tree-toggle').disabled = false;
}
function showTree(open, { remember = true } = {}) {
  const pane = $('#tree-pane');
  if (open && state.view === 'pdf') setView('split');
  const narrow = overlay();
  pane.classList.toggle('overlay', open && narrow);
  pane.hidden = !open;
  $('#tree-toggle').setAttribute('aria-expanded', String(open));
  if (remember && !narrow) {
    wideTreeOpen = open;
    store.set(treeOpenKey, open ? '1' : '0');
  }
  if (open) { refreshFiles(); tree?.reveal(state.path || ''); }
}
// When the source pane narrows (split view, a narrower dock) a tree beside it steps aside, and it
// comes back when there is room again, if the user had it open.
function fitTree() {
  const pane = $('#tree-pane');
  if (!tree || !state.project?.root || !$('#setup').hidden || state.view === 'pdf') return;
  if (overlay()) {
    if (!pane.hidden && !pane.classList.contains('overlay')) showTree(false, { remember: false });
    return;
  }
  applyTreeWidth();
  const open = !pane.hidden;
  if (open !== wideTreeOpen) showTree(wideTreeOpen, { remember: false });
  else pane.classList.remove('overlay');
}
function setupTreeResize() {
  const handle = $('#tree-resize');
  const pane = $('#tree-pane');
  const rememberWidth = () => store.set(treeWidthKey, String(treeWidth));
  const resize = width => {
    treeWidth = applyTreeWidth(width);
    rememberWidth();
  };
  handle.addEventListener('dblclick', () => resize(defaultTreeWidth));
  handle.addEventListener('keydown', event => {
    const width = pane.offsetWidth;
    const target = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: minTreeWidth, End: Infinity }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    resize(target);
  });
  let drag = null;
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, width: pane.offsetWidth };
    handle.classList.add('dragging');
    document.body.classList.add('dragging');
    event.preventDefault();
  });
  handle.addEventListener('pointermove', event => {
    if (drag?.id === event.pointerId) applyTreeWidth(drag.width + event.clientX - drag.x);
  });
  handle.addEventListener('lostpointercapture', () => {
    if (drag && !pane.hidden && !overlay() && pane.offsetWidth !== drag.width) resize(pane.offsetWidth);
    else applyTreeWidth();
    drag = null;
    handle.classList.remove('dragging');
    document.body.classList.remove('dragging');
  });
}
// Files a model added since appear without reopening the editor.
let refreshing = null;
function refreshFiles() {
  refreshing ??= api('project')
    .then(data => { if (data.root && data.root === state.project?.root && data.workspace === state.project.workspace) { state.project = { ...state.project, files: data.files, engine: data.engine }; renderFiles(); } })
    .catch(() => {})
    .finally(() => { refreshing = null; });
  return refreshing;
}
let fileRequest = 0, editorFocusRevision = 0;
window.addEventListener('blur', () => { editorFocusRevision++; });
async function openFile(path, { line, column, focus = true, context, file, preserveMain = false, current = () => true } = {}) {
  const request = ++fileRequest;
  const focusRevision = editorFocusRevision;
  const wanted = () => request === fileRequest && current() && !source.view.compositionStarted;
  const reveal = text => {
    const takeFocus = focus && focusRevision === editorFocusRevision && document.hasFocus();
    if (!line) { if (takeFocus) source.focus(); return; }
    const location = context ? refineSyncTex(text, line, context) : { line };
    source.reveal(location.line, { column: location.column ?? column, length: location.length, focus: takeFocus });
  };
  if (!wanted()) return;
  if ($('#tree-pane').classList.contains('overlay')) showTree(false);
  if (path === state.path && state.file) { reveal(context ? source.text() : null); return; }
  if (state.dirty) await save();
  if (!wanted()) return;
  if (state.conflict) { toast(t('请先处理文件冲突')); renderFiles(); return; }
  if (state.dirty) { renderFiles(); return; }
  let data;
  try { data = file ?? await api('file', { query: { path } }); }
  catch (error) { if (wanted()) { toast(error.message); renderFiles(); } return; }
  if (!wanted()) return;
  state.path = data.path; state.file = data; state.dirty = false;
  state.diskTrouble = null; manualError = ''; renderBuild();
  if ($('#banner').dataset.kind === 'disk') hideBanner();
  visual?.setFile(data.path);
  source.load(data.text);
  publishSelection(null);
  store.set('starport-latex-file:' + chatId, data.path);
  renderFiles(); tree?.reveal(data.path); renderSave(); diagnose();
  reveal(data.text);
  presence();
  if (!preserveMain) await followMain(data.path, data.text);
}
// A file that is a document of its own (an uncommented \documentclass) becomes the main file when
// it is opened, so building, the PDF and SyncTeX follow what is being edited. A part brought in
// with \input keeps the main file as it is. Opening the old one again switches back.
const STANDALONE = /^[^%\n]*\\documentclass\b/m;
async function followMain(path, text) {
  if (!state.project?.root || path === state.project.root || !/\.tex$/i.test(path) || !STANDALONE.test(text.slice(0, 16384))) return;
  let data;
  try { data = await buildRequest('link', { root: path }); }
  catch (error) { toast(error.message); return; }
  if (!data?.root || path !== state.path) return;
  applyProject(data, { autoOpen: true });
  toast(t('主文件已换成 {path}', { path }));
}
async function chooseRoot() {
  await save();
  try { renderSetup({ ...(await api('project', { query: { choose: '1' } })), current: true }); } catch (error) { toast(error.message); }
}
function renderSave(note) {
  const node = $('#save-state');
  node.classList.toggle('dirty', state.dirty || !!state.conflict);
  node.textContent = note || (state.conflict ? t('有冲突') : state.saving ? t('正在保存…') : state.dirty ? t('未保存') : state.file ? t('已保存') : '');
}
function scheduleSave() {
  state.dirty = true; renderSave();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!source.view.compositionStarted) void save();
  }, 1000);
}
async function save({ force = false, keepalive = false } = {}) {
  clearTimeout(saveTimer);
  if (state.saving) return state.saving;
  if (!pluginEnabled || !state.path || !state.file || (state.conflict && !force)) return;
  if (!state.dirty && !force) return;
  state.saving = (async () => {
    let rebases = 0;
    do {
      const version = source.version(), text = source.text();
      const body = { path: state.path, text: state.file.eol === 'crlf' ? text.replace(/\r?\n/g, '\r\n') : text, baseHash: state.file.hash, force };
      try {
        const data = await api('file', { method: 'PUT', body, keepalive });
        state.file = { ...state.file, text, hash: data.hash, mtime: data.mtime, size: data.size };
        state.dirty = source.version() !== version;
        state.conflict = null; state.diskTrouble = null; hideBanner();
        manualError = ''; renderBuild();
        force = false;
        rebases = 0;
      } catch (error) {
        if (error.status !== 409 || keepalive || ++rebases > 3) { toast(error.message); return; }
        if (!await changedOnDisk({ duringSave: true })) return;
      }
    } while (pluginEnabled && state.dirty && !keepalive && !source.view.compositionStarted);
    if (state.auto && !manualBuild && !state.dirty) void compile();
  })().finally(() => { state.saving = null; renderSave(); });
  renderSave();
  return state.saving;
}
const lf = text => text.replace(/\r\n?/g, '\n');
// The file changed on disk (a model, another editor). Its changes are loaded in place; unsaved edits
// here are kept and saved on top, unless the two touch the same lines: then the user decides.
async function changedOnDisk({ duringSave = false } = {}) {
  const path = state.path, base = state.file;
  let data;
  try { data = await api('file', { query: { path } }); }
  catch (error) { if (path === state.path) showDiskTrouble(error.message); return; }
  if (path !== state.path || !base || state.file !== base || source.view.compositionStarted ||
      (state.saving && !duringSave)) return;
  if ($('#banner').dataset.kind === 'disk') hideBanner();
  state.diskTrouble = null;
  if (data.hash === base.hash) {
    state.file = { ...base, mtime: data.mtime, size: data.size };
    if (state.dirty && !state.conflict && !duringSave) await save();
    return !state.conflict;
  }
  const mine = source.text(), theirs = lf(data.text);
  const merged = state.dirty || state.conflict ? mergeLines(lf(state.file.text ?? ''), mine, theirs) : theirs;
  if (merged === null) { state.conflict = data; showConflict(); return; }
  const changed = source.merge(merged);
  if (changed) source.redrawVisual();
  state.file = data;
  if (state.conflict) { state.conflict = null; hideBanner(); }
  state.dirty = merged !== theirs;
  if (state.dirty && !duringSave) await save();
  renderSave(changed ? t('已载入外部修改（第 {from}–{to} 行）', changed) : undefined);
  setTimeout(() => renderSave(), 5000);
  return true;
}
// A change on disk that cannot be shown here (not UTF-8, too large, moved away): say so once, rather
// than going on showing the old text as if it were current.
function showDiskTrouble(message) {
  if (state.diskTrouble?.message === message) return;
  state.diskTrouble = { message };
  const banner = $('#banner');
  if (state.conflict || (!banner.hidden && banner.dataset.kind !== 'lua' && banner.dataset.kind !== 'disk')) return;
  banner.dataset.kind = 'disk'; banner.hidden = false;
  banner.replaceChildren(el('p', { text: t('{path} 在磁盘上变了，但编辑器载入不了：{error}。这里显示的还是之前的内容。', { path: state.path, error: message }) }));
}
function showConflict() {
  const banner = $('#banner');
  if (banner.dataset.kind === 'conflict' && !banner.hidden) { renderSave(); return; }
  banner.dataset.kind = 'conflict'; banner.hidden = false;
  banner.replaceChildren(
    el('p', { text: t('{path} 在别处被修改了（可能是模型或其他编辑器），和这里没保存的改动改到了同一处。', { path: state.path }) }),
    el('button', { type: 'button', text: t('载入磁盘上的版本'), onclick: async () => {
      try {
        const data = await api('file', { query: { path: state.path } });
        state.conflict = null; state.dirty = false; state.file = data;
        if (source.merge(data.text)) source.redrawVisual();
        hideBanner(); renderSave();
      }
      catch (error) { toast(error.message); }
    } }),
    el('button', { type: 'button', text: t('用我的版本覆盖'), onclick: () => { state.dirty = true; save({ force: true }); } })
  );
  renderSave();
}
function hideBanner() { const banner = $('#banner'); banner.hidden = true; delete banner.dataset.kind; banner.replaceChildren(); }
// LuaLaTeX reads outside the main file's folder, so it waits for the user's own yes (build.mjs).
async function allowLua(allowed) {
  try {
    const data = await buildRequest('lua', { allowed, root: state.project?.root });
    if (!data) return;
    state.project = { ...state.project, luaAllowed: data.allowed };
    visual?.clearFigures(); source?.redrawVisual();
    if ($('#banner').dataset.kind === 'lua') hideBanner();
    $('#lua-revoke').hidden = !data.allowed;
    onBuild(data.build);
  } catch (error) { toast(error.message); }
}
function renderLua() {
  const banner = $('#banner'), needed = !!state.build?.needsLua && !state.conflict;
  if (banner.dataset.kind === 'lua' && !needed) { hideBanner(); return; }
  if (!needed || !banner.hidden) return;
  banner.dataset.kind = 'lua'; banner.hidden = false;
  banner.replaceChildren(
    el('p', { text: t('这篇文档要用 LuaLaTeX。LuaLaTeX 编译时能读到工作目录以外的文件，所以要你先允许。') }),
    el('button', { type: 'button', text: t('允许这个主文件用 LuaLaTeX'), onclick: () => allowLua(true) })
  );
}

// --- building ----------------------------------------------------------------------------------
let buildRevision = 0, buildPending = 0, manualBuild = null, manualError = '';
let pdfOpening = null, pdfFailed = null, pdfInitError = '';
async function buildRequest(path, body) {
  const revision = ++buildRevision;
  buildPending = revision;
  try {
    const data = await api(path, { method: 'POST', body });
    if (pluginEnabled && revision === buildRevision) return data;
  } finally {
    // Discard watches started before or during this command.
    if (revision === buildRevision) buildRevision++;
    if (buildPending === revision) buildPending = 0;
  }
}
async function compile(force = false, opening) {
  if (!pluginEnabled || !state.project?.root) return;
  const { root, workspace } = state.project;
  const pending = opening && { ...opening, state: 'running' };
  if (pending) onBuild(pending);
  try {
    const build = await buildRequest('compile', { force, root, ...(opening ? { after: opening.id } : {}) });
    if (build) onBuild(build);
  } catch (error) {
    if (!pluginEnabled || root !== state.project?.root || workspace !== state.project?.workspace) return;
    if (pending && state.build === pending) onBuild(opening);
    if (force && !opening) { manualError = error.message; renderBuild(); }
    toast(error.message);
  }
}
function compileManual() {
  if (!pluginEnabled || !state.project?.tex || manualBuild) return;
  const root = state.project.root;
  manualError = '';
  manualBuild = (async () => {
    await save();
    if (!pluginEnabled || root !== state.project?.root) return;
    if (state.conflict || state.dirty || state.diskTrouble) {
      manualError = state.conflict ? t('请先处理文件冲突') : state.diskTrouble?.message || t('未保存');
      toast(manualError);
      return;
    }
    pdfFailed = null;
    await compile(true);
  })().finally(() => { manualBuild = null; renderBuild(); });
  renderBuild();
  return manualBuild;
}
function clearPdf() {
  pdfOpening = null; pdfFailed = null;
  state.pdfId = 0; state.shownBuild = 0;
  pdf?.close();
  $('#pdf-snip').disabled = true;
  $('#pdf-empty').textContent = '';
  $('.pdf-frame').classList.remove('stale');
}
function applyProject(data, { autoOpen = false } = {}) {
  if (!data) return;
  state.project = data;
  manualError = '';
  clearPdf();
  $('#compile').disabled = !data.tex;
  $('#lua-revoke').hidden = !data.luaAllowed;
  if (autoOpen && state.auto && data.tex && data.build?.state === 'idle' && !data.build.needsLua)
    void compile(true, data.build);
  else onBuild(data.build);
  renderProblems(); diagnose(); renderFiles();
  if (state.visual && data.root) refreshContextSoon();
}
function onBuild(build) {
  const wasIdle = state.build?.state === 'idle';
  state.build = build;
  if (!build?.pdf && (state.pdfId || pdfOpening || pdfFailed || pdf?.loaded)) clearPdf();
  if (!build?.pdf && !build?.buildId) state.shownBuild = 0;
  if (build?.buildId && build.buildId !== state.shownBuild && build.state === 'idle') { state.shownBuild = build.buildId; renderProblems(); diagnose(); renderFiles(); if (!$('#tree-pane').hidden) refreshFiles(); visual?.built(); refreshContextSoon(); }
  else if (wasIdle !== (build?.state === 'idle')) { renderProblems(); diagnose(); }
  updatePreview();
  renderBuild();
  renderLua();
}
function updatePreview() {
  const build = state.build, id = build?.pdf && build.pdfId;
  const current = !!id && id === state.pdfId && pdf?.loaded;
  const failure = pdfInitError || (id && pdfFailed?.id === id ? pdfFailed.message : '');
  $('.pdf-frame').classList.toggle('stale', !!id && (!current || (build.state === 'idle' && !build.ok && id !== build.buildId)));
  $('#pdf-snip').disabled = !current;
  const empty = $('#pdf-empty');
  if (id) {
    empty.textContent = failure;
    if (!pdf) return;
  } else {
    if (build) empty.textContent = build.needsLua ? t('允许使用 LuaLaTeX 后才会编译。') : build.state !== 'idle' ? t('正在编译…') : build.missing ? t('本机没有找到 TeX（latexmk），还不能编译。') : build.at ? t('这次编译没有生成 PDF，见下方的错误。') : t('保存或按 Ctrl S 编译后，PDF 显示在这里。');
    return;
  }
  if (current || failure || pdfOpening || !pluginEnabled) return;
  const opening = pdfOpening = { id };
  const wanted = () => pdfOpening === opening && state.build?.pdfId === id && pluginEnabled;
  bytes('pdf', { query: { b: id } })
    .then(async ({ data, sentToken }) => {
      if (!wanted() || sentToken !== token) return;
      if (await pdf.open(data, id) && wanted() && sentToken === token) { state.pdfId = id; pdfFailed = null; }
    })
    .catch(error => {
      if (wanted()) pdfFailed = { id, message: t('PDF 打不开：{error}', { error: error.message }) };
    })
    .finally(() => {
      if (pdfOpening !== opening) return;
      pdfOpening = null;
      updatePreview(); renderBuild();
    });
}
function renderBuild() {
  const build = state.build, node = $('#build-state');
  node.className = 'build-state';
  const failure = manualError || (build?.pdf && (pdfInitError || (pdfFailed?.id === build.pdfId ? pdfFailed.message : '')));
  if (failure) { node.classList.add('error'); node.textContent = failure; node.title = failure; return; }
  node.removeAttribute('title');
  if (manualBuild && state.saving) { node.classList.add('running'); node.textContent = t('正在保存…'); return; }
  if (!build) { node.textContent = ''; return; }
  if (build.state !== 'idle') { node.classList.add('running'); node.textContent = t('正在编译…'); return; }
  if (build.needsLua) { node.classList.add('error'); node.textContent = t('等待允许 LuaLaTeX'); return; }
  if (build.missing) { node.classList.add('error'); node.textContent = t('没有找到 TeX'); return; }
  if (!build.at) { node.textContent = ''; return; }
  if (build.ok && build.pdf && (state.pdfId !== build.pdfId || !pdf?.loaded)) { node.classList.add('running'); node.textContent = 'PDF…'; return; }
  const seconds = ((build.ms || 0) / 1000).toFixed(1);
  if (build.ok) { node.classList.add('ok'); node.textContent = t('已编译 · {seconds} 秒', { seconds }) + (build.engine && build.engine !== 'pdflatex' ? ' · ' + build.engine : ''); }
  else { node.classList.add('error'); node.textContent = build.timedOut ? t('编译超时') : build.errors?.length ? t('{count} 个错误', { count: build.errors.length }) : t('编译失败'); }
}
function problems() {
  const build = state.build;
  if (!build || build.state !== 'idle') return [];
  return [...(build.errors || []).map(p => ({ ...p, kind: 'error' })), ...(build.warnings || []).map(p => ({ ...p, kind: 'warning' }))];
}
function diagnose() { if (source && state.path) source.diagnose(problems().filter(p => p.file === state.path)); }
function renderProblems() {
  const build = state.build, list = problems(), footer = $('#problems'), toggle = $('#problems-toggle'), items = $('#problem-list');
  const errors = build?.errors?.length || 0, warnings = build?.warnings?.length || 0;
  const show = build?.state === 'idle' && (errors || warnings || build.tail || build.missing || build.badboxes);
  footer.hidden = !show;
  if (!show) return;
  toggle.replaceChildren(...[
    errors ? el('span', { class: 'errors', text: '✕ ' + t('{count} 个错误', { count: errors }) }) : null,
    warnings ? el('span', { class: 'warnings', text: '! ' + t('{count} 个警告', { count: warnings }) }) : null,
    build.badboxes ? el('span', { text: t('{count} 处排版溢出', { count: build.badboxes }) }) : null,
    !errors && !warnings && !build.badboxes ? el('span', { class: 'errors', text: build.missing ? t('没有找到 TeX') : t('编译失败') }) : null
  ].filter(Boolean));
  const expanded = errors > 0 || (!warnings && !!(build.tail || build.missing));
  toggle.setAttribute('aria-expanded', String(expanded)); items.hidden = !expanded;
  items.replaceChildren(...[
    ...list.map(p => el('li', { class: p.kind }, [el('button', {
      type: 'button', disabled: !p.file, title: p.file ? t('打开 {path} 第 {line} 行', { path: p.file, line: p.line || 1 }) : '',
      onclick: () => p.file && (p.file === state.path ? source.reveal(p.line || 1) : openFile(p.file, { line: p.line || 1 }))
    }, [
      el('span', { class: 'kind', text: p.kind === 'error' ? '✕' : '!' }),
      el('span', {}, [el('span', { class: 'where', text: `${p.file || p.name || ''}${p.line ? ':' + p.line : ''}` }), document.createTextNode(p.message)])
    ])])),
    build.missing ? el('li', {}, [el('pre', { text: t('没有找到 latexmk。请安装 TeX Live 或 MiKTeX；已经装了的话，可以把它的 bin 文件夹填进环境变量 STARPORT_TEX_BIN，再重启星港。') })]) : null,
    build.tail ? el('li', {}, [el('pre', { text: build.tail })]) : null
  ].filter(Boolean));
}

// --- SyncTeX -----------------------------------------------------------------------------------
const syncTexMessages = {
  unavailable: '当前 PDF 缺少可用的 SyncTeX 数据，请重新编译',
  query_failed: 'SyncTeX 定位失败，请重新编译后再试',
  pdf_changed: 'PDF 已更新，请在当前页面重新定位',
  no_match: '这个 PDF 位置没有对应的源码记录',
  outside_workspace: '这个位置不在工作目录的源码里',
  not_editable: '这个 PDF 位置未找到可编辑的源码'
};
let pdfRequest = 0;
async function toPdf() {
  if (!state.path) return;
  if (state.view === 'source') setView('split');
  const { line, column } = source.cursor();
  const pdfId = pdf?.id ?? undefined, path = state.path, request = ++pdfRequest, version = source.version();
  const current = () => pdfId === (pdf?.id ?? undefined) && request === pdfRequest &&
    state.path === path && source.version() === version;
  try {
    const data = await api('synctex', { method: 'POST', body: { to: 'pdf', path, line, column, pdfId } });
    if (!current()) return;
    if (data.boxes?.length) await pdf?.showSource(data.boxes, source.text(), line, column, current);
    else toast(t(syncTexMessages[data.reason] || 'PDF 里没有找到这一行'));
  }
  catch (error) { if (current()) toast(error.message); }
}
let sourceRequest = 0;
async function toSource({ context, alternates = [], samples, ...point }) {
  pdfRequest++;
  const request = ++sourceRequest, navigation = fileRequest;
  const focusRevision = editorFocusRevision;
  const current = () => request === sourceRequest && point.pdfId === pdf?.id;
  try {
    const lookup = sample => api('synctex', { method: 'POST', body: { to: 'source', ...point, ...sample } });
    let data = await lookup();
    const wanted = () => current() && navigation === fileRequest;
    const files = new Map();
    if (wanted() && samples?.length && (data.source || data.reason === 'no_match')) {
      // Validate overlapping PDF text runs against the editable source. Keep
      // alternate coordinate probes local to a failed hit on a graphic.
      const inspect = async (hit, probe = false) => {
        if (!hit) return {};
        if (hit.path !== state.path && !files.has(hit.path)) {
          files.set(hit.path, await api('file', { query: { path: hit.path } }));
        }
        const text = hit.path === state.path ? source.text() : files.get(hit.path).text;
        const graphic = /\\(?:includegraphics|(?:begin|end)\s*\{(?:figure\*?|subfigure|tikzpicture)\})/.test(text.split('\n')[hit.line - 1] || '');
        if (!graphic && !alternates.length && !probe) return {};
        const match = [context, ...alternates].find(candidate => refineSyncTex(text, hit.line, candidate).length > 0);
        return { match, graphic };
      };
      const first = await inspect(data.source);
      if (first.match) context = first.match;
      else if (first.graphic || !data.source) {
        for (const sample of samples) {
          if (!wanted()) return;
          try {
            const other = await lookup(sample);
            if (!other.source || !wanted()) continue;
            const { match } = await inspect(other.source, true);
            if (match) { data = other; context = match; break; }
          } catch { break; } // Keep the original SyncTeX location if a secondary query fails.
        }
      }
    }
    if (!current() || navigation !== fileRequest) return;
    if (!data.source) { toast(t(syncTexMessages[data.reason] || '这个 PDF 位置没有对应的源码记录')); return; }
    if (state.view === 'pdf') setView('split');
    await openFile(data.source.path, { line: data.source.line, column: data.source.column, context, current,
      focus: focusRevision === editorFocusRevision, file: files.get(data.source.path), preserveMain: true });
  } catch (error) { if (current()) toast(error.message); }
}

// --- the visual mode -----------------------------------------------------------------------------
// A picture is compiled alone with the document's preamble. One that depends on something in the
// body cannot be, so it is cut out of the built PDF instead, if that PDF is of this very text.
async function cropPicture(code, line) {
  const inFile = state.file && !state.dirty && state.build?.at && state.file.mtime <= state.build.at;
  if (!inFile || !pdf?.loaded || code.split('\n').length < 3) return null;
  const pdfId = pdf.id;
  const data = await api('synctex', { method: 'POST', body: { to: 'pdf', path: state.path, line: line + 1, pdfId } }).catch(() => null);
  if (pdfId !== pdf.id) return null;
  const box = data?.boxes?.reduce((best, item) => (!best || item.width * item.height > best.width * best.height ? item : best), null);
  return box ? pdf.crop(box) : null;
}
function setupVisual() {
  visual = createVisual({
    t,
    figure: async (code, line) => {
      try { return await pdfToImage((await bytes('figure', { method: 'POST', body: { code } })).data); }
      catch (error) {
        if (error.needsLua) throw error;
        const cut = await cropPicture(code, line).catch(() => null);
        if (cut) return cut;
        throw error;
      }
    },
    graphic: async name => {
      const file = await bytes('graphic', { query: { name } });
      if (file.type.includes('pdf')) return pdfToImage(file.data);
      const url = URL.createObjectURL(new Blob([file.data], { type: file.type }));
      const image = await new Promise((done, fail) => { const img = new Image(); img.onload = () => done(img); img.onerror = fail; img.src = url; });
      return { src: url, width: image.naturalWidth * 0.75, height: image.naturalHeight * 0.75 };
    }
  });
  $('#visual-mode').checked = state.visual;
  $('#visual-mode').addEventListener('change', event => {
    state.visual = event.target.checked;
    store.set('starport-latex-visual', state.visual ? '1' : '0');
    source?.setVisual(state.visual ? visual.extension : []);
    if (state.visual) refreshContext();
  });
}
let contextTimer = null;
async function refreshContext() {
  const root = state.project?.root;
  if (!pluginEnabled || !state.visual || !root) return;
  try {
    const context = await api('context');
    if (pluginEnabled && state.visual && root === state.project?.root && visual.setContext(context)) source?.redrawVisual();
  } catch {}
}
const refreshContextSoon = () => { clearTimeout(contextTimer); contextTimer = setTimeout(refreshContext, 400); };

// --- what Starport hears ------------------------------------------------------------------------
function presence() {
  if (!pluginEnabled || !state.path) return;
  api('presence', { method: 'POST', body: { path: state.path, line: lastLine, outline: source.outline() } }).catch(() => {});
}
function cursorMoved(line) {
  if (line === lastLine) return;
  lastLine = line;
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(presence, 1500);
}
// What is selected shows in the input box as a live quote and leaves it with the selection.
// Keeping it (Ctrl L, or the pin on its card) leaves it there while other passages are selected.
const MAX_QUOTE = 20000;
let quotedKey = '';
const quoteKey = selection => (selection ? [state.path, selection.fromLine, selection.toLine, selection.text].join('\0') : '');
function publishSelection(selection) {
  if (standalone) return;
  clearTimeout(selectionTimer);
  const usable = selection?.text.trim() && selection.text.length <= MAX_QUOTE ? selection : null, key = quoteKey(usable);
  if (key === quotedKey) return;
  quotedKey = key;
  post(usable ? { type: 'selection', path: state.path, ...usable } : { type: 'selection-clear' });
}
function selected(selection) {
  if (!pluginEnabled) return;
  clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => publishSelection(selection), 180);
}
function keepSelection() {
  if (standalone) return false;
  const selection = source?.selection();
  if (!selection?.text.trim()) return false;
  clearTimeout(selectionTimer);
  if (selection.text.length > MAX_QUOTE) { toast(t('选中的内容太长，最多 {count} 个字符', { count: MAX_QUOTE })); return true; }
  quotedKey = quoteKey(selection);
  post({ type: 'keep', path: state.path, ...selection });
  return true;
}

// A box dragged over the PDF goes to the input box as a picture. The page uploads it and tells
// Starport's page which attachment to add; every open Starport tab adds the same one only once.
const MAX_SNIP = 7.5 * 1024 * 1024;
async function upload(body, retried = false) {
  const response = await fetch('/api/attachments', { method: 'POST', headers: { 'X-Hub-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if ((response.status === 401 || response.status === 403) && !retried && (await refreshToken().catch(() => false))) return upload(body, true);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(t(data.error || '请求失败 ({status})', { status: response.status }));
  return data;
}
async function attachSnip({ page, canvas }) {
  let type = 'png', data = canvas.toDataURL('image/png').split(',')[1];
  // A region full of photographs can be too heavy as PNG; JPEG keeps it under the attachment limit.
  if (data.length * 0.75 > MAX_SNIP) { type = 'jpg'; data = canvas.toDataURL('image/jpeg', 0.92).split(',')[1]; }
  if (data.length * 0.75 > MAX_SNIP) throw new Error(t('截取的区域太大，请缩小一些再试'));
  const base = (state.project?.root || 'pdf').split('/').pop().replace(/\.tex$/i, '') || 'pdf';
  const attachment = await upload({ name: `${base}-p${page}.${type}`, data });
  post({ type: 'attachment', attachment });
  toast(t('已把第 {page} 页的截图附到输入框', { page }));
}

// --- layout ------------------------------------------------------------------------------------
function setView(view) {
  state.view = ['source', 'split', 'pdf'].includes(view) ? view : 'split';
  store.set('starport-latex-view', state.view);
  $('#work').dataset.view = state.view;
  for (const button of document.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === state.view));
  if (state.view === 'pdf') showTree(false, { remember: false });
  source?.syncScrollbar();
  pdf?.syncScrollbar();
  requestAnimationFrame(fitTree);
}
function setupSplitter() {
  const work = $('#work'), handle = $('#splitter');
  const apply = ratio => { const r = Math.min(0.8, Math.max(0.2, ratio)); work.style.setProperty('--split', (r / (1 - r)).toFixed(3) + 'fr'); return r; };
  const saved = Number(store.get('starport-latex-split'));
  if (saved) apply(saved);
  handle.addEventListener('dblclick', () => { work.style.removeProperty('--split'); store.set('starport-latex-split', ''); });
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || getComputedStyle(work).gridTemplateRows.split(' ').length > 1) return;
    event.preventDefault(); handle.setPointerCapture(event.pointerId); handle.classList.add('dragging'); document.body.classList.add('dragging');
    const box = work.getBoundingClientRect();
    let ratio;
    const move = e => { ratio = apply((e.clientX - box.left) / box.width); };
    const up = () => {
      if (ratio !== undefined) store.set('starport-latex-split', String(ratio));
      handle.classList.remove('dragging'); document.body.classList.remove('dragging');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up, { once: true }); handle.addEventListener('pointercancel', up, { once: true });
  });
}
function showPlace() {
  for (const button of document.querySelectorAll('[data-place]')) button.setAttribute('aria-pressed', String(button.dataset.place === place));
}
function showOwner(title) {
  if (embedded || !title) return;
  const label = $('#editor-owner-title');
  if (label.textContent === title) return;
  label.textContent = label.title = title;
  $('#editor-owner').hidden = false;
  document.title = title + ' · LaTeX · Starport';
}
function setupPlaces() {
  showPlace();
  const detached = embedded && !inWorld && createLatexWindows(channel, {
    onBlocked: () => toast(t(POPUP_BLOCKED)),
  });
  for (const button of document.querySelectorAll('[data-place]')) {
    button.addEventListener('click', async () => {
      const target = button.dataset.place;
      if (!detached || target === place || movingEditor) return;
      movingEditor = true;
      $('#work').inert = true;
      try {
        const cursor = await saveForMove();
        if (!cursor) return;
        if (target === 'window') {
          if (await detached.open(chatId, { cursor })) post({ type: 'dock', place: target });
        } else {
          store.set(DOCK_SIDE_KEY, target);
          post({ type: 'dock', place: target });
        }
      } finally {
        $('#work').inert = false;
        movingEditor = false;
      }
    });
  }

  const dockButton = $('#dock-editor-btn');
  dockButton.hidden = embedded || standalone;
  dockButton.addEventListener('click', dockBack);
  const modeButton = $('#world-tex-mode-btn');
  modeButton.hidden = !inWorld;
  if (inWorld) {
    window.StarportWorldTexSession = { chatId, saveForMove };
    modeButton.addEventListener('click', async () => {
      modeButton.disabled = true;
      try {
        const result = window.parent.StarportWorldTex?.toggleFromEditor(window, chatId);
        if (result === false || result === undefined) toast(t('请先打开此对话所在的小星球窗口'));
        else await result;
      } finally {
        modeButton.disabled = false;
      }
    });
  }
  const closeButton = $('#close-editor');
  closeButton.hidden = !embedded;
  closeButton.addEventListener('click', async () => {
    if (embedded && await saveForMove()) post({ type: inWorld ? 'world-tex-close' : 'close' });
  });
}

async function saveForMove() {
  await editorReady;
  while (state.saving) await state.saving;
  if (state.dirty) await save();
  while (state.saving) await state.saving;
  if (state.dirty || state.conflict) {
    toast(t('请先保存更改或处理文件冲突，再切换窗口'));
    return null;
  }
  return state.path ? { path: state.path, ...source.cursor() } : {};
}

let movingEditor = false;

async function openReference(input) {
  if (movingEditor) return;
  if (source?.view.compositionStarted) { toast(t('请先完成输入，再切换编辑器')); return; }
  movingEditor = true;
  $('#bar').inert = true;
  $('#work').inert = true;
  $('#setup').inert = true;
  try {
    if (!(await saveForMove()) || !pluginEnabled) return;
    ++fileRequest;
    ++buildRevision;
    const { project, file } = await api('open-reference', { method: 'POST', body: input });
    if (!pluginEnabled) return;
    const cursor = { line: input.line, column: input.column, file, preserveMain: true };
    try { window.focus(); } catch {}
    if (state.view === 'pdf') setView('split');
    if (!state.file || project.workspace !== state.project.workspace || project.root !== state.project.root) {
      state.project = project;
      await start(cursor);
    } else {
      state.project = project;
      await openFile(file.path, cursor);
    }
  } catch (error) { toast(error.message); }
  finally {
    $('#bar').inert = false;
    $('#work').inert = false;
    $('#setup').inert = false;
    if (pluginEnabled && !state.conflict) source?.focus();
    movingEditor = false;
  }
}

function dockAcknowledgement(id, target, timeout, send) {
  return waitForLatexMessage(channel, data => data.type === 'docked' && data.chatId === chatId &&
    data.requestId === id && data.hostId === target, timeout, send);
}

function closeAfterDock(reply, version, path) {
  if (reply?.ok === true && !state.dirty && !state.saving && !state.conflict &&
      state.path === path && source?.version() === version) {
    window.close();
  } else {
    toast(t(DOCK_UNAVAILABLE));
  }
}

async function dockBack() {
  if (embedded || movingEditor) return;
  movingEditor = true;
  const button = $('#dock-editor-btn');
  button.disabled = true;
  try {
    const cursor = await saveForMove();
    if (!cursor) return;
    const version = source?.version(), path = state.path;
    const id = requestId();
    const host = await findLatexDock(channel, chatId, id);
    if (!host) { toast(t(DOCK_UNAVAILABLE)); return; }
    const reply = await dockAcknowledgement(id, host.hostId, 2500, () => post({
      type: 'dock-commit', requestId: id, targetHostId: host.hostId, cursor,
      place: store.get(DOCK_SIDE_KEY) === 'left' ? 'left' : 'right',
    }));
    closeAfterDock(reply, version, path);
  } finally {
    movingEditor = false;
    button.disabled = false;
  }
}

async function saveAndCloseForDock({ requestId: id, hostId }) {
  if (!id || !hostId) return;
  const reply = data => post({ type: 'dock-save-result', requestId: id, hostId, windowId, ...data });
  if (movingEditor) { reply({ ok: false }); return; }
  movingEditor = true;
  try {
    const cursor = await saveForMove();
    if (!cursor) { reply({ ok: false }); return; }
    const version = source?.version(), path = state.path;
    const ack = await dockAcknowledgement(id, hostId, 4000, () => reply({ ok: true, cursor }));
    closeAfterDock(ack, version, path);
  } finally {
    movingEditor = false;
  }
}

// --- start ---------------------------------------------------------------------------------------
async function start(cursor, { autoOpen = true } = {}) {
  const data = state.project;
  showOwner(data.chatTitle);
  if (!data.root) {
    applyProject(data);
    renderSetup(data);
    if (pendingWorldEditorFocus) {
      pendingWorldEditorFocus = false;
      try { window.focus(); } catch {}
    }
    return;
  }
  $('#setup').hidden = true; $('#work').hidden = false; document.body.classList.remove('choosing');
  $('#compile').disabled = !data.tex;
  $('#lua-revoke').hidden = !data.luaAllowed;
  if (!source) {
    source = createSource($('#source'), {
      onChange: scheduleSave,
      onSelection: selected,
      onCursor: cursorMoved,
      onSave: compileManual,
      scrollbarLabel: t('源码'),
      onWorldSwitchTalk: inWorld ? focusWorldTalkFromTex : null,
    });
    // The final commit can equal the last preedit, with no further onChange.
    source.view.contentDOM.addEventListener('compositionend', () => {
      if (state.dirty) scheduleSave();
    });
  }
  if (state.visual) { await refreshContext(); source.setVisual(visual.extension); }
  if (!tree) tree = createTree($('#tree'), { chatId, t, onOpen: path => openFile(path) });
  if (!pdf) {
    try {
      pdf = await createPdf({ container: $('#pdf-container'), viewerEl: $('#pdf-viewer'), onZoom: showZoom, onPoint: toSource, onHistory: count => { $('#pdf-back').hidden = !count; } });
      pdfInitError = '';
    } catch (error) { pdfInitError = t('PDF 预览没能加载：{error}', { error: error.message }); }
    if (pdf && !standalone) createSnip({ container: $('#pdf-container'), viewerEl: $('#pdf-viewer'), button: $('#pdf-snip'), pdf: () => pdf, onSnip: attachSnip, onError: error => toast(error.message) });
  }
  const remembered = store.get('starport-latex-file:' + chatId);
  const movedPath = moveCursor.get('path');
  const restoreCursor = movedPath && (movedPath === data.root || data.files?.includes(movedPath));
  state.path = null; state.file = null;
  applyProject(data, { autoOpen });
  await openFile(cursor?.file.path || (restoreCursor ? movedPath : data.files?.includes(remembered) ? remembered : data.root), cursor || (restoreCursor ? {
    line: Number(moveCursor.get('line')) || 1,
    column: Number(moveCursor.get('column')) || 0,
    preserveMain: true,
  } : { preserveMain: true }));
  if (moveCursor.has('path')) {
    for (const key of ['path', 'line', 'column']) moveCursor.delete(key);
    history.replaceState(null, '', location.pathname + location.search);
  }
  if (pendingWorldEditorFocus) {
    pendingWorldEditorFocus = false;
    try { window.focus(); } catch {}
    source?.focus?.();
  }
  fitTree();
}
// Every 1.5 s (4 s while hidden), and at once when the editor is looked at again.
let pollTimer = null, polling = false;
async function poll() {
  clearTimeout(pollTimer);
  if (!pluginEnabled || polling) return;
  polling = true;
  try {
    if (state.project && !movingEditor) {
      const revision = buildRevision, watchedFile = state.file;
      const current = () => pluginEnabled && !movingEditor && revision === buildRevision;
      const data = await api('watch', { query: {
        path: state.path || '', root: state.project.root || '',
        auto: state.auto && watchedFile && !buildPending && !manualBuild && !state.saving ? '1' : '0'
      } }), stamp = data.file;
      if (!current()) return;
      showOwner(data.chatTitle);
      if (!buildPending) {
        if (Object.hasOwn(data, 'workspace') && data.workspace !== state.project.workspace) {
          if (state.dirty || state.saving || state.conflict || source?.view.compositionStarted) {
            showDiskTrouble(t('TeX 项目已在另一个窗口切换，请保留此处的未保存更改。'));
            return;
          }
          const project = await api('project');
          if (!current() || state.dirty || state.saving || state.conflict || source?.view.compositionStarted) return;
          $('#work').inert = true;
          try { state.project = project; await start(undefined, { autoOpen: false }); }
          finally { if (!movingEditor) $('#work').inert = false; }
          return;
        }
        if (Object.hasOwn(data, 'root') && data.root !== state.project.root) {
          const project = await api('project');
          if (!current()) return;
          if (project.root !== state.project.root) {
            if (project.root && !state.file) {
              state.project = project;
              await start(undefined, { autoOpen: false });
            } else {
              applyProject(project);
              if (!project.root) { renderSetup(project); return; }
              $('#setup').hidden = true; $('#work').hidden = false;
              document.body.classList.remove('choosing');
            }
          }
        } else onBuild(data.build);
      }
      if (state.path && state.file === watchedFile && watchedFile && !state.saving) {
        if (stamp?.path === state.path && (stamp.mtime !== watchedFile.mtime || stamp.size !== watchedFile.size || state.diskTrouble)) await changedOnDisk();
        else if (!stamp) showDiskTrouble(t('文件不在了（可能被移动、改名或删除）'));
      }
    }
  } catch {} finally {
    polling = false;
    if (pluginEnabled) pollTimer = setTimeout(poll, document.hidden ? 4000 : 1500);
  }
}

async function boot() {
  if (booted) return;
  booted = true;
  setView(state.view);
  setupSplitter();
  setupTreeResize();
  setupPlaces();
  setupVisual();
  $('#pdf-snip').hidden = standalone;
  if (!chatId) { $('#setup').hidden = false; $('#setup').replaceChildren(el('p', { text: t('请从星港的对话里打开 LaTeX 编辑器。') })); return; }
  $('#auto-compile').checked = state.auto;
  $('#auto-compile').addEventListener('change', event => { state.auto = event.target.checked; store.set('starport-latex-auto', state.auto ? '1' : '0'); });
  $('#compile').addEventListener('click', compileManual);
  for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => setView(button.dataset.view));
  const pdfTheme = $('#pdf-theme');
  const applyPdfTheme = value => {
    pdfTheme.value = value === 'dark' ? 'dark' : 'light';
    $('.pdf-pane').dataset.pdfTheme = pdfTheme.value;
  };
  applyPdfTheme(store.get(pdfThemeKey));
  pdfTheme.addEventListener('change', () => {
    applyPdfTheme(pdfTheme.value);
    store.set(pdfThemeKey, pdfTheme.value);
  });
  $('#zoom-in').addEventListener('click', () => pdf?.zoomIn());
  $('#zoom-out').addEventListener('click', () => pdf?.zoomOut());
  $('#zoom-fit').addEventListener('click', () => pdf?.fit());
  const zoomBox = $('#zoom-level');
  // After the click has placed its caret, so typing replaces the number.
  zoomBox.addEventListener('focus', () => requestAnimationFrame(() => zoomBox.select()));
  zoomBox.addEventListener('blur', applyZoom);
  zoomBox.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') { event.preventDefault(); applyZoom(); zoomBox.select(); }
    else if (event.key === 'Escape') { event.preventDefault(); zoomBox.value = shownZoom; zoomBox.select(); }
  });
  $('#pdf-back').addEventListener('click', () => pdf?.back());
  $('#to-pdf').addEventListener('click', toPdf);
  $('#problems-toggle').addEventListener('click', () => {
    const open = $('#problems-toggle').getAttribute('aria-expanded') !== 'true';
    $('#problems-toggle').setAttribute('aria-expanded', String(open)); $('#problem-list').hidden = !open;
  });
  $('#tree-toggle').addEventListener('click', () => showTree($('#tree-pane').hidden));
  $('#tree-collapse').addEventListener('click', () => { showTree(false); $('#tree-toggle').focus(); });
  $('#tree-refresh').addEventListener('click', () => refreshFiles());
  $('#change-root').addEventListener('click', chooseRoot);
  $('#lua-revoke').addEventListener('click', () => allowLua(false));
  $('#tree-pane').addEventListener('keydown', event => { if (event.key === 'Escape' && $('#tree-pane').classList.contains('overlay')) { showTree(false); source?.focus(); } });
  new ResizeObserver(fitTree).observe($('.source-pane'));
  channel?.addEventListener('message', event => {
    const message = event.data;
    if (!pluginEnabled || standalone || message?.chatId !== chatId || (message.windowId && message.windowId !== windowId)) return;
    if (message.type === 'open-reference' && !embedded && message.windowId === windowId) void openReference(message.request);
    if (message.type === 'reveal' && message.path && (!message.worldEmbedded || inWorld)) {
      void (async () => {
        await editorReady;
        const guarded = message.workspace != null;
        const current = () => !guarded || (state.project?.root && state.project.workspace === message.workspace);
        if (!current()) { toast(t('当前 TeX 项目与这条核查记录的目录不同。')); return; }
        if (message.focus) { try { window.focus(); } catch {} }
        if (!source) return;
        const line = message.line || 1, column = message.column, focus = message.focus === true;
        if (message.path === state.path) source.reveal(line, { column, focus, keepSelection: !focus && column == null });
        else await openFile(message.path, { line, column, focus, current, preserveMain: guarded });
      })().catch(error => toast(error.message));
    }
    if (message.type === 'where' && !inWorld) post({ type: 'here', place, windowId, requestId: message.requestId });
    if (message.type === 'focus-window' && !embedded) requestLocalEditorFocus();
    if (message.type === 'dock-save-and-close' && !embedded) {
      void saveAndCloseForDock(message).catch(error => toast(error.message));
    }
    if (message.type === 'placed' && embedded && !inWorld && ['left', 'right'].includes(message.place)) { place = message.place; showPlace(); }
    if (message.type === 'world-focus-editor' && inWorld) {
      requestLocalEditorFocus();
    }
  });
  addEventListener('message', event => {
    if (!pluginEnabled || event.origin !== location.origin) return;
    if (embedded && event.source === window.parent && event.data?.type === 'starport-tex-reference' && event.data.chatId === chatId)
      void openReference(event.data.request);
    if (event.data?.type === 'starport-world-tex-focus' && inWorld) {
      requestLocalEditorFocus();
    }
  });
  addEventListener('storage', event => {
    if (event.key === pdfThemeKey || event.key === null) applyPdfTheme(store.get(pdfThemeKey));
  });
  addEventListener('keydown', event => {
    if (!pluginEnabled || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'l') return;
    if (keepSelection()) event.preventDefault();
  });
  addEventListener('pagehide', () => {
    if (!pluginEnabled) return;
    publishSelection(null);
    if (state.dirty) save({ keepalive: true });
    api('presence', { method: 'POST', body: { open: false }, keepalive: true }).catch(() => {});
    if (!embedded && !standalone) post({ type: 'closed', place, windowId });
  });
  setInterval(() => { if (!document.hidden) presence(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  addEventListener('focus', () => poll());
  if (!embedded && !standalone) post({ type: 'opened', place, windowId });
  await loadProject();
  poll();
}

function loadProject() {
  editorReady = (async () => {
    const input = initialReference;
    initialReference = null;
    if (input) {
      try {
        const { project, file } = await api('open-reference', { method: 'POST', body: input });
        state.project = project;
        if (pluginEnabled) {
          if (state.view === 'pdf') setView('split');
          await start({ line: input.line, column: input.column, file, preserveMain: true });
          source?.focus();
        }
        return;
      } catch (error) { toast(error.message); }
    }
    state.project = await api('project');
    if (pluginEnabled) return start();
  })().catch(error => {
    if (!pluginEnabled) return;
    $('#setup').hidden = false; $('#setup').replaceChildren(el('p', { text: error.message }));
  });
  return editorReady;
}

translatePage();
addEventListener('starport-language-changed', translatePage);
globalThis.StarportPluginSlots?.onChange(manifest => {
  const active = manifest.plugins.some(plugin => plugin.id === 'latex');
  if (active === pluginEnabled) return;
  pluginEnabled = active;
  buildRevision++;
  buildPending = 0;
  clearPdf();
  manualError = '';
  onBuild(null);
  document.body.classList.toggle('plugin-disabled', !active);
  if (!active) {
    clearTimeout(pollTimer);
    clearTimeout(saveTimer);
    clearTimeout(selectionTimer);
    publishSelection(null);
    $('#plugin-disabled').focus();
    return;
  }
  if (!booted) void boot();
  else if (chatId) void (async () => {
    await editorReady;
    if (!pluginEnabled) return;
    if (!state.project || (state.project.root && !state.file)) await loadProject();
    else {
      presence();
      if (state.dirty) await save();
    }
    poll();
  })();
});
if (pluginEnabled) void boot();
