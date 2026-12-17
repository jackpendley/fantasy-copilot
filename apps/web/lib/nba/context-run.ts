import "server-only";
// The nightly context step (lib/nba/context.ts, ADR-069): from this season's box scores
// (game_participation, game_results; ADR-068), who was out of every team-game, what each of a
// player's games loses at full strength, and each team's regulars with their shares. Stored
// gzipped in view_cache (one read per nightly run by each instance); pages and jobs attach it
// to players as they load the league (lib/nba/data.ts).

import type { ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import type { ScoringMap } from "@fantasy-copilot/fantasy-core";
import { dbConfigured, db } from "../db";
import { pack, unpack } from "../gz";
import { readSinceNightly } from "../nightly-fresh";
import { readView, viewStamp, writeView } from "../view-cache";
import {
  absencesByGame,
  benchCandidates,
  othersNow,
  outUntilFor,
  pastAdjustments,
  priorOnTeam,
  regularsNow,
  shadowCandidates,
  type Appearance,
  type ContextPayload,
} from "./context";
import { refreshPrior, storedPrior } from "./context-prior";
import { groupOf } from "./teammate-return";

const KEY = "context";
/**
 * The shadow test's context (MODEL_CARD, Dec 7): the same with last season's games in the
 * windows, stored once every needed player's are fetched. Logged beside the projection only.
 */
const SHADOW_KEY = "context-shadow";
/**
 * Whether players carry the context (pages, jobs, the simulations). The nightly computes it
 * either way, so the stored one can be checked before it's switched on: on only once the
 * re-run on the full shipped stack passes (MODEL_CARD, Nov 20; Jack, Nov 19).
 */
export const CONTEXT_ON = true;
/** No stored context yet: looked for again this often (the gameday run computes it if due). */
const EMPTY_TTL_MS = 10 * 60_000;
/** A gameday run computes the context when the stored one is older than this. */
const STALE_MS = 26 * 3600_000;

/**
 * Recorded games may lag the schedule by this share (a summary ESPN never serves); beyond it the
 * context waits for the nightly catch-up (lib/nba/market-data.ts).
 */
const MISSING_OK = 0.02;

type Logs = Map<number, (Appearance & { game: number; sp: number })[]>;

/**
 * This season's recorded games before `today` (scoring period), per player; null while too many
 * finished games aren't recorded yet.
 */
async function recordedLogs(games: ProGame[], today: number): Promise<Logs | null> {
  const past = games.filter((g) => g.scoringPeriodId < today);
  const byId = new Map(past.map((g) => [g.gameId, g]));
  const rows = past.length
    ? await db()<
        { game_id: string; player_id: number; team_id: number; fp: number; min: number }[]
      >`
        select p.game_id, p.player_id, p.team_id, r.fp, coalesce((r.line->>'MIN')::float, 0) as min
        from game_participation p join game_results r using (game_id, player_id)
        where p.played and p.game_id in ${db()(past.map((g) => g.gameId))}
      `
    : [];
  const recorded = new Set(rows.map((r) => Number(r.game_id)));
  if (past.filter((g) => !recorded.has(g.gameId)).length > MISSING_OK * past.length) return null;
  const logs: Logs = new Map();
  for (const r of rows) {
    const g = byId.get(Number(r.game_id))!;
    const list = logs.get(r.player_id) ?? [];
    list.push({
      side: `${g.gameId}:${r.team_id}`,
      team: String(r.team_id),
      t: g.date,
      fp: r.fp,
      min: r.min,
      game: g.gameId,
      sp: g.scoringPeriodId,
    });
    logs.set(r.player_id, list);
  }
  for (const list of logs.values()) list.sort((a, b) => a.t - b.t);
  return logs;
}

/**
 * The context from the recorded games: past games' factors, each team's regulars now, and (for
 * the card) its other players. With `prior` (the shadow test), windows reach into last season.
 */
function contextOf(
  logs: Logs,
  pool: RosterPlayer[],
  today: number,
  prior?: ReadonlyMap<number, readonly Appearance[]>,
): ContextPayload {
  const players = new Map(pool.map((p) => [p.id, p]));
  const group = (id: number) => {
    const p = players.get(id);
    return p ? groupOf(p) : null;
  };
  const sp = new Map([...logs.values()].flat().map((g) => [g.game, g.sp]));
  const adj: ContextPayload["adj"] = {};
  for (const [id, list] of pastAdjustments(logs, absencesByGame(logs, group, prior), group))
    adj[id] = list.map((a) => [a.game, sp.get(a.game)!, a.factor, a.fp, a.min]);
  const regulars: ContextPayload["regulars"] = {};
  const now = regularsNow(logs, group, Date.now(), prior);
  for (const [team, regs] of now)
    regulars[team] = regs.map((r) => ({ ...r, name: players.get(r.player)?.name ?? "" }));
  if (prior) return { asOf: today, adj, regulars };
  const others = Object.fromEntries(othersNow(logs, now, Date.now()));
  const played: ContextPayload["played"] = {};
  for (const [id, list] of logs)
    played[id] = [...new Set(list.filter((g) => g.min > 0).map((g) => g.sp))].sort((a, b) => a - b);
  return { asOf: today, adj, regulars, others, played };
}

/**
 * Recompute and store the context; returns counts for the job log. Then the shadow test's
 * (MODEL_CARD, Dec 7): with `fetchPrior` (the nightly), last season's games are fetched first for
 * players who don't have them yet; the shadow context is stored once every player has them.
 */
export async function refreshContext(
  games: ProGame[],
  pool: RosterPlayer[],
  today: number,
  shadow: { season: number; scoring: ScoringMap; fetchPrior: boolean },
) {
  const t0 = performance.now();
  const logs = await recordedLogs(games, today);
  if (!logs) return { waiting: "finished games not recorded yet" };
  const value = contextOf(logs, pool, today);
  await writeView(KEY, String(today), { gz: pack(value) }, performance.now() - t0);
  cached = null;
  return {
    players: Object.keys(value.adj).length,
    adjustedGames: Object.values(value.adj).reduce((a, l) => a + l.length, 0),
    teams: Object.keys(value.regulars).length,
    // Logged only: a failure here leaves the shipped context as stored.
    shadow: await refreshShadow(logs, pool, today, shadow).catch((e: Error) => ({
      error: e.message,
    })),
  };
}

async function refreshShadow(
  logs: Logs,
  pool: RosterPlayer[],
  today: number,
  shadow: { season: number; scoring: ScoringMap; fetchPrior: boolean },
) {
  const ids = [...new Set([...logs.keys(), ...pool.map((p) => p.id)])];
  const fetched = shadow.fetchPrior ? await refreshPrior(ids, shadow.season, shadow.scoring) : null;
  const { prior, complete } = await storedPrior(ids, shadow.season);
  // Once it has started, a player new to the pool waits a night for his games.
  if (!complete && !(await viewStamp(SHADOW_KEY))) return { ...fetched, complete };
  const t0 = performance.now();
  // His team now: ESPN's roster (0 is a free agent), else his latest game this season.
  const teamNow = new Map(pool.map((p) => [p.id, p.proTeamId ? String(p.proTeamId) : null]));
  const own = priorOnTeam(prior, (id) =>
    teamNow.has(id) ? teamNow.get(id) : logs.get(id)?.at(-1)?.team,
  );
  const value = contextOf(logs, pool, today, own);
  await writeView(SHADOW_KEY, String(today), { gz: pack(value) }, performance.now() - t0);
  return { ...fetched, complete, regulars: Object.values(value.regulars).flat().length };
}

/**
 * The shadow test's stored context (null before every player's last season is fetched), read by
 * the pregame snapshot once a day.
 */
export async function storedShadow(): Promise<ContextPayload | null> {
  if (!dbConfigured()) return null;
  const v = await readView<{ gz: string }>(SHADOW_KEY).catch(() => null);
  return v ? unpack<ContextPayload>(v.value.gz) : null;
}

let cached: { at: number; value: Promise<ContextPayload | null>; empty?: boolean } | null = null;

/** The stored context (null without a database, or before the first run). */
export function storedContext(): Promise<ContextPayload | null> {
  if (!CONTEXT_ON || !dbConfigured()) return Promise.resolve(null);
  if (
    cached &&
    (cached.empty ? Date.now() - cached.at < EMPTY_TTL_MS : readSinceNightly(cached.at))
  )
    return cached.value;
  const entry: NonNullable<typeof cached> = { at: Date.now(), value: Promise.resolve(null) };
  entry.value = readView<{ gz: string }>(KEY)
    .then((v) => (v ? unpack<ContextPayload>(v.value.gz) : null))
    .catch(() => null)
    .then((value) => ((entry.empty = !value), value));
  cached = entry;
  return entry.value;
}

/**
 * The shadow tests' candidates for the pregame log (MODEL_CARD, Dec 7 and Dec 10), with
 * statuses as the shipped context reads them; undefined without a stored context. `boost` is
 * tonight's context boost in FP. The Dec 10 candidates read each player's games from the
 * recorded box scores before today (`games`: the schedule), not ESPN's roster entries, which
 * don't carry his season's games (nothing was logged Dec 10-17).
 */
export async function shadowFor(input: Parameters<typeof outUntilFor>[1] & { games: ProGame[] }) {
  const [shipped, shadow, logs] = await Promise.all([
    storedContext(),
    storedShadow(),
    recordedLogs(input.games, input.today).catch(() => null),
  ]);
  if (!shipped) return undefined;
  const outShipped = outUntilFor(shipped, input);
  const outShadow = shadow ? outUntilFor(shadow, input) : () => null;
  const gamesOf = (id: number) =>
    (logs?.get(id) ?? []).map((g) => ({
      gameId: g.game,
      scoringPeriodId: g.sp,
      points: g.fp,
      line: { MIN: g.min },
    }));
  const playedBy = (id: number) =>
    logs?.has(id)
      ? new Set(
          logs
            .get(id)!
            .filter((g) => g.min > 0)
            .map((g) => g.sp),
        )
      : null;
  return (p: RosterPlayer, opponent: number, boost: number) => ({
    ...shadowCandidates(p, {
      shipped,
      outShipped,
      shadow,
      outShadow,
      opponent,
      today: input.today,
    }),
    ...benchCandidates(
      { ...p, games: gamesOf(p.id) },
      { shipped, outShipped, today: input.today, playedBy, boost },
    ),
  });
}

/** The day this instance last checked whether the stored context is due (one look a day). */
let dueChecked: string | null = null;

/** Whether the stored context is missing or over a day old (looked at once per instance a day). */
export async function contextDue(ymd: string): Promise<boolean> {
  if (!dbConfigured() || dueChecked === ymd) return false;
  dueChecked = ymd;
  const stamp = await viewStamp(KEY);
  return !stamp || Date.now() - stamp.computedAt.getTime() > STALE_MS;
}
