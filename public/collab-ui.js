'use strict';

(() => {
  const W = globalThis.StarportWorkflows;
  const { el, icon, avatar, iconButton, field, showDialog, closeDialog, confirmDialog, menu, gearPicker, effortName, requireGearSupport, gearUpgradeError } = globalThis.StarportUI;
  const { tr, notice, call, collaboration, collaborations, collabMountsFor, collabMounts, chatById } = W;
  const gearDisplayName = gear => globalThis.StarportUI?.gearDisplayName?.(gear) || gear?.name || tr('请选择模型');
  const engines = {
    orchestrate: () => tr('指挥编排'),
    swarm: () => tr('蜂群协作'),
    council: () => tr('独立会诊'),
    review: () => tr('独立复核')
  };
  const kinds = {
    lead: () => tr('指挥'), worker: () => tr('执行'), panelist: () => tr('观点席'),
    synthesizer: () => tr('汇总席'), author: () => tr('产出方'), reviewer: () => tr('复核方')
  };
  const visibilities = { conversation: () => tr('对话上下文'), isolated: () => tr('独立隔离') };
  const accessHints = { '': () => tr('无建议'), readonly: () => tr('只读'), workspace: () => tr('工作区'), full: () => tr('完全访问') };
  const actions = { delegate: () => tr('委派'), collect: () => tr('收集观点'), review: () => tr('复核') };
  const limits = {
    maxCalls: [1, null, 8, () => tr('调用上限')],
    maxParallel: [1, null, 4, () => tr('并发上限')],
    maxDepth: [1, 3, 2, () => tr('连线委派深度')],
    maxRetries: [0, 3, 2, () => tr('修订次数')]
  };
  const swarmLimits = {
    ...limits,
    maxCalls: [1, null, 16, () => tr('调用上限')],
    maxRetries: [0, 3, 1, () => tr('修订次数')]
  };
  const limitsFor = engine => engine === 'swarm' ? swarmLimits : limits;
  const positiveIntegerPattern = '0*[1-9][0-9]*';
  const positiveIntegerRegex = new RegExp('^' + positiveIntegerPattern + '$');
  function positiveInteger(value) {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : undefined;
    if (typeof value !== 'string' || !positiveIntegerRegex.test(value)) return undefined;
    const digits = value.replace(/^0+/, '');
    const number = Number(digits);
    return Number.isSafeInteger(number) ? number : digits;
  }
  const seatCap = (role, seatParallel) => positiveInteger(seatParallel?.[role.id]) ?? positiveInteger(role.maxParallel) ?? 2;
  function cleanSeatParallel(template, raw) {
    if (!template || template.engine !== 'swarm' || !raw || typeof raw !== 'object') return {};
    const out = {};
    for (const role of template.roles) {
      const cap = positiveInteger(raw[role.id]);
      if (role.kind === 'worker' && cap !== undefined) out[role.id] = cap;
    }
    return out;
  }
  const selfCallSeats = template => template?.engine === 'orchestrate' ?
    template.roles.filter(role => role.kind === 'worker') : [];
  const selfCallValue = value => value === false ? false : positiveInteger(value);
  function cleanSelfCallDepth(template, raw) {
    return Object.fromEntries(selfCallSeats(template).flatMap(({ id }) => {
      const value = selfCallValue(raw?.[id]);
      return value === undefined ? [] : [[id, value]];
    }));
  }
  const flags = { isolated: () => tr('所有位置独立隔离'), blindReview: () => tr('复核方盲审'),
    peerReview: () => tr('匿名交叉互评（第 2 阶段）') };
  const policyHints = {
    maxCalls: () => tr('本轮最多委派伙伴的总次数，避免反复返工消耗额度。'),
    maxParallel: () => tr('同一时刻最多可运行的伙伴工位数。可输入任意正整数。'),
    maxDepth: () => tr('范围 1–3 层，默认 2 层。只计算沿席位连线的委派。'),
    maxRetries: () => tr('0 轮时复核后结束。1–3 轮时，任一复核未通过就由产出方在原工位修订，复核方每轮开新工位。留空产出方时只复核一轮。'),
    isolated: () => tr('开启时各席只看本次要求和委派任务，每次新开工位，看不到主对话、共同记忆和伙伴性格。关闭时共享主对话和记忆，返工或追问会续用空闲工位。'),
    blindReview: () => tr('开启时隐藏产出方身份并隔离复核工位。关闭后可看到产出方身份，席位自身设为隔离时仍盲审。'),
    peerReview: () => tr('开启时，同一批观点席多做一轮匿名互评。关闭时，主持人直接综合初稿，少一轮调用。')
  };
  const policyHint = (key, engine) => key === 'maxRetries' && engine === 'swarm' ?
    tr('0 轮时独立验收后结束。1–3 轮时，独立验收未通过会打回协调员派工修补并重新验收。留空独立验收时不打回。') :
    policyHints[key]();
  const textFields = { name: 80, nameEn: 80, description: 4000, descriptionEn: 4000, version: 40, author: 80, license: 60 };
  const templateFields = [...Object.keys(textFields), 'engine', 'roles', 'links', 'policy', 'result'];
  const format = 'starport-collaboration';
  const batchFormat = 'starport-collaborations';
  const english = () => globalThis.StarportI18n?.language === 'en';
  const collabName = template => english() && template?.nameEn || template?.name || '';
  const collabDesc = template => {
    const description = template?.description || '';
    return english() && template?.descriptionEn || (template?.builtin && !template.customized ? tr(description) : description);
  };
  const roleName = collabName;
  const roleDuty = role => (english() && (role.promptEn || role.taskEn)) ||
    tr(role.prompt || role.task || role.description || '');
  const pathFor = id => '/collaborations/' + encodeURIComponent(id);
  const mountPath = id => '/collab-mounts/' + encodeURIComponent(id);
  const chatPath = id => '/chats/' + encodeURIComponent(id);
  const errorToast = error => toast(notice(error.message));
  const safe = action => async () => {
    try { await action(); } catch (error) { errorToast(error); }
  };

  async function changeMount(chatId, mountId, method, body, legacyBody = body) {
    const seatGears = body?.seatGears;
    const writesGears = seatGears && Object.keys(seatGears).length;
    const crossProvider = !!(writesGears && Object.entries(seatGears).some(([roleId, gear]) => {
      if (!gear) return false;
      const holderId = body?.assignments?.[roleId] || body?.expectedAssignments?.[roleId] ||
        (mountId && collabMounts().find(mount => mount.id === mountId)?.assignments?.[roleId]);
      const holder = holderId && W.companion?.(holderId);
      const provider = gear.mode === 'preset' ? holder?.gears?.find(item => item.id === gear.gearId)?.provider : gear.provider;
      return !!(holder && provider && provider !== holder.provider);
    }));
    if (writesGears) requireGearSupport(W.data, { crossProvider });
    try {
      const saved = await call(mountId ? mountPath(mountId) : chatPath(chatId) + '/collabs', method, body);
      if (writesGears && !Object.entries(seatGears).every(([roleId, gear]) => {
        const actual = saved?.seatGears?.[roleId];
        if (!Object.hasOwn(saved?.seatGears || {}, roleId)) return false;
        if (gear === null) return actual === null;
        return actual?.mode === gear.mode && (gear.mode === 'preset' ? actual.gearId === gear.gearId :
          actual.model === gear.model && actual.effort === gear.effort &&
          (actual.provider || '') === (gear.provider || '') && (actual.service || '') === (gear.service || ''));
      })) throw gearUpgradeError();
      return saved;
    } catch (error) {
      if (writesGears || body?.expectedConfig !== undefined || !/没有这个接口|\(404\)/.test(error.message)) throw error;
      // Re-read the mounts before using the single-mount route, which can replace an existing mount.
      const current = await api('/workflows/state?surface=workbench');
      const mounts = (current.collabMounts || []).filter(mount => mount.chatId === chatId);
      if (Math.max(mounts.length, collabMountsFor(chatId).length) > (mountId ? 1 : 0)) {
        throw new Error(tr('当前星港后台仍是旧版本，一个对话只能挂载一个协作架构。请等当前任务结束后重启星港，再添加或修改协作。'));
      }
      if (mountId && mounts.length && mounts[0].id !== mountId) throw new Error(tr('协作挂载不存在'));
      return call(chatPath(chatId) + '/collab', method === 'DELETE' ? 'DELETE' : 'PUT', legacyBody);
    }
  }

  function legacySeatRoom(room, setting) {
    return setting === undefined ? room : null;
  }

  function seatTuning(base, setting) {
    if (setting?.mode === 'adhoc') return setting;
    if (setting?.mode === 'preset') return base.gears?.find(gear => gear.id === setting.gearId) || base;
    return base;
  }

  // Keep the legacy tuning validation aligned with gearFields and initialSeatGear on the server.
  const nativeGearModels = [
    [/^gpt-\d+(?:\.\d+)?(?:-(?:codex(?:-mini|-max)?|sol|astra|luna|neon|mini|nano|pro|turbo))?(?:-\d{4}-\d{2}-\d{2})?$/i, ['codex']],
    [/^claude-(?:opus|sonnet|haiku|fable)-\d+(?:-\d{1,2})?(?:-\d{8})?(?:\[1m\])?$/i, ['claude', 'antigravity']],
    [/^gemini-\d+(?:\.\d+)?-(?:pro|flash(?:-lite)?)(?:-(?:low|medium|high|preview))?$/i, ['antigravity']],
    [/^deepseek-(?:flash|pro|chat|reasoner)$/i, ['deepseek', 'codebuddy', 'ollama']]
  ];

  function initialSeatGear(base, room) {
    if (!room?.hasRoomOverride) return null;
    if (!room.gearTemporary && Object.hasOwn(room, 'gearId')) {
      const gear = room.gearId && base.gears?.find(item => item.id === room.gearId);
      const first = base.gearVersion === 2 ? base.gears?.[0] : null;
      return gear && gear.id !== first?.id ? { mode: 'preset', gearId: gear.id } : null;
    }
    const { provider, model, effort, service = '' } = room;
    if (!room.gearTemporary && provider === base.provider && model === (base.model || '') &&
        effort === (base.effort || '') && service === (base.service || '')) return null;
    if (typeof provider !== 'string' || !Object.hasOwn(W.PROVIDER_LABELS, provider) || typeof model !== 'string' || model.length > 200 ||
        typeof effort !== 'string' || effort.length > 100 || !/^[\w-]*$/.test(effort.trim()) ||
        /[\x00-\x1f\x7f]/.test(model.trim()) ||
        provider === 'deepseek' && (typeof service !== 'string' || service.length > 200)) return null;
    const qualifier = model.trim().match(/^([\w-]+)\//)?.[1];
    const knownTools = nativeGearModels.find(([pattern]) => pattern.test(model.trim()))?.[1];
    const multiVendor = provider.startsWith('acp-') || ['opencode', 'copilot'].includes(provider);
    if (!multiVendor && ((provider !== 'mcode' && qualifier && Object.hasOwn(W.PROVIDER_LABELS, qualifier) && qualifier !== provider) ||
        (knownTools && !knownTools.includes(provider)))) return null;
    return { mode: 'adhoc', provider, model: model.trim(), effort: effort.trim(),
      ...(provider === 'deepseek' && service.trim() ? { service: service.trim() } : {}) };
  }

  let inlineEditor = null;
  let refreshMountDialog;
  W.subscribe?.(() => refreshMountDialog?.());
  function seatGearControl(person, role, setting, onChange, disabled, inlineKey = null, legacyRoom = null, addGear = null) {
    if (!person || !gearPicker) return null;
    if (!addGear && person.gearVersion === 2 && !person.gears?.length) {
      return el('button', { type: 'button', class: 'collab-gear-button', disabled: true,
        text: tr('请选择模型'), title: tr('请先为伙伴新增档位') });
    }
    const preset = setting?.mode === 'preset' && person.gears?.find(gear => gear.id === setting.gearId);
    const adhoc = setting?.mode === 'adhoc';
    const inherited = globalThis.StarportAgentsRoom?.rememberedGear?.(person);
    const first = inherited || person.gears?.[0];
    const currentName = adhoc ? tr('临时切档') : gearDisplayName(preset || first);
    const currentTuning = seatTuning(person, setting || (first ? { mode: 'preset', gearId: first.id } : null));
    let temporaryPicker;
    const providerLabel = tuning => W.PROVIDER_LABELS[tuning.provider || person.provider] || tuning.provider || person.provider;
    const specs = tuning => [providerLabel(tuning), tuning.model, tuning.effort && tr('思考 {effort}', {
      effort: effortName(tuning.effort)
    })].filter(Boolean).join(' · ');
    const className = 'collab-gear-button' + (person.gears?.length ? '' : ' unconfigured');
    const label = tr('{role}档位 · {gear}', { role: roleName(role), gear: currentName });
    const editor = el('div', { class: 'collab-gear-editor', hidden: true });
    const errorNotice = el('small', { class: 'room-field-hint', role: 'alert', hidden: true });
    const floating = !!inlineKey;
    const nativePopover = floating && typeof editor.showPopover === 'function';
    if (floating) {
      editor.classList.add('collab-gear-popover');
      editor.setAttribute('id', 'seat-gear-' + inlineKey);
      if (nativePopover) editor.setAttribute('popover', 'auto');
      editor.setAttribute('role', 'dialog');
      editor.setAttribute('aria-label', label);
    }

    function positionPopover() {
      const bounds = trigger.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const margin = 8;
      const gap = 5;
      const popupWidth = Math.min(224, Math.max(0, width - 2 * margin));
      const card = trigger.closest('.collab-mounted, .collab-sidebar');
      const side = card ? card.getBoundingClientRect().left - gap - popupWidth : -Infinity;
      const below = top + height - margin - bounds.bottom - gap;
      const above = bounds.top - gap - top - margin;
      editor.style.width = popupWidth + 'px';
      const besideCard = side >= left + margin;
      if (besideCard) {
        const start = Math.max(top + margin, bounds.top);
        const fits = start + editor.scrollHeight + 2 <= top + height - margin;
        editor.style.left = side + 'px';
        editor.style.top = fits ? start + 'px' : 'auto';
        editor.style.bottom = fits ? 'auto' : window.innerHeight - top - height + margin + 'px';
        editor.style.maxHeight = Math.max(0, height - 2 * margin) + 'px';
        return;
      }
      const flip = editor.scrollHeight + 2 > below && above > below;
      editor.style.left = Math.max(left + margin, Math.min(bounds.right - popupWidth, left + width - popupWidth - margin)) + 'px';
      editor.style.top = flip ? 'auto' : bounds.bottom + gap + 'px';
      editor.style.bottom = flip ? window.innerHeight - bounds.top + gap + 'px' : 'auto';
      editor.style.maxHeight = Math.max(0, flip ? above : below) + 'px';
    }

    function closeEditor(focus = false) {
      if (nativePopover && editor.matches(':popover-open')) editor.hidePopover();
      editor.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      if (inlineEditor?.editor === editor) inlineEditor = null;
      if (focus && trigger.isConnected) trigger.focus({ preventScroll: true });
    }

    let saving = false;
    const selectGear = async value => {
      if (saving) return;
      saving = true;
      errorNotice.hidden = true;
      const previous = inlineEditor?.editor === editor ? inlineEditor : null;
      if (previous) inlineEditor = null;
      try {
        await onChange(value);
        if (!editor.hidden) closeEditor(true);
      } catch (error) {
        if (previous && editor.isConnected && !editor.hidden) inlineEditor = previous;
        errorNotice.textContent = error.message;
        errorNotice.hidden = false;
        if (floating) positionPopover();
        errorToast(error);
      } finally {
        saving = false;
      }
    };
    const heading = () => el('div', { class: 'collab-gear-popover-head' }, [
      el('span', { text: person.name })
    ]);
    function drawTemporary(initial) {
      const picker = temporaryPicker = gearPicker(person, initial, {
        allowProvider: true,
        onModels: () => { if (floating && !editor.hidden && editor.isConnected) positionPopover(); }
      });
      const back = el('button', { type: 'button', class: 'room-text-action collab-gear-back',
        text: tr('← 返回'), onclick: () => {
          if (inlineEditor?.editor === editor) inlineEditor.tuning = null;
          drawMenu();
          if (floating) positionPopover();
          editor.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
        }
      });
      editor.replaceChildren(...[
        floating ? heading() : null, back, picker.node, errorNotice,
        el('button', { type: 'button', class: 'secondary-button small-action collab-gear-apply',
          text: tr('应用'), onclick: () => {
            const tuning = picker.value();
            if (!globalThis.StarportUI.hasModel(tuning)) {
              errorNotice.textContent = tr(tuning.model ? '请选择模型服务' : '请选择模型');
              errorNotice.hidden = false;
              return;
            }
            return selectGear({ mode: 'adhoc', ...tuning });
          } })
      ].filter(Boolean));
      if (inlineEditor?.editor === editor) {
        inlineEditor.tuning = initial;
        picker.node.addEventListener('change', () => {
          if (inlineEditor?.editor === editor) inlineEditor.tuning = picker.value();
        });
      }
    }
    function drawMenu() {
      temporaryPicker = null;
      const option = (name, tuning, current, choose, temporary = false) => {
        const summary = tuning ? [
          providerLabel(tuning), tuning.model || tr('请选择模型'), tuning.effort && tr('思考 {effort}', { effort: effortName(tuning.effort) })
        ].filter(Boolean).join(' · ') : tr('选择厂商与模型');
        return el('button', {
          type: 'button', class: 'collab-gear-option' + (temporary ? ' temporary' : ''), 'aria-pressed': String(current), onclick: choose
        }, [
          el('span', { class: 'collab-gear-option-copy' }, [
            el('span', { text: name }),
            el('small', { class: 'companion-gear-spec', text: summary, title: summary })
          ]),
          current ? icon('check') : temporary ? icon('chevron') : null
        ]);
      };
      editor.replaceChildren(...[
        floating ? heading() : null,
        ...(person.gears || []).map(gear => option(gearDisplayName(gear), gear,
          !adhoc && !legacyRoom && gear.id === (preset || first)?.id,
          () => selectGear({ mode: 'preset', gearId: gear.id }))),
        (!addGear || person.gears?.length) ? option(tr('临时切档'), adhoc ? setting : null, adhoc, () => {
          drawTemporary(currentTuning);
          if (floating) positionPopover();
          editor.querySelector('select')?.focus({ preventScroll: true });
        }, true) : null,
        addGear ? el('button', { type: 'button', class: 'collab-gear-option collab-gear-add', onclick: () => {
          closeEditor();
          addGear();
        } }, [icon('plus'), tr('新增档位')]) : null,
        errorNotice
      ].filter(Boolean));
    }
    function openEditor(tuning, focus = false) {
      if (inlineKey) {
        inlineEditor?.close();
        inlineEditor = { key: inlineKey, editor, trigger, close: closeEditor };
      }
      editor.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      if (tuning) drawTemporary(tuning);
      else drawMenu();
      if (floating) {
        if (nativePopover) editor.showPopover({ source: trigger });
        positionPopover();
        if (focus) (editor.querySelector(tuning ? 'select' : '[aria-pressed="true"]') || editor.querySelector('button'))?.focus({ preventScroll: true });
      }
    }
    const trigger = el('button', { type: 'button', class: className, disabled, 'aria-label': label, title: specs(currentTuning) || currentName,
      'aria-haspopup': floating ? 'dialog' : null, 'aria-controls': floating ? editor.id : null,
      'aria-expanded': 'false', onclick: () => {
        if (nativePopover ? editor.matches(':popover-open') : !editor.hidden) closeEditor(true);
        else openEditor(null, true);
      } }, [el('span', { text: currentName }), icon('chevron')]);
    if (!disabled && inlineKey && inlineEditor?.key === inlineKey) {
      const previous = inlineEditor;
      queueMicrotask(() => {
        if (trigger.isConnected && inlineEditor === previous) openEditor(previous.tuning);
      });
    }
    const escape = event => {
      if (event.key !== 'Escape') return;
      if (editor.hidden) return;
      event.stopPropagation();
      event.preventDefault();
      closeEditor(true);
    };
    editor.addEventListener('keydown', escape);
    trigger.addEventListener('keydown', escape);
    if (nativePopover) editor.addEventListener('toggle', event => {
      if (event.newState === 'closed' && editor.isConnected) closeEditor();
    });
    return { trigger, editor, currentTuning, openEditor, draftTuning: () => temporaryPicker?.value() };
  }

  document.addEventListener('pointerdown', event => {
    const { editor, trigger, close } = inlineEditor || {};
    if (editor && !editor.contains(event.target) && !trigger.contains(event.target)) close();
  });
  document.addEventListener('scroll', event => {
    if (inlineEditor?.editor.isConnected && !inlineEditor.editor.contains(event.target)) inlineEditor.close();
  }, true);
  window.addEventListener('resize', () => inlineEditor?.close());

  function validateTemplate(raw, portable = false) {
    const assert = condition => {
      if (!condition) throw new Error(tr('协作模板格式无效或含有不支持的字段。'));
    };
    const keys = (record, allowed) => assert(record && typeof record === 'object' &&
      !Array.isArray(record) && Object.keys(record).every(key => allowed.includes(key)));
    const checkText = (value, max, required = false) =>
      assert(value == null ? !required : typeof value === 'string' && value.length <= max && (!required || value.trim()));
    const checkBoolean = value => assert(value === undefined || typeof value === 'boolean');
    const hasChoice = (choices, value) => typeof value === 'string' && Object.hasOwn(choices, value);

    keys(raw, portable ? ['format', 'schemaVersion', ...templateFields] : templateFields);
    if (portable) assert(raw.format === format && raw.schemaVersion === 1);
    for (const [key, max] of Object.entries(textFields)) checkText(raw[key], max, key === 'name');
    assert(hasChoice(engines, raw.engine) && Array.isArray(raw.roles) && raw.roles.length >= 1 && raw.roles.length <= 12);
    const ids = new Set();
    for (const role of raw.roles) {
      keys(role, ['id', 'name', 'nameEn', 'kind', 'required', 'prompt', 'visibility', 'accessHint', 'maxParallel']);
      assert(typeof role.id === 'string' && /^[a-zA-Z0-9][\w-]{0,39}$/.test(role.id) && !ids.has(role.id));
      ids.add(role.id);
      checkText(role.name, 60, true);
      checkText(role.nameEn, 60);
      checkText(role.prompt, 6000, true);
      assert(hasChoice(kinds, role.kind) && typeof role.required === 'boolean' &&
        hasChoice(visibilities, role.visibility) && hasChoice(accessHints, role.accessHint === undefined ? '' : role.accessHint) &&
        (role.maxParallel === undefined || positiveInteger(role.maxParallel) !== undefined));
      if (role.maxParallel !== undefined) role.maxParallel = positiveInteger(role.maxParallel);
    }

    const links = raw.links === undefined ? [] : raw.links;
    assert(Array.isArray(links) && links.length <= 32);
    for (const link of links) {
      keys(link, ['from', 'to', 'action']);
      assert(ids.has(link.from) && ids.has(link.to) && link.from !== link.to && hasChoice(actions, link.action));
    }
    const rolesOf = kind => raw.roles.filter(role => role.kind === kind);
    const workers = rolesOf('worker');
    const workerIds = new Set(workers.map(role => role.id));
    const hasLead = rolesOf('lead').some(role => links.some(link => link.from === role.id && link.action === 'delegate'));
    const hasSwarmLead = rolesOf('lead').some(role => links.some(link =>
      link.from === role.id && link.action === 'delegate' && workerIds.has(link.to)));
    const engineValid = {
      orchestrate: workers.length > 0 && hasLead,
      swarm: workers.length > 0 && hasSwarmLead,
      council: rolesOf('panelist').length >= 2 && rolesOf('synthesizer').length > 0,
      review: rolesOf('reviewer').length > 0
    };
    if (!engineValid[raw.engine]) throw new Error(tr('位置或连线不满足当前协作引擎的要求。'));

    const activeLimits = limitsFor(raw.engine);
    const { policy = {}, result = {} } = raw;
    keys(policy, [...Object.keys(activeLimits), ...Object.keys(flags), ...(raw.engine === 'orchestrate' ? ['selfCallDepth'] : [])]);
    for (const [key, [min, max]] of Object.entries(activeLimits)) {
      if (!Object.hasOwn(policy, key)) continue;
      if (max === null) {
        const value = positiveInteger(policy[key]);
        assert(value !== undefined);
        policy[key] = value;
      } else {
        assert(Number.isInteger(policy[key]) && policy[key] >= min && policy[key] <= max);
      }
    }
    if (Object.hasOwn(policy, 'selfCallDepth')) {
      keys(policy.selfCallDepth, [...workerIds]);
      assert(Object.values(policy.selfCallDepth).every(value => selfCallValue(value) !== undefined));
      policy.selfCallDepth = cleanSelfCallDepth(raw, policy.selfCallDepth);
    }
    Object.keys(flags).forEach(key => checkBoolean(policy[key]));
    keys(result, ['synthesizer', 'includeDissents', 'requireVerdict']);
    assert(result.synthesizer === undefined || result.synthesizer === '' || ids.has(result.synthesizer));
    checkBoolean(result.includeDissents);
    checkBoolean(result.requireVerdict);
  }

  function parseImport(source) {
    const invalid = () => new Error(tr('协作模板格式无效或含有不支持的字段。'));
    let payload;
    try { payload = JSON.parse(source); } catch { throw invalid(); }
    if (payload?.format === batchFormat) {
      if (payload.schemaVersion !== 1 || !Array.isArray(payload.collaborations) || !payload.collaborations.length ||
          Object.keys(payload).some(key => !['format', 'schemaVersion', 'collaborations'].includes(key))) throw invalid();
      payload.collaborations.forEach(template => validateTemplate(template, true));
      return { payload, templates: payload.collaborations };
    }
    validateTemplate(payload, true);
    return { payload, templates: [payload] };
  }

  const badge = text => el('span', { class: 'wf-badge', text });
  const engineBadge = template => el('span', { class: 'wf-badge collab-engine', text: engines[template.engine]() });
  const note = text => el('p', { class: 'room-field-hint collab-note', text });
  const button = (text, onclick, { danger = false, disabled = false, primary = false } = {}) =>
    el('button', { type: 'button', class: primary ? 'primary-button' : 'secondary-button small-action' +
      (danger ? ' danger-text' : ''), text, onclick, disabled });
  const submit = (text, disabled = false) => el('button', { type: 'submit', class: 'primary-button', text, disabled });

  function roleVisibility(role, policy, engine) {
    if (engine === 'council' && role.kind === 'synthesizer') return 'conversation';
    if (engine === 'review' && role.kind !== 'reviewer') return role.visibility;
    return policy?.isolated || role.visibility === 'isolated' ||
      role.kind === 'reviewer' && policy?.blindReview ? 'isolated' : 'conversation';
  }

  function roleTag(role, policy, engine) {
    const visibility = roleVisibility(role, policy, engine);
    return el('span', { class: 'wf-library-position', title: visibilities[visibility]() }, [
      visibility === 'isolated' ? icon('eyeOff') : null,
      roleName(role), ' · ', role.required ? tr('必选') : tr('可选'),
      visibility === 'isolated' ? ' · ' + visibilities.isolated() : null
    ]);
  }

  const engineLimits = {
    orchestrate: ['maxCalls', 'maxParallel', 'maxDepth'],
    swarm: ['maxCalls', 'maxParallel', 'maxRetries'],
    council: ['maxParallel'],
    review: ['maxParallel', 'maxRetries']
  };
  const engineFlags = engine => engine === 'review' ? ['blindReview', 'isolated'] :
    engine === 'council' ? ['peerReview', 'isolated'] : ['isolated'];
  const coreOptions = engine => [...engineFlags(engine), ...(['review', 'swarm'].includes(engine) ? ['maxRetries'] : [])];
  const flagLabel = (key, engine) => key !== 'isolated' ? flags[key]() :
    engine === 'council' ? tr('无历史盲测') : engine === 'review' ? tr('复核方独立隔离') : flags[key]();
  const flagHint = (key, engine) => key !== 'isolated' ? policyHints[key]() :
    engine === 'council' ? tr('开启时，初稿只看本次问题和伙伴性格。关闭时，普通观点席还可读取主对话、共享任务状态和共同记忆。主持人始终可看主对话。') :
    engine === 'review' ? tr('开启时，复核工位屏蔽主对话与共同记忆。关闭后，普通复核席还需关闭盲审才能共享上下文。直接复核时始终提供主对话近况。') : policyHints[key]();

  function collaborationFlow(template, policy, assigned, seatParallel = null) {
    const roles = template.roles.filter(role => assigned(role.id));
    const ready = template.roles.every(role => !role.required || assigned(role.id));
    const { engine, id } = template;
    if (engine === 'swarm') {
      const workers = roles.filter(role => role.kind === 'worker');
      const totalSlots = workers.reduce((sum, role) => sum + BigInt(seatCap(role, seatParallel)), 0n);
      const aboveGlobalLimit = totalSlots > BigInt(policy.maxParallel);
      const effectiveParallel = aboveGlobalLimit ? policy.maxParallel : String(totalSlots);
      const hasVerifier = roles.some(role => role.kind === 'reviewer');
      const singleCap = workers.length === 1 ? seatCap(workers[0], seatParallel) : 0;
      const seatSummary = !workers.length ? tr('请至少安排一个行动席。') :
        workers.length === 1 ? (singleCap > 1 ?
          tr('已选「{seat}」（×{cap}），可单席裂变并行派出最多 {parallel} 个独立工位。', {
            seat: roleName(workers[0]), cap: singleCap, parallel: effectiveParallel
          }) : tr('已选「{seat}」（×1），单工位执行并在留言板汇报。', { seat: roleName(workers[0]) })) :
        tr('行动席配置：{seats}。协调员可按需跨席混编并行派工。', {
          seats: workers.map(role => `${roleName(role)} ×${seatCap(role, seatParallel)}`).join(' · ')
        });
      return {
        steps: [
          tr('协调员派活'),
          tr('蜂群并行施工'),
          hasVerifier ? tr('预合并与独立验收') : tr('预合并校验'),
          tr('协调员收口写回')
        ],
        modes: [
          workers.length ? tr('{seats} 个行动席 · 最多 {parallel} 路并发', {
            seats: workers.length, parallel: effectiveParallel
          }) : null,
          hasVerifier ? tr('独立验收') : null,
          policy.isolated ? tr('独立隔离') : null
        ].filter(Boolean),
        notes: [
          seatSummary,
          aboveGlobalLimit ?
            tr('各席并发上限合计 {total} 个工位，受总并发上限约束同一时刻最多运行 {parallel} 个。', {
              total: String(totalSlots), parallel: policy.maxParallel
            }) : null,
          tr('公共留言板 @ 横向唤醒，非盲审席续用同实例工位；Git 仓库自动隔离并在临时集结区预合并。'),
          hasVerifier && roles.some(role => role.kind === 'reviewer' && (policy.blindReview || role.visibility === 'isolated'))
            ? tr('盲审席每轮开独立工位，查看匿名留言板。') : null,
          !ready && workers.length > 0 ? tr('先选齐必选席位再运行。') : null
        ].filter(Boolean)
      };
    }
    if (engine === 'council') {
      const count = roles.filter(role => role.kind === 'panelist').length;
      const fits = BigInt(2 * count + 1) <= BigInt(policy.maxCalls);
      const peer = policy.peerReview && fits;
      const configured = ready && count >= 2 && roles.some(role => role.kind === 'synthesizer');
      return {
        steps: [tr('独立起草'), ...(peer ? [tr('匿名互评')] : []), tr('主持人综合')],
        modes: [peer ? tr('3 阶段 · 匿名互评') : tr('2 阶段 · 直接综合'),
          policy.isolated && tr('无历史盲测')].filter(Boolean),
        notes: [
          configured ? tr('已选 {count} 个观点席 · 预计 {calls} 次调用', { count, calls: (peer ? 2 : 1) * count + 1 }) :
            tr('已选 {count} 个观点席 · 选齐主持人和至少两个观点席后可运行。', { count }),
          peer ? tr('至少两份初稿成功后，同一批观点席会互评打乱的回答 A/B/C…。') :
            policy.peerReview && !fits && tr('调用额度不足时，主持人直接综合初稿。')
        ].filter(Boolean)
      };
    }
    if (engine === 'review') {
      const author = hasAuthor(template, roles);
      const reviewers = roles.filter(role => role.kind === 'reviewer');
      const locked = reviewers.filter(role => role.visibility === 'isolated');
      const allBlind = policy.blindReview || reviewers.length > 0 && locked.length === reviewers.length;
      const isolated = policy.isolated || allBlind;
      const retries = author ? policy.maxRetries : 0;
      const visibility = allBlind ? tr('盲审') :
        locked.length ? tr('部分盲审') : null;
      const isolation = isolated ? tr('独立隔离') : locked.length ? tr('部分隔离') : tr('复核共享上下文');
      const count = reviewers.length;
      let review = tr('复核');
      if (count > 1) {
        if (policy.maxParallel === 1) review = tr('{count} 位复核方逐一检查', { count });
        else if (count > policy.maxParallel) review = tr('{count} 位复核方检查 · 最多 {parallel} 位同时进行', {
          count, parallel: policy.maxParallel
        });
        else review = tr('{count} 位复核方并行检查', { count });
      }
      const maker = id === 'builtin_maker_checker' && !template.customized;
      const planned = roles.some(role => role.kind === 'lead') ? [tr('先定目标与标准')] : [];
      return {
        steps: [...planned, ...(maker ? [tr('制作'), tr('上手把关'), ...(retries ? [tr('没调顺就打回再调')] : [])] :
          author ? [tr('产出方起草'), review, ...(retries ? [tr('驳回后修订，重新复核')] : [])] :
          [reviewers.length > 1 ? review : tr('复核已有内容')])],
        modes: [visibility, isolation, author ? tr('修订 {count} 轮', { count: retries }) : tr('直接复核')].filter(Boolean),
        notes: [
          !reviewers.length && tr('请选择至少一位复核方。'),
          !ready && reviewers.length > 0 && tr('先选齐必选席位再运行。'),
          !author && tr('直接复核仍读取主对话近况')
        ].filter(Boolean)
      };
    }
    const erwin = id === 'builtin_erwin_levi' && !template.customized;
    return {
      steps: erwin ? [tr('艾尔文规划'), tr('里维执行'), tr('艾尔文验收')] :
        [tr('指挥拆解'), tr('按需委派'), tr('指挥收口')],
      modes: policy.isolated ? [tr('独立隔离')] : [],
      notes: [
        policy.isolated ? tr('每次委派开独立工位，只看本次要求和任务。') :
          tr('同一非隔离执行位空闲时续聊，忙时另开工位。'),
        !ready && tr('先选齐必选席位再运行。'),
        ...(id === 'builtin_all_hands' && !template.customized ? [
          assigned('scout') ? tr('侦察已选 · 按需查资料') : tr('侦察留空'),
          assigned('designer') ? tr('创作已选 · 先出方案与样板，交付前验效果') : tr('创作留空'),
          assigned('inspector') ? tr('副脑已选 · 事前审方案，事后找漏洞') : tr('副脑留空')
        ] : [])
      ].filter(Boolean)
    };
  }

  function libraryFlow(template) {
    const { id, engine, policy } = template;
    let lines;
    if (engine === 'council') {
      lines = [
        policy.peerReview ? tr('观点席起草 → 匿名互评 → 主持人综合') : tr('观点席起草 → 主持人直接综合'),
        policy.peerReview ? tr('同一批观点席做互评。关掉互评可少等一轮。') :
          tr('开启互评后，同一批观点席多做一轮匿名检查。'),
        id === 'builtin_council' && !template.customized ? tr('无历史盲测只影响观点席初稿。可加观点席 3–4，增加视角与调用。') :
          tr('无历史盲测只影响观点席初稿。')
      ];
    } else if (engine === 'swarm') {
      lines = [
        tr('协调员派活 → 行动席并行施工与留言板 @ 对表 → 预合并验收后写回'),
        tr('最少只填 1 个行动席即可单席多工位裂变，也可多席跨厂商混编并各自设并发上限。'),
        tr('Git 仓库自动创建无痕临时工作树隔离并在集结区预合并，非 Git 目录自动退化为排队写锁。')
      ];
    } else if (id === 'builtin_maker_checker' && !template.customized) {
      lines = [
        tr('制作 → 上手把关 → 没调顺就打回再调'),
        tr('只需制作和把关两席。加策划会先定目标与标准，加体验把关会多一位伙伴从使用者角度检查。'),
        tr('把关方看成果本身，打回时附依据。打回次数用完仍未通过时停下，由你决定。')
      ];
    } else if (engine === 'review') {
      lines = id === 'builtin_review' && !template.customized ? [
        tr('产出方起草 → 独立复核 → 驳回时修订'),
        tr('留空产出方时直接复核已有内容。选两位复核方可并行检查。'),
        tr('默认盲审并隔离。关闭两项后，普通复核席可共享对话上下文。')
      ] : [tr('复核 → 有产出方时可打回修订'), tr('调整盲审与隔离，决定是否隐藏身份及共享上下文。')];
    } else {
      lines = [
        id === 'builtin_erwin_levi' && !template.customized ? collaborationFlow(template, policy, () => true).steps.join(' → ') :
          tr('编排席位按连线委派，指挥汇总交付。'),
        policy.isolated ? tr('当前每次委派开独立工位，关闭后普通席位可共享上下文。') :
          tr('默认共享上下文，返工续聊。开启隔离后，每次委派开新工位。'),
        id === 'builtin_all_hands' && !template.customized && tr('可选侦察按需调研。可选创作席出设计与样板。可选副脑事前审方案、事后查漏洞。')
      ].filter(Boolean);
    }
    return el('div', { class: 'collab-library-flow' }, [el('strong', { text: lines[0] }), ...lines.slice(1).map(note)]);
  }
  function budgetText(policy, engine) {
    const activeLimits = limitsFor(engine);
    return engineLimits[engine].map(key => {
      const [, , fallback, label] = activeLimits[key];
      return label() + ' ' + (policy?.[key] ?? fallback);
    }).join(' · ');
  }

  function linkDetails(template) {
    const names = new Map(template.roles.map(role => [role.id, roleName(role)]));
    const links = template.links || [];
    return el('div', { class: 'collab-link-list' }, [
      el('strong', { text: tr('调用与结果连线') }),
      links.length ? el('ul', {}, links.map(link => el('li', {
        text: names.get(link.from) + ' → ' + names.get(link.to) + ' · ' +
          (template.engine === 'orchestrate' && link.action === 'delegate' ? tr('自动授权委派') : actions[link.action]())
      }))) : note(tr('没有声明连线。'))
    ]);
  }

  function engineHint(template, policy = template.policy) {
    if (template.engine === 'orchestrate') return tr('按连线委派，非隔离工位返工时续聊。');
    if (template.engine === 'swarm') {
      return tr('协调员在公共留言板 @ 行动席并行派活，自动无痕隔离工作树并在临时集结区预合并验收后安全写回。');
    }
    if (template.engine === 'council') return tr('观点席独立作答，可加匿名互评，再由主持人综合。');
    const activeLimits = limitsFor(template.engine);
    const blind = template.roles.filter(role => role.kind === 'reviewer')
      .every(role => role.visibility === 'isolated' || policy?.blindReview);
    return [blind ? tr('复核方独立盲审。') : tr('复核方按位置设置查看上下文。'),
      (policy?.maxRetries ?? activeLimits.maxRetries[2]) > 0 && template.roles.some(role => role.kind === 'author') ? tr('打回修订时产出方续聊。') : null,
      template.roles.some(role => role.kind === 'author' && !role.required) ? tr('留空可选产出方可直接复核已有内容。') : null
    ].filter(Boolean).join(' ');
  }

  function openImportPreview({ payload, templates }, back) {
    showDialog({
      size: 'wide sp-dialog sp-dialog-standard', title: tr('确认导入协作模板'),
      body: [
        el('p', { class: 'room-dialog-note', text: tr('这是纯声明式配置，文件不含可执行脚本、命令或密钥字段。导入后不会自动启用。请检查位置提示词和调用关系。') }),
        el('ul', { class: 'wf-library' }, templates.map(template => el('li', { class: 'wf-library-card' }, [
          el('div', { class: 'wf-library-heading' }, [el('strong', { text: collabName(template) }), engineBadge(template)]),
          note(tr('作者 {author} · 许可证 {license}', { author: template.author?.trim() || tr('未填写'), license: template.license?.trim() || 'MIT' })),
          collabDesc(template) ? note(collabDesc(template)) : null,
          el('div', { class: 'collab-preview-roles' }, template.roles.map(role => el('details', {}, [
            el('summary', {}, [roleTag(role, template.policy, template.engine), roleVisibility(role, template.policy, template.engine) === 'conversation'
              ? badge(visibilities.conversation()) : null]),
            el('p', { class: 'collab-prompt', text: roleDuty(role) })
          ]))),
          note(engineHint(template)),
          linkDetails(template),
          note(budgetText(template.policy, template.engine)),
          ...selfCallSeats(template).flatMap(role => {
            const depth = selfCallValue(template.policy?.selfCallDepth?.[role.id]);
            if (depth === undefined) return [];
            return [note(depth === false ? tr('「{role}」自调用关闭', { role: roleName(role) }) :
              tr('「{role}」自调用深度 {depth}', { role: roleName(role), depth }))];
          })
        ])))
      ],
      footer: [button(tr('取消'), back), submit(tr('确认导入'))],
      onsubmit: async () => {
        const result = await call('/collaborations/import', 'POST', payload);
        toast(tr('已导入 {count} 个协作模板', { count: result.collaborations.length }));
        back();
      }
    });
  }

  function restoreTemplate(template, onDone, back) {
    confirmDialog({
      title: tr('恢复内置协作模板？'), eyebrow: collabName(template),
      text: tr('模板定义将恢复为内置默认值，并应用到使用它的对话。'),
      confirm: tr('恢复默认'), back,
      action: async () => onDone(await call(pathFor(template.id), 'PATCH', { resetBuiltin: true }))
    });
  }

  function openCollabLibrary({ onDone = closeDialog, chatId = state.chat?.id } = {}) {
    const redraw = () => openCollabLibrary({ onDone, chatId });
    const download = path => safe(async () => {
      const template = path ? collaboration(path) : null;
      const data = await api(path ? pathFor(path) + '/export' : '/collaborations/export');
      const name = template ? collabName(template).slice(0, 45) + '.starport-collab.json' : 'starport-collabs.json';
      globalThis.StarportAgentsRoom.downloadTemplateJson(name, data);
    });
    const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
    const importButton = button(tr('导入模板…'), () => file.click());
    file.onchange = async () => {
      const selected = file.files?.[0];
      file.value = '';
      if (!selected) return;
      importButton.disabled = true;
      try {
        const preview = parseImport(await selected.text());
        if (file.isConnected) openImportPreview(preview, redraw);
      } catch (error) { errorToast(error); }
      finally { importButton.disabled = false; }
    };

    const cards = collaborations().map(template => {
      const attached = collabMounts().filter(mount => mount.collabId === template.id);
      const where = attached.map(mount => {
        const chat = chatById(mount.chatId);
        const group = state.projects?.find(group => group.id === chat?.project_id);
        return chat ? [group?.name || group?.title, chat.title].filter(Boolean).join(' / ') :
          tr('未知对话（{id}）', { id: mount.chatId });
      });
      const edit = () => openCollabEditor(template, { onDone: redraw, back: redraw });
      const remove = () => confirmDialog({
        title: tr('删除协作模板？'), eyebrow: collabName(template), danger: true,
        text: where.length ? tr('删除后将从以下对话卸下：{chats}。', { chats: where.join('、') }) : tr('尚未挂到任何对话'),
        confirm: tr('删除'), back: redraw,
        action: async () => {
          await call(pathFor(template.id), 'DELETE');
          redraw();
        }
      });
      return el('li', { class: 'wf-library-card' }, [
        el('div', { class: 'wf-library-heading' }, [
          el('strong', { text: collabName(template) }), engineBadge(template),
          badge(template.builtin ? template.customized ? tr('内置 · 已自定义') :
            tr('内置 · MIT') : tr('自定义')),
          badge(tr('已挂 {count} 个对话', { count: attached.length }))
        ]),
        collabDesc(template) ? note(collabDesc(template)) : null,
        libraryFlow(template),
        el('div', { class: 'wf-library-positions' }, template.roles.map(role => roleTag(role, template.policy, template.engine))),
        el('div', { class: 'wf-library-bottom' }, [
          el('div', { class: 'wf-library-actions' }, [
            button(tr('查看席位'), () => {
              closeDialog();
              globalThis.StarportAgentsRoom.showCollab(template.id);
            }),
            button(tr('编辑'), edit),
            button(tr('复制'), () => openCollabEditor(template, { copy: true, onDone: redraw, back: redraw })),
            button(tr('导出'), download(template.id)),
            template.customized ? button(tr('恢复默认'), () => restoreTemplate(template, redraw, redraw)) : null,
            !template.builtin ? button(tr('删除'), remove, { danger: true, disabled: attached.some(mount => mount.runningId) }) : null
          ])
        ])
      ]);
    });
    showDialog({
      size: 'wide sp-dialog sp-dialog-standard', title: tr('协作模板'),
      body: [
        el('div', { class: 'template-toolbar-row' }, [
          el('p', { class: 'room-dialog-note', text: tr('协作模板用纯声明式 JSON 定义位置、隔离边界与委派连线，可跨项目复用，也可导出分享。') }),
          el('div', { class: 'template-toolbar-actions' }, [importButton, button(tr('导出全部'), download()), file])
        ]),
        cards.length ? el('ul', { class: 'wf-library' }, cards) : note(tr('还没有协作模板。'))
      ],
      footer: [button(tr('＋ 新建协作模板'), () => openCollabEditor(null, { onDone: redraw, back: redraw })),
        button(tr('完成'), onDone, { primary: true })]
    });
  }

  const option = (value, label) => el('option', { value, text: label });
  function selectFor(choices, value, onchange) {
    const select = el('select', { onchange: event => onchange(event.target.value) }, choices.map(([key, label]) => option(key, label)));
    select.value = value;
    return select;
  }
  const choicesOf = labels => Object.entries(labels).map(([key, label]) => [key, label()]);
  const toggle = (label, checked, onchange, disabled = false, hint = '') => el('label', { class: 'room-check' }, [
    el('input', { type: 'checkbox', checked, disabled, onchange: event => onchange(event.target.checked) }),
    hint ? el('span', { class: 'collab-check-copy' }, [
      el('span', { text: label }), el('span', { class: 'room-field-hint', text: hint })
    ]) : el('span', { text: label })
  ]);
  function editText(record, key, label, max, { multiline = false, required = false, rows = 3, onEdit } = {}) {
    return field(label, el(multiline ? 'textarea' : 'input', {
      type: multiline ? null : 'text', value: record[key] || '', maxlength: max,
      rows: multiline ? rows : null, required,
      oninput: event => {
        record[key] = event.target.value;
        onEdit?.();
      }
    }));
  }

  function positiveIntegerInput(attrs, onValue) {
    return el('input', {
      type: 'text', inputmode: 'numeric', pattern: positiveIntegerPattern, ...attrs,
      oninput: onValue && (event => {
        const raw = event.target.value;
        const value = positiveInteger(raw);
        if (raw === '' || value !== undefined) onValue(value);
      })
    });
  }

  function numberField(label, attrs, min, max, onValue, hint) {
    const unbounded = max === null;
    const needsExactInput = raw => unbounded && typeof positiveInteger(raw) === 'string';
    const inheritedValue = attrs.placeholder ?? '';
    const startsExact = needsExactInput(attrs.value || inheritedValue);
    const canEdit = input => !input.readOnly && !input.disabled;
    let seeded = false;
    const seedInheritedValue = ({ target: input }) => {
      if (!canEdit(input) || input.value !== '' || !input.placeholder || input.validity.badInput) return;
      // The native stepper reads the value after the initiating event.
      input.value = input.placeholder;
      seeded = true;
      setTimeout(() => {
        if (seeded) input.value = '';
        seeded = false;
      }, 0);
    };
    const updateValue = ({ target: input }) => {
      if (!canEdit(input)) return;
      seeded = false;
      const raw = input.value;
      const value = unbounded ? positiveInteger(raw) : Number(raw);
      if (unbounded) {
        input.setCustomValidity(raw !== '' && value === undefined ? tr('可输入任意正整数。') : '');
        // Preserve exact digits once native number stepping would round them.
        if (needsExactInput(raw || inheritedValue) && input.type === 'number' && !input.validity.badInput) {
          input.type = 'text';
          input.value = raw;
        }
      }
      if (input.validity?.badInput) return;
      if (raw === '') onValue(undefined);
      else if (unbounded ? value !== undefined : Number.isInteger(value) && value >= min && value <= max) onValue(value);
    };
    const stepExact = (input, direction) => {
      if (!canEdit(input)) return;
      const value = positiveInteger(input.value || inheritedValue);
      if (value === undefined && input.value) return;
      const next = value === undefined ? BigInt(min) : BigInt(value) + direction;
      if (next < min) return;
      input.value = String(next);
      updateValue({ target: input });
    };
    const insertUnrepresentable = (event, raw) => {
      const input = event.target;
      if (!canEdit(input) || input.type !== 'number' || !needsExactInput(raw) || Number.isFinite(Number(raw))) return;
      event.preventDefault();
      input.type = 'text';
      input.value = raw;
      updateValue(event);
    };
    const input = el('input', {
      type: startsExact ? 'text' : 'number', inputmode: unbounded ? 'numeric' : null, min, max, step: 1, ...attrs,
      onmousedown: event => {
        if (event.button === 0 && event.target.type === 'number') seedInheritedValue(event);
      },
      onwheel: event => {
        const input = event.target;
        if (input === document.activeElement && input.type === 'number' && event.deltaY && !event.ctrlKey) {
          seedInheritedValue(event);
        }
      },
      onkeydown: event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        if (event.target.type === 'number') seedInheritedValue(event);
        else {
          event.preventDefault();
          stepExact(event.target, event.key === 'ArrowUp' ? 1n : -1n);
        }
      },
      onblur: event => {
        const input = event.target;
        if (canEdit(input) && input.type === 'text' && !needsExactInput(input.value || inheritedValue) && input.checkValidity()) {
          input.type = 'number';
        }
      },
      onbeforeinput: unbounded && (event => insertUnrepresentable(event, event.data)),
      onpaste: unbounded && (event => insertUnrepresentable(event, event.clipboardData?.getData('text'))),
      oninput: updateValue
    });
    const item = field(label, input, hint);
    if (!unbounded || attrs.readonly) return item;
    const arrow = (name, direction) => el('span', {
      class: 'collab-exact-step-' + name,
      onmousedown: event => event.preventDefault(),
      onclick: event => {
        event.preventDefault();
        input.focus();
        stepExact(input, direction);
      }
    });
    const children = [...item.children];
    children[1] = el('span', { class: 'collab-number-input' }, [input,
      el('span', { class: 'collab-exact-stepper', 'aria-hidden': 'true' }, [arrow('up', 1n), arrow('down', -1n)])
    ]);
    item.replaceChildren(...children);
    return item;
  }

  function seatParallelInput(role, cap, attrs, onValue) {
    return positiveIntegerInput({
      value: String(cap), required: true,
      'aria-label': tr('{role}并发上限', { role: roleName(role) }),
      title: tr('该行动席最多同时派出 {count} 个工位', { count: cap }),
      ...attrs
    }, onValue);
  }

  const seatParallelLabel = input => el('label', { class: 'collab-seat-parallel-label' }, [
    el('span', { 'aria-hidden': 'true', text: '×' }), input
  ]);

  function policyFields(engine, policy, { inherited, keys = [...coreOptions(engine), ...engineLimits[engine].filter(key => key !== 'maxRetries')],
    onChange = () => {}, statuses } = {}) {
    const activeLimits = limitsFor(engine);
    const update = (key, value) => {
      if (value === undefined) delete policy[key];
      else policy[key] = value;
      onChange();
    };
    return el('div', { class: 'room-field-grid collab-policy-grid' }, keys.map(key => {
      let item;
      if (activeLimits[key]) {
        const [min, max, fallback, label] = activeLimits[key];
        const attrs = {
          required: !inherited,
          value: String(policy[key] ?? (inherited ? '' : fallback)),
          placeholder: inherited ? String(inherited[key] ?? fallback) : null,
        };
        item = numberField(label(), attrs, min, max, value => update(key, value), policyHint(key, engine));
      } else if (inherited) {
        item = field(flagLabel(key, engine), selectFor([
          ['', tr('沿用模板（{value}）', { value: enabledText(inherited[key]) })],
          ['true', enabledText(true)], ['false', enabledText(false)]
        ], Object.hasOwn(policy, key) ? String(policy[key]) : '', value => update(key, value === '' ? undefined : value === 'true')), flagHint(key, engine));
      } else {
        item = toggle(flagLabel(key, engine), !!policy[key], value => update(key, value), false, flagHint(key, engine));
      }
      if (statuses) {
        const status = el('span', { class: 'collab-option-status' });
        statuses.set(key, status);
        item.append(status);
      }
      return item;
    }));
  }

  const enabledText = enabled => enabled ? tr('开') : tr('关');
  const roundsText = count => tr('{count} 轮', { count });

  function setSelfCallDepth(policy, depths) {
    if (Object.keys(depths).length) policy.selfCallDepth = depths;
    else delete policy.selfCallDepth;
  }

  function collabRuleOverrides(template, overrides) {
    const result = { ...overrides };
    setSelfCallDepth(result, cleanSelfCallDepth(template, overrides?.selfCallDepth));
    return result;
  }

  const selfCallLabel = role => tr('允许「{role}」自调用', { role: roleName(role) || role.id });

  function selfCallFields(template, policy, inherited, labels) {
    const workers = selfCallSeats(template);
    if (!workers.length) return null;
    return el('section', { class: 'collab-self-call' }, [
      el('h3', { text: tr('执行席自调用') }),
      note(tr('可输入任意正整数。每条分支只计算同一席位连续调用自己的次数，首次受派不计。')),
      ...workers.map(role => {
        const { id } = role;
        const templateDepth = selfCallValue(inherited?.selfCallDepth?.[id]);
        let current = selfCallValue(policy.selfCallDepth?.[id]);
        const depthSlot = el('div', { class: 'collab-self-call-depth' });
        const save = value => {
          const depths = { ...policy.selfCallDepth };
          if (value === undefined) delete depths[id];
          else depths[id] = value;
          setSelfCallDepth(policy, depths);
        };
        const drawDepth = () => {
          const depth = current ?? templateDepth;
          depthSlot.replaceChildren(...(depth ? [numberField(tr('自调用深度'), {
            value: String(depth), required: true, readonly: current === undefined
          }, 1, null, value => { if (value !== undefined) save(value); })] : []));
        };
        const change = value => {
          current = value;
          save(value);
          drawDepth();
        };
        const label = selfCallLabel(role);
        const control = inherited ? field(label, selectFor([
          ['', tr('沿用模板（{value}）', { value: enabledText(!!templateDepth) })],
          ['true', enabledText(true)], ['false', enabledText(false)]
        ], current === undefined ? '' : String(!!current), value =>
          change(value === '' ? undefined : value === 'false' ? false : templateDepth || 1)
        )) : toggle(label, !!current, enabled => change(enabled ? 1 : false));
        if (labels) labels.set(id, control.children[1]);
        drawDepth();
        return el('div', { class: 'collab-self-call-seat', 'data-role-id': id }, [control, depthSlot]);
      })
    ]);
  }

  // A required author seat never means direct review, even before someone is picked for it.
  function hasAuthor(template, seats) {
    return [...seats, ...template.roles.filter(role => role.required)].some(role => role.kind === 'author');
  }

  function mountOptionStatus(template, policy, assigned, statuses) {
    const seats = template.roles.filter(role => assigned(role.id));
    const reviewers = seats.filter(role => role.kind === 'reviewer');
    const locked = reviewers.filter(role => role.visibility === 'isolated');
    const partial = locked.length > 0 && locked.length < reviewers.length;
    for (const [key, status] of statuses) {
      const valueText = key === 'maxRetries' ? roundsText : enabledText;
      const fallback = valueText(template.policy[key]);
      let current = valueText(policy[key]), reason = '';
      if (template.engine === 'review') {
        if (key === 'maxRetries' && !hasAuthor(template, seats)) {
          current = roundsText(0);
          reason = tr('直接复核');
        }
        if (key === 'blindReview' || key === 'isolated') {
          const on = policy[key] || key === 'isolated' && policy.blindReview;
          current = on || !partial ? enabledText(on || locked.length > 0) :
            key === 'blindReview' ? tr('部分盲审') : tr('部分隔离');
          if (locked.length) reason = tr('{seats} 由席位定义锁定为隔离和盲审', { seats: locked.map(roleName).join(' · ') });
          else if (key === 'isolated' && !policy.isolated && policy.blindReview) reason = tr('盲审同时开启隔离');
        }
      }
      if (template.engine === 'swarm' && key === 'maxRetries' && !seats.some(role => role.kind === 'reviewer')) {
        current = roundsText(0);
        reason = tr('未选独立验收');
      }
      if (key === 'peerReview' && policy.peerReview &&
        BigInt(2 * seats.filter(role => role.kind === 'panelist').length + 1) > BigInt(policy.maxCalls)) {
        current = enabledText(false);
        reason = tr('调用额度不足时，主持人直接综合初稿。');
      }
      status.textContent = reason ? tr('当前 {current} · 模板默认 {default} · {reason}', { current, default: fallback, reason }) :
        tr('当前 {current} · 模板默认 {default}', { current, default: fallback });
    }
  }

  function openCollabEditor(source, { copy = false, onDone = closeDialog, back = closeDialog } = {}) {
    const template = copy ? null : source;
    const definition = source ? JSON.parse(JSON.stringify(Object.fromEntries(templateFields.map(key => [key, source[key]])))) : {
      name: '', nameEn: '', description: '', descriptionEn: '', version: '1.0.0', author: '', license: 'MIT',
      engine: 'orchestrate',
      roles: [
        { id: 'lead', name: kinds.lead(), nameEn: '', kind: 'lead', required: true, prompt: '', visibility: 'conversation', accessHint: '' },
        { id: 'worker', name: kinds.worker(), nameEn: '', kind: 'worker', required: true, prompt: '', visibility: 'conversation', accessHint: '' }
      ],
      links: [{ from: 'lead', to: 'worker', action: 'delegate' }],
      policy: Object.fromEntries(Object.entries(limits).map(([key, [, , fallback]]) => [key, fallback])),
      result: { synthesizer: '', includeDissents: false, requireVerdict: false }
    };
    if (copy) {
      definition.name = tr('{name}（副本）', { name: source.name }).slice(0, 80);
      if (definition.nameEn) definition.nameEn = `${definition.nameEn} (copy)`.slice(0, 80);
    }
    const roles = el('div', { class: 'collab-edit-roles' });
    const links = el('div', { class: 'collab-edit-links' });
    const policySection = el('section', { class: 'collab-form-section' });
    const selfCalls = el('div', { class: 'collab-editor-self-call' });
    const selfCallLabels = new Map();
    const resultSection = el('section', { class: 'collab-form-section' });
    const requirements = {
      orchestrate: () => tr('至少安排一个指挥、一个执行位和一条由指挥发出的委派连线。'),
      swarm: () => tr('至少安排一个协调员（指挥）、一个行动席（执行）和一条由协调员发出的委派连线。'),
      council: () => tr('至少安排两个观点席和一个汇总席。'),
      review: () => tr('至少安排一个复核方。')
    };
    const engineNote = note(requirements[definition.engine]());
    engineNote.classList.add('collab-editor-engine-note');
    const positionHints = {
      orchestrate: () => tr('指定开始协作并最终交卷的指挥位。'),
      swarm: () => tr('指定统筹派活并最终收口交卷的协调员位置。'),
      council: () => tr('指定归纳共识与分歧的汇总席。'),
      review: () => tr('指定负责起草与修订的产出方。')
    };
    function cleanRoleParallel() {
      for (const role of definition.roles) {
        if (definition.engine !== 'swarm' || role.kind !== 'worker') delete role.maxParallel;
      }
    }
    let nextRole = 1;
    const labels = () => definition.roles.map(role => [role.id, roleName(role) || role.id]);
    const addButton = (label, onclick, disabled) => el('button', {
      type: 'button', class: 'sp-btn sp-btn-ghost', onclick, disabled
    }, [icon('plus'), el('span', { text: label })]);
    function drawResults() {
      const engine = definition.engine;
      resultSection.replaceChildren(
        el('h3', { text: tr('结果选项') }),
        field(tr('收口位置'), selectFor(
          [['', tr('由引擎决定')], ...labels()], definition.result.synthesizer,
          value => { definition.result.synthesizer = value; }
        ), positionHints[engine]() + ' ' + tr('由引擎决定时，选第一个符合条件的位置。')),
        toggle(tr('列出分歧'), definition.result.includeDissents, value => { definition.result.includeDissents = value; },
          false, tr('汇总时单列不同观点和各自的依据。')),
        toggle(tr('要求验收结论'), definition.result.requireVerdict, value => { definition.result.requireVerdict = value; },
          false, engine === 'review' ? tr('每位复核方都须在末行写「验收：通过」，否则本轮验收未通过。')
            : tr('汇总时标明验收结论及仍需验证的问题。'))
      );
    }
    function drawPolicy() {
      policySection.replaceChildren(el('h3', { text: tr('协作策略') }),
        policyFields(definition.engine, definition.policy), selfCalls);
    }
    function drawLinks() {
      const available = labels();
      const selectEndpoint = (link, key, label) => field(label, selectFor(
        available, link[key], value => { link[key] = value; }
      ));
      links.replaceChildren(
        el('h3', { text: tr('调用与结果连线') }),
        ...definition.links.map((link, index) => el('div', { class: 'collab-link-edit' }, [
          selectEndpoint(link, 'from', tr('起点')),
          selectEndpoint(link, 'to', tr('终点')),
          field(tr('连线动作'), selectFor(choicesOf(actions), link.action, value => { link.action = value; })),
          iconButton('trash', tr('移除连线'), () => {
            definition.links.splice(index, 1);
            drawLinks();
          }, 'sp-btn sp-btn-icon sp-btn-ghost sp-btn-danger collab-link-remove')
        ])),
        addButton(tr('添加连线'), () => {
          definition.links.push({ from: available[0][0], to: available[1][0], action: 'delegate' });
          drawLinks();
        }, available.length < 2 || definition.links.length >= 32)
      );
      drawResults();
    }
    function drawSelfCalls() {
      setSelfCallDepth(definition.policy, cleanSelfCallDepth(definition, definition.policy.selfCallDepth));
      selfCallLabels.clear();
      const selfCall = selfCallFields(definition, definition.policy, undefined, selfCallLabels);
      selfCalls.replaceChildren(...(selfCall ? [selfCall] : []));
      selfCalls.hidden = !selfCall;
    }
    function drawRoles() {
      roles.replaceChildren(
        el('h3', { text: tr('位置与职责') }),
        ...definition.roles.map((role, index) => {
          const move = delta => {
            const neighbor = definition.roles[index + delta];
            definition.roles[index + delta] = role;
            definition.roles[index] = neighbor;
            drawRoles();
          };
          const reorder = (glyph, label, delta) => {
            const control = iconButton(glyph, label, () => move(delta), 'sp-btn sp-btn-icon sp-btn-ghost');
            control.disabled = !definition.roles[index + delta];
            return control;
          };
          const title = el('strong');
          const updateTitle = () => {
            title.textContent = roleName(role).trim() || role.id;
            const label = selfCallLabels.get(role.id);
            if (label) label.textContent = selfCallLabel(role);
          };
          updateTitle();
          const name = editText(role, 'name', tr('位置名称'), 60, { required: true, onEdit: updateTitle });
          const nameEn = editText(role, 'nameEn', tr('位置英文名称'), 60, { onEdit: updateTitle });
          name.onchange = nameEn.onchange = drawLinks;
          const remove = iconButton('trash', tr('移除位置'), () => {
            definition.roles.splice(index, 1);
            definition.links = definition.links.filter(link => link.from !== role.id && link.to !== role.id);
            if (definition.result.synthesizer === role.id) definition.result.synthesizer = '';
            drawRoles();
          }, 'sp-btn sp-btn-icon sp-btn-ghost sp-btn-danger');
          remove.disabled = definition.roles.length === 1;
          return el('section', { class: 'collab-role-editor' }, [
            el('header', { class: 'collab-row-head' }, [
              el('div', { class: 'collab-role-title' }, [
                title, el('span', { class: 'sp-mono', text: role.id })
              ]),
              toggle(tr('必选位置'), role.required, value => { role.required = value; }),
              el('div', { class: 'collab-role-actions' }, [
                reorder('up', tr('上移位置'), -1), reorder('down', tr('下移位置'), 1), remove
              ])
            ]),
            el('div', { class: 'room-field-grid' }, [name, nameEn]),
            el('div', {
              class: 'room-field-grid' + (definition.engine === 'swarm' && role.kind === 'worker' ? '' : ' collab-editor-three')
            }, [
              field(tr('位置类型'), selectFor(choicesOf(kinds), role.kind, value => {
                role.kind = value;
                if (definition.engine === 'swarm') {
                  if (value === 'worker') role.maxParallel ??= 2;
                  else delete role.maxParallel;
                  drawRoles();
                } else {
                  drawSelfCalls();
                  drawLinks();
                }
              })),
              field(tr('可见性'), selectFor(choicesOf(visibilities), role.visibility, value => { role.visibility = value; })),
              field(tr('权限建议'), selectFor(choicesOf(accessHints), role.accessHint || '', value => { role.accessHint = value; })),
              definition.engine === 'swarm' && role.kind === 'worker' ? numberField(tr('单席并发上限'), {
                value: String(seatCap(role)), required: true
              }, 1, null, value => { if (value !== undefined) role.maxParallel = value; }, tr('可输入任意正整数。')) : null
            ].filter(Boolean)),
            editText(role, 'prompt', tr('位置提示词'), 6000, { required: true, multiline: true })
          ]);
        }),
        addButton(tr('添加位置'), () => {
          let id;
          do { id = 'seat_' + nextRole++; } while (definition.roles.some(role => role.id === id));
          const kind = { orchestrate: 'worker', swarm: 'worker', council: 'panelist', review: 'reviewer' }[definition.engine];
          definition.roles.push({
            id, name: '', nameEn: '', kind, required: true, prompt: '', visibility: 'conversation', accessHint: '',
            ...(definition.engine === 'swarm' && kind === 'worker' ? { maxParallel: 2 } : {})
          });
          drawRoles();
        }, definition.roles.length >= 12)
      );
      drawSelfCalls();
      drawLinks();
    }
    drawRoles();
    drawPolicy();
    const metadata = el('details', { class: 'sp-disclosure collab-editor-meta', open: english() }, [
      el('summary', { text: tr('双语与发布') }),
      el('div', { class: 'sp-disclosure-body' }, [
        editText(definition, 'nameEn', tr('英文名称'), 80),
        editText(definition, 'descriptionEn', tr('英文简介'), 4000, { multiline: true, rows: 2 }),
        el('div', { class: 'room-field-grid collab-editor-three' }, [
          editText(definition, 'author', tr('作者'), 80),
          editText(definition, 'license', tr('许可证'), 60),
          editText(definition, 'version', tr('版本'), 40)
        ])
      ])
    ]);
    const redraw = () => showDialog({
      size: 'wide sp-dialog collab-editor-dialog', showSubmitError: true,
      title: template ? tr('编辑协作模板') : copy ? tr('复制协作模板') : tr('新建协作模板'),
      body: [
        el('section', { class: 'collab-editor-basics' }, [
          el('div', { class: 'room-field-grid' }, [
            editText(definition, 'name', tr('名称'), 80, { required: true }),
            field(tr('协作引擎'), selectFor(choicesOf(engines), definition.engine, value => {
              definition.engine = value;
              for (const [key, [min, max, fallback]] of Object.entries(limitsFor(value))) {
                const current = definition.policy[key];
                definition.policy[key] = max === null ? positiveInteger(current) ?? fallback :
                  Number.isInteger(current) ? Math.min(max, Math.max(min, current)) : fallback;
              }
              if (value !== 'swarm') cleanRoleParallel();
              engineNote.textContent = requirements[value]();
              drawRoles();
              drawPolicy();
            }))
          ]),
          engineNote,
          editText(definition, 'description', tr('简介'), 4000, { multiline: true, rows: 2 }),
          metadata
        ]),
        policySection, roles, links, resultSection
      ],
      footer: [
        template?.customized ? el('button', { type: 'button', class: 'sp-btn sp-btn-ghost collab-editor-reset',
          text: tr('恢复默认'), onclick: () => restoreTemplate(template, onDone, redraw) }) : null,
        el('button', { type: 'button', class: 'sp-btn secondary-button', text: tr('取消'), onclick: back }),
        el('button', { type: 'submit', class: 'sp-btn primary-button', text: tr('保存') })
      ],
      onsubmit: async () => {
        cleanRoleParallel();
        validateTemplate(definition);
        const saved = await call(template ? pathFor(template.id) : '/collaborations', template ? 'PATCH' : 'POST', definition);
        onDone(saved);
      }
    });
    redraw();
  }

  function unmountCollab(chat, mount, { back = closeDialog, done = closeDialog } = {}) {
    confirmDialog({
      title: tr('卸下协作架构？'), text: tr('将从「{name}」卸下当前协作架构。', { name: chat.title }),
      confirm: tr('卸下'), danger: true, back,
      action: async () => {
        const room = globalThis.StarportAgentsRoom;
        const selected = room.selectedCollabMount(chat.id)?.id === mount.id;
        await changeMount(chat.id, mount.id, 'DELETE');
        if (selected) room.setCollabMode(chat.id, false);
        done();
      }
    });
  }

  function openCollabMount({ chatId, mountId, collabId, draft, enable = false } = {}) {
    const chat = chatById(chatId);
    if (!chat) return toast(tr('对话不存在'));
    const mounts = collabMountsFor(chat.id);
    const existing = mountId ? mounts.find(mount => mount.id === mountId) :
      mounts.find(mount => mount.collabId === collabId);
    if (mountId && !existing) return toast(tr('协作挂载不存在'));
    const running = !!existing?.runningId;
    const available = collaborations().filter(template =>
      !existing || !mounts.some(mount => mount.id !== existing.id && mount.collabId === template.id));
    const form = draft || {
      collabId: existing?.collabId || collabId || available.find(template =>
        !mounts.some(mount => mount.collabId === template.id))?.id || '',
      original: existing ? { ...existing, assignments: { ...existing.assignments },
        seatGears: { ...existing.seatGears },
        ...(existing.seatParallel ? { seatParallel: { ...existing.seatParallel } } : {}),
        overrides: { ...existing.overrides } } : null,
      assignments: { ...existing?.assignments },
      seatGears: {},
      seatParallel: { ...existing?.seatParallel },
      overrides: { ...existing?.overrides },
      active: enable || (existing?.active ?? true)
    };
    const original = form.original || existing;
    const back = () => openCollabMount({ chatId, mountId: existing?.id, draft: form });
    const switchTemplate = id => {
      const mounted = mounts.find(mount => mount.collabId === id);
      if (mounted && mounted.id !== existing?.id) return openCollabMount({ chatId, mountId: mounted.id });
      if (id !== form.collabId) {
        form.collabId = id;
        form.assignments = id === original?.collabId ? { ...original.assignments } : {};
        form.seatGears = {};
        form.seatParallel = id === original?.collabId ? { ...original.seatParallel } : {};
        form.overrides = id === original?.collabId ? { ...original.overrides } : {};
      }
      back();
    };
    const template = collaboration(form.collabId);
    const select = selectFor([
      ...(!template ? [['', tr('选择协作模板…')]] : []),
      ...available.map(template => [template.id, collabName(template)]),
      ['__new__', tr('＋ 新建协作模板…')]
    ], form.collabId, id => {
      if (id === '__new__') openCollabEditor(null, { onDone: saved => switchTemplate(saved.id), back });
      else switchTemplate(id);
    });
    select.disabled = running;
    let closePicker;
    const dismissPicker = () => { closePicker?.(); closePicker = null; };
    const summary = el('section', { class: 'collab-mount-summary', 'aria-live': 'polite' });
    const optionStatuses = new Map();
    const assigned = id => !!W.companion(form.assignments[id]);
    function drawSummary() {
      if (!template) return;
      const policy = { ...template.policy, ...form.overrides };
      const { steps, modes, notes } = collaborationFlow(template, policy, assigned, form.seatParallel);
      for (const item of seats) item.tag.replaceChildren(roleTag(item.role, policy, template.engine));
      mountOptionStatus(template, policy, assigned, optionStatuses);
      summary.replaceChildren(
        el('div', { class: 'wf-library-heading' }, [
          el('strong', { text: tr('当前如何合作') }),
          modes.length ? el('span', { class: 'collab-flow-mode', text: modes.join(' · ') }) : null
        ]),
        el('ol', { class: 'collab-flow-steps' }, steps.map(step => el('li', { text: step }))),
        ...notes.map(note)
      );
    }
    const seats = (template?.roles || []).map(role => {
      const emptyLabel = role.required ? tr('暂不指定（留空将暂停运行）') : role.kind === 'author' ?
        tr('留空，直接复核已有内容') : tr('留空，跳过此位置');
      const trigger = el('button', {
        type: 'button', class: 'wf-companion-trigger', 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
      });
      const gearSlot = el('div', { class: 'collab-dialog-gear' });
      let currentGear, currentPerson, signature;
      function drawChoice(focusGear = false, preserveEditor = false) {
        const id = form.assignments[role.id];
        const base = W.companion(id);
        const person = base;
        const liveMount = existing && collabMountsFor(chat.id).find(mount => mount.id === existing.id);
        const sameAssignment = !!liveMount && form.collabId === liveMount.collabId && person?.id === liveMount.assignments?.[role.id];
        const selected = Object.hasOwn(form.seatGears, role.id) ? form.seatGears[role.id] :
          sameAssignment ? liveMount.seatGears?.[role.id] : null;
        const legacyRoom = legacySeatRoom(person, selected);
        const next = JSON.stringify([person?.id, person?.name, person?.avatar, person?.avatarImage,
          base?.provider, base?.model, base?.effort, base?.service, base?.gears, selected,
          legacyRoom?.provider, legacyRoom?.model, legacyRoom?.effort, legacyRoom?.service]);
        if (preserveEditor && signature === next) return;
        signature = next;
        const wasOpen = preserveEditor && currentGear && !currentGear.editor.hidden;
        const draft = wasOpen ? currentGear.draftTuning() : undefined;
        const gear = seatGearControl(base, role, selected, value => {
          requireGearSupport(W.data);
          form.seatGears[role.id] = value;
          drawChoice(true);
        }, false, null, legacyRoom);
        const tuning = gear?.currentTuning || base;
        currentPerson = person && { ...person, model: tuning.model, provider: tuning.provider || base.provider };
        trigger.replaceChildren(currentPerson ? W.companionLabel(currentPerson) : el('span', { class: 'wf-choice-name',
          text: !role.required ? emptyLabel : tr('选择伙伴…') }), icon('chevron'));
        trigger.setAttribute('aria-label', tr('{position}：{choice}', {
          position: roleName(role), choice: person?.name || emptyLabel
        }));
        gearSlot.replaceChildren(...(gear ? [gear.trigger] : []));
        const seat = gearSlot.parentElement;
        currentGear?.editor.remove();
        currentGear = gear;
        if (gear && seat) seat.append(gear.editor);
        if (wasOpen) gear?.openEditor(draft);
        if (focusGear) gear?.trigger.focus();
      }
      trigger.onclick = () => {
        const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
        dismissPicker();
        if (wasOpen) return;
        drawChoice(false, true);
        const room = globalThis.StarportAgentsRoom;
        const locals = room?.currentRoom?.()?.members || W.companions();
        const choices = new Map();
        const localRows = locals.map(person => {
          const base = W.companion(person.id);
          const gear = room?.rememberedGear?.(base, chat.project_id, chat);
          const setting = gear ? { mode: 'preset', gearId: gear.id } : null;
          choices.set(person.id, setting);
          const tuning = seatTuning(base, setting);
          return currentPerson?.id === person.id ? currentPerson :
            { ...person, model: tuning.model, provider: tuning.provider || base.provider };
        });
        closePicker = W.companionPicker({
          trigger, positionName: roleName(role), emptyLabel, current: currentPerson?.id || '',
          groups: [{ candidates: localRows }],
          onSelect: id => {
            if ((id || null) !== (form.assignments[role.id] || null)) {
              if (id) form.seatGears[role.id] = choices.get(id) ?? null;
              else delete form.seatGears[role.id];
            }
            form.assignments[role.id] = id || null;
            drawChoice();
            drawSummary();
            trigger.focus();
          }
        });
      };
      drawChoice();
      const tag = el('span');
      const parallelControl = template.engine === 'swarm' && role.kind === 'worker' ? (() => {
        const cap = seatCap(role, form.seatParallel);
        const input = seatParallelInput(role, cap, { class: 'collab-seat-parallel collab-dialog-parallel' }, nextCap => {
          if (nextCap === undefined) return;
          form.seatParallel[role.id] = nextCap;
          input.setAttribute('title', tr('该行动席最多同时派出 {count} 个工位', { count: nextCap }));
          drawSummary();
        });
        return seatParallelLabel(input);
      })() : null;
      return { role, tag, refresh: () => drawChoice(false, true), node: el('div', { class: 'wf-seat collab-dialog-seat' }, [
        el('div', { class: 'wf-seat-text' }, [
          parallelControl ? el('div', { class: 'collab-dialog-seat-head' }, [tag, parallelControl]) : tag,
          el('span', { class: 'wf-seat-task', text: roleDuty(role), title: roleDuty(role) })
        ]),
        trigger, gearSlot, currentGear?.editor
      ]) };
    });
    const options = template && el('section', { class: 'collab-core-options' }, [
      el('h3', { text: tr('合作方式') }),
      el('fieldset', {}, [policyFields(template.engine, form.overrides, {
        inherited: template.policy, keys: coreOptions(template.engine), onChange: drawSummary, statuses: optionStatuses
      })]),
      selfCallFields(template, form.overrides, template.policy),
      note(tr('本对话单独调整。要改模板默认值，请点上方「编辑定义」。'))
    ]);
    drawSummary();
    const instance = showDialog({
      size: 'wide collab-mount-dialog sp-dialog sp-dialog-standard', showSubmitError: true, title: existing ? tr('座位与设置') : tr('添加协作架构'), eyebrow: chat.title,
      onclose: () => {
        refreshMountDialog = null;
        dismissPicker();
      },
      body: [
        el('div', { class: 'template-toolbar-row' }, [
          field(tr('协作模板'), select),
          el('div', { class: 'template-toolbar-actions' }, [
            button(tr('编辑定义'), () => openCollabEditor(template, { onDone: back, back }), { disabled: !template }),
            button(tr('模板库'), () => openCollabLibrary({ chatId, onDone: back }))
          ])
        ]),
        template ? summary : null,
        seats.length ? el('div', { class: 'wf-seat-stage' }, seats.map(seat => seat.node)) : null,
        options,
        template ? el('details', { class: 'collab-policy-details' }, [
          el('summary', { text: tr('运行上限覆盖') }),
          note(tr('数字留空时沿用模板默认值。')),
          el('fieldset', {}, [policyFields(template.engine, form.overrides, {
            inherited: template.policy, keys: engineLimits[template.engine].filter(key => key !== 'maxRetries'), onChange: drawSummary
          })])
        ]) : null,
        toggle(tr('启用此协作架构'), form.active, value => { form.active = value; }, running)
      ],
      footer: [
        existing ? button(tr('卸下'), () => unmountCollab(chat, existing, { back }), { danger: true, disabled: running }) : null,
        button(tr('取消'), closeDialog), submit(existing ? tr('保存') : tr('添加'), !template)
      ],
      onsubmit: async () => {
        if (!template) return;
        const assignments = Object.fromEntries(template.roles.map(role => [role.id,
          assigned(role.id) ? form.assignments[role.id] : null]));
        const overrides = Object.fromEntries([...engineLimits[template.engine], ...engineFlags(template.engine)]
          .filter(key => Object.hasOwn(form.overrides, key)).map(key => [key, form.overrides[key]]));
        setSelfCallDepth(overrides, cleanSelfCallDepth(template, form.overrides.selfCallDepth));
        const room = globalThis.StarportAgentsRoom;
        const selected = existing && room.selectedCollabMount(chat.id)?.id === existing.id;
        const switchedTemplate = existing && template.id !== original.collabId;
        const seatGears = Object.fromEntries(Object.entries(form.seatGears).flatMap(([roleId, gear]) => {
          const id = assignments[roleId];
          if (!id) return [];
          if (!original || switchedTemplate || id !== original.assignments?.[roleId]) {
            return gear ? [[roleId, gear]] : [];
          }
          const previous = original.seatGears?.[roleId];
          return JSON.stringify(gear) !== JSON.stringify(previous) ? [[roleId, gear]] : [];
        }));
        const seatParallel = cleanSeatParallel(template, form.seatParallel);
        const hasSeatParallel = Object.keys(seatParallel).length > 0;
        const legacyBody = {
          collabId: template.id, assignments, active: form.active, overrides,
          ...(hasSeatParallel ? { seatParallel } : {})
        };
        const body = !existing || switchedTemplate ? { ...legacyBody } : {};
        const seatIds = Object.keys(seatGears);
        if (seatIds.length) body.seatGears = seatGears;
        if (existing) {
          const originalAssignments = original.assignments || {};
          const changed = Object.entries(assignments).filter(([roleId, id]) => id !== (originalAssignments[roleId] ?? null));
          if (!switchedTemplate && changed.length) body.assignments = Object.fromEntries(changed);
          if (!switchedTemplate) {
            const originalSeatParallel = cleanSeatParallel(template, original.seatParallel);
            const changedCaps = Object.entries(seatParallel).filter(([key, cap]) => cap !== originalSeatParallel[key]);
            if (changedCaps.length) body.seatParallel = Object.fromEntries(changedCaps);
          }
          const overridesChanged = [...new Set([...Object.keys(overrides), ...Object.keys(original.overrides || {})])]
            .some(key => key === 'selfCallDepth' ?
              JSON.stringify(overrides[key]) !== JSON.stringify(original.overrides?.[key]) :
              overrides[key] !== original.overrides?.[key]);
          if (overridesChanged) body.overrides = overrides;
          if (form.active !== original.active) body.active = form.active;
          const affected = switchedTemplate ? Object.keys(originalAssignments) : [...new Set([...changed.map(([roleId]) => roleId), ...seatIds])];
          if (affected.length) body.expectedAssignments = Object.fromEntries(affected.map(roleId => [roleId, originalAssignments[roleId] ?? null]));
        }
        const scope = { chatId: chat.id, collabId: original?.collabId || template.id,
          configVersion: existing?.configVersion };
        const saved = await serializeSeatSave(scope, expected =>
          changeMount(chat.id, existing?.id, existing ? 'PATCH' : 'POST', { ...body, ...expected }, legacyBody));
        if (saved.active && (!existing || enable)) room.setCollabMode(chat.id, saved.id);
        if (!saved.active && selected) room.clearCollabMode(chat.id, saved.id);
        closeDialog(instance.shell);
      }
    });
    refreshMountDialog = () => { for (const seat of seats) seat.refresh(); };
  }

  let sidebarSelection = null;
  const sidebarCollabId = () => sidebarSelection;
  function selectSidebarCollab(id) { sidebarSelection = id; }

  function collabTarget(collabId, chatId, projectId) {
    const template = collaboration(collabId);
    if (!template) return null;
    const mount = collabMountsFor(chatId).find(item => item.collabId === collabId);
    if (!W.data?.collabInheritance && !mount) return null;
    const preferences = W.data?.lastCollabSeats;
    const remembered = preferences?.[projectId]?.[collabId] ?? preferences?.['']?.[collabId] ?? preferences?.default?.[collabId];
    const seats = mount || remembered;
    const assignments = {}, seatGears = {}, blockers = [];
    const room = globalThis.StarportAgentsRoom;
    for (const role of template.roles) {
      const person = W.companion(seats?.assignments?.[role.id]);
      assignments[role.id] = person?.id || null;
      if (!person) {
        if (role.required) blockers.push(tr('请为「{role}」选择伙伴', { role: roleName(role) }));
        continue;
      }
      const stored = seats.seatGears?.[role.id];
      const fallback = room.rememberedGear(person, projectId, chatById(chatId));
      seatGears[role.id] = stored?.mode === 'adhoc' || person.gears?.some(gear => gear.id === stored?.gearId) ? stored :
        fallback ? { mode: 'preset', gearId: fallback.id } : null;
      if (!person.gears?.length)
        blockers.push(tr('请为「{role}」的 {name} 选择模型', { role: roleName(role), name: person.name }));
    }
    const seatParallel = cleanSeatParallel(template, seats?.seatParallel);
    const versions = W.data?.collabPreferenceVersions;
    const configVersion = mount?.configVersion ?? W.data?.collabChatVersions?.[chatId]?.[collabId] ??
      (versions?.[projectId] || versions?.default)?.[collabId];
    const waitingForChatVersion = !!chatId && !mount && W.data?.collabChatVersionChatId !== undefined &&
      W.data.collabChatVersionChatId !== chatId;
    const result = { ...mount, collabId, chatId, projectId, mountId: mount?.id, configVersion, waitingForChatVersion, assignments, seatGears,
      blockers: blockers.length ? blockers : (mount?.blockers || []).map(notice) };
    if (Object.keys(seatParallel).length) result.seatParallel = seatParallel;
    else delete result.seatParallel;
    return result;
  }

  function collabParticipants(target) {
    const people = new Map();
    const lines = [];
    const seats = [];
    const template = collaboration(target.collabId);
    for (const role of template.roles) {
      const person = W.companion(target.assignments[role.id]);
      const cap = template.engine === 'swarm' && role.kind === 'worker' ? '×' + seatCap(role, target.seatParallel) : null;
      const roleLabel = [roleName(role), cap].filter(Boolean).join(' ');
      if (!person) {
        lines.push([roleName(role), tr('留空')].join(' · '));
        seats.push({ roleId: role.id, roleLabel, person: null, gear: '' });
        continue;
      }
      people.set(person.id, person);
      const setting = target.seatGears[role.id];
      const gear = setting?.mode === 'adhoc' ? setting.model || tr('临时切档') :
        gearDisplayName(person.gears?.find(item => item.id === setting?.gearId));
      lines.push([roleName(role), person.name, gear, cap].filter(Boolean).join(' · '));
      seats.push({ roleId: role.id, roleLabel, person, gear: gear || '' });
    }
    return { people: [...people.values()], details: lines.join('\n'), seats };
  }

  // A send occupies the same slot as a save until the server accepts its captured target.
  const seatOperations = new Map();
  const seatOperationKey = target => JSON.stringify([target.chatId || null,
    target.chatId ? null : target.projectId || null, target.collabId]);
  const expectedSeatConfig = version => version === undefined ? {} : { expectedConfig: version };
  const seatWaits = new Set();

  function renderSeatWait() {
    const status = document.getElementById('composer-seat-wait');
    if (!status || typeof draftKey !== 'function') return;
    const key = draftKey();
    const waiting = [...seatWaits].some(wait => wait.key === key);
    const text = waiting ? tr('正在核对席位…') : '';
    status.hidden = !waiting;
    if (status.textContent !== text) status.textContent = text;
  }

  function watchSeatWait() {
    if (typeof draftKey !== 'function') return;
    const wait = { key: draftKey() };
    const timer = setTimeout(() => {
      seatWaits.add(wait);
      renderSeatWait();
    }, 500);
    return () => {
      clearTimeout(timer);
      if (seatWaits.delete(wait)) renderSeatWait();
    };
  }

  function serializeSeatOperation(target, action, saving) {
    const key = seatOperationKey(target);
    let entry = seatOperations.get(key);
    if (!entry) seatOperations.set(key, entry = { tail: Promise.resolve() });
    const previousSave = entry.save;
    const finishWaiting = !saving && previousSave ? watchSeatWait() : null;
    const operation = entry.tail.then(async () => {
      const saved = await previousSave;
      finishWaiting?.();
      if (!saved && target.waitingForChatVersion) {
        W.chatChanged();
        throw new Error(tr('当前对话的席位配置仍在加载，请重试。'));
      }
      const expected = expectedSeatConfig(saved?.configVersion ?? target.configVersion);
      const deadline = saving ? W.seatDeadline?.() : undefined;
      try { return await action(expected, saved); }
      catch (error) {
        if (saving) {
          const loaded = W.reconcileSeats ? await W.reconcileSeats(deadline) : await W.load({ fresh: true });
          if (W.reconcileSeats && !loaded) throw new Error(tr('席位保存失败，暂时无法核对当前席位，请重试。'), { cause: error });
        }
        throw error;
      }
    }).finally(() => finishWaiting?.());
    if (saving) entry.save = operation;
    entry.tail = operation.catch(() => {});
    const tail = entry.tail;
    tail.then(() => { if (entry.tail === tail) seatOperations.delete(key); });
    return operation;
  }

  const serializeSeatSave = (target, action) => serializeSeatOperation(target, action, true);
  const withCollabSeats = (target, action) => serializeSeatOperation(target, action, false);

  function saveSidebarSeats(target, change) {
    const { chatId, mountId, collabId, projectId } = target;
    return serializeSeatSave(target, (expected, previous) => {
      if (!chatId) return call('/workbench/collab-preferences/' + encodeURIComponent(collabId), 'PUT',
        { projectId: projectId ?? null, ...change, ...expected });
      const id = previous?.id || mountId;
      return changeMount(chatId, id, id ? 'PATCH' : 'POST', { collabId, ...change, ...expected });
    });
  }

  const sidebarOverrides = target => target.chatId ? target.overrides :
    globalThis.StarportAgentsRoom.collabDraftRules(target.projectId, target.collabId);

  function openSidebarRules(template, target) {
    const room = globalThis.StarportAgentsRoom;
    const overrides = { ...sidebarOverrides(target) };
    const back = () => openSidebarRules(template, target);
    const fields = policyFields(template.engine, overrides, { inherited: template.policy });
    const form = el('fieldset', { class: 'collab-rule-fields' }, [fields, selfCallFields(template, overrides, template.policy)]);
    showDialog({
      size: 'sp-dialog sp-dialog-standard',
      title: tr('规则与参数'), lead: collabName(template), body: [form],
      onsubmit: async () => {
        const rules = collabRuleOverrides(template, overrides);
        if (target.chatId) await saveSidebarSeats(target, { overrides: rules });
        else room.collabDraftRules(target.projectId, template.id, rules);
        closeDialog();
      },
      showSubmitError: true,
      footer: [
        button(tr('编辑模板定义'), () => openCollabEditor(template, { back, onDone: closeDialog })),
        button(tr('取消'), closeDialog),
        el('button', { type: 'submit', class: 'primary-button', text: tr('保存') })
      ].filter(Boolean)
    });
  }

  function currentRunHint(target) {
    if (!target.runningId || !target.seatVersion) return null;
    const run = W.runningForChat(target.chatId).find(item => item.id === target.runningId && item.mountId === target.mountId);
    if (!run?.seats?.length || run.seatVersion === target.seatVersion) return null;
    return el('p', { class: 'collab-sidebar-hint',
      text: tr('本轮仍用 {names}', { names: run.seats.map(seat => seat.companionName).join(' · ') }),
      title: tr('改动只影响新发送的消息') });
  }

  function newSidebarCollaboration() {
    openCollabEditor(null, { onDone: saved => {
      closeDialog();
      globalThis.StarportAgentsRoom.showCollab(saved.id);
    } });
  }

  const sidebarSeatChoices = new Map();
  const seatChoiceKey = (chatId, projectId) => JSON.stringify([chatId ?? null, projectId ?? null]);
  const currentSeatChoiceKey = room => seatChoiceKey(state.chat?.id, room.currentGroupId());

  function pendingSidebarSeatChoice() {
    if (!sidebarSeatChoices.size) return;
    const room = globalThis.StarportAgentsRoom;
    const pending = sidebarSeatChoices.get(currentSeatChoiceKey(room));
    if (pending && !room.selectedCollabMount(state.chat?.id)) return pending;
  }

  function sidebarSeat(role, target, isolated) {
    const room = globalThis.StarportAgentsRoom;
    const person = W.companion(target.assignments[role.id]);
    const focusKey = target.collabId + ':' + role.id;
    const confirmChoice = (change, activate = true) => {
      const key = seatChoiceKey(target.chatId, target.projectId);
      const sameContext = () => !state.openingChat && currentSeatChoiceKey(room) === key;
      const activateOnSuccess = activate && sameContext() && !room.selectedCollabMount(target.chatId);
      const save = change && saveSidebarSeats(target, change);
      if (!activateOnSuccess) return save;
      const switchMode = () => {
        if (!sameContext()) return false;
        const selected = room.selectedCollabMount(target.chatId);
        if (selected) return selected.collabId === target.collabId;
        if (!collabTarget(target.collabId, target.chatId, target.projectId)) return false;
        room.setCollabMode(target.chatId, target.collabId);
        return true;
      };
      if (!save) return switchMode();
      const selection = save.then(switchMode);
      const ready = selection.catch(() => false).finally(() => {
        if (sidebarSeatChoices.get(key) === ready) sidebarSeatChoices.delete(key);
      });
      sidebarSeatChoices.set(key, ready);
      return selection;
    };
    const choose = id => {
      if (id && !W.companion(id)) return;
      const change = id === (person?.id || null) ? null : { assignments: { [role.id]: id } };
      return confirmChoice(change, !!id);
    };
    const picker = el('button', {
      type: 'button', class: 'collab-seat-picker' + (person ? '' : ' vacant'),
      'aria-haspopup': 'listbox', 'aria-expanded': 'false',
      'data-collab-focus': focusKey, 'aria-label': tr('{role} · {name}', { role: roleName(role), name: person?.name || tr('选择伙伴') }),
      onclick: () => {
        const items = room.roomInfo(target.projectId).members.map(comp => {
          const gear = W.companion(comp.id)?.gears?.find(item => item.id === comp.gearId);
          return { selected: comp.id === person?.id, choose: safe(() => choose(comp.id)),
            content: [avatar(comp), el('span', { class: 'room-list-name', text: comp.name }),
              el('span', { class: 'collab-seat-choice-gear', text: gearDisplayName(gear) })] };
        });
        if (!role.required) items.push({
          selected: !person, choose: safe(() => choose(null)),
          content: [el('span', { class: 'collab-seat-placeholder' }), el('span', { class: 'room-list-name', text: tr('留空') })]
        });
        room.openComposerList(picker, 'collab-seat-popover', tr('选择伙伴'), [{ items }], { below: true });
      }
    }, [person ? avatar(person) : el('span', { class: 'collab-seat-placeholder' }),
      el('span', { class: 'collab-seat-person-name', text: person?.name || tr('选择伙伴') }), icon('chevron')]);
    const setGear = value => confirmChoice({
      seatGears: { [role.id]: value }, expectedAssignments: { [role.id]: person.id }
    });
    const gear = seatGearControl(person, role, target.seatGears[role.id], setGear, false,
      (target.chatId || 'draft') + ':' + focusKey + ':' + person?.id, null,
      () => room.openGearDialog(person, null, (_saved, gearId) => safe(() => setGear({ mode: 'preset', gearId }))()));
    gear?.trigger.setAttribute('data-collab-focus', focusKey + ':gear');
    const template = collaboration(target.collabId);
    const parallelControl = template?.engine === 'swarm' && role.kind === 'worker' ? (() => {
      let cap = seatCap(role, target.seatParallel);
      return seatParallelLabel(seatParallelInput(role, cap, {
        class: 'collab-seat-parallel',
        'data-collab-focus': focusKey + ':parallel',
        onkeydown: event => {
          if (event.key !== 'Enter' || event.isComposing) return;
          event.preventDefault();
          event.target.blur();
        },
        onchange: event => safe(async () => {
          const input = event.target;
          const nextCap = positiveInteger(input.value);
          if (nextCap === undefined) {
            if (input.value !== '') toast(tr('请输入正整数。'));
            input.value = String(cap);
            return;
          }
          input.value = String(nextCap);
          if (nextCap === cap) return;
          try {
            await saveSidebarSeats(target, { seatParallel: { [role.id]: nextCap } });
            cap = nextCap;
            input.setAttribute('title', tr('该行动席最多同时派出 {count} 个工位', { count: cap }));
          } catch (error) {
            if (input.value === String(nextCap)) input.value = String(cap);
            throw error;
          }
        })()
      }));
    })() : null;
    const duty = roleDuty(role);
    return el('li', { class: 'collab-sidebar-seat', 'data-role-id': role.id }, [
      el('div', { class: 'collab-seat-label' }, [
        el('span', { class: 'collab-seat-name', text: roleName(role), title: duty || roleName(role) }),
        !role.required ? el('span', { class: 'collab-seat-optional', text: tr('可选') }) : null,
        isolated ? el('span', { class: 'collab-seat-isolated', role: 'img', 'aria-label': visibilities.isolated(),
          title: visibilities.isolated() }, [icon('eyeOff')]) : null,
        parallelControl
      ]),
      el('div', { class: 'collab-seat-line' }, [picker, gear?.trigger || el('button', {
        type: 'button', class: 'collab-gear-button unconfigured', disabled: true, text: tr('档位')
      })]),
      gear?.editor
    ]);
  }

  function runningByArchitecture(chatId) {
    const architectures = new Map(collabMountsFor(chatId).map(mount => [mount.id, mount.collabId]));
    const earliest = new Map();
    for (const run of W.runningForChat(chatId)) {
      const id = architectures.get(run.mountId);
      const started = Date.parse(run.started);
      if (run.kind !== 'collab' || !id || !Number.isFinite(started)) continue;
      if (!earliest.has(id) || started < Date.parse(earliest.get(id))) earliest.set(id, run.started);
    }
    return earliest;
  }

  function collabSection(chatId, groupId) {
    const room = globalThis.StarportAgentsRoom;
    const templates = collaborations();
    const mode = room.selectedCollabMount(chatId)?.collabId;
    const template = collaboration(sidebarSelection) || collaboration(mode) || templates[0];
    const chosen = template ? collabTarget(template.id, chatId, groupId) : null;
    const policy = chosen && { ...template.policy, ...sidebarOverrides(chosen) };
    const toggle = id => room.setCollabMode(chatId, mode === id ? false : id);
    const textButton = (text, action, extra = {}) => el('button', {
      type: 'button', class: 'sidebar-companion-link collab-sidebar-action', text: tr(text), onclick: action, ...extra
    });
    const header = (label, actions) => el('header', { class: 'collab-sidebar-header' }, [
      el('h4', { text: tr(label) }), el('div', { class: 'sidebar-companion-actions' }, actions)
    ]);
    const configure = target => target ? openSidebarRules(collaboration(target.collabId), target) : toast(tr('当前星港后台仍是旧版本，请先重启星港'));
    const running = runningByArchitecture(chatId);
    const rows = templates.map(item => {
      const target = collabTarget(item.id, chatId, groupId);
      const active = template?.id === item.id;
      const started = running.get(item.id);
      const edit = () => openCollabEditor(item);
      const more = iconButton('more', tr('更多协作选项'), () => menu(more, [
        { label: tr('规则与参数'), action: () => configure(target) },
        { label: tr('编辑模板'), action: edit },
        { label: tr('导出'), action: safe(async () => {
          const data = await api(pathFor(item.id) + '/export');
          room.downloadTemplateJson(collabName(item).slice(0, 45) + '.starport-collab.json', data);
        }) },
        item.customized ? { label: tr('恢复默认'), action: () => restoreTemplate(item, closeDialog, closeDialog) } : null,
        !item.builtin ? { label: tr('删除'), danger: true, disabled: collabMounts().some(m => m.collabId === item.id && m.runningId),
          action: () => confirmDialog({ title: tr('删除协作模板？'), eyebrow: collabName(item), danger: true,
            confirm: tr('删除'), action: async () => { await call(pathFor(item.id), 'DELETE'); closeDialog(); } }) } : null
      ]), 'collab-row-more');
      more.setAttribute('aria-haspopup', 'menu');
      return el('li', { class: 'collab-architecture-row' + (active ? ' active' : ''), 'data-collab-id': item.id }, [
        el('button', { type: 'button', class: 'collab-architecture-select', 'aria-pressed': String(active),
          title: collabName(item), 'data-collab-focus': item.id,
          onclick: () => {
            selectSidebarCollab(item.id);
            if (target) room.setCollabMode(chatId, item.id);
            else room.scheduleRender();
          }
        }, [el('span', { text: collabName(item) })]),
        started ? el('span', { class: 'collab-architecture-time' }, [W.liveSince(started, '', {})]) : null,
        el('span', { class: 'collab-row-actions' }, [
          started ? el('i', { class: 'room-list-dot running', 'aria-hidden': 'true' }) : null,
          more
        ])
      ]);
    });
    return el('section', { class: 'collab-section collab-sidebar' }, [
      header('协作架构', [textButton('模板库', () => openCollabLibrary({ chatId })), textButton('＋ 新建', newSidebarCollaboration)]),
      el('ul', { class: 'collab-architecture-list' }, rows),
      chosen ? el('section', { class: 'collab-sidebar-seats' }, [
        header('席位', [
          textButton('规则 ⚙', () => configure(chosen))
        ]),
        currentRunHint(chosen),
        !Object.values(chosen.assignments).some(Boolean) ?
          el('p', { class: 'collab-sidebar-hint', text: tr('为席位选好伙伴，下次新建对话会自动沿用。') }) : null,
        el('ul', { class: 'collab-seat-list' }, template.roles.map(role =>
          sidebarSeat(role, chosen, roleVisibility(role, policy, template.engine) === 'isolated')))
      ]) : null
    ]);
  }

  Object.assign(W, { collabName, collabDesc, openCollabLibrary, openCollabEditor, openCollabMount, collabSection, collabTarget, collabRuleOverrides,
    collabParticipants, withCollabSeats, renderSeatWait, pendingSidebarSeatChoice, sidebarCollabId, selectSidebarCollab, newSidebarCollaboration, closeSidebarSeatGear: () => inlineEditor?.close() });
})();
