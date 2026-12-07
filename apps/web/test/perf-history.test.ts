import { describe, expect, it } from "vitest";
import { runnerDays } from "@/lib/perf-history";

const run = (created: string, minutes: number, conclusion: string | null) => ({
  created_at: created,
  run_started_at: created,
  updated_at: new Date(Date.parse(created) + minutes * 60_000).toISOString(),
  conclusion,
});

describe("the simulation workflow's runs per day", () => {
  it("counts finished runs by outcome per Arizona day, before today", () => {
    const days = runnerDays(
      [
        // Dec 5, 11 PM in Arizona is Dec 6 in UTC.
        run("2026-12-06T06:00:00Z", 30, "success"),
        run("2026-12-06T11:00:00Z", 18, "success"),
        run("2026-12-06T12:00:00Z", 2, "cancelled"),
        run("2026-12-06T13:00:00Z", 4, "failure"),
        run("2026-12-06T14:00:00Z", 1, null),
        run("2026-12-07T15:00:00Z", 15, "success"),
      ],
      "2026-12-07",
      "America/Phoenix",
    );
    expect(days).toEqual([
      { day: "2026-12-05", runs: 1, succeeded: 1, failed: 0, cancelled: 0, max_minutes: 30 },
      { day: "2026-12-06", runs: 3, succeeded: 1, failed: 1, cancelled: 1, max_minutes: 18 },
    ]);
  });
});
