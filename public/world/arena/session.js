import { createActivitySession } from '../shell/activity-session.js';

export function createArenaSession({ api, companion, official = companion.official, roomId, spirited, signal }) {
  const identity = { gameId: 'starport-arena', chartId: spirited ? 'arena-spirited' : 'arena-relaxed', cartridgeType: 'official' };
  return createActivitySession({ api, identity, companionId: companion.id, roomId, signal,
    official, retrySettlement: true });
}
