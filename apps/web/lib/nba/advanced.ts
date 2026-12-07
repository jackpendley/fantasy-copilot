import "server-only";
// Advanced numbers for the player card's season tab, from free public sources:
//  - ESPN's stats API: PER, true shooting, effective FG%, assist and turnover ratios, +/-.
//  - PBP Stats (api.pbpstats.com, free, no key; credited on the card): usage, shot quality,
//    and where his shots come from (rim, mid-range, corner and above-the-break threes) with
//    accuracy. The league-wide pull takes seconds, so the nightly job stores it (pbp_players)
//    and the card reads one row.
//  - DARKO (darko.app): its daily projection (minutes and per-100 box score), scored with
//    this league's settings.
// PBP Stats and DARKO use NBA.com ids, so players are matched by name (team breaks ties).

import { fantasyPoints, withDerived, type ScoringMap } from "@fantasy-copilot/fantasy-core";
import { darkoPerGame, parseDarko, readTimeout } from "@fantasy-copilot/nba-data";
import {
  PBP_FIELDS,
  distributions,
  playerMetrics,
  type Distributions,
  type PbpStats,
  type PlayerMetric,
} from "./pbp-metrics";
import { db, dbConfigured } from "@/lib/db";
import { readView, writeView } from "@/lib/view-cache";
import { nameKey } from "@/lib/name-key";

export { nameKey };
import { memoFetch } from "@/lib/fetch-memo";

const SLOW = memoFetch(6 * 3600_000);
// DARKO publishes once a day at no fixed time: look again hourly.
const HOURLY = memoFetch(3600_000);

/** The entry for this player: same name, preferring his team when two share it. */
function byName<T>(rows: T[], name: string, team: string, get: (r: T) => [string, string]) {
  const key = nameKey(name);
  const same = rows.filter((r) => nameKey(get(r)[0]) === key);
  return same.find((r) => get(r)[1].toUpperCase() === team.toUpperCase()) ?? same[0] ?? null;
}

/** "2026-27" for ESPN season 2027. */
const seasonLabel = (season: number) => `${season - 1}-${String(season).slice(2)}`;

export interface EspnAdvanced {
  games: number;
  minutes: number;
  per: number | null;
  tsPct: number | null;
  efgPct: number | null;
  astRatio: number | null;
  toRatio: number | null;
  plusMinus: number | null;
}

/** ESPN's season stats for one player (regular season), or null before his first game. */
export async function espnAdvanced(id: number, season: number): Promise<EspnAdvanced | null> {
  const url = `https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons/${season}/types/2/athletes/${id}/statistics`;
  const res = await SLOW(url, { signal: readTimeout() });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    splits?: { categories?: { stats: { name: string; value: number }[] }[] };
  };
  const stat = new Map(
    (data.splits?.categories ?? []).flatMap((c) => c.stats.map((s) => [s.name, s.value])),
  );
  const games = stat.get("gamesPlayed") ?? 0;
  if (!games) return null;
  // ESPN leaves stats it doesn't compute at 0; those show as missing.
  const val = (k: string) => (stat.get(k) ? stat.get(k)! : null);
  return {
    games,
    minutes: stat.get("avgMinutes") ?? 0,
    per: val("PER"),
    tsPct: val("trueShootingPct"),
    efgPct: val("effectiveFGPct"),
    astRatio: val("assistRatio"),
    toRatio: val("turnoverRatio"),
    plusMinus: stat.has("plusMinus") ? stat.get("plusMinus")! : null,
  };
}

export interface ShotZone {
  zone: string;
  /** Share of his shots from here, and how often they go in. */
  frequency: number;
  accuracy: number | null;
}

export interface PbpPlayer {
  nbaId: number;
  usage: number | null;
  tsPct: number | null;
  /** PBP Stats' expected eFG% of his shots (where they're taken from and how). */
  shotQuality: number | null;
  zones: ShotZone[];
  /** His advanced stats with league percentiles (null before the stats are stored). */
  metrics?: PlayerMetric[] | null;
}

type PbpRow = Record<string, string | number | null>;

/**
 * PBP Stats sends a whole season at once (2-3 MB, 3-10 s from a laptop, more at 4 AM). Only
 * the nightly and the card's background fill read it, so it gets longer than a page's 15 s
 * (every 4 AM read timed out at 15 s from Nov 18).
 */
const PBP_TIMEOUT_MS = 60_000;

async function pbpTotals(season: number): Promise<PbpRow[]> {
  const url = `https://api.pbpstats.com/get-totals/nba?Season=${seasonLabel(season)}&SeasonType=Regular%2BSeason&Type=Player`;
  const res = await SLOW(url, { signal: AbortSignal.timeout(PBP_TIMEOUT_MS) });
  if (!res.ok) return [];
  const data = (await res.json()) as { multi_row_table_data?: PbpRow[] };
  return data.multi_row_table_data ?? [];
}

const ZONES: [string, string][] = [
  ["At rim", "AtRim"],
  ["Short mid", "ShortMidRange"],
  ["Long mid", "LongMidRange"],
  ["Corner 3", "Corner3"],
  ["Above-break 3", "Arc3"],
];

function pbpRow(r: PbpRow): PbpPlayer & { name: string; team: string; stats: PbpStats } {
  const num = (k: string) => (typeof r[k] === "number" ? (r[k] as number) : null);
  const stats: PbpStats = {};
  for (const k of PBP_FIELDS) {
    const v = num(k);
    if (v != null) stats[k] = v;
  }
  return {
    stats,
    nbaId: Number(r.EntityId),
    name: String(r.Name ?? ""),
    team: String(r.TeamAbbreviation ?? ""),
    usage: num("Usage"),
    tsPct: num("TsPct"),
    shotQuality: num("ShotQualityAvg"),
    zones: ZONES.map(([zone, k]) => ({
      zone,
      frequency: num(`${k}Frequency`) ?? 0,
      accuracy: num(`${k}Accuracy`),
    })).filter((z) => z.frequency > 0),
  };
}

/** Nightly: store every player's PBP Stats season numbers. Returns players stored per season. */
export async function refreshPbpPlayers(seasons: number[]): Promise<Record<number, number>> {
  const out: Record<number, number> = {};
  for (const season of seasons) {
    // Past seasons are final: read once, then only this season (the first) each night.
    if (season !== seasons[0] && (await storedSeason(season))) continue;
    const rows = (await pbpTotals(season)).map(pbpRow).filter((r) => r.nbaId > 0);
    if (!rows.length) continue;
    await db().begin(async (sql) => {
      await sql`delete from pbp_players where season = ${season}`;
      for (let i = 0; i < rows.length; i += 200) {
        await sql`insert into pbp_players ${sql(
          rows.slice(i, i + 200).map((r) => ({
            season,
            nba_id: r.nbaId,
            name_key: nameKey(r.name),
            team: r.team,
            usage: r.usage,
            ts_pct: r.tsPct,
            shot_quality: r.shotQuality,
            zones: sql.json(r.zones as never),
            stats: sql.json(r.stats as never),
          })),
        )}`;
      }
    });
    out[season] = rows.length;
    // The league distributions the cards' percentiles use, stored small (Nov 16: computing them
    // read every player's stats per server instance, megabytes of database transfer).
    await storeDistributions(season, distributions(rows.map((r) => r.stats)));
  }
  return out;
}

async function storedSeason(season: number) {
  const [row] = await db()<{ n: number }[]>`
    select count(*)::int as n from pbp_players where season = ${season} and stats is not null
  `;
  return (row?.n ?? 0) > 0;
}

const distKey = (season: number) => `pbp-distributions-${season}`;

interface StoredDistributions {
  minGames: number;
  values: Record<string, number[]>;
}

async function storeDistributions(season: number, d: Distributions) {
  const value: StoredDistributions = { minGames: d.minGames, values: Object.fromEntries(d.values) };
  await writeView(distKey(season), String(season), value, 0);
}

let filling: Promise<unknown> | null = null;

/**
 * Before the first nightly run (or the first after the stats column was added): fill the table
 * once (in the background, one at a time).
 */
export async function ensurePbpPlayers(seasons: number[]) {
  if (!dbConfigured() || filling) return;
  if (await storedSeason(seasons[0]!)) return;
  filling = refreshPbpPlayers(seasons).finally(() => {
    filling = null;
  });
  await filling;
}

/** Each season's league distributions for the percentiles, kept 6 hours per server instance. */
const leagueCache = new Map<number, { at: number; dist: Promise<Distributions> }>();
function leagueDistributions(season: number) {
  const hit = leagueCache.get(season);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.dist;
  // Stored nightly; computed from every player's stats only until the first nightly run.
  const dist = readView<StoredDistributions>(distKey(season)).then(async (stored) => {
    if (stored)
      return {
        minGames: stored.value.minGames,
        values: new Map(Object.entries(stored.value.values)),
      };
    const rows = await db()<{ stats: PbpStats | null }[]>`
      select stats from pbp_players where season = ${season} and stats is not null
    `;
    const d = distributions(rows.map((r) => r.stats!));
    await storeDistributions(season, d).catch(() => {});
    return d;
  });
  leagueCache.set(season, { at: Date.now(), dist });
  dist.catch(() => leagueCache.delete(season));
  return dist;
}

/**
 * Usage rates (percent) from the stored PBP Stats seasons, for many players at once: keyed
 * `${season}|${nameKey(name)}` (a name shared by two players keeps the first; rare).
 */
export async function pbpUsages(names: string[], seasons: number[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!dbConfigured() || !names.length) return out;
  const rows = await db()<{ season: number; name_key: string; usage: number | null }[]>`
    select season, name_key, usage from pbp_players
    where season = any(${seasons}::int[]) and name_key = any(${names.map(nameKey)}::text[])
  `;
  for (const r of rows) {
    const k = `${r.season}|${r.name_key}`;
    if (r.usage != null && !out.has(k)) out.set(k, r.usage);
  }
  return out;
}

/** His stored PBP Stats season (team breaks a name tie); null if not stored. */
export async function pbpPlayer(name: string, team: string, season: number) {
  if (!dbConfigured()) return null;
  const rows = await db()<
    {
      nba_id: number;
      team: string;
      usage: number | null;
      ts_pct: number | null;
      shot_quality: number | null;
      zones: ShotZone[];
      stats: PbpStats | null;
    }[]
  >`
    select nba_id, team, usage, ts_pct, shot_quality, zones, stats from pbp_players
    where season = ${season} and name_key = ${nameKey(name)}
  `;
  const r = rows.find((x) => x.team.toUpperCase() === team.toUpperCase()) ?? rows[0];
  if (!r) return null;
  return {
    nbaId: r.nba_id,
    usage: r.usage,
    tsPct: r.ts_pct,
    shotQuality: r.shot_quality,
    zones: r.zones,
    metrics: r.stats
      ? playerMetrics(
          r.stats,
          await leagueDistributions(season).catch(() => ({ minGames: 1, values: new Map() })),
        )
      : null,
  } satisfies PbpPlayer;
}

export interface DarkoView {
  asOf: string | null;
  minutes: number;
  /** DARKO's projection, scored with this league's settings. */
  fppg: number;
}

export async function darkoView(name: string, team: string, scoring: ScoringMap) {
  const res = await HOURLY("https://www.darko.app/projections/__data.json", {
    signal: readTimeout(),
  });
  if (!res.ok) return null;
  const { asOf, players } = parseDarko(await res.json());
  const d = byName(players, name, team, (x) => [x.name, x.team]);
  if (!d) return null;
  return {
    asOf,
    minutes: d.minutes,
    fppg: fantasyPoints(withDerived(darkoPerGame(d)), scoring),
  } satisfies DarkoView;
}
