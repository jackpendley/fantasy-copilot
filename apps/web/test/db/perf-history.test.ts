// Settings → Performance's usage history against a real Postgres (test/db/test-db.ts): a
// reading of Neon's usage is kept with the database's size. The usage numbers are synthetic.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./test-db";

const url = testDatabaseUrl();
if (url) process.env.DATABASE_URL = url;

const { db } = await import("@/lib/db");
const { recordUsageSample } = await import("@/lib/perf-history");

describe.skipIf(!url)("usage history (Postgres)", () => {
  beforeEach(async () => {
    await db()`truncate usage_samples`;
  });
  afterAll(async () => {
    await db().end();
  });

  it("keeps each reading once, with the database's size and largest tables", async () => {
    const at = new Date("2026-12-07T11:00:00Z");
    const u = {
      transferBytes: 0.29e9,
      cuHours: 12.2,
      activeHours: 44,
      periodStart: new Date("2026-12-01T00:00:00Z"),
      periodEnd: null,
    };
    await recordUsageSample(u, at);
    await recordUsageSample(u, at);
    const rows = await db()`select * from usage_samples`;
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    expect([r.cu_hours, Number(r.transfer_bytes), r.active_hours]).toEqual([12.2, 290_000_000, 44]);
    expect(Number(r.db_bytes)).toBeGreaterThan(0);
    expect((r.tables as { name: string }[]).length).toBeGreaterThan(0);
  });
});
