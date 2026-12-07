// Settings → Performance: a headline number with how it rates, by icon, word and color, so the
// rating never rests on color alone (ADR-071).

import { CircleAlert, CircleCheck, CircleX, CircleMinus } from "lucide-react";
import type { Status } from "@/lib/perf-series";
import { cn } from "@/lib/utils";

const LOOK: Record<Status, { icon: typeof CircleCheck; word: string; ink: string; edge: string }> =
  {
    good: { icon: CircleCheck, word: "Good", ink: "text-success", edge: "border-l-success" },
    warning: { icon: CircleAlert, word: "Watch", ink: "text-warning", edge: "border-l-warning" },
    critical: { icon: CircleX, word: "Act", ink: "text-danger", edge: "border-l-danger" },
  };

export function StatusTile({
  label,
  value,
  sub,
  status,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  /** null: nothing to rate yet. */
  status: Status | null;
}) {
  const look = status ? LOOK[status] : null;
  const Icon = look?.icon ?? CircleMinus;
  return (
    <div
      className={cn(
        "rounded-xl border border-l-4 bg-card p-3",
        look?.edge ?? "border-l-muted-foreground/30",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {label}
        </span>
        <span
          className={cn(
            "flex items-center gap-1 text-xs font-semibold",
            look?.ink ?? "text-muted-foreground",
          )}
        >
          <Icon className="size-3.5" aria-hidden />
          {look?.word ?? "No data"}
        </span>
      </div>
      <div className="mt-1 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">
        {value}
      </div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

/** A rated value in a table: the number in its status color, with the word for screen readers. */
export function Rated({ value, status }: { value: string; status: Status | null }) {
  return (
    <span className={cn("tabular-nums", status ? LOOK[status].ink : "text-muted-foreground")}>
      {value}
      {status && <span className="sr-only"> ({LOOK[status].word})</span>}
    </span>
  );
}
