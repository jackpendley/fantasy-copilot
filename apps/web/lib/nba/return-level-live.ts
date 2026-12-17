import "server-only";
// Test 5b's reported comparison with ESPN (MODEL_CARD pre-registration 2026-12-11): on 2026-27's
// saved pre-game projections, a player's games 1-10 after missing 15+ of his team's games in a
// row, scored against what he did. ESPN's projection, ours as it stood (saved before the ramp
// shipped on Dec 11), and ours × f (ADR-077). Read-only; prints aggregates only. Reported, not
// pass/fail.

import { db } from "@/lib/db";
import { espnConfig } from "@/lib/env";
import { nbaSchedule } from "./data";
import { rampFactor, RETURN_GAP, RETURN_WINDOW } from "./return-ramp";

/** The ramp shipped on this day: saved projections before it are ours without it. */
const SHIPPED = "2026-12-11";

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Per-player mean difference (a − b) of a loss, with a normal 95% interval. */
function diff<T extends { player: number }>(rows: T[], d: (u: T) => number) {
  const by = new Map<number, number[]>();
  for (const u of rows) by.set(u.player, [...(by.get(u.player) ?? []), d(u)]);
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const sd =
    per.length > 1 ? Math.sqrt(per.reduce((a, x) => a + (x - m) ** 2, 0) / (per.length - 1)) : 0;
  const half = (1.96 * sd) / Math.sqrt(per.length);
  return `${m.toFixed(2)} [${(m - half).toFixed(2)}, ${(m + half).toFixed(2)}]`;
}

export async function returnLevelLive(print: (line: string) => void = console.log) {
  const sql = db();
  const schedule = (await nbaSchedule(espnConfig().season)).filter((g) => g.scoringPeriodId >= 1);
  const gameById = new Map(schedule.map((g) => [g.gameId, g]));
  const byTeam = new Map<number, number[]>();
  for (const g of schedule)
    for (const t of [g.homeProTeamId, g.awayProTeamId])
      byTeam.set(t, [...(byTeam.get(t) ?? []), g.date]);
  for (const ts of byTeam.values()) ts.sort((a, b) => a - b);

  const part = await sql<
    { game_id: string; player_id: number; team_id: number; played: boolean; minutes: number }[]
  >`select game_id, player_id, team_id, played, minutes from game_participation`;
  // Each player's games played: tip and team.
  const played = new Map<number, { t: number; team: number; game: number }[]>();
  for (const r of part) {
    const g = gameById.get(Number(r.game_id));
    if (!g || !r.played || !(r.minutes > 0)) continue;
    played.set(r.player_id, [
      ...(played.get(r.player_id) ?? []),
      { t: g.date, team: r.team_id, game: g.gameId },
    ]);
  }
  // (player:game) -> game number since a return after RETURN_GAP+ team games missed.
  const since = new Map<string, number>();
  for (const [id, gs] of played) {
    gs.sort((a, b) => a.t - b.t);
    let ret = -1;
    for (let k = 0; k < gs.length; k++) {
      const from = k ? gs[k - 1]!.t : -Infinity;
      const gap = (byTeam.get(gs[k]!.team) ?? []).filter((t) => t > from && t < gs[k]!.t).length;
      if (gap >= RETURN_GAP) ret = k;
      if (ret >= 0 && k - ret < RETURN_WINDOW) since.set(`${id}:${gs[k]!.game}`, k - ret + 1);
    }
  }

  const rows = await sql<
    {
      game_id: string;
      player_id: number;
      model_fppg: number | null;
      espn_fppg: number | null;
      fp: number;
    }[]
  >`select p.game_id, p.player_id, p.model_fppg, p.espn_fppg, r.fp
    from pregame_projections p join game_results r using (game_id, player_id)
    where p.snapshot = 'pregame' and p.tip < ${SHIPPED}`;
  const units = rows.flatMap((r) => {
    const j = since.get(`${r.player_id}:${Number(r.game_id)}`);
    if (j == null || r.model_fppg == null || r.espn_fppg == null) return [];
    return [
      {
        player: r.player_id,
        j,
        fp: r.fp,
        espn: r.espn_fppg,
        ours: r.model_fppg,
        ramped: r.model_fppg * rampFactor(j),
      },
    ];
  });
  const players = new Set(units.map((u) => u.player)).size;
  print(
    `Returns after ${RETURN_GAP}+ games missed, games 1-${RETURN_WINDOW}, saved before ${SHIPPED}:`,
  );
  print(`${units.length} games, ${players} players`);
  if (players < 3) {
    print("Too few players to compare.");
    return;
  }
  print("\n| Projection | Mean | Actual | MSE | MAE |");
  print("| --- | ---: | ---: | ---: | ---: |");
  for (const [label, f] of [
    ["ESPN", (u: (typeof units)[number]) => u.espn],
    ["Ours (as saved)", (u: (typeof units)[number]) => u.ours],
    ["Ours × f (ADR-077)", (u: (typeof units)[number]) => u.ramped],
  ] as const)
    print(
      `| ${label} | ${mean(units.map(f)).toFixed(2)} | ${mean(units.map((u) => u.fp)).toFixed(2)} | ${mean(units.map((u) => (f(u) - u.fp) ** 2)).toFixed(1)} | ${mean(units.map((u) => Math.abs(f(u) - u.fp))).toFixed(2)} |`,
    );
  print("\nPer-player differences (95%), reported only:");
  print(
    `- Ours × f vs ESPN: squared ${diff(units, (u) => (u.ramped - u.fp) ** 2 - (u.espn - u.fp) ** 2)}, absolute ${diff(units, (u) => Math.abs(u.ramped - u.fp) - Math.abs(u.espn - u.fp))}`,
  );
  print(
    `- Ours × f vs ours: squared ${diff(units, (u) => (u.ramped - u.fp) ** 2 - (u.ours - u.fp) ** 2)}, absolute ${diff(units, (u) => Math.abs(u.ramped - u.fp) - Math.abs(u.ours - u.fp))}`,
  );
}
