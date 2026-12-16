import { isIP } from 'node:net';

export function loopback(hostname) {
  return hostname === 'localhost' || hostname === '[::1]' ||
    (isIP(hostname) === 4 && hostname.startsWith('127.'));
}

export function localEndpoint(url) {
  const local = new URL(url);
  // Pin localhost to loopback without relying on hosts-file or DNS resolution.
  if (local.hostname === 'localhost') local.hostname = '127.0.0.1';
  return local;
}

export async function request(url, { method = 'GET', body, signal, timeout = 3500 } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(url, {
    method, redirect: 'manual', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  });
  if (!response.ok) {
    const error = Object.assign(new Error('HTTP ' + response.status), { httpStatus: response.status });
    await response.body?.cancel().catch(() => {});
    throw error;
  }
  return response;
}

export async function readJson(response, { limit = 1024 * 1024, empty = false } = {}) {
  const reader = response.body?.getReader();
  const chunks = [];
  let size = 0;
  try {
    if (Number(response.headers.get('Content-Length')) > limit) throw Error('Response too large');
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw Error('Response too large');
        chunks.push(value);
      }
    }
    const text = Buffer.concat(chunks, size).toString('utf8');
    if (empty && !text.trim()) return null;
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Expected object');
    return data;
  } finally {
    void reader?.cancel().catch(() => {});
  }
}
