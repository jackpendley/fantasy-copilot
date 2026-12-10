import "server-only";
// The projection shown under scores and used for today's lineups: our model mixed with DARKO
// where it projects the player (while DARKO's test passes, ADR-076), then the props blend for
// players with Vegas lines once that has passed its pre-registered test (lib/nba/accuracy.ts).
// Returns nothing while both weights are 0, so pages cost nothing extra.

import type { LeagueSettings, ProGame, RosterPlayer } from "@fantasy-copilot/espn";
import type { ScoreboardGame } from "@fantasy-copilot/nba-data";
import { bestProjection, blendSetting, darkoWeight } from "./accuracy";
import { darkoToday } from "./darko-today";
import { propsForGames } from "./market-data";
import { factorOn } from "./context-factor";
import { gameEnvironment, matchupFactor, perGameProjection, type DefenseTable } from "./projection";
import { vegasProjection } from "./vegas";

export async function bestPerGame(
  players: RosterPlayer[],
  data: {
    games: ProGame[];
    scoreboard: ScoreboardGame[];
    settings: LeagueSettings;
    defense?: DefenseTable | null;
  },
  sp: number,
): Promise<Map<number, number> | undefined> {
  const [weight, dWeight] = await Promise.all([
    blendSetting()
      .then((b) => b?.weight ?? 0)
      .catch(() => 0),
    darkoWeight().catch(() => 0),
  ]);
  if (weight <= 0 && dWeight <= 0) return undefined;
  const today = data.games.filter((g) => g.scoringPeriodId === sp);
  const [props, darko] = await Promise.all([
    weight > 0 ? propsForGames(today.map((g) => g.gameId)).catch(() => new Map()) : new Map(),
    dWeight > 0
      ? darkoToday(data.settings.scoring).catch(() => new Map<number, number>())
      : new Map<number, number>(),
  ]);
  const out = new Map<number, number>();
  for (const p of players) {
    const g = today.find((x) => x.homeProTeamId === p.proTeamId || x.awayProTeamId === p.proTeamId);
    if (!g) continue;
    const base = perGameProjection(p, sp).fppg;
    const home = g.homeProTeamId === p.proTeamId;
    const ours =
      base *
      gameEnvironment(
        data.scoreboard.find((s) => s.gameId === g.gameId),
        home,
      ) *
      matchupFactor(data.defense, home ? g.awayProTeamId : g.homeProTeamId, p.positions) *
      factorOn(p, sp);
    const vegas = vegasProjection(
      props.get(p.id) ?? [],
      p.projection?.stats,
      base,
      data.settings.scoring,
    );
    out.set(
      p.id,
      bestProjection(ours, vegas?.fppg ?? null, weight, darko.get(p.id) ?? null, dWeight),
    );
  }
  return out;
}
