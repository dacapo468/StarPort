import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('Edge exercises inherited seats, project workflow entrances and both output modes', {
  skip: !existsSync(edge), timeout: 120000
}, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-project-workflows-edge-'));
  const output = process.env.STARPORT_PROJECT_WORKFLOW_SCREENSHOTS || join(sandbox, 'screenshots');
  await mkdir(output, { recursive: true });
  const registry = {
    list: async () => Object.values(PROVIDERS).map(p => ({ ...p, installed: p.id === 'codex', loggedIn: p.id === 'codex' })),
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    record() {}
  };
  const complete = async ({ emit }) => emit({ type: 'replace', text: 'Fixture result' });
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(sandbox, 'data'), registry,
    seedBuiltinWorkbenchCompanions: false, implementations: { codex: complete } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  t.diagnostic('Isolated port ' + port + ' and data ' + sandbox);
  const origin = 'http://127.0.0.1:' + port;
  const { workflows, store } = hub;
  const project = store.workbench.create({ name: '文献整理', workspace: sandbox });
  const chat = store.newChat({ project_id: project.id, project_bound: 1, world_visible: 0, title: '阅读笔记', workspace: sandbox });
  const gears = [
    { id: 'sol', name: 'Sol', provider: 'codex', model: 'gpt-5', effort: 'high' },
    { id: 'review', name: '精读', provider: 'codex', model: 'gpt-5.2', effort: 'high' }
  ];
  const lead = workflows.createCompanion({ name: 'ChatGPT', provider: 'codex', avatar: '🤖', gearVersion: 2, gears }, { id: 'comp_lead' });
  const worker = workflows.createCompanion({ name: 'Gemini', provider: 'codex', avatar: '✦', gearVersion: 2,
    gears: [{ ...gears[0], id: 'neon', name: 'Neon' }] }, { id: 'comp_worker' });
  const request = async (path, method, body) => {
    const response = await fetch(origin + '/api' + path, {
      method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const json = await response.json();
    assert.ok(response.ok, JSON.stringify(json));
    return json;
  };
  const data = await request('/workflows/state?surface=workbench');
  const template = data.collaborations.find(item => item.engine === 'orchestrate');
  const empty = data.collaborations.find(item => item.id !== template.id && item.roles.some(role => role.required));
  const assignments = Object.fromEntries(template.roles.map(role => [role.id, role.kind === 'lead' ? lead.id : worker.id]));
  const leadRole = template.roles.find(role => role.kind === 'lead');
  await request('/workbench/collab-preferences/' + template.id, 'PUT', { projectId: project.id, assignments });
  const workflow = workflows.createWorkflow({ name: '每周文献回顾',
    stages: [{ name: '汇总', positions: [{ id: 'seat', name: '整理', task: '整理本周文献' }] }] });
  await request('/workbench/projects/' + project.id + '/mounts', 'POST', {
    workflowId: workflow.id, assignments: { seat: worker.id }, outputMode: 'fixed_chat', targetChatId: chat.id,
    enabled: true, trigger: { type: 'daily', time: '08:30', days: [1,2,3,4,5] }
  });
  browser = await startEdge(join(sandbox, 'profile'));
  const { call, evaluate, wait, viewport, screenshot, escape } = browser;
  const q = JSON.stringify;
  const selector = name => 'document.querySelector(' + q(name) + ')';
  const click = async name => {
    await wait('!!' + selector(name));
    await browser.click(name);
  };
  const find = (within, text) => `[...document.querySelectorAll(${q(within)})].find(node => node.textContent.trim() === ${q(text)})`;
  const clickText = async (within, text) => {
    const target = find(within, text);
    await wait('!!' + target);
    await evaluate(target + '.click()');
  };
  const picture = async name => {
    const file = join(output, name);
    await screenshot(file);
    t.diagnostic(file);
  };
  const arch = id => `.collab-architecture-row[data-collab-id="${id}"] .collab-architecture-select`;
  const seat = `.collab-sidebar-seat[data-role-id="${leadRole.id}"]`;
  const dialog = '#agent-desk-dialog[open]';
  await viewport(1440, 950);
  await call('Page.navigate', { url: origin });
  await wait('globalThis.StarportWorkflows?.status === "ready" && typeof newChatIn === "function"');
  await evaluate(`applyLanguage("zh"); newChatIn(${q(project.id)}); StarportAgentsRoom.showCollab(${q(template.id)});`);
  try {
    await wait(selector(seat + ' .collab-seat-person-name') + '?.textContent === "ChatGPT"');
  } catch (error) {
    t.diagnostic(JSON.stringify(await evaluate(`({ panel: document.querySelector("#agent-desks-panel")?.textContent,
      target: StarportWorkflows.collabTarget(${q(template.id)}, state.chat?.id, StarportAgentsRoom.currentGroupId()),
      selected: StarportWorkflows.sidebarCollabId(), draft: state.draftGroup, chat: state.chat?.id })`)));
    t.diagnostic(JSON.stringify(browser.errors));
    throw error;
  }
  assert.equal(await evaluate(selector('.room-mode-name') + '.textContent'), '对话');
  assert.equal(await evaluate(selector('#agent-desks-panel .wf-section') + ' === null'), true);
  assert.equal(await evaluate(selector('#tab-btn-desks') + '.textContent'), '协作');

  await evaluate('StarportTheme.set("sea")');
  await click(seat + ' .collab-seat-picker');
  await wait(selector('.collab-seat-popover [role=option]') + ' !== null');
  assert.ok(await evaluate(`(() => {
    const {top,left,bottom,right} = ${selector('.collab-seat-popover')}.getBoundingClientRect();
    return top >= 0 && left >= 0 && bottom <= innerHeight && right <= innerWidth;
  })()`));
  await picture('01-sea-inherited-partner-picker.png');
  await escape();
  await click(seat + ' .collab-gear-button');
  await wait(selector('.collab-gear-popover:popover-open') + ' !== null');
  assert.ok(await evaluate(`(() => {
    const gear = ${selector('.collab-gear-popover:popover-open')}.getBoundingClientRect();
    const sidebar = ${selector('.collab-sidebar')}.getBoundingClientRect();
    return gear.left >= 0 && gear.top >= 0 && gear.bottom <= innerHeight &&
      gear.right <= sidebar.left && gear.right >= sidebar.left - 12;
  })()`), 'The gear popover opens entirely to the left of the sidebar');
  await picture('10-sea-inherited-gear-picker.png');
  await escape();
  for (const [theme, file] of [['port', '02-port-collaboration.png'], ['deep-space', '03-deep-space-collaboration.png']]) {
    await evaluate(`StarportTheme.set(${q(theme)}); new Promise(resolve => setTimeout(resolve, 420))`);
    await picture(file);
  }
  await click(arch(empty.id));
  await wait(selector('.collab-sidebar-hint') + ' !== null');
  assert.equal(await evaluate(selector('.room-mode-name') + '.textContent'), empty.name);
  const optional = empty.roles.filter(role => !role.required).map(role => role.id);
  assert.ok(optional.length);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.collab-seat-optional')].map(node =>
    node.closest('[data-role-id]').dataset.roleId)`), optional);
  await picture('04-empty-collaboration.png');
  await evaluate(`StarportAgentsRoom.collabDraftRules(${q(project.id)}, ${q(empty.id)}, { isolated: true })`);
  await wait(selector('.collab-seat-isolated[title="独立隔离"]') + ' !== null');
  await evaluate(`StarportAgentsRoom.collabDraftRules(${q(project.id)}, ${q(empty.id)}, {})`);
  await click('.room-mode-trigger');
  assert.equal(await evaluate(`!document.querySelector("#room-mode-popover").innerText.includes("工作流")`), true);
  await evaluate(`${find('#room-mode-popover [role=option] .room-list-name', empty.name)}.closest('[role=option]').click()`);
  await wait(selector('.room-mode-name') + '.textContent === ' + q(empty.name));
  assert.equal(await evaluate('!' + selector('.collab-architecture-in-use, .collab-current-status, .collab-seat-duty, .collab-seat-shared')), true);
  await click(`.collab-architecture-row[data-collab-id="${empty.id}"] .collab-row-more`);
  const collabActions = await evaluate('[...document.querySelectorAll(".wf-menu button")].map(item => item.textContent)');
  assert.deepEqual(collabActions.slice(0, 3), ['规则与参数', '编辑模板', '导出']);
  assert.ok(!collabActions.includes('切回对话') && collabActions.every(label => !label.endsWith('…')));
  await escape();
  await evaluate('document.querySelector("#prompt").value="帮我整理"; StarportAgentsRoom.routeSend()');
  await wait(selector('.collab-sidebar-hint') + ' !== null');
  assert.equal(await evaluate('state.chat === null'), true);
  assert.equal(await evaluate(selector('.active .collab-architecture-select span') + '.textContent'), empty.name);
  await click(arch(template.id));
  try {
    await wait(selector('.room-mode-name') + '.textContent === ' + q(template.name));
  } catch (error) {
    t.diagnostic(JSON.stringify(await evaluate(`({
      mode: document.querySelector(".room-mode-name")?.textContent, selected: StarportWorkflows.sidebarCollabId(),
      active: StarportAgentsRoom.selectedCollabMount()?.collabId, group: state.draftGroup,
      preferences: JSON.parse(localStorage.getItem("starport-room-ui")||"{}").collabMode
    })`)));
    t.diagnostic(JSON.stringify(browser.errors));
    throw error;
  }
  await click(seat + ' .collab-gear-button');
  await clickText('.collab-gear-popover .collab-gear-option-copy > span', '精读');
  await wait(selector(seat + ' .collab-gear-button span') + '?.textContent === "精读"');
  assert.equal((await request('/workflows/state?surface=workbench')).collabMounts.length, 0);
  assert.equal((await request('/workflows/state?surface=workbench')).lastCollabSeats[project.id][template.id].seatGears[leadRole.id].gearId, 'review');

  await evaluate('document.querySelector("#prompt").value=""; StarportTheme.set("port")');
  await wait('document.querySelector("#toast").hidden');
  const heading = `.group-heading[data-group-id="${project.id}"]`;
  const clock = heading + ' .room-presence-clock';
  await wait(selector(clock) + '?.tagName === "BUTTON"');
  const clockBounds = await evaluate(selector(clock) + '.getBoundingClientRect().toJSON()');
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: clockBounds.x + clockBounds.width / 2, y: clockBounds.y + clockBounds.height / 2 });
  await wait(selector(heading) + '.matches(":hover")');
  assert.deepEqual(await evaluate(selector(clock) + '.getBoundingClientRect().toJSON()'), clockBounds);
  assert.ok(await evaluate(`getComputedStyle(${selector(clock)}).visibility === "visible" &&
    ${selector(clock)}.getBoundingClientRect().right <= ${selector(heading + ' .group-actions')}.getBoundingClientRect().left`));
  await picture('05-project-clock-hover.png');
  await click(clock);
  await wait(selector(dialog) + '?.innerText.includes("每周文献回顾")');
  await picture('08-project-workflows.png');
  await escape();
  await click(heading + ' .group-actions [aria-haspopup]');
  await wait('!!' + find('[role=menu] button', '工作流'));
  await picture('06-project-menu.png');
  await clickText('[role=menu] button', '工作流');
  await wait(selector(dialog) + '?.innerText.includes("每周文献回顾")');
  await click(dialog + ' [data-wf-action=more]');
  const workflowActions = await evaluate('[...document.querySelectorAll(".wf-menu button")].map(item => item.textContent)');
  assert.equal(workflowActions[0], '编辑');
  assert.ok(workflowActions.includes('暂停定时') && workflowActions.includes('卸下'));
  await escape();
  await escape();
  await click('#sidebar-more-trigger');
  await wait('!!document.querySelector("#workflow-templates-btn").getClientRects().length');
  await picture('07-global-workflows-menu.png');
  await click('#workflow-templates-btn');
  await wait(selector(dialog) + '?.innerText.includes("工作流模板")');
  await escape();
  await evaluate(`StarportWorkflows.openMount({projectId:${q(project.id)}})`);
  await wait(selector(dialog) + '?.innerText.includes("每次新建对话")');
  assert.ok(await evaluate(selector(dialog) + '.innerText.includes("固定到某条对话")'));
  await picture('09-workflow-output-modes.png');
  await clickText(dialog + ' button', '每次新建对话');
  assert.equal(await evaluate(selector(dialog + ' select[aria-label="输出对话"]') + '?.getClientRects().length || 0'), 0);
  await escape();
  await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await wait('matchMedia("(pointer: coarse)").matches');
  const touchClock = await evaluate(selector(clock) + '.getBoundingClientRect().toJSON()');
  const point = { x: touchClock.x + touchClock.width / 2, y: touchClock.y + touchClock.height / 2 };
  await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(selector(dialog) + '?.innerText.includes("每周文献回顾")');
  await escape();
  await call('Emulation.setTouchEmulationEnabled', { enabled: false });
  await evaluate(`(() => {
    const create = createDraftChat;
    createDraftChat = async (...args) => {
      await new Promise(resolve => { window.finishDraftCreation = resolve; });
      return create(...args);
    };
    const write = text => {
      const prompt = document.querySelector('#prompt');
      prompt.value = text;
      prompt.dispatchEvent(new Event('input',{bubbles:true}));
    };
    write('验证协作首发');
    StarportAgentsRoom.routeSend();
    write('尚未发送的第二条');
  })()`);
  await wait('typeof window.finishDraftCreation === "function"');
  await evaluate('window.finishDraftCreation()');
  await wait('!!state.chat && state.messages.some(message => message.details?.workflowRun?.kind === "collab")');
  assert.equal(await evaluate('document.querySelector("#prompt").value'), '尚未发送的第二条');
  const newChatId = await evaluate('state.chat.id');
  const saved = (await request('/workflows/state?surface=workbench')).collabMounts.find(item => item.chatId === newChatId);
  assert.equal(saved.collabId, template.id);
  assert.equal(saved.seatGears[leadRole.id].gearId, 'review');

  await t.test('the waiting queue shows inherited collaboration participants and real target errors', async () => {
    const { runner } = hub;
    runner.dispatching.add(chat.id);
    try {
      const queue = input => store.queue.add(chat.id, input);
      // An inherited target remains runnable with the template ID alone.
      const direct = queue({ clientId: 'valid-collab', text: '检查这个项目', collab: { collabId: template.id } });
      const detached = queue({ clientId: 'detached-collab', text: '旧协作', collab: { mountId: 'removed', collabId: template.id } });
      const deleted = queue({ clientId: 'deleted-collab', text: '已删模板', collab: { collabId: 'deleted' } });
      const detachedWorkflow = queue({ clientId: 'detached-workflow', text: '旧工作流', workflow: { mountId: 'removed', workflowId: workflow.id } });
      const ordinary = queue({ clientId: 'ordinary-chat', text: '普通对话', provider: 'codex', companion: { id: lead.id, name: lead.name } });
      const item = row => `.queue-item[data-queue-id="${row.id}"]`;
      const target = row => selector(item(row) + ' .queue-target') + '?.textContent';
      const participants = selector(item(direct) + ' .queue-seats');
      await evaluate(`openChat(${q(chat.id)})`);
      await wait(target(direct) + ' === ' + q(template.name));
      assert.equal(await evaluate(participants + '?.previousElementSibling?.classList.contains("queue-architecture")'), true);
      const seats = `[...${participants}.querySelectorAll('.queue-seat')]`;
      assert.deepEqual(await evaluate(`${seats}.map(node => node.querySelector('.queue-seat-name').textContent)`),
        template.roles.map(role => role.name));
      assert.deepEqual(await evaluate(`${seats}.map(node => node.querySelector('.queue-seat-avatar').title.split(' · ')[0])`),
        template.roles.map(role => role.kind === 'lead' ? 'ChatGPT' : 'Gemini'));
      assert.equal(await evaluate(participants + '?.querySelectorAll(".queue-avatar").length'), template.roles.length);
      assert.equal(await evaluate(selector(item(direct) + ' .queue-content') + '?.textContent'), '检查这个项目');
      assert.match(await evaluate(target(detached)), /已卸下$/);
      assert.match(await evaluate(target(deleted)), /协作模板不存在$/);
      assert.match(await evaluate(target(detachedWorkflow)), /^工作流.*已卸下$/);
      assert.match(await evaluate(target(ordinary)), /^ChatGPT/);
      assert.equal(await evaluate('!!' + selector(item(ordinary) + ' .queue-target-row > .queue-avatar')), true);

      await request('/workbench/collab-preferences/' + template.id, 'PUT', {
        projectId: project.id, assignments: Object.fromEntries(template.roles.map(role => [role.id, lead.id]))
      });
      await wait(`${seats}.length === ${template.roles.length} && ${seats}.every(node => node.title.includes('ChatGPT'))`);
      assert.equal(await evaluate(participants + '?.querySelectorAll(".queue-avatar").length'), template.roles.length);

      await viewport(430, 800);
      for (const theme of ['sea', 'port', 'deep-space', 'light']) {
        await evaluate(`StarportTheme.set(${q(theme)})`);
        assert.ok(await evaluate(`(() => {
          const row = ${selector(item(direct) + ' .queue-target-row')};
          const avatars = ${participants};
          return avatars.getBoundingClientRect().width > 0 &&
            row.querySelector('.queue-actions').getBoundingClientRect().right <= row.getBoundingClientRect().right + 1;
        })()`), theme);
      }
    } finally {
      runner.dispatching.delete(chat.id);
    }
  });
  assert.deepEqual(browser.errors, []);
});
