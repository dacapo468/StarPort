export const BLUR_FPS_KEY = 'starport-world-blur-fps';
export const normalizeBlurFps = value => String(value) === '30' ? '30' : '60';
export const detachedTargetFps = (value, { embedded, focused, frozen }) =>
  !embedded && !focused && !frozen && normalizeBlurFps(value) === '30' ? 30 : 0;
