import '../../work-request.js';

const $ = sel => document.querySelector(sel);
const params = new URLSearchParams(location.search);
// Older bookmarks retain their conversation and host options.
if(params.has('room')){
  params.delete('room');
  const url=new URL(location.href);
  url.search=params.toString();
  history.replaceState(history.state,'',url);
}
try{localStorage.removeItem('starport-world-room');}catch{}
const isEmbedded = params.get('embed') === '1';
const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('starport-world') : null;
let token = $('meta[name="hub-token"]')?.content || '';

async function refreshToken(signal) {
  const res = await fetch('/', { cache: 'no-store', signal });
  if (!res.ok) return false;
  const html = await res.text();
  const next = html.match(/name="hub-token" content="([a-f0-9]{64})"/)?.[1];
  if (!next || next === token) return false;
  token = next;
  return true;
}

async function api(path, method = 'GET', body, retried = false, { keepalive = false, signal, beforeAttempt } = {}) {
  if (beforeAttempt?.() === false) throw new DOMException('Request canceled', 'AbortError');
  const res = await fetch('/api' + path, {
    method,
    keepalive,
    signal,
    headers: {
      'X-Hub-Token': token,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let err;
    try { err = await res.json(); } catch {}
    if (!retried && [401, 403].includes(res.status) && await refreshToken(signal).catch(() => false)) {
      return api(path, method, body, true, { keepalive, signal, beforeAttempt });
    }
    throw Object.assign(new Error(err?.error || `请求失败 (${res.status})`), { status: res.status, data: err });
  }
  return res.json();
}


export { $, params, isEmbedded, channel, api };
export const desktopFullscreen = (isEmbedded ? window.parent : window).StarportDesktopFullscreen;

export function subscribeHub({ refresh, message, intimacy, busy, refreshImmediately, initialOpen, onOpen, workshop }) {
  const stream = new EventSource('/api/events?client=world-2d');
  let timer;
  let closed = false;
  const schedule = () => {
    if (closed) return;
    clearTimeout(timer);
    // During a switch, record the signal before an in-flight room list can commit.
    if (refreshImmediately?.()) void refresh();
    else timer = setTimeout(refresh, 150);
  };
  let opened = false;
  stream.addEventListener('open', () => {
    if (closed) return;
    onOpen?.();
    const coveredByInitialSnapshot = !opened && initialOpen?.();
    opened = true;
    globalThis.StarportPluginSlots?.refresh?.();
    if (!coveredByInitialSnapshot) schedule();
  });
  stream.addEventListener('plugins', event => {
    if (closed) return;
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    globalThis.StarportPluginSlots?.receive?.(packet);
  });
  stream.addEventListener('plugin-event', event => {
    if (closed) return;
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    globalThis.StarportPluginSlots?.dispatchEvent?.(packet);
  });
  stream.addEventListener('refresh', schedule);
  stream.addEventListener('workflows', schedule);
  stream.addEventListener('workshop', event => {
    if (!workshop || closed) return;
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    if (workshop(packet)) schedule();
  });
  stream.addEventListener('world-busy', event => {
    if (closed) return;
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    busy?.(packet);
  });
  stream.addEventListener('intimacy', event => {
    if (closed) return;
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    intimacy?.(packet);
  });
  stream.addEventListener('message', event => {
    if (closed) return;
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    if (message(packet)) schedule();
  });
  return () => {
    closed = true;
    clearTimeout(timer);
    stream.close();
  };
}
