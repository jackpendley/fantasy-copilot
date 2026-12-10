"use client";
// Best Moves as the deep check's numbers arrive (ADR-074): adds the season simulation backs, and
// those still being checked, in order; the rest folded below with their numbers.

import type { ReactNode } from "react";
import { addVerdict } from "@/lib/nba/backed";
import { useDeepView } from "./deep-live";

export interface BestItem {
  id: number;
  /** Every drop's move key for this add. */
  keys: string[];
  card: ReactNode;
}

export function BestMoves({ items }: { items: BestItem[] }) {
  const view = useDeepView();
  const shown: BestItem[] = [];
  const folded: BestItem[] = [];
  // Outside DeepLive (no deep check), everything shows as before.
  for (const item of items)
    (view && addVerdict(item.keys, view) === "folded" ? folded : shown).push(item);
  return (
    <>
      {shown.length > 0 ? (
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          {shown.map((i) => i.card)}
        </div>
      ) : (
        <p className="px-1 text-sm text-muted-foreground">
          No checked add clearly raises your title odds right now.
        </p>
      )}
      {folded.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer list-none px-1 py-1 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden">
            Checked: no clear gain ({folded.length})
            <span className="ml-1 inline-block transition-transform group-open:rotate-180">▾</span>
          </summary>
          <p className="px-1 pb-1 text-xs text-muted-foreground">
            The season simulation gives these less than an 80% chance of raising your title odds,
            and no clear gain in expected wins.
          </p>
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {folded.map((i) => i.card)}
          </div>
        </details>
      )}
    </>
  );
}
