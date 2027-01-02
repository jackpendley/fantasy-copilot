// Season outlook: turn live league data into a season simulation (packages/fantasy-core sim)
// and summarize each team's odds. Pure builders here; lib/nba/outlook-run.ts does the IO.

import type { FantasyTeam, Matchup, ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import type { Position, SimInput, SimPlayer, SimTeam } from "@fantasy-copilot/fantasy-core";
import { LAST_SCORING_PERIOD, matchupPeriodOf } from "./calendar";
import { perGameProjection } from "./projection";
import { afterReturn } from "./teammate-return";
import { factorOn } from "./context-factor";
import { teamValue, valueContext, type RankWeights, type ValueContext } from "./trade";

/** A daily manager makes ~2.5 lineup moves per day (2025-26: ~400 over the season). */
const MOVES_PER_ACTIVE_DAY = 2.5;
const PRIOR_SEASON_DAYS = 160;
const PRIOR_SEASON_WEEKS = 22;
/** Days of this season's data that weigh as much as the prior. */
const PRIOR_DAYS = 21;
/** For new owners (no history): moderately active. */
const DEFAULT_PRIOR = { act: 0.7, addsPerWeek: 0.6 };

export interface Activity {
  act: number;
  addsPerWeek: number;
}

type Counts = { lineupMoves: number; adds: number } | null;

export function managerActivity(current: Counts, prior: Counts, daysPlayed: number): Activity {
  const p = prior
    ? {
        act: Math.min(1, prior.lineupMoves / (MOVES_PER_ACTIVE_DAY * PRIOR_SEASON_DAYS)),
        addsPerWeek: prior.adds / PRIOR_SEASON_WEEKS,
      }
    : DEFAULT_PRIOR;
  if (!current || daysPlayed <= 0) return p;
  const now = {
    act: Math.min(1, current.lineupMoves / (MOVES_PER_ACTIVE_DAY * daysPlayed)),
    addsPerWeek: current.adds / (daysPlayed / 7),
  };
  const w = daysPlayed / (daysPlayed + PRIOR_DAYS);
  return {
    act: w * now.act + (1 - w) * p.act,
    addsPerWeek: w * now.addsPerWeek + (1 - w) * p.addsPerWeek,
  };
}

/** The days his points per game change on, and to what (none without either model). */
function changesOf(p: RosterPlayer, fppg: number): Pick<SimPlayer, "changes"> {
  const tr = p.teammateReturn;
  const days = [
    ...new Set([
      ...(tr ? [tr.day] : []),
      ...(p.context?.days.map((d) => d.day) ?? []),
      ...(p.returnRamp?.map((d) => d.day) ?? []),
    ]),
  ].sort((a, b) => a - b);
  if (!days.length) return {};
  const on = (d: number) => (tr && d >= tr.day ? afterReturn(fppg, tr) : fppg) * factorOn(p, d);
  return { changes: days.map((day) => ({ day, fppg: on(day) })) };
}

export function toSimPlayer(p: RosterPlayer, outUntil?: number): SimPlayer {
  const proj = perGameProjection(p);
  const projectedGames =
    p.projection?.avg && p.projection.total ? p.projection.total / p.projection.avg : 70;
  return {
    id: p.id,
    eligible: p.positions as Position[],
    proTeamId: p.proTeamId,
    fppg: proj.fppg,
    gp: Math.min(82, projectedGames),
    // Projection error shrinks as real games accumulate.
    sd: 0.13 * Math.sqrt(15 / (15 + proj.gamesPlayed)),
    // A known injury keeps him out until his estimated return; one in the IR slot comes back
    // in place of the roster's weakest player.
    ...(outUntil != null ? { outUntil } : {}),
    ...(p.slot === "IR" ? { reserve: true } : {}),
    // His points per game while teammates are out or once they're back (ADR-069), and a
    // fill-in's once the regular he replaced returns (ADR-064).
    ...changesOf(p, proj.fppg),
  };
}

/** A roster as the simulation plays it, and whom an IR return cuts (ADR-057). */
export function simRoster(
  roster: RosterPlayer[],
  ctx: ValueContext,
  injured?: Map<number, { outUntil: number }>,
  /** Jack's Never drop list, on Jack's roster only: the return never cuts them. */
  keep?: ReadonlySet<number>,
): { roster: SimPlayer[]; irCut?: number } {
  const reserve = roster.find((p) => p.slot === "IR");
  const irCut = reserve
    ? teamValue(roster, ctx, keep).activations.find((x) => x.player.id === reserve.id)?.drop?.id
    : undefined;
  // Not worth a spot himself (ADR-080): he never comes off IR, so he never plays.
  const stays = reserve != null && irCut === reserve.id;
  return {
    roster: roster
      .filter((p) => !(stays && p === reserve))
      .map((p) => toSimPlayer(p, injured?.get(p.id)?.outUntil)),
    ...(!stays && irCut != null ? { irCut } : {}),
  };
}

/** Free agents worth simulating (they'd play enough), best first. */
export function simFreeAgents(
  freeAgents: RosterPlayer[],
  injured?: Map<number, { outUntil: number }>,
): SimPlayer[] {
  return freeAgents
    .map((p) => toSimPlayer(p, injured?.get(p.id)?.outUntil))
    .filter((p) => p.gp >= 35 && p.fppg > 0)
    .sort((x, y) => y.fppg - x.fppg);
}

/** The simulation's free-agent pool: the best this many. */
export const SIM_FREE_AGENTS = 80;

export interface OutlookArgs {
  teams: FantasyTeam[];
  /** Last season's teams (same league), to seed manager activity; null if unavailable. */
  previousTeams: FantasyTeam[] | null;
  freeAgents: RosterPlayer[];
  games: ProGame[];
  matchups: Matchup[];
  slotCounts: Record<string, number>;
  addCapPerWeek: number;
  regularWeeks: number;
  /** First scoring period still to be played (today, when run before the day's games). */
  fromDay: number;
  /** Known injuries: first day each player can play again. */
  injured?: Map<number, { outUntil: number }>;
  /** Jack's team and his Never drop list: an IR return on his roster never cuts them. */
  protect?: { teamId: number; noDrop: ReadonlySet<number>; rank?: RankWeights };
  /**
   * A run during the day starts from tomorrow: today's week banks each team's live points plus
   * the expected rest of today, in place of ESPN's settled totals.
   */
  bankedNow?: { period: number; points: Map<number, number> };
  seasons: number;
  seed?: number;
}

export function buildOutlookInput(a: OutlookArgs): {
  input: SimInput;
  activity: Map<number, Activity>;
} {
  const currentPeriod = matchupPeriodOf(a.fromDay);
  const previous = new Map((a.previousTeams ?? []).map((t) => [t.id, t]));
  const activity = new Map<number, Activity>();
  // An IR return to a full roster cuts whoever the lineup would miss least from that day on:
  // the same rule as the Waivers ranking (teamValue), decided once per team here.
  const ctx = valueContext(
    a.games,
    a.slotCounts,
    a.fromDay,
    LAST_SCORING_PERIOD,
    a.regularWeeks,
    a.injured,
  );
  // Used for Jack's own cuts only: no other roster is given a Never drop list.
  ctx.rank = a.protect?.rank;
  const teams: SimTeam[] = a.teams.map((t) => {
    const prev = previous.get(t.id);
    const sameOwner = prev && prev.ownerId && prev.ownerId === t.ownerId ? prev.activity : null;
    const act = managerActivity(t.activity, sameOwner, a.fromDay - 1);
    activity.set(t.id, act);
    const keep = t.id === a.protect?.teamId ? a.protect.noDrop : undefined;
    const { roster, irCut } = simRoster(t.roster, ctx, a.injured, keep);
    return { id: t.id, roster, ...act, ...(irCut != null ? { irCut } : {}) };
  });

  const gameDays = new Map<number, Set<number>>();
  for (const g of a.games) {
    for (const pro of [g.homeProTeamId, g.awayProTeamId]) {
      if (!gameDays.has(pro)) gameDays.set(pro, new Set());
      gameDays.get(pro)!.add(g.scoringPeriodId);
    }
  }

  const banked = new Map<number, Map<number, number>>();
  const bank = (team: number, period: number, pts: number) => {
    if (!banked.has(team)) banked.set(team, new Map());
    banked.get(team)!.set(period, pts);
  };
  const matchups: SimInput["matchups"] = [];
  for (const m of a.matchups) {
    if (m.awayTeamId == null || m.period > a.regularWeeks) continue;
    if (m.period <= currentPeriod) {
      const now = a.bankedNow?.period === m.period ? a.bankedNow.points : null;
      bank(m.homeTeamId, m.period, now?.get(m.homeTeamId) ?? m.homePoints);
      bank(m.awayTeamId, m.period, now?.get(m.awayTeamId) ?? m.awayPoints ?? 0);
    }
    const decided = m.period < currentPeriod && ["HOME", "AWAY", "TIE"].includes(m.winner);
    matchups.push({
      period: m.period,
      home: m.homeTeamId,
      away: m.awayTeamId,
      winner: decided ? (m.winner as "HOME" | "AWAY" | "TIE") : null,
    });
  }

  const freeAgents = simFreeAgents(a.freeAgents, a.injured).slice(0, SIM_FREE_AGENTS);

  return {
    activity,
    input: {
      teams,
      freeAgents,
      slotCounts: a.slotCounts,
      gameDays,
      periodOf: matchupPeriodOf,
      fromDay: a.fromDay,
      lastDay: LAST_SCORING_PERIOD,
      matchups,
      regularWeeks: a.regularWeeks,
      banked,
      playoffWeeks: [a.regularWeeks + 1, a.regularWeeks + 2, a.regularWeeks + 3],
      addCapPerWeek: a.addCapPerWeek,
      // Streams pick by lineup fit, not raw points (MODEL_CARD streaming attempt 4; ADR-065).
      fitStreams: true,
      seasons: a.seasons,
      seed: a.seed,
    },
  };
}
