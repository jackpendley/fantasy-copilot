-- History for Settings → Performance (ADR-071): what the app's live numbers were, kept after
-- their sources are pruned. Small: about two usage samples, a few CPU rows, one runner row and
-- the day's page loads a day.

-- Neon's cumulative usage this period (lib/neon-usage.ts), and the database's size, each time
-- the nightly and pregame jobs read it (the database is already awake then).
create table usage_samples (
  taken_at timestamptz not null primary key,
  period_start timestamptz,
  cu_hours double precision not null,
  transfer_bytes bigint not null,
  active_hours double precision,
  db_bytes bigint,
  -- The largest tables: [{ name, bytes }]
  tables jsonb
);

-- What the jobs logged before this table: the cumulative CU-hours and GB of the last 60 days.
insert into usage_samples (taken_at, cu_hours, transfer_bytes)
select ran_at, (j->>'cuHours')::float8, round((j->>'transferGB')::numeric * 1e9)::bigint
from (
  select ran_at, case when detail like '{%' then detail::jsonb end as j
  from refresh_log where job = 'neon-usage' and status = 'ok'
) s
where j ? 'cuHours' and j ? 'transferGB'
on conflict do nothing;

-- Simulation jobs' timings, copied as the nightly prunes them (sim_jobs keeps two days).
create table sim_job_history (
  id bigint primary key,
  created_at timestamptz not null,
  status text not null,
  trigger text,
  read_at timestamptz not null,
  started_at timestamptz,
  outlook_at timestamptz,
  done_at timestamptz,
  n_moves integer,
  asked_only boolean not null default false,
  vercel_cpu_ms integer
);
create index sim_job_history_created on sim_job_history (created_at);

-- Vercel CPU of background work per day (Arizona) and source, from cpu_log (kept 30 days).
create table cpu_daily (
  day date not null,
  source text not null,
  runs integer not null,
  cpu_ms bigint not null,
  primary key (day, source)
);

insert into cpu_daily (day, source, runs, cpu_ms)
select (ran_at at time zone 'America/Phoenix')::date, source,
  sum(1 + coalesce((detail->'held'->>'runs')::int, 0)),
  sum(cpu_ms + coalesce((detail->'held'->>'ms')::int, 0))
from cpu_log
where (ran_at at time zone 'America/Phoenix')::date < (now() at time zone 'America/Phoenix')::date
group by 1, 2
on conflict do nothing;

-- The simulation workflow's runs per day (Arizona), from GitHub's API.
create table runner_daily (
  day date not null primary key,
  runs integer not null,
  succeeded integer not null,
  failed integer not null,
  cancelled integer not null,
  -- The longest run, start to finish (one run can serve several jobs).
  max_minutes double precision not null
);

-- Page loads as the browser measured them (Web Vitals), kept 60 days.
create table web_vitals (
  id bigint generated always as identity primary key,
  at timestamptz not null,
  route text not null,
  metric text not null,
  value double precision not null,
  rating text not null
);
create index web_vitals_at on web_vitals (at);
