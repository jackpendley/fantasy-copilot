// The context-aware projection (MODEL_CARD, teammate absences by impact: passed 2026-11-19).
// A player's earlier games are divided by their context factor (which regulars were out then,
// each weighted by his share of the team's fantasy points above a floor), the projection is
// made from those full-strength games, and a game's own factor multiplies it. Pure: the
// backtest (scripts/teammate-context.ts) and production (lib/nba/context-run.ts) share it.

import { PRO_TEAM_BY_ID, type RosterPlayer } from "@fantasy-copilot/espn";
import {
  buildMatcher,
  toEspnTeam,
  type InjuryReport,
  type LineupEntry,
} from "@fantasy-copilot/nba-data";
import { absenceOf } from "./availability";
import type { OutTeammate, PlayerContext, SkippedTeammate } from "./context-factor";
import { groupOf } from "./teammate-return";

export {
  factorOn,
  type OutTeammate,
  type PlayerContext,
  type SkippedTeammate,
} from "./context-factor";

/** As tested (frozen on the exploration seasons). */
export const K = 0.75;
export const SAME = 2;
export const FLOOR = 0.1;
export const CAP = 0.6;
/** A regular plays 20+ minutes a game over his last 10. */
export const REGULAR_MIN = 20;
/** An absent teammate is counted with 10+ minutes a game over his last 10 (5+ games). */
const ROTATION_MIN = 10;
const MIN_GAMES = 5;
const LAST = 10;

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export interface Absent {
  /** His share of the team's fantasy points (last 10 games each). */
  share: number;
  /** Straight team games he has missed, this one included. */
  idx: number;
  /** Guards, forwards, centers ("G" | "F" | "C"), by his position. */
  group: string | null;
  /** His minutes a game over his last 10. */
  min10: number;
  /** His player id (read by the backtest explorations; absent from older stored payloads). */
  id?: number;
}

/** A game a player played: the team-game ("side", unique per game and team), his team, tip. */
export interface Appearance {
  side: string;
  team: string | undefined;
  t: number;
  fp: number;
  min: number;
}

/** A game's context factor for a player in `group`: 1 when no regular above the floor is out. */
export function contextFactor(absent: readonly Absent[], group: string | null): number {
  return (
    1 +
    K *
      Math.min(
        CAP,
        absent.reduce(
          (t, a) =>
            t +
            (a.min10 >= REGULAR_MIN
              ? Math.max(0, a.share - FLOOR) * (a.group === group ? SAME : 1)
              : 0),
          0,
        ),
      )
  );
}

/**
 * Opponents' absences (MODEL_CARD, Nov 20; candidate 2 of the Dec 7 shadow test, not used by the
 * projection): 1 + k × min(cap, Σ over the opponent's regulars out of max(0, share − floor) ×
 * (`same` in his position group, else 1)). Frozen at k −0.10, same 1 on the exploration seasons.
 */
export const K_OPP = -0.1;
export const S_OPP = 1;
export function opponentFactor(
  absent: readonly Absent[],
  group: string | null,
  k = K_OPP,
  same = S_OPP,
): number {
  const sum = absent.reduce(
    (t, a) =>
      t +
      (a.min10 >= REGULAR_MIN ? Math.max(0, a.share - FLOOR) * (a.group === group ? same : 1) : 0),
    0,
  );
  return 1 + k * Math.min(CAP, sum);
}

/**
 * Last season's games for the shadow test, kept only for the team each player is on now (ESPN's
 * roster; `teamNow` null drops him), so a player who moved isn't a regular of his old team. The
 * backtest got the same from his later games (MODEL_CARD, Dec 7). Pure.
 */
export function priorOnTeam(
  prior: ReadonlyMap<number, readonly Appearance[]>,
  teamNow: (player: number) => string | null | undefined,
): Map<number, Appearance[]> {
  const out = new Map<number, Appearance[]>();
  for (const [id, gs] of prior) {
    const team = teamNow(id);
    const own = team ? gs.filter((g) => g.team === team) : [];
    if (own.length) out.set(id, own);
  }
  return out;
}

/**
 * A player's games before a moment, for a team's window: with `prior` (last season's games),
 * his last 10 of them for this team come first, so a player with few games this season (back
 * from injury, or not back yet) is measured on last season's. Without it, this season's only.
 */
function gamesBefore(
  gs: readonly Appearance[],
  t: number,
  team: string,
  prior: readonly Appearance[] | undefined,
): Appearance[] {
  const now = gs.filter((g) => g.t < t);
  return prior ? [...prior.filter((g) => g.team === team).slice(-LAST), ...now] : now;
}

/**
 * Who was absent from each team-game (keyed by side), from every player's games this season
 * (sorted by tip). Absent: 5+ games before it, his latest for this team, 10+ minutes a game
 * over his last 10, and he didn't play; a teammate whose next game is for another team was
 * traded. His share: FP/G over his last 10 ÷ the team's FP per game over its last 10.
 * `prior` (MODEL_CARD, last season's games): each player's last-season games, which his window
 * may reach back into (`gamesBefore`); a player with prior games for a team is one of its own.
 */
export function absencesByGame(
  logs: ReadonlyMap<number, readonly Appearance[]>,
  groupOf: (player: number) => string | null,
  prior?: ReadonlyMap<number, readonly Appearance[]>,
): Map<string, Absent[]> {
  const sideFp = new Map<string, number>();
  for (const gs of logs.values())
    for (const g of gs) sideFp.set(g.side, (sideFp.get(g.side) ?? 0) + g.fp);
  // Each team's games in order, and everyone who played for it.
  const schedules = new Map<string, { side: string; t: number }[]>();
  const members = new Map<string, Set<number>>();
  const seen = new Set<string>();
  for (const [id, gs] of logs)
    for (const g of gs) {
      if (!g.team) continue;
      if (!members.has(g.team)) members.set(g.team, new Set());
      members.get(g.team)!.add(id);
      if (seen.has(g.side)) continue;
      seen.add(g.side);
      schedules.set(g.team, [...(schedules.get(g.team) ?? []), { side: g.side, t: g.t }]);
    }
  for (const list of schedules.values()) list.sort((a, b) => a.t - b.t);
  for (const [id, gs] of prior ?? [])
    for (const g of gs) if (g.team && members.has(g.team)) members.get(g.team)!.add(id);
  const played = new Map([...logs].map(([id, gs]) => [id, new Set(gs.map((g) => g.side))]));
  const teamAfter = (id: number, t: number) => logs.get(id)?.find((x) => x.t > t)?.team;

  const out = new Map<string, Absent[]>();
  for (const [team, schedule] of schedules)
    schedule.forEach((tg, k) => {
      const last = schedule.slice(Math.max(0, k - LAST), k);
      const absent: Absent[] = [];
      out.set(tg.side, absent);
      if (last.length < MIN_GAMES) return;
      const teamFp = mean(last.map((x) => sideFp.get(x.side) ?? 0));
      for (const id of members.get(team)!) {
        if (played.get(id)?.has(tg.side)) continue;
        const before = gamesBefore(logs.get(id) ?? [], tg.t, team, prior?.get(id));
        if (before.length < MIN_GAMES || before.at(-1)!.team !== team) continue;
        const next = teamAfter(id, tg.t);
        if (next && next !== team) continue;
        const recent = before.slice(-LAST);
        const min10 = mean(recent.map((g) => g.min));
        if (min10 < ROTATION_MIN) continue;
        let idx = 0;
        for (let j = k; j >= 0 && !played.get(id)?.has(schedule[j]!.side); j--) idx++;
        absent.push({
          share: mean(recent.map((g) => g.fp)) / teamFp,
          idx,
          group: groupOf(id),
          min10,
          id,
        });
      }
    });
  return out;
}

/** A team's rotation players now (as for its next game), with their shares. */
export interface Regular extends Omit<Absent, "idx"> {
  player: number;
}

/**
 * Each team's rotation players as of `now`, for its next game: the same rules as an absence
 * (5+ games, his latest for this team, 10+ minutes over his last 10), measured over the team's
 * last 10 games. Whether he plays is decided elsewhere (injury report, NBA.com). `prior` as in
 * `absencesByGame`.
 */
export function regularsNow(
  logs: ReadonlyMap<number, readonly Appearance[]>,
  groupOf: (player: number) => string | null,
  now: number,
  prior?: ReadonlyMap<number, readonly Appearance[]>,
): Map<string, Regular[]> {
  const sideFp = new Map<string, number>();
  const teamSides = new Map<string, Map<string, number>>();
  for (const gs of logs.values())
    for (const g of gs) {
      if (g.t >= now) continue;
      sideFp.set(g.side, (sideFp.get(g.side) ?? 0) + g.fp);
      if (g.team) {
        if (!teamSides.has(g.team)) teamSides.set(g.team, new Map());
        teamSides.get(g.team)!.set(g.side, g.t);
      }
    }
  const out = new Map<string, Regular[]>();
  for (const [team, sides] of teamSides) {
    const last = [...sides].sort((a, b) => a[1] - b[1]).slice(-LAST);
    const regs: Regular[] = [];
    out.set(team, regs);
    if (last.length < MIN_GAMES) continue;
    const teamFp = mean(last.map(([side]) => sideFp.get(side) ?? 0));
    for (const id of new Set([...logs.keys(), ...(prior?.keys() ?? [])])) {
      const before = gamesBefore(logs.get(id) ?? [], now, team, prior?.get(id));
      if (before.length < MIN_GAMES || before.at(-1)!.team !== team) continue;
      const recent = before.slice(-LAST);
      const min10 = mean(recent.map((g) => g.min));
      if (min10 < ROTATION_MIN) continue;
      regs.push({
        player: id,
        share: mean(recent.map((g) => g.fp)) / teamFp,
        group: groupOf(id),
        min10,
      });
    }
  }
  return out;
}

/**
 * What each of a player's games loses when divided by its context factor: FP and minutes
 * (only games with a factor above 1). The projection subtracts these from his season line.
 */
export function pastAdjustments(
  logs: ReadonlyMap<number, readonly (Appearance & { game: number })[]>,
  absences: ReadonlyMap<string, readonly Absent[]>,
  groupOf: (player: number) => string | null,
): Map<number, { game: number; factor: number; fp: number; min: number }[]> {
  const out = new Map<number, { game: number; factor: number; fp: number; min: number }[]>();
  for (const [id, gs] of logs) {
    const adj = [];
    for (const g of gs) {
      const x = contextFactor(absences.get(g.side) ?? [], groupOf(id));
      if (x > 1)
        adj.push({ game: g.game, factor: x, fp: g.fp * (1 - 1 / x), min: g.min * (1 - 1 / x) });
    }
    if (adj.length) out.set(id, adj);
  }
  return out;
}

/**
 * A regular who is out: until the day he's expected back (a scoring period, Infinity for the
 * season), what says so today, and ESPN's estimated return date.
 */
export interface OutStatus {
  until: number;
  source: OutTeammate["source"];
  back: string | null;
}

/**
 * A player's factor from each day on (from `today`): his team's regulars who are out, each
 * until the day he's expected back (`outUntil`: null when he plays). Consecutive days with the
 * same factor merge. Each day names the regulars who count, with what says they're out: today's
 * source (NBA.com, the official report or ESPN) today, ESPN's estimate after. Pure.
 */
export function factorDays(
  player: number,
  group: string | null,
  regulars: readonly (Regular & { name: string })[],
  outUntil: (player: number) => OutStatus | null,
  today: number,
): PlayerContext["days"] {
  const out = regulars
    .filter((r) => r.player !== player)
    .map((r) => ({ r, o: outUntil(r.player) }))
    .filter(
      (x): x is { r: Regular & { name: string }; o: OutStatus } => x.o != null && x.o.until > today,
    );
  const days: PlayerContext["days"] = [];
  const breaks = [
    today,
    ...new Set(out.map((x) => x.o.until).filter((d) => Number.isFinite(d))),
  ].sort((a, b) => a - b);
  for (const day of breaks) {
    const now = out.filter((x) => x.o.until > day);
    const factor = contextFactor(
      now.map((x) => ({ share: x.r.share, idx: 1, group: x.r.group, min10: x.r.min10 })),
      group,
    );
    const names = now
      .filter((x) => counts(x.r))
      .map((x) => ({
        name: x.r.name,
        source: day === today ? x.o.source : ("ESPN" as const),
        back: x.o.back,
      }));
    if (days.at(-1)?.factor !== factor) days.push({ day, factor, out: names });
  }
  return days;
}

/** A regular whose absence moves his teammates' factor. */
const counts = (r: Pick<Regular, "min10" | "share">) => r.min10 >= REGULAR_MIN && r.share > FLOOR;

/** A player who played for a team this season but isn't one of its regulars now. */
export interface Other {
  player: number;
  games: number;
  min10: number;
}

/**
 * Each team's other players as of `now`: their latest game was for it, but they have fewer than
 * 5 games or under 10 minutes a game over their last 10 (for the card's "not counted" note).
 */
export function othersNow(
  logs: ReadonlyMap<number, readonly Appearance[]>,
  regulars: ReadonlyMap<string, readonly Regular[]>,
  now: number,
): Map<string, Other[]> {
  const isRegular = new Set([...regulars.values()].flat().map((r) => r.player));
  const out = new Map<string, Other[]>();
  for (const [id, gs] of logs) {
    const before = gs.filter((g) => g.t < now);
    const team = before.at(-1)?.team;
    if (!team || isRegular.has(id)) continue;
    const list = out.get(team) ?? [];
    list.push({
      player: id,
      games: before.length,
      min10: mean(before.slice(-LAST).map((g) => g.min)),
    });
    out.set(team, list);
  }
  return out;
}

/**
 * Teammates listed out today who don't move his factor, and why: a regular under 20 minutes a
 * game or with 10% or less of the team's points, or a player ESPN rules out who isn't a regular
 * (fewer than 5 games this season, under 10 minutes a game, or no game for the team yet). Pure.
 */
export function skippedToday(
  player: number,
  team: string,
  payload: Pick<ContextPayload, "regulars" | "others">,
  outUntil: (player: number) => OutStatus | null,
  listedOut: readonly Pick<InjuryReport, "playerId" | "name" | "teamId">[],
  today: number,
): SkippedTeammate[] {
  const regulars = payload.regulars[team] ?? [];
  const skipped: SkippedTeammate[] = [];
  for (const r of regulars) {
    if (r.player === player || counts(r) || !((outUntil(r.player)?.until ?? 0) > today)) continue;
    skipped.push({
      name: r.name,
      reason:
        r.min10 < REGULAR_MIN
          ? `${Math.round(r.min10)} min a game over his last 10; needs ${REGULAR_MIN}`
          : `${Math.round(r.share * 100)}% of the team's points; needs over ${FLOOR * 100}%`,
    });
  }
  const isRegular = new Set(regulars.map((r) => r.player));
  const others = new Map((payload.others?.[team] ?? []).map((o) => [o.player, o]));
  for (const i of listedOut) {
    if (i.playerId === player || String(i.teamId) !== team || isRegular.has(i.playerId)) continue;
    const o = others.get(i.playerId);
    skipped.push({
      name: i.name,
      reason: !payload.others
        ? `not a regular yet (${MIN_GAMES}+ games and ${ROTATION_MIN}+ min a game needed)`
        : !o
          ? "no game for his team this season"
          : o.games < MIN_GAMES
            ? `${o.games} game${o.games === 1 ? "" : "s"} this season; needs ${MIN_GAMES}`
            : `${Math.round(o.min10)} min a game over his last 10; needs ${ROTATION_MIN}`,
    });
  }
  return skipped;
}

/** What the nightly step stores (lib/nba/context-run.ts). */
export interface ContextPayload {
  /** The scoring period it was computed for (games before it count). */
  asOf: number;
  /** Per player id: his games with a factor above 1 ([game id, scoring period, factor, FP, minutes]). */
  adj: Record<string, PlayerContext["adj"]>;
  /** Per pro team id: its regulars now, with names to match NBA.com's lineups. */
  regulars: Record<string, (Regular & { name: string })[]>;
  /** Per pro team id: its other players this season (stored from Nov 20; absent before). */
  others?: Record<string, Other[]>;
  /**
   * Per player id: the scoring periods he has played this season, sorted (the return ramp,
   * ADR-077; stored from Dec 17, absent before).
   */
  played?: Record<string, number[]>;
}

/**
 * Whether each regular is out, until when (scoring period; Infinity for the season) and on
 * whose word, strongest first as the Today board (lib/nba/active.ts): NBA.com listing him
 * inactive today, the official report's Out today, then an ESPN absence (ruled out, with its
 * estimated return). Today's sources carry him to tomorrow at least; ESPN's estimate beyond.
 * Null when he plays. Pure.
 */
export function outUntilFor(
  payload: ContextPayload,
  input: {
    injuries: Pick<InjuryReport, "playerId" | "status" | "returnDate">[];
    lineups: LineupEntry[] | null;
    /** Players the official report lists Out today (ESPN ids). */
    officialOut?: ReadonlySet<number>;
    /** Players with ESPN's fantasy status (when there's no injury-feed entry). */
    players: Pick<RosterPlayer, "id" | "injuryStatus">[];
    today: number;
  },
): (player: number) => OutStatus | null {
  const reports = new Map(input.injuries.map((i) => [i.playerId, i]));
  const status = new Map(input.players.map((p) => [p.id, p.injuryStatus]));
  const regs = Object.entries(payload.regulars).flatMap(([team, rs]) =>
    rs.map((r) => ({ id: r.player, name: r.name, team: PRO_TEAM_BY_ID[Number(team)] ?? "" })),
  );
  const match = buildMatcher(regs);
  const inactive = new Set<number>();
  for (const e of input.lineups ?? [])
    if (e.rosterStatus === "Inactive") {
      const id = match(e.name, toEspnTeam(e.team));
      if (id != null) inactive.add(id);
    }
  return (id) => {
    const a = absenceOf({ id, injuryStatus: status.get(id) ?? null }, reports.get(id), input.today);
    const espn = a ? (a.season ? Infinity : a.outUntil) : null;
    const back = a?.returnDate ?? null;
    const tonight = (source: OutStatus["source"]) => ({
      until: Math.max(espn ?? 0, input.today + 1),
      source,
      back,
    });
    if (inactive.has(id)) return tonight("NBA.com");
    if (input.officialOut?.has(id)) return tonight("official report");
    return espn != null ? { until: espn, source: "ESPN", back } : null;
  };
}

/**
 * Players with their context attached (none without a stored context). `listedOut`: ESPN's
 * injury feed, for the teammates it rules out who don't count.
 */
export function withContext<T extends RosterPlayer>(
  players: T[],
  payload: ContextPayload | null,
  outUntil: (player: number) => OutStatus | null,
  today: number,
  listedOut: Pick<InjuryReport, "playerId" | "name" | "teamId" | "status" | "returnDate">[] = [],
): T[] {
  if (!payload) return players;
  const ruledOut = listedOut.filter((i) =>
    absenceOf({ id: i.playerId, injuryStatus: null }, i, today),
  );
  return players.map((p) => {
    const adj = payload.adj[p.id] ?? [];
    const team = String(p.proTeamId);
    const days = factorDays(p.id, groupOf(p), payload.regulars[team] ?? [], outUntil, today);
    const skipped = skippedToday(p.id, team, payload, outUntil, ruledOut, today);
    return adj.length || days.some((d) => d.factor !== 1) || skipped.length
      ? { ...p, context: { adj, days, ...(skipped.length ? { skipped } : {}) } }
      : p;
  });
}

/**
 * The Dec 7 shadow test's candidates for one player (MODEL_CARD; logged beside the projection,
 * used by nothing else). `shadow`: the context computed with last season's games in the windows
 * (null until every needed player's are fetched). 1, `prior`: the player as that context would
 * have him. 1R, `returns`: its divided earlier games with tonight's factor as shipped. 2, `opp`:
 * the opponents' absences factor from the shipped context's regulars of `opponent`. Pure.
 */
export function shadowCandidates<T extends RosterPlayer>(
  p: T,
  input: {
    shipped: ContextPayload;
    outShipped: (player: number) => OutStatus | null;
    shadow: ContextPayload | null;
    outShadow: (player: number) => OutStatus | null;
    opponent: number;
    today: number;
  },
): { prior: T | null; returns: T | null; opp: number } {
  const { shadow, today } = input;
  const bare = { ...p, context: undefined };
  const prior = shadow ? withContext([bare], shadow, input.outShadow, today)[0]! : null;
  const returns = shadow
    ? { ...p, context: { adj: shadow.adj[p.id] ?? [], days: p.context?.days ?? [] } }
    : null;
  const out = (input.shipped.regulars[String(input.opponent)] ?? [])
    .filter((r) => (input.outShipped(r.player)?.until ?? 0) > today)
    .map((r) => ({ share: r.share, idx: 1, group: r.group, min10: r.min10 }));
  return { prior, returns, opp: opponentFactor(out, groupOf(p)) };
}

/** The Dec 10 shadow test's settings, frozen on the exploration seasons (MODEL_CARD). */
export const BENCH = { beta: 0.04, same: 2, cap: 30 };
export const OWN = { lambda: 0.18, k: 6 };

/**
 * The Dec 10 shadow test's candidates (MODEL_CARD; logged, used by nothing): fantasy points to
 * add to his projection before environment and defense, or null when there's nothing to add.
 * - bench: each counted regular out tonight adds β × (his minutes ÷ 30) × (S if same group) ×
 *   max(0, cap − full-strength minutes) × full-strength FP per minute;
 * - benchSame: the same from same-group regulars only;
 * - own: for the biggest regular out, λ × n ÷ (n + k) × (his own FP without that teammate this
 *   season − with him, last 10 each) − (tonight's boost), with n his games without.
 * Full strength: his last 10 games without a counted absence (all 10 if fewer than 3).
 */
export function benchCandidates(
  p: RosterPlayer,
  input: {
    shipped: ContextPayload;
    outShipped: (player: number) => OutStatus | null;
    today: number;
    /** Scoring periods a player has played this season (null if unknown). */
    playedBy: (player: number) => Set<number> | null;
    /** Tonight's boost in FP (his projection with the context factor minus without it). */
    boost: number;
  },
): { bench: number | null; benchSame: number | null; own: number | null } {
  const none = { bench: null, benchSame: null, own: null };
  const out = (input.shipped.regulars[String(p.proTeamId)] ?? []).filter(
    (r) =>
      r.player !== p.id &&
      r.min10 >= REGULAR_MIN &&
      r.share > FLOOR &&
      (input.outShipped(r.player)?.until ?? 0) > input.today,
  );
  if (!out.length) return none;
  const played = (p.games ?? [])
    .filter((g) => g.scoringPeriodId < input.today && (g.line.MIN ?? 0) > 0)
    .sort((a, b) => a.scoringPeriodId - b.scoringPeriodId);
  const last = played.slice(-LAST);
  if (last.length < MIN_GAMES) return none;
  const adjusted = new Set((p.context?.adj ?? []).map((a) => a[1]));
  const healthy = last.filter((g) => !adjusted.has(g.scoringPeriodId));
  const h = healthy.length >= 3 ? healthy : last;
  const minutes = h.reduce((a, g) => a + (g.line.MIN ?? 0), 0);
  const hMin = minutes / h.length;
  const hRate = h.reduce((a, g) => a + g.points, 0) / minutes;
  const group = groupOf(p);
  const add = (r: Regular, same: number) =>
    BENCH.beta * (r.min10 / 30) * same * Math.max(0, BENCH.cap - hMin) * hRate;
  const bench = out.reduce((t, r) => t + add(r, r.group === group ? BENCH.same : 1), 0);
  const benchSame = out.reduce((t, r) => t + (r.group === group ? add(r, BENCH.same) : 0), 0);

  // His own split with the biggest regular out: games after that teammate's first this season.
  const main = out.reduce((a, b) => (b.share > a.share ? b : a));
  const his = input.playedBy(main.player);
  let own: number | null = null;
  if (his?.size) {
    const first = Math.min(...his);
    const since = played.filter((g) => g.scoringPeriodId > first);
    const without = since.filter((g) => !his.has(g.scoringPeriodId)).slice(-LAST);
    const withHim = since.filter((g) => his.has(g.scoringPeriodId)).slice(-LAST);
    if (without.length >= 2 && withHim.length >= 3) {
      const diff = mean(without.map((g) => g.points)) - mean(withHim.map((g) => g.points));
      const n = since.filter((g) => !his.has(g.scoringPeriodId)).length;
      own = OWN.lambda * (n / (n + OWN.k)) * (diff - input.boost);
    }
  }
  return { bench, benchSame, own };
}
