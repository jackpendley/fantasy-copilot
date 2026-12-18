"use client";

// A card that opens to show more when tapped anywhere on it (the Matchup scoreboard). It stays
// open through the page's live refreshes (router.refresh keeps this state). Opening and closing
// slide the details in and out (a grid row from 0fr to 1fr); the details mount on first open and
// then stay, so closing animates too.

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export function ExpandCard({
  children,
  details,
  label,
}: {
  children: ReactNode;
  details: ReactNode;
  /** What opening it shows, for screen readers ("Matchup details"). */
  label: string;
}) {
  const [open, setOpen] = useState(false);
  // Mounted from the first open on (closing needs them there to slide away).
  const [shown, setShown] = useState(false);
  const id = useId();
  const toggle = () => {
    setShown(true);
    setOpen((o) => !o);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle();
    }
  };
  return (
    <div className="rounded-xl border bg-card">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${label}: ${open ? "hide" : "show"}`}
        onClick={toggle}
        onKeyDown={onKey}
        className="cursor-pointer rounded-xl p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-5"
      >
        {children}
        <div className="-mb-2 flex justify-center pt-1 text-muted-foreground">
          <ChevronDown
            className={cn(
              "size-4 transition-transform motion-reduce:transition-none",
              open && "rotate-180",
            )}
            aria-hidden
          />
        </div>
      </div>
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
          {shown && <div className="border-t px-4 pt-3 pb-4 sm:px-5">{details}</div>}
        </div>
      </div>
    </div>
  );
}
