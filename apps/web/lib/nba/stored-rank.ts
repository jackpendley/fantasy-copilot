import "server-only";
// How much each playoff week counts for Jack (ADR-081, ADR-083), from the latest outlook. Every
// league load carries it, so each page cuts the same player for an IL return. Read once after
// each nightly run per instance: it moves in steps of 5% and rarely changes, and a timer would
// keep Neon awake (lib/nightly-fresh.ts).

import { db, dbConfigured } from "@/lib/db";
import { readSinceNightly } from "@/lib/nightly-fresh";
import { tradeRank, type RankWeights } from "./trade";

let cached: { at: number; value: Promise<RankWeights | undefined> } | null = null;

/** Undefined (every playoff week double) without a database, an outlook, or nearly sure playoffs. */
export function storedRank(teamId: number): Promise<RankWeights | undefined> {
  if (!dbConfigured()) return Promise.resolve(undefined);
  if (cached && readSinceNightly(cached.at)) return cached.value;
  const entry = { at: Date.now(), value: read(teamId) };
  // A failed read is tried again at the next load.
  entry.value = entry.value.catch(() => {
    if (cached === entry) cached = null;
    return undefined;
  });
  cached = entry;
  return entry.value;
}

async function read(teamId: number) {
  const [row] = await db()<{ t: { bye?: number; playoffs: number } | null }[]>`
    select (select r from jsonb_array_elements(results) r
            where (r->>'teamId')::int = ${teamId}) as t
    from outlook_runs where status = 'final' order by run_at desc limit 1
  `;
  return tradeRank(row?.t);
}
