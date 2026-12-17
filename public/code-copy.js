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
  const boxes = new WeakSet();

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
      // The clipboard may resolve after the user has started composing elsewhere.
      // Leave focus with the control that currently owns it.
      const text = readText();
      const clipboard = globalThis.StarportMessageClipboard;
      const ok = attachments.length && clipboard?.copyMessage ? await clipboard.copyMessage(text, attachments)
        : (!iconOnly || !!text.trim()) && await write(text);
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
      box.append(pre, copyButton(() => source(box.firstElementChild), 'code-copy', '复制代码'));
      boxes.add(box);
    }
    return root;
  }

  // Keep matching code boxes attached when an appended chunk is parsed again. Replace
  // other content with the newly rendered nodes, including their link handlers.
  function updateMarkdown(current, next) {
    if (!current || !next || !current.cloneNode(false).isEqualNode(next.cloneNode(false))) return false;
    const branches = new Set();
    for (const root of [current, next]) {
      for (const box of root.querySelectorAll('.code-box')) {
        if (!boxes.has(box)) continue;
        for (let node = box; !branches.has(node); node = node.parentElement) {
          branches.add(node);
          if (node === root) break;
        }
      }
    }
    if (!branches.has(current) || !branches.has(next)) return false;

    function updateChildren(parent, rendered) {
      // Appending to a list can wrap existing text in paragraphs and add whitespace.
      // Match the code-bearing children in order so those edits don't displace a box.
      const previous = [...parent.children].filter(node => branches.has(node));
      const retained = new Map();
      const nextBranches = [...rendered.children].filter(node => branches.has(node));
      for (const [index, node] of nextBranches.entries()) {
        const old = previous[index];
        if (!old) break;
        if (boxes.has(node) ? boxes.has(old) :
          node.matches('blockquote, ul, ol, li') && old.cloneNode(false).isEqualNode(node.cloneNode(false))) {
          retained.set(node, old);
        }
      }

      const keep = new Set(retained.values());
      for (const child of [...parent.childNodes]) if (!keep.has(child)) child.remove();
      let cursor = parent.firstChild;
      for (const node of [...rendered.childNodes]) {
        const old = retained.get(node);
        if (!old) {
          parent.insertBefore(node, cursor);
          continue;
        }
        if (boxes.has(old)) {
          const pre = old.firstElementChild;
          const updated = node.firstElementChild;
          if (!pre.isEqualNode(updated)) {
            if (pre.cloneNode(false).isEqualNode(updated.cloneNode(false))) pre.replaceChildren(...updated.childNodes);
            else pre.replaceWith(updated);
          }
          if (old.className !== node.className) old.className = node.className;
        } else updateChildren(old, node);
        cursor = old.nextSibling;
      }
    }
    updateChildren(current, next);
    return true;
  }

  return { decorate, source, messageButton, updateMarkdown };
})();
