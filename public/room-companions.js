'use strict';

// A companion's card, unified character/harness settings modal, and room <-> Little Planet roster manager.
// Part of StarportAgentsRoom (agents-room.js).
(() => {
  const Room = globalThis.StarportAgentsRoom;
  const W = globalThis.StarportWorkflows;
  const Knowledge = globalThis.StarportKnowledge;
  const { el, icon, iconButton, avatar, textAction, removableTile, field, showDialog, closeDialog, confirmDialog, menu, closeMenu, segmented, modelPicker, isCurrentDialog } =
    globalThis.StarportUI;
  const { effortName, requireGearSupport, verifyGearList, gearListMatches } = globalThis.StarportUI;
  const tr = (text, values) => globalThis.StarportI18n?.t(text, values) || String(text).replace(/\{(\w+)\}/g, (match, key) => values?.[key] ?? match);
  const isImplicitDefaultGear = gear => globalThis.StarportUI?.isImplicitDefaultGear?.(gear);
  const { roomInfo, currentGroupId, currentRoom, roomMounts, modelLine, toggleMention } = Room;

  function notifyWorldRosterChanged(roomId) {
    Room.broadcastWorldSync?.({ type: 'roster-changed', roomId: roomId || 'default' });
    Room.refreshWorldMeta?.().finally(() => Room.scheduleRender?.());
  }

  // Stacked <dialog> lightbox for viewing full-resolution companion avatar images without closing parent dialogs
  let avatarLightboxDialog = null;

  function openAvatarLightbox(c) {
    const fn = c?.avatarImage || '';
    if (!fn || typeof document === 'undefined') return;
    const src = globalThis.StarportUI.avatarUrl(fn);
    const compName = (c?.name || tr('伙伴')).trim();

    if (!avatarLightboxDialog) {
      avatarLightboxDialog = el('dialog', { class: 'companion-avatar-lightbox', tabIndex: -1 });
      avatarLightboxDialog.addEventListener?.('click', e => {
        if (e.target === avatarLightboxDialog) avatarLightboxDialog.close();
      });
      avatarLightboxDialog.addEventListener?.('close', () => {
        avatarLightboxDialog.replaceChildren();
      });
      document.body.append(avatarLightboxDialog);
    } else if (avatarLightboxDialog.open) {
      avatarLightboxDialog.close();
    }

    let scale = 1;
    let panX = 0;
    let panY = 0;
    let circleCrop = true;

    const img = el('img', {
      class: 'companion-avatar-lightbox-img',
      src,
      alt: tr('{name} 头像大图', { name: compName }),
      draggable: 'false'
    });
    const frame = el('div', { class: 'companion-avatar-lightbox-frame' }, [img]);
    const zoomResetBtn = el('button', {
      type: 'button',
      class: 'secondary-button small-action',
      text: '100%',
      title: tr('重置缩放与位置')
    });
    const applyTransform = () => {
      if (img.style) {
        img.style.transform = `translate(${Math.round(panX)}px, ${Math.round(panY)}px) scale(${scale.toFixed(3)})`;
      }
      zoomResetBtn.textContent = `${Math.round(scale * 100)}%`;
    };
    zoomResetBtn.onclick = () => {
      scale = 1;
      panX = 0;
      panY = 0;
      applyTransform();
    };
    const zoomOutBtn = el('button', {
      type: 'button',
      class: 'secondary-button small-action',
      text: '－',
      title: tr('缩小'),
      onclick: () => {
        scale = Math.max(0.5, scale - 0.25);
        if (scale <= 1) {
          panX = 0;
          panY = 0;
        }
        applyTransform();
      }
    });
    const zoomInBtn = el('button', {
      type: 'button',
      class: 'secondary-button small-action',
      text: '＋',
      title: tr('放大查看细节'),
      onclick: () => {
        scale = Math.min(4, scale + 0.35);
        applyTransform();
      }
    });
    const shapeBtn = el('button', {
      type: 'button',
      class: 'secondary-button small-action',
      text: tr('完整原图'),
      title: tr('切换完整原图与圆形头像裁切预览'),
      onclick: () => {
        circleCrop = !circleCrop;
        frame.classList?.toggle('is-full', !circleCrop);
        shapeBtn.textContent = tr(circleCrop ? '完整原图' : '圆形裁切');
      }
    });
    const closeBtn = el('button', {
      type: 'button',
      class: 'icon-button',
      text: '×',
      'aria-label': tr('关闭'),
      onclick: () => avatarLightboxDialog.close?.()
    });

    const stage = el('div', { class: 'companion-avatar-lightbox-stage' }, [
      frame,
      el('span', { class: 'companion-preview-badge', text: tr('滚轮缩放 · 拖拽平移 · 点击外部或按 ESC 关闭') })
    ]);

    let dragging = false;
    let lx = 0;
    let ly = 0;
    stage.addEventListener?.('pointerdown', e => {
      if (e.button !== 0) return;
      dragging = true;
      lx = e.clientX;
      ly = e.clientY;
      stage.setPointerCapture?.(e.pointerId);
    });
    stage.addEventListener?.('pointermove', e => {
      if (!dragging) return;
      panX += e.clientX - lx;
      panY += e.clientY - ly;
      lx = e.clientX;
      ly = e.clientY;
      applyTransform();
    });
    const stopDrag = e => {
      dragging = false;
      try {
        stage.releasePointerCapture?.(e.pointerId);
      } catch {}
    };
    stage.addEventListener?.('pointerup', stopDrag);
    stage.addEventListener?.('pointercancel', stopDrag);
    stage.addEventListener?.(
      'wheel',
      e => {
        e.preventDefault();
        scale = Math.max(0.5, Math.min(4.5, scale - Math.sign(e.deltaY) * 0.2));
        if (scale <= 1) {
          panX = 0;
          panY = 0;
        }
        applyTransform();
      },
      { passive: false }
    );
    stage.addEventListener?.('dblclick', () => {
      scale = scale > 1.05 ? 1 : 2;
      panX = 0;
      panY = 0;
      applyTransform();
    });

    const head = el('header', { class: 'companion-lightbox-head' }, [
      el('div', { class: 'companion-lightbox-titles' }, [
        el('strong', { text: tr('{name} · 头像大图', { name: compName }) }),
        el('span', { text: fn })
      ]),
      el('div', { class: 'companion-lightbox-tools' }, [zoomOutBtn, zoomResetBtn, zoomInBtn, shapeBtn, closeBtn])
    ]);

    avatarLightboxDialog.replaceChildren(el('div', { class: 'companion-lightbox-shell' }, [head, stage]));
    avatarLightboxDialog.showModal?.();
    avatarLightboxDialog.focus?.();
  }

  function previewableAvatar(c, className = 'room-avatar') {
    const node = avatar(c, className);
    if (c?.avatarImage && node) {
      const curClass = node.className || node.class || className;
      const nextClass = curClass + ' clickable-avatar';
      if ('className' in node) node.className = nextClass;
      else node.class = nextClass;
      const tip = tr('点击查看 {name} 的头像大图', { name: c.name || tr('伙伴') });
      node.title = tip;
      if (node.setAttribute) {
        node.setAttribute('aria-hidden', 'false');
        node.setAttribute('aria-label', tip);
        node.setAttribute('role', 'button');
        node.setAttribute('tabindex', '0');
      }
      node.onclick = e => {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        openAvatarLightbox(c);
      };
      node.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          openAvatarLightbox(c);
        }
      };
    }
    return node;
  }

  // --- a companion: who it is, where it sits, what it did here --------------------------------
  function seatsOf(companionId, gid) {
    if (!gid) return [];
    const seats = [];
    for (const m of roomMounts(gid)) {
      const wf = W.workflow(m.workflowId);
      for (const { position } of W.positionsOf(wf)) {
        if (m.assignments?.[position.id] === companionId) seats.push({ mount: m, workflow: wf, position });
      }
    }
    return seats;
  }

  const bondMilestones = { first_cowork: '初次共事', first_interaction: '初次互动', cowork_10: '共事十次',
    cowork_50: '共事五十次', late_night_cowork: '深夜共事' };

  function bondPanel(companion) {
    const { id } = companion;
    const panel = el('section', { class: 'companion-permission-panel companion-bond-panel', 'aria-label': tr('羁绊') });
    const fields = el('div', { class: 'companion-bond-fields' });
    const guide = el('div');
    let guideView;
    panel.append(fields, guide);
    const render = (bond, keepsakes = []) => {
      const { level = 1, points = 0, stageName = '初识', nextLevelPoints = 100, coWorkCount = 0,
        interactionCount = 0, todayPoints = 0, dailyCap = 70, unlocks = [], callUser } = bond || {};
      const lower = [0, 0, 100, 400, 1000, 2200][level];
      const progress = nextLevelPoints ? (points - lower) / (nextLevelPoints - lower) : 1;
      const unlocked = [...(level >= 2 && callUser ? [tr('称呼「{name}」', { name: Object.values(companion.bondPack?.stages || {}).some(stage => stage?.callUser === callUser) ? callUser : tr(callUser) })] : []),
        ...unlocks.map(row => bondMilestones[row.key] && tr(bondMilestones[row.key])).filter(Boolean)];
      fields.replaceChildren(...[
        el('div', { class: 'companion-bond-head' }, [
          icon('star'), el('strong', { text: 'Lv.' + level + ' ' + tr(stageName) }),
          el('span', { text: nextLevelPoints ? points + ' / ' + nextLevelPoints : tr('{points} 点', { points }) })
        ]),
        el('progress', { max: 1, value: progress, 'aria-label': tr('下一档羁绊进度') }),
        el('div', { class: 'room-field-hint', text: tr('今日 {today}/{cap} · 共事 {cowork} 次 · 互动 {interact} 次', {
          today: todayPoints, cap: dailyCap, cowork: coWorkCount, interact: interactionCount
        }) }),
        unlocked.length ? el('div', { class: 'room-field-hint', text: unlocked.join(' · ') }) : null,
        keepsakes.length ? el('div', { class: 'room-field-hint' }, [
          icon('star'), ' ' + keepsakes.map(item => item.name).join(' · ')
        ]) : null
      ].filter(Boolean));
    };
    render(W.bondOf?.(id));
    void import('/world/shell/bond-guide.js?v=139').then(({ bondGuideDetails }) => {
      guideView = bondGuideDetails(() => W.bondOf?.(id), globalThis.StarportI18n?.t,
        { resident: companion, catalog: Room.worldMeta });
      guide.append(guideView.details);
    }).catch(() => {});
    api('/intimacy/companions/' + encodeURIComponent(id)).then(({ bond, keepsakes }) => {
      W.receiveBond?.({ companionId: id, bond });
      render(W.bondOf?.(id) || bond, keepsakes);
      guideView?.refresh();
    }).catch(() => {});
    return panel;
  }

  async function exportCompanionPack(companion, control, status) {
    const { id, name } = companion;
    control.disabled = true;
    status.textContent = '';
    try {
      const pkg = await api('/templates/companions/' + encodeURIComponent(id) + '/export');
      Room.downloadTemplateJson(`${(name || 'companion').trim()}.starport-companion.json`, pkg);
      status.textContent = tr('已导出伙伴包「{name}」', { name });
    } catch (err) {
      status.textContent = tr('导出伙伴包失败：{error}', { error: err.message });
    } finally {
      control.disabled = false;
      if (control.isConnected && document.activeElement === document.body) control.focus();
    }
  }

  function confirmDeleteCompanion(companion, { back, done }) {
    const { id, name } = companion;
    const clear = el('input', { type: 'checkbox' });
    const summary = el('p', { class: 'companion-remove-bond', hidden: true });
    const update = (bond, keepsakes = []) => {
      const hasBond = bond?.level > 1 || bond?.points > 0 || bond?.unlocks?.length ||
        bond?.coWorkCount > 0 || bond?.interactionCount > 0 || bond?.minigameCount > 0 || bond?.presenceMinutes > 0;
      summary.hidden = !hasBond && !keepsakes.length;
      summary.textContent = hasBond ? tr('当前羁绊 Lv.{level} · {stage}', {
        level: bond.level, stage: tr(bond.stageName)
      }) : keepsakes.length ? tr('已收藏 {count} 件纪念', { count: keepsakes.length }) : '';
    };
    const show = (confirmClear = false) => {
      let busy = false;
      const leave = () => {
        if (busy) return;
        if (confirmClear) show();
        else back(instance.shell);
      };
      const cancel = el('button', { type: 'button', class: 'secondary-button', text: tr('取消'), onclick: leave });
      const confirm = el('button', {
        type: 'submit', class: 'secondary-button sp-btn sp-btn-danger companion-remove-confirm',
        text: tr(confirmClear ? '清空羁绊并移除' : '确认移除')
      });
      const exportStatus = el('p', { class: 'companion-export-status', role: 'status' });
      const exportBtn = el('button', {
        type: 'button', class: 'secondary-button', text: tr('先导出伙伴包'),
        onclick: async () => {
          confirm.disabled = true;
          await exportCompanionPack(companion, exportBtn, exportStatus);
          confirm.disabled = false;
        }
      });
      const consequence = el('p', {
        id: 'companion-remove-consequence', class: 'room-dialog-note',
        text: tr(confirmClear ? '该伙伴的羁绊存档与纪念记录将永久清空，无法恢复。' :
          tr('移除后，伙伴设定无法恢复，各项目的席位也会移除。项目历史对话会保留，伙伴专属工位的运行记录会清除。'))
      });
      const instance = showDialog({
        size: 'companion-remove-dialog sp-dialog sp-dialog-standard',
        title: tr('移除伙伴「{name}」？', { name }),
        lead: avatar(companion),
        body: [
          summary,
          consequence,
          confirmClear ? null : el('div', { class: 'companion-remove-export' }, [exportBtn, exportStatus]),
          confirmClear ? null : el('label', { class: 'companion-bond-check' }, [clear, tr('同时清空羁绊存档与纪念记录')])
        ],
        footer: [cancel, confirm],
        focus: cancel,
        showSubmitError: true,
        onclose: () => {
          instance.dialog.removeEventListener('cancel', onCancel);
          instance.dialog.removeAttribute('aria-labelledby');
          instance.dialog.removeAttribute('aria-describedby');
        },
        onsubmit: async () => {
          if (exportBtn.disabled) return;
          if (clear.checked && !confirmClear) return show(true);
          busy = true;
          cancel.disabled = close.disabled = clear.disabled = exportBtn.disabled = true;
          try {
            await W.call('/companions/' + encodeURIComponent(id), 'DELETE', { clearBond: confirmClear });
            await api('/world/companion-sync', 'POST', { companionId: id, deleted: true }).catch(() => {});
            notifyWorldRosterChanged('default');
            toast(tr('已移除伙伴「{name}」', { name }));
            if (isCurrentDialog(instance.shell)) await done(instance.shell);
          } finally {
            busy = false;
            cancel.disabled = close.disabled = clear.disabled = exportBtn.disabled = false;
            if (isCurrentDialog(instance.shell)) cancel.focus();
          }
        }
      });
      const close = instance.shell.querySelector('.dialog-heading .icon-button');
      close.onclick = leave;
      const onCancel = event => {
        event.preventDefault();
        leave();
      };
      instance.dialog.addEventListener('cancel', onCancel);
      instance.shell.querySelector('h2').id = 'companion-remove-title';
      instance.dialog.setAttribute('aria-labelledby', 'companion-remove-title');
      instance.dialog.setAttribute('aria-describedby', consequence.id);
    };
    update(W.bondOf?.(id));
    show();
    api('/intimacy/companions/' + encodeURIComponent(id)).then(({ bond, keepsakes }) => {
      W.receiveBond?.({ companionId: id, bond });
      update(W.bondOf?.(id) || bond, keepsakes);
    }).catch(() => {});
  }

  // Only the Lv.2 nickname and the personality are editable here; every other
  // stage line (including any custom greeting from older packs) is kept as is.
  function editBondPack(pack, callUser, selectedPersonality, defaultBondPersonality) {
    const next = structuredClone(pack || { schemaVersion: 1 });
    next.stages ||= {};
    const stage = next.stages[2] ||= {};
    if (callUser) stage.callUser = callUser;
    else delete stage.callUser;
    if (!Object.keys(stage).length) delete next.stages[2];
    if (!Object.keys(next.stages).length) delete next.stages;
    next.personality = selectedPersonality;
    const { schemaVersion, personality = 'gentle', unlockPolicy = 'progression', spoilerShieldOnImport = true, ...content } = next;
    return Object.keys(content).length || personality !== defaultBondPersonality || unlockPolicy !== 'progression' || !spoilerShieldOnImport ? next : null;
  }

  function openCompanion(id) {
    const rawComp = W.companion(id);
    if (!rawComp) return;
    const room = currentRoom();
    const inRoom = room.members.some(m => m.id === rawComp.id);
    const c = (inRoom ? room.members.find(m => m.id === rawComp.id) : null) || rawComp;
    const score = W.data?.scores?.[c.id];
    const seats = seatsOf(c.id, room.groupId);
    const recent = [];
    for (let i = state.messages.length - 1; i >= 0 && recent.length < 6; i--) {
      const message = state.messages[i];
      const run = message.details?.workflowRun;
      for (const step of [...(run?.steps || [])].reverse()) {
        if (step.companionId === c.id && step.status !== 'waiting' && recent.length < 6)
          recent.push({ step, run, message });
      }
    }

    const body = [
      el('p', { class: 'room-desk-meta', text: [modelLine(c), modeLine(c)].filter(Boolean).join(' · ') }),
      c.persona ? el('p', { class: 'room-desk-duty', text: c.persona }) : null,
      bondPanel(c),
      score
        ? el('p', {
            class: 'room-dialog-note',
            text: tr('已判定的预测 {count} 条 · Brier 分数 {brier}（0 最准，0.25 相当于瞎猜五五开）', { count: score.n, brier: score.brier })
          })
        : null,
      el('div', { class: 'room-field' }, [
        el('span', {
          class: 'room-field-label',
          text: room.groupId ? tr('在「{title}」的工作流里', { title: room.title }) : tr('工作流里的位置')
        }),
        seats.length
          ? el(
              'ul',
              { class: 'room-duty-list' },
              seats.map(seat =>
                el('li', {}, [
                  icon('flow'),
                  el('span', {}, [
                    el('strong', { text: `${seat.workflow.name} · ${seat.position.name}` }),
                    el('span', {
                      text: `${state.chats.find(chat => chat.id === seat.mount.chatId)?.title || ''} · ${W.oneLine(seat.position.task, 80)}`
                    })
                  ])
                ])
              )
            )
          : el('span', { class: 'room-field-hint', text: tr('这个项目里还没有给它安排工作流位置。') })
      ]),
      el('div', { class: 'room-field' }, [
        el('span', { class: 'room-field-label', text: tr('在这个对话里做过的事') }),
        recent.length
          ? el(
              'ul',
              { class: 'room-duty-list' },
              recent.map(({ step, run, message }) =>
                el(
                  'li',
                  {
                    class: 'wf-recent',
                    onclick: () => {
                      closeDialog();
                      W.scrollToMessage(message.id);
                    }
                  },
                  [
                    el('span', {}, [
                      el('strong', {
                        text: `${run.title} · ${W.when(step.started || run.started)}${step.status === 'failed' ? ' · ' + tr('没完成') : step.verdict === 'fail' ? ' · ' + tr('验收不通过') : ''}`
                      }),
                      el('span', { text: W.oneLine(W.splitDuty(step.output).duty || step.error || step.task, 120) })
                    ])
                  ]
                )
              )
            )
          : el('span', { class: 'room-field-hint', text: tr('还没有。') })
      ])
    ];

    showDialog({
      size: 'wide',
      lead: previewableAvatar(c, 'room-avatar large'),
      eyebrow: W.PROVIDER_LABELS[c.provider] || tr('伙伴'),
      title: c.name,
      body,
      footer: [
        el('button', {
          type: 'button',
          class: 'secondary-button',
          text: tr('设置'),
          onclick: () =>
            openCompanionConfig(c, {
              groupId: room.groupId || 'default',
              back: () => openCompanion(c.id)
            })
        }),
        el('button', {
          type: 'button',
          class: 'primary-button',
          text: tr('与她对话'),
          onclick: async () => {
            closeDialog();
            await Room.selectCompanion?.(c);
            document.getElementById('prompt')?.focus();
          }
        })
      ]
    });
  }

  function deskModes(existing, providerSelect) {
    const box = el('div', { class: 'room-field-stack companion-permission-controls' });
    let controls = [];
    const defaultsFor = providerId =>
      (typeof state !== 'undefined' ? state?.providerPermissions?.[providerId] : null) ||
      W.data?.permissionDefaults?.[providerId] ||
      {};
    function draw() {
      const providerId = providerSelect.value;
      const fields = W.data?.deskFields?.[providerId] || [];
      const saved = existing?.provider === providerId ? existing.rawOptions || existing.options || {} : {};
      const effective = existing?.provider === providerId ? existing.options || {} : defaultsFor(providerId);
      const hint = el('span', { class: 'room-field-hint' });
      const describe = () => {
        const notes = controls
          .map(c => {
            const d = c.spec.choices?.find(choice => choice.value === c.read())?.description;
            return d ? tr(d) : '';
          })
          .filter(Boolean);
        hint.textContent = [
          ...notes,
          tr('选择「跟随全局」时，使用对应厂商的全局设置。'),
          tr('无人值守工位仍需审批的操作会被自动拒绝，提问会跳过。')
        ].join(' ');
      };
      controls = fields.map(spec => {
        if (['fastMode', 'sandbox'].includes(spec.key) && spec.type === 'checkbox') {
          const select = el('select', {}, [
            el('option', { value: '', text: tr('跟随全局') }),
            el('option', { value: 'on', text: tr('已开启') }),
            el('option', { value: 'off', text: tr('已关闭') })
          ]);
          select.value = typeof saved[spec.key] === 'boolean' ? (saved[spec.key] ? 'on' : 'off') : '';
          return {
            spec,
            read: () => select.value === '' ? undefined : select.value === 'on',
            node: field(tr(spec.label), select)
          };
        }
        if (spec.type === 'checkbox') {
          const value = saved[spec.key] ?? effective[spec.key] ?? spec.default ?? false;
          const input = el('input', { type: 'checkbox', checked: !!value });
          return {
            spec,
            read: () => input.checked,
            node: el('label', { class: 'room-check' }, [input, el('span', { text: tr(spec.label) })])
          };
        }
        const choices = spec.choices.map(c => el('option', { value: c.value, text: tr(c.label) }));
        const globalValue = defaultsFor(providerId)[spec.key] || spec.default || '';
        const inherit = spec.inherit || spec.key === 'mode';
        if (inherit) {
          const globalLabel = spec.choices.find(c => c.value === globalValue)?.label || globalValue;
          choices.unshift(el('option', {
            value: '',
            text: tr('跟随全局'),
            title: globalLabel ? tr('全局当前：{label}', { label: tr(globalLabel) }) : tr('跟随该工具的全局权限')
          }));
        }
        const select = el('select', { onchange: () => describe() }, choices);
        const explicit = saved[spec.key];
        const value = explicit !== undefined ? explicit : inherit ? '' : effective[spec.key] ?? spec.default ?? '';
        select.value = [...select.options].some(option => option.value === value)
          ? value
          : inherit
            ? ''
            : select.options[0]?.value || '';
        return { spec, read: () => spec.key === 'mode' && select.value === '' ? undefined : select.value, node: field(tr(spec.label), select) };
      });
      const isSelect = c => c.spec.type === 'select' || ['fastMode', 'sandbox'].includes(c.spec.key);
      const selects = controls.filter(isSelect).map(c => c.node);
      const checks = controls.filter(c => !isSelect(c)).map(c => c.node);
      if (!controls.length) hint.textContent = tr('{provider} 没有可设置的单独工作方式或权限。', { provider: W.PROVIDER_LABELS[providerId] || providerId });
      else describe();
      box.replaceChildren(
        selects.length > 1 ? el('div', { class: 'room-field-grid' }, selects) : selects[0] || '',
        ...checks,
        hint
      );
    }
    providerSelect.addEventListener('change', draw);
    draw();
    return { node: box, sync: draw, value: () => Object.fromEntries(controls.map(c => [c.spec.key, c.read()]).filter(([, value]) => value !== undefined)) };
  }

  function modeLine(c) {
    return (W.data?.deskFields?.[c.provider] || [])
      .filter(spec => spec.type === 'select' && (spec.key !== 'mode' || c.options?.mode !== spec.choices[0].value))
      .map(spec => {
        const value = c.options?.[spec.key];
        if (!value) return spec.inherit ? tr('跟随全局权限') : '';
        const label = spec.choices.find(choice => choice.value === value)?.label;
        return label ? tr(label) : '';
      })
      .filter(Boolean)
      .join(' · ');
  }

  async function loadWorldCompanionMeta() {
    if (typeof api !== 'function') {
      return {
        companions: [],
        avatars: [],
        avatarBindings: {},
        portraits: [],
        portraitBindings: {},
        activatedProviders: [],
      };
    }
    try {
      const { chatCompanions, ...meta } = await api('/world/companions');
      Room.applyWorldMetaPayload?.(meta);
      await W.load();
      return meta;
    } catch {
      return {
        companions: W.companions(),
        avatars: [],
        avatarBindings: {},
        portraits: [],
        portraitBindings: {},
        activatedProviders: [],
      };
    }
  }

  function newGearId() {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return 'gear_' + [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function gearNameField(value = '', onChange) {
    const count = el('small', { class: 'room-field-hint companion-gear-count' });
    const input = el('input', { type: 'text', name: 'gearName', value });
    const sync = () => {
      const length = [...input.value.trim()].length;
      count.textContent = length > 48 ? tr('档位名称最多 48 字') : `${length}/48`;
      onChange?.(input.value.trim());
    };
    input.addEventListener('input', sync);
    sync();
    return { input, sync, node: field(tr('档位名称'), input, '', count) };
  }

  function readGearName(input) {
    const name = input.value.trim();
    if (!name) throw new Error(tr('请填写档位名称'));
    if ([...name].length > 48) throw new Error(tr('档位名称最多 48 字'));
    return name;
  }

  function suggestedGearName(tuning, gears = []) {
    const base = tuning.model || '';
    if (!base) return '';
    const names = new Set(gears.map(gear => gear.name));
    const fit = (name, suffix = '') => [...name].slice(0, 48 - [...suffix].length).join('').trimEnd() + suffix;
    const first = fit(base);
    if (!names.has(first)) return first;
    const suffix = tuning.effort ? ' · ' + [...effortName(tuning.effort)].slice(0, 24).join('') : '';
    const second = fit(base, suffix);
    if (!names.has(second)) return second;
    for (let index = 2; ; index++) {
      const candidate = fit(base, suffix + ' ' + index);
      if (!names.has(candidate)) return candidate;
    }
  }

  function autoGearName(name, tuning, otherGears) {
    let manual = !!name.input.value.trim();
    name.input.addEventListener('input', () => { manual = true; });
    const fallback = () => suggestedGearName(tuning(), otherGears?.());
    return {
      update() {
        if (manual) return;
        name.input.value = fallback();
        name.sync();
      },
      read() {
        return name.input.value.trim() ? readGearName(name.input) : fallback();
      }
    };
  }

  function usageAction(currentProvider) {
    const usage = globalThis.StarportUsage;
    if (!usage?.supports) return null;
    const button = textAction(tr('查询剩余用量'), () => usage.open(currentProvider(), button));
    return { button, sync() {
      const p = typeof provider === 'function' && provider(currentProvider());
      button.hidden = !usage.supports(currentProvider()) || !p?.installed || p.loggedIn === false ||
        p.status === 'check-failed' || p.verification?.ok === false;
    } };
  }

  function requireModel(tuning) {
    if (!tuning.model?.trim()) throw new Error(tr('请选择模型'));
    if (tuning.provider === 'deepseek' && !tuning.service?.trim()) throw new Error(tr('请选择模型服务'));
  }

  function openGearDialog(companion, gearId = null, onSaved = null, { provider: channel = '' } = {}) {
    const expectedGears = companion.gears || [];
    const stored = expectedGears.find(gear => gear.id === gearId);
    const source = stored;
    if (gearId && !source) { toast(tr('档位已删除')); return; }
    const name = gearNameField(isImplicitDefaultGear(source) || (!source?.model && source?.id === 'default' && source.name === W.PROVIDER_LABELS[source.provider]) ? '' : source?.name);
    let refreshName = () => {};
    const picker = globalThis.StarportUI.gearPicker(companion, source || { provider: channel || companion.provider }, {
      allowProvider: true, onModels: () => refreshName()
    });
    const naming = autoGearName(name, picker.value, () => expectedGears.filter(gear => gear.id !== source?.id));
    refreshName = naming.update;
    const connection = picker.connection;
    connection.className = 'setup-links';
    const quota = usageAction(() => picker.provider.value);
    const updateConnection = () => quota?.sync();
    picker.provider.addEventListener('setup-refreshed',updateConnection);
    updateConnection();
    refreshName();
    picker.provider.addEventListener('change', () => { updateConnection(); refreshName(); });
    picker.node.addEventListener('change', refreshName);
    picker.node.addEventListener('input', refreshName);
    const instance = showDialog({
      title: tr('档位设置'), size: 'wide gear-settings-dialog sp-dialog sp-dialog-standard', eyebrow: companion.name, focus: picker.provider, showSubmitError: true,
      onclose: picker.dispose,
      body: [el('div', { class: 'companion-gear-dialog-body' }, [
        picker.node, name.node,
        el('div', { class: 'companion-gear-connection' }, [connection, quota?.button])
      ])],
      footer: [
        el('button', { type: 'button', class: 'secondary-button', text: tr('取消'), onclick: closeDialog }),
        el('button', { type: 'submit', class: 'primary-button', text: tr('保存') })
      ],
      onsubmit: async () => {
        const tuning = picker.value();
        requireModel(tuning);
        requireGearSupport(W.data, { equal: true, crossProvider: tuning.provider !== companion.provider });
        const gear = { id: source?.id || newGearId(), name: naming.read(), ...tuning };
        const gears = source ? expectedGears.map(item => item.id === source.id ? gear : item) : [...expectedGears, gear];
        if (gears.length > 7) throw new Error(tr('档位最多 7 个'));
        if (new Set(gears.map(item => item.name)).size !== gears.length) throw new Error(tr('档位名称和标识不能重复'));
        const saved = await W.call('/companions/' + companion.id, 'PATCH', {
          gears, expectedGears, expectedProvider: companion.provider
        });
        verifyGearList(saved, gears);
        if (!isCurrentDialog(instance.shell)) return;
        closeDialog(instance.shell);
        if (onSaved) await onSaved(saved, gear.id);
        else await Room.refreshSavedGlobalCompanion?.(saved.id);
      }
    });
  }

  function gearManager(companion, onFirstChanged) {
    let expectedGears = companion.gears;
    const rows = [];
    const list = el('div', { class: 'companion-gear-manager-list' });
    const effectiveTuning = row => row.picker?.edited
      ? row.picker.value()
      : { provider: row.provider || companion.provider, model: row.model || '', effort: row.effort || '', service: row.service || '' };
    const renderSpecs = (node, tuning) => {
      const providerId = tuning.provider || companion.provider;
      const providerLabel = W.PROVIDER_LABELS[providerId] || providerId;
      const detail = [tuning.model, tuning.effort && tr('思考 {effort}', { effort: effortName(tuning.effort) })]
        .filter(Boolean).join(' · ');
      const full = [providerLabel, detail].filter(Boolean).join(' · ');
      node.title = full;
      node.replaceChildren(
        el('span', { class: 'companion-gear-provider', text: providerLabel }),
        detail ? ' · ' + detail : ''
      );
    };
    const add = textAction(tr('新增档位'), () => {
      const seed = rows[0] ? effectiveTuning(rows[0]) : expectedGears[0];
      const row = append({ provider: seed?.provider || companion.provider, id: newGearId(), name: '' }, true);
      row.picker?.provider.focus();
    });

    function refresh() {
      rows.forEach(row => {
        const name = row.nameInput.value.trim();
        row.label.textContent = !row.picker?.edited && isImplicitDefaultGear(row) && name === '默认档'
          ? tr('请选择模型') : name || tr('新档位');
        row.remove.disabled = false;
      });
      add.disabled = rows.length >= 7;
      const head = rows[0];
      onFirstChanged(head?.nameInput.value.trim() || '', head ? effectiveTuning(head).provider : companion.provider);
    }

    function append(gear, open = false) {
      const row = { ...gear, provider: gear.provider || companion.provider };
      const name = gearNameField(isImplicitDefaultGear(gear) ? '' : gear.name, () => { if (row.nameInput) refresh(); });
      row.naming = autoGearName(name, () => effectiveTuning(row),
        () => rows.filter(other => other !== row).map(other => ({ name: other.nameInput.value.trim() })));
      if (isImplicitDefaultGear(gear) && !open) name.input.value = gear.name;
      row.nameInput = name.input;
      row.label = el('span', { class: 'companion-settings-gear-name' });
      const { iconButton, gearPicker } = globalThis.StarportUI;
      row.remove = iconButton('trash', tr('删除档位'), () => {
        rows.splice(rows.indexOf(row), 1);
        entry.remove();
        refresh();
        (rows[0]?.entry.querySelector('summary') || add).focus();
      }, 'companion-gear-delete');
      const host = el('div', { class: 'companion-gear-picker-host' });
      const specs = el('small', { class: 'companion-gear-spec' });
      renderSpecs(specs, row);
      const summary = el('summary', {}, [
        el('span', { class: 'companion-settings-gear-chevron', 'aria-hidden': 'true' }, [icon('chevron')]),
        el('span', { class: 'companion-settings-gear-copy' }, [
          el('span', { class: 'companion-settings-gear-head' }, [row.label]),
          specs
        ])
      ]);
      const details = el('details', { open, ontoggle: () => { if (details.open) drawPicker(); } }, [
        summary, el('div', { class: 'companion-gear-entry-body' }, [host, name.node])
      ]);
      const rename = iconButton('pencil', tr('重命名档位'), () => {
        details.open = true;
        drawPicker();
        name.input.focus();
        name.input.select();
      }, 'companion-gear-plus');
      const entry = row.entry = el('div', { class: 'companion-gear-manager-entry' }, [
        details, el('div', { class: 'companion-settings-gear-actions' }, [rename, row.remove])
      ]);
      function drawPicker() {
        if (row.picker) return;
        const picker = row.picker = gearPicker(companion, {
          provider: row.provider || companion.provider, model: row.model, effort: row.effort, service: row.service
        }, { allowProvider: true, onModels: () => row.naming.update() });
        const updateTuning = () => {
          const selects = [...picker.node.querySelectorAll('select')];
          if (selects.some(select => select.value === '__custom__') && !picker.value().model) return;
          picker.edited = true;
          const next = picker.value();
          row.provider = next.provider;
          row.model = next.model;
          row.effort = next.effort;
          row.service = next.service || '';
          renderSpecs(specs, next);
          row.naming.update();
          refresh();
        };
        picker.node.addEventListener('change', updateTuning);
        picker.node.addEventListener('input', updateTuning);
        host.append(picker.node);
        row.naming.update();
      }
      rows.push(row);
      list.append(entry);
      if (open) drawPicker();
      refresh();
      return row;
    }
    for (const gear of expectedGears) append(gear);
    refresh();
    return {
      node: el('section', { class: 'companion-gear-manager' }, [list, add]),
      saved(gears) { expectedGears = gears; },
      changes() {
        const values = rows.map(row => {
          const next = effectiveTuning(row);
          if (row.picker?.edited || !expectedGears.some(g => g.id === row.id)) requireModel(next);
          return { id: row.id, name: row.naming.read(), ...next };
        });
        return gearListMatches(values, expectedGears, companion.provider) ? null : { gears: values, expectedGears };
      }
    };
  }

  function openCompanionConfig(
    existing,
    {
      groupId = null,
      back = null,
      worldMeta = null,
      defaultProvider = 'codex',
      defaultName = '',
      onCreated = null,
      initialTab = 'appearance',
      liveHarness = false,
      customEyebrow = '',
      customSaveLabel = '',
      onSaveCustom = null
    } = {}
  ) {
    const isCustomMode = typeof onSaveCustom === 'function';
    const isNew = !existing && !isCustomMode;
    const templateComp = !isNew && existing?.id ? structuredClone(W.companion?.(existing.id) || existing) : existing;
    const activeTarget = (isCustomMode ? existing : templateComp) || { provider: defaultProvider || 'codex' };

    const name = el('input', {
      type: 'text',
      value: activeTarget?.name || defaultName,
      maxlength: '40',
      placeholder: tr('例如：Gemini、Claude、小 DeepSeek')
    });

    // Image avatar library, upload, and click-to-enlarge preview.
    let currentAvatarImage = activeTarget?.avatarImage || '';
    let avatarChoices = worldMeta?.companionAvatars ?? Room.worldMeta?.companionAvatars;
    const fallbackAvatarChar = () => {
      const raw = (name.value || activeTarget?.name || '').trim();
      return raw ? raw.slice(0, 1).toUpperCase() : '伴';
    };
    const avatarPreviewHost = el('span', { class: 'companion-avatar-preview-host' });
    const previewName = el('strong', { class: 'companion-settings-name' });
    let avatarButtons = [];
    const avatarOptions = el('div', { class: 'companion-avatar-options', role: 'group', 'aria-label': tr('选择头像') });
    const avatarLibrary = el('details', { class: 'companion-avatar-library' }, [
      el('summary', { text: tr('选择头像') }),
      avatarOptions
    ]);
    const avatarUploadInput = el('input', {
      type: 'file',
      accept: 'image/png,image/webp,image/jpeg,image/gif',
      hidden: true
    });
    const syncAvatarPreview = () => {
      const compSnap = {
        name: (name.value || activeTarget?.name || tr('伙伴')).trim(),
        avatar: fallbackAvatarChar(),
        avatarImage: currentAvatarImage
      };
      const node = currentAvatarImage
        ? previewableAvatar(compSnap, 'room-avatar companion-config-avatar')
        : avatar(compSnap, 'room-avatar companion-config-avatar');
      if (!currentAvatarImage && node) {
        node.title = tr('点击上传图片头像');
        node.onclick = () => avatarUploadInput.click();
      }
      avatarPreviewHost.replaceChildren(node);
      previewName.textContent = compSnap.name;
      for (const option of avatarButtons) {
        option.setAttribute('aria-pressed', String(option.dataset.filename === currentAvatarImage));
      }
    };
    const renderAvatarOptions = () => {
      avatarLibrary.hidden = !avatarChoices?.length;
      avatarButtons = [];
      // The user's own pictures follow the built-in ones.
      const choices = [...(avatarChoices || [])].sort((a, b) => !!a.custom - !!b.custom);
      avatarOptions.replaceChildren(
        ...choices.map(({ filename, label, custom }) => {
          const title = label || filename;
          const button = el('button', {
            type: 'button',
            class: 'companion-avatar-option',
            title: filename,
            'data-filename': filename,
            'aria-pressed': String(filename === currentAvatarImage),
            onclick: () => {
              currentAvatarImage = filename;
              syncAvatarPreview();
            }
          }, [
            avatar({ avatarImage: filename, avatar: title.slice(0, 1) }),
            el('span', { class: 'companion-avatar-option-name', text: title })
          ]);
          avatarButtons.push(button);
          return custom ? removableTile(button, tr('删除头像'), () => deleteAvatar(filename, title)) : button;
        })
      );
    };
    const deleteAvatar = async (filename, title) => {
      if (!window.confirm(tr('删除头像「{name}」？正在使用它的伙伴会换回默认头像。', { name: title }))) return;
      avatarOptions.inert = true;
      try {
        const res = await api('/world/companion-avatar', 'DELETE', { name: filename });
        avatarChoices = res.companionAvatars;
        if (Room.worldMeta) Room.worldMeta.companionAvatars = avatarChoices;
        if (currentAvatarImage === filename) {
          currentAvatarImage = [activeTarget?.avatarImage, res.reset?.[existing?.id], templateComp?.avatarImage]
            .find(image => image && image !== filename) || '';
        }
        renderAvatarOptions();
        syncAvatarPreview();
        notifyWorldRosterChanged('default');
      } catch (error) {
        toast(tr(error.message));
      } finally {
        avatarOptions.inert = false;
      }
    };
    const uploadAvatarBtn = textAction(tr('上传图片头像…'), () => avatarUploadInput.click());
    avatarUploadInput.onchange = async e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || typeof api !== 'function') return;
      uploadAvatarBtn.disabled = true;
      uploadAvatarBtn.textContent = tr('上传中…');
      avatarOptions.inert = true;
      try {
        const dataUrl = await new Promise((ok, rej) => {
          const r = new FileReader();
          r.onload = () => ok(r.result);
          r.onerror = () => rej(new Error(tr('读取头像图片失败')));
          r.readAsDataURL(file);
        });
        const res = await api('/world/companion-avatar', 'POST', { name: file.name, data: dataUrl });
        currentAvatarImage = res.avatarImage?.filename || file.name;
        if (Array.isArray(res.companionAvatars)) {
          avatarChoices = res.companionAvatars;
          if (Room.worldMeta) Room.worldMeta.companionAvatars = avatarChoices;
          renderAvatarOptions();
        }
        syncAvatarPreview();
        toast(tr('已上传头像图片：{name}', { name: currentAvatarImage }));
      } catch (err) {
        toast(err.message);
      } finally {
        uploadAvatarBtn.disabled = false;
        uploadAvatarBtn.textContent = tr('上传图片头像…');
        avatarOptions.inert = false;
      }
    };
    renderAvatarOptions();
    syncAvatarPreview();
    name.addEventListener('input', syncAvatarPreview);

    let refreshGearName = () => {};
    const picker = isNew || isCustomMode ? modelPicker(activeTarget, { effortLabel: effortName, onModels: () => refreshGearName() }) : null;
    const fixedProvider = el('input', { value: activeTarget.provider });
    const modes = deskModes(activeTarget, picker?.provider || fixedProvider);
    let initialOptions = modes?.value();
    const tuningStatus = el('small', { class: 'companion-settings-status' });
    const permissionScope = el('span', { class: 'room-field-hint companion-settings-perm-scope' });
    const currentProvider = () => picker?.provider.value || fixedProvider.value || activeTarget.provider;
    const quota = usageAction(currentProvider);
    const fixedLinks = el('span');
    const showProvider = () => {
      const id = currentProvider();
      const label = W.PROVIDER_LABELS[id] || id;
      const p = typeof provider === 'function' ? provider(id) : null;
      const status = globalThis.StarportUI.providerConnection(p);
      if (!picker && globalThis.StarportSetup) fixedLinks.replaceChildren(StarportSetup.controls(p,showProvider,activeTarget));
      tuningStatus.textContent = [label, status].filter(Boolean).join(' · ');
      permissionScope.textContent = isNew || isCustomMode
        ? tr('归属 {provider}', { provider: label })
        : tr('各档位的权限跟随所选厂商的全局设置。');
      quota?.sync();
    };
    const gears = !isNew && !isCustomMode && Array.isArray(templateComp.gears)
      ? gearManager(templateComp, (_label, nextProvider) => {
        if (nextProvider && nextProvider !== fixedProvider.value) {
          fixedProvider.value = nextProvider;
          modes?.sync();
          initialOptions = modes?.value();
          showProvider();
        }
      }) : null;
    const newGearName = isNew ? gearNameField('') : null;
    const naming = newGearName ? autoGearName(newGearName, picker.value) : null;
    if (naming) {
      refreshGearName = naming.update;
      for (const control of [picker.provider, picker.model, picker.effort]) control.addEventListener('change', refreshGearName);
      picker.model.addEventListener('input', refreshGearName);
      refreshGearName();
    }
    picker?.provider.addEventListener('change', showProvider);
    picker?.provider.addEventListener('setup-refreshed', showProvider);
    showProvider();
    const persona = el('textarea', {
      rows: '3',
      placeholder: tr('说话风格与性格，只影响它跟你说话的语气，不影响分析。它在工作流里做什么，由工作流的位置决定。')
    });
    persona.value = activeTarget?.persona || '';

    const emptyGallery = { items: [], current: null, recommended: null, explicit: null };
    let gallery = (worldMeta || Room.worldMeta)?.portraitGalleries?.[existing?.id] || emptyGallery;
    let selected = gallery.current;
    let portraitEdited = false;
    let portraitDecoding = false;
    let portraitDraft;
    let portraitClosed = false;
    const portraitDownloads = globalThis.StarportWorkshopPortrait;
    const canSavePortrait = portraitDownloads.local();
    const largePortrait = portraitDownloads.viewer();
    let reviewedDownload;
    let downloadNotice;
    let thumbnails;
    const portraitChoices = el('div', { class: 'companion-settings-portrait-choices' });
    const portraitInfo = el('div', { class: 'companion-settings-portrait-info' });
    const portraitUploadInput = el('input', {
      type: 'file', accept: 'image/png,image/webp,image/jpeg,image/gif', hidden: true
    });
    const portraitPreviewBox = el('div', { class: 'companion-preview-box portrait-preview-box' });
    const previewItem = () => selected === 'draft' ? portraitDraft : gallery.items.find(item => item.id === selected);
    const downloadKey = item => item?.packageId && item.downloadable && !item.src && item.sha256
      ? item.packageId + ':' + item.sha256 : undefined;
    const clearPortraitDraft = () => {
      if (portraitDraft) URL.revokeObjectURL(portraitDraft.src);
      portraitDraft = null;
    };
    const readPortraitDraft = () => new Promise((resolve, reject) => {
      const { file } = portraitDraft;
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, data: reader.result });
      reader.onerror = () => reject(new Error(tr('读取立绘图片失败')));
      reader.readAsDataURL(file);
    });
    const renderPortraitPreview = () => {
      const item = previewItem();
      const src = item?.src || item?.preview;
      if (!src && !(item?.packageId && item.downloadable && portraitDownloads.local())) {
        largePortrait.reset();
        portraitPreviewBox.classList?.remove('clickable-preview');
        portraitPreviewBox.onclick = null;
        portraitPreviewBox.replaceChildren(
          el('span', { class: 'companion-preview-placeholder',
            text: tr(item?.downloadable ? '立绘待下载' : '未选立绘，右栏显示头像或名称。') })
        );
        return;
      }
      const compTitle = (name.value || activeTarget?.name || tr('伙伴')).trim();
      const label = tr('点击查看大图立绘预览');
      const expand = () => {
        if (item?.packageId) portraitDownloads.restorePreview(item.packageId);
        const details = { src, title: compTitle + ' · ' + tr('立绘预览'), companionName: compTitle, portrait: item };
        if (globalThis.StarportMediaPreview?.openPortrait) globalThis.StarportMediaPreview.openPortrait(details);
        else import('/portrait-preview.js').then(mod => mod.openLargePortraitPreviewModal(details)).catch(error => toast(error.message));
      };
      portraitPreviewBox.classList?.add('clickable-preview');
      portraitPreviewBox.onclick = expand;
      const img = el('img', { class: 'companion-modal-portrait-img', ...(src ? { src } : { hidden: true }),
        alt: item ? Room.portraitName(item) : compTitle, draggable: 'false' });
      const previewStatus = el('span', { class: 'companion-gallery-status companion-preview-status', role: 'status', hidden: true });
      const placeholder = el('span', { class: 'companion-preview-placeholder', hidden: true, text: tr('立绘预览读取失败') });
      img.onerror = () => {
        if (!img.isConnected) return;
        img.hidden = true;
        placeholder.hidden = false;
      };
      const expandBtn = el('button', { type: 'button', class: 'companion-preview-mode-btn expand-btn',
        text: tr('大图'), title: label, onclick: e => { e.stopPropagation(); expand(); } });
      portraitPreviewBox.replaceChildren(
        el('div', { class: 'companion-portrait-glow', 'aria-hidden': 'true' }), img, placeholder,
        el('div', { class: 'companion-preview-top-tools' }, [expandBtn]), previewStatus
      );
      largePortrait.show(item, img, previewStatus, () => {
        img.hidden = false;
        placeholder.hidden = true;
      });
    };
    let selection;
    const restorePortrait = textAction(tr('恢复默认'), () => {
      portraitEdited = true;
      reviewedDownload = undefined;
      selection = null;
      selected = gallery.recommended;
      refreshPortrait();
    });
    // The restore action becomes available as soon as a draft or saved choice is explicit.
    const refreshPortrait = () => {
      thumbnails?.select(selected, true);
      restorePortrait.hidden = !canSavePortrait || (portraitEdited ? selection === null : !gallery.explicit);
      const credit = Room.portraitCredit?.(previewItem());
      const item = previewItem();
      const size = portraitDownloads.size(item?.bytes);
      downloadNotice = canSavePortrait && downloadKey(item)
        ? el('span', { text: size ? tr('保存时下载立绘（{size}）', { size }) : tr('保存时下载立绘') }) : null;
      portraitInfo.replaceChildren(...[credit, downloadNotice, restorePortrait].filter(Boolean));
      renderPortraitPreview();
    };
    const drawPortraitOptions = () => {
      const items = portraitDraft ? [...gallery.items, portraitDraft] : gallery.items;
      thumbnails = items.length ? Room.portraitThumbnails(items, id => {
        selected = id;
        if (canSavePortrait) {
          selection = id;
          portraitEdited = true;
        }
        refreshPortrait();
        reviewedDownload = downloadKey(previewItem());
      }, canSavePortrait ? deletePortrait : undefined) : null;
      portraitChoices.replaceChildren(...(thumbnails ? [thumbnails.node, portraitInfo] : []));
      refreshPortrait();
    };
    const deletePortrait = async item => {
      try {
        if (item === portraitDraft) clearPortraitDraft();
        else if (!await Room.deletePortraitUpload(existing?.id || createdCompanion?.id, item)) return;
        if (portraitClosed) return;
        if (selected === item.id) {
          // Nothing is chosen any more: show what the companion uses now.
          portraitEdited = false;
          selection = undefined;
          selected = gallery.current;
        }
        drawPortraitOptions();
      } catch (error) {
        toast(tr(error.message));
      }
    };
    const uploadPortraitBtn = textAction(tr('上传立绘图片…'), () => portraitUploadInput.click());
    uploadPortraitBtn.hidden = !canSavePortrait;
    portraitUploadInput.onchange = async e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      if (file.size > 24 * 1024 * 1024) return toast(tr('立绘图片超过 24 MB 上限'));
      const src = URL.createObjectURL(file);
      const image = new Image();
      portraitDecoding = uploadPortraitBtn.disabled = true;
      image.src = src;
      try {
        await image.decode();
        if (portraitClosed) return;
        clearPortraitDraft();
        portraitDraft = { id: 'draft', src, file, name: tr('自定义立绘') };
        selection = selected = portraitDraft.id;
        portraitEdited = true;
        drawPortraitOptions();
      } catch {
        if (!portraitClosed) toast(tr('读取立绘图片失败'));
      } finally {
        if (portraitDraft?.src !== src) URL.revokeObjectURL(src);
        portraitDecoding = uploadPortraitBtn.disabled = false;
      }
    };
    drawPortraitOptions();
    const syncPortraitOptions = () => {
      const snapshot = Room.worldMeta?.portraitGalleries?.[existing?.id || createdCompanion?.id];
      if (portraitClosed || !snapshot || gallery === snapshot) return;
      const before = previewItem();
      gallery = snapshot;
      if (!portraitEdited) selected = gallery.current;
      else if (selection === null) selected = gallery.recommended;
      const after = previewItem();
      if (downloadKey(before) !== downloadKey(after)) reviewedDownload = undefined;
      if (before?.packageId && before.src && !after?.src && before.id === after?.id) {
        portraitDownloads.suppressPreview(before.packageId);
      }
      drawPortraitOptions();
    };

    // An explicitly supplied metadata snapshot is authoritative. Only a live cache can be
    // waiting for its first load or missing a newly created companion.
    if (!worldMeta || (worldMeta === Room.worldMeta && (!worldMeta.loaded || (existing?.id && gallery === emptyGallery)))) {
      loadWorldCompanionMeta().then(meta => {
        if (portraitClosed) return;
        if (Array.isArray(meta.companionAvatars) && !avatarChoices?.length) {
          avatarChoices = meta.companionAvatars;
          renderAvatarOptions();
        }
        gallery = meta.portraitGalleries?.[existing?.id] || gallery;
        if (!portraitEdited) selected = gallery.current;
        else if (selection === null) selected = gallery.recommended;
        drawPortraitOptions();
      });
    }

    const leave = shell => {
      if (shell?.className === 'room-dialog-shell' && !isCurrentDialog(shell)) return;
      back ? back() : closeDialog(shell);
    };

    const remove =
      existing && !isCustomMode
        ? el('button', {
            type: 'button',
            class: 'secondary-button wf-footer-left',
            text: tr('移除伙伴'),
            onclick: () => confirmDeleteCompanion(templateComp || existing, {
              back: () => openCompanionConfig(templateComp || existing, {
                back, worldMeta, defaultProvider, liveHarness, initialTab: 'knowledge'
              }),
              done: leave
            })
          })
        : null;

    const exportStatus = el('p', { class: 'companion-export-status', role: 'status' });
    const exportBtn =
      existing?.id && !isCustomMode
        ? el('button', {
            type: 'button',
            class: 'secondary-button',
            text: tr('导出伙伴包'),
            title: tr('导出为单个可分享文件（含自定义头像和立绘）'),
            onclick: () => exportCompanionPack({ id: existing.id, name: name.value || existing.name }, exportBtn, exportStatus)
          })
        : null;

    const avatarField = field(
      tr('头像'), el('div', { class: 'companion-avatar-controls' }, [avatarLibrary, avatarUploadInput]),
      tr('支持 PNG / JPG / WebP / GIF 图片头像'), uploadAvatarBtn
    );

    const bondTemplate = templateComp || existing;
    let originalPack = bondTemplate?.bondPack || null;
    const defaultBondPersonality = bondTemplate?.defaultBondPersonality || 'gentle';
    const originalLevelTwo = originalPack?.stages?.[2];
    let originalCall = originalLevelTwo?.callUser || '';
    const bondCall = el('input', { type: 'text', value: originalCall, maxlength: 20, placeholder: tr('留空则按性格随等级变化') });
    const personality = el('select', {}, Object.entries({
      gentle: '温柔', clingy: '软萌粘人', tsundere: '傲娇', energetic: '元气', cool: '高冷沉稳', chill: '随性'
    }).map(([value, text]) => el('option', { value, text: tr(text) })));
    let originalPersonality = originalPack?.personality || defaultBondPersonality;
    personality.value = originalPersonality;
    const bondDetails = el('details', { class: 'companion-bond-details' }, [
      el('summary', {}, [icon('star'), ' ' + tr('羁绊')]),
      field(tr('性格基底'), personality, tr('决定小星球里各等级的台词与称呼风格')),
      field(tr('对你的称呼（可选）'), bondCall, tr('好感到 Lv.2 后使用，此后各等级都按这个称呼'))
    ]);

    const lightChatSettings = !isCustomMode && globalThis.StarportWorldChatSettings?.picker({
      companion: templateComp || activeTarget, api, tr
    });
    const stopLightChatSync = lightChatSettings && existing?.id ? W.subscribe(() => {
      const latest = W.companion(existing.id);
      if (latest) lightChatSettings.sync(latest);
    }) : null;

    const tabs = [
      ['appearance', '基础与外观', [
        field(tr('名字'), name), avatarField,
        field(tr('2D 立绘'), el('div', { class: 'room-field-stack' }, [portraitChoices, portraitUploadInput]), '', uploadPortraitBtn)
      ]],
      ['gears', '档位与能力', [
        picker ? field(tr('厂商（渠道）'), picker.provider) : null,
        picker ? field(tr('模型'), picker.model, '', picker.refresh) : null,
        picker ? field(tr('思考强度'), picker.effort) : null,
        newGearName?.node,
        gears?.node,
        lightChatSettings ? field(tr('轻聊档位'), lightChatSettings.profile) : null,
        lightChatSettings ? field(tr('轻聊思考强度'), lightChatSettings.effort) : null,
        modes ? el('section', { class: 'companion-settings-permissions' }, [
          el('div', { class: 'companion-settings-permissions-head' }, [
            el('strong', { text: tr('工作方式与权限') }),
            permissionScope
          ]),
          modes.node,
          el('div', { class: 'companion-gear-connection' }, [
            quota?.button,
            picker ? null : fixedLinks
          ])
        ]) : null
      ]],
      ['persona', '性格与羁绊', [field(tr('性格'), persona), !isCustomMode ? bondDetails : null]],
      ['knowledge', '知识库与管理', [
        existing?.id && Knowledge ? field(tr('知识库'), Knowledge.editor('companion', existing.id), Knowledge.note('companion')) :
          el('p', { class: 'room-field-hint', text: tr('保存之后，可以在这里给它挂只读的资料文件夹。') }),
        el('div', { class: 'companion-settings-management' }, [exportBtn, remove, exportStatus])
      ]]
    ].filter(([key]) => !isCustomMode || key !== 'knowledge');
    const panels = [];
    const tabButtons = [];
    let activeTab = 0;
    function selectTab(index, focus = false) {
      activeTab = index;
      panels.forEach((panel, i) => { panel.hidden = i !== index; });
      tabButtons.forEach((button, i) => {
        button.setAttribute('aria-selected', String(i === index));
        button.tabIndex = i === index ? 0 : -1;
      });
      if (focus) tabButtons[index]?.focus();
    }
    for (const [key, label, content] of tabs) {
      const index = panels.length;
      const id = 'companion-settings-' + key;
      panels.push(el('section', { class: 'companion-settings-panel', role: 'tabpanel', id,
        'aria-labelledby': id + '-tab', tabindex: '0' }, content));
      tabButtons.push(el('button', { type: 'button', role: 'tab', id: id + '-tab', 'aria-controls': id,
        text: tr(label), onclick: () => selectTab(index) }));
    }
    const tablist = el('div', { class: 'companion-settings-tabs', role: 'tablist', 'aria-label': tr('角色设置'),
      onkeydown: event => {
        const last = tabs.length - 1;
        const target = {
          ArrowLeft: (activeTab + last) % tabs.length, ArrowRight: (activeTab + 1) % tabs.length,
          Home: 0, End: last
        }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        selectTab(target, true);
      }
    }, tabButtons);
    const appearanceTab = tabs.findIndex(([key]) => key === 'appearance');
    const showDownloadNotice = () => {
      selectTab(appearanceTab, true);
      if (downloadNotice?.getClientRects().length) {
        downloadNotice.scrollIntoView({ block: 'nearest' });
        reviewedDownload = downloadKey(previewItem());
      }
    };
    selectTab(Math.max(0, tabs.findIndex(([key]) => key === initialTab)));
    globalThis.requestAnimationFrame?.(() => { if (!portraitClosed) thumbnails?.select(selected, true); });
    const body = [el('div', { class: 'companion-settings-layout' }, [
      el('aside', { class: 'companion-settings-preview' }, [
        portraitPreviewBox,
        el('div', { class: 'companion-settings-identity' }, [avatarPreviewHost, previewName]),
        tuningStatus
      ]),
      el('div', { class: 'companion-settings-main' }, [tablist, ...panels])
    ])];

    let createdCompanion;
    const instance = showDialog({
      size: 'wide companion-settings-dialog sp-dialog sp-dialog-standard',
      onclose: () => {
        portraitClosed = true;
        globalThis.window?.removeEventListener?.('starport-portrait-gallery-changed', syncPortraitOptions);
        largePortrait.reset();
        clearPortraitDraft();
        stopLightChatSync?.();
      },
      showSubmitError: true,
      eyebrow:
        customEyebrow ||
        (activeTarget?.name || ''),
      focus: isNew ? name : initialTab === 'knowledge' ? remove : null,
      title: isNew ? tr('新建伙伴') : isCustomMode ? activeTarget?.name : tr('角色设置'),
      body,
      footer: [
        el('button', { type: 'button', class: 'secondary-button', text: tr('取消'), onclick: leave }),
        el('button', {
          type: 'submit',
          class: 'primary-button',
          text:
            customSaveLabel ||
            tr('保存伙伴')
        })
      ],
      onsubmit: async () => {
        const submittedPortrait = previewItem();
        const submittedSelection = selection;
        const pendingDownload = !isCustomMode && portraitEdited && submittedSelection && downloadKey(submittedPortrait);
        if (!name.value.trim()) {
          selectTab(0);
          name.focus();
          throw new Error(tr('请输入伙伴名字'));
        }
        const model = picker?.value();
        if (picker && !model.provider) throw new Error(tr('请选择厂商工具'));

        if (picker) {
          try { requireModel(model); }
          catch (error) { selectTab(1); throw error; }
        }
        if (portraitDecoding) throw new Error(tr('正在读取立绘图片，请稍候'));
        if (pendingDownload && (reviewedDownload !== pendingDownload || activeTab !== appearanceTab ||
            !downloadNotice?.getClientRects().length)) {
          showDownloadNotice();
          throw new Error(tr('此立绘已不在本机，请核对下载提示后重新保存。'));
        }
        const upload = submittedSelection === 'draft' ? await readPortraitDraft() : undefined;
        const savedAvatarFallback = activeTarget?.avatar || fallbackAvatarChar();

        if (isCustomMode) {
          await onSaveCustom({
            name: name.value.trim(),
            avatar: savedAvatarFallback,
            avatarImage: currentAvatarImage || '',
            role: '',
            persona: persona.value.trim(),
            bondPack: originalPack,
            provider: model.provider,
            model: model.model,
            effort: model.effort,
            service: model.service,
            access: activeTarget?.access || 'workspace',
            options: modes.value(),
            portrait: upload
              ? (await api('/world/portrait', 'POST', upload)).portrait.filename
              : portraitEdited ? submittedPortrait?.file || '' : activeTarget.portrait || '',
            ...(activeTarget.vrm !== undefined ? { vrm: activeTarget.vrm } : {}),
            ...(activeTarget.behavior !== undefined ? { behavior: activeTarget.behavior } : {}),
            ...(activeTarget.gearId && ['provider', 'model', 'effort', 'service'].every(key =>
              (activeTarget[key] || '') === (model[key] || '')) ? {
                gearId: activeTarget.gearId, gearProvider: activeTarget.gearProvider,
                gears: activeTarget.gears, gearVersion: activeTarget.gearVersion
              } : {})
          });
          leave(instance.shell);
          return;
        }

        const nextIdentity = {
          name: name.value.trim(), persona: persona.value.trim(), avatarImage: currentAvatarImage || ''
        };
        const payload = isNew ? {
          ...nextIdentity, avatar: savedAvatarFallback, role: '', ...model, gearVersion: 2,
          gears: [{ id: newGearId(), name: naming.read(), ...model }],
          options: modes.value()
        } : Object.fromEntries(Object.entries(nextIdentity).filter(([key, value]) => value !== (templateComp[key] || '')));
        Object.assign(payload, lightChatSettings?.changes());
        const gearChanges = gears?.changes();
        const touchesCrossProvider = !!(gearChanges && (
          (gearChanges.gears[0]?.provider || templateComp.provider) !== templateComp.provider ||
          gearChanges.gears.some(gear => {
            if ((gear.provider || templateComp.provider) === templateComp.provider) return false;
            const oldGear = (templateComp.gears || []).find(item => item.id === gear.id);
            return !oldGear || ['provider', 'model', 'effort', 'service'].some(key => (oldGear[key] || '') !== (gear[key] || ''));
          })
        ));
        if (isNew || gearChanges) requireGearSupport(W.data, { equal: true, crossProvider: touchesCrossProvider });
        if (gearChanges) Object.assign(payload, gearChanges, {
          expectedGears: gearChanges.expectedGears, expectedProvider: templateComp.provider
        });
        if (!isNew && JSON.stringify(modes.value()) !== JSON.stringify(initialOptions)) {
          Object.assign(payload, { options: modes.value(), expectedProvider: templateComp.provider,
            expectedOptions: templateComp.rawOptions || templateComp.options || {} });
        }
        const callUser = bondCall.value.trim();
        if (callUser !== originalCall || personality.value !== originalPersonality) {
          payload.bondPack = editBondPack(originalPack, callUser, personality.value, defaultBondPersonality);
        }
        let savedComp;
        if (isNew && !createdCompanion) {
          savedComp = createdCompanion = await W.call('/companions', 'POST', payload);
        } else if (isNew) {
          payload.gears[0].id = createdCompanion.gears[0].id;
          savedComp = createdCompanion = await W.call('/companions/' + createdCompanion.id, 'PATCH', payload);
        } else if (Object.keys(payload).length) {
          savedComp = await W.call('/companions/' + existing.id, 'PATCH', payload);
        } else {
          savedComp = W.companion?.(existing.id) || templateComp;
        }

        if (!savedComp?.id || ['provider', 'model', 'effort', 'service', 'name', 'worldChatProfileId', 'worldChatEffort'].some(key =>
          Object.hasOwn(payload, key) && (savedComp[key] || '') !== (payload[key] || ''))) {
          throw new Error(tr('后台未确认保存伙伴设置'));
        }

        if (payload.gears) verifyGearList(savedComp, payload.gears);
        if (!isNew) {
          for (const key of Object.keys(nextIdentity)) if (Object.hasOwn(payload, key)) templateComp[key] = savedComp[key];
          if (gearChanges) {
            gears.saved(savedComp.gears);
            templateComp.gears = savedComp.gears;
            templateComp.provider = savedComp.provider;
          }
          if (payload.options) {
            templateComp.options = savedComp.options;
            templateComp.rawOptions = savedComp.rawOptions;
            initialOptions = payload.options;
          }
          if (Object.hasOwn(payload, 'bondPack')) {
            originalPack = savedComp.bondPack;
            originalCall = callUser;
            originalPersonality = personality.value;
          }
          if (gearChanges || ['worldChatProfileId', 'worldChatEffort'].some(key => Object.hasOwn(payload, key))) {
            lightChatSettings?.saved(savedComp);
          }
        }
        if (typeof api === 'function' && (isNew || Object.keys(payload).length)) {
          const syncRes = await api('/world/companion-sync', 'POST', { companionId: savedComp.id }).catch(() => null);
          if (syncRes) Room.applyWorldMetaPayload?.(syncRes);
          notifyWorldRosterChanged('default');
        }

        if (gearChanges || payload.options) await Room.refreshSavedGlobalCompanion?.(savedComp.id);
        if (portraitEdited) {
          try {
            await Room.savePortraitSelection(savedComp.id, upload ? null : submittedSelection, upload, submittedPortrait,
              pendingDownload ? submittedPortrait.sha256 : undefined);
          } catch (error) {
            syncPortraitOptions();
            if (error.status === 409 && downloadKey(previewItem())) showDownloadNotice();
            throw new Error(tr(error.message));
          }
          portraitEdited = false;
        }
        Room.scheduleRender?.();
        toast(tr(isNew ? '已新建伙伴「{name}」' : '已保存伙伴「{name}」', { name: savedComp.name }));
        leave(instance.shell);
        if (isNew) await onCreated?.(savedComp);
      }
    });
    globalThis.window?.addEventListener?.('starport-portrait-gallery-changed', syncPortraitOptions);
  }

  // Standalone Global Companion Templates Manager (bottom-left「伙伴」)
  async function openCompanionTemplatesManager({ expectedShell, focusCompanionId, focusDone } = {}) {
    const meta = await loadWorldCompanionMeta();
    if (expectedShell && !isCurrentDialog(expectedShell)) return;
    const list = W.companions();
    const importError = el('p', { class: 'room-dialog-submit-error', role: 'alert', hidden: true });
    const exportStatus = el('p', { class: 'companion-export-status', role: 'status' });
    const importInput = el('input', {
      type: 'file',
      accept: '.json,application/json',
      hidden: true
    });
    importInput.onchange = async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      importError.hidden = true;
      try {
        const parsed = JSON.parse(await file.text());
        const items = parsed?.format === 'starport-companion-pack' && Array.isArray(parsed.items) ? parsed.items : [parsed];
        const expected = items.map(item => (item?.template || item)?.gears);
        if (expected.some(gears => gears !== undefined && !Array.isArray(gears))) {
          throw new Error(tr('常用档必须为数组'));
        }
        if (expected.some(Array.isArray)) requireGearSupport(W.data);
        const res = await api('/templates/companions/import', 'POST', parsed);
        expected.forEach((gears, index) => {
          if (Array.isArray(gears)) verifyGearList(res?.imported?.[index], gears);
        });
        await W.load();
        await Room.refreshWorldMeta?.();
        Room.scheduleRender?.();
        const count = res?.imported?.length || 1;
        toast(tr('已导入 {count} 位伙伴', { count }));
        openCompanionTemplatesManager({ expectedShell: instance.shell });
      } catch (err) {
        importError.textContent = err.message || tr('导入伙伴包失败');
        importError.hidden = false;
        e.target.value = '';
      }
    };

    const rowsEl = el('ul', { class: 'room-roster-manage companion-manager-list' });
    let rowFocus;
    for (const c of list) {
      const editBtn = el('button', {
        type: 'button',
        class: 'secondary-button small-action',
        text: tr('角色设置'),
        onclick: () =>
          openCompanionConfig(c, {
            back: openCompanionTemplatesManager,
            worldMeta: meta
          })
      });

      const gearBtn = el('button', {
        type: 'button', class: 'secondary-button small-action', text: tr('档位'),
        onclick: () => openCompanionConfig(c, {
          back: openCompanionTemplatesManager, worldMeta: meta, initialTab: 'gears'
        })
      });

      const moreBtn = iconButton('more', tr('{name}的更多操作', { name: c.name }), () => menu(moreBtn, [
        { label: tr('导出伙伴包'), action: () => exportCompanionPack(c, moreBtn, exportStatus) },
        '-',
        { label: tr('移除伙伴'), danger: true, action: () => confirmDeleteCompanion(c, {
          back: expectedShell => openCompanionTemplatesManager({ expectedShell, focusCompanionId: c.id }),
          done: expectedShell => openCompanionTemplatesManager({ expectedShell, focusDone: true })
        }) }
      ], 'companion-manager-menu'), 'companion-manager-more');
      moreBtn.setAttribute('aria-haspopup', 'menu');
      moreBtn.setAttribute('aria-expanded', 'false');
      moreBtn.onkeydown = event => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        moreBtn.click();
      };
      if (c.id === focusCompanionId) rowFocus = moreBtn;

      rowsEl.append(
        el('li', { class: 'companion-manager-row' }, [
          previewableAvatar(c),
          el('div', { class: 'room-member-text companion-manager-info' }, [
            el('div', { class: 'companion-manager-title-line' }, [
              el('span', { class: 'room-member-name', text: c.name })
            ]),
            el('span', { class: 'room-member-role', text: [modelLine(c), c.gears?.length ? tr('{count} 档', { count: c.gears.length }) : ''].filter(Boolean).join(' · ') })
          ]),
          el('div', { class: 'companion-manager-actions' }, [editBtn, gearBtn, moreBtn])
        ])
      );
    }

    const toolbar = el('div', { class: 'template-toolbar-row' }, [
      el('div', { class: 'template-toolbar-actions' }, [
        textAction(tr('导入伙伴包…'), () => importInput.click()),
        textAction(tr('导出全部伙伴包'), async () => {
          try {
            const pack = await api('/templates/companions/export');
            Room.downloadTemplateJson?.(`starport-companions-${new Date().toISOString().slice(0, 10)}.json`, pack);
            toast(tr('已导出全部伙伴包'));
          } catch (err) {
            toast(err.message);
          }
        }),
        importInput
      ])
    ]);

    const seedDefaultsBtn = el('button', {
      type: 'button',
      class: 'secondary-button wf-footer-left',
      text: tr('补齐默认伙伴'),
      title: tr('补齐缺失的默认伙伴'),
      onclick: async () => {
        try {
          await api('/world/companions/seed', 'POST', {});
          await W.load();
          notifyWorldRosterChanged('default');
          toast(tr('已补齐默认伙伴'));
          openCompanionTemplatesManager();
        } catch (err) {
          toast(err.message);
        }
      }
    });

    const doneBtn = el('button', { type: 'button', class: 'primary-button', text: tr('完成'), onclick: closeDialog });
    const instance = showDialog({
      size: 'wide companion-manager-dialog sp-dialog sp-dialog-standard',
      title: tr('伙伴名册'),
      focus: focusDone ? doneBtn : rowFocus,
      onclose: closeMenu,
      body: [
        toolbar,
        importError,
        list.length
          ? rowsEl
          : el('p', { class: 'room-desk-empty', text: tr('名册里还没有伙伴。') })
      ],
      footer: [
        exportStatus,
        seedDefaultsBtn,
        el('button', {
          type: 'button',
          class: 'secondary-button',
          text: tr('＋ 新建伙伴'),
          onclick: () => openCompanionConfig(null, { back: openCompanionTemplatesManager, worldMeta: meta })
        }),
        doneBtn
      ]
    });
  }

  Object.assign(Room, {
    openCompanion,
    openCompanionConfig,
    openGearDialog,
    openCompanionTemplatesManager,
    openCompanionManager: openCompanionTemplatesManager,
    openAvatarLightbox,
    previewableAvatar
  });
})();
