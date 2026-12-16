import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { ollamaHost } from '../../adapters/ollama.mjs';
import { localEndpoint, loopback, readJson, request } from '../http.mjs';
import { modelError } from '../jobs.mjs';

const short = (value, cap) => typeof value === 'string' ? value.slice(0, cap) : null;
const sizeNumber = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function modelName(input, official = false) {
  const name = typeof input === 'string' ? input.trim() : '';
  const segments = name.split('/');
  const first = segments[0];
  const officialHost = first.toLowerCase() === 'registry.ollama.ai';
  if (official && segments.length > 1 &&
      (!officialHost && (segments.length > 2 || /[.:]/.test(first) || first.toLowerCase() === 'localhost'))) {
    throw modelError('ollama_official_only');
  }
  const domain = segments.length > 1 && /[.:]/.test(first);
  const parts = domain ? segments.slice(1) : segments;
  const model = parts.at(-1);
  if (name.length > 240 || parts.length > 2 ||
      (domain && !/^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?$/i.test(first)) ||
      parts.slice(0, -1).some(part => !/^[a-z0-9_][a-z0-9_.-]*$/i.test(part)) ||
      !/^[a-z0-9_][a-z0-9_.-]*(?::[a-z0-9_][a-z0-9_.-]*)?$/i.test(model)) {
    throw modelError('invalid_model');
  }
  const canonical = name.toLowerCase().replace(/^registry\.ollama\.ai\//, '').replace(/^library\//, '');
  return { name, key: model.includes(':') ? canonical : canonical + ':latest' };
}

function modelDetails(item) {
  return { name: short(item?.name || item?.model, 240), size: sizeNumber(item?.size),
    quantization: short(item?.details?.quantization_level, 80) };
}

function residence({ size, size_vram: vram }) {
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(vram) || vram < 0) return null;
  return vram === 0 ? 'cpu' : vram >= size ? 'gpu' : 'mixed';
}

async function pull(url, name, signal, report, idleMs) {
  const idle = new AbortController();
  let timer;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), idleMs);
    timer.unref?.();
  };
  touch();
  const layers = new Map(), decoder = new TextDecoder();
  let pending = '', received = 0, reader;
  function line(text) {
    if (Buffer.byteLength(text) > 256 * 1024) throw modelError('ollama_bad_stream', 502);
    if (!text.trim()) return false;
    let packet;
    try { packet = JSON.parse(text); }
    catch { throw modelError('ollama_bad_stream', 502); }
    if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw modelError('ollama_bad_stream', 502);
    // Once Ollama reports success the mutation has completed, even if cancellation follows.
    if (Object.hasOwn(packet, 'error')) throw modelError('ollama_error', 502, short(packet.error, 400) || '');
    const { digest, total, completed } = packet;
    if (typeof digest === 'string' && digest.length <= 128 && (layers.has(digest) || layers.size < 128)) {
      layers.set(digest, { digest, total: sizeNumber(total), completed: sizeNumber(completed) });
    }
    report({ status: short(packet.status, 160) || '', layers: [...layers.values()] });
    return packet.status === 'success';
  }
  try {
    const response = await request(url, { method: 'POST', body: { model: name, stream: true },
      signal: AbortSignal.any([signal, idle.signal]), timeout: 24 * 60 * 60_000 });
    reader = response.body?.getReader();
    if (!reader) throw modelError('ollama_bad_stream', 502);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > 64 * 1024 * 1024) throw modelError('ollama_bad_stream', 502);
      touch();
      pending += decoder.decode(value, { stream: true });
      let end;
      while ((end = pending.indexOf('\n')) !== -1) {
        if (line(pending.slice(0, end))) return;
        pending = pending.slice(end + 1);
      }
      if (pending.length > 256 * 1024) throw modelError('ollama_bad_stream', 502);
    }
    if (line(pending + decoder.decode())) return;
    throw modelError('ollama_interrupted', 502);
  } catch (error) {
    if (error.status || signal.aborted) throw error;
    throw modelError(error.httpStatus ? 'ollama_request_failed' : 'ollama_interrupted', 502);
  } finally {
    clearTimeout(timer);
    void reader?.cancel().catch(() => {});
  }
}

export function createOllama({ registry, jobs, host, idleMs = 120_000, activeModels = () => [] }) {
  const catalog = new Map();
  let catalogRevision = null;
  function endpoint() {
    try {
      const url = new URL(host ?? ollamaHost(registry.resolve?.('ollama')?.env));
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
      return { url: localEndpoint(url), writable: loopback(url.hostname) };
    } catch { return null; }
  }
  function usage(name) {
    const key = modelName(name).key;
    let unknown = false;
    for (const model of activeModels()) {
      try {
        if (modelName(model).key === key) return 'active';
      } catch { unknown = true; }
    }
    return unknown ? 'unknown' : 'idle';
  }
  async function online(current = endpoint()) {
    if (!current) return null;
    try {
      const info = await readJson(await request(new URL('/api/version', current.url)), { limit: 4096 });
      return typeof info.version === 'string' && info.version.trim() ? short(info.version, 80) : null;
    } catch { return null; }
  }
  async function status() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const revision = catalogRevision;
      const result = await readStatus(revision);
      if (revision === catalogRevision) return result;
    }
    throw modelError('ollama_catalog_changing', 503);
  }
  async function readStatus(revision) {
    const current = endpoint();
    const result = { online: false, writable: current?.writable ?? false, configured: !!current,
      host: current?.url.origin, version: null, installed: [], running: [], catalogRevision: revision };
    if (!current) return result;
    const read = async (path, body) => readJson(await request(new URL(path, current.url),
      body ? { method: 'POST', body } : {}));
    const [version, tags, ps] = await Promise.all([
      online(current),
      read('/api/tags').catch(() => null),
      read('/api/ps').catch(() => null)
    ]);
    result.online = !!version;
    result.version = version;
    result.listAvailable = Array.isArray(tags?.models);
    result.runningAvailable = Array.isArray(ps?.models);
    const models = items => (items || []).slice(0, 256).filter(item => {
      try { modelName(item?.name || item?.model); return true; }
      catch { return false; }
    });
    result.running = models(result.runningAvailable ? ps.models : []).map(item => {
      const detail = modelDetails(item);
      return { ...detail, residence: residence(item), usage: usage(detail.name) };
    });
    const queue = models(result.listAvailable ? tags.models : []);
    const detailed = new Map();
    const resolved = new Map();
    for (const item of queue) {
      const name = item.name || item.model, key = current.url.origin + '/' + short(item.digest, 128);
      if (typeof item.digest === 'string' && catalog.has(key)) resolved.set(name, catalog.get(key));
    }
    // Bound fan-out and total work when a server hosts a large library.
    const missing = queue.filter(item => !resolved.has(item.name || item.model)).slice(0, 12);
    await Promise.all(Array.from({ length: Math.min(4, missing.length) }, async () => {
      for (let item; (item = missing.shift());) {
        const name = item.name || item.model;
        const key = current.url.origin + '/' + short(item.digest, 128);
        if (!detailed.has(name)) detailed.set(name, read('/api/show', { model: name }).then(info =>
          Array.isArray(info?.capabilities) ? info.capabilities.slice(0, 24).map(value => short(value, 80)).filter(Boolean) : null).catch(() => null));
        const capabilities = await detailed.get(name);
        resolved.set(name, capabilities);
        if (capabilities && typeof item.digest === 'string' && revision === catalogRevision) {
          if (catalog.size >= 256) catalog.delete(catalog.keys().next().value);
          catalog.set(key, capabilities);
        }
      }
    }));
    result.installed = queue.map(item => ({ ...modelDetails(item), usage: usage(item.name || item.model), capabilities: resolved.get(item.name || item.model) ?? null }));
    return result;
  }
  function act(kind, input, confirmed = false) {
    const current = endpoint();
    if (!current?.writable) throw modelError('ollama_read_only', 403);
    const { name, key } = modelName(input, kind === 'pull');
    const destructive = kind === 'delete' || kind === 'unload';
    const checkUsage = () => {
      if (!destructive) return;
      const currentUsage = usage(name);
      if (currentUsage === 'active') throw modelError('ollama_model_in_use', 409);
      if (currentUsage === 'unknown' && confirmed !== true) throw modelError('ollama_confirm_usage', 409);
    };
    checkUsage();
    return jobs.start('ollama:' + key, kind, name, async (signal, report) => {
      checkUsage();
      if (kind === 'pull') {
        await pull(new URL('/api/pull', current.url), name, signal, report, idleMs);
      } else {
        const options = kind === 'delete' ? { method: 'DELETE', body: { model: name } } :
          { method: 'POST', body: { model: name, stream: false, keep_alive: kind === 'unload' ? 0 : '5m' } };
        try {
          const result = await request(new URL(kind === 'delete' ? '/api/delete' : '/api/generate', current.url),
            { ...options, signal, timeout: 180_000 });
          const reply = await readJson(result, { limit: 64 * 1024, empty: kind === 'delete' });
          if (reply && Object.hasOwn(reply, 'error')) throw Error('Ollama returned an error');
          if (kind === 'delete') {
            if (reply && Object.keys(reply).length && reply.status !== 'success' && reply.success !== true) {
              throw Error('Unexpected Ollama delete response');
            }
          } else if (reply?.done !== true) throw Error('Unexpected Ollama response');
        } catch { throw modelError('ollama_request_failed', 502); }
      }
      if (kind === 'delete' || kind === 'pull') {
        catalogRevision = randomUUID();
        catalog.clear();
        registry.invalidate?.('ollama');
        return { catalogRevision };
      }
    });
  }
  return {
    status, act, endpoint, online,
    modelDirectory: () => {
      if (!endpoint()?.writable) return null;
      return isAbsolute(process.env.OLLAMA_MODELS || '') ? process.env.OLLAMA_MODELS : join(homedir(), '.ollama', 'models');
    }
  };
}
