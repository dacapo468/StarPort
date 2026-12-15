'use strict';

// Adding a workflow to a project: output, seats and schedule.
// Part of StarportWorkflows (workflows.js).
(() => {
  const Workflows = globalThis.StarportWorkflows;
  const { el, icon, textAction, field, showDialog, closeDialog, segmented, avatar, PROVIDER_LABELS } = globalThis.StarportUI;
  const {
    call,
    WEEKDAYS,
    workflow,
    workflows,
    mount,
    mountProjectId,
    chatById,
    positionsOf,
    tr,
    openEditor
  } = Workflows;

  function companionPicker({ trigger, groups, current, positionName, onSelect, emptyLabel = tr('暂不指定（留空将暂停运行）') }) {
    const dialog = trigger.closest('dialog');
    const list = el('div', {
      id: 'wf-companion-list',
      class: 'wf-companion-list',
      role: 'listbox',
      'aria-label': tr('为「{name}」选择伙伴', { name: positionName }),
      tabindex: 0
    });
    const options = [];
    const events = new AbortController();
    function option(candidate) {
      const id = candidate?.id || '';
      const row = el('div', {
        id: `wf-companion-option-${options.length}`,
        class: 'wf-companion-option',
        role: 'option',
        'aria-selected': String(id === current),
        onclick: () => choose(id)
      }, [
        candidate ? companionLabel(candidate) : el('span', {
          class: 'wf-choice-name',
          text: emptyLabel
        }),
        id === current ? icon('check') : null
      ]);
      options.push(row);
      return row;
    }

    function close(restoreFocus = false) {
      if (events.signal.aborted) return;
      list.remove();
      events.abort();
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      if (restoreFocus && trigger.isConnected) trigger.focus();
    }
    function choose(id) {
      close();
      onSelect(id);
    }

    list.append(option(null));
    for (const { label, candidates } of groups) {
      if (!candidates.length) continue;
      list.append(el('div', { class: 'wf-companion-group', role: 'group', 'aria-label': label }, [
        label ? el('div', { class: 'wf-companion-group-label', 'aria-hidden': 'true', text: label }) : null,
        ...candidates.map(option)
      ]));
    }
    dialog.append(list);
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', list.id);
    const anchor = trigger.getBoundingClientRect();
    const margin = 8;
    const gap = 5;
    const width = Math.min(Math.max(anchor.width, 286), window.innerWidth - 2 * margin);
    const left = Math.max(margin, Math.min(anchor.right - width, window.innerWidth - width - margin));
    const below = window.innerHeight - anchor.bottom - margin - gap;
    const above = anchor.top - margin - gap;
    const openUp = below < Math.min(list.scrollHeight, 320) && above > below;
    list.style.width = width + 'px';
    list.style.left = left + 'px';
    list.style.maxHeight = Math.max(0, Math.min(openUp ? above : below, 340)) + 'px';
    if (openUp) list.style.bottom = window.innerHeight - anchor.top + gap + 'px';
    else list.style.top = anchor.bottom + gap + 'px';

    let active = Math.max(0, options.findIndex(row => row.getAttribute('aria-selected') === 'true'));
    function activate(index) {
      options[active].classList.remove('active');
      active = index;
      const row = options[active];
      row.classList.add('active');
      list.setAttribute('aria-activedescendant', row.id);
      const viewport = list.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      if (bounds.top < viewport.top) list.scrollTop += bounds.top - viewport.top;
      if (bounds.bottom > viewport.bottom) list.scrollTop += bounds.bottom - viewport.bottom;
    }
    list.onkeydown = event => {
      if (event.isComposing) return;
      const { key } = event;
      if (key === 'Tab') {
        close(true);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'Escape') close(true);
      else if (key === 'Enter' || key === ' ') options[active].click();
      else if (key === 'Home') activate(0);
      else if (key === 'End') activate(options.length - 1);
      else activate((active + (key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    };

    const capture = { capture: true, signal: events.signal };
    document.addEventListener('pointerdown', event => {
      if (!list.contains(event.target) && !trigger.contains(event.target)) close();
    }, capture);
    document.addEventListener('scroll', event => {
      if (!list.contains(event.target)) close(true);
    }, capture);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      close(true);
    }, { signal: events.signal });
    window.addEventListener('resize', () => close(true), { signal: events.signal });
    list.focus({ preventScroll: true });
    activate(active);
    return close;
  }

  function companionLabel(candidate) {
    const model = candidate.model || PROVIDER_LABELS[candidate.provider] || candidate.provider || '';
    return el('span', { class: 'wf-choice-label' }, [
      avatar(candidate),
      el('span', { class: 'wf-choice-name', text: candidate.name, title: candidate.name }),
      model ? el('span', { class: 'wf-choice-model', text: model, title: model }) : null
    ]);
  }

  function openMount({ projectId, chatId, mountId = null, draft = null, note = '', onDone } = {}) {
    const existing = mountId ? mount(mountId) : null;
    if (mountId && !existing) return toast(tr('这个工作流已经卸下'));
    const sourceChat = chatById(chatId);
    const projects = state.projects || [];
    const fixed = 'fixed_chat';
    const perRun = 'new_chat';
    const missing = '__missing__';
    const initialProjectId = existing ? mountProjectId(existing) : projectId || sourceChat?.project_id;
    const projectMount = !existing || !!initialProjectId;
    const initialMode = existing?.outputMode || fixed;
    const initialDestination = existing?.targetChatMissing ? missing :
      (existing?.targetChatId || existing?.chatId || (sourceChat?.project_id === initialProjectId ? chatId : '') || '');
    const finish = onDone || (() => closeDialog());
    let candidates = new Map();
    let closePicker = null;
    const dismissPicker = () => {
      closePicker?.();
      closePicker = null;
    };
    const form = {
      projectId: draft?.projectId ?? initialProjectId ?? '',
      outputMode: draft?.outputMode || initialMode,
      destination: draft?.destination ?? initialDestination,
      workflowId: existing?.workflowId || draft?.workflowId || '',
      assignments: { ...(existing?.assignments || {}), ...(draft?.assignments || {}) },
      trigger: JSON.parse(JSON.stringify(draft?.trigger || existing?.trigger || { type: 'manual' })),
      missed: draft?.missed || existing?.missed || 'once',
      enabled: draft?.enabled ?? existing?.enabled ?? true
    };
    if (!existing && !workflow(form.workflowId)) form.workflowId = workflows()[0]?.id || '';
    // Going to the editor and back keeps everything chosen so far.
    const keep = () => ({
      ...form,
      assignments: { ...form.assignments },
      trigger: {
        type: form.trigger.type,
        time: time.value,
        days: [...days],
        every: Number(every.value) || 30,
        unit: unit.value
      },
      missed: missed.value,
      enabled: enabled.checked
    });
    const back = () => {
      if (mountId && !mount(mountId)) {
        closeDialog();
        return;
      }
      openMount({ projectId, chatId, mountId, draft: keep(), note, onDone });
    };

    const projectSelect = el('select', { 'aria-label': tr('所属项目') }, [
      el('option', { value: '', text: tr('选择项目…') }),
      ...projects.map(project => el('option', { value: project.id, text: project.name }))
    ]);
    projectSelect.value = form.projectId;
    const destinationSelect = el('select', { 'aria-label': tr('输出对话') });
    const destinationHint = el('span', { class: 'room-field-hint' });
    const destinationBox = el('div', { class: 'wf-output-destination' }, [destinationSelect, destinationHint]);

    function drawDestination() {
      const isTargetChat = chat => !!form.projectId && chat?.project_id === form.projectId && !chat.options?.desk;
      const targetChats = (state.chats || []).filter(isTargetChat);
      if (isTargetChat(state.chat) && !targetChats.some(chat => chat.id === state.chat.id)) {
        targetChats.unshift(state.chat);
      }
      const target = chatById(form.destination);
      if (isTargetChat(target) && !targetChats.some(chat => chat.id === target.id)) targetChats.unshift(target);
      destinationBox.hidden = form.outputMode !== fixed;
      destinationSelect.replaceChildren(
        ...(initialDestination === missing ? [el('option', { value: missing, text: tr('原输出对话不可用') })] : []),
        el('option', { value: '', text: tr('自动创建专用对话') }),
        ...targetChats.map(chat => el('option', { value: chat.id, text: chat.title }))
      );
      if (form.destination === initialDestination && existing && !target && initialDestination && initialDestination !== missing) {
        destinationSelect.append(el('option', { value: initialDestination, text: tr('当前输出对话') }));
      }
      if (![...destinationSelect.options].some(option => option.value === form.destination)) form.destination = '';
      destinationSelect.value = form.destination;
      destinationSelect.disabled = !form.projectId || !!existing?.runningId;
      destinationHint.textContent = form.destination === missing ? tr('选择其他对话，或让星港自动创建专用对话。') :
        !form.destination ? tr('运行时创建专用对话，之后继续使用该对话。') : '';
      destinationHint.hidden = !destinationHint.textContent;
      drawSeats();
    }

    projectSelect.onchange = () => {
      form.projectId = projectSelect.value;
      form.destination = '';
      drawDestination();
    };
    destinationSelect.onchange = () => {
      form.destination = destinationSelect.value;
      drawDestination();
    };
    const outputModeSwitch = segmented([
      { value: fixed, label: tr('固定到某条对话') },
      { value: perRun, label: tr('每次新建对话') }
    ], form.outputMode, value => {
      form.outputMode = value;
      drawDestination();
    }, tr('输出方式'));
    if (existing?.runningId) outputModeSwitch.querySelectorAll('button').forEach(button => { button.disabled = true; });

    const workflowSelect = el('select', { 'aria-label': tr('工作流模板') }, [
      workflows().length ? null : el('option', { value: '', text: tr('还没有工作流') }),
      ...workflows().map(w => el('option', { value: w.id, text: w.name })),
      el('option', { value: '__new__', text: tr('＋ 新建工作流…') })
    ]);
    workflowSelect.value = form.workflowId;
    const seats = el('div', { class: 'wf-seats' });
    const summary = el('div', { class: 'wf-definition-summary' });
    const footerHint = existing ? null : el('span', {
      class: 'room-field-hint wf-footer-left wf-mount-footer-hint',
      text: tr('补齐空缺席位后即可运行')
    });
    const editDefinition = el('button', {
      type: 'button',
      class: 'secondary-button small-action',
      text: tr('编辑定义'),
      onclick: () => openEditor(workflow(form.workflowId), { onDone: back })
    });

    function drawSeats() {
      dismissPicker();
      const roster = Workflows.data?.workbenchOrder || Workflows.companions().map(c => c.id);
      const target = form.outputMode === fixed ? chatById(form.destination) : null;
      const people = roster.map(id => globalThis.StarportAgentsRoom?.workflowCompanion?.(id, form.projectId, target) ||
        Workflows.companion(id)).filter(Boolean);
      candidates = new Map(people.map(c => [c.id, c]));
      const groups = [{ candidates: people }];
      const wf = workflow(form.workflowId);
      editDefinition.disabled = !wf;
      summary.hidden = !wf;
      if (footerHint) footerHint.hidden = !wf || !positionsOf(wf).some(({ position }) => !candidates.has(form.assignments[position.id]));
      if (!wf) {
        seats.replaceChildren(el('p', { class: 'room-field-hint', text: tr('先选一个工作流。') }));
        return;
      }
      summary.replaceChildren(
        el('span', { class: 'wf-badge', text: tr('{stages} 阶段 · {positions} 位置', {
          stages: wf.stages.length, positions: positionsOf(wf).length
        }) }),
        wf.description ? el('span', { class: 'wf-definition-desc', text: wf.description, title: wf.description }) : el('span')
      );

      seats.replaceChildren(...wf.stages.map((stage, index) => {
        const count = el('span', { class: 'wf-seat-count', 'aria-live': 'polite' });
        const updateCount = () => {
          count.textContent = tr('已选 {count} / {total} 位', {
            count: stage.positions.filter(p => candidates.has(form.assignments[p.id])).length,
            total: stage.positions.length
          });
          if (footerHint) footerHint.hidden = positionsOf(wf).every(({ position }) => candidates.has(form.assignments[position.id]));
        };
        updateCount();
        return el('section', { class: 'wf-seat-stage' }, [
          el('header', { class: 'wf-seat-stage-name' }, [
            el('span', { class: 'wf-stage-index', text: String(index + 1) }),
            el('strong', { text: stage.name }),
            count
          ]),
          ...stage.positions.map(position => {
            const heading = el('span', { class: 'wf-seat-name' }, [
              position.name,
              position.verify ? el('span', { class: 'wf-badge', text: tr('验收') }) : null
            ]);
            const trigger = el('button', {
              class: 'wf-companion-trigger',
              type: 'button',
              'aria-haspopup': 'listbox',
              'aria-expanded': 'false'
            });
            function drawChoice() {
              const selected = candidates.get(form.assignments[position.id]);
              trigger.replaceChildren(
                selected ? companionLabel(selected) : el('span', { class: 'wf-choice-label' }, [
                  el('span', { class: 'wf-choice-placeholder', 'aria-hidden': 'true' }),
                  el('span', { class: 'wf-choice-name', text: tr('选择伙伴…') })
                ]),
                icon('chevron')
              );
              trigger.setAttribute('aria-label', tr('{position}：{choice}', {
                position: position.name, choice: selected?.name || tr('选择伙伴…')
              }));
            }
            trigger.onclick = () => {
              const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
              dismissPicker();
              if (wasOpen) return;
              closePicker = companionPicker({
                trigger, groups, positionName: position.name,
                current: candidates.has(form.assignments[position.id]) ? form.assignments[position.id] : '',
                onSelect: id => {
                  form.assignments[position.id] = id || null;
                  drawChoice();
                  updateCount();
                  trigger.focus();
                }
              });
            };
            drawChoice();
            return el('div', { class: 'wf-seat' }, [
              el('div', { class: 'wf-seat-text' }, [
                heading,
                el('span', { class: 'wf-seat-task', text: position.task, title: position.task })
              ]),
              trigger
            ]);
          })
        ]);
      }));
    }

    workflowSelect.onchange = () => {
      if (workflowSelect.value === '__new__') {
        openEditor(null, { onDone: saved => openMount({
          projectId, chatId,
          mountId,
          draft: { ...keep(), workflowId: saved?.id || form.workflowId },
          note, onDone
        }) });
        return;
      }
      form.workflowId = workflowSelect.value;
      drawSeats();
    };
    drawDestination();

    // Trigger
    const time = el('input', { type: 'time', 'aria-label': tr('运行时间'), value: form.trigger.time || '15:15' });
    const days = new Set(form.trigger.days || [1, 2, 3, 4, 5]);
    const dayChips = el('div', { class: 'wf-days', role: 'group', 'aria-label': tr('哪几天') });
    const drawDays = () =>
      dayChips.replaceChildren(
        ...WEEKDAYS.map((label, i) =>
          el('button', {
            type: 'button',
            class: 'wf-day',
            text: globalThis.StarportI18n?.language === 'en' ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'][i] : label,
            'aria-pressed': String(days.has(i + 1)),
            'aria-label': tr('周' + label),
            onclick: () => {
              if (days.has(i + 1)) days.delete(i + 1);
              else days.add(i + 1);
              drawDays();
              dayChips.children[i].focus();
            }
          })
        ),
        textAction(tr('每天'), () => {
          [1, 2, 3, 4, 5, 6, 7].forEach(d => days.add(d));
          drawDays();
        }),
        textAction(tr('周一至周五'), () => {
          days.clear();
          [1, 2, 3, 4, 5].forEach(d => days.add(d));
          drawDays();
        })
      );
    drawDays();
    const every = el('input', {
      type: 'number',
      min: '1',
      max: '10000',
      step: '1',
      'aria-label': tr('运行间隔'),
      value: String(form.trigger.every || 30),
      class: 'wf-every'
    });
    const unit = el('select', { class: 'wf-unit', 'aria-label': tr('间隔单位') }, [
      el('option', { value: 'minutes', text: tr('分钟') }),
      el('option', { value: 'hours', text: tr('小时') })
    ]);
    unit.value = form.trigger.unit || 'minutes';
    const missed = el('select', {}, [
      el('option', { value: 'once', text: tr('开机后补跑一次') }),
      el('option', { value: 'skip', text: tr('跳过') })
    ]);
    missed.value = form.missed;
    const enabled = el('input', { type: 'checkbox', checked: form.enabled !== false });

    const dailyBox = el('div', { class: 'wf-trigger-box' }, [el('div', { class: 'wf-inline' }, [time]), dayChips]);
    const intervalBox = el('div', { class: 'wf-trigger-box' }, [
      el('div', { class: 'wf-inline' }, [el('span', { text: tr('每') }), every, unit]),
      el('span', { class: 'room-field-hint', text: tr('最短间隔为 5 分钟。上一次还在运行时会跳过。') })
    ]);
    const scheduleBox = el('div', { class: 'wf-trigger-box' }, [
      field(tr('星港关闭时错过运行'), missed),
      el('label', { class: 'room-check' }, [enabled, el('span', { text: tr('启用定时运行') })])
    ]);
    const drawTrigger = type => {
      form.trigger.type = type;
      dailyBox.hidden = type !== 'daily';
      intervalBox.hidden = type !== 'interval';
      scheduleBox.hidden = type === 'manual';
    };
    const triggerSwitch = segmented(
      [
        { value: 'manual', label: tr('手动运行') },
        { value: 'daily', label: tr('按星期定时') },
        { value: 'interval', label: tr('按间隔定时') }
      ],
      form.trigger.type,
      drawTrigger,
      tr('什么时候运行')
    );
    drawTrigger(form.trigger.type);

    const remove = existing
      ? el('button', {
          type: 'button',
          class: 'secondary-button wf-footer-left',
          text: tr('卸下'),
          disabled: !!existing.runningId,
          title: existing.runningId ? tr('正在运行，先停止') : null,
          onclick: () => Workflows.detachMount(existing, { back, onDone: finish })
        })
      : null;

    const wf = workflow(form.workflowId);
    const group = projects.find(item => item.id === form.projectId);
    showDialog({
      size: 'wide wf-mount-dialog sp-dialog sp-dialog-standard',
      eyebrow: existing ? group?.name || chatById(existing.chatId)?.title : '',
      title: existing ? tr('编辑「{name}」', { name: wf?.name || tr('工作流') }) : tr('添加工作流'),
      showSubmitError: true,
      onclose: dismissPicker,
      body: [
        note ? el('p', { class: 'room-dialog-note wf-note', text: note }) : null,
        !existing ? field(tr('所属项目'), projectSelect) : null,
        field(tr('工作流模板'), el('div', { class: 'wf-definition-controls' }, [
          existing ? el('span', { class: 'wf-strong', text: wf?.name || tr('（已删除）') }) : workflowSelect,
          editDefinition,
          el('button', {
            type: 'button',
            class: 'secondary-button small-action',
            text: tr('管理模板库'),
            onclick: () => Workflows.openLibrary({ onDone: back, projectId: form.projectId, allowMount: false })
          })
        ])),
        summary,
        projectMount ? el('div', { class: 'room-field' }, [
          el('span', { class: 'room-field-label', text: tr('输出方式') }),
          outputModeSwitch,
          destinationBox
        ]) : null,
        el('div', { class: 'room-field' }, [
          el('div', { class: 'room-field-head' }, [
            el('span', { class: 'room-field-label', text: tr('谁坐在哪个位置') }),
          ]),
          seats
        ]),
        el('div', { class: 'room-field' }, [
          el('span', { class: 'room-field-label', text: tr('什么时候运行') }),
          triggerSwitch,
          dailyBox,
          intervalBox,
          scheduleBox
        ])
      ],
      footer: [
        remove || footerHint,
        el('button', { type: 'button', class: 'secondary-button', text: tr('取消'), onclick: () => finish() }),
        el('button', { type: 'submit', class: 'primary-button', text: existing ? tr('保存') : tr('添加工作流') })
      ],
      onsubmit: async () => {
        const target = workflow(form.workflowId);
        if (projectMount && !form.projectId) throw new Error(tr('请选择项目'));
        if (!target) throw new Error(tr('先选一个工作流。'));
        let trigger = { type: form.trigger.type };
        if (trigger.type === 'daily') {
          if (!time.value) throw new Error(tr('请填写时间'));
          if (!days.size) throw new Error(tr('至少选一天'));
          trigger = { type: 'daily', time: time.value, days: [...days].sort((a, b) => a - b) };
        } else if (trigger.type === 'interval') {
          const n = Number(every.value);
          if (!Number.isInteger(n) || n < 1) throw new Error(tr('间隔应为正整数'));
          if (unit.value === 'minutes' && n < 5) throw new Error(tr('间隔至少 5 分钟'));
          trigger = { type: 'interval', every: n, unit: unit.value };
        }
        const assignments = Object.fromEntries(
          positionsOf(target).map(({ position }) => [position.id, candidates.has(form.assignments[position.id]) ? form.assignments[position.id] : null])
        );
        const payload = {
          trigger,
          missed: missed.value,
          enabled: trigger.type === 'manual' ? true : enabled.checked,
          assignments
        };
        const outputChanged = form.outputMode !== initialMode || form.outputMode === fixed && form.destination !== initialDestination;
        if (projectMount && (!existing || outputChanged)) {
          payload.outputMode = form.outputMode;
          if (form.outputMode === fixed) payload.targetChatId = form.destination === missing ? null : form.destination || null;
        }
        const saved = existing
          ? await call('/mounts/' + encodeURIComponent(existing.id), 'PATCH', payload)
          : await call('/workbench/projects/' + encodeURIComponent(form.projectId) + '/mounts', 'POST', { workflowId: target.id, ...payload });
        toast(existing ? tr('已保存') : tr('已添加工作流「{name}」', { name: target.name }));
        finish(saved);
      }
    });
  }

  Object.assign(Workflows, { openMount, companionPicker, companionLabel });
})();
