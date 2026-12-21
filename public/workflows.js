'use strict';

// Workflows run on the local server: project schedules with positions seated by companions.
// This file keeps the server state, sends @companion and workflow runs, and links to run cards.
// The files loaded after it add to the same StarportWorkflows object:
//   workflow-cards.js   run cards and each step's desk
//   workflow-editor.js  the library, the editor, workflow settings, saving a run as a workflow
//   workflow-mount.js   project, destination, seats and schedule
//   workflow-ledger.js  the ledger dialog
//   workflow-exam.js    exam proposals and each seat's folder and checks
// The dialog building blocks shared with agents-room.js and prompt-snippets.js live in ui-kit.js.
globalThis.StarportWorkflows = (page => {
  const tr = (source, values = {}) =>
    globalThis.StarportI18n?.t(source, values) || source.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
  const notice = text => globalThis.StarportWorkbenchNotice?.(text) || globalThis.StarportI18n?.notice(text) || text;
  const RUN_LABEL = {
    planning: '排顺序中',
    running: '运行中',
    done: '完成',
    passed: '验收通过',
    failed: '失败',
    'verify-failed': '验收未通过',
    'needs-attention': '需要处理',
    stopped: '已停止',
    proposed: '待开考',
    cancelled: '已取消'
  };
  const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

  // --- server state -------------------------------------------------------------------------
  let data = null;
  const bonds = Object.create(null);
  const bondOf = id => bonds[id] || null;
  const retiredBonds = new Set();
  function receiveBond(update) {
    const { companionId, bond, deleted } = update;
    if (deleted) { retiredBonds.add(companionId); delete bonds[companionId]; }
    if (bond && !retiredBonds.has(companionId) && (!bonds[companionId] || bond.revision >= bonds[companionId].revision)) bonds[companionId] = bond;
    if (companionId) globalThis.StarportAgentsRoom?.renderSidebarBond?.(companionId, false, update);
  }
  let status = 'loading';
  let loading = null;
  let seatClock = null;
  const seatTime = () => globalThis.performance?.now() ?? Date.now();
  let again = false;
  let reloadTimer = null;
  let redrawOnReveal = false;
  const listeners = new Set();

  function load({ fresh = false } = {}) {
    if (loading) {
      if (fresh) return loading.then(() => loading ?? load());
      again = true;
      return loading;
    }
    const room = globalThis.StarportAgentsRoom;
    const bindingEpoch = room?.chatCompanionEpoch?.();
    const chatId = scopedChatVersions() ? state.chat?.id : null;
    const path = '/workflows/state?surface=workbench' + (chatId ? '&chatId=' + encodeURIComponent(chatId) : '');
    loading = api(path)
      .then(next => {
        for (const [companionId, bond] of Object.entries(next.bonds || {})) receiveBond({ companionId, bond });
        const active = new Set((next.companions || []).map(c => c.id));
        for (const id of Object.keys(bonds)) if (!active.has(id)) delete bonds[id];
        data = next;
        seatClock = Number.isSafeInteger(next.collabServerTime) ? { server: next.collabServerTime, local: seatTime() } : null;
        if(next.chatCompanions && room) {
          room.syncChatCompanions(next.chatCompanions, bindingEpoch);
          globalThis.refreshReplyAuthorNames?.();
        }
        status = 'ready';
        if (scopedChatVersions() && (state.chat?.id ?? null) !== (chatId ?? null)) again = true;
        return true;
      })
      .catch(error => {
        // A Starport that has not been restarted since the update has no workflow routes yet.
        if (/没有这个接口|\(404\)/.test(error.message)) status = 'unavailable';
        else if (!data) status = 'error';
      })
      .finally(() => {
        loading = null;
        if (globalThis.StarportWorldDock?.coversMainView) redrawOnReveal = true;
        else for (const listener of listeners) listener();
        if (again) {
          again = false;
          load();
        }
      });
    return loading;
  }

  const scopedChatVersions = () => data?.collabChatVersionChatId !== undefined;

  function chatChanged() {
    if (scopedChatVersions() && (state.chat?.id ?? null) !== data.collabChatVersionChatId) void load();
  }

  const seatDeadline = () => seatTime() + 15000;

  async function beforeSeatDeadline(work, deadline) {
    let timer;
    try {
      return await Promise.race([work, new Promise(resolve => {
        timer = setTimeout(resolve, Math.max(0, deadline - seatTime()));
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  function reconcileSeats(deadline = seatDeadline()) {
    if (deadline <= seatTime()) return;
    return beforeSeatDeadline(load({ fresh: true }), deadline);
  }

  function receive({ reason } = {}) {
    if (reason === 'workbench' || reason === 'reconnect') {
      const room = globalThis.StarportAgentsRoom;
      room?.refreshWorldMeta?.().then(() => room.scheduleRender?.());
    }
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(load, 120);
  }

  document.addEventListener('starport-world-coverage', () => {
    if (globalThis.StarportWorldDock?.coversMainView || !redrawOnReveal) return;
    redrawOnReveal = false;
    for (const listener of listeners) listener();
  });

  async function call(path, method, body) {
    const seatWrite = body && ['PATCH','POST','PUT'].includes(method) &&
      /^\/(?:collab-mounts\/[\w-]+|chats\/[\w-]+\/collabs?|workbench\/collab-preferences\/[\w-]+)$/.test(path);
    if (seatWrite && seatClock) body = { ...body, seatWriteExpiresAt: Math.floor(seatClock.server + seatTime() - seatClock.local + 10000) };
    if (seatWrite) {
      const deadline = seatDeadline();
      const result = await beforeSeatDeadline(api(path, method, body), deadline);
      if (!result) throw new Error(tr('席位保存超时，请核对当前席位后重试'));
      await reconcileSeats(deadline);
      return result;
    }
    const result = await api(path, method, body);
    if (loading) await loading;
    await load();
    return result;
  }

  const companions = () => data?.companions || [];
  const companion = id => companions().find(c => c.id === id) || null;
  const collaborations = () => data?.collaborations || [];
  const collaboration = id => collaborations().find(template => template.id === id) || null;
  const collabMounts = () => data?.collabMounts || [];
  const collabMountsFor = chatId => collabMounts().filter(mount => mount.chatId === chatId);
  const collabMount = id => collabMounts().find(mount => mount.id === id) || null;
  const collabMountFor = chatId => collabMountsFor(chatId)[0] || null;
  const workflows = () => data?.workflows || [];
  const workflow = id => workflows().find(w => w.id === id) || null;
  const mounts = () => data?.mounts || [];
  const mountProjectId = m => m?.projectId || chatById(m?.chatId)?.project_id || null;
  const mountsFor = chatId => chatId ? mounts().filter(m => m.chatId === chatId) : [];
  const projectMountsFor = projectId => projectId ? mounts().filter(m => mountProjectId(m) === projectId) : [];
  const mount = id => mounts().find(m => m.id === id) || null;
  const runningForChat = chatId => chatId ? (data?.running || []).filter(run => run.chatId === chatId) : [];
  const busyCompanions = (runs = data?.running || []) => new Set(runs.flatMap(run => run.companions));
  // What a companion is doing now: its earliest step at work, or waiting its turn at its own desk.
  function companionWork(id, runs = data?.running || []) {
    const steps = runs.flatMap(run => run.steps || []).filter(step => step.companionId === id);
    const working = steps
      .filter(step => !step.queued && step.started)
      .sort((a, b) => Date.parse(a.started) - Date.parse(b.started))[0];
    return working ? { started: working.started } : steps.length ? { queued: true } : null;
  }
  const chatById = id => (state.chat?.id === id ? state.chat : (state.chats || []).find(c => c.id === id) || null);
  // The run card behind a run id: a call card reads its collaboration from the lead's card.
  const runCardById = id => (state.messages || []).map(message => message.details?.workflowRun).find(run => run?.id === id) || null;
  const positionsOf = wf => (wf?.stages || []).flatMap(stage => stage.positions.map(position => ({ stage, position })));

  const MAIN = Object.freeze({ id: 'main', name: '当前对话的伙伴', avatar: '伴', main: true });
  const { mentionStart } = globalThis.StarportMentionSyntax;
  function scanMentions(text, list, { main = false, refs = globalThis.StarportMentionPicker?.refs(text) || [] } = {}) {
    const source = String(text || '');
    const current = globalThis.StarportAgentsRoom?.activeCompanion?.() || null;
    return main ? StarportMentionSyntax.scanWithCurrent(source, list, refs, current, MAIN) :
      StarportMentionSyntax.scan(source, list, refs);
  }

  function parseMentions(text, list, options) {
    return scanMentions(text, list, options).hits;
  }

  function mentioned(text, list) {
    return [...new Map(parseMentions(text, list).map(hit => [hit.companion.id, hit.companion])).values()];
  }

  // --- formatting ---------------------------------------------------------------------------
  function when(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    if (date.toDateString() === new Date().toDateString()) return time;
    return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
  }

  const elapsedSeconds = (from, to) =>
    Math.max(0, Math.round(((typeof to === 'number' ? to : Date.parse(to)) - Date.parse(from)) / 1000));

  function duration(from, to = Date.now()) {
    const seconds = elapsedSeconds(from, to);
    if (seconds < 60) return tr('{s} 秒', { s:seconds });
    if (seconds < 3600) return tr('{m} 分 {s} 秒', { m:Math.floor(seconds / 60), s:seconds % 60 });
    return tr('{h} 小时 {m} 分', { h:Math.floor(seconds / 3600), m:Math.round((seconds % 3600) / 60) });
  }

  function daysText(days) {
    const sorted = [...(days || [])].sort((a, b) => a - b);
    const list = sorted.join(',');
    if (list === '1,2,3,4,5,6,7') return tr('每天');
    if (list === '1,2,3,4,5') return tr('周一至周五');
    if (list === '6,7') return tr('周末');
    return sorted.map(d => tr('周' + WEEKDAYS[d - 1])).join(globalThis.StarportI18n?.language === 'en' ? ', ' : '、');
  }

  function triggerText(trigger) {
    if (trigger?.type === 'daily') return `${daysText(trigger.days)} ${trigger.time}`;
    if (trigger?.type === 'interval') return tr(trigger.unit === 'hours' ? '每 {count} 小时' : '每 {count} 分钟', { count: trigger.every });
    return tr('手动运行');
  }

  const scheduled = m => m.trigger?.type !== 'manual';

  function oneLine(text, max = 160) {
    const line = String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#>*`_|]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return line.length > max ? line.slice(0, max) + '…' : line;
  }

  // Every reply opens with 「我负责：……」; it becomes the step's subtitle.
  function splitDuty(output) {
    const text = String(output || '');
    const match = text.match(/^\s*\**\s*我负责[:：]\s*([^\n]*)\n?/);
    if (!match) return { duty: '', body: text };
    return { duty: match[1].replace(/\*+$/, '').trim(), body: text.slice(match[0].length) };
  }

  // --- shared building blocks: ui-kit.js -----------------------------------------------------
  const { el, icon, PROVIDER_LABELS } = globalThis.StarportUI;

  // Time spent so far, counting up while the work runs. subagents.js calls tick() each second
  // along with the page's other clocks.
  const compactClocks = new WeakMap();
  const padClock = value => String(value).padStart(2, '0');
  function clockText(seconds) {
    const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
    return h ? `${h}:${padClock(m)}:${padClock(s)}` : `${m}:${padClock(s)}`;
  }

  const elapsedClock = (from, to) => clockText(elapsedSeconds(from, to));

  function updateLiveSince(node, now) {
    const from = node.getAttribute('data-live-since');
    const prefix = node.getAttribute('data-live-prefix');
    const compact = compactClocks.get(node);
    let text;
    if (compact) {
      const seconds = elapsedSeconds(from, now);
      const h = Math.floor(seconds / 3600);
      const m = Math.floor(seconds / 60) % 60;
      const s = seconds % 60;
      text = prefix + clockText(seconds);
      if (compact.target) {
        const full = h ? tr('{h} 小时 {m} 分 {s} 秒', { h, m, s })
          : m ? tr('{m} 分 {s} 秒', { m, s }) : tr('{s} 秒', { s });
        const title = [...compact.labels.map(label => tr(label)), full].join(' · ');
        if (compact.target.title !== title) compact.target.title = title;
      }
    } else {
      const elapsed = duration(from, now);
      text = prefix ? tr(prefix, { duration:elapsed }) : elapsed;
    }
    if (node.textContent !== text) node.textContent = text;
  }

  function liveSince(from, prefix = '', compact = null) {
    const node = el('span', { class: 'live-elapsed', 'data-live-since': from, 'data-live-prefix': prefix });
    if (compact) compactClocks.set(node, compact);
    updateLiveSince(node, Date.now());
    return node;
  }

  function tick() {
    const now = Date.now();
    for (const node of document.querySelectorAll('[data-live-since]:not(#agent-desks-panel[hidden] *)')) {
      updateLiveSince(node, now);
    }
  }

  // --- conversations: workflows need a saved chat ------------------------------------------
  async function ensureChat(options) {
    if (state.chat) return state.chat;
    const { chat } = await createDraftChat(options);
    state.messages = [];
    await refresh();
    return chat;
  }

  // The user's message and the run card go in place at once; the live stream keeps them current.
  function accept(chatId, { user = null, message = null }) {
    if (state.chat?.id !== chatId) return;
    for (const row of [user, message].filter(Boolean)) {
      const index = state.messages.findIndex(m => m.id === row.id);
      if (index >= 0) state.messages[index] = StarportLive.preferMessage(state.messages[index], row);
      else {
        const before = row === user && message ? state.messages.findIndex(m => m.id === message.id) : -1;
        state.messages.splice(before < 0 ? state.messages.length : before, 0, row);
      }
    }
    renderMessages();
    const conversation = $('#conversation');
    conversation.scrollTop = conversation.scrollHeight;
  }

  // The sent text leaves the composer or the conversation's saved draft (app-send.js); the
  // Mention suggestions follow the composer’s input event.
  function clearPrompt(chatId, original, receipt) {
    if (clearSentDraft(draftKey(chatId), original, receipt)) $('#prompt').dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function runBeforeSend(text, key, original) {
    try { await globalThis.StarportComposer?.beforeSend?.(text); }
    catch (error) {
      if (error?.cancelled === true) return false;
      throw error;
    }
    if (draftKey() !== key) throw new Error(tr('对话已切换，草稿已保留。'));
    if ($('#prompt').value !== original) throw new Error(tr('发送前对话或输入已改变，请检查草稿后重试'));
    return true;
  }

  function snapshotComposer() {
    const original = $('#prompt').value;
    return { original, receipt: globalThis.StarportDrafts?.capture(state.chat?.id, original),
      attachmentIds: globalThis.StarportComposer?.ids() || [] };
  }

  async function dispatch(text, { isolated = false, attachments = null } = {}) {
    const snapshot = attachments === null ? snapshotComposer() : null;
    const original = snapshot?.original ?? '';
    const refs = attachments === null ? (globalThis.StarportMentionPicker?.refs(original) || []) : [];
    if (attachments === null && text && !await runBeforeSend(text, draftKey(), original)) return;
    if (attachments === null && JSON.stringify(refs) !== JSON.stringify(globalThis.StarportMentionPicker?.refs(original) || [])) {
      throw new Error(tr('发送前对话或输入已改变，请检查草稿后重试'));
    }
    const chat = await ensureChat();
    const sentDraft = draftKey(chat.id);
    const attachmentIds = Array.isArray(attachments) ? attachments : (globalThis.StarportComposer?.ids() || []);
    const texQuote = globalThis.StarportLatexDock?.quoteParts(chat.id).join('') || '';
    const body = {
      text,
      ...(texQuote ? { texQuote } : {}),
      ...(refs.length ? { mentionRefs: refs } : {}),
      ...(isolated ? { isolated: true } : {}),
      ...(attachmentIds.length ? { attachments: attachmentIds } : {})
    };
    const receipt = snapshot?.receipt;
    if (receipt) body.draftReceipt = receipt;
    const result = await postWork('/chats/' + chat.id + '/dispatch', body);
    globalThis.StarportLatexDock?.sent(chat.id);
    if (attachments === null && attachmentIds.length) {
      if (globalThis.StarportComposer?.consume) StarportComposer.consume(attachmentIds, sentDraft);
      else globalThis.StarportComposer?.clear?.(sentDraft);
    }
    if (attachments === null) clearPrompt(chat.id, original, receipt);
    accept(chat.id, result);
    load();
    refresh().catch(() => {});
    return result;
  }

  async function runMount(mountId, text = '', { navigate = false, ...options } = {}) {
    const target = mount(mountId);
    if (!target) throw new Error(tr('这个工作流已经卸下'));
    const result = await submitRun(target.chatId, '/mounts/' + encodeURIComponent(mountId) + '/run', text,
      { ...options, intentTarget: { workflow: { mountId } } });
    if (navigate) await openWorkflowResult(result.chatId || target.chatId, result.messageId);
    return result;
  }

  async function openWorkflowResult(chatId, messageId) {
    if (!chatId) return;
    globalThis.StarportUI.closeDialog();
    if (globalThis.StarportWorldDock?.coversMainView) globalThis.StarportWorldDock.close?.();
    await openChat(chatId, { includeMessageId: messageId });
    if (messageId && state.chat?.id === chatId) await scrollToMessage(messageId);
  }

  function runCollab(chatId, text = '', { fromComposer = true, attachments = null, mountId, collabId, expectedConfig, snapshot } = {}) {
    const collabTarget = { ...(mountId ? { mountId } : collabId ? { collabId } : {}),
      ...(expectedConfig !== undefined ? { expectedConfig } : {}) };
    return submitRun(chatId, '/chats/' + encodeURIComponent(chatId) + '/collab/run', text, { fromComposer, attachments, collabTarget, intentTarget: { collab: collabTarget }, snapshot });
  }

  async function runCollabMount(mountId, text = '', options) {
    const target = collabMount(mountId);
    if (!target) throw new Error(tr('协作挂载不存在'));
    // The chat route also works while the single-mount backend is waiting for an idle update.
    return runCollab(target.chatId, text, { ...options, mountId });
  }

  // A collaboration is at work in this conversation right now.
  function collabRunning(chatId) {
    return !!chatId && (data?.running || []).some(run => run.chatId === chatId && run.kind === 'collab');
  }

  // Any collaboration, workflow, adhoc or exam run is at work in this conversation right now.
  function chatBusy(chatId) {
    return !!chatId && (data?.running || []).some(run => run.chatId === chatId && run.kind !== 'call');
  }


  // A pending intent owns the original transport, configuration and draft receipt.
  function runIntent(chatId, target, text, attachmentIds) {
    const collab = target?.collab;
    const template = collab?.collabId || collabMount(collab?.mountId)?.collabId || collab?.mountId;
    const scope = template ? ['collab', chatId, template] : target?.workflow?.mountId ? ['workflow', target.workflow.mountId] : null;
    return scope && JSON.stringify([...scope, quotedRunText(chatId, text), attachmentIds]);
  }

  const quotedRunText = (chatId, text) => text ? globalThis.StarportLatexDock?.withQuote(chatId, text) ?? text : text;
  const retryIntent = intent => globalThis.StarportWorkRequests?.retry(intent);
  const retryCollab = (chatId, collab, text, ids) => retryIntent(runIntent(chatId, { collab }, text, ids));

  function enqueueRunTarget(chatId, targetField, text = '', options = {}) {
    return submitRun(chatId, '/chats/' + encodeURIComponent(chatId) + '/queue', text,
      { fromComposer: true, ...options, intentTarget: targetField, queue: true });
  }

  function queueCollab(chatId, target, text = '', options = {}) {
    const collab = typeof target === 'string' ? { mountId: target } : target;
    return enqueueRunTarget(chatId, { collab }, text, options);
  }

  function queueWorkflow(chatId, mountId, text = '', options = {}) {
    return enqueueRunTarget(chatId, { workflow: { mountId } }, text, options);
  }

  const postWork = (path, body) => globalThis.StarportWorkRequests.post(api, path, body);
  const postQueue = (path, method, { requestId, ...payload }) => api(path, method, { ...payload, clientId: requestId });

  async function submitRun(chatId, path, text, { fromComposer = false, attachments = null, collabTarget, intentTarget, queue = false,
    snapshot = fromComposer ? snapshotComposer() : null } = {}) {
    const attachmentIds = Array.isArray(attachments) ? attachments : (snapshot?.attachmentIds ?? []);
    const intent = runIntent(chatId, intentTarget, text, attachmentIds);
    const retry = retryIntent(intent);
    if (retry) return retry;
    if (queue && intentTarget.workflow && !mount(intentTarget.workflow.mountId)) throw new Error(tr('这个工作流已经卸下'));
    const original = snapshot?.original ?? '';
    const sentDraft = draftKey(chatId);
    if (fromComposer && attachments === null && text && !await runBeforeSend(text, sentDraft, $('#prompt').value)) return;
    if (fromComposer && attachments === null && draftKey() !== sentDraft) throw new Error(tr('对话已切换，草稿已保留。'));
    const receipt = snapshot?.receipt;
    const body = {
      text: quotedRunText(chatId, text),
      ...(queue ? intentTarget : collabTarget),
      ...(queue && intentTarget.workflow && state.run?.id ? { runId: state.run.id } : {}),
      ...(receipt ? { draftReceipt: receipt } : {}),
      ...(attachmentIds.length ? { attachments: attachmentIds } : {})
    };
    return globalThis.StarportWorkRequests.post(queue ? postQueue : api, path, body, {
      intent,
      chatId,
      onAccepted(result) {
        if (queue || text || fromComposer) globalThis.StarportLatexDock?.sent(chatId);
        if (fromComposer && attachments === null && attachmentIds.length) {
          if (globalThis.StarportComposer?.consume) StarportComposer.consume(attachmentIds, sentDraft);
          else globalThis.StarportComposer?.clear?.(sentDraft);
        }
        if (fromComposer) clearPrompt(chatId, original, receipt);
        if (queue) {
          if (Array.isArray(result?.queue) && state.chat?.id === chatId) {
            if (typeof liveSync !== 'undefined' && liveSync?.receive) {
              liveSync.receive({ chatId, queue: result.queue, queueVersion: result.queueVersion,
                queuePaused: result.queuePaused, queuePauseReason: result.queuePauseReason });
            } else {
              state.queue = result.queue;
              state.queueVersion = result.queueVersion ?? state.queueVersion;
              state.queuePaused = result.queuePaused ?? result.queue.some(row => row.state === 'held');
              state.queuePauseReason = state.queuePaused ? result.queuePauseReason ?? null : null;
            }
            renderMessages();
          }
        } else {
          accept(result.chatId || chatId, result);
          if (text || fromComposer) refresh().catch(() => {});
        }
        load();
      }
    });
  }

  function stopRun(runId) {
    return api('/workflow-runs/' + runId + '/stop', 'POST', {}).then(() => toast(tr('正在停止…')));
  }

  // An exam proposed by the conversation's model starts only from the user's button on its card.
  const examAction = action => (chatId, messageId, body = {}) =>
    call('/chats/' + chatId + '/exams/' + messageId + '/' + action, 'POST', body).then(result => {
      if (result?.message) accept(chatId, { message: result.message });
      return result;
    });
  const startExam = examAction('start');
  const cancelExam = examAction('cancel');

  // --- run card references ------------------------------------------------------------------
  async function scrollToMessage(id) {
    const chatId = (typeof state !== 'undefined') ? state.chat?.id : undefined;
    if (!globalThis.findMessageTarget?.(id) && typeof loadOlderMessages === 'function') {
      await loadOlderMessages({ includeMessageId: id });
    }
    if (typeof state !== 'undefined' && state.chat?.id !== chatId) return;
    const found = globalThis.findMessageTarget?.(id, { open: true });
    if (!found) return;
    const { row, target } = found;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    for (const node of new Set([row, target])) {
      node.classList.remove('wf-flash');
      void node.offsetWidth;
      node.classList.add('wf-flash');
    }
  }

  // The conversation reply links back to the run card.
  function cardRef(messageId) {
    return el(
      'button',
      { type: 'button', class: 'wf-ref', title: tr('回到这次点名的卡片'), onclick: () => scrollToMessage(messageId) },
      [icon('reply'), el('span', { text: tr('来自点名') })]
    );
  }
  function refChip(ref) {
    return el(
      'button',
      { type: 'button', class: 'wf-ref', title: tr('回到这次运行'), onclick: () => scrollToMessage(ref.messageId) },
      [icon('reply'), el('span', { text: tr('回复 {label}', { label: ref.label || tr('一次运行') }) })]
    );
  }

  // --- message bodies -------------------------------------------------------------------------
  // Run output, desks and the changelog are drawn with the chat page's own el / t / markdown
  // (app.js and app-messages.js load before this file), so they look like ordinary messages.
  // Tests load this file without the page; there the text stays plain.
  function renderMarkdown(text, plain = body => el('div', { class: 'message-body', text: body })) {
    return page ? page.markdown(text) : plain(text);
  }

  return {
    load,
    chatChanged,
    reconcileSeats,
    seatDeadline,
    receive,
    receiveBond,
    bondOf,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get data() {
      return data;
    },
    get status() {
      return status;
    },
    companion,
    companions,
    workflow,
    workflows,
    mount,
    mounts,
    mountsFor,
    mountProjectId,
    projectMountsFor,
    runningForChat,
    busyCompanions,
    companionWork,
    liveSince,
    elapsedClock,
    tick,
    positionsOf,
    MAIN,
    parseMentions,
    scanMentions,
    mentionStart,
    mentioned,
    triggerText,
    scheduled,
    when,
    oneLine,
    splitDuty,
    RUN_LABEL,
    PROVIDER_LABELS,
    refChip,
    cardRef,
    scrollToMessage,
    ensureChat,
    dispatch,
    runMount,
    openWorkflowResult,
    runCollab,
    snapshotComposer,
    collaborations,
    collaboration,
    collabMounts,
    collabMountFor,
    collabMountsFor,
    collabMount,
    runCollabMount,
    retryCollab,
    collabRunning,
    chatBusy,
    queueCollab,
    queueWorkflow,
    stopRun,
    startExam,
    cancelExam,
    call,
    // Used by the workflow-*.js files.
    tr,
    notice,
    page,
    renderMarkdown,
    WEEKDAYS,
    chatById,
    runCard: runCardById,
    duration
  };
})(typeof markdown === 'function' ? { el, t, markdown } : null);
