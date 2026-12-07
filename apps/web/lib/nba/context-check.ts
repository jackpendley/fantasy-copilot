// The context model's forward check on 2026-27 (MODEL_CARD, pre-registered Nov 20, judged once
// on Jan 15, 2027), read from the logged pregame projections; before then it's shown as an
// interim read (amendment Dec 7). The Dec 7 shadow test's candidates are only counted here until
// their looks. Pure.

import type { ScoredGame } from "./accuracy";

/** The window's last game day, and the day it's judged. */
export const CHECK_END = "2027-01-14";
export const CHECK_DAY = "2027-01-15";

export interface Interval {
  games: number;
  players: number;
  mean: number;
  lo: number;
  hi: number;
}

/** Per player, the mean of `d` over his games; the mean of those, with a normal 95% interval. */
export function perPlayer(games: ScoredGame[], d: (g: ScoredGame) => number): Interval | null {
  const by = new Map<number, number[]>();
  for (const g of games) by.set(g.playerId, [...(by.get(g.playerId) ?? []), d(g)]);
  const per = [...by.values()].map((xs) => xs.reduce((a, b) => a + b, 0) / xs.length);
  if (per.length < 2) return null;
  const m = per.reduce((a, b) => a + b, 0) / per.length;
  const sd = Math.sqrt(per.reduce((a, x) => a + (x - m) ** 2, 0) / per.length);
  const half = (1.96 * sd) / Math.sqrt(per.length);
  return { games: games.length, players: per.length, mean: m, lo: m - half, hi: m + half };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const differs = (a: number | null, b: number | null) =>
  a != null && b != null && Math.abs(a - b) > 0.001;

export interface ContextCheck {
  /** The first day the context was attached to a logged projection (null: not yet). */
  start: string | null;
  /** False until Jan 15, 2027: an interim read, which decides nothing. */
  final: boolean;
  /** |model − actual| − |context-free − actual|: the registered comparison. */
  comparison: Interval | null;
  described: {
    factorAbove1: Interval | null;
    deinflationOnly: Interval | null;
    /** Mean signed error (projection − actual) with and without the model. */
    signed: { model: number | null; contextFree: number | null };
  };
  /** The shadow test's affected games so far (counts only until each look). */
  shadow: { from: string | null; prior: number; returns: number; opp: number };
}

export function contextCheck(games: ScoredGame[], today: string): ContextCheck {
  const logged = games.filter((g) => g.ours != null && g.contextFree != null);
  const start =
    logged
      .filter((g) => differs(g.ours, g.contextFree))
      .map((g) => g.day)
      .sort()[0] ?? null;
  const window = start ? logged.filter((g) => g.day >= start && g.day <= CHECK_END) : [];
  const d = (g: ScoredGame) => Math.abs(g.ours! - g.actual) - Math.abs(g.contextFree! - g.actual);
  const shadowFrom =
    games
      .filter((g) => g.prior != null)
      .map((g) => g.day)
      .sort()[0] ?? null;
  const since = shadowFrom ? games.filter((g) => g.day >= shadowFrom) : [];
  return {
    start,
    final: today >= CHECK_DAY,
    comparison: perPlayer(window, d),
    described: {
      factorAbove1: perPlayer(
        window.filter((g) => (g.contextFactor ?? 1) > 1),
        d,
      ),
      deinflationOnly: perPlayer(
        window.filter((g) => (g.contextFactor ?? 1) === 1 && differs(g.ours, g.contextFree)),
        d,
      ),
      signed: {
        model: mean(window.map((g) => g.ours! - g.actual)),
        contextFree: mean(window.map((g) => g.contextFree! - g.actual)),
      },
    },
    shadow: {
      from: shadowFrom,
      prior: since.filter((g) => differs(g.prior, g.ours)).length,
      returns: since.filter((g) => differs(g.returns, g.ours)).length,
      opp: games.filter((g) => g.opp != null && g.opp !== 1).length,
    },
  };
}
