// A small least-recently-used pool of built fighter parts, kept to bring back when a look returns; past `max`
// the oldest is disposed so graphics memory stays capped.
export class PartCache<T extends { dispose(): void }> {
  private items = new Map<string, T>();
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }
  get(key: string): T | undefined {
    const item = this.items.get(key);
    if (item !== undefined) this.items.delete(key);
    return item;
  }
  put(key: string, item: T): void {
    if (this.items.has(key)) {
      item.dispose();
      return;
    }
    while (this.items.size >= this.max) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.get(oldest)?.dispose();
      this.items.delete(oldest);
    }
    this.items.set(key, item);
  }
  drain(): T[] {
    const all = [...this.items.values()];
    this.items.clear();
    return all;
  }
}
