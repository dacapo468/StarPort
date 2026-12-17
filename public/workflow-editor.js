'use strict';

// The workflow library and editor, the workflow settings, and saving an @companion run as a
// workflow. Part of StarportWorkflows (workflows.js).
(() => {
  const Workflows = globalThis.StarportWorkflows;
  const { el, icon, iconButton, textAction, field, showDialog, closeDialog, confirmDialog, segmented, menu, avatar, isImplicitDefaultGear } =
    globalThis.StarportUI;
  const { tr, call, workflows, chatById, positionsOf, planTable } = Workflows;

  // --- saving an ad-hoc plan as a workflow ---------------------------------------------------
  function saveRunAsWorkflow(msg) {
    const run = msg.details.workflowRun;
    const chatId = msg.chat_id || state.chat?.id;
    const projectId = chatById(chatId)?.project_id;
    const name = el('input', { type: 'text',
      value: tr('{name} · 分工', { name: run.title.replace(/^点名\s*/, '') }), maxlength: '80' });
    showDialog({
      size: 'sp-dialog sp-dialog-standard',
      title: tr('保存为工作流'),
      eyebrow: run.title,
      focus: name,
      body: [
        el('p', {
          class: 'room-dialog-note',
          text:
            tr('执行顺序里的每一行会变成一个位置：同一步并行，后一步看得到前一步的产出。现在坐着的伙伴会作为默认人选。') +
            ((run.plan?.rows || []).some(StarportMentionTurns.attended)
              ? tr('直接回复的部分会略过，工作流的每一步都在伙伴工位运行。')
              : '')
        }),
        planTable(run, msg, { includeDirect: true }),
        field(tr('工作流名称'), name)
      ],
      footer: [
        el('button', { type: 'button', class: 'secondary-button', text: tr('取消'), onclick: closeDialog }),
        el('button', { type: 'submit', class: 'primary-button', text: tr('保存') })
      ],
      onsubmit: async () => {
        if (!name.value.trim()) {
          name.focus();
          throw new Error(tr('请填写工作流名称'));
        }
        const result = await call('/chats/' + chatId + '/runs/' + msg.id + '/save-workflow', 'POST', {
          name: name.value.trim()
        });
        toast(tr('已保存工作流「{name}」', { name: result.workflow.name }));
        Workflows.openMount({
          projectId,
          chatId,
          draft: { workflowId: result.workflow.id, assignments: result.assignments, outputMode: 'fixed_chat' },
          note: tr('模板已保存。添加到项目后即可手动或定时运行。')
        });
      }
    });
  }

  // --- workflow editor -----------------------------------------------------------------------
  function openEditor(existing = null, { onDone = null } = {}) {
    const done = saved => (onDone ? onDone(saved) : saved ? openLibrary() : closeDialog());
    const draft = existing
      ? JSON.parse(JSON.stringify(existing))
      : {
          name: '',
          description: '',
          acceptance: '',
          ledger: false,
          retries: 0,
          planTemplate: '',
          stages: [{ name: '', positions: [{ name: '', task: '', verify: false }] }]
        };
    const defaultTemplate = Workflows.data?.defaults?.planTemplate || '';

    const name = el('input', {
      type: 'text',
      value: draft.name,
      maxlength: '80',
      placeholder: tr('例如：每日收盘复盘、论文周报')
    });
    const description = el('textarea', { rows: '2', placeholder: tr('这个工作流要达成什么。每个位置的伙伴都会看到。') });
    description.value = draft.description || '';
    const acceptance = el('textarea', { rows: '2', placeholder: tr('怎样算做好了。验收位会逐条对照检查。') });
    acceptance.value = draft.acceptance || '';
    const retries = el(
      'select',
      {},
      [0, 1, 2, 3].map(n => el('option', { value: String(n), text: n ? tr('重做 {count} 次', { count: n }) : tr('不重做') }))
    );
    retries.value = String(draft.retries || 0);
    const ledger = el('input', { type: 'checkbox', checked: !!draft.ledger });
    const template = el('textarea', { rows: '12', class: 'wf-mono' });
    template.value = draft.planTemplate || defaultTemplate;
    const templateBox = el('details', { class: 'wf-template', hidden: !draft.ledger }, [
      el('summary', { text: tr('PLAN 模板（第一次运行时生成 PLAN.md）') }),
      template,
      el('span', { class: 'room-field-hint', text: tr('{name}、{description}、{acceptance} 会换成上面填的内容。') })
    ]);
    ledger.onchange = () => {
      templateBox.hidden = !ledger.checked;
    };

    const stagesBox = el('div', { class: 'wf-stages' });

    function move(list, from, to) {
      const [item] = list.splice(from, 1);
      list.splice(to, 0, item);
      drawStages();
    }

    function drawStages(focusLast = null) {
      stagesBox.replaceChildren(
        ...draft.stages.map((stage, si) => {
          const stageName = el('input', {
            type: 'text',
            value: stage.name,
            maxlength: '60',
            placeholder: tr('第 {number} 阶段', { number: si + 1 }),
            'aria-label': tr('第 {number} 阶段名称', { number: si + 1 })
          });
          stageName.oninput = () => {
            stage.name = stageName.value;
          };
          const positions = stage.positions.map((position, pi) => {
            const positionName = el('input', {
              type: 'text',
              value: position.name,
              maxlength: '60',
              placeholder: tr('位置名称，例如：信息扫描'),
              'aria-label': tr('位置名称')
            });
            positionName.oninput = () => {
              position.name = positionName.value;
            };
            const task = el('textarea', {
              rows: '3',
              placeholder: tr('这个位置每次要做的事。坐在这里的伙伴只做这一部分。'),
              'aria-label': tr('任务')
            });
            task.value = position.task;
            task.oninput = () => {
              position.task = task.value;
            };
            const verify = el('input', { type: 'checkbox', checked: !!position.verify });
            verify.onchange = () => {
              position.verify = verify.checked;
            };
            if (focusLast === `${si}:${pi}`) setTimeout(() => positionName.focus());
            return el('div', { class: 'wf-position' }, [
              el('div', { class: 'wf-position-head' }, [
                positionName,
                el(
                  'label',
                  {
                    class: 'room-check wf-verify',
                    title: tr('验收位：对照验收标准检查上游产出，最后一行写「验收：通过」或「验收：不通过——原因」')
                  },
                  [verify, el('span', { text: tr('验收位') })]
                ),
                stage.positions.length > 1
                  ? iconButton('cross', tr('删除这个位置'), () => {
                      stage.positions.splice(pi, 1);
                      drawStages();
                    })
                  : null
              ]),
              task
            ]);
          });
          return el('section', { class: 'wf-stage' }, [
            el('header', { class: 'wf-stage-head' }, [
              el('span', { class: 'wf-stage-index', text: String(si + 1) }),
              stageName,
              si > 0 ? iconButton('up', tr('上移这一阶段'), () => move(draft.stages, si, si - 1)) : null,
              si < draft.stages.length - 1
                ? iconButton('down', tr('下移这一阶段'), () => move(draft.stages, si, si + 1))
                : null,
              draft.stages.length > 1
                ? iconButton('trash', tr('删除这一阶段'), () => {
                    draft.stages.splice(si, 1);
                    drawStages();
                  })
                : null
            ]),
            ...positions,
            stage.positions.length < 8
              ? textAction(tr('＋ 同一阶段再加一个位置（并行）'), () => {
                  stage.positions.push({ name: '', task: '', verify: false });
                  drawStages(`${si}:${stage.positions.length - 1}`);
                })
              : null
          ]);
        }),
        draft.stages.length < 12
          ? el('button', {
              type: 'button',
              class: 'secondary-button wf-add-stage',
              text: tr('＋ 下一阶段'),
              onclick: () => {
                draft.stages.push({ name: '', positions: [{ name: '', task: '', verify: false }] });
                drawStages(`${draft.stages.length - 1}:0`);
              }
            })
          : null
      );
    }
    drawStages();

    showDialog({
      size: 'wide sp-dialog sp-dialog-standard',
      title: tr(existing ? '编辑工作流' : '新建工作流'),
      eyebrow: existing?.name,
      focus: existing ? null : name,
      body: [
        field(tr('名称'), name),
        field(tr('目标'), description),
        field(tr('验收标准'), acceptance, tr('验收位按它判断「通过 / 不通过」。')),
        el('div', { class: 'room-field' }, [
          el('span', { class: 'room-field-label', text: tr('阶段与位置') }),
          el('span', {
            class: 'room-field-hint',
            text: tr('阶段依次运行，同一阶段的席位并行。将模板添加到项目时再指定伙伴。')
          }),
          stagesBox
        ]),
        field(tr('验收不通过时'), retries, tr('从验收位之前的那一阶段重做，带上验收意见。')),
        el('label', { class: 'room-check' }, [
          ledger,
          el('span', {}, [
            el('span', { text: tr('使用台账') }),
            el('span', {
              class: 'room-field-hint wf-check-hint',
              text: tr('同一项目中的运行共享工作文件夹里的台账。台账包括 PLAN、命题、CHANGELOG 和检查项，每次运行后提交一次 git。关闭时只带入上一次的结论。')
            })
          ])
        ]),
        templateBox
      ],
      footer: [
        el('button', { type: 'button', class: 'secondary-button', text: tr('取消'), onclick: () => done(undefined) }),
        el('button', { type: 'submit', class: 'primary-button', text: tr(existing ? '保存' : '创建') })
      ],
      onsubmit: async () => {
        if (!name.value.trim()) {
          name.focus();
          throw new Error(tr('请填写工作流名称'));
        }
        const empty = draft.stages.flatMap(s => s.positions).find(p => !p.task.trim());
        if (empty) throw new Error(tr('「{name}」还没有写任务', { name: empty.name || tr('未命名位置') }));
        const payload = {
          name: name.value.trim(),
          description: description.value.trim(),
          acceptance: acceptance.value.trim(),
          retries: Number(retries.value),
          ledger: ledger.checked,
          planTemplate: template.value.trim() === defaultTemplate.trim() ? '' : template.value,
          stages: draft.stages.map(stage => ({
            ...(stage.id ? { id: stage.id } : {}),
            name: stage.name.trim(),
            positions: stage.positions.map(p => ({
              ...(p.id ? { id: p.id } : {}),
              name: p.name.trim(),
              task: p.task.trim(),
              verify: !!p.verify
            }))
          }))
        };
        const saved = existing
          ? await call('/workflows/' + existing.id, 'PATCH', payload)
          : await call('/workflows', 'POST', payload);
        toast(tr(existing ? '已保存「{name}」' : '已创建工作流「{name}」', { name: saved.name }));
        done(saved);
      }
    });
  }
  // --- settings: dispatch and shared limits -----------------------------------------
  function openSettings() {
    closeDialog();
    globalThis.StarportSettings?.open('workflows');
  }

  const companionCallModes = [
    ['architecture', '仅限协作架构', '伙伴仅可在你启动的协作架构内相互调用。'],
    ['explicit', '明确要求时协作', '仅在你明确要求时，伙伴才会调用其他伙伴或启动协作架构。'],
    ['auto', '自主协作', '伙伴根据任务需要，自主决定是否协作，并选择合适的伙伴、档位与协作架构。']
  ];

  function companionCallModePicker() {
    const radios = companionCallModes.map(([value, name, hint]) => {
      const input = el('input', {
        type: 'radio', name: 'companion-call-mode', value,
        'aria-labelledby': 'companion-call-mode-' + value,
        'aria-describedby': 'companion-call-hint-' + value
      });
      return { input, label: el('label', { class: 'room-check workflow-call-mode' }, [
        input,
        el('span', {}, [
          el('span', { id: 'companion-call-mode-' + value, text: tr(name) }),
          el('span', { id: 'companion-call-hint-' + value, class: 'room-field-hint', text: tr(hint) })
        ])
      ]) };
    });
    return {
      node: el('fieldset', { class: 'workflow-call-modes' }, [
        el('legend', { text: tr('伙伴协作模式') }),
        ...radios.map(({ label }) => label)
      ]),
      value: () => radios.find(({ input }) => input.checked)?.input.value || 'explicit',
      apply(mode) {
        const selected = radios.find(({ input }) => input.value === mode) || radios[1];
        for (const radio of radios) radio.input.checked = radio === selected;
      }
    };
  }

  function companionCallAllowlistPicker(companions) {
    const allowAll = el('input', { type: 'checkbox' });
    const rows = companions.filter(companion => companion.gears?.length).map(companion => {
      const allGears = el('input', {
        type: 'checkbox', 'aria-label': tr('允许调用 {name} 的所有档位', { name: companion.name })
      });
      const gears = companion.gears.map(gear => {
        const check = el('input', { type: 'checkbox' });
        return { id: gear.id, check, label: el('label', { class: 'room-check' }, [
          check, el('span', { text: !globalThis.StarportUI.hasModel(gear) ? tr('请选择模型') : gear.name })
        ]) };
      });
      const syncParent = () => {
        const count = gears.filter(({ check }) => check.checked).length;
        allGears.checked = count === gears.length;
        allGears.indeterminate = count > 0 && count < gears.length;
      };
      const apply = allowed => {
        for (const { id, check } of gears) check.checked = allowed === null || allowed.includes(id);
        syncParent();
      };
      allGears.onchange = () => {
        allowAll.checked = false;
        apply(allGears.checked ? null : []);
      };
      for (const { check } of gears) {
        check.onchange = () => {
          allowAll.checked = false;
          syncParent();
        };
      }
      return {
        id: companion.id,
        node: el('div', { class: 'workflow-call-companion' }, [
          el('label', { class: 'workflow-call-companion-check' }, allGears),
          el('details', { class: 'sp-disclosure' }, [
            el('summary', {}, [
              el('span', { class: 'workflow-call-companion-name' }, [
                avatar(companion), el('span', { text: companion.name })
              ])
            ]),
            el('div', { class: 'sp-disclosure-body workflow-call-gears' }, gears.map(({ label }) => label))
          ])
        ]),
        apply,
        selected: () => gears.filter(({ check }) => check.checked).map(({ id }) => id)
      };
    });
    const apply = allowed => {
      allowAll.checked = allowed == null;
      for (const row of rows) row.apply(allowAll.checked ? null : allowed[row.id] || []);
    };
    allowAll.onchange = () => { if (allowAll.checked) apply(null); };
    return {
      node: el('section', { class: 'workflow-settings-section', 'aria-labelledby': 'companion-call-allowlist-title' }, [
        el('h3', { id: 'companion-call-allowlist-title', text: tr('允许调用的伙伴与档位') }),
        el('div', { class: 'workflow-call-allowlist-actions' }, [
          el('label', { class: 'room-check' }, [
            allowAll, el('span', { text: tr('允许全部（含新增）') })
          ]),
          textAction(tr('全部不选'), () => apply({}))
        ]),
        ...rows.map(({ node }) => node)
      ]),
      value: () => allowAll.checked ? null : Object.fromEntries(
        rows.map(row => [row.id, row.selected()]).filter(([, selected]) => selected.length)
      ),
      apply
    };
  }

  async function renderSettings(mount = document.getElementById('workflow-settings-content')) {
    if (!mount) return;
    const actions = document.getElementById('workflow-settings-actions');
    const done = document.getElementById('settings-done');
    if (!Workflows.data) await Workflows.load();
    const settings = Workflows.data?.settings;
    if (typeof settings?.stepLimitEnabled !== 'boolean') {
      actions?.replaceChildren();
      mount.replaceChildren(el('p', {
        class: 'room-dialog-note', role: 'status',
        text: tr('不限时更新尚未加载。当前任务结束后会自动更新；更新前仍沿用旧规则，不会为了更新中断任务。')
      }));
      return;
    }

    const statuses = el('p', { id: 'workflow-settings-status', class: 'room-field-hint', role: 'status' });
    let savedMinutes = settings.stepMinutes ?? 30;
    let savedLimitEnabled = settings.stepLimitEnabled;
    const minutes = el('input', { type: 'number', min: '3', max: '240', step: '1', value: String(savedMinutes) });
    const limitEnabled = el('input', {
      type: 'checkbox', checked: settings.stepLimitEnabled, 'aria-label': tr('启用单步时限')
    });
    const syncLimit = () => {
      minutes.disabled = !limitEnabled.checked;
      minutes.required = limitEnabled.checked;
      minutes.setAttribute('aria-disabled', String(!limitEnabled.checked));
    };
    limitEnabled.onchange = syncLimit;
    syncLimit();
    const callMode = companionCallModePicker();
    const callAllowlist = companionCallAllowlistPicker(Workflows.data.companions || []);
    callMode.apply(settings.companionCallMode);
    callAllowlist.apply(settings.companionCallAllowlist);
    let savedMode = callMode.value();
    let savedAllowlist = JSON.stringify(callAllowlist.value());
    const save = el('button', {
      id: 'workflow-settings-save', type: 'submit', form: 'workflow-settings-form',
      class: 'primary-button', text: tr('保存')
    });
    const shortcut = (label, action) => el('button', { type: 'button', class: 'secondary-button', text: tr(label), onclick: action });
    const form = el('form', { id: 'workflow-settings-form', class: 'workflow-settings-form' }, [
      el('section', { class: 'workflow-settings-section' }, [
        callMode.node
      ]),
      callAllowlist.node,
      el('section', { class: 'workflow-settings-section' }, [
        el('h3', { text: tr('通用时限与模板') }),
        el('p', { class: 'room-field-hint', text: tr('单步时限全局生效，适用于点名、协作、工作流与伙伴调用。') }),
        el('label', { class: 'room-check' }, [limitEnabled, el('span', { text: tr('启用单步时限') })]),
        field(tr('每一步最长（分钟）'), minutes, tr('仅勾选后生效。临近时限会提醒，到时停止并保留已有进度和执行记录。更改只影响之后启动的步骤。')),
        el('p', { class: 'room-field-hint', text: tr('默认不限总时长。连续 5 分钟没有新活动时提醒，任务仍会继续。') }),
        el('div', { class: 'workflow-settings-actions' }, [
          shortcut('协作模板', () => Workflows.openCollabLibrary?.()),
          shortcut('工作流模板', () => openLibrary())
        ])
      ]),
      el('section', { class: 'workflow-settings-section' }, [
        el('h3', { text: tr('临时 @ 点名') }),
        el('p', { class: 'room-field-hint', text: tr('同时 @ 多位收件人时，原话直接发给每位收件人，无需排程模型改写。各自并行独立回复，本轮不开放伙伴互调。需要先后接力或验收时，请用协作模板或工作流。') })
      ])
    ]);
    const readChanges = () => {
      const stepLimitEnabled = limitEnabled.checked;
      const stepMinutes = stepLimitEnabled ? Number(minutes.value) : savedMinutes;
      const companionCallMode = callMode.value();
      const companionCallAllowlist = callAllowlist.value();
      const collaborationChanges = {
        ...(companionCallMode !== savedMode ? { companionCallMode } : {}),
        ...(JSON.stringify(companionCallAllowlist) !== savedAllowlist ? { companionCallAllowlist } : {})
      };
      const dirty = stepLimitEnabled !== savedLimitEnabled || stepMinutes !== savedMinutes ||
        Object.keys(collaborationChanges).length > 0;
      return { stepLimitEnabled, stepMinutes, collaborationChanges, dirty };
    };
    form.hasPendingChanges = () => save.disabled || readChanges().dirty;
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      const closeWhenSaved = done && event.submitter === done;
      const { stepLimitEnabled, stepMinutes, collaborationChanges, dirty } = readChanges();
      if (closeWhenSaved && !dirty) {
        done.closest('dialog').close();
        return;
      }
      save.disabled = true;
      form.inert = true;
      statuses.textContent = '';
      try {
        const saved = await api('/workflows/settings', 'PUT', {
          stepLimitEnabled,
          stepMinutes,
          ...collaborationChanges
        });
        Workflows.data.settings = saved;
        savedMinutes = saved.stepMinutes;
        savedLimitEnabled = saved.stepLimitEnabled;
        if (Object.keys(collaborationChanges).some(key => !Object.hasOwn(saved, key))) {
          throw new Error(tr('后台仍是旧版本，暂时无法保存伙伴协作设置。'));
        }
        callMode.apply(saved.companionCallMode);
        callAllowlist.apply(saved.companionCallAllowlist);
        savedMode = callMode.value();
        savedAllowlist = JSON.stringify(callAllowlist.value());
        statuses.textContent = tr('已保存多伙伴调度设置');
        if (closeWhenSaved && form.isConnected && globalThis.StarportSettings?.tab === 'workflows') {
          done.closest('dialog').close();
        }
      } catch (error) {
        statuses.textContent = error.message;
      } finally {
        form.inert = false;
        save.disabled = false;
      }
    };
    mount.replaceChildren(form);
    actions?.replaceChildren(statuses, save);
  }
  // --- the library ---------------------------------------------------------------------------
  const TEMPLATE_FORMAT = 'starport-workflows';
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

  function portableWorkflow(raw) {
    const validText = (value, max, required = false) => (value == null && !required) ||
      (typeof value === 'string' && value.length <= max && (!required || !!value.trim()));
    const validId = id => id === undefined || (typeof id === 'string' && /^[\w-]{1,40}$/.test(id));
    const invalid = () => new Error(tr('工作流模板格式无效。'));
    if (!object(raw) || !validText(raw.name, 80, true) || !validText(raw.description, 4000) ||
        !validText(raw.acceptance, 4000) || !validText(raw.planTemplate, 20000) ||
        (raw.ledger !== undefined && typeof raw.ledger !== 'boolean') ||
        (raw.retries !== undefined && (!Number.isInteger(raw.retries) || raw.retries < 0 || raw.retries > 3)) ||
        !Array.isArray(raw.stages) || !raw.stages.length || raw.stages.length > 12) throw invalid();

    const positionIds = new Set();
    const stages = raw.stages.map(stage => {
      if (!object(stage) || !validId(stage.id) || !validText(stage.name, 60) ||
          !Array.isArray(stage.positions) || !stage.positions.length || stage.positions.length > 8) throw invalid();
      const positions = stage.positions.map(position => {
        if (!object(position) || !validId(position.id) || !validText(position.name, 60) ||
            !validText(position.task, 6000, true) ||
            (position.id && positionIds.has(position.id)) ||
            (position.verify !== undefined && typeof position.verify !== 'boolean')) throw invalid();
        if (position.id) positionIds.add(position.id);
        return { id: position.id, name: position.name, task: position.task, verify: position.verify === true };
      });
      return { id: stage.id, name: stage.name, positions };
    });
    const { name, description, acceptance, ledger, retries, planTemplate } = raw;
    return { name, description, acceptance, ledger, retries, planTemplate, stages };
  }

  function workflowTabs(active) {
    return segmented([
      { value: 'projects', label: tr('项目工作流') },
      { value: 'templates', label: tr('工作流模板') }
    ], active, next => {
      if (next === active) return;
      openManager(next);
      document.querySelector('.wf-manager-tabs [aria-pressed="true"]')?.focus();
    }, tr('工作流'));
  }

  function openManager(tab = 'projects') {
    if (tab === 'templates') openLibrary({ tabbed: true });
    else openProjectWorkflows();
  }

  function detachMount(target, { back, onDone = closeDialog } = {}) {
    const name = Workflows.workflow(target.workflowId)?.name || tr('工作流');
    const project = (state.projects || []).find(item => item.id === Workflows.mountProjectId(target));
    confirmDialog({
      eyebrow: project?.name || chatById(target.chatId)?.title,
      title: tr('卸下「{name}」？', { name }),
      text: tr('卸下后将停止该工作流的定时运行。已有对话、运行记录和台账会保留。'),
      confirm: tr('卸下'),
      danger: true,
      back,
      action: async () => {
        await call('/mounts/' + encodeURIComponent(target.id), 'DELETE');
        toast(tr('已卸下'));
        onDone();
      }
    });
  }

  function workflowOutput(mount) {
    if (mount.outputMode === 'new_chat') return tr('每次新建对话');
    if (mount.targetChatMissing) return tr('原输出对话不可用');
    const targetId = mount.targetChatId || mount.chatId;
    if (!targetId) return tr('自动创建专用对话');
    return tr('固定到「{chat}」', { chat: chatById(targetId)?.title || tr('当前输出对话') });
  }

  function projectWorkflowRow(target, redraw) {
    const definition = Workflows.workflow(target.workflowId);
    const name = definition?.name || tr('（已删除的工作流）');
    const blockers = target.blockers || [];
    const scheduled = Workflows.scheduled(target);
    const status = target.runningId ? '运行中' : blockers.length ? '无法运行' : scheduled && !target.enabled ? '已暂停' : '';
    const tone = target.runningId ? 'running' : blockers.length ? 'blocked' : scheduled && target.enabled ? 'scheduled' : '';
    const chatId = target.lastChatId || target.chatId;
    const hasResult = !!(target.lastMessageId && chatId);
    const seats = [...new Set(Object.values(target.assignments || {}).filter(Boolean))]
      .map(Workflows.companion).filter(Boolean);
    const update = (body, label) => call('/mounts/' + encodeURIComponent(target.id), 'PATCH', body)
      .then(() => toast(label)).catch(error => toast(error.message));

    const run = el('button', {
      type: 'button',
      class: target.runningId ? 'secondary-button small-action' : 'primary-button small-action',
      disabled: !target.runningId && !!blockers.length,
      title: !target.runningId && blockers.length ? blockers.map(Workflows.notice).join(tr('；')) : null,
      'data-wf-action': 'run',
      onclick: async () => {
        run.disabled = true;
        try {
          if (target.runningId) await Workflows.stopRun(target.runningId);
          else await Workflows.runMount(target.id, '', { navigate: true });
        } catch (error) {
          toast(error.message);
        } finally {
          run.disabled = false;
        }
      }
    }, [icon(target.runningId ? 'stop' : 'play'), tr(target.runningId ? '停止' : '运行')]);
    const more = iconButton('more', tr('「{name}」的更多操作', { name }), () => menu(more, [
      { label: tr('编辑'), action: () => Workflows.openMount({ mountId: target.id, onDone: redraw }) },
      definition?.ledger ? {
        label: target.pendingProposals ? tr('台账（{count}）', { count: target.pendingProposals }) : tr('台账'),
        action: () => Workflows.openLedger(target.id, 'plan', { onDone: redraw })
      } : null,
      scheduled ? {
        label: tr(target.enabled ? '暂停定时' : '恢复定时'),
        action: () => update({ enabled: !target.enabled }, tr(target.enabled ? '已暂停定时' : '已恢复定时'))
      } : null,
      '-',
      { label: tr('卸下'), danger: true, disabled: !!target.runningId, action: () => detachMount(target, { back: redraw, onDone: redraw }) }
    ]));
    more.setAttribute('aria-haspopup', 'menu');
    more.dataset.wfAction = 'more';

    return el('li', { class: 'wf-project-row', 'data-wf-mount': target.id }, [
      el('div', { class: 'wf-project-row-content' }, [
        el('div', { class: 'wf-project-row-heading' }, [
          el('i', { class: ['wf-dot', tone].filter(Boolean).join(' '), 'aria-hidden': 'true' }),
          el('strong', { text: name }),
          status ? el('span', { class: 'wf-badge', text: tr(status) }) : null
        ]),
        el('div', { class: 'wf-project-meta' }, [
          el('span', { title: tr('什么时候运行') }, [icon('clock'), Workflows.triggerText(target.trigger)]),
          el('span', { title: tr('输出方式') }, [icon('reply'), workflowOutput(target)]),
          scheduled && target.enabled && !target.runningId && !blockers.length && target.nextAt
            ? el('span', { text: tr('下次 {time}', { time: Workflows.when(target.nextAt) }) }) : null
        ]),
        target.lastRunAt ? el('div', { class: 'wf-project-recent' }, [
          el('span', { text: tr('上次运行 {time}', { time: Workflows.when(target.lastRunAt) }) }),
          target.lastStatus ? el('span', {
            class: ['failed', 'verify-failed'].includes(target.lastStatus) ? 'wf-project-error' : '',
            text: tr(Workflows.RUN_LABEL[target.lastStatus] || target.lastStatus)
          }) : null,
          hasResult ? el('button', {
            type: 'button', class: 'room-text-action', text: tr('查看结果'), 'data-wf-action': 'result',
            onclick: () => Workflows.openWorkflowResult(chatId, target.lastMessageId).catch(error => toast(error.message))
          }) : null
        ]) : null,
        blockers.length ? el('p', { class: 'wf-project-error', text: blockers.map(Workflows.notice).join(tr('；')) }) : null,
        target.lastNote ? el('p', { class: 'wf-project-note', text: Workflows.notice(target.lastNote) }) : null
      ]),
      el('div', { class: 'wf-project-row-actions' }, [
        seats.length ? el('span', { class: 'wf-mount-seats', title: seats.map(seat => seat.name).join(tr('、')) },
          seats.map(seat => avatar(seat, 'room-presence-avatar'))) : null,
        run,
        more
      ])
    ]);
  }

  function openProjectWorkflows(projectId = null) {
    const projects = state.projects || [];
    const project = projectId ? projects.find(item => item.id === projectId) : null;
    if (projectId && !project) return toast(tr('目标项目不存在，请重新选择'));
    const redraw = () => openProjectWorkflows(projectId);
    const panel = el('div', { class: 'wf-project-groups' });
    function draw() {
      const active = document.activeElement;
      const mountId = active?.closest('[data-wf-mount]')?.dataset.wfMount;
      const action = active?.dataset.wfAction;
      const groups = (project ? [project] : projects).map(item => ({ item, rows: Workflows.projectMountsFor(item.id) }));
      const empty = el('p', { class: 'room-desk-empty', text: tr(
        Workflows.status === 'loading' ? '正在加载工作流…' : !Workflows.data ? '无法加载工作流。' : '还没有项目工作流。'
      ) });
      const populated = groups.filter(group => group.rows.length);
      panel.replaceChildren(...(populated.length ? populated.map(({ item, rows }) => el('section', { class: 'wf-project-group' }, [
        !project ? el('h3', { text: item.name }) : null,
        el('ul', { class: 'wf-project-list' }, rows.map(row => projectWorkflowRow(row, redraw)))
      ])) : [empty]));
      if (mountId && action) {
        const row = [...panel.querySelectorAll('[data-wf-mount]')].find(item => item.dataset.wfMount === mountId);
        row?.querySelector(`[data-wf-action="${action}"]`)?.focus({ preventScroll: true });
      }
    }
    const unsubscribe = Workflows.subscribe(draw);
    showDialog({
      size: 'wide wf-manager-dialog sp-dialog sp-dialog-standard',
      title: tr(project ? '项目工作流' : '工作流'),
      eyebrow: project?.name,
      onclose: unsubscribe,
      body: [!project ? el('div', { class: 'wf-manager-tabs' }, [workflowTabs('projects')]) : null, panel],
      footer: [
        project ? el('button', {
          type: 'button', class: 'secondary-button', text: tr('工作流模板'),
          onclick: () => openLibrary({ projectId, onDone: redraw })
        }) : null,
        el('button', { type: 'button', class: 'secondary-button', text: tr('完成'), onclick: closeDialog }),
        el('button', {
          type: 'button', class: 'primary-button', text: tr('添加工作流'),
          disabled: !projects.length, title: projects.length ? null : tr('请先创建项目'),
          onclick: () => Workflows.openMount({ projectId, onDone: redraw })
        })
      ].filter(Boolean)
    });
    draw();
    if (!Workflows.data && Workflows.status === 'loading') Workflows.load();
  }

  function openLibrary({ onDone = closeDialog, projectId = null, allowMount = true, tabbed = false } = {}) {
    const templates = workflows();
    const redraw = () => openLibrary({ onDone, projectId, allowMount, tabbed });
    const download = (name, data) => globalThis.StarportAgentsRoom.downloadTemplateJson(name, data);
    const action = (label, onclick, { danger = false, disabled = false } = {}) => el('button', {
      type: 'button',
      class: 'secondary-button small-action' + (danger ? ' danger-text' : ''),
      text: label,
      onclick,
      disabled
    });

    const importFile = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
    const importButton = action(tr('导入模板…'), () => importFile.click());
    const doneButton = el('button', { type: 'button', class: 'primary-button', text: tr('完成'), onclick: onDone });
    const exportAll = action(tr('导出全部'), () => download('starport-workflows.json', {
      format: TEMPLATE_FORMAT,
      workflows: templates.map(portableWorkflow)
    }), { disabled: !templates.length });
    importFile.onchange = async () => {
      const file = importFile.files?.[0];
      if (!file) return;
      importFile.value = '';
      importButton.disabled = true;
      let imported = 0;
      try {
        let data;
        try { data = JSON.parse(await file.text()); }
        catch { throw new Error(tr('工作流模板格式无效。')); }
        if (object(data) && Object.hasOwn(data, 'format') && data.format !== TEMPLATE_FORMAT) {
          throw new Error(tr('工作流模板格式无效。'));
        }
        const batch = object(data) && ('workflows' in data || 'format' in data)
          ? data.workflows
          : [data];
        if (!Array.isArray(batch) || !batch.length) throw new Error(tr('工作流模板格式无效。'));
        const definitions = batch.map(portableWorkflow);
        for (const definition of definitions) {
          await call('/workflows', 'POST', definition);
          imported++;
        }
        toast(tr('已导入 {count} 个工作流模板', { count: imported }));
      } catch (error) {
        toast(imported ? tr('已导入 {count} 个工作流模板，后续导入失败：{error}', {
          count: imported, error: error.message
        }) : error.message);
      } finally {
        importButton.disabled = false;
        if (imported && doneButton.isConnected) redraw();
      }
    };

    const list = el('ul', { class: 'wf-library' });
    const groupNames = new Map((state.projects || []).map(group => [group.id, group.name || group.title]));
    const badge = (label, accent = false) => el('span', {
      class: 'wf-badge' + (accent ? ' wf-library-mounted' : ''),
      text: label
    });

    for (const wf of templates) {
      const mounts = Workflows.mounts().filter(m => m.workflowId === wf.id);
      const positions = positionsOf(wf);
      const projectIds = [...new Set(mounts.map(Workflows.mountProjectId).filter(id => groupNames.has(id)))];
      const where = projectIds.map(id => groupNames.get(id));
      const remove = () => confirmDialog({
        eyebrow: wf.name,
        title: tr('删除工作流模板？'),
        text: [
          where.length ? tr('删除模板后将从以下项目卸下对应工作流。{projects}', { projects: where.join(' / ') }) : '',
          tr('已有的运行记录、对话记录和台账文件都会保留。')
        ].filter(Boolean).join(' '),
        confirm: tr('删除工作流模板'),
        danger: true,
        back: redraw,
        action: async () => {
          await call('/workflows/' + encodeURIComponent(wf.id), 'DELETE');
          toast(tr('已删除工作流模板「{name}」', { name: wf.name }));
          redraw();
        }
      });
      list.append(el('li', { class: 'wf-library-card' }, [
        el('div', { class: 'wf-library-heading' }, [
          el('strong', { text: wf.name }),
          badge(tr('{stages} 阶段 · {positions} 位置', { stages: wf.stages.length, positions: positions.length })),
          badge(where.length ? tr('已用于 {count} 个项目', { count: where.length }) : tr('未挂载'), where.length > 0),
          wf.ledger ? badge(tr('台账')) : null,
          wf.retries ? badge(tr('最多重试 {count} 次', { count: wf.retries })) : null
        ]),
        wf.description ? el('span', { class: 'wf-library-desc', text: wf.description, title: wf.description }) : null,
        el('div', { class: 'wf-library-positions' }, positions.map(({ position }) =>
          el('span', { class: 'wf-library-position', title: position.verify ? tr('验收位') : null }, [
            position.verify ? globalThis.StarportUI.icon('check') : null, position.name
          ])
        )),
        el('div', { class: 'wf-library-bottom' }, [
          where.length ? el('span', { class: 'wf-library-where', text: where.join(' / ') }) : null,
          el('div', { class: 'wf-library-actions' }, [
            allowMount ? action(tr('添加到项目…'), () => Workflows.openMount({
              projectId, draft: { workflowId: wf.id }, onDone: redraw
            }), { disabled: !groupNames.size }) : null,
            action(tr('编辑'), () => openEditor(wf, { onDone: redraw })),
            action(tr('导出'), () => download(wf.name.slice(0, 45) + '.starport-workflow.json', portableWorkflow(wf))),
            action(tr('删除'), remove, { danger: true })
          ])
        ])
      ]));
    }
    showDialog({
      size: 'wide wf-manager-dialog sp-dialog sp-dialog-standard',
      title: tr(tabbed ? '工作流' : '工作流模板'),
      body: [
        tabbed ? el('div', { class: 'wf-manager-tabs' }, [workflowTabs('templates')]) : null,
        el('div', { class: 'template-toolbar-row' }, [
          el('p', { class: 'room-dialog-note', text: tr('在项目之间复用工作流的阶段、席位和分工。') }),
          el('div', { class: 'template-toolbar-actions' }, [importButton, exportAll, importFile])
        ]),
        templates.length ? list : el('p', { class: 'room-desk-empty', text: tr('还没有工作流模板。') })
      ],
      footer: [
        el('button', {
          type: 'button', class: 'secondary-button wf-footer-left', text: tr('多伙伴调度…'),
          onclick: () => openSettings({ back: redraw })
        }),
        el('button', {
          type: 'button', class: 'secondary-button', text: tr('＋ 新建工作流模板'),
          onclick: () => openEditor(null, { onDone: redraw })
        }),
        doneButton
      ]
    });
  }

  Object.assign(Workflows, {
    saveRunAsWorkflow, openEditor, openSettings, renderSettings, openLibrary, openManager, openProjectWorkflows, detachMount
  });
})();
