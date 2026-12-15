export const DOCK_SIDE_KEY = 'starport-latex-dock-side';
export const POPUP_BLOCKED = '浏览器可能拦截了独立 TeX 窗口，请允许弹窗后重试';
export const DOCK_UNAVAILABLE = '请先在文字版星港中打开该对话，编辑器会留在此窗口';

export function requestId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function cursorHash(cursor) {
  return cursor?.path ? '#' + new URLSearchParams({
    path: cursor.path, line: cursor.line || 1, column: cursor.column || 0,
  }) : '';
}

export function waitForLatexMessage(channel, matches, timeout, send) {
  if (!channel) {
    send?.();
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    const finish = data => {
      clearTimeout(timer);
      channel.removeEventListener('message', receive);
      resolve(data);
    };
    const receive = ({ data }) => { if (data && matches(data)) finish(data); };
    const timer = setTimeout(() => finish(null), timeout);
    channel.addEventListener('message', receive);
    try { send?.(); } catch { finish(null); }
  });
}

export function createLatexWindows(channel, { opened = new Set(), onChange, onBlocked } = {}) {
  const opening = new Map();
  function remember(chatId, exists) {
    if (opened.has(chatId) === exists) return;
    if (exists) opened.add(chatId);
    else opened.delete(chatId);
    onChange?.(chatId);
  }
  channel?.addEventListener('message', ({ data }) => {
    if (data?.place !== 'window' || !data.chatId) return;
    if (data.type === 'opened') remember(data.chatId, true);
    if (data.type === 'closed') void probe(data.chatId);
  });

  async function probe(chatId) {
    if (!chatId) return null;
    const id = requestId();
    const here = await waitForLatexMessage(channel,
      data => data.chatId === chatId && data.place === 'window' &&
        (data.type === 'opened' || (data.type === 'here' && (!data.requestId || data.requestId === id))),
      120, () => channel?.postMessage({ type: 'where', chatId, requestId: id }));
    remember(chatId, !!here);
    return here;
  }

  async function open(chatId, { cursor, isCurrent = () => true } = {}) {
    if (!chatId || !isCurrent()) return false;
    function focus(editor) {
      const target = { chatId, windowId: editor.windowId };
      channel.postMessage({ type: 'focus-window', ...target });
      if (cursor?.path) channel.postMessage({ type: 'reveal', ...cursor, ...target, focus: true });
    }
    if (opening.has(chatId)) {
      const editor = await opening.get(chatId);
      if (!editor || !isCurrent()) return false;
      focus(editor);
      return true;
    }
    const pending = (async () => {
      const here = await probe(chatId);
      if (!isCurrent()) return null;
      if (here) {
        focus(here);
        return here;
      }
      const editor = await waitForLatexMessage(channel,
        data => data.type === 'opened' && data.chatId === chatId && data.place === 'window',
        2500, () => window.open('/latex/?chat=' + encodeURIComponent(chatId) + cursorHash(cursor),
          '_blank', 'popup=yes,noopener,width=1280,height=860'));
      if (!editor) onBlocked?.(chatId);
      return editor;
    })().finally(() => opening.delete(chatId));
    opening.set(chatId, pending);
    return !!(await pending);
  }

  return { probe, open };
}

export const canOfferWorldDock = () => window.parent === window ||
  window.parent.StarportWorldDock?.isEmbedVisible?.() !== false;

function offerPriority({ hostKind, visible, activeChat, inRoom }) {
  if (hostKind === 'text') return visible ? (activeChat ? 2 : 3) : 5;
  if (hostKind === 'world' && inRoom) return visible ? (activeChat ? 1 : 4) : 6;
  return Infinity;
}

export async function findLatexDock(channel, chatId, id) {
  if (!channel) return null;
  const offers = new Map();
  const receive = ({ data }) => {
    if (data?.type === 'dock-offer' && data.chatId === chatId && data.requestId === id &&
        typeof data.hostId === 'string' && Number.isFinite(offerPriority(data))) offers.set(data.hostId, data);
  };
  channel.addEventListener('message', receive);
  try {
    channel.postMessage({ type: 'dock-probe', chatId, requestId: id });
    await new Promise(resolve => setTimeout(resolve, 120));
  } finally {
    channel.removeEventListener('message', receive);
  }
  return [...offers.values()].sort((a, b) => offerPriority(a) - offerPriority(b) ||
    a.hostId.localeCompare(b.hostId))[0] || null;
}
