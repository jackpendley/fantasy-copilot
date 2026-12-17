// Check (MODEL_CARD, Dec 17): the minutes trend (passed Oct 20, shipped) never applied in
// production: it reads a player's games from ESPN's roster entries, which don't carry them. Would
// this season's logged projections have done better with it? Frozen settings (Oct 20), so this
// season is out of sample. Candidate = logged `model_fppg` × the trend from his recorded games
// before that day (each divided by its stored context factor, as production does). Games played,
// squared error; per-player means with a 95% interval. Read-only transaction.
//
//   node --env-file=.env.local --conditions=react-server --import tsx scripts/check-minutes-trend.ts

import { gunzipSync } from "node:zlib";
import postgres from "postgres";
import { fetchProSchedule, parseProSchedule } from "@fantasy-copilot/espn";
import type { ContextPayload } from "../lib/nba/context";
import { mean } from "./teammate-context";

const TREND_WINDOW = 5;
const TREND_MIN_GAMES = 8;
const TREND_STRENGTH = 0.5;

function trend(mins: number[]): number {
  if (mins.length < TREND_MIN_GAMES) return 1;
  const ratio = Math.min(1.4, Math.max(0.6, mean(mins.slice(-TREND_WINDOW)) / mean(mins)));
  return 1 + TREND_STRENGTH * (ratio - 1);
}

function judge(d: { player: number; x: number }[]) {
  const by = new Map<number, number[]>();
  for (const r of d) by.set(r.player, [...(by.get(r.player) ?? []), r.x]);
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const half = (1.96 * Math.sqrt(mean(per.map((x) => (x - m) ** 2)))) / Math.sqrt(per.length);
  return `${m >= 0 ? "+" : ""}${m.toFixed(2)} [${(m - half).toFixed(2)}, ${(m + half).toFixed(2)}] (${d.length} games, ${per.length} players)`;
}

async function main() {
  const sp = new Map(
    parseProSchedule(await fetchProSchedule(2027)).map((g) => [g.gameId, g.scoringPeriodId]),
  );
  const db = postgres(process.env.DATABASE_URL!, { max: 1 });
  const [logged, games, ctx] = await db.begin(
    "read only",
    async (sql) =>
      [
        await sql<{ game_id: string; player_id: number; model_fppg: number; fp: number }[]>`
      select p.game_id, p.player_id, p.model_fppg, r.fp from pregame_projections p
      join game_results r using (game_id, player_id)
      where p.snapshot = 'pregame' and p.model_fppg is not null`,
        await sql<{ game_id: string; player_id: number; min: number }[]>`
      select p.game_id, p.player_id, coalesce((r.line->>'MIN')::float, 0) as min
      from game_participation p join game_results r using (game_id, player_id) where p.played`,
        await sql<{ value: { gz: string } }[]>`select value from view_cache where key = 'context'`,
      ] as const,
  );
  await db.end();
  const payload: ContextPayload = JSON.parse(
    gunzipSync(Buffer.from(ctx[0]!.value.gz, "base64")).toString("utf8"),
  );
  const factor = new Map(
    Object.values(payload.adj)
      .flat()
      .map(([game, , f]) => [game, f]),
  );
  const logs = new Map<number, { sp: number; min: number; game: number }[]>();
  for (const g of games) {
    const s = sp.get(Number(g.game_id));
    if (s == null || g.min <= 0) continue;
    const l = logs.get(g.player_id) ?? [];
    l.push({ sp: s, min: g.min, game: Number(g.game_id) });
    logs.set(g.player_id, l);
  }
  for (const l of logs.values()) l.sort((a, b) => a.sp - b.sp);

  const rows = logged.flatMap((r) => {
    const day = sp.get(Number(r.game_id));
    if (day == null) return [];
    const mins = (logs.get(r.player_id) ?? [])
      .filter((g) => g.sp < day)
      .map((g) => g.min / (factor.get(g.game) ?? 1));
    return [{ player: r.player_id, ours: r.model_fppg, actual: r.fp, t: trend(mins) }];
  });
  const moved = rows.filter((r) => r.t !== 1);
  const se = (p: number, a: number) => (p - a) ** 2;
  console.log(`${rows.length} logged games played; the trend moves ${moved.length}`);
  console.log(
    `trend factor: mean ${mean(moved.map((r) => r.t)).toFixed(3)}, ` +
      `share below 0.95 ${((100 * moved.filter((r) => r.t < 0.95).length) / moved.length).toFixed(0)}%, ` +
      `above 1.05 ${((100 * moved.filter((r) => r.t > 1.05).length) / moved.length).toFixed(0)}%`,
  );
  console.log(
    "squared error, with trend − without:",
    judge(
      moved.map((r) => ({
        player: r.player,
        x: se(r.ours * r.t, r.actual) - se(r.ours, r.actual),
      })),
    ),
  );
  console.log(
    "absolute error, with trend − without:",
    judge(
      moved.map((r) => ({
        player: r.player,
        x: Math.abs(r.ours * r.t - r.actual) - Math.abs(r.ours - r.actual),
      })),
    ),
  );
  for (const [name, f] of [
    ["trend < 0.95", (t: number) => t < 0.95],
    ["0.95–1.05", (t: number) => t >= 0.95 && t <= 1.05],
    ["trend > 1.05", (t: number) => t > 1.05],
  ] as const) {
    const rs = moved.filter((r) => f(r.t));
    console.log(
      `  ${name.padEnd(12)} squared:`,
      judge(
        rs.map((r) => ({ player: r.player, x: se(r.ours * r.t, r.actual) - se(r.ours, r.actual) })),
      ),
      `signed miss without: ${mean(rs.map((r) => r.ours - r.actual)).toFixed(2)}`,
    );
  }
}

main();
