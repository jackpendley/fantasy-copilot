// Test 5a, Part L (MODEL_CARD 2026-12-11), run where the database is: read-only, aggregates only,
// behind the app's login. GET returns the result as plain-text Markdown tables.

import { absenceLengthLive } from "@/lib/nba/absence-length-live";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET() {
  const lines: string[] = [];
  await absenceLengthLive((line) => lines.push(line));
  return new Response(lines.join("\n") + "\n", {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
