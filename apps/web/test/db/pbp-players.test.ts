// The nightly PBP Stats refresh against a real Postgres (test/db/test-db.ts): this season is
// read each night, a past season only until it's stored. PBP Stats is replaced by a synthetic
// one-player season; every row is synthetic.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "./test-db";

const url = testDatabaseUrl();
if (url) process.env.DATABASE_URL = url;

let read = 0;
const reads: string[] = [];
vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
  reads.push(new URL(String(input)).searchParams.get("Season")!);
  read++;
  return new Response(
    JSON.stringify({
      multi_row_table_data: [
        { EntityId: 1000 + read, Name: "Synthetic Player", TeamAbbreviation: "AAA", Usage: 20 },
      ],
    }),
  );
});

const { db } = await import("@/lib/db");
const { refreshPbpPlayers } = await import("@/lib/nba/advanced");

describe.skipIf(!url)("PBP Stats nightly refresh (Postgres)", () => {
  beforeEach(async () => {
    await db()`truncate pbp_players, view_cache`;
    reads.length = 0;
    vi.useRealTimers();
  });
  afterAll(async () => {
    await db().end();
  });

  it("reads last season once, then only this season each night", async () => {
    expect(await refreshPbpPlayers([2027, 2026])).toEqual({ 2027: 1, 2026: 1 });
    expect(reads).toEqual(["2026-27", "2025-26"]);

    reads.length = 0;
    // A later night (past memoFetch's 6 hours): this season again, last season not.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 7 * 3600_000);
    expect(await refreshPbpPlayers([2027, 2026])).toEqual({ 2027: 1 });
    expect(reads).toEqual(["2026-27"]);
    const seasons =
      await db()`select season, count(*)::int as n from pbp_players group by 1 order by 1`;
    expect(seasons.map((r) => ({ ...r }))).toEqual([
      { season: 2026, n: 1 },
      { season: 2027, n: 1 },
    ]);
  });
});
