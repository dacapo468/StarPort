import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { FileActions } from '../src/files.mjs';
import { mentionedPaths } from '../src/file-mentions.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

// The delivery reply that used to end in "use the full path": the link is relative, the folder
// is on the last line, and the workspace holds test copies and more entries than the search reads.
const delivery = root => `**第 1 步做完了：新的 QuietUse 候选包已经打好，可以拿去亲手试了。**

- **名字**：对外统一叫 QuietUse，MCP 服务名、包名和技能名都是 \`quiet-use\`。版本号没变，还是 \`0.6.0-beta.1\`。

## 接下来你来试
打开交付目录，双击 \`QuietUse\\Start.cmd\`，按《试用说明》装扩展，然后边打字边看它画线。

- 星港仓库的 \`main\` 多了一条本地提交 \`53877b2\`，只含这次改名。
- 测试留下约 3 GB 临时文件，在 \`output\` 下三个 \`quiet-use-\` 开头的文件夹里。**先别手动删 \`quiet-use-20261221\`**。

交付目录：\`${join(root, 'output', 'QuietUse-0.6.0-beta.1')}\`

要我把授权面板的默认语言改成跟随系统，并重新打包、重跑回归吗？`;
const LINK = 'QuietUse\\Start.cmd';
const windows = process.platform === 'win32';

async function fixture(t, { maxEntries = 6 } = {}) {
  const temp = realpathSync.native(await mkdtemp(join(tmpdir(), 'starport-link-source-')));
  const root = join(temp, 'workspace'), launches = [];
  const add = async path => {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'synthetic');
    return file;
  };
  const delivered = await add('output/QuietUse-0.6.0-beta.1/QuietUse/Start.cmd');
  const copies = [await add('output/quiet-use-20261221/pack/QuietUse/Start.cmd'), await add('output/quiet-use-lab-20261222/QuietUse/Start.cmd')];
  for (let index = 0; index < 12; index++) await add(`filler/note-${index}.txt`);
  const files = new FileActions({ searchLimits: { maxEntries }, launch: async (action, path) => { launches.push({ action, path }); return { ok: true }; } });
  const hub = createHub({ dataDir: join(temp, 'data'), port: 0, registry: { list: async () => [], resolve: () => ({}), probe: async () => ({}), record() {} }, fileActions: files });
  const base = 'http://127.0.0.1:' + await hub.listen();
  const cleanup = [];
  t.after(async () => {
    for (const step of cleanup) await step();
    await hub.close();
    await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });
  const chat = hub.store.newChat({ workspace: root, project_bound: 1, world_visible: 0 });
  const say = (content, details, owner = chat) => hub.store.message(owner.id, 'assistant', 'codex', content, 'complete', details);
  const send = async (action, reference, message, owner = chat) => {
    const response = await fetch(base + '/api/files/' + action, { method: 'POST', headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference, chatId: chat.id, ...message ? { source: { chatId: owner.id, messageId: message.id } } : {} }) });
    return { status: response.status, ...await response.json() };
  };
  return { temp, root, add, delivered, copies, files, hub, base, chat, say, send, launches, cleanup };
}

test('the delivery folder in the same reply decides which file a relative link means', { skip: !windows }, async t => {
  const f = await fixture(t), reply = f.say(delivery(f.root));
  for (const action of ['reveal', 'open-with', 'run']) {
    assert.equal((await f.send(action, LINK, reply)).status, 200);
    assert.deepEqual(f.launches.at(-1), { action, path: f.delivered });
  }
  // Without the reply there is only an unfinished search, which never opens anything.
  const lost = await f.send('reveal', LINK);
  assert.equal(lost.status, 404);assert.equal(lost.error, '没找到这个文件');
  assert.equal(lost.folder, f.root);assert.equal(lost.folderSource, 'workspace');assert.equal(lost.searchIncomplete, true);
  assert.equal(f.launches.length, 3);
});

test('several folders in one reply ask; a missing file offers the folder the reply named', { skip: !windows }, async t => {
  const f = await fixture(t);
  const both = f.say(delivery(f.root) + '\n测试副本：`output\\quiet-use-lab-20261222`');
  const choice = await f.send('run', LINK, both);
  assert.equal(choice.ambiguous, true);assert.equal(choice.source, 'reply');
  assert.deepEqual(choice.candidates.map(file => file.path).sort(), [f.delivered, f.copies[1]].sort());
  const missing = await f.send('open', 'QuietUse\\Gone.cmd', both);
  assert.equal(missing.status, 404);assert.equal(missing.folder, dirname(dirname(f.delivered)));assert.equal(missing.folderSource, 'reply');
  // Naming the folder itself, a file inside it, or a folder with a space works the same way.
  const spaced = await f.add('My Files/app/Run me.cmd');
  for (const [text, reference, path] of [
    [`见 ${dirname(f.delivered)}\\。`, LINK, f.delivered],
    [`已写入 [Start](<${f.delivered.replaceAll('\\', '/')}>)`, 'Start.cmd', f.delivered],
    [`放在 ${dirname(spaced)} 里了，双击就能用`, 'app/Run%20me.cmd', spaced],
    ['在 output/QuietUse-0.6.0-beta.1 里', LINK, f.delivered]
  ]) assert.equal((await f.send('resolve', reference, f.say(text))).path, path, text);
  assert.deepEqual(f.launches, []);
});

test('paths from the turn\'s tool calls are offered but never opened by themselves', { skip: !windows }, async t => {
  const f = await fixture(t);
  const bash = f.copies[0].replaceAll('\\', '/').replace(/^([A-Z]):/, (_, drive) => '/' + drive.toLowerCase());
  const reply = f.say('双击 `QuietUse\\Start.cmd` 就行。', { tools: [
    { name: 'Bash', input: { command: `cp a b && cat "${bash}"` }, output: f.copies[1] },
    { name: 'commandExecution', input: `type ${f.delivered}` },
    { name: 'Write', input: { file_path: join(f.root, 'filler', 'x.txt'), content: f.copies[1] } }
  ] });
  const one = await f.send('run', LINK, reply);
  assert.equal(one.ambiguous, true);assert.equal(one.source, 'activity');
  assert.deepEqual(one.candidates.map(file => file.path).sort(), [f.delivered, f.copies[0]].sort());
  const single = f.say('双击 `QuietUse\\Start.cmd` 就行。', { tools: [{ name: 'fileChange', input: [{ path: f.delivered }] }] });
  const result = await f.send('run', LINK, single);
  assert.equal(result.ambiguous, true);assert.equal(result.candidates.length, 1);
  assert.deepEqual(f.launches, []);
});

test('only replies of this chat and its own desks are read, and explicit paths are never re-guessed', { skip: !windows }, async t => {
  const f = await fixture(t), text = delivery(f.root);
  const desk = f.hub.store.newChat({ workspace: f.root, options: { desk: { parentChatId: f.chat.id } } });
  assert.equal((await f.send('reveal', LINK, f.say(text, {}, desk), desk)).path, f.delivered);
  const other = f.hub.store.newChat({ workspace: f.root });
  assert.equal((await f.send('reveal', LINK, f.say(text, {}, other), other)).status, 404);
  assert.equal((await f.send('reveal', LINK, { id: 'no-such-message' })).status, 404);
  const reply = f.say(text);
  for (const reference of ['..\\QuietUse\\Start.cmd', join(f.root, 'QuietUse', 'Start.cmd')]) {
    const result = await f.send('reveal', reference, reply);
    assert.equal(result.status, 404);assert.match(result.error, /文件不存在/);assert.equal(result.folder, undefined);
  }
  // A file that really sits at the written place still wins over the folders in the reply.
  const exact = await f.add('QuietUse/Start.cmd');
  assert.equal((await f.send('resolve', LINK, reply)).path, exact);
});

test('path extraction reads links, code and bare paths, and skips web addresses', () => {
  const first = (text, platform = 'win32') => mentionedPaths(text, { platform }).map(readings => readings[0]);
  assert.deepEqual(first('见 https://example.com/a/b 和 [x](https://example.com/c/d.md)'), []);
  assert.deepEqual(first('[说明](<C:/My Files/a (1).md>)')[0], 'C:/My Files/a (1).md');
  assert.ok(mentionedPaths('放在 C:\\out\\App（正式版）里，' + 'word '.repeat(80), { platform: 'win32' })[0].includes('C:\\out\\App'));
  assert.ok(first('cd /c/work/app && ls', 'win32').some(path => path.startsWith('C:/work/app') || path.startsWith('c:/work/app')));
  assert.ok(mentionedPaths('看 /srv/out/app。', { platform: 'linux' }).some(readings => readings.includes('/srv/out/app')));
  const started = Date.now();
  assert.ok(mentionedPaths('](('.repeat(20000) + 'a/'.repeat(20000) + 'C:\\x '.repeat(20000), { platform: 'win32' }).length <= 300);
  assert.ok(Date.now() - started < 2000);
});

test('Edge reveals the delivered file from the real reply, and asks or explains in the other cases', {
  skip: !windows || !existsSync(edge), timeout: 90000
}, async t => {
  const f = await fixture(t);
  const texts = {
    real: f.say(delivery(f.root)),
    gone: f.say(`少了 \`QuietUse\\Gone.cmd\`，目录：\`${dirname(dirname(f.delivered))}\``),
    touched: f.say('双击 `QuietUse\\Start.cmd`。', { tools: [{ name: 'Read', input: { file_path: f.delivered } }] })
  };
  const desk = f.hub.store.newChat({ workspace: f.root, options: { desk: { parentChatId: f.chat.id } } });
  const deskReply = f.say(delivery(f.root), {}, desk);
  const step = { key: 'one', companionId: 'one', companionName: '伙伴', status: 'done', output: '双击 `QuietUse\\Start.cmd` 试用。', notes: [],
    started: '2026-12-22T01:00:00Z', ended: '2026-12-22T01:01:00Z', deskChatId: desk.id, deskMessageId: deskReply.id };
  const card = f.say('', { workflowRun: { id: 'run-1', kind: 'collab', title: '交付', status: 'done', started: step.started, ended: step.ended,
    plan: { rows: [{ key: 'one', companionId: 'one', task: '打包' }] }, steps: [step] } });
  const browser = await startEdge(join(f.temp, 'browser'));
  f.cleanup.push(() => browser.close());
  const { evaluate, wait } = browser;
  await browser.viewport(1200, 900);
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.setItem("starport-language","zh")' });
  await browser.call('Page.navigate', { url: f.base });
  await wait('typeof state !== "undefined" && state.loaded');
  await evaluate('openChat(' + JSON.stringify(f.chat.id) + ')');
  const row = message => `document.querySelector('[data-message-id="${message.id}"]')`;
  const link = (message, suffix) => `[...(${row(message)}?.querySelectorAll('a.local-file-link') || [])].find(a => a.dataset.fileReference.endsWith(${JSON.stringify(suffix)}))`;
  await wait('!!' + link(texts.touched, 'Start.cmd'));
  const reveal = async target => {
    await evaluate(`${target}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 300 }))`);
    await evaluate(`document.querySelector('#file-actions-menu [data-file-action="在文件夹中显示"]').click()`);
  };
  const launched = count => until(() => f.launches.length === count, `Launch ${count} did not happen`);
  const dialog = 'document.querySelector(".file-choice-dialog[open]")';

  await reveal(link(texts.real, 'Start.cmd'));
  await launched(1);
  assert.deepEqual(f.launches[0], { action: 'reveal', path: f.delivered });
  assert.equal(await evaluate('!!' + dialog), false);

  await reveal(link(texts.gone, 'Gone.cmd'));
  await wait('!!' + dialog);
  assert.equal(await evaluate(dialog + '.querySelector("h2").textContent'), '没找到这个文件');
  if (process.env.STARPORT_LINK_SCREENSHOTS) await browser.screenshot(join(process.env.STARPORT_LINK_SCREENSHOTS, 'missing.png'));
  await evaluate(dialog + '.querySelector(".primary-button").click()');
  await launched(2);
  assert.deepEqual(f.launches[1], { action: 'open-folder', path: dirname(dirname(f.delivered)) });

  await evaluate(link(texts.touched, 'Start.cmd') + '.click()');
  await wait('!!' + dialog);
  assert.match(await evaluate(dialog + '.textContent'), /操作记录/);
  if (process.env.STARPORT_LINK_SCREENSHOTS) await browser.screenshot(join(process.env.STARPORT_LINK_SCREENSHOTS, 'activity.png'));
  assert.equal(f.launches.length, 2);
  await evaluate(dialog + '.querySelector(".file-choice-item").click()');
  await launched(3);
  assert.deepEqual(f.launches[2], { action: 'run', path: f.delivered });

  // The card itself says nothing about the folder; the companion's own message does.
  await evaluate(`${row(card)}.querySelectorAll('.wf-card details').forEach(node => { node.open = true; })`);
  await evaluate(`${row(card)}.querySelector('.wf-card:not(.open) .wf-card-head')?.click()`);
  await wait('!!' + link(card, 'Start.cmd'));
  assert.equal(await evaluate(`${link(card, 'Start.cmd')}.closest('[data-file-source],[data-desk-key]') !== null`), true);
  await reveal(link(card, 'Start.cmd'));
  await launched(4);
  assert.deepEqual(f.launches[3], { action: 'reveal', path: f.delivered });
  assert.deepEqual(browser.errors, []);
});
