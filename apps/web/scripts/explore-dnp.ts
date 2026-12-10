// Exploration (MODEL_CARD, Dec 10, not a test): how often a player who dresses doesn't play (a
// DNP), and whether a regular's absence changes that. Our projections are fantasy points when he
// plays, so a DNP risk they don't carry overstates his expected points, and an absence that cuts
// it is a gain the game logs can't show (they list only games played). Box scores list everyone
// who dressed. Seasons 2010-11 to 2012-13 of the box-score cache, never used for this question.
// Read-only; league scoring from the anonymized fixture.
//
//   node --conditions=react-server --import tsx scripts/explore-dnp.ts

import { readFileSync } from "node:fs";
import { parseSettings } from "@fantasy-copilot/espn";
import { fantasyPoints, withDerived } from "@fantasy-copilot/fantasy-core";
import { mean } from "./teammate-context";

const BOXES = new URL("../data/local/backtest-boxscores/", import.meta.url);
const SEASONS = [2011, 2012, 2013];
/** A key teammate: 24+ minutes a game over his last 10 played, for this team in its last 3 games. */
const KEY_MIN = 24;
const BUCKETS = [0, 10, 15, 20, 25, 30, Infinity];

interface Box {
  gameId: number;
  date: string;
  sides: {
    team: string;
    players: { id: number; pos: string; line: Record<string, number> }[];
  }[];
}

interface Obs {
  /** His minutes a game over his last 10 games played (what the projection uses). */
  min: number;
  /** His share of his last 10 dressed games he didn't play. */
  dnp10: number;
  dnp: boolean;
  fp: number;
  /** His FP per game over his last 10 played. */
  fpPlayed: number;
  keyOut: boolean;
}

function main() {
  const scoring = parseSettings(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/espn/test/fixtures/league.json", import.meta.url),
        "utf8",
      ),
    ),
  ).scoring;
  const obs: Obs[] = [];
  for (const season of SEASONS) {
    const ids: number[] = JSON.parse(readFileSync(new URL(`games-${season}.json`, BOXES), "utf8"));
    const boxes = ids
      .map((id) => JSON.parse(readFileSync(new URL(`box/${id}.json`, BOXES), "utf8")) as Box)
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    // Per player: his dressed games (minutes, fp); per team: who dressed in each game.
    const hist = new Map<number, { min: number; fp: number }[]>();
    const teamGames = new Map<string, Set<number>[]>();
    for (const b of boxes) {
      for (const side of b.sides) {
        const games = teamGames.get(side.team) ?? [];
        const dressed = new Set(side.players.map((p) => p.id));
        // Key teammates out tonight: played for this team in its last 3 games, 24+ minutes over
        // their last 10 played, and not playing tonight (not listed, or a DNP).
        const recent = new Set(games.slice(-3).flatMap((g) => [...g]));
        const playing = new Set(side.players.filter((p) => (p.line.MIN ?? 0) > 0).map((p) => p.id));
        const keysOut = new Set<number>();
        for (const id of recent) {
          if (playing.has(id)) continue;
          const played = (hist.get(id) ?? []).filter((g) => g.min > 0).slice(-10);
          if (played.length >= 5 && mean(played.map((g) => g.min)) >= KEY_MIN) keysOut.add(id);
        }
        for (const p of side.players) {
          // A key teammate out other than himself.
          const keyOut = [...keysOut].some((id) => id !== p.id);
          const h = hist.get(p.id) ?? [];
          const played = h.filter((g) => g.min > 0).slice(-10);
          if (played.length >= 5) {
            const last = h.slice(-10);
            const min = p.line.MIN ?? 0;
            obs.push({
              min: mean(played.map((g) => g.min)),
              dnp10: last.filter((g) => g.min === 0).length / last.length,
              dnp: min === 0,
              fp: min > 0 ? fantasyPoints(withDerived(p.line), scoring) : 0,
              fpPlayed: mean(played.map((g) => g.fp)),
              keyOut,
            });
          }
          h.push({
            min: p.line.MIN ?? 0,
            fp: (p.line.MIN ?? 0) > 0 ? fantasyPoints(withDerived(p.line), scoring) : 0,
          });
          hist.set(p.id, h);
        }
        games.push(dressed);
        teamGames.set(side.team, games);
      }
    }
  }

  console.log(
    `${obs.length} dressed player-games (players with 5+ games played), ${SEASONS.join(", ")}`,
  );
  console.log(
    "\nminutes   n        DNP rate  (key teammate out / not)   FP lost to DNPs (% of his FP when playing)",
  );
  for (let b = 0; b < BUCKETS.length - 1; b++) {
    const rs = obs.filter((o) => o.min >= BUCKETS[b]! && o.min < BUCKETS[b + 1]!);
    const rate = (xs: Obs[]) => (xs.length ? xs.filter((o) => o.dnp).length / xs.length : NaN);
    const out = rs.filter((o) => o.keyOut);
    const not = rs.filter((o) => !o.keyOut);
    console.log(
      [
        `${BUCKETS[b]}–${BUCKETS[b + 1] === Infinity ? "" : BUCKETS[b + 1]}`.padEnd(9),
        String(rs.length).padEnd(8),
        `${(100 * rate(rs)).toFixed(1)}%`.padEnd(9),
        `(${(100 * rate(out)).toFixed(1)}% / ${(100 * rate(not)).toFixed(1)}%)`.padEnd(28),
        `${(100 * rate(rs)).toFixed(1)}%`,
      ].join(" "),
    );
  }

  // Does his recent DNP rate predict tonight's? Expected FP = (1 − p) × FP when playing, with
  // p his DNP share of his last 10 dressed games (shrunk toward 0 by k games), against FP when
  // playing alone, judged on every dressed game (a DNP scores 0).
  console.log(
    "\nExpected FP with his DNP risk vs FP when playing (squared error, every dressed game)",
  );
  for (const k of [0, 5, 10, 20]) {
    const d = obs.map((o) => {
      const p = (o.dnp10 * 10) / (10 + k);
      return ((1 - p) * o.fpPlayed - o.fp) ** 2 - (o.fpPlayed - o.fp) ** 2;
    });
    const affected = obs.filter((o) => o.dnp10 > 0).length;
    console.log(
      `k ${k}: mean ${mean(d).toFixed(3)} per game (${affected} games with a recent DNP)`,
    );
  }
}

main();
