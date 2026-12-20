import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EdgeBridge } from '../edge.mjs';
import { parseVideoReference, saveVideoAttachment } from '../videos.mjs';

export const name = 'edge-bridge';
export const inject = ['store', 'routes', 'ui', 'attachments', 'root'];
export const meta = {
  title: 'Microsoft Edge 与视频字幕',
  description: '通过 Edge 浏览器扩展附加网页标签页，并在发送 B 站视频链接或 BV 号时读取字幕。',
  optional: true,
  defaultEnabled: false
};

export function apply(ctx) {
  const edge = new EdgeBridge(ctx.store);
  ctx.effect(() => () => edge.close());
  const route = (path, method, handler, status = 200) => {
    ctx.effect(() => ctx.routes.add(path, async (verb, read) =>
      verb === method ? { status, data: await handler(read) } : null, { auth: 'hub' }));
  };
  route('/api/edge/status', 'GET', () => {
    const extensionPath = join(ctx.root, 'extensions', 'edge');
    return { ...edge.status(), ...(existsSync(extensionPath + '/manifest.json') ?
      { extensionPath } : { updateRequired: true }) };
  });
  route('/api/edge/pair', 'POST', () => edge.createPair());
  route('/api/edge/tabs', 'GET', () => edge.tabs());
  route('/api/edge/attach', 'POST', async read => {
    const input = await read();
    return ctx.attachments.web(await edge.capture(input.tabId));
  }, 201);
  route('/api/videos/read', 'POST', async read => {
    const reference = parseVideoReference((await read(16384)).reference);
    const attachment = await saveVideoAttachment(ctx.attachments, reference, await edge.video(reference.url));
    return { attachment, bvid: reference.bvid, part: reference.part };
  }, 201);

  for (const action of ['pair', 'poll', 'result']) {
    ctx.effect(() => ctx.routes.add('/bridge/' + action, async (method, read, request) => {
      const { origin, 'x-starport-extension': extensionId, 'x-starport-key': key } = request.headers;
      if (origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
        return { status: 403, data: { error: '拒绝跨站请求' } };
      }
      const headers = origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
      const respond = (data, status = 200) => ({ status, data, headers });
      if (method === 'OPTIONS') return { status: 204, headers: {
        ...headers,
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type,X-Starport-Key,X-Starport-Extension'
      } };
      if (method !== 'POST' || !edge.validId(extensionId) || (origin && origin !== 'chrome-extension://' + extensionId)) {
        return respond({ error: '无效的扩展请求' }, 403);
      }
      try {
        if (action === 'pair') {
          const { code } = await read();
          if (edge.closed) return respond({ error: '资源不存在' }, 404);
          return respond(edge.pairClient(code, extensionId));
        }
        if (!edge.authorize(key, extensionId)) return respond({ error: '扩展需要重新配对' }, 401);
        if (action === 'poll') return respond(await edge.poll());
        const input = await read();
        if (edge.closed) return respond({ error: '资源不存在' }, 404);
        edge.result(input);
        return respond({ ok: true });
      } catch (error) {
        return respond({ error: error.message }, 400);
      }
    }, { auth: 'custom', skipMutationCount: action === 'poll' }));
  }
  ctx.effect(() => ctx.ui.register({
    id: name,
    title: meta.title,
    staticDir: fileURLToPath(new URL('../edge-bridge/ui/', import.meta.url)),
    slots: ['composer-menu', 'before-send'].map(slot => ({ slot, entry: '/plugins/edge-bridge/slot.js' }))
  }));
}
