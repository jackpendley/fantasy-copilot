import { describe, expect, it } from "vitest";
import type { LeagueSettings, ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import type { InjuryReport } from "@fantasy-copilot/nba-data";
import { dateForScoringPeriod } from "@/lib/nba/calendar";
import { rosterPlan } from "@/lib/nba/il-plan";
import { projectTeamWeek } from "@/lib/nba/week";

// IR returns in the Matchup projection (ADR-079). Synthetic league, not real data: four active
// spots (PG, C, UTIL, BE) and one IR slot; every pro team plays every day of a 6-day week.
const SLOTS = { PG: 1, C: 1, UTIL: 1, BE: 1, IR: 1 };
const settings = { slotCounts: SLOTS, regularSeasonWeeks: 20 } as unknown as LeagueSettings;
const games: ProGame[] = [];
for (let day = 1; day <= 6; day++)
  for (let t = 1; t <= 30; t += 2)
    games.push({
      gameId: day * 100 + t,
      scoringPeriodId: day,
      date: 0,
      homeProTeamId: t,
      awayProTeamId: t + 1,
    });
const p = (id: number, pos: string, fppg: number, extra: Partial<RosterPlayer> = {}) =>
  ({
    id,
    name: `${pos}${id}`,
    proTeamId: id,
    proTeam: "X",
    positions: [pos],
    slot: "BE",
    injuryStatus: "ACTIVE",
    percentOwned: 0,
    percentChange: 0,
    projection: { avg: fppg, total: fppg * 70, stats: {} },
    season: null,
    last7: null,
    last15: null,
    last30: null,
    ...extra,
  }) as RosterPlayer;
const out = (playerId: number, back: number): InjuryReport => ({
  playerId,
  name: "",
  teamId: null,
  status: "Out",
  short: "",
  long: "",
  date: "",
  returnDate: dateForScoringPeriod(back),
});
const week = { periods: [1, 2, 3, 4, 5, 6], fromPeriod: 1, games, slotCounts: SLOTS };
/** ESPN's return days, as the Matchup passes them (absences of the roster). */
const backOn = (...xs: [number, number][]) => ({ outUntil: new Map(xs) });
const counted = (w: ReturnType<typeof projectTeamWeek>) =>
  [...w.gamesByDay.values()].map((ids) => ids.size);

describe("IR returns in the week projection (ADR-079)", () => {
  // A full active roster and a 40-point center on IR, back on day 3 (ESPN's date).
  const active = [p(1, "C", 30), p(2, "C", 28), p(3, "C", 26), p(4, "PG", 10)];
  const ir = p(9, "C", 40, { slot: "IR", injuryStatus: "OUT" });
  const roster = [...active, ir];
  const injuries = [out(9, 3)];
  const data = { games, settings, injuries };

  it("never counts the IR player without a plan: the roster can't hold him", () => {
    const w = projectTeamWeek(roster, { ...week, injuries, ...backOn([9, 3]) });
    expect(counted(w)).toEqual([4, 4, 4, 4, 4, 4]);
    expect([...w.startsByDay.values()].some((s) => s.has(9))).toBe(false);
  });

  it("activates him on his return and cuts the player the lineup misses least that day", () => {
    const plan = rosterPlan(roster, data, 1);
    expect(plan.map((a) => [a.player.id, a.day, a.drop?.id ?? null])).toEqual([[9, 3, 3]]);
    const w = projectTeamWeek(roster, { ...week, injuries, ...backOn([9, 3]) }, plan);
    // Four players a day, never five: the third center plays days 1-2, the returning one 3-6.
    expect(counted(w)).toEqual([4, 4, 4, 4, 4, 4]);
    expect(w.gamesByDay.get(2)!.has(3)).toBe(true);
    expect(w.gamesByDay.get(3)!.has(3)).toBe(false);
    expect(w.startsByDay.get(3)!.has(9)).toBe(true);
  });

  it("moves a teammate still out to the IR slot instead of cutting anyone", () => {
    // The guard (4) is Out until day 30: he takes the IR slot and no one is cut.
    const swap = [...active.map((x) => (x.id === 4 ? { ...x, injuryStatus: "OUT" } : x)), ir];
    const injured = [...injuries, out(4, 30)];
    const plan = rosterPlan(swap, { ...data, injuries: injured }, 1);
    expect(plan[0]!.drop).toBeNull();
    expect(plan[0]!.toIR?.id).toBe(4);
    const w = projectTeamWeek(
      swap,
      { ...week, injuries: injured, ...backOn([9, 3], [4, 30]) },
      plan,
    );
    // Four on the roster every day: the guard (out) until day 2, the returning center from day 3.
    expect(counted(w)).toEqual([4, 4, 4, 4, 4, 4]);
    expect(w.gamesByDay.get(3)!.has(4)).toBe(false);
    // Day 3's starters: the returning 40 at C and the 30 at UTIL (no healthy guard for PG).
    expect([...w.startsByDay.get(3)!].sort()).toEqual([1, 9]);
  });

  it("a return date that has passed while he's still out means back tomorrow, with the cut then", () => {
    // ESPN's date (day 1) passed on day 2 and he's still listed Out: back on day 3.
    const plan = rosterPlan(roster, { ...data, injuries: [out(9, 1)] }, 2);
    expect(plan.map((a) => [a.player.id, a.day])).toEqual([[9, 3]]);
    expect(plan[0]!.drop).not.toBeNull();
  });
});
