// Page-load reports against a real Postgres (test/db/test-db.ts): stored only when the database
// is awake anyway, and once however often the browser offers them. The numbers are synthetic.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { testDatabaseUrl } from "./test-db";

const url = testDatabaseUrl();
if (url) process.env.DATABASE_URL = url;

const { db, dbUse } = await import("@/lib/db");
const { POST } = await import("@/app/api/vitals/route");
const { MAX_WAIT_MS } = await import("@/lib/vitals");

const offer = (reports: unknown[]) =>
  POST(
    new NextRequest("http://localhost/api/vitals", {
      method: "POST",
      body: JSON.stringify({ reports }),
    }),
  );
const report = (at: number) => ({
  route: "/nba/players/4066261",
  at,
  device: "app",
  metrics: [
    { name: "TTFB", value: 180, rating: "good" },
    { name: "LCP", value: 1250, rating: "good" },
  ],
});

describe.skipIf(!url)("page-load reports (Postgres)", () => {
  beforeEach(async () => {
    await db()`truncate web_vitals`;
  });
  afterAll(async () => {
    await db().end();
  });

  it("leaves them with the browser while the database may be asleep", async () => {
    dbUse.lastAt = Date.now() - 10 * 60_000;
    const res = await offer([report(Date.now() - 3600_000)]);
    expect(res.status).toBe(202);
    expect(await db()`select count(*)::int as n from web_vitals`).toEqual([{ n: 0 }]);
  });

  it("stores them soon after a query, once however often they're offered", async () => {
    const at = Date.now() - 3600_000;
    await db()`select 1`;
    expect((await offer([report(at)])).status).toBe(204);
    // The response was lost, say: the browser offers the same report again.
    expect((await offer([report(at), report(at + 5000)])).status).toBe(204);
    const rows = await db()`select route, device, metric, at from web_vitals order by at, metric`;
    expect(rows.map((r) => [r.route, r.device, r.metric, (r.at as Date).getTime() - at])).toEqual([
      ["/nba/players/[id]", "app", "LCP", 0],
      ["/nba/players/[id]", "app", "TTFB", 0],
      ["/nba/players/[id]", "app", "LCP", 5000],
      ["/nba/players/[id]", "app", "TTFB", 5000],
    ]);
  });

  it("stores a report that has waited a day even if the database may be asleep", async () => {
    dbUse.lastAt = 0;
    expect((await offer([report(Date.now() - MAX_WAIT_MS - 60_000)])).status).toBe(204);
  });
});
