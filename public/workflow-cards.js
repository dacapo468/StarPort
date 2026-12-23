'use strict';

// Run cards: one card per workflow or @companion run in the conversation. Each step shows its
// companion's process inline (workflow-process.js). Part of StarportWorkflows (workflows.js).
(() => {
  const Workflows = globalThis.StarportWorkflows;
  const { el, icon, avatar, previewAvatars, replyHeader, textAction, PROVIDER_LABELS } = globalThis.StarportUI;
  const {
    tr,
    notice,
    renderMarkdown,
    RUN_LABEL,
    companion,
    mount,
    when,
    duration,
    oneLine,
    splitDuty,
    stopRun,
    liveSince,
    elapsedClock
  } = Workflows;
  const STEP_LABEL = { waiting: '等待', running: '工作中', done: '完成', failed: '失败', stopped: '已停止' };
  const TRIGGER_LABEL = { collab: '协作', schedule: '定时', catchup: '补跑', manual: '手动', dispatch: '点名', call: '调用' };
  const LIVE = ['planning', 'running'];
  const stepName = step => step.companionName;

  function roleLabel(run, id, label, step = null) {
    if (globalThis.StarportI18n?.language === 'en' && step?.instanceLabelEn && step.instanceLabel === label) {
      return step.instanceLabelEn;
    }
    const role = id && run.collabId && Workflows.collaboration(run.collabId)?.roles?.find(item => item.id === id);
    if (!role || !label) return label;
    if (role.name === label) return Workflows.collabName?.(role) || label;
    if (label.startsWith(role.name + '-')) {
      return (Workflows.collabName?.(role) || role.name) + label.slice(role.name.length);
    }
    return label;
  }

  function mentionLabel(run, label) {
    const roles = run.collabId && Workflows.collaboration(run.collabId)?.roles;
    if (!roles || !label) return label;
    for (const role of roles) {
      if (role.name === label) return Workflows.collabName?.(role) || label;
      if (label.startsWith(role.name + '-')) {
        return (Workflows.collabName?.(role) || role.name) + label.slice(role.name.length);
      }
    }
    return label;
  }

  const matchesTemplateName = (template, stored) => !!template && (
    template.name === stored ||
    (template.id === 'builtin_swarm' && template.nameEn === "All hands! Let's roll!" && stored === "All hands! / Let's roll!") ||
    (template.id === 'builtin_all_hands' && template.name === '军师点头再动手' && ['伙计们！出动！', "All hands! / Let's roll!"].includes(stored))
  );

  function cardCompanion(step, msg) {
    const current = companion(step.companionId);
    const matches = !current && step.companionName
      ? Workflows.companions().filter(person => person.name === step.companionName) : [];
    // Imported runs can carry ids from a different installation.
    const person = current || (matches.length === 1 ? matches[0] : null);
    const chat = typeof state === 'object' ? state?.chat : null;
    const fallback = StarportMentionTurns.attended(step) && (!stepName(step) || stepName(step) === Workflows.MAIN.name)
      ? (step.provider && typeof replyAuthor === 'function' ? replyAuthor(step.provider) : { name: tr('伙伴') }) : null;
    const appearance = fallback || (person && chat && msg && chat.id === msg.chat_id && Workflows.companion(person.id))
      || person || { ...step, ...step.spec };
    const name = fallback?.name || stepName(step) || appearance.name || PROVIDER_LABELS[step.provider] || '';
    const mark = appearance.avatar;
    return { ...appearance, name, avatar: mark && mark !== '·' ? mark : Array.from(name.trim())[0] || '?' };
  }

  // A step waiting for its companion to finish an earlier request at the same desk.
  const queued = step => step.status === 'running' && !!step.queued;
  const workingCall = step => step?.status === 'running' && !queued(step);
  const stalled = step => step.status === 'running' && !queued(step) && !!step.runtime?.stalled;
  const stopping = step => step.status === 'running' && ['deadline', 'idle-stop'].includes(step.checkpoint?.reason);
  function stepLabel(step) {
    if (queued(step)) return '排队中';
    if (stopping(step)) return '正在停止…';
    return stalled(step) ? '未收到新活动' : STEP_LABEL[step.status] || step.status;
  }

  const idleNotice = /^连续 \d+ 分钟未收到新活动，/;
  const deadlineNotice = /^即将达到你设置的 \d+ 分钟时限，/;
  const stopNotice = /^(?:达到你设置的 \d+ 分钟时限，正在停止；|连续 \d+ 分钟没有任何活动，正在停止并以失败交回；)/;
  function stepNotices(step) {
    const notes = step.notes || [];
    const history = notes.filter(note => note !== '已收到新的活动，伙伴继续工作。' &&
      !idleNotice.test(note) && !deadlineNotice.test(note) && !stopNotice.test(note)).slice(-6);
    if (step.status !== 'running' || queued(step)) return history;
    const current = stopping(step) ? notes.findLast(note => stopNotice.test(note))
      : stalled(step) ? notes.findLast(note => idleNotice.test(note))
      : notes.findLast(note => deadlineNotice.test(note));
    if (current) history.push(current);
    return history;
  }
  // Meta parts joined by dots; a part may be a live clock rather than text.
  const metaParts = parts => parts.filter(Boolean).flatMap((part, i) => (i ? [' · ', part] : [part]));

  const expanded = new Map();
  const fullSteps = new Set();
  const callTrees = new Map();
  const openCallFolds = new Set();
  const CALL_INDENT_LEVELS = 3;

  function closeAtHeading(heading, close, anchor) {
    if (typeof collapseAtHeading === 'function') collapseAtHeading(heading, close, anchor);
    else close();
  }

  function collapseButton(heading, close, anchor, outer = false) {
    return el('button', { type: 'button', class: 'room-text-action ' + (outer ? 'wf-card-collapse' : 'wf-disclosure-collapse'),
      text: tr('收起'), onclick: () => closeAtHeading(heading, close, anchor) });
  }

  const firstTaskLine = task => typeof task === 'string' ? task.split(/\r?\n/).find(line => line.trim())?.trim() : '';

  function assignmentPreview(task) {
    const line = firstTaskLine(task);
    return line ? el('p', { class: 'wf-assignment-preview', text: line }) : null;
  }

  function callForest(items, idOf, parentOf) {
    const nodes = new Map();
    for (const item of items) {
      const id = idOf(item);
      if (!nodes.has(id)) nodes.set(id, { id, item, children: [] });
    }
    const roots = [];
    for (const node of nodes.values()) {
      const parent = nodes.get(parentOf(node.item));
      const visited = new Set([node]);
      let ancestor = parent;
      while (ancestor && !visited.has(ancestor)) {
        visited.add(ancestor);
        ancestor = nodes.get(parentOf(ancestor.item));
      }
      if (parent && !ancestor) parent.children.push(node);
      else roots.push(node);
    }
    return { roots, count: nodes.size };
  }

  function callRow(node, depth, render, showDepth = depth > CALL_INDENT_LEVELS) {
    const level = showDepth ? el('small', { class: 'wf-call-depth', text: tr('第 {depth} 层', { depth }) }) : null;
    return el('div', { class: 'wf-call-branch', 'data-call-depth': depth }, [render(node.item, level)]);
  }

  function callFold(key, middle, depth, render, failed) {
    const foldKey = key + ':fold:' + middle[0].id;
    const bodyId = 'wf-call-fold-' + foldKey;
    const rows = middle.map((node, index) => callRow(node, depth + index, render, true));
    const firstError = middle.findIndex(node => failed(node.item));
    const open = openCallFolds.has(foldKey);
    const body = el('div', { class: 'wf-call-fold-body', id: bodyId, hidden: !open }, rows);
    const toggle = el('button', {
      type: 'button', class: 'wf-call-fold-toggle', 'aria-expanded': String(open),
      'aria-controls': bodyId, 'data-activity-focus': foldKey
    }, [icon('chevron', 'wf-chevron'), tr(middle.length === 1 ? '中间 1 层' : '中间 {count} 层', { count: middle.length })]);
    function setOpen(next) {
      if (next) openCallFolds.add(foldKey);
      else openCallFolds.delete(foldKey);
      body.hidden = !next;
      toggle.setAttribute('aria-expanded', String(next));
      if (next) Workflows.scheduleNativeReads?.();
    }
    toggle.onclick = () => body.hidden ? setOpen(true) : closeAtHeading(toggle, () => setOpen(false));
    body.append(collapseButton(toggle, () => setOpen(false)));
    const error = firstError < 0 ? null : el('button', {
      type: 'button', class: 'wf-call-fold-error', text: tr('查看第 {depth} 层错误', { depth: depth + firstError }),
      'aria-controls': bodyId, 'data-activity-focus': foldKey + ':error',
      onclick: () => {
        setOpen(true);
        const row = rows[firstError];
        const control = row.querySelector('.wf-direct-call-head, .wf-call-toggle');
        const details = control?.parentElement;
        const scrollToError = () => {
          const target = row.querySelector('.wf-step-error') || row;
          globalThis.cancelStickToBottom?.();
          target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        };
        const closedDetails = details?.matches('details:not([open])');
        // A direct call populates its details on the native toggle event.
        if (closedDetails) details.addEventListener('toggle', scrollToError, { once: true });
        if (closedDetails || control?.getAttribute('aria-expanded') === 'false') control.click();
        control?.focus({ preventScroll: true });
        if (!closedDetails) scrollToError();
      }
    });
    return el('div', { class: 'wf-call-fold', 'data-call-fold-count': middle.length }, [
      el('div', { class: 'wf-call-fold-head' }, [toggle, error]), body
    ]);
  }

  function callTree(key, live, forest, render, failed, working) {
    if (!forest.count) return null;
    const previous = callTrees.get(key);
    const open = previous?.live && !live ? false : previous?.open ?? live;
    callTrees.set(key, { live, open });
    const summary = el('summary', { class: 'wf-call-tree-head', 'data-activity-focus': key }, [
      icon('chevron', 'wf-chevron'), tr('伙伴调用'),
      el('small', { text: tr('{count} 次调用', { count: forest.count }) }),
      el('small', { 'data-desk-native-total': '', hidden: true })
    ]);
    function branch(node, depth = 1) {
      const middle = [];
      // Keep junctions and leaves visible. Only a single-child chain can be folded.
      if (depth >= CALL_INDENT_LEVELS) {
        while (node.children.length === 1) {
          middle.push(node);
          [node] = node.children;
        }
      }
      const level = depth + middle.length;
      const row = callRow(node, level, render);
      if (node.children.length) {
        row.append(el('div', {
          class: level >= CALL_INDENT_LEVELS ? 'wf-call-children wf-call-flat' : 'wf-call-children'
        }, node.children.flatMap(child => branch(child, level + 1))));
      }
      // A finished tail can leave an earlier call as the deepest one still working.
      const lastWorking = live && !working(node.item) ? middle.findLastIndex(entry => working(entry.item)) : -1;
      const before = lastWorking < 0 ? middle : middle.slice(0, lastWorking);
      const rows = before.length ? [callFold(key, before, depth, render, failed)] : [];
      if (lastWorking >= 0) {
        const workingDepth = depth + lastWorking;
        rows.push(callRow(middle[lastWorking], workingDepth, render, true));
        const after = middle.slice(lastWorking + 1);
        if (after.length) rows.push(callFold(key, after, workingDepth + 1, render, failed));
      }
      rows.push(row);
      return rows;
    }
    const rows = el('div', { class: 'wf-call-rows' }, forest.roots.flatMap(node => branch(node)));
    const tree = el('details', { class: 'wf-call-tree wf-direct-calls' }, [summary, rows]);
    const close = () => {
      tree.open = false;
      callTrees.set(key, { live, open: false });
    };
    summary.onclick = event => {
      if (!tree.open) return;
      event.preventDefault();
      closeAtHeading(summary, close);
    };
    rows.append(collapseButton(summary, close));
    tree.open = open;
    Workflows.updateNativeTotal?.(tree);
    tree.ontoggle = () => {
      if (tree.isConnected) callTrees.set(key, { live, open: tree.open });
    };
    return tree;
  }

  const orchestrated = run => run.kind === 'collab' && run.collabEngine === 'orchestrate';
  const swarmed = run => run.kind === 'collab' && run.collabEngine === 'swarm';
  const stagedCouncil = run => run.collabEngine === 'council' && run.steps?.some(step => step.stageName);
  const stepKey = (msg, step) => `${msg.chat_id || ''}:${msg.details.workflowRun.id}:${step.callId || (step.key + ':' + (step.attempt || 0) + ':' + (step.order || 0))}`;
  const endedAt = step => typeof step.ended === 'number' ? step.ended : Date.parse(step.ended) || 0;

  function stepCaption(run, step) {
    const caller = step.caller;
    if (!caller?.name) return '';
    const qualify = (name, id, role, gear) => {
      const seats = new Set((run.steps || []).filter(item => item.companionId === id).map(item => item.roleId || item.positionId));
      const detail = [
        seats.size > 1 || caller.name === step.companionName ? role : '',
        gear && gear !== '默认档' ? tr(gear) : ''
      ].filter(value => value && value !== name);
      return [name, ...new Set(detail)].join(' · ');
    };
    const from = qualify(caller.name, caller.id, roleLabel(run, caller.roleId, caller.roleName), caller.gearName);
    const to = qualify(stepName(step), step.companionId, roleLabel(run, step.roleId || step.positionId, step.label), step.gearName);
    const count = step.callSeq ? ' · ' + tr('第 {count} 次', { count: step.callSeq }) : '';
    return `${from} → ${to}${count}`;
  }

  // A call made inside a collaboration carries the collaboration on its own card, even when
  // other messages sit between it and the lead's. The name comes from that run's template,
  // never from a fixed default.
  function callCollab(run) {
    if (run.kind !== 'call' || !run.collabRunId) return null;
    const lead = Workflows.runCard?.(run.collabRunId) || null;
    const collabId = run.collabId || lead?.collabId;
    const template = collabId ? Workflows.collaboration?.(collabId) : null;
    const stored = run.collabName || lead?.collabName || '';
    const name = template && (!stored || matchesTemplateName(template, stored))
      ? Workflows.collabName?.(template) || stored
      : stored;
    return { name };
  }

  // A completed council can synthesize results even if a panelist failed.
  function failedRun(run) {
    if (['failed', 'verify-failed', 'needs-attention'].includes(run.status)) return true;
    if (run.kind === 'collab') return false;
    return run.kind !== 'exam' && (run.steps || []).some(s => s.status === 'failed');
  }

  // Exams limit each seat; workflows limit each step.
  function limitText(run, minutes, isCall = false) {
    if (typeof minutes !== 'number' || (!minutes && (isCall || ['adhoc', 'call', 'collab'].includes(run.kind)))) return '';
    if (run.kind === 'exam') return minutes ? tr('限时 {minutes} 分钟', { minutes }) : tr('不限时');
    return minutes ? tr('单步限时 {minutes} 分钟', { minutes }) : tr('不限总时长');
  }

  function cardKind(run, inCollab) {
    return inCollab
      ? ['collab', '协作']
      : run.kind === 'adhoc' || run.kind === 'call'
        ? ['at', run.kind === 'call' ? '调用' : '伙伴']
        : run.kind === 'exam'
          ? ['exam', '考场']
          : run.kind === 'collab' ? ['collab', '协作'] : ['flow', '工作流'];
  }

  function cardHeader(msg) {
    const run = msg.details.workflowRun;
    if (run.kind === 'adhoc' || run.kind === 'call' && !callCollab(run)) return null;
    const kind = cardKind(run, callCollab(run));
    return el('div', { class: 'message-header' }, [
      el('span', { class: 'provider-mark wf-mark' }, [icon(kind[0])]),
      el('strong', { text: tr(kind[1]) })
    ]);
  }

  // Latest attempt of each step, in order: what the collapsed card shows.
  function latestSteps(run) {
    const latest = new Map();
    for (const step of run.steps || []) latest.set(step.key, step);
    return [...latest.values()];
  }

  function stepMark(step) {
    if (step.status === 'running') return el('i', { class: queued(step) ? 'wf-dot' : 'wf-dot running' });
    if (step.status === 'waiting') return el('i', { class: 'wf-dot' });
    if (step.status === 'failed' || step.verdict === 'fail') return icon('cross', 'wf-mark-icon bad');
    if (step.status === 'stopped') return el('i', { class: 'wf-dot stopped' });
    if (step.verdict === 'unclear') return icon('alert', 'wf-mark-icon warn');
    return icon('check', 'wf-mark-icon good');
  }

  function verdictBadge(step) {
    if (!step.verify) return null;
    if (step.verdict === 'pass') return el('span', { class: 'wf-badge good', text: tr('验收通过') });
    if (step.verdict === 'fail') return el('span', { class: 'wf-badge bad', text: tr('验收不通过') });
    if (step.verdict === 'unclear') return el('span', { class: 'wf-badge warn', text: tr('没有给出验收结论') });
    return el('span', { class: 'wf-badge', text: tr('验收位') });
  }

  function summaryLine(run) {
    if (run.status === 'planning') return tr('正在排执行顺序…');
    const collab = run.kind === 'collab';
    const steps = collab ? run.steps || [] : latestSteps(run);
    if (run.kind === 'exam') return Workflows.examSummary(run, steps);
    const final = swarmed(run)
      ? (steps.findLast(step => step.isSwarmConclusion) || steps.findLast(step => !step.callId && (step.output || step.error)) || steps.at(-1))
      : orchestrated(run) ? steps.find(step => !step.callId) : steps.at(-1);
    if (collab && ['failed', 'verify-failed', 'needs-attention', 'stopped'].includes(run.status)) {
      return notice((run.status === 'stopped' && run.notes?.at(-1)) || run.failureReason || final?.error ||
        run.notes?.at(-1) || steps.findLast(step => step.error)?.error) || tr(RUN_LABEL[run.status]);
    }
    if (collab && ['done', 'passed'].includes(run.status) && final?.output) {
      return tr('{name}：{text}', { name: stepName(final), text: oneLine(splitDuty(final.output).body, 140) });
    }
    const failed = !collab && steps.find(s => s.status === 'failed');
    if (failed) return tr('{name}：{text}', { name: failed.companionName, text: notice(failed.error) || tr('没有完成') });
    const rejected = !collab && steps.findLast(s => s.verdict === 'fail');
    if (rejected)
      return tr('{name}：{text}', { name: rejected.companionName,
        text: oneLine(splitDuty(rejected.output).body.split('\n').filter(Boolean).at(-1), 140) });
    const running = steps.filter(s => s.status === 'running');
    const delegated = running.filter(step => step.callId && !queued(step));
    const active = delegated.length ? delegated : running.filter(s => !queued(s));
    const actorLabel = step => {
      const name = stepName(step);
      if (!swarmed(run)) return name;
      const seat = step.label && step.label !== name ? roleLabel(run, step.roleId || step.positionId, step.label, step) : '';
      return [name, seat].filter(Boolean).join(' · ');
    };
    if (active.length) {
      const labels = new Map();
      for (const step of active) {
        const label = stepLabel(step);
        if (!labels.has(label)) labels.set(label, []);
        labels.get(label).push(actorLabel(step));
      }
      return [...labels].map(([label, names]) => label === '工作中'
        ? tr('{names} 工作中…', { names: [...new Set(names)].join(tr('、')) })
        : `${[...new Set(names)].join(tr('、'))} · ${tr(label)}`).join(' · ');
    }
    if (running.length) return tr('{names} 排队中，做完手上的事就开始', {
      names: [...new Set(running.map(actorLabel))].join(tr('、'))
    });
    if (run.status === 'stopped') return notice(run.notes?.at(-1)) || tr('已停止');
    if (swarmed(run) && LIVE.includes(run.status)) {
      const lastSystem = (run.swarmBoard || []).findLast(entry => entry?.kind === 'system' && entry.text);
      if (lastSystem) return notice(lastSystem.text);
    }
    const last = steps.findLast(s => s.output);
    if (last) return tr('{name}：{text}', { name: last.companionName, text: oneLine(splitDuty(last.output).body, 140) });
    return notice(run.notes?.at(-1)) || '';
  }

  function planNote(run) {
    const plan = run.plan;
    if (!plan || plan.source === 'workflow' || plan.source === 'direct') return null;
    const name = p => {
      const provider = p?.provider;
      if (!provider) return p?.model || '';
      const label = Object.hasOwn(PROVIDER_LABELS, provider) ? PROVIDER_LABELS[provider] : provider;
      return p.model ? `${label} · ${p.model}` : label;
    };
    const planner = name(plan.planner);
    const text = plan.source === 'planner'
      ? (planner ? tr('执行顺序由 {planner} 排出', { planner }) : tr('执行顺序已排定'))
      : tr('排程模型都没有排成，按原话的先后排了顺序');
    const failures = (plan.attempts || []).map((a, i) => tr('{choice} {model}：{error}', {
      choice: i < 3 ? tr(['一选', '二选', '三选'][i]) : tr('{count}选', { count: i + 1 }),
      model: name(a) || tr('未知模型'), error: notice(a?.error)
    }));
    return el('p', { class: 'wf-plan-note', title: failures.join('\n') || null }, [
      text,
      failures.length ? el('span', { class: 'wf-plan-fallback', text: ' · ' + tr('{count} 个排程模型没接通', { count: failures.length }) }) : null
    ]);
  }

  function planTable(run, msg, { includeDirect = false } = {}) {
    if (run.plan?.source === 'direct' && !includeDirect) return null;
    const rows = run.plan?.rows || [];
    if (rows.length < 2) return null;
    return el(
      'ol',
      { class: 'wf-plan' },
      rows.map(row => {
        const c = cardCompanion(row, msg);
        return el('li', {}, [
          el('span', { class: 'wf-plan-order', text: String(row.order) }),
          el('span', { class: 'wf-plan-who' }, [
            avatar(c, 'wf-mini-avatar'),
            el('span', { text: stepName(row) || c.name || tr('伙伴') })
          ]),
          run.kind === 'adhoc' ? null : el('span', { class: 'wf-plan-task', text: (row.label ? roleLabel(run, row.roleId || row.positionId, row.label) + ' · ' : '') + oneLine(row.task, 200) }),
          row.verify ? el('span', { class: 'wf-badge', text: tr('验收') }) : null
        ]);
      })
    );
  }

  function ledgerChanges(step) {
    const l = step.ledger;
    if (!l) return null;
    const parts = [
      l.added?.length ? tr('新增命题 {items}', { items: l.added.join(tr('、')) }) : '',
      ...(l.status || []),
      l.verifiers?.length ? tr('新检查项 {items}', { items: l.verifiers.join(tr('、')) }) : '',
      l.proposal ? tr('PLAN 修改提议待你确认') : '',
      l.log ? tr('写了 CHANGELOG') : ''
    ].filter(Boolean);
    if (!parts.length && !l.rejected?.length) return null;
    return el('p', { class: 'wf-step-ledger' }, [
      icon('ledger'),
      el('span', { text: parts.join(' · ') || tr('没有台账变更') }),
      l.rejected?.length
        ? el('span', {
            class: 'wf-step-rejected',
            title: l.rejected.join('\n'),
            text: ' · ' + tr('{count} 条被拒绝', { count: l.rejected.length })
          })
        : null
    ]);
  }

  // Links in a companion's reply are looked up from the message that companion wrote.
  const fileSource = (msg, step) => step.deskChatId && step.deskMessageId ? step.deskChatId + ':' + step.deskMessageId
    : step.mainMessageId ? msg.chat_id + ':' + step.mainMessageId : null;

  function renderStep(msg, step, boardEntry = null, level = null) {
    const run = msg.details.workflowRun;
    const isSwarm = swarmed(run);
    const isCall = !!step.callId;
    const treeRow = isCall && !isSwarm;
    const isConclusion = (orchestrated(run) && !isCall) || (isSwarm && !!step.isSwarmConclusion);
    const swarmPost = isSwarm && !isConclusion;
    const mention = run.kind === 'adhoc';
    const attended = mention && StarportMentionTurns.attended(step);
    const reply = attended && msg.mentionReply?.id === step.mainMessageId ? msg.mentionReply : null;
    const replyText = String(mention ? step.replyText ?? step.output ?? '' : step.output ?? '');
    const { duty, body: replyBody } = splitDuty(replyText);
    const body = mention ? replyText : replyBody;
    const assignment = isCall || mention || run.kind === 'call'
      ? step.task || run.plan?.rows?.find(row => row.key ? row.key === step.key : row.companionId === step.companionId)?.task
      : '';
    const replyDuty = reply ? splitDuty(globalThis.StarportActivityModel?.answer(reply).text).duty : '';
    const key = stepKey(msg, step);
    const long = !mention && body.length > 900;
    const showAll = fullSteps.has(key);
    const notes = stepNotices(step);
    const native = !reply && (mention || run.kind === 'collab' || run.kind === 'call') && Workflows.stepNativeTree?.(step, key);
    const process = reply ? mentionTurnContent(reply, assignment) : Workflows.processBlock?.(step,
      mention ? replyText : null, { hideAgents: !!native, assignment, scope: key });
    const clampPreview = (isCall || swarmPost) && long && !showAll;
    const output = body.trim() && (!mention || !process)
      ? (() => {
          const node = renderMarkdown(clampPreview ? body.slice(0, 520).split('\n').slice(0, 5).join('\n') + '…' : body);
          if (!mention) node.classList.add('wf-step-output');
          if (long && !showAll) node.classList.add('clamped');
          return node;
        })()
      : null;
    const copy = !reply && body.trim() ? globalThis.StarportCodeCopy?.messageButton(() => body, { reply: true }) : null;
    const stat = !reply && !['running', 'pending', 'waiting'].includes(step.status)
      ? globalThis.StarportPromptCache?.stat(step.promptCache, el) : null;
    const status = el('span', {
      class: `wf-step-status ${queued(step) ? 'queued' : step.status}`,
      'aria-live': 'polite',
      text: tr(stepLabel(step))
    });
    const timeLimit = limitText(run, step.timeLimitMinutes, isCall);
    let header;
    if (mention) {
      const appearance = cardCompanion(step, msg);
      header = replyHeader({ ...appearance,
        avatar: step.avatar || appearance.avatar,
        avatarImage: step.avatarImage || appearance.avatarImage
      }, step.gearName || step.spec?.gearName, step.model || step.spec?.model);
      header.append(el('span', { class: 'wf-mention-step-meta' }, [
        timeLimit ? el('span', { class: 'wf-step-meta', text: timeLimit }) : null,
        status, mentionClock(step.started, step.ended, step.status === 'running' && !queued(step))
      ]));
    } else {
      const attemptLabel = globalThis.StarportI18n?.language === 'en' ? '重试第 {count} 次' : '第 {count} 次';
      const seatLabel = step.label && step.label !== step.companionName
        ? roleLabel(run, step.roleId || step.positionId, step.label, step) : '';
      const gear = step.gearName && tr(step.gearName);
      const gearInfo = isSwarm ? gear : [gear, step.model].filter(Boolean).join(' · ');
      const meta = [
        seatLabel,
        gearInfo,
        isSwarm && step.callSeq > 1 ? tr('第 {count} 次', { count: step.callSeq }) : '',
        step.attempt ? tr(attemptLabel, { count: step.attempt + 1 }) : '',
        step.status === 'running' && step.started && !queued(step) ? liveSince(step.started, '已 {duration}') : '',
        timeLimit,
        step.checkpoint ? tr('进度已保留') : '',
        step.ended && step.started && step.status !== 'running' ? duration(step.started, step.ended) : ''
      ];
      header = el('header', { class: 'wf-step-head' }, [
        avatar(cardCompanion(step, msg), 'room-avatar wf-step-avatar'),
        el('span', { class: 'wf-step-who' }, [
          el('strong', { text: step.legacyCall && step.parentCallId === undefined ? stepCaption(run, step) || stepName(step) : stepName(step),
            title: treeRow ? stepCaption(run, step) : null }),
          level,
          meta.some(Boolean) ? el('span', { class: 'wf-step-meta' }, metaParts(meta)) : null
        ]),
        el('span', { class: 'wf-step-side' }, [
          verdictBadge(step),
          step.verify && step.verdict ? null : status,
          isCall && !step.legacyCall && LIVE.includes(run.status) && step.status === 'running'
            ? el('button', { type: 'button', class: 'room-text-action wf-call-stop',
                title: tr('停止此调用'), 'aria-label': tr('停止此调用'),
                onclick: () => stopRun(step.callId).catch(e => toast(e.message)) }, [icon('stop')])
            : null
        ])
      ]);
    }
    const mentions = isSwarm && Array.isArray(boardEntry?.mentions) && boardEntry.mentions.length
      ? el('div', { class: 'wf-swarm-mentions' }, boardEntry.mentions.map(item =>
          el('span', { class: 'wf-swarm-mention', text: '@' + mentionLabel(run, item) })
        ))
      : null;
    const node = el('section', {
      class: `wf-step ${step.status}${step.verdict ? ' verdict-' + step.verdict : ''}${isCall && !isSwarm ? ' wf-delegation' : ''}${swarmPost ? ' wf-swarm-post' : ''}${isConclusion ? ' wf-conclusion' : ''}${mention ? ' wf-mention-reply' : ''}`,
      'data-legacy-message-id': step.legacyMessageId || step.legacyCall?.id,
      ...(fileSource(msg, step) ? { 'data-file-source': fileSource(msg, step) } : {}),
      ...(isCall ? { 'data-call-id': step.callId } : {}),
      ...(isSwarm && step.instanceId ? { 'data-instance-id': step.instanceId } : {})
    });
    const details = [
      mentions,
      run.kind === 'exam' ? Workflows.seatInfo(step) : null,
      !mention && duty ? el('p', { class: 'wf-step-duty', text: tr('我负责：{duty}', { duty }) }) : null,
      !assignment && !treeRow && !duty && run.plan?.source !== 'direct' && !output && step.status === 'waiting'
        ? el('p', { class: 'wf-step-duty', text: oneLine(step.task, 200) }) : null,
      process,
      output,
      attended ? el('div', { 'data-mention-input': msg.id }) : null,
      long
        ? textAction(tr(showAll ? '收起' : '展开全文'), () => {
            if (showAll) fullSteps.delete(key);
            else fullSteps.add(key);
            renderMessages();
          })
        : null,
      copy || stat ? el('div', { class: 'message-actions' }, [copy, stat]) : null,
      step.error && !reply?.details?.error && !(mention && step.status === 'stopped')
        ? el('p', { class: 'wf-step-error', text: notice(step.error) }) : null,
      notes.length
        ? el(
            'ul',
            { class: 'wf-step-notes' },
            notes.map(note => el('li', { text: notice(note) }))
          )
        : null,
      ledgerChanges(step)
    ];
    if (treeRow) {
      const disclosureKey = 'step:' + key;
      const bodyId = 'wf-call-body-' + key;
      const body = el('div', { class: 'wf-call-detail', id: bodyId, hidden: !(expanded.get(disclosureKey) ?? false) }, details);
      const toggle = el('button', { type: 'button', class: 'wf-call-toggle', 'aria-expanded': String(!body.hidden),
        'aria-controls': bodyId, 'aria-label': tr('查看 {name} 的任务详情', { name: stepName(step) }),
        'data-activity-focus': disclosureKey }, [icon('chevron', 'wf-chevron')]);
      const setOpen = open => {
        expanded.set(disclosureKey, open);
        body.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        preview?.classList.toggle('wf-preview-open', open && !!duty);
      };
      toggle.onclick = () => body.hidden ? setOpen(true) : closeAtHeading(toggle, () => setOpen(false), header);
      body.append(collapseButton(toggle, () => setOpen(false), header));
      header.insertBefore(toggle, header.firstChild);
      const preview = duty
        ? el('p', { class: 'wf-step-duty' + (body.hidden ? '' : ' wf-preview-open'), text: tr('我负责：{duty}', { duty }) })
        : assignmentPreview(assignment);
      node.append(header, ...(preview ? [preview] : []), body);
    } else {
      const preview = !reply && duty ? null : assignmentPreview(assignment);
      if (preview && reply) {
        preview.classList.add('wf-attended-preview');
        preview.hidden = !!replyDuty;
      }
      node.append(header, ...[preview, ...details].filter(Boolean));
    }
    if (native) node.append(native);
    if (mention && msg.companionCalls) node.append(directCallList(msg, cardCompanion(step, msg)));
    return node;
  }

  function mentionClock(start, end, live) {
    if (!start) return null;
    if (live) return liveSince(start, '', {});
    return end ? el('span', { class: 'live-elapsed', text: elapsedClock(start, end) }) : null;
  }

  const directStatus = { running: 'running', pending: 'running', complete: 'done', error: 'failed', interrupted: 'stopped' };

  function cardIdentity(author, gear, model) {
    const header = replyHeader(author, gear, model);
    return el('span', { class: header.className }, Array.from(header.childNodes));
  }

  function cardCallCount(calls, agents) {
    return calls || agents ? el('small', { class: 'wf-card-call-count' }, metaParts([
      calls ? tr('{count} 次调用', { count: calls }) : '',
      agents ? tr(agents === 1 ? '1 个子任务' : '{count} 个子任务', { count: agents }) : ''
    ])) : null;
  }

  function directCallCard(msg, author, content) {
    const status = directStatus[msg.status] || msg.status;
    const live = status === 'running';
    const key = `direct:${msg.chat_id}:${msg.id}`;
    const open = expanded.get(key) ?? true;
    const bodyId = 'direct-reply-' + msg.id;
    const head = el('button', { type: 'button', class: 'wf-card-head', 'aria-expanded': String(open),
      'aria-controls': bodyId, 'data-activity-focus': key }, [
      cardIdentity({ ...author, name: author?.name || tr('助手') }, msg.details?.replyAuthor?.gearName,
        msg.details?.model || msg.details?.context?.model),
      mentionClock(msg.created, msg.details?.endedAt, live),
      cardCallCount(msg.companionCalls.length, 0),
      el('span', { class: 'wf-status ' + status }, [
        live ? el('i', { class: 'wf-dot running' }) : null,
        tr(RUN_LABEL[status] || status)
      ]),
      icon('chevron', 'wf-chevron')
    ]);
    const body = el('div', { class: 'wf-card-body', id: bodyId, hidden: !open }, content);
    const card = el('div', { class: `wf-card wf-mention-card wf-direct-call-card ${status}${open ? ' open' : ''}` }, [head, body]);
    const setOpen = next => {
      expanded.set(key, next);
      body.hidden = !next;
      card.classList.toggle('open', next);
      head.setAttribute('aria-expanded', String(next));
      if (next) Workflows.scheduleNativeReads?.();
    };
    head.onclick = () => body.hidden ? setOpen(true) : closeAtHeading(head, () => setOpen(false));
    body.append(collapseButton(head, () => setOpen(false), head, true));
    return card;
  }

  function directCallList(msg, author) {
    const owner = msg.details?.workflowRun;
    const live = LIVE.includes(owner?.status) || directStatus[msg.status] === 'running';
    const forest = callForest(msg.companionCalls, call => call.details.workflowRun.id,
      call => call.details.workflowRun.parentCallId);
    return callTree(`call-tree:${msg.chat_id}:${msg.id}`, live, forest, (call, level) => {
      const run = call.details.workflowRun;
      const step = run.steps?.[0] || { ...run.plan?.rows?.[0], status: LIVE.includes(run.status) ? 'waiting' : run.status };
      const appearance = cardCompanion(step, call);
      const person = { ...appearance, avatar: step.avatar || appearance.avatar, avatarImage: step.avatarImage || appearance.avatarImage };
      const caller = step.caller || run.caller;
      const mainId = msg.details?.replyAuthor?.id || msg.details?.companionId;
      const nested = run.parentCallId || (run.parentCallId === undefined && (caller?.id && mainId ? caller.id !== mainId
        : caller?.name && caller.name !== author?.name && caller.name !== '当前对话的伙伴'));
      const assignment = step.task || run.plan?.rows?.[0]?.task;
      const { duty, body } = splitDuty(step.output);
      const preview = duty ? tr('我负责：{duty}', { duty }) :
        firstTaskLine(assignment) ||
        oneLine(body, 180) || (step.error ? notice(step.error) : '') || tr(stepLabel(step));
      const key = `call:${call.chat_id}:${call.id}`;
      const summary = el('summary', { class: 'wf-direct-call-head', 'data-activity-focus': key }, [
        icon('chevron', 'wf-chevron'),
        cardIdentity(person, step.gearName || step.spec?.gearName, step.model || step.spec?.model),
        level,
        el('span', { class: 'wf-direct-call-preview' + (duty ? ' wf-direct-duty' : ''), text: preview, title: nested && caller?.name ? caller.name + ' → ' + person.name : preview }),
        mentionClock(step.started, step.ended, step.status === 'running' && !queued(step)),
        el('span', { class: 'wf-step-status ' + step.status, text: tr(stepLabel(step)) })
      ]);
      const details = el('details', { class: 'wf-direct-call', 'data-call-message-id': call.id, 'data-call-id': run.id,
        ...(fileSource(call, step) ? { 'data-file-source': fileSource(call, step) } : {}) }, [summary]);
      const native = Workflows.stepNativeTree?.(step, key);
      const close = () => { details.open = false; expanded.set(key, false); };
      summary.onclick = event => {
        if (!details.open) return;
        event.preventDefault();
        closeAtHeading(summary, close);
      };
      let rendered = false;
      const populate = () => {
        if (!details.open || rendered) return;
        rendered = true;
        const notes = stepNotices({ ...step, notes: [...new Set([...step.notes || [], ...run.notes || []])] });
        const process = Workflows.processBlock?.(step, null,
          { fullReply: true, hideAgents: !!native, assignment, scope: key });
        const copy = step.output?.trim() ? globalThis.StarportCodeCopy?.messageButton(() => step.output, { reply: true }) : null;
        const stat = LIVE.includes(run.status) ? null : globalThis.StarportPromptCache?.stat(step.promptCache, el);
        details.append(el('div', { class: 'wf-direct-call-body' }, [
          process || (step.output?.trim() ? renderMarkdown(step.output) : null),
          step.error ? el('p', { class: 'wf-step-error', text: notice(step.error) }) : null,
          notes.length ? el('ul', { class: 'wf-step-notes' }, notes.map(note => el('li', { text: notice(note) }))) : null,
          copy || stat ? el('div', { class: 'message-actions' }, [copy, stat]) : null,
          LIVE.includes(run.status) ? el('button', { type: 'button', class: 'room-text-action wf-call-stop',
            onclick: () => stopRun(run.id).catch(error => toast(error.message))
          }, [icon('stop'), tr('停止此调用')]) : null,
          collapseButton(summary, close)
        ]));
      };
      details.open = expanded.get(key) ?? false;
      details.ontoggle = () => {
        if (!details.isConnected) return;
        expanded.set(key, details.open);
        populate();
      };
      populate();
      if (!native) return details;
      const row = document.createDocumentFragment();
      row.append(details, native);
      return row;
    }, call => {
      const run = call.details.workflowRun;
      const step = run.steps?.[0];
      return call.status === 'error' || run.status === 'failed' || step?.status === 'failed' || !!step?.error;
    }, call => workingCall(call.details.workflowRun.steps?.[0]));
  }

  function renderCard(msg) {
    const run = msg.details.workflowRun;
    if (run.kind === 'exam' && run.status === 'proposed') return Workflows.renderExamProposal(msg);
    const exam = run.kind === 'exam';
    const mention = run.kind === 'adhoc';
    const live = LIVE.includes(run.status);
    // Nothing at work yet: every live step is waiting for its companion's earlier request.
    const waiting =
      live && (run.steps || []).some(queued) && !(run.steps || []).some(s => s.status === 'running' && !queued(s));
    const failed = failedRun(run);
    const cardKey = `${msg.chat_id || ''}:${run.id}`;
    const open = expanded.get(cardKey) ?? (live || failed || mention);
    const card = el('div', {
      class: `wf-card ${run.status}${run.kind === 'collab' ? ' wf-collab-card' : ''}${mention ? ' wf-mention-card' : ''}${failed ? ' failed-run' : ''}${open ? ' open' : ''}`,
      'data-run-id': run.id
    });

    const inCollab = callCollab(run);
    const seatsTitled = inCollab?.name && run.steps?.some(step => step.gearName);
    const trigger = TRIGGER_LABEL[run.trigger];
    const started = when(run.started);
    const timeLimit = limitText(run, run.timeLimitMinutes);
    const meta = mention ? [timeLimit] : [
      inCollab?.name ? seatsTitled ? inCollab.name : run.title :
        !mention && trigger && trigger !== cardKind(run, inCollab)[1] ? tr(trigger) : '',
      run.kind === 'call' && !inCollab?.name && run.steps?.[0]?.gearName ? tr(run.steps[0].gearName) : '',
      run.isolated ? tr('单向可见') : '',
      started !== when(msg.created) ? started : '',
      timeLimit,
      run.ended ? tr('用时 {duration}', { duration:duration(run.started, run.ended) })
        : live ? liveSince(run.started, waiting ? '已等 {duration}' : '已 {duration}') : ''
    ];
    const template = run.kind === 'collab' ? Workflows.collaboration(run.collabId) : null;
    const title = run.kind === 'collab' && run.collabName ? tr('协作「{name}」', {
      name: matchesTemplateName(template, run.collabName) ? Workflows.collabName?.(template) || run.collabName : run.collabName
    }) : inCollab?.name && !seatsTitled ? tr('协作「{name}」', { name: inCollab.name })
      : run.title;
    const recentSteps = latestSteps(run);
    const calls = run.kind === 'collab' && !swarmed(run) ? (run.steps || []).filter(step => step.callId)
      .sort((a, b) => (a.dispatchOrder || 0) - (b.dispatchOrder || 0)) : [];
    const forest = callForest(calls, step => step.callId, step => step.parentCallId);
    const nativeCount = recentSteps.reduce((total, step) => total + (Workflows.stepNativeCount?.(step) || 0), 0);
    const recipients = mention ? recentSteps.length ? recentSteps : run.plan?.rows || [] : [];
    const bodyId = mention ? 'mention-replies-' + msg.id : null;
    const head = el('button', { type: 'button', class: 'wf-card-head', 'aria-expanded': String(open),
      'aria-controls': bodyId, 'data-activity-focus': cardKey }, [
      el('span', { class: 'wf-card-title' }, [
        recipients.length
          ? previewAvatars(recipients.map(step => cardCompanion(step, msg)), { limit: globalThis.innerWidth <= 650 ? 4 : 8 })
          : el('strong', { text: title }),
        !mention || timeLimit ? el('span', { class: 'wf-card-meta' }, metaParts(meta)) : null
      ]),
      mention ? mentionClock(run.started, run.ended, live) : null,
      cardCallCount(forest.count || msg.companionCalls?.length, nativeCount),
      el('span', { class: `wf-status ${waiting ? 'queued' : run.status}` }, [
        live ? el('i', { class: waiting ? 'wf-dot' : 'wf-dot running' }) : null,
        tr(waiting ? '排队中' : RUN_LABEL[run.status] || run.status)
      ]),
      icon('chevron', 'wf-chevron')
    ]);

    const stepGroups = new Map();
    for (const step of mention ? [] : run.kind === 'collab' ? run.steps || [] : recentSteps) {
      const key = swarmed(run) ? (step.instanceId || step.roleId || step.positionId || step.companionId)
        : run.kind === 'collab' ? step.companionId : step.key;
      if (!stepGroups.has(key)) stepGroups.set(key, []);
      stepGroups.get(key).push(step);
    }
    const strip = !mention && el('div', { class: 'wf-card-strip' }, [
      !mention && el(
        'span',
        { class: 'wf-card-steps' },
        [...stepGroups.values()].map(group => {
          const latest = run.kind === 'collab'
            ? group.reduce((last, item) => last?.ended && item.ended && endedAt(last) > endedAt(item) ? last : item, null)
            : group.at(-1);
          const step = group.find(item => item.status === 'running' && !queued(item)) ||
            group.find(item => item.status === 'running') || latest;
          return el(
            'span',
            {
              class: `wf-chip ${step.status}${queued(step) ? ' queued' : ''}`,
              title: group.map(item =>
                [stagedCouncil(run) ? tr(item.stageName) : '', (!swarmed(run) && stepCaption(run, item)) ||
                  [stepName(item), roleLabel(run, item.roleId || item.positionId, item.label, item), item.gearName && tr(item.gearName)].filter(Boolean).join(' · '),
                  tr(stepLabel(item))].filter(Boolean).join(' · ')
              ).join('\n')
            },
            [avatar(cardCompanion(step, msg), 'wf-chip-avatar'), stepMark(step)]
          );
        })
      ),
      el('span', { class: 'wf-card-summary', text: stagedCouncil(run) && live
        ? tr(run.steps.at(-1).stageName) : summaryLine(run) })
    ]);

    const steps = run.steps || [];
    const body = el('div', { class: 'wf-card-body', id: bodyId, hidden: !open });
    let bodyRendered = false;
    function showBody() {
      if (bodyRendered) return;
      bodyRendered = true;
      const renderSwarmTimeline = () => {
        const board = Array.isArray(run.swarmBoard) ? run.swarmBoard : [];
        if (!board.length) {
          const conclusion = steps.findLast(step => step.isSwarmConclusion);
          const earlier = conclusion ? steps.filter(step => step !== conclusion) : steps;
          return [
            earlier.length ? el('div', { class: 'wf-swarm-board' }, earlier.map(step => renderStep(msg, step))) : null,
            conclusion ? renderStep(msg, conclusion) : null
          ].filter(Boolean);
        }
        const byKey = new Map(steps.map(step => [step.key, step]));
        const renderedKeys = new Set();
        const items = [];
        let conclusionNode = null;
        for (const entry of board) {
          if (entry?.kind === 'system' && entry.text) {
            items.push(el('div', { class: 'wf-swarm-system' }, [
              el('span', { class: 'wf-swarm-system-dot', 'aria-hidden': 'true' }),
              el('span', { class: 'wf-swarm-system-text', text: notice(entry.text) })
            ]));
            continue;
          }
          if (entry?.kind === 'post') {
            const step = byKey.get(entry.stepKey) || (entry.callId ? steps.find(item => item.callId === entry.callId) : null);
            if (!step || renderedKeys.has(step.key)) continue;
            renderedKeys.add(step.key);
            const node = renderStep(msg, step, entry);
            if (step.isSwarmConclusion) conclusionNode = node;
            else items.push(node);
          }
        }
        for (const step of steps) {
          if (renderedKeys.has(step.key)) continue;
          renderedKeys.add(step.key);
          const node = renderStep(msg, step);
          if (step.isSwarmConclusion) conclusionNode = node;
          else items.push(node);
        }
        return [
          items.length ? el('div', { class: 'wf-swarm-board' }, items) : null,
          conclusionNode
        ].filter(Boolean);
      };
      const renderSteps = () => {
        if (swarmed(run)) return renderSwarmTimeline();
        if (!stagedCouncil(run)) return (calls.length ? steps.filter(step => !step.callId) : steps).map(step => renderStep(msg, step));
        const stages = new Map();
        for (const step of steps) {
          if (step.callId) continue;
          if (!stages.has(step.stageName)) stages.set(step.stageName, []);
          stages.get(step.stageName).push(step);
        }
        return [...stages].map(([name, rows]) => el('section', { class: 'wf-council-stage' }, [
          el('h3', { text: tr(name) }),
          name === '第 2 阶段 · 匿名互评' && run.councilRanking?.length
            ? el('p', { class: 'wf-plan-note', text: tr('平均排名：{ranking}（{count} 份有效排名）', {
                count: run.councilRanking[0].reviews,
                ranking: run.councilRanking.map(row => tr('回答 {label} · {average}', row)).join(' / ')
              }) }) : null,
          ...rows.map(step => renderStep(msg, step))
        ]));
      };
      const boardSystemTexts = swarmed(run) && Array.isArray(run.swarmBoard)
        ? new Set(run.swarmBoard.filter(entry => entry?.kind === 'system' && entry.text).map(entry => entry.text))
        : null;
      const visibleNotes = boardSystemTexts ? (run.notes || []).filter(item => !boardSystemTexts.has(item)) : run.notes;
      const content = [
      ...(exam ? Workflows.examFacts(run) : [planNote(run), planTable(run, msg)]),
      run.status === 'planning' && !steps.length ? el('p', { class: 'wf-plan-note', text: tr('正在排执行顺序…') }) : null,
      callTree('collab-calls:' + cardKey, live, forest, (step, level) => renderStep(msg, step, null, level),
        step => step.status === 'failed' || !!step.error, workingCall),
      ...renderSteps(),
      visibleNotes?.length
        ? el(
            'ul',
            { class: 'wf-card-notes' },
            visibleNotes.map(note => el('li', { text: notice(note) }))
          )
        : null,
      collapseButton(head, () => setOpen(false), head, true)
      ];
      body.append(...content.filter(Boolean));
    }
    if (open || !(mention || forest.count)) showBody();
    if (!open && callTrees.get('collab-calls:' + cardKey)?.live && !live) {
      callTrees.set('collab-calls:' + cardKey, { live: false, open: false });
    }

    function setOpen(next) {
      expanded.set(cardKey, next);
      if (next) showBody();
      card.classList.toggle('open', next);
      head.setAttribute('aria-expanded', String(next));
      body.hidden = !next;
      if (next) Workflows.scheduleNativeReads?.();
    }
    head.onclick = () => body.hidden ? setOpen(true) : closeAtHeading(head, () => setOpen(false));

    const target = run.mountId ? mount(run.mountId) : null;
    const actionItems = [
      live
        ? el(
            'button',
            { type: 'button', class: 'room-text-action', onclick: () => stopRun(run.id).catch(e => toast(e.message)) },
            [icon('stop'), el('span', { text: tr('停止') })]
          )
        : null,
      !live && mention && run.plan?.rows?.some(row => !StarportMentionTurns.attended(row))
        ? el(
            'button',
            {
              type: 'button',
              class: 'room-text-action wf-mention-save',
              title: tr('把这次的分工保存成可复用的工作流'),
              onclick: () => Workflows.saveRunAsWorkflow(msg)
            },
            [icon('save'), el('span', { text: tr('保存为工作流') })]
          )
        : null,
      run.ledger && target
        ? el('button', { type: 'button', class: 'room-text-action', onclick: () => Workflows.openLedger(target.id) }, [
            icon('ledger'),
            el('span', { text: tr('台账') })
          ])
        : null
    ].filter(Boolean);

    card.append(head, ...(strip ? [strip] : []), body);
    if (actionItems.length) card.append(el('div', { class: 'wf-card-actions' }, actionItems));
    return card;
  }

  // What a card draws besides its own message: its companions' names and avatars, whether its
  // folder still exists, and which long outputs are open. The conversation rebuilds a card only
  // when this or the message changes, so one companion's progress does not redraw every card.
  function cardContext(msg) {
    const run = msg.details.workflowRun;
    const slots = new Map([...(run.plan?.rows || []), ...(run.steps || [])].map(item => [item.key || item.companionId, item]));
    const people = [...slots.values()].map(item => {
      const c = cardCompanion(item, msg);
      return [item.companionId, c.name, c.avatar, c.avatarImage];
    });
    const open = (run.steps || []).map(step => stepKey(msg, step)).filter(key => fullSteps.has(key));
    const swarmSig = swarmed(run) ? [
      run.status,
      run.swarmBoard?.length || 0,
      run.swarmBoard?.at(-1)?.seq || 0,
      (run.steps || []).map(step => [
        step.key, step.status, step.queued ? 1 : 0, step.verdict || '',
        step.isSwarmConclusion ? 1 : 0, (step.output || '').length
      ])
    ] : null;
    return JSON.stringify([people, run.mountId ? !!mount(run.mountId) : 0, open, swarmSig]);
  }

  Object.assign(Workflows, { renderCard, cardHeader, cardContext, planTable, directCallCard, directCallList });
})();
