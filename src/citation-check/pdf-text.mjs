import { readFile } from 'node:fs/promises';

export const MAX_PDF_BYTES = 35 * 1024 * 1024;
export const isPdf = bytes => Buffer.from(bytes.subarray(0, 5)).toString() === '%PDF-';
let pdfjs;

async function loadPdfJs() {
  globalThis.DOMMatrix ??= class DOMMatrix {};
  Uint8Array.prototype.toHex ??= function () { return Buffer.from(this).toString('hex'); };
  globalThis.pdfjsWorker ??= await import('../../public/vendor/pdfjs/pdf.worker.min.mjs');
  return import('../../public/vendor/pdfjs/pdf.min.mjs');
}

export async function extractPdfPages(input, { signal } = {}) {
  signal?.throwIfAborted();
  const bytes = typeof input === 'string' ? await readFile(input, { signal }) : input;
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_PDF_BYTES || !isPdf(bytes)) throw Error('PDF 无效或超过 35 MB');
  const { getDocument } = await (pdfjs ??= loadPdfJs());
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, isEvalSupported: false });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 1000) throw Error('PDF 超过 1000 页');
    const pages = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      signal?.throwIfAborted();
      const sheet = await pdf.getPage(page);
      const { items } = await sheet.getTextContent();
      let text = '', y, edge;
      for (const item of items) {
        if (typeof item.str !== 'string') continue;
        const [, , , , x, baseline] = item.transform;
        if (y !== undefined && Math.abs(y - baseline) > Math.max(2, item.height * 0.35) && !text.endsWith('\n')) text += '\n';
        if (item.str && text && !/\s$/.test(text) && x > edge + 0.5) text += ' ';
        text += item.str + (item.hasEOL ? '\n' : '');
        y = baseline;
        edge = x + item.width;
      }
      pages.push({ page, text: text.replace(/(\p{L})[-\u00ad][ \t]*\n[ \t]*(?=\p{Ll})/gu, '$1').replace(/\u00ad/g, '').trim() });
      sheet.cleanup();
    }
    return { numPages: pdf.numPages, pages, fullText: pages.map(page => page.text).join('\n\n') };
  } finally {
    await task.destroy();
  }
}
