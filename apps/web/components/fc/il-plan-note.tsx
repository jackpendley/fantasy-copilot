import { describeReturn, type CutOption, type ReturnPlan } from "@/lib/nba/il-plan";
import type { ShownSim } from "@/lib/nba/move-shown";
import { Callout } from "./bits";
import { pts } from "./deep-trade";

const signed = (n: number) => {
  const r = Math.round(n);
  return r > 0 ? `+${r}` : r < 0 ? `−${-r}` : "0";
};

/** The planned cut and its closest alternatives, as differences from the plan. */
function CutTable({ options, sims }: { options: CutOption[]; sims?: Map<number, ShownSim> }) {
  const plan = options.find((o) => o.planned);
  if (!plan || options.length < 2) return null;
  const checked = options.some((o) => sims?.has(o.player.id));
  const title = (o: CutOption) => {
    const d = sims?.get(o.player.id)?.title;
    if (!d) return "–";
    const clear = Math.abs(d.d) > 2 * d.se;
    return (
      <span className={clear ? (d.d > 0 ? "text-success" : "text-danger") : ""}>
        {pts(d.d)}
        <span className="text-muted-foreground"> ±{(200 * d.se).toFixed(1)}</span>
      </span>
    );
  };
  return (
    <div className="mt-1.5">
      <table className="w-full text-xs tabular-nums">
        <thead>
          <tr className="text-muted-foreground">
            <th className="py-1 text-left font-medium">If you cut</th>
            <th className="py-1 text-right font-medium">Starts</th>
            <th className="py-1 text-right font-medium">Reg. season</th>
            <th className="py-1 text-right font-medium">Playoffs</th>
            {checked && <th className="py-1 pl-2 text-right font-medium">Title odds</th>}
          </tr>
        </thead>
        <tbody className="divide-y">
          {options.map((o) => (
            <tr key={o.player.id}>
              <td className="py-1 pr-2">
                <span className={o.planned ? "font-semibold" : "font-medium"}>{o.player.name}</span>{" "}
                <span className="text-muted-foreground">
                  {o.player.positions.join("/")}
                  {o.kept && " · on your Never drop list"}
                </span>
              </td>
              <td className="py-1 text-right">
                {o.planned ? o.starts : signed(o.starts - plan.starts)}
              </td>
              <td className="py-1 text-right">
                {o.planned
                  ? `${Math.round(o.regular)} pts`
                  : signed(Math.round(o.regular) - Math.round(plan.regular))}
              </td>
              <td className="py-1 text-right">
                {o.planned
                  ? `${Math.round(o.playoffs)} pts`
                  : signed(Math.round(o.playoffs) - Math.round(plan.playoffs))}
              </td>
              {checked && <td className="py-1 pl-2 text-right">{title(o)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-xs text-muted-foreground">
        What your whole lineup gets from then on: the best lineup every day, so players who compete
        for the same slots on the same nights count less. Playoff points count double in the order.
        {checked && " Title odds: the season simulated with each cut instead of the planned one."}
      </p>
    </div>
  );
}

/** The season model's plan for players coming back from the IR slot. */
export function IlPlanNote({
  plan,
  who = "you'd",
  title = "IL return plan",
  sims,
}: {
  plan: ReturnPlan[];
  /** Title odds of each other cut, by player id (cutChecks). */
  sims?: Map<number, ShownSim>;
  who?: string;
  title?: string;
}) {
  if (!plan.length) return null;
  const ready = plan.some((r) => !r.absence && r.drop);
  return (
    <Callout tone="info">
      <span className="font-medium">{title}</span>
      <ul className="mt-0.5 space-y-0.5">
        {plan.map((r) => (
          <li key={r.player.id}>
            {describeReturn(r, who)}.{r.options && <CutTable options={r.options} sims={sims} />}
          </li>
        ))}
      </ul>
      <span className="block text-xs text-muted-foreground">
        {ready
          ? "A full roster can't just bench someone to activate him. Today's lineup keeps him on IL until the cut is made; projections count him, without the cut player, from tomorrow."
          : "Projections include it: he counts from his estimated return, and the player he'd replace stops counting that day."}
      </span>
    </Callout>
  );
}
