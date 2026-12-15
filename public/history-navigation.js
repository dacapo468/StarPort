globalThis.StarportHistoryNavigation = {
  render(bar, page, translate) {
    if (!bar) return;
    const button = bar.querySelector('button');
    const hadFocus = document.activeElement === button;
    bar.hidden = !page.hasOlder && !page.loading && !page.error;
    if (bar.hidden) {
      if (hadFocus) {
        const scroller = bar.parentElement;
        scroller.tabIndex = -1;
        scroller.focus({ preventScroll: true });
      }
      return;
    }
    const state = page.loading ? 'loading' : page.error ? 'error' : 'idle';
    bar.dataset.state = state;
    button.setAttribute('aria-disabled', String(!!page.loading));
    // Keep the same focus target through loading and retry. The button is not a live region.
    const label = bar.querySelector('[data-history-label]');
    const count = bar.querySelector('[data-history-count]');
    const retry = bar.querySelector('[data-history-retry]');
    label.textContent = translate(page.loading ? '正在加载更早消息…' : page.error ? '历史加载失败' : '更早消息');
    count.hidden = state !== 'idle';
    count.textContent = translate('还有 {count} 条', { count: page.olderCount ?? 0 });
    retry.hidden = state !== 'error';
    retry.textContent = translate('重试');
  },
  bind(bar, load) {
    bar?.querySelector('button').addEventListener('click', event => {
      if (event.currentTarget.getAttribute('aria-disabled') !== 'true') void load();
    });
  },
  bindChatPicker(picker) {
    picker.addEventListener('click', () => {
      picker.setAttribute('aria-expanded', String(picker.getAttribute('aria-expanded') !== 'true'));
    });
  },
  labelChatPicker(picker, label, action) {
    picker.querySelector('[data-chat-picker-label]').textContent = label;
    picker.setAttribute('aria-label', action + ' · ' + label);
  },
  collapseChatPicker(picker, { returnFocus = false } = {}) {
    if (picker.getAttribute('aria-expanded') !== 'true') return;
    const panel = picker.nextElementSibling;
    if (returnFocus && picker.getClientRects().length && panel.contains(document.activeElement)) {
      picker.focus({ preventScroll: true });
    }
    picker.setAttribute('aria-expanded', 'false');
  },
};
