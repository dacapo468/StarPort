'use strict';

// Independent of microphone installation and the automatic dictation editor.
(() => {
  const input = $('#prompt'), button = $('#prompt-enhance');
  const item = id => $('#enhance-' + id);
  const dialog = item('dialog'), context = item('context'), status = item('status');
  const run = item('run'), apply = item('apply'), dismiss = item('dismiss'), recover = item('recover');
  const picker = globalThis.StarportMentionPicker;
  const composer = globalThis.StarportComposer;
  let session;
  function label(node, key) {
    node.dataset.i18n = key;
    node.textContent = t(key);
  }

  function target() {
    // A queued message can have another recipient. Reference this conversation's
    // main model, not the queue target or the model selected in voice settings.
    const chat = state.chat;
    if (unselectedContainer()) return { chatId: chat.id, provider: null, model: '', service: '' };
    const provider = chat?.provider || currentId();
    const settings = chat ? chat.options?.[provider] || chat.options || {} : opts();
    return { chatId: chat?.id || null, provider: provider || null, model: settings.model || chat?.options?.model || '',
      service: provider === 'deepseek' ? settings.provider || settings.service || '' : '' };
  }
  const blocked = () => input.disabled || input.readOnly || state.openingChat ||
    composer.isComposing() || globalThis.StarportVoice?.busy || globalThis.StarportMobileOffline?.revoked;
  const canSwitchModel = () => !state.chat || !(queueTargetShouldDefer() || state.run || state.collabRunning || state.workflowRunning);
  const switchWhenIdle = '当前任务运行中，结束后可以切换对话主模型。';
  const unchanged = s => !blocked() && draftKey() === s.key && input.value === s.draft &&
    JSON.stringify(target()) === JSON.stringify(s.target) &&
    JSON.stringify(picker?.refs(input.value) || []) === JSON.stringify(s.refs);

  function reset() {
    const previous = session;
    session = null;
    previous?.request?.abort();
    delete status.dataset.i18n;
    item('source').textContent = item('output').textContent = status.textContent = '';
    item('tips').querySelector('ul').replaceChildren();
    item('tips').hidden = item('preview').hidden = apply.hidden = recover.hidden = true;
    context.disabled = run.disabled = run.hidden = false;
    dialog.removeAttribute('aria-busy');
  }
  function close() {
    reset();
    dialog.close();
  }
  function refresh() {
    button.hidden = !!state.chat?.options?.desk || input.readOnly || input.disabled;
    button.disabled = !input.value.trim();
    if (!session) return;
    if (unchanged(session)) { syncRecovery(session); return; }
    close();
    toast('草稿或对话已变化，请重新增强。');
  }

  // Preserve the identity of each picked @mention, even for duplicate names.
  // Refuse changed routing instead of silently binding a different companion.
  function mentions(s, candidate) {
    const offsets = value => Array.from(value.matchAll(/[@＠]/g), match => match.index);
    const before = offsets(s.draft), after = offsets(candidate);
    if (before.length !== after.length) return null;
    if (!before.length) return [];
    const W = globalThis.StarportWorkflows;
    if (!W || W.status !== 'ready') return null;
    const list = W.companions(), current = globalThis.StarportAgentsRoom?.activeCompanion?.();
    const scan = (value, refs) => StarportMentionSyntax.scanWithCurrent(value, list, refs, current, W.MAIN);
    const refs = [];
    for (const ref of s.refs) {
      const start = after[before.indexOf(ref.start)], end = start + ref.end - ref.start;
      if (start == null || candidate.slice(start, end) !== s.draft.slice(ref.start, ref.end)) return null;
      refs.push({ ...ref, start, end });
    }
    const original = scan(s.draft, s.refs), proposed = scan(candidate, refs);
    if (original.error || proposed.error || original.hits.length !== proposed.hits.length) return null;
    for (const [i, hit] of original.hits.entries()) {
      const next = proposed.hits[i];
      if (hit.companion.id !== next.companion.id || s.draft.slice(hit.start, hit.end) !== candidate.slice(next.start, next.end)) return null;
    }
    return refs;
  }

  const errors = {
    enhance_model_required: '请先选择伙伴和模型。',
    enhance_changed: '草稿或对话已变化，请重新增强。',
    enhance_long: '草稿超过 12000 字符，请分段增强。',
    enhance_secret: '草稿可能包含密钥，请移除后再试。',
    enhance_mentions: '增强稿改变了点名对象，已保留原稿。',
    enhance_provider: '当前工具不支持提示词增强，请切换模型。',
    enhance_busy: '已有增强任务在进行，请稍后重试。',
    enhance_timeout: '生成超时，原稿已保留。请稍后重试。',
    enhance_invalid: '模型没有返回可用的增强稿，请重试。',
  };

  // Draw attention to changes in scope without assuming that two different
  // phrasings necessarily have different meanings. Only mark plain text.
  function compare(original, revision) {
    const cues = [
      /先聊聊|先聊一下|讨论|探讨|要不要|能否|是否|能不能|商量|\b(?:discuss(?:ing)?|consider|explore|could we|should we)\b/giu,
      /如果|只有|除非|前提|征得|等我|同意|确认后|批准|授权|\b(?:if|unless|until|only after|approval|consent|approve)\b/giu,
      /禁止|不许|(?<!要)不要|无需|不得|(?<!能)不能|暂时?不|先不|别改|别动|先别|\b(?:never|not|without|don['’]t|can['’]t)\b/giu,
      /也许|可能|担心|顾虑|倾向|没想好|不确定|\b(?:maybe|perhaps|might|unsure|worried|concerned)\b/giu,
      /(?<!自己|自行|用户|再)决定|立即|必须|直接执行|现在就|\b(?:decided|immediately|must|go ahead)\b/giu,
    ];
    const changes = [[], []];
    for (const cue of cues) {
      const a = [...original.matchAll(cue)], b = [...revision.matchAll(cue)];
      if (a.length === b.length) continue;
      changes[0].push(...a);
      changes[1].push(...b);
    }
    const quantity = /(?<![\d.])[+-]?\d+(?:\.\d+)?\s*(?:%|ms|[kmgt]i?b|fps|hz|px|秒|分钟|小时|天|次|个|份)/giu;
    const amounts = [original, revision].map(value => [...value.matchAll(quantity)]);
    const normalized = list => list.map(match => match[0].replace(/\s/g, '').toLowerCase()).sort().join('|');
    if (normalized(amounts[0]) !== normalized(amounts[1])) {
      amounts.forEach((list, i) => changes[i].push(...list));
    }
    for (const [index, value] of [original, revision].entries()) {
      const node = index ? item('output') : item('source');
      node.replaceChildren();
      let start = 0;
      for (const match of changes[index].sort((a, b) => a.index - b.index).slice(0, 32)) {
        if (match.index < start) continue;
        node.append(value.slice(start, match.index), el('mark', { text: match[0] }));
        start = match.index + match[0].length;
      }
      node.append(value.slice(start));
    }
    return changes.some(items => items.length);
  }

  function availability(model) {
    const p = provider(model.provider);
    if (p?.custom || ['mcode', 'qoder', 'qodercn'].includes(model.provider))
      return ['当前工具暂不支持提示词增强。', '切换伙伴', 'pick'];
    if (p && !p.retired && !StarportSetup.canRun(p))
      return ['请先完成当前工具的接入。', '去接入', 'setup'];
    if (!p || p.retired || !model.model.trim() || model.provider === 'deepseek' && !model.service.trim())
      return ['请先选择伙伴和模型。', '选择伙伴和模型', 'pick'];
    return null;
  }

  function syncRecovery(s) {
    if (s.request || !s.action && !s.recoveryAction) return;
    const busy = !canSwitchModel();
    run.hidden = !!s.action && busy;
    recover.hidden = !s.recoveryAction || busy;
    if (busy) label(status, switchWhenIdle);
    else if (status.dataset.i18n === switchWhenIdle) label(status, s.recoveryStatus);
  }

  function recoverSelection(action) {
    const s = session;
    if (!s || !unchanged(s)) return;
    if (!canSwitchModel()) return syncRecovery(s);
    const room = globalThis.StarportAgentsRoom;
    const sameDraft = room.selectionContext({ protectDraft: true });
    const isCurrent = () => sameDraft() && canSwitchModel();
    const comp = room.activeCompanion();
    close();
    const options = { isCurrent, origin: 'enhance', preserveRoute: true, onSelected: () => {
      if (isCurrent() && !blocked()) open(s.target.chatId ? s.context : false, s.selection);
    } };
    if (action === 'setup') {
      StarportSetup.open(s.target.provider, { ...options,
        companion: comp?.provider === s.target.provider ? comp : null,
        selection: { model: s.target.model, service: s.target.service }
      });
    } else room.openCompanionPicker(options);
  }

  function ready() {
    item('source').textContent = session.draft;
    item('preview').hidden = item('tips').hidden = apply.hidden = true;
    status.removeAttribute('data-review');
    status.removeAttribute('data-error');
    label(status, context.checked
      ? '将草稿和最近 6 条消息的正文交给上方模型，可能产生费用。'
      : '只将草稿交给上方模型，可能产生费用。');
    const unavailable = availability(session.target);
    session.action = unavailable?.[2];
    session.recoveryAction = null;
    session.recoveryStatus = unavailable?.[0];
    session.context = context.checked;
    recover.hidden = true;
    if (unavailable) label(status, unavailable[0]);
    label(run, unavailable?.[1] || '生成预览');
    run.className = 'primary-button';
    label(dismiss, '保留原稿');
    session.text = null;
    syncRecovery(session);
  }

  async function generate() {
    const s = session;
    if (!s || s.request) return;
    if (!unchanged(s)) { refresh(); return; }
    if (s.action) return recoverSelection(s.action);
    recover.hidden = true;
    s.recoveryAction = null;
    const request = s.request = new AbortController();
    dialog.setAttribute('aria-busy', 'true');
    context.disabled = run.disabled = true;
    apply.hidden = true;
    status.removeAttribute('data-error');
    label(status, '正在生成增强稿…');
    label(run, '生成中…');
    label(dismiss, '取消');
    dismiss.focus({ preventScroll: true });
    try {
      const result = await api('/prompt-enhance', 'POST', {
        ...s.target, draft: s.draft, context: context.checked,
      }, false, { signal: request.signal });
      if (session !== s) return;
      if (!unchanged(s)) { refresh(); return; }
      if (!mentions(s, result.text)) throw Error('enhance_mentions');
      s.text = result.text;
      const review = compare(s.draft, s.text);
      status.toggleAttribute('data-review', review);
      item('preview').hidden = false;
      item('output').scrollTop = 0;
      const tips = item('tips');
      tips.querySelector('ul').replaceChildren(...result.suggestions.map(text => el('li', { text })));
      tips.hidden = !result.suggestions.length;
      apply.hidden = s.text === s.draft;
      label(status, apply.hidden ? '原稿已经很清楚。' : review
        ? '请核对标出的措辞，语气或条件可能有变化。采纳不会发送。'
        : '采纳只会替换草稿，不会发送。');
      label(run, '重新生成');
    } catch (error) {
      if (session !== s) return;
      status.setAttribute('data-error', '');
      label(status, Object.hasOwn(errors, error.message) ? errors[error.message] : '增强失败，请检查当前模型的连接后重试。');
      label(run, '重试');
      if (['enhance_unavailable', 'enhance_provider', 'enhance_model_required'].includes(error.message)) {
        const action = error.message === 'enhance_unavailable' && provider(s.target.provider) && !provider(s.target.provider).retired ? 'setup' : 'pick';
        label(recover, action === 'setup' ? '去接入' : '切换伙伴');
        recover.onclick = () => recoverSelection(action);
        s.recoveryAction = action;
        s.recoveryStatus = status.dataset.i18n;
      }
      apply.hidden = !s.text || s.text === s.draft;
    } finally {
      if (session === s) {
        s.request = null;
        dialog.removeAttribute('aria-busy');
        context.disabled = run.disabled = false;
        run.className = apply.hidden ? 'primary-button' : 'secondary-button';
        label(dismiss, '保留原稿');
        syncRecovery(s);
      }
    }
  }

  function accept() {
    const s = session;
    if (!s?.text || s.request) return;
    if (!unchanged(s)) { refresh(); return; }
    const refs = mentions(s, s.text);
    if (!refs) { close(); toast(errors.enhance_mentions); return; }
    close();
    input.focus({ preventScroll: true });
    if (!unchanged(s)) { toast(errors.enhance_changed); return; }
    input.setSelectionRange(0, input.value.length);
    // One native edit for Ctrl+Z. The ordinary input event updates autosave,
    // composer height, live mention marks and the send/queue button.
    if (document.activeElement === input) {
      try { document.execCommand('insertText', false, s.text); } catch {}
    }
    if (input.value === s.draft && unchanged(s)) {
      input.setRangeText(s.text, 0, s.draft.length, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (input.value === s.text && draftKey() === s.key) {
      if (refs.length) picker.bindRevision(s.draft, s.refs, refs);
      input.scrollTop = input.scrollHeight;
    }
  }

  function open(withContext = !!state.chat, selection = [input.selectionStart, input.selectionEnd, input.selectionDirection]) {
    if (session || blocked() || !input.value.trim() || document.querySelector('dialog[open]')) return;
    const model = target();
    session = { key: draftKey(), target: model, draft: input.value, refs: picker?.refs(input.value) || [], selection };
    input.setSelectionRange(...selection);
    item('model').textContent = model.model.trim() && (model.provider !== 'deepseek' || model.service.trim()) ?
      [provider(model.provider)?.name || model.provider, model.service, model.model].filter(Boolean).join(' · ') : t('尚未选择伙伴和模型');
    item('scope').hidden = !model.chatId;
    context.checked = withContext;
    ready();
    dialog.showModal();
    item('source').scrollTop = dialog.querySelector('.dialog-body').scrollTop = 0;
    (run.hidden ? dismiss : run).focus({ preventScroll: true });
  }
  button.onclick = () => open();
  run.onclick = generate;
  context.onchange = ready;
  apply.onclick = accept;
  dismiss.onclick = item('close').onclick = close;
  dialog.onclose = () => { if (!dialog.open) reset(); };
  dialog.oncancel = event => { event.preventDefault(); close(); };
  input.addEventListener('input', refresh);
  composer.onRender(refresh);
  window.addEventListener('pagehide', close);
  refresh();
})();
