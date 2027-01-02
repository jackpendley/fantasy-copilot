"use client";

// An IL return under the IL slot (Today, Matchup): one line with what to do, opening to compare
// the cuts. The numbers are the whole team's with each cut, and their change from leaving him
// on IL. IlReadyNotice is the line at the top of the page when a move is due.

import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Info } from "lucide-react";
import type { ReturnView } from "@/lib/nba/il-plan";
import { cn } from "@/lib/utils";
import { InfoNote } from "./info-note";
import { Pill } from "./status-pill";

/** The card's place on the page: a link with this hash opens it. */
export const IL_RETURN_HASH = "#il-return";

const last = (name: string) => name.split(" ").slice(1).join(" ") || name;
const whole = (n: number) => Math.round(n).toLocaleString("en-US");
const signed = (n: number, digits = 0) => {
  const r = Number(n.toFixed(digits));
  return r === 0
    ? "0"
    : `${r > 0 ? "+" : "−"}${Math.abs(r).toLocaleString("en-US", { minimumFractionDigits: digits })}`;
};

type Totals = ReturnView["now"];
const COLUMNS: {
  label: string;
  of: (t: Totals) => number | null;
  show: (n: number) => string;
  change: (d: number) => string;
  /** From the season simulation: only for a player who can come off IL now. */
  sim?: boolean;
}[] = [
  {
    label: "Title odds",
    of: (t) => t.title,
    show: (n) => `${(100 * n).toFixed(1)}%`,
    change: (d) => signed(100 * d, 1),
    sim: true,
  },
  {
    label: "Wins",
    of: (t) => t.wins,
    show: (n) => n.toFixed(1),
    change: (d) => signed(d, 1),
    sim: true,
  },
  { label: "Starts", of: (t) => t.starts, show: whole, change: signed },
  { label: "Reg. season pts", of: (t) => t.regular, show: whole, change: signed },
  { label: "Playoff pts", of: (t) => t.playoffs, show: whole, change: signed },
];

/** A row of totals; with `from`, each one's change from it underneath. */
function Numbers({ t, from, columns }: { t: Totals; from?: Totals; columns: typeof COLUMNS }) {
  return (
    <div className="flex tabular-nums">
      {columns.map((c) => {
        const n = c.of(t);
        const base = from && c.of(from);
        const change = n != null && base != null ? c.change(n - base) : "";
        return (
          <div key={c.label} className="min-w-0 flex-1 text-right text-[13px]">
            {n == null ? <span className="text-muted-foreground">–</span> : c.show(n)}
            {from && (
              <div
                className={cn(
                  "text-[11px] leading-tight",
                  change.startsWith("+") && "text-success",
                  change.startsWith("−") && "text-danger",
                )}
              >
                {change || "\u00a0"}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Compare({ v }: { v: ReturnView }) {
  const name = last(v.name);
  const columns = COLUMNS.filter((c) => v.ready || !c.sim);
  const even = v.cuts.filter((c) => c.even).map((c) => last(c.name));
  return (
    <div className="space-y-2 px-3 pt-1 pb-3">
      <p className="text-xs text-muted-foreground">
        Your whole team{" "}
        {v.ready ? "for the rest of the season" : `from ${v.back ?? "his return"} on`}, by who you
        cut. Underneath: the change from leaving {name} on IL.
      </p>
      <div>
        <div className="flex pb-1 text-[11px] leading-tight font-medium text-muted-foreground">
          {columns.map((c) => (
            <div key={c.label} className="min-w-0 flex-1 pl-1 text-right">
              {c.label}
            </div>
          ))}
        </div>
        <div className="divide-y border-y">
          <div className="py-1.5 text-muted-foreground">
            <div className="text-xs">Leave {name} on IL</div>
            <Numbers t={v.now} columns={columns} />
          </div>
          {v.cuts.map((c) => (
            <div key={c.id} className={cn("-mx-3 px-3 py-1.5", c.best && "bg-primary/5")}>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
                <span className={c.best ? "font-semibold" : "font-medium"}>Cut {c.name}</span>
                <span className="text-xs text-muted-foreground">{c.positions.join("/")}</span>
                {c.best && <Pill tone="success">Best cut</Pill>}
                {c.even && <Pill tone="muted">About even</Pill>}
                {c.kept && <Pill tone="muted">Never drop list</Pill>}
              </div>
              <Numbers t={c} from={v.now} columns={columns} />
            </div>
          ))}
        </div>
      </div>
      {v.ready && (
        <p className="text-xs">
          {even.length > 0 &&
            `The simulation can't separate ${[last(v.best), ...even].join(" and ")} on title odds. `}
          To make the move, drop {last(v.best)} in the ESPN app, then move {name} out of the IL
          slot.
        </p>
      )}
      {v.planned && (
        <p className="text-xs text-muted-foreground">
          Until you make a move, projections assume you cut {last(v.planned)}, the quick
          estimate&apos;s pick. The season simulation prefers {last(v.best)}.
        </p>
      )}
      <InfoNote>
        Starts and points come from the best legal lineup on every day left: positions, schedule and
        injuries all count, so a player stuck behind others at his position adds little.{" "}
        {v.ready
          ? "Title odds and wins (the full regular season) come from the season simulation, thousands of seasons for each cut. A cut is “best” over the quick estimate's pick only when the simulation can tell them apart, and “about even” when it can't."
          : "Title odds appear once he can come off IL: the best cut may change by then."}
      </InfoNote>
    </div>
  );
}

/** Under the IL slot: what happens when he's back, and the cuts compared. */
export function IlReturn({ v }: { v: ReturnView }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      if (window.location.hash !== IL_RETURN_HASH) return;
      setOpen(true);
      // Once it has slid open: near the end of a page there's nowhere to scroll to before.
      timer = setTimeout(() => ref.current?.scrollIntoView({ block: "start" }), 280);
    };
    show();
    window.addEventListener("hashchange", show);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("hashchange", show);
    };
  }, []);
  return (
    <div ref={ref} id={IL_RETURN_HASH.slice(1)} className="scroll-mt-20">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={id}
        className={cn(
          "flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm hover:bg-muted/40",
          v.ready && "bg-primary/5",
        )}
      >
        <span className="min-w-0 flex-1">
          {v.ready ? (
            <>
              <span className="font-medium">Ready to come off IL.</span> Best cut:{" "}
              <span className="font-medium">{v.best}</span>
            </>
          ) : (
            <>
              {v.back ? `Back around ${v.back}` : "Return date unknown"}. Likely cut:{" "}
              <span className="font-medium">{v.best}</span>
            </>
          )}
        </span>
        <span className="shrink-0 text-xs font-medium text-primary">Compare</span>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      <div
        id={id}
        inert={!open}
        aria-hidden={!open}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-250 ease-out motion-reduce:transition-none",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <Compare v={v} />
        </div>
      </div>
    </div>
  );
}

/** At the top of a page when a return is due: one line to the card under the IL slot. */
export function IlReadyNotice({
  views,
  page = "",
}: {
  views: ReturnView[];
  /** The page with the card, when it isn't this one. */
  page?: string;
}) {
  return views
    .filter((v) => v.ready)
    .map((v) => (
      // A plain link: the browser's own hash change opens the card.
      <a
        key={v.id}
        href={`${page}${IL_RETURN_HASH}`}
        className="flex items-center gap-2.5 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm"
      >
        <Info className="size-4 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{v.name}</span> can come off IL. Best cut: {v.best}
        </span>
        <ArrowRight className="size-4 shrink-0 text-primary" aria-hidden />
      </a>
    ));
}
