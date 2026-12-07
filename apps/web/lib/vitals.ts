// Page loads as the browser measured them (Web Vitals: TTFB, FCP, LCP, INP, CLS), for
// Settings → Performance (ADR-071). Pure: what a report may hold, and when held values are
// stored. The route (app/api/vitals) holds them in memory and stores them only soon after this
// server instance last used the database, so measuring never wakes Neon by itself.

export const METRICS = ["TTFB", "FCP", "LCP", "INP", "CLS"] as const;
export type Metric = (typeof METRICS)[number];
const RATINGS = new Set(["good", "needs-improvement", "poor"]);

export interface Vital {
  at: Date;
  route: string;
  metric: Metric;
  value: number;
  rating: string;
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

/** The valid entries of a report (anything else is dropped). */
export function parseVitals(body: unknown, at = new Date()): Vital[] {
  const b = body as { route?: unknown; metrics?: unknown } | null;
  if (typeof b?.route !== "string" || !Array.isArray(b.metrics)) return [];
  const route = normalizeRoute(b.route);
  return b.metrics
    .slice(0, 10)
    .flatMap((m: { name?: unknown; value?: unknown; rating?: unknown }) =>
      METRICS.includes(m?.name as Metric) &&
      typeof m.value === "number" &&
      Number.isFinite(m.value) &&
      m.value >= 0 &&
      typeof m.rating === "string" &&
      RATINGS.has(m.rating)
        ? [{ at, route, metric: m.name as Metric, value: m.value, rating: m.rating }]
        : [],
    );
}

/** How long after this instance's last query the database still counts as awake. */
export const AWAKE_MS = 4 * 60_000;
/** Held this long, values are stored anyway (Jack is using the app, so it's awake). */
export const HOLD_MS = 15 * 60_000;
export const MAX_HELD = 500;

/** Store what's held now? Soon after a query, or once the oldest has waited too long. */
export function storeNow(now: number, lastQueryAt: number, oldestAt: number | null): boolean {
  if (oldestAt == null) return false;
  return now - lastQueryAt < AWAKE_MS || now - oldestAt >= HOLD_MS;
}
