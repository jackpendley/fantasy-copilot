import "server-only";
// DARKO's projection per player for today's games (ADR-076): its latest daily run, saved by the
// morning job (`projection_snapshots`, source 'darko') and dated within 2 days, scored with the
// league's settings, as its test scored it (lib/nba/accuracy.ts). DARKO publishes once a day,
// so each server instance reads it at most once an hour.

import { fantasyPoints, withDerived, type ScoringMap } from "@fantasy-copilot/fantasy-core";
import { db, dbConfigured } from "@/lib/db";
import { etDate } from "./calendar";

const CACHE_MS = 60 * 60_000;
let cached: { at: number; day: string; lines: Map<number, Record<string, number>> } | null = null;

/** Fantasy points per game by ESPN player id; empty when nothing recent was saved. */
export async function darkoToday(scoring: ScoringMap): Promise<Map<number, number>> {
  if (!dbConfigured()) return new Map();
  const day = etDate();
  if (!cached || cached.day !== day || Date.now() - cached.at > CACHE_MS) {
    const rows = await db()<{ player_id: number; line: Record<string, number> | null }[]>`
      select distinct on (player_id) player_id, payload->'perGame' as line
      from projection_snapshots
      where source = 'darko' and as_of >= ${day}::date - 2
      order by player_id, as_of desc
    `;
    cached = {
      at: Date.now(),
      day,
      lines: new Map(rows.filter((r) => r.line).map((r) => [r.player_id, r.line!])),
    };
  }
  return new Map(
    [...cached.lines].map(([id, line]) => [id, fantasyPoints(withDerived(line), scoring)]),
  );
}
