// When a player on the IR slot comes back, someone has to make room. The season model
// (teamValue) already decides how: a teammate still ruled out moves to the IR slot he frees, or
// the player the lineup would miss least is cut (ADR-057, ADR-079, ADR-080).
// This surfaces that plan for a team, and hands it to the week projection.

import type { FantasyTeam, LeagueSettings, ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import type { InjuryReport } from "@fantasy-copilot/nba-data";
import { absences, returnDay, type Absence } from "./availability";
import { LAST_SCORING_PERIOD } from "./calendar";
import {
  compareLost,
  teamValue,
  valueContext,
  type Activation,
  type RankWeights,
  type ValueContext,
} from "./trade";

export interface ReturnPlan extends Activation {
  /** Why he's still away; null once he's able to play (ESPN no longer lists him Out). */
  absence: Absence | null;
  /** The cut next to its alternatives (Jack's own returns). */
  options?: CutOption[];
  /** The lineup from his return on if he stays on IL: what each cut is compared with. */
  stay?: LineupTotals;
}

/** What the whole lineup gets: the best legal one every day (positions, schedule, injuries). */
export interface LineupTotals {
  starts: number;
  regular: number;
  playoffs: number;
  /** The part of `playoffs` in the first playoff week, which a bye skips. */
  round1: number;
}

type PlanData = {
  games: ProGame[];
  settings: LeagueSettings;
  injuries: InjuryReport[];
  /** What each week counts for Jack (storedRank): his cuts only. */
  rank?: RankWeights;
};

const contextFrom = (
  roster: RosterPlayer[],
  data: PlanData,
  today: number,
  from = today,
): ValueContext => ({
  ...valueContext(
    data.games,
    data.settings.slotCounts,
    from,
    LAST_SCORING_PERIOD,
    data.settings.regularSeasonWeeks,
    absences(roster, data.injuries, today),
  ),
  rank: data.rank,
});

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
    ...(compare && {
      options: cutOptions(a, team.roster, data, today, noDrop),
      stay: lineupTotals(
        team.roster.filter((p) => p.id !== a.player.id),
        contextFrom(team.roster, data, today, a.day),
      ),
    }),
  }));
}

function lineupTotals(roster: RosterPlayer[], ctx: ValueContext): LineupTotals {
  const v = teamValue(roster, ctx);
  return {
    starts: [...v.usage.values()].reduce((a, u) => a + u.starts, 0),
    regular: v.regular,
    playoffs: v.playoffs,
    round1: v.round1,
  };
}

/** One way to make room for an IR return, over the rest of the season from his return on. */
export interface CutOption extends LineupTotals {
  player: RosterPlayer;
  /** The plan's cut. */
  planned: boolean;
  /** On Jack's Never drop list. */
  kept: boolean;
}

/** Cuts listed next to the planned one. */
const OTHER_CUTS = 3;

/**
 * The cut an IR return needs, next to its closest alternatives: the roster without each player,
 * by the best lineup it can set every day left (positions, schedule, injuries). Cheapest first,
 * by the weeks Jack will play (compareLost); the planned cut, then those who can go, and any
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
    .map((player) => ({
      player,
      planned: player.id === r.drop!.id,
      kept: noDrop.has(player.id),
      ...lineupTotals(
        active.filter((p) => p !== player),
        ctx,
      ),
    }))
    // Even costs: the planned cut first.
    .sort((a, b) => compareLost(b, a, data.rank) || Number(b.planned) - Number(a.planned));
  const at = options.findIndex((o) => o.planned);
  const others = options.filter((o) => !o.planned && !o.kept).slice(0, OTHER_CUTS);
  return options.filter((o, i) => o.planned || others.includes(o) || (o.kept && i < at));
}

/** A way to settle an IR return, to simulate against the planned cut: `back` himself as the
 * `drop` means he stays on IL. */
export interface CutCheck {
  back: number;
  drop: number;
  plan: number;
}

/**
 * The cuts worth simulating (title odds): the planned one's alternatives, and leaving him on IL,
 * for a player who can come off IR now. A later return's cut isn't made yet, and may change by
 * then.
 */
export const cutsToCheck = (plan: ReturnPlan[]): CutCheck[] =>
  plan
    .filter((r) => !r.absence && r.drop && r.drop.id !== r.player.id)
    .flatMap((r) =>
      [...(r.options ?? []).filter((o) => !o.planned).map((o) => o.player.id), r.player.id].map(
        (drop) => ({ back: r.player.id, drop, plan: r.drop!.id }),
      ),
    );

/** A simulated change from the planned cut: title odds (0-1) and wins, each with its error. */
interface CutEffect {
  title: { d: number; se: number };
  wins: { d: number; se: number };
}

/** The season simulation's side of a return: each other cut's effect, and the odds as planned. */
export interface CutSims {
  /** By the cut player's id; the returning player's own id is "he stays on IL". */
  effects: Map<number, CutEffect>;
  /** The latest outlook, which makes the planned cut. */
  outlook: { title: number; wins: number } | null;
}

/**
 * The cut to make: the one with the best simulated title odds when the simulation can tell it
 * from the plan (more than two standard errors), or the plan. Between cuts it can't tell apart,
 * the one the lineup loses least with (`options` comes in that order). Never one on the Never
 * drop list. `even`: the cuts it can't tell from that one.
 */
export function bestCut(
  options: CutOption[],
  effects?: CutSims["effects"],
): { best: CutOption; even: Set<number> } | null {
  const plan = options.find((o) => o.planned);
  if (!plan) return null;
  const of = (o: CutOption) => (o.planned ? { d: 0, se: 0 } : effects?.get(o.player.id)?.title);
  const clear = (a: { d: number; se: number }, b: { d: number; se: number }) =>
    a.d - b.d > 2 * Math.hypot(a.se, b.se);
  const open = options.filter((o) => !o.kept && of(o));
  const better = open.filter((o) => clear(of(o)!, { d: 0, se: 0 }));
  const top = better.reduce<CutOption | null>((m, o) => (!m || of(o)!.d > of(m)!.d ? o : m), null);
  const best = top ? better.find((o) => !clear(of(top)!, of(o)!))! : plan;
  const even = open.filter(
    (o) => o !== best && !clear(of(best)!, of(o)!) && !clear(of(o)!, of(best)!),
  );
  return { best, even: new Set(even.map((o) => o.player.id)) };
}

/** A return as its card shows it: the team's totals with each cut, next to leaving him on IL. */
export interface ReturnView {
  id: number;
  name: string;
  /** He can play now: a move is due. */
  ready: boolean;
  /** "Jan 9", or null without a date. */
  back: string | null;
  best: string;
  /** The cut the projections make, when the simulation prefers another. */
  planned: string | null;
  now: ReturnTotals;
  cuts: (ReturnTotals & {
    id: number;
    name: string;
    positions: string[];
    best: boolean;
    even: boolean;
    kept: boolean;
  })[];
}

interface ReturnTotals extends LineupTotals {
  title: number | null;
  wins: number | null;
}

/** The card for a return that needs a cut; null for any other (nothing to compare). */
export function returnView(r: ReturnPlan, sims?: CutSims): ReturnView | null {
  const pick = r.options && bestCut(r.options, sims?.effects);
  if (!pick || !r.stay || r.drop?.id === r.player.id) return null;
  const odds = (drop: number, planned = false) => {
    const e = sims?.effects.get(drop);
    const o = r.absence ? null : sims?.outlook;
    return o && (planned || e)
      ? { title: o.title + (e?.title.d ?? 0), wins: o.wins + (e?.wins.d ?? 0) }
      : { title: null, wins: null };
  };
  const { best, even } = pick;
  // The best first, then those about even with it, then the rest (least lost first).
  const rest = r.options!.filter((o) => o !== best);
  const tied = (o: CutOption) => even.has(o.player.id);
  const order = [best, ...rest.filter(tied), ...rest.filter((o) => !tied(o))];
  return {
    id: r.player.id,
    name: r.player.name,
    ready: !r.absence,
    back: (r.absence && returnDay(r.absence)) ?? null,
    best: best.player.name,
    planned: best.planned ? null : r.drop!.name,
    now: { ...r.stay, ...odds(r.player.id) },
    cuts: order.map((o) => ({
      id: o.player.id,
      name: o.player.name,
      positions: o.player.positions,
      best: o === best,
      even: even.has(o.player.id),
      kept: o.kept,
      starts: o.starts,
      regular: o.regular,
      playoffs: o.playoffs,
      round1: o.round1,
      ...odds(o.player.id, o.planned),
    })),
  };
}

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
