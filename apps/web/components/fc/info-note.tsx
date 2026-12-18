"use client";

// Explanations kept out of the way (Jack, Dec 17): a small ⓘ opens a "how this is worked out"
// note in place, sliding like the Matchup card (expand-card.tsx). Closed by default.

import { useId, useState } from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

function Note({ id, open, children }: { id: string; open: boolean; children: React.ReactNode }) {
  return (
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
        <p className="pt-1 text-xs text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

function InfoButton({
  id,
  open,
  onClick,
  label,
}: {
  id: string;
  open: boolean;
  onClick: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-controls={id}
      aria-label={label ? undefined : open ? "Hide how this works" : "How this works"}
      className={cn(
        "inline-flex items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground",
        open && "text-foreground",
      )}
    >
      <Info className="size-3.5" />
      {label && <span className="text-xs">{label}</span>}
    </button>
  );
}

/** A section title (SectionTitle's look) with an ⓘ after it that opens `info` underneath. */
export function InfoTitle({
  children,
  aside,
  info,
}: {
  children: React.ReactNode;
  aside?: React.ReactNode;
  info: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="px-1 pt-2">
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            {children}
          </h2>
          <InfoButton id={id} open={open} onClick={() => setOpen((o) => !o)} />
        </div>
        {aside && <span className="text-xs text-muted-foreground">{aside}</span>}
      </div>
      <Note id={id} open={open}>
        {info}
      </Note>
    </div>
  );
}

/** A footnote behind "ⓘ How this works" (or `label`), for notes that sit under their content. */
export function InfoNote({
  children,
  label = "How this works",
  className,
}: {
  children: React.ReactNode;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className={cn("px-1", className)}>
      <InfoButton id={id} open={open} onClick={() => setOpen((o) => !o)} label={label} />
      <Note id={id} open={open}>
        {children}
      </Note>
    </div>
  );
}
