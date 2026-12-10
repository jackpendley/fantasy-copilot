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
import { normalizeStatus } from "@fantasy-copilot/fantasy-core";
import { etDate, scoringPeriodForDate } from "../lib/nba/calendar";
import { loadFreeAgents, loadLeague, nbaSchedule } from "../lib/nba/data";
import { db } from "../lib/db";
import { espnConfig } from "../lib/env";
import {
  absenceGroup,
  absenceModel,
  durationBin,
  H,
  predictReason,
  type AbsenceGroup,
  type AbsenceTable,
  type AbsenceUnit,
} from "../lib/nba/absence-length";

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
  if (process.env.LIVE) return live();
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

/** Part L's unit: the live log's Out listing, ESPN's view before tip, and the outcome. */
interface LiveUnit {
  player: number;
  group: AbsenceGroup;
  missedBefore: number;
  m: number;
  /** Today's rule (absenceOf on ESPN's feed), in his team's games, ≤ H. */
  base: number;
  espnOut: boolean;
  flagged: boolean;
}

const OUT = new Set(["OUT", "INJURY_RESERVE", "SUSPENSION"]);
const FLAGS = /indefinitely|stepped away|no timetable|personal|out for the season/i;
/** Two candidates: Bonferroni, a two-sided 97.5% interval. */
const Z_975 = 2.2414;
const FROM = "2026-10-27";

async function live() {
  const table = JSON.parse(
    readFileSync(new URL("../lib/nba/models/absence-length.json", import.meta.url), "utf8"),
  ) as AbsenceTable;
  const sql = db();
  const schedule = (await nbaSchedule(espnConfig().season)).filter((g) => g.scoringPeriodId >= 1);
  const byTeam = new Map<number, typeof schedule>();
  for (const g of schedule)
    for (const t of [g.homeProTeamId, g.awayProTeamId])
      byTeam.set(t, [...(byTeam.get(t) ?? []), g]);
  for (const gs of byTeam.values()) gs.sort((a, b) => a.date - b.date);
  const gameById = new Map(schedule.map((g) => [g.gameId, g]));

  const part = await sql<
    { game_id: string; player_id: number; team_id: number; played: boolean; minutes: number }[]
  >`select game_id, player_id, team_id, played, minutes from game_participation`;
  const played = new Set<string>();
  const recorded = new Set<string>();
  const teamOf = new Map<number, { t: number; team: number }[]>();
  for (const r of part) {
    const gid = Number(r.game_id);
    recorded.add(`${gid}:${r.team_id}`);
    if (r.played && r.minutes > 0) played.add(`${gid}:${r.player_id}`);
    const g = gameById.get(gid);
    if (g)
      teamOf.set(r.player_id, [...(teamOf.get(r.player_id) ?? []), { t: g.date, team: r.team_id }]);
  }
  const official = await sql<
    {
      player_id: number;
      game_id: string | null;
      tip: Date | null;
      status: string;
      reason: string | null;
      published_at: Date;
    }[]
  >`select player_id, game_id, tip, status, reason, published_at from official_status
    where game_date >= ${FROM} and game_id is not null order by published_at`;
  const espn = await sql<
    {
      player_id: number;
      status: string;
      detail: string | null;
      return_date: string | null;
      observed_at: Date;
    }[]
  >`select player_id, status, detail, return_date::text as return_date, observed_at from status_events
    where source = 'espn_injuries' and observed_at >= '2026-10-20' order by observed_at`;
  const espnBy = new Map<number, (typeof espn)[number][]>();
  for (const r of espn) espnBy.set(r.player_id, [...(espnBy.get(r.player_id) ?? []), r]);

  // The latest official row per player-game published at or before an hour before tip.
  const latest = new Map<string, (typeof official)[number]>();
  for (const r of official) {
    const g = gameById.get(Number(r.game_id));
    if (!g) continue;
    const cutoff = (r.tip ? r.tip.getTime() : g.date) - 3_600_000;
    if (r.published_at.getTime() <= cutoff) latest.set(`${g.gameId}:${r.player_id}`, r);
  }

  const counts = { listedOut: 0, kept: 0, noTeam: 0, incomplete: 0, units: 0 };
  const units: LiveUnit[] = [];
  for (const [key, r] of latest) {
    if (r.status !== "Out") continue;
    counts.listedOut++;
    const group = absenceGroup(r.reason);
    if (!group) continue;
    counts.kept++;
    const g = gameById.get(Number(key.split(":")[0]))!;
    // His team: his box-score row nearest this game.
    const rows = teamOf.get(r.player_id) ?? [];
    const near = rows.sort((a, b) => Math.abs(a.t - g.date) - Math.abs(b.t - g.date))[0];
    const team = near && [g.homeProTeamId, g.awayProTeamId].includes(near.team) ? near.team : null;
    if (team == null) {
      counts.noTeam++;
      continue;
    }
    const tg = byTeam.get(team)!;
    const i = tg.findIndex((x) => x.gameId === g.gameId);
    const did = (x: (typeof tg)[number]) => played.has(`${x.gameId}:${r.player_id}`);
    const done = (x: (typeof tg)[number]) => recorded.has(`${x.gameId}:${team}`);
    let missedBefore = 0;
    for (let k = i - 1; k >= 0 && done(tg[k]!) && !did(tg[k]!); k--) missedBefore++;
    let m = 0;
    let complete = false;
    for (let k = i; k < tg.length; k++) {
      if (m >= H) {
        complete = true;
        break;
      }
      if (!done(tg[k]!)) break;
      if (did(tg[k]!)) {
        complete = true;
        break;
      }
      m++;
    }
    if (!complete && m >= H) complete = true;
    if (!complete) {
      counts.incomplete++;
      continue;
    }
    // ESPN's feed as last seen at or before an hour before tip (today's rule reads it).
    const cutoff = (r.tip ? r.tip.getTime() : g.date) - 3_600_000;
    const e = (espnBy.get(r.player_id) ?? [])
      .filter((x) => x.observed_at.getTime() <= cutoff)
      .at(-1);
    const espnOut = !!e && OUT.has(normalizeStatus(e.status));
    let base = 0;
    if (espnOut) {
      const today = g.scoringPeriodId;
      const back = e!.return_date ? scoringPeriodForDate(e!.return_date) : today + 7;
      const outUntil = Math.max(back, today + 1);
      base = tg.slice(i).filter((x) => x.scoringPeriodId < outUntil).length;
    }
    units.push({
      player: r.player_id,
      group,
      missedBefore,
      m,
      base: Math.min(H, base),
      espnOut,
      flagged: FLAGS.test(e?.detail ?? ""),
    });
    counts.units++;
  }
  const players = new Set(units.map((u) => u.player)).size;
  console.log(`Part L (from ${FROM}): ${JSON.stringify(counts)}; players ${players}`);
  if (players < 60 || process.env.DATA_ONLY) {
    console.log(players < 60 ? "Fewer than 60 players: counts only (re-check weekly)." : "");
    return;
  }
  const model = (u: LiveUnit) => predictReason(table, u.group, u.missedBefore);
  const c1 = (u: LiveUnit) => Math.max(u.base, model(u));
  const c2 = model;
  const asUnit = (u: LiveUnit) => u as unknown as AbsenceUnit;
  const row = (label: string, us: LiveUnit[], c: (u: LiveUnit) => number, z: number) => {
    const sq = judge(
      us.map(asUnit),
      (x) => {
        const u = x as unknown as LiveUnit;
        return (c(u) - u.m) ** 2 - (u.base - u.m) ** 2;
      },
      z,
    );
    const ab = judge(
      us.map(asUnit),
      (x) => {
        const u = x as unknown as LiveUnit;
        return Math.abs(c(u) - u.m) - Math.abs(u.base - u.m);
      },
      z,
    );
    console.log(
      `| ${label} | ${us.length} | ${sq.players} | ${mean(us.map((u) => (u.base - u.m) ** 2)).toFixed(2)} | ${mean(us.map((u) => (c(u) - u.m) ** 2)).toFixed(2)} | ${fmt(sq)} | ${mean(us.map((u) => Math.abs(u.base - u.m))).toFixed(2)} | ${mean(us.map((u) => Math.abs(c(u) - u.m))).toFixed(2)} | ${fmt(ab)} | ${sq.hi < 0 && ab.hi < 0 ? "yes" : "no"} |`,
    );
  };
  console.log(
    "\n| Candidate | Units | Players | MSE ESPN | MSE cand. | Δ squared | MAE ESPN | MAE cand. | Δ absolute | Passes |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | --- |");
  row("C1 later of (97.5%)", units, c1, Z_975);
  row("C2 model only (97.5%)", units, c2, Z_975);

  console.log("\nReported, not pass/fail (95%):");
  console.log(
    "| Subset | Units | Players | MSE ESPN | MSE cand. | Δ squared | MAE ESPN | MAE cand. | Δ absolute | Below 0 |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | --- |");
  const sub = (label: string, us: LiveUnit[]) => {
    if (new Set(us.map((u) => u.player)).size < 5) {
      console.log(`| ${label} | ${us.length} | (fewer than 5 players) |`);
      return;
    }
    row(`${label}, C1`, us, c1, 1.96);
    row(`${label}, C2`, us, c2, 1.96);
  };
  sub(
    "ESPN lists him out",
    units.filter((u) => u.espnOut),
  );
  sub(
    "ESPN note flagged",
    units.filter((u) => u.flagged),
  );
  for (const g of [...new Set(units.map((u) => u.group))].sort())
    sub(
      `group ${g}`,
      units.filter((u) => u.group === g),
    );
  for (const b of ["0", "1-2", "3-6", "7-14", "15-29", "30+"])
    sub(
      `missed ${b}`,
      units.filter((u) => durationBin(u.missedBefore) === b),
    );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
