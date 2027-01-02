import "server-only";
// Live loaders. Pages read ESPN and the NBA feeds directly (a handful of parallel requests,
// ~100-300 ms each), so the app works as soon as the ESPN cookies are set. The database
// comes in with history-dependent features (alerts, news latency, ML). Responses are reused
// for a few seconds (memoFetch) so moving between pages doesn't repeat them; ESPN writes
// clear them.

import {
  fetchLeague,
  fetchProSchedule,
  freeAgentFilter,
  parseDraftPicks,
  parseFreeAgents,
  parseLiveRosters,
  parseMatchups,
  parsePlayerPool,
  parseProSchedule,
  parseSettings,
  parseTeams,
  playerIdsFilter,
  type ProGame,
  type RosterPlayer,
} from "@fantasy-copilot/espn";
import {
  fetchDailyLineups,
  fetchInjuries,
  fetchScoreboard,
  type InjuryReport,
  fetchGameSummary,
  parseOnCourt,
} from "@fantasy-copilot/nba-data";
import { readFile } from "node:fs/promises";
import { espnConfig } from "../env";
import { memoAsync, memoFetch } from "../fetch-memo";
import { leagueTeamTotal } from "./league-total";
import { LAST_SCORING_PERIOD, dateForScoringPeriod } from "./calendar";
import { defenseTable } from "./defense-table";
import { withTeammateReturns } from "./teammate-return";
import { teammateReturnEffects } from "./teammate-return-run";
import { outUntilFor, withContext } from "./context";
import { storedContext } from "./context-run";
import { storedRank } from "./stored-rank";
import { officialOut } from "./official-report";
import { withJacksCalls } from "./availability";
import { loadPrefs } from "./prefs";
import { withReturnRamps } from "./return-ramp";

/** How long each read is reused: rosters and matchups, live scores, slower feeds. */
const LEAGUE_FETCH = memoFetch(20_000);
const LIVE_FETCH = memoFetch(15_000);
const FEED_FETCH = memoFetch(60_000);
const LINEUPS_FETCH = memoFetch(5 * 60_000);
// Live game summaries (who's on the court): a little longer than the page's refresh.
const SUMMARY_FETCH = memoFetch(20_000);
// A finished day's fantasy points don't change: keep them for hours.
const SETTLED_FETCH = memoFetch(6 * 3600_000);

// The NBA schedule is ~400 KB and changes rarely: keep it in memory for 6 hours.
let scheduleCache: { at: number; games: ProGame[] } | null = null;
export async function nbaSchedule(season: number): Promise<ProGame[]> {
  if (scheduleCache && Date.now() - scheduleCache.at < 6 * 3600_000) return scheduleCache.games;
  const games = parseProSchedule(await fetchProSchedule(season));
  scheduleCache = { at: Date.now(), games };
  return games;
}

/**
 * Injuries never block a page: an outage just means no injury notes. Jack's out-for-the-season
 * calls ride along (ADR-075); ESPN's fields stay as ESPN sent them.
 */
async function safeInjuries(): Promise<{
  list: (InjuryReport & { outSeason?: boolean })[];
  error: string | null;
}> {
  try {
    const [list, prefs] = await Promise.all([
      fetchInjuries(FEED_FETCH),
      loadPrefs().catch(() => null),
    ]);
    return { list: withJacksCalls(list, prefs?.outSeason ?? new Set()), error: null };
  } catch (e) {
    return { list: [], error: (e as Error).message };
  }
}

/** ESPN's injury feed with Jack's calls (empty when the feed is down). */
export async function loadInjuries() {
  return (await safeInjuries()).list;
}

const LEAGUE_VIEWS = ["mSettings", "mRoster", "mTeam", "mMatchupScore"];

/**
 * Development override: ESPN_LEAGUE_FILE points at a saved league JSON (the same views),
 * so pages can be checked without ESPN cookies. Never set in production.
 */
async function leagueJson(scoringPeriodId: number): Promise<{ raw: unknown; teamId: number }> {
  const file = process.env.ESPN_LEAGUE_FILE;
  if (file) {
    return {
      raw: JSON.parse(await readFile(file, "utf8")),
      teamId: Number(process.env.ESPN_TEAM_ID),
    };
  }
  const cfg = espnConfig();
  const raw = await fetchLeague(cfg, LEAGUE_VIEWS, { scoringPeriodId, fetchImpl: LEAGUE_FETCH });
  return { raw, teamId: cfg.teamId };
}

/** The league's season (configured, so it's known before ESPN answers). */
const leagueSeason = () =>
  process.env.ESPN_LEAGUE_FILE ? Number(process.env.ESPN_SEASON || 2027) : espnConfig().season;

/**
 * Every team's roster for tomorrow, as ESPN has it. A move made after today's roster lock (the
 * first tip) only shows up here. Null on the last day and in ESPN_LEAGUE_FILE dev mode.
 */
async function rostersAhead(scoringPeriodId: number): Promise<Map<number, RosterPlayer[]> | null> {
  if (process.env.ESPN_LEAGUE_FILE || scoringPeriodId >= LAST_SCORING_PERIOD) return null;
  const raw = await fetchLeague(espnConfig(), ["mRoster"], {
    scoringPeriodId: scoringPeriodId + 1,
    fetchImpl: LEAGUE_FETCH,
  });
  return new Map(parseTeams(raw).map((t) => [t.id, t.roster]));
}

/**
 * The league for a day, parsed once per 15 seconds per server instance (as long as the live
 * scoreboard is remembered): pages, cards and jobs share it instead of re-parsing.
 */
export const loadLeague = memoAsync(
  15_000,
  (sp: number, ymd: string) => `${sp}|${ymd}`,
  readLeague,
);

async function readLeague(scoringPeriodId: number, ymd: string) {
  const yyyymmdd = ymd.replace(/-/g, "");
  // The feeds and stored values don't depend on ESPN's league, so they're read while it loads
  // (one round trip shorter). Awaited after it, so a failed league read still reports first.
  const feeds = Promise.all([
    nbaSchedule(leagueSeason()),
    fetchScoreboard(yyyymmdd, LIVE_FETCH).catch(() => []),
    safeInjuries(),
    // Published on game days only; any failure just means no lineup info yet.
    fetchDailyLineups(yyyymmdd, LINEUPS_FETCH).catch(() => null),
    defenseTable().catch(() => null),
    leagueTeamTotal(ymd).catch(() => null),
    teammateReturnEffects(),
    storedContext(),
    storedRank(Number(process.env.ESPN_TEAM_ID)),
  ]);
  feeds.catch(() => {});
  const [{ raw, teamId }, ahead] = await Promise.all([
    leagueJson(scoringPeriodId),
    rostersAhead(scoringPeriodId),
  ]);
  const [games, board, injuries, lineups, defense, leagueTotal, returns, context, rank] =
    await feeds;
  // Each game's line carries this season's league-average team total (the projection's
  // game-environment factor divides by it).
  const scoreboard = board.map((g) => ({ ...g, leagueTotal }));
  const settings = parseSettings(raw);
  const parsed = parseTeams(raw);
  const everyone = [...parsed.flatMap((t) => t.roster), ...[...(ahead?.values() ?? [])].flat()];
  // A fill-in's projection drops once the regular he replaced returns (ADR-064, off), and the
  // context-aware projection: who's out of his team and until when (ADR-069).
  const outUntil =
    context &&
    outUntilFor(context, {
      injuries: injuries.list,
      lineups,
      officialOut: officialOut(ymd),
      players: everyone,
      today: scoringPeriodId,
    });
  const attach = (roster: RosterPlayer[]) =>
    withReturnRamps(
      withContext(
        withTeammateReturns(roster, returns, injuries.list, scoringPeriodId, everyone),
        context,
        outUntil ?? (() => null),
        scoringPeriodId,
        injuries.list,
      ),
      games,
      injuries.list,
      scoringPeriodId,
      context?.played,
    );
  const teams = parsed.map((t) => ({ ...t, roster: attach(t.roster) }));
  const me = teams.find((t) => t.id === teamId);
  if (!me) throw new Error(`team ${teamId} not found in the league`);
  const teamsAhead = teams.map((t) => {
    const next = ahead?.get(t.id);
    return next ? { ...t, roster: attach(next) } : t;
  });
  return {
    settings,
    /** Today's rosters: who scores today. */
    teams,
    me,
    /** Tomorrow's rosters (moves made after today's lock): who scores from tomorrow on. */
    ahead: { teams: teamsAhead, me: teamsAhead.find((t) => t.id === teamId)! },
    matchups: parseMatchups(raw),
    games,
    scoreboard,
    injuries: injuries.list,
    lineups,
    /** Opponent defense by position (null before the first nightly run). */
    defense,
    /** What each week counts for Jack's IL cuts (ADR-083). */
    rank,
    warnings: injuries.error ? [`Injury feed unavailable: ${injuries.error}`] : [],
  };
}

/**
 * Who's on the court in games under way (ESPN summaries, kept 20 s): player id → on the court.
 * A game whose summary can't be read is left out (the board shows no indicator).
 */
export async function loadOnCourt(gameIds: number[]): Promise<Map<number, boolean>> {
  const out = new Map<number, boolean>();
  const all = await Promise.all(
    gameIds.map((id) =>
      fetchGameSummary(id, SUMMARY_FETCH)
        .then(parseOnCourt)
        .catch(() => null),
    ),
  );
  for (const m of all) if (m) for (const [id, on] of m) out.set(id, on);
  return out;
}

/** Free agents and waiver players, most-owned first (empty in ESPN_LEAGUE_FILE dev mode). */
export const loadFreeAgents = memoAsync(
  60_000,
  (sp: number, limit = 250) => `${sp}|${limit}`,
  readFreeAgents,
);

async function readFreeAgents(scoringPeriodId: number, limit = 250) {
  if (process.env.ESPN_LEAGUE_FILE) return [];
  const cfg = espnConfig();
  const raw = await fetchLeague(cfg, ["kona_player_info"], {
    filter: freeAgentFilter(limit),
    scoringPeriodId,
    fetchImpl: FEED_FETCH,
  });
  const [returns, injuries, context] = await Promise.all([
    teammateReturnEffects(),
    safeInjuries(),
    storedContext(),
  ]);
  const free = parseFreeAgents(raw, cfg.season);
  const games = await nbaSchedule(leagueSeason()).catch(() => []);
  const withRamps = (players: RosterPlayer[]) =>
    withReturnRamps(players, games, injuries.list, scoringPeriodId, context?.played);
  if (!returns.length && !context) {
    const ramped = withRamps(free.map((f) => f.player));
    return free.map((f, i) => ({ ...f, player: ramped[i]! }));
  }
  const fixed = withRamps(
    await withContextFor(
      withTeammateReturns(
        free.map((f) => f.player),
        returns,
        injuries.list,
        scoringPeriodId,
      ),
      context,
      injuries.list,
      scoringPeriodId,
    ),
  );
  return free.map((f, i) => ({ ...f, player: fixed[i]! }));
}

/** Players by id, wherever they are now (e.g. dropped since a past day); empty in dev mode. */
export async function loadPlayersById(ids: number[], scoringPeriodId: number) {
  if (process.env.ESPN_LEAGUE_FILE || !ids.length) return new Map<number, RosterPlayer>();
  const cfg = espnConfig();
  const raw = await fetchLeague(cfg, ["kona_player_info"], {
    filter: playerIdsFilter(ids),
    scoringPeriodId,
    fetchImpl: FEED_FETCH,
  });
  const [injuries, context] = await Promise.all([safeInjuries(), storedContext()]);
  const players = await withContextFor(
    parsePlayerPool(raw, cfg.season),
    context,
    injuries.list,
    scoringPeriodId,
  );
  return new Map(players.map((p) => [p.id, p]));
}

/** The context-aware projection for players loaded outside the league (the same sources). */
async function withContextFor<T extends RosterPlayer>(
  players: T[],
  context: Awaited<ReturnType<typeof storedContext>>,
  injuries: Awaited<ReturnType<typeof safeInjuries>>["list"],
  today: number,
): Promise<T[]> {
  if (!context) return players;
  const ymd = dateForScoringPeriod(today);
  const lineups = await fetchDailyLineups(ymd.replace(/-/g, ""), LINEUPS_FETCH).catch(() => null);
  const outUntil = outUntilFor(context, {
    injuries,
    lineups,
    officialOut: officialOut(ymd),
    players,
    today,
  });
  return withContext(players, context, outUntil, today, injuries);
}

/**
 * A day's fantasy points per player for every team in this matchup period (live during games).
 * `settled`: a day already over, whose points can be kept longer.
 */
export async function loadLiveRosters(
  scoringPeriodId: number,
  matchupPeriod: number,
  settled = false,
) {
  if (process.env.ESPN_LEAGUE_FILE) return new Map<number, never[]>();
  const cfg = espnConfig();
  const raw = await fetchLeague(cfg, ["mMatchupScore", "mBoxscore"], {
    filter: { schedule: { filterMatchupPeriodIds: { value: [matchupPeriod] } } },
    scoringPeriodId,
    fetchImpl: settled ? SETTLED_FETCH : LIVE_FETCH,
  });
  return parseLiveRosters(raw, matchupPeriod);
}

/** A past day's NBA scoreboard, for its final scores (settled, so kept for hours). */
export async function loadFinalScoreboard(scoringPeriodId: number) {
  const yyyymmdd = dateForScoringPeriod(scoringPeriodId).replace(/-/g, "");
  return fetchScoreboard(yyyymmdd, SETTLED_FETCH).catch(() => []);
}

// The draft doesn't change: keep it for the life of the server instance.
let draftCache: Map<number, number> | null = null;

/** Overall pick per drafted player in this league (empty in ESPN_LEAGUE_FILE dev mode). */
export async function loadDraftPicks(): Promise<Map<number, number>> {
  if (process.env.ESPN_LEAGUE_FILE) return new Map();
  if (draftCache) return draftCache;
  draftCache = parseDraftPicks(await fetchLeague(espnConfig(), ["mDraftDetail"]));
  return draftCache;
}
