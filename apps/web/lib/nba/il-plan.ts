// When a player on the IR slot comes back, someone has to make room. The season model
// (teamValue) already decides how: a teammate still ruled out moves to the IR slot he frees, or
// the player the lineup would miss least is cut (ADR-057, ADR-079, ADR-080).
// This surfaces that plan for a team, and hands it to the week projection.

import type { FantasyTeam, LeagueSettings, ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import type { InjuryReport } from "@fantasy-copilot/nba-data";
import { absences, returnDay, type Absence } from "./availability";
import { LAST_SCORING_PERIOD } from "./calendar";
import { teamValue, valueContext, weighted, type Activation } from "./trade";

export interface ReturnPlan extends Activation {
  /** Why he's still away; null once he's able to play (ESPN no longer lists him Out). */
  absence: Absence | null;
  /** The cut next to its alternatives (Jack's own returns). */
  options?: CutOption[];
}

type PlanData = { games: ProGame[]; settings: LeagueSettings; injuries: InjuryReport[] };

const contextFrom = (roster: RosterPlayer[], data: PlanData, today: number, from = today) =>
  valueContext(
    data.games,
    data.settings.slotCounts,
    from,
    LAST_SCORING_PERIOD,
    data.settings.regularSeasonWeeks,
    absences(roster, data.injuries, today),
  );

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
  return teamValue(roster, contextFrom(roster, data, today), noDrop).activations;
}

/**
 * The plan as the pages show it: every return, a player who can already play included (he's
 * the one who needs a decision now).
 */
export function ilReturnPlan(
  team: Pick<FantasyTeam, "roster">,
  data: PlanData,
  today: number,
  /** Jack's Never drop list: the return never cuts them. */
  noDrop?: ReadonlySet<number>,
  /** Compare the cut with its alternatives (Jack's team). */
  compare = false,
): ReturnPlan[] {
  const injured = absences(team.roster, data.injuries, today);
  return rosterPlan(team.roster, data, today, noDrop).map((a) => ({
    ...a,
    absence: injured.get(a.player.id) ?? null,
    ...(compare && { options: cutOptions(a, team.roster, data, today, noDrop) }),
  }));
}

/** One way to make room for an IR return, over the rest of the season from his return on. */
export interface CutOption {
  player: RosterPlayer;
  /** The plan's cut. */
  planned: boolean;
  /** On Jack's Never drop list. */
  kept: boolean;
  /** Starts the whole lineup still gets: fewer when those left compete for the same slots. */
  starts: number;
  regular: number;
  playoffs: number;
}

/** Cuts listed next to the planned one. */
const OTHER_CUTS = 3;

/**
 * The cut an IR return needs, next to its closest alternatives: the roster without each player,
 * by the best lineup it can set every day left (positions, schedule, injuries). Cheapest first
 * by season value (playoff weeks count double); the planned cut, then those who can go, and any
 * Never drop player who'd cost less than the plan.
 */
export function cutOptions(
  r: Activation,
  roster: RosterPlayer[],
  data: PlanData,
  today: number,
  noDrop: ReadonlySet<number> = new Set(),
): CutOption[] {
  if (!r.drop) return [];
  const ctx = contextFrom(roster, data, today, r.day);
  const active = roster.map((p) => (p.id === r.player.id ? { ...p, slot: "BE" } : p));
  const options = active
    .filter((p) => p.slot !== "IR")
    .map((player) => {
      const v = teamValue(
        active.filter((p) => p !== player),
        ctx,
      );
      return {
        player,
        planned: player.id === r.drop!.id,
        kept: noDrop.has(player.id),
        starts: [...v.usage.values()].reduce((a, u) => a + u.starts, 0),
        regular: v.regular,
        playoffs: v.playoffs,
      };
    })
    // Even costs: the planned cut first.
    .sort((a, b) => weighted(b) - weighted(a) || Number(b.planned) - Number(a.planned));
  const at = options.findIndex((o) => o.planned);
  const others = options.filter((o) => !o.planned && !o.kept).slice(0, OTHER_CUTS);
  return options.filter((o, i) => o.planned || others.includes(o) || (o.kept && i < at));
}

/**
 * The cuts worth simulating (title odds): the planned one's alternatives for a player who can
 * come off IR now. A later return's cut isn't made yet, and may change by then.
 */
export const cutsToCheck = (plan: ReturnPlan[]): { back: number; drop: number }[] =>
  plan
    .filter((r) => !r.absence)
    .flatMap((r) =>
      (r.options ?? [])
        .filter((o) => !o.planned)
        .map((o) => ({ back: r.player.id, drop: o.player.id })),
    );

/**
 * "Jalen Duren (IL, expected return Nov 9): you'd drop Day'Ron Sharpe", "…: you'd move
 * Player X (still out) to IL", or "Immanuel Quickley (IL, can play now): …".
 */
export function describeReturn(r: ReturnPlan, who = "you'd"): string {
  const day = r.absence && returnDay(r.absence);
  const where = r.player.slot === "IR" ? "IL" : "out";
  const when = r.absence ? (day ? `, expected return ${day}` : "") : ", can play now";
  const your = who === "you'd" ? "your" : "their";
  return `${r.player.name} (${where}${when}): ${
    r.toIR
      ? `${who} move ${r.toIR.name}, still out, to the IL slot`
      : r.drop?.id === r.player.id
        ? `${who} drop him: ${your} lineup would miss everyone else more`
        : r.drop
          ? `${who} drop ${r.drop.name}, whom ${your} lineup would miss least from then on`
          : "an open roster spot is waiting"
  }`;
}
