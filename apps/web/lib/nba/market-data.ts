import "server-only";
// Collect market data for the model: sportsbook props and game lines before each tip, and a
// daily DARKO snapshot. Pages read today's props live (cached in memory for 15 minutes).

import type { ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import { fantasyPoints, withDerived } from "@fantasy-copilot/fantasy-core";
import {
  buildMatcher,
  darkoPerGame,
  fetchDarko,
  fetchGameSummary,
  fetchPropBets,
  fetchScoreboard,
  parseBoxScore,
  parseParticipation,
  type PropLine,
} from "@fantasy-copilot/nba-data";
import { db } from "@/lib/db";
import { leagueTeamTotal } from "./league-total";
import { defenseTable } from "./defense-table";
import {
  gameEnvironment,
  matchupFactor,
  perGameProjection,
  type DefenseTable,
  type GameLine,
} from "./projection";
import { vegasProjection } from "./vegas";
import { factorOn } from "./context-factor";

export type Snapshot = "morning" | "pregame" | "close";

const CACHE_MS = 15 * 60_000;
const propsCache = new Map<number, { at: number; lines: PropLine[] }>();

/** Today's props per player (games that haven't posted props yet are just missing). */
export async function propsForGames(gameIds: number[]): Promise<Map<number, PropLine[]>> {
  const lists = await Promise.all(
    gameIds.map(async (id) => {
      const hit = propsCache.get(id);
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.lines;
      const lines = await fetchPropBets(id).catch(() => []);
      propsCache.set(id, { at: Date.now(), lines });
      return lines;
    }),
  );
  const byPlayer = new Map<number, PropLine[]>();
  for (const l of lists.flat()) {
    if (!byPlayer.has(l.playerId)) byPlayer.set(l.playerId, []);
    byPlayer.get(l.playerId)!.push(l);
  }
  return byPlayer;
}

/** Who we project and how: players by id (with ESPN's projected box score) and the scoring. */
export interface ProjectionContext {
  players: Map<number, RosterPlayer>;
  scoring: Record<string, number>;
  /** Scoring period of these games (the projection's as-of day). */
  sp: number;
  /** Opponent defense by position; loaded here when not given. */
  defense?: DefenseTable | null;
  /**
   * The shadow tests (MODEL_CARD, Dec 7 and Dec 10): a player's candidates against `opponent`
   * (pro team id), logged beside the projection and used by nothing else. `boost` is tonight's
   * context boost in FP; `playedBy` the scoring periods a player has played.
   */
  shadow?: (
    p: RosterPlayer,
    opponent: number,
    boost: number,
    playedBy: (player: number) => Set<number> | null,
  ) => {
    prior: RosterPlayer | null;
    returns: RosterPlayer | null;
    opp: number;
    bench: number | null;
    benchSame: number | null;
    own: number | null;
  } | null;
}

/**
 * Store props and game lines for `games` that haven't tipped, plus our projection and the
 * props-implied one for every player with lines (for the walk-forward test). 'close'
 * overwrites itself on every run (the last capture before tip); the other snapshots keep
 * their first capture.
 */
export async function collectMarketData(
  games: ProGame[],
  yyyymmdd: string,
  snapshot: Snapshot,
  now = new Date(),
  projections?: ProjectionContext,
): Promise<{ games: number; props: number }> {
  const [raw, leagueTotal] = await Promise.all([
    fetchScoreboard(yyyymmdd),
    leagueTeamTotal(`${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6)}`).catch(
      () => null,
    ),
  ]);
  const board = raw.map((g) => ({ ...g, leagueTotal }));
  if (projections && projections.defense === undefined)
    projections = { ...projections, defense: await defenseTable().catch(() => null) };
  const pre = games.filter((g) => {
    const s = board.find((b) => b.gameId === g.gameId);
    return (s ? s.state === "pre" : true) && g.date > now.getTime();
  });
  let props = 0;
  for (const g of pre) {
    const lines = await fetchPropBets(g.gameId).catch(() => []);
    const tip = new Date(g.date);
    if (lines.length) {
      const rows = lines.map((l) => ({
        game_id: g.gameId,
        player_id: l.playerId,
        market: l.market,
        snapshot,
        captured_at: now,
        tip,
        line: l.line,
        over_price: l.over,
        under_price: l.under,
        open_line: l.openLine,
        book_updated_at: l.updatedAt ? new Date(l.updatedAt) : null,
      }));
      const cols = [
        "game_id",
        "player_id",
        "market",
        "snapshot",
        "captured_at",
        "tip",
        "line",
        "over_price",
        "under_price",
        "open_line",
        "book_updated_at",
      ] as const;
      await (snapshot === "close"
        ? db()`
            insert into prop_lines ${db()(rows, ...cols)}
            on conflict (game_id, player_id, market, snapshot) do update set
              captured_at = excluded.captured_at, line = excluded.line,
              over_price = excluded.over_price, under_price = excluded.under_price,
              open_line = excluded.open_line, book_updated_at = excluded.book_updated_at
          `
        : db()`insert into prop_lines ${db()(rows, ...cols)} on conflict do nothing`);
      props += rows.length;
    }
    // Our projection (and ESPN's, and Vegas' where posted) for everyone playing in this game.
    if (projections) {
      const line = board.find((b) => b.gameId === g.gameId);
      await storeProjections(g, line, lines, projections, snapshot, now);
    }
    const s = board.find((b) => b.gameId === g.gameId);
    if (s && (s.spread != null || s.total != null)) {
      const row = {
        game_id: g.gameId,
        snapshot,
        captured_at: now,
        tip,
        home_team: g.homeProTeamId,
        away_team: g.awayProTeamId,
        spread: s.spread,
        total: s.total,
      };
      await (snapshot === "close"
        ? db()`
            insert into game_lines ${db()(row)}
            on conflict (game_id, snapshot) do update set
              captured_at = excluded.captured_at, spread = excluded.spread, total = excluded.total
          `
        : db()`insert into game_lines ${db()(row)} on conflict do nothing`);
    }
  }
  return { games: pre.length, props };
}

/**
 * Save today's DARKO projections, matched to ESPN ids by name (then team). Skipped when
 * DARKO hasn't published a new as-of date since the last snapshot.
 */
export async function snapshotDarko(
  players: RosterPlayer[],
  fetched?: Awaited<ReturnType<typeof fetchDarko>>,
) {
  const { asOf, players: darko } = fetched ?? (await fetchDarko());
  if (!asOf) return { darko: "no data" };
  const seen = await db()`
    select 1 from projection_snapshots where source = 'darko' and as_of = ${asOf} limit 1
  `;
  if (seen.length) return { darko: `already have ${asOf}` };
  const match = buildMatcher(players.map((p) => ({ id: p.id, name: p.name, team: p.proTeam })));
  const rows = darko
    .map((d) => ({ d, id: match(d.name, "") }))
    .filter((x) => x.id != null)
    .map(({ d, id }) => ({
      source: "darko",
      as_of: asOf,
      player_id: id!,
      payload: db().json({ nbaId: d.nbaId, team: d.team, perGame: darkoPerGame(d) } as never),
    }));
  if (rows.length) {
    await db()`
      insert into projection_snapshots ${db()(rows, "source", "as_of", "player_id", "payload")}
      on conflict do nothing
    `;
  }
  return { darko: asOf, matched: rows.length, of: darko.length };
}

async function storeProjections(
  g: ProGame,
  board: GameLine | undefined,
  lines: PropLine[],
  ctx: ProjectionContext,
  snapshot: Snapshot,
  now: Date,
) {
  const byPlayer = new Map<number, PropLine[]>();
  for (const l of lines) byPlayer.set(l.playerId, [...(byPlayer.get(l.playerId) ?? []), l]);
  const rows = [];
  // Scoring periods each player has played (the Dec 10 shadow test's own-history candidate).
  const playedBy = (id: number) => {
    const games = ctx.players.get(id)?.games;
    return games
      ? new Set(games.filter((x) => (x.line.MIN ?? 0) > 0).map((x) => x.scoringPeriodId))
      : null;
  };
  for (const p of ctx.players.values()) {
    if (p.proTeamId !== g.homeProTeamId && p.proTeamId !== g.awayProTeamId) continue;
    const base = perGameProjection(p, ctx.sp).fppg;
    if (base <= 0) continue;
    const home = p.proTeamId === g.homeProTeamId;
    const env = gameEnvironment(board, home);
    const matchup = matchupFactor(
      ctx.defense,
      home ? g.awayProTeamId : g.homeProTeamId,
      p.positions,
    );
    const props = byPlayer.get(p.id) ?? [];
    // Who's out of his team tonight (the context-aware projection), and his projection without it.
    const context = factorOn(p, ctx.sp);
    const model = base * env * matchup * context;
    const contextFree =
      (p.context ? perGameProjection({ ...p, context: undefined }, ctx.sp).fppg : base) *
      env *
      matchup;
    const shadow =
      ctx.shadow?.(p, home ? g.awayProTeamId : g.homeProTeamId, model - contextFree, playedBy) ??
      null;
    rows.push({
      game_id: g.gameId,
      player_id: p.id,
      snapshot,
      captured_at: now,
      tip: new Date(g.date),
      model_fppg: model,
      matchup_factor: matchup,
      context_factor: context,
      context_free_fppg: contextFree,
      vegas_fppg: vegasProjection(props, p.projection?.stats, base, ctx.scoring)?.fppg ?? null,
      espn_fppg: p.projection?.avg ?? null,
      prior_fppg: shadow?.prior
        ? perGameProjection(shadow.prior, ctx.sp).fppg *
          env *
          matchup *
          factorOn(shadow.prior, ctx.sp)
        : null,
      returns_fppg: shadow?.returns
        ? perGameProjection(shadow.returns, ctx.sp).fppg * env * matchup * context
        : null,
      opp_factor: shadow?.opp ?? null,
      // Dec 10 shadow test: minutes added before environment and defense, own history after.
      bench_fppg: shadow?.bench != null ? model + shadow.bench * env * matchup : null,
      bench_same_fppg: shadow?.benchSame != null ? model + shadow.benchSame * env * matchup : null,
      own_fppg: shadow?.own != null ? model + shadow.own : null,
    });
  }
  if (!rows.length) return;
  const cols = [
    "game_id",
    "player_id",
    "snapshot",
    "captured_at",
    "tip",
    "model_fppg",
    "matchup_factor",
    "context_factor",
    "context_free_fppg",
    "vegas_fppg",
    "espn_fppg",
    "prior_fppg",
    "returns_fppg",
    "opp_factor",
    "bench_fppg",
    "bench_same_fppg",
    "own_fppg",
  ] as const;
  await (snapshot === "close"
    ? db()`
        insert into pregame_projections ${db()(rows, ...cols)}
        on conflict (game_id, player_id, snapshot) do update set
          captured_at = excluded.captured_at, model_fppg = excluded.model_fppg,
          matchup_factor = excluded.matchup_factor, context_factor = excluded.context_factor,
          context_free_fppg = excluded.context_free_fppg, vegas_fppg = excluded.vegas_fppg,
          prior_fppg = excluded.prior_fppg, returns_fppg = excluded.returns_fppg,
          opp_factor = excluded.opp_factor, bench_fppg = excluded.bench_fppg,
          bench_same_fppg = excluded.bench_same_fppg, own_fppg = excluded.own_fppg
      `
    : db()`insert into pregame_projections ${db()(rows, ...cols)} on conflict do nothing`);
}

/**
 * Box scores of finished games: each line scored with the league's settings (bonuses
 * included), and who played or dressed and didn't (game_participation). A game ESPN doesn't
 * call final, or whose summary fails, is left for a later run.
 */
export async function recordResults(games: ProGame[], scoring: Record<string, number>) {
  let rows = 0;
  let recorded = 0;
  for (const g of games) {
    const summary = await fetchGameSummary(g.gameId).catch(() => null);
    if (summary?.header?.competitions?.[0]?.status?.type?.state !== "post") continue;
    const listed = parseParticipation(summary);
    if (!listed.length) continue;
    const lines = parseBoxScore(summary);
    if (lines.length)
      await db()`
        insert into game_results ${db()(
          lines.map((l) => ({
            game_id: g.gameId,
            player_id: l.playerId,
            team_id: l.teamId,
            line: db().json(l.line as never),
            fp: fantasyPoints(withDerived(l.line), scoring),
          })),
          "game_id",
          "player_id",
          "team_id",
          "line",
          "fp",
        )}
        on conflict do nothing
      `;
    await db()`
      insert into game_participation ${db()(
        listed.map((p) => ({
          game_id: g.gameId,
          player_id: p.playerId,
          team_id: p.teamId,
          played: p.played,
          starter: p.starter,
          minutes: p.minutes,
          reason: p.reason,
        })),
        "game_id",
        "player_id",
        "team_id",
        "played",
        "starter",
        "minutes",
        "reason",
      )}
      on conflict do nothing
    `;
    rows += lines.length;
    recorded++;
  }
  return { results: rows, gamesRecorded: recorded };
}

/**
 * Of these games, the ones not recorded yet (no participation rows: never fetched, or a failed
 * fetch), oldest first, at most `limit` of them. `left` counts what's still missing after.
 */
export async function recordFinished(
  games: ProGame[],
  scoring: Record<string, number>,
  limit = Infinity,
) {
  if (!games.length) return { results: 0, gamesRecorded: 0, left: 0 };
  const done = new Set(
    (
      await db()<{ game_id: string }[]>`
        select distinct game_id from game_participation
        where game_id in ${db()(games.map((g) => g.gameId))}
      `
    ).map((r) => Number(r.game_id)),
  );
  const todo = games.filter((g) => !done.has(g.gameId)).sort((a, b) => a.date - b.date);
  const r = await recordResults(todo.slice(0, limit), scoring);
  return { ...r, left: todo.length - r.gamesRecorded };
}
