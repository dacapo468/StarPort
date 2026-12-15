import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { createHub } from '../src/server.mjs';
import { CHAT_EXPORT_VERSION } from '../src/chat-export.mjs';
import { formatChatHtml } from '../src/chat-html.mjs';
import { formatChatMarkdown } from '../src/chat-markdown.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-chat-export-test-'));
  const prompts = [];
  const pluginAi = {
    listTargets: async () => ({ defaultTarget: { companionId: 'fixture' } }),
    runOnce: async options => {
      prompts.push(options);
      return { text: JSON.stringify({ title: '伙伴标题', intro: '伙伴导语' }) };
    }
  };
  const hub = createHub({ dataDir: dir, port: 0, pluginAi });
  t.after(async () => {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  });
  const chat = hub.store.newChat({ title: '整段标题', workspace: dir, provider: 'codex' });
  const add = (role, content, details) => hub.store.message(chat.id, role, 'codex', content, 'complete', details);
  const first = add('user', 'Beginning marker');
  const short = add('assistant', 'Selectable text 中文\n\n$$E=mc^2$$\n\n```js\nlet example = 1;\n```');
  const long = add('assistant', Array.from({ length: 120 }, (_, i) => 'Pagination marker ' + (i + 1)).join('\n\n'));
  const end = add('user', 'Ending marker');
  const port = await hub.listen();
  const base = 'http://127.0.0.1:' + port;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const request = (path, options) => fetch(base + path, { ...options, headers });
  const route = '/api/chats/' + chat.id + '/';
  const post = (payload, action = 'export') => request(route + action, { method: 'POST', body: JSON.stringify(payload) });
  return { dir, first, short, long, end, post, request, prompts, route, base };
}

test('export formats share reverse and singleton ranges, titles and introductions', async t => {
  const f = await fixture(t);
  const options = { from: f.long.id, to: f.short.id, title: 'Edited title', intro: 'Introduction <script>alert(1)</script>', lang: 'en' };
  const md = await (await f.post({ format: 'markdown', ...options })).text();
  assert.match(md, /^# Edited title\n\nIntroduction/);
  assert.match(md, /Selectable text[^]*Pagination marker 120/);
  assert.doesNotMatch(md, /Beginning marker|Ending marker/);
  const direct = await f.post({ format: 'html', ...options });
  assert.equal(direct.headers.get('x-starport-export-version'), String(CHAT_EXPORT_VERSION));
  const html = await direct.text();
  assert.match(html, /Edited title[^]*Introduction &lt;script&gt;[^]*Selectable text[^]*Pagination marker 120/);
  assert.match(html, /class="katex/);
  assert.doesNotMatch(html, /Beginning marker|Ending marker/);
  const single = await (await f.post({ format: 'markdown', from: f.short.id })).text();
  assert.match(single, /Selectable text/);
  assert.doesNotMatch(single, /Beginning marker|Pagination marker|Ending marker/);
  assert.equal((await f.post({ format: 'html', from: 'invalid-id' })).status, 400);
  assert.equal(f.prompts.length, 0);

  const suggested = await (await f.post({ from: f.short.id, to: f.short.id }, 'export-title')).json();
  assert.deepEqual(suggested, { title: '伙伴标题', intro: '伙伴导语' });
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0].prompt, /Selectable text/);
  assert.doesNotMatch(f.prompts[0].prompt, /Beginning marker|Pagination marker|Ending marker/);

  const bundle = await f.post({ format: 'starport', from: f.short.id, download: true, title: 'Ignore this' });
  assert.equal(bundle.headers.get('x-starport-export-version'), String(CHAT_EXPORT_VERSION));
  assert.equal(bundle.headers.get('cache-control'), 'no-store');
  const { url, filename, exportVersion } = await bundle.json();
  assert.equal(exportVersion, CHAT_EXPORT_VERSION);
  assert.equal(filename, '整段标题.starport.json');
  assert.equal((await fetch(f.base + url)).status, 401);
  const downloaded = await f.request(url);
  assert.equal(downloaded.headers.get('cache-control'), 'no-store');
  assert.equal(downloaded.headers.get('x-starport-export-version'), String(exportVersion));
  const data = await downloaded.text();
  assert.match(data, /Beginning marker[^]*Ending marker/);
});

test('HTML and Markdown fold linked dispatch replies into the card and retain unmatched legacy rows', () => {
  const chat = { id: 'chat', title: 'Export', provider: 'codex' };
  const row = (id, role, content, details = {}) =>
    ({ id, chat_id: chat.id, role, content, details, status: 'complete', provider: 'codex', created: '2026-12-13T10:00:00Z' });
  const turn = { runId: 'run', cardId: 'card', task: 'Hidden synthetic task' };
  const rows = [
    row('original', 'user', '@Claude @ChatGPT Compare results'),
    row('card', 'assistant', '', { workflowRun: {
      id: 'run', kind: 'adhoc', title: 'Responses', status: 'done', plan: { source: 'direct', rows: [{}, {}] }, steps: [
        { companionId: 'claude', companionName: 'Claude', gearName: 'Opus', status: 'done', output: 'Reviewer result' },
        { companionId: 'main', status: 'done', mainMessageId: 'answer', output: 'Short result' }
      ]
    } }),
    row('task', 'user', 'Hidden synthetic prompt', { dispatchStep: turn }),
    row('answer', 'assistant', 'Complete attended result', {
      userMessageId: 'task', replyAuthor: { id: 'chatgpt', name: 'ChatGPT', gearName: 'Sol' },
      tools: [{ id: 'tool', name: 'Inspect fixture', status: 'complete' }]
    }),
    row('unmatched', 'user', '', { dispatchStep: { ...turn, cardId: 'absent', task: 'Unmatched legacy task' } })
  ];
  const saved = structuredClone(rows);
  for (const format of [formatChatHtml, formatChatMarkdown]) {
    const exported = format(chat, rows, { lang: 'en' });
    assert.match(exported, /Compare results[^]*Claude[^]*Opus[^]*Reviewer result[^]*ChatGPT[^]*Sol[^]*Complete attended result[^]*Unmatched legacy task/);
    assert.equal(exported.match(/Complete attended result/g).length, 1);
    assert.doesNotMatch(exported, /Hidden synthetic|Short result/);
    const range = format(chat, rows, { from: 'task', to: 'answer', lang: 'en' });
    assert.match(range, /Reviewer result[^]*Complete attended result/);
    assert.doesNotMatch(range, /Compare results|Unmatched legacy task/);
  }
  assert.match(formatChatHtml(chat, rows), /<section class="wf-step">[^]*ChatGPT[^]*Inspect fixture[^]*Complete attended result<\/p>/);
  assert.deepEqual(rows, saved);
});

const browser = process.env.STARPORT_EXPORT_BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'
].find(existsSync);

test('local Chromium generates a full-resolution PNG, a paginated ZIP and a text PDF', {
  skip: !browser && 'Set STARPORT_EXPORT_BROWSER to a local Chromium executable',
  timeout: 180000
}, async t => {
  const f = await fixture(t);
  async function download(format, from, to) {
    const response = await f.post({ format, from, to, title: '星港测试', intro: 'Export introduction', download: true });
    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    const { url, filename } = await response.json();
    const file = await f.request(url);
    assert.equal(file.status, 200);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (process.env.STARPORT_EXPORT_TEST_OUTPUT) await writeFile(join(process.env.STARPORT_EXPORT_TEST_OUTPUT, filename), bytes);
    return { bytes, filename, type: file.headers.get('content-type') };
  }
  const short = await download('png', f.short.id);
  assert.equal(short.type, 'image/png');
  assert.equal(short.filename, '星港测试 - 节选.png');
  assert.equal(short.bytes.subarray(1, 4).toString(), 'PNG');
  assert.equal(short.bytes.readUInt32BE(16), 1520);

  const long = await download('png', f.long.id);
  assert.equal(long.type, 'application/zip');
  let position = 0, pages = 0;
  while (long.bytes.readUInt32LE(position) === 0x04034b50) {
    const size = long.bytes.readUInt32LE(position + 18);
    const nameLength = long.bytes.readUInt16LE(position + 26);
    const data = position + 30 + nameLength;
    const png = long.bytes.subarray(data, data + size);
    assert.match(long.bytes.toString('utf8', position + 30, data), /\.png$/);
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(crc32(png), long.bytes.readUInt32LE(position + 14));
    assert.ok(png.readUInt32BE(20) <= 2400);
    pages++;
    position = data + size;
  }
  assert.ok(pages > 1);
  assert.equal(long.bytes.readUInt16LE(long.bytes.length - 12), pages);

  const pdf = await download('pdf', f.long.id, f.short.id);
  assert.equal(pdf.type, 'application/pdf');
  assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdf.bytes.toString('latin1'), /\/ToUnicode\b/);
});
