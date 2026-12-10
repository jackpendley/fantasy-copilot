// Test 5b (MODEL_CARD pre-registration 2026-12-11): in a player's first 10 games after missing
// at least 15 of his team's games in a row, does he score below today's projection by a stable
// factor? f per bucket of games since the return (1-2, 3-5, 6-10) = Σ fantasy points ÷ Σ
// baseline on 2003-04 to 2016-17 (box-score cache), printed before the test seasons are read;
// judged once on 2018-19 to 2025-26 (ESPN game logs). Read-only; league scoring from the
// anonymized fixture.
//
//   node --conditions=react-server --import tsx scripts/backtest-return-level.ts
//   DRY=1 ... counts only.

import { readdirSync, readFileSync } from "node:fs";
import { parseSettings } from "@fantasy-copilot/espn";
import type { ScoringMap } from "@fantasy-copilot/fantasy-core";
import type { GameLogEntry } from "@fantasy-copilot/nba-data";
import { mean, playerGames, predict, type PlayerGame } from "./teammate-context";

const BOX = new URL("../data/local/backtest-boxscores/", import.meta.url);
const ESPN = new URL("../data/local/backtest/", import.meta.url);
const FIT = Array.from({ length: 14 }, (_, i) => 2004 + i); // 2003-04 .. 2016-17
const TEST = Array.from({ length: 8 }, (_, i) => 2019 + i); // 2018-19 .. 2025-26
const MIN_GAP = 15;
const WINDOW = 10;

const bucket = (j: number) => (j <= 2 ? "1-2" : j <= 5 ? "3-5" : "6-10");
const BUCKETS = ["1-2", "3-5", "6-10"] as const;

interface Unit {
  season: number;
  player: number;
  kind: "mid-season" | "season-opening";
  j: number;
  base: number;
  fp: number;
  /** Last season's FP/G (the simple baseline). */
  last: number | null;
}

/** Games 1-10 after each absence of 15+ team games in a row, with today's projection. */
function units(season: number, scoring: ScoringMap, cache: URL): Unit[] {
  const files = readdirSync(cache).filter((f) => f.endsWith(`-${season}.json`) && /^\d+-/.test(f));
  // Each game's two teams and tip, from every player's log; each player's games played.
  const teams = new Map<number, { H?: string; A?: string; t: number }>();
  const played = new Map<number, { game: number; t: number; home: boolean }[]>();
  for (const f of files) {
    const id = Number(f.split("-")[0]);
    const gs = (JSON.parse(readFileSync(new URL(f, cache), "utf8")) as GameLogEntry[]).filter(
      (g) => g.part === "regular",
    );
    for (const g of gs) {
      const t = Date.parse(g.date);
      const x = teams.get(g.gameId) ?? { t };
      if (g.home) x.A = g.opponent;
      else x.H = g.opponent;
      teams.set(g.gameId, x);
    }
    const p = gs
      .filter((g) => (g.line.MIN ?? 0) > 0)
      .map((g) => ({ game: g.gameId, t: Date.parse(g.date), home: g.home }))
      .sort((a, b) => a.t - b.t);
    if (p.length) played.set(id, p);
  }
  const schedule = new Map<string, number[]>();
  for (const x of teams.values())
    for (const team of [x.H, x.A])
      if (team) schedule.set(team, [...(schedule.get(team) ?? []), x.t]);
  for (const ts of schedule.values()) ts.sort((a, b) => a - b);

  // (player:game) -> games since the return and which kind.
  const since = new Map<string, { j: number; kind: Unit["kind"] }>();
  for (const [id, gs] of played) {
    let ret: { k: number; kind: Unit["kind"] } | null = null;
    for (let k = 0; k < gs.length; k++) {
      const g = gs[k]!;
      const tm = teams.get(g.game);
      const team = g.home ? tm?.H : tm?.A;
      const ts = team ? (schedule.get(team) ?? []) : [];
      const from = k === 0 ? -Infinity : gs[k - 1]!.t;
      const gap = ts.filter((t) => t > from && t < g.t).length;
      if (gap >= MIN_GAP) ret = { k, kind: k === 0 ? "season-opening" : "mid-season" };
      if (ret && k - ret.k < WINDOW)
        since.set(`${id}:${g.game}`, { j: k - ret.k + 1, kind: ret.kind });
    }
  }
  const rows: PlayerGame[] = playerGames(season, scoring, cache, false, 0);
  const out: Unit[] = [];
  for (const r of rows) {
    const s = since.get(`${r.player}:${r.gameId}`);
    if (!s) continue;
    out.push({
      season,
      player: r.player,
      kind: s.kind,
      j: s.j,
      base: predict(r),
      fp: r.fp,
      last: r.prior?.fp ?? null,
    });
  }
  return out;
}

/** Per player-season mean difference with a normal 95% interval. */
function judge(us: Unit[], d: (u: Unit) => number) {
  const by = new Map<string, number[]>();
  for (const u of us) {
    const k = `${u.season}:${u.player}`;
    by.set(k, [...(by.get(k) ?? []), d(u)]);
  }
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const sd = Math.sqrt(per.reduce((a, x) => a + (x - m) ** 2, 0) / (per.length - 1));
  const half = (1.96 * sd) / Math.sqrt(per.length);
  return { n: us.length, players: per.length, mean: m, lo: m - half, hi: m + half };
}
const fmt = (j: ReturnType<typeof judge>) =>
  `${j.mean.toFixed(3)} [${j.lo.toFixed(3)}, ${j.hi.toFixed(3)}]`;

function main() {
  const scoring = parseSettings(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/espn/test/fixtures/league.json", import.meta.url),
        "utf8",
      ),
    ),
  ).scoring;

  const fit = FIT.flatMap((s) => units(s, scoring, BOX));
  const count = (us: Unit[]) =>
    `${us.length} games, ${new Set(us.map((u) => `${u.season}:${u.player}`)).size} returns; ` +
    `mid-season ${us.filter((u) => u.kind === "mid-season").length}, season-opening ${us.filter((u) => u.kind === "season-opening").length}`;
  console.log(`Fit 2003-04 to 2016-17: ${count(fit)}`);
  const f = Object.fromEntries(
    BUCKETS.map((b) => {
      const us = fit.filter((u) => bucket(u.j) === b);
      return [b, us.reduce((a, u) => a + u.fp, 0) / us.reduce((a, u) => a + u.base, 0)];
    }),
  ) as Record<(typeof BUCKETS)[number], number>;
  console.log(`f (frozen): ${BUCKETS.map((b) => `${b} ${f[b].toFixed(4)}`).join(" · ")}`);
  if (process.env.DRY) return;

  const test = TEST.flatMap((s) => units(s, scoring, ESPN));
  if (process.env.EXPORT) {
    // Shipping (as registered): f refitted on every season, fit and test.
    const all = [...fit, ...test];
    const pooled = BUCKETS.map((b) => {
      const us = all.filter((u) => bucket(u.j) === b);
      return `${b} ${(us.reduce((a, u) => a + u.fp, 0) / us.reduce((a, u) => a + u.base, 0)).toFixed(4)} (${us.length})`;
    });
    console.log(`f refitted on all ${FIT.length + TEST.length} seasons: ${pooled.join(" · ")}`);
    return;
  }
  console.log(`Test 2018-19 to 2025-26: ${count(test)}\n`);
  const cand = (u: Unit) => u.base * f[bucket(u.j)];
  const table = (label: string, us: Unit[]) => {
    const sq = judge(us, (u) => (cand(u) - u.fp) ** 2 - (u.base - u.fp) ** 2);
    const ab = judge(us, (u) => Math.abs(cand(u) - u.fp) - Math.abs(u.base - u.fp));
    console.log(
      `| ${label} | ${sq.n} | ${sq.players} | ${mean(us.map((u) => u.fp)).toFixed(2)} | ${mean(us.map((u) => u.base)).toFixed(2)} | ${fmt(sq)} | ${fmt(ab)} | ${sq.hi < 0 && ab.hi < 0 ? "yes" : "no"} |`,
    );
  };
  console.log(
    "| Units | Games | Returns | Actual FP/G | Baseline | Δ squared (95%) | Δ absolute (95%) | Below 0 |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | --- | --- | --- |");
  table("All (the decision)", test);
  for (const k of ["mid-season", "season-opening"] as const)
    table(
      k,
      test.filter((u) => u.kind === k),
    );
  for (const b of BUCKETS)
    table(
      `games ${b}`,
      test.filter((u) => bucket(u.j) === b),
    );
  // Added after the pre-registration, before the test was judged (reported only): regulars, the
  // case the question is about, apart from fringe players back from DNPs or late signings.
  table(
    "last season ≥ 20 FP/G (added)",
    test.filter((u) => (u.last ?? 0) >= 20),
  );
  table(
    "≥ 20 FP/G, season-opening (added)",
    test.filter((u) => (u.last ?? 0) >= 20 && u.kind === "season-opening"),
  );

  const withLast = test.filter((u) => u.last != null);
  const lastSq = judge(withLast, (u) => (u.last! - u.fp) ** 2 - (u.base - u.fp) ** 2);
  const lastAb = judge(withLast, (u) => Math.abs(u.last! - u.fp) - Math.abs(u.base - u.fp));
  console.log(
    `\nSimple baseline (last season's FP/G) vs today's projection, ${withLast.length} games: squared ${fmt(lastSq)}, absolute ${fmt(lastAb)}`,
  );
  const tf = Object.fromEntries(
    BUCKETS.map((b) => {
      const us = test.filter((u) => bucket(u.j) === b);
      return [b, us.reduce((a, u) => a + u.fp, 0) / us.reduce((a, u) => a + u.base, 0)];
    }),
  );
  console.log(
    `Test seasons' own ratio (reported): ${BUCKETS.map((b) => `${b} ${tf[b]!.toFixed(4)}`).join(" · ")}`,
  );
}

main();
