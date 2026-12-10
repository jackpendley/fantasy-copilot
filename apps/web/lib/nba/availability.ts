// Who can play when: ESPN's injury feed estimates a return date for every injured player
// ("re-evaluated in two weeks" -> Nov 9, "out for the season" -> March). Season-long numbers
// (trades, waivers, league strength, the outlook) leave a player out until that day. Pure.

import type { RosterPlayer } from "@fantasy-copilot/espn";
import { normalizeStatus } from "@fantasy-copilot/fantasy-core";
import type { InjuryReport } from "@fantasy-copilot/nba-data";
import { LAST_SCORING_PERIOD, scoringPeriodForDate } from "./calendar";

const OUT = new Set(["OUT", "INJURY_RESERVE", "SUSPENSION"]);

export interface Absence {
  /** First scoring period he can play again. */
  outUntil: number;
  /** ESPN's estimated return date, if it gave one. */
  returnDate: string | null;
  /** Not back before the end of the fantasy season. */
  season: boolean;
  /** Out for the season by Jack's call, not ESPN's date (ADR-075). */
  byJack?: boolean;
}

/**
 * An injury report as the app reads it: ESPN's, plus Jack's call that he's out for the season
 * (`withJacksCalls`). The status log records ESPN's fields only.
 */
export type Report = Pick<InjuryReport, "status" | "returnDate"> & { outSeason?: boolean };

/** Ruled out with no estimated return: assume a week (re-read every day, so it self-corrects). */
const UNKNOWN_ABSENCE_DAYS = 7;

/**
 * A player's current absence, if he's ruled out. ESPN estimates a return date for nearly every
 * ruled-out player; without one, assume a week. A date that has passed while he's still out
 * means "any day now": tomorrow. Day-to-day and questionable players aren't absences: the
 * daily play chances cover them.
 */
export function absenceOf(
  player: Pick<RosterPlayer, "id" | "injuryStatus">,
  report: Report | undefined,
  today: number,
): Absence | null {
  const status = normalizeStatus(report?.status ?? player.injuryStatus);
  if (!OUT.has(status)) return null;
  const returnDate = report?.returnDate ?? null;
  // Jack's call holds only while he's ruled out: once ESPN lists him able, it no longer applies.
  if (report?.outSeason) {
    return { outUntil: LAST_SCORING_PERIOD + 1, returnDate, season: true, byJack: true };
  }
  const back = returnDate ? scoringPeriodForDate(returnDate) : today + UNKNOWN_ABSENCE_DAYS;
  const outUntil = Math.max(back, today + 1);
  return { outUntil, returnDate, season: outUntil > LAST_SCORING_PERIOD };
}

/** Absences for a set of players, by id. */
export function absences(
  players: Pick<RosterPlayer, "id" | "injuryStatus">[],
  injuries: (Report & Pick<InjuryReport, "playerId">)[],
  today: number,
): Map<number, Absence> {
  const byId = new Map(injuries.map((i) => [i.playerId, i]));
  const out = new Map<number, Absence>();
  for (const p of players) {
    const a = absenceOf(p, byId.get(p.id), today);
    if (a) out.set(p.id, a);
  }
  return out;
}

/** ESPN's estimated return day, "Nov 9" (null when out for the season or undated). */
export function returnDay(a: Absence): string | null {
  if (a.season || !a.returnDate) return null;
  const d = new Date(`${a.returnDate}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * "Expected return: Nov 9" ("Exp. return Nov 9" in tight rows), "Out for the season", or "Out".
 * The date is ESPN's estimate; "(your call)" marks Jack's.
 */
export function returnLabel(a: Absence, compact = false): string {
  if (a.byJack) return "Out for the season (your call)";
  if (a.season) return "Out for the season";
  const day = returnDay(a);
  if (!day) return "Out";
  return compact ? `Exp. return ${day}` : `Expected return: ${day}`;
}

/**
 * The injury feed with Jack's calls attached (ADR-075): each player he marked out for the
 * season gets `outSeason`. ESPN's own fields are untouched.
 */
export function withJacksCalls<T extends { playerId: number }>(
  injuries: T[],
  outSeason: ReadonlySet<number>,
): (T & { outSeason?: boolean })[] {
  if (!outSeason.size) return injuries;
  return injuries.map((i) => (outSeason.has(i.playerId) ? { ...i, outSeason: true } : i));
}
