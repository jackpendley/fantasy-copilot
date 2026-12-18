// When a player on the IR slot comes back, someone has to make room. The season model
// (teamValue) already decides how: a teammate still ruled out moves to the IR slot he frees, or
// the player the lineup would miss least is cut (ADR-057, ADR-079).
// This surfaces that plan for a team, and hands it to the week projection.

import type { FantasyTeam, LeagueSettings, ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import type { InjuryReport } from "@fantasy-copilot/nba-data";
import { absences, returnDay, type Absence } from "./availability";
import { LAST_SCORING_PERIOD } from "./calendar";
import { teamValue, valueContext, type Activation } from "./trade";

export interface ReturnPlan extends Activation {
  absence: Absence;
}

type PlanData = { games: ProGame[]; settings: LeagueSettings; injuries: InjuryReport[] };

/**
 * A roster's IR returns from `today` on, as the season value plays them (`teamValue`): the
 * week projection's plan (projectTeamWeek), so the Matchup never counts a player the roster
 * can't hold. Empty when no one is on the IR slot.
 */
export function rosterPlan(
  roster: RosterPlayer[],
  data: PlanData,
  today: number,
  /** Jack's Never drop list: the return never cuts them. */
  noDrop?: ReadonlySet<number>,
): Activation[] {
  if (!roster.some((p) => p.slot === "IR")) return [];
  const ctx = valueContext(
    data.games,
    data.settings.slotCounts,
    today,
    LAST_SCORING_PERIOD,
    data.settings.regularSeasonWeeks,
    absences(roster, data.injuries, today),
  );
  return teamValue(roster, ctx, noDrop).activations;
}

export function ilReturnPlan(
  team: Pick<FantasyTeam, "roster">,
  data: PlanData,
  today: number,
  /** Jack's Never drop list: the return never cuts them. */
  noDrop?: ReadonlySet<number>,
): ReturnPlan[] {
  const injured = absences(team.roster, data.injuries, today);
  if (![...injured.keys()].some((id) => team.roster.find((p) => p.id === id)?.slot === "IR")) {
    return [];
  }
  return rosterPlan(team.roster, data, today, noDrop).flatMap((a) => {
    const absence = injured.get(a.player.id);
    return absence ? [{ ...a, absence }] : [];
  });
}

/**
 * "Jalen Duren (IL, expected return Nov 9): you'd drop Day'Ron Sharpe", or "…: you'd move
 * Player X (still out) to IL".
 */
export function describeReturn(r: ReturnPlan, who = "you'd"): string {
  const day = returnDay(r.absence);
  const where = r.player.slot === "IR" ? "IL" : "out";
  return `${r.player.name} (${where}${day ? `, expected return ${day}` : ""}): ${
    r.toIR
      ? `${who} move ${r.toIR.name}, still out, to the IL slot`
      : r.drop
        ? `${who} drop ${r.drop.name}, whom ${who === "you'd" ? "your" : "their"} lineup would miss least from then on`
        : "an open roster spot is waiting"
  }`;
}
