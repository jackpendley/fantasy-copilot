import { describe, expect, it } from "vitest";
import type { ScoredGame } from "@/lib/nba/accuracy";
import { contextCheck } from "@/lib/nba/context-check";

// Synthetic logged games (not real data).
const g = (
  playerId: number,
  day: string,
  ours: number,
  contextFree: number,
  actual: number,
  more: Partial<ScoredGame> = {},
): ScoredGame => ({
  playerId,
  day,
  ours,
  vegas: null,
  espn: null,
  darko: null,
  actual,
  contextFree,
  contextFactor: 1,
  prior: null,
  returns: null,
  opp: null,
  ...more,
});

describe("the context model's forward check", () => {
  const games = [
    // Before the context was attached: the two are equal, so the window hasn't started.
    g(1, "2026-11-18", 20, 20, 25),
    // From Nov 20: the model is closer for player 1 by 2, for player 2 by 1, then 3.
    g(1, "2026-11-20", 22, 20, 25, { contextFactor: 1.1 }),
    g(2, "2026-11-21", 19, 20, 18),
    g(2, "2026-11-22", 12, 15, 10, { prior: 12 }),
    // After the window: not counted.
    g(1, "2027-01-20", 30, 20, 30, { contextFactor: 1.5 }),
  ];

  it("starts on the first day the model changed a projection and stops after Jan 14", () => {
    const c = contextCheck(games, "2026-12-07");
    expect(c.start).toBe("2026-11-20");
    expect(c.final).toBe(false);
    // Player means: −2 and (−1 − 3) / 2 = −2.
    expect(c.comparison).toMatchObject({ games: 3, players: 2, mean: -2, lo: -2, hi: -2 });
    expect(c.described.factorAbove1).toBeNull();
    expect(c.described.signed.model).toBeCloseTo((-3 + 1 + 2) / 3);
    expect(contextCheck(games, "2027-01-15").final).toBe(true);
  });

  it("counts the shadow candidates from the first logged one, without scoring them", () => {
    const c = contextCheck(
      [...games, g(3, "2026-12-09", 10, 10, 8, { prior: 10.5, returns: 10, opp: 0.97 })],
      "2026-12-10",
    );
    expect(c.shadow).toEqual({ from: "2026-11-22", prior: 1, returns: 0, opp: 1 });
  });
});
