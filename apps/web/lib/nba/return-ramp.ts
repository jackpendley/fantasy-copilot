// The first games after a long absence score below the projection (ADR-077; MODEL_CARD test 5b,
// passed 2026-12-11). After missing 15 or more of his team's games in a row, a player's next 10
// games are projected at f of today's projection: 0.689 for games 1-2, 0.909 for 3-5, 0.976 for
// 6-10 (refitted on 22 seasons). Attached to the player as day steps (RosterPlayer.returnRamp),
// which factorOn multiplies in, so the week projection, season value, simulator and card all
// count it. Pure.

import type { ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import { absenceOf, type Report } from "./availability";

/** Team games missed in a row that make a return. */
export const RETURN_GAP = 15;
/** Games after the return that are scaled. */
export const RETURN_WINDOW = 10;

/** f by game number since the return (1 = the first game back). */
export function rampFactor(j: number): number {
  if (j <= 2) return 0.6888;
  if (j <= 5) return 0.9092;
  if (j <= RETURN_WINDOW) return 0.9762;
  return 1;
}

/** Each team's game days (scoring periods), sorted. */
export function teamGameDays(games: ProGame[]): Map<number, number[]> {
  const days = new Map<number, Set<number>>();
  for (const g of games) {
    if (g.scoringPeriodId < 1) continue;
    for (const t of [g.homeProTeamId, g.awayProTeamId]) {
      if (!days.has(t)) days.set(t, new Set());
      days.get(t)!.add(g.scoringPeriodId);
    }
  }
  return new Map([...days].map(([t, s]) => [t, [...s].sort((a, b) => a - b)]));
}

/**
 * His ramp from `today` on, as day steps (the factor from each day until the next step), or
 * undefined when none applies.
 * - Out now (`outUntil`): if the games he has missed plus those until his return make 15 or
 *   more, his first 10 team games from the return day.
 * - Back already, after such an absence: his remaining games of the 10.
 * `playedDays`: the scoring periods he has played this season, sorted.
 */
export function returnRamp(
  playedDays: number[],
  teamDays: number[],
  today: number,
  outUntil: number | null,
): { day: number; factor: number }[] | undefined {
  const played = playedDays.filter((d) => d < today);
  const between = (a: number, b: number) => teamDays.filter((d) => d > a && d < b).length;
  const last = played.at(-1) ?? -Infinity;

  let upcoming: number[] = [];
  let j0 = 0;
  if (outUntil != null) {
    const missed = between(last, today) + teamDays.filter((d) => d >= today && d < outUntil).length;
    if (missed < RETURN_GAP) return undefined;
    upcoming = teamDays.filter((d) => d >= outUntil);
  } else {
    let since = -1;
    for (let k = 0; k < played.length; k++)
      if (between(k ? played[k - 1]! : -Infinity, played[k]!) >= RETURN_GAP) since = k;
    if (since < 0) return undefined;
    j0 = played.length - since;
    if (j0 >= RETURN_WINDOW) return undefined;
    upcoming = teamDays.filter((d) => d >= today);
  }
  const days = upcoming.slice(0, RETURN_WINDOW - j0);
  if (!days.length) return undefined;
  const steps = days.map((day, i) => ({ day, factor: rampFactor(j0 + i + 1) }));
  steps.push({ day: days.at(-1)! + 1, factor: 1 });
  return steps;
}

/**
 * Players with their ramps attached (ESPN's absences, with Jack's calls, decide "out now").
 * `played`: the scoring periods each player has played, from the recorded box scores (the stored
 * context, lib/nba/context-run.ts); ESPN's roster entries don't carry his season's games. Without
 * it (a context stored before Dec 17), no ramps.
 */
export function withReturnRamps<T extends Pick<RosterPlayer, "id" | "proTeamId" | "injuryStatus">>(
  players: T[],
  games: ProGame[],
  injuries: (Report & { playerId: number })[],
  today: number,
  played: Record<string, number[]> | undefined,
): T[] {
  if (!played) return players;
  const byTeam = teamGameDays(games);
  const reports = new Map(injuries.map((i) => [i.playerId, i]));
  return players.map((p) => {
    const absence = absenceOf(p, reports.get(p.id), today);
    const ramp = returnRamp(
      played[p.id] ?? [],
      byTeam.get(p.proTeamId) ?? [],
      today,
      absence?.outUntil ?? null,
    );
    return ramp ? { ...p, returnRamp: ramp } : p;
  });
}
