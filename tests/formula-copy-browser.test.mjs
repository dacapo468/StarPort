import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge } from './edge-session.mjs';

const formula = String.raw`\frac{a}{b}`;
const display = String.raw`\begin{pmatrix}1&2\\
3&4\end{pmatrix}`;
const displayMarkdown = '$$\n' + display + '\n$$';
const source = [
  '起始 **结论** $' + formula + '$ 结束。',
  '下一段 $E=mc^2$，用矩阵表示：\n\\[' + display + '\\]\n最后一句。',
  String.raw`\(\alpha\)\(\beta\)`,
  '普通文字与代码 ' + String.raw`$\unknown{q}$` + '。',
  '原始 HTML <span class="katex fake-math" data-math-tex="not-rendered">可见文字</span>。',
  '~~~latex\n$x^2$\n~~~'
].join('\n\n');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP8zwACTGASRgEAFEABBVDVLjgAAAAASUVORK5CYII=';
const literal = JSON.stringify;
const settings = '#formula-copy-format';
const menu = '#formula-actions-menu';
const inReply = index => 'document.querySelectorAll(".native-final-answer [data-math-tex]")[' + index + ']';
const suffix = '最后一句。';

// Observe the browser's real copy event after app handlers have run. Always cancel
// the default and stub async clipboard writes, even when a regression leaves copy unhandled.
const clipboardFixture = `
  window.clipboardWrites = [];
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => clipboardWrites.push(text) }
  });
  window.copyEvents = [];
  window.addEventListener('copy', event => {
    copyEvents.push({
      handled: event.defaultPrevented,
      text: event.clipboardData?.getData('text/plain'),
      trusted: event.isTrusted
    });
    event.preventDefault();
  });
  window.select = (start, startOffset, end, endOffset, backwards = false) => {
    const selection = getSelection();
    document.activeElement?.blur();
    selection.setBaseAndExtent(...(backwards ? [end, endOffset, start, startOffset] : [start, startOffset, end, endOffset]));
    if (selection.isCollapsed) throw new Error('Fixture selected no text');
  };
`;

test('Edge copies rendered chat formulas in the chosen format', { skip: !existsSync(edge), timeout: 85000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-formula-copy-'));
  const shots = process.env.STARPORT_FORMULA_SCREENSHOTS;
  const hub = createHub({
    port: 0, dataDir: join(dir, 'data'),
    registry: {
      list: async () => [{ ...PROVIDERS.codex, installed: true }],
      resolve: () => ({ command: process.execPath }),
      probe: async () => ({ nativeAutoReview: true }),
      models: async () => ({ models: [] }), record() {}
    }
  });
  let browser;
  t.after(async () => {
    await browser?.close();
    await hub.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  if (shots) await mkdir(shots, { recursive: true });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  t.diagnostic('Isolated Edge port ' + port);
  const origin = 'http://127.0.0.1:' + port;
  const { store } = hub;
  const project = store.workbench.create({ name: '公式验收', workspace: dir });
  const chat = store.newChat({
    project_id: project.id, project_bound: 1, world_visible: 0, workspace: dir, provider: 'codex', title: '公式复制'
  });
  const image = await hub.attachments.upload({ name: 'example.png', data: png });
  store.message(chat.id, 'user', 'codex', '请说明推导过程。', 'complete', { attachments: [image] });
  store.message(chat.id, 'assistant', 'codex', source);

  browser = await startEdge(join(dir, 'edge'));
  const { call, evaluate, wait, click } = browser;
  await browser.viewport(1360, 920);
  await call('Page.addScriptToEvaluateOnNewDocument', { source: clipboardFixture });
  await call('Page.navigate', { url: origin });
  const openChat = async () => {
    await wait('document.readyState==="complete" && state.chats.some(chat=>chat.id===' + literal(chat.id) + ')');
    await evaluate('openChat(' + literal(chat.id) + ')');
    await wait('document.querySelectorAll(".native-final-answer [data-math-tex]").length===5');
  };
  await openChat();
  const css = selector => 'document.querySelector(' + literal(selector) + ')';
  const partial = index => evaluate('(()=>{const walker=document.createTreeWalker(' + inReply(index) +
    '.querySelector(".katex-html"),NodeFilter.SHOW_TEXT,{acceptNode:node=>/[A-Za-z0-9]/.test(node.data)?' +
    'NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_REJECT});const text=walker.nextNode();select(text,0,text,1)})()');
  const copy = async () => {
    const count = await evaluate('copyEvents.length');
    const key = { key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2 };
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    await wait('copyEvents.length>' + count);
    const { trusted, ...result } = await evaluate('copyEvents.at(-1)');
    assert.equal(trusted, true);
    return result;
  };
  const copied = async text => assert.deepEqual(await copy(), { handled: true, text });
  const native = async () => assert.deepEqual(await copy(), { handled: false, text: '' });
  const pressed = () => evaluate(css(settings + ' [aria-pressed=true]') + '.dataset.formulaFormat');
  const rightClick = async expression => {
    const point = await evaluate('(()=>{const node=' + expression + ';node.scrollIntoView({block:"center"});' +
      'const {x,y,width,height}=node.getBoundingClientRect();return {x:x+width/2,y:y+height/2}})()');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, ...point, button: 'right', clickCount: 1 });
    }
  };
  const mixed = () => evaluate('(()=>{const [first,second]=document.querySelectorAll(".native-final-answer .message-body p");' +
    'select(first.firstChild,3,second.lastChild,second.lastChild.length,true)})()');

  await t.test('LaTeX is the fresh default and partial glyph selections expand to the entire equation', async () => {
    assert.equal(await pressed(), 'latex');
    assert.ok(await evaluate('Array.from(document.scripts).some(s=>/\\/message-clipboard\\.js\\?v=/.test(s.src))'));
    await partial(0);
    await copied(formula);
    await partial(2);
    await copied(display);
  });

  await t.test('backwards mixed selections preserve prose, paragraph breaks and valid TeX delimiters', async () => {
    await mixed();
    await copied('结论 $' + formula + '$ 结束。\n\n下一段 $E=mc^2$，用矩阵表示：\n\n\\[' + display + '\\]\n\n' + suffix);
    await evaluate('(()=>{const first=' + inReply(3) + ',last=' + inReply(4) +
      ';const p=first.parentNode;select(p,0,p,p.childNodes.length)})()');
    await copied(String.raw`$\alpha$ $\beta$`);
  });

  await t.test('mouse drag and Ctrl+C replace the rendered glyphs with source', async () => {
    await evaluate('getSelection().removeAllRanges();document.fonts.ready');
    const { left, right, y } = await evaluate('(()=>{const p=' + css('.native-final-answer p') +
      ';p.scrollIntoView({block:"center"});const range=document.createRange();range.selectNodeContents(p.firstChild);' +
      'const start=range.getBoundingClientRect();range.selectNodeContents(p.lastChild);const end=range.getBoundingClientRect();' +
      'return {left:start.left+1,right:end.right,y:(start.top+start.bottom)/2}})()');
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: left, y });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: left, y, button: 'left', buttons: 1, clickCount: 1 });
    for (const x of [(left + right) / 2, right + 2]) {
      await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    }
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: right + 2, y, button: 'left', clickCount: 1 });
    assert.match(await evaluate('getSelection().toString()'), /起始.*结束/s);
    await copied('起始 结论 $' + formula + '$ 结束。');
  });

  await t.test('changing the general setting takes effect immediately and persists after reload', async () => {
    await evaluate('applyLanguage("zh");StarportTheme.set("sea");StarportSettings.open("general")');
    await click(settings + ' [data-formula-format=markdown]');
    assert.equal(await pressed(), 'markdown');
    assert.equal(await evaluate(css('#formula-copy-label') + '.innerText'), '公式复制格式');
    if (shots) await browser.screenshot(join(shots, 'settings.png'));
    await evaluate(css('#settings-dialog') + '.close()');
    await partial(0);
    await copied('$' + formula + '$');
    await partial(2);
    await copied(displayMarkdown);
    await mixed();
    await copied('结论 $' + formula + '$ 结束。\n\n下一段 $E=mc^2$，用矩阵表示：\n\n' + displayMarkdown + '\n\n' + suffix);
    await call('Page.reload');
    await openChat();
    assert.equal(await pressed(), 'markdown');
    await partial(0);
    await copied('$' + formula + '$');
  });

  await t.test('right-click offers both formats independently and translates with the interface', async () => {
    await evaluate('getSelection().removeAllRanges()');
    const formulaGlyph = inReply(2) + '.querySelector(".katex-html .mord")';
    await rightClick(formulaGlyph);
    await wait(css(menu) + '?.matches(":not([hidden])")');
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#formula-actions-menu button"),b=>b.textContent)'),
      ['复制 LaTeX', '复制 Markdown']);
    if (shots) await browser.screenshot(join(shots, 'formula-menu.png'));
    await click(menu + ' button:first-child');
    await wait('clipboardWrites.length===1');
    assert.equal(await evaluate('clipboardWrites.at(-1)'), display);
    await evaluate('applyLanguage("en")');
    await rightClick(formulaGlyph);
    await wait(css(menu) + '?.matches(":not([hidden])")');
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#formula-actions-menu button"),b=>b.textContent)'),
      ['Copy LaTeX', 'Copy Markdown']);
    await click(menu + ' button:last-child');
    await wait('clipboardWrites.length===2');
    assert.equal(await evaluate('clipboardWrites.at(-1)'), displayMarkdown);
    assert.equal(await pressed(), 'markdown');
  });

  await t.test('plain text, invalid math, code, editor, attachment context and whole-message copy retain their behavior', async () => {
    for (const selector of ['.native-final-answer p:nth-of-type(4)', '.native-final-answer .math-error',
      '.native-final-answer .fake-math', '.native-final-answer pre code']) {
      await evaluate('(()=>{const node=' + css(selector) + '.firstChild;select(node,0,node,node.length)})()');
      await native();
    }
    await partial(0);
    await evaluate('(()=>{const field=' + css('#prompt') + ';field.value="$literal$";field.focus();field.select()})()');
    await native();
    await rightClick(css('.message.user .attachment-list img'));
    await wait(css('#file-actions-menu') + '?.matches(":not([hidden])")');
    assert.ok(await evaluate('Array.from(document.querySelectorAll("#file-actions-menu button"),b=>b.textContent).includes("Copy image")'));
    await browser.escape();
    await click('.message.assistant .message-copy');
    await wait('clipboardWrites.length===3');
    assert.equal(await evaluate('clipboardWrites.at(-1)'), source);
    await click('.native-final-answer .code-copy');
    await wait('clipboardWrites.length===4');
    assert.equal(await evaluate('clipboardWrites.at(-1)'), '$x^2$');
  });
  assert.deepEqual(browser.errors, []);
});
