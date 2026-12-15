export class Camera {
  constructor(worldWidth, worldHeight) {
    Object.assign(this, {
      worldWidth, worldHeight, width: worldWidth, height: worldHeight,
      x: worldWidth / 2, y: worldHeight / 2, zoom: 1, shake: 0, shakeTime: 0, shakeDuration: 1,
    });
  }
  resize(width, height, dpr = 1, { compactFrame = false } = {}) {
    Object.assign(this, { width, height, compactFrame, dpr: Math.min(2, Math.max(1, dpr)) });
    this.fit = Math.max(Math.min(width / this.worldWidth, height / this.worldHeight), compactFrame === 'tight' ? .36 : compactFrame ? .42 : width < 700 ? .55 : 0);
    Object.assign(this, this.clampCenter(this));
    if (this.panTarget) this.panTarget = this.clampCenter(this.panTarget);
  }
  addShake(intensity, duration) {
    this.shake = Math.max(0, intensity);
    this.shakeTime = Math.max(0, duration);
    this.shakeDuration = duration || 1;
  }
  clampCenter(target) {
    const halfX = Math.min(this.worldWidth / 2, this.width / (2 * this.scale));
    const halfY = Math.min(this.worldHeight / 2, this.height / (2 * this.scale));
    return {
      x: Math.min(this.worldWidth - halfX, Math.max(halfX, target.x)),
      y: Math.min(this.worldHeight - halfY, Math.max(halfY, target.y)),
    };
  }
  beginPan() {
    this.panTarget = { x: this.x, y: this.y };
  }
  pan(origin, dx, dy) {
    this.panTarget = this.clampCenter({ x: origin.x - dx / this.scale, y: origin.y - dy / this.scale });
  }
  endPan() {
    this.panTarget = null;
  }
  update(dt, target, { motion = true } = {}) {
    const lead = motion && this.width < 700 ? .16 : 0;
    const { x, y } = this.panTarget || this.clampCenter({
      x: target.x + (target.vx || 0) * lead, y: target.y + (target.vy || 0) * lead - (this.compactFrame === 'tight' ? 86 : this.compactFrame ? 94 : 0),
    });
    const k = 1 - Math.exp(-dt * 10);
    this.x += (x - this.x) * k;
    this.y += (y - this.y) * k;
    this.shakeTime = motion ? Math.max(0, this.shakeTime - dt) : 0;
  }
  get scale() { return (this.fit || 1) * this.zoom; }
  get offset() {
    const shake = this.shake * this.shakeTime / this.shakeDuration;
    return { x: this.width / 2 - this.x * this.scale + Math.sin(this.shakeTime * 86) * shake,
      y: this.height / 2 - this.y * this.scale + Math.cos(this.shakeTime * 113) * shake };
  }
  toWorld(point) {
    const offset = this.offset;
    return { x: (point.x - offset.x) / this.scale, y: (point.y - offset.y) / this.scale };
  }
  apply(ctx) {
    const offset = this.offset;
    ctx.setTransform(this.scale * this.dpr, 0, 0, this.scale * this.dpr,
      offset.x * this.dpr, offset.y * this.dpr);
  }
}
