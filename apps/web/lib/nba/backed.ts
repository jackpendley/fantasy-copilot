// Which adds Best Moves keeps once the deep check has numbers (ADR-074). The quick estimate
// picks the candidates; the season simulation decides (ADR-033, ADR-051). An add stays when the
// simulation backs one of its drops; an add it doesn't back folds away, numbers intact. Pure,
// and safe in the browser: the cards regroup as a running check's numbers arrive.

import type { DeepView, ShownSim } from "./move-shown";

/** Chance the move raises the title odds at which it counts as backed. */
export const BACKED_TITLE_CHANCE = 0.8;

/**
 * Title odds first: at least an 80% chance the move raises them. Otherwise, with the title not
 * leaning down, expected wins up by more than two standard errors.
 */
export function backedSim(s: ShownSim): boolean {
  if (s.dropped) return false;
  if (s.pBetter >= BACKED_TITLE_CHANCE) return true;
  return s.pBetter >= 0.5 && s.wins.d > 2 * s.wins.se;
}

/**
 * An add, from its drops' numbers (`keys`, one per drop):
 * - backed: the simulation backs at least one drop;
 * - pending: no numbers yet, or some drop is still loading or not checked;
 * - folded: every drop has numbers and none is backed.
 */
export function addVerdict(
  keys: string[],
  view: Pick<DeepView, "sims" | "states">,
): "backed" | "pending" | "folded" {
  const sims = keys.flatMap((k) => (view.sims[k] ? [view.sims[k]] : []));
  if (sims.some(backedSim)) return "backed";
  const waiting = keys.some((k) => {
    const state = view.states[k];
    return !view.sims[k] || state === "loading" || state === "refining" || state === "none";
  });
  return waiting ? "pending" : "folded";
}
