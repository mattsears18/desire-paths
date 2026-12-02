/** Binary min-heap of (key, value) pairs. Duplicate keys are allowed. */
export class MinHeap {
  keys: Float32Array;
  vals: Int32Array;
  length = 0;

  constructor(capacity = 4096) {
    this.keys = new Float32Array(capacity);
    this.vals = new Int32Array(capacity);
  }

  clear(): void {
    this.length = 0;
  }

  get size(): number {
    return this.length;
  }

  push(key: number, val: number): void {
    const i = this.length++;
    if (i >= this.keys.length) this.grow();
    this.keys[i] = key;
    this.vals[i] = val;
    this.bubbleUp(i);
  }

  pop(): number {
    const result = this.vals[0]!;
    const last = --this.length;
    if (last > 0) {
      this.keys[0] = this.keys[last]!;
      this.vals[0] = this.vals[last]!;
      this.sink(0);
    }
    return result;
  }

  private bubbleUp(i: number): void {
    const keys = this.keys;
    const vals = this.vals;
    const key = keys[i]!;
    const val = vals[i]!;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p]! <= key) break;
      keys[i] = keys[p]!;
      vals[i] = vals[p]!;
      i = p;
    }
    keys[i] = key;
    vals[i] = val;
  }

  private sink(i: number): void {
    const keys = this.keys;
    const vals = this.vals;
    const n = this.length;
    const key = keys[i]!;
    const val = vals[i]!;
    while (true) {
      const l = i * 2 + 1;
      if (l >= n) break;
      let s = l;
      const r = l + 1;
      if (r < n && keys[r]! < keys[l]!) s = r;
      if (keys[s]! >= key) break;
      keys[i] = keys[s]!;
      vals[i] = vals[s]!;
      i = s;
    }
    keys[i] = key;
    vals[i] = val;
  }

  private grow(): void {
    const cap = this.keys.length * 2;
    const keys = new Float32Array(cap);
    const vals = new Int32Array(cap);
    keys.set(this.keys);
    vals.set(this.vals);
    this.keys = keys;
    this.vals = vals;
  }
}
