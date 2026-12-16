import { isDesktopFullscreenSource } from '../desktop-fullscreen.mjs';
import { ModelError, modelError } from './jobs.mjs';

export const modelManagerPrefix = '/api/runtime/models/';

export function createModelRoutes({ cli, hardware, engines, jobs }) {
  return async function handle(req, url, { base, remote, read }) {
    const path = url.pathname.slice(modelManagerPrefix.length);
    const method = req.method;
    if (remote || (method !== 'GET' && !isDesktopFullscreenSource(req, { base, remote }))) {
      return { status: 403, data: { error: '此操作仅限本机同源请求', code: 'desktop_only' } };
    }
    const ollama = engines.get('ollama'), ace = engines.get('ace-music');
    async function input(limit) {
      try {
        const value = await read(limit);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw modelError('invalid_json');
        return value;
      } catch (error) {
        if (error.status === 413) throw modelError('body_too_large', 413);
        if (error instanceof ModelError) throw error;
        if (error.code === 'INVALID_JSON' || error instanceof SyntaxError) throw modelError('invalid_json');
        throw error;
      }
    }
    try {
      let data;
      const refresh = url.searchParams.get('refresh') === '1';
      const jobId = /^jobs\/([a-f0-9-]{36})(\/cancel)?$/.exec(path);
      if (method === 'GET') {
        if (path === 'cli') data = await cli(refresh);
        else if (path === 'ollama') data = await ollama.status();
        else if (path === 'ace-music') data = await ace.status({ recheck: refresh });
        else if (path === 'hardware') {
          const endpoint = ollama.endpoint();
          const [aceIdentity, ollamaIdentity] = await Promise.all([
            ace.service(), endpoint?.writable && ollama.online(endpoint)
          ]);
          data = await hardware({
            directories: { ollama: ollama.modelDirectory(), ace: ace.modelDirectory() },
            ollamaPort: ollamaIdentity ? Number(endpoint.url.port || (endpoint.url.protocol === 'https:' ? 443 : 80)) : 0,
            acePort: aceIdentity ? ace.port : 0, refresh
          });
        }
        else if (path === 'jobs') data = jobs.list();
        else if (jobId && !jobId[2]) data = jobs.get(jobId[1]);
        if (data !== undefined) return { status: 200, data };
      }
      if (method === 'PUT' && path === 'ace-music/directory') {
        const { directory, confirmed } = await input(8192);
        return { status: 200, data: await ace.configure(directory, confirmed) };
      }
      if (method === 'POST' && jobId?.[2]) return { status: 202, data: jobs.cancel(jobId[1]) };
      if (method === 'POST' && /^ace-music\/(start|stop)$/.test(path)) {
        return { status: 202, data: path.endsWith('/start') ? ace.start() : ace.stop() };
      }
      const action = /^ollama\/(pull|delete|load|unload)$/.exec(path)?.[1];
      if (action && method === (action === 'delete' ? 'DELETE' : 'POST')) {
        const { model, confirmed } = await input(4096);
        return { status: 202, data: ollama.act(action, model, confirmed) };
      }
      throw modelError('route_missing', 404);
    } catch (error) {
      if (!(error instanceof ModelError)) {
        return { status: 500, data: { error: 'model_manager_failed', code: 'model_manager_failed' } };
      }
      return { status: error.status, data: { error: error.code, code: error.code, detail: error.detail } };
    }
  };
}
