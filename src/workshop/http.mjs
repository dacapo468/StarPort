import { readFile } from 'node:fs/promises';
import { check, failure } from './archive.mjs';

export async function handleWorkshop({ workshop, path, method, read, local, signal }) {
  const base = '/api/workshop';
  if (path !== base && !path.startsWith(base + '/')) return null;
  const rest = path.slice(base.length);
  await workshop.ready;
  if (method === 'GET') {
    if (!rest) return { data: workshop.touch() };
    if (rest === '/player-skins') return { data: { skins: workshop.data.playerSkins() } };
    const image = rest.match(/^\/files\/([a-z0-9-]{1,41})\/([a-zA-Z0-9_+@./-]+\.(?:png|webp))$/);
    if (image) {
      const [, id, name] = image;
      const item = workshop.get(id);
      const file = item && item.type !== 'plugin' && workshop.file(id, name);
      check(file, '工坊图片不存在', 404);
      return { body: await readFile(file), type: name.endsWith('.webp') ? 'image/webp' : 'image/png' };
    }
    const preview = rest.match(/^\/preview\/([a-z0-9-]{1,41})$/);
    if (preview) return { body: await workshop.previewBytes(preview[1]), type: 'image/webp' };
  } else {
    check(local, '此操作仅限本机同源请求', 403);
    const preview = rest.match(/^\/([a-z0-9-]{1,41})\/preview$/);
    if (method === 'POST' && preview) {
      const input = await read(1024) ?? {};
      check(input && typeof input === 'object' && !Array.isArray(input) &&
        Object.keys(input).every(key => key === 'sha256') &&
        (!Object.hasOwn(input, 'sha256') || /^[a-f0-9]{64}$/.test(input.sha256) && typeof input.sha256 === 'string'),
      '立绘预览请求无效', 400);
      return { ...await workshop.portraitPreview(preview[1], input.sha256, signal), noStore: true };
    }
    if (method === 'POST' && rest === '/refresh') return { data: await workshop.refresh() };
    if (method === 'PATCH' && rest === '/source') return { data: await workshop.chooseSource((await read(1024))?.source) };
    const install = rest.match(/^\/([a-z0-9-]{1,41})\/install$/);
    if (method === 'POST' && install) {
      // Do not forward client-supplied "automatic", URL, source or path fields.
      const { confirmed, sha256, version } = await read(2048) || {};
      await workshop.install(install[1], { confirmed, sha256, version });
      return { data: workshop.catalog() };
    }
    const remove = rest.match(/^\/([a-z0-9-]{1,41})$/);
    if (method === 'DELETE' && remove) {
      await workshop.remove(remove[1]);
      return { data: workshop.catalog() };
    }
  }
  throw failure('工坊接口不存在', 404);
}

const editor = /^\/(?:latex\/|latex-dock\.(?:css|js)$|latex-keybinds\.js$|vendor\/(?:codemirror(?:-LICENSE\.txt|\.mjs)$|pdfjs\/|latex-vendor\.json$))/i;
const images = /^\/world\/(?:assets|companion-portraits|companion-avatars)\/.*\.(png|webp)$/i;
export function workshopStatic(workshop, plugins, name) {
  if (!workshop.managed) return;
  if (editor.test(name)) {
    const file = plugins.uis.has('latex') && workshop.file('latex', 'public' + name);
    check(file, 'LaTeX 编辑器未启用', 404);
    return file;
  }
  if (images.test(name)) {
    const file = workshop.asset(name);
    check(file, '请先下载这份美术资源', 404);
    return file;
  }
}
export function withoutLatex(html) {
  return html.replace(/<link\b[^>]*href="\/latex-dock\.css"[^>]*>|<script\b[^>]*src="\/latex-(?:dock|keybinds)\.js"[^>]*><\/script>/gi, '');
}
export const disabledEditor = '<!doctype html><html class="plugin-disabled"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/tokens.css">' +
  '<script src="/theme.js"></script><title>LaTeX</title><body style="font:14px system-ui;color:var(--ink);background:var(--surface-main);padding:3em">' +
  '<p>请在创意工坊安装并启用 LaTeX 编辑器。</p><p>Install and enable the LaTeX editor in Workshop.</p></body></html>';
