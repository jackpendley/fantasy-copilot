import { describe, expect, it } from "vitest";
import { MAX_WAIT_MS, normalizeRoute, parseVitals, storeNow } from "@/lib/vitals";

describe("page-load measurements (Web Vitals)", () => {
  it("names a page by its pattern, not its address", () => {
    expect(normalizeRoute("/nba/players/4066261")).toBe("/nba/players/[id]");
    expect(normalizeRoute("/nba/league/7/?tab=x")).toBe("/nba/league/[id]");
    expect(normalizeRoute("/")).toBe("/");
    expect(normalizeRoute("/settings/performance")).toBe("/settings/performance");
  });

  it("keeps only the five metrics, with a real value and rating", () => {
    const at = new Date(0);
    const got = parseVitals(
      {
        route: "/nba/today",
        metrics: [
          { name: "LCP", value: 1800, rating: "good" },
          { name: "INP", value: -1, rating: "good" },
          { name: "FID", value: 5, rating: "good" },
          { name: "TTFB", value: 900, rating: "meh" },
          { name: "CLS", value: 0.02, rating: "good" },
        ],
      },
      at,
    );
    expect(got).toEqual([
      { at, route: "/nba/today", metric: "LCP", value: 1800, rating: "good", device: null },
      { at, route: "/nba/today", metric: "CLS", value: 0.02, rating: "good", device: null },
    ]);
    expect(parseVitals(null)).toEqual([]);
    expect(parseVitals({ route: 5, metrics: [] })).toEqual([]);
  });

  it("reads the reports a browser kept, each with its page load's start and device", () => {
    const now = new Date("2026-12-10T19:00:00Z");
    const load = now.getTime() - 3 * 3600_000;
    const got = parseVitals(
      {
        reports: [
          {
            route: "/nba/week",
            at: load + 0.4,
            device: "app",
            metrics: [{ name: "TTFB", value: 200, rating: "good" }],
          },
          // A clock far off: the time it arrived instead (and a device we don't know).
          {
            route: "/nba/today",
            at: now.getTime() + 3600_000,
            device: "tv",
            metrics: [{ name: "LCP", value: 900, rating: "good" }],
          },
          { route: "/x", at: "soon", metrics: "none" },
        ],
      },
      now,
    );
    expect(got).toEqual([
      {
        at: new Date(load),
        route: "/nba/week",
        metric: "TTFB",
        value: 200,
        rating: "good",
        device: "app",
      },
      // An unknown device: not recorded.
      { at: now, route: "/nba/today", metric: "LCP", value: 900, rating: "good", device: null },
    ]);
  });

  it("stores soon after the database was used, or once a report has waited a day", () => {
    const now = 10 * MAX_WAIT_MS;
    expect(storeNow(now, now - 60_000, now - 3600_000)).toBe(true);
    expect(storeNow(now, now - 10 * 60_000, now - 3600_000)).toBe(false);
    expect(storeNow(now, 0, now - MAX_WAIT_MS)).toBe(true);
  });
});
