import { describe, expect, it } from "vitest";
import type { LeagueSettings, ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import type { InjuryReport } from "@fantasy-copilot/nba-data";
import { dateForScoringPeriod, scoringPeriodsOf } from "@/lib/nba/calendar";
import { irReadyAlert } from "@/lib/nba/alerts";
import {
  bestCut,
  cutOptions,
  cutsToCheck,
  describeReturn,
  ilReturnPlan,
  returnView,
  rosterPlan,
  type CutSims,
} from "@/lib/nba/il-plan";
import { buildDayBoard } from "@/lib/nba/day";
import { compareLost, teamValue, valueContext } from "@/lib/nba/trade";
import { placesOn, projectTeamWeek } from "@/lib/nba/week";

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

/** The roster's totals with no IR return to plan. */
const teamValueOf = (players: RosterPlayer[]) => {
  const v = teamValue(players, valueContext(games, SLOTS, 1, 160, 20));
  return {
    starts: [...v.usage.values()].reduce((a, u) => a + u.starts, 0),
    regular: v.regular,
    playoffs: v.playoffs,
    round1: v.round1,
  };
};

describe("an IR player who can already play (ADR-080)", () => {
  // A full active roster; the guard on IR is Day-To-Day, so no longer allowed there.
  const active = [p(1, "C", 30), p(2, "C", 28), p(3, "C", 26), p(4, "PG", 10)];
  const ready = p(9, "PG", 25, { slot: "IR", injuryStatus: "DAY_TO_DAY" });
  const roster = [...active, ready];
  const data = { games, settings, injuries: [] };
  const plan = rosterPlan(roster, data, 1);

  it("shows the cut his activation needs (it was made silently before)", () => {
    const shown = ilReturnPlan({ roster }, data, 1, undefined, true);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.absence).toBeNull();
    expect(shown[0]!.drop).not.toBeNull();
    expect(describeReturn(shown[0]!)).toMatch(/^PG9 \(IL, can play now\): you'd drop /);
  });

  it("keeps him on IR in today's lineup until someone is cut", () => {
    const board = buildDayBoard({
      roster,
      slotCounts: SLOTS,
      games: games.filter((g) => g.scoringPeriodId === 1).map((g) => ({ ...g, date: 1e13 })),
      scoreboard: [],
      injuries: [],
      now: new Date(0),
    });
    expect(board.rows.find((r) => r.player.id === 9)!.recommendedSlot).toBe("IR");
    expect(board.moves.some((m) => m.playerId === 9)).toBe(false);
  });

  it("counts him from tomorrow, with the cut player gone that day rather than benched", () => {
    const cut = plan[0]!.drop!;
    const w = projectTeamWeek(roster, { ...week, injuries: [] }, plan);
    expect(counted(w)).toEqual([4, 4, 4, 4, 4, 4]);
    expect(w.gamesByDay.get(1)!.has(9)).toBe(false);
    expect(w.gamesByDay.get(2)!.has(9)).toBe(true);
    expect(w.gamesByDay.get(2)!.has(cut.id)).toBe(false);
    const placeOf = placesOn(plan, 1);
    expect([placeOf(ready, 1), placeOf(ready, 2)]).toEqual(["IR", "active"]);
    expect([placeOf(cut, 1), placeOf(cut, 2)]).toEqual(["active", "cut"]);
  });

  it("cuts a surplus center over a weaker player the lineup needs at his position", () => {
    // PG, C, UTIL start. The guard on IR is out of the picture: a wing returns, and the only
    // guard (10 points) is worth more than the third center (26), who'd never start.
    const wing = p(9, "SF", 27, { slot: "IR", injuryStatus: "ACTIVE" });
    const r = rosterPlan([...active, wing], data, 1)[0]!;
    expect(r.drop!.id).not.toBe(4);
    const options = cutOptions(r, [...active, wing], data, 1);
    expect(options[0]!.planned).toBe(true);
    // Without the guard a slot stays empty every night.
    const guard = options.find((o) => o.player.id === 4);
    if (guard) expect(guard.starts).toBeLessThan(options[0]!.starts);
  });

  it("lists a Never drop player only when he'd cost less than the planned cut", () => {
    // The two who'd sit behind the starters (3 and 4) are protected: a starter has to go.
    const keep = new Set([3, 4]);
    const r = rosterPlan(roster, data, 1, keep)[0]!;
    const options = cutOptions(r, roster, data, 1, keep);
    expect(keep.has(r.drop!.id)).toBe(false);
    expect(options.slice(0, 2).map((o) => [o.player.id, o.kept])).toEqual([
      [3, true],
      [4, true],
    ]);
    expect(options[2]!.planned).toBe(true);
    // Unprotected, the plan is the cheapest and no one on the list costs less.
    const free = cutOptions(plan[0]!, roster, data, 1);
    expect(free[0]!.planned).toBe(true);
  });

  describe("Jack's cut counts the weeks he'll play (ADR-083)", () => {
    // Weeks of 7 days from day 1, two regular: days 15-21 are the week a bye skips, 22 on decide
    // the title. Three centers for one slot: one plays only in the regular season, one only in
    // the bye week, one only after it.
    const on = (team: number, days: number[]) =>
      days.map((d) => ({
        gameId: d * 100 + team,
        scoringPeriodId: d,
        date: 0,
        homeProTeamId: team,
        awayProTeamId: 30,
      }));
    const week = (w: number) => scoringPeriodsOf(w);
    const everyDay = [1, 2, 3, 4].flatMap(week);
    const schedule = [
      ...on(1, everyDay),
      ...on(9, everyDay),
      ...on(2, week(3)),
      ...on(3, week(4).slice(0, 3)),
      ...on(4, [1, 2].flatMap(week)),
    ];
    const squad = [p(1, "PG", 30), p(2, "C", 20), p(3, "C", 20), p(4, "C", 25)];
    const back = p(9, "PG", 28, { slot: "IR", injuryStatus: "ACTIVE" });
    const short = { slotCounts: SLOTS, regularSeasonWeeks: 2 } as unknown as LeagueSettings;
    const league = { games: schedule, settings: short, injuries: [] };
    const bye = { regular: 0, round1: 0 };
    const cutOf = (rank?: typeof bye, keep?: Set<number>) =>
      rosterPlan([...squad, back], { ...league, rank }, 1, keep)[0]!.drop!.id;

    it("gives up the bye week's player, where the double-count rule gives up the final's", () => {
      expect(cutOf(undefined, new Set())).toBe(3);
      expect(cutOf(bye, new Set())).toBe(2);
      // And the card lists him first.
      const [r] = ilReturnPlan(
        { roster: [...squad, back] },
        { ...league, rank: bye },
        1,
        new Set(),
        true,
      );
      expect(r!.options![0]).toMatchObject({ planned: true, player: { id: 2 } });
    });

    it("leaves every other team's cut to the double-count rule", () => {
      expect(cutOf(bye)).toBe(3);
    });

    it("still counts regular-season points between cuts that are even in those weeks", () => {
      const parts = (regular: number, round1 = 0) => ({ regular, playoffs: round1, round1 });
      expect(compareLost(parts(10), parts(20), bye)).toBeLessThan(0);
      expect(compareLost(parts(0, 30), parts(20), bye)).toBeGreaterThan(0);
    });
  });

  describe("the cut it recommends, and its card", () => {
    const [r] = ilReturnPlan({ roster }, data, 1, undefined, true);
    const [planned, second, third] = r!.options!;
    const effect = (d: number, se = 0.001) => ({ title: { d, se }, wins: { d: d * 10, se } });
    const sims = (...xs: [number, ReturnType<typeof effect>][]): CutSims => ({
      effects: new Map(xs),
      outlook: { title: 0.25, wins: 12 },
    });

    it("is the plan's until the simulation clearly prefers another", () => {
      expect(bestCut(r!.options!)!.best).toBe(planned);
      // +0.1 points, within two standard errors of the plan.
      const close = sims([second!.player.id, effect(0.001)]);
      expect(bestCut(r!.options!, close.effects)!.best).toBe(planned);
      expect([...bestCut(r!.options!, close.effects)!.even]).toEqual([second!.player.id]);
      const clear = sims([third!.player.id, effect(0.01)]);
      expect(bestCut(r!.options!, clear.effects)!.best).toBe(third);
    });

    it("breaks a tie by the lineup's points, and says the other is about even", () => {
      const both = sims([second!.player.id, effect(0.01)], [third!.player.id, effect(0.011)]);
      const pick = bestCut(r!.options!, both.effects)!;
      expect(pick.best).toBe(second);
      expect([...pick.even]).toEqual([third!.player.id]);
    });

    it("never recommends a Never drop player", () => {
      const options = r!.options!.map((o) => (o === third ? { ...o, kept: true } : o));
      const e = sims([third!.player.id, effect(0.05)]);
      expect(bestCut(options, e.effects)!.best.player.id).toBe(planned!.player.id);
    });

    it("compares the whole team's totals with leaving him on IL", () => {
      const v = returnView(r!, sims([third!.player.id, effect(0.01)], [9, effect(-0.03)]))!;
      expect(v.ready).toBe(true);
      expect(v.cuts[0]).toMatchObject({ id: third!.player.id, best: true, title: 0.26 });
      expect(v.planned).toBe(planned!.player.name);
      expect(v.now.title).toBeCloseTo(0.22);
      // Without him: the best three of the four others every day.
      const without = teamValueOf(active);
      expect(v.now).toMatchObject(without);
      expect(v.cuts.find((c) => c.id === planned!.player.id)!.regular).toBeGreaterThan(
        v.now.regular,
      );
      // Not simulated: no odds, never a guess.
      expect(v.cuts.find((c) => c.id === second!.player.id)!.title).toBeNull();
    });

    it("simulates the other cuts and leaving him on IL, each against the plan", () => {
      const cuts = cutsToCheck([r!]);
      expect(cuts.map((c) => c.drop)).toContain(9);
      expect(cuts.some((c) => c.drop === planned!.player.id)).toBe(false);
      expect(new Set(cuts.map((c) => c.plan))).toEqual(new Set([planned!.player.id]));
    });

    it("alerts once a week, with the recommended cut", () => {
      const v = returnView(r!, sims([third!.player.id, effect(0.01)], [9, effect(-0.03)]))!;
      const a = irReadyAlert(v, 11);
      expect(a.key).toBe("ir-ready:11:9");
      expect(a.body).toContain(`Best cut: ${third!.player.name} (title odds +4.0`);
    });
  });
});
