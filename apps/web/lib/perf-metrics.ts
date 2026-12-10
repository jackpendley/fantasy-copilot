import "server-only";
// Settings → Performance (ADR-071): the stored history for a range of days, aggregated in SQL
// so the page reads a few kilobytes (docs/COMPUTE.md §10).

import { db } from "@/lib/db";
import { HOME_TZ, dateIn } from "@/lib/nba/calendar";
import { triggerKind, type TriggerKind } from "@/lib/nba/job-timing";
import { median, usageDays, type UsageDay, type UsageSample } from "./perf-series";

export const RANGES = [7, 30, 90] as const;
export type Range = (typeof RANGES)[number];

export interface JobDay {
  day: string;
  jobs: number;
  /** Median minutes from the trigger to all checks, by kind (only kinds with a job that day). */
  done: Partial<Record<TriggerKind, number>>;
  outlook: number | null;
}

export interface Performance {
  today: string;
  from: string;
  usage: UsageDay[];
  /** The largest tables at the first and last reading in the range, MB. */
  tables: { name: string; mb: number; startMb: number | null }[];
  jobs: JobDay[];
  /** All checks, minutes, median over the last 7 days by kind, with the number of jobs. */
  week: { kind: TriggerKind; jobs: number; done: number | null }[];
  /** All checks, minutes, median of every job in the last 7 days. */
  weekAll: number | null;
  cpu: { day: string; source: string; seconds: number }[];
  runners: {
    day: string;
    succeeded: number;
    failed: number;
    cancelled: number;
    maxMinutes: number;
  }[];
  /** By page and device (null: loads stored before the device was recorded). */
  vitals: { route: string; device: string | null; metric: string; p75: number; n: number }[];
  vitalsDaily: { day: string; metric: string; p75: number }[];
  health: { job: string; day: string; runs: number; errors: number; error: string | null }[];
}

const dayOf = (d: Date) => dateIn(HOME_TZ, d);

interface JobRow {
  trigger: string | null;
  read_at: Date;
  outlook_at: Date | null;
  done_at: Date | null;
}

export async function loadPerformance(range: Range, now = new Date()): Promise<Performance> {
  const today = dayOf(now);
  const from = dayOf(new Date(now.getTime() - (range - 1) * 86_400_000));
  // One more day before the range: the first day's use is its reading minus the day before's.
  const since = new Date(now.getTime() - (range + 1) * 86_400_000);
  const sql = db();
  const [samples, jobRows, cpu, runners, vitals, vitalsDaily, health] = await Promise.all([
    sql<(UsageSample & { tables: { name: string; bytes: number }[] | null })[]>`
      select taken_at, period_start, cu_hours, transfer_bytes::float8 as transfer_bytes,
        active_hours, db_bytes::float8 as db_bytes, tables
      from usage_samples where taken_at >= ${since} order by taken_at
    `,
    sql<JobRow[]>`
      select trigger, read_at, outlook_at, done_at from sim_jobs
      where created_at >= ${since} and not asked_only and started_at is not null
      union all
      select trigger, read_at, outlook_at, done_at from sim_job_history
      where created_at >= ${since} and not asked_only and started_at is not null
        and id not in (select id from sim_jobs)
    `,
    sql<{ day: string; source: string; seconds: number }[]>`
      select to_char(day, 'YYYY-MM-DD') as day, source, cpu_ms / 1000.0 as seconds
      from cpu_daily where day >= ${from}::date order by day
    `,
    sql<Performance["runners"]>`
      select to_char(day, 'YYYY-MM-DD') as day, succeeded, failed, cancelled,
        max_minutes as "maxMinutes"
      from runner_daily where day >= ${from}::date order by day
    `,
    sql<Performance["vitals"]>`
      select route, device, metric,
        percentile_cont(0.75) within group (order by value) as p75, count(*)::int as n
      from web_vitals where at >= ${since}
      group by 1, 2, 3 order by 1, 2, 3
    `,
    sql<Performance["vitalsDaily"]>`
      select to_char((at at time zone ${HOME_TZ})::date, 'YYYY-MM-DD') as day, metric,
        percentile_cont(0.75) within group (order by value) as p75
      from web_vitals where at >= ${since} and metric in ('TTFB', 'LCP', 'INP')
      group by 1, 2 order by 1
    `,
    sql<Performance["health"]>`
      select job, to_char((ran_at at time zone ${HOME_TZ})::date, 'YYYY-MM-DD') as day,
        count(*)::int as runs, count(*) filter (where status = 'error')::int as errors,
        left((array_agg(detail order by ran_at desc) filter (where status = 'error'))[1], 160) as error
      from refresh_log where ran_at >= ${since}
      group by 1, 2
    `,
  ]);

  const usage = usageDays(samples, dayOf).filter((d) => d.day >= from);
  const inRange = samples.filter((s) => dayOf(s.taken_at) >= from && s.tables);
  const first = new Map((inRange[0]?.tables ?? []).map((t) => [t.name, t.bytes / 1e6]));
  const tables = (inRange.at(-1)?.tables ?? []).map((t) => ({
    name: t.name,
    mb: t.bytes / 1e6,
    startMb: inRange.length > 1 ? (first.get(t.name) ?? null) : null,
  }));

  const minutes = (a: Date, b: Date | null) => (b ? (+b - +a) / 60_000 : null);
  const byDay = new Map<string, JobRow[]>();
  for (const j of jobRows) {
    const d = dayOf(j.read_at);
    if (d >= from) byDay.set(d, [...(byDay.get(d) ?? []), j]);
  }
  const jobs: JobDay[] = [...byDay]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, list]) => {
      const done: JobDay["done"] = {};
      const kinds = new Map<TriggerKind, number[]>();
      for (const j of list) {
        const m = minutes(j.read_at, j.done_at);
        if (m == null) continue;
        const k = triggerKind(j.trigger);
        kinds.set(k, [...(kinds.get(k) ?? []), m]);
      }
      for (const [k, ms] of kinds) done[k] = median(ms)!;
      return {
        day,
        jobs: list.length,
        done,
        outlook: median(list.flatMap((j) => minutes(j.read_at, j.outlook_at) ?? [])),
      };
    });
  const weekAgo = now.getTime() - 7 * 86_400_000;
  const week = new Map<TriggerKind, number[]>();
  const weekJobs = new Map<TriggerKind, number>();
  for (const j of jobRows) {
    if (+j.read_at < weekAgo) continue;
    const k = triggerKind(j.trigger);
    weekJobs.set(k, (weekJobs.get(k) ?? 0) + 1);
    const m = minutes(j.read_at, j.done_at);
    if (m != null) week.set(k, [...(week.get(k) ?? []), m]);
  }

  return {
    today,
    from,
    usage,
    tables,
    jobs,
    weekAll: median([...week.values()].flat()),
    week: [...weekJobs].map(([kind, n]) => ({
      kind,
      jobs: n,
      done: median(week.get(kind) ?? []),
    })),
    cpu: cpu.map((r) => ({ ...r, seconds: Number(r.seconds) })),
    runners,
    vitals: vitals.map((v) => ({ ...v, p75: Number(v.p75) })),
    vitalsDaily: vitalsDaily
      .filter((v) => v.day >= from)
      .map((v) => ({ ...v, p75: Number(v.p75) })),
    health: health.filter((h) => h.day >= from),
  };
}

/** The p75 of every page load's TTFB and LCP in the range (all routes together). */
export async function vitalsOverall(range: Range, now = new Date()) {
  const since = new Date(now.getTime() - range * 86_400_000);
  const [row] = await db()<{ ttfb: number | null; lcp: number | null; n: number }[]>`
    select
      percentile_cont(0.75) within group (order by value) filter (where metric = 'TTFB') as ttfb,
      percentile_cont(0.75) within group (order by value) filter (where metric = 'LCP') as lcp,
      count(*) filter (where metric = 'LCP')::int as n
    from web_vitals where at >= ${since}
  `;
  return { ttfb: row?.ttfb ?? null, lcp: row?.lcp ?? null, n: row?.n ?? 0 };
}
