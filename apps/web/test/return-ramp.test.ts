import { describe, expect, it } from "vitest";
import { factorOn } from "@/lib/nba/context-factor";
import type { ProGame } from "@fantasy-copilot/espn";
import { rampFactor, returnRamp, withReturnRamps } from "@/lib/nba/return-ramp";

// Synthetic: his team plays every other day, days 2, 4, ..., 100.
const teamDays = Array.from({ length: 50 }, (_, i) => 2 + 2 * i);
const played = (days: number[]) => days;

describe("returnRamp (ADR-077, test 5b)", () => {
  it("f by game since the return", () => {
    expect([1, 2, 3, 5, 6, 10, 11].map(rampFactor)).toEqual([
      0.6888, 0.6888, 0.9092, 0.9092, 0.9762, 0.9762, 1,
    ]);
  });

  it("out now after 15+ team games: his first 10 games from the return day", () => {
    // Last played day 10; today 40 (14 team games missed, days 12-38); back day 46 (+3: 40-44).
    const ramp = returnRamp(played([2, 4, 6, 8, 10]), teamDays, 40, 46)!;
    expect(ramp.map((s) => s.day)).toEqual([46, 48, 50, 52, 54, 56, 58, 60, 62, 64, 65]);
    expect(ramp.map((s) => s.factor)).toEqual([
      0.6888, 0.6888, 0.9092, 0.9092, 0.9092, 0.9762, 0.9762, 0.9762, 0.9762, 0.9762, 1,
    ]);
  });

  it("a short absence gets none", () => {
    expect(returnRamp(played([2, 4, 6, 8, 10]), teamDays, 20, 24)).toBeUndefined();
  });

  it("out since the season began (no games yet) counts every team game missed", () => {
    expect(returnRamp(played([]), teamDays, 30, 32)?.[0]).toEqual({ day: 32, factor: 0.6888 });
  });

  it("back already: the rest of his 10", () => {
    // Played day 2, missed days 4-34 (16 games), back day 36, played 36, 38, 40; today 41.
    const ramp = returnRamp(played([2, 36, 38, 40]), teamDays, 41, null)!;
    expect(ramp[0]).toEqual({ day: 42, factor: 0.9092 });
    expect(ramp.length).toBe(8);
    expect(ramp.at(-1)).toEqual({ day: 55, factor: 1 });
  });

  it("no ramp once 10 games are played since the return", () => {
    const back = [2, ...Array.from({ length: 10 }, (_, i) => 40 + 2 * i)];
    expect(returnRamp(played(back), teamDays, 61, null)).toBeUndefined();
  });

  it("withReturnRamps reads the recorded games, not ESPN's roster entries (Dec 17)", () => {
    // Synthetic schedule: team 1 plays days 2, 4, ..., 100. Today 41.
    const games = teamDays.map((d) => ({
      scoringPeriodId: d,
      homeProTeamId: 1,
      awayProTeamId: 2,
    })) as ProGame[];
    const out = { id: 1, proTeamId: 1, injuryStatus: "OUT" };
    const back = { id: 2, proTeamId: 1, injuryStatus: "ACTIVE" };
    const played = { 1: [2, 4, 6, 8, 10, 36, 38, 40], 2: [2, 36, 38, 40] };
    const [a, b] = withReturnRamps([out, back], games, [], 41, played);
    // Out with no games missed yet: no ramp (it was ×0.69 when his games were missing).
    expect("returnRamp" in a!).toBe(false);
    // Back after 16 missed: the rest of his 10.
    expect((b as { returnRamp?: unknown[] }).returnRamp?.[0]).toEqual({ day: 42, factor: 0.9092 });
    // No recorded games stored yet: no ramps at all.
    expect(withReturnRamps([out, back], games, [], 41, undefined)).toEqual([out, back]);
  });

  it("factorOn multiplies the context and the ramp", () => {
    const p = {
      context: { adj: [], days: [{ day: 1, factor: 1.1, out: [] }] },
      returnRamp: [
        { day: 46, factor: 0.6888 },
        { day: 47, factor: 1 },
      ],
    };
    expect(factorOn(p, 45)).toBeCloseTo(1.1, 10);
    expect(factorOn(p, 46)).toBeCloseTo(1.1 * 0.6888, 10);
    expect(factorOn(p, 47)).toBeCloseTo(1.1, 10);
  });
});
