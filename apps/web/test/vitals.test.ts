import { describe, expect, it } from "vitest";
import { HOLD_MS, normalizeRoute, parseVitals, storeNow } from "@/lib/vitals";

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
      { at, route: "/nba/today", metric: "LCP", value: 1800, rating: "good" },
      { at, route: "/nba/today", metric: "CLS", value: 0.02, rating: "good" },
    ]);
    expect(parseVitals(null)).toEqual([]);
    expect(parseVitals({ route: 5, metrics: [] })).toEqual([]);
  });

  it("stores soon after the database was used, or once they've waited too long", () => {
    const now = 10 * HOLD_MS;
    expect(storeNow(now, now - 60_000, now)).toBe(true);
    expect(storeNow(now, now - 10 * 60_000, now - 60_000)).toBe(false);
    expect(storeNow(now, 0, now - HOLD_MS)).toBe(true);
    expect(storeNow(now, now, null)).toBe(false);
  });
});
