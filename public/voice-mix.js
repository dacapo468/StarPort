'use strict';

// A short lease, never an edit to the user's audio settings or playback state.
// No speech, volume readings or selected text travel across windows.
(() => {
  let channel, active = false, refresh, release, gain = 1, fade;
  const leases = new Map();
  const id = crypto.randomUUID?.() || String(Math.random());
  function update() {
    clearTimeout(release);
    const now = Date.now();
    for (const [peer, until] of leases) if (until <= now) leases.delete(peer);
    if (leases.size) release = setTimeout(update, Math.max(1, Math.min(...leases.values()) - now));
    const target = active || leases.size ? .12 : 1;
    if (target === gain && !fade) return;
    clearInterval(fade);
    const start = performance.now(), from = gain;
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / (target < 1 ? 100 : 240));
      gain = t >= 1 ? target : from + (target - from) * t;
      if (t >= 1) { clearInterval(fade); fade = null; }
      window.dispatchEvent(new Event('starport-dictation-gain'));
    };
    fade = setInterval(step, 20);
  }
  const announce = () => channel?.postMessage({ id, active });
  function connect() {
    if (channel || !globalThis.BroadcastChannel) return;
    try {
      channel = new BroadcastChannel('starport-dictation-activity');
      channel.onmessage = ({ data }) => {
        if (data?.query) { if (active) announce(); return; }
        if (typeof data?.id !== 'string' || data.id === id) return;
        if (data.active === true) leases.set(data.id, Date.now() + 7000);
        else leases.delete(data.id);
        update();
      };
      channel.postMessage({ query: true });
    } catch {}
  }
  function set(recording) {
    if (active === recording) return;
    active = recording;
    clearInterval(refresh);
    if (active) refresh = setInterval(announce, 2000);
    announce();
    update();
  }
  window.StarportVoiceMix = { get gain() { return gain; }, set };
  connect();
  window.addEventListener('pageshow', connect);
  window.addEventListener('pagehide', () => {
    set(false);
    channel?.close();
    channel = null;
    clearInterval(fade);
    clearTimeout(release);
    leases.clear();
    fade = null;
    gain = 1;
    window.dispatchEvent(new Event('starport-dictation-gain'));
  });
})();
