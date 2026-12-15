'use strict';

// This copy ships with the versioned settings editor in the main shell.
Object.assign(globalThis.StarportI18n.english, {
  "新会话怎么接上旧对话": "How a new session picks up the conversation",
  "原会话续聊由原工具管理上下文。换厂商或新开会话时，由星港打包历史。": "The native tool manages context when resuming. Starport packs history when switching providers or starting a new session.",
  "未直接附带的原文保存在本地。有历史读取工具时可按需回查，成功归档时也可以从工作目录的 .starport/history 文件读取。": "Omitted messages stay saved locally. Tools with history access can look them up, and archived history is also readable under .starport/history in the working folder.",
  "交接包里有什么": "What goes into the handoff",
  "先放入本轮请求，再分配下面的剩余预算。比例表示各项上限，未用的空间可留给最近原文。": "Your current request comes first. These shares are upper limits for the remaining budget, and unused space can go to recent messages.",
  "历史交接预算": "History handoff budget",
  "60k 表示最多约 6 万估算 token，实际带多少取决于内容和工具限制。选预设会替换各工具的微调值，保存后生效。": "60k means up to about 60,000 estimated tokens. How much fits depends on the content and tool limits. Choosing a preset replaces per-tool adjustments once saved.",
  "当前档位 · {name}": "Current preset · {name}",
  "待保存档位 · {name}": "Unsaved preset · {name}",
  "交接预算预设": "Handoff budget presets",
  "精简": "Lean",
  "换人接手后想快点收到回复时用。少带近期原文，减轻首轮输入。": "For a quicker first reply after a handoff. Sends fewer recent messages to keep the first turn lighter.",
  "均衡": "Balanced",
  "平常接着做任务时用。兼顾首轮输入量和近期细节。": "For picking up routine work. Balances first-turn input with recent detail.",
  "多带原文": "More history",
  "常要核对刚讨论过的细节时用。多带近期原文，减少回查。": "When you often revisit details you just discussed. Includes more recent messages to reduce lookups.",
  "云端 {cloud}k · Ollama {local}k": "Cloud {cloud}k · Ollama {local}k",
  "按工具微调（高级）": "Adjust by tool (advanced)",
  "预算以千估算 token 计。一个汉字约算 1 token，四个 ASCII 字符约算 1 token。实际能带多少还取决于本轮请求、交接说明和传输限制。": "Budgets are in thousands of estimated tokens. One Chinese character or four ASCII characters count as roughly one token. Your request, handoff instructions, and transport limits also affect how much history fits.",
  "输入框限制每条消息最多 {chars} 字符。星港打包历史时使用本页的预算和接收工具的传输限制。": "The composer accepts up to {chars} characters per message. When Starport packs history, it applies this page’s budget and the receiving tool’s transport limits.",
  "当前后台也对交接包应用 {chars} 字符的限制。英文和代码较多时，可能先碰到字符上限。": "This backend also caps handoffs at {chars} characters. Messages heavy in English or code may hit that limit first.",
  "工具陆续接入时，星港为它们分别设了默认预算，因此旧版有 100 和 60。现在云端工具在同一档位使用同一预算。已保存的值可继续使用。": "Starport set different defaults as tools were added, which is where 100k and 60k came from. Cloud tools now share the same budget within each preset. You can keep your saved values.",
  "{provider} 的传输上限是 {bytes} 个 UTF-8 字节。": "{provider} has a transport limit of {bytes} UTF-8 bytes.",
  "同样是 6 万估算 token，常见汉字约占 18 万字节，纯 ASCII 英文约占 24 万字节。本轮请求和交接说明也占空间。": "At 60,000 estimated tokens, common Chinese characters take about 180,000 bytes, while plain ASCII English takes about 240,000 bytes. The current request and handoff instructions also take space.",
  "可填范围为 {min}–{max} 千估算 token。": "Allowed range: {min}–{max}k estimated tokens.",
  "预算约合 {han} 万汉字，范围 {min}–{max} 千 token。": "About {han} × 10,000 Chinese characters. Range: {min}–{max}k tokens.",
  "当前预算为 {value} 千 token，输入框显示传输限制下的可调上限。保存其他设置时会保留原值。": "Your current budget is {value}k tokens. The field shows the transport-limited maximum. Saving other settings preserves the current budget.",
  "Ollama 每轮重发历史，因此预算较小，实际发送量也受模型窗口限制。": "Ollama resends history every turn. It uses smaller budgets, and the model window also limits how much is sent.",
  "{name}（默认）": "{name} (default)",
  "状态卡": "State card",
  "用户原话": "User quotes",
  "相关分段": "Relevant segments",
  "检索片段": "Retrieved excerpts",
  "最近原文": "Recent messages",
  "仅显示已安装或连接的工具": "Show installed or connected tools only",
  "显示所有工具": "Show all tools",
  "暂无已安装或已连接的工具。": "No tools installed or connected yet.",
  "请将各工具的预算填在标注范围内。": "Enter a budget within the shown range for each tool.",
  "目标、决定与待办": "Goals, decisions, and open tasks",
  "关键要求的原文摘录": "Exact excerpts of key requests",
  "与当前任务有关的旧对话摘要": "Summaries relevant to the current task",
  "按需补入相关旧资料": "Relevant older material, when available",
  "用剩余空间尽量带上最近消息": "As many recent messages as the remaining space allows",
  "剩余空间": "Remaining space",
  "最多 {share}%": "Up to {share}%",
  "空闲时生成分段摘要和状态卡，让新会话更容易接手。整理在独立的只读临时会话中进行，会单独记录模型用量。": "While idle, Starport creates segment summaries and a state card to help new sessions pick up the work. Maintenance runs in a temporary read-only session, and its usage is tracked separately.",
  "跟随当前对话的伙伴": "Use the current conversation’s companion",
  "指定专用模型": "Choose dedicated models",
  "初始设置。直接使用当前对话的伙伴，保持模型默认思考强度。": "Initial setting. Uses the current companion at its default reasoning effort.",
  "可选 1–3 个模型，例如更快或更省额度的模型。按顺位尝试，失败时顺延。": "Choose 1–3 models—for example, faster or lower-usage ones. If one fails, Starport tries the next.",
  "清空已选": "Clear selections",
  "使用当前对话的伙伴，保持模型默认思考强度。可随时选「指定专用模型」改用其他模型。": "Using the current companion at its default reasoning effort. Select “Choose dedicated models” to switch at any time.",
  "按顺位尝试，失败时顺延。要改回当前对话的伙伴，可选上方的「跟随当前对话的伙伴」。": "Models are tried in order, falling back if one fails. To switch back, select “Use the current conversation’s companion” above.",
  "请至少选一个模型后再保存。": "Choose at least one model before saving.",
  "当前未选任何模型，保存后将切回「跟随当前对话的伙伴」。": "No models selected. Saving will switch back to “Use the current conversation’s companion”.",
  "正在加载上下文设置…": "Loading context settings…",
  "调整设置": "Adjust settings",
  "原理 / 调整交接预算": "How it works / adjust handoff budget",
});

globalThis.StarportContextSettings = (() => {
  const { el, field, modelPicker, textAction, PROVIDER_LABELS } = globalThis.StarportUI;
  const mount = document.getElementById('context-settings-content');
  const footer = document.getElementById('context-settings-actions');
  const save = document.getElementById('context-settings-save');
  const status = document.getElementById('context-settings-status');
  const note = (key, values) => el('p', { class: 'context-settings-note', text: t(key, values) });
  const title = key => el('h3', { text: t(key) });
  const format = value => value.toLocaleString(i18n.locale, { maximumFractionDigits: 2 });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const unavailable = error => error.status === 404 || /没有这个接口|\(404\)/.test(error.message);
  let loading, saving, form;
  let revision = 0;

  function showActions(show) {
    footer.hidden = !show;
  }

  function render(settings) {
    const supportedPresets = settings.presets != null;
    const presets = [
      ['lean', '精简', '换人接手后想快点收到回复时用。少带近期原文，减轻首轮输入。', { cloud: 30, ollama: 8 }],
      ['balanced', '均衡', '平常接着做任务时用。兼顾首轮输入量和近期细节。', { cloud: 60, ollama: 8 }],
      ['rich', '多带原文', '常要核对刚讨论过的细节时用。多带近期原文，减少回查。', { cloud: 90, ollama: 16 }]
    ];
    const ids = Object.keys(settings.defaults.budgets);
    const drafts = { ...settings.budgets };
    const inputCap = settings.maxInputChars ?? 100000;
    const min = settings.minBudget ?? 8;
    const maxFor = id => {
      const max = settings.maxBudgets?.[id] ?? 1000;
      if (supportedPresets) return max;
      const legacyCap = Math.min(inputCap, (settings.byteCaps?.[id] ?? Infinity) / 3);
      return Math.max(min, Math.min(max, Math.floor(legacyCap / 1000)));
    };
    const budgetInputs = new Map();
    let showAll = false;
    let chosenPreset = null;
    const presetBudget = (preset, provider) => settings.presets?.[preset]?.[provider] ??
      presets.find(entry => entry[0] === preset)[3][provider === 'ollama' ? 'ollama' : 'cloud'];

    const enabled = el('select', {}, [
      el('option', { value: 'on', text: t('开') }),
      el('option', { value: 'off', text: t('关') })
    ]);
    enabled.value = settings.enabled ? 'on' : 'off';

    function drawSummarizers(rows) {
      return [0, 1, 2].map(i => {
        const rank = t(['第一选', '第二选', '第三选'][i]);
        const picker = modelPicker(rows[i] || { provider: '', model: '', effort: '' }, { allowNone: true });
        return { picker, row: el('div', { class: 'wf-planner', role: 'group', 'aria-label': rank }, [
          el('span', { class: 'wf-planner-rank', text: rank }), picker.provider, picker.model, picker.effort
        ]) };
      });
    }
    const pickerBox = el('div', { class: 'wf-planners' });
    let pickers;
    function setSummarizers(rows) {
      pickers = drawSummarizers(rows);
      pickerBox.replaceChildren(...pickers.map(({ row }) => row));
    }
    setSummarizers(settings.summarizers);
    const modelFields = rows => rows.map(row => row?.provider
      ? { provider: row.provider, model: row.model ?? '', effort: row.effort ?? '' } : null);
    const draftRows = () => modelFields(pickers.map(({ picker }) => picker.value()));
    const hasSavedModels = () => settings.summarizers.some(row => row?.provider);
    let mode = hasSavedModels() ? 'custom' : 'main';
    const modelHint = el('p', { class: 'context-settings-note', role: 'status' });
    const clear = textAction(t('清空已选'), () => {
      setSummarizers([]);
      changed();
      pickers[0].picker.provider.focus();
    });
    const modelChoices = [
      ['main', '跟随当前对话的伙伴', '初始设置。直接使用当前对话的伙伴，保持模型默认思考强度。'],
      ['custom', '指定专用模型', '可选 1–3 个模型，例如更快或更省额度的模型。按顺位尝试，失败时顺延。']
    ];
    const modeButtons = modelChoices.map(([value, label, description]) => el('button', {
      type: 'button', class: 'settings-model-mode', 'data-model-mode': value,
      onclick: () => { mode = value; changed(); }
    }, [el('strong', { text: t(label) }), el('span', { text: t(description) })]));
    const changes = () => {
      const result = {};
      const budgets = {};
      const selected = chosenPreset || settings.preset;
      if (supportedPresets && chosenPreset && chosenPreset !== settings.preset) result.preset = chosenPreset;
      for (const id of ids) {
        const base = supportedPresets ? presetBudget(selected, id) : null;
        if (supportedPresets && chosenPreset) {
          if (drafts[id] !== base) budgets[id] = drafts[id];
          else if (Object.hasOwn(settings.overrides, id)) budgets[id] = null;
        } else if (drafts[id] !== settings.budgets[id]) {
          budgets[id] = drafts[id] === base ? null : drafts[id];
        }
      }
      const models = mode === 'custom' ? draftRows().filter(Boolean) : [];
      if (Object.keys(budgets).length) result.budgets = budgets;
      if ((enabled.value === 'on') !== settings.enabled) result.enabled = enabled.value === 'on';
      if (!same(models, modelFields(settings.summarizers).filter(Boolean))) result.summarizers = models;
      return result;
    };

    const current = el('p', { class: 'context-preset-current', 'aria-live': 'polite' });
    const presetButtons = presets.map(([id, name, info]) => {
      const budgets = Object.fromEntries(ids.map(key => [key, presetBudget(id, key)]));
      const isDefault = id === (settings.defaults.preset ?? 'balanced');
      return { name, budgets, button: el('button', { type: 'button', class: 'context-preset', 'aria-pressed': 'false',
        onclick: () => {
          chosenPreset = id;
          for (const key of ids) drafts[key] = budgets[key];
          for (const key of budgetInputs.keys()) updateInput(key);
          changed();
        }
      }, [
        el('strong', { text: isDefault ? t('{name}（默认）', { name: t(name) }) : t(name) }),
        note(info),
        el('small', { text: t('云端 {cloud}k · Ollama {local}k', {
          cloud: format(presetBudget(id, 'codex')), local: format(presetBudget(id, 'ollama'))
        }) })
      ]) };
    });

    function budgetHint(value, max) {
      const range = { min: format(min), max: format(max) };
      return supportedPresets
        ? t('可填范围为 {min}–{max} 千估算 token。', range)
        : t('预算约合 {han} 万汉字，范围 {min}–{max} 千 token。', { ...range, han: format(value / 10) });
    }

    function updateInput(id) {
      const { input, hint } = budgetInputs.get(id);
      const value = drafts[id] ?? settings.defaults.budgets[id];
      const max = maxFor(id);
      input.value = String(supportedPresets ? value : Math.min(value, max));
      hint.textContent = !supportedPresets && value > max
        ? t('当前预算为 {value} 千 token，输入框显示传输限制下的可调上限。保存其他设置时会保留原值。', { value: format(value) })
        : budgetHint(Number(input.value), max);
    }

    const grid = el('div', { class: 'context-budget-grid', id: 'context-budget-grid' });
    const toggle = textAction(t('显示所有工具'), () => {
      showAll = !showAll;
      toggle.textContent = t(showAll ? '仅显示已安装或连接的工具' : '显示所有工具');
      toggle.setAttribute('aria-expanded', String(showAll));
      drawBudgets();
      changed();
    });
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', grid.id);
    const empty = note('暂无已安装或已连接的工具。');
    function drawBudgets() {
      const installed = new Set((state.providers || []).filter(p => p.installed || p.loggedIn).map(p => p.id));
      budgetInputs.clear();
      grid.replaceChildren(...ids.filter(id => showAll || installed.has(id)).map(id => {
        const label = PROVIDER_LABELS[id] ?? id;
        const hint = el('small', { id: 'context-budget-hint-' + id });
        const input = el('input', {
          type: 'number', min, max: maxFor(id), step: 1, required: true, 'data-context-budget': id,
          'aria-describedby': hint.id, 'aria-label': t('{provider}（千 token）', { provider: label })
        });
        budgetInputs.set(id, { input, hint });
        updateInput(id);
        input.oninput = () => {
          if (input.validity.valid) {
            drafts[id] = input.valueAsNumber;
            hint.textContent = budgetHint(input.valueAsNumber, maxFor(id));
          }
        };
        const row = field(label, input);
        row.append(hint);
        return row;
      }));
      empty.hidden = budgetInputs.size > 0;
    }
    drawBudgets();

    function changed() {
      const custom = mode === 'custom';
      const hasModels = pickers.some(({ picker }) => picker.provider.value);
      const needsModel = custom && !hasModels && !hasSavedModels();
      for (const [index, button] of modeButtons.entries()) {
        button.setAttribute('aria-pressed', String(modelChoices[index][0] === mode));
      }
      pickerBox.hidden = !custom;
      clear.hidden = !custom || !hasModels;
      modelHint.textContent = t(!custom
        ? '使用当前对话的伙伴，保持模型默认思考强度。可随时选「指定专用模型」改用其他模型。'
        : hasModels
          ? '按顺位尝试，失败时顺延。要改回当前对话的伙伴，可选上方的「跟随当前对话的伙伴」。'
          : needsModel
            ? '请至少选一个模型后再保存。'
            : '当前未选任何模型，保存后将切回「跟随当前对话的伙伴」。');
      const selected = presetButtons.find(({ budgets }) => ids.every(id => drafts[id] === budgets[id]));
      for (const preset of presetButtons) preset.button.setAttribute('aria-pressed', String(preset === selected));
      const valid = [...budgetInputs.values()].every(({ input }) => input.validity.valid);
      const dirty = Object.keys(changes()).length > 0;
      toggle.disabled = !valid;
      current.textContent = t(dirty ? '待保存档位 · {name}' : '当前档位 · {name}', { name: t(selected?.name || '自定义') });
      if (!valid) current.textContent = t('请将各工具的预算填在标注范围内。');
      save.disabled = !valid || !dirty || needsModel || !!saving;
      status.textContent = '';
    }

    const segments = [
      ['状态卡', 15, '目标、决定与待办'],
      ['用户原话', 20, '关键要求的原文摘录'],
      ['相关分段', 25, '与当前任务有关的旧对话摘要'],
      ['检索片段', 15, '按需补入相关旧资料'],
      ['最近原文', 25, '用剩余空间尽量带上最近消息']
    ];
    const bar = el('div', { class: 'context-composition-bar', 'aria-hidden': 'true' }, segments.map(([, share]) => {
      const segment = el('span');
      segment.style.flexGrow = share;
      return segment;
    }));
    const composition = el('details', { class: 'context-settings-details' }, [
      el('summary', { text: t('交接包里有什么') }),
      note('先放入本轮请求，再分配下面的剩余预算。比例表示各项上限，未用的空间可留给最近原文。'),
      el('dl', { class: 'context-composition-legend' }, segments.flatMap(([name, share, description], index) => [
        el('dt', { 'data-segment': index, text: t(name) }),
        el('dd', { text: t(description) + ' · ' + (index === 4 ? t('剩余空间') : t('最多 {share}%', { share })) })
      ])),
      note('未直接附带的原文保存在本地。有历史读取工具时可按需回查，成功归档时也可以从工作目录的 .starport/history 文件读取。')
    ]);

    const advanced = el('details', { class: 'context-settings-details' }, [
      el('summary', { text: t('按工具微调（高级）') }),
      note('预算以千估算 token 计。一个汉字约算 1 token，四个 ASCII 字符约算 1 token。实际能带多少还取决于本轮请求、交接说明和传输限制。'),
      note('工具陆续接入时，星港为它们分别设了默认预算，因此旧版有 100 和 60。现在云端工具在同一档位使用同一预算。已保存的值可继续使用。'),
      supportedPresets
        ? note('输入框限制每条消息最多 {chars} 字符。星港打包历史时使用本页的预算和接收工具的传输限制。', { chars: format(inputCap) })
        : note('当前后台也对交接包应用 {chars} 字符的限制。英文和代码较多时，可能先碰到字符上限。', { chars: format(inputCap) }),
      ...Object.entries(settings.byteCaps || {}).map(([id, bytes]) => note(
        '{provider} 的传输上限是 {bytes} 个 UTF-8 字节。',
        { provider: PROVIDER_LABELS[id] ?? id, bytes: format(bytes) })),
      ...(settings.byteCaps?.antigravity ? [
        note('同样是 6 万估算 token，常见汉字约占 18 万字节，纯 ASCII 英文约占 24 万字节。本轮请求和交接说明也占空间。')
      ] : []),
      toggle, empty, grid
    ]);

    form = el('form', { id: 'context-settings-form', class: 'context-settings-form' }, [
      el('section', { class: 'context-settings-intro' }, [
        title('新会话怎么接上旧对话'),
        note('原会话续聊由原工具管理上下文。换厂商或新开会话时，由星港打包历史。')
      ]),
      el('div', { class: 'context-settings-composition' }, [bar, composition]),
      el('section', { class: 'context-settings-section' }, [
        title('历史交接预算'),
        note('60k 表示最多约 6 万估算 token，实际带多少取决于内容和工具限制。选预设会替换各工具的微调值，保存后生效。'),
        note('Ollama 每轮重发历史，因此预算较小，实际发送量也受模型窗口限制。'),
        current,
        el('div', { class: 'context-preset-grid', role: 'group', 'aria-label': t('交接预算预设') }, presetButtons.map(preset => preset.button)),
        advanced
      ]),
      el('section', { class: 'context-settings-section' }, [
        title('后台整理'),
        note('空闲时生成分段摘要和状态卡，让新会话更容易接手。整理在独立的只读临时会话中进行，会单独记录模型用量。'),
        field(t('空闲时后台整理'), enabled),
        field(t('后台整理用的模型'), el('div', { class: 'settings-model-options' }, [
          el('div', { class: 'settings-model-modes', role: 'group', 'aria-label': t('后台整理用的模型') }, modeButtons),
          modelHint, pickerBox
        ]), '', clear)
      ])
    ]);
    form.addEventListener('input', changed);
    form.addEventListener('change', changed);
    form.onsubmit = event => {
      event.preventDefault();
      if (save.disabled) return;
      const data = changes();
      if (mode === 'main' && settings.summarizers.length && !hasSavedModels()) data.summarizers = [];
      saving = api('/context/settings', 'PUT', data);
      const saveRevision = revision;
      const restoreFocus = document.activeElement === save;
      const controls = [...form.elements].filter(control => !control.disabled);
      controls.forEach(control => { control.disabled = true; });
      save.disabled = true;
      status.textContent = t('正在保存…');
      void saving.then(result => {
        if (saveRevision !== revision) return;
        for (const key of ['enabled', 'budgets', 'summarizers', 'preset', 'overrides']) settings[key] = result[key];
        const rows = modelFields(settings.summarizers).filter(Boolean);
        mode = rows.length ? 'custom' : 'main';
        if (!same(draftRows(), [0, 1, 2].map(index => rows[index] ?? null))) setSummarizers(rows);
        chosenPreset = null;
        Object.assign(drafts, settings.budgets);
        for (const id of budgetInputs.keys()) updateInput(id);
        status.textContent = t('已保存上下文设置');
        if (restoreFocus) status.focus();
        void globalThis.StarportContext?.refresh();
      }, error => {
        if (saveRevision === revision) status.textContent = notice(error.message);
      }).finally(() => {
        saving = null;
        if (saveRevision !== revision) return;
        controls.forEach(control => { if (control.isConnected) control.disabled = false; });
        const message = status.textContent;
        changed();
        status.textContent = message;
      });
    };
    mount.replaceChildren(form);
    changed();
  }

  async function load(settings) {
    showActions(true);
    if (form || loading) return;
    const request = revision;
    mount.replaceChildren(el('p', { class: 'settings-note', role: 'status', text: t('正在加载上下文设置…') }));
    loading = (async () => {
      try {
        if (saving) await saving.catch(() => {});
        const data = settings || await api('/context/settings');
        if (request !== revision) return;
        render(data);
        showActions(globalThis.StarportSettings.tab === 'context');
      } catch (error) {
        if (request !== revision) return;
        if (unavailable(error)) {
          mount.replaceChildren();
          globalThis.StarportSettings?.contextUnavailable();
        } else mount.replaceChildren(el('p', { class: 'settings-note', role: 'status', text: notice(error.message) }),
          textAction(t('重试'), () => void load()));
      }
    })();
    await loading;
    if (request === revision) loading = null;
  }

  function reset() {
    revision++;
    loading = form = null;
    save.disabled = true;
    status.textContent = '';
    showActions(false);
  }

  return { load, reset, showActions, open: () => globalThis.StarportSettings?.open('context', true) };
})();
