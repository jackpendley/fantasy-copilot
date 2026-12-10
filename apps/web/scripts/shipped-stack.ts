// The shipped stack on cached seasons (context model × environment × opponent defense, as
// #211 and #221), with each player's full-strength minutes and rate, shared by the bench-minutes
// test and the Dec 10 explorations. Read-only.

import { existsSync, readFileSync } from "node:fs";
import type { ScoringMap } from "@fantasy-copilot/fantasy-core";
import { impliedTeamTotal, type GameOdds } from "@fantasy-copilot/nba-data";
import { FLOOR, type Absent } from "../lib/nba/context";
import { playerGames, REGULAR_MIN, type PlayerGame } from "./teammate-context";

const ENV_EXP = 0.75;
const LEAGUE_MIN = 40;
const DEF_K = 200;

export const counted = (a: Absent) => a.min10 >= REGULAR_MIN && a.share > FLOOR;

export interface Season {
  rows: PlayerGame[];
  env: number[];
  days: string[];
  order: number[];
  /** The game's lines (null without), for the row's side: spread is the home spread. */
  odds: (GameOdds | null)[];
  /** Full-strength minutes and FP per minute. */
  hMin: number[];
  hRate: number[];
}

const dayOf = (t: number) => new Date(t - 5 * 3600_000).toISOString().slice(0, 10);

/** A season's player-games with environment (where the cache has lines), as #211 and #221. */
export function load(end: number, scoring: ScoringMap, cache: URL): Season {
  const rows = playerGames(end, scoring, cache);
  const oddsFile = new URL(`odds-${end}.json`, cache);
  const odds = new Map<number, GameOdds | null>(
    existsSync(oddsFile)
      ? Object.entries(
          JSON.parse(readFileSync(oddsFile, "utf8")) as Record<string, GameOdds | null>,
        ).map(([id, o]) => [Number(id), o])
      : [],
  );
  const days = rows.map((r) => dayOf(r.t));
  const totals = new Map<string, number[]>();
  const seen = new Set<number>();
  rows.forEach((r, i) => {
    const o = odds.get(r.gameId);
    if (!o || seen.has(r.gameId)) return;
    seen.add(r.gameId);
    totals.set(days[i]!, [
      ...(totals.get(days[i]!) ?? []),
      impliedTeamTotal(o, true),
      impliedTeamTotal(o, false),
    ]);
  });
  const leagueBefore = new Map<string, number | null>();
  let sum = 0;
  let n = 0;
  for (const d of [...new Set(days)].sort()) {
    leagueBefore.set(d, n >= LEAGUE_MIN ? sum / n : null);
    for (const x of totals.get(d) ?? []) {
      sum += x;
      n++;
    }
  }
  const env = rows.map((r, i) => {
    const o = odds.get(r.gameId);
    const league = leagueBefore.get(days[i]!);
    return o && league ? (impliedTeamTotal(o, r.home) / league) ** ENV_EXP : 1;
  });
  const order = rows.map((_, i) => i).sort((a, b) => rows[a]!.t - rows[b]!.t);
  const hMin: number[] = [];
  const hRate: number[] = [];
  for (const r of rows) {
    const last = r.past.slice(-10);
    const healthy = last.filter((g) => !g.absent.some(counted));
    const h = healthy.length >= 3 ? healthy : last;
    const min = h.reduce((a, g) => a + g.min, 0);
    hMin.push(min / h.length);
    hRate.push(min > 0 ? h.reduce((a, g) => a + g.fp, 0) / min : 0);
  }
  return { rows, env, days, order, odds: rows.map((r) => odds.get(r.gameId) ?? null), hMin, hRate };
}

/** The shipped stack: × environment, then × opponent defense learned day by day (as #211). */
export function stack(s: Season, raw: number[]): number[] {
  const pre = raw.map((x, i) => x * s.env[i]!);
  const f = new Array<number>(raw.length).fill(1);
  const acc = new Map<string, { actual: number; pred: number; n: number }>();
  const key = (i: number) => `${s.rows[i]!.opponent}|${s.rows[i]!.group}`;
  for (let i = 0; i < s.order.length;) {
    let j = i;
    while (j < s.order.length && s.days[s.order[j]!] === s.days[s.order[i]!]) j++;
    for (let x = i; x < j; x++) {
      const a = acc.get(key(s.order[x]!));
      if (a?.n) f[s.order[x]!] = (a.n * (a.actual / a.pred) + DEF_K) / (a.n + DEF_K);
    }
    for (let x = i; x < j; x++) {
      const k = s.order[x]!;
      const a = acc.get(key(k)) ?? { actual: 0, pred: 0, n: 0 };
      a.actual += s.rows[k]!.fp;
      a.pred += pre[k]!;
      a.n++;
      acc.set(key(k), a);
    }
    i = j;
  }
  return pre.map((x, i) => x * f[i]!);
}
