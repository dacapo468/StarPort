import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

test('model settings render in both languages, four themes and the narrow layout', {
  skip: !existsSync(edge) && 'Edge required', timeout: 65000
}, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-model-browser-'));
  const output = process.env.STARPORT_MODEL_SCREENSHOTS;
  const model = { name: 'qwen3:8b', size: 5368709120, digest: 'test', details: { quantization_level: 'Q4_K_M' } };
  const installed = [model];
  let holdTags = false, sendOldTags;
  const ollama = createServer(async (req, res) => {
    if (req.url === '/api/pull') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { model: name } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (name === 'from-second-window:1') {
        installed.push({ ...model, name, digest: name });
        return res.end('{"status":"success"}\n');
      }
      res.write('{"status":"pulling manifest"}\n');
      res.write('{"status":"pulling ba54001","digest":"ba54001","completed":1073741824,"total":5368709120}\n');
      return;
    }
    if (req.url === '/api/tags' && holdTags) {
      holdTags = false;
      sendOldTags = () => res.end(JSON.stringify({ models: [{ ...model, name: 'stale-response:1' }] }));
      return;
    }
    const responses = { '/api/version': { version: '0.14.0' }, '/api/tags': { models: installed },
      '/api/ps': { models: [{ ...model, size_vram: 4294967296 }] }, '/api/show': { capabilities: ['completion', 'thinking'] } };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(responses[req.url] || {}));
  });
  await new Promise(resolve => ollama.listen(0, '127.0.0.1', resolve));
  const hub = createHub({ dataDir: join(sandbox, 'data'), port: 0, mobilePort: 0, muteAlerts: true,
    registry: { list: async () => [
      { id: 'codex', name: 'Codex', installed: true, command: 'C:/Tools/codex.exe', version: '0.131.0' },
      { id: 'claude', name: 'Claude Code', installed: true, loggedIn: true, command: 'C:/Tools/claude.exe', version: '2.1.192' },
      { id: 'antigravity', name: 'Antigravity', installed: false }
    ], resolve: () => null, models: async () => ({ models: [] }) },
    modelManagerOptions: {
      ollama: { host: 'http://127.0.0.1:' + ollama.address().port },
      ace: { port: 0, available: async () => true },
      hardware: { sample: async () => ({ gpus: [{ name: 'Radeon 8060S', vram: 512 * 1024 ** 2 }] }) }
    }
  });
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    ollama.closeAllConnections();
    await new Promise(resolve => ollama.close(resolve));
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  if (output) await mkdir(output, { recursive: true });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  t.diagnostic('Isolated model manager hub port ' + port);
  browser = await startEdge(join(sandbox, 'profile'));
  const { call, click, evaluate, wait, viewport, screenshot } = browser;
  await viewport(1440, 1000);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
  await wait('Boolean(window.StarportSettings && window.StarportModelManager && window.StarportTheme)');
  await wait("Boolean(document.querySelector('.first-theme-dialog[open]'))");
  await click('.first-theme-dialog [data-theme-choice=sea]');
  await wait("!document.querySelector('.first-theme-dialog[open]')");
  await evaluate("applyLanguage('zh'); StarportSettings.open('general')");
  await click('#settings-tab-model-manager');
  const panel = "document.querySelector('#settings-model-manager')";
  await wait(panel + ".textContent.includes('Q4_K_M') && " + panel + ".textContent.includes('Radeon 8060S')");
  assert.equal(await evaluate(panel + ".textContent.includes('模型驻留 · 混合')"), true);
  assert.equal(await evaluate(panel + ".textContent.includes('GPU 计算活动')"), true);
  for (const [theme, language, width] of [['sea', 'zh', 1440], ['port', 'en', 1440],
    ['deep-space', 'zh', 1440], ['light', 'en', 1440], ['light', 'zh', 430]]) {
    await viewport(width, width === 430 ? 880 : 1000, width === 430);
    assert.equal(await evaluate(`applyLanguage('${language}'); StarportTheme.set('${theme}')`), true);
    assert.equal(await evaluate(panel + ".textContent.includes(" + JSON.stringify(language === 'zh' ? 'CLI 工具' : 'CLI tools') + ")"), true);
    assert.equal(await evaluate("document.querySelector('#settings-tab-model-manager').textContent.trim()"),
      language === 'zh' ? '模型与工具' : 'Models & tools');
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('dialog:modal'), dialog => dialog.id).join()"), 'settings-dialog');
    assert.equal(await evaluate(panel + ".scrollWidth <= " + panel + ".clientWidth + 1"), true);
    if (width === 430) await evaluate("document.querySelector('#settings-tab-model-manager').scrollIntoView({ block: 'nearest', inline: 'center' })");
    if (output) {
      const suffix = `${theme}-${language}-${width}`;
      await screenshot(join(output, suffix + '.png'));
      if (theme === 'sea' || width === 430) {
        await evaluate("document.querySelector('.settings-panels').scrollTop = document.querySelector('.settings-panels').scrollHeight");
        await screenshot(join(output, suffix + '-hardware.png'));
        await evaluate("document.querySelector('.settings-panels').scrollTop = 0");
      }
    }
  }
  await evaluate("Array.from(document.querySelectorAll('#settings-model-manager button')).find(button => button.dataset.i18n === 'AI接入').click()");
  assert.equal(await evaluate('StarportSettings.tab'), 'connections');
  await click('#settings-tab-model-manager');
  await viewport(1440, 1000);
  await evaluate("StarportTheme.set('sea'); applyLanguage('zh')");
  await wait(panel + ".textContent.includes('统一内存，可动态共享')");
  const other = await browser.newWindow();
  await other.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
  await other.wait("typeof api === 'function'");
  await other.evaluate("api('/runtime/models/ollama/pull','POST',{model:'from-second-window:1'}).then(result => result.id)");
  await wait(panel + ".textContent.includes('from-second-window:1') && " +
    panel + ".querySelector('section').textContent.includes('from-second-window:1')");

  holdTags = true;
  await evaluate(panel + ".querySelector('section button').click()");
  await until(() => sendOldTags, 'old tags response was not held');
  await evaluate(`window.sawStaleModel = false;
    new MutationObserver(() => { if (${panel}.textContent.includes('stale-response:1')) window.sawStaleModel = true; })
      .observe(${panel}, {subtree:true,childList:true});
    StarportSettings.select('general'); StarportSettings.select('model-manager');`);
  installed.push({ ...model, name: 'new-after-reopen:1', digest: 'late' });
  sendOldTags();
  await wait(panel + ".textContent.includes('new-after-reopen:1')");
  assert.equal(await evaluate('window.sawStaleModel'), false);

  await evaluate(`const download = ${panel}.querySelector('form');
    download.querySelector('input').value = 'screenshot-pull:1'; download.requestSubmit();`);
  await wait(panel + ".textContent.includes('正在下载模型层') && Boolean(" + panel + ".querySelector('progress'))");
  assert.ok(await evaluate(panel + ".querySelector('progress').getBoundingClientRect().width >= 64"));
  if (output) {
    await evaluate(panel + ".querySelector('progress').scrollIntoView({block:'center'})");
    await screenshot(join(output, 'sea-zh-pull.png'));
  }
  const id = await evaluate(panel + ".querySelector('[data-model-cancel]').dataset.modelCancel");
  await evaluate(`window.hiddenJobPolls = 0; window.originalModelAPI = api;
    api = (...args) => args[0] === '/runtime/models/jobs' ?
      (window.hiddenJobPolls++, Promise.resolve([])) : window.originalModelAPI(...args);`);
  await click('#settings-done');
  assert.equal(await evaluate("document.querySelector('#settings-dialog').open"), false);
  await wait('window.hiddenJobPolls === 1');
  await delay(1800);
  assert.equal(await evaluate('window.hiddenJobPolls'), 1);
  await evaluate(`api = window.originalModelAPI;
    api('/runtime/models/jobs/${id}/cancel', 'POST').then(() => StarportSettings.open('model-manager'));`);
  await wait(panel + ".textContent.includes('已取消')");
  assert.equal(await evaluate(panel + ".querySelectorAll('progress').length"), 0);
  assert.deepEqual(browser.errors.filter(message => /ReferenceError|TypeError/.test(String(message))), []);
});

test('model settings show missing ACE PyTorch metadata and a classified reason with log path', {
  skip: !existsSync(edge) && 'Edge required', timeout: 45000
}, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-model-ace-browser-'));
  const install = join(sandbox, 'ACE-Music');
  await mkdir(join(install, '.cpu-stack/torch-2.14.0+cpu.dist-info'), { recursive: true });
  const weightHeader = Buffer.from('{"data":{"data_offsets":[0,1]}}');
  const weightLength = Buffer.alloc(8);
  weightLength.writeBigUInt64LE(BigInt(weightHeader.length));
  for (const file of ['.venv/Scripts/python.exe', 'bin/acemusic.exe', 'launch.py', 'models/lm/model.safetensors',
    'models/lm/loop/weights.safetensors', 'models/dit/weights.safetensors', 'models/decoder/weights.safetensors']) {
    const path = join(install, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.endsWith('.safetensors') ?
      Buffer.concat([weightLength, weightHeader, Buffer.alloc(1)]) : 'fixture');
  }
  const reason = 'Qwen3_5ForCausalLM requires the PyTorch library but it was not found.';
  let online = false, child, launcher, listener;
  const ace = createServer((req, res) => {
    if (!online) return res.writeHead(404).end();
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/identity') return res.end('{"service":"acemusic"}');
    if (req.url === '/api/info') return res.end('{"readiness":"failed","busy":false,"running":[],"queued":[]}');
    if (req.url === '/api/shutdown') {
      online = false;
      child.stdout.end();
      child.exitCode = 0;
      child.emit('exit', 0);
      return res.end('{"shutting_down":true}');
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => ace.listen(0, '127.0.0.1', resolve));
  const hub = createHub({ dataDir: join(sandbox, 'data'), port: 0, mobilePort: 0, muteAlerts: true,
    registry: { list: async () => [], resolve: () => null },
    modelManagerOptions: {
      ollama: { host: 'http://127.0.0.1:0' },
      ace: { platform: 'win32', port: ace.address().port, interval: 10, volume: async () => true,
        available: async () => !online, processInfo: async () => launcher,
        owner: async (_, { probe }) => probe || [listener, launcher],
        launch() {
          const now = new Date();
          const stamp = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium' })
            .format(now).replace(/[-:]/g, '').replace(' ', '-');
          const folder = join(install, 'logs', 'app-' + stamp);
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, 'server.log'), 'Error: ' + reason);
          const ticks = 621355968000000000n + BigInt(+now) * 10_000n;
          child = new EventEmitter();
          child.pid = 4511;
          child.kill = signal => signal === 0;
          child.stdout = new PassThrough();
          queueMicrotask(() => child.stdout.write('正在加载模型。日志保存在 ' + join(folder, 'server.log') + '\n'));
          launcher = { pid: child.pid, startedAt: String(ticks), exe: join(install, '.venv/Scripts/python.exe') };
          listener = { pid: 4512, startedAt: String(ticks + 10_000n), exe: join(install, 'bin/acemusic.exe') };
          online = true;
          return child;
        }
      },
      hardware: { sample: async () => ({ gpus: [] }) }
    }
  });
  hub.store.setSetting('modelManagerAceDirectory', install);
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    ace.closeAllConnections();
    await new Promise(resolve => ace.close(resolve));
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const output = process.env.STARPORT_MODEL_SCREENSHOTS;
  if (output) await mkdir(output, { recursive: true });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  browser = await startEdge(join(sandbox, 'profile'));
  const { call, click, evaluate, wait, viewport, screenshot } = browser;
  await viewport(1440, 1000);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
  await wait("Boolean(document.querySelector('.first-theme-dialog[open]'))");
  await click('.first-theme-dialog [data-theme-choice=sea]');
  await wait("Boolean(window.StarportSettings && window.StarportModelManager) && !document.querySelector('.first-theme-dialog[open]')");
  await evaluate("applyLanguage('zh'); StarportSettings.open('model-manager')");
  const sections = "Array.from(document.querySelectorAll('#settings-model-manager > section'))";
  const panel = sections + ".find(section => section.querySelector('h3').textContent === 'ACE-Music')";
  await wait(panel + ".textContent.includes('找不到 CPU PyTorch 元数据')");
  if (output) {
    await evaluate(panel + ".scrollIntoView({block:'center'})");
    await screenshot(join(output, 'ace-pytorch-warning.png'));
  }
  await evaluate(panel + ".querySelector('[data-i18n=\"启动\"]').click()");
  await wait(panel + ".textContent.includes('原因') && " + panel + ".textContent.includes('缺少 PyTorch')");
  await wait(panel + ".textContent.includes('日志路径') && " + panel + ".textContent.includes('server.log')");
  assert.equal(await evaluate(panel + ".textContent.includes(" + JSON.stringify(reason) + ")"), false);
  const jobs = sections + ".find(section => section.querySelector('h3').textContent === '模型任务')";
  assert.equal(await evaluate(jobs + ".textContent.includes('server.log')"), true);
  if (output) {
    await evaluate(panel + ".scrollIntoView({block:'center'})");
    await screenshot(join(output, 'ace-start-failed.png'));
  }
  assert.deepEqual(browser.errors.filter(message => /ReferenceError|TypeError/.test(String(message))), []);
});
