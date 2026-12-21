import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { voiceAssets } from '../src/voice-input/assets.mjs';
import { localSpeech } from '../src/voice-input/engine.mjs';
import { sources } from '../src/voice-input/sources.mjs';
import { encodeWords } from '../src/voice-input/worker.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

async function tinyArchive(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'starport-voice-archive-')));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }));
  const name = 'speech.tar';
  const root = join(base, 'data'), path = join(base, name);
  const raw = Buffer.from('test data');
  await mkdir(join(base, 'model'));
  await writeFile(join(base, 'model/tokens.txt'), raw);
  await writeFile(join(base, 'model/unused.js'), 'throw Error("never extract")');
  execFileSync('tar', ['-cf', path, '-C', base, 'model'], { windowsHide: true });
  const bytes = await readFile(path);
  const archives = [{ name, digest: digest(bytes), bytes: bytes.length, folder: 'model',
    files: { 'tokens.txt': [raw.length, digest(raw)] }, url: 'https://github.com/example/test' }];
  return { root, bytes, archives, local: base };
}

test('all runtime platforms pin archives and unpacked code, unsupported platforms stay offline', async () => {
  for (const platform of ['win32', 'linux', 'darwin']) for (const arch of ['arm64', 'x64']) {
    const list = sources(platform, arch);
    assert.equal(list.length, 2);
    for (const source of list) {
      assert.equal(new URL(source.url).protocol, 'https:');
      assert.match(source.digest, /^[0-9a-f]{64}$/);
      assert.ok(source.bytes > 0);
      for (const [name, [n, hash]] of Object.entries(source.files)) {
        assert.doesNotMatch(name, /[\\/]/);
        assert.ok(n > 0);
        assert.match(hash, /^[0-9a-f]{64}$/);
      }
    }
    assert.ok(list[0].files['sherpa-onnx.node']);
    assert.ok(list[1].files['tokens.txt']);
  }
  assert.deepEqual(sources('unknown'), []);
  assert.equal((await voiceAssets('unused', { archives: [] }).status()).supported, false);
});

test('offline installation checks the archive and file digests, repairs damaged files and protects unrelated data', async t => {
  const { root, archives, local } = await tinyArchive(t);
  const files = voiceAssets(root, { local, archives, fetcher: () => assert.fail('offline') });
  files.start();
  files.start();
  assert.ok(files.busy);
  await files.wait();
  assert.equal((await files.status()).ready, true);
  const path = await files.verified();
  assert.deepEqual(await readdir(path), ['tokens.txt']);
  await writeFile(join(path, 'tokens.txt'), 'bad bytes');
  await assert.rejects(files.verified(), /voice_integrity/);
  files.start();
  await files.wait();
  await files.verified();
  await writeFile(join(path, 'keep'), 'never delete');
  assert.equal((await files.status()).error, 'voice_integrity');
  await assert.rejects(files.remove(), /voice_integrity/);
  assert.equal(await readFile(join(path, 'keep'), 'utf8'), 'never delete');
  await rm(join(path, 'keep'));
  await files.remove();
  assert.deepEqual(await readdir(root), []);
  assert.equal((await files.status()).ready, false);
});

test('network downloads reject a changed digest and an unsafe redirect, and cancel cleanly', async t => {
  const { root, bytes, archives } = await tinyArchive(t);
  for (const [name, response] of [
    ['voice_integrity', () => new Response(Buffer.alloc(bytes.length))],
    ['voice_download', () => Response.redirect('https://example.invalid/untrusted')],
  ]) {
    let requests = 0;
    const assets = voiceAssets(root, { archives, local: null, fetcher: async () => { requests++; return response(); } });
    assets.start(); await assets.wait();
    assert.equal(requests, 1);
    assert.equal((await assets.status()).error, name);
    assert.deepEqual(await readdir(root), []);
  }
  let signalStart;
  const started = new Promise(r => { signalStart = r; });
  const assets = voiceAssets(root, { archives, local: null, fetcher: (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    signalStart();
  }) });
  assets.start(); await started;
  await assets.cancel();
  assert.deepEqual(await readdir(root), []);
  assert.ok(!assets.busy && !(await assets.status()).error);
  await assets.close();
});

test('per-user engine starts on demand, never inherits service credentials, idles out and cancels hung recognition', async () => {
  const children = [];
  let verified = 0, blocked = false;
  const engine = localSpeech(tmpdir(), {
    idleMs: 30, timeoutMs: 500,
    verifyPackage: async () => { verified++; },
    assets: { verified: async () => tmpdir(), close: async () => {} },
    spawn: (url, args, options) => {
      assert.equal(url.pathname.endsWith('/worker.mjs'), true);
      assert.deepEqual(args, []);
      assert.deepEqual(options.execArgv, []);
      for (const key of Object.keys(options.env)) assert.match(key, /^(SystemRoot|WINDIR|DYLD_LIBRARY_PATH|LD_LIBRARY_PATH)$/);
      const child = new EventEmitter();
      children.push(child);
      child.kill = () => { child.killed = true; };
      child.send = ({ op, seq, audio }) => {
        if (op === 'audio') assert.ok(Buffer.isBuffer(audio));
        if (!blocked) queueMicrotask(() => child.emit('message', { seq, text: op }));
      };
      return child;
    },
  });
  assert.equal(children.length, 0);
  await engine.start(['星港']);
  assert.equal(await engine.push(Buffer.alloc(16)), 'audio');
  assert.equal(await engine.finish(), 'finish');
  await engine.start(['星港']);
  await engine.finish();
  assert.equal(children.length, 1);
  await engine.start(['星港', '天琴']);
  assert.ok(children[0].killed);
  await engine.finish();
  await delay(90);
  assert.ok(!engine.loaded && children[1].killed);
  await engine.start([]);
  blocked = true;
  const pending = engine.push(Buffer.alloc(2));
  engine.cancel();
  await assert.rejects(pending, /voice_engine/);
  assert.ok(!engine.loaded && children[2].killed);
  assert.equal(verified, 3);
  await engine.close();
});

test('bias words use known model tokens only and include mixed-language variants', () => {
  const tokens = '▁星 1\n▁港 2\n▁Deep 3\nSeek 4\n▁deep 5\nseek 6\n';
  assert.equal(encodeWords(['星港', 'DeepSeek', '缺词', '星港'], tokens), '▁星 ▁港\n▁Deep Seek\n▁deep seek');
});

test('music and planet windows share only a short-lived ducking signal, including reload and sudden disconnect', async () => {
  const script = await readFile(new URL('../public/voice-mix.js', import.meta.url), 'utf8');
  const peers = new Set(), timers = new Map();
  let now = 0, serial = 0;
  const schedule = (run, delay, repeat = false) => {
    timers.set(++serial, { run, at: now + delay, repeat: repeat ? delay : 0 });
    return serial;
  };
  function advance(ms) {
    const end = now + ms;
    while (timers.size) {
      const [id, timer] = [...timers].sort(([, a], [, b]) => a.at - b.at)[0];
      if (timer.at > end) break;
      now = timer.at;
      if (timer.repeat) timer.at += timer.repeat;
      else timers.delete(id);
      timer.run();
    }
    now = end;
  }
  class Channel {
    constructor() { peers.add(this); }
    postMessage(data) {
      assert.deepEqual(Object.keys(data).sort(), data.query ? ['query'] : ['active', 'id']);
      if (peers.has(this)) for (const peer of peers) if (peer !== this) peer.onmessage({ data });
    }
    close() { peers.delete(this); }
  }
  function open() {
    const window = new EventTarget();
    runInNewContext(script, { window, Event, crypto, BroadcastChannel: Channel,
      performance: { now: () => now }, Date: { now: () => now },
      setTimeout: schedule, setInterval: (fn, delay) => schedule(fn, delay, true),
      clearInterval: id => timers.delete(id), clearTimeout: id => timers.delete(id) });
    return window;
  }
  const mic = open(), music = open();
  const [origin] = peers;
  mic.StarportVoiceMix.set(true);
  advance(140);
  assert.equal(music.StarportVoiceMix.gain, .12);
  const planet = open();
  advance(9000);
  assert.equal(planet.StarportVoiceMix.gain, .12);
  origin.close(); // Renderer terminated before sending its pagehide notification.
  advance(8000);
  assert.equal(music.StarportVoiceMix.gain, 1);
  assert.equal(planet.StarportVoiceMix.gain, 1);
  music.StarportVoiceMix.set(true);
  advance(160);
  music.dispatchEvent(new Event('pagehide'));
  advance(300);
  assert.equal(planet.StarportVoiceMix.gain, 1);
  for (const page of [mic, planet]) page.dispatchEvent(new Event('pagehide'));
  assert.equal(timers.size, 0);
  assert.equal(peers.size, 0);
});

test('worklet sends 16 kHz, bounded PCM with the final partial frame and never echoes input', async () => {
  const code = await readFile(new URL('../public/voice-pcm.js', import.meta.url), 'utf8');
  for (const sampleRate of [16000, 44100, 48000]) {
    const frames = [];
    let Processor;
    runInNewContext(code, { sampleRate,
      AudioWorkletProcessor: class { constructor() { this.port = { postMessage: packet => frames.push(packet) }; } },
      registerProcessor: (_, fn) => { Processor = fn; } });
    const worklet = new Processor();
    const count = sampleRate + 420;
    const output = new Float32Array(128);
    for (let i = 0; i < count; i += 128) {
      const block = new Float32Array(Math.min(128, count - i)).fill(i < 500 ? -2 : 1.2);
      worklet.process([[block]], [[output]]);
    }
    worklet.port.onmessage({ data: 'stop' });
    assert.equal(frames.pop(), 'flushed');
    assert.equal(frames.reduce((sum, f) => sum + f.length, 0), Math.floor(count * 16000 / sampleRate));
    assert.ok(frames.every(f => f.length <= 800));
    assert.equal(frames[0][0], -32768);
    assert.equal(frames.at(-1).at(-1), 32767);
    assert.ok(output.every(v => v === 0));
    assert.equal(worklet.process([]), false);
  }
});
