import { execFile } from 'node:child_process';
import { get as httpGet, request as httpRequest } from 'node:http';
import { Agent, get as httpsGet, request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { checkServerIdentity, connect as tlsConnect } from 'node:tls';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const registryPath = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const registryNames = ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL'];
const sources = new Set(['direct', 'bypass', 'environment', 'windows', 'offline']);
const reasons = new Set(['network', 'timeout', 'tls', 'http', 'integrity', 'proxy_unreachable', 'proxy_auth', 'proxy_unsupported']);
let registryCache, registryRequest;

class DownloadError extends Error {
  constructor(reason, proxy) {
    super(reason);
    this.reason = reason;
    this.proxy = proxy;
  }
}

export function downloadDetails(error, reason = 'network', proxy = 'direct') {
  return {
    reason: reasons.has(error?.reason) ? error.reason : reason,
    proxy: sources.has(error?.proxy) ? error.proxy : proxy
  };
}

export function registryProxyValues(text) {
  const values = {};
  for (const name of registryNames) {
    const match = new RegExp('^[ \\t]*' + name + '[ \\t]+REG_\\w+[ \\t]+([^\\r\\n]*)$', 'im').exec(text);
    if (match) values[name] = match[1].trim();
  }
  return values;
}

async function windowsProxy(refresh) {
  if (registryRequest) return registryRequest;
  if (!refresh && registryCache && registryCache.until > Date.now()) return registryCache.values;
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  registryRequest = execute(exe, ['query', registryPath], { windowsHide: true, timeout: 1200, maxBuffer: 64 * 1024 })
    .then(({ stdout }) => registryProxyValues(stdout), () => ({}))
    .then(values => {
      registryCache = { values, until: Date.now() + 5000 };
      return values;
    }).finally(() => { registryRequest = null; });
  return registryRequest;
}

function normalizeHost(value) {
  const host = value.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return isIP(host) === 6 ? new URL('http://[' + host + ']').hostname.slice(1, -1) : host;
}

const isLoopback = host => host === 'localhost' || host === '::1' ||
  (isIP(host) === 4 && host.startsWith('127.')) || /^::ffff:7f[\da-f]{2}:[\da-f]{1,4}$/.test(host);

const targetPort = url => url.port || (url.protocol === 'https:' ? '443' : '80');

function bypasses(url, rules, windows = false) {
  const host = normalizeHost(url.hostname);
  return rules.split(/[;,]/).some(entry => {
    entry = entry.trim().toLowerCase();
    if (!entry) return false;
    if (entry === '*') return true;
    if (entry === '<local>') return !host.includes('.') && !isIP(host);
    const ipv6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
    const domain = !ipv6 && /^([^:]+)(?::(\d+))?$/.exec(entry);
    const [, hostname = entry, port] = ipv6 || domain || [];
    if (port && port !== targetPort(url)) return false;
    const rule = normalizeHost(hostname);
    if (!rule) return false;
    if (windows && rule.includes('*') && !rule.startsWith('*.')) {
      return new RegExp('^' + rule.split('*').map(piece => piece.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')).join('.*') + '$').test(host);
    }
    if (isIP(host)) return host === rule;
    const suffix = rule.replace(/^\*?\./, '');
    return host === suffix && !rule.startsWith('*.') || host.endsWith('.' + suffix);
  });
}

function proxyAddress(raw, source) {
  try {
    const proxy = new URL(raw.includes('://') ? raw : 'http://' + raw);
    if (!['http:', 'https:'].includes(proxy.protocol) || !proxy.hostname ||
        proxy.pathname !== '/' || proxy.search || proxy.hash) throw Error();
    // Decode here so malformed credentials never reach a socket error or a response.
    const auth = proxy.username || proxy.password
      ? 'Basic ' + Buffer.from(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)).toString('base64')
      : '';
    proxy.username = proxy.password = '';
    return { source, proxy, auth };
  } catch { throw new DownloadError('proxy_unsupported', source); }
}

export function selectProxy(target, env, system = {}) {
  const url = new URL(target);
  const host = normalizeHost(url.hostname);
  if (isLoopback(host) || bypasses(url, env.NO_PROXY || env.no_proxy || '')) {
    return { source: 'bypass' };
  }
  const variables = url.protocol === 'https:' ? ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'] : ['HTTP_PROXY', 'http_proxy'];
  const raw = variables.map(name => env[name]?.trim()).find(Boolean);
  if (raw) return proxyAddress(raw, 'environment');
  if (system.AutoConfigURL?.trim()) throw new DownloadError('proxy_unsupported', 'windows');
  if (Number(system.ProxyEnable) !== 1 || !system.ProxyServer?.trim()) return { source: 'direct' };
  if (bypasses(url, system.ProxyOverride || '', true)) return { source: 'bypass' };
  const server = system.ProxyServer.trim();
  if (!server.includes('=')) return proxyAddress(server, 'windows');
  const protocols = new Map(server.split(';').map(entry => {
    const pos = entry.indexOf('=');
    return [entry.slice(0, pos).trim().toLowerCase(), entry.slice(pos + 1).trim()];
  }));
  const endpoint = protocols.get(url.protocol.slice(0, -1));
  if (!endpoint) throw new DownloadError('proxy_unsupported', 'windows');
  return proxyAddress(endpoint, 'windows');
}

function abortFailure(caller, proxy) {
  if (caller?.aborted && caller.reason?.name !== 'TimeoutError') return new DOMException('Download cancelled', 'AbortError');
  return new DownloadError('timeout', proxy);
}

function readWindowsProxy(refresh, signal, caller) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(abortFailure(caller, 'windows'));
    signal.addEventListener('abort', abort, { once: true });
    windowsProxy(refresh).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function openTunnel(url, config, signal, caller, idleMs) {
  return new Promise((resolve, reject) => {
    const { proxy, auth, source } = config;
    const authority = url.hostname + ':' + targetPort(url);
    const request = (proxy.protocol === 'https:' ? httpsRequest : httpRequest)(proxy, {
      method: 'CONNECT', path: authority, agent: false, signal, rejectUnauthorized: true,
      headers: { Host: authority, ...(auth ? { 'Proxy-Authorization': auth } : {}) }
    });
    request.once('error', error => reject(signal.aborted ? abortFailure(caller, source) :
      error instanceof DownloadError ? error : new DownloadError('proxy_unreachable', source)));
    request.setTimeout(idleMs, () => request.destroy(new DownloadError('timeout', source)));
    request.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200 || head.length) {
        socket.destroy();
        reject(new DownloadError(response.statusCode === 407 ? 'proxy_auth' : 'proxy_unreachable', source));
        return;
      }
      const host = normalizeHost(url.hostname);
      const secure = tlsConnect({
        socket, host, servername: isIP(host) ? undefined : host, rejectUnauthorized: true,
        checkServerIdentity: (_name, certificate) => checkServerIdentity(host, certificate)
      });
      const abort = () => secure.destroy(abortFailure(caller, source));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      secure.setTimeout(idleMs, () => secure.destroy(new DownloadError('timeout', source)));
      secure.once('error', error => {
        signal.removeEventListener('abort', abort);
        reject(error instanceof DownloadError || error.name === 'AbortError' ? error : new DownloadError('tls', source));
      });
      secure.once('secureConnect', () => {
        secure.setTimeout(0);
        signal.removeEventListener('abort', abort);
        resolve(secure);
      });
    });
    request.end();
  });
}

function receive(url, { signal, caller, idleMs, source, socket, headers }) {
  return new Promise((resolve, reject) => {
    const agent = socket ? new Agent({ keepAlive: false }) : false;
    if (agent) agent.createConnection = () => socket;
    const request = (url.protocol === 'https:' ? httpsGet : httpGet)(url, {
      agent, signal, headers, rejectUnauthorized: true
    });
    let idleFailure;
    const classify = error => {
      if (idleFailure) return idleFailure;
      if (signal.aborted) return abortFailure(caller, source);
      if (error instanceof DownloadError) return error;
      return new DownloadError(/(?:CERT|TLS|SSL)/.test(error.code || '') ? 'tls' : 'network', source);
    };
    request.once('error', error => {
      socket?.destroy();
      reject(classify(error));
    });
    request.setTimeout(idleMs, () => {
      idleFailure = new DownloadError('timeout', source);
      request.destroy(idleFailure);
    });
    request.once('response', message => {
      const status = message.statusCode;
      if (status < 200 || status > 599) {
        message.destroy();
        reject(new DownloadError('http', source));
        return;
      }
      const body = [204, 205, 304].includes(status) ? null : new ReadableStream({
        start(controller) {
          this.reader = Readable.toWeb(message).getReader();
        },
        async pull(controller) {
          try {
            const { done, value } = await this.reader.read();
            if (done) controller.close();
            else controller.enqueue(value);
          } catch (error) { controller.error(classify(error)); }
        },
        cancel() { return this.reader.cancel(); }
      });
      if (!body) message.resume();
      const result = new Response(body, { status, headers: message.headers });
      result.proxy = source;
      resolve(result);
    });
  });
}

// Callers own URL allowlists and redirects. Every hop runs fresh bypass and proxy selection.
export async function proxyFetch(target, {
  signal: caller, headers, idleMs = 30_000, totalMs = 30 * 60_000, refreshProxy = false,
  env = process.env, system
} = {}) {
  const url = new URL(target);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new DownloadError('http', 'direct');
  const signal = AbortSignal.any([AbortSignal.timeout(totalMs), ...(caller ? [caller] : [])]);
  if (signal.aborted) throw abortFailure(caller, 'direct');
  let policy = selectProxy(url, env, system);
  if (!system && policy.source === 'direct' && process.platform === 'win32') {
    policy = selectProxy(url, env, await readWindowsProxy(refreshProxy, signal, caller));
  }
  if (signal.aborted) throw abortFailure(caller, policy.source);
  if (policy.proxy && url.protocol !== 'https:') throw new DownloadError('proxy_unsupported', policy.source);
  const outgoing = new Headers(headers);
  outgoing.delete('proxy-authorization');
  const socket = policy.proxy ? await openTunnel(url, policy, signal, caller, idleMs) : undefined;
  if (signal.aborted) {
    socket?.destroy();
    throw abortFailure(caller, policy.source);
  }
  return receive(url, { signal, caller, idleMs, source: policy.source, socket, headers: Object.fromEntries(outgoing) });
}
