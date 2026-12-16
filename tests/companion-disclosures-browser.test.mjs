import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

const shots = process.env.STARPORT_CARD_SCREENSHOTS;

test('Edge keeps assignments in activity and anchors collapse across cards and widths', {
  skip: !existsSync(edge), timeout: 60000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-companion-disclosures-'));
  const hub = createHub({ dataDir: join(dir, 'data'), pluginDir: join(dir, 'plugins'), port: 0,
    mobilePort: 0, muteAlerts: true, registry: {
      list: async () => [{ ...PROVIDERS.codex, installed: true }], resolve: () => ({}),
      probe: async () => ({ loggedIn: true }), record() {}
    } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      await hub.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  });
  const chat = hub.store.newChat({ title: '伙伴调用验收', workspace: dir });
  browser = await startEdge(join(dir, 'profile'));
  await browser.viewport(1440, 900);
  await browser.call('Page.navigate', { url: 'http://127.0.0.1:' + await hub.listen() });
  await browser.wait('typeof openChat === "function" && state.loaded && globalThis.StarportWorkflows?.status === "ready"');
  const { evaluate, wait, click } = browser;
  await evaluate("document.querySelector('.first-theme-dialog [data-theme-choice=sea]')?.click()");
  await wait("!document.querySelector('.first-theme-dialog[open]')");
  await evaluate('openChat(' + JSON.stringify(chat.id) + ')');
  await wait("!state.openingChat && !document.querySelector('#conversation').classList.contains('sticking-bottom')");
  const mentionTimes = await evaluate(`(() => {
    applyLanguage('zh');
    const now = new Date().toISOString();
    const task = '检查边界条件并记录复现步骤。' + '核对任务状态、历史记录和折叠位置。'.repeat(7) + '\\n\\n- 核对 **Markdown**';
    const duties = { done: '核对定向回归', failed: '核对失败记录', stopped: '核对停止后的内容' };
    const output = name => '我负责：' + (duties[name] || name) + '\\n\\n已保存的伙伴回复。';
    const step = (key, status, extra = {}) => ({ key, status, companionName: 'ChatGPT', companionId: 'worker',
      provider: 'codex', gearName: 'Sol', started: now, timeLimitMinutes: 0, task,
      ...(status === 'running' ? {} : { output: output(key), ended: now }), ...extra });
    const msg = (id, run) => ({ id, chat_id: state.chat.id, created: now, status: 'complete', role: 'assistant',
      details: { workflowRun: { id, started: now, ...run } } });
    const statuses = ['running', 'done', 'failed', 'stopped'];
    const steps = statuses.map(status => step(status, status, { callId: status, parentCallId: null,
      error: status === 'failed' ? '验收请求失败' : undefined }));
    const collab = msg('collab-fixture', { kind: 'collab', collabEngine: 'orchestrate',
      collabName: '军师点头再动手', title: '军师点头再动手', status: 'running', steps });
    const direct = { ...msg('direct-root', {}), details: {}, content: '主伙伴回复', companionCalls: [
      msg('direct-fixture', { kind: 'call', status: 'done', steps: [step('旧调用', 'done', { output: '旧版回复' })] })
    ] };
    const mentionSteps = [step('核对调用边界', 'running'), step('复核折叠行为', 'done', {
      companionId: 'reviewer', companionName: 'Claude', provider: 'claude', gearName: 'Opus'
    })];
    const mention = msg('mention-fixture', { kind: 'adhoc', title: '用户点名', status: 'running',
      timeLimitMinutes: 0, plan: { source: 'direct', rows: mentionSteps }, steps: mentionSteps });
    const labels = [];
    for (const language of ['zh', 'en']) {
      i18n.setLanguage(language);
      for (const minutes of [0, 12]) {
        const run = { ...mention.details.workflowRun, id: 'limits-' + language + minutes, timeLimitMinutes: minutes,
          steps: mentionSteps.map((item, index) => ({ ...item, timeLimitMinutes: minutes ? 9 + index : 0 })) };
        const rendered = StarportWorkflows.renderCard({ ...mention, details: { workflowRun: run } });
        labels.push([rendered.querySelector('.wf-card-head').textContent,
          ...[...rendered.querySelectorAll('.wf-mention-reply .message-header')].map(node => node.textContent)]);
      }
    }
    i18n.setLanguage('zh');
    const host = document.querySelector('#messages');
    host.replaceChildren(messageRow(collab), messageRow(direct, { name: 'Claude' }), messageRow(mention));
    const snapshots = [
      ['builtin_all_hands', ['总指挥', '核心执行', '副脑']],
      ['builtin_swarm', ['协调员', '行动席 1', '行动席 2', '验收席']]
    ];
    state.queue = snapshots.map(([collabId, roles], i) => ({ id: 'queue-' + roles.length, chat_id: state.chat.id,
      state: 'queued', revision: 0, content: i ? '四席协作任务' : '三席协作任务', details: { collab: { collabId,
        snapshot: { seats: roles.map((roleName, index) => ({
          roleName, companionId: 'person-' + index, companionName: ['Claude', 'ChatGPT', 'Gemini', 'DeepSeek'][index],
          avatar: ['C', 'G', 'G', 'D'][index], gearName: ['Opus', 'Sol', 'Pro', 'Reasoner'][index]
        })) } } } }));
    state.queue.push({ id: 'queue-chat', chat_id: state.chat.id, state: 'queued', revision: 0,
      content: '普通对话', provider: 'codex', details: { companion: { name: 'ChatGPT', gearName: 'Sol' } } });
    renderRun();
    const queue = document.querySelector('#message-queue');
    if (queue.classList.contains('collapsed')) queue.querySelector('.queue-toggle').click();
    return labels;
  })()`);
  for (const labels of mentionTimes) assert.equal(labels.length, 3);
  for (const index of [0, 2]) {
    for (const label of mentionTimes[index]) assert.doesNotMatch(label, /不限总时长|No time limit/);
  }
  for (const [index, minutes] of [12, 9, 10].entries()) {
    assert.ok(mentionTimes[1][index].includes('单步限时 ' + minutes + ' 分钟'));
    assert.ok(mentionTimes[3][index].includes(minutes + '-minute limit per step'));
  }

  const collab = '[data-run-id="collab-fixture"]';
  const running = collab + ' [data-call-id="running"]';
  await click(running + ' .wf-call-toggle');
  const activity = running + ' .native-workflow';
  assert.deepEqual(await evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(running)});
    const preview = row.querySelector('.wf-assignment-preview');
    return [preview.textContent.includes('Markdown'), preview.scrollWidth > preview.clientWidth,
      getComputedStyle(preview).textOverflow, row.querySelector('.native-workflow').open,
      row.textContent.includes('不限总时长')];
  })()`), [false, true, 'ellipsis', false, false]);
  async function openAssignment(selector) {
    await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node.open) node.querySelector('summary').click();
    })()`);
    await wait(`!!document.querySelector(${JSON.stringify(selector + '[open] .wf-received-assignment li strong')})`);
    assert.deepEqual(await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      return [node.querySelector('summary .workflow-label').textContent, node.querySelector('.wf-assignment-label').textContent,
        node.querySelector('.wf-received-assignment strong').textContent];
    })()`), ['查看任务过程', '收到的分工', 'Markdown']);
  }
  await openAssignment(activity);

  async function assertCollapse(heading, button, follow, open) {
    const positions = await evaluate(`(async () => {
      const box = document.querySelector('#conversation');
      const header = document.querySelector(${JSON.stringify(heading)});
      const button = document.querySelector(${JSON.stringify(button)});
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (${follow}) stickConversationToBottom();
      else box.scrollTop += header.getBoundingClientRect().top - box.getBoundingClientRect().top - 30;
      await frame();
      const before = header.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const visible = before >= 0 && before + header.offsetHeight <= box.clientHeight;
      if (!button.getClientRects().length) throw Error('Collapse button is hidden');
      button.click();
      await frame();
      const after = header.getBoundingClientRect().top - box.getBoundingClientRect().top;
      return { before, after, visible, height: box.clientHeight, focused: document.activeElement === header,
        open: ${open}, connected: header.isConnected, active: document.activeElement?.outerHTML.slice(0, 200) };
    })()`);
    assert.equal(positions.open, false);
    assert.equal(positions.focused, true, JSON.stringify(positions));
    assert.ok(positions.after >= -1 && positions.after < positions.height, JSON.stringify(positions));
    if (positions.visible) assert.ok(Math.abs(positions.after - positions.before) <= 2, JSON.stringify(positions));
    else assert.ok(positions.after <= 10, JSON.stringify(positions));
  }

  await evaluate("document.querySelector('#messages').append(el('div', { style: 'height: 1100px' }))");
  await assertCollapse(activity + ' > summary', activity + ' .workflow-collapse', false, 'header.parentElement.open');
  await click(activity + ' > summary');
  await wait(`!!document.querySelector(${JSON.stringify(activity + ' .workflow-collapse')})`);
  await assertCollapse(running + ' .wf-call-toggle', running + ' .wf-call-detail > .wf-disclosure-collapse', true,
    "header.getAttribute('aria-expanded') === 'true'");

  const direct = '[data-call-id="direct-fixture"]';
  await click('.wf-direct-call-card .wf-call-tree-head');
  await click(direct + ' > summary');
  await wait(`!!document.querySelector(${JSON.stringify(direct + ' .native-workflow')})`);
  assert.match(await evaluate(`document.querySelector(${JSON.stringify(direct + ' .native-final-answer')}).textContent`), /旧版回复/);
  await assertCollapse(direct + ' > summary', direct + ' .wf-direct-call-body > .wf-disclosure-collapse', false,
    'header.parentElement.open');
  const mention = '[data-run-id="mention-fixture"]';
  const mentionActivity = mention + ' .wf-mention-reply.running .native-workflow';
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(mention + ' .wf-mention-reply .native-workflow:not([open])')}).length`), 2);
  assert.deepEqual(await evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(mention)});
    const preview = card.querySelector('.wf-assignment-preview');
    return [preview.textContent.startsWith('检查边界'), preview.textContent.includes('Markdown'),
      preview.scrollWidth > preview.clientWidth, getComputedStyle(preview).textOverflow,
      card.innerText.includes('核对 Markdown')];
  })()`), [true, false, true, 'ellipsis', false]);
  await openAssignment(mentionActivity);
  await assertCollapse(mentionActivity + ' > summary', mentionActivity + ' .workflow-collapse', false, 'header.parentElement.open');
  await assertCollapse(mention + ' > .wf-card-head', mention + ' > .wf-card-body > .wf-card-collapse', true,
    "header.getAttribute('aria-expanded') === 'true'");
  await click(mention + ' > .wf-card-head');

  if (shots) await mkdir(shots, { recursive: true });
  for (const [theme, width] of ['sea', 'port', 'deep-space', 'light'].flatMap(theme =>
    [1440, 430, 390].map(width => [theme, width]))) {
    await browser.viewport(width, 900, width < 500);
    await wait('innerWidth === ' + width);
    if (width < 500) {
      await evaluate("if (document.querySelector('#features').classList.contains('open')) document.querySelector('#features-toggle').click()");
      await wait("document.querySelector('#features').getBoundingClientRect().left >= innerWidth - 1");
    }
    await evaluate(`StarportTheme.set('${theme}')`);
    const seats = await evaluate(`[3, 4].map(count => {
      const row = document.querySelector('[data-queue-id="queue-' + count + '"]');
      const names = [...row.querySelectorAll('.queue-seat-name')];
      return [names.length, names.filter(node => node.getClientRects().length).length,
        row.querySelectorAll('.queue-seat-avatar .queue-avatar').length,
        row.querySelectorAll('.queue-seat-avatar')[1].title, row.querySelectorAll('.queue-seat')[1].title];
    })`);
    for (const [index, count] of [3, 4].entries()) {
      assert.deepEqual(seats[index].slice(0, 4), [count, width > 540 ? count : 0, count, 'ChatGPT · Sol']);
      assert.match(seats[index][4], /ChatGPT · Sol/);
    }
    assert.equal(await evaluate("document.querySelector('[data-queue-id=queue-chat] .queue-target').textContent"), 'ChatGPT · Sol');
    await evaluate(`(() => {
      const card = document.querySelector(${JSON.stringify(collab)});
      for (const toggle of card.querySelectorAll('.wf-call-toggle[aria-expanded="true"]')) toggle.click();
      card.scrollIntoView({ block: 'start', behavior: 'instant' });
    })()`);
    if (shots) await browser.screenshot(join(shots, theme + '-' + width + '.png'));
  }
  if (shots) {
    await evaluate("StarportTheme.set('sea')");
    await browser.viewport(390, 900, true);
    for (const status of ['running', 'done', 'failed', 'stopped']) {
      const row = collab + ' [data-call-id="' + status + '"]';
      await click(row + ' .wf-call-toggle');
      await evaluate('document.querySelector(' + JSON.stringify(row) + ').scrollIntoView({ block: "start" })');
      await browser.screenshot(join(shots, 'sea-390-call-' + status + '.png'));
      await click(row + ' .wf-call-toggle');
    }
    await browser.viewport(1440, 900);
    await wait('innerWidth === 1440');
    await evaluate(`(() => {
      const queue = document.querySelector('#message-queue');
      if (!queue.classList.contains('collapsed')) queue.querySelector('.queue-toggle').click();
    })()`);
    async function capturePanel(name, heading, visible) {
      const rects = `(() => {
        const viewport = document.querySelector('#conversation').getBoundingClientRect();
        return ${JSON.stringify(visible)}.every(selector => {
          const node = document.querySelector(selector);
          if (!node?.getClientRects().length) return false;
          const rect = node.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1 && node.contains(hit);
        });
      })()`;
      await evaluate(`(() => {
        cancelStickToBottom();
        document.querySelector(${JSON.stringify(heading)}).scrollIntoView({ block: 'start', behavior: 'instant' });
      })()`);
      await wait(rects, 'Expected content is visible for ' + name);
      await browser.screenshot(join(shots, name));
      assert.equal(await evaluate(rects), true);
    }
    await click(running + ' .wf-call-toggle');
    await openAssignment(activity);
    await capturePanel('sea-1440-assignment.png', running, [activity + ' > summary',
      activity + ' .wf-assignment-label', activity + ' .wf-received-assignment li strong', activity + ' .workflow-collapse']);
    await openAssignment(mentionActivity);
    await capturePanel('sea-1440-mention-multiple.png', mention, [mention + ' > .wf-card-head',
      mentionActivity + ' .wf-received-assignment li strong', mentionActivity + ' .workflow-collapse',
      mention + ' .wf-mention-reply.done .message-header', mention + ' .wf-card-collapse']);
  }
  assert.deepEqual(browser.errors, []);
});
