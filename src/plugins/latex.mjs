// LaTeX 编辑器: a conversation linked to a main .tex file in its working folder. The editor page
// (public/latex) reads and saves the project's files, builds it with the computer's TeX and shows the
// PDF; the conversation's model hears, each turn, which file and section the user is in and how the
// last build went. Files stay on disk as the single source, so models edit them like any other file.
import { readFile, realpath, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, extname, join, relative } from 'node:path';
import { detectEngine, expandedSource, fileStamp, inside, listFiles, mainCandidates, readText, resolveInside, toPosix, usesExternalize, writeText } from '../latex/project.mjs';
import { LatexBuilds, buildFolder, cacheFolder, findTex, querySyncTex, synctexHits, synctexView } from '../latex/build.mjs';
import { LatexFigures, findGraphic, preambleOf, readLabels } from '../latex/figures.mjs';

const LINKS = 'latex.links', LUA = 'latex.luaAllowed', ACTIVE_MS = 5 * 60 * 1000;
const BINDING = Symbol('TeX request binding');
const luaKey = file => (process.platform === 'win32' ? file.toLowerCase() : file);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const chatIdOf = value => {
  if (typeof value !== 'string' || !/^[\w-]{1,100}$/.test(value)) throw fail('对话无效');
  return value;
};
const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export class LatexEditor {
  constructor(store, { builds = new LatexBuilds(), tools = findTex } = {}) {
    this.store = store; this.builds = builds; this.tools = tools; this.figures = new LatexFigures({ tools });
    this.presence = new Map(); this.told = new Map();
  }
  links() { return this.store.setting(LINKS, {}) || {}; }
  setLink(id, link) {
    const all = this.links();
    if (link) all[id] = link; else delete all[id];
    for (const key of Object.keys(all)) if (!this.store.chat(all[key]?.owner || key)) delete all[key];
    this.store.setSetting(LINKS, all);
  }
  editorChat(chat, link) { return link?.workspace ? { ...chat, workspace: link.workspace } : chat; }
  async chat(id) {
    const link = this.links()[chatIdOf(id)], owner = this.store.chat(link?.owner || id);
    const chat = owner && this.editorChat(link?.owner ? { ...owner, id, title: '' } : owner, link);
    if (!chat) throw fail('对话不存在', 404);
    if (chat.options?.desk) throw fail('伙伴工位没有 LaTeX 编辑器');
    try { if (!(await stat(chat.workspace)).isDirectory()) throw 0; } catch { throw fail('这个对话的工作目录不存在，请先设置工作目录'); }
    return { ...chat, [BINDING]: link ?? null };
  }
  // The linked main file with its engine and build folder; { missing } when the file is gone.
  async project(chat, link = Object.hasOwn(chat, BINDING) ? chat[BINDING] : this.links()[chat.id]) {
    if (!link) return null;
    chat = this.editorChat(chat, link);
    let target;
    try { target = await resolveInside(chat.workspace, link.root); } catch { return { missing: link.root }; }
    const source = await expandedSource(target.file).catch(() => '');
    const { engine, reason } = detectEngine(source);
    return {
      workspace: target.root, root: target.file, rootRel: target.rel, engine, engineReason: reason, outDir: buildFolder(target.root, target.rel),
      cacheDir: cacheFolder(target.root, target.rel),
      externalize: usesExternalize(source), luaAllowed: !!this.store.setting(LUA, {})?.[luaKey(target.file)]
    };
  }
  // The user's own choice, from the editor page; a source file cannot make it.
  setLuaAllowed(project, allowed) {
    const all = this.store.setting(LUA, {}) || {}, key = luaKey(project.root);
    if (allowed) all[key] = true; else delete all[key];
    this.store.setSetting(LUA, all);
  }
  async linked(chat) {
    const project = await this.project(chat);
    if (!project || project.missing) throw fail('这个对话还没有选择主文件', 409);
    return project;
  }
  // choose: list the possible main files even though one is linked, to pick another.
  async overview(chat, { choose = false, link } = {}) {
    const project = await this.project(chat, link), tex = !!(await this.tools());
    const chatTitle = chat.title;
    if (!project || project.missing) return { chatTitle, workspace: chat.workspace, root: null, missing: project?.missing || null, candidates: await mainCandidates(chat.workspace), tex };
    return {
      chatTitle, workspace: chat.workspace, root: project.rootRel, engine: project.engine, engineReason: project.engineReason, tex,
      luaAllowed: project.luaAllowed, files: await listFiles(project.workspace, dirname(project.root)), build: this.builds.status(project),
      ...(choose ? { candidates: await mainCandidates(chat.workspace) } : {})
    };
  }

  async openReference(input, resolveFile) {
    if (!resolveFile) throw fail('此操作仅限本机同源请求', 403);
    const id = chatIdOf(input.chatId), chat = this.store.chat(id);
    if (!chat) throw fail('对话不存在', 404);
    if (chat.options?.desk) return { fallback: true };
    const link = this.links()[id] ?? null;
    const expected = JSON.stringify([chat.workspace, link]);
    const target = await resolveFile(input.reference, chat.workspace, chat, input.source);
    if (target.ambiguous) return target;
    if (target.directory || extname(target.path).toLowerCase() !== '.tex') return { fallback: true };
    const workspace = link?.workspace || chat.workspace;
    const main = link?.root && await resolveInside(workspace, link.root).catch(() => null);
    const sameProject = !!main && inside(dirname(main.file), target.path);
    const folder = dirname(target.path);
    const plan = { path: target.path, folder, expected, choice: !!link && !sameProject };
    if (input.mode === 'inspect') return plan;
    const independent = input.mode === 'new';
    if (!independent && input.mode !== (plan.choice ? 'switch' : 'current')) throw fail('TeX 项目已变化，请重新打开链接', 409);
    if (input.expected !== expected || input.target !== target.path) throw fail('TeX 项目或目标文件已变化，请重新打开链接', 409);

    const editorId = independent ? 'tex-' + randomUUID() : id;
    const nextWorkspace = sameProject && !independent ? main.root : folder;
    const path = toPosix(relative(nextWorkspace, target.path));
    if (/(?:^|[/\\])\.starport[/\\]/i.test(target.path)) throw fail('文件不在可编辑目录里', 403);
    const file = await readText(nextWorkspace, path);
    if (file.path !== path) throw fail('TeX 项目或目标文件已变化，请重新打开链接', 409);
    const nextLink = sameProject && !independent ? link : { root: file.path, workspace: nextWorkspace, ...(independent ? { owner: id } : {}) };
    const project = await this.overview(this.editorChat({ ...chat, id: editorId }, nextLink), { link: nextLink });
    // Recheck after the filesystem work, then update the binding synchronously.
    if (JSON.stringify([this.store.chat(id)?.workspace, this.links()[id] ?? null]) !== expected)
      throw fail('TeX 项目已变化，请重新打开链接', 409);
    if (nextLink !== link) this.setLink(editorId, nextLink);
    return independent ? { editorId } : { file, project };
  }

  async handle(path, method, read, request = {}) {
    const query = request.url?.searchParams || new URLSearchParams();
    try { return { status: 200, ...(await this.route(path, method, read, query, request)) }; }
    catch (error) {
      if (!error.status) throw error;
      return { status: error.status, data: { error: error.message, ...error.data } };
    }
  }
  async route(path, method, read, query, { resolveFile, desktop }) {
    if (path === '/api/latex/open-reference') {
      if (method !== 'POST') throw fail('请求方法无效', 405);
      if (!resolveFile) throw fail('此操作仅限本机同源请求', 403);
      return { data: await this.openReference(await read(48000), resolveFile) };
    }
    const input = method === 'GET' ? Object.fromEntries(query) : await read();
    if (desktop === false && this.links()[chatIdOf(input.chatId)]?.workspace) throw fail('此操作仅限本机同源请求', 403);
    const chat = await this.chat(input.chatId);
    const sameWorkspace = input.workspace == null || input.workspace === chat.workspace;
    if (!sameWorkspace && path !== '/api/latex/watch') throw fail('TeX 项目已变化，请重新打开链接', 409);
    if (path === '/api/latex/project' && method === 'GET') return { data: await this.overview(chat, { choose: input.choose === '1' }) };
    if (path === '/api/latex/link' && method === 'POST') {
      const prior = chat[BINDING];
      const target = input.root === null ? null : await resolveInside(chat.workspace, input.root);
      if (target && extname(target.file).toLowerCase() !== '.tex') throw fail('主文件应是 .tex 文件');
      if (JSON.stringify(this.links()[chat.id] ?? null) !== JSON.stringify(prior)) throw fail('TeX 项目已变化，请重新打开链接', 409);
      const link = target ? { ...prior, root: target.rel } : null;
      this.setLink(chat.id, link);
      return { data: await this.overview(chat, { link }) };
    }
    if (path === '/api/latex/file' && method === 'GET') return { data: await readText(chat.workspace, input.path) };
    if (path === '/api/latex/file' && method === 'PUT') return { data: await writeText(chat.workspace, input.path, input.text, input.baseHash, { force: input.force === true }) };
    if (path === '/api/latex/watch' && method === 'GET') {
      const project = await this.project(chat), live = project && !project.missing ? project : null;
      this.touch(chat.id);
      if (live && input.auto === '1' && sameWorkspace && (input.root == null || input.root === live.rootRel)) {
        const after = this.builds.status(live).id;
        if (await this.builds.changedSince(live) && JSON.stringify(this.links()[chat.id] ?? null) === JSON.stringify(chat[BINDING]))
          this.builds.request(live, { after });
      }
      return { data: { chatTitle: chat.title, workspace: chat.workspace, root: live?.rootRel || null,
        file: input.path && sameWorkspace ? await fileStamp(chat.workspace, input.path) : null,
        build: live ? this.builds.status(live) : null } };
    }
    if (path === '/api/latex/compile' && method === 'POST') {
      const project = await this.linked(chat);
      if (JSON.stringify(this.links()[chat.id] ?? null) !== JSON.stringify(chat[BINDING]))
        throw fail('TeX 项目已变化，请重新打开链接', 409);
      if (input.root && input.root !== project.rootRel) throw fail('主文件已换成 {path}'.replace('{path}', project.rootRel), 409);
      return { data: this.builds.request(project, { force: input.force === true, after: input.after ?? undefined }) };
    }
    if (path === '/api/latex/lua' && method === 'POST') {
      if (typeof input.allowed !== 'boolean') throw fail('选项无效');
      const project = await this.linked(chat);
      if (input.root && input.root !== project.rootRel) throw fail('TeX 项目已变化，请重新打开链接', 409);
      this.setLuaAllowed(project, input.allowed);
      const updated = await this.linked(chat);
      return { data: { allowed: input.allowed, build: input.allowed ? this.builds.request(updated) : this.builds.status(updated) } };
    }
    if (path === '/api/latex/build' && method === 'GET') { const project = await this.project(chat); return { data: project && !project.missing ? this.builds.status(project) : null }; }
    if (path === '/api/latex/pdf' && method === 'GET') {
      const project = await this.linked(chat);
      if (input.b && input.b !== String(this.builds.status(project).pdfId)) throw fail('PDF 已更新', 409);
      const pdf = this.builds.pdf(project);
      if (!pdf) throw fail('还没有编译出 PDF', 404);
      return { body: pdf, headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' } };
    }
    if (path === '/api/latex/synctex' && method === 'POST') return { data: await this.synctex(chat, input) };
    // For the visual mode: the macros and numbers a formula needs, a picture, a graphic.
    if (path === '/api/latex/context' && method === 'GET') {
      const project = await this.linked(chat), full = preambleOf(await expandedSource(project.root).catch(() => '')) || '';
      return { data: { preamble: full.slice(0, 600000), ...(await readLabels(project.outDir, { rootDir: dirname(project.root), workspace: project.workspace, root: project.root })) } };
    }
    if (path === '/api/latex/figure' && method === 'POST') {
      const project = await this.linked(chat);
      const raw = await readFile(project.root, 'utf8'), full = await expandedSource(project.root);
      const pdf = await this.figures.render(project, input.code, { rawPreamble: preambleOf(raw), fullPreamble: preambleOf(full) ?? '' });
      return { body: pdf, headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' } };
    }
    if (path === '/api/latex/graphic' && method === 'GET') {
      const project = await this.linked(chat), full = preambleOf(await expandedSource(project.root).catch(() => '')) || '';
      const { file, type } = await findGraphic(dirname(project.root), input.name, full);
      return { body: await readFile(file), headers: { 'Content-Type': type, 'Cache-Control': 'no-store' } };
    }
    if (path === '/api/latex/presence' && method === 'POST') {
      if (input.open === false) this.presence.delete(chat.id);
      else this.presence.set(chat.id, { path: clip(input.path, 300), line: Math.max(1, Number(input.line) || 1), outline: clip(input.outline, 300), at: Date.now() });
      return { data: { ok: true } };
    }
    throw fail('请求方法无效', 405);
  }
  touch(id) { const seen = this.presence.get(id); if (seen) seen.at = Date.now(); }

  async synctex(chat, input) {
    const project = await this.linked(chat), tools = await this.tools();
    if (!tools?.synctex) throw fail('本机 TeX 里没有 synctex，无法在源码和 PDF 之间跳转', 501);
    const forward = input.to === 'pdf';
    const page = Number(input.page), x = Number(input.x), y = Number(input.y);
    if (!forward && (!Number.isInteger(page) || page < 1 || !Number.isFinite(x) || !Number.isFinite(y))) throw fail('PDF 位置无效');
    const empty = reason => forward ? { boxes: [], reason } : { source: null, reason };
    const { snapshot, reason } = await this.builds.syncTex(project, input.pdfId);
    if (!snapshot) return empty(reason);
    const options = { synctex: tools.synctex, sourceDir: dirname(project.root) };
    if (forward) {
      const { file } = await resolveInside(chat.workspace, input.path);
      const line = Math.max(1, Number(input.line) || 1), column = Math.max(0, Number(input.column) || 0);
      const boxes = await querySyncTex(snapshot, pdf => synctexView({ ...options, pdf, file, line, column })).catch(() => null);
      return boxes ? { boxes } : empty('query_failed');
    }
    const hits = await querySyncTex(snapshot, pdf => synctexHits({ ...options, pdf, page, x: x.toFixed(2), y: y.toFixed(2) })).catch(() => null);
    if (!hits) return empty('query_failed');
    if (!hits.length) return empty('no_match');
    const internal = join(project.workspace, '.starport');
    let rejected = 'outside_workspace';
    for (const hit of hits) {
      if (inside(internal, hit.file)) { rejected = 'not_editable'; continue; }
      // Resolve aliases (including Windows short names) before checking the workspace boundary.
      const file = await realpath(hit.file).catch(() => null);
      if (!file) {
        if (inside(project.workspace, hit.file)) rejected = 'not_editable';
        continue;
      }
      if (!inside(project.workspace, file)) continue;
      if (inside(internal, file)) { rejected = 'not_editable'; continue; }
      try {
        const { path } = await readText(project.workspace, toPosix(relative(project.workspace, file)));
        if (inside(internal, join(project.workspace, path))) { rejected = 'not_editable'; continue; }
        return { source: { path, line: hit.line } };
      } catch (error) {
        if (error.status !== 403) rejected = 'not_editable';
      }
    }
    return empty(rejected);
  }

  // What the model hears while the editor is open: where the user is and how the last build went.
  // A resumed session hears it again only when it changed.
  async describe(chat) {
    const seen = this.presence.get(chat.id);
    if (!seen || Date.now() - seen.at > ACTIVE_MS) return '';
    const project = await this.project(chat);
    if (!project || project.missing) return '';
    const status = this.builds.status(project), lines = [`- 主文件：${project.rootRel}（${project.engine}）`];
    if (this.links()[chat.id]?.workspace) lines.push(`- TeX 项目目录：${project.workspace}`);
    if (seen.path) lines.push(`- 用户正在看：${seen.path} 第 ${seen.line} 行${seen.outline ? `（${seen.outline}）` : ''}`);
    if (status.needsLua) lines.push('- 这篇文档要用 LuaLaTeX，等用户在编辑器里允许后才会编译');
    if (status.missing) lines.push('- 本机没有找到 TeX（latexmk），编辑器还不能编译');
    else if (status.at) {
      const errors = status.errors || [], warnings = status.warnings || [];
      lines.push(status.ok
        ? `- 最近一次编译：成功${warnings.length ? `，${warnings.length} 个警告` : ''}`
        : `- 最近一次编译：失败${errors.length ? `，${errors.length} 个错误：` + errors.slice(0, 3).map(e => `${e.file || e.name || ''}${e.line ? ':' + e.line : ''} ${clip(e.message, 160)}`).join('；') : status.timedOut ? '（超时）' : ''}。完整日志：${status.log}`);
    }
    return `星港 LaTeX 编辑器：用户在星港的 LaTeX 编辑器里打开了这个对话关联的项目，编辑会自动保存到磁盘，以磁盘上的文件为准。\n${lines.join('\n')}\n需要时自己读这些文件；要改源码就直接改磁盘上的文件，编辑器会自动载入并重新编译。用户消息里的「引用 … 第 N 行」是他在编辑器里选中的源码。\n`;
  }
  async prompt({ chat, resumed, desk }) {
    if (desk || !chat) return '';
    const text = await this.describe(chat).catch(() => '');
    if (!text) { this.told.delete(chat.id); return ''; }
    if (resumed && this.told.get(chat.id) === text) return '';
    this.told.set(chat.id, text);
    return text;
  }
  close() { return Promise.all([this.builds.close(), this.figures.close()]); }
}

export const ROUTES = ['/api/latex/project', '/api/latex/link', '/api/latex/open-reference', '/api/latex/file', '/api/latex/watch', '/api/latex/compile', '/api/latex/build', '/api/latex/pdf', '/api/latex/synctex', '/api/latex/presence', '/api/latex/lua', '/api/latex/context', '/api/latex/figure', '/api/latex/graphic'];
export const name = 'latex';
export const meta = {
  title: 'LaTeX 编辑器',
  description: '编辑 LaTeX 源码、编译和预览 PDF，并在对话中引用选中的源码。',
  optional: true,
  defaultEnabled: true
};
export const inject = ['store', 'routes', 'prompts', 'ui'];
export function apply(ctx) {
  const editor = new LatexEditor(ctx.store);
  ctx.effect(() => () => editor.close(), 'latex builds');
  for (const path of ROUTES) ctx.effect(() => ctx.routes.add(path, (method, read, request) => editor.handle(path, method, read, request)), 'route ' + path);
  ctx.effect(() => ctx.prompts.add(info => editor.prompt(info)), 'latex prompt');
  ctx.effect(() => ctx.ui.register({ id: name, title: meta.title }), 'latex editor availability');
}
