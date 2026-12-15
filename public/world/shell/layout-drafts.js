import { roomFurniture, isKeepsakeKind } from '../engine/room-geometry.js';

const legacyKeyFor = roomId => 'starport-world-2d-draft:' + roomId;
const keyFor = (roomId, tabId) => legacyKeyFor(roomId) + ':' + tabId;
const copy = items => items.map(({ id, kind, x, y, flipX, footprint }) => ({ id, kind, x, y, flipX: !!flipX,
  ...(isKeepsakeKind(kind) && Array.isArray(footprint) ? { footprint: [...footprint] } : {}) }));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function newLayoutId() {
  return crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function claimWithLock(locks, name) {
  return new Promise(resolve => {
    void locks.request(name, { ifAvailable: true }, lock => {
      resolve(Boolean(lock));
      if (lock) return new Promise(() => {});
    }).catch(() => resolve(undefined));
  }).catch(() => undefined);
}

function claimWithChannel(Channel, name, needsProbe) {
  if (!Channel) return true;
  let channel;
  try { channel = new Channel(name); } catch { return true; }
  const token = newLayoutId();
  let owned = false;
  let lose;
  channel.onmessage = ({ data }) => {
    if (data?.type === 'claimed' && data.to === token) lose?.();
    if (data?.type !== 'probe' || typeof data.from !== 'string') return;
    // Two copies can launch together before either owns the key.
    if (owned || token < data.from) channel.postMessage({ type: 'claimed', to: data.from });
    else if (data.from < token) lose?.();
  };
  function keepChannel() {
    owned = true;
    lose = undefined;
    globalThis.addEventListener?.('pagehide', event => {
      if (!event.persisted) channel.close();
    });
    return true;
  }
  if (!needsProbe) return keepChannel();
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(keepChannel()), 160);
    lose = () => {
      clearTimeout(timer);
      channel.close();
      resolve(false);
    };
    channel.postMessage({ type: 'probe', from: token });
  });
}

export async function claimDraftWindow(session, locks, Channel = globalThis.BroadcastChannel) {
  const key = 'starport-world-2d-tab-id';
  let id;
  try { id = session.getItem(key); } catch {}
  let needsProbe = !!id;
  id ||= newLayoutId();
  let useLocks = Boolean(locks?.request);
  for (;;) {
    const name = key + ':' + id;
    let claimed = useLocks ? await claimWithLock(locks, name) : undefined;
    if (claimed === undefined) {
      useLocks = false;
      claimed = await claimWithChannel(Channel, name, needsProbe);
    }
    if (claimed) break;
    id = newLayoutId();
    needsProbe = false;
  }
  try { session.setItem(key, id); } catch {}
  return id;
}

export function patchFurniturePosition(items, id, { x, y }) {
  return items.map(item => item.id === id ? { ...item, x, y } : item);
}

export function rebaseFurniture(base, edited, remote) {
  const baseline = new Map(base.map(item => [item.id, item]));
  const changes = new Map(edited.map(item => [item.id, item]));
  const result = new Map(remote.map(item => [item.id, { ...item }]));
  for (const item of base) {
    const updated = changes.get(item.id);
    if (!updated) { result.delete(item.id); continue; }
    if (equal(item, updated)) continue;
    const current = result.get(item.id);
    if (!current || current.kind !== item.kind) continue;
    for (const field of ['kind', 'x', 'y', 'flipX']) {
      if (updated[field] !== item[field]) current[field] = updated[field];
    }
  }
  for (const item of edited) if (!baseline.has(item.id)) result.set(item.id, { ...item });
  return [...result.values()];
}

export function createLayoutDrafts({ send, storage, changed, tabId = newLayoutId(), allowed = () => true }) {
  const rooms = new Map();

  function persist(roomId, draft, replaced) {
    try {
      if (draft) storage.setItem(keyFor(roomId, tabId), JSON.stringify(draft));
      else if (storage.getItem(keyFor(roomId, tabId)) === JSON.stringify(replaced)) storage.removeItem(keyFor(roomId, tabId));
    } catch {}
  }

  function restoreDraft(roomId, legacyScope) {
    const parse = raw => {
      try {
        const saved = JSON.parse(raw);
        if (Array.isArray(saved?.items) && Array.isArray(saved.base) && Number.isInteger(saved.expectedRev)) return saved;
      } catch {}
    };
    try {
      const key = keyFor(roomId, tabId);
      const saved = parse(storage.getItem(key));
      if (saved) return saved;
      const fallbackKeys = [legacyKeyFor(roomId)];
      if (typeof legacyScope === 'string' && legacyScope && legacyScope !== roomId) {
        fallbackKeys.unshift(keyFor(legacyScope, tabId), legacyKeyFor(legacyScope));
      }
      for (const fallbackKey of fallbackKeys) {
        const raw = storage.getItem(fallbackKey);
        const draft = parse(raw);
        if (!draft) continue;
        storage.setItem(key, raw);
        if (storage.getItem(key) !== raw) return;
        if (storage.getItem(fallbackKey) === raw) {
          try { storage.removeItem(fallbackKey); } catch {}
        }
        return draft;
      }
    } catch {}
  }

  function receive(roomId, incoming, legacyScope) {
    incoming ??= { positions: {} };
    let room = rooms.get(roomId);
    if (!room) {
      const draft = restoreDraft(roomId, legacyScope);
      room = { accepted: incoming, draft, undo: [], redo: [], failure: draft ? new Error('还有未保存的客厅改动') : null };
      rooms.set(roomId, room);
    } else if ((incoming.rev ?? 0) >= (room.accepted.rev ?? 0)) {
      room.accepted = incoming;
    }
    return room;
  }

  function current(roomId) {
    const room = rooms.get(roomId);
    return room?.draft ? { version: 2, rev: room.draft.expectedRev, items: room.draft.items } : room?.accepted;
  }

  function setDraft(roomId, items) {
    const room = rooms.get(roomId);
    room.draft = { base: room.draft?.base ?? copy(roomFurniture(room.accepted)),
      expectedRev: room.draft?.expectedRev ?? room.accepted.rev ?? 0, items: copy(items) };
    persist(roomId, room.draft);
    changed(roomId);
  }

  function edit(roomId, items) {
    const room = rooms.get(roomId);
    const before = copy(roomFurniture(current(roomId)));
    const after = copy(items);
    if (equal(before, after) || !allowed(after, roomId)) return false;
    room.undo.push({ before, after });
    if (room.undo.length > 30) room.undo.shift();
    room.redo = [];
    setDraft(roomId, after);
    return true;
  }

  function history(roomId, direction) {
    const room = rooms.get(roomId);
    if (!room?.[direction].length) return false;
    const op = room[direction].at(-1);
    const undo = direction === 'undo';
    const items = rebaseFurniture(undo ? op.after : op.before, undo ? op.before : op.after, copy(roomFurniture(current(roomId))));
    if (!allowed(items, roomId)) return false;
    room[direction].pop();
    room[undo ? 'redo' : 'undo'].push(op);
    setDraft(roomId, items);
    return true;
  }

  function flush(roomId, retry = false) {
    const room = rooms.get(roomId);
    if (!room?.draft || (room.failure && !retry)) return room?.saving;
    if (room.saving) return room.saving;
    if (retry) {
      room.failure = null;
      const latestRev = room.accepted.rev ?? 0;
      if (latestRev !== room.draft.expectedRev) {
        const other = copy(roomFurniture(room.accepted));
        const { base, items } = room.draft;
        room.draft = { base: other, expectedRev: latestRev, items: rebaseFurniture(base, items, other) };
        persist(roomId, room.draft);
      }
    }
    const snapshot = room.draft;
    if (!allowed(snapshot.items, roomId)) {
      room.failure = new Error('请留出从当前位置走到电脑的通道');
      changed(roomId);
      return;
    }
    room.saving = (async () => {
      try {
        const response = await send({ roomId, expectedRev: snapshot.expectedRev,
          room2d: { version: 2, items: snapshot.items } });
        const saved = response.room2d;
        if (saved?.version !== 2 || !Array.isArray(saved.items) || !Number.isInteger(saved.rev)) {
          throw new Error('客厅改动已保留。星港主服务按计划重启后，可点「重试」保存。');
        }
        if (saved.rev >= (room.accepted.rev ?? 0)) room.accepted = saved;
        const accepted = room.accepted;
        const base = copy(roomFurniture(accepted));
        room.draft = room.draft === snapshot ? null
          : { expectedRev: accepted.rev, base, items: rebaseFurniture(snapshot.items, room.draft.items, base) };
        persist(roomId, room.draft, snapshot);
      } catch (error) {
        const latest = error.status === 409 && error.data?.room2d;
        if (latest && (latest.rev ?? 0) >= (room.accepted.rev ?? 0)) room.accepted = latest;
        room.failure = error;
      }
    })().finally(() => {
      room.saving = null;
      changed(roomId);
      if (!room.failure && room.draft) return flush(roomId);
    });
    changed(roomId);
    return room.saving;
  }

  return { receive, current, edit, history, flush, status: roomId => rooms.get(roomId) };
}
