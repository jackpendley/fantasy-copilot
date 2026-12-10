import "server-only";
// Test 5a, Part L (MODEL_CARD pre-registration 2026-12-11): the frozen absence-length model
// against ESPN's return dates on 2026-27's live log (official_status, status_events,
// game_participation). Read-only; prints aggregates only. Run by scripts/backtest-absence-length.ts
// (LIVE=1) or GET /api/model/absence-length.

import { normalizeStatus } from "@fantasy-copilot/fantasy-core";
import { db } from "@/lib/db";
import { espnConfig } from "@/lib/env";
import { scoringPeriodForDate } from "./calendar";
import { nbaSchedule } from "./data";
import { loadPlayerPool } from "./pool";
import {
  absenceGroup,
  durationBin,
  H,
  predictReason,
  type AbsenceGroup,
  type AbsenceTable,
} from "./absence-length";
import frozen from "./models/absence-length.json";

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Per-player mean difference (candidate − baseline) and a normal interval (z). */
function judge<T extends { player: number }>(rows: T[], d: (u: T) => number, z = 1.96) {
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

export async function absenceLengthLive(print: (line: string) => void = console.log) {
  const table = frozen as AbsenceTable;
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

  // Every player ESPN lists (rostered and free agents) with his current team.
  const { pool } = await loadPlayerPool();
  const espnTeam = new Map(pool.map((e) => [e.player.id, e.player.proTeamId]));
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
    const inGame = (t: number | undefined) =>
      t != null && (t === g.homeProTeamId || t === g.awayProTeamId) ? t : null;
    // No box-score row of his for this team (out since the season began): his ESPN team.
    const team = inGame(near?.team) ?? inGame(espnTeam.get(r.player_id));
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
  const byGroup: Record<string, number> = {};
  for (const u of units) byGroup[u.group] = (byGroup[u.group] ?? 0) + 1;
  print(
    `Part L (from ${FROM}): ${JSON.stringify(counts)}; players ${players}; groups ${JSON.stringify(byGroup)}`,
  );
  if (players < 60 || process.env.DATA_ONLY) {
    print(players < 60 ? "Fewer than 60 players: counts only (re-check weekly)." : "");
    return;
  }
  const model = (u: LiveUnit) => predictReason(table, u.group, u.missedBefore);
  const c1 = (u: LiveUnit) => Math.max(u.base, model(u));
  const c2 = model;
  const row = (label: string, us: LiveUnit[], c: (u: LiveUnit) => number, z: number) => {
    const sq = judge(us, (u) => (c(u) - u.m) ** 2 - (u.base - u.m) ** 2, z);
    const ab = judge(us, (u) => Math.abs(c(u) - u.m) - Math.abs(u.base - u.m), z);
    print(
      `| ${label} | ${us.length} | ${sq.players} | ${mean(us.map((u) => (u.base - u.m) ** 2)).toFixed(2)} | ${mean(us.map((u) => (c(u) - u.m) ** 2)).toFixed(2)} | ${fmt(sq)} | ${mean(us.map((u) => Math.abs(u.base - u.m))).toFixed(2)} | ${mean(us.map((u) => Math.abs(c(u) - u.m))).toFixed(2)} | ${fmt(ab)} | ${sq.hi < 0 && ab.hi < 0 ? "yes" : "no"} |`,
    );
  };
  print(
    "\n| Candidate | Units | Players | MSE ESPN | MSE cand. | Δ squared | MAE ESPN | MAE cand. | Δ absolute | Passes |",
  );
  print("| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | --- |");
  row("C1 later of (97.5%)", units, c1, Z_975);
  row("C2 model only (97.5%)", units, c2, Z_975);

  print("\nReported, not pass/fail (95%):");
  print(
    "| Subset | Units | Players | MSE ESPN | MSE cand. | Δ squared | MAE ESPN | MAE cand. | Δ absolute | Below 0 |",
  );
  print("| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | --- |");
  const sub = (label: string, us: LiveUnit[]) => {
    if (new Set(us.map((u) => u.player)).size < 5) {
      print(`| ${label} | ${us.length} | (fewer than 5 players) |`);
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
