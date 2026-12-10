import { describe, expect, it } from "vitest";
import type { RosterPlayer } from "@fantasy-copilot/espn";
import { dateForScoringPeriod } from "@/lib/nba/calendar";
import {
  absencesByGame,
  benchCandidates,
  contextFactor,
  factorDays,
  factorOn,
  outUntilFor,
  pastAdjustments,
  opponentFactor,
  priorOnTeam,
  regularsNow,
  shadowCandidates,
  skippedToday,
  withContext,
  type Appearance,
  type ContextPayload,
  type OutStatus,
  type PlayerContext,
} from "@/lib/nba/context";
import { perGameProjection } from "@/lib/nba/projection";

// Synthetic (not real data): team "AAA" plays games 1-12 on days 1-12. Player 1 is its star
// (30 minutes, 40 FP), out for games 11-12; players 2-5 play every game (25 minutes, 15 FP).
const day = 86_400_000;
const games = (id: number, nums: number[], min: number, fp: number) =>
  nums.map((n) => ({ side: `${n}:AAA`, game: n, team: "AAA", t: n * day, fp, min }));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const logs = new Map<number, (Appearance & { game: number })[]>([
  [1, games(1, range(1, 10), 30, 40)],
  ...[2, 3, 4, 5].map(
    (id) => [id, games(id, range(1, 12), 25, 15)] as [number, ReturnType<typeof games>],
  ),
]);
const groupOf = (id: number) => (id === 1 || id === 2 ? "C" : "G");

describe("the context-aware projection's pieces", () => {
  it("finds the star absent, with his share of the team's points and how long he's been out", () => {
    const absent = absencesByGame(logs, groupOf);
    // Team FP per game over games 1-10: 40 + 4 × 15 = 100, so his share is 0.4.
    expect(absent.get("11:AAA")).toEqual([{ share: 0.4, idx: 1, group: "C", min10: 30, id: 1 }]);
    // Game 12's last 10 team games (2-11) include game 11 without him: 960 / 10 = 96.
    expect(absent.get("12:AAA")).toEqual([
      { share: 40 / 96, idx: 2, group: "C", min10: 30, id: 1 },
    ]);
    expect(absent.get("10:AAA")).toEqual([]);
  });

  it("weighs his share above the floor, doubled for his position group", () => {
    const star = [{ share: 0.4, idx: 1, group: "C", min10: 30 }];
    expect(contextFactor(star, "G")).toBeCloseTo(1 + 0.75 * 0.3);
    expect(contextFactor(star, "C")).toBeCloseTo(1 + 0.75 * 0.6);
    // Not a regular (under 20 minutes), or under the floor: no effect.
    expect(contextFactor([{ ...star[0]!, min10: 15 }], "C")).toBe(1);
    expect(contextFactor([{ ...star[0]!, share: 0.08 }], "C")).toBe(1);
  });

  it("takes the boosted part out of the games he missed", () => {
    const adj = pastAdjustments(logs, absencesByGame(logs, groupOf), groupOf);
    const at = (share: number) => 1 + 0.75 * Math.min(0.6, 2 * (share - 0.1));
    const lose = (game: number, x: number) => ({
      game,
      factor: x,
      fp: 15 * (1 - 1 / x),
      min: 25 * (1 - 1 / x),
    });
    expect(adj.get(2)).toEqual([lose(11, at(0.4)), lose(12, at(40 / 96))]);
    expect(adj.has(1)).toBe(false);
  });

  it("lists each team's rotation now, the star included while he's out", () => {
    const regs = regularsNow(logs, groupOf, 13 * day).get("AAA")!;
    // Team FP per game over games 3-12: games 3-10 have 100, games 11-12 have 60.
    const teamFp = (8 * 100 + 2 * 60) / 10;
    expect(regs.find((r) => r.player === 1)).toEqual({
      player: 1,
      share: 40 / teamFp,
      group: "C",
      min10: 30,
    });
    expect(regs.map((r) => r.player).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("with last season's games, counts a regular who has played only once this season", () => {
    // Player 6: 10 games for AAA last season (30 minutes, 40 FP), then game 1 only this season.
    // Player 7's last-season games were for another team: they never count for AAA.
    const last = (id: number, team: string) =>
      range(1, 10).map((n) => ({
        side: `p${n}:${team}`,
        team,
        t: (n - 100) * day,
        fp: 40,
        min: 30,
      }));
    const withSix = new Map([...logs, [6, games(6, [1], 30, 40)], [7, games(7, [1], 30, 40)]]);
    const prior = new Map([
      [6, last(6, "AAA")],
      [7, last(7, "BBB")],
    ]);
    const without = absencesByGame(withSix, groupOf).get("8:AAA")!;
    const withPrior = absencesByGame(withSix, groupOf, prior).get("8:AAA")!;
    // Without: nobody is out of game 8 (the star plays). With: player 6, from his 10 games
    // (9 last season, 1 this one), measured against the team's last 7 games this season.
    expect(without).toEqual([]);
    expect(withPrior).toHaveLength(1);
    expect(withPrior[0]).toMatchObject({ group: "G", min10: 30, idx: 7 });
    expect(
      regularsNow(withSix, groupOf, 13 * day, prior)
        .get("AAA")!
        .map((r) => r.player),
    ).toContain(6);
    expect(
      regularsNow(withSix, groupOf, 13 * day)
        .get("AAA")!
        .map((r) => r.player),
    ).not.toContain(6);
  });
});

describe("the context-aware projection in production", () => {
  // Synthetic (not real data): a center projected 20 FP/G in 25 minutes, 12 games played.
  const pts = [18, 20, 22, 19, 21, 30, 32, 31, 20, 19, 21, 22];
  const mins = [24, 25, 26, 24, 25, 33, 34, 32, 25, 24, 26, 25];
  const player = (points = pts, minutes = mins): RosterPlayer => ({
    id: 2,
    name: "Test Backup",
    proTeamId: 18,
    proTeam: "NY",
    positions: ["C"],
    defaultPosition: "C",
    slot: "BE",
    injuryStatus: "ACTIVE",
    percentOwned: 0,
    percentChange: 0,
    projection: { avg: 20, total: 1400, stats: { MIN: 25 } },
    season: {
      avg: points.reduce((a, b) => a + b, 0) / points.length,
      total: points.reduce((a, b) => a + b, 0),
      stats: { MIN: minutes.reduce((a, b) => a + b, 0) / minutes.length },
    },
    last7: null,
    last15: null,
    last30: null,
    games: points.map((p, i) => ({
      gameId: 100 + i,
      scoringPeriodId: i + 1,
      points: p,
      line: { MIN: minutes[i]! },
    })),
  });

  it("projects from his games at full strength: as if those games had been smaller", () => {
    // Games 6-8 came with the starter out: factor 1.5.
    const x = 1.5;
    const adj = [5, 6, 7].map(
      (i) => [100 + i, i + 1, x, pts[i]! * (1 - 1 / x), mins[i]! * (1 - 1 / x)] as const,
    );
    const withContext = {
      ...player(),
      context: { adj: adj.map((a) => [...a]) as PlayerContext["adj"], days: [] },
    };
    const smaller = player(
      pts.map((p, i) => (i >= 5 && i <= 7 ? p / x : p)),
      mins.map((m, i) => (i >= 5 && i <= 7 ? m / x : m)),
    );
    expect(perGameProjection(withContext).fppg).toBeCloseTo(perGameProjection(smaller).fppg, 10);
    // As of game 7's day, only the games before it are adjusted.
    expect(perGameProjection(withContext, 7).fppg).toBeCloseTo(
      perGameProjection(smaller, 7).fppg,
      10,
    );
    expect(perGameProjection(withContext).fppg).toBeLessThan(perGameProjection(player()).fppg);
  });

  const regulars = [
    { player: 1, share: 0.4, group: "C", min10: 30, name: "Test Star" },
    { player: 3, share: 0.2, group: "G", min10: 25, name: "Test Wing" },
    { player: 4, share: 0.3, group: "G", min10: 15, name: "Test Sixth" },
  ];

  const espnOut = (until: number, back: string | null = null): OutStatus => ({
    until,
    source: "ESPN",
    back,
  });

  it("sets his factor from each day on by who's out and until when", () => {
    const until = new Map<number, OutStatus>([
      [1, { until: 30, source: "NBA.com", back: "2026-12-01" }],
      [3, espnOut(Infinity)],
      [4, espnOut(40)],
    ]);
    const days = factorDays(2, "C", regulars, (id) => until.get(id) ?? null, 20);
    // Both out: 2 × (0.4 − 0.1) + (0.2 − 0.1), capped at 0.6; then the wing alone. The sixth
    // man (under 20 minutes) never counts. Today's source is today's only: ESPN's after.
    expect(days).toEqual([
      {
        day: 20,
        factor: 1 + 0.75 * 0.6,
        out: [
          { name: "Test Star", source: "NBA.com", back: "2026-12-01" },
          { name: "Test Wing", source: "ESPN", back: null },
        ],
      },
      {
        day: 30,
        factor: 1 + 0.75 * 0.1,
        out: [{ name: "Test Wing", source: "ESPN", back: null }],
      },
    ]);
    const p = { context: { adj: [], days } };
    expect(factorOn(p, 19)).toBe(1);
    expect(factorOn(p, 25)).toBeCloseTo(1.45);
    expect(factorOn(p, 31)).toBeCloseTo(1.075);
    expect(factorDays(2, "C", regulars, () => null, 20)).toEqual([{ day: 20, factor: 1, out: [] }]);
  });

  const inactive = (name: string) => ({
    nbaPersonId: 9,
    name,
    team: "NYK",
    gameId: "x",
    lineupStatus: "Confirmed",
    rosterStatus: "Inactive",
    position: "",
    starter: false,
    timestamp: null,
  });

  it("reads who's out from NBA.com, the official report and ESPN, strongest first", () => {
    const today = 20;
    const back = dateForScoringPeriod(30);
    const payload: ContextPayload = { asOf: today, adj: {}, regulars: { "18": regulars } };
    const outUntil = outUntilFor(payload, {
      injuries: [
        { playerId: 1, status: "Out", returnDate: back },
        { playerId: 4, status: "Day-To-Day", returnDate: null },
      ],
      lineups: [inactive("Test Wing"), inactive("Test Star")],
      officialOut: new Set([4]),
      players: [],
      today,
    });
    // NBA.com first, and ESPN's estimate still carries him past tonight.
    expect(outUntil(1)).toEqual({ until: 30, source: "NBA.com", back });
    expect(outUntil(3)).toEqual({ until: today + 1, source: "NBA.com", back: null });
    // The official report's Out over ESPN's day-to-day.
    expect(outUntil(4)).toEqual({ until: today + 1, source: "official report", back: null });
    expect(outUntil(99)).toBeNull();
    const espnOnly = outUntilFor(payload, {
      injuries: [{ playerId: 1, status: "Out", returnDate: back }],
      lineups: null,
      players: [],
      today,
    });
    expect(espnOnly(1)).toEqual({ until: 30, source: "ESPN", back });
  });

  it("attaches a context only to players it changes, and nothing without one", () => {
    const players = [player(), { ...player(), id: 5, proTeamId: 20 }];
    expect(withContext(players, null, () => espnOut(30), 20)).toBe(players);
    const payload: ContextPayload = {
      asOf: 20,
      adj: { "2": [[105, 6, 1.5, 10, 11]] },
      regulars: { "18": regulars },
    };
    const [backup, other] = withContext(
      players,
      payload,
      (id) => (id === 1 ? espnOut(30) : null),
      20,
    );
    expect(backup!.context?.adj).toEqual([[105, 6, 1.5, 10, 11]]);
    expect(backup!.context?.days[0]).toMatchObject({
      day: 20,
      out: [{ name: "Test Star", source: "ESPN" }],
    });
    expect(backup!.context?.skipped).toBeUndefined();
    expect(other).toBe(players[1]);
  });

  it("names the teammates listed out who don't count, and why", () => {
    const payload: ContextPayload = {
      asOf: 20,
      adj: {},
      regulars: { "18": [...regulars, { ...regulars[1]!, player: 6, share: 0.08, name: "Low" }] },
      others: { "18": [{ player: 7, games: 1, min10: 30 }] },
    };
    const out = new Set([4, 6]);
    const skipped = skippedToday(
      2,
      "18",
      payload,
      (id) => (out.has(id) ? espnOut(30) : null),
      [
        { playerId: 7, name: "Big Back", teamId: 18 },
        { playerId: 8, name: "New Guy", teamId: 18 },
        { playerId: 9, name: "Elsewhere", teamId: 3 },
      ],
      20,
    );
    expect(skipped).toEqual([
      { name: "Test Sixth", reason: "15 min a game over his last 10; needs 20" },
      { name: "Low", reason: "8% of the team's points; needs over 10%" },
      { name: "Big Back", reason: "1 game this season; needs 5" },
      { name: "New Guy", reason: "no game for his team this season" },
    ]);
  });

  it("logs the shadow test's candidates without changing the player (MODEL_CARD, Dec 7)", () => {
    const opponentStar = { player: 9, share: 0.4, group: "C", min10: 30, name: "Opp Star" };
    const shipped: ContextPayload = {
      asOf: 20,
      adj: { "2": [[105, 6, 1.5, 10, 11]] },
      regulars: { "18": regulars, "3": [opponentStar] },
    };
    // With last season's games, a long-absent big (player 8) is a regular, and the past
    // adjustments change.
    const shadow: ContextPayload = {
      asOf: 20,
      adj: { "2": [[105, 6, 1.6, 12, 12]] },
      regulars: {
        "18": [...regulars, { player: 8, share: 0.3, group: "C", min10: 28, name: "Test Big" }],
      },
    };
    const out = new Set([8, 9]);
    const outUntil = (id: number) => (out.has(id) ? espnOut(30) : null);
    const p = withContext([player()], shipped, outUntil, 20)[0]!;
    const input = { shipped, outShipped: outUntil, shadow, outShadow: outUntil, today: 20 };
    const c = shadowCandidates(p, { ...input, opponent: 3 });
    // 1: the shadow's adjustments and regulars (the big out, his group: 2 × (0.3 − 0.1)).
    expect(c.prior!.context?.adj).toEqual([[105, 6, 1.6, 12, 12]]);
    expect(factorOn(c.prior!, 20)).toBeCloseTo(1 + 0.75 * 0.4);
    // 1R: the shadow's adjustments with tonight's factor as shipped (nobody it counts is out).
    expect(c.returns!.context?.adj).toEqual([[105, 6, 1.6, 12, 12]]);
    expect(factorOn(c.returns!, 20)).toBe(1);
    // 2: the opponent's star out, k −0.10, same group weighted 1.
    expect(c.opp).toBeCloseTo(1 - 0.1 * 0.3);
    expect(opponentFactor([], "C")).toBe(1);
    // The player as shipped is untouched; a team with nobody out gives 1; no shadow, no 1 or 1R.
    expect(p.context?.adj).toEqual([[105, 6, 1.5, 10, 11]]);
    expect(shadowCandidates(p, { ...input, opponent: 4 }).opp).toBe(1);
    const early = shadowCandidates(p, { ...input, shadow: null, opponent: 3 });
    expect([early.prior, early.returns]).toEqual([null, null]);
  });

  it("logs the Dec 10 shadow test's candidates: bench minutes, same group only, own history", () => {
    // Games 6-8 (scoring periods) came with the star (player 1, a center) out.
    const adj = [5, 6, 7].map((i) => [100 + i, i + 1, 1.5, 0, 0]) as PlayerContext["adj"];
    const p = { ...player(), context: { adj, days: [] } };
    const shipped: ContextPayload = { asOf: 20, adj: {}, regulars: { "18": regulars } };
    const out = new Set([1, 3]);
    const outShipped = (id: number) => (out.has(id) ? espnOut(30) : null);
    const starPlayed = new Set([1, 2, 3, 4, 5, 9, 10, 11, 12]);
    const c = benchCandidates(p, {
      shipped,
      outShipped,
      today: 20,
      playedBy: (id) => (id === 1 ? starPlayed : null),
      boost: 2,
    });
    // Full strength: his last 10 (periods 3-12) without 6-8: 175 minutes (25 a game), 144 FP.
    const rate = 144 / 175;
    // The star (his group, ×2) and the wing (other group): 0.04 × room 5 × (30/30 × 2 + 25/30).
    expect(c.bench).toBeCloseTo(0.04 * 5 * (2 + 25 / 30) * rate);
    expect(c.benchSame).toBeCloseTo(0.04 * 5 * 2 * rate);
    // Own split: 31 FP without the star (3 games), 20.5 with; 0.18 × 3/9 × (10.5 − 2).
    expect(c.own).toBeCloseTo(0.18 * (3 / 9) * 8.5);
    // Nobody counted out: nothing to log; no game list for the star: no own split.
    expect(
      benchCandidates(p, {
        shipped,
        outShipped: () => null,
        today: 20,
        playedBy: () => null,
        boost: 0,
      }),
    ).toEqual({ bench: null, benchSame: null, own: null });
    expect(
      benchCandidates(p, { shipped, outShipped, today: 20, playedBy: () => null, boost: 2 }).own,
    ).toBeNull();
  });

  it("keeps last season's games only for the team a player is on now", () => {
    const g = (team: string, n: number) => ({ side: `${n}:${team}`, team, t: n, fp: 10, min: 20 });
    const prior = new Map([
      [1, [g("AAA", 1), g("BBB", 2)]],
      [2, [g("AAA", 1)]],
      [3, [g("AAA", 1)]],
    ]);
    // Player 1 moved to BBB, player 2 to CCC, player 3 is a free agent.
    const teams = new Map<number, string | null>([
      [1, "BBB"],
      [2, "CCC"],
      [3, null],
    ]);
    expect(priorOnTeam(prior, (id) => teams.get(id))).toEqual(new Map([[1, [g("BBB", 2)]]]));
  });
});
