import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../public/notifications.js', import.meta.url), 'utf8');

function page() {
  const sounds = [], toasts = [], events = new EventTarget();
  const window = new EventTarget(), document = new EventTarget();
  Object.assign(document, {
    querySelector: () => null,
    querySelectorAll: () => [],
    visibilityState: 'visible'
  });
  const context = {
    crypto, window, document, URLSearchParams,
    StarportI18n: { t: text => text },
    toast: text => toasts.push(text),
    setInterval() {},
    Audio: class extends EventTarget {
      constructor(src) { super(); this.src = src; }
      async play() { sounds.push(this.src); }
      pause() {}
      load() {}
      removeAttribute() {}
    }
  };
  runInNewContext(script, context);
  context.StarportNotifications.listen(events);
  const emit = (type, detail) => events.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(detail) }));
  return { sounds, toasts, emit };
}

test('SSE replays cannot repeat a completion popup or play the wrong sound', () => {
  const { emit, sounds, toasts } = page();
  const failure = { id: 'failed-run', title: 'Room', state: 'Run failed', tone: 'error',
    sound: true, soundKind: 'error', soundRevision: 'run-failed-1', native: false };
  emit('notification', failure);
  emit('notification', failure);
  emit('notification', { ...failure, id: 'done-run', state: 'Done', tone: 'complete',
    soundKind: 'complete', soundRevision: 'custom-revision' });
  assert.deepEqual(sounds, [
    '/api/notifications/sound?kind=error&v=run-failed-1',
    '/api/notifications/sound?kind=complete&v=custom-revision'
  ]);
  assert.deepEqual(toasts, ['Room · Run failed', 'Room · Done']);
});

test('the page stays silent for native delivery, muted audio and disabled notifications', () => {
  const { emit, sounds, toasts } = page();
  const event = { title: 'Room', state: 'Done', tone: 'complete', sound: true };
  emit('notification', { ...event, id: 'native', native: true });
  emit('notifications', { enabled: true, sound: false });
  emit('notification', { ...event, id: 'muted' });
  emit('notifications', { enabled: false, sound: true });
  emit('notification', { ...event, id: 'disabled' });
  assert.deepEqual(sounds, []);
  assert.deepEqual(toasts, ['Room · Done']);
});
