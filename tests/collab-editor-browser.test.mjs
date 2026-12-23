import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

async function editorFixture(t) {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-collab-editor-'));
  const output = process.env.STARPORT_COLLAB_EDITOR_SCREENSHOTS;
  const registry = {
    list: async () => Object.values(PROVIDERS).map(provider => ({ ...provider, installed: false, loggedIn: false })),
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: false }),
    record() {}
  };
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(sandbox, 'data'), registry,
    seedBuiltinWorkbenchCompanions: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  if (output) await mkdir(output, { recursive: true });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const origin = 'http://127.0.0.1:' + port;
  browser = await startEdge(join(sandbox, 'profile'));
  return { sandbox, output, hub, origin, browser };
}

test('Edge steps from inherited collaboration limits and clears overrides', {
  skip: !existsSync(edge), timeout: 60000
}, async t => {
  const { sandbox, output, hub, origin, browser } = await editorFixture(t);
  const { call, evaluate, wait, viewport, screenshot } = browser;
  const { store, workflows } = hub;
  const q = JSON.stringify;
  const dialog = '#agent-desk-dialog[open]';
  const field = label => `[...document.querySelectorAll('${dialog} .collab-policy-grid label')]
    .find(node => node.firstElementChild?.textContent === ${q(label)}).querySelector('input')`;
  const calls = field('调用上限');
  const parallel = field('并发上限');
  const depth = field('连线委派深度');
  const inheritedSelfDepth = `document.querySelector('${dialog} [data-role-id="builder"] .collab-self-call-depth input')`;
  const button = (scope, label) => `[...document.querySelectorAll(${q(scope + ' button')})]
    .find(node => node.textContent.trim() === ${q(label)})`;
  const openRules = () => evaluate(button('.collab-sidebar-seats', '规则 ⚙') + '.click()');
  const clickAt = async (control, onStepper = false) => {
    const { x, y, width, height, right, padding } = await evaluate(`(() => {
      const node = ${control};
      return { ...node.getBoundingClientRect().toJSON(), padding: parseFloat(getComputedStyle(node).paddingRight) };
    })()`);
    const point = onStepper ? { x: right - padding - 8, y: y + height / 2 - 5 } : { x: x + width / 2, y: y + height / 2 };
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  };
  const key = async (control, name, windowsVirtualKeyCode) => {
    await evaluate(control + '.focus()');
    for (const type of ['keyDown', 'keyUp']) {
      await call('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode });
    }
  };
  const wheel = async (control, focused) => {
    const { x, y } = await evaluate(`(() => {
      const input = ${control};
      if (${focused}) input.focus();
      else input.blur();
      input.addEventListener('wheel', () => { input.dataset.wheelStart = input.value; }, { once: true });
      const rect = input.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: -100 });
    await wait(control + '.dataset.wheelStart !== undefined');
    return evaluate(control + '.dataset.wheelStart');
  };
  const save = async () => {
    await evaluate(button(dialog, '保存') + '.click()');
    await wait('!document.querySelector(' + q(dialog) + ')');
  };

  await viewport(1440, 960);
  await Promise.all([
    once(browser.listeners, 'Page.loadEventFired', { signal: AbortSignal.timeout(15000) }),
    call('Page.navigate', { url: origin })
  ]);
  await wait('globalThis.StarportWorkflows?.status === "ready" && typeof applyLanguage === "function"');
  await evaluate('applyLanguage("zh")');
  await wait('!!document.querySelector(".first-theme-dialog[open]")');
  await evaluate('document.querySelector(\'.first-theme-dialog[open] [data-theme-choice="deep-space"]\').click()');
  await wait('!document.querySelector(".first-theme-dialog[open]")');
  const chat = store.newChat({ title: '规则步进测试', workspace: sandbox, project_bound: true, world_visible: false });
  const template = workflows.collaborationStore.requireTemplate('builtin_all_hands');
  workflows.collaborationStore.update(template.id, { policy: { ...template.policy, maxCalls: 12, selfCallDepth: { builder: 2 } } });
  const mount = workflows.saveCollabMount(chat.id, { collabId: 'builtin_all_hands' });
  const overrides = () => workflows.collaborationStore.mount(chat.id, mount.id).overrides;
  await evaluate('openChat(' + q(chat.id) + ')');
  await wait('state.chat?.id === ' + q(chat.id));
  await evaluate('StarportWorkflows.load()');
  await evaluate('StarportAgentsRoom.showCollab("builtin_all_hands")');
  await wait('!!(' + button('.collab-sidebar-seats', '规则 ⚙') + ')');
  await openRules();
  assert.deepEqual(await evaluate(`[${calls}.value, ${calls}.placeholder, ${parallel}.type, ${parallel}.max]`), ['', '12', 'number', '']);
  await clickAt(calls);
  await wait(calls + '.value === ""');
  const huge = '1' + '0'.repeat(349);
  const attemptPaste = (control, disabled) => evaluate(`(() => {
    const input = ${control};
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ${q(huge)});
    input.disabled = ${disabled};
    try {
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }));
      input.dispatchEvent(new InputEvent('beforeinput', { data: ${q(huge)}, inputType: 'insertFromPaste', cancelable: true }));
      const state = [input.type, input.value];
      input.value = '7';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.value = state[1];
      return state;
    } finally { input.disabled = false; }
  })()`);
  assert.equal(await evaluate(inheritedSelfDepth + '.readOnly'), true);
  assert.deepEqual(await attemptPaste(inheritedSelfDepth, false), ['number', '2']);
  assert.deepEqual(await attemptPaste(calls, true), ['number', '']);
  await save();
  assert.deepEqual(overrides(), {});

  await openRules();
  assert.equal(await wheel(calls, false), '');
  await evaluate('delete ' + calls + '.dataset.wheelStart');
  assert.equal(await wheel(calls, true), '12');
  // Chromium builds without native wheel stepping must restore the empty inherited field.
  await wait(`['', '13'].includes(${calls}.value)`);
  t.diagnostic(await evaluate(calls + '.value') === '13' ?
    'Native wheel stepping advanced the inherited limit to 13.' :
    'This Chromium build did not step on wheel input. The seeded value was restored.');
  await evaluate(calls + '.select()');
  await key(calls, 'Backspace', 8);
  await key(calls, 'ArrowDown', 40);
  assert.equal(await evaluate(calls + '.value'), '11');
  await evaluate(calls + '.select()');
  await key(calls, 'Backspace', 8);
  await clickAt(calls, true);
  assert.equal(await evaluate(calls + '.value'), '13');
  if (output) {
    const path = join(output, 'inherited-calls-12-to-13.png');
    await screenshot(path);
    t.diagnostic(path);
  }
  await key(parallel, 'ArrowUp', 38);
  assert.equal(await evaluate(parallel + '.value'), '5');
  if (output) {
    const path = join(output, 'inherited-parallel-4-to-5.png');
    await screenshot(path);
    t.diagnostic(path);
  }
  await key(depth, 'ArrowDown', 40);
  assert.equal(await evaluate(depth + '.value'), '1');
  await save();
  assert.deepEqual(overrides(), { maxCalls: 13, maxParallel: 5, maxDepth: 1 });

  await openRules();
  for (const control of [calls, parallel, depth]) {
    await evaluate(control + '.select()');
    await key(control, 'Backspace', 8);
  }
  await save();
  assert.deepEqual(overrides(), {});

  await openRules();
  const enter = async raw => {
    await evaluate(calls + '.select()');
    await call('Input.insertText', { text: raw });
  };
  for (const invalid of ['0', '-1', '1.5', '1e2']) {
    await enter(invalid);
    assert.equal(await evaluate(calls + '.checkValidity()'), false);
  }
  await enter('00017');
  assert.equal(await evaluate(calls + '.checkValidity()'), true);
  await save();
  assert.deepEqual(overrides(), { maxCalls: 17 });
  await openRules();
  await enter(huge);
  assert.equal(await evaluate(calls + '.value'), huge);
  await key(calls, 'ArrowUp', 38);
  assert.equal(await evaluate(calls + '.value'), String(BigInt(huge) + 1n));
  await clickAt(`(${calls}).parentElement.querySelector('.collab-exact-step-up')`);
  assert.equal(await evaluate(calls + '.value'), String(BigInt(huge) + 2n));
  await save();
  assert.deepEqual(overrides(), { maxCalls: String(BigInt(huge) + 2n) });
  await openRules();
  assert.equal(await evaluate(calls + '.value'), String(BigInt(huge) + 2n));
});

test('Edge edits, creates and restores collaboration templates across themes and input modes', {
  skip: !existsSync(edge), timeout: 120000
}, async t => {
  const { sandbox, output, hub, origin, browser } = await editorFixture(t);
  const templates = async () => {
    const res = await fetch(origin + '/api/workflows/state?surface=workbench', { headers: { 'X-Hub-Token': hub.token } });
    assert.ok(res.ok);
    return (await res.json()).collaborations;
  };
  const baseline = (await templates()).find(template => template.engine === 'orchestrate');
  assert.ok(baseline?.builtin);
  const { call, evaluate, wait, viewport, screenshot } = browser;
  const q = JSON.stringify;
  const dialog = '#agent-desk-dialog[open]';
  const editor = dialog + '.collab-editor-dialog';
  const role = editor + ' .collab-role-editor';
  const actions = role + ' .collab-role-actions';
  const rolesSection = editor + ' .collab-edit-roles';
  const link = editor + ' .collab-link-edit';
  const body = editor + ' .room-dialog-body';
  const query = selector => 'document.querySelector(' + q(selector) + ')';
  const all = selector => '[...document.querySelectorAll(' + q(selector) + ')]';
  const textButton = (scope, text) => all(scope + ' button') + '.find(node => node.textContent.trim() === ' + q(text) + ')';
  const click = expression => evaluate(expression + '.click()');
  const count = selector => evaluate(all(selector) + '.length');
  const scroll = selector => evaluate(query(selector) + '.scrollIntoView({ block: "start" })');
  const hover = async selector => {
    const { x, y, width, height } = await evaluate(query(selector) + '.getBoundingClientRect().toJSON()');
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + width / 2, y: y + height / 2 });
  };
  const opacity = selector => 'getComputedStyle(' + query(selector) + ').opacity';
  const picture = async (name, at) => {
    if (!output) return;
    if (at) await scroll(at);
    else await evaluate(query(body) + '.scrollTop = 0');
    const path = join(output, name + '.png');
    await screenshot(path);
    t.diagnostic(path);
  };
  const setField = (scope, label, value) => evaluate(`(() => {
    const field = ${all(scope + ' label')}.find(node => node.firstElementChild?.textContent === ${q(label)});
    const control = field.querySelector('input, select, textarea');
    if (control.type === 'checkbox') control.checked = ${q(value)};
    else control.value = ${q(value)};
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const openLibrary = () => evaluate('StarportWorkflows.openCollabLibrary()');
  const openEdit = async name => {
    await openLibrary();
    const card = all(dialog + ' .wf-library-card') + '.find(card => card.querySelector(".wf-library-heading strong").textContent === ' + q(name) + ')';
    await click('[...' + card + '.querySelectorAll("button")].find(button => button.textContent === "编辑")');
    await wait(query(editor) + '?.querySelector("h2").textContent === "编辑协作模板"');
  };
  const assertFits = async () => {
    assert.ok(await evaluate(`(() => {
      const dialog = ${query(editor)};
      const rect = dialog.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth &&
        [dialog, ...dialog.querySelectorAll('.room-dialog-body, .room-field-grid, .collab-role-editor, .collab-link-edit')]
          .every(node => node.scrollWidth <= node.clientWidth + 1);
    })()`), 'the dialog and its grids fit the viewport');
  };
  const setTheme = theme => evaluate('StarportTheme.set(' + q(theme) + ')');

  await viewport(1440, 960);
  await Promise.all([
    once(browser.listeners, 'Page.loadEventFired', { signal: AbortSignal.timeout(15000) }),
    call('Page.navigate', { url: origin })
  ]);
  await wait('globalThis.StarportWorkflows?.status === "ready" && typeof applyLanguage === "function"');
  await evaluate('applyLanguage("zh")');
  const firstTheme = '.first-theme-dialog[open]';
  await wait('!!' + query(firstTheme));
  await click(query(firstTheme + ' [data-theme-choice="sea"]'));
  await wait('!' + query(firstTheme));
  await setTheme('sea');
  await openEdit(baseline.name);
  await setField(editor, '名称', '临时改名');
  await click(textButton(editor, '保存'));
  await wait('!' + query(editor));
  assert.equal((await templates()).find(item => item.id === baseline.id).customized, true);
  await openEdit('临时改名');
  assert.equal(await count(editor + ' .eyebrow'), 0);
  assert.equal(await evaluate(query(editor + ' details') + '.open'), false);
  assert.equal(await count(editor + ' .primary-button'), 1);
  await scroll(rolesSection);
  await hover(editor + ' .dialog-heading');
  await wait(opacity(actions) + ' === "0"');
  assert.ok(await evaluate(`(() => {
    const head = ${query(role + ' .collab-row-head')};
    const gap = parseFloat(getComputedStyle(head).columnGap);
    const id = head.querySelector('.sp-mono').getBoundingClientRect();
    const required = head.querySelector('.room-check').getBoundingClientRect();
    const controls = head.querySelector('.collab-role-actions').getBoundingClientRect();
    return Math.abs(required.left - id.right - gap) < 1 &&
      Math.abs(controls.right - head.getBoundingClientRect().right) < 1;
  })()`), 'the required checkbox sits beside the role ID and the actions stay at the far edge');
  await hover(role + ' .collab-row-head');
  await wait(opacity(actions) + ' === "1"');
  await picture('02b-sea-hover-reset', rolesSection);
  await hover(editor + ' .dialog-heading');
  const resetConfirmation = query(dialog + ' h2') + '?.textContent === "恢复内置协作模板？"';
  await click(textButton(editor, '恢复默认'));
  await wait(resetConfirmation);
  await click(textButton(dialog, '取消'));
  await wait('!!' + query(editor));
  await click(textButton(editor, '恢复默认'));
  await wait(resetConfirmation);
  await click(textButton(dialog, '恢复默认'));
  await wait(`(() => {
    const restored = StarportWorkflows.collaboration(${q(baseline.id)});
    const modal = ${query(dialog)};
    return restored?.customized === false && restored.name === ${q(baseline.name)} &&
      (!modal || modal.querySelector('h2')?.textContent === '协作模板');
  })()`, 'the template library reflects the restored default');
  const restored = (await templates()).find(item => item.id === baseline.id);
  assert.equal(restored.customized, false);
  assert.equal(restored.name, baseline.name);

  await openEdit(baseline.name);
  for (const [theme, file] of [['sea', '01-sea-top'], ['port', '04-port-top'], ['deep-space', '05-deep-space-top']]) {
    await setTheme(theme);
    await assertFits();
    const readTheme = () => evaluate(`(() => {
      const dialog = ${query(editor)};
      const input = dialog.querySelector('.collab-editor-basics input');
      const save = dialog.querySelector('.primary-button');
      const probe = document.createElement('span');
      const matchesToken = (node, property, token) => {
        probe.style[property] = 'var(--' + token + ')';
        return getComputedStyle(node)[property] === getComputedStyle(probe)[property];
      };
      dialog.append(probe);
      const checks = {
        type: input.getAttribute('type') === 'text',
        inputBackground: matchesToken(input, 'backgroundColor', 'surface-control'),
        inputBorder: matchesToken(input, 'borderTopColor', 'border-hairline'),
        saveBackground: matchesToken(save, 'backgroundColor', 'accent'),
        dialogBackground: matchesToken(dialog, 'backgroundColor', 'surface-main'),
        radius: matchesToken(dialog, 'borderTopLeftRadius', 'radius-lg'),
        clipPath: getComputedStyle(save).clipPath === 'none' && getComputedStyle(dialog).clipPath === 'none',
        selectArrow: getComputedStyle(dialog.querySelector('select')).backgroundImage.includes('linear-gradient')
      };
      probe.remove();
      return checks;
    })()`);
    await until(async () => Object.values(await readTheme()).every(Boolean), theme + ' dialog and control tokens settle', 1500);
    await picture(file);
  }
  await setTheme('sea');
  // Add a second row to exercise column alignment and its screen-reader labels.
  await click(textButton(editor, '添加连线'));
  await setField(link + ':nth-child(3)', '连线动作', 'collect');
  const chromeBounds = () => evaluate(all(editor + ' .dialog-heading, ' + editor + ' .dialog-footer') +
    '.map(node => node.getBoundingClientRect().toJSON())');
  const chrome = await chromeBounds();
  await scroll(editor + ' .collab-edit-links');
  assert.deepEqual(await chromeBounds(), chrome, 'scrolling to a field keeps the header and footer in place');
  await picture('02-sea-mid', rolesSection);
  await picture('03-sea-bottom', editor + ' .collab-edit-links');

  const deleteLink = link + ' .collab-link-remove';
  assert.ok(await evaluate('matchMedia("(hover: hover) and (pointer: fine)").matches'));
  for (const [row, action, field] of [[role, actions, 'input[type=text]'], [link, deleteLink, 'select']]) {
    await scroll(row);
    await hover(editor + ' .dialog-heading');
    await wait(opacity(action) + ' === "0"');
    const actionBounds = await evaluate(query(action) + '.getBoundingClientRect().toJSON()');
    await hover(row + ' ' + field);
    await wait(opacity(action) + ' === "1"');
    assert.deepEqual(await evaluate(query(action) + '.getBoundingClientRect().toJSON()'), actionBounds);
    await hover(editor + ' .dialog-heading');
    await wait(opacity(action) + ' === "0"');
    await evaluate(query(row + ' ' + field) + '.focus()');
    await wait(opacity(action) + ' === "1"');
    await evaluate(query(editor) + '.focus()');
  }
  const secondLinkLabel = link + ' + .collab-link-edit label .room-field-label';
  assert.equal(await evaluate('getComputedStyle(' + query(secondLinkLabel) + ').position'), 'absolute');
  assert.equal(await evaluate(query(secondLinkLabel) + '.parentElement.tagName'), 'LABEL');
  assert.ok(await evaluate(`(() => {
    const button = ${query(deleteLink)}.getBoundingClientRect();
    const select = ${query(link + ' select')}.getBoundingClientRect();
    return Math.abs(button.top + button.height / 2 - select.top - select.height / 2) < 1;
  })()`));
  await viewport(430, 860, true);
  await call('Emulation.setTouchEmulationEnabled', { enabled: true });
  assert.equal(await evaluate('innerWidth'), 430);
  assert.ok(await evaluate('matchMedia("(hover: none) and (pointer: coarse)").matches'));
  assert.equal(await evaluate('getComputedStyle(' + query(secondLinkLabel) + ').position'), 'static');
  for (const selector of [role + ' .sp-btn-icon', deleteLink]) {
    assert.ok(await evaluate(all(selector) + `.every(button => {
      const { width, height } = button.getBoundingClientRect();
      return width >= 36 && height >= 36 && Number(getComputedStyle(button).opacity) > 0 &&
        getComputedStyle(button.parentElement).opacity === '1';
    })`));
  }
  await assertFits();
  await picture('06-sea-430x860');
  await picture('07-sea-430x860-roles', rolesSection);
  await evaluate('document.documentElement.style.setProperty("--starport-keyboard-height", "500px")');
  assert.ok(await evaluate(`(() => {
    const dialog = ${query(editor)};
    return dialog.querySelector('.dialog-footer').getBoundingClientRect().bottom < dialog.getBoundingClientRect().bottom;
  })()`), 'the footer stays inside the dialog when the keyboard reduces its height');
  await evaluate('document.documentElement.style.removeProperty("--starport-keyboard-height")');
  await click(textButton(editor, '取消'));

  await call('Emulation.setTouchEmulationEnabled', { enabled: false });
  await viewport(1440, 960);
  await evaluate('applyLanguage("en")');
  await openLibrary();
  await click(textButton(dialog, '+ New collaboration template'));
  await wait('!!' + query(editor));
  assert.equal(await evaluate(query(editor + ' details') + '.open'), true);
  assert.equal(await evaluate(query(editor + ' details summary') + '.textContent'), 'Bilingual & metadata');
  await assertFits();
  await picture('08-sea-english-new');

  const translated = text => 'StarportI18n.t(' + q(text) + ')';
  const edit = async (scope, label, value) => setField(scope, await evaluate(translated(label)), value);
  const seat = index => role + ':nth-of-type(' + index + ')';
  await edit(editor, '名称', 'Edge 试验模板');
  await edit(editor, '英文名称', 'Edge sample template');
  await edit(seat(1), '位置提示词', 'Delegate and synthesize.');
  await edit(seat(2), '位置提示词', 'Carry out the assignment.');
  await click(textButton(editor, 'Add seat'));
  await edit(seat(3), '位置名称', '备用执行位');
  await edit(seat(3), '位置英文名称', 'Extra worker');
  assert.equal(await evaluate(query(seat(3) + ' .collab-role-title strong') + '.textContent'), 'Extra worker');
  const addedSelfCall = editor + ' .collab-self-call-seat[data-role-id="seat_1"]';
  await click(query(addedSelfCall + ' input[type="checkbox"]'));
  assert.equal(await count(addedSelfCall + ' .collab-self-call-depth input'), 1);
  await click(query(seat(3) + ' .sp-btn-danger'));
  assert.equal(await count(role), 2);
  assert.equal(await count(addedSelfCall), 0);
  await click(textButton(editor, 'Add seat'));
  await edit(seat(3), '位置名称', '校对');
  await edit(seat(3), '位置提示词', 'Check the result.');
  await edit(seat(3), '可见性', 'isolated');
  await click(textButton(editor, 'Add link'));
  await click(query(link + ' .collab-link-remove'));
  assert.equal(await count(link), 1);
  await edit(link, '连线动作', 'collect');
  await click(query(editor + ' .primary-button'));
  await wait(query(editor + ' .room-dialog-submit-error') + '?.hidden === false');
  await edit(link, '连线动作', 'delegate');
  await edit(link, '终点', 'seat_2');
  await click(query(editor + ' .primary-button'));
  await wait('!' + query(editor));
  const saved = (await templates()).find(item => item.name === 'Edge 试验模板');
  assert.equal(saved?.nameEn, 'Edge sample template');
  assert.equal(saved.roles.at(-1).visibility, 'isolated');
  assert.equal(saved.roles.at(-1).name, '校对');
  assert.deepEqual(saved.links, [{ from: 'lead', to: 'seat_2', action: 'delegate' }]);

  const huge = '900719925474099312345678901234567890';
  const fieldControl = (scope, label) => all(scope + ' label') +
    '.find(node => node.firstElementChild?.textContent === ' + q(label) + ').querySelector("input")';
  const key = async (name, code, windowsVirtualKeyCode) => {
    for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', {
      type, key: name, code, windowsVirtualKeyCode
    });
  };
  const typeInteger = async (control, value) => {
    await evaluate(`(() => {
      const input = ${control};
      input.focus();
      input.select();
    })()`);
    assert.ok(await evaluate(control + ' === document.activeElement'), 'the integer field takes keyboard focus');
    await key('Backspace', 'Backspace', 8);
    assert.equal(await evaluate(control + '.value'), '');
    await call('Input.insertText', { text: value });
    assert.equal(await evaluate(control + '.value'), value);
  };
  const openEditor = id => evaluate('StarportWorkflows.openCollabEditor(StarportWorkflows.collaboration(' + q(id) + '))');
  const parallel = fieldControl(editor, 'Parallel limit');
  const depth = fieldControl(editor, 'Delegation depth');
  const selfSeat = scope => scope + ' .collab-self-call-seat[data-role-id="seat_2"]';
  const selfDepth = scope => fieldControl(selfSeat(scope), 'Self-call depth');
  const selfToggle = query(selfSeat(editor) + ' input[type="checkbox"]');
  await openEditor(saved.id);
  assert.equal(await count(editor + ' .collab-self-call-seat'), 2);
  assert.equal(await count(selfSeat(editor) + ' .collab-self-call-depth input'), 0);
  await click(selfToggle);
  assert.equal(await evaluate(selfDepth(editor) + '.value'), '1');
  const setWorkerKind = value => edit(seat(3), '位置类型', value);
  await setWorkerKind('reviewer');
  assert.equal(await count(selfSeat(editor)), 0);
  await setWorkerKind('worker');
  assert.equal(await evaluate(selfToggle + '.checked'), false);
  await click(selfToggle);
  await edit(editor, '协作引擎', 'swarm');
  assert.equal(await count(editor + ' .collab-self-call'), 0);
  await edit(editor, '协作引擎', 'orchestrate');
  assert.equal(await evaluate(selfToggle + '.checked'), false);
  await click(selfToggle);
  assert.equal(await evaluate(selfDepth(editor) + '.value'), '1');
  await typeInteger(parallel, '9007199254740991');
  await setField(editor, 'Delegation depth', '4');
  assert.equal(await evaluate(depth + '.checkValidity()'), false);
  await click(textButton(editor, 'Save'));
  assert.equal(await evaluate('!!' + query(editor)), true);
  await setField(editor, 'Delegation depth', '3');
  assert.equal(await evaluate(depth + '.checkValidity()'), true);
  await typeInteger(selfDepth(editor), '1e10');
  assert.equal(await evaluate(selfDepth(editor) + '.checkValidity()'), false);
  await click(textButton(editor, 'Save'));
  assert.equal(await evaluate('!!' + query(editor)), true);
  await typeInteger(selfDepth(editor), huge);
  await click(textButton(editor, 'Save'));
  await wait('!' + query(editor));
  const exact = (await templates()).find(item => item.id === saved.id);
  assert.equal(exact.policy.maxParallel, Number.MAX_SAFE_INTEGER);
  assert.equal(exact.policy.maxDepth, 3);
  assert.deepEqual(exact.policy.selfCallDepth, { seat_2: huge });
  await openEditor(saved.id);
  assert.equal(await evaluate(depth + '.value'), '3');
  assert.equal(await evaluate(selfDepth(editor) + '.value'), huge);
  await click(textButton(editor, 'Cancel'));

  const { store, workflows } = hub;
  const chat = store.newChat({ title: 'Edge collaboration limits', workspace: sandbox, project_bound: true, world_visible: false });
  const mount = workflows.saveCollabMount(chat.id, { collabId: saved.id });
  const swarm = workflows.saveCollabMount(chat.id, { collabId: 'builtin_swarm' });
  await evaluate('openChat(' + q(chat.id) + ')');
  await wait('state.chat?.id === ' + q(chat.id));
  await evaluate('StarportWorkflows.load()');
  const showCollab = id => evaluate('StarportAgentsRoom.showCollab(' + q(id) + ')');
  const openRules = () => click(textButton('.collab-sidebar-seats', 'Rules ⚙'));
  const rule = label => fieldControl(dialog + ' .collab-rule-fields', label);
  await showCollab(saved.id);
  await wait('!!' + query('.collab-sidebar-seats'));
  await openRules();
  await typeInteger(rule('Parallel limit'), huge);
  await viewport(430, 860, true);
  assert.equal(await evaluate(selfDepth(dialog) + '.readOnly'), true);
  assert.equal(await evaluate(selfDepth(dialog) + '.value'), huge);
  const rulesBox = query(dialog + ' .room-dialog-body');
  assert.ok(await evaluate(rulesBox + '.scrollWidth <= ' + rulesBox + '.clientWidth + 1'));
  await viewport(1440, 960);
  const selfOverride = selfSeat(dialog) + ' select';
  const setSelfOverride = value => evaluate(`(() => {
    const select = ${query(selfOverride)};
    select.value = ${q(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await setSelfOverride('false');
  assert.equal(await count(selfSeat(dialog) + ' .collab-self-call-depth input'), 0);
  await setField(dialog, 'Delegation depth', '1');
  await click(textButton(dialog, 'Save'));
  await wait('!' + query(dialog));
  assert.deepEqual(workflows.collaborationStore.mount(chat.id, mount.id).overrides,
    { maxParallel: huge, maxDepth: 1, selfCallDepth: { seat_2: false } });
  await openRules();
  assert.equal(await evaluate(rule('Parallel limit') + '.value'), huge);
  assert.equal(await evaluate(rule('Delegation depth') + '.value'), '1');
  assert.equal(await evaluate(query(selfOverride) + '.value'), 'false');
  await setSelfOverride('true');
  await typeInteger(selfDepth(dialog), '123456789012345678901');
  await evaluate(rule('Delegation depth') + '.select()');
  await key('Backspace', 'Backspace', 8);
  await click(textButton(dialog, 'Save'));
  await wait('!' + query(dialog));
  assert.deepEqual(workflows.collaborationStore.mount(chat.id, mount.id).overrides,
    { maxParallel: huge, selfCallDepth: { seat_2: '123456789012345678901' } });
  await evaluate('StarportWorkflows.openCollabMount(' + q({ chatId: chat.id, mountId: mount.id }) + ')');
  assert.equal(await evaluate(selfDepth(dialog) + '.value'), '123456789012345678901');
  await setSelfOverride('');
  assert.equal(await evaluate(selfDepth(dialog) + '.readOnly'), true);
  assert.equal(await evaluate(selfDepth(dialog) + '.value'), huge);
  await click(textButton(dialog, 'Save'));
  await wait('!' + query(dialog));
  assert.deepEqual(workflows.collaborationStore.mount(chat.id, mount.id).overrides, { maxParallel: huge });

  await showCollab('builtin_swarm');
  const sidebarSeat = query('.collab-sidebar-seat[data-role-id="worker_1"] .collab-seat-parallel');
  await wait(sidebarSeat + '?.checkVisibility()');
  await typeInteger(sidebarSeat, huge);
  assert.equal(workflows.collaborationStore.mount(chat.id, swarm.id).seatParallel?.worker_1, undefined);
  await key('Enter', 'Enter', 13);
  await until(() => workflows.collaborationStore.mount(chat.id, swarm.id).seatParallel?.worker_1 === huge, 'save the exact sidebar seat cap');
  await wait('StarportWorkflows.collabTarget("builtin_swarm", ' + q(chat.id) + ', null).seatParallel?.worker_1 === ' + q(huge));
  const openSwarmMount = () => evaluate('StarportWorkflows.openCollabMount(' + q({ chatId: chat.id, mountId: swarm.id }) + ')');
  await viewport(430, 860, true);
  await setTheme('deep-space');
  await openSwarmMount();
  assert.equal(await count(dialog + ' .collab-self-call'), 0);
  const mountSeat = query(dialog + ' .collab-dialog-parallel');
  assert.equal(await evaluate(mountSeat + '.value'), huge);
  assert.equal(await evaluate(mountSeat + '.getAttribute("inputmode")'), 'numeric');
  const bodyBox = query(dialog + ' .room-dialog-body');
  assert.ok(await evaluate(bodyBox + '.scrollWidth <= ' + bodyBox + '.clientWidth + 1'));
  await typeInteger(mountSeat, '128');
  await click(textButton(dialog, 'Save'));
  await wait('!' + query(dialog));
  assert.equal(workflows.collaborationStore.mount(chat.id, swarm.id).seatParallel.worker_1, 128);
  await openSwarmMount();
  assert.equal(await evaluate(mountSeat + '.value'), '128');
  await click(textButton(dialog, 'Cancel'));
  await openEditor('builtin_swarm');
  const templateSeat = fieldControl(editor, 'Per-seat concurrency cap');
  await typeInteger(templateSeat, huge);
  await assertFits();
  await click(textButton(editor, 'Save'));
  await wait('!' + query(editor));
  assert.equal((await templates()).find(item => item.id === 'builtin_swarm').roles.find(item => item.id === 'worker_1').maxParallel, huge);
  await openEditor('builtin_swarm');
  assert.equal(await evaluate(templateSeat + '.value'), huge);
  assert.deepEqual(browser.errors, []);
});
