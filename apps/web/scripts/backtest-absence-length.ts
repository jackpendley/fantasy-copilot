// Test 5a (MODEL_CARD pre-registration 2026-12-11): how many of his team's next games a player
// listed Out misses. Part H (this file, default): does the official report's reason, with the
// games he has already missed, predict that better than games-missed alone? Fit 2023-24 and
// 2024-25, test 2025-26. Read-only: cached official reports (data/local/injury-reports/) and
// ESPN game logs (data/local/backtest/); a missing game log is fetched and cached.
//
//   node --env-file=.env.local --conditions=react-server --import tsx scripts/backtest-absence-length.ts
//   DATA_ONLY=1 ... coverage and counts only.
//   EXPORT=1 ... also writes the model refitted on all three seasons (Part L's frozen model,
//                committed as lib/nba/models/absence-length.json).
//   LIVE=1 ... Part L: the frozen model against ESPN's return dates on 2026-27's live log
//              (official_status, status_events, game_participation). Needs DATABASE_URL; prints
//              aggregate numbers only.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  buildMatcher,
  fetchGameLog,
  toEspnTeam,
  type GameLogEntry,
  type OfficialInjuryReport,
} from "@fantasy-copilot/nba-data";
import { etDate } from "../lib/nba/calendar";
import { loadFreeAgents, loadLeague } from "../lib/nba/data";
import {
  absenceGroup,
  absenceModel,
  durationBin,
  H,
  type AbsenceUnit,
} from "../lib/nba/absence-length";
import { absenceLengthLive } from "../lib/nba/absence-length-live";

const LOGS = new URL("../data/local/backtest/", import.meta.url);
const REPORTS = new URL("../data/local/injury-reports/", import.meta.url);
mkdirSync(LOGS, { recursive: true });

/** Season by end year: 2026 = 2025-26. */
const SEASONS = [2024, 2025, 2026];
const FIT = [2024, 2025];
const TEST = 2026;

async function gameLog(id: number, season: number): Promise<GameLogEntry[]> {
  const file = new URL(`${id}-${season}.json`, LOGS);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const log = await fetchGameLog(id, season).catch(() => []);
  writeFileSync(file, JSON.stringify(log));
  return log;
}

/** Every cached report, by the game date its file is for, latest first. */
function cachedReports(): Map<string, OfficialInjuryReport[]> {
  const byDay = new Map<string, OfficialInjuryReport[]>();
  for (const f of readdirSync(REPORTS)) {
    if (!f.endsWith(".json")) continue;
    const r = JSON.parse(readFileSync(new URL(f, REPORTS), "utf8")).report as OfficialInjuryReport;
    const day = f.split("_")[1]!;
    byDay.set(day, [...(byDay.get(day) ?? []), r]);
  }
  for (const rs of byDay.values())
    rs.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return byDay;
}

async function units(
  season: number,
  pool: { id: number; name: string; team: string }[],
  reports: Map<string, OfficialInjuryReport[]>,
) {
  const logs = new Map<number, GameLogEntry[]>();
  for (let i = 0; i < pool.length; i += 8)
    await Promise.all(
      pool.slice(i, i + 8).map(async (p) => {
        const g = (await gameLog(p.id, season)).filter((x) => x.part === "regular");
        if (g.length) logs.set(p.id, g);
      }),
    );
  const played = new Map<number, Set<string>>();
  // Each team's games (date -> tip, ms): every game appears as some pool player's opponent.
  const tips = new Map<string, Map<string, number>>();
  for (const [id, gs] of logs) {
    played.set(
      id,
      new Set(gs.filter((g) => (g.line.MIN ?? 0) > 0).map((g) => etDate(new Date(g.date)))),
    );
    for (const g of gs) {
      if (!tips.has(g.opponent)) tips.set(g.opponent, new Map());
      tips.get(g.opponent)!.set(etDate(new Date(g.date)), Date.parse(g.date));
    }
  }
  const match = buildMatcher(pool);
  const coverage = { teamGames: 0, withReport: 0, out: 0, kept: 0, matched: 0, units: 0 };
  const out: AbsenceUnit[] = [];
  for (const [team, days] of tips) {
    const order = [...days.keys()].sort();
    for (let i = 0; i < order.length; i++) {
      const day = order[i]!;
      coverage.teamGames++;
      // The latest report published at or before an hour before tip.
      const cutoff = days.get(day)! - 3_600_000;
      const r = (reports.get(day) ?? []).find((x) => Date.parse(x.publishedAt) <= cutoff);
      if (!r) continue;
      coverage.withReport++;
      const seen = new Set<number>();
      for (const e of r.entries) {
        if (e.gameDate !== day || e.status !== "Out" || toEspnTeam(e.teamAbbr) !== team) continue;
        coverage.out++;
        const group = absenceGroup(e.reason);
        if (!group) continue;
        coverage.kept++;
        const id = match(e.name, team);
        if (id == null || !played.has(id) || seen.has(id)) continue;
        seen.add(id);
        coverage.matched++;
        const p = played.get(id)!;
        // He was listed Out but played: not an absence (a late change); M = 0 counts as is.
        let missedBefore = 0;
        for (let k = i - 1; k >= 0 && !p.has(order[k]!); k--) missedBefore++;
        let m = 0;
        for (let k = i; k < order.length && m < H && !p.has(order[k]!); k++) m++;
        // Test 5c: games missed to the season's end (R = team games left, this one included).
        let mR = 0;
        for (let k = i; k < order.length && !p.has(order[k]!); k++) mR++;
        const R = order.length - i;
        out.push({ season, day, player: id, group, missedBefore, m, reason: e.reason ?? "" });
        seasonOut.set(out.at(-1)!, { mR, R });
        coverage.units++;
      }
    }
  }
  return { units: out, coverage };
}

/** Test 5c's outcome for each unit (games missed to season end, and games left). */
const seasonOut = new Map<AbsenceUnit, { mR: number; R: number }>();

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Per-player mean difference (candidate − baseline) and a normal interval (z). */
function judge(rows: AbsenceUnit[], d: (u: AbsenceUnit) => number, z = 1.96) {
  const by = new Map<number, number[]>();
  for (const u of rows) by.set(u.player, [...(by.get(u.player) ?? []), d(u)]);
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const sd = Math.sqrt(per.reduce((a, x) => a + (x - m) ** 2, 0) / (per.length - 1));
  const half = (z * sd) / Math.sqrt(per.length);
  return { players: per.length, mean: m, lo: m - half, hi: m + half };
}
const fmt = (j: ReturnType<typeof judge>) =>
  `${j.mean.toFixed(4)} [${j.lo.toFixed(4)}, ${j.hi.toFixed(4)}]`;

async function main() {
  if (process.env.LIVE) return absenceLengthLive();
  const [league, fas] = await Promise.all([loadLeague(1, "2026-10-20"), loadFreeAgents(1)]);
  const seen = new Set<number>();
  const pool = [...league.teams.flatMap((t) => t.roster), ...fas.map((f) => f.player)]
    .filter((p) => !seen.has(p.id) && seen.add(p.id))
    .map((p) => ({ id: p.id, name: p.name, team: p.proTeam }));
  const reports = cachedReports();
  console.log(`players: ${pool.length}; cached report days: ${reports.size}`);

  const all = new Map<number, AbsenceUnit[]>();
  for (const season of SEASONS) {
    const s = await units(season, pool, reports);
    all.set(season, s.units);
    const byGroup: Record<string, number> = {};
    for (const u of s.units) byGroup[u.group] = (byGroup[u.group] ?? 0) + 1;
    console.log(season, JSON.stringify(s.coverage), JSON.stringify(byGroup));
  }
  if (process.env.DATA_ONLY) return;

  const fit = FIT.flatMap((s) => all.get(s)!);
  const test = all.get(TEST)!;
  if (process.env.SEASON_OUT) return testSeasonOut(fit, test);
  const { duration, reason } = absenceModel(fit);
  console.log(`\nPart H: fit ${fit.length} units, test ${test.length} units`);
  const sq = judge(test, (u) => (reason(u) - u.m) ** 2 - (duration(u) - u.m) ** 2);
  const ab = judge(test, (u) => Math.abs(reason(u) - u.m) - Math.abs(duration(u) - u.m));
  console.log(
    `| Players | MSE duration | MSE reason | Δ squared (95%) | MAE duration | MAE reason | Δ absolute (95%) |`,
  );
  console.log("| ---: | ---: | ---: | --- | ---: | ---: | --- |");
  console.log(
    `| ${sq.players} | ${mean(test.map((u) => (duration(u) - u.m) ** 2)).toFixed(3)} | ${mean(test.map((u) => (reason(u) - u.m) ** 2)).toFixed(3)} | ${fmt(sq)} | ${mean(test.map((u) => Math.abs(duration(u) - u.m))).toFixed(3)} | ${mean(test.map((u) => Math.abs(reason(u) - u.m))).toFixed(3)} | ${fmt(ab)} |`,
  );
  console.log(`Passes: ${sq.hi < 0 && ab.hi < 0 ? "yes" : "no"}`);

  console.log("\nTest season by group (reported):");
  console.log("| Group | Units | Mean M | Duration | Reason |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  const groups = [...new Set(test.map((u) => u.group))].sort();
  for (const g of groups) {
    const us = test.filter((u) => u.group === g);
    console.log(
      `| ${g} | ${us.length} | ${mean(us.map((u) => u.m)).toFixed(2)} | ${mean(us.map(duration)).toFixed(2)} | ${mean(us.map(reason)).toFixed(2)} |`,
    );
  }
  console.log("\nTest season by games already missed (reported):");
  console.log("| Bin | Units | Mean M | Duration | Reason |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  for (const b of ["0", "1-2", "3-6", "7-14", "15-29", "30+"]) {
    const us = test.filter((u) => durationBin(u.missedBefore) === b);
    if (!us.length) continue;
    console.log(
      `| ${b} | ${us.length} | ${mean(us.map((u) => u.m)).toFixed(2)} | ${mean(us.map(duration)).toFixed(2)} | ${mean(us.map(reason)).toFixed(2)} |`,
    );
  }

  if (process.env.EXPORT) {
    const frozen = absenceModel([...fit, ...test]);
    const file = new URL("../data/local/absence-model.json", import.meta.url);
    writeFileSync(file, JSON.stringify(frozen.table, null, 1));
    console.log(`\nFrozen model (all three seasons) written to ${file.pathname}`);
  }
}

/** Kaplan–Meier S(k) = P(T > k), k = 0.., from (T, returned?) pairs; censored when not returned. */
function kaplanMeier(xs: { t: number; event: boolean }[]): number[] {
  const max = Math.max(0, ...xs.map((x) => x.t));
  const s: number[] = [];
  let surv = 1;
  for (let j = 0; j <= max; j++) {
    const atRisk = xs.filter((x) => x.t >= j).length;
    const d = xs.filter((x) => x.t === j && x.event).length;
    if (atRisk) surv *= 1 - d / atRisk;
    s.push(surv);
  }
  return s;
}

/** Test 5c (MODEL_CARD pre-registration 2026-12-11): games missed to the end of the season. */
function testSeasonOut(fit: AbsenceUnit[], test: AbsenceUnit[]) {
  const pair = (u: AbsenceUnit) => {
    const o = seasonOut.get(u)!;
    return { t: o.mR, event: o.mR < o.R };
  };
  const curves = new Map<string, number[]>();
  const by = (key: (u: AbsenceUnit) => string) => {
    const m = new Map<string, AbsenceUnit[]>();
    for (const u of fit) m.set(key(u), [...(m.get(key(u)) ?? []), u]);
    return m;
  };
  const cellKey = (u: AbsenceUnit) => `c:${u.group}|${durationBin(u.missedBefore)}`;
  const groupKey = (u: AbsenceUnit) => `g:${u.group}`;
  const binKey = (u: AbsenceUnit) => `b:${durationBin(u.missedBefore)}`;
  for (const key of [cellKey, groupKey, binKey])
    for (const [k, us] of by(key))
      if (us.length >= 30 || key === binKey) curves.set(k, kaplanMeier(us.map(pair)));
  const curve = (u: AbsenceUnit) =>
    curves.get(cellKey(u)) ?? curves.get(groupKey(u)) ?? curves.get(binKey(u))!;
  const S = (c: number[], k: number) => c[Math.min(k, c.length - 1)]!;
  const cand = (u: AbsenceUnit) => {
    const { R } = seasonOut.get(u)!;
    const c = curve(u);
    let e = 0;
    for (let k = 0; k < R; k++) e += S(c, k);
    return e;
  };
  const ten = absenceModel(fit);
  const base = (u: AbsenceUnit) => Math.min(seasonOut.get(u)!.R, ten.reason(u));
  const mR = (u: AbsenceUnit) => seasonOut.get(u)!.mR;
  const sq = judge(test, (u) => (cand(u) - mR(u)) ** 2 - (base(u) - mR(u)) ** 2);
  const ab = judge(test, (u) => Math.abs(cand(u) - mR(u)) - Math.abs(base(u) - mR(u)));
  console.log(`\nTest 5c: fit ${fit.length} units, test ${test.length} units`);
  console.log(
    "| Players | MSE 5a (≤10) | MSE season | Δ squared (95%) | MAE 5a | MAE season | Δ absolute (95%) |",
  );
  console.log("| ---: | ---: | ---: | --- | ---: | ---: | --- |");
  console.log(
    `| ${sq.players} | ${mean(test.map((u) => (base(u) - mR(u)) ** 2)).toFixed(2)} | ${mean(test.map((u) => (cand(u) - mR(u)) ** 2)).toFixed(2)} | ${fmt(sq)} | ${mean(test.map((u) => Math.abs(base(u) - mR(u)))).toFixed(2)} | ${mean(test.map((u) => Math.abs(cand(u) - mR(u)))).toFixed(2)} | ${fmt(ab)} |`,
  );
  console.log(`Passes: ${sq.hi < 0 && ab.hi < 0 ? "yes" : "no"}`);
  const calls = test.filter((u) => {
    const { R } = seasonOut.get(u)!;
    return R >= 10 && cand(u) >= 0.9 * R;
  });
  const right = calls.filter((u) => mR(u) >= 0.9 * seasonOut.get(u)!.R);
  console.log(
    `Season-out calls: ${calls.length} units, ${new Set(calls.map((u) => u.player)).size} players; precision ${calls.length ? (right.length / calls.length).toFixed(3) : "n/a"} (${right.length}/${calls.length})`,
  );
  console.log("\n| Group | Units | Mean M_R | 5a | Season | Calls |");
  console.log("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const g of [...new Set(test.map((u) => u.group))].sort()) {
    const us = test.filter((u) => u.group === g);
    console.log(
      `| ${g} | ${us.length} | ${mean(us.map(mR)).toFixed(2)} | ${mean(us.map(base)).toFixed(2)} | ${mean(us.map(cand)).toFixed(2)} | ${calls.filter((u) => u.group === g).length} |`,
    );
  }
  if (process.env.EXPORT) {
    const file = new URL("../data/local/season-out-curves.json", import.meta.url);
    writeFileSync(file, JSON.stringify(Object.fromEntries(curves)));
    console.log(`curves written to ${file.pathname}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
