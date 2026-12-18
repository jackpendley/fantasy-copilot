"use client";

// Players → Draft, "Rankings vs the season": filter (Top 150, your picks, all) and sort in the
// browser, so the page keeps its place; the URL keeps ?show= and ?sort= for refresh and sharing.
// Jack's own picks are tinted, with an accent bar and a "You" tag.

import { useState } from "react";
import { PlayerCardButton } from "@/components/fc/player-card";
import { fmtPts } from "@/lib/display";
import { cn } from "@/lib/utils";

/** One row, as the page sends it (only what the table shows). */
export interface DraftTableRow {
  id: number;
  name: string;
  positions: string[];
  /** The fantasy team that drafted him (null: undrafted). */
  pickedBy: string | null;
  mine: boolean;
  oursRank: number | null;
  oursFppg: number | null;
  pick: number | null;
  actual: number | null;
  games: number;
  now: number;
  fppgRank: number | null;
  redraftRank: number;
}

const SORTS = {
  ours: { key: (r: DraftTableRow) => r.oursRank ?? Infinity, asc: true },
  pick: { key: (r: DraftTableRow) => r.pick ?? Infinity, asc: true },
  actual: { key: (r: DraftTableRow) => r.actual ?? -Infinity, asc: false },
  diff: {
    key: (r: DraftTableRow) =>
      r.actual != null && r.oursFppg != null ? r.actual - r.oursFppg : -Infinity,
    asc: false,
  },
  redraft: { key: (r: DraftTableRow) => r.redraftRank, asc: true },
} as const;
export type DraftSort = keyof typeof SORTS;
export const DRAFT_SORTS = Object.keys(SORTS) as DraftSort[];

const FILTERS = { top: "Top 150", mine: "Your picks", all: "All" } as const;
export type DraftFilter = keyof typeof FILTERS;
export const DRAFT_FILTERS = Object.keys(FILTERS) as DraftFilter[];

const COLUMNS: [DraftSort | null, string][] = [
  ["ours", "Ours"],
  ["pick", "Pick"],
  [null, "Proj"],
  ["actual", "FP/G"],
  ["diff", "+/−"],
  [null, "Now"],
  [null, "FP/G rk"],
  ["redraft", "Redraft"],
];

const signed = (n: number) => `${n >= 0 ? "+" : ""}${fmtPts(n)}`;

export function DraftTable({
  rows,
  initialShow,
  initialSort,
  minGamesJudged,
}: {
  rows: DraftTableRow[];
  initialShow: DraftFilter;
  initialSort: DraftSort;
  minGamesJudged: number;
}) {
  const [show, setShow] = useState(initialShow);
  const [sort, setSort] = useState(initialSort);
  const remember = (next: { show: DraftFilter; sort: DraftSort }) => {
    const url = new URL(window.location.href);
    url.searchParams.set("show", next.show);
    url.searchParams.set("sort", next.sort);
    window.history.replaceState(window.history.state, "", url);
  };
  const s = SORTS[sort];
  const shown = rows
    .filter((r) =>
      show === "mine"
        ? r.mine
        : show === "top"
          ? (r.oursRank ?? Infinity) <= 150 || (r.pick ?? Infinity) <= 150
          : true,
    )
    .sort((a, b) => (s.asc ? s.key(a) - s.key(b) : s.key(b) - s.key(a)));

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {DRAFT_FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={f === show}
            onClick={() => {
              setShow(f);
              remember({ show: f, sort });
            }}
            className={cn(
              "rounded-lg border px-2.5 py-1 text-xs font-medium",
              f === show
                ? "border-primary bg-primary/10 text-primary"
                : "bg-card text-muted-foreground",
            )}
          >
            {FILTERS[f]}
          </button>
        ))}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {shown.length} players
        </span>
      </div>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b">
              <th className="px-3 py-2 text-left font-medium">Player</th>
              {COLUMNS.map(([k, label]) => (
                <th key={label} className="px-2 py-2 text-right font-medium">
                  {k ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSort(k);
                        remember({ show, sort: k });
                      }}
                      className={cn(k === sort && "text-foreground underline")}
                    >
                      {label}
                    </button>
                  ) : (
                    label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {shown.map((r) => {
              const diff = r.actual != null && r.oursFppg != null ? r.actual - r.oursFppg : null;
              return (
                <tr
                  key={r.id}
                  className={cn(r.mine && "bg-primary/5 shadow-[inset_2px_0_0_var(--primary)]")}
                >
                  <td className="px-3 py-1.5">
                    <PlayerCardButton id={r.id} className="text-left hover:underline">
                      <span className="font-medium">{r.name}</span>
                      {r.mine && (
                        <span className="ml-1.5 rounded bg-primary/15 px-1 py-px align-middle text-[10px] font-semibold text-primary">
                          You
                        </span>
                      )}
                      <span className="block text-[11px] text-muted-foreground">
                        {r.positions.join("/")}
                        {r.pickedBy && !r.mine && ` · drafted by ${r.pickedBy}`}
                      </span>
                    </PlayerCardButton>
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.oursRank ?? "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.pick ?? "—"}</td>
                  <td className="px-2 py-1.5 text-right text-muted-foreground tabular-nums">
                    {r.oursFppg != null ? fmtPts(r.oursFppg) : "—"}
                  </td>
                  <td className="px-2 py-1.5 text-right font-semibold tabular-nums">
                    {r.actual != null && r.games > 0 ? fmtPts(r.actual) : "—"}
                    <span className="block text-[10px] font-normal text-muted-foreground">
                      {r.games} g
                    </span>
                  </td>
                  <td
                    className={cn(
                      "px-2 py-1.5 text-right tabular-nums",
                      diff == null || r.games < minGamesJudged
                        ? "text-muted-foreground"
                        : diff > 0
                          ? "text-success"
                          : "text-danger",
                    )}
                  >
                    {diff != null && r.games > 0 ? signed(diff) : "—"}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{fmtPts(r.now)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.fppgRank ?? "—"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.redraftRank}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
