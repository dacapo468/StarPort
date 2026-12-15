import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32 } from 'node:zlib';

const WIDTH = 760;
const PAGE_HEIGHT = 1120;
const MAX_BYTES = 100 * 1024 * 1024;
const fail = (message, status) => Object.assign(new Error(message), { status });

function browserPaths() {
  const { env, platform } = process;
  const windows = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const apps = platform === 'win32'
    ? windows.flatMap(dir => [join(dir, 'Microsoft/Edge/Application/msedge.exe'), join(dir, 'Google/Chrome/Application/chrome.exe')])
    : platform === 'darwin'
      ? ['/Applications', join(homedir(), 'Applications')].flatMap(dir =>
        ['Google Chrome', 'Microsoft Edge', 'Chromium'].map(name => join(dir, name + '.app', 'Contents/MacOS', name)))
      : (env.PATH || '').split(delimiter).filter(Boolean).flatMap(dir =>
        ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].map(name => join(dir, name)));
  return [...new Set([env.STARPORT_EXPORT_BROWSER, ...apps].filter(file => file && existsSync(file)))];
}

async function withBrowser(executable, signal, render) {
  const profile = await mkdtemp(join(tmpdir(), 'starport-export-'));
  const browser = spawn(executable, ['--headless=new', '--mute-audio', '--remote-debugging-pipe', '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
    '--user-data-dir=' + profile, 'about:blank'], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']
  });
  const pending = new Map();
  let id = 0, buffer = '', failure;
  const decoder = new StringDecoder('utf8');
  const input = browser.stdio[3], output = browser.stdio[4];
  const abort = error => {
    failure ||= error;
    for (const { reject } of pending.values()) reject(failure);
    pending.clear();
  };
  const disconnected = () => abort(new Error('Browser disconnected'));
  const timedOut = () => abort(signal.reason);
  const startup = setTimeout(() => abort(new Error('Browser startup timed out')), 8000);
  const closed = new Promise(resolve => browser.once('close', resolve));
  browser.once('error', abort);
  browser.once('exit', disconnected);
  input.on('error', abort);
  output.on('error', abort);
  output.on('end', disconnected);
  signal.addEventListener('abort', timedOut, { once: true });
  if (signal.aborted) timedOut();
  output.on('data', chunk => {
    buffer += decoder.write(chunk);
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    }
  });

  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    const current = ++id;
    pending.set(current, { resolve, reject });
    input.write(JSON.stringify({ id: current, method, params, sessionId }) + '\0');
  });
  try {
    const { targetInfos } = await call('Target.getTargets');
    const { sessionId } = await call('Target.attachToTarget', {
      targetId: targetInfos.find(target => target.type === 'page').targetId, flatten: true
    });
    clearTimeout(startup);
    return await render((method, params) => call(method, params, sessionId));
  } finally {
    clearTimeout(startup);
    if (!failure) await Promise.race([call('Browser.close').catch(() => {}), delay(1200)]);
    if (browser.exitCode == null && browser.signalCode == null) browser.kill();
    await Promise.race([closed, delay(2000)]);
    signal.removeEventListener('abort', timedOut);
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {});
  }
}

// Runs inside the export page. Use document coordinates and keep glyphs away from page cuts.
async function layout(format, pageHeight) {
  document.body.getBoundingClientRect();
  await document.fonts.ready;
  for (const math of document.querySelectorAll('.katex-display')) {
    const glyphs = math.querySelector('.katex-html');
    if (glyphs?.scrollWidth > math.clientWidth) {
      glyphs.style.zoom = String(math.clientWidth / glyphs.scrollWidth);
    }
  }
  if (format !== 'png') return;

  const content = document.createElement('div');
  content.append(...document.body.children);
  document.body.append(content);
  const total = Math.ceil(content.getBoundingClientRect().height);
  const starts = Array.from(document.querySelectorAll('.conversation > article'), node =>
    Math.floor(node.getBoundingClientRect().top - 4));
  const occupied = [];
  const mark = rect => {
    if (rect.height > 0) occupied.push([Math.floor(rect.top - 1), Math.ceil(rect.bottom + 1)]);
  };
  for (const node of document.querySelectorAll('.message-header, .wf-card-head, .wf-step-head, .katex, svg')) {
    mark(node.getBoundingClientRect());
  }
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.data.trim() || node.parentElement.closest('.katex, script, style')) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) mark(rect);
  }
  occupied.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const rect of occupied) {
    const last = merged.at(-1);
    if (last && rect[0] < last[1]) last[1] = Math.max(last[1], rect[1]);
    else merged.push(rect);
  }
  const edges = [0];
  while (edges.at(-1) + pageHeight < total) {
    const start = edges.at(-1), limit = start + pageHeight;
    const boundary = starts.findLast(y => y > start + pageHeight * 0.62 && y <= limit);
    const glyph = merged.findLast(([top, bottom]) => top < limit && bottom > limit);
    const end = boundary ?? (glyph?.[0] > start ? glyph[0] : limit);
    edges.push(end);
    if (edges.length > 100) throw Error('too many PNG pages');
  }
  edges.push(total);

  const viewport = document.createElement('div');
  viewport.style.overflow = 'hidden';
  viewport.append(content);
  const footer = document.createElement('div');
  footer.className = 'export-page-number';
  document.body.append(viewport, footer);
  window.drawExportPage = index => {
    const start = edges[index], height = edges[index + 1] - start;
    const pad = index === 0 ? 0 : 18;
    viewport.style.height = (height + pad) + 'px';
    content.style.transform = 'translateY(' + (pad - start) + 'px)';
    content.style.clipPath = 'inset(' + start + 'px 0 ' + (total - start - height) + 'px 0)';
    footer.hidden = edges.length === 2;
    footer.textContent = (index + 1) + ' / ' + (edges.length - 1);
    return height + pad + (footer.hidden ? 0 : footer.offsetHeight);
  };
  return edges.length - 1;
}

const staticStyles = `
  .theme-switcher, .code-copy { display: none !important; }
  .export-topbar { position: static; backdrop-filter: none; }
  .export-topbar-inner { padding-block: 24px; }
  .export-titles h1 { font-size: 24px; }
  .theme-emblem { width: 38px; height: 38px; }
  .conversation { padding-bottom: 14px; }
  .message-body pre, .wf-card pre, .message-tools pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  .message-body table { display: table; table-layout: fixed; width: 100%; overflow-wrap: anywhere; }
  .export-page-number { padding: 8px 30px 15px; color: var(--muted); text-align: right; }
  @media print {
    .export-topbar-inner, .conversation { padding-inline: 0; }
    pre, .code-box, .wf-card, .wf-step { overflow: visible !important; }
    p, pre { orphans: 2; widows: 2; }
    .message-header, .wf-step-head, .wf-card-head, h2, h3, h4 { break-after: avoid; }
    .katex-display, tr { break-inside: avoid; }
  }
`;

async function renderDocument(call, html, format) {
  const width = format === 'png' ? WIDTH : 690;
  const { frameTree } = await call('Page.getFrameTree');
  await call('Emulation.setDeviceMetricsOverride', { width, height: 1200, deviceScaleFactor: format === 'png' ? 2 : 1, mobile: false });
  // Keep the export session offline and disable the interactive HTML script.
  const csp = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'\">";
  await call('Page.setDocumentContent', {
    frameId: frameTree.frame.id,
    html: html.replace('<head>', '<head>' + csp).replace('</head>', '<style>' + staticStyles + '</style></head>')
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'Browser layout failed');
    return result.result.value;
  };
  const pages = await evaluate('(' + layout.toString() + ')(' + JSON.stringify(format) + ',' + PAGE_HEIGHT + ')');
  if (format === 'pdf') {
    const { data } = await call('Page.printToPDF', {
      printBackground: true, paperWidth: 8.27, paperHeight: 11.69,
      marginTop: 0.47, marginBottom: 0.47, marginLeft: 0.51, marginRight: 0.51
    });
    return [Buffer.from(data, 'base64')];
  }
  const images = [];
  let bytes = 0;
  for (let index = 0; index < pages; index++) {
    const height = await evaluate('window.drawExportPage(' + index + ')');
    const { data } = await call('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 }
    });
    const image = Buffer.from(data, 'base64');
    bytes += image.length;
    if (bytes > MAX_BYTES) throw fail('图片导出超过大小限制，请选择较短片段或导出 PDF', 413);
    images.push(image);
  }
  return images;
}

let rendering = 0;
export async function renderChatExport(html, format, { signal } = {}) {
  const executables = browserPaths();
  if (!executables.length) throw fail('导出图片或 PDF 需要电脑安装 Edge、Chrome 或 Chromium', 503);
  if (rendering >= 2) throw fail('已有导出正在进行，请稍后重试', 429);
  rendering++;
  const deadline = AbortSignal.timeout(90000);
  const request = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    let lastError;
    for (const executable of executables) {
      try {
        request.throwIfAborted();
        const files = await withBrowser(executable, request, call => renderDocument(call, html, format));
        if (files[0].length > MAX_BYTES) throw fail('导出超过大小限制，请选择较短片段', 413);
        return files;
      } catch (error) {
        if (error.status) throw error;
        lastError = error;
        if (request.aborted || /too many PNG pages/.test(error.message)) break;
      }
    }
    if (/too many PNG pages/.test(lastError?.message)) throw fail('图片导出超过 100 页，请选择较短片段或导出 PDF', 413);
    if (deadline.aborted) throw fail('导出超时，请选择较短片段后重试', 504);
    throw fail('本机浏览器无法完成导出，请检查 Edge、Chrome 或 Chromium 是否可用', 503);
  } finally {
    rendering--;
  }
}

// PNG is already compressed. Store the pages in a single ZIP.
export function zipExportPages(images, basename) {
  const local = [], central = [];
  let offset = 0, centralSize = 0;
  for (const [index, image] of images.entries()) {
    const name = Buffer.from(basename + '-' + String(index + 1).padStart(String(images.length).length, '0') + '.png');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(image), 14);
    header.writeUInt32LE(image.length, 18);
    header.writeUInt32LE(image.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 28);
    record.writeUInt32LE(offset, 42);
    local.push(header, name, image);
    central.push(record, name);
    offset += header.length + name.length + image.length;
    centralSize += record.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(images.length, 8);
  end.writeUInt16LE(images.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}
