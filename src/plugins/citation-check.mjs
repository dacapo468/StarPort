import { fileURLToPath } from 'node:url';
import { CitationService } from '../citation-check/service.mjs';

export const name = 'citation-check';
export const meta = {
  title: '引用核查',
  description: '核查文稿或论文中的文献引用与论断一致性，在对话顶栏和 LaTeX 编辑器中提供入口。',
  optional: true,
  defaultEnabled: true
};
export const inject = ['store', 'routes', 'ui', 'ai', 'pluginDataDir'];
const prefix = '/api/citation-check/';
const staticDir = fileURLToPath(new URL('../citation-check/ui/', import.meta.url));
const fail = (message, status) => Object.assign(Error(message), { status });

export function apply(ctx) { return registerCitationCheck(ctx); }

export function registerCitationCheck(ctx, { fetchImpl } = {}) {
  const service = new CitationService({ dataDir: ctx.pluginDataDir(name), store: ctx.store, ai: ctx.ai, fetchImpl });
  ctx.effect(() => () => service.close());
  ctx.effect(() => ctx.ui.register({
    id: name, title: '引用核查', staticDir,
    slots: ['chat-toolbar', 'latex-toolbar'].map(slot => ({ slot, entry: '/plugins/citation-check/slot.js' }))
  }));
  const routes = {
    bootstrap: { GET: ({ query }) => service.bootstrap(query.get('chatId')) },
    settings: { GET: () => service.settings, PUT: async ({ read }) => service.updateSettings(await read(16384)) },
    files: { GET: ({ query }) => service.files(service.chat(query.get('chatId')), query.get('directory')) },
    runs: { GET: () => service.list() },
    run: { GET: ({ query }) => service.view(service.get(query.get('runId'))), DELETE: ({ query }) => service.delete(query.get('runId')) },
    start: { POST: async ({ read }) => service.start(await read(48 * 1024 * 1024)) },
    stop: { POST: async ({ read }) => service.stop((await read(4096)).runId) },
    review: { POST: async ({ read }) => service.review(await read(4096)) },
    upload: { POST: async ({ read }) => service.upload(await read(48 * 1024 * 1024)) },
    reaudit: { POST: async ({ read }) => service.reaudit(await read(16384)) },
    reveal: { POST: async ({ read }) => {
      const { runId, claimId } = await read(4096);
      return service.revealTarget(runId, claimId);
    } },
    synctex: { POST: async ({ read }) => {
      const { runId, claimId } = await read(4096);
      return service.synctex(runId, claimId);
    } },
    pdf: { GET: async ({ query, signal }) => service.pdf(query.get('runId'), query.get('kind'), query.get('refId'), signal) }
  };
  for (const [route, methods] of Object.entries(routes)) {
    ctx.effect(() => ctx.routes.add(prefix + route, async (method, read, { url, signal }) => {
      const handler = methods[method];
      if (typeof handler !== 'function' || !Object.hasOwn(methods, method)) throw fail('不支持的请求方法', 405);
      // This workbench can open paths on the host computer.
      if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw fail('请在运行星港的电脑上打开引用核查', 403);
      await service.ready;
      const result = await handler({ read, query: url.searchParams, signal });
      if (route === 'pdf') return { body: result, headers: { 'Content-Type': 'application/pdf', 'Content-Length': result.length } };
      return { data: result, status: ['start', 'reaudit'].includes(route) || route === 'upload' && result.progress.phase === 'auditing' ? 202 : 200 };
    }));
  }
  return service.ready.then(() => undefined);
}
