'use strict';

globalThis.StarportContext = (() => {
  const button = $('#context-indicator'), dialog = $('#context-dialog');
  const number = value => value.toLocaleString(i18n.locale, { maximumFractionDigits: 1 });
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const pending = new Map();
  let lastKey = null;
  const mainRun = () => state.run && state.chat?.provider && !globalThis.unselectedContainer?.();
  const liveProviderId = () => globalThis.unselectedComposerTarget?.() ? null :
    mainRun() ? state.chat.provider : currentId();
  const liveProvider = () => provider(liveProviderId());
  const liveOptions = () => {
    const pid = liveProviderId();
    if (mainRun()) {
      const p = provider(pid);
      const saved = state.chat.options?.[pid] || state.providerPermissions[pid] || {};
      return Object.fromEntries((p?.fields || []).map(f => [f.key, saved[f.key] ?? f.default]));
    }
    return opts();
  };
  const binding = () => {
    const options = liveOptions();
    return JSON.stringify([liveProviderId(), state.chat?.workspace || state.workspace, options.worktree || false, options.model || '', options.provider || '']);
  };
  const key = () => JSON.stringify([state.chat?.id, binding()]);

  async function refresh(force = false, notify = force) {
    if (!state.chat || globalThis.unselectedContainer?.()) return;
    const requestKey = key(), chatId = state.chat.id;
    if (pending.has(requestKey)) return pending.get(requestKey);
    const request = (async () => {
      try {
        const data = await api('/chats/' + encodeURIComponent(chatId) + '/context' + (force ? '?refresh=1' : ''));
        // A slower HTTP reply must not roll back a newer native usage event.
        const previous = state.context?.binding === binding() ? Date.parse(state.context.updatedAt) || 0 : 0;
        if (requestKey === key() && (!previous || (Date.parse(data?.updatedAt) || 0) >= previous)) state.context = data;
      } catch (error) {
        if (notify && requestKey === key()) toast(error.message);
      } finally {
        pending.delete(requestKey);
        render();
      }
    })();
    pending.set(requestKey, request);
    render();
    return request;
  }

  function current() {
    const data = state.chat && !globalThis.unselectedContainer?.() && state.context?.binding === binding() ? state.context : {
      status: ['codex', 'claude', 'ollama', 'antigravity', 'qwen', 'kimi', 'opencode'].includes(liveProviderId()) ? 'waiting' : 'unavailable'
    };
    // Also handles the previous server while it waits for busy agents to finish.
    // Never reuse its projected denominator or percentage as native capacity.
    const capacity = count(Object.hasOwn(data, 'modelWindowTokens') ? data.modelWindowTokens :
      data.limits ? data.limits.modelWindowTokens : data.windowTokens);
    const usedTokens = count(data.usedTokens), windowTokens = capacity > 0 ? capacity : null;
    let status = data.status;
    if (status === 'ready' || status === 'inconsistent')
      status = usedTokens === null ? 'waiting' : windowTokens && usedTokens > windowTokens ? 'inconsistent' : 'ready';
    return { ...data, status, usedTokens, windowTokens,
      percent: status === 'ready' && usedTokens !== null && windowTokens ? usedTokens / windowTokens * 100 : null };
  }

  function label(data) {
    if (data.status === 'compacting') return t('正在压缩…');
    if (data.status === 'inconsistent') return t('计量异常');
    if (data.status === 'unavailable') return t('暂不支持');
    if (data.usedTokens === null) return t('待获取');
    return data.percent === null ? number(data.usedTokens) + ' tokens' : number(data.percent) + '%';
  }

  function details(data) {
    const body = $('#context-body');
    body.replaceChildren();
    body.append(el('p', { class: 'context-summary', text: (liveProvider()?.name || liveProviderId()) + ' · ' + label(data) }));
    if (data.model) body.append(el('p', { class: 'muted', text: data.model }));
    const note = text => el('p', { class: 'muted', text: t(text) });
    const section = (title, rows, extra = null) => {
      const list = el('dl', { class: 'context-facts' });
      for (const [name, value, unit = 'tokens'] of rows)
        list.append(el('dt', { text: t(name) }), el('dd', { text: value == null ? t('未提供') : number(value) + ' ' + unit }));
      body.append(el('h3', { class: 'context-section-title', text: t(title) }));
      if (extra) body.append(extra);
      body.append(list);
    };

    section('模型窗口占用', [['最近一次占用', data.usedTokens], ['模型窗口（原工具报告）', data.windowTokens]]);
    const basisNote = {
      'acp-usage': '占用量和窗口容量来自原工具的 ACP 会话报告。',
      'deepseek-input': '占用量为最近一次请求的输入，包含缓存读写。窗口容量来自 DeepSeek SDK 的对应模型。',
      'claude-input': '采用 Claude Code 状态栏口径：最近一次请求的输入，包含缓存读写，不包含输出。',
      'codex-last': '采用 Codex 最近一次请求的 Token 总数与原工具报告的窗口容量；不使用累计消耗。',
      'ollama-request': '占用量为 Ollama 最近一次请求的输入与输出之和，窗口容量采用本次请求的上下文设置。'
    };
    const explanation = data.status === 'inconsistent' ? '原工具报告的占用大于窗口容量，暂不显示百分比。原始数值保留在上方，等待新的用量报告。' :
      data.status === 'unavailable' ? '当前接入方式尚未提供可核对的上下文占用，暂不估算百分比。' :
      data.status === 'compacting' ? '正在压缩上下文，完成后等待新的用量报告。' :
      data.usedTokens === null ? '发送消息后，等待原工具报告。旧记录、导入的对话或重置后的会话可能暂时没有数据。' :
      data.windowTokens === null ? '原工具尚未报告模型窗口容量；保留占用数，不估算百分比。' :
      basisNote[data.basis] || '占用量和窗口容量来自原工具。';
    body.append(note(explanation));

    const cache = globalThis.StarportPromptCache;
    const { latest, cumulative, dropNote, provider: cacheProvider } = data.promptCache || {};
    if (cache?.valid(latest?.percent) && cache.valid(cumulative?.percent)) {
      const metric = (name, percent) => el('div', {}, [
        el('span', { text: name }),
        el('strong', { text: cache.formatPercent(percent, 'decimal') })
      ]);
      const turns = cumulative.turns;
      const grid = el('div', { class: 'context-cache-grid' }, [
        metric(t('最近一轮命中率'), latest.percent),
        metric(turns > 1 ? t('当前对话累计（{turns} 轮）', { turns }) : t('当前对话累计命中率'), cumulative.percent)
      ]);
      const rows = [['最近一轮缓存读', latest.cacheReadTokens]];
      if (latest.hasCacheWrite) rows.push(['最近一轮缓存写', latest.cacheWriteTokens]);
      rows.push(['最近一轮未命中输入', latest.uncachedInputTokens]);
      if (turns > 1) {
        rows.push(['累计缓存读', cumulative.cacheReadTokens]);
        if (cumulative.hasCacheWrite) rows.push(['累计缓存写', cumulative.cacheWriteTokens]);
        rows.push(['累计总输入', cumulative.totalInputTokens]);
      }
      section('提示词缓存', rows, grid);
      const drop = {
        'first-turn': '这是当前厂商在本对话中首次报告缓存用量。',
        'provider-switched': '上一条回复使用了不同的厂商。',
        compacted: '本轮报告了上下文压缩。',
        'model-changed': '当前厂商在本轮切换了模型。',
        'session-reset': '本轮开启了新的原工具会话。',
        'idle-gap': '本轮与上一轮有效统计间隔至少 5 分钟。',
        'prefix-changed': '命中率较上一轮明显下降，输入前缀可能发生了变化。'
      }[dropNote?.code];
      if (drop) body.append(note(drop));
      body.append(note(cacheProvider === 'claude' ? 'Claude 将未命中输入、缓存读和缓存写相加得到总输入。' :
        cacheProvider === 'codex' ? 'Codex 报告的总输入已包含缓存读。同一会话按轮取差值，必要时使用最近一次请求。' :
        latest.basis === 'included' ? '厂商报告的总输入已包含缓存读。' :
        '总输入为未命中输入、缓存读和已报告的缓存写之和。'));
    }

    const limits = data.limits || {};
    const policyWindow = limits.compactionKind === 'window' || liveProviderId() === 'claude';
    const nativeRows = [[policyWindow ? '压缩策略窗口' : '压缩触发参考值', limits.nativeAutoCompactTokens]];
    if (limits.nativeWindowTokens) nativeRows.push(['原工具配置的窗口', limits.nativeWindowTokens]);
    section('原工具自动压缩', nativeRows);
    if (limits.status === 'waiting') body.append(note('正在读取原工具的压缩参考信息…'));
    else if (['error', 'unavailable'].includes(limits.status)) body.append(note('暂未取得原工具的压缩参考信息；不影响已报告的模型窗口占用。'));
    else if (limits.nativeAutoCompactTokens == null) body.append(note('原工具未提供明确的压缩线，默认值不作猜测。'));
    if (limits.nativeAutoCompactTokens) body.append(note(policyWindow ?
      '这是压缩策略窗口；Claude Code 会预留空间，实际压缩可能更早。它不作为窗口占用率的分母。' :
      '这是自动压缩的配置参考，不作为窗口占用率的分母，也不是准确的压缩倒计时。'));
    if (limits.autoCompactScope === 'body_after_prefix') body.append(note('此压缩线只计算前缀之后的新增内容，不能与当前总占用直接相减。'));
    body.append(note('读取的是当前配置；正在运行的任务是否立即采用新设置，由原工具决定。'));

    const transferRows = [['星港历史交接预算', limits.starportTokens]];
    if (limits.starportBytes) transferRows.push(['单次输入保护', limits.starportBytes, 'bytes']);
    const adjust = el('button', { type: 'button', class: 'context-settings-link', text: t('调整设置') });
    adjust.onclick = () => {
      dialog.close();
      globalThis.StarportContextSettings?.open();
    };
    section('星港历史交接', transferRows, adjust);
    body.append(note('只在新会话交接历史时使用，不参与当前模型窗口占用率的计算。超过预算的部分只保留原文并注明未附带范围，不调用模型；连续会话的压缩由原工具管理。'));
    if (limits.starportBytes) body.append(note('字节保护只限制单次交接的传输大小，不代表模型的上下文窗口。'));
    body.append(note('随原工具事件更新。尚未发送的文字和待转入的历史未计入；这不是账号剩余额度，也不是自动压缩倒计时。'));

    // Background maintenance is system work shown apart from any reply, with its own model and usage.
    const maintenance = data.maintenance;
    if (maintenance) {
      const job = maintenance.job, watermark = maintenance.watermark, usage = maintenance.usage;
      const state = !maintenance.enabled ? '已关闭'
        : maintenance.running ? '正在后台整理'
          : job?.status === 'error' ? '上次整理没有完成，稍后重试'
            : job?.status === 'paused' ? '已暂停，空闲时从断点继续'
              : job?.status === 'cancelled' ? '已暂停' : '空闲时进行';
      const list = el('dl', { class: 'context-facts' });
      const fact = (name, value) => list.append(el('dt', { text: t(name) }), el('dd', { text: value }));
      fact('状态', t(state));
      if (job?.model) fact('整理模型', job.model.provider + (job.model.model ? ' · ' + job.model.model : ''));
      fact('已完成的分段', String(watermark.episodes));
      fact('状态卡整理到', watermark.throughMessageId ? watermark.throughMessageId.slice(0, 8) : t('尚未整理'));
      fact('整理调用次数', String(usage.calls));
      if (usage.inputTokens || usage.outputTokens) fact('整理用量（输入 + 输出）', number(usage.inputTokens + usage.outputTokens) + ' tokens');
      if (usage.durationMs) fact('整理耗时', t('已用 {seconds} 秒', { seconds: Math.round(usage.durationMs / 1000) }));
      if (job?.error) fact('说明', i18n.notice(job.error));
      body.append(el('h3', { class: 'context-section-title', text: t('后台整理') }), list);
      body.append(note('后台整理在空闲时写分段整理和对话状态，供新会话交接使用；它的模型、耗时和用量与回答分开记录，不属于任何伙伴的回答。'));
    }
    if (data.updatedAt) body.append(el('p', { class: 'muted', text: t('最后报告：{time}', { time: new Date(data.updatedAt).toLocaleString(i18n.locale) }) }));
    const reload = el('button', { class: 'secondary-button', text: t('刷新参考信息') });
    reload.disabled = pending.has(key());
    reload.onclick = () => refresh(true);
    body.append(reload);
  }

  const visible = () => !!liveProviderId() && (!!state.chat || isDraftModelReady(liveProvider()));

  function render() {
    const data = current(), text = t('上下文') + ' · ' + label(data);
    const hasTarget = visible();
    button.hidden = !hasTarget || data.status === 'unavailable';
    const facts = [text];
    if (data.usedTokens !== null && !(data.status === 'ready' && data.percent === null))
      facts.push(t('最近一次占用') + ': ' + number(data.usedTokens) + ' tokens');
    if (data.windowTokens !== null || (data.usedTokens !== null && data.percent === null))
      facts.push(t('模型窗口（原工具报告）') + ': ' + (data.windowTokens === null ? t('未提供') : number(data.windowTokens) + ' tokens'));
    button.title = facts.join(' · ');
    const cache = globalThis.StarportPromptCache, percent = data.promptCache?.latest?.percent;
    if (cache?.valid(percent)) button.title += ' · ' + t('缓存命中：{percent}', { percent: cache.formatPercent(percent, 'decimal') });
    button.setAttribute('aria-label', button.title);
    button.setAttribute('data-context-state', data.status === 'ready' && data.percent === null ? 'used-only' : data.status);
    button.setAttribute('data-level', data.status === 'inconsistent' || data.percent >= 90 ? 'danger' : data.percent >= 75 ? 'warning' : 'normal');
    button.replaceChildren(ring(data));
    if (dialog.open && !hasTarget) dialog.close();
    else if (dialog.open) details(data);
    const selected = key();
    if (state.chat && selected !== lastKey) { lastKey = selected; Promise.resolve().then(() => refresh()); }
  }

  function ring(data) {
    const svgNode = (tag, attrs) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
      return node;
    };
    const svg = svgNode('svg', { viewBox: '0 0 20 20', width: 16, height: 16, fill: 'none', 'aria-hidden': 'true' });
    const circle = { cx: 10, cy: 10, r: 8, pathLength: 100, stroke: 'currentColor', 'stroke-width': 2 };
    svg.append(svgNode('circle', { ...circle, class: 'context-ring-track' }));
    if (data.percent !== null) {
      svg.append(svgNode('circle', { ...circle, class: 'context-ring-progress', 'stroke-dasharray': '100 100',
        'stroke-dashoffset': 100 - data.percent, transform: 'rotate(-90 10 10)' }));
    } else if (data.status === 'inconsistent') {
      svg.append(svgNode('path', { d: 'M10 6v5m0 2v.3', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' }));
    } else if (data.status === 'ready') {
      svg.append(svgNode('circle', { cx: 10, cy: 10, r: 1.5, fill: 'currentColor' }));
    }
    return svg;
  }

  button.onclick = () => {
    if (!visible()) return;
    const close = el('button', { class: 'icon-button sp-close', 'aria-label': t('关闭') });
    close.onclick = () => dialog.close();
    dialog.replaceChildren(el('div', { class: 'dialog-heading' }, [el('h2', { id: 'context-heading', text: t('上下文占用') }), close]),
      el('div', { id: 'context-body', class: 'dialog-body' }));
    details(current());
    dialog.showModal();
    refresh(true);
  };
  setInterval(() => { if (!document.hidden && !globalThis.StarportWorldDock?.coversMainView && state.chat) refresh(true, false); }, 30000);
  render();
  return { render, refresh };
})();
