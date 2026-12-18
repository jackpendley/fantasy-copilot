"use client";

// Pull down at the top of a page to refresh it (phones and the installed app, which has no
// browser pull-to-refresh of its own), the way iOS apps do it (UIRefreshControl, Instagram):
// - the page itself follows the finger, with rubber-band resistance, and an activity spinner is
//   revealed in the gap above it, its spokes filling in as you pull;
// - let go past the threshold and the page holds just below the spinner while it spins and the
//   page re-renders from fresh data (router.refresh);
// - when that's done (at least 600 ms, so it never flashes; at most 8 s, so it never spins
//   forever) the spinner fades and the page springs back up.
// The header and bottom bar stay put. The browser's own pull and bounce are off (globals.css,
// overscroll-behavior), so the two never fight. Movement is written straight to the DOM: a
// touch move doesn't re-render the page.

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";

/** Pull (after resistance) that refreshes on release; where the page holds while refreshing. */
const THRESHOLD = 70;
const HOLD = 56;
/** The rubber band's limit: the page never travels further than this. */
const MAX = 140;
const MIN_SPIN_MS = 600;
const MAX_SPIN_MS = 8000;
const EASE = "cubic-bezier(0.2, 0.9, 0.3, 1)";
const SPOKES = 8;
const SIZE = 28;

/** A rubber band like iOS's: nearly 1:1 at first, stiffer the further you pull (140 px of finger reach the threshold). */
const rubber = (dy: number) => MAX * (1 - 1 / (dy / MAX + 1));

/** Drags starting here belong to something else (the player card, sideways scrollers). */
const ignore = (target: EventTarget | null) =>
  target instanceof Element &&
  Boolean(target.closest('[role="dialog"], [data-no-pull], input, textarea, select'));

type Phase = "idle" | "refreshing" | "finishing";

export function PullToRefresh({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [phase, setPhase] = useState<Phase>("idle");
  const page = useRef<HTMLDivElement>(null);
  const spinner = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<Phase>("idle");
  const startedAt = useRef(0);

  const go = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  /** Place the page and the spinner: `y` pixels down, `progress` 0-1 of the threshold. */
  const place = (y: number, animate: boolean, progress = Math.min(1, y / THRESHOLD)) => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const el = page.current;
    const sp = spinner.current;
    if (el) {
      el.style.transition = animate && !reduce ? `transform 350ms ${EASE}` : "none";
      // At rest no transform at all, so fixed-position children behave as usual.
      el.style.transform = y > 0 && !reduce ? `translate3d(0, ${y}px, 0)` : "";
    }
    if (sp) {
      sp.style.transition = animate ? `transform 350ms ${EASE}, opacity 200ms ease` : "none";
      // Centred in the gap the page leaves (at the hold height when motion is reduced).
      const gap = reduce ? HOLD : y;
      sp.style.transform = `translateY(${Math.max(0, gap / 2 - SIZE / 2)}px)`;
      sp.style.opacity = String(progress);
      sp.style.setProperty("--p", String(progress));
    }
  };

  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    let start: { x: number; y: number } | null = null;
    let pulling = false;
    let pulled = 0;
    const onStart = (e: TouchEvent) => {
      start = null;
      if (phaseRef.current !== "idle" || window.scrollY > 0 || e.touches.length !== 1) return;
      if (ignore(e.target)) return;
      start = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY };
      pulling = false;
      pulled = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const dx = e.touches[0]!.clientX - start.x;
      const dy = e.touches[0]!.clientY - start.y;
      if (!pulling) {
        // Decide once: a downward drag at the top of the page pulls; anything else scrolls.
        if (Math.abs(dy) < 6 && Math.abs(dx) < 6) return;
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy) || window.scrollY > 0) {
          start = null;
          return;
        }
        pulling = true;
      }
      e.preventDefault();
      pulled = rubber(Math.max(0, dy));
      place(pulled, false);
    };
    const onEnd = () => {
      if (!pulling) return;
      pulling = false;
      start = null;
      if (pulled >= THRESHOLD) {
        go("refreshing");
        startedAt.current = Date.now();
        place(HOLD, true, 1);
        startTransition(() => router.refresh());
      } else place(0, true);
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onEnd);
    };
  }, [router]);

  // Done refreshing: when the new page is in (never before MIN_SPIN_MS), or at MAX_SPIN_MS
  // whatever happens (a refresh that never settles must not spin forever).
  useEffect(() => {
    if (phase !== "refreshing") return;
    const finish = () => go("finishing");
    const cap = setTimeout(finish, MAX_SPIN_MS - (Date.now() - startedAt.current));
    let soon: ReturnType<typeof setTimeout> | undefined;
    if (!pending) {
      soon = setTimeout(finish, Math.max(0, MIN_SPIN_MS - (Date.now() - startedAt.current)));
    }
    return () => {
      clearTimeout(cap);
      if (soon) clearTimeout(soon);
    };
  }, [phase, pending]);

  // Finishing: the spinner shrinks and fades, then the page springs back up.
  useEffect(() => {
    if (phase !== "finishing") return;
    const sp = spinner.current;
    if (sp) {
      sp.style.transition = "opacity 150ms ease, scale 150ms ease";
      sp.style.opacity = "0";
      sp.style.scale = "0.6";
    }
    const back = setTimeout(() => {
      place(0, true, 0);
      if (sp) sp.style.scale = "";
    }, 150);
    const idle = setTimeout(() => go("idle"), 150 + 350);
    return () => {
      clearTimeout(back);
      clearTimeout(idle);
    };
  }, [phase]);

  return (
    <>
      <div
        ref={spinner}
        aria-hidden={phase !== "refreshing"}
        className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+3.5rem)] z-0 flex justify-center"
        style={{ opacity: 0 }}
      >
        <svg
          viewBox="0 0 28 28"
          width={SIZE}
          height={SIZE}
          className={
            phase === "refreshing"
              ? "animate-[spin_0.8s_steps(8)_infinite] text-muted-foreground motion-reduce:animate-none"
              : "text-muted-foreground"
          }
        >
          {Array.from({ length: SPOKES }, (_, i) => (
            <line
              key={i}
              x1="14"
              y1="4"
              x2="14"
              y2="9"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              transform={`rotate(${i * (360 / SPOKES)} 14 14)`}
              // Pulling: spokes appear one by one (--p, 0-1). Spinning: the iOS fade trail.
              style={{
                opacity:
                  phase === "refreshing"
                    ? 1 - i / SPOKES
                    : `clamp(0, calc(var(--p, 0) * ${SPOKES} - ${i}), 1)`,
              }}
            />
          ))}
        </svg>
        {phase === "refreshing" && <span className="sr-only">Refreshing</span>}
      </div>
      <div ref={page} className="relative z-10 flex flex-1 flex-col">
        {children}
      </div>
    </>
  );
}
