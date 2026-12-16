'use strict';

// A companion step's process inside its run card, drawn like the current companion's: the same
// collapsible view (activity.js), with the full prompt it was given on top. @ replies keep the
// answer in this view throughout the turn. Other cards render their own completed output.
(() => {
  const Workflows = globalThis.StarportWorkflows;
  const { el, PROVIDER_LABELS } = globalThis.StarportUI;
  const { tr, page } = Workflows;
  const STATUS = { running: 'running', done: 'complete', failed: 'error', stopped: 'interrupted' };
  // deskChatId:deskMessageId → cached turn, prompt and loading state.
  const turns = new Map();
  const timers = new Map();
  const nativeNodes = new WeakMap();
  let nativeReadScheduled = false;

  const tools = () => page || { el, t: tr, markdown: text => el('div', { class: 'message-body', text }) };

  // The step's own record of its turn, shown until the turn itself has been read.
  function stub(step) {
    return {
      id: step.deskMessageId,
      role: 'assistant',
      provider: step.provider,
      content: '',
      status: STATUS[step.status] || 'complete',
      created: step.started,
      details: { endedAt: step.ended ? Date.parse(step.ended) : undefined }
    };
  }

  function deskKey(step) {
    return step.deskChatId && step.deskMessageId ? step.deskChatId + ':' + step.deskMessageId : null;
  }

  function rememberTurn(key, step) {
    const turn = turns.get(key) || {};
    turns.delete(key);
    turns.set(key, Object.assign(turn, { step }));
    // Keep the turns cards showed most recently.
    for (const [old, entry] of turns) {
      if (turns.size <= 200) break;
      if (!entry.loading && !entry.outlineLoading) turns.delete(old);
    }
    return turn;
  }

  function stepNativeTree(step, scope) {
    const key = deskKey(step);
    if (!key || !globalThis.StarportActivity) return null;
    rememberTurn(key, step);
    const node = el('div', { class: 'wf-desk-native', 'data-desk-key': key, 'data-desk-native': '' });
    nativeNodes.set(node, { scope, step });
    drawNative(node, key, scope);
    scheduleNativeReads();
    return node;
  }

  function stepNativeCount(step) {
    const message = turns.get(deskKey(step))?.message;
    return message ? globalThis.StarportActivity?.nativeCount(message) || 0 : 0;
  }

  function shown(step, turn) {
    let message = turn.message || stub(step);
    // The stream missed the end of the turn: follow the step until the final turn is read.
    if (message.status === 'running' && step.status !== 'running') {
      turn.stale = true;
      const own = stub(step);
      message = { ...message, status: own.status, details: { ...message.details, endedAt: own.details.endedAt } };
    }
    if (turn.replyOutput != null && step.status !== 'running') {
      return { ...message, details: { ...message.details, finalAnswer: turn.replyOutput } };
    }
    if (turn.fullReply && step.output && !StarportActivityModel.answer(message).text)
      return { ...message, content: step.output };
    return message;
  }

  function nativeView(key, scope) {
    const turn = turns.get(key);
    if (!turn?.message) return null;
    const { el, t, markdown } = tools();
    return globalThis.StarportActivity.nativeCallTree(shown(turn.step, turn), {
      el, t, markdown, scope, onAgentOpen: () => {
        if (turn.message.deferredTrace) load(key);
      }
    });
  }

  function drawNative(node, key, scope) {
    const tree = nativeView(key, scope);
    node.replaceChildren(...(tree ? [tree] : []));
    node.dataset.nativeCount = tree?.dataset.agentCount || '0';
  }

  function updateNativeTotal(tree) {
    const total = tree?.querySelector(':scope > summary [data-desk-native-total]');
    if (!total) return;
    const counts = new Map([...tree.querySelectorAll('[data-native-count]')]
      .map(node => [node.dataset.deskKey, Number(node.dataset.nativeCount)]));
    const count = [...counts.values()].reduce((sum, value) => sum + value, 0);
    total.hidden = count === 0;
    total.textContent = count ? tr(count === 1 ? '1 个子任务' : '{count} 个子任务', { count }) : '';
  }

  function scheduleNativeReads() {
    if (nativeReadScheduled) return;
    nativeReadScheduled = true;
    setTimeout(() => {
      nativeReadScheduled = false;
      if (globalThis.StarportWorldDock?.coversMainView) return;
      for (const node of document.querySelectorAll('[data-desk-native]')) {
        if (node.closest('details:not([open]),[hidden]')) continue;
        const key = node.dataset.deskKey;
        const turn = turns.get(key) || rememberTurn(key, nativeNodes.get(node).step);
        if (turn.message && !turn.stale) continue;
        // A live baseline must accept incremental packets. Saved turns only need their outline.
        if (turn.step.status === 'running') load(key);
        else loadOutline(key, turn);
      }
    }, 0);
  }

  function showAssignment(node, task, markdown) {
    if (typeof task !== 'string' || !task.trim()) return node;
    const workflow = node.querySelector(':scope > .native-workflow');
    const heading = workflow?.querySelector(':scope > summary');
    const label = heading?.querySelector('.workflow-label');
    if (label) label.textContent = tr('查看任务过程');
    if (!heading || workflow.querySelector(':scope > .wf-received-assignment')) return node;
    // Keep the assignment across incremental updates to the activity rows below it.
    const section = el('section', { class: 'wf-received-assignment' });
    heading.after(section);
    const populate = () => {
      if (!workflow.open) return;
      section.append(el('div', { class: 'wf-assignment-label', text: tr('收到的分工') }), markdown(task));
      workflow.removeEventListener('toggle', populate);
    };
    workflow.addEventListener('toggle', populate);
    populate();
    return node;
  }

  function lead(step, turn) {
    const { el } = tools();
    const label = PROVIDER_LABELS[step.provider] || step.provider;
    const nodes = [
      el('p', {
        class: 'wf-desk-note',
        text: [label, step.model, tr('无人值守：需要审批的操作自动拒绝，提问自动跳过。')].filter(Boolean).join(' · ')
      })
    ];
    if (turn.prompt) {
      const prompt = el('details', { class: 'wf-desk-prompt' }, [
        el('summary', { text: tr('交给 {name} 的完整提示', { name: step.companionName }) }),
        el('pre', { text: turn.prompt })
      ]);
      prompt.open = !!turn.promptOpen;
      prompt.ontoggle = () => {
        turn.promptOpen = prompt.open;
      };
      nodes.unshift(prompt);
    }
    if (turn.error) nodes.push(el('p', { class: 'wf-step-error', text: turn.error }));
    return nodes;
  }

  function view(key) {
    const turn = turns.get(key);
    const step = turn.step;
    const { el, t, markdown } = tools();
    const node = globalThis.StarportActivity.render(shown(step, turn), {
      el,
      t,
      markdown,
      chatId: step.deskChatId,
      answer: turn.fullReply || turn.replyOutput !== null || step.status === 'running',
      autoOpen: false,
      defaultOpen: turn.defaultOpen,
      nativeTree: true,
      hideAgents: turn.hideAgents,
      collapseButton: true,
      pending: (!turn.message || !!turn.message.deferredTrace) && !turn.error,
      lead: () => lead(step, turn),
      onOpen: () => load(key)
    });
    return showAssignment(node, turn.assignment, markdown);
  }

  function processBlock(step, replyOutput = null,
    { defaultOpen = false, fullReply = false, hideAgents = false, assignment, scope } = {}) {
    if (!globalThis.StarportActivity) return null;
    const key = deskKey(step);
    if (!key) {
      if (!assignment) return null;
      const { el, t, markdown } = tools();
      const message = { ...stub(step), id: scope, content: replyOutput ?? (fullReply ? step.output || '' : '') };
      const node = globalThis.StarportActivity.render(message, {
        el, t, chatId: 'assignment', markdown,
        answer: fullReply || replyOutput !== null, autoOpen: false, collapseButton: true, lead: () => []
      });
      return showAssignment(node, assignment, markdown);
    }
    const turn = Object.assign(rememberTurn(key, step), { replyOutput, defaultOpen, fullReply, hideAgents, assignment });
    // The streamed answer must be available before the reader opens the activity.
    if (replyOutput !== null && step.status === 'running' && !turn.message) load(key);
    return el('div', { class: replyOutput === null ? 'wf-step-process' : 'wf-reply-content', 'data-desk-key': key }, [view(key)]);
  }

  async function loadOutline(key, turn) {
    if (turn.loading || turn.outlineLoading || Date.now() - (turn.outlineAt || 0) < 3000) return;
    turn.outlineLoading = true;
    const [desk, id] = key.split(':');
    try {
      const { message } = await api('/desks/' + desk + '/turns/' + id + '/outline');
      turn.message = StarportLive.preferMessage(turn.message, message);
      turn.stale = false;
      patch(key, 0);
    } catch {
      // The desk may have been removed. The parent call still has its own saved reply.
    } finally {
      turn.outlineLoading = false;
      turn.outlineAt = Date.now();
    }
  }

  async function load(key) {
    const turn = turns.get(key);
    if (!turn || turn.loading || (turn.loaded && !turn.stale)) return;
    // At most one read every few seconds: a turn still finishing on the server stays stale a moment.
    // A finished turn shown open without its process log is read once the few seconds are up.
    if (Date.now() - (turn.at || 0) < 3000) {
      if ((turn.stale || turn.message?.deferredTrace) && !turn.retry) {
        turn.retry = setTimeout(() => { turn.retry = null; load(key); }, 3000);
      }
      return;
    }
    turn.loading = true;
    const [desk, id] = key.split(':');
    try {
      const data = await api('/desks/' + desk + '/turns/' + id);
      turn.prompt = data.prompt;
      turn.message = turn.message ? StarportLive.preferMessage(turn.message, data.message) : data.message;
      turn.loaded = true;
      turn.stale = false;
      turn.error = '';
    } catch (error) {
      turn.error = error.message;
    } finally {
      turn.loading = false;
      turn.at = Date.now();
      patch(key, 0);
    }
  }

  // live.js passes on packets for chats other than the open one; a desk's turn is one of them.
  // A running turn comes as what changed since the last push; a turn not read yet, or missing an earlier
  // push, is read again.
  function deskMessage(chatId, message, change) {
    const key = chatId + ':' + (message || change)?.id;
    const turn = turns.get(key);
    if (!turn) return;
    if (!message) {
      message = StarportLive.applyPatch(turn.message, change);
      if (message === turn.message) return;
      if (!message) {
        turn.stale = true;
        if (turn.loaded) load(key);
        else scheduleNativeReads();
        return;
      }
    }
    turn.message = turn.message ? StarportLive.preferMessage(turn.message, message) : message;
    // The finished turn is sent without its process log, which is read again when shown open.
    if (turn.message.deferredTrace) turn.loaded = false;
    patch(key);
  }

  // Redraw one turn in place, at most four times a second, keeping what is open and focused.
  function patch(key, delay = 250) {
    if (timers.has(key)) {
      if (delay) return;
      clearTimeout(timers.get(key));
    }
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        const nodes = document.querySelectorAll('[data-desk-key="' + CSS.escape(key) + '"]');
        if (globalThis.StarportWorldDock?.coversMainView || !nodes.length || !turns.has(key)) return;
        const conversation = document.querySelector('#conversation');
        const atBottom = conversation && (typeof isConversationAtBottom === 'function'
          ? isConversationAtBottom(conversation)
          : conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 110);
        const trees = new Set();
        for (const node of nodes) {
          StarportActivity.remember(node);
          const native = nativeNodes.get(node);
          if (native) {
            drawNative(node, key, native.scope);
            trees.add(node.closest('.wf-call-tree.wf-direct-calls'));
          } else node.replaceChildren(view(key));
          StarportActivity.restoreFocus(node);
        }
        for (const tree of trees) updateNativeTotal(tree);
        if (atBottom) conversation.scrollTo({ top: conversation.scrollHeight, behavior: 'instant' });
      }, delay)
    );
  }

  document.addEventListener('starport-world-coverage', () => {
    if (globalThis.StarportWorldDock?.coversMainView) return;
    for (const node of document.querySelectorAll('[data-desk-key]')) patch(node.dataset.deskKey, 0);
    scheduleNativeReads();
  });
  document.addEventListener('toggle', event => {
    if (event.target.open && event.target.matches('.wf-call-tree:not(.wf-native-tree)')) scheduleNativeReads();
  }, true);

  Object.assign(Workflows, { processBlock, stepNativeTree, stepNativeCount, scheduleNativeReads, updateNativeTotal, deskMessage, showAssignment });
})();
