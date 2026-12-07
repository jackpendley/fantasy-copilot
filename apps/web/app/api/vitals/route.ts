// The browser's measurements of a page load (components/web-vitals.tsx), held per server
// instance and stored when the database is awake anyway (lib/vitals.ts, ADR-071).

import { NextResponse, type NextRequest } from "next/server";
import { db, dbConfigured, dbUse } from "@/lib/db";
import { MAX_HELD, parseVitals, storeNow, type Vital } from "@/lib/vitals";

export const dynamic = "force-dynamic";

const held: Vital[] = [];

export async function POST(request: NextRequest) {
  const vitals = parseVitals(await request.json().catch(() => null));
  if (!dbConfigured() || !vitals.length) return new NextResponse(null, { status: 204 });
  held.push(...vitals);
  if (held.length > MAX_HELD) held.splice(0, held.length - MAX_HELD);
  if (storeNow(Date.now(), dbUse.lastAt, held[0]!.at.getTime())) {
    const rows = held.splice(0);
    // Not stored: held again for the next report.
    await db()`insert into web_vitals ${db()(rows)}`.catch(() => held.unshift(...rows));
  }
  return new NextResponse(null, { status: 204 });
}
