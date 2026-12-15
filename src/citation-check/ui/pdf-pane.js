import * as lib from '/vendor/pdfjs/pdf.min.mjs';
import { findFuzzyMatch, findQuotePage } from './highlight.js';

lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
globalThis.pdfjsLib = lib;
const { EventBus, PDFLinkService, PDFViewer, LinkTarget } = await import('/vendor/pdfjs/pdf_viewer.min.mjs');

export function createPdfPane({ container, viewerEl, fallback, scaleLabel, token }) {
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer' });
  const viewer = new PDFViewer({ container, viewer: viewerEl, eventBus, linkService, textLayerMode: 1 });
  linkService.setViewer(viewer);
  let task, doc, generation = 0, focusTurn = 0, pending, currentUrl, evidence, boxes, fitMode = true, fallbackState = null;
  const positions = new Map();
  const layout = new ResizeObserver(() => { if (fitMode && doc && container.clientWidth > 0) viewer.currentScaleValue = 'page-width'; });
  layout.observe(container);
  eventBus.on('scalechanging', event => { scaleLabel.textContent = Math.round(event.scale * 100) + '%'; });
  eventBus.on('textlayerrendered', ({ pageNumber }) => {
    if (evidence?.page === pageNumber) drawEvidence(evidence.text, pageNumber);
    if (boxes?.some(box => box.page === pageNumber)) drawBoxes(boxes, pageNumber);
  });

  function renderFallback() {
    if (!fallbackState) return;
    fallback.textContent = globalThis.StarportI18n?.t('已定位至第 {page} 页。原句：{text}', fallbackState)
      ?? ('已定位至第 ' + fallbackState.page + ' 页。原句：' + fallbackState.text);
  }
  function clear() {
    focusTurn++;
    evidence = boxes = fallbackState = null;
    fallback.hidden = true;
    viewerEl.querySelectorAll('.evidence-highlight').forEach(node => node.remove());
  }
  function scrollToPage(pageNumber) {
    if (!doc) return;
    viewer.scrollPageIntoView({ pageNumber: Math.min(doc.numPages, Math.max(1, Number(pageNumber) || 1)) });
  }
  async function open(url, { keepPosition = false } = {}) {
    if (url && url === currentUrl) return pending;
    const mine = ++generation, old = task;
    if (keepPosition && doc) positions.set(currentUrl, { top: container.scrollTop, left: container.scrollLeft, scale: viewer.currentScaleValue });
    currentUrl = url;
    clear();
    viewer.setDocument(null);
    linkService.setDocument(null);
    doc = null; task = null;
    if (old) void old.destroy().catch(() => {});
    if (!url) return false;
    const loading = task = lib.getDocument({ url, httpHeaders: { 'X-Hub-Token': token() }, isEvalSupported: false, enableXfa: false });
    pending = (async () => {
      try {
        const pdf = await loading.promise;
        if (mine !== generation) return false;
        doc = pdf;
        const saved = keepPosition ? positions.get(url) : null;
        viewer.setDocument(doc);
        linkService.setDocument(doc);
        await viewer.firstPagePromise;
        if (mine !== generation) return false;
        viewer.currentScaleValue = saved?.scale || 'page-width';
        fitMode = !saved || saved.scale === 'page-width';
        if (saved) container.scrollTo({ top: saved.top, left: saved.left });
        return true;
      } catch (error) {
        if (mine !== generation) return false;
        currentUrl = null;
        throw error;
      }
    })();
    return pending;
  }
  function mark(sheet, left, top, width, height) {
    const mark = document.createElement('div');
    mark.className = 'evidence-highlight';
    Object.assign(mark.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
    sheet.append(mark);
    return mark;
  }
  function spansOn(page) {
    return [...(viewer.getPageView(page - 1)?.div.querySelectorAll('.textLayer span') || [])]
      .filter(span => span.childNodes.length === 1 && span.firstChild.nodeType === Node.TEXT_NODE && span.textContent.trim());
  }
  function drawEvidence(text, page) {
    const sheet = viewer.getPageView(page - 1)?.div;
    if (!sheet) return null;
    const spans = spansOn(page), match = findFuzzyMatch(spans.map(span => span.textContent), text);
    if (!match) return null;
    sheet.querySelectorAll('.evidence-highlight').forEach(node => node.remove());
    const origin = sheet.getBoundingClientRect(), range = document.createRange();
    let first;
    for (const { index, start, end } of match.spans) {
      const node = spans[index].firstChild;
      range.setStart(node, start);
      range.setEnd(node, end);
      for (const rect of range.getClientRects()) {
        if (!rect.width || !rect.height) continue;
        const marker = mark(sheet, rect.left - origin.left - sheet.clientLeft, rect.top - origin.top - sheet.clientTop,
          rect.width, rect.height);
        first ||= marker;
      }
    }
    return first;
  }
  function waitForText(page) {
    if (spansOn(page).length) return Promise.resolve();
    return new Promise(resolve => {
      const stop = () => { clearTimeout(timer); eventBus.off('textlayerrendered', onText); resolve(); };
      const onText = event => { if (event.pageNumber === page) stop(); };
      const timer = setTimeout(stop, 1800);
      eventBus.on('textlayerrendered', onText);
    });
  }
  async function highlightQuote(text, { pageHint = 1 } = {}) {
    if (!doc || !text) return false;
    clear();
    const current = doc, mine = focusTurn;
    const hint = Math.min(doc.numPages, Math.max(1, Math.floor(Number(pageHint) || 1)));
    scrollToPage(hint);
    const best = await findQuotePage(current.numPages, async page => {
      const sheet = await current.getPage(page);
      const { items } = await sheet.getTextContent();
      return items.map(item => item.str || '');
    }, text, { pageHint: hint, isCurrent: () => mine === focusTurn });
    if (!best || mine !== focusTurn) return false;
    if (best.match) {
      scrollToPage(best.page);
      await waitForText(best.page);
      if (mine !== focusTurn) return false;
      const first = drawEvidence(text, best.page);
      if (first) {
        evidence = { text, page: best.page };
        first.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        return true;
      }
    }
    scrollToPage(hint);
    fallbackState = { page: hint, text };
    renderFallback();
    fallback.hidden = false;
    return false;
  }
  function drawBoxes(entries, pageNumber) {
    const sheet = viewer.getPageView(pageNumber - 1);
    if (!sheet?.pdfPage) return;
    sheet.div.querySelectorAll('.evidence-highlight').forEach(node => node.remove());
    const [left, , , top] = sheet.pdfPage.view;
    for (const box of entries.filter(item => item.page === pageNumber)) {
      const [x1, y1] = sheet.viewport.convertToViewportPoint(left + box.left, top - box.top);
      const [x2, y2] = sheet.viewport.convertToViewportPoint(left + box.left + box.width, top - box.top - box.height);
      mark(sheet.div, Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    }
  }
  async function showBoxes(entries) {
    if (!doc || !entries?.length) return;
    clear();
    boxes = entries;
    const page = entries[0].page;
    scrollToPage(page);
    await waitForText(page);
    if (boxes === entries) drawBoxes(entries, page);
  }
  function zoom(factor) { if (doc) { fitMode = false; viewer.currentScale = Math.min(5, Math.max(0.25, viewer.currentScale * factor)); } }
  return {
    open, scrollToPage, highlightQuote, showBoxes, zoomIn: () => zoom(1.15), zoomOut: () => zoom(1 / 1.15),
    fit() { if (doc) { fitMode = true; viewer.currentScaleValue = 'page-width'; } },
    toggleTheme() { return container.classList.toggle('pdf-dark'); },
    refreshText: renderFallback,
    close() { layout.disconnect(); return open(null); }
  };
}
