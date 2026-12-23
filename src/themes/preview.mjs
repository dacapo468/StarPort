import { lstat, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { previewImages } from '../context-mcp.mjs';
import { engine } from './engine.mjs';
import { parseThemePreviewDraft } from './turn.mjs';
import { renderThemePreview } from './preview-render.mjs';

export const themePreviewTool = 'starport_theme_preview';
let working = 0;
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

async function confirmFolder(folder) {
  const current = await lstat(folder.path);
  if (!current.isDirectory() || !sameFile(current, folder.identity) || await realpath(folder.path) !== folder.canonical) {
    throw Error('本轮截图目录已变更。');
  }
}

function surfaceReport(theme) {
  const resolved = engine.resolve(theme);
  const surfaces = {};
  for (const view of ['home', 'chat']) {
    const details = resolved.surfaceDetails?.[view] || {};
    const keys = engine.viewRegions(view).filter(key => Object.hasOwn(details, key) || engine.surfaceKeys.includes(key));
    surfaces[view] = Object.fromEntries(keys.map(key => {
      const requested = engine.effectiveSurface(theme, view, key);
      const value = details[key];
      if (!value) {
        const family = engine.surfaceFamily(key);
        const vars = resolved.vars;
        const prefix = '--theme-surface-' + family;
        const fallback = { rail: '--surface-rail', card: '--surface-elevated', composer: '--surface-input' };
        const code = key === 'codeBlock';
        const opacity = code ? 1 : Number(vars[prefix + '-opacity'] ?? 1);
        const color = code ? vars['--code-block-surface'] : vars[fallback[family]];
        const text = code ? vars['--code-pre-ink'] : vars[prefix + '-ink'] || vars['--ink'];
        const blur = code ? 0 : parseFloat(vars[prefix + '-blur'] || '0');
        return [key, { requested, actual: { color, opacity, blur, text }, contrast: opacity === 1 ? engine.contrast(text, color) : null }];
      }
      const { opacity, text, muted, shadow } = value;
      return [key, { requested, actual: { ...requested, opacity, text, muted, textShadow: shadow }, contrast: value.contrast }];
    }));
  }
  return { surfaces, adjustments: resolved.adjustments || [] };
}

export function themePreviewSession({ proposals, options, turnSignal, mode, filesFallback = false, render = renderThemePreview, deadline = 55000 }) {
  const lifetime = new AbortController();
  const pending = new Set();
  let attempts = 0, renders = 0, folder;
  async function prepareFiles() {
    if (mode !== 'files' && !filesFallback) return null;
    try {
      if (!folder) {
        const path = await mkdtemp(options.inbox.path + '-preview-');
        folder = { path, canonical: await realpath(path), identity: await lstat(path), files: new Map() };
      }
      return folder.path;
    } catch {
      if (mode === 'files') mode = 'text';
      return null;
    }
  }
  async function preview(draft, transport) {
    if (++attempts > 8) throw Error('本轮主题预览工具最多调用 8 次（包括校验失败）。');
    if (renders >= 3) throw Error('本轮已完成 3 次主题预览，请直接交稿。');
    if (working >= 2 || pending.size) throw Error('已有主题预览在处理，请稍后重试。');
    const candidate = parseThemePreviewDraft(draft);
    const timeout = AbortSignal.timeout(deadline);
    const signal = AbortSignal.any([lifetime.signal, turnSignal, timeout]);
    let output = mode === 'mcp' && transport === 'command' ? folder ? 'files' : 'text' : mode;
    let validated = false;
    working++;
    try {
      const payload = await proposals.ingest(candidate, { ...options, signal, dryRun: true });
      signal.throwIfAborted();
      validated = true;
      renders++;
      const report = surfaceReport(payload.proposal.theme);
      if (output === 'files' && !await prepareFiles()) output = 'text';
      const views = await render(payload.proposal.theme, payload.media, options.viewport, signal, { capture: output !== 'text' })
        .catch(() => { signal.throwIfAborted(); return null; });
      signal.throwIfAborted();
      if (!views) return { status: 'no-browser', note: '未能启动可用的预览浏览器。已完成配置检查；没有看到成品。', ...report };
      const images = [];
      const descriptions = [];
      for (const { image, ...view } of views) {
        signal.throwIfAborted();
        let path;
        if (image && output === 'files') {
          await confirmFolder(folder);
          path = join(folder.path, renders + '-' + view.name + '.jpg');
          const file = await open(path, 'wx', 0o600);
          try {
            folder.files.set(path, await file.stat());
            await confirmFolder(folder);
            signal.throwIfAborted();
            await file.writeFile(image);
          } finally { await file.close(); }
        }
        if (image && output === 'mcp') images.push({ type: 'image', mimeType: 'image/jpeg', data: image.toString('base64') });
        descriptions.push({ ...view, ...(path && { path }) });
      }
      return { status: 'ok', renders, ...(output === 'text' && { note: '此通道仅提供渲染报告，没有传递截图。' }),
        ...report, views: descriptions, [previewImages]: images };
    } catch (error) {
      if (timeout.aborted) throw Error('主题预览超时，请减少媒体尺寸或图层；可以直接交稿。');
      if (signal.aborted) throw Error('主题预览已取消。');
      // Filesystem failures can include private absolute paths. Validation errors carry
      // input-relative names and intentionally survive intact.
      if (!validated) throw error.code ? Error('无法读取草稿素材，请确认素材仍在本轮收件目录。') : error;
      throw Error('浏览器未能完成主题预览，可以根据配置报告继续交稿。');
    } finally { working--; }
  }
  return {
    prepareFiles,
    enableMcpImages() { mode = 'mcp'; },
    call(draft, transport) {
      const task = preview(draft, transport);
      pending.add(task);
      task.then(() => pending.delete(task), () => pending.delete(task));
      return task;
    },
    async close() {
      lifetime.abort();
      await Promise.allSettled(pending);
      if (!folder) return;
      await confirmFolder(folder);
      for (const [path, identity] of folder.files) {
        const current = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (current?.isFile() && sameFile(current, identity)) await unlink(path);
      }
      await rmdir(folder.path);
      folder = null;
    }
  };
}
