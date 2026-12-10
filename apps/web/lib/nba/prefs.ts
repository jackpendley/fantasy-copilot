import "server-only";
// Jack's protected players (ADR-060): "Not for trade" keeps a player out of every trade idea
// Jack would give; "Never drop" keeps him out of every drop the app suggests (Moves, the
// simulations, and the cuts a trade would make).

import { db, dbConfigured } from "@/lib/db";

export interface PlayerPrefs {
  noTrade: Set<number>;
  noDrop: Set<number>;
  /** Jack's call: out for the season while ESPN lists him out (ADR-075). */
  outSeason: Set<number>;
}

export type PrefField = "noTrade" | "noDrop" | "outSeason";
const COLUMN: Record<PrefField, string> = {
  noTrade: "no_trade",
  noDrop: "no_drop",
  outSeason: "out_season",
};

export async function loadPrefs(): Promise<PlayerPrefs> {
  const prefs: PlayerPrefs = { noTrade: new Set(), noDrop: new Set(), outSeason: new Set() };
  if (!dbConfigured()) return prefs;
  const rows = await db()<
    { player_id: number; no_trade: boolean; no_drop: boolean; out_season: boolean }[]
  >`
    select player_id, no_trade, no_drop, out_season from player_prefs
    where no_trade or no_drop or out_season
  `;
  for (const r of rows) {
    if (r.no_trade) prefs.noTrade.add(r.player_id);
    if (r.no_drop) prefs.noDrop.add(r.player_id);
    if (r.out_season) prefs.outSeason.add(r.player_id);
  }
  return prefs;
}

export async function setPref(playerId: number, field: PrefField, on: boolean) {
  const row = { player_id: playerId, no_trade: false, no_drop: false, out_season: false };
  const column = COLUMN[field];
  (row as Record<string, unknown>)[column] = on;
  await db()`
    insert into player_prefs ${db()(row)}
    on conflict (player_id) do update set ${db()(column)} = ${on}, updated_at = now()
  `;
}
