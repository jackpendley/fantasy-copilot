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

import { existsSync, readFileSync } from "node:fs";
import { parseSettings } from "@fantasy-copilot/espn";
import type { ScoringMap } from "@fantasy-copilot/fantasy-core";
import { impliedTeamTotal, type GameOdds } from "@fantasy-copilot/nba-data";
import { FLOOR, type Absent } from "../lib/nba/context";
import { mean, playerGames, predict, REGULAR_MIN, type PlayerGame } from "./teammate-context";

const MODERN = new URL("../data/local/backtest/", import.meta.url);
const BOXES = new URL("../data/local/backtest-boxscores/", import.meta.url);
const EXPLORE = [2018, 2019, 2026];
const TEST_MODERN = [2020, 2021, 2022, 2023, 2024, 2025];
const TEST_OLD = [1994, 1995, 1996, 1997, 1998, 1999, 2000, 2001, 2002, 2003];
const ENV_EXP = 0.75;
const LEAGUE_MIN = 40;
const DEF_K = 200;
/** Gate (counts only): affected player-games per data set, or it isn't evaluated. */
const GATE = 10_000;
const BETA_GRID = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06];
const SAME_GRID = [1, 2, 3];
const CAP_GRID = [30, 33, 36];

const counted = (a: Absent) => a.min10 >= REGULAR_MIN && a.share > FLOOR;

interface Season {
  rows: PlayerGame[];
  env: number[];
  days: string[];
  order: number[];
  /** Full-strength minutes and FP per minute. */
  hMin: number[];
  hRate: number[];
}

const dayOf = (t: number) => new Date(t - 5 * 3600_000).toISOString().slice(0, 10);

/** A season's player-games with environment (where the cache has lines), as #211 and #221. */
function load(end: number, scoring: ScoringMap, cache: URL): Season {
  const rows = playerGames(end, scoring, cache);
  const oddsFile = new URL(`odds-${end}.json`, cache);
  const odds = new Map<number, GameOdds | null>(
    existsSync(oddsFile)
      ? Object.entries(
          JSON.parse(readFileSync(oddsFile, "utf8")) as Record<string, GameOdds | null>,
        ).map(([id, o]) => [Number(id), o])
      : [],
  );
  const days = rows.map((r) => dayOf(r.t));
  const totals = new Map<string, number[]>();
  const seen = new Set<number>();
  rows.forEach((r, i) => {
    const o = odds.get(r.gameId);
    if (!o || seen.has(r.gameId)) return;
    seen.add(r.gameId);
    totals.set(days[i]!, [
      ...(totals.get(days[i]!) ?? []),
      impliedTeamTotal(o, true),
      impliedTeamTotal(o, false),
    ]);
  });
  const leagueBefore = new Map<string, number | null>();
  let sum = 0;
  let n = 0;
  for (const d of [...new Set(days)].sort()) {
    leagueBefore.set(d, n >= LEAGUE_MIN ? sum / n : null);
    for (const x of totals.get(d) ?? []) {
      sum += x;
      n++;
    }
  }
  const env = rows.map((r, i) => {
    const o = odds.get(r.gameId);
    const league = leagueBefore.get(days[i]!);
    return o && league ? (impliedTeamTotal(o, r.home) / league) ** ENV_EXP : 1;
  });
  const order = rows.map((_, i) => i).sort((a, b) => rows[a]!.t - rows[b]!.t);
  const hMin: number[] = [];
  const hRate: number[] = [];
  for (const r of rows) {
    const last = r.past.slice(-10);
    const healthy = last.filter((g) => !g.absent.some(counted));
    const h = healthy.length >= 3 ? healthy : last;
    const min = h.reduce((a, g) => a + g.min, 0);
    hMin.push(min / h.length);
    hRate.push(min > 0 ? h.reduce((a, g) => a + g.fp, 0) / min : 0);
  }
  return { rows, env, days, order, hMin, hRate };
}

/** The shipped stack: × environment, then × opponent defense learned day by day (as #211). */
function stack(s: Season, raw: number[]): number[] {
  const pre = raw.map((x, i) => x * s.env[i]!);
  const f = new Array<number>(raw.length).fill(1);
  const acc = new Map<string, { actual: number; pred: number; n: number }>();
  const key = (i: number) => `${s.rows[i]!.opponent}|${s.rows[i]!.group}`;
  for (let i = 0; i < s.order.length;) {
    let j = i;
    while (j < s.order.length && s.days[s.order[j]!] === s.days[s.order[i]!]) j++;
    for (let x = i; x < j; x++) {
      const a = acc.get(key(s.order[x]!));
      if (a?.n) f[s.order[x]!] = (a.n * (a.actual / a.pred) + DEF_K) / (a.n + DEF_K);
    }
    for (let x = i; x < j; x++) {
      const k = s.order[x]!;
      const a = acc.get(key(k)) ?? { actual: 0, pred: 0, n: 0 };
      a.actual += s.rows[k]!.fp;
      a.pred += pre[k]!;
      a.n++;
      acc.set(key(k), a);
    }
    i = j;
  }
  return pre.map((x, i) => x * f[i]!);
}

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
