export const FIXED_DT = 1 / 60;

export function createLoop({
  fixedUpdate, render, request = requestAnimationFrame, cancel = cancelAnimationFrame,
}) {
  let frame = null;
  let last = null;
  let accumulator = 0;
  let frozen = true;
  let interval = 0;
  let nextFrameAt = null;
  function tick(now) {
    frame = null;
    if (frozen) return;
    if (!interval || nextFrameAt === null || now + 1 >= nextFrameAt) {
      if (interval) {
        const due = nextFrameAt ?? now;
        nextFrameAt = due + interval * (1 + Math.floor(Math.max(0, now - due) / interval));
      }
      if (last !== null) accumulator += Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      while (accumulator >= FIXED_DT) {
        accumulator -= FIXED_DT;
        fixedUpdate(FIXED_DT);
        if (frozen) return;
      }
      render(accumulator / FIXED_DT);
    }
    if (!frozen && frame === null) frame = request(tick);
  }
  return {
    get frozen() { return frozen; },
    setTargetFps(fps = 0) {
      const next = Number.isFinite(fps) && fps > 0 ? 1000 / Math.max(10, fps) : 0;
      if (next === interval) return;
      interval = next;
      nextFrameAt = null;
    },
    setFrozen(value) {
      if (value === frozen) return;
      frozen = value;
      last = null;
      nextFrameAt = null;
      accumulator = 0;
      if (frame !== null) cancel(frame);
      frame = frozen ? null : request(tick);
    },
  };
}
