// The browser's measurements of page loads (components/web-vitals.tsx), stored when the
// database is awake anyway (lib/vitals.ts, ADR-071). 204: stored (the browser forgets them);
// 202: not now (the browser keeps them for its next visit).

import { NextResponse, type NextRequest } from "next/server";
import { db, dbConfigured, dbUse } from "@/lib/db";
import { parseVitals, storeNow } from "@/lib/vitals";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const vitals = parseVitals(await request.json().catch(() => null));
  if (!dbConfigured() || !vitals.length) return new NextResponse(null, { status: 204 });
  const oldest = Math.min(...vitals.map((v) => v.at.getTime()));
  if (!storeNow(Date.now(), dbUse.lastAt, oldest)) return new NextResponse(null, { status: 202 });
  const stored = await db()`
    insert into web_vitals ${db()(vitals)} on conflict (at, route, metric) do nothing
  `.then(
    () => true,
    () => false,
  );
  return new NextResponse(null, { status: stored ? 204 : 202 });
}
