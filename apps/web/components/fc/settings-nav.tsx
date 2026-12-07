"use client";

// Settings' tabs (in its layout, so they stay on screen while a tab loads).

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const VIEWS = [
  { label: "General", href: "/settings" },
  { label: "Performance", href: "/settings/performance" },
] as const;

export function SettingsTabs() {
  const path = usePathname();
  return (
    <nav className="grid grid-cols-2 gap-1 rounded-lg border bg-card p-1" aria-label="Settings">
      {VIEWS.map((v) => {
        const on = path === v.href;
        return (
          <Link
            key={v.href}
            href={v.href}
            aria-current={on ? "page" : undefined}
            className={cn(
              "rounded-md py-1.5 text-center text-sm font-medium transition-colors",
              on
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {v.label}
          </Link>
        );
      })}
    </nav>
  );
}
