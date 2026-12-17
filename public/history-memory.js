'use strict';
globalThis.StarportHistoryMemory = (() => {
  const path = '/workbench/memory-scan';
  const button = (label, className = 'secondary-button') => el('button', { type: 'button', class: className, text: t(label) });
  const hint = () => el('p', { class: 'muted scan-hint', text: t('将所选对话中尚未处理的用户原话发给提炼模型，可能消耗额度。结果仅进入候选记忆，审核后才生效。') });
  const active = job => ['running', 'stopping'].includes(job?.status);

  function modelFields(parent) {
    const preferred = currentId();
    const picker = StarportUI.modelPicker({ provider: preferred && preferred !== 'mcode' ? preferred : 'codex' });
    picker.provider.setAttribute('aria-label', t('提炼工具'));
    const unsupported = Array.from(picker.provider.options).find(option => option.value === 'mcode');
    if (unsupported) unsupported.remove();
    const fields = el('div', { class: 'scan-model' }, [picker.provider, picker.model, picker.effort]);
    parent.replaceChildren(el('div', { class: 'scan-actions' }, [el('b', { text: t('提炼模型') }), picker.refresh]), fields, hint());
    return picker;
  }

  function scopePicker(items, sources, onChange) {
    const picked = new Set();
    const vendor = item => sources.get(item.provider)?.name || item.provider;
    const project = item => item.projectTitle || t('未归属项目');
    const list = el('div', { class: 'scan-list' });
    const all = el('input', { type: 'checkbox' });
    const filter = (label, rows) => el('select', { 'aria-label': t(label), onchange: render }, [
      el('option', { value: '*', text: t(label) }),
      ...Array.from(new Map(rows), ([value, text]) => el('option', { value, text }))
    ]);
    const providers = filter('全部厂商', items.map(item => [item.provider, vendor(item)]));
    const projects = filter('全部项目', items.map(item => [item.projectId || '', project(item)]));
    let visible;
    function notify() {
      all.disabled = !visible.length;
      all.checked = !!visible.length && picked.size === visible.length;
      all.indeterminate = !!picked.size && !all.checked;
      onChange([...picked]);
    }
    all.onchange = () => {
      for (const box of list.querySelectorAll('input')) {
        box.checked = all.checked;
        box.checked ? picked.add(box.value) : picked.delete(box.value);
      }
      notify();
    };
    function render() {
      picked.clear();
      visible = items.filter(item =>
        (providers.value === '*' || item.provider === providers.value) &&
        (projects.value === '*' || (item.projectId || '') === projects.value));
      list.replaceChildren();
      for (const item of visible) {
        const box = el('input', { type: 'checkbox', value: item.id });
        box.onchange = () => {
          box.checked ? picked.add(item.id) : picked.delete(item.id);
          notify();
        };
        list.append(el('label', { class: 'scan-choice' }, [box,
          el('span', {}, [item.title, el('small', { class: 'muted', text: vendor(item) + ' · ' + project(item) })])
        ]));
      }
      if (!visible.length) list.append(el('p', { class: 'muted', text: t('没有匹配的对话') }));
      notify();
    }
    render();
    return el('div', {}, [
      el('div', { class: 'scan-filters' }, [providers, projects, el('label', {}, [all, t('全选当前结果')])]),
      list
    ]);
  }

  function mount({ sources, dialog }) {
    const auto = el('input', { type: 'checkbox', id: 'history-auto-scan' });
    const open = button('扫描已导入对话', 'sp-btn sp-btn-ghost');
    open.id = 'history-scan-open';
    const fields = el('fieldset', { class: 'scan-settings', hidden: true });
    const progress = el('div', { class: 'scan-progress', hidden: true });
    const report = el('span', { role: 'status' });
    const stop = button('停止扫描');
    const review = el('select', { hidden: true, 'aria-label': t('审核候选记忆') });
    review.onchange = () => {
      if (!review.value) return;
      const scope = review.value;
      popup?.close();
      dialog.close();
      const action = scope === '*' ? StarportMemory.open('candidate') : StarportMemory.project(scope, 'candidate');
      action.catch(e => toast(notice(e.message)));
    };
    progress.append(report, stop, review);
    const actions = el('div', { class: 'history-memory-actions' }, [
      el('label', {}, [auto, t('导入时提炼长期记忆')]), open
    ]);
    const node = el('section', { class: 'history-memory' }, [fields, progress]);
    let job, picker, popup, submit, scanFields, timer, version = 0, busy = false, posting = false, ids = [];
    const controls = () => {
      const locked = busy || posting || active(job);
      auto.disabled = locked;
      fields.disabled = locked;
      open.disabled = busy || posting;
      if (submit) submit.disabled = locked || !ids.length;
      if (scanFields) scanFields.disabled = locked;
      stop.disabled = posting || job?.status === 'stopping';
    };
    auto.onchange = () => {
      fields.hidden = !auto.checked;
      if (auto.checked) {
        picker ??= modelFields(fields);
        fields.scrollIntoView({ block: 'nearest' });
      }
    };
    function show(next) {
      job = next;
      progress.hidden = !next || next.status === 'idle';
      stop.hidden = !active(next);
      review.hidden = active(next) || !next?.scopes?.length;
      if (!review.hidden) {
        review.replaceChildren(el('option', { value: '', text: t('审核候选记忆'), disabled: true }));
        for (const id of next.scopes) {
          const name = id ? state.projects.find(p => p.id === id)?.name : t('长期记忆');
          if (name) review.append(el('option', { value: id || '*', text: name }));
        }
        review.value = '';
        review.hidden = review.options.length < 2;
      }
      controls();
      if (progress.hidden) return;
      const labels = { running: '扫描中', stopping: '正在停止…', stopped: '已停止', completed: '扫描完成', failed: '扫描未全部完成' };
      report.textContent = t(labels[next.status]) + ' · ' +
        t('已处理 {processed}/{total}，跳过 {skipped}，新增候选 {created}，失败 {failed}', next) +
        (next.error ? ' ' + t(next.error) : '');
      if (active(job)) timer = setTimeout(poll, 1000);
    }
    async function poll() {
      clearTimeout(timer);
      const request = ++version;
      try {
        const next = await api(path);
        if (request === version && dialog.open) show(next);
      } catch (e) {
        if (request !== version || !dialog.open) return;
        if (active(job)) timer = setTimeout(poll, 3000);
        progress.hidden = false;
        stop.hidden = !active(job);
        report.textContent = notice(e.message);
      }
    }
    async function send(endpoint, data) {
      clearTimeout(timer);
      const request = ++version;
      posting = true;
      controls();
      try {
        const next = await api(endpoint, 'POST', data);
        if (request === version && dialog.open) show(next);
      } catch (e) {
        if (request === version && dialog.open) poll();
        throw e;
      } finally {
        posting = false;
        controls();
      }
    }
    const start = (chatIds, model) => send(path, { chatIds, model });
    function reset() {
      auto.checked = false;
      fields.hidden = true;
    }
    stop.onclick = () => send(path + '/stop', { id: job.id }).catch(e => toast(notice(e.message)));
    open.onclick = async () => {
      if (popup) return;
      ids = [];
      const close = button('关闭');
      const title = el('h2', { id: 'scan-title', text: t('扫描已导入对话') });
      const scope = el('div', { class: 'scan-scope', text: t('正在读取…') });
      const settings = el('div', { class: 'scan-settings' });
      const count = el('span', { class: 'muted' });
      const error = el('div', { class: 'error-note', role: 'alert', hidden: true });
      submit = button('开始扫描', 'primary-button');
      submit.id = 'history-scan-start';
      scanFields = el('fieldset', { class: 'scan-area' }, [scope, settings]);
      const sheet = popup = el('dialog', {
        id: 'history-scan-dialog', class: 'history-dialog sp-dialog sp-dialog-standard', 'aria-labelledby': 'scan-title'
      }, [
        el('div', { class: 'dialog-heading' }, [title]),
        el('div', { class: 'history-body' }, [scanFields, error]),
        progress,
        el('div', { class: 'dialog-footer' }, [count, close, submit])
      ]);
      const choose = selected => {
        ids = selected;
        count.textContent = t('已选 {count} 个', { count: ids.length });
        controls();
      };
      choose([]);
      close.onclick = () => sheet.close();
      sheet.onclose = () => {
        node.append(progress);
        sheet.remove();
        popup = submit = scanFields = null;
      };
      document.body.append(sheet);
      sheet.showModal();
      try {
        const { items } = await api(path + '/chats');
        if (!sheet.open) return;
        if (!items.length) { scope.textContent = t('还没有已导入的对话'); return; }
        scope.replaceChildren(scopePicker(items, sources, choose));
        const scanPicker = modelFields(settings);
        submit.onclick = async () => {
          error.hidden = true;
          try { await start(ids, scanPicker.value()); }
          catch (e) { error.hidden = false; error.textContent = notice(e.message); }
        };
      } catch (e) { scope.textContent = ''; error.hidden = false; error.textContent = notice(e.message); }
    };
    dialog.addEventListener('close', () => {
      clearTimeout(timer);
      ++version;
      popup?.close();
    }, { once: true });
    poll();
    return {
      actions, node, reset,
      async start(chatIds, model) {
        reset();
        await start(chatIds, model);
        progress.scrollIntoView({ block: 'nearest' });
      },
      lock(value) { busy = value; controls(); },
      snapshot() { return auto.checked && !auto.disabled ? picker.value() : null; }
    };
  }

  return { mount };
})();
