import { describeReturn, returnView, type CutSims, type ReturnPlan } from "@/lib/nba/il-plan";
import { IlReturn } from "./il-return";

/**
 * A team's IL returns under its IL slot: the cuts compared for Jack's own (IlReturn), one line
 * for anyone else's and for a return that needs no cut.
 */
export function IlSlotPlans({
  plan,
  sims,
  who,
  label,
}: {
  plan: ReturnPlan[];
  sims?: CutSims;
  who?: string;
  /** Whose returns these are, when not Jack's. */
  label?: string;
}) {
  return plan.map((r) => {
    const v = returnView(r, sims);
    return v ? (
      <IlReturn key={r.player.id} v={v} />
    ) : (
      <p key={r.player.id} className="px-3 py-2 text-xs text-muted-foreground">
        {label && <span className="font-medium">{label}: </span>}
        {describeReturn(r, who)}.
      </p>
    );
  });
}
