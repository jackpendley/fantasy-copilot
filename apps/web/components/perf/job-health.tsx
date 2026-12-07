"use client";

// Settings → Performance: every logged job's days, green when each run that day was fine, red
// when one failed (tap for the error), gray when it didn't run (ADR-071).

import { useState } from "react";
import { cn } from "@/lib/utils";

export interface HealthCell {
  job: string;
  day: string;
  runs: number;
  errors: number;
  error: string | null;
}

export function JobHealth({ days, cells }: { days: string[]; cells: HealthCell[] }) {
  const [open, setOpen] = useState<HealthCell | null>(null);
  const jobs = [...new Set(cells.map((c) => c.job))].sort();
  const at = new Map(cells.map((c) => [`${c.job}|${c.day}`, c]));
  return (
    <div className="space-y-2">
      <div className="space-y-1">
        {jobs.map((job) => (
          <div key={job} className="grid grid-cols-[7.5rem_1fr] items-center gap-2">
            <span className="truncate text-xs text-muted-foreground">{job}</span>
            <div
              className="grid gap-px"
              style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
            >
              {days.map((day) => {
                const c = at.get(`${job}|${day}`);
                const tone = !c ? "bg-muted" : c.errors ? "bg-danger" : "bg-success/70";
                const label = !c
                  ? `${job}, ${day}: no run`
                  : `${job}, ${day}: ${c.runs} run${c.runs === 1 ? "" : "s"}${c.errors ? `, ${c.errors} failed` : ""}`;
                return c?.errors ? (
                  <button
                    key={day}
                    type="button"
                    title={label}
                    aria-label={label}
                    onClick={() => setOpen(open === c ? null : c)}
                    className={cn("h-4 rounded-[2px]", tone, open === c && "ring-2 ring-ring")}
                  />
                ) : (
                  <span key={day} title={label} className={cn("h-4 rounded-[2px]", tone)} />
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="size-3 rounded-[2px] bg-success/70" /> Ran fine
        </span>
        <span className="flex items-center gap-1">
          <span className="size-3 rounded-[2px] bg-danger" /> Failed (tap for why)
        </span>
        <span className="flex items-center gap-1">
          <span className="size-3 rounded-[2px] bg-muted" /> Didn&apos;t run
        </span>
      </div>
      {open && (
        <p className="rounded-md border bg-muted/40 p-2 text-xs">
          <span className="font-medium">
            {open.job}, {open.day}: {open.errors} of {open.runs} failed.
          </span>{" "}
          {open.error}
        </p>
      )}
    </div>
  );
}
