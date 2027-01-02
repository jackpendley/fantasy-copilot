import { describe, expect, it } from "vitest";
import type { ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import { scoringPeriodsOf } from "@/lib/nba/calendar";
import { acceptance, marketContext, marketValue } from "@/lib/nba/market";
import {
  compact,
  runTradeFor,
  runTradeSearch,
  runTradeWith,
  tradeSearchInput,
} from "@/lib/nba/trade-task";
import {
  applyTrade,
  evaluateTrade,
  fillInEligible,
  findTradeTargets,
  rawValue,
  teamValue,
  tradeRank,
  valueContext,
} from "@/lib/nba/trade";

// Synthetic players and schedule: every pro team plays days 1-10. 70 projected games each,
// so every player is worth fppg x 70/82 per game played.
const SLOTS = { PG: 1, C: 1, UTIL: 1, BE: 1 };
const games: ProGame[] = [];
for (let day = 1; day <= 10; day++)
  for (let t = 1; t <= 30; t += 2)
    games.push({
      gameId: day * 100 + t,
      scoringPeriodId: day,
      date: 0,
      homeProTeamId: t,
      awayProTeamId: t + 1,
    });
const p = (id: number, pos: string, fppg: number, dollars = 5): RosterPlayer => ({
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
  market: { adp: null, auctionAvg: dollars, espnRank: null, espnAuction: null, seasonRank: null },
});
const k = 70 / 82;
// regularWeeks 1: days 1-6 are week 1 (regular season), days 7+ count as playoffs.
// Active roster limit is 4 (PG, C, UTIL, BE).
const ctx = valueContext(games, SLOTS, 1, 10, 1);

const mine = [p(1, "C", 30, 20), p(2, "C", 28, 15), p(3, "C", 26, 10), p(4, "PG", 10, 1)];
const theirs = [p(5, "PG", 30, 20), p(6, "PG", 28, 15), p(7, "PG", 26, 10), p(8, "C", 10, 1)];
const market = marketContext([...mine, ...theirs], new Map());

describe("teamValue", () => {
  it("counts the best daily lineup, split into regular season and playoffs", () => {
    const v = teamValue(mine, ctx);
    const perDay = (30 + 28 + 10) * k; // C, UTIL, PG
    expect(v.regular).toBeCloseTo(6 * perDay, 6);
    expect(v.playoffs).toBeCloseTo(4 * perDay, 6);
  });

  it("follows each player's factor for teammates out, day by day (the context-aware projection)", () => {
    // The 10-point guard doubles until day 4 (a teammate back that day); the 26-point center
    // rises 50% from day 5 (a teammate out from then), past the 30.
    const days = (...d: [number, number][]) => ({
      adj: [],
      days: d.map(([day, factor]) => ({ day, factor, out: [] })),
    });
    const guard = { ...mine[3]!, context: days([1, 2], [4, 1]) };
    const center = { ...mine[2]!, context: days([5, 1.5]) };
    const v = teamValue([mine[0]!, mine[1]!, center, guard], ctx);
    // Days 1-3: 30 + 28 + 20; day 4: 30 + 28 + 10; days 5-6 and the playoffs: 39 + 30 + 10.
    expect(v.regular).toBeCloseTo((3 * 78 + 68 + 2 * 79) * k, 6);
    expect(v.playoffs).toBeCloseTo(4 * 79 * k, 6);
  });

  it("drops a fill-in's value from the day the regular he replaced returns", () => {
    // The 30-point center drops to 20 from day 4: from then the 28 and the 26 start ahead of him.
    const fill = { ...mine[0]!, teammateReturn: { day: 4, shift: -10, teammate: "T" } };
    const v = teamValue([fill, ...mine.slice(1)], ctx);
    const before = (30 + 28 + 10) * k;
    const after = (28 + 26 + 10) * k;
    expect(v.regular).toBeCloseTo(3 * before + 3 * after, 6);
    expect(v.playoffs).toBeCloseTo(4 * after, 6);
    // After the last day: no change.
    const late = { ...mine[0]!, teammateReturn: { day: 11, shift: -10, teammate: "T" } };
    expect(teamValue([late, ...mine.slice(1)], ctx).regular).toBeCloseTo(6 * before, 6);
  });
});

describe("teamValue's room in the lineup (roster fit)", () => {
  // Guard-only slots (PG, SG, G), a C and a UTIL; every team plays days 1-10.
  const fitCtx = valueContext(games, { PG: 1, SG: 1, G: 1, C: 1, UTIL: 1, BE: 3 }, 1, 10, 1);
  const guard = (id: number, fppg: number) => ({ ...p(id, "PG", fppg), positions: ["PG", "SG"] });
  const guards = [guard(1, 20), guard(3, 18), guard(5, 16)];
  const bigs = [p(7, "C", 30), p(9, "C", 25), p(11, "C", 22)];

  it("counts room for a guard every day once the third guard goes", () => {
    expect(teamValue([...guards, ...bigs], fitCtx).holes).toEqual({
      guard: 0,
      forward: 0,
      center: 0,
    });
    const thin = teamValue([...guards.slice(0, 2), ...bigs, p(13, "C", 21)], fitCtx);
    expect(thin.holes).toEqual({ guard: 10, forward: 0, center: 0 });
  });

  it("a swingman doesn't decide which slot is open: room counts who could still start", () => {
    // PG, SG, G, F, UTIL with two guards, a SG/SF and one forward: the swingman covers either
    // G or F, so there's room for exactly one more guard or forward, every day.
    const ctx2 = valueContext(games, { PG: 1, SG: 1, G: 1, F: 1, UTIL: 1, BE: 3 }, 1, 10, 1);
    const swing = { ...p(15, "SG", 25), positions: ["SG", "SF"] };
    const v = teamValue([guard(1, 20), guard(3, 18), swing, p(17, "SF", 22)], ctx2);
    expect(v.holes).toEqual({ guard: 10, forward: 10, center: 10 });
  });

  it("an extra center only competes for C and UTIL: no hole filled, none opened", () => {
    const more = teamValue([...guards, ...bigs, p(13, "C", 21)], fitCtx);
    expect(more.holes).toEqual({ guard: 0, forward: 0, center: 0 });
    expect(more.usage.get(13)!.starts).toBe(0);
  });
});

describe("teamValue with injuries", () => {
  it("counts an injured player only from his estimated return", () => {
    const hurt = valueContext(games, SLOTS, 1, 10, 1, new Map([[1, { outUntil: 3 }]]));
    const v = teamValue(mine, hurt);
    // Days 1-2 without the 30-point center: C28, UTIL C26, PG10 = 64; then 68 again.
    expect(v.regular).toBeCloseTo((2 * 64 + 4 * 68) * k, 6);
    expect(v.playoffs).toBeCloseTo(4 * 68 * k, 6);
  });

  it("activates an IR player on return and cuts whoever adds least from then on", () => {
    const ctxIR = valueContext(
      games,
      { ...SLOTS, IR: 1 },
      1,
      10,
      1,
      new Map([[9, { outUntil: 5 }]]),
    );
    const star = { ...p(9, "C", 35), slot: "IR" };
    const v = teamValue([...mine, star], ctxIR);
    // Full roster (4 active): the third center (26, never starting next to 35 and 30) goes.
    expect(v.activations.map((a) => [a.player.id, a.day, a.drop?.id])).toEqual([[9, 5, 3]]);
    // Days 1-4: C30, UTIL C28, PG10 = 68. From day 5: C35, UTIL C30, PG10 = 75.
    expect(v.regular).toBeCloseTo((4 * 68 + 2 * 75) * k, 6);
    expect(v.playoffs).toBeCloseTo(4 * 75 * k, 6);
  });

  it("cuts the player it would miss least, not whoever starts least", () => {
    // Days 1-6 (regular season). G, the only point guard, plays days 2, 4 and 6; B1 and B3 every
    // day; B2 days 2, 4 and 6. The IR center (30) is back on day 1. Lineup: PG, C, UTIL x2.
    const plays: Record<number, number[]> = {
      1: [2, 4, 6],
      2: [1, 2, 3, 4, 5, 6],
      3: [2, 4, 6],
      4: [1, 2, 3, 4, 5, 6],
      9: [1, 2, 3, 4, 5, 6],
    };
    const sched: ProGame[] = Object.entries(plays).flatMap(([id, days]) =>
      days.map((d) => ({
        gameId: d * 100 + Number(id),
        scoringPeriodId: d,
        date: 0,
        homeProTeamId: Number(id),
        awayProTeamId: 50 + Number(id),
      })),
    );
    const c = valueContext(
      sched,
      { PG: 1, C: 1, UTIL: 2, IR: 1 },
      1,
      6,
      1,
      new Map([[9, { outUntil: 1 }]]),
    );
    const roster = [
      p(1, "PG", 20), // G
      p(2, "C", 25), // B1
      p(3, "C", 24), // B2
      p(4, "C", 23), // B3
      { ...p(9, "C", 30), slot: "IR" },
    ];
    const v = teamValue(roster, c);
    // G starts the fewest points (3 x 20) but no one can play point guard for him. Without B2
    // (3 x 24), B3 starts on his days instead: only 3 points lost. B2 goes.
    expect(v.activations.map((a) => a.drop?.id)).toEqual([3]);
    // Days 1, 3, 5: C30, B1 25, B3 23. Days 2, 4, 6: G20 as well.
    expect(v.regular).toBeCloseTo((3 * 78 + 3 * 98) * k, 6);
  });

  it("cuts a player who's out for the season before anyone useful", () => {
    const ctxIR = valueContext(
      games,
      { ...SLOTS, IR: 1 },
      1,
      10,
      1,
      new Map([
        [9, { outUntil: 5 }],
        [4, { outUntil: 99 }],
      ]),
    );
    const v = teamValue([...mine, { ...p(9, "C", 35), slot: "IR" }], ctxIR);
    expect(v.activations[0]!.drop?.id).toBe(4);
  });

  it("moves a teammate still ruled out to the IR slot instead of cutting anyone (ADR-079)", () => {
    // Synthetic: the 10-point guard (4) is Out until day 99, so ESPN lets him onto IR.
    const ctxIR = valueContext(
      games,
      { ...SLOTS, IR: 1 },
      1,
      10,
      1,
      new Map([
        [9, { outUntil: 5 }],
        [4, { outUntil: 99 }],
      ]),
    );
    const out4 = mine.map((x) => (x.id === 4 ? { ...x, injuryStatus: "OUT" } : x));
    const v = teamValue([...out4, { ...p(9, "C", 35), slot: "IR" }], ctxIR);
    expect(v.activations).toHaveLength(1);
    expect(v.activations[0]!.drop).toBeNull();
    expect(v.activations[0]!.toIR?.id).toBe(4);
  });

  it("handles the swapped player's own return later: then someone is cut", () => {
    // He's back on day 8: the roster is full again, so the cheapest goes then, not on day 5.
    const ctxIR = valueContext(
      games,
      { ...SLOTS, IR: 1 },
      1,
      10,
      1,
      new Map([
        [9, { outUntil: 5 }],
        [4, { outUntil: 8 }],
      ]),
    );
    const out4 = mine.map((x) => (x.id === 4 ? { ...x, injuryStatus: "OUT" } : x));
    const v = teamValue([...out4, { ...p(9, "C", 35), slot: "IR" }], ctxIR);
    expect(
      v.activations.map((a) => [a.player.id, a.day, a.drop?.id ?? null, a.toIR?.id ?? null]),
    ).toEqual([
      [9, 5, null, 4],
      [4, 8, 3, null],
    ]);
  });

  it("never cuts a Never drop player for an IR return (ADR-060)", () => {
    const ctxIR = valueContext(
      games,
      { ...SLOTS, IR: 1 },
      1,
      10,
      1,
      new Map([[9, { outUntil: 5 }]]),
    );
    const roster = [...mine, { ...p(9, "C", 35), slot: "IR" }];
    // Unprotected, the third center (3) goes (test above). Protected, the next cheapest does:
    // from day 5 the 28-point center sits behind 35 and 30, so losing him costs nothing.
    expect(teamValue(roster, ctxIR, new Set([3])).activations[0]!.drop?.id).toBe(2);
    // Everyone but the returning player protected: he's the one who can go (ADR-080).
    const all = new Set(mine.map((x) => x.id));
    expect(teamValue(roster, ctxIR, all).activations[0]!.drop?.id).toBe(9);
    // Everyone protected: someone still goes, so the roster never grows (ADR-032).
    expect(teamValue(roster, ctxIR, new Set([...all, 9])).activations[0]!.drop?.id).toBe(3);
  });

  it("drops the returning player himself when the lineup would miss him least (ADR-080)", () => {
    // A 5-point center behind three better ones never starts.
    const ctxIR = valueContext(
      games,
      { ...SLOTS, IR: 1 },
      1,
      10,
      1,
      new Map([[9, { outUntil: 5 }]]),
    );
    const v = teamValue([...mine, { ...p(9, "C", 5), slot: "IR" }], ctxIR);
    expect(v.activations.map((a) => [a.player.id, a.drop?.id])).toEqual([[9, 9]]);
  });

  it("a player who never returns this season needs no roster spot", () => {
    const ctxIR = valueContext(
      games,
      { ...SLOTS, IR: 1 },
      1,
      10,
      1,
      new Map([[9, { outUntil: 99 }]]),
    );
    const v = teamValue([...mine, { ...p(9, "C", 35), slot: "IR" }], ctxIR);
    expect(v.activations).toEqual([]);
    expect(v.regular).toBeCloseTo(teamValue(mine, ctx).regular, 6);
  });
});

describe("evaluateTrade", () => {
  it("finds a positional swap that helps both lineups even at equal value", () => {
    const e = evaluateTrade(
      { teamId: 1, roster: mine },
      { teamId: 2, roster: theirs },
      [mine[2]!],
      [theirs[2]!],
      ctx,
      { market },
    );
    // Third C was benched; the third PG replaces a 10-point PG: +16 a day for both sides.
    expect(e.mine.regular).toBeCloseTo(6 * 16 * k, 6);
    expect(e.mine.playoffs).toBeCloseTo(4 * 16 * k, 6);
    expect(e.theirs.regular).toBeCloseTo(6 * 16 * k, 6);
    expect(e.rawGap).toBeCloseTo(0, 6);
    expect(e.acceptance?.realism).toBe("fair"); // $10 for $10, nothing extra for them
  });
  it("measures raw value as fppg x games", () => {
    expect(rawValue([mine[0]!], ctx)).toBeCloseTo(30 * k * 10, 6);
  });
});

describe("applyTrade (uneven deals)", () => {
  const fa = [p(20, "PG", 18, 1), p(21, "C", 12, 1)];
  it("the side receiving more players drops its least valuable", () => {
    const r = applyTrade(mine, [mine[0]!], [theirs[0]!, theirs[1]!], ctx, fa);
    expect(r.moves.dropped.map((x) => x.id)).toEqual([4]); // the 10-point PG goes
    expect(r.roster.filter((x) => x.slot !== "IR")).toHaveLength(4);
  });
  it("the side receiving fewer adds the best free agents, never the same one twice", () => {
    const taken = new Set<number>();
    const a = applyTrade(theirs, [theirs[0]!, theirs[1]!], [mine[0]!], ctx, fa, taken);
    const b = applyTrade(theirs, [theirs[0]!, theirs[1]!], [mine[0]!], ctx, fa, taken);
    expect(a.moves.added.map((x) => x.id)).toEqual([20]);
    expect(b.moves.added.map((x) => x.id)).toEqual([21]);
  });
});

describe("free-agent fill-ins and availability (ADR-078)", () => {
  // Synthetic: a 60-day schedule, every pro team playing daily; today is day 20, so every team
  // has played 19 games. Jack sends two players for one and must fill a spot.
  const long: ProGame[] = [];
  for (let day = 1; day <= 60; day++)
    for (let t = 1; t <= 30; t += 2)
      long.push({
        gameId: day * 100 + t,
        scoringPeriodId: day,
        date: 0,
        homeProTeamId: t,
        awayProTeamId: t + 1,
      });
  const played = (pl: RosterPlayer, gp: number): RosterPlayer => ({
    ...pl,
    season: { avg: pl.projection!.avg, total: pl.projection!.avg! * gp, stats: { GP: gp } },
  });
  const healthy = played(p(20, "PG", 18, 1), 19);
  const star = played(p(21, "PG", 40, 1), 17); // out 2 days
  const seasonOut = played(p(22, "PG", 45, 1), 5); // ESPN's date (or Jack's call) past the season
  const sliding = played(p(23, "C", 35, 1), 0); // out all season, ESPN says back in 5 days
  const ramped = { ...played(p(24, "PG", 38, 1), 3), returnRamp: [{ day: 25, factor: 0.69 }] };
  const longOut = played(p(25, "PG", 42, 1), 12); // back in 20 days
  const injured = new Map([
    [21, { outUntil: 22 }],
    [22, { outUntil: 61 }],
    [23, { outUntil: 25 }],
    [24, { outUntil: 25 }],
    [25, { outUntil: 40 }],
  ]);
  const c = valueContext(long, SLOTS, 20, 60, 6, injured);

  it("counts raw value only from a player's estimated return", () => {
    expect(rawValue([star], c)).toBeCloseTo(40 * k * 39, 6); // days 22-60
    expect(rawValue([seasonOut], c)).toBe(0);
    expect(rawValue([healthy], c)).toBeCloseTo(18 * k * 41, 6);
  });

  it("lets only healthy players and short, ordinary absences fill a spot", () => {
    expect(fillInEligible(healthy, c)).toBe(true);
    expect(fillInEligible(star, c)).toBe(true);
    expect(fillInEligible(seasonOut, c)).toBe(false);
    expect(fillInEligible(sliding, c)).toBe(false); // no games while his team played 19
    expect(fillInEligible(ramped, c)).toBe(false); // a 15+ game absence (return ramp)
    expect(fillInEligible(longOut, c)).toBe(false); // 20 days away
  });

  it("adds the elite player back in two days, never the season-long absences", () => {
    const fa = [seasonOut, sliding, ramped, longOut, healthy, star];
    const r = applyTrade(mine, [mine[0]!, mine[1]!], [theirs[0]!], c, fa);
    expect(r.moves.added.map((x) => x.id)).toEqual([21]);
    const two = applyTrade(mine, [mine[0]!, mine[1]!, mine[2]!], [theirs[0]!], c, fa);
    expect(two.moves.added.map((x) => x.id)).toEqual([21, 20]);
  });

  it("adds no one rather than a player who can't play", () => {
    const r = applyTrade(mine, [mine[0]!, mine[1]!], [theirs[0]!], c, [seasonOut, sliding]);
    expect(r.moves.added).toEqual([]);
  });

  it("survives the trip to the worker as JSON", () => {
    const back = JSON.parse(JSON.stringify({ t: c.teamGamesBefore })).t;
    expect(fillInEligible(sliding, { ...c, teamGamesBefore: back })).toBe(false);
  });
});

describe("applyTrade edge cases", () => {
  it("cuts by lineup value on the roster after the trade, not before", () => {
    // Jack's only guard (PG10) is worth a lot before the deal and nothing once two better
    // guards arrive; the third center is benched either way but has more raw points.
    const e = evaluateTrade(
      { teamId: 1, roster: mine },
      { teamId: 2, roster: theirs },
      [mine[0]!],
      [theirs[1]!, theirs[2]!],
      ctx,
    );
    expect(e.moves.mine.dropped.map((x) => x.id)).toEqual([4]);
    expect(e.fits).toBe(true);
  });

  it("puts a ruled-out arrival on an open IL slot instead of cutting someone", () => {
    const ctxIR = valueContext(games, { ...SLOTS, IR: 1 }, 1, 10, 1);
    const hurt = { ...theirs[1]!, injuryStatus: "OUT" };
    const r = applyTrade(mine, [mine[0]!], [hurt, theirs[2]!], ctxIR);
    expect(r.moves.toIL.map((x) => x.id)).toEqual([hurt.id]);
    expect(r.moves.dropped).toEqual([]);
    expect(r.roster.find((x) => x.id === hurt.id)?.slot).toBe("IR");
    // IL already full: back to a cut.
    const full = applyTrade(
      [...mine, { ...p(9, "C", 5), slot: "IR" }],
      [mine[0]!],
      [hurt, theirs[2]!],
      ctxIR,
    );
    expect(full.moves.toIL).toEqual([]);
    expect(full.moves.dropped).toHaveLength(1);
  });

  it("never cuts a player just received, and flags a deal that can't fit", () => {
    const tiny = valueContext(games, { C: 1 }, 1, 10, 1); // one roster spot
    const e = evaluateTrade(
      { teamId: 1, roster: [mine[0]!] },
      { teamId: 2, roster: theirs },
      [mine[0]!],
      [theirs[0]!, theirs[1]!],
      tiny,
    );
    expect(e.moves.mine.dropped).toEqual([]);
    expect(e.fits).toBe(false);
  });

  it("keeps the active roster at the limit after any trade shape (randomized)", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pool = Array.from({ length: 40 }, (_, i) =>
      p(100 + i, ["PG", "C"][i % 2]!, 5 + rand() * 30),
    );
    for (let t = 0; t < 200; t++) {
      const shuffled = [...pool].sort(() => rand() - 0.5);
      const a = shuffled.slice(0, 4);
      const b = shuffled.slice(4, 8);
      const free = shuffled.slice(8, 14);
      const give = a.slice(0, 1 + Math.floor(rand() * 3));
      const get = b.slice(0, 1 + Math.floor(rand() * 3));
      const e = evaluateTrade({ teamId: 1, roster: a }, { teamId: 2, roster: b }, give, get, ctx, {
        freeAgents: free,
      });
      const after = applyTrade(a, give, get, ctx, free, new Set(), "exact");
      expect(after.roster.filter((x) => x.slot !== "IR")).toHaveLength(4);
      expect(after.moves.dropped.some((d) => get.some((g) => g.id === d.id))).toBe(false);
      expect(e.fits).toBe(true);
    }
  });
});

describe("market value and acceptance", () => {
  it("blends ESPN auction prices with this league's draft slot", () => {
    const pool = [p(30, "C", 40, 60), p(31, "C", 30, 30), p(32, "C", 20, 10)];
    const ctxDraft = marketContext(pool, new Map([[32, 1]])); // drafted 1st overall here
    // ESPN says $10, but this league took him 1st (the $60 slot): average $35.
    expect(marketValue(pool[2]!, ctxDraft)).toBeCloseTo(35, 6);
    expect(marketValue(pool[0]!, ctxDraft)).toBeCloseTo(60, 6);
  });
  it("rejects a star for a scrub even when projections call it even", () => {
    // Same projection, very different market: the Brown-for-Collins case.
    const star = p(40, "SF", 24, 20);
    const scrub = p(41, "PF", 24.6, 2);
    const a = acceptance([star], [scrub], 0, market);
    expect(a.realism).toBe("long shot");
  });
  it("asks for a premium when the partner consolidates away his best player", () => {
    const best = p(50, "C", 40, 30);
    const fair = acceptance([best], [p(51, "C", 20, 16.5), p(52, "C", 20, 16.5)], 0, market);
    const short = acceptance([best], [p(53, "C", 20, 14), p(54, "C", 20, 14)], 0, market);
    expect(fair.required).toBeCloseTo(33, 6); // $30 + 10%
    expect(fair.realism).not.toBe("long shot");
    expect(short.realism).toBe("long shot"); // $28 for $30 + premium
  });
  it("calls it likely when they gain market value and their lineup improves", () => {
    expect(acceptance([p(60, "C", 20, 10)], [p(61, "C", 20, 12)], 5, market).realism).toBe(
      "likely",
    );
  });
});

describe("ranking ideas by the playoff weeks a team plays (ADR-081)", () => {
  // Synthetic schedule: one regular-season week, then the quarterfinal, semifinal and final.
  // Everyone plays days 1-3; team 21 then has 4 games in the quarterfinal week, team 22 has 3
  // in the final week.
  const [quarter, , final] = [2, 3, 4].map(scoringPeriodsOf);
  const game = (day: number, home: number, away = 40): ProGame => ({
    gameId: day * 100 + home,
    scoringPeriodId: day,
    date: 0,
    homeProTeamId: home,
    awayProTeamId: away,
  });
  const schedule = [
    ...[1, 2, 3].flatMap((d) => [game(d, 20), game(d, 21), game(d, 22)]),
    ...quarter!.slice(0, 4).map((d) => game(d, 21)),
    ...final!.slice(0, 3).map((d) => game(d, 22)),
  ];
  const base = valueContext(schedule, { PG: 1, BE: 1 }, 1, final!.at(-1)!, 1);
  const on = (x: RosterPlayer, proTeamId: number) => ({ ...x, proTeamId });
  const me = { teamId: 1, roster: [on(p(1, "PG", 30, 10), 20)] };
  const others = [
    { teamId: 2, roster: [on(p(2, "PG", 30, 10), 21)] },
    { teamId: 3, roster: [on(p(3, "PG", 30, 10), 22)] },
  ];
  const mkt = marketContext([...me.roster, ...others.flatMap((o) => o.roster)], new Map());
  const partners = (rank?: ReturnType<typeof tradeRank>) =>
    findTradeTargets(me, others, { ...base, rank }, mkt).map((i) => i.partnerId);

  it("splits the first playoff week's points from the rest", () => {
    const v = teamValue(others[0]!.roster, base);
    expect(v.playoffs).toBeCloseTo(4 * 30 * k, 6);
    expect(v.round1).toBeCloseTo(v.playoffs, 6);
    expect(teamValue(others[1]!.roster, base).round1).toBe(0);
  });

  it("with a near-certain bye, games in the first playoff week don't count", () => {
    expect(partners()).toEqual([2, 3]);
    expect(partners(tradeRank({ bye: 0.98, playoffs: 1 }))).toEqual([3]);
  });

  it("the week comes back as the bye slips", () => {
    expect(partners(tradeRank({ bye: 0.1, playoffs: 1 }))).toEqual([2, 3]);
  });

  it("uses the double-count rule without odds or when the playoffs aren't nearly sure", () => {
    expect(tradeRank(null)).toBeUndefined();
    expect(tradeRank({ playoffs: 1 })).toBeUndefined();
    expect(tradeRank({ bye: 0.3, playoffs: 0.8 })).toBeUndefined();
    expect(tradeRank({ bye: 0.5, playoffs: 1 })).toEqual({ regular: 0, round1: 0.5 });
  });

  it("the worker's JSON input ranks the same way", () => {
    const rank = tradeRank({ bye: 0.98, playoffs: 1 });
    const input = tradeSearchInput(me, others, { ...base, rank }, mkt, []);
    expect(runTradeSearch(JSON.parse(JSON.stringify(input))).map((i) => i.partnerId)).toEqual([3]);
  });
});

describe("findTradeTargets", () => {
  it("finds a 2-for-1 that only works with the free agent who fills the open spot", () => {
    // Two $23 centers for a $40 star; Jack then adds an 18-point free-agent guard.
    // (Ids double as pro teams 11-19, which play every day of the synthetic schedule.)
    const jack = [p(11, "C", 20, 23), p(12, "C", 20, 23), p(13, "PG", 10, 1), p(14, "PG", 9, 1)];
    const rival = [p(15, "C", 40, 40), p(16, "PG", 5, 1), p(17, "PG", 4, 1), p(18, "C", 3, 1)];
    const free = [p(19, "PG", 18, 1)];
    const ideas = findTradeTargets(
      { teamId: 1, roster: jack },
      [{ teamId: 2, roster: rival }],
      ctx,
      marketContext([...jack, ...rival, ...free], new Map()),
      free,
    );
    const twoForOne = ideas.find((i) => i.give.length === 2 && i.get.length === 1);
    expect(twoForOne).toBeDefined();
    expect(twoForOne!.get.map((x) => x.id)).toEqual([15]);
    expect(twoForOne!.moves.mine.added.map((x) => x.id)).toEqual([19]);
    expect(twoForOne!.acceptance?.realism).toBe("fair");
  });

  it("suggests the positional swap and never a lopsided market deal", () => {
    const ideas = findTradeTargets(
      { teamId: 1, roster: mine },
      [{ teamId: 2, roster: theirs }],
      ctx,
      market,
    );
    expect(ideas.length).toBeGreaterThan(0);
    // Gives up a center, gets a point guard, at about even market value.
    const top = ideas[0]!;
    expect(top.partnerId).toBe(2);
    expect(top.give.every((x) => x.positions[0] === "C")).toBe(true);
    expect(top.get.some((x) => x.positions[0] === "PG")).toBe(true);
    for (const i of ideas) expect(i.acceptance?.realism).not.toBe("long shot");
    // Never their $20 guard for Jack's $1 guard.
    expect(
      ideas.some((i) => i.get.some((x) => x.id === 5) && i.give.every((x) => x.id === 4)),
    ).toBe(false);
  });
});

describe("protected players (ADR-060)", () => {
  it("never offers a not-for-trade player", () => {
    const all = findTradeTargets(
      { teamId: 1, roster: mine },
      [{ teamId: 2, roster: theirs }],
      ctx,
      market,
    );
    const offered = new Set(all.flatMap((i) => i.give.map((x) => x.id)));
    expect(offered.size).toBeGreaterThan(0);
    const keep = [...offered][0]!;
    const ideas = findTradeTargets(
      { teamId: 1, roster: mine, noTrade: [keep] },
      [{ teamId: 2, roster: theirs }],
      ctx,
      market,
    );
    expect(ideas.some((i) => i.give.some((x) => x.id === keep))).toBe(false);
  });

  it("never cuts a never-drop player to make room", () => {
    const fa = [p(20, "PG", 18, 1)];
    // Without protection the 10-point PG (4) is cut; protected, someone else goes.
    const r = applyTrade(
      mine,
      [mine[0]!],
      [theirs[0]!, theirs[1]!],
      ctx,
      fa,
      new Set(),
      undefined,
      new Set([4]),
    );
    expect(r.moves.dropped.map((x) => x.id)).not.toContain(4);
    expect(r.moves.dropped).toHaveLength(1);
  });
});

describe("the trade search as a worker task", () => {
  it("finds exactly the same ideas from its JSON input", () => {
    // The 2-for-1 case above, with an injury so the context's absences go through JSON too.
    const jack = [p(11, "C", 20, 23), p(12, "C", 20, 23), p(13, "PG", 10, 1), p(14, "PG", 9, 1)];
    const rival = [p(15, "C", 40, 40), p(16, "PG", 5, 1), p(17, "PG", 4, 1), p(18, "C", 3, 1)];
    const free = [p(19, "PG", 18, 1)];
    const hurt = valueContext(games, SLOTS, 1, 10, 1, new Map([[14, { outUntil: 4 }]]));
    const mkt = marketContext([...jack, ...rival, ...free], new Map([[15, 3]]));
    const me = { teamId: 1, roster: jack };
    const others = [{ teamId: 2, roster: rival }];
    const direct = findTradeTargets(me, others, hurt, mkt, free).map(compact);
    const input = JSON.parse(JSON.stringify(tradeSearchInput(me, others, hurt, mkt, free)));
    expect(direct.length).toBeGreaterThan(0);
    expect(runTradeSearch(input)).toEqual(direct);
  });

  it("finds packages that get a watched player, and only those (the Interested list)", () => {
    const jack = [p(11, "C", 20, 23), p(12, "C", 20, 23), p(13, "PG", 10, 1), p(14, "PG", 9, 1)];
    const rival = [p(15, "C", 40, 40), p(16, "PG", 5, 1), p(17, "PG", 4, 1), p(18, "C", 3, 1)];
    const free = [p(19, "PG", 18, 1)];
    const mkt = marketContext([...jack, ...rival, ...free], new Map());
    const input = JSON.parse(
      JSON.stringify(
        tradeSearchInput(
          { teamId: 1, roster: jack },
          [{ teamId: 2, roster: rival }],
          ctx,
          mkt,
          free,
        ),
      ),
    );
    const out = runTradeFor({ ...input, targets: [15, 999] });
    expect(Object.keys(out)).toEqual(["15"]); // 999 isn't on a roster
    expect(out[15]!.length).toBeGreaterThan(0);
    expect(out[15]!.length).toBeLessThanOrEqual(3);
    for (const i of out[15]!) expect(i.get).toContain(15);
    // Never giving a protected player.
    const kept = runTradeFor({ ...input, me: { ...input.me, noTrade: [11, 12] }, targets: [15] });
    for (const i of kept[15] ?? []) expect(i.give.some((id) => id === 11 || id === 12)).toBe(false);
  });

  it("finds trades with one team only (the Trades page's per-team search)", () => {
    const jack = [p(11, "C", 20, 23), p(12, "C", 20, 23), p(13, "PG", 10, 1), p(14, "PG", 9, 1)];
    const rival = [p(15, "C", 40, 40), p(16, "PG", 5, 1), p(17, "PG", 4, 1), p(18, "C", 3, 1)];
    const other = [p(21, "C", 40, 40), p(22, "PG", 5, 1), p(23, "PG", 4, 1), p(24, "C", 3, 1)];
    const free = [p(19, "PG", 18, 1)];
    const mkt = marketContext([...jack, ...rival, ...other, ...free], new Map([[21, 3]]));
    const input = JSON.parse(
      JSON.stringify(
        tradeSearchInput(
          { teamId: 1, roster: jack },
          [
            { teamId: 2, roster: rival },
            { teamId: 3, roster: other },
          ],
          ctx,
          mkt,
          free,
        ),
      ),
    );
    const out = runTradeWith({ ...input, partnerId: 3 });
    expect(out.partnerId).toBe(3);
    expect(out.ideas.length).toBeGreaterThan(0);
    for (const i of out.ideas) expect(i.partnerId).toBe(3);
    expect(runTradeWith({ ...input, partnerId: 9 }).ideas).toEqual([]);
  });
});
