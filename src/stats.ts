const RING = 256;

/** Rolling record of completed trips: how far each went, and how much of it on pavement. */
export class TripStats {
  private readonly paved = new Float32Array(RING);
  private readonly total = new Float32Array(RING);
  private n = 0;
  private i = 0;
  completed = 0;

  dayTrips = 0;
  dayPaved = 0;
  dayTotal = 0;

  record(paved: number, total: number): void {
    if (total <= 0) return;
    this.paved[this.i] = paved;
    this.total[this.i] = total;
    this.i = (this.i + 1) % RING;
    if (this.n < RING) this.n++;
    this.completed++;
    this.dayTrips++;
    this.dayPaved += paved;
    this.dayTotal += total;
  }

  clear(): void {
    this.n = 0;
    this.i = 0;
    this.completed = 0;
    this.beginDay();
  }

  beginDay(): void {
    this.dayTrips = 0;
    this.dayPaved = 0;
    this.dayTotal = 0;
  }

  get samples(): number {
    return this.n;
  }

  /** Share of recent walking distance spent on pavement, or -1 with too little data. */
  pavedFraction(minSamples = 12): number {
    if (this.n < minSamples) return -1;
    let p = 0;
    let t = 0;
    for (let k = 0; k < this.n; k++) {
      p += this.paved[k]!;
      t += this.total[k]!;
    }
    return t > 0 ? p / t : 0;
  }

  dayPavedFraction(): number {
    return this.dayTotal > 0 ? this.dayPaved / this.dayTotal : 0;
  }
}
