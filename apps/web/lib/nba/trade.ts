// Trade evaluation. A team's value is its projected starting-lineup points for the rest of
// the season: for every remaining day, the best lineup from the players with a game (each
// worth fppg x his share of games played). Regular season and playoff weeks are kept apart,
// because playoff weeks decide the title. Whether the partner would accept is a separate
// question, answered with market value (lib/nba/market.ts). Uneven trades (2-for-1 etc.)
// make both sides balance their rosters: drop the players their lineup misses least, or add
// the best free agents who can play (no long absences, ADR-078). An incoming player who's ruled out goes to an open IL slot instead of
// costing a roster spot. The season simulator then checks the deal Jack picks.

import type { ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import {
  expandSlots,
  irEligible,
  isStartingSlot,
  seatGreedy,
  slotMask,
  type Position,
} from "@fantasy-copilot/fantasy-core";
import { matchupPeriodOf } from "./calendar";
import { acceptance, marketValue, type Acceptance, type MarketContext } from "./market";
import { perGameProjection } from "./projection";
import { afterReturn } from "./teammate-return";
import { factorOn } from "./context-factor";
import { RETURN_GAP } from "./return-ramp";

export interface ValueContext {
  /** proTeamId -> days with a game, from `fromDay` to `lastDay`. */
  gameDays: Map<number, Set<number>>;
  slotCounts: Record<string, number>;
  fromDay: number;
  lastDay: number;
  regularWeeks: number;
  /** Starting slots, expanded (PG, SG, ..., UTIL, UTIL). */
  openSlots: string[];
  /** Active roster size (every slot but IR). */
  rosterLimit: number;
  /** IR slots: ruled-out players there don't take an active spot. */
  irSlots: number;
  /** Injured players: the first day each can play again (lib/nba/availability.ts). */
  outUntil: Map<number, number>;
  /** Also total the points up to and including this day apart (`TeamValue.early`). */
  untilDay?: number;
  /**
   * What each week counts for Jack, for the trade ranking (rankScore) and the cuts his IL
   * returns make (teamValue); every playoff week double when absent.
   */
  rank?: RankWeights;
  /** Per pro team id: its games before `fromDay` (a plain record: the context goes to the worker as JSON). */
  teamGamesBefore?: Record<number, number>;
}

export function valueContext(
  games: ProGame[],
  slotCounts: Record<string, number>,
  fromDay: number,
  lastDay: number,
  regularWeeks: number,
  /** Current absences (absences() in availability.ts); none if omitted. */
  injured: Map<number, { outUntil: number }> = new Map(),
): ValueContext {
  const gameDays = new Map<number, Set<number>>();
  const teamGamesBefore: Record<number, number> = {};
  for (const g of games) {
    if (g.scoringPeriodId >= 1 && g.scoringPeriodId < fromDay)
      for (const t of [g.homeProTeamId, g.awayProTeamId])
        teamGamesBefore[t] = (teamGamesBefore[t] ?? 0) + 1;
    if (g.scoringPeriodId < fromDay || g.scoringPeriodId > lastDay) continue;
    for (const t of [g.homeProTeamId, g.awayProTeamId]) {
      if (!gameDays.has(t)) gameDays.set(t, new Set());
      gameDays.get(t)!.add(g.scoringPeriodId);
    }
  }
  const openSlots = expandSlots(slotCounts).filter(isStartingSlot);
  const rosterLimit = Object.entries(slotCounts)
    .filter(([slot]) => slot !== "IR")
    .reduce((a, [, n]) => a + n, 0);
  return {
    gameDays,
    slotCounts,
    fromDay,
    lastDay,
    regularWeeks,
    openSlots,
    rosterLimit,
    irSlots: slotCounts.IR ?? 0,
    outUntil: new Map([...injured].map(([id, a]) => [id, a.outUntil])),
    teamGamesBefore,
  };
}

// Copies of a player ({ ...p, slot }) share his stat objects, so cache on those.
const perGameCache = new WeakMap<object, number>();

/** Expected points per game he plays, discounted for the games he's projected to miss. */
export function perGameValue(p: RosterPlayer): number {
  // The context changes his projection (de-inflated games): cache on it when he has one.
  const key = p.context ?? p.games ?? p.season ?? p.projection;
  const hit = key && perGameCache.get(key);
  if (hit !== undefined && hit !== null) return hit;
  const proj = p.projection;
  const gp = proj?.avg && proj.total ? proj.total / proj.avg : 70;
  const v = perGameProjection(p).fppg * Math.min(1, gp / 82);
  if (key) perGameCache.set(key, v);
  return v;
}

/** His per-game value after a teammate's return (ADR-064): the same discount on the lower FP/G. */
function valueAfter(p: RosterPlayer, v: number): number {
  const c = p.teammateReturn;
  if (!c) return v;
  const fppg = perGameProjection(p).fppg;
  return fppg > 0 ? v * (afterReturn(fppg, c) / fppg) : v;
}

export interface TeamValue {
  regular: number;
  playoffs: number;
  /** The part of `playoffs` in the first playoff week, which a team with a bye doesn't play. */
  round1: number;
  /** The part of `regular` and `playoffs` on days up to `ctx.untilDay` (zero without it). */
  early: { regular: number; playoffs: number };
  /** Players coming back from the IR slot, and whom the team drops to make room. */
  activations: Activation[];
  /** Per player id: games he's available for and how many he'd start, rest of season. */
  usage: Map<number, { games: number; starts: number }>;
  /**
   * Room in the lineup, rest of season: on how many days one more guard, forward or center
   * would have started (counted per extra player: two open guard spots on a day count 2).
   */
  holes: Holes;
}

export type Holes = Record<"guard" | "forward" | "center", number>;

/** Days with any NBA game (cached per schedule: teamValue runs for every move). */
const leagueDaysCache = new WeakMap<ValueContext["gameDays"], Set<number>>();
const leagueDaysOf = (gameDays: ValueContext["gameDays"]) => {
  let days = leagueDaysCache.get(gameDays);
  if (!days) {
    days = new Set([...gameDays.values()].flatMap((d) => [...d]));
    leagueDaysCache.set(gameDays, days);
  }
  return days;
};

export interface Activation {
  player: RosterPlayer;
  /** First day he plays again. */
  day: number;
  /**
   * Cut to make room (null when there was an open spot or a player moved to IR instead). The
   * returning player himself when he's the one the lineup would miss least (ADR-080).
   */
  drop: RosterPlayer | null;
  /** Moved into the IR slot he frees: a teammate still ruled out past that day (ADR-079). */
  toIR?: RosterPlayer | null;
}

/**
 * Projected starting-lineup points for the rest of the season. Injured players count from
 * their estimated return (`ctx.outUntil`). A player returning from the IR slot needs an
 * active spot. When the roster is full:
 * - a teammate still ruled out past that day (and allowed on IR) takes the IR slot he frees,
 *   the one out longest first; his own return is then handled the same way (ADR-079);
 * - otherwise the team drops whoever it would miss least, i.e. the fewest lineup points lost
 *   from that day on (the same rule for every team; the returning player is a candidate too,
 *   ADR-080), never one in `keep` (Jack's Never drop list; ADR-060) unless no one else can go.
 *   Given `keep`, the roster is Jack's: his cuts count the weeks as `ctx.rank` does (ADR-083).
 */
export function teamValue(
  roster: RosterPlayer[],
  ctx: ValueContext,
  keep?: ReadonlySet<number>,
): TeamValue {
  const players = roster
    .map((p) => ({ p, v: perGameValue(p) }))
    .filter((x) => x.v > 0 || x.p.slot !== "IR");
  // A player's value changes on some days: a fill-in's from the day the regular he replaced
  // returns (ADR-064), and anyone's with who's out of his team (the context-aware projection,
  // ADR-069). Every value is then a step function of the day, so the day's lineups are keyed by
  // how many of those days have passed.
  const after = players.map(({ p, v }) => valueAfter(p, v));
  // Every player's value on a day, worked out once per day: the lineups below ask for it many
  // times over.
  const byDay: (Float64Array | undefined)[] = [];
  const vOn = (k: number, d: number) => {
    let day = byDay[d];
    if (!day) {
      day = Float64Array.from(players, ({ p, v }, i) => {
        const c = p.teammateReturn;
        return (c && d >= c.day ? after[i]! : v) * factorOn(p, d);
      });
      byDay[d] = day;
    }
    return day[k]!;
  };
  const changeDays = [
    ...new Set(
      players.flatMap(({ p }) => [
        ...(p.teammateReturn ? [p.teammateReturn.day] : []),
        ...(p.context?.days.map((x) => x.day) ?? []),
      ]),
    ),
  ]
    .filter((d) => d <= ctx.lastDay)
    .sort((a, b) => a - b);
  const phaseOf = (d: number) => {
    let ph = 0;
    while (ph < changeDays.length && changeDays[ph]! <= d) ph++;
    return ph;
  };
  const first = players.map(({ p }) =>
    Math.max(ctx.fromDay, ctx.outUntil.get(p.id) ?? ctx.fromDay),
  );
  const last = players.map(() => ctx.lastDay);
  // Who's available each day, as a bitmask over roster indices (rosters stay well under 31).
  const mask = new Array<number>(ctx.lastDay + 1).fill(0);
  players.forEach(({ p }, i) => {
    for (const d of ctx.gameDays.get(p.proTeamId) ?? []) if (d >= first[i]!) mask[d]! |= 1 << i;
  });
  // The day's starters (exact greedy), solved once per set of players; with the room for more
  // (roster fit) where the season's days are counted. Values only change at a change day, so
  // the roster is sorted best first once per stretch between them, and each day's set of
  // players is seated in that order (the same lineup greedyLineup would pick for the set).
  const slotsOf = players.map(({ p }) => slotMask(p.positions as Position[], ctx.openSlots));
  const orders: number[][] = [];
  const memo = new Map<number, { starters: number[]; room?: Holes }>();
  const lineupOf = (mask: number, d: number, withRoom = false) => {
    const ph = changeDays.length ? phaseOf(d) : 0;
    const key = mask + ph * 2 ** 31;
    let s = memo.get(key);
    if (!s || (withRoom && !s.room)) {
      orders[ph] ??= players.map((_, i) => i).sort((a, b) => vOn(b, d) - vOn(a, d));
      const { seated, room } = seatGreedy(orders[ph], slotsOf, ctx.openSlots, withRoom, mask);
      // The room only when it was counted: a set first solved without it (the IR cut's cost)
      // is solved again where the season's days count it.
      s = { starters: seated, room: withRoom ? room : undefined };
      memo.set(key, s);
    }
    return s;
  };
  const starters = (mask: number, d: number) => lineupOf(mask, d).starters;
  const playoffDay = (day: number) => matchupPeriodOf(day) > ctx.regularWeeks;

  const activations: Activation[] = [];
  let active = roster.filter((p) => p.slot !== "IR").length;
  // Who's on the IR slot now; a teammate moved there joins (and comes back in his turn).
  const onIR = new Set(players.flatMap(({ p }, i) => (p.slot === "IR" ? [i] : [])));
  const returning = [...onIR].filter((i) => first[i]! <= ctx.lastDay);
  while (returning.length) {
    returning.sort((a, b) => first[a]! - first[b]!);
    const i = returning.shift()!;
    const p = players[i]!.p;
    const day = first[i]!;
    onIR.delete(i);
    if (++active <= ctx.rosterLimit) {
      activations.push({ player: p, day, drop: null });
      continue;
    }
    // A teammate still ruled out past his return takes the IR slot he frees: no one is cut
    // (a swap never costs more than a cut; it only puts it off). The one out longest goes.
    const swap = players
      .map((x, k) => ({ ...x, k }))
      .filter(({ k }) => k !== i && !onIR.has(k) && last[k] === ctx.lastDay && first[k]! > day)
      .filter(({ p: x }) => irEligible(x.injuryStatus))
      .sort((a, b) => first[b.k]! - first[a.k]! || a.v - b.v)[0];
    if (swap) {
      onIR.add(swap.k);
      active--;
      if (first[swap.k]! <= ctx.lastDay) returning.push(swap.k);
      activations.push({ player: p, day, drop: null, toIR: swap.p });
      continue;
    }
    // What losing each player would cost the lineup from his return on (the next-best player
    // fills in); the cheapest goes. Not simply whoever starts least: a good player who starts
    // less but has no one like him behind him costs more to lose. A player out for the rest of
    // the season costs nothing: he's the natural cut.
    const pts = new Array<number>(players.length).fill(0);
    for (let d = day; d <= ctx.lastDay; d++) {
      if (!mask[d]) continue;
      const w = playoffDay(d) ? PLAYOFF_WEIGHT : 1;
      for (const k of starters(mask[d]!, d)) pts[k]! += w * vOn(k, d);
    }
    const lineup = (m: number, d: number) => starters(m, d).reduce((s, k) => s + vOn(k, d), 0);
    const rank = keep && ctx.rank;
    const cost = (k: number) => {
      const lost = { regular: 0, playoffs: 0, round1: 0 };
      for (let d = day; d <= ctx.lastDay; d++) {
        const m = mask[d]!;
        if (!(m & (1 << k))) continue;
        const x = lineup(m, d) - lineup(m & ~(1 << k), d);
        lost[playoffDay(d) ? "playoffs" : "regular"] += x;
        if (matchupPeriodOf(d) === ctx.regularWeeks + 1) lost.round1 += x;
      }
      return lost;
    };
    // A player who wouldn't start at all costs nothing to lose: that settles it without
    // checking the rest.
    const candidates = players
      .map((x, k) => ({ ...x, k }))
      .filter(({ k }) => !onIR.has(k) && last[k] === ctx.lastDay);
    const allowed = keep?.size ? candidates.filter((x) => !keep.has(x.p.id)) : candidates;
    // Everyone protected: cut anyway, so the roster never grows (ADR-032).
    const pool = (allowed.length ? allowed : candidates).sort(
      (a, b) => pts[a.k]! - pts[b.k]! || a.v - b.v,
    );
    let drop: (typeof pool)[number] | undefined;
    let least = { regular: 0, playoffs: 0, round1: 0 };
    for (const x of pool) {
      // Never starts: nothing is lost, and the pool has the weakest of them first.
      if (!pts[x.k]) {
        drop = x;
        break;
      }
      const c = cost(x.k);
      const d = drop ? compareLost(c, least, rank) : -1;
      if (d < 0 || (d === 0 && x.v < drop!.v)) {
        drop = x;
        least = c;
      }
    }
    if (drop) {
      last[drop.k] = day - 1;
      for (let d = day; d <= ctx.lastDay; d++) mask[d]! &= ~(1 << drop.k);
      active--;
    }
    activations.push({ player: p, day, drop: drop?.p ?? null });
  }

  let regular = 0;
  let playoffs = 0;
  let round1 = 0;
  const early = { regular: 0, playoffs: 0 };
  const games = new Array<number>(players.length).fill(0);
  const starts = new Array<number>(players.length).fill(0);
  const holes: Holes = { guard: 0, forward: 0, center: 0 };
  const addRoom = (room: Holes) => {
    holes.guard += room.guard;
    holes.forward += room.forward;
    holes.center += room.center;
  };
  // Days with NBA games only: a day off for the whole league has nothing to fill.
  const leagueDays = leagueDaysOf(ctx.gameDays);
  for (let day = ctx.fromDay; day <= ctx.lastDay; day++) {
    if (!mask[day]) {
      if (leagueDays.has(day)) addRoom(lineupOf(0, day, true).room!);
      continue;
    }
    for (let k = 0; k < players.length; k++) if (mask[day]! & (1 << k)) games[k]!++;
    const l = lineupOf(mask[day]!, day, true);
    let pts = 0;
    for (const k of l.starters) {
      pts += vOn(k, day);
      starts[k]!++;
    }
    addRoom(l.room!);
    const part = playoffDay(day) ? "playoffs" : "regular";
    if (part === "playoffs") {
      playoffs += pts;
      if (matchupPeriodOf(day) === ctx.regularWeeks + 1) round1 += pts;
    } else regular += pts;
    if (ctx.untilDay != null && day <= ctx.untilDay) early[part] += pts;
  }
  const usage = new Map(
    players.map(({ p }, k) => [p.id, { games: games[k]!, starts: starts[k]! }]),
  );
  return { regular, playoffs, round1, early, activations, usage, holes };
}

/** His team's games he can play from `ctx.fromDay` on: from his estimated return if he's out. */
function gamesAvailable(p: RosterPlayer, ctx: ValueContext): number {
  const days = ctx.gameDays.get(p.proTeamId);
  if (!days) return 0;
  const back = ctx.outUntil.get(p.id);
  if (back == null || back <= ctx.fromDay) return days.size;
  let n = 0;
  for (const d of days) if (d >= back) n++;
  return n;
}

/**
 * Raw rest-of-season points (no lineup limits): how most managers size up a deal. Only the games
 * he can play count: a ruled-out player's from his estimated return (ADR-078), none if he's out
 * for the season.
 */
export function rawValue(players: RosterPlayer[], ctx: ValueContext): number {
  return players.reduce((a, p) => a + perGameValue(p) * gamesAvailable(p, ctx), 0);
}

/** The longest a ruled-out free agent can still be away and fill an open roster spot (days). */
export const FILL_IN_MAX_OUT_DAYS = 14;

/**
 * Can this free agent fill an open roster spot after a trade (ADR-078)? Anyone not ruled out
 * can (day-to-day included). A ruled-out one only for a short absence:
 * - back within FILL_IN_MAX_OUT_DAYS, by ESPN's estimate (a week when it gives none);
 * - not out for the season (ESPN's date or Jack's call);
 * - not in a long absence: 15+ of his team's games in a row (his return ramp, ADR-077), or no
 *   games this season while his team has played 15+ (before the played days are stored).
 * The eligible are then ranked by the games they can play, so an elite player out two days still
 * comes ahead of a healthy weaker one.
 */
export function fillInEligible(p: RosterPlayer, ctx: ValueContext): boolean {
  const back = ctx.outUntil.get(p.id);
  if (back == null || back <= ctx.fromDay) return true;
  if (back > ctx.lastDay || back - ctx.fromDay > FILL_IN_MAX_OUT_DAYS) return false;
  if (p.returnRamp?.length) return false;
  const played = p.season?.stats.GP ?? 0;
  return !(played === 0 && (ctx.teamGamesBefore?.[p.proTeamId] ?? 0) >= RETURN_GAP);
}

export interface TradeSide {
  teamId: number;
  roster: RosterPlayer[];
  /** Jack's protected players (lib/nba/prefs.ts): never offered, never cut to make room. */
  noTrade?: number[];
  noDrop?: number[];
}

export interface RosterMoves {
  /** Players cut to make room (the side receiving more players). */
  dropped: RosterPlayer[];
  /** Free agents added to fill open spots (the side receiving fewer). */
  added: RosterPlayer[];
  /** Incoming players who are ruled out and go straight to an open IL slot. */
  toIL: RosterPlayer[];
}

/** Playoff weeks decide the title, so a playoff-week point counts double in the ranking. */
export const PLAYOFF_WEIGHT = 2;

export const weighted = (v: Pick<TeamValue, "regular" | "playoffs">) =>
  v.regular + PLAYOFF_WEIGHT * v.playoffs;

/** What a point counts in the trade ranking, next to one in the semifinal or final week (1). */
export interface RankWeights {
  regular: number;
  /** The first playoff week: how often a playoff season has to play it. */
  round1: number;
}

/** Playoff odds the ranking was tested at (93% and up): below this, today's rule stays. */
const SURE_OF_PLAYOFFS = 0.9;

/**
 * The trade ranking for a team with these odds (ADR-081, MODEL_CARD 2027-01-01): the semifinal
 * and final weeks, plus the first playoff week as often as the team has to play it. Regular-season
 * points don't count: on the deals tested, any weight for them matched the title odds less well.
 * Undefined (the double-count rule) without odds, or when the playoffs aren't nearly sure. In
 * steps of 5%, so a new outlook rarely re-runs the search.
 */
export function tradeRank(
  odds?: { bye?: number; playoffs: number } | null,
): RankWeights | undefined {
  if (odds?.bye == null || odds.playoffs < SURE_OF_PLAYOFFS) return undefined;
  return { regular: 0, round1: Math.round(20 * (1 - odds.bye / odds.playoffs)) / 20 };
}

/** The trade ranking's points, on the scale of `weighted` (the rule without `ctx.rank`). */
export const rankScore = (
  v: Pick<TeamValue, "regular" | "playoffs" | "round1">,
  { rank }: Pick<ValueContext, "rank">,
) =>
  rank
    ? PLAYOFF_WEIGHT * (rank.regular * v.regular + rank.round1 * v.round1 + v.playoffs - v.round1)
    : weighted(v);

/** Points a cut costs the lineup (or a lineup's totals), by part of the season. */
type Parts = Pick<TeamValue, "regular" | "playoffs" | "round1">;

/**
 * Which cut costs Jack less: by the weeks he'll play (ADR-083), then, when those are even, by
 * the double-count rule, so a cut that only costs regular-season points still isn't free.
 */
export function compareLost(a: Parts, b: Parts, rank?: RankWeights): number {
  const near = (d: number) => (Math.abs(d) < 1e-6 ? 0 : d);
  return near(rankScore(a, { rank }) - rankScore(b, { rank })) || near(weighted(a) - weighted(b));
}

/**
 * What each player is worth to his own team's lineup: the weighted starting points it loses
 * without him. A team cuts the player it would miss least, which on a deep roster can be a
 * good player stuck behind better ones at his positions.
 */
export function marginalValues(
  roster: RosterPlayer[],
  ctx: ValueContext,
  keep?: ReadonlySet<number>,
  score: (v: TeamValue) => number = weighted,
): Map<number, number> {
  const base = score(teamValue(roster, ctx, keep));
  return new Map(
    roster.map((p) => [
      p.id,
      base -
        score(
          teamValue(
            roster.filter((x) => x.id !== p.id),
            ctx,
            keep,
          ),
        ),
    ]),
  );
}

/**
 * The roster after a trade: players out, players in, then back to the active roster limit.
 * - An incoming player who's ruled out (IR-eligible) takes a free IR slot, not an active spot.
 * - Over the limit: drop the players the lineup misses least. `"exact"` measures that on the
 *   roster after the trade (one lineup valuation per candidate); a map (marginalValues of
 *   the roster before the trade) is the fast approximation used while searching; without
 *   either, raw rest-of-season points. Never a player just received, never one on IR.
 * - Under it: add the best free agents not yet `taken` (by the other side of the deal), among
 *   those who can fill a spot (`fillInEligible`: no long or season-long absences).
 */
export function applyTrade(
  roster: RosterPlayer[],
  out: RosterPlayer[],
  incoming: RosterPlayer[],
  ctx: ValueContext,
  freeAgents: RosterPlayer[] = [],
  taken: Set<number> = new Set(),
  marginal?: Map<number, number> | "exact",
  /** Players this side never cuts. */
  keep: Set<number> = new Set(),
): { roster: RosterPlayer[]; moves: RosterMoves } {
  const outIds = new Set(out.map((p) => p.id));
  const moves: RosterMoves = { dropped: [], added: [], toIL: [] };
  let next = roster.filter((p) => !outIds.has(p.id));
  let irFree = ctx.irSlots - next.filter((p) => p.slot === "IR").length;
  for (const p of incoming) {
    const toIL = irFree > 0 && irEligible(p.injuryStatus);
    if (toIL) {
      irFree--;
      moves.toIL.push(p);
    }
    next.push({ ...p, slot: toIL ? "IR" : "BE" });
  }
  const incomingIds = new Set(incoming.map((p) => p.id));
  const active = () => next.filter((p) => p.slot !== "IR");
  while (active().length > ctx.rosterLimit) {
    const cuttable = active().filter((p) => !incomingIds.has(p.id) && !keep.has(p.id));
    // Only received players left to cut: the deal can't fit this roster as is.
    if (!cuttable.length) break;
    let keepValue: (p: RosterPlayer) => number;
    if (marginal === "exact") {
      const without = new Map(
        cuttable.map((p) => [
          p.id,
          weighted(
            teamValue(
              next.filter((x) => x.id !== p.id),
              ctx,
              keep,
            ),
          ),
        ]),
      );
      // Cutting him leaves the most: he's the one the lineup misses least. On a tie (a bench
      // player either way), cut the one with fewer raw rest-of-season points.
      keepValue = (p) => -without.get(p.id)! + rawValue([p], ctx) * 1e-6;
    } else {
      keepValue = (p) => marginal?.get(p.id) ?? rawValue([p], ctx);
    }
    const worst = cuttable.sort((a, b) => keepValue(a) - keepValue(b))[0]!;
    moves.dropped.push(worst);
    next = next.filter((p) => p.id !== worst.id);
  }
  const best = freeAgents
    .filter((f) => !taken.has(f.id) && !next.some((p) => p.id === f.id) && fillInEligible(f, ctx))
    .sort((a, b) => rawValue([b], ctx) - rawValue([a], ctx));
  while (active().length < ctx.rosterLimit && best.length) {
    const fa = best.shift()!;
    taken.add(fa.id);
    moves.added.push(fa);
    next.push({ ...fa, slot: "BE" });
  }
  return { roster: next, moves };
}

export interface TradeEval {
  give: RosterPlayer[];
  get: RosterPlayer[];
  /** Change in projected starting points for Jack's team and the partner. */
  mine: { regular: number; playoffs: number; round1: number };
  theirs: { regular: number; playoffs: number };
  /** Raw rest-of-season points Jack receives minus what he sends. */
  rawGap: number;
  /** Roster moves each side has to make for an uneven trade. */
  moves: { mine: RosterMoves; theirs: RosterMoves };
  /** Would the partner accept, by market value (when a market context is given). */
  acceptance: Acceptance | null;
  /** Both rosters fit after the deal (false if a side would have to cut a player it just got). */
  fits: boolean;
}

export interface EvalOptions {
  base?: { mine: TeamValue; theirs: TeamValue };
  freeAgents?: RosterPlayer[];
  market?: MarketContext;
  /**
   * How each side picks its cuts (applyTrade): marginalValues maps for speed while searching;
   * by default, exactly on the roster after the trade.
   */
  marginal?: { mine: Map<number, number>; theirs: Map<number, number> };
}

export function evaluateTrade(
  me: TradeSide,
  them: TradeSide,
  give: RosterPlayer[],
  get: RosterPlayer[],
  ctx: ValueContext,
  { base, freeAgents = [], market, marginal }: EvalOptions = {},
): TradeEval {
  const myKeep = new Set(me.noDrop);
  const theirKeep = them.noDrop && new Set(them.noDrop);
  const mineBefore = base?.mine ?? teamValue(me.roster, ctx, myKeep);
  const theirsBefore = base?.theirs ?? teamValue(them.roster, ctx, theirKeep);
  const mineMarginal = marginal?.mine ?? "exact";
  const theirsMarginal = marginal?.theirs ?? "exact";
  const taken = new Set<number>();
  const mineNext = applyTrade(me.roster, give, get, ctx, freeAgents, taken, mineMarginal, myKeep);
  const theirsNext = applyTrade(
    them.roster,
    get,
    give,
    ctx,
    freeAgents,
    taken,
    theirsMarginal,
    theirKeep,
  );
  const mineAfter = teamValue(mineNext.roster, ctx, myKeep);
  const theirsAfter = teamValue(theirsNext.roster, ctx, theirKeep);
  const theirs = {
    regular: theirsAfter.regular - theirsBefore.regular,
    playoffs: theirsAfter.playoffs - theirsBefore.playoffs,
  };
  return {
    give,
    get,
    mine: {
      regular: mineAfter.regular - mineBefore.regular,
      playoffs: mineAfter.playoffs - mineBefore.playoffs,
      round1: mineAfter.round1 - mineBefore.round1,
    },
    theirs,
    rawGap: rawValue(get, ctx) - rawValue(give, ctx),
    moves: { mine: mineNext.moves, theirs: theirsNext.moves },
    acceptance: market ? acceptance(get, give, theirs.regular + theirs.playoffs, market) : null,
    fits: [mineNext.roster, theirsNext.roster].every(
      (r) => r.filter((p) => p.slot !== "IR").length <= ctx.rosterLimit,
    ),
  };
}

export interface TradeIdea extends TradeEval {
  partnerId: number;
  /** Ranking score (rankScore): the change in Jack's starting points, weighted by week. */
  score: number;
}

export const tradeSize = (e: { give: unknown[]; get: unknown[] }) =>
  `${e.give.length}-for-${e.get.length}`;

/** Every subset of `items` with 1..maxSize members. */
function subsets<T>(items: T[], maxSize: number): T[][] {
  const out: T[][] = [];
  const walk = (start: number, cur: T[]) => {
    if (cur.length) out.push(cur);
    if (cur.length === maxSize) return;
    for (let i = start; i < items.length; i++) walk(i + 1, [...cur, items[i]!]);
  };
  walk(0, []);
  return out;
}

export interface TargetOptions {
  /** Ideas kept for each trade size (1-for-1, 2-for-1, ...). */
  perSize?: number;
  /** Players per side, up to 3 (3-for-3). */
  maxSize?: number;
  /** Players considered on each roster: the most valuable by market. */
  pool?: number;
  /** Candidate deals per partner and trade size that get the full two-team evaluation. */
  exactPerSize?: number;
  /** Only deals that get Jack this player (the Interested list's "Trade for him"). */
  target?: number;
}

/** Players this cheap (market $) are throw-ins: deals that differ only by them are the same deal. */
const FILLER_DOLLARS = 3;
/** Most market value Jack sends relative to what he gets back. */
const MAX_OVERPAY = 1.25;
/** Ideas per trade size built around the same outgoing star, so one player can't fill the list. */
const PER_STAR = 2;

/**
 * Trades up to 3-for-3 that raise Jack's starting points and that the partner would plausibly
 * accept by market value (realism "likely" or "fair").
 *
 * Search: the top `pool` players on each roster by market value; every pair of subsets whose
 * market values could pass the partner's check; ranked by a quick estimate (each player's
 * marginal lineup value to the team he'd join or leave, plus the free agents Jack would pick
 * up or minus the players he'd cut when the counts differ); the best `exactPerSize` (20: the same top 20 ideas as 40 on the live league, in two-thirds the time) per size
 * and partner get the exact evaluation with roster balancing.
 */
export function findTradeTargets(
  me: TradeSide,
  others: TradeSide[],
  ctx: ValueContext,
  market: MarketContext,
  freeAgents: RosterPlayer[] = [],
  { perSize = 8, maxSize = 3, pool = 10, exactPerSize = 20, target }: TargetOptions = {},
): TradeIdea[] {
  const $ = new Map<number, number>();
  const dollars = (p: RosterPlayer) => {
    if (!$.has(p.id)) $.set(p.id, marketValue(p, market));
    return $.get(p.id)!;
  };
  const sumDollars = (ps: RosterPlayer[]) => ps.reduce((a, p) => a + dollars(p), 0);
  const tradeable = (r: RosterPlayer[]) =>
    r
      .filter((p) => !p.tradeLocked)
      .sort((a, b) => dollars(b) - dollars(a))
      .slice(0, pool);

  const noTrade = new Set(me.noTrade);
  const noDrop = new Set(me.noDrop);
  const mineBase = teamValue(me.roster, ctx, noDrop);
  const score = (v: TeamValue) => rankScore(v, ctx);
  // Each of Jack's players: what losing him costs the lineup (who he'd cut first), and what
  // that loss counts in the ranking.
  const myMarginal = marginalValues(me.roster, ctx, noDrop);
  const myLoss = ctx.rank ? marginalValues(me.roster, ctx, noDrop, score) : myMarginal;
  const mySets = subsets(tradeable(me.roster.filter((p) => !noTrade.has(p.id))), maxSize).map(
    (g) => ({
      players: g,
      $: sumDollars(g),
      loss: g.reduce((a, p) => a + myLoss.get(p.id)!, 0),
    }),
  );
  // Receiving more than he sends: Jack cuts the players he'd miss least (not ones he's
  // trading away, not his IR slot, not ones he never drops).
  const cutOrder = me.roster
    .filter((p) => p.slot !== "IR" && !noDrop.has(p.id))
    .sort((a, b) => myMarginal.get(a.id)! - myMarginal.get(b.id)!);
  const cutCost = (k: number, give: RosterPlayer[]) => {
    let cost = 0;
    let cut = 0;
    for (const p of cutOrder) {
      if (cut === k) break;
      if (give.some((g) => g.id === p.id)) continue;
      cost += Math.max(0, myLoss.get(p.id)!);
      cut++;
    }
    return cost;
  };
  // Sending more than he receives: Jack fills the open spots with the best free agents.
  // fill[k] = what the best k free agents add to his lineup.
  const fill = [0];
  {
    const best = freeAgents
      .filter((f) => fillInEligible(f, ctx))
      .sort((a, b) => rawValue([b], ctx) - rawValue([a], ctx));
    let roster = me.roster;
    for (let k = 1; k < maxSize; k++) {
      const fa = best[k - 1];
      if (fa) roster = [...roster, { ...fa, slot: "BE" }];
      fill.push(score(teamValue(roster, ctx, noDrop)) - score(mineBase));
    }
  }

  const ideas: TradeIdea[] = [];
  for (const other of others) {
    const theirsBase = teamValue(other.roster, ctx);
    const theirMarginal = marginalValues(other.roster, ctx);
    // A target is always in their pool, however the market prices him.
    const wanted = other.roster.filter((p) => p.id === target && !p.tradeLocked);
    const theirPool = [...wanted, ...tradeable(other.roster).filter((p) => p.id !== target)];
    // Each of their players: what he'd add to Jack's lineup.
    const myGain = new Map(
      theirPool.map((p) => [
        p.id,
        score(teamValue([...me.roster, { ...p, slot: "BE" }], ctx, noDrop)) - score(mineBase),
      ]),
    );
    // Candidates by trade size, so lopsided-count deals don't crowd out 1-for-1s and 2-for-2s.
    const bySize = new Map<
      string,
      { give: RosterPlayer[]; get: RosterPlayer[]; approx: number }[]
    >();
    for (const getSet of subsets(theirPool, maxSize)) {
      if (target != null && !getSet.some((p) => p.id === target)) continue;
      const getDollars = sumDollars(getSet);
      const gain = getSet.reduce((a, p) => a + myGain.get(p.id)!, 0);
      for (const g of mySets) {
        // The partner wants at least ~even market value. Jack gives up at most ~25% more than
        // he gets: lineup points say what wins, but when the market and the projection
        // disagree this much, the projection may be the one that's wrong.
        if (g.$ < 0.95 * getDollars || g.$ > MAX_OVERPAY * getDollars + 2) continue;
        const net = g.players.length - getSet.length;
        const approx =
          gain - g.loss + (net > 0 ? fill[net]! : net < 0 ? -cutCost(-net, g.players) : 0);
        if (approx <= 0) continue;
        const size = `${g.players.length}-for-${getSet.length}`;
        if (!bySize.has(size)) bySize.set(size, []);
        bySize.get(size)!.push({ give: g.players, get: getSet, approx });
      }
    }
    for (const list of bySize.values()) {
      list.sort((a, b) => b.approx - a.approx);
      for (const c of list.slice(0, exactPerSize)) {
        const e = evaluateTrade(me, other, c.give, c.get, ctx, {
          base: { mine: mineBase, theirs: theirsBase },
          freeAgents,
          market,
          marginal: { mine: myMarginal, theirs: theirMarginal },
        });
        if (!e.acceptance || e.acceptance.realism === "long shot" || !e.fits) continue;
        const gain = rankScore(e.mine, ctx);
        if (gain > 1) ideas.push({ ...e, partnerId: other.teamId, score: gain });
      }
    }
  }
  // Same deal with different throw-ins: keep the best version.
  const core = (i: TradeIdea) =>
    [
      i.partnerId,
      ...[...i.give, ...i.get]
        .filter((p) => dollars(p) >= FILLER_DOLLARS)
        .map((p) => p.id)
        .sort(),
    ].join(",");
  ideas.sort((x, y) => y.score - x.score);
  const seen = new Set<string>();
  const firstPass = ideas.filter((i) => !seen.has(core(i)) && seen.add(core(i)));
  // Finalists of uneven deals get the exact cut on the roster after the trade (the search used
  // each player's value to the roster before it, which misses new redundancy).
  const partners = new Map(others.map((o) => [o.teamId, o]));
  const perSizeSeen = new Map<string, number>();
  const unique: TradeIdea[] = [];
  for (const i of firstPass) {
    const size = tradeSize(i);
    const n = perSizeSeen.get(size) ?? 0;
    if (n >= perSize * 3) continue;
    perSizeSeen.set(size, n + 1);
    if (i.give.length === i.get.length) {
      unique.push(i);
      continue;
    }
    const e = evaluateTrade(me, partners.get(i.partnerId)!, i.give, i.get, ctx, {
      base: { mine: mineBase, theirs: teamValue(partners.get(i.partnerId)!.roster, ctx) },
      freeAgents,
      market,
    });
    if (!e.acceptance || e.acceptance.realism === "long shot" || !e.fits) continue;
    const gain = rankScore(e.mine, ctx);
    if (gain > 1) unique.push({ ...e, partnerId: i.partnerId, score: gain });
  }
  unique.sort((x, y) => y.score - x.score);
  const kept = new Map<string, number>();
  const star = (i: TradeIdea) => [...i.give].sort((a, b) => dollars(b) - dollars(a))[0]!.id;
  return unique.filter((i) => {
    const size = tradeSize(i);
    const n = kept.get(size) ?? 0;
    const s = `${size}:${star(i)}`;
    const m = kept.get(s) ?? 0;
    if (n >= perSize || m >= PER_STAR) return false;
    kept.set(size, n + 1);
    kept.set(s, m + 1);
    return true;
  });
}
