// Protect a player or lift it (ADR-060): "Not for trade" or "Never drop"; or mark a ruled-out
// player out for the season (ADR-075). Changes only the app's numbers; nothing goes to ESPN.

import { after, NextResponse, type NextRequest } from "next/server";
import { forgetResponses } from "@/lib/fetch-memo";
import { refreshLogged } from "@/lib/nba/outlook-refresh";
import { setPref } from "@/lib/nba/prefs";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const playerId = Number(body?.playerId);
  const field = body?.field;
  const on = body?.on;
  if (
    !Number.isInteger(playerId) ||
    playerId <= 0 ||
    (field !== "noTrade" && field !== "noDrop" && field !== "outSeason") ||
    typeof on !== "boolean"
  ) {
    return NextResponse.json(
      {
        error:
          'playerId, field ("noTrade", "noDrop" or "outSeason") and on (true/false) are required',
      },
      { status: 400 },
    );
  }
  await setPref(playerId, field, on);
  forgetResponses();
  // The moves and trade ideas to check have changed: re-check them.
  after(() =>
    refreshLogged(
      field === "outSeason"
        ? "You marked a player out for the season"
        : "You changed your protected players",
    ),
  );
  return NextResponse.json({ ok: true });
}
