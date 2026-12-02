import { DAY_TICKS, KIND, KIND_COUNT, START_HOUR } from "./config";

/** Clock hour (0..24) for a tick count. Time-lapse: DAY_TICKS ticks per 24 h. */
export function clockHour(tick: number): number {
  return (START_HOUR + (tick / DAY_TICKS) * 24) % 24;
}

export function dayIndex(tick: number): number {
  return Math.floor((START_HOUR + (tick / DAY_TICKS) * 24) / 24);
}

export function formatClock(hour: number): string {
  const h = Math.floor(hour);
  const m = Math.floor((hour - h) * 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export interface Period {
  name: string;
  from: number;
  to: number;
  /** Relative share of people who are out and about. */
  activity: number;
  /** Destination appeal by place kind (home, office, cafe, transit, school, gate). */
  dest: number[];
}

const w = (home: number, office: number, cafe: number, transit: number, school: number, gate: number): number[] => {
  const a = new Array(KIND_COUNT).fill(0) as number[];
  a[KIND.HOME] = home;
  a[KIND.OFFICE] = office;
  a[KIND.CAFE] = cafe;
  a[KIND.TRANSIT] = transit;
  a[KIND.SCHOOL] = school;
  a[KIND.GATE] = gate;
  return a;
};

export const PERIODS: Period[] = [
  { name: "Night", from: 22, to: 30, activity: 0.1, dest: w(2, 0.1, 0.1, 0.5, 0.05, 1) },
  { name: "Morning commute", from: 6, to: 9.5, activity: 1.0, dest: w(0.3, 3, 1.5, 3, 3, 0.7) },
  { name: "Mid-morning", from: 9.5, to: 11.5, activity: 0.5, dest: w(0.5, 1, 1.5, 0.5, 0.5, 1) },
  { name: "Lunch", from: 11.5, to: 14, activity: 0.9, dest: w(0.6, 1, 4, 0.5, 0.5, 0.8) },
  { name: "Afternoon", from: 14, to: 16.5, activity: 0.55, dest: w(1, 0.8, 1.2, 1, 1.2, 1) },
  { name: "Evening commute", from: 16.5, to: 20, activity: 1.0, dest: w(3, 0.3, 1.5, 3, 0.3, 2) },
  { name: "Late evening", from: 20, to: 22, activity: 0.35, dest: w(2, 0.2, 1, 1, 0.2, 1) },
];

export function periodAt(hour: number): Period {
  const h = hour < 6 ? hour + 24 : hour;
  for (const p of PERIODS) if (h >= p.from && h < p.to) return p;
  return PERIODS[0]!;
}

/** Smoothly varying activity (so crowds build and fade instead of stepping). */
export function activityAt(hour: number): number {
  const h = hour < 6 ? hour + 24 : hour;
  let best = PERIODS[0]!.activity;
  let acc = 0;
  let wsum = 0;
  for (const p of PERIODS) {
    const mid = p.from + (p.to - p.from) / 2;
    const width = (p.to - p.from) / 2 + 0.75;
    const d = Math.abs(h - mid);
    const wt = d >= width ? 0 : 1 - d / width;
    acc += p.activity * wt;
    wsum += wt;
  }
  if (wsum > 0) best = acc / wsum;
  return best;
}

/** Deterministic showers for "auto" weather: roughly half of days see 1.5-3.5 h of rain. */
export function autoRaining(seed: number, tick: number): boolean {
  const day = dayIndex(tick);
  let x = (seed ^ Math.imul(day + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  const r1 = (x & 0xffff) / 0xffff;
  const r2 = ((x >>> 16) & 0xff) / 0xff;
  const r3 = ((x >>> 8) & 0xff) / 0xff;
  if (r1 > 0.55) return false;
  const start = 8 + r2 * 9;
  const len = 1.5 + r3 * 2;
  const h = clockHour(tick);
  return h >= start && h < start + len;
}
