import { OFFICIAL_CHART_ID, rhythmChartSource } from './chart.js';
import { createActivitySession } from '../shell/activity-session.js';

export function createRhythmSession({ chartId = OFFICIAL_CHART_ID, localChart, ...options }) {
  const identity = { gameId: 'starport-rhythm', chartId, cartridgeType: localChart ? 'local' : 'official' };
  const beginFields = localChart && {
    chartJson: rhythmChartSource(localChart) ?? JSON.stringify(localChart, (key, value) => key === 'holdMs' && value === 0 ? undefined : value),
  };
  const session = createActivitySession({ ...options, identity, beginFields });
  return { ...session, finish: (activePlayMs, notesHit, completed = true) => session.finish({ activePlayMs: Math.floor(activePlayMs), notesHit, completed }) };
}
