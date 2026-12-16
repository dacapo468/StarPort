'use strict';
globalThis.StarportMessageClipboard = (() => {
  const key = 'starport-message-clipboard';
  const maxFile = 8 * 1024 ** 2;
  const placeholders = ['请查看这些附件。', 'Please review these attachments.'];
  const normalize = text => text.replace(/\r\n/g, '\n');
  const image = row => ['image', 'sketch'].includes(row.kind);
  const mobile = () => !!document.querySelector('meta[name="starport-mobile-channel"]');
  const windowsDesktop = () => !mobile() && /^Win/.test(navigator.platform || '');
  const attachmentOnly = (text, rows) => !!rows.length && (!text.trim() || placeholders.includes(text.trim()));
  let fallbackCopy = false;
  let generation = 0;

  function read() {
    try {
      const entry = JSON.parse(localStorage.getItem(key));
      return entry?.version === 2 && Array.isArray(entry.attachments) && entry.attachments.length ? entry : null;
    } catch { return null; }
  }

  function clear() {
    generation++;
    try { localStorage.removeItem(key); } catch {}
  }

  document.addEventListener('copy', () => { if (!fallbackCopy) clear(); }, true);

  const formatKey = 'starport-formula-copy-format';
  const formatSetting = document.getElementById('formula-copy-format');
  const messages = document.getElementById('messages');
  const mathSelector = '.katex[data-math-tex], .katex-display[data-math-tex]';
  const editor = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
  let formulaFormat = 'latex';

  function syncFormulaFormat() {
    try { formulaFormat = localStorage.getItem(formatKey) === 'markdown' ? 'markdown' : 'latex'; } catch {}
    showFormulaFormat();
  }

  function showFormulaFormat() {
    for (const button of formatSetting.querySelectorAll('[data-formula-format]')) {
      button.setAttribute('aria-pressed', String(button.dataset.formulaFormat === formulaFormat));
    }
  }

  if (formatSetting) {
    syncFormulaFormat();
    formatSetting.addEventListener('click', event => {
      const button = event.target.closest('[data-formula-format]');
      if (!button) return;
      formulaFormat = button.dataset.formulaFormat;
      try { localStorage.setItem(formatKey, formulaFormat); } catch {}
      showFormulaFormat();
    });
    window.addEventListener('storage', event => {
      if (event.key === formatKey || event.key === null) syncFormulaFormat();
    });
  }

  function formatFormula(tex, display, format, mixed = false) {
    if (format === 'latex' && !mixed) return tex;
    if (!display) return '$' + tex + '$';
    if (format === 'latex') return '\\[' + tex + '\\]';
    return tex.includes('\n') ? '$$\n' + tex + '\n$$' : '$$' + tex + '$$';
  }

  function formulaAt(node) {
    const target = node instanceof Element ? node : node?.parentElement;
    const formula = target?.closest(mathSelector);
    return formula?.closest('.message-body') && !formula.closest('pre, code, ' + editor) ? formula : null;
  }

  function selectionText(range) {
    const common = range.commonAncestorContainer;
    const hasFormula = formulaAt(common) || Array.from(common.querySelectorAll?.(mathSelector) || [])
      .some(node => range.intersectsNode(node) && formulaAt(node) && node.getClientRects().length);
    if (!hasFormula) return null;

    // Include the whole rendered span when an endpoint falls inside KaTeX's glyphs or MathML.
    const expanded = range.cloneRange();
    const start = formulaAt(range.startContainer);
    const end = formulaAt(range.endContainer);
    if (start) expanded.setStartBefore(start);
    if (end) expanded.setEndAfter(end);

    const fragment = expanded.cloneContents();
    let text = '', space = false, breaks = 0, trailingLines = 0, prose = false, previousInline = false;
    const formulas = [];
    const paragraph = 'p, blockquote, h1, h2, h3, h4, h5, h6, article, .message-body';
    const block = 'div, section, ul, ol, li, tr, details, summary';
    function append(value) {
      if (!value) return;
      if (text) {
        text += breaks ? '\n'.repeat(Math.max(0, breaks - trailingLines)) : space ? ' ' : '';
      }
      text += value;
      trailingLines = value.endsWith('\n') ? value.match(/\n+$/)[0].length : 0;
      breaks = 0;
      space = false;
      previousInline = false;
    }
    function visit(node, preserve = false) {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.data;
        if (preserve) {
          append(value);
          prose ||= !!value.trim();
        } else {
          const visible = value.replace(/[ \t\r\n\f]+/g, ' ');
          space ||= visible.startsWith(' ');
          if (visible.trim()) {
            append(visible.replace(/^ | $/g, ''));
            prose = true;
          }
          space ||= visible.endsWith(' ');
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches('[hidden], button, img, script, style, ' + editor)) return;
      if (node.matches(mathSelector) && !node.closest('pre, code')) {
        const display = node.classList.contains('katex-display');
        const tex = node.dataset.mathTex;
        formulas.push({ tex, display });
        if (display) breaks = Math.max(breaks, 2);
        else if (previousInline) space = true;
        append(formatFormula(tex, display, formulaFormat, true));
        previousInline = !display;
        if (display) breaks = 2;
        return;
      }
      if (node.matches('br')) {
        breaks++;
        return;
      }
      const separation = node.matches(paragraph) ? 2 : node.matches(block + ', pre') ? 1 : 0;
      breaks = Math.max(breaks, separation);
      if (node.matches('details:not([open])')) {
        const summary = node.querySelector(':scope > summary');
        if (summary) visit(summary);
      } else {
        const keepWhitespace = preserve || node.matches('pre, .message-body.plain-text, .user .message-body');
        for (const child of node.childNodes) visit(child, keepWhitespace);
      }
      breaks = Math.max(breaks, separation);
      if (node.matches('td, th')) space = true;
    }
    for (const child of fragment.childNodes) visit(child);
    if (!prose && formulas.length === 1) {
      const [{ tex, display }] = formulas;
      return formatFormula(tex, display, formulaFormat);
    }
    return formulas.length ? text : null;
  }

  if (messages) {
    document.addEventListener('copy', event => {
      if (event.defaultPrevented || !event.clipboardData ||
          event.target.closest?.(editor) || document.activeElement?.closest(editor)) return;
      const selection = getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (!messages.contains(range.startContainer) || !messages.contains(range.endContainer)) return;
      const text = selectionText(range);
      if (text === null) return;
      event.clipboardData.setData('text/plain', text);
      event.preventDefault();
    });

    messages.addEventListener('contextmenu', event => {
      if (event.defaultPrevented || event.target.closest?.('img, .local-file-link')) return;
      const formula = formulaAt(event.target);
      if (!formula || !globalThis.StarportFiles?.contextMenu) return;
      event.preventDefault();
      StarportFiles.contextMenu(formula, event, {
        id: 'formula-actions-menu',
        label: '公式复制格式',
        actions: [['复制 LaTeX', 'latex'], ['复制 Markdown', 'markdown']].map(([label, format]) => ({
          label,
          async action() {
            clear();
            const text = formatFormula(formula.dataset.mathTex, formula.classList.contains('katex-display'), format);
            toast(await writeText(text) ? '已复制' : '复制失败');
          }
        }))
      });
    }, true);
  }

  async function writeClipboardText(text, html) {
    if (html && typeof ClipboardItem === 'function') {
      try {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': new Blob([text], {type:'text/plain'}),
          'text/html': new Blob([html], {type:'text/html'})
        })]);
        return 'html';
      } catch {}
    }
    if (!html) try {
      await navigator.clipboard.writeText(text);
      return 'text';
    } catch {}
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    let marked = false;
    if (html) area.addEventListener('copy', event => {
      if (!event.clipboardData) return;
      event.clipboardData.setData('text/plain', text);
      event.clipboardData.setData('text/html', html);
      event.preventDefault();
      marked = true;
    });
    document.body.append(area);
    area.select();
    fallbackCopy = true;
    try { if (document.execCommand('copy')) return marked ? 'html' : 'text'; }
    catch {}
    finally { fallbackCopy = false; area.remove(); }
    if (html) {
      try { await navigator.clipboard.writeText(text); return 'text'; } catch {}
    }
    return false;
  }

  async function writeText(text) {
    return !!await writeClipboardText(text);
  }

  function pngBlob(source) {
    return source.decode().then(() => new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas');
      canvas.width = source.naturalWidth;
      canvas.height = source.naturalHeight;
      canvas.getContext('2d').drawImage(source, 0, 0);
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image encoding failed')), 'image/png');
    }));
  }

  async function imageFingerprint(blob) {
    if (!globalThis.crypto.subtle || typeof createImageBitmap !== 'function') return null;
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', pixels));
      return bitmap.width + 'x' + bitmap.height + ':' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    } finally { bitmap.close(); }
  }

  async function copyMessage(text, rows) {
    clear();
    if (!rows.length) return writeText(text);
    const started = generation;
    const metadata = rows.map(({id, name, kind, mime, path, size, created}) => ({id, name, kind, mime, path, size, created}));
    const only = attachmentOnly(text, metadata);
    const entry = {
      version: 2, id: globalThis.crypto.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2),
      text: only ? '' : text, textNormalized: only ? '' : normalize(text),
      attachments: metadata, attachmentOnly: only, omitTextOnInternalPaste: only,
      nativeMode: null, clipboardSequence: null, imageByteSize: null, createdAt: Date.now()
    };
    const remember = () => {
      if (started === generation) {
        try { localStorage.setItem(key, JSON.stringify(entry)); } catch {}
      }
      return true;
    };
    const copyText = async (value, useSequence) => {
      const span = document.createElement('span');
      span.dataset.starportCopy = entry.id;
      span.style.whiteSpace = 'pre-wrap';
      span.textContent = value;
      const mode = await writeClipboardText(value, span.outerHTML);
      if (!mode) return false;
      entry.htmlMarker = mode === 'html';
      if (useSequence) {
        const result = await api('/attachments/clipboard/sequence').catch(() => null);
        if (Number.isInteger(result?.sequence) && result.sequence > 0) {
          entry.nativeMode = 'windows';
          entry.clipboardSequence = result.sequence;
          return remember();
        }
      }
      if (!entry.htmlMarker) return true;
      entry.nativeMode = 'html';
      return remember();
    };
    if (!only) return copyText(text, windowsDesktop());

    let fallbackText = metadata.map(row => row.kind === 'web' ? row.path : row.name).join('\n');
    if (!mobile()) {
      try {
        const result = await api('/attachments/clipboard', 'POST', { ids: metadata.map(row => row.id) });
        if (result.mode === 'windows' && Number.isInteger(result.sequence)) {
          entry.nativeMode = 'windows';
          entry.clipboardSequence = result.sequence;
          return remember();
        }
        fallbackText = result.fallbackText || fallbackText;
      } catch {}
    }
    if (started !== generation) return false;
    if (metadata.length === 1 && image(metadata[0]) && navigator.clipboard?.write && typeof ClipboardItem === 'function') {
      try {
        const source = new Image();
        source.src = '/api/attachments/' + encodeURIComponent(metadata[0].id) + '/preview';
        const png = pngBlob(source);
        const [blob] = await Promise.all([png, navigator.clipboard.write([new ClipboardItem({'image/png': png})])]);
        entry.nativeMode = 'browser-image';
        entry.imageByteSize = blob.size;
        entry.imageFingerprint = await imageFingerprint(blob).catch(() => null);
        return remember();
      } catch {}
    }
    if (started !== generation) return false;
    entry.attachmentOnly = false;
    entry.text = fallbackText;
    entry.textNormalized = normalize(fallbackText);
    return copyText(fallbackText, false);
  }

  function checkLimits(rows, additions) {
    if (rows.length + additions.length > 16) throw new Error(t('每条消息最多添加 16 个附件'));
    if ([...rows, ...additions].reduce((total, row) => total + (row.size || 0), 0) > 24 * 1024 ** 2) {
      throw new Error(t('附件总大小超过 24 MB'));
    }
  }

  function merge(rows, additions) {
    const seen = new Set(rows.map(row => row.id));
    const fresh = [];
    for (const row of additions) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      fresh.push(row);
    }
    checkLimits(rows, fresh);
    return [...rows, ...fresh];
  }

  async function upload(rows, files) {
    checkLimits(rows, files);
    return globalThis.StarportComposer.uploadFilesRaw(files);
  }

  function paste(event, {readRows, commit, busy, blocked = () => '', onError = error => toast(error.message)}) {
    const data = event.clipboardData;
    if (!data) return;
    const files = Array.from(data.files);
    const text = normalize(data.getData('text/plain'));
    let entry = read();
    const marker = entry?.htmlMarker
      ? /\bdata-starport-copy="([a-z0-9-]+)"/i.exec(data.getData('text/html'))?.[1] : null;
    if (entry && (entry.attachmentOnly ? !!text : files.length || data.types.includes('Files') || text !== entry.textNormalized ||
        (entry.htmlMarker && marker !== entry.id))) {
      clear();
      entry = null;
    }
    if (!entry && !files.length) return;
    if (files.length || entry?.omitTextOnInternalPaste) event.preventDefault();
    // Clipboard File objects can become unreadable as soon as the paste event finishes.
    let snapshotError;
    try {
      checkLimits([], files);
      if (files.some(file => file.size > maxFile)) throw new Error(t('附件无效或超过 8 MB'));
    } catch (error) { snapshotError = error; }
    const snapshots = snapshotError ? null : Promise.all(files.map(async file =>
      new File([await file.arrayBuffer()], file.name, {type:file.type, lastModified:file.lastModified}))).catch(() => null);

    // Validate native clipboard identity even if the destination currently rejects attachments.
    const matching = (async () => {
      if (!entry) return false;
      if (entry.nativeMode === 'html') return true;
      if (entry.nativeMode === 'windows') {
        const result = await api('/attachments/clipboard/sequence').catch(() => null);
        return !!result && result.sequence === entry.clipboardSequence;
      }
      if (entry.nativeMode !== 'browser-image' || files.length !== 1 || files[0].type !== 'image/png' ||
          files[0].size !== entry.imageByteSize) return false;
      if (!entry.imageFingerprint) return true;
      const saved = await snapshots;
      return !!saved && await imageFingerprint(saved[0]).catch(() => null) === entry.imageFingerprint;
    })().then(matches => {
      if (entry && read()?.id !== entry.id) return false;
      if (entry && !matches) clear();
      return matches;
    });
    const reason = blocked();
    if (reason) { toast(reason); return; }
    void busy(async () => {
      if (await matching) {
        const {attachments, missing} = await api('/attachments/batch', 'POST', {ids:entry.attachments.map(row => row.id)});
        if (read()?.id !== entry.id) return;
        if (blocked()) { toast(blocked()); return; }
        if (attachments.length) commit(merge(readRows(), attachments));
        if (missing.length) toast('部分附件已不存在，已跳过。');
      } else if (files.length) {
        if (blocked()) { toast(blocked()); return; }
        if (snapshotError) throw snapshotError;
        const saved = await snapshots;
        if (!saved) throw new Error(t('无法读取剪贴板中的文件。'));
        const added = await upload(readRows(), saved);
        if (blocked()) { toast(blocked()); return; }
        commit(merge(readRows(), added));
      }
    }).catch(onError);
  }

  return {clear, writeText, copyMessage, paste, attachmentOnly, pngBlob, merge, upload};
})();
