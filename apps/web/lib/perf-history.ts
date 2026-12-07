import "server-only";
// History for Settings → Performance (ADR-071): the database's usage and size, background CPU
// per day and the simulation workflow's runs, stored from jobs that already have the database
// awake (the nightly and pregame), so keeping it never wakes Neon.

import { db, dbConfigured } from "@/lib/db";
import { HOME_TZ, dateIn } from "@/lib/nba/calendar";
import type { NeonUsage } from "./neon-budget";

const REPO = process.env.GITHUB_REPOSITORY || "jackpendley/fantasy-copilot";

/** The database's size and its largest tables (from the catalog: a few hundred bytes). */
export async function storageSnapshot() {
  const [[total], tables] = await Promise.all([
    db()<{ bytes: number }[]>`select pg_database_size(current_database())::float8 as bytes`,
    db()<{ name: string; bytes: number; rows: number }[]>`
      select c.relname as name, pg_total_relation_size(c.oid)::float8 as bytes,
        c.reltuples::float8 as rows
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
      order by pg_total_relation_size(c.oid) desc limit 8
    `,
  ]);
  // Postgres's row estimate is -1 until it has sampled the table: unknown, not 0.
  return {
    bytes: total?.bytes ?? 0,
    tables: tables.map((t) => ({ ...t, rows: t.rows < 0 ? null : t.rows })),
  };
}

/** Store this reading of Neon's usage with the database's size. */
export async function recordUsageSample(u: NeonUsage, at = new Date()) {
  if (!dbConfigured()) return;
  const size = await storageSnapshot();
  await db()`
    insert into usage_samples ${db()({
      taken_at: at,
      period_start: u.periodStart,
      cu_hours: u.cuHours,
      transfer_bytes: Math.round(u.transferBytes),
      active_hours: u.activeHours,
      db_bytes: Math.round(size.bytes),
      tables: db().json(size.tables.map((t) => ({ name: t.name, bytes: t.bytes }))),
    })}
    on conflict (taken_at) do nothing
  `;
}

/** The last three whole days' background CPU per source, from cpu_log (idempotent). */
export async function rollupCpu() {
  const rows = await db()`
    insert into cpu_daily (day, source, runs, cpu_ms)
    select (ran_at at time zone ${HOME_TZ})::date, source,
      sum(1 + coalesce((detail->'held'->>'runs')::int, 0)),
      sum(cpu_ms + coalesce((detail->'held'->>'ms')::int, 0))
    from cpu_log
    where ran_at > now() - interval '4 days'
      and (ran_at at time zone ${HOME_TZ})::date >= (now() at time zone ${HOME_TZ})::date - 3
      and (ran_at at time zone ${HOME_TZ})::date < (now() at time zone ${HOME_TZ})::date
    group by 1, 2
    on conflict (day, source) do update set runs = excluded.runs, cpu_ms = excluded.cpu_ms
    returning day
  `;
  return rows.length;
}

export interface WorkflowRun {
  created_at: string;
  run_started_at?: string;
  updated_at: string;
  conclusion: string | null;
}

export interface RunnerDay {
  day: string;
  runs: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  max_minutes: number;
}

/** Finished runs per day (in `tz`), before `today`: counts by outcome and the longest run. */
export function runnerDays(runs: WorkflowRun[], today: string, tz = HOME_TZ): RunnerDay[] {
  const days = new Map<string, RunnerDay>();
  for (const r of runs) {
    if (!r.conclusion) continue;
    const day = dateIn(tz, new Date(r.created_at));
    if (day >= today) continue;
    const d = days.get(day) ?? {
      day,
      runs: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      max_minutes: 0,
    };
    d.runs++;
    if (r.conclusion === "success") d.succeeded++;
    else if (r.conclusion === "cancelled" || r.conclusion === "skipped") d.cancelled++;
    else d.failed++;
    const minutes =
      (Date.parse(r.updated_at) - Date.parse(r.run_started_at ?? r.created_at)) / 60_000;
    d.max_minutes = Math.max(d.max_minutes, +minutes.toFixed(1));
    days.set(day, d);
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * The simulation workflow's last three whole days of runs, from GitHub (the dispatch token can
 * read Actions). Null without a token; throws when GitHub refuses, so the step logs why.
 */
export async function recordRunners(now = new Date()) {
  const token = process.env.GITHUB_DISPATCH_TOKEN;
  if (!token) return null;
  const today = dateIn(HOME_TZ, now);
  const since = new Date(now.getTime() - 4 * 86_400_000).toISOString().slice(0, 10);
  const runs: WorkflowRun[] = [];
  for (let page = 1; page <= 5; page++) {
    const res = await fetch(
      `https://api.github.com/repos/${REPO}/actions/workflows/simulate.yml/runs?created=%3E%3D${since}&per_page=100&page=${page}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      },
    );
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const { workflow_runs } = (await res.json()) as { workflow_runs: WorkflowRun[] };
    runs.push(...workflow_runs);
    if (workflow_runs.length < 100) break;
  }
  const days = runnerDays(runs, today).filter(
    (d) => d.day >= dateIn(HOME_TZ, new Date(now.getTime() - 3 * 86_400_000)),
  );
  if (!days.length) return 0;
  await db()`
    insert into runner_daily ${db()(days)}
    on conflict (day) do update set runs = excluded.runs, succeeded = excluded.succeeded,
      failed = excluded.failed, cancelled = excluded.cancelled, max_minutes = excluded.max_minutes
  `;
  return days.length;
}
