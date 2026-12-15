'use strict';
// A quiet copy button on every code box: fenced code in replies, tool input and output.
globalThis.StarportCodeCopy = (() => {
  const t = (text, values) => globalThis.StarportI18n?.t(text, values) ?? text;
  const svg = body =>
    `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    copy: svg('<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>'),
    done: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>')
  };

  // Marked ends fenced code with one newline that was never part of the code.
  const source = pre => pre.textContent.replace(/\n$/, '');

  async function write(text) {
    const clipboard = globalThis.StarportMessageClipboard;
    if (clipboard?.writeText) {
      clipboard.clear();
      return clipboard.writeText(text);
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
    // Plain http from another device has no async clipboard; fall back to a hidden selection.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.append(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {}
    area.remove();
    return copied;
  }

  function copyButton(readText, className, action, iconOnly = false, attachments = []) {
    const node = document.createElement('button');
    const label = document.createElement('span');
    let timer;
    const show = state => {
      node.dataset.state = state;
      node.innerHTML = state === 'done' ? ICONS.done : ICONS.copy;
      label.textContent = t(state === 'done' ? '已复制' : state === 'failed' ? '复制失败' : '复制');
      if (!iconOnly || state === 'failed') node.append(label);
      node.title = iconOnly && state !== 'idle' ? label.textContent : t(action);
      node.setAttribute('aria-label', node.title);
    };
    node.type = 'button';
    node.className = className;
    show('idle');
    node.onclick = async () => {
      const text = readText();
      const clipboard = globalThis.StarportMessageClipboard;
      const ok = attachments.length && clipboard?.copyMessage ? await clipboard.copyMessage(text, attachments)
        : (!iconOnly || !!text.trim()) && await write(text);
      node.focus({ preventScroll: true });
      show(ok ? 'done' : 'failed');
      clearTimeout(timer);
      timer = setTimeout(() => show('idle'), ok ? 1600 : 2400);
    };
    return node;
  }

  function messageButton(readText, { reply = false, attachments } = {}) {
    return copyButton(() => {
      const text = readText() || '';
      return reply ? globalThis.StarportMemoryProtocol?.split(text).text ?? text : text;
    }, 'message-copy', '复制消息', true, attachments);
  }

  function decorate(root) {
    for (const pre of root?.querySelectorAll?.('pre') || []) {
      if (pre.parentElement?.classList.contains('code-box')) continue;
      const box = document.createElement('div');
      box.className = 'code-box';
      if (!source(pre).includes('\n')) {
        box.className += ' single-line';
        // Raw tool output can contain text nodes without a Markdown code element.
        if (pre.childNodes?.length && !(pre.childNodes.length === 1 && pre.firstElementChild?.matches('code'))) {
          const line = document.createElement('span');
          line.append(...pre.childNodes);
          pre.append(line);
        }
      }
      pre.replaceWith(box);
      box.append(pre, copyButton(() => source(pre), 'code-copy', '复制代码'));
    }
    return root;
  }

  return { decorate, source, messageButton };
})();
