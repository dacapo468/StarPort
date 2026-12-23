import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('the chat toolbar groups, persists and disables plugins across Edge windows', {
  skip: !existsSync(edge), timeout: 90000
}, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'starport-toolbar-'));
  const output = process.env.STARPORT_TOOLBAR_SCREENSHOTS;
  const startHub = () => createHub({ port: 0, mobilePort: 0, dataDir: join(folder, 'data'), muteAlerts: true });
  let hub = startHub(), first, second, origin;
  t.after(async () => {
    try { await first?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }
    }
  });
  const listen = async () => {
    const port = await hub.listen();
    assert.notEqual(port, 3210);
    origin = 'http://127.0.0.1:' + port;
    t.diagnostic('Isolated Edge workbench on ' + origin);
  };
  await listen();
  if (output) await mkdir(output, { recursive: true });
  const chat = hub.store.newChat({ title: '插件顶栏验收', workspace: folder, project_bound: true, world_visible: false });
  const defaultOrder = ['latex', 'citation-check', 'focus-timer', 'music'];
  const reordered = ['music', 'latex', 'citation-check', 'focus-timer'];
  const q = JSON.stringify;
  const slot = '[data-plugin-slot="chat-toolbar"]';
  const plugin = id => `${slot} > [data-plugin-id="${id}"]`;
  const button = id => ['latex', 'music'].includes(id) ? plugin(id) : plugin(id) + ' button';
  const domOrder = `[...document.querySelector(${q(slot)}).children].map(node => node.dataset.pluginId)`;
  const menu = '#chat-toolbar-plugin-menu';
  const marker = '.chat-toolbar-drop-marker';
  const popover = '.sp-focus-popover';
  const node = selector => `document.querySelector(${q(selector)})`;
  const visible = selector => `!!${node(selector)}?.getClientRects().length`;
  const isOrder = order => `JSON.stringify(${domOrder}) === ${q(q(order))}`;
  const shot = file => output && first.screenshot(join(output, file + '.png'));
  const arrive = async (browser, order) => {
    await browser.wait('typeof state !== "undefined" && state.loaded && ' + isOrder(order));
    await browser.evaluate(`applyLanguage('zh'); openChat(${q(chat.id)})`);
    await browser.wait(`state.chat?.id === ${q(chat.id)} && ${visible(button('latex'))}`);
  };
  const centre = async (selector, fraction = .5) => first.evaluate(`(() => {
    const { left, top, width, height } = ${node(selector)}.getBoundingClientRect();
    return { x: left + width * ${fraction}, y: top + height / 2 };
  })()`);
  const mouse = (type, point, button = 'left') => first.call('Input.dispatchMouseEvent', {
    type, ...point, button: type === 'mouseMoved' ? 'none' : button,
    buttons: type === 'mouseReleased' ? 0 : button === 'right' ? 2 : 1, clickCount: 1
  });
  const click = async (selector, button) => {
    const point = await centre(selector);
    await mouse('mousePressed', point, button);
    await mouse('mouseReleased', point, button);
  };
  const startDrag = async (from, to, fraction) => {
    const start = await centre(button(from));
    const end = await centre(button(to), fraction);
    await mouse('mousePressed', start);
    await mouse('mouseMoved', end);
    await first.wait(visible(marker));
    return end;
  };
  const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await first.call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };
  const assertSaved = async expected => {
    assert.deepEqual(await first.evaluate("api('/plugins').then(manifest => manifest.toolbarOrder)"), expected);
    assert.deepEqual(hub.store.setting('plugins.chatToolbarOrder'), expected);
  };
  first = await startEdge(join(folder, 'edge'));
  await first.viewport(1440, 900);
  await first.call('Page.navigate', { url: origin });
  await arrive(first, defaultOrder);
  await first.evaluate("StarportTheme.set('sea')");

  await t.test('an approval that defaults to No cannot be submitted with Enter in any provider card',async()=>{
    for(const provider of ['codex','claude','antigravity','codebuddy']){
      const card='[data-approval-id="audit-approval"]';
      try{
        await first.evaluate(`(() => {
          globalThis.approvalDecisions=[];
          const card=StarportApprovals.render({id:'audit-approval',provider:${q(provider)},
            params:{toolName:'写入',defaultToNo:true,expiresAt:Date.now()+35000,availableDecisions:['accept','decline']}},{el,t,answer:value=>approvalDecisions.push(value.decision),onError(){}});
          const probe=document.createElement('input');
          card.prepend(probe);
          card.style.position='fixed';
          document.body.append(card);
          probe.focus();
          card.requestSubmit();
        })()`);
        assert.equal(await first.evaluate(`document.activeElement===${node(card+' input')}`),true);
        await key('Enter','Enter',13);
        assert.deepEqual(await first.evaluate('approvalDecisions'),[]);
        assert.equal(await first.evaluate(`${node(card+' button')}.textContent`),'拒绝');
        assert.equal(await first.evaluate(`${node(card)}.querySelectorAll('button').length`),2);
        assert.match(await first.evaluate(`${node(card+' .approval-deadline')}.textContent`),/秒内批准/);
        await first.click(card+' .primary-button');
        assert.deepEqual(await first.evaluate('approvalDecisions'),['accept']);
      }finally{await first.evaluate(`${node(card)}?.remove()`);}
    }
  });

  await t.test('short press opens the timer and a drag moves the full plugin group without clicking', async () => {
    await click(button('focus-timer'));
    await first.wait(visible(popover));
    await first.escape();
    await first.wait('!' + visible(popover));
    const end = await startDrag('music', 'latex', .25);
    await shot('01-drag');
    assert.deepEqual(await first.evaluate(domOrder), defaultOrder);
    await mouse('mouseReleased', end);
    await first.wait(isOrder(reordered));
    await assertSaved(reordered);
    assert.equal(await first.evaluate('StarportMusic.isOpen()'), false);
    await first.call('Page.reload');
    await arrive(first, reordered);
  });

  await t.test('Escape and leaving the topbar cancel without opening the dragged action', async () => {
    const end = await startDrag('focus-timer', 'music', .25);
    await first.escape();
    await mouse('mouseMoved', await centre(button('focus-timer')));
    await mouse('mouseReleased', await centre(button('focus-timer')));
    assert.equal(await first.evaluate(visible(popover)), false);
    await startDrag('focus-timer', 'music', .25);
    await mouse('mouseMoved', { x: end.x, y: 100 });
    await mouse('mouseMoved', end);
    await mouse('mouseReleased', end);
    assert.equal(await first.evaluate(visible(marker)), false);
    assert.deepEqual(await first.evaluate(domOrder), reordered);
    await assertSaved(reordered);
  });

  await t.test('a touch drag moves both buttons of the same plugin together', async () => {
    await first.evaluate(`(() => {
      const extra = document.createElement('button');
      extra.id = 'toolbar-test-extra';
      extra.className = 'icon-button';
      extra.textContent = '+';
      ${node(plugin('focus-timer'))}.append(extra);
    })()`);
    const point = await centre('#toolbar-test-extra');
    const end = await centre(button('music'), .25);
    const touch = (type, touchPoints) => first.call('Input.dispatchTouchEvent', { type, touchPoints });
    await first.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await touch('touchStart', [point]);
    await touch('touchMove', [end]);
    await first.wait(visible(marker));
    await touch('touchEnd', []);
    const moved = ['focus-timer', 'music', 'latex', 'citation-check'];
    await first.wait(isOrder(moved));
    assert.equal(await first.evaluate(`${node('#toolbar-test-extra')}.closest('[data-plugin-id]').dataset.pluginId`), 'focus-timer');
    await assertSaved(moved);
    await first.call('Emulation.setTouchEmulationEnabled', { enabled: false });
    await first.evaluate(`${node('#toolbar-test-extra')}.remove()`);
    await mouse('mouseReleased', await startDrag('focus-timer', 'citation-check', .75));
    await first.wait(isOrder(reordered));
  });

  await t.test('mouse and keyboard menus use the theme and close on Escape, scroll or an outside press', async () => {
    await click('#notify-toggle', 'right');
    assert.equal(await first.evaluate(visible(menu)), false);
    await first.evaluate("StarportTheme.set('light')");
    await click(button('citation-check'), 'right');
    await first.wait(visible(menu));
    assert.equal(await first.evaluate(node(menu + ' button') + '.textContent'), '停用');
    await shot('02-context-light');
    await first.evaluate("document.dispatchEvent(new Event('scroll'))");
    assert.equal(await first.evaluate(visible(menu)), false);
    await first.evaluate(`${node(button('citation-check'))}.focus(); StarportTheme.set('deep-space')`);
    await key('F10', 'F10', 121, 8);
    await first.wait(visible(menu));
    await shot('03-context-dark');
    await first.escape();
    assert.equal(await first.evaluate(`document.activeElement === ${node(button('citation-check'))}`), true);
    await key('ContextMenu', 'ContextMenu', 93);
    await first.wait(visible(menu));
    await click('#chat-title', 'left');
    assert.equal(await first.evaluate(visible(menu)), false);
  });

  const switchFor = id => `[data-plugin-switch="${id}"]`;
  const checked = (id, value) => `${node(switchFor(id))}?.getAttribute('aria-checked') === '${value}'`;
  await t.test('disabling updates the other window and its open settings; settings restores the saved position', async () => {
    second = await first.newWindow();
    await second.viewport(1440, 900);
    await second.call('Page.navigate', { url: origin });
    await arrive(second, reordered);
    await second.evaluate("StarportSettings.open('plugins')");
    await second.wait(checked('citation-check', true));
    await first.call('Page.bringToFront');
    await click(button('citation-check'), 'right');
    await click(menu + ' button');
    await first.wait(`!${node(plugin('citation-check'))}`);
    await first.wait(`document.querySelector('#toast').textContent.includes('可在设置里重新开启')`);
    await shot('04-disabled');
    await second.wait(`!${node(plugin('citation-check'))} && ${checked('citation-check', false)}`);
    await second.click(switchFor('citation-check'));
    await second.wait(checked('citation-check', true));
    await first.wait(isOrder(reordered));
    await second.evaluate("document.querySelector('#settings-dialog').close()");
    await first.call('Page.bringToFront');
  });

  await t.test('overflow follows the saved order, folds a two-button plugin together and supports disable', async () => {
    const proxy = '#desktop-topbar-menu button';
    await first.evaluate(`(() => {
      const testButton = document.createElement('button');
      testButton.className = 'icon-button';
      testButton.id = 'toolbar-test-extra';
      testButton.textContent = 'Test';
      ${node(plugin('focus-timer'))}.append(testButton);
      document.querySelector('#chat-title').textContent = '长对话标题 '.repeat(35);
    })()`);
    await first.viewport(1024, 768);
    await first.wait(`${node(button('music'))}.hasAttribute('data-toolbar-folded')`);
    await first.click('#desktop-topbar-more');
    const items = await first.evaluate(`[...document.querySelectorAll(${q(proxy)})].map(
      item => item.source.closest('[data-plugin-id]')?.dataset.pluginId).filter(Boolean)`);
    assert.deepEqual(items, [...reordered, 'focus-timer']);
    await key('F10', 'F10', 121, 8);
    await first.wait(visible(menu));
    await first.escape();
    assert.equal(await first.evaluate(visible('#desktop-topbar-menu')), true);
    await click(proxy + '[aria-label="音乐播放器"]', 'right');
    await first.wait(visible(menu));
    await click(menu + ' button');
    await first.wait(`${node(button('music'))}.hidden`);
    assert.equal(await first.evaluate("api('/music/library').then(() => true)"), true);
    await first.viewport(390, 820, true);
    await first.click('#mobile-topbar-more');
    assert.equal(await first.evaluate(visible('#mobile-topbar-menu button:has([data-i18n="音乐播放器"])')), false);
    await first.escape();
  });

  await t.test('an isolated backend restart preserves both order and disabled state', async () => {
    await hub.close();
    hub = startHub();
    await listen();
    await first.viewport(1440, 900);
    await first.call('Page.navigate', { url: origin });
    await arrive(first, reordered);
    await assertSaved(reordered);
    assert.equal(await first.evaluate(node(button('music')) + '.hidden'), true);
    await first.evaluate("StarportSettings.open('plugins')");
    await first.wait(checked('music', false));
    await first.click(switchFor('music'));
    await first.wait(visible(button('music')));
    await assertSaved(reordered);
  });
});
