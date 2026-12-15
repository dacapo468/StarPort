import { fileURLToPath } from 'node:url';
import { FocusTimerService } from '../focus-timer/service.mjs';

export const name = 'focus-timer';
export const meta = {
  title: '专注钟',
  description: '工作台与小星球同源联动的陪伴专注计时器，单声源轻铃提醒，任一端按停双端同停。',
  optional: true,
  defaultEnabled: true,
};
export const inject = { store: true, routes: true, ui: true, broadcast: true, focusTimerOptions: false };

const staticDir = fileURLToPath(new URL('../focus-timer/ui/', import.meta.url));
const ROUTE = '/api/focus-timer';

export function apply(ctx) {
  const service = new FocusTimerService({
    store: ctx.store,
    muteAlerts: ctx.focusTimerOptions?.muteAlerts,
    onChange: snapshot => ctx.broadcast?.('plugin-event', { pluginId: name, ...snapshot }),
  });
  ctx.effect(() => () => service.close(), 'focus-timer service');

  ctx.effect(() => ctx.routes.add(ROUTE, async (method, read) => {
    try {
      if (method === 'GET') return { status: 200, data: service.view() };
      if (method === 'POST') return { status: 200, data: service.act(await read(4096)) };
      return { status: 405, data: { error: '请求方法无效' } };
    } catch (error) {
      if (!error.status) throw error;
      return { status: error.status, data: { error: error.message } };
    }
  }, { auth: 'hub', skipMutationCount: true }), 'route ' + ROUTE);

  ctx.effect(() => ctx.ui.register({
    id: name,
    title: meta.title,
    staticDir,
    slots: ['chat-toolbar', 'world-toolbar'].map(slot => ({
      slot,
      entry: '/plugins/focus-timer/slot.js',
    })),
  }), 'focus-timer ui');
}
