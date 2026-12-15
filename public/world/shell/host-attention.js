const labels = { approval: '等待审批', question: '需要回答' };

export function resolveAttentionTarget({ hubState, worldState }, id) {
  const route = worldState.attentionTargets?.find(row => row.chatId === id);
  const desk = worldState.deskChats?.find(row => row.chatId === id || row.deskChatId === id || row.id === id);
  const chat = hubState.chats.find(row => row.id === (route?.parentChatId || desk?.parentChatId || id));
  if (!chat || chat.options?.desk) return null;
  return { chat, chatId: id };
}

export function attentionKinds(packet) {
  const kinds = new Set();
  const { patch } = packet;
  const values = [packet, packet.run, packet.message?.details, patch, patch?.fields, patch?.details,
    patch?.fields?.details, patch?.appendDetails, patch?.fields?.appendDetails];
  for (const value of values) {
    if (value?.questions?.length || value?.asking?.includes?.(packet.chatId)) kinds.add('question');
    if (value?.awaitingApproval?.includes?.(packet.chatId)) kinds.add('approval');
    for (const item of Array.isArray(value?.approvals) ? value.approvals : []) kinds.add(item?.kind === 'question' ? 'question' : 'approval');
  }
  return kinds;
}

export function createHostAttention({ dialog, state, active, canReturnToHub = active, setPaused, process, closeOverlays, returnToHub, report, translate = text => text }) {
  let notices = new Map();
  let handling = null;
  let routing = false;
  let acknowledged = null;
  let reofferAcknowledged = false;
  let shownKey = '';
  let armed = false;
  const title = dialog.querySelector('h2');
  const summary = dialog.querySelector('[data-location]');
  const action = dialog.querySelector('[data-process]');
  const exit = dialog.querySelector('[data-return]');

  const pending = () => [...notices.values()].filter(row => row.key !== handling && row.key !== acknowledged);
  const blocking = () => routing || !!pending().length;
  function update() {
    if (!notices.size) armed = false;
    if (notices.size && active()) armed = true;
    const next = armed ? pending()[0] : null;
    if (!next) {
      if (dialog.open) dialog.close();
      shownKey = '';
      setPaused(blocking(), armed);
      return;
    }
    setPaused(true, armed);
    const target = resolve(next.chatId);
    const showKey = JSON.stringify([next.key, notices.size, target?.chat.title]);
    if (shownKey !== showKey) {
      shownKey = showKey;
      const count = translate('{count} 项待处理').replace('{count}', notices.size);
      title.textContent = translate(labels[next.kind]) + (notices.size > 1 ? ' · ' + count : '');
      summary.textContent = target
        ? target.chat.title || translate('对话')
        : translate('正在确认提醒来自哪个对话');
      action.disabled = !target;
      action.textContent = translate('立即处理');
    }
    exit.hidden = !canReturnToHub();
    if (!dialog.open) {
      closeOverlays();
      dialog.showModal();
      action.focus({ preventScroll: true });
    }
  }
  function resolve(id) { return resolveAttentionTarget(state(), id); }
  function dismiss() {
    armed = false;
    handling = null;
    shownKey = '';
    if (dialog.open) dialog.close();
  }
  action.onclick = async () => {
    const next = pending()[0];
    const target = next && resolve(next.chatId);
    if (!target) return;
    handling = next.key;
    routing = true;
    dialog.close();
    try {
      if (!await process(target)) handling = null;
    } catch (error) {
      handling = null;
      report(error);
    } finally {
      routing = false;
    }
    update();
  };
  exit.onclick = () => { dismiss(); returnToHub(); };
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!active()) dismiss();
  });
  return {
    record(packet) {
      if (!packet.chatId) return;
      for (const kind of attentionKinds(packet)) {
        const key = packet.chatId + '/' + kind;
        notices.set(key, { key, chatId: packet.chatId, kind });
      }
      update();
    },
    reconcile(hubState) {
      const current = new Map();
      for (const [key, kind] of [['awaitingApproval', 'approval'], ['asking', 'question']]) {
        for (const chatId of hubState[key] || []) {
          const key = chatId + '/' + kind;
          current.set(key, { key, chatId, kind });
        }
      }
      notices = current;
      if (!notices.has(handling)) handling = null;
      if (reofferAcknowledged || !notices.has(acknowledged)) acknowledged = null;
      reofferAcknowledged = false;
      update();
    },
    update, dismiss,
    localize() {
      exit.textContent = translate('返回客厅');
      shownKey = '';
      if (dialog.open) update();
    },
    get blocking() { return blocking(); },
    handleKey(event, code) {
      if (!dialog.open || event.code !== code) return false;
      event.preventDefault();
      if (!event.repeat && !action.disabled) action.click();
      return true;
    },
    returnFromWorkbench({ reofferPending = false } = {}) {
      if (handling) {
        acknowledged = handling;
        reofferAcknowledged = reofferPending;
      }
      handling = null;
      update();
    },
  };
}
