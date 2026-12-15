export class ObjectPool {
  constructor(capacity, create = () => ({})) {
    this.items = Array.from({ length: capacity }, create);
    this.size = 0;
  }
  get capacity() { return this.items.length; }
  take() { return this.size < this.capacity ? this.items[this.size++] : null; }
  reset() { this.size = 0; }
}
