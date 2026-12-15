class Pool {
  constructor(size, recycle = false) {
    this.items = Array.from({ length: size }, () => ({ active: false, order: 0, hitTargets: new Set() }));
    this.recycle = recycle;
    this.sequence = 0;
  }
  take(fields) {
    let item = this.items.find(row => !row.active);
    if (!item && this.recycle) {
      item = this.items.reduce((oldest, row) => row.order < oldest.order ? row : oldest);
      this.release(item);
    }
    if (!item) return null;
    return Object.assign(item, fields, { active: true, order: ++this.sequence });
  }
  release(item) {
    item.hitTargets.clear();
    for (const field of Object.keys(item)) {
      if (field !== 'hitTargets') delete item[field];
    }
    item.active = false;
    item.order = 0;
  }
  reset() {
    for (const item of this.items) this.release(item);
    this.sequence = 0;
  }
  get active() { return this.items.reduce((count, item) => count + Number(item.active), 0); }
}

export function createArenaPools() {
  return {
    shots: new Pool(64), zones: new Pool(24), text: new Pool(32),
    trails: new Pool(24), particles: new Pool(160, true),
  };
}
