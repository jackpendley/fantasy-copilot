// Page loads as the browser measured them (Web Vitals: TTFB, FCP, LCP, INP, CLS), for
// Settings → Performance (ADR-071). Pure: what a report may hold, and when reports are stored.
// The browser keeps its reports (components/web-vitals.tsx) and offers them on its next visit;
// the route (app/api/vitals) stores them only soon after this server instance last used the
// database, so measuring never wakes Neon by itself, and a report not stored stays with the
// browser for the next try instead of being lost with a recycled server instance.

export const METRICS = ["TTFB", "FCP", "LCP", "INP", "CLS"] as const;
export type Metric = (typeof METRICS)[number];
const RATINGS = new Set(["good", "needs-improvement", "poor"]);

/** Where a page was loaded: the home-screen app (standalone), a phone's browser, a desktop. */
export const DEVICES = ["app", "phone", "desktop"] as const;
export type Device = (typeof DEVICES)[number];

export interface Vital {
  at: Date;
  route: string;
  metric: Metric;
  value: number;
  rating: string;
  /** Null when the report didn't say (older pages). */
  device: Device | null;
}

/** A page's pattern, not its address: "/nba/players/4066261" → "/nba/players/[id]". */
export function normalizeRoute(path: string): string {
  const clean = path.split(/[?#]/)[0]!.replace(/\/+$/, "") || "/";
  return clean
    .split("/")
    .map((s) => (/^\d+$/.test(s) ? "[id]" : s))
    .join("/")
    .slice(0, 80);
}

/** A page load's report as the browser keeps it: its page, when it started, its metrics. */
interface Report {
  route?: unknown;
  at?: unknown;
  device?: unknown;
  metrics?: unknown;
}

/** The longest a report waits: older ones are stored even if the database may be asleep. */
export const MAX_WAIT_MS = 24 * 3600_000;
/** Reports from further back than this (or from the future) carry the time they arrived. */
const MAX_AGE_MS = 30 * 24 * 3600_000;

/**
 * The valid entries of a body: `{ reports: [...] }`, or one report as older pages sent it.
 * Each entry carries its page load's start (`at`, ms) when plausible, else `now`.
 */
export function parseVitals(body: unknown, now = new Date()): Vital[] {
  const b = body as (Report & { reports?: unknown }) | null;
  const reports: Report[] = Array.isArray(b?.reports) ? b.reports.slice(0, 50) : b ? [b] : [];
  return reports.flatMap((r) => {
    if (typeof r?.route !== "string" || !Array.isArray(r.metrics)) return [];
    const route = normalizeRoute(r.route);
    const t = typeof r.at === "number" ? r.at : NaN;
    const at =
      t <= now.getTime() + 60_000 && t >= now.getTime() - MAX_AGE_MS
        ? new Date(Math.round(t))
        : now;
    const device = DEVICES.includes(r.device as Device) ? (r.device as Device) : null;
    return r.metrics
      .slice(0, 10)
      .flatMap((m: { name?: unknown; value?: unknown; rating?: unknown }) =>
        METRICS.includes(m?.name as Metric) &&
        typeof m.value === "number" &&
        Number.isFinite(m.value) &&
        m.value >= 0 &&
        typeof m.rating === "string" &&
        RATINGS.has(m.rating)
          ? [{ at, route, metric: m.name as Metric, value: m.value, rating: m.rating, device }]
          : [],
      );
  });
}

/** How long after this instance's last query the database still counts as awake. */
export const AWAKE_MS = 4 * 60_000;

/** Store these now? Soon after a query, or once the oldest has waited a day. */
export function storeNow(now: number, lastQueryAt: number, oldestAt: number): boolean {
  return now - lastQueryAt < AWAKE_MS || now - oldestAt >= MAX_WAIT_MS;
}
