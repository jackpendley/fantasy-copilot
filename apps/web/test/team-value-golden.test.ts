import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import {
  expandSlots,
  greedyLineup,
  isStartingSlot,
  type Position,
} from "@fantasy-copilot/fantasy-core";
import { teamValue, valueContext } from "@/lib/nba/trade";

// The season-value numbers, fixed: speed work on teamValue and greedyLineup must leave every
// number as it was (Moves' add-and-drop analysis and the trade search are built on them).
// A synthetic league (not real data) that takes every path: a season-length schedule, every
// slot kind, ties in value, injured players back on later days, IR returns that force a cut,
// fill-ins whose value drops when a teammate returns (ADR-064) and context factors (ADR-069).

/** A small deterministic generator (mulberry32), so the league is the same on every run. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SLOTS = { PG: 1, SG: 1, SF: 1, PF: 1, C: 1, G: 1, F: 1, UTIL: 3, BE: 3, IR: 1 };
const POS: Position[][] = [
  ["PG"],
  ["SG"],
  ["SF"],
  ["PF"],
  ["C"],
  ["PG", "SG"],
  ["SG", "SF"],
  ["SF", "PF"],
  ["PF", "C"],
  ["PG", "SG", "SF"],
];
const LAST = 160;

const rand = rng(20261210);
// Each pro team plays on about half the days.
const games: ProGame[] = [];
for (let day = 1; day <= LAST; day++) {
  const teams = Array.from({ length: 30 }, (_, i) => i + 1).filter(() => rand() < 0.5);
  for (let i = 0; i + 1 < teams.length; i += 2)
    games.push({
      gameId: day * 100 + i,
      scoringPeriodId: day,
      date: 0,
      homeProTeamId: teams[i]!,
      awayProTeamId: teams[i + 1]!,
    });
}

const player = (id: number, fppg: number): RosterPlayer => ({
  id,
  name: `P${id}`,
  proTeamId: (id % 30) + 1,
  proTeam: "X",
  positions: POS[id % POS.length]!,
  slot: "BE",
  injuryStatus: "ACTIVE",
  percentOwned: 0,
  percentChange: 0,
  projection: { avg: fppg, total: fppg * (60 + (id % 20)), stats: {} },
  season: null,
  last7: null,
  last15: null,
  last30: null,
  market: { adp: null, auctionAvg: 1, espnRank: null, espnAuction: null, seasonRank: null },
});

/** A roster of 14: ties in value, a fill-in, context factors, and two on IR. */
function roster(seed: number): RosterPlayer[] {
  const r = rng(seed);
  const out = Array.from({ length: 14 }, (_, i) => {
    // Every fourth player shares a value with the one before (ties must break the same way).
    const fppg = i % 4 === 3 ? 0 : Math.round(15 + r() * 35);
    return player(seed * 100 + i, fppg);
  });
  for (let i = 3; i < out.length; i += 4)
    out[i] = { ...out[i]!, projection: out[i - 1]!.projection };
  out[5] = { ...out[5]!, teammateReturn: { day: 30 + (seed % 40), shift: 0.2, teammate: "T" } };
  out[7] = {
    ...out[7]!,
    context: {
      adj: [],
      days: [
        { day: 20 + (seed % 15), factor: 1.25, out: [] },
        { day: 70 + (seed % 25), factor: 0.9, out: [] },
      ],
    },
  };
  out[12] = { ...out[12]!, slot: "IR", injuryStatus: "OUT" };
  out[13] = { ...out[13]!, slot: "IR", injuryStatus: "OUT" };
  return out;
}

const fingerprint = (x: unknown) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);

describe("teamValue and greedyLineup (golden)", () => {
  it("leave every season value as it was", () => {
    const results = [1, 2, 3, 4, 5, 6].flatMap((seed) => {
      const team = roster(seed);
      const r = rng(seed * 7);
      // Injured players back on later days: both IR players (one past the season's end) and two
      // others, so returns force a cut on a full roster.
      const outUntil = new Map<number, { outUntil: number }>([
        [team[12]!.id, { outUntil: 25 + Math.floor(r() * 30) }],
        [team[13]!.id, { outUntil: seed % 3 === 0 ? LAST + 5 : 60 + Math.floor(r() * 40) }],
        [team[2]!.id, { outUntil: 10 + Math.floor(r() * 10) }],
        [team[9]!.id, { outUntil: 40 + Math.floor(r() * 10) }],
      ]);
      return [1, 45, 120].map((from) => {
        const ctx = valueContext(games, SLOTS, from, LAST, 20, outUntil);
        const v = teamValue(team, ctx);
        // A move: drop the weakest healthy player, add another.
        const moved = teamValue([...team.slice(1), player(seed * 100 + 50, 31)], ctx);
        const shape = (x: typeof v) => ({
          regular: x.regular,
          playoffs: x.playoffs,
          activations: x.activations.map((a) => [a.player.id, a.day, a.drop?.id ?? null]),
          usage: [...x.usage],
          holes: x.holes,
        });
        return [seed, from, shape(v), shape(moved)];
      });
    });
    // Dec 10: the room (holes) changed when the IR cut's lineups stopped counting as roomless.
    expect(fingerprint(results)).toBe("b70aea701e34b3ab");
  });

  it("leaves every lineup and its room as they were", () => {
    const open = expandSlots(SLOTS).filter(isStartingSlot);
    const r = rng(99);
    const results = Array.from({ length: 400 }, (_, n) => {
      const size = 1 + (n % 16);
      const ps = Array.from({ length: size }, (_, i) => ({
        id: i,
        pos: POS[Math.floor(r() * POS.length)]!,
        // Coarse values, so ties are common.
        v: Math.round(r() * 8) * 5,
      }));
      const l = greedyLineup(
        ps,
        (p) => p.v,
        (p) => p.pos,
        open,
        n % 3 !== 0,
      );
      return [l.starters.map((p) => p.id), l.room];
    });
    expect(fingerprint(results)).toBe("f55dc7ce59e06ef2");
  });
  it("counts the room each day as that day's lineup has it, IR returns and cuts included", () => {
    // The day-by-day answer, from teamValue on one day at a time with the season's cuts made
    // (the returning player in a bench spot, the cut player gone): no cut to weigh, no memo.
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const team = roster(seed);
      const outUntil = new Map(
        [team[12]!, team[13]!].map((p, i) => [p.id, { outUntil: 30 + 20 * i + seed }]),
      );
      const ctx = valueContext(games, SLOTS, 1, LAST, 20, outUntil);
      const v = teamValue(team, ctx);
      expect(v.activations.some((a) => a.drop)).toBe(true);
      const total = { guard: 0, forward: 0, center: 0 };
      for (let d = 1; d <= LAST; d++) {
        const onDay = team
          .filter((p) => !v.activations.some((a) => a.drop?.id === p.id && a.day <= d))
          .map((p) =>
            p.slot === "IR" && v.activations.some((a) => a.player.id === p.id && a.day <= d)
              ? { ...p, slot: "BE" }
              : p,
          );
        const day = teamValue(onDay, { ...ctx, fromDay: d, lastDay: d });
        total.guard += day.holes.guard;
        total.forward += day.holes.forward;
        total.center += day.holes.center;
      }
      expect(v.holes).toEqual(total);
    }
  });
});
