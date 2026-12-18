// Settings → Performance (ADR-071): how fast the app is and what it uses, over time. Each
// number is rated against its budget or target: green good, amber watch, red act.

import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Lines, StackedBars, StatusBars, type Ref, type Series } from "@/components/perf/charts";
import { JobHealth } from "@/components/perf/job-health";
import { Rated, StatusTile } from "@/components/perf/tiles";
import { dbConfigured } from "@/lib/db";
import type { TriggerKind } from "@/lib/nba/job-timing";
import { BUDGET, FREE, onPace } from "@/lib/neon-budget";
import { neonUsage } from "@/lib/neon-usage";
import { RANGES, loadPerformance, vitalsOverall, type Range } from "@/lib/perf-metrics";
import { storageSnapshot } from "@/lib/perf-history";
import {
  FORMAT,
  LIMITS,
  VITALS,
  daysBetween,
  statusOf,
  type Status,
  type Unit,
} from "@/lib/perf-series";
import { cn } from "@/lib/utils";

const KINDS: TriggerKind[] = [
  "Injury news",
  "League moves",
  "Your moves",
  "Tip-off",
  "Nightly or Run outlook",
];
const color = (i: number) => `var(--chart-${(i % 5) + 1})`;
/** The job-health grid shows at most this many days (squares stay tappable on a phone). */
const HEALTH_DAYS = 30;
/** lib/vitals.ts DEVICES. */
const DEVICE_LABEL: Record<string, string> = {
  app: "Home-screen app",
  phone: "Phone browser",
  desktop: "Desktop",
};

function RangeLinks({ range }: { range: Range }) {
  return (
    <div className="flex gap-1 rounded-lg border bg-card p-1 text-sm" aria-label="Days shown">
      {RANGES.map((r) => (
        <Link
          key={r}
          href={`/settings/performance?range=${r}`}
          scroll={false}
          aria-current={r === range ? "page" : undefined}
          className={cn(
            "flex-1 rounded-md px-3 py-1 text-center font-medium",
            r === range ? "bg-secondary text-foreground" : "text-muted-foreground",
          )}
        >
          {r} days
        </Link>
      ))}
    </div>
  );
}

/** A chart's numbers as a table, for reading exact values (and for screen readers). */
function Numbers({
  rows,
  cols,
}: {
  rows: Record<string, string | number | null>[];
  cols: { key: string; label: string; unit?: Unit; rate?: (v: number) => Status | null }[];
}) {
  if (!rows.length) return null;
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground">Show numbers</summary>
      <div className="mt-2 max-h-64 overflow-auto">
        <table className="w-full tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              {cols.map((c) => (
                <th key={c.key} className="py-1 pr-2 text-left font-medium">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t">
                {cols.map((c) => {
                  const v = r[c.key];
                  return (
                    <td key={c.key} className="py-1 pr-2">
                      {v == null ? (
                        <span className="text-muted-foreground">–</span>
                      ) : typeof v === "number" && c.unit ? (
                        <Rated value={FORMAT[c.unit](v)} status={c.rate?.(v) ?? null} />
                      ) : (
                        v
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => (
  <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>
);

export default async function PerformancePage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  if (!dbConfigured()) return <Empty>No database configured.</Empty>;
  const asked = Number((await searchParams).range);
  const range: Range = RANGES.find((r) => r === asked) ?? 30;
  const now = new Date();
  const [perf, neon, size, vitals7] = await Promise.all([
    loadPerformance(range, now),
    neonUsage().catch(() => null),
    storageSnapshot().catch(() => null),
    vitalsOverall(7, now),
  ]);
  const days = daysBetween(perf.from, perf.today);
  const pace = neon ? onPace(neon, now) : null;
  const usageOn = new Map(perf.usage.map((u) => [u.day, u]));
  const finished = perf.runners.reduce((a, r) => a + r.succeeded + r.failed, 0);
  const failedPct = finished
    ? (100 * perf.runners.reduce((a, r) => a + r.failed, 0)) / finished
    : null;
  const dbMB = size ? size.bytes / 1e6 : null;

  // Database: per day, and the month so far.
  // Whole days only: today's use so far would read as a quiet day.
  const whole = days.filter((d) => d < perf.today);
  const cuDays = whole.map((day) => {
    const v = usageOn.get(day)?.cuHours ?? null;
    return { day, value: v, status: v == null ? null : statusOf(v, LIMITS.cuDay) };
  });
  const gbDays = whole.map((day) => {
    const v = usageOn.get(day)?.transferGB ?? null;
    return { day, value: v, status: v == null ? null : statusOf(v, LIMITS.gbDay) };
  });
  const month = days.map((day) => ({
    day,
    cu: usageOn.get(day)?.monthCu ?? null,
    gb: usageOn.get(day)?.monthGB ?? null,
    awake: usageOn.get(day)?.activeHours ?? null,
    db: usageOn.get(day)?.dbMB ?? null,
  }));
  const cuRefs: Ref[] = [
    { y: BUDGET.cuHours, label: `Budget ${BUDGET.cuHours}`, tone: "warning" },
    { y: LIMITS.cuMonth.warning, label: `Alert ${LIMITS.cuMonth.warning}`, tone: "critical" },
  ];
  const gbRefs: Ref[] = [
    { y: BUDGET.transferBytes / 1e9, label: "Budget 2 GB", tone: "warning" },
    { y: LIMITS.gbMonth.warning, label: `Alert ${LIMITS.gbMonth.warning} GB`, tone: "critical" },
  ];

  // Simulations: median minutes to all checks, by trigger kind.
  const kinds = KINDS.filter((k) => perf.jobs.some((j) => j.done[k] != null));
  const jobSeries: Series[] = kinds.map((k) => ({
    key: k,
    label: k,
    color: color(KINDS.indexOf(k)),
  }));
  const jobOn = new Map(perf.jobs.map((j) => [j.day, j]));
  const jobRows = days.map((day) => ({
    day,
    ...Object.fromEntries(kinds.map((k) => [k, jobOn.get(day)?.done[k] ?? null])),
  }));
  const jobCounts = days.map((day) => ({
    day,
    value: jobOn.get(day)?.jobs ?? null,
    status: null,
  }));

  // Background CPU by source; runners by outcome.
  const sources = [...new Set(perf.cpu.map((c) => c.source))].sort();
  const cpuRows = days.map((day) => ({
    day,
    ...Object.fromEntries(
      sources.map((s) => [s, perf.cpu.find((c) => c.day === day && c.source === s)?.seconds ?? 0]),
    ),
  }));
  const runnerOn = new Map(perf.runners.map((r) => [r.day, r]));
  const runnerRows = days.map((day) => {
    const r = runnerOn.get(day);
    return {
      day,
      succeeded: r?.succeeded ?? 0,
      failed: r?.failed ?? 0,
      cancelled: r?.cancelled ?? 0,
    };
  });
  const longest = days.map((day) => ({ day, minutes: runnerOn.get(day)?.maxMinutes ?? null }));

  // Page speed: p75 per route, device and metric (the home-screen app first).
  const DEVICE_ORDER: (string | null)[] = ["app", "phone", "desktop", null];
  const rows = [
    ...new Map(
      perf.vitals.map((v) => [`${v.route}|${v.device}`, { route: v.route, device: v.device }]),
    ).values(),
  ].sort(
    (a, b) =>
      a.route.localeCompare(b.route) ||
      DEVICE_ORDER.indexOf(a.device) - DEVICE_ORDER.indexOf(b.device),
  );
  const vital = (row: { route: string; device: string | null }, metric: string) =>
    perf.vitals.find(
      (v) => v.route === row.route && v.device === row.device && v.metric === metric,
    );
  const vitalDays = days.map((day) => ({
    day,
    ...Object.fromEntries(
      ["LCP", "TTFB"].map((m) => [
        m,
        perf.vitalsDaily.find((v) => v.day === day && v.metric === m)?.p75 ?? null,
      ]),
    ),
  }));
  const healthDays = days.slice(-HEALTH_DAYS);

  return (
    <div className="space-y-4">
      <RangeLinks range={range} />

      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        <StatusTile
          label="Database compute"
          value={pace ? FORMAT.cuh(pace.cuHours) : "–"}
          sub={`a month at this pace · budget ${BUDGET.cuHours}, Free ${FREE.cuHours}${neon ? ` · ${neon.cuHours.toFixed(1)} so far` : ""}`}
          status={pace ? statusOf(pace.cuHours, LIMITS.cuMonth) : null}
        />
        <StatusTile
          label="Database transfer"
          value={pace ? FORMAT.gb(pace.transferBytes / 1e9) : "–"}
          sub={`a month at this pace · budget 2 GB, Free 5 GB`}
          status={pace ? statusOf(pace.transferBytes / 1e9, LIMITS.gbMonth) : null}
        />
        <StatusTile
          label="Database size"
          value={dbMB != null ? FORMAT.mb(dbMB) : "–"}
          sub="of Neon Free's 500 MB"
          status={dbMB != null ? statusOf(dbMB, LIMITS.storageMB) : null}
        />
        <StatusTile
          label="Trigger to all checks"
          value={perf.weekAll != null ? FORMAT.min(perf.weekAll) : "–"}
          sub="median, last 7 days · target 20 min"
          status={perf.weekAll != null ? statusOf(perf.weekAll, LIMITS.triggerMin) : null}
        />
        <StatusTile
          label="Simulation runs failed"
          value={failedPct != null ? `${failedPct.toFixed(1)}%` : "–"}
          sub={`of ${finished} finished runs, ${range} days`}
          status={failedPct != null ? statusOf(failedPct, LIMITS.runnerFailPct) : null}
        />
        <StatusTile
          label="Page shown (LCP)"
          value={vitals7.lcp != null ? FORMAT.ms(vitals7.lcp) : "–"}
          sub={`75th percentile, last 7 days · ${vitals7.n} page loads`}
          status={vitals7.lcp != null ? statusOf(vitals7.lcp, VITALS.LCP!) : null}
        />
        <StatusTile
          label="Server answer (TTFB)"
          value={vitals7.ttfb != null ? FORMAT.ms(vitals7.ttfb) : "–"}
          sub="75th percentile, last 7 days"
          status={vitals7.ttfb != null ? statusOf(vitals7.ttfb, VITALS.TTFB!) : null}
        />
        <a
          href="https://vercel.com/dashboard"
          target="_blank"
          rel="noreferrer"
          className="flex flex-col justify-between rounded-xl border bg-card p-3 text-sm hover:bg-muted/50"
        >
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Vercel usage and bill
          </span>
          <span className="mt-1 flex items-center gap-1 font-medium">
            Vercel → Usage <ExternalLink className="size-3.5" aria-hidden />
          </span>
          <span className="text-xs text-muted-foreground">
            Active CPU against Hobby&apos;s 4 hours; page speed in Speed Insights
          </span>
        </a>
      </div>

      <Section
        title="Database compute (CU-hours)"
        description="Used each whole day, colored by whether a month at that rate fits the budget (green), Neon Free with room (amber) or neither (red)."
      >
        {perf.usage.length ? (
          <>
            <StatusBars data={cuDays} unit="cuh" name="CU-hours" />
            <p className="mt-3 mb-1 text-xs font-medium text-muted-foreground">
              This billing month so far, against the budget and the alert at 85% of Free
            </p>
            <Lines
              data={month}
              series={[{ key: "cu", label: "Month so far", color: "var(--chart-1)" }]}
              unit="cuh"
              refs={cuRefs}
            />
            <p className="mt-3 mb-1 text-xs font-medium text-muted-foreground">
              Hours awake each day (from Dec 7)
            </p>
            <Lines
              data={whole.map((day) => ({ day, awake: usageOn.get(day)?.activeHours ?? null }))}
              series={[{ key: "awake", label: "Awake hours", color: "var(--chart-5)" }]}
              unit="count"
            />
            <Numbers
              rows={month.map((m, i) => ({ ...m, used: cuDays[i]?.value ?? null }))}
              cols={[
                { key: "day", label: "Day" },
                { key: "used", label: "Used", unit: "cuh", rate: (v) => statusOf(v, LIMITS.cuDay) },
                { key: "cu", label: "Month", unit: "cuh" },
                { key: "awake", label: "Awake h", unit: "count" },
              ]}
            />
          </>
        ) : (
          <Empty>No readings yet: the nightly and pregame runs record them.</Empty>
        )}
      </Section>

      <Section
        title="Database transfer (GB)"
        description="Data sent from the database each day, rated like compute, and the month so far."
      >
        {perf.usage.length ? (
          <>
            <StatusBars data={gbDays} unit="gb" name="Transfer" />
            <p className="mt-3 mb-1 text-xs font-medium text-muted-foreground">
              This billing month so far
            </p>
            <Lines
              data={month}
              series={[{ key: "gb", label: "Month so far", color: "var(--chart-1)" }]}
              unit="gb"
              refs={gbRefs}
            />
            <Numbers
              rows={month.map((m, i) => ({ ...m, used: gbDays[i]?.value ?? null }))}
              cols={[
                { key: "day", label: "Day" },
                { key: "used", label: "Used", unit: "gb", rate: (v) => statusOf(v, LIMITS.gbDay) },
                { key: "gb", label: "Month", unit: "gb" },
              ]}
            />
          </>
        ) : (
          <Empty>No readings yet.</Empty>
        )}
      </Section>

      <Section
        title="Database size (MB)"
        description="Against Neon Free's 500 MB. Recorded from Dec 7; the largest tables below, with their change over the range."
      >
        {month.some((m) => m.db != null) ? (
          <Lines
            data={month}
            series={[{ key: "db", label: "Database", color: "var(--chart-1)" }]}
            unit="mb"
            refs={[
              { y: LIMITS.storageMB.good, label: "Half of Free", tone: "warning" },
              { y: LIMITS.storageMB.warning, label: "85% of Free", tone: "critical" },
            ]}
          />
        ) : (
          <Empty>The first reading comes with tonight&apos;s nightly run.</Empty>
        )}
        {perf.tables.length > 0 && (
          <table className="mt-3 w-full text-xs tabular-nums">
            <tbody>
              {perf.tables.map((t) => (
                <tr key={t.name} className="border-t">
                  <td className="py-1 pr-2">{t.name}</td>
                  <td className="py-1 pr-2 text-right">{FORMAT.mb(t.mb)}</td>
                  <td className="py-1 text-right text-muted-foreground">
                    {t.startMb != null
                      ? `${t.mb - t.startMb >= 0 ? "+" : ""}${(t.mb - t.startMb).toFixed(1)} MB`
                      : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section
        title="Simulation speed"
        description="Minutes from a trigger (injury news, a roster move, tip-off, the nightly) to all of its checks: the median per day by kind. Target 20 minutes; over 30 is red."
      >
        {kinds.length ? (
          <>
            <Lines
              data={jobRows}
              series={jobSeries}
              unit="min"
              refs={[
                { y: LIMITS.triggerMin.good, label: "Target 20", tone: "good" },
                { y: LIMITS.triggerMin.warning, label: "30", tone: "critical" },
              ]}
            />
            <p className="mt-3 mb-1 text-xs font-medium text-muted-foreground">Jobs per day</p>
            <StatusBars data={jobCounts} unit="count" name="Jobs" />
            <div className="mt-3 grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
              {perf.week.map((w) => (
                <div key={w.kind} className="flex justify-between rounded-md bg-muted/40 px-2 py-1">
                  <span>
                    {w.kind} <span className="text-muted-foreground">({w.jobs}, 7 days)</span>
                  </span>
                  <Rated
                    value={w.done != null ? FORMAT.min(w.done) : "–"}
                    status={w.done != null ? statusOf(w.done, LIMITS.triggerMin) : null}
                  />
                </div>
              ))}
            </div>
            <Numbers
              rows={jobRows.map((r, i) => ({ ...r, jobs: jobCounts[i]!.value }))}
              cols={[
                { key: "day", label: "Day" },
                { key: "jobs", label: "Jobs", unit: "count" },
                ...kinds.map((k) => ({
                  key: k,
                  label: k,
                  unit: "min" as const,
                  rate: (v: number) => statusOf(v, LIMITS.triggerMin),
                })),
              ]}
            />
          </>
        ) : (
          <Empty>No finished jobs in this range.</Empty>
        )}
      </Section>

      <Section
        title="Simulation runners (GitHub Actions)"
        description="Runs of the simulation workflow per day: succeeded, failed, or cancelled (a newer trigger replaced a queued run, by design). Then the longest run against the 120-minute limit."
      >
        {perf.runners.length ? (
          <>
            <StackedBars
              data={runnerRows}
              series={[
                { key: "succeeded", label: "Succeeded", color: "var(--success)" },
                { key: "failed", label: "Failed", color: "var(--danger)" },
                { key: "cancelled", label: "Cancelled", color: "var(--muted-foreground)" },
              ]}
              unit="count"
            />
            <p className="mt-3 mb-1 text-xs font-medium text-muted-foreground">
              Longest run (one run can serve several jobs)
            </p>
            <Lines
              data={longest}
              series={[{ key: "minutes", label: "Longest run", color: "var(--chart-1)" }]}
              unit="min"
              refs={[{ y: 120, label: "Limit 120", tone: "critical" }]}
            />
            <Numbers
              rows={runnerRows.map((r, i) => ({ ...r, longest: longest[i]!.minutes }))}
              cols={[
                { key: "day", label: "Day" },
                { key: "succeeded", label: "OK", unit: "count" },
                {
                  key: "failed",
                  label: "Failed",
                  unit: "count",
                  rate: (v) => (v ? "critical" : "good"),
                },
                { key: "cancelled", label: "Cancelled", unit: "count" },
                { key: "longest", label: "Longest", unit: "min" },
              ]}
            />
          </>
        ) : (
          <Empty>Recorded from tonight&apos;s nightly run (the last three days each night).</Empty>
        )}
      </Section>

      <Section
        title="Vercel CPU, background work (seconds a day)"
        description="The scheduled jobs' server time by source. Pages aren't counted here: Vercel → Usage has the total."
      >
        {perf.cpu.length ? (
          <>
            <StackedBars
              data={cpuRows}
              series={sources.map((s, i) => ({ key: s, label: s, color: color(i) }))}
              unit="sec"
            />
            <Numbers
              rows={cpuRows}
              cols={[
                { key: "day", label: "Day" },
                ...sources.map((s) => ({ key: s, label: s, unit: "sec" as const })),
              ]}
            />
          </>
        ) : (
          <Empty>No whole days recorded yet.</Empty>
        )}
      </Section>

      <Section
        title="Page speed"
        description={
          <>
            How fast pages loaded on your devices: the 75th percentile, rated by Web Vitals&apos;
            thresholds. LCP is when the page&apos;s main content showed; TTFB when the server
            answered; INP how fast a tap responded. Cross-check in{" "}
            <a
              className="underline"
              href="https://vercel.com/docs/speed-insights"
              target="_blank"
              rel="noreferrer"
            >
              Vercel Speed Insights
            </a>
            .
          </>
        }
      >
        {rows.length ? (
          <>
            <Lines
              data={vitalDays}
              series={[
                { key: "LCP", label: "LCP", color: "var(--chart-1)" },
                { key: "TTFB", label: "TTFB", color: "var(--chart-2)" },
              ]}
              unit="ms"
              refs={[{ y: VITALS.LCP!.good, label: "LCP good 2.5 s", tone: "good" }]}
            />
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-2 text-left font-medium">Page</th>
                    <th className="py-1 pr-2 text-left font-medium">Device</th>
                    {["LCP", "TTFB", "INP", "FCP", "CLS"].map((m) => (
                      <th key={m} className="py-1 pr-2 text-right font-medium">
                        {m}
                      </th>
                    ))}
                    <th className="py-1 text-right font-medium">Loads</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={`${row.route}|${row.device}`} className="border-t">
                      <td className="py-1 pr-2">{row.route}</td>
                      <td className="py-1 pr-2 whitespace-nowrap text-muted-foreground">
                        {DEVICE_LABEL[row.device ?? ""] ?? "Not recorded"}
                      </td>
                      {["LCP", "TTFB", "INP", "FCP", "CLS"].map((m) => {
                        const v = vital(row, m);
                        return (
                          <td key={m} className="py-1 pr-2 text-right">
                            {v ? (
                              <Rated
                                value={m === "CLS" ? v.p75.toFixed(2) : FORMAT.ms(v.p75)}
                                status={statusOf(v.p75, VITALS[m]!)}
                              />
                            ) : (
                              <span className="text-muted-foreground">–</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="py-1 text-right text-muted-foreground">
                        {vital(row, "TTFB")?.n ?? vital(row, "LCP")?.n ?? 0}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <Empty>Page loads are measured from Dec 7; they appear here as you use the app.</Empty>
        )}
      </Section>

      <Section
        title="Background jobs"
        description={`Each logged job's last ${healthDays.length} days. A red square is a day with a failure: tap it for the error.`}
      >
        {perf.health.length ? (
          <JobHealth days={healthDays} cells={perf.health.filter((h) => h.day >= healthDays[0]!)} />
        ) : (
          <Empty>No job runs logged in this range.</Empty>
        )}
      </Section>
    </div>
  );
}
