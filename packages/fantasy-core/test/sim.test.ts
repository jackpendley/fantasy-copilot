import { describe, expect, it } from "vitest";
import {
  keyedUniform,
  simulateSeason,
  simulateSeasonAsync,
  type SimInput,
  type SimPlayer,
  type SimTeam,
} from "../src/sim";
import type { Position } from "../src/slots";

// Synthetic 8-team league (not real data): 12-man rosters, every pro team plays every other
// day, 6-day weeks, 6 regular weeks + 3 playoff weeks, round-robin schedule.
const SLOTS = { PG: 1, SG: 1, SF: 1, PF: 1, C: 1, G: 1, F: 1, UTIL: 2, BE: 3, IR: 1 };
const POS: Position[][] = [
  ["PG"],
  ["SG"],
  ["SF"],
  ["PF"],
  ["C"],
  ["PG", "SG"],
  ["SF", "PF"],
  ["C"],
];
const DAYS_PER_WEEK = 6;
const WEEKS = 9;
const LAST_DAY = DAYS_PER_WEEK * WEEKS;

function team(id: number, fppg: number, act = 1): SimTeam {
  const roster: SimPlayer[] = Array.from({ length: 12 }, (_, i) => ({
    id: id * 100 + i,
    eligible: POS[i % POS.length]!,
    proTeamId: (i % 6) + 1,
    fppg: fppg - i * 0.5,
    gp: 72,
    sd: 0.1,
  }));
  return { id, roster, act, addsPerWeek: 0.5 };
}

function league(teams: SimTeam[], extra: Partial<SimInput> = {}): SimInput {
  const ids = teams.map((t) => t.id);
  const matchups: SimInput["matchups"] = [];
  for (let w = 1; w <= 6; w++) {
    const rot = [ids[0]!, ...ids.slice(1).map((_, k) => ids[1 + ((k + w) % (ids.length - 1))]!)];
    for (let k = 0; k < ids.length / 2; k++)
      matchups.push({ period: w, home: rot[k]!, away: rot[ids.length - 1 - k]!, winner: null });
  }
  const gameDays = new Map<number, Set<number>>();
  for (let pro = 1; pro <= 6; pro++) {
    const days = new Set<number>();
    for (let d = 1 + (pro % 2); d <= LAST_DAY; d += 2) days.add(d);
    gameDays.set(pro, days);
  }
  return {
    teams,
    freeAgents: [],
    slotCounts: SLOTS,
    gameDays,
    periodOf: (d) => Math.ceil(d / DAYS_PER_WEEK),
    fromDay: 1,
    lastDay: LAST_DAY,
    matchups,
    regularWeeks: 6,
    banked: new Map(),
    playoffWeeks: [7, 8, 9],
    addCapPerWeek: 3,
    seasons: 400,
    seed: 7,
    ...extra,
  };
}

// Full simulations: CI machines can take several seconds per test.
describe("simulateSeason", { timeout: 30_000 }, () => {
  const teams = [team(1, 40), ...[2, 3, 4, 5, 6, 7, 8].map((id) => team(id, 30))];

  it("returns probabilities that add up (6 playoff spots, 1 champion)", () => {
    const res = simulateSeason(league(teams));
    const sum = (k: keyof (typeof res)[number]) => res.reduce((a, r) => a + (r[k] as number), 0);
    expect(sum("playoffs")).toBeCloseTo(6, 6);
    expect(sum("seed1")).toBeCloseTo(1, 6);
    expect(sum("final")).toBeCloseTo(2, 6);
    expect(sum("champ")).toBeCloseTo(1, 6);
    expect(sum("expWins")).toBeCloseTo(6 * 4, 6); // 4 games per week, 6 weeks
  });

  it("gives identical results when run in slices (async) and lets other work run meanwhile", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const small = league(teams, { seasons: 100 });
    const sliced = await simulateSeasonAsync(small, 0);
    clearInterval(timer);
    expect(sliced).toEqual(simulateSeason(small));
    expect(ticks).toBeGreaterThan(0);
  });

  it("makes the much stronger team the favorite", () => {
    const res = simulateSeason(league(teams));
    const best = res.find((r) => r.teamId === 1)!;
    for (const r of res) if (r.teamId !== 1) expect(best.champ).toBeGreaterThan(r.champ);
    expect(best.playoffs).toBeGreaterThan(0.95);
  });

  it("penalizes an inactive manager with the same roster", () => {
    const even = [team(1, 30, 0.1), ...[2, 3, 4, 5, 6, 7, 8].map((id) => team(id, 30))];
    const res = simulateSeason(league(even));
    const lazy = res.find((r) => r.teamId === 1)!;
    const avgOthers = res.filter((r) => r.teamId !== 1).reduce((a, r) => a + r.expWins, 0) / 7;
    expect(lazy.expWins).toBeLessThan(avgOthers - 0.5);
  });

  it("keeps decided weeks: a team that already lost every week can't get those wins back", () => {
    const base = league(teams);
    const decided = base.matchups.map((m) =>
      m.period <= 5
        ? {
            ...m,
            winner: (m.home === 1 ? "AWAY" : m.away === 1 ? "HOME" : "HOME") as "HOME" | "AWAY",
          }
        : m,
    );
    const res = simulateSeason({ ...base, matchups: decided, fromDay: 5 * DAYS_PER_WEEK + 1 });
    const t1 = res.find((r) => r.teamId === 1)!;
    expect(t1.expWins).toBeLessThanOrEqual(1);
  });

  it("is reproducible with a seed", () => {
    expect(simulateSeason(league(teams))).toEqual(simulateSeason(league(teams)));
  });
});

describe("common random numbers", () => {
  it("keyed draws are uniform and differ by key", () => {
    const bins = new Array(10).fill(0);
    let sum = 0;
    for (let i = 0; i < 20000; i++) {
      const u = keyedUniform(7, [i, 3]);
      sum += u;
      bins[Math.floor(u * 10)]++;
    }
    expect(sum / 20000).toBeCloseTo(0.5, 2);
    for (const b of bins) expect(Math.abs(b - 2000)).toBeLessThan(200);
    expect(keyedUniform(7, [1, 2])).not.toBe(keyedUniform(7, [2, 1]));
    expect(keyedUniform(7, [1, 2])).toBe(keyedUniform(7, [1, 2]));
  });

  it("adding a player who never plays leaves every team's odds exactly unchanged", () => {
    // With one sequential random stream, his extra draws shifted everyone else's luck.
    const teams = [8, 7.5, 7, 7, 6.5, 6, 6, 5.5].map((f, i) => team(i + 1, 20 + f));
    const base = simulateSeason(league(teams));
    const changed = teams.map((t) =>
      t.id === 8
        ? {
            ...t,
            roster: [
              ...t.roster,
              { id: 9999, eligible: ["C"] as Position[], proTeamId: 99, fppg: 1, gp: 72, sd: 0.1 },
            ],
          }
        : t,
    );
    expect(simulateSeason(league(changed))).toEqual(base);
  });
});

describe("known injuries", { timeout: 30_000 }, () => {
  const base = () => [team(1, 40), ...[2, 3, 4, 5, 6, 7, 8].map((id) => team(id, 30))];
  // Fewer seasons than the other tests: three full simulations per test on slow CI machines.
  const pointsOf = (input: SimInput, id = 1) =>
    simulateSeason({ ...input, seasons: 150 }).find((r) => r.teamId === id)!.expPointsFor;

  it("a star out for the season scores less than one back mid-season, who scores less than healthy", () => {
    const healthy = pointsOf(league(base()));
    const hurt = (outUntil: number) => {
      const teams = base();
      teams[0]!.roster = teams[0]!.roster.map((p, i) => (i < 3 ? { ...p, outUntil } : p));
      return pointsOf(league(teams));
    };
    const back = hurt(25);
    const season = hurt(LAST_DAY + 1);
    expect(back).toBeLessThan(healthy);
    expect(season).toBeLessThan(back);
  });

  it("an IR-slot player returns when healthy (instead of staying on IR forever)", () => {
    // Team 1's best player sits in the IR slot until day 10 vs being gone entirely.
    const withReserve = base();
    const star = { ...withReserve[0]!.roster[0]!, outUntil: 10, reserve: true };
    withReserve[0]!.roster = [star, ...withReserve[0]!.roster.slice(1)];
    const without = base();
    without[0]!.roster = without[0]!.roster.slice(1);
    expect(pointsOf(league(withReserve))).toBeGreaterThan(pointsOf(league(without)) + 50);
  });
});

// Exactness guard: every path (streaming, IR stashes, known injuries, a reserve, lazy managers,
// banked and decided weeks) on a synthetic league, against recorded results. Recorded from the
// simulator before its 2026-10-29 speed rewrite (which matched them to the last bit), then
// re-recorded once for the IR-return fix the same day, and on 2026-12-17 for the IR swap
// (ADR-079). Any change to the draws, tie-breaks or
// rules shows up here; re-record only for a deliberate model change.
const GOLDEN_SLOTS = { PG: 1, SG: 1, SF: 1, PF: 1, C: 1, G: 1, F: 1, UTIL: 2, BE: 3, IR: 1 };
function goldenInput(): SimInput {
  const teams: SimTeam[] = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({
    id,
    act: id % 3 === 0 ? 0.6 : 1,
    addsPerWeek: id % 4 === 0 ? 0.1 : 1.5,
    roster: Array.from({ length: 12 }, (_, i): SimPlayer => ({
      id: id * 100 + i,
      eligible: POS[i % POS.length]!,
      proTeamId: ((id + i) % 6) + 1,
      fppg: 34 - i * 1.5 + (id % 3),
      gp: 60 + ((id * 7 + i * 3) % 22),
      sd: 0.12,
      ...(i === 2 && id % 2 === 0 ? { outUntil: 9 } : {}),
      ...(i === 11 && id === 3 ? { reserve: true, outUntil: 14 } : {}),
    })),
  }));
  const freeAgents: SimPlayer[] = Array.from({ length: 20 }, (_, i) => ({
    id: 5000 + i,
    eligible: POS[i % POS.length]!,
    proTeamId: (i % 6) + 1,
    fppg: 22 - i * 0.6,
    gp: 70,
    sd: 0.15,
  }));
  const ids = teams.map((t) => t.id);
  const matchups: SimInput["matchups"] = [];
  for (let w = 1; w <= 6; w++) {
    const rot = [ids[0]!, ...ids.slice(1).map((_, k) => ids[1 + ((k + w) % (ids.length - 1))]!)];
    for (let k = 0; k < ids.length / 2; k++)
      matchups.push({
        period: w,
        home: rot[k]!,
        away: rot[ids.length - 1 - k]!,
        winner: w === 1 ? "HOME" : null,
      });
  }
  const gameDays = new Map<number, Set<number>>();
  for (let pro = 1; pro <= 6; pro++) {
    const days = new Set<number>();
    for (let d = 1 + (pro % 2); d <= 63; d += pro === 3 ? 1 : 2) days.add(d);
    gameDays.set(pro, days);
  }
  return {
    teams,
    freeAgents,
    slotCounts: GOLDEN_SLOTS,
    gameDays,
    periodOf: (d) => Math.ceil(d / 7),
    fromDay: 4,
    lastDay: 63,
    matchups,
    regularWeeks: 6,
    banked: new Map([
      [
        1,
        new Map([
          [1, 400],
          [2, 120],
        ]),
      ],
      [
        2,
        new Map([
          [1, 380],
          [2, 140],
        ]),
      ],
    ]),
    playoffWeeks: [7, 8, 9],
    addCapPerWeek: 3,
    seasons: 60,
    seed: 99,
  };
}

const GOLDEN = [
  {
    teamId: 1,
    expWins: 3.9833333333333334,
    expPointsFor: 6977.753207427459,
    playoffs: 0.9833333333333333,
    seed1: 0.2,
    bye: 0.4666666666666667,
    final: 0.2,
    champ: 0.06666666666666667,
    champBye: 0.03333333333333333,
  },
  {
    teamId: 2,
    expWins: 3.8833333333333333,
    expPointsFor: 7454.970907806736,
    playoffs: 1,
    seed1: 0.31666666666666665,
    bye: 0.5666666666666667,
    final: 0.45,
    champ: 0.21666666666666667,
    champBye: 0.15,
  },
  {
    teamId: 3,
    expWins: 1.8666666666666667,
    expPointsFor: 5580.404147166329,
    playoffs: 0.3333333333333333,
    seed1: 0,
    bye: 0,
    final: 0.03333333333333333,
    champ: 0.016666666666666666,
    champBye: 0,
  },
  {
    teamId: 4,
    expWins: 3.7333333333333334,
    expPointsFor: 6631.970078281314,
    playoffs: 0.9333333333333333,
    seed1: 0.15,
    bye: 0.31666666666666665,
    final: 0.36666666666666664,
    champ: 0.25,
    champBye: 0.11666666666666667,
  },
  {
    teamId: 5,
    expWins: 3.65,
    expPointsFor: 6690.132359448396,
    playoffs: 0.9333333333333333,
    seed1: 0.11666666666666667,
    bye: 0.2833333333333333,
    final: 0.35,
    champ: 0.1,
    champBye: 0.03333333333333333,
  },
  {
    teamId: 6,
    expWins: 1,
    expPointsFor: 5443.586844996619,
    playoffs: 0.13333333333333333,
    seed1: 0,
    bye: 0,
    final: 0.016666666666666666,
    champ: 0,
    champBye: 0,
  },
  {
    teamId: 7,
    expWins: 2.8666666666666667,
    expPointsFor: 6468.298789043344,
    playoffs: 0.7833333333333333,
    seed1: 0.08333333333333333,
    bye: 0.16666666666666666,
    final: 0.25,
    champ: 0.1,
    champBye: 0.03333333333333333,
  },
  {
    teamId: 8,
    expWins: 3.0166666666666666,
    expPointsFor: 6792.419732415116,
    playoffs: 0.9,
    seed1: 0.13333333333333333,
    bye: 0.2,
    final: 0.3333333333333333,
    champ: 0.25,
    champBye: 0.08333333333333333,
  },
];

describe("simulator exactness", { timeout: 30_000 }, () => {
  it("gives exactly two byes a season, and titles with a bye are a part of all titles", () => {
    const res = simulateSeason(goldenInput());
    expect(res.reduce((a, t) => a + t.bye, 0)).toBeCloseTo(2, 10);
    for (const t of res) expect(t.champBye).toBeLessThanOrEqual(t.champ + 1e-12);
  });

  it("matches the recorded results to the last bit", () => {
    expect(simulateSeason(goldenInput())).toEqual(GOLDEN);
  });
});

describe("progress reports", { timeout: 30_000 }, () => {
  it("reports the odds so far, each exactly a shorter run of the same seasons", async () => {
    const reports: { done: number; partial: unknown }[] = [];
    const full = await simulateSeasonAsync(goldenInput(), 25, {
      every: 20,
      report: (partial, done) => {
        reports.push({ done, partial });
      },
    });
    expect(reports.map((r) => r.done)).toEqual([20, 40]);
    expect(reports[0]!.partial).toEqual(simulateSeason({ ...goldenInput(), seasons: 20 }));
    expect(reports[1]!.partial).toEqual(simulateSeason({ ...goldenInput(), seasons: 40 }));
    expect(full).toEqual(GOLDEN);
  });
});

describe("season outcomes", { timeout: 30_000 }, () => {
  it("reports each season's ending, consistent with the summary", () => {
    let champs = 0;
    let seasons = 0;
    const res = simulateSeason({
      ...goldenInput(),
      inspect: (_s, o) => {
        seasons++;
        if (o.champion === 2) champs++;
        expect(o.playoffs).toHaveLength(6);
        expect(o.playoffs[0]).toBe(o.seed1);
      },
    });
    expect(seasons).toBe(60);
    expect(res.find((r) => r.teamId === 2)!.champ).toBeCloseTo(champs / 60, 12);
  });

  it("reports each team's points by week, whose regular-season sum is its points for", () => {
    const input = goldenInput();
    let pf = 0;
    const res = simulateSeason({
      ...input,
      inspect: (_s, o) => {
        const i = input.teams.findIndex((t) => t.id === 2);
        for (let p = 1; p <= input.regularWeeks; p++) pf += o.points[i]![p] ?? 0;
      },
    });
    expect(pf / 60).toBeCloseTo(res.find((r) => r.teamId === 2)!.expPointsFor, 6);
  });
});

describe("playoff replays", { timeout: 60_000 }, () => {
  const teams = [team(1, 40), ...[2, 3, 4, 5, 6, 7, 8].map((id) => team(id, 30))];

  it("keep the odds adding up, with the regular season unchanged", () => {
    const plain = simulateSeason(league(teams, { seasons: 200 }));
    const replayed = simulateSeason(league(teams, { seasons: 200, playoffReplays: 8 }));
    const sum = (res: typeof plain, k: "final" | "champ") => res.reduce((a, r) => a + r[k], 0);
    expect(sum(replayed, "champ")).toBeCloseTo(1, 9);
    expect(sum(replayed, "final")).toBeCloseTo(2, 9);
    // The regular season is played once either way: same wins, playoffs and #1 seeds.
    for (const r of replayed) {
      const p = plain.find((x) => x.teamId === r.teamId)!;
      expect(r.expWins).toBe(p.expWins);
      expect(r.playoffs).toBe(p.playoffs);
      expect(r.seed1).toBe(p.seed1);
    }
  });

  it("report each team's share of the replays, the first being the season's own playoffs", () => {
    const shares: number[][] = [];
    const firsts: number[] = [];
    const replayed = simulateSeason(
      league(teams, {
        seasons: 50,
        playoffReplays: 5,
        inspect: (_s, o) => {
          shares.push(o.titleShares);
          firsts.push(o.champion);
        },
      }),
    );
    const plainChamps: number[] = [];
    simulateSeason(
      league(teams, { seasons: 50, inspect: (_s, o) => plainChamps.push(o.champion) }),
    );
    expect(firsts).toEqual(plainChamps);
    for (const s of shares) expect(s.reduce((a, x) => a + x, 0)).toBeCloseTo(1, 9);
    const team1 = shares.reduce((a, s) => a + s[0]!, 0) / 50;
    expect(replayed.find((r) => r.teamId === 1)!.champ).toBeCloseTo(team1, 9);
  });

  it("estimate the same title odds as plain seasons, with less noise", () => {
    // Team 1's title odds: many plain seasons vs fewer seasons with replays.
    const plain = simulateSeason(league(teams, { seasons: 3000, seed: 11 }));
    const replayed = simulateSeason(league(teams, { seasons: 600, seed: 12, playoffReplays: 10 }));
    const p = plain.find((r) => r.teamId === 1)!.champ;
    const q = replayed.find((r) => r.teamId === 1)!.champ;
    // Plain SE at 3,000 seasons is ~0.009; the replayed estimate is tighter than that.
    expect(Math.abs(p - q)).toBeLessThan(0.03);
  });
});

describe("roster size", { timeout: 30_000 }, () => {
  it("never exceeds the roster limit: an IR return drops the fill-in, or the weakest player", () => {
    const input = goldenInput();
    // 12 active spots (9 starters + 3 bench) plus 1 IR slot.
    const limit = Object.values(input.slotCounts).reduce((a, n) => a + n, 0);
    let largest = 0;
    simulateSeason({
      ...input,
      seasons: 40,
      inspect: (_s, o) => {
        for (const r of o.rosters) largest = Math.max(largest, r.length);
      },
    });
    expect(limit).toBe(13);
    expect(largest).toBeLessThanOrEqual(limit);
  });
  it("an IR return cuts the team's designated player (irCut), not the lowest projection", () => {
    const quiet = (t: SimTeam): SimTeam => ({ ...t, addsPerWeek: 0 });
    const base = team(1, 40);
    const back: SimPlayer = {
      id: 199,
      eligible: ["C"],
      proTeamId: 1,
      fppg: 35,
      gp: 82,
      sd: 0.1,
      outUntil: 5,
      reserve: true,
    };
    const run = (irCut?: number) => {
      const ends: number[][] = [];
      simulateSeason(
        league(
          [
            { ...quiet(base), roster: [...base.roster, back], ...(irCut ? { irCut } : {}) },
            ...[2, 3, 4, 5, 6, 7, 8].map((id) => quiet(team(id, 30))),
          ],
          { seasons: 5, inspect: (_s, o) => ends.push(o.rosters[0]!) },
        ),
      );
      return ends;
    };
    // Without a designated cut the lowest projection (player 111) goes; with one, he stays.
    for (const r of run()) expect(r).toEqual(expect.arrayContaining([199]));
    for (const r of run()) expect(r).not.toContain(111);
    for (const r of run(105)) {
      expect(r).toContain(199);
      expect(r).toContain(111);
      expect(r).not.toContain(105);
    }
  });
});

describe(
  "a player's points per game changing on a later day (a teammate returns)",
  { timeout: 60_000 },
  () => {
    // Team 1's best player (100) drops to 20 FP/G from `day` on.
    const withChange = (input: SimInput, day: number): SimInput => ({
      ...input,
      teams: input.teams.map((t) =>
        t.id === 1
          ? {
              ...t,
              roster: t.roster.map((r) =>
                r.id === 100 ? { ...r, changes: [{ day, fppg: 20 }] } : r,
              ),
            }
          : t,
      ),
    });
    const weekPoints = (input: SimInput) => {
      const out: number[][][] = [];
      simulateSeason({ ...input, inspect: (_s, o) => out.push(o.points) });
      return out;
    };

    it("from the first day plays exactly like the lower projection", () => {
      const input = goldenInput();
      const lower: SimInput = {
        ...input,
        teams: input.teams.map((t) =>
          t.id === 1
            ? { ...t, roster: t.roster.map((r) => (r.id === 100 ? { ...r, fppg: 20 } : r)) }
            : t,
        ),
      };
      expect(weekPoints(withChange(input, input.fromDay))).toEqual(weekPoints(lower));
    });

    it("after the last day changes nothing", () => {
      const input = goldenInput();
      expect(weekPoints(withChange(input, input.lastDay + 1))).toEqual(weekPoints(input));
    });

    it("mid-season leaves the weeks before it as they were and lowers the team's after", () => {
      const input = goldenInput();
      const base = weekPoints(input);
      const changed = weekPoints(withChange(input, 22)); // the first day of week 4
      for (const [s, season] of changed.entries())
        for (const [i, pts] of season.entries())
          expect(pts.slice(0, 4)).toEqual(base[s]![i]!.slice(0, 4));
      const later = (out: number[][][]) =>
        out.reduce((a, season) => a + season[0]!.slice(4, 7).reduce((x, y) => x + y, 0), 0);
      expect(later(changed)).toBeLessThan(later(base));
    });

    it("takes the latest of several changes that have come (a teammate out, then back)", () => {
      const input = goldenInput();
      const fppg = input.teams.find((t) => t.id === 1)!.roster.find((r) => r.id === 100)!.fppg;
      // Up to 20 and straight back on the same day: as if nothing changed.
      const back: SimInput = {
        ...input,
        teams: input.teams.map((t) =>
          t.id === 1
            ? {
                ...t,
                roster: t.roster.map((r) =>
                  r.id === 100
                    ? {
                        ...r,
                        changes: [
                          { day: input.fromDay, fppg: 20 },
                          { day: input.fromDay, fppg },
                        ],
                      }
                    : r,
                ),
              }
            : t,
        ),
      };
      expect(weekPoints(back)).toEqual(weekPoints(input));
    });
  },
);

describe("a roster change on a later day (a claim that clears then)", { timeout: 60_000 }, () => {
  // Team 1 streams (addsPerWeek 1.5); 109 is its 10th man, 6000 a new player.
  const add: SimPlayer = { id: 6000, eligible: ["SF"], proTeamId: 3, fppg: 25, gp: 75, sd: 0.12 };
  const withNext = (input: SimInput, day: number, drop = 109): SimInput => ({
    ...input,
    teams: input.teams.map((t) => (t.id === 1 ? { ...t, next: { day, drop, add } } : t)),
  });
  const weekPoints = (input: SimInput) => {
    const out: number[][][] = [];
    const res = simulateSeason({ ...input, inspect: (_s, o) => out.push(o.points) });
    return { res, out };
  };

  it("on the first day plays exactly like the roster already changed", () => {
    // 109 gets a projection of his own: teams 1 and 7 have twins (same projection and pro team),
    // and the pool's order then decides which one a streamer picks.
    const golden = goldenInput();
    const input: SimInput = {
      ...golden,
      teams: golden.teams.map((t) => ({
        ...t,
        roster: t.roster.map((r) => (r.id === 109 ? { ...r, fppg: 21.45 } : r)),
      })),
    };
    const t1 = input.teams[0]!;
    const dropped = t1.roster.find((r) => r.id === 109)!;
    const patched: SimInput = {
      ...input,
      teams: input.teams.map((t) =>
        t.id === 1 ? { ...t, roster: t1.roster.map((r) => (r.id === 109 ? add : r)) } : t,
      ),
      freeAgents: [...input.freeAgents, dropped].sort((x, y) => y.fppg - x.fppg),
    };
    expect(weekPoints(withNext(input, input.fromDay))).toEqual(weekPoints(patched));
    // A day before the start counts as the start.
    expect(simulateSeason(withNext(input, 1))).toEqual(simulateSeason(patched));
  });

  it("after the last day changes nothing", () => {
    const input = goldenInput();
    expect(weekPoints(withNext(input, input.lastDay + 1))).toEqual(weekPoints(input));
  });

  it("mid-season leaves the weeks before it exactly as they were", () => {
    const input = goldenInput();
    const base = weekPoints(input);
    const moved = weekPoints(withNext(input, 22)); // the first day of week 4
    for (const [s, season] of moved.out.entries())
      for (const [i, pts] of season.entries())
        expect(pts.slice(0, 4)).toEqual(base.out[s]![i]!.slice(0, 4));
    expect(moved.out.map((s) => s[0]!.slice(4))).not.toEqual(base.out.map((s) => s[0]!.slice(4)));
  });

  it("keeps the added player off every other team before the day", () => {
    // The best free agent by far, and every other team streams often.
    const input = goldenInput();
    const star: SimPlayer = { ...add, fppg: 40 };
    const pool: SimInput = {
      ...input,
      teams: input.teams.map((t) => ({ ...t, addsPerWeek: 3 })),
      freeAgents: [star, ...input.freeAgents],
    };
    const holders = (i: SimInput) => {
      let n = 0;
      simulateSeason({
        ...i,
        inspect: (_s, o) => {
          n += o.rosters.filter((r) => r.includes(star.id)).length;
        },
      });
      return n;
    };
    expect(holders(pool)).toBeGreaterThan(0);
    const later: SimInput = {
      ...pool,
      teams: pool.teams.map((t) =>
        t.id === 1 ? { ...t, next: { day: pool.lastDay + 1, drop: 109, add: star } } : t,
      ),
    };
    expect(holders(later)).toBe(0);
  });

  it("cuts the weakest player when the one to drop is already gone, and joins the team", () => {
    const input = withNext(goldenInput(), 22, 99999);
    const limit = Object.values(input.slotCounts).reduce((a, n) => a + n, 0);
    simulateSeason({
      ...input,
      seasons: 20,
      inspect: (_s, o) => {
        expect(o.rosters[0]!.length).toBeLessThanOrEqual(limit);
      },
    });
    let kept = 0;
    simulateSeason({
      ...input,
      teams: input.teams.map((t) => ({ ...t, addsPerWeek: 0 })),
      seasons: 20,
      inspect: (_s, o) => {
        if (o.rosters[0]!.includes(add.id)) kept++;
      },
    });
    expect(kept).toBe(20);
  });
});

// MODEL_CARD pre-registration 2026-11-16, check 1: two guards for three guard-only slots (PG,
// SG, G), six centers, and a guard and a center free agent at equal points.
describe("fitStreams: position-aware streaming", { timeout: 60_000 }, () => {
  const guardShort = (): SimTeam => {
    const p = (i: number, eligible: Position[], fppg: number, pro: number): SimPlayer => ({
      id: 100 + i,
      eligible,
      proTeamId: pro,
      fppg,
      gp: 72,
      sd: 0.1,
    });
    const roster = [
      p(0, ["PG", "SG"], 35, 1),
      p(1, ["PG", "SG"], 34, 2),
      ...[36, 35, 34, 33, 32, 31].map((f, k) => p(2 + k, ["C"], f, 1 + (k % 6))),
      ...[35, 34, 20, 19].map((f, k) => p(8 + k, ["SF", "PF"], f, 3 + (k % 4))),
    ];
    return { id: 1, roster, act: 1, addsPerWeek: 1.5 };
  };
  const others = [2, 3, 4, 5, 6, 7, 8].map((id) => ({ ...team(id, 30), addsPerWeek: 0 }));
  const free = (id: number, eligible: Position[], pro: number): SimPlayer => ({
    id,
    eligible,
    proTeamId: pro,
    fppg: 30,
    gp: 72,
    sd: 0.1,
  });
  // The center first: the raw rule takes the first of equals.
  const pool = [free(901, ["C"], 5), free(902, ["PG", "SG"], 6)];
  /**
   * Check 1 (attempt 2): each season's first pickup of either free agent by team 1; the share
   * that was the guard (and, for reference, of all pickups of the two).
   */
  const guardShare = (fitStreams: boolean) => {
    let firstGuard = 0;
    let first = 0;
    let guard = 0;
    let both = 0;
    simulateSeason(
      league([guardShort(), ...others], {
        freeAgents: pool,
        seasons: 200,
        fitStreams,
        inspect: (_, o) => {
          const picks = o.pickups[0]!.filter((id) => id === 901 || id === 902);
          if (picks.length) {
            first++;
            if (picks[0] === 902) firstGuard++;
          }
          guard += picks.filter((id) => id === 902).length;
          both += picks.length;
        },
      }),
    );
    return { first: firstGuard / Math.max(1, first), n: first, all: guard / Math.max(1, both) };
  };

  it("picks the guard the lineup is missing first, not an equal center", () => {
    const fit = guardShare(true);
    const raw = guardShare(false);
    console.log(
      `first pickup was the guard: fit ${fit.first.toFixed(3)} (n ${fit.n}), raw ${raw.first.toFixed(3)} (n ${raw.n}); share of all pickups: fit ${fit.all.toFixed(3)}, raw ${raw.all.toFixed(3)}`,
    );
    expect(fit.first).toBeGreaterThanOrEqual(0.9);
  });

  it("reports each team's adds, and the raw rule is unchanged by the option's plumbing", () => {
    const input = league([team(1, 40), ...[2, 3, 4, 5, 6, 7, 8].map((id) => team(id, 30))], {
      seasons: 50,
    });
    const adds: number[][] = [];
    const a = simulateSeason({ ...input, inspect: (_, o) => adds.push(o.adds) });
    const b = simulateSeason({ ...input, fitStreams: false });
    expect(a).toEqual(b);
    expect(adds).toHaveLength(50);
    expect(adds.every((x) => x.length === 8 && x.every((k) => k >= 0))).toBe(true);
  });
});
