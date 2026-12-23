import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHub } from '../src/server.mjs';
import { FileActions } from '../src/files.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Windows Edge opens the 23 audit Markdown file and folder links', {
  skip: process.platform !== 'win32' || !existsSync(edge)
}, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'starport-file-links-'));
  const workspace = join(temp, 'workspace');
  const simple = join(workspace, 'simple.md');
  const directory = join(workspace, '中文 文件夹');
  const spaced = join(directory, '样例 文档.md');
  const other = join(workspace, 'other');
  const nested = join(other, 'agent-only.md');
  await Promise.all([mkdir(directory, { recursive: true }), mkdir(other, { recursive: true })]);
  await Promise.all([simple, spaced, nested].map(file => writeFile(file, 'test')));
  const slash = path => path.replaceAll('\\', '/');
  const absolute = slash(simple), unicode = slash(spaced);
  const fileUrl = pathToFileURL(simple).href;
  const cases = [
    [absolute, simple], ['/' + absolute, simple], [simple, simple],
    [absolute + ':12', simple], [absolute + ':12:3', simple], [absolute + '#L12', simple],
    ['<' + unicode + '>', spaced], [unicode, spaced], [encodeURI(unicode), spaced],
    [encodeURIComponent(unicode), spaced], [encodeURIComponent(absolute + ':12'), simple],
    ['<' + slash(directory) + '>', directory], ['other', other], ['other/', other],
    ['<./中文 文件夹>', directory], ['simple.md', simple], ['./simple.md', simple],
    ['agent-only.md', nested], ['missing.md', null],
    [pathToFileURL(spaced).href, spaced], [fileUrl + ':12', simple],
    [fileUrl + '#L12', simple], ['/' + simple, simple]
  ];
  const opened = [];
  const hub = createHub({
    port: 0, dataDir: join(temp, 'data'), registry: { list: async () => [], record() {} },
    fileActions: new FileActions({ launch: async (action, path) => { opened.push({ action, path }); return { ok: true }; } })
  });
  let browser;
  try {
    const chat = hub.store.newChat({ workspace, project_bound: 1, world_visible: 0 });
    const base = 'http://127.0.0.1:' + await hub.listen();
    browser = await startEdge(join(temp, 'browser'));
    await browser.call('Page.navigate', { url: base });
    await browser.wait('typeof state !== "undefined" && state.loaded');
    await browser.evaluate('state.chat = state.chats.find(chat => chat.id === ' + JSON.stringify(chat.id) + ')');
    for (const [target, path] of cases) {
      const source = JSON.stringify('[audit file](' + target + ')');
      const count = opened.length;
      const { status, dialogs } = await browser.evaluate(`(async () => {
        const block = markdown(${source});
        const link = block.querySelector('a.local-file-link');
        if (!link) return 'unbound';
        let status;
        const request = window.fetch;
        window.fetch = async (...args) => {
          const reply = await request(...args);
          if (String(args[0]).startsWith('/api/files/open')) status = reply.status;
          return reply;
        };
        // A name found only by searching is confirmed; a missing file offers a folder to look in.
        const dialogs = [];
        const watch = setInterval(() => {
          const dialog = document.querySelector('.file-choice-dialog[open]');
          if (!dialog) return;
          dialogs.push(dialog.querySelector('.file-choice-item')?.textContent || (dialog.querySelector('h2').textContent === t('没找到这个文件') && 'missing'));
          (dialog.querySelector('.file-choice-item') || dialog.querySelector('.dialog-footer button')).click();
        }, 20);
        try { await link.onclick(new MouseEvent('click')); }
        finally { window.fetch = request; clearInterval(watch); }
        return { status, dialogs };
      })()`);
      assert.equal(status, path ? 200 : 404, target);
      assert.equal(opened.length, count + Number(!!path), target);
      assert.deepEqual(dialogs, { 'agent-only.md': [join('other', 'agent-only.md')], 'missing.md': ['missing'] }[target] || [], target);
      if (path) assert.deepEqual(opened.at(-1), { action: [directory, other].includes(path) ? 'open-folder' : 'open', path });
    }
  } finally {
    await browser?.close();
    await hub.close();
    await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
