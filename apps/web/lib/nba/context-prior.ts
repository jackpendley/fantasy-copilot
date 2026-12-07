import "server-only";
// Last season's games for the context model's shadow test (MODEL_CARD, Dec 7): each player's
// regular-season games of the season before, the last 10 for each team he played them for, from
// ESPN's game log (fetched once per player; a past season doesn't change). The team of each game
// comes from that season's schedule (All-Star and play-in games aren't in it, and are skipped).
// Stored gzipped in view_cache; the nightly context step reads it (lib/nba/context-run.ts).

import { fetchProSchedule, parseProSchedule } from "@fantasy-copilot/espn";
import { fantasyPoints, withDerived, type ScoringMap } from "@fantasy-copilot/fantasy-core";
import { fetchGameLog } from "@fantasy-copilot/nba-data";
import { pack, unpack } from "../gz";
import { readView, writeView } from "../view-cache";
import type { Appearance } from "./context";

const KEY = "context-prior";
/** Game logs fetched per nightly run (about 230 ms each, this many at a time). */
const PER_NIGHT = 300;
const BATCH = 6;
const LAST = 10;

interface Stored {
  /** The season the games are from (end year). */
  season: number;
  /** Per player id: his games ([] when he has none, so he isn't fetched again). */
  players: Record<string, Appearance[]>;
}

async function read(season: number): Promise<Stored> {
  const v = await readView<{ gz: string }>(KEY);
  const stored = v ? unpack<Stored>(v.value.gz) : null;
  return stored?.season === season ? stored : { season, players: {} };
}

/**
 * Fetch last season's games for the `ids` not stored yet (at most PER_NIGHT a run); `left`
 * counts those still to fetch. A failed fetch is retried the next night.
 */
export async function refreshPrior(ids: number[], season: number, scoring: ScoringMap) {
  const stored = await read(season - 1);
  const todo = [...new Set(ids)].filter((id) => !(String(id) in stored.players));
  if (!todo.length) return { fetched: 0, left: 0, players: Object.keys(stored.players).length };
  const t0 = performance.now();
  const teamOf = new Map<number, { home: number; away: number }>(
    parseProSchedule(await fetchProSchedule(season - 1)).map((g) => [
      g.gameId,
      { home: g.homeProTeamId, away: g.awayProTeamId },
    ]),
  );
  const batch = todo.slice(0, PER_NIGHT);
  let failed = 0;
  for (let i = 0; i < batch.length; i += BATCH)
    await Promise.all(
      batch.slice(i, i + BATCH).map(async (id) => {
        const log = await fetchGameLog(id, season - 1).catch(() => null);
        if (!log) return void failed++;
        const games = log
          .filter((g) => g.part === "regular" && (g.line.MIN ?? 0) > 0 && teamOf.has(g.gameId))
          .map((g) => {
            const t = teamOf.get(g.gameId)!;
            const team = String(g.home ? t.home : t.away);
            return {
              side: `${g.gameId}:${team}`,
              team,
              t: Date.parse(g.date),
              fp: fantasyPoints(withDerived(g.line), scoring),
              min: g.line.MIN ?? 0,
            };
          })
          .sort((a, b) => a.t - b.t);
        // The last 10 for each team (all a window can reach).
        const byTeam = new Map<string, Appearance[]>();
        for (const g of games) byTeam.set(g.team, [...(byTeam.get(g.team) ?? []), g]);
        stored.players[String(id)] = [...byTeam.values()]
          .flatMap((gs) => gs.slice(-LAST))
          .sort((a, b) => a.t - b.t);
      }),
    );
  await writeView(KEY, String(season - 1), { gz: pack(stored) }, performance.now() - t0);
  return {
    fetched: batch.length - failed,
    failed,
    left: todo.length - batch.length + failed,
    players: Object.keys(stored.players).length,
  };
}

/**
 * The stored games as the context's `prior` map, and whether every one of `ids` has been
 * fetched (the shadow context is computed only then).
 */
export async function storedPrior(ids: number[], season: number) {
  const stored = await read(season - 1);
  const complete = ids.every((id) => String(id) in stored.players);
  const prior = new Map(
    Object.entries(stored.players)
      .filter(([, gs]) => gs.length)
      .map(([id, gs]) => [Number(id), gs]),
  );
  return { prior, complete };
}
