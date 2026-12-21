import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { downloadDetails, proxyFetch, registryProxyValues, selectProxy } from '../src/net-proxy.mjs';

const exec = promisify(execFile);

async function listen(t, server) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  return server.address().port;
}

test('proxy selection honors loopback, ports, IPv6, exclusions and proxy source priority', () => {
  const windows = registryProxyValues([
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ    http=proxy.test:8000;https=https://other.test:8443;socks=ignored:1',
    '    ProxyOverride    REG_SZ    <local>;*.intranet.test;[2001:db8::4]:9443'
  ].join('\r\n'));
  const env = { HTTPS_PROXY: 'http://env.test:8080', no_proxy: 'docs.test:443,.suffix.test' };
  for (const target of ['https://127.0.0.1', 'https://localhost', 'https://[::1]', 'https://[::ffff:127.0.0.1]',
    'https://[::ffff:127.18.2.3]', 'https://docs.test', 'https://a.suffix.test']) {
    assert.equal(selectProxy(target, env, windows).source, 'bypass', target);
  }
  for (const target of ['https://a.intranet.test', 'https://printer', 'https://[2001:0db8::4]:9443']) {
    assert.equal(selectProxy(target, {}, windows).source, 'bypass', target);
    assert.equal(selectProxy(target, env, windows).source, 'environment', target);
    const disabled = { ...windows, ProxyEnable: '0x0' };
    assert.equal(selectProxy(target, {}, disabled).source, 'direct', target);
    assert.equal(selectProxy(target, env, disabled).source, 'environment', target);
  }
  assert.equal(selectProxy('https://docs.test:444', env, windows).proxy.hostname, 'env.test');
  assert.equal(selectProxy('https://download.test', {}, windows).proxy.host, 'other.test:8443');
  assert.equal(selectProxy('http://download.test', {}, windows).proxy.host, 'proxy.test:8000');
  assert.equal(selectProxy('https://download.test', { http_proxy: 'fallback.test:8080' }).source, 'environment');
  assert.throws(() => selectProxy('https://download.test', {}, { AutoConfigURL: 'https://config.test/file.pac' }),
    { reason: 'proxy_unsupported', proxy: 'windows' });
  assert.throws(() => selectProxy('https://download.test', { HTTPS_PROXY: 'socks://user:pass@proxy.test' }),
    { reason: 'proxy_unsupported', proxy: 'environment' });
});

test('CONNECT reports proxy authentication and cancels a pending CONNECT without falling back', { timeout: 5000 }, async t => {
  const proxy = createServer();
  const seen = [];
  const port = await listen(t, proxy);
  proxy.on('connect', (request, socket) => {
    seen.push(request.url);
    if (seen.length === 1) socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n');
  });
  const env = { HTTPS_PROXY: 'http://fixture:fixture-secret@127.0.0.1:' + port };
  try {
    await proxyFetch('https://download.example.test', { env, system: {} });
    assert.fail('Proxy authentication was accepted');
  } catch (error) {
    assert.deepEqual(downloadDetails(error), { reason: 'proxy_auth', proxy: 'environment' });
    assert.doesNotMatch(error.message, /fixture|example|127/);
  }
  await assert.rejects(proxyFetch('https://download.example.test', { env, system: {}, idleMs: 100, totalMs: 3000 }),
    { reason: 'timeout', proxy: 'environment' });
  const controller = new AbortController();
  const connected = once(proxy, 'connect');
  const pending = proxyFetch('https://download.example.test', { env, system: {}, signal: controller.signal });
  const cancelled = assert.rejects(pending, { name: 'AbortError' });
  await connected;
  controller.abort();
  await cancelled;
  assert.deepEqual(seen, Array(3).fill('download.example.test:443'));
});

test('an idle transfer and an unreachable configured proxy return safe, distinct reasons', { timeout: 5000 }, async t => {
  const origin = createServer((_request, response) => {
    response.writeHead(200);
    response.write('partial');
  });
  const port = await listen(t, origin);
  const response = await proxyFetch('http://127.0.0.1:' + port, { env: {}, idleMs: 150, totalMs: 3000 });
  await assert.rejects(response.text(), { reason: 'timeout', proxy: 'bypass' });
  const proxy = createServer();
  const proxyPort = await listen(t, proxy);
  proxy.on('connect', (_request, socket) => socket.destroy());
  const env = { HTTPS_PROXY: 'http://127.0.0.1:' + proxyPort };
  await assert.rejects(proxyFetch('https://download.example.test', { env, system: {} }),
    { reason: 'proxy_unreachable', proxy: 'environment' });
});

test('HTTPS through CONNECT verifies the destination and keeps proxy authentication off the origin', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-proxy-test-'));
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem'), config = join(dir, 'openssl.cnf');
  t.after(() => rm(dir, { recursive: true, force: true }));
  try {
    await writeFile(config, '[req]\ndistinguished_name = req_dn\n[req_dn]\n');
    await exec('openssl', ['req', '-config', config, '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=download.example.test', '-addext', 'subjectAltName=DNS:download.example.test', '-keyout', key, '-out', cert],
    { windowsHide: true, timeout: 5000 });
  } catch (error) {
    if (error.code === 'ENOENT') { t.skip('OpenSSL CLI is unavailable for the local TLS fixture'); return; }
    throw error;
  }
  const origin = createSecureServer({ key: await readFile(key), cert: await readFile(cert) },
    (request, response) => response.end(JSON.stringify({ path: request.url, headers: request.headers, sni: request.socket.servername })));
  const originPort = await listen(t, origin);
  const proxy = createServer();
  const proxyPort = await listen(t, proxy);
  const headers = [];
  proxy.on('connect', (request, client, head) => {
    headers.push(request.headers);
    const server = connect(originPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) server.write(head);
      client.pipe(server).pipe(client);
    });
    server.on('error', () => client.destroy());
    client.on('error', () => server.destroy());
    client.on('close', () => server.destroy());
  });
  const script = [
    'import { proxyFetch, downloadDetails } from ' + JSON.stringify(new URL('../src/net-proxy.mjs', import.meta.url).href) + ';',
    'const env = { HTTPS_PROXY: process.argv[1] };',
    'const options = { env, system: {}, headers: { "Proxy-Authorization": "never sent", "X-Fixture": "yes" } };',
    'const good = await proxyFetch("https://download.example.test/fixture", options);',
    'const origin = await good.json();',
    'let failure;',
    'try { await proxyFetch("https://other.example.test/fixture", options); } catch (error) { failure = downloadDetails(error); }',
    'console.log(JSON.stringify({ origin, failure, proxy: good.proxy }));'
  ].join('\n');
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', script, 'http://user:password@127.0.0.1:' + proxyPort], {
    env: { ...process.env, NODE_EXTRA_CA_CERTS: cert }, timeout: 10000
  });
  const result = JSON.parse(stdout);
  assert.equal(result.origin.path, '/fixture');
  assert.equal(result.origin.sni, 'download.example.test');
  assert.equal(result.origin.headers['x-fixture'], 'yes');
  assert.equal(result.origin.headers['proxy-authorization'], undefined);
  assert.equal(result.proxy, 'environment');
  assert.ok(headers.every(value => value['proxy-authorization'] === 'Basic ' + Buffer.from('user:password').toString('base64')));
  assert.deepEqual(result.failure, { reason: 'tls', proxy: 'environment' });
});
