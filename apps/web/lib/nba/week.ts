// Matchup-week projection: for each remaining day, the best lineup each side can set
// given who has a game, then points so far + projected remaining and a rough win chance.

import type { ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import { optimizeLineup, playProbability, type Position } from "@fantasy-copilot/fantasy-core";
import type { InjuryReport } from "@fantasy-copilot/nba-data";
import { afterReturn } from "./teammate-return";
import { factorOn } from "./context-factor";
import type { Activation } from "./trade";
import {
  gameEnvironment,
  matchupFactor,
  perGameProjection,
  type DefenseTable,
  type GameLine,
} from "./projection";

export interface TeamWeek {
  /** Per scoring period: ids projected to start (and with a game). */
  startsByDay: Map<number, Set<number>>;
  /** Per scoring period: the slot each projected starter fills. */
  slotsByDay: Map<number, Map<number, string>>;
  gamesByDay: Map<number, Set<number>>;
  projectedByDay: Map<number, number>;
  remaining: number;
  /**
   * Variance of the points still to come: each projected start's own spread (startSd), summed.
   * Logged for the win-probability test (MODEL_CARD.md, candidate C); not used yet.
   */
  startVar: number;
}

export interface WeekInputs {
  periods: number[];
  /** First scoring period still to be projected (today). */
  fromPeriod: number;
  /**
   * The day projections and injury statuses are as of (today); defaults to fromPeriod. A later
   * week is projected from today: its first days are further ahead than "tomorrow".
   */
  asOf?: number;
  games: ProGame[];
  slotCounts: Record<string, number>;
  injuries: InjuryReport[];
  /** Today's points are partly banked; projected remaining for today comes from the day board. */
  todayRemaining?: number;
  /** Today's remaining variance from the day board (remainingTodayVar), with todayRemaining. */
  todayVar?: number;
  /** First scoring period a player can be used (a pending waiver claim, or a game already tipped). */
  availableFrom?: Map<number, number>;
  /** Last scoring period a player can be used (dropped, but the drop takes effect tomorrow). */
  availableUntil?: Map<number, number>;
  /** Posted lines by game id (today's scoreboard): the game-environment factor where known. */
  lines?: Map<number, GameLine>;
  /**
   * Ruled-out players: the first day each can play again (ESPN's estimated return). Before it
   * he's out; from it on he's back, whatever today's status says.
   */
  outUntil?: Map<number, number>;
  /** Opponent defense by position (lib/nba/defense.ts). */
  defense?: DefenseTable | null;
  /**
   * Today's per-game values to use instead of ours (the props blend, lib/nba/best.ts; they
   * already include the game environment and matchup), for games on the `asOf` day.
   */
  todayValues?: Map<number, number>;
}

/**
 * Chance a player listed day-to-day today plays his team's game 1-6 days from now: play rates
 * from the NBA's official reports, refit on 2025-26 (MODEL_CARD "day-to-day players on later
 * days", passed held out 2026-11-02). Beyond 6 days he counts as healthy.
 */
export const DAY_TO_DAY_AHEAD = [0.59, 0.725, 0.705, 0.751, 0.751, 0.751];

/** Chance a listed player plays a game `daysAhead` days from now (0 = today); OUT holds all week. */
export function playChance(status: string, daysAhead: number): number {
  const p = playProbability(status);
  if (p === 0 || p === 1) return p;
  if (daysAhead <= 0) return p;
  return DAY_TO_DAY_AHEAD[daysAhead - 1] ?? 1;
}

/** IR returns as the season value plans them: who comes back when, and whom it cuts or moves to IR. */
export type RosterPlan = Pick<Activation, "player" | "day" | "drop" | "toIR">[];

/** Where a player is on a day ahead: on the active roster, in the IR slot, or cut. */
export type Place = "active" | "IR" | "cut";

/**
 * Where the plan (`teamValue(...).activations`, ADR-079) has each player on each day. A player
 * in the IR slot is active only from the day the plan activates him (never without one); the
 * player his return cuts is gone from that day; a teammate moved to the IR slot is there from
 * that day until his own return. `asOf`: today. A return the manager hasn't made yet can't
 * count today (today's lineup is set from the roster as it stands), so the earliest is tomorrow
 * (ADR-080).
 */
export function placesOn(plan: RosterPlan, asOf: number) {
  const on = (day: number) => Math.max(day, asOf + 1);
  const activated = new Map(plan.map((a) => [a.player.id, on(a.day)]));
  const cut = new Map(plan.flatMap((a) => (a.drop ? [[a.drop.id, on(a.day)] as const] : [])));
  const toIR = new Map(plan.flatMap((a) => (a.toIR ? [[a.toIR.id, on(a.day)] as const] : [])));
  return (p: Pick<RosterPlayer, "id" | "slot">, sp: number): Place => {
    const back = activated.get(p.id) ?? Infinity;
    if (sp >= (cut.get(p.id) ?? Infinity)) return "cut";
    if (p.slot === "IR" && sp < back) return "IR";
    const moved = toIR.get(p.id);
    return moved == null || sp < moved || sp >= back ? "active" : "IR";
  };
}

/** `plan`: the roster's IR returns (placesOn). The roster never holds more than it can. */
export function projectTeamWeek(
  roster: RosterPlayer[],
  input: WeekInputs,
  plan: RosterPlan = [],
): TeamWeek {
  const injuries = new Map(input.injuries.map((i) => [i.playerId, i.status]));
  const startsByDay = new Map<number, Set<number>>();
  const slotsByDay = new Map<number, Map<number, string>>();
  const gamesByDay = new Map<number, Set<number>>();
  const projectedByDay = new Map<number, number>();
  const asOf = input.asOf ?? input.fromPeriod;
  const placeOf = placesOn(plan, asOf);
  const onRoster = (p: RosterPlayer, sp: number) => placeOf(p, sp) === "active";
  const fppg = new Map(roster.map((p) => [p.id, perGameProjection(p, asOf).fppg]));
  // A fill-in's projection drops from the day the regular he replaced returns (ADR-064).
  const fppgOn = (p: RosterPlayer, sp: number) => {
    const v = fppg.get(p.id) ?? 0;
    const c = p.teammateReturn;
    // And who's out of his team that day (the context-aware projection).
    return (c && sp >= c.day ? afterReturn(v, c) : v) * factorOn(p, sp);
  };
  const chance = (p: RosterPlayer, sp: number, ahead: number) => {
    const back = input.outUntil?.get(p.id);
    if (back != null) return sp < back ? 0 : 1;
    return playChance(injuries.get(p.id) ?? p.injuryStatus ?? "ACTIVE", ahead);
  };
  let remaining = 0;
  let startVar = 0;
  for (const sp of input.periods) {
    const dayGames = input.games.filter((g) => g.scoringPeriodId === sp);
    const teams = new Set(dayGames.flatMap((g) => [g.homeProTeamId, g.awayProTeamId]));
    // Vegas game environment and the opponent's defense against his position.
    const env = (p: RosterPlayer) => {
      const g = dayGames.find(
        (x) => x.homeProTeamId === p.proTeamId || x.awayProTeamId === p.proTeamId,
      );
      if (!g) return 1;
      const home = g.homeProTeamId === p.proTeamId;
      return (
        gameEnvironment(input.lines?.get(g.gameId), home) *
        matchupFactor(input.defense, home ? g.awayProTeamId : g.homeProTeamId, p.positions)
      );
    };
    const playing = roster.filter((p) => teams.has(p.proTeamId) && onRoster(p, sp));
    gamesByDay.set(sp, new Set(playing.map((p) => p.id)));
    if (sp < input.fromPeriod) continue;
    const ahead = sp - asOf;
    const players = roster.map((p) => ({
      id: p.id,
      eligible: p.positions as Position[],
      value:
        teams.has(p.proTeamId) &&
        onRoster(p, sp) &&
        (input.availableFrom?.get(p.id) ?? 0) <= sp &&
        sp <= (input.availableUntil?.get(p.id) ?? Infinity)
          ? chance(p, sp, ahead) *
            (sp === asOf && input.todayValues?.has(p.id)
              ? input.todayValues.get(p.id)!
              : fppgOn(p, sp) * env(p))
          : 0,
      currentSlot: "BE",
    }));
    const best = optimizeLineup(players, input.slotCounts);
    const starts = new Set(
      players
        .filter(
          (x) => x.value > 0 && best.slotOf.get(x.id) !== "BE" && best.slotOf.get(x.id) !== "IR",
        )
        .map((x) => x.id),
    );
    startsByDay.set(sp, starts);
    slotsByDay.set(sp, new Map([...starts].map((id) => [id, best.slotOf.get(id)!])));
    const fromBoard = sp === input.fromPeriod && input.todayRemaining != null;
    const pts = fromBoard ? input.todayRemaining! : best.points;
    projectedByDay.set(sp, pts);
    remaining += pts;
    startVar += fromBoard
      ? (input.todayVar ?? 0)
      : players.reduce((a, x) => a + (starts.has(x.id) ? startSd(x.value) ** 2 : 0), 0);
  }
  return { startsByDay, slotsByDay, gamesByDay, projectedByDay, remaining, startVar };
}

/**
 * Spread (SD) of one player's fantasy points in a game around his projection: 8.8 + 0.22 x
 * projection, fitted on 2024-25 and 2025-26 game logs (each game vs his previous 20). Fixed for
 * the pre-registered test (MODEL_CARD.md, "Weekly win probability", candidate C).
 */
export const startSd = (proj: number) => 8.8 + 0.22 * proj;

// Weekly score spread calibrated on 2025-26 (CV ~0.13 for active managers), applied to
// the part of the week still to be played.
const REMAINING_CV = 0.14;

/** P(my final > opponent's final) under a normal approximation. */
export function winProbability(
  myBanked: number,
  myRemaining: number,
  oppBanked: number,
  oppRemaining: number,
): number {
  const diff = myBanked + myRemaining - (oppBanked + oppRemaining);
  const sd = Math.hypot(REMAINING_CV * myRemaining, REMAINING_CV * oppRemaining);
  if (sd === 0) return diff > 0 ? 1 : diff < 0 ? 0 : 0.5;
  return normalCdf(diff / sd);
}

function normalCdf(x: number): number {
  // Abramowitz & Stegun 7.1.26
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/**
 * A win chance for display: never 100% or 0% while points are still to come (the model can't
 * rule out a big night or a late scratch), only once nothing is left to play.
 */
export function winChanceLabel(p: number, decided: boolean): string {
  if (decided) return `${Math.round(p * 100)}%`;
  if (p >= 0.995) return ">99%";
  if (p <= 0.005) return "<1%";
  return `${Math.round(p * 100)}%`;
}
