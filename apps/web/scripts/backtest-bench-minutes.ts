// The bench-minutes change (MODEL_CARD pre-registration 2026-12-10, before any run on the test
// seasons): on top of the shipped stack, each absence the context model counts adds minutes to a
// teammate in proportion to his room, at his full-strength rate:
//
//   + beta × (absent's minutes ÷ 30) × (same if his position group) × max(0, cap − full-strength
//     minutes) × full-strength FP per minute
//
// Full strength: his last 10 games without a counted absence (all 10 if fewer than 3). beta,
// same and cap are fitted on the exploration seasons (2017-18, 2018-19, 2025-26) by squared error
// (Jack, Dec 10) and frozen; then judged once on 2019-20 to 2024-25 (environment + defense) and
// once on 1993-94 to 2002-03 (box scores; defense, no lines). Read-only; league scoring from the
// anonymized fixture.
//
//   FIT=1 node --conditions=react-server --import tsx scripts/backtest-bench-minutes.ts
//   DRY=1 ...   (test seasons: counts only)
//   BETA=… SAME=… CAP=… node … scripts/backtest-bench-minutes.ts   (the one evaluation)

import { readFileSync } from "node:fs";
import { parseSettings } from "@fantasy-copilot/espn";
import { counted, load, stack, type Season } from "./shipped-stack";
import { mean, predict } from "./teammate-context";

const MODERN = new URL("../data/local/backtest/", import.meta.url);
const BOXES = new URL("../data/local/backtest-boxscores/", import.meta.url);
const EXPLORE = [2018, 2019, 2026];
const TEST_MODERN = [2020, 2021, 2022, 2023, 2024, 2025];
const TEST_OLD = [1994, 1995, 1996, 1997, 1998, 1999, 2000, 2001, 2002, 2003];
/** Gate (counts only): affected player-games per data set, or it isn't evaluated. */
const GATE = 10_000;
const BETA_GRID = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06];
const SAME_GRID = [1, 2, 3];
const CAP_GRID = [30, 33, 36];

/** The added minutes for one player-game (0 when nobody counted is out or he has no room). */
function room(s: Season, i: number, beta: number, same: number, cap: number): number {
  const r = s.rows[i]!;
  return r.absent
    .filter(counted)
    .reduce(
      (t, a) =>
        t +
        beta * (a.min10 / 30) * (a.group === r.group ? same : 1) * Math.max(0, cap - s.hMin[i]!),
      0,
    );
}

interface Rec {
  season: number;
  player: number;
  fp: number;
  base: number;
  cand: number;
  affected: boolean;
  hMin: number;
  same: boolean;
}

function recs(s: Season, end: number, beta: number, same: number, cap: number): Rec[] {
  const raw0 = s.rows.map(predict);
  const add = s.rows.map((_, i) => room(s, i, beta, same, cap) * s.hRate[i]!);
  const base = stack(s, raw0);
  const cand = stack(
    s,
    raw0.map((x, i) => x + add[i]!),
  );
  return s.rows.map((r, i) => ({
    season: end,
    player: r.player,
    fp: r.fp,
    base: base[i]!,
    cand: cand[i]!,
    affected: add[i]! > 1e-9,
    hMin: s.hMin[i]!,
    same: r.absent.some((a) => counted(a) && a.group === r.group),
  }));
}

/** Mean of per-player-season mean differences, with a normal 95% interval. */
function judge(rs: Rec[], d: (r: Rec) => number) {
  const by = new Map<string, number[]>();
  for (const r of rs) {
    const k = `${r.season}:${r.player}`;
    by.set(k, [...(by.get(k) ?? []), d(r)]);
  }
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const half = (1.96 * Math.sqrt(mean(per.map((x) => (x - m) ** 2)))) / Math.sqrt(per.length);
  return { n: rs.length, players: per.length, mean: m, lo: m - half, hi: m + half };
}

const sq = (r: Rec) => (r.cand - r.fp) ** 2 - (r.base - r.fp) ** 2;
const abs = (r: Rec) => Math.abs(r.cand - r.fp) - Math.abs(r.base - r.fp);
const sign = (x: number, d = 3) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;

function main() {
  const scoring = parseSettings(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/espn/test/fixtures/league.json", import.meta.url),
        "utf8",
      ),
    ),
  ).scoring;

  if (process.env.FIT) {
    const seasons = EXPLORE.map((end) => ({ end, s: load(end, scoring, MODERN) }));
    const results = [];
    for (const beta of BETA_GRID)
      for (const same of SAME_GRID)
        for (const cap of CAP_GRID) {
          const rs = seasons
            .flatMap(({ end, s }) => recs(s, end, beta, same, cap))
            .filter((r) => r.affected);
          const q = judge(rs, sq);
          const a = judge(rs, abs);
          results.push({ beta, same, cap, sq: q.mean, abs: a.mean, n: rs.length });
          console.log(
            `beta ${beta.toFixed(2)} same ${same} cap ${cap}: squared ${sign(q.mean)} [${sign(q.lo)}, ${sign(q.hi)}], absolute ${sign(a.mean)} (n ${rs.length})`,
          );
        }
    const best = results.reduce((a, b) => (b.sq < a.sq ? b : a));
    console.log(
      `\nBest by squared error: beta ${best.beta}, same ${best.same}, cap ${best.cap} (squared ${sign(best.sq)}, absolute ${sign(best.abs)})`,
    );
    return;
  }

  const beta = Number(process.env.BETA);
  const same = Number(process.env.SAME);
  const cap = Number(process.env.CAP);
  if (!(Number.isFinite(beta) && Number.isFinite(same) && Number.isFinite(cap)))
    throw new Error("BETA, SAME and CAP (the frozen fit) are required");
  const sets = [
    { name: "2019-20 to 2024-25 (environment + defense)", ends: TEST_MODERN, cache: MODERN },
    { name: "1993-94 to 2002-03 (box scores; defense, no lines)", ends: TEST_OLD, cache: BOXES },
  ];
  for (const set of sets) {
    const all = set.ends.flatMap((end) =>
      recs(load(end, scoring, set.cache), end, beta, same, cap),
    );
    const affected = all.filter((r) => r.affected);
    if (process.env.DRY) {
      // Counts only: which games the change touches (predictions, never outcomes).
      console.log(
        `${set.name}: ${all.length} player-games, ${affected.length} affected (gate ${affected.length >= GATE ? "met" : "NOT met"})`,
      );
      continue;
    }
    console.log(`\n${set.name}`);
    if (affected.length < GATE) {
      console.log(`Gate not met (${affected.length} < ${GATE}); not evaluated.`);
      continue;
    }
    const q = judge(affected, sq);
    console.log(
      `Decides: squared error, affected: ${sign(q.mean)} [${sign(q.lo)}, ${sign(q.hi)}] (n ${q.n}, ${q.players} player-seasons) → ${q.hi < 0 ? "passes" : "does not pass"}`,
    );
    const described = (name: string, rs: Rec[]) => {
      if (!rs.length) return console.log(`- ${name}: none`);
      const s2 = judge(rs, sq);
      const a = judge(rs, abs);
      console.log(
        `- ${name}: n ${rs.length}; squared ${sign(s2.mean)} [${sign(s2.lo)}, ${sign(s2.hi)}]; absolute ${sign(a.mean)} [${sign(a.lo)}, ${sign(a.hi)}]; signed ${sign(mean(rs.map((r) => r.base - r.fp)), 2)} → ${sign(mean(rs.map((r) => r.cand - r.fp)), 2)}`,
      );
    };
    described("Affected", affected);
    described(
      "Affected, under 22 full-strength minutes",
      affected.filter((r) => r.hMin < 22),
    );
    described(
      "Affected, 22+ minutes",
      affected.filter((r) => r.hMin >= 22),
    );
    described(
      "Affected, same position group",
      affected.filter((r) => r.same),
    );
    described("Every player-game", all);
  }
}

main();
