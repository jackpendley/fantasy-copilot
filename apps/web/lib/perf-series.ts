// Settings → Performance (ADR-071): the stored history as daily series, and how each number
// rates against its budget or target (good, warning, critical). Pure, so it's tested directly.

import { BUDGET, FREE } from "./neon-budget";

export type Status = "good" | "warning" | "critical";

/** How a chart's values read (by name: the page renders on the server, the charts in the browser). */
export type Unit = "cuh" | "gb" | "mb" | "min" | "sec" | "ms" | "count";
export const FORMAT: Record<Unit, (v: number) => string> = {
  cuh: (v) => `${v.toFixed(v < 10 ? 1 : 0)} CU-h`,
  gb: (v) => `${v.toFixed(v < 1 ? 2 : 1)} GB`,
  mb: (v) => `${v.toFixed(0)} MB`,
  min: (v) => `${v.toFixed(0)} min`,
  sec: (v) => `${v.toFixed(v < 10 ? 1 : 0)} s`,
  ms: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v.toFixed(0)} ms`),
  count: (v) => v.toFixed(0),
};

/** Up to `good` is good, up to `warning` a warning; above, critical (lower is better). */
export interface Thresholds {
  good: number;
  warning: number;
}

export function statusOf(value: number, t: Thresholds): Status {
  return value <= t.good ? "good" : value <= t.warning ? "warning" : "critical";
}

const MONTH_DAYS = 30.44;
/** Neon's alerts fire at 85% of Free (lib/neon-budget.ts); that's where warning turns critical. */
const ALERT = 0.85;

export const LIMITS = {
  /** A month's CU-hours at this pace. */
  cuMonth: { good: BUDGET.cuHours, warning: ALERT * FREE.cuHours },
  /** A month's transfer at this pace, GB. */
  gbMonth: { good: BUDGET.transferBytes / 1e9, warning: (ALERT * FREE.transferBytes) / 1e9 },
  /** One day's CU-hours and GB: a month's limits spread evenly. */
  cuDay: { good: BUDGET.cuHours / MONTH_DAYS, warning: (ALERT * FREE.cuHours) / MONTH_DAYS },
  gbDay: {
    good: BUDGET.transferBytes / 1e9 / MONTH_DAYS,
    warning: (ALERT * FREE.transferBytes) / 1e9 / MONTH_DAYS,
  },
  /** The database's size, MB, against Neon Free's 500 MB. */
  storageMB: { good: 250, warning: 425 },
  /** Minutes from a trigger to all its checks (Jack, Nov 19: 27-45 was far too long). */
  triggerMin: { good: 20, warning: 30 },
  /** Failed simulation runs, percent of finished runs. */
  runnerFailPct: { good: 2, warning: 10 },
} satisfies Record<string, Thresholds>;

/** Web Vitals' own thresholds (web.dev), at the 75th percentile; ms except CLS. */
export const VITALS: Record<string, Thresholds> = {
  TTFB: { good: 800, warning: 1800 },
  FCP: { good: 1800, warning: 3000 },
  LCP: { good: 2500, warning: 4000 },
  INP: { good: 200, warning: 500 },
  CLS: { good: 0.1, warning: 0.25 },
};

export interface UsageSample {
  taken_at: Date;
  period_start: Date | null;
  cu_hours: number;
  transfer_bytes: number;
  active_hours: number | null;
  db_bytes: number | null;
}

export interface UsageDay {
  day: string;
  /** Used that day (null for the first day shown, which has nothing before it). */
  cuHours: number | null;
  transferGB: number | null;
  activeHours: number | null;
  /** The billing period's totals at the day's last reading. */
  monthCu: number;
  monthGB: number;
  dbMB: number | null;
}

/**
 * Neon's cumulative readings as daily use: each day's last reading minus the day before's. A
 * reading lower than the one before starts a new period (a new month, or a plan change), whose
 * use so far is the reading itself.
 */
export function usageDays(samples: UsageSample[], dayOf: (d: Date) => string): UsageDay[] {
  const last = new Map<string, UsageSample>();
  for (const s of [...samples].sort((a, b) => +a.taken_at - +b.taken_at))
    last.set(dayOf(s.taken_at), s);
  const out: UsageDay[] = [];
  let prev: UsageSample | null = null;
  for (const [day, s] of last) {
    const reset =
      prev != null &&
      (s.cu_hours < prev.cu_hours ||
        (s.period_start != null &&
          prev.period_start != null &&
          +s.period_start !== +prev.period_start));
    // Since the day before's last reading; a new period's use so far is its reading.
    const since = (now: number | null, before: number | null) =>
      prev == null || now == null ? null : reset ? now : before == null ? null : now - before;
    out.push({
      day,
      cuHours: since(s.cu_hours, prev?.cu_hours ?? null),
      transferGB: since(s.transfer_bytes / 1e9, prev ? prev.transfer_bytes / 1e9 : null),
      activeHours: since(s.active_hours, prev?.active_hours ?? null),
      monthCu: s.cu_hours,
      monthGB: s.transfer_bytes / 1e9,
      dbMB: s.db_bytes == null ? null : s.db_bytes / 1e6,
    });
    prev = s;
  }
  return out;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Every day from `from` to `to` inclusive ("YYYY-MM-DD"), so gaps show as gaps. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
