import { describe, expect, it } from "vitest";
import { LIMITS, daysBetween, median, statusOf, usageDays } from "@/lib/perf-series";

const day = (d: Date) => d.toISOString().slice(0, 10);
const sample = (
  at: string,
  cu: number,
  gb: number,
  start = "2026-12-01",
  active: number | null = null,
) => ({
  taken_at: new Date(at),
  period_start: new Date(`${start}T00:00:00Z`),
  cu_hours: cu,
  transfer_bytes: gb * 1e9,
  active_hours: active,
  db_bytes: 100e6,
});

describe("Settings → Performance series", () => {
  it("rates a value against its thresholds, lower is better", () => {
    expect(statusOf(55, LIMITS.cuMonth)).toBe("good");
    expect(statusOf(60, LIMITS.cuMonth)).toBe("good");
    expect(statusOf(70, LIMITS.cuMonth)).toBe("warning");
    expect(statusOf(90, LIMITS.cuMonth)).toBe("critical");
    expect(LIMITS.cuMonth.warning).toBe(85);
  });

  it("turns cumulative readings into each day's use, from the day's last reading", () => {
    const days = usageDays(
      [
        sample("2026-12-02T11:00:00Z", 4, 0.1, "2026-12-01", 10),
        sample("2026-12-03T11:00:00Z", 5.5, 0.15, "2026-12-01", 14),
        sample("2026-12-03T22:00:00Z", 6, 0.16, "2026-12-01", 15),
        sample("2026-12-04T11:00:00Z", 8, 0.2, "2026-12-01", 20),
      ],
      day,
    );
    expect(days.map((d) => [d.day, d.cuHours, d.monthCu, d.activeHours])).toEqual([
      ["2026-12-02", null, 4, null],
      ["2026-12-03", 2, 6, 5],
      ["2026-12-04", 2, 8, 5],
    ]);
    expect(days[2]!.transferGB).toBeCloseTo(0.04);
  });

  it("starts over when a new period begins (a new month or a plan change)", () => {
    const days = usageDays(
      [
        sample("2026-11-30T22:00:00Z", 50, 1.2, "2026-11-16"),
        sample("2026-12-01T11:00:00Z", 1.5, 0.03, "2026-12-01"),
        // Backfilled readings have no period: a drop alone marks the reset.
        { ...sample("2026-12-02T11:00:00Z", 3, 0.05), period_start: null },
      ],
      day,
    );
    expect(days.map((d) => d.cuHours)).toEqual([null, 1.5, 1.5]);
  });

  it("lists every day in a range, and medians", () => {
    expect(daysBetween("2026-11-30", "2026-12-02")).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});
