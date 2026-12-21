import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';

import { edge as chromium, startEdge } from './edge-session.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJxkAAAAASUVORK5CYII=';
const heightKey = 'starport-composer-height';

async function until(check, failure) {
  const end = Date.now() + 9000;
  do {
    if (await check()) return;
    await delay(40);
  } while (Date.now() < end);
  assert.fail(failure);
}

async function openComposer(t) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-composer-ui-'));
  const hub = createHub({
    dataDir: join(dir, 'data'), port: 0, mobilePort: 0,
    registry: { list: async () => [{ ...PROVIDERS.codex, installed: true }], resolve: () => null,
      probe: async () => ({ loggedIn: true }), record() {} }
  });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      await hub.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const origin = 'http://127.0.0.1:' + port;
  browser = await startEdge(join(dir, 'browser'));
  const { call, evaluate, viewport } = browser;
  const load = async () => {
    await call('Page.navigate', { url: origin });
    await until(() => evaluate('document.readyState === "complete" && Boolean(window.StarportComposer)'), 'Workbench did not load');
  };
  await viewport(768, 850);
  await load();
  await browser.wait('!!document.querySelector(".first-theme-dialog[open]")');
  await browser.click('.first-theme-dialog [data-theme-choice="sea"]');
  await browser.wait('!document.querySelector(".first-theme-dialog")');
  return { call, evaluate, viewport, origin, token: hub.token, hub, workspace: dir };
}

const key = code => `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key: '${code}', bubbles: true}))`;
const waitForHeight = (evaluate, height) => until(() => evaluate(`$('#prompt').offsetHeight === ${height}`), 'Expected prompt height ' + height);

for (const missedStart of [false, true])
test('composer keeps an IME preedit across an asynchronous send acknowledgement' + (missedStart ? ' without compositionstart' : ''), {
  skip: !existsSync(chromium), timeout: 45000
}, async t => {
  const { call, evaluate } = await openComposer(t);
  const screenshot = async name => {
    const dir = process.env.STARPORT_IME_SCREENSHOTS;
    if (!dir) return;
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(dir, name + '.png'), Buffer.from(data, 'base64'));
  };
  await evaluate(`(() => {
    const prompt = $('#prompt');
    prompt.value = 'sent ';
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    window.originalPrompt = prompt;
  })()`);
  const compose = text => call('Input.imeSetComposition', {
    text, selectionStart: text.length, selectionEnd: text.length
  });
  if (missedStart) await evaluate("window.addEventListener('compositionstart', e => e.stopImmediatePropagation(), {capture:true, once:true})");
  await compose('ni');
  assert.equal(await evaluate("$('#prompt').value"), 'sent ni');
  await evaluate("clearSentDraft(draftKey(), 'sent '); restoreDraft()");
  await screenshot('preedit');
  assert.deepEqual(await evaluate(`[
    $('#prompt').value, document.activeElement === originalPrompt, localStorage.getItem(draftKey())
  ]`), ['sent ni', true, 'sent ']);
  await compose('nihao');
  await call('Input.insertText', { text: '你好' });
  await until(() => evaluate("$('#prompt').value === '你好' && localStorage.getItem(draftKey()) === '你好'"),
    'The committed text should stay in the draft after removing the sent prefix');
  await screenshot('committed');
});

const grow = (evaluate, lines = 24) => evaluate(String.raw`(() => {
  const input = $('#prompt');
  input.value = 'A line of a long draft\n'.repeat(${lines});
  input.dispatchEvent(new Event('input', { bubbles: true }));
})()`);

test('composer grows with text and keeps a single compact attachment strip', {
  skip: !existsSync(chromium), timeout: 55000
}, async t => {
  const { call, evaluate, viewport, origin, token } = await openComposer(t);
  const saved = () => evaluate(`localStorage.getItem('${heightKey}')`);
  const sendDraft = () => evaluate(`(() => {
    const input = $('#prompt');
    const before = input.offsetHeight;
    clearSentDraft(draftKey(), input.value);
    return [input.value, input.offsetHeight, before, getComputedStyle(input).transitionDuration];
  })()`);
  const point = () => evaluate(`(() => {
    const rect = $('#composer').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + 1 };
  })()`);
  const mouse = (type, point, extra) => call('Input.dispatchMouseEvent', { type, ...point, ...extra });

  await t.test('input controls stay in the form and the toolbar remains on one row below it', async () => {
    for (const width of [1200, 950, 650, 510, 390]) {
      await viewport(width, 850, width <= 650);
      assert.ok(await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'));
      assert.deepEqual(await evaluate(`(() => {
        const form = $('#composer'), bar = $('#composer-toolbar');
        const toolbar = [...bar.querySelectorAll('button')].filter(node => node.offsetWidth);
        const bounds = bar.getBoundingClientRect();
        return [
          ['#add-context', '#prompt', '#send'].every(id => form.contains($(id))),
          ['#composer-provider', '#composer-permission', '#room-composer-tools',
           '#composer-snippets', '#context-indicator'].every(id => bar.contains($(id)) && !form.contains($(id))),
          !document.querySelector('.room-composer-avatars, .composer-shortcut-hint, #workspace-tools-button, #workspace-button'),
          new Set(toolbar.map(node => node.getBoundingClientRect().top)).size <= 2 && bounds.top >= form.getBoundingClientRect().bottom - 1,
          toolbar.every(node => node.getBoundingClientRect().right <= bounds.right + 1
            && node.getBoundingClientRect().left >= bounds.left - 1)
        ];
      })()`), [true, true, true, true, true], 'at width ' + width);
    }
    await viewport(768, 850);
  });

  await t.test('one CJK character at the wrap boundary toggles scroll only if the content exceeds the cap', async () => {
    const stable = expression => until(() => evaluate(expression), 'Input geometry did not settle');
    const check = async (limit, linesBeforeLast) => {
      const text = await evaluate(String.raw`(() => {
        const probe = $('.composer-measure');
        const body = '中\n'.repeat(${linesBeforeLast});
        StarportComposer.resizePrompt();
        probe.style.width = $('#prompt').getBoundingClientRect().width + 'px';
        for (let count = 1; count < 300; count++) {
          probe.value = body + '硬'.repeat(count);
          if (probe.scrollHeight > ${limit}) return body + '硬'.repeat(count - 1);
        }
        throw Error('No wrap boundary in the measurement probe');
      })()`);
      const enter = value => evaluate(`(() => {
        const prompt = $('#prompt');
        prompt.value = ${JSON.stringify(value)};
        prompt.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      const heightAndOverflow = (height, overflow) => `(() => {
        const prompt = $('#prompt');
        return !prompt.getAnimations().length && prompt.offsetHeight ${height}
          && getComputedStyle(prompt).overflowY === '${overflow}';
      })()`;
      const fits = heightAndOverflow('< ' + limit, 'hidden');
      const exceeds = heightAndOverflow('=== ' + limit, 'auto');
      await enter(text);
      await stable(fits);
      const width = await evaluate("$('#prompt').getBoundingClientRect().width");
      await enter(text + '硬');
      await stable(exceeds);
      assert.equal(await evaluate("$('#prompt').getBoundingClientRect().width"), width);
      assert.ok(await evaluate("$('#prompt').scrollHeight > $('#prompt').clientHeight"));
      await enter(text);
      await stable(fits);
      await delay(300);
      assert.equal(await evaluate(fits), true);
      await enter('');
      await stable(heightAndOverflow('>= 30', 'hidden'));
    };
    await check(200, 6);
    await viewport(390, 844, true);
    await stable('matchMedia("(max-width: 650px)").matches');
    assert.equal(await evaluate("getComputedStyle($('#prompt')).fontSize"), '16px');
    assert.equal(await evaluate("getComputedStyle($('.composer-measure')).lineHeight"), '24px');
    await check(160, 5);
    await viewport(768, 850);
  });

  await t.test('text grows to the viewport limit and sending restores the minimum height', async () => {
    // Exercise both the animated and instant reset, independent of the Windows session.
    const motion = value => call('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }]
    });
    await motion('no-preference');
    await waitForHeight(evaluate, 30);
    await evaluate(`$('#prompt').value = 'One line'; $('#prompt').dispatchEvent(new Event('input', { bubbles: true }));`);
    assert.equal(await evaluate("$('#prompt').style.height"), '30px');
    await grow(evaluate, 2);
    await until(() => evaluate(`(() => {
      const prompt = $('#prompt');
      return !prompt.getAnimations().length && prompt.offsetHeight > 30 && prompt.offsetHeight < 200
        && getComputedStyle(prompt).overflowY === 'hidden';
    })()`), 'A multiline draft should grow without scrolling');
    await grow(evaluate);
    await waitForHeight(evaluate, 200);
    assert.equal(await evaluate('getComputedStyle($("#prompt")).overflowY'), 'auto');
    assert.deepEqual(await sendDraft(), ['', 200, 200, '0.2s']);
    await waitForHeight(evaluate, 30);
    await motion('reduce');
    await grow(evaluate);
    await waitForHeight(evaluate, 200);
    assert.deepEqual(await sendDraft(), ['', 30, 200, '0s']);
    await motion('no-preference');
    await viewport(768, 560);
    await grow(evaluate);
    await waitForHeight(evaluate, Math.round(560 * 0.28));
    await viewport(768, 400);
    await until(() => evaluate(`(() => {
      const box = $('.composer-region').getBoundingClientRect();
      return $('#prompt').offsetHeight <= 112 && box.top >= $('.topbar').getBoundingClientRect().bottom + 23
        && box.bottom <= innerHeight + 1;
    })()`), 'A short viewport should still leave room above the composer');
    await sendDraft();
    await viewport(768, 850);
    await waitForHeight(evaluate, 30);
  });

  await t.test('the top edge has no handle and mouse or touch dragging leaves the input height unchanged', async () => {
    const assertCompact = async height => {
      assert.deepEqual(await evaluate(`[
        $('#prompt').offsetHeight, $('#composer').classList.contains('is-resizing')
      ]`), [height, false]);
      assert.equal(await saved(), null);
    };
    const assertNoHandle = async ({ x, y }) => {
      assert.equal(await evaluate("$('#composer-resize') === null"), true);
      assert.deepEqual(await evaluate(`[-4, 0, 4].map(delta =>
        getComputedStyle(document.elementFromPoint(${x}, ${y} + delta)).cursor === 'ns-resize'
      )`), [false, false, false]);
    };
    const start = await point();
    await assertCompact(30);
    await assertNoHandle(start);
    await mouse('mouseMoved', start, { button: 'none' });
    await mouse('mousePressed', start, { button: 'left', buttons: 1, clickCount: 1 });
    await assertCompact(30);
    const moved = { ...start, y: start.y - 90 };
    await mouse('mouseMoved', moved, { button: 'left', buttons: 1 });
    await assertCompact(30);
    await mouse('mouseReleased', moved, { button: 'left', clickCount: 1 });
    await assertCompact(30);

    await viewport(390, 844, true);
    await call('Emulation.setTouchEmulationEnabled', { enabled: true });
    await until(() => evaluate('matchMedia("(hover: none), (pointer: coarse)").matches && !$("#prompt").getAnimations().length'), 'Touch viewport did not settle');
    // The empty new-chat hint can wrap. Measure dragging with a one-line draft.
    await evaluate("$('#prompt').value = 'Hi'; $('#prompt').dispatchEvent(new Event('input', { bubbles: true }))");
    await waitForHeight(evaluate, 32);
    const touch = (type, touchPoints) => call('Input.dispatchTouchEvent', { type, touchPoints });
    const startTouch = await point();
    await assertNoHandle(startTouch);
    await touch('touchStart', [startTouch]);
    await assertCompact(32);
    await touch('touchMove', [{ ...startTouch, y: startTouch.y - 20 }]);
    await touch('touchMove', [{ ...startTouch, y: startTouch.y - 45 }]);
    await assertCompact(32);
    await touch('touchEnd', []);
    await assertCompact(32);
    await grow(evaluate);
    await waitForHeight(evaluate, 160);
    assert.equal(await evaluate('getComputedStyle($("#prompt")).overflowY'), 'auto');
    await grow(evaluate, 0);
    await until(() => evaluate(`(() => {
      const field = $('#prompt');
      return !field.getAnimations().length && field.offsetHeight >= 32 && field.offsetHeight < 160
        && field.scrollHeight <= field.clientHeight + 1;
    })()`), 'The empty prompt fits its placeholder after shrinking');
    await call('Emulation.setTouchEmulationEnabled', { enabled: false });
    await viewport(768, 850);
  });

  await t.test('reloading clears the old manual height and starts at 30 px', async () => {
    const previousPage = await evaluate(`localStorage.setItem('${heightKey}', '240'); performance.timeOrigin`);
    assert.equal(await saved(), '240');
    await call('Page.reload');
    await until(() => evaluate(`performance.timeOrigin !== ${previousPage}
      && document.readyState === 'complete' && Boolean(window.StarportComposer)`), 'Workbench did not reload');
    assert.equal(await evaluate("$('#prompt').offsetHeight"), 30);
    assert.equal(await saved(), null);
  });

  await t.test('images stay on one row in every theme and browse as a gallery', async () => {
    const rows = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
      const response = await fetch(origin + '/api/attachments', {
        method: 'POST', headers: { 'X-Hub-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'photo-' + i + '.png', data: png })
      });
      assert.equal(response.status, 201);
      return response.json();
    }));
    const attachments = '#composer-attachments';
    const strip = '$(".composer-attachment-strip")';
    const height = () => evaluate(`$('${attachments}').offsetHeight`);
    assert.equal(await height(), 0);
    for (const row of rows.slice(0, 3)) await evaluate(`StarportComposer.attach(${JSON.stringify(row)})`);
    assert.equal(await height(), 104);
    assert.equal(await evaluate('Boolean($(".composer-attachment-count"))'), false);
    for (const row of rows.slice(3)) await evaluate(`StarportComposer.attach(${JSON.stringify(row)})`);
    for (const [id, kind] of [['folder', 'folder'], ['page', 'web'], ['pdf', 'file'], ['text', 'file']]) {
      await evaluate(`StarportComposer.attach(${JSON.stringify({ id, kind, size: 300, name: 'a long filename for ' + id })})`);
    }
    for (const theme of ['sea', 'port', 'deep-space']) {
      await evaluate(`StarportTheme.set('${theme}')`);
      assert.equal(await height(), 104);
      const heights = await evaluate(`Array.from($('${attachments}').querySelectorAll('.attachment-chip'), node => node.offsetHeight)`);
      assert.deepEqual(heights, Array(16).fill(80));
      const tops = await evaluate(`new Set(Array.from(${strip}.children, node => node.offsetTop)).size`);
      assert.equal(tops, 1);
      assert.ok(await evaluate(`${strip}.scrollWidth > ${strip}.clientWidth && getComputedStyle(${strip}).scrollbarWidth === 'thin'`));
    }
    assert.equal(await evaluate('$(".composer-attachment-count").textContent'), '16');
    assert.equal(await evaluate('$(".is-image .attachment-open").textContent'), '');
    assert.match(await evaluate('$(".is-image .attachment-open").title'), /photo-0\.png · \d+ B$/);
    assert.ok(await evaluate('Boolean($(".is-image .attachment-open").oncontextmenu)'));
    await until(() => evaluate(`${strip}.dataset.fadeEnd === "true"`), 'Right edge should fade');
    const box = await evaluate(`(() => { const rect = ${strip}.getBoundingClientRect(); return {x: rect.x+100, y: rect.y+30}; })()`);
    await mouse('mouseMoved', box);
    await until(() => evaluate(`(() => {
      const remove = ${strip}.querySelector('.is-image:hover .attachment-remove');
      if (!remove || getComputedStyle(remove).opacity !== '1') return false;
      const r = remove.getBoundingClientRect(), stripTop = ${strip}.getBoundingClientRect().top;
      return r.top >= stripTop && remove.contains(document.elementFromPoint(r.left+r.width/2, r.top+2));
    })()`), 'Hovered image removal button remains visible and hittable at its upper edge');
    await mouse('mouseWheel', box, { deltaX: 0, deltaY: 160 });
    await until(() => evaluate(`${strip}.scrollLeft > 20 && ${strip}.dataset.fadeStart === "true"`), 'Wheel did not scroll the strip');
    await evaluate(`${strip}.scrollLeft = ${strip}.scrollWidth`);
    await until(() => evaluate(`${strip}.dataset.fadeEnd === "false"`), 'Last attachment should be clear');
    assert.ok(await evaluate(`${strip}.getBoundingClientRect().right <= $('.composer-attachment-tools').getBoundingClientRect().left`));

    const dialog = '$("#attachment-dialog")';
    await evaluate('document.querySelectorAll(".is-image .attachment-open")[1].click()');
    assert.equal(await evaluate(`${dialog}.open`), true);
    assert.equal(await evaluate('$(".attachment-gallery-count").textContent'), '2 / 12');
    await evaluate(key('ArrowRight'));
    assert.equal(await evaluate('$(".attachment-gallery-count").textContent'), '3 / 12');
    assert.ok(await evaluate('$(".attachment-dialog .attachment-preview").src.includes(' + JSON.stringify(rows[2].id) + ')'));
    await evaluate('$(".attachment-gallery-nav button").click()');
    assert.equal(await evaluate('$(".attachment-gallery-count").textContent'), '2 / 12');
    await evaluate(`${dialog}.close()`);
    await evaluate(`$('#attachment-dialog').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}))`);
    assert.equal(await evaluate('$(".attachment-gallery-count").textContent'), '2 / 12');
    const sentCard = await evaluate(`StarportComposer.attachmentList([${JSON.stringify(rows[0])}]).querySelector('.attachment-name').textContent`);
    assert.equal(sentCard, 'photo-0.png');

    await viewport(390, 844, true);
    await call('Emulation.setTouchEmulationEnabled', { enabled: true });
    assert.equal(await height(), 104);
    await until(() => evaluate('Number(getComputedStyle($(".is-image .attachment-remove")).opacity) > 0'), 'Touch remove control should be visible');
    await evaluate('$(".composer-attachment-count").click()');
    assert.equal(await evaluate('getComputedStyle($("#composer-clear-attachments")).visibility'), 'visible');
    await evaluate('$("#composer-clear-attachments").click()');
    assert.equal(await height(), 0);
    assert.deepEqual(await evaluate('StarportComposer.ids()'), []);
  });
});

test('ungrouped chats have no mention routes, and running chats can open project instructions', {
  skip: !existsSync(chromium), timeout: 30000
}, async t => {
  const { call, evaluate, viewport, hub, workspace } = await openComposer(t);
  const chat = hub.store.newChat({ project_bound:1, world_visible:0, workspace, provider:'codex' });
  await viewport(1280, 800);
  await evaluate('refreshList()');
  await evaluate(`openChat(${JSON.stringify(chat.id)})`);
  await evaluate("StarportWorkflows.load()");
  const result = await evaluate(`(() => {
    const input = $('#prompt');
    input.focus();
    const type = text => { input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
    type('@');
    const popup = !!$('#mention-picker');
    const person = StarportAgentsRoom.currentRoom().members[0];
    type('@' + (person?.name || 'Gemini') + ' next');
    return { popup, mode: StarportAgentsRoom.composerMode(), dispatch: StarportAgentsRoom.routeSend() };
  })()`);
  assert.deepEqual(result, { popup: false, mode: 'chat', dispatch: false });
  await evaluate("$('#prompt').value = 'Line one\\nLine two\\nLine three'; $('#prompt').dispatchEvent(new Event('input', {bubbles:true}))");
  await until(() => evaluate("!$('#prompt').getAnimations().length"), 'Input resize did not settle');
  assert.ok(await evaluate("Math.abs($('#prompt').getBoundingClientRect().bottom - $('#add-context').getBoundingClientRect().bottom) < 2"));
  const shot = async name => {
    const directory = process.env.STARPORT_SCREENSHOT_DIR;
    if (!directory) return;
    await mkdir(directory, { recursive: true });
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(directory, name + '.png'), Buffer.from(data, 'base64'));
  };
  await shot('desktop-composer-first-line');
  const project = hub.store.workbench.create({name:'Composer instructions', workspace});
  hub.store.workbench.moveChat(chat.id, project.id);
  await evaluate('refresh()');
  await evaluate("state.run = {takesAttachments:false}; $('#add-context').click()");
  assert.ok(await evaluate("!$('#add-project-instructions') && $('#add-files').disabled"));
  await shot('running-add-menu');
  await evaluate(`$('#add-context').click();
    $('.group-heading[data-group-id="${project.id}"] [aria-haspopup=menu]').click();
    [...$('#chat-actions-menu').querySelectorAll('button')].find(button => button.textContent === t('项目记忆')).click();
    $('#project-rules summary').click()`);
  await until(() => evaluate("$('#memory-dialog').open && $('#project-rules').open && !!$('#project-rules-content')"),
    'Project instructions did not open during the run');
});

test('LaTeX settings hide the desktop and mobile entries and suspend and restore the dock without reloading', {
  skip: !existsSync(chromium), timeout: 45000
}, async t => {
  const { evaluate, viewport, hub, workspace } = await openComposer(t);
  const project = hub.store.workbench.create({name:'LaTeX work', workspace});
  const chat = hub.store.newChat({ project_id:project.id, project_bound:1, world_visible:0, workspace, provider:'codex' });
  const check = (expression, failure) => until(() => evaluate(expression), failure);
  await evaluate('refreshList()');
  await evaluate(`openChat(${JSON.stringify(chat.id)})`);
  assert.ok(await evaluate("currentProject() && !$('#composer-mode').textContent.includes(currentProject().name)"));
  await evaluate(`$('.group-heading[data-group-id="${project.id}"] [aria-haspopup=menu]').click();
    [...$('#chat-actions-menu').querySelectorAll('button')].find(button => button.textContent === t('项目记忆')).click();
    $('#project-rules summary').click()`);
  await check("$('#memory-dialog').open && $('#project-rules').open && !!$('#project-rules-content')",
    'Project instructions open from the project menu');
  await evaluate("$('#memory-dialog').close()");
  await check('!$("#latex-toggle").hidden', 'The default-enabled editor should appear');
  await evaluate('$("#latex-toggle").click()');
  await check('!$("#latex-dock").hidden && $("#latex-frame").contentDocument.querySelector("#setup")?.textContent',
    'The docked editor should load the project picker');
  await viewport(390, 844, true);
  const menuItem = '[...$("#mobile-topbar-menu").children].find(node => node.querySelector("[data-i18n=\\"LaTeX 编辑器\\"]"))';
  await check(`!${menuItem}.hidden`, 'The mobile menu should mirror the editor entry');

  await evaluate('StarportSettings.open("plugins")');
  const toggle = '$("[data-plugin-switch=latex]")';
  await check(`${toggle}?.getAttribute("aria-checked") === "true" && !${toggle}.disabled`,
    'The official plugin should be enabled in Settings');
  await evaluate(`${toggle}.click()`);
  await check(`$("#latex-toggle").hidden && ${menuItem}.hidden && $("#latex-dock").hidden`,
    'Disabling the plugin should hide every text-workbench entry');
  await evaluate(`(() => {
    const frame = Object.assign(document.createElement('iframe'), { id: 'direct-latex', src: '/latex' });
    document.body.append(frame);
  })()`);
  await check('$("#latex-frame").contentDocument.body.classList.contains("plugin-disabled")',
    'The editor that was already open should suspend');
  await check(`(() => {
    const page = $('#direct-latex').contentDocument;
    return page.body?.classList.contains('plugin-disabled') &&
      page.querySelector('#plugin-disabled-title')?.textContent === 'The LaTeX editor is disabled';
  })()`, 'A direct visit should show the translated disabled notice');

  const frame = await evaluate("$('#latex-frame').src");
  await check(`${toggle}?.getAttribute("aria-checked") === "false" && !${toggle}.disabled`,
    'The plugin switch should reflect the completed disable');
  await evaluate(`${toggle}.click()`);
  await check(`!$("#latex-toggle").hidden && !${menuItem}.hidden && !$("#latex-dock").hidden`,
    'Reenabling the plugin should immediately restore the dock and menu entries');
  await check('!$("#latex-frame").contentDocument.body.classList.contains("plugin-disabled")',
    'The existing editor should resume when enabled');
  assert.equal(await evaluate("$('#latex-frame').src"), frame);
});
