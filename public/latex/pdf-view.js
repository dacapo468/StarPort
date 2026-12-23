// The PDF pane: pdf.js's page viewer, with text selection and working links. A new build replaces
// the document in place, keeping the zoom and the scroll position; SyncTeX boxes light briefly.
import { findPdfToken } from './synctex-refine.js?v=6';
import { createVerticalScrollbar } from './scrollbar.js?v=1';

let imports = null;

const textSpan = 'span[role="presentation"]';
const glyphStart = (text, offset) => /[\uDC00-\uDFFF]/.test(text[offset] || '') ? Math.max(0, offset - 1) : offset;

function textContext(page, x, y) {
  const layer = page.querySelector('.textLayer');
  if (!layer) return null;
  const doc = layer.ownerDocument;
  const caret = doc.caretPositionFromPoint?.(x, y);
  const range = caret ? null : doc.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  const native = node?.nodeType === 3 ? node.parentElement?.closest(textSpan) : null;
  const caretOffset = caret?.offset ?? range?.startOffset;
  const spans = [], spaceBefore = [];
  const isSpace = item => (item?.nodeType === 1 || item?.nodeType === 3) && /^\s+$/.test(item.textContent);
  let sawSpace = false;
  for (const item of layer.querySelectorAll(textSpan)) {
    if (!item.textContent.trim()) {
      sawSpace ||= isSpace(item);
      continue;
    }
    // Space runs can overlap their neighbors after font substitution or scaling.
    // Keep their place in the stream without treating them as glyph geometry.
    spaceBefore.push(sawSpace || isSpace(item.previousSibling) || isSpace(spans.at(-1)?.nextSibling));
    spans.push(item);
    sawSpace = false;
  }
  const distance = rect => Math.hypot(Math.max(rect.left - x, x - rect.right, 0), Math.max(rect.top - y, y - rect.bottom, 0));
  const valid = rect => rect.width > 0 && rect.height > 0 &&
    Math.max(rect.left - x, x - rect.right, 0) <= Math.max(4, rect.height * 0.65) &&
    Math.max(rect.top - y, y - rect.bottom, 0) <= Math.max(2, rect.height * 0.18);
  // Where glyph boxes overlap, prefer the closest baseline band. Preserve
  // the native caret on equal geometry (including overprinted glyphs).
  const center = rect => (rect.top + rect.bottom) / 2;
  const rects = spans.map(item => item.getBoundingClientRect());
  const hits = [];
  for (const [index, rect] of rects.entries()) {
    if (valid(rect)) hits.push({ index, gap: distance(rect), dy: Math.abs(center(rect) - y) });
  }
  hits.sort((a, b) => a.gap - b.gap || a.dy - b.dy || Number(spans[b.index] === native) - Number(spans[a.index] === native));
  if (!hits.length) return null;
  const candidates = hits.slice(0, 3).filter((hit, i) => i === 0 || !hit.gap);
  return candidates.map(({index, gap}) => contextForSpan(index, gap));

  function contextForSpan(index, gap) {
    const span = spans[index], rect = rects[index];
    let offset = caretOffset;
    if (span !== native || gap > 0) {
      const fraction = (x - rect.left) / rect.width;
      const rtl = doc.defaultView.getComputedStyle(span).direction === 'rtl';
      offset = Math.floor((rtl ? 1 - fraction : fraction) * span.textContent.length);
      const text = span.firstChild;
      if (!rtl && text?.nodeType === 3 && text === span.lastChild) {
        // Interpolate by actual glyph widths when the native caret misses a row.
        const glyph = doc.createRange();
        glyph.setStart(text, 0);
        let lo = 0, hi = text.length;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >>> 1;
          glyph.setEnd(text, glyphStart(text.data, mid) === mid ? mid : mid + 1);
          if (glyph.getBoundingClientRect().right <= x) lo = mid;
          else hi = mid;
        }
        offset = lo;
      }
    } else {
      // A caret between two glyphs may be returned on either side of the clicked glyph.
      // This matters at a word boundary and between adjacent unspaced CJK characters.
      const glyph = doc.createRange();
      offset = glyphStart(node.data, offset);
      if (offset > 0) {
        const previous = Math.max(0, offset - (/[\uDC00-\uDFFF]/.test(node.data[offset - 1]) ? 2 : 1));
        glyph.setStart(node, previous);
        glyph.setEnd(node, offset);
        if (distance(glyph.getBoundingClientRect()) === 0) offset = previous;
      }
      if (node !== span.firstChild) {
        glyph.selectNodeContents(span);
        glyph.setEnd(node, offset);
        offset = glyph.toString().length;
      }
    }

    // Follow PDF.js's stream order within each visual row. Compare the main glyphs to
    // keep scripts on their baseline, and the whole row widths when following a wrap.
    const limit = 160;
    const horizontalGap = (a, b) => Math.max(b.left - a.right, a.left - b.right);
    const readRow = (start, direction) => {
      let first = start, last = start, main = rects[start];
      let { left, right } = main;
      const extend = step => {
        for (let edge = step < 0 ? first : last; spans[edge + step] && last - first < limit; edge += step) {
          const next = rects[edge + step], prev = rects[edge];
          const height = Math.max(main.height, next.height);
          const dx = horizontalGap(prev, next), dy = Math.abs(center(next) - center(main));
          const script = Math.min(main.height, next.height) < height * 0.83 && dx <= height * 0.75;
          // A new PDF text run can restart at the left edge of a clipped
          // figure label. Its first word must not fuse with the label.
          if (Math.min(prev.right, next.right) - Math.max(prev.left, next.left) > height) break;
          if (!next.height || dx > height * (script ? 2.4 : 1.95) || dy > height * (script ? 0.83 : 0.55)) break;
          if (step < 0) first = edge - 1; else last = edge + 1;
          left = Math.min(left, next.left);
          right = Math.max(right, next.right);
          if (next.height > main.height) main = next;
        }
      };
      extend(direction || -1);
      if (!direction) {
        extend(1);
        extend(-1);
      }
      let text = '', click = 0;
      for (let i = first; i <= last; i++) {
        const value = spans[i].textContent;
        if (i > first && !/\s$/.test(text) && !/^\s/.test(value)) {
          const a = rects[i - 1], b = rects[i];
          if (spaceBefore[i] || horizontalGap(a, b) > Math.max(a.height, b.height) * 0.11) text += ' ';
        }
        if (i === index) click = text.length + glyphStart(value, Math.max(0, Math.min(value.length - 1, offset)));
        text += value;
      }
      return { first, last, left, right, main, text, click };
    };
    const row = readRow(index, 0);
    const gather = (step, budget) => {
      let result = '', current = row;
      while (result.length < budget) {
        const nextIndex = step < 0 ? current.first - 1 : current.last + 1;
        if (!spans[nextIndex]) break;
        const next = readRow(nextIndex, step);
        const height = Math.max(current.main.height, next.main.height);
        const dy = step * (center(next.main) - center(current.main));
        if (dy <= height * 0.52 || dy > height * 2.2 || horizontalGap(current, next) > height * 0.4) break;
        result = step < 0 ? next.text + '\n' + result : result + '\n' + next.text;
        current = next;
      }
      return result;
    };
    const before = (gather(-1, limit - row.click) + row.text.slice(0, row.click)).slice(-limit);
    const after = (row.text.slice(row.click) + gather(1, limit - row.text.length + row.click + 1)).slice(0, limit + 1);
    // SyncTeX queries on a glyph's upper edge can fall in the graphic box above it.
    const hit = rects[index];
    const clientX = Math.max(hit.left, Math.min(hit.right, x)), clientY = center(hit);
    // The opposite end of the run may extend beyond an overlapping figure box.
    const farX = clientX < (hit.left + hit.right) / 2 ? hit.right - hit.width * 0.03 : hit.left + hit.width * 0.03;
    return { context: { text: before + after, offset: before.length }, clientX, clientY,
      samples: [[farX, clientY], [farX, clientY + hit.height * 1.5], [clientX, clientY + hit.height * 1.5]] };
  }
}

// Keep PDF.js stream order and split wrapped rows and columns by geometry.
function pdfTextRows(page, { items, styles }, boxes) {
  const [left, , , top] = page.view;
  const rows = [];
  let row, space = false;
  for (const item of items) {
    if (!item.str?.trim()) { space ||= !!item.str; continue; }
    if (!item.height || !item.width) continue;
    const [, , c, d, x, y] = item.transform;
    if (Math.abs(c) > Math.abs(d)) continue;
    const x1 = x - left, x2 = x1 + item.width, baseline = top - y;
    const height = Math.hypot(c, d), ascent = styles[item.fontName]?.ascent || 0.8;
    const y1 = baseline - ascent * height, y2 = y1 + height;
    const size = Math.max(height, row?.height || 0);
    const last = row?.runs.at(-1);
    if (!row || Math.abs(row.baseline - baseline) > size * 0.45 ||
        x1 < last.left - size * 0.6 || x1 - row.right > size * 1.95) {
      rows.push(row = { text: '', runs: [], left: x1, right: x2, top: y1, bottom: y2, baseline, height });
    } else if (!/\s$/.test(row.text) && !/^\s/.test(item.str) && (space || x1 - last.right > size * 0.11)) {
      row.text += ' ';
    }
    space = false;
    if (height > row.height) { row.height = height; row.baseline = baseline; }
    row.runs.push({ offset: row.text.length, item, left: x1, right: x2, top: y1, bottom: y2, font: styles[item.fontName]?.fontFamily });
    row.text += item.str;
    row.left = Math.min(row.left, x1);
    row.right = Math.max(row.right, x2);
    row.top = Math.min(row.top, y1);
    row.bottom = Math.max(row.bottom, y2);
  }
  for (const row of rows) {
    row.eligible = boxes.some(box => row.bottom >= box.top - 2 && row.top <= box.top + box.height + 2 &&
      row.right >= box.left - 2 && row.left <= box.left + box.width + 2);
  }
  return rows;
}

function tokenBox({ page, row, from, to }, metrics) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const run of row.runs) {
    const { str, dir } = run.item;
    if (run.offset >= to || run.offset + str.length <= from) continue;
    metrics.font = '100px ' + (run.font || 'serif');
    const width = metrics.measureText(str).width;
    const offset = pos => {
      const prefix = str.slice(0, Math.max(0, pos - run.offset));
      const fraction = width ? metrics.measureText(prefix).width / width : prefix.length / str.length;
      return run.left + (dir === 'rtl' ? 1 - fraction : fraction) * (run.right - run.left);
    };
    const a = offset(from), b = offset(to);
    left = Math.min(left, a, b); right = Math.max(right, a, b);
    top = Math.min(top, run.top); bottom = Math.max(bottom, run.bottom);
  }
  return Number.isFinite(left) && right > left ? { page, left, top, width: right - left, height: bottom - top } : null;
}

// pdf.js sizes a page's canvas in whole CSS pixels, by a simple fraction near the display ratio. At
// a ratio such as 1.45 the browser then has to stretch the drawn page, which blurs it. Just before
// pdf.js draws, give the canvas the exact number of screen pixels it will cover.
function drawOnScreenPixels({ prototype }) {
  const context = prototype._getRenderingContext;
  prototype._getRenderingContext = function (canvas, transform, ...rest) {
    const { viewport } = this, ratio = globalThis.devicePixelRatio || 1;
    const width = viewport.width * ratio, height = viewport.height * ratio;
    // The canvas over the visible part of a page that is too large to draw whole.
    const detail = canvas !== this.canvas;
    // That page itself is drawn small, to be stretched under the sharp part.
    if (!detail && canvas.width < width * 0.75) return context.call(this, canvas, transform, ...rest);
    const ceil = value => Math.ceil(value - 0.01);
    const left = detail ? Math.floor(-transform[4]) : 0, top = detail ? Math.floor(-transform[5]) : 0;
    canvas.width = Math.max(1, ceil(detail ? Math.min(width, canvas.width - transform[4]) : width) - left);
    canvas.height = Math.max(1, ceil(detail ? Math.min(height, canvas.height - transform[5]) : height) - top);
    // In units of the page scale, so an old canvas still follows the page while a new one is drawn.
    // The fraction of a pixel keeps the browser's rounding from losing a whole one.
    const { pageWidth, pageHeight } = viewport.rawDims;
    const unit = ratio * viewport.width / (viewport.rotation % 180 ? pageHeight : pageWidth);
    for (const [side, pixels] of Object.entries({ left, top, width: canvas.width, height: canvas.height })) {
      canvas.style[side] = `calc(var(--total-scale-factor) * ${((pixels + 0.005) / unit).toFixed(7)}px)`;
    }
    return context.call(this, canvas, [ratio, 0, 0, ratio, -left, -top], ...rest);
  };
}

function libraries() {
  imports ??= (async () => {
    const lib = await import('/vendor/pdfjs/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
    // The viewer components read the core library from this global.
    globalThis.pdfjsLib = lib;
    const components = await import('/vendor/pdfjs/pdf_viewer.min.mjs');
    drawOnScreenPixels(components.PDFPageView);
    return { lib, components };
  })().catch(error => { imports = null; throw error; });
  return imports;
}

// The first page of a small PDF (one picture) as an image, on the white it was drawn for.
export async function pdfToImage(data, scale = 2.5) {
  const { lib } = await libraries();
  const loading = lib.getDocument({ data, isEvalSupported: false, enableXfa: false });
  try {
    const doc = await loading.promise;
    const page = await doc.getPage(1), viewport = page.getViewport({ scale }), canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
    return { src: canvas.toDataURL('image/png'), width: viewport.width / scale, height: viewport.height / scale };
  } finally { await loading.destroy().catch(() => {}); }
}

export async function createPdf({ container, viewerEl, onZoom = () => {}, onPoint, onHistory = () => {} }) {
  const { lib, components } = await libraries();
  const eventBus = new components.EventBus();
  const linkService = new components.PDFLinkService({ eventBus, externalLinkTarget: components.LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer nofollow' });
  const viewer = new components.PDFViewer({ container, viewer: viewerEl, eventBus, linkService, textLayerMode: 1, removePageBorders: false });
  linkService.setViewer(viewer);
  // generation: each open or close supersedes the ones before it, so a document that is still
  // loading when another arrives (or the pane is emptied) is dropped instead of left half shown.
  // A loading task destroyed early never settles, so a superseded open is let go through `dropped`.
  let doc = null, shownId = null, task = null, shownTask = null, generation = 0, supersede = () => {}, mode = 'page-width', pendingBoxes = null, pendingView = null;
  const dispose = loading => loading?.destroy().catch(() => {});
  const scrollbar = createVerticalScrollbar({
    host: container.parentElement, scroller: container, content: viewerEl, label: 'PDF', onCtrlWheel: zoomWheel
  });
  function restoreView(spot) {
    viewer.currentScaleValue = spot?.scale || 'page-width';
    if (spot) { container.scrollTop = spot.top; container.scrollLeft = spot.left; }
    viewer.update();
  }

  eventBus.on('scalechanging', event => {
    onZoom(event.scale);
    scrollbar.sync();
  });
  // A hidden pane (the other view, or a frame being taken down) has no size to fit.
  // A document opened while the pane was hidden is fitted once it shows.
  let resizeFrame = null, ratio = devicePixelRatio;
  const resized = () => {
    if (resizeFrame !== null) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      if (!doc || !container.offsetParent) return;
      // Zooming the window or moving it to another screen: the same pages cover other pixels.
      if (ratio !== devicePixelRatio) { ratio = devicePixelRatio; viewer.refresh(); }
      if (pendingView) { restoreView(pendingView); pendingView = null; }
      else if (mode === 'page-width') viewer.currentScaleValue = 'page-width';
    });
  };
  // A new display ratio changes the pane's size in CSS pixels, in screen pixels, or both.
  new ResizeObserver(resized).observe(container);
  new ResizeObserver(resized).observe(container, { box: 'device-pixel-content-box' });
  function zoomWheel(event) {
    if (!event.ctrlKey || !doc) return;
    event.preventDefault();
    zoom(event.deltaY < 0 ? 1.1 : 1 / 1.1);
  }
  container.addEventListener('wheel', zoomWheel, { passive: false });
  // Double-click a word in the PDF to find the source line that made it.
  viewerEl.addEventListener('dblclick', event => {
    const pageEl = event.target.closest?.('.page');
    if (!pageEl || !doc) return;
    const number = Number(pageEl.dataset.pageNumber), page = viewer.getPageView(number - 1);
    const rect = pageEl.querySelector('.canvasWrapper')?.getBoundingClientRect();
    if (!page?.pdfPage || !page.viewport || !rect?.width || !rect.height) return;
    const px = (event.clientX - rect.left) / rect.width, py = (event.clientY - rect.top) / rect.height;
    if (px < 0 || px > 1 || py < 0 || py > 1) return;
    const [hit, ...alternates] = textContext(pageEl, event.clientX, event.clientY) || [];
    const [left, , , top] = page.pdfPage.view;
    const clamp = value => Math.max(0, Math.min(1, value));
    const point = (clientX, clientY) => {
      const [x, y] = page.viewport.convertToPdfPoint(
        clamp((clientX - rect.left) / rect.width) * page.viewport.width,
        clamp((clientY - rect.top) / rect.height) * page.viewport.height);
      return { x: x - left, y: top - y };
    };
    clearSyncBoxes();
    event.preventDefault();
    getSelection()?.removeAllRanges();
    onPoint({ page: number, ...point(hit?.clientX ?? event.clientX, hit?.clientY ?? event.clientY),
      pdfId: shownId, context: hit?.context, alternates: alternates.map(item => item.context), samples: hit?.samples.map(([x, y]) => point(x, y)) });
  });

  // A link inside the document (\ref, \cite, \eqref, the contents) jumps there; where the reader was
  // is kept, so back() returns to it, and again for each jump before.
  const visited = [];
  function here() {
    const number = viewer.currentPageNumber, page = viewer.getPageView(number - 1);
    if (!page?.viewport) return null;
    const [left, top] = page.viewport.convertToPdfPoint(container.scrollLeft - page.div.offsetLeft - page.div.clientLeft, container.scrollTop - page.div.offsetTop - page.div.clientTop);
    return { pageNumber: number, left, top };
  }
  viewerEl.addEventListener('click', event => {
    const link = event.target.closest?.('.annotationLayer a');
    if (!doc || !link || !(link.getAttribute('href') || '').startsWith('#')) return;
    const spot = here();
    if (!spot) return;
    visited.push(spot);
    if (visited.length > 50) visited.shift();
    onHistory(visited.length);
  }, true);
  function back() {
    const spot = visited.pop();
    onHistory(visited.length);
    if (!spot || !doc) return;
    viewer.scrollPageIntoView({ pageNumber: Math.min(spot.pageNumber, doc.numPages), destArray: [null, { name: 'XYZ' }, spot.left, spot.top, null], allowNegativeOffset: true });
  }
  container.addEventListener('keydown', event => {
    if (event.altKey && event.key === 'ArrowLeft' && !event.ctrlKey && !event.shiftKey && !event.metaKey && visited.length) { event.preventDefault(); back(); }
  });

  function zoomTo(scale) {
    if (!doc) return;
    mode = 'custom';
    viewer.currentScale = Math.min(5, Math.max(0.25, scale));
  }
  const zoom = factor => zoomTo(viewer.currentScale * factor);
  let flash = null, flashTimer;
  function clearSyncBoxes() {
    pendingBoxes = null;
    clearTimeout(flashTimer);
    flash?.page.div.querySelectorAll('.sync-box').forEach(box => box.remove());
    flash = null;
  }

  function paintSyncBoxes() {
    const { page, boxes } = flash;
    const [left, , , top] = page.pdfPage.view;
    page.div.querySelectorAll('.sync-box').forEach(box => box.remove());
    for (const box of boxes) {
      const [x1, y1] = page.viewport.convertToViewportPoint(left + box.left, top - box.top);
      const [x2, y2] = page.viewport.convertToViewportPoint(left + box.left + box.width, top - box.top - box.height);
      const div = document.createElement('div');
      div.className = 'sync-box';
      Object.assign(div.style, { left: Math.min(x1, x2) - 2 + 'px', top: Math.min(y1, y2) - 2 + 'px', width: Math.abs(x2 - x1) + 4 + 'px', height: Math.abs(y2 - y1) + 4 + 'px' });
      page.div.append(div);
    }
  }

  function showBoxes(boxes) {
    if (!doc || !boxes?.length) return;
    clearSyncBoxes();
    const first = boxes[0], page = viewer.getPageView(first.page - 1);
    if (!page) return;
    if (!page.pdfPage || !page.viewport || !page.div.isConnected) { pendingBoxes = boxes; return; }
    const [left, , , top] = page.pdfPage.view;
    viewer.scrollPageIntoView({ pageNumber: first.page, destArray: [null, { name: 'XYZ' }, left + Math.max(0, first.left - 24), top - Math.max(0, first.top - 60), null], allowNegativeOffset: true });
    flash = { page, boxes: boxes.filter(box => box.page === first.page),
      waiting: page.renderingState !== components.RenderingStates.FINISHED };
    paintSyncBoxes();
    flashTimer = setTimeout(clearSyncBoxes, flash.waiting ? 10000 : 2600);
  }
  eventBus.on('pagesinit', () => {
    const boxes = pendingBoxes;
    if (boxes) requestAnimationFrame(() => { if (pendingBoxes === boxes) showBoxes(boxes); });
  });
  eventBus.on('pagerendered', ({ source, cssTransform, isDetailView }) => {
    if (!flash || source !== flash.page || isDetailView) return;
    // A page can reset its children while its first canvas is being created.
    paintSyncBoxes();
    if (flash.waiting && !cssTransform) {
      flash.waiting = false;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(clearSyncBoxes, 2600);
    }
  });

  async function showSource(boxes, text, line, column, current) {
    const shown = doc;
    if (!shown) return;
    const numbers = [...new Set(boxes.map(box => box.page))].filter(page => page >= 1 && page <= shown.numPages);
    const readRows = async page => {
      try {
        const pdfPage = await shown.getPage(page);
        const content = await pdfPage.getTextContent();
        return { page, rows: pdfTextRows(pdfPage, content, boxes.filter(box => box.page === page)) };
      } catch { return { page, rows: [] }; }
    };
    const pages = await Promise.all(numbers.map(readRows));
    if (!current() || shown !== doc) return;
    let match = findPdfToken(text, line, column, pages);
    if ((!match || match.matches < 4) && numbers.length) {
      // A long input line can wrap past the page where SyncTeX tagged it.
      const neighbors = [Math.min(...numbers) - 1, Math.max(...numbers) + 1]
        .filter(page => page >= 1 && page <= shown.numPages);
      pages.push(...await Promise.all(neighbors.map(readRows)));
      if (!current() || shown !== doc) return;
      match = findPdfToken(text, line, column, pages) ?? match;
    }
    const precise = match && tokenBox(match, document.createElement('canvas').getContext('2d'));
    try {
      const number = (precise || boxes[0]).page;
      const view = viewer.getPageView(number - 1);
      if (view && !view.pdfPage) {
        const page = await shown.getPage(number);
        if (current() && shown === doc && !view.pdfPage) view.setPdfPage(page);
      }
    } catch { /* A failed page load may be retried by the viewer. */ }
    if (current() && shown === doc) showBoxes(precise ? [precise] : boxes);
  }

  return {
    get loaded() { return !!doc; },
    get id() { return shownId; },
    syncScrollbar: scrollbar.sync,
    // True once the document is on show; false when something newer came first.
    async open(data, id) {
      const mine = ++generation;
      supersede();
      const dropped = new Promise(resolve => { supersede = () => resolve(null); });
      if (task !== shownTask) dispose(task);
      const loading = (task = lib.getDocument({ data, isEvalSupported: false, enableXfa: false }));
      let timer, listener;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('PDF.js timed out')), 15000); });
      try {
        const loaded = loading.promise.then(async next => { await next.getPage(1); return next; });
        const next = await Promise.race([loaded, dropped, timeout]);
        if (mine !== generation || !next) return false;
        const keep = pendingView || (doc ? { scale: viewer.currentScaleValue, top: container.scrollTop, left: container.scrollLeft } : {});
        const old = shownTask;
        clearSyncBoxes();
        doc = next; shownTask = loading; shownId = id;
        const ready = new Promise(resolve => {
          listener = resolve;
          eventBus.on('pagesinit', listener, { once: true });
        });
        viewer.setDocument(next);
        linkService.setDocument(next, null);
        dispose(old);
        await Promise.race([ready, dropped, timeout]);
        if (mine !== generation) return false;
        if (container.offsetParent) { pendingView = null; restoreView(keep); }
        else pendingView = keep;
        scrollbar.sync();
        return true;
      } catch (error) {
        if (mine !== generation) return false;
        if (shownTask === loading) this.close();
        throw error;
      } finally {
        clearTimeout(timer);
        if (listener) eventBus.off('pagesinit', listener);
        if (task === loading && shownTask !== loading) { task = null; dispose(loading); }
        if (mine === generation) supersede = () => {};
      }
    },
    // A box of the built PDF (points from the page's top left) as an image.
    async crop(box, scale = 2.5) {
      if (!doc) return null;
      const page = await doc.getPage(box.page), viewport = page.getViewport({ scale }), full = document.createElement('canvas');
      full.width = Math.ceil(viewport.width); full.height = Math.ceil(viewport.height);
      await page.render({ canvas: full, canvasContext: full.getContext('2d'), viewport }).promise;
      const pad = 3, cut = document.createElement('canvas');
      cut.width = Math.ceil((box.width + 2 * pad) * scale); cut.height = Math.ceil((box.height + 2 * pad) * scale);
      cut.getContext('2d').drawImage(full, (box.left - pad) * scale, (box.top - pad) * scale, cut.width, cut.height, 0, 0, cut.width, cut.height);
      return { src: cut.toDataURL('image/png'), width: box.width + 2 * pad, height: box.height + 2 * pad };
    },
    // A box drawn on a page (CSS pixels from the page's top left, as shown now) as a sharp picture:
    // the region is drawn again from the PDF at about 3000 pixels on its long side, on white.
    async snip(number, rect) {
      const view = viewer.getPageView(number - 1);
      if (!doc || !view?.viewport) return null;
      const a = view.viewport.convertToPdfPoint(rect.x, rect.y), b = view.viewport.convertToPdfPoint(rect.x + rect.width, rect.y + rect.height);
      const size = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), 1);
      const scale = Math.min(4, Math.max(2, 3000 / size));
      const page = await doc.getPage(number), viewport = page.getViewport({ scale, rotation: view.viewport.rotation });
      const [x1, y1] = viewport.convertToViewportPoint(...a), [x2, y2] = viewport.convertToViewportPoint(...b);
      const left = Math.floor(Math.min(x1, x2)), top = Math.floor(Math.min(y1, y2));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(Math.max(x1, x2)) - left); canvas.height = Math.max(1, Math.ceil(Math.max(y1, y2)) - top);
      await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, transform: [1, 0, 0, 1, -left, -top] }).promise;
      return canvas;
    },
    // Nothing shown: the main file changed and its PDF is not built yet.
    close() {
      generation++;
      supersede();
      if (task !== shownTask) dispose(task);
      clearSyncBoxes();
      task = null; pendingView = null;
      if (visited.length) { visited.length = 0; onHistory(0); }
      if (!doc) return;
      const old = shownTask;
      doc = null; shownTask = null; shownId = null;
      viewer.setDocument(null);
      linkService.setDocument(null, null);
      scrollbar.sync();
      dispose(old);
    },
    zoomTo,
    zoomIn: () => zoom(1.15),
    zoomOut: () => zoom(1 / 1.15),
    fit() { mode = 'page-width'; if (doc) viewer.currentScaleValue = 'page-width'; },
    back,
    showBoxes,
    showSource
  };
}
