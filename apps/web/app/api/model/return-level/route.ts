// Test 5b's reported comparison with ESPN on 2026-27's saved projections (MODEL_CARD), run where
// the database is: read-only, aggregates only, behind the app's login.

import { returnLevelLive } from "@/lib/nba/return-level-live";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET() {
  const lines: string[] = [];
  await returnLevelLive((line) => lines.push(line));
  return new Response(lines.join("\n") + "\n", {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
