import "server-only";
// Season simulations on the GitHub Actions worker (ADR-053). Vercel builds a job, the season as
// it stands (the base run, i.e. the Outlook) plus every candidate waiver move (ADR-058), as
// plain JSON. The moves are split into groups of 12, most important first; runners take a
// group's chunks of 500 seasons, post back paired results, and the Outlook and the Moves checks
// update from the sums. Moves stop getting seasons once their title change is known to their
// tier's precision (ADR-060, ADR-063: ±0.2 points for the moves Jack acts on, ±0.1 for his best
// move and its rivals, ±1 for the rest); moves still in reach of a better one race on into a
// deeper tier, and clearly worse moves stop early. Trades Jack asks to simulate get a small job
// of their own (sim-asked: only those trades), run before the full job and invisible to the
// Moves and League pages.

import {
  toWire,
  type ChunkResult,
  type SimTeamResult,
  type WireInput,
  type WireMove,
} from "@fantasy-copilot/fantasy-core";
import { db, dbConfigured } from "@/lib/db";
import { fingerprintOf, readView, readViewHead, writeView } from "@/lib/view-cache";
import {
  DECISION_TIER,
  MIN_BASE_SEASONS,
  REST_TIER,
  TOP_TIER,
  addOf,
  contendersOf,
  effectsFromSums,
  headToHeadFromSums,
  markPicks,
  pairsNeeded,
  promotions,
  racingTargets,
  withPBest,
  type PairSums,
  type DeepEffect,
  type MoveSums,
  type Tier,
} from "./deep-check";
import { CpuMeter } from "@/lib/cpu";
import { addAskedTrades, pendingAskedTrades } from "./asked-trades";
import { dispatchWorker } from "./github-dispatch";
import type { StoredIdea } from "./trade-task";
import { rosterKeyOf, watchKeyOf, watchedFreeAgents } from "./move-checks";
import {
  chooseShown,
  deepView,
  type DeepView,
  type LiveJob,
  type SettledResult,
  type ShownState,
} from "./move-shown";
import { cutsToCheck, ilReturnPlan, type CutSims, type ReturnPlan } from "./il-plan";
import { buildOutlookInput } from "./outlook";
import { latestOutlook, outlookSetup, type OutlookTeam } from "./outlook-run";
import {
  TRADE_MOVES,
  buildAskedMoves,
  buildSimMoves,
  cutKey,
  groupsOf,
  hasChunksLeft,
  pickGroup,
  promoteGroups,
  type GroupKeys,
  type SimBuildInput,
  type SimGroup,
  type TradeSpec,
} from "./sim-moves";
import { loadWaiverInputs } from "./waivers-view";
import { POLL_LOCK, SIM_LOCK, enqueueTask, hasTasks, heartbeat } from "./worker-tasks";
import { saverOn } from "@/lib/cpu-saver";
import { decodeWire, encodeWire } from "@/lib/wire-json";
import { pack, unpack } from "@/lib/gz";

/**
 * Seasons per chunk. Each runner request carries 2 chunks per core, so bigger chunks mean fewer
 * requests to Vercel per job (500 from Nov 6, was 200: a round takes ~12 s, not ~5).
 */
export const CHUNK_SEASONS = 500;
export const REPLAYS = 10;
/** The most any group can take (its own tier's limit is stored with it). */
const MAX_CHUNKS = DECISION_TIER.maxSeasons / CHUNK_SEASONS;
const MIN_BASE_CHUNKS = MIN_BASE_SEASONS / CHUNK_SEASONS;
/**
 * Runners' posts recompute the checks at most this often (and whenever all are back): each
 * recompute rewrites every move's numbers, the biggest part of a post's Vercel CPU (Nov 5:
 * ~10 s of a job's ~15 s). Numbers on the page lag by at most this plus its 20 s poll.
 */
const REFRESH_GAP_S = 20;
/** Under the CPU saver (lib/cpu-saver.ts). */
const SAVER_REFRESH_GAP_S = 45;
/** A job whose runners stopped posting is closed with what it has after this long. */
const STALE_MS = 4 * 60_000;
export const DEEP_KEY = "move-checks-deep";
/** The latest asked-trades job's checks (the Moves page's stay in DEEP_KEY). */
const ASKED_KEY = "asked-checks-deep";
/** Stored trade ideas (lib/nba/trade-view.ts). */
const TRADE_VIEW = "trade-targets";

/** What the Moves page shows from a deep check. */
export interface DeepChecks {
  jobId: number;
  rosterKey: string;
  waiverFingerprint: string;
  /** Seasons in the base run so far (the most any move has). */
  seasons: number;
  base: { title: number; playoffs: number; seed1: number; bye: number; wins: number };
  effects: DeepEffect[];
  final: boolean;
  at: string;
}

interface JobRow {
  id: number;
  status: string;
  asked_only: boolean;
  trigger: string | null;
  team_id: number;
  scoring_period: number;
  read_at: Date;
  waiver_fingerprint: string | null;
  roster_key: string | null;
  replays: number;
  chunk_seasons: number;
  max_chunks: number;
  outlook_run_id: number | null;
  meta: OutlookTeam[];
}

type GroupRow = SimGroup & {
  keys: string[];
  active: string[];
  target_2se: number;
  min_seasons: number;
  max_seasons: number;
  promoted: boolean;
};

const groupHasWork = (g: SimGroup) => hasChunksLeft(g, MIN_BASE_CHUNKS);

/**
 * Queue the season as it stands now for the worker, and start it. `extraKeys`: moves Jack asked
 * to check (a drop he picked). Returns the job id (an identical queued or finished job is reused).
 */
export async function enqueueSimJob(
  trigger: string | null,
  extraKeys: string[] = [],
  m = new CpuMeter(),
  askedOnly = false,
): Promise<number | null> {
  if (!dbConfigured()) return null;
  const { build, ctx } = await prepareJob(trigger, extraKeys, m);
  if (askedOnly) ctx.askedOnly = true;
  if (process.env.WORKER_SECRET) {
    // The worker runs the analysis and builds the moves (docs/COMPUTE.md); the job is stored
    // when it posts them (storeBuiltJob).
    const encoded = encodeWire(build) as { base: unknown };
    const input = { build: encoded, ctx };
    const kind = askedOnly ? "sim-asked" : "sim-build";
    // Kept once it's built: the job's context and base season (storeBuiltJob).
    await m.step("queue-build", () =>
      enqueueTask(kind, fingerprintOf(input), input, { ctx, base: encoded.base }),
    );
    return null;
  }
  const built = await m.step("build-moves", () =>
    askedOnly ? buildAskedMoves(build) : buildSimMoves(build),
  );
  return m.step("store", () => storeJob(ctx, build.base, built));
}

/**
 * One move as a job would simulate it right now: the season as it stands and the move built
 * on it (for a one-off simulation elsewhere; nothing is stored). Null when the move isn't one
 * the job would check (its add or drop is gone).
 */
export async function moveSimInput(
  key: string,
): Promise<{ teamId: number; base: WireInput; move: WireMove } | null> {
  if (!dbConfigured()) return null;
  const { build } = await prepareJob(null, [key], new CpuMeter());
  const move = buildSimMoves(build).moves.find((m) => m.key === key);
  return move ? { teamId: build.teamId, base: build.base, move } : null;
}

/** The job's own facts, kept with its build task until the moves come back. */
interface JobContext {
  trigger: string | null;
  teamId: number;
  scoringPeriod: number;
  readAt: string;
  rosterKey: string;
  waiverFingerprint: string;
  /** Jack's watch list (watchKeyOf); absent on builds queued before it existed. */
  watchKey?: string;
  /** Only the trades Jack asked for (enqueueSimJob's askedOnly). */
  askedOnly?: boolean;
  meta: OutlookTeam[];
}

/**
 * The season as it stands (the base run as plain JSON) and everything the moves are built from:
 * the add-and-drop analysis' inputs, Jack's roster, the free agents and the stored trade ideas.
 */
async function prepareJob(trigger: string | null, extraKeys: string[], m: CpuMeter) {
  // Read and parsed together (both read the league): one step.
  const [setup, w] = await m.step("inputs", () =>
    Promise.all([outlookSetup(), loadWaiverInputs()]),
  );
  // The best stored trade ideas too, checked after the Moves page's drops.
  const ideas = await readViewHead<StoredIdea>(TRADE_VIEW, TRADE_MOVES).catch(() => []);
  // Trades Jack asked to check, until each has a result.
  const pending = await pendingAskedTrades().catch(() => []);
  const asked = {
    top: pending.filter((a) => a.top).map((a) => a.spec),
    rest: pending.filter((a) => !a.top).map((a) => a.spec),
  };
  const { build, base } = simBuildOf(setup, w, { extraKeys, ideas, asked, streamsTop: !saverOn() });
  const { data } = setup;
  const key = rosterKeyOf(w.data.ahead.me.roster, w.data.injuries);
  const ctx: JobContext = {
    trigger,
    teamId: data.me.id,
    scoringPeriod: setup.fromDay,
    readAt: setup.readAt.toISOString(),
    rosterKey: key,
    waiverFingerprint: fingerprintOf({ sp: w.sp, key }),
    watchKey: watchKeyOf(watchedFreeAgents(data.me.watchList, data.teams)),
    meta: data.teams.map((t) => {
      const a = base.activity.get(t.id)!;
      return {
        teamId: t.id,
        name: t.name,
        wins: t.wins,
        losses: t.losses,
        pointsFor: t.pointsFor,
        expWins: 0,
        playoffs: 0,
        seed1: 0,
        final: 0,
        champ: 0,
        act: a.act,
        addsPerWeek: a.addsPerWeek,
      };
    }),
  };
  return { build, ctx };
}

/**
 * A job's build from the league as read (outlookSetup, loadWaiverInputs): the base season and
 * everything its moves are built from. Pure (scripts/replay-tiers.ts builds changed leagues).
 */
export function simBuildOf(
  setup: Awaited<ReturnType<typeof outlookSetup>>,
  w: Awaited<ReturnType<typeof loadWaiverInputs>>,
  o: Pick<SimBuildInput, "extraKeys" | "ideas" | "asked" | "streamsTop">,
) {
  const { data } = setup;
  const base = buildOutlookInput({
    teams: data.teams,
    previousTeams: setup.previousTeams,
    freeAgents: setup.freeAgents,
    games: data.games,
    matchups: data.matchups,
    slotCounts: data.settings.slotCounts,
    addCapPerWeek: data.settings.addsPerWeek ?? 3,
    regularWeeks: data.settings.regularSeasonWeeks,
    fromDay: setup.fromDay,
    bankedNow: setup.bankedNow,
    injured: setup.injured,
    protect: setup.protect,
    seasons: 0,
  });
  const build: SimBuildInput = {
    waiver: w.inputs,
    extraKeys: o.extraKeys,
    streamsTop: o.streamsTop,
    base: toWire(base.input),
    teamId: data.me.id,
    roster: data.me.roster,
    freeAgents: setup.freeAgents,
    games: data.games,
    slotCounts: data.settings.slotCounts,
    fromDay: setup.fromDay,
    regularWeeks: data.settings.regularSeasonWeeks,
    injured: setup.injured,
    injuries: data.injuries,
    rank: data.rank,
    teams: data.teams.map((t) => ({ id: t.id, roster: t.roster })),
    ideas: o.ideas,
    asked: o.asked,
    cuts: cutsToCheck(ilReturnPlan(data.me, data, setup.fromDay, w.inputs.noDrop, true)),
  };
  return { build, base };
}

/**
 * The worker built a job's moves (a sim-build or sim-asked task): store the job, unless a newer
 * build has been asked for since (its job will replace this one; a full job also checks the
 * asked trades, so it replaces an asked one too).
 */
export async function storeBuiltJob(
  taskId: number,
  built: { moves: WireMove[]; leading: number; top?: number; others: number },
): Promise<number | null> {
  // Only the job's context and the base season (finishTask kept them; the rest is cleared).
  const [t] = await db()<{ ctx: JobContext; base: unknown }[]>`
    select input->'ctx' as ctx, input->'base' as base from worker_tasks where id = ${taskId}
  `;
  if (!t?.ctx || !t.base) return null;
  const kinds = t.ctx.askedOnly ? ["sim-build", "sim-asked"] : ["sim-build"];
  const [newer] = await db()`
    select 1 from worker_tasks where kind = any(${kinds}) and id > ${taskId}
      and status in ('queued', 'running', 'done') limit 1
  `;
  if (newer) return null;
  return storeJob(t.ctx, decodeWire<WireInput>(t.base), built);
}

async function storeJob(
  ctx: JobContext,
  wire: WireInput,
  { moves, leading, top = 0 }: { moves: WireMove[]; leading: number; top?: number },
) {
  const fingerprint = fingerprintOf({ wire, moves: moves.map((m) => m.key) });
  const [same] = await db()<{ id: number; status: string }[]>`
    select id, status from sim_jobs where fingerprint = ${fingerprint}
      and status in ('queued', 'running', 'done') order by id desc limit 1
  `;
  if (same) {
    // The same simulation: reuse it, under Jack's roster key as it reads now (news that didn't
    // change the simulation, or a new key format), so the roster check doesn't queue it again.
    await db()`
      update sim_jobs set roster_key = ${ctx.rosterKey}, waiver_fingerprint = ${ctx.waiverFingerprint},
        watch_key = ${ctx.watchKey ?? null}
      where id = ${same.id}
    `;
    if (same.status !== "done") await startWorker();
    return same.id;
  }
  // A full job replaces every live job (it checks the asked trades too); an asked one replaces
  // only an earlier asked one, and runs first (runners take the newest job).
  const askedOnly = ctx.askedOnly ?? false;
  // The opening moves (and any Jack asked for) get the first groups and their seasons first;
  // the moves he acts on are checked to the top tier's precision (ADR-060).
  const groups = groupsOf(
    moves.map((m) => m.key),
    top,
  );
  // One transaction: a job stored without its groups would wait forever (nothing hands it out).
  const id = await db().begin(async (sql) => {
    await sql`update sim_jobs set status = 'superseded', updated_at = now()
      where status in ('queued', 'running') and (asked_only or ${!askedOnly})`;
    const [row] = await sql<{ id: number }[]>`
      insert into sim_jobs ${sql({
        trigger: ctx.trigger,
        team_id: ctx.teamId,
        scoring_period: ctx.scoringPeriod,
        read_at: new Date(ctx.readAt),
        fingerprint,
        // Compressed (each runner reads them; database transfer): the jsonb columns stay empty.
        setup: sql.json({} as never),
        moves: sql.json([] as never),
        setup_gz: pack(wire),
        moves_gz: pack(moves),
        n_moves: moves.length,
        waiver_fingerprint: ctx.waiverFingerprint,
        roster_key: ctx.rosterKey,
        watch_key: ctx.watchKey ?? null,
        replays: REPLAYS,
        chunk_seasons: CHUNK_SEASONS,
        max_chunks: MAX_CHUNKS,
        active: [],
        meta: sql.json(ctx.meta as never),
        asked_only: askedOnly,
      })}
      returning id
    `;
    let start = 0;
    const rows = groups.map((keys, grp) => {
      const tier: Tier = start < top ? TOP_TIER : REST_TIER;
      const row_ = {
        job_id: row!.id,
        grp,
        prio: start < leading ? 1 : 2,
        keys,
        active: keys,
        target_2se: tier.target2se,
        min_seasons: tier.minSeasons,
        // Group 0 also carries the base run (the Outlook) to its minimum.
        max_seasons: grp === 0 ? Math.max(tier.maxSeasons, MIN_BASE_SEASONS) : tier.maxSeasons,
      };
      start += keys.length;
      return row_;
    });
    await sql`insert into sim_groups ${sql(rows)}`;
    return row!.id;
  });
  await startWorker();
  return id;
}

/**
 * Start the worker unless simulation runners are already working (they pick up the newest job)
 * or waiting for a job being built (they take it when it's stored).
 */
async function startWorker() {
  const [busy] = await db()`
    select 1 from sim_jobs where last_worker_at > now() - interval '45 seconds'
    union all
    select 1 from job_locks where name = ${SIM_LOCK} and until > now()
    limit 1
  `;
  if (!busy) await dispatchWorker().catch(() => false);
}

/** When this instance last looked for work waiting without a runner (ms). */
let ensuredAt = 0;

/**
 * The fallback for a missed dispatch (the workflow has no schedule: it woke Neon 96 times a
 * day, docs/COMPUTE.md §10): work waiting with no runner up starts a run. Callers already have
 * the database awake; at most every `everyMs` per instance. True when it dispatched.
 */
export async function ensureWorker(everyMs = 10 * 60_000): Promise<boolean> {
  if (Date.now() - ensuredAt < everyMs) return false;
  ensuredAt = Date.now();
  if (!(await hasWork()) && !(await hasTasks())) return false;
  const [busy] = await db()`
    select 1 from sim_jobs where last_worker_at > now() - interval '45 seconds'
    union all
    select 1 from job_locks where name in (${SIM_LOCK}, ${POLL_LOCK}) and until > now()
    limit 1
  `;
  return busy ? false : dispatchWorker().catch(() => false);
}

/** Is there work for a runner? (Cheap: one query.) */
export async function hasWork(): Promise<boolean> {
  const rows = await db()`
    select 1 from sim_jobs j join sim_groups g on g.job_id = j.id
    where j.status in ('queued', 'running') and g.next_chunk < g.max_seasons / j.chunk_seasons
      and (cardinality(g.active) > 0 or (g.grp = 0 and g.next_chunk < ${MIN_BASE_CHUNKS}))
    limit 1
  `;
  return rows.length > 0;
}

export interface Assignment {
  jobId: number;
  group: number;
  teamId: number;
  replays: number;
  chunkSeasons: number;
  chunks: number[];
  active: string[];
  /** Only when the runner doesn't have this job (or all its moves) yet. */
  setup?: WireInput;
  moves?: WireMove[];
}

/**
 * Hand a runner its next chunks of the newest live job, for the most important group under its
 * limit of chunks out (none when nothing's left to run). `have`/`haveMoves`: the job and how
 * many of its moves the runner holds, so the input isn't sent again.
 */
export async function nextAssignment(
  count: number,
  have: number | null,
  haveMoves: number | null = null,
): Promise<Assignment | null> {
  // Small rows only: this runs for every assignment (Vercel CPU, docs/COMPUTE.md).
  const [job] = await db()<
    {
      id: number;
      team_id: number;
      replays: number;
      chunk_seasons: number;
      max_chunks: number;
    }[]
  >`
    select id, team_id, replays, chunk_seasons, max_chunks
    from sim_jobs where status in ('queued', 'running')
    order by id desc limit 1
  `;
  if (!job) return null;
  const groups = await db()<(SimGroup & { n_keys: number })[]>`
    select grp, prio, cardinality(active) as n_active, cardinality(keys) as n_keys, next_chunk,
      posted, min_seasons / ${job.chunk_seasons} as min_chunks,
      max_seasons / ${job.chunk_seasons} as max_chunks
    from sim_groups where job_id = ${job.id} order by prio, grp
  `;
  const g = pickGroup(groups, MIN_BASE_CHUNKS);
  if (!g) return null;
  // Atomic and never capped, so concurrent runners get disjoint chunks; past the cap is ignored.
  const [taken] = await db()<{ next_chunk: number; active: string[] }[]>`
    update sim_groups set next_chunk = next_chunk + ${count}
    where job_id = ${job.id} and grp = ${g.grp} and next_chunk < ${g.max_chunks}
    returning next_chunk, active
  `;
  if (!taken) return null;
  await db()`
    update sim_jobs set status = 'running', last_worker_at = now(), updated_at = now(),
      started_at = coalesce(started_at, now())
    where id = ${job.id}
  `;
  const chunks = Array.from({ length: count }, (_, i) => taken.next_chunk - count + i).filter(
    (c) => c < g.max_chunks,
  );
  const nMoves = groups.reduce((a, x) => a + x.n_keys, 0);
  // The id is a bigint, which the database client returns as a string.
  const fresh = have !== Number(job.id) || (haveMoves != null && haveMoves !== nMoves);
  const input = fresh ? await jobPayload(job.id) : null;
  return {
    jobId: job.id,
    group: g.grp,
    teamId: job.team_id,
    replays: job.replays,
    chunkSeasons: job.chunk_seasons,
    chunks,
    active: taken.active,
    ...(input ? { setup: input.setup, moves: input.moves } : {}),
  };
}

/**
 * A job's setup and moves, unpacked; kept per server instance (runners ask for the same job at
 * once), so most of a job's runners cost no database read.
 */
const payloads = new Map<number, Promise<{ setup: WireInput; moves: WireMove[] }>>();
function jobPayload(jobId: number): Promise<{ setup: WireInput; moves: WireMove[] }> {
  let p = payloads.get(jobId);
  if (!p) {
    p = db()<
      { setup: WireInput; moves: WireMove[]; setup_gz: string | null; moves_gz: string | null }[]
    >`select setup, moves, setup_gz, moves_gz from sim_jobs where id = ${jobId}`.then(([r]) => ({
      // Jobs stored before compression keep jsonb.
      setup: r!.setup_gz ? unpack<WireInput>(r!.setup_gz) : r!.setup,
      moves: r!.moves_gz ? unpack<WireMove[]>(r!.moves_gz) : r!.moves,
    }));
    p.catch(() => payloads.delete(jobId));
    payloads.set(jobId, p);
    for (const id of payloads.keys()) if (payloads.size > 2 && id !== jobId) payloads.delete(id);
  }
  return p;
}

/**
 * A runner's next chunks, or what to do instead: "wait" while a job is being built (a task is
 * under way; the runner asks again later), "leave" when there's nothing.
 */
export async function assignOrWait(
  count: number,
  have: number | null,
  haveMoves: number | null,
): Promise<Assignment | "wait" | "leave"> {
  const cpu0 = process.cpuUsage();
  const a = await nextAssignment(count, have, haveMoves);
  if (a) {
    await addJobCpu(a.jobId, cpu0);
    return a;
  }
  if (!(await hasTasks()) && !(await chunksOut())) return "leave";
  // Waiting runners count as busy, so the job they wait for doesn't start another run. Short,
  // so a runner that leaves doesn't hold it long (waiting runners ask every 20 s).
  await heartbeat(SIM_LOCK, 30);
  return "wait";
}

/**
 * A running job still has chunks out. Racing (ADR-063) can promote moves when they come back,
 * so runners wait for them rather than leave (Nov 16: half the runners left a job minutes
 * before its promotions, and the rest took twice as long).
 */
async function chunksOut(): Promise<boolean> {
  const rows = await db()`
    select 1 from sim_jobs j join sim_groups g on g.job_id = j.id
    where j.status = 'running' and g.posted < least(g.next_chunk, g.max_seasons / j.chunk_seasons)
    limit 1
  `;
  return rows.length > 0;
}

/** The group a chunk is for, when a runner from before groups doesn't say. */
export async function groupOf(jobId: number, result: ChunkResult): Promise<number> {
  const key = Object.keys(result.moves)[0];
  if (!key) return 0;
  const [g] = await db()<{ grp: number }[]>`
    select grp from sim_groups where job_id = ${jobId} and ${key} = any(keys) limit 1
  `;
  return g?.grp ?? 0;
}

/**
 * Store a runner's chunks: each move's sums, and the base run's (the same in every group, so
 * the first copy of a chunk counts). The checks update when every chunk out is back, and
 * otherwise at most every few seconds.
 */
export async function postChunks(
  jobId: number,
  group: number,
  results: ChunkResult[],
): Promise<{ done: boolean }> {
  const rows = results.flatMap((r) =>
    Object.entries(r.moves).map(([key, m]) => ({
      job_id: jobId,
      key,
      chunk: r.chunk,
      n: m.title.n,
      title_s: m.title.sum,
      title_q: m.title.sumsq,
      playoffs_s: m.playoffs.sum,
      playoffs_q: m.playoffs.sumsq,
      seed1_s: m.seed1.sum,
      seed1_q: m.seed1.sumsq,
      bye_s: m.bye.sum,
      bye_q: m.bye.sumsq,
      wins_s: m.wins.sum,
      wins_q: m.wins.sumsq,
    })),
  );
  if (rows.length) await db()`insert into sim_move_sums ${db()(rows)} on conflict do nothing`;
  await db()`
    insert into sim_chunks ${db()(
      results.map((r) => ({
        job_id: jobId,
        chunk: r.chunk,
        result: db().json({ ...r, moves: {} } as never),
      })),
    )}
    on conflict do nothing
  `;
  // A chunk posted again (a runner retrying after a lost answer) counts once.
  await db()`
    with fresh as (
      insert into sim_posts ${db()(results.map((r) => ({ job_id: jobId, grp: group, chunk: r.chunk })))}
      on conflict do nothing returning 1
    )
    update sim_groups set posted = posted + (select count(*) from fresh)
    where job_id = ${jobId} and grp = ${group}
  `;
  const [state] = await db()<{ back: boolean }[]>`
    select bool_and(g.posted >= least(g.next_chunk, g.max_seasons / j.chunk_seasons)) as back
    from sim_groups g join sim_jobs j on j.id = g.job_id where g.job_id = ${jobId}
  `;
  if (!state?.back) {
    const [due] = await db()`
      update sim_jobs set refreshed_at = now()
      where id = ${jobId} and (refreshed_at is null
        or refreshed_at < now() - ${`${saverOn() ? SAVER_REFRESH_GAP_S : REFRESH_GAP_S} seconds`}::interval)
      returning id
    `;
    if (!due) return { done: false };
  }
  return refreshJob(jobId);
}

/** Every move's summed differences so far (summed in the database: one row per move). */
/**
 * Sums of moves this instance saw settled, per job (Neon transfer, Nov 16): later refreshes read
 * only the rest. A chunk still in flight may add to a settled move, so a job's last refresh reads
 * everything again.
 */
const settledSums: { jobId: number; sums: Map<string, MoveSums> } = { jobId: 0, sums: new Map() };

async function moveSums(jobId: number, skip: string[] = []): Promise<Map<string, MoveSums>> {
  const rows = await db()<
    {
      key: string;
      n: number;
      title_s: number;
      title_q: number;
      playoffs_s: number;
      playoffs_q: number;
      seed1_s: number;
      seed1_q: number;
      bye_s: number;
      bye_q: number;
      wins_s: number;
      wins_q: number;
    }[]
  >`
    select key, sum(n)::float8 as n,
      sum(title_s) as title_s, sum(title_q) as title_q,
      sum(playoffs_s) as playoffs_s, sum(playoffs_q) as playoffs_q,
      sum(seed1_s) as seed1_s, sum(seed1_q) as seed1_q,
      sum(bye_s) as bye_s, sum(bye_q) as bye_q,
      sum(wins_s) as wins_s, sum(wins_q) as wins_q
    from sim_move_sums where job_id = ${jobId} and key <> all(${skip}) group by key
  `;
  const m = (n: number, sum: number, sumsq: number) => ({ n, sum, sumsq });
  return new Map(
    rows.map((r) => [
      r.key,
      {
        title: m(r.n, r.title_s, r.title_q),
        playoffs: m(r.n, r.playoffs_s, r.playoffs_q),
        seed1: m(r.n, r.seed1_s, r.seed1_q),
        bye: m(r.n, r.bye_s, r.bye_q),
        wins: m(r.n, r.wins_s, r.wins_q),
      },
    ]),
  );
}

/**
 * Head to head for these pairs, summed in the database over each pair's shared chunks: one
 * small row per pair (Nov 16: fetching every move's per-chunk means each refresh cost tens of
 * MB of database transfer per job).
 */
async function pairSums(jobId: number, pairs: [string, string][]): Promise<PairSums[]> {
  if (!pairs.length) return [];
  return db()<PairSums[]>`
    select p.a, p.b, count(*)::int as n,
      sum(x.title_s / x.n - y.title_s / y.n) as s,
      sum((x.title_s / x.n - y.title_s / y.n) ^ 2) as q
    from unnest(${pairs.map(([a]) => a)}::text[], ${pairs.map(([, b]) => b)}::text[]) as p(a, b)
    join sim_move_sums x on x.job_id = ${jobId} and x.key = p.a and x.n > 0
    join sim_move_sums y on y.job_id = ${jobId} and y.key = p.b and y.chunk = x.chunk and y.n > 0
    group by p.a, p.b
  `;
}

/** Each contender's mean title difference in each of its chunks (for P(best), at the end). */
async function titleMeans(
  jobId: number,
  keys: string[],
): Promise<Map<string, Map<number, number>>> {
  const out = new Map<string, Map<number, number>>();
  if (keys.length < 2) return out;
  const rows = await db()<{ key: string; chunk: number; m: number }[]>`
    select key, chunk, title_s / n as m from sim_move_sums
    where job_id = ${jobId} and key = any(${keys}) and n > 0
  `;
  for (const r of rows) {
    if (!out.has(r.key)) out.set(r.key, new Map());
    out.get(r.key)!.set(r.chunk, r.m);
  }
  return out;
}

/**
 * Racing (ADR-063): move the promoted moves into new, deeper groups. One refresh at a time per
 * job (a lock), reading the groups again inside it, so two refreshes never move a move twice.
 * Returns whether any moved.
 */
async function promote(
  jobId: number,
  promo: Map<string, Tier>,
  chunkSeasons: number,
): Promise<boolean> {
  return db().begin(async (sql) => {
    await sql`select pg_advisory_xact_lock(${jobId})`;
    const groups = await sql<GroupKeys[]>`
      select grp, keys, active, next_chunk, max_seasons, promoted
      from sim_groups where job_id = ${jobId}
    `;
    const { update, add } = promoteGroups(groups, promo, chunkSeasons);
    if (!update.length && !add.length) return false;
    for (const g of update)
      await sql`update sim_groups set keys = ${g.keys}, active = ${g.active}
        where job_id = ${jobId} and grp = ${g.grp}`;
    if (add.length)
      await sql`insert into sim_groups ${sql(add.map((g) => ({ job_id: jobId, ...g })))}`;
    return true;
  });
}

/** The base run so far: every team's odds (weighted by seasons) and Jack's own outcomes. */
async function baseRun(jobId: number) {
  const outlook = await db()<SimTeamResult[]>`
    select (t->>'teamId')::int as "teamId",
      sum(s * (t->>'expWins')::float8) / sum(s) as "expWins",
      sum(s * (t->>'expPointsFor')::float8) / sum(s) as "expPointsFor",
      sum(s * (t->>'playoffs')::float8) / sum(s) as playoffs,
      sum(s * (t->>'seed1')::float8) / sum(s) as seed1,
      sum(s * coalesce((t->>'bye')::float8, 0)) / sum(s) as bye,
      sum(s * (t->>'final')::float8) / sum(s) as final,
      sum(s * (t->>'champ')::float8) / sum(s) as champ,
      sum(s * coalesce((t->>'champBye')::float8, 0)) / sum(s) as "champBye"
    from (
      select (result->>'seasons')::float8 as s, result->'outlook' as o
      from sim_chunks where job_id = ${jobId}
    ) c, jsonb_array_elements(c.o) t
    group by 1
  `;
  const [b] = await db()<
    { seasons: number; title: number; playoffs: number; seed1: number; bye: number; wins: number }[]
  >`
    select coalesce(sum((result->>'seasons')::float8), 0) as seasons,
      coalesce(sum((result->'base'->>'title')::float8), 0) as title,
      coalesce(sum((result->'base'->>'playoffs')::float8), 0) as playoffs,
      coalesce(sum((result->'base'->>'seed1')::float8), 0) as seed1,
      coalesce(sum((result->'base'->>'bye')::float8), 0) as bye,
      coalesce(sum((result->'base'->>'wins')::float8), 0) as wins
    from sim_chunks where job_id = ${jobId}
  `;
  const seasons = b?.seasons ?? 0;
  const avg = (x: number | undefined) => (seasons ? (x ?? 0) / seasons : 0);
  return {
    outlook,
    base: {
      seasons,
      title: avg(b?.title),
      playoffs: avg(b?.playoffs),
      seed1: avg(b?.seed1),
      bye: avg(b?.bye),
      wins: avg(b?.wins),
    },
  };
}

async function refreshJob(jobId: number, closing = false): Promise<{ done: boolean }> {
  const [job] = await db()<JobRow[]>`
    select id, status, asked_only, trigger, team_id, scoring_period, read_at, waiver_fingerprint,
      roster_key, replays, chunk_seasons, max_chunks, outlook_run_id, meta
    from sim_jobs where id = ${jobId}
  `;
  if (!job) return { done: true };
  const loadGroups = () => db()<GroupRow[]>`
    select grp, prio, keys, active, cardinality(active) as n_active, next_chunk, posted,
      target_2se, min_seasons, max_seasons, promoted, min_seasons / ${job.chunk_seasons} as min_chunks,
      max_seasons / ${job.chunk_seasons} as max_chunks
    from sim_groups where job_id = ${jobId} order by prio, grp
  `;
  let groups = await loadGroups();
  const { outlook, base } = await baseRun(jobId);
  if (!base.seasons) return { done: job.status === "done" };
  if (settledSums.jobId !== jobId) Object.assign(settledSums, { jobId, sums: new Map() });
  const known = settledSums.sums;
  let sums = new Map([...known, ...(await moveSums(jobId, [...known.keys()]))]);
  // Each move is checked to its group's precision (ADR-060), or to less once it's out of its
  // race (`lowered`: ADR-063 racing elimination).
  const tierOf = (gs: GroupRow[], lowered = new Map<string, Tier>()) => {
    const tiers = new Map<string, Tier>(
      gs.flatMap((g) =>
        g.keys.map((k) => [
          k,
          {
            target2se: lowered.get(k)?.target2se ?? g.target_2se,
            minSeasons: g.min_seasons,
            maxSeasons: g.max_seasons,
          },
        ]),
      ),
    );
    return (k: string) => tiers.get(k) ?? TOP_TIER;
  };
  const effectsOf = (gs: GroupRow[], lowered?: Map<string, Tier>) =>
    effectsFromSums(
      gs.flatMap((g) => g.keys),
      sums,
      tierOf(gs, lowered),
    );
  let effects = effectsOf(groups);
  // Waiver moves still in play, compared head to head (trade ideas are compared on their own).
  let h2h = headToHeadFromSums(await pairSums(jobId, pairsNeeded(effects)));
  // Racing (ADR-063): moves still in reach of a card's best drop, or of Jack's best move, go
  // deeper. Not while closing a job whose runners went quiet (it would never finish).
  if (job.status === "running" && !job.asked_only && !closing) {
    const promo = promotions(effects, tierOf(groups), h2h);
    if (promo.size && (await promote(jobId, promo, job.chunk_seasons))) {
      groups = await loadGroups();
      effects = effectsOf(groups);
      h2h = headToHeadFromSums(await pairSums(jobId, pairsNeeded(effects)));
      await startWorker();
    }
  }
  // Racing elimination: a promoted move clearly behind its race's leader stops needing that
  // race's precision.
  const racing = new Map(
    groups
      .filter((g) => g.promoted)
      .flatMap((g) =>
        g.keys.map((k) => [
          k,
          { target2se: g.target_2se, minSeasons: g.min_seasons, maxSeasons: g.max_seasons },
        ]),
      ),
  );
  const lowered = racingTargets(effects, (k) => racing.get(k) ?? null, h2h);
  if (lowered.size) effects = effectsOf(groups, lowered);
  // The drop each card opens on.
  markPicks(effects, h2h);

  // Each group keeps only its moves still getting seasons.
  const active = new Set(effects.filter((e) => e.active).map((e) => e.key));
  const next = groups.map((g) => {
    const still = g.active.filter((k) => active.has(k));
    return { ...g, active: still, n_active: still.length };
  });
  // Moves that stopped getting seasons since the last refresh are settled.
  const settled = new Set(groups.flatMap((g) => g.active.filter((k) => !active.has(k))));
  for (const [i, g] of next.entries()) {
    if (g.active.length === groups[i]!.active.length) continue;
    await db()`update sim_groups set active = ${g.active} where job_id = ${jobId} and grp = ${g.grp}`;
  }
  const noMoreToIssue = next.every((g) => !groupHasWork(g));
  const allBack = next.every((g) => g.posted >= Math.min(g.next_chunk, g.max_chunks));
  const done = job.status !== "superseded" && noMoreToIssue && (allBack || closing);
  // The last refresh reads every move's sums again (a chunk in flight may have added to one
  // remembered as settled); until then, settled moves' sums are remembered.
  if (done && known.size) {
    sums = await moveSums(jobId);
    effects = effectsOf(groups, lowered);
    markPicks(effects, h2h);
  } else
    for (const e of effects) if (!e.active && sums.has(e.key)) known.set(e.key, sums.get(e.key)!);

  // "Best" is among waiver moves (trade ideas are checked too, but compared on their own),
  // computed once the job is done (each contender's every chunk: kept off the refreshes).
  if (done) {
    const contenders = contendersOf(
      effects,
      new Set(effects.filter((e) => addOf(e.key) != null).map((e) => e.key)),
    );
    withPBest(
      effects,
      contenders,
      await titleMeans(
        jobId,
        contenders.map((e) => e.key),
      ),
    );
  }

  // The Outlook: every team's odds from the base run so far.
  const meta = new Map(job.meta.map((t) => [t.teamId, t]));
  const results: OutlookTeam[] = outlook
    .map((r) => ({ ...meta.get(r.teamId)!, ...r }))
    .sort((a, b) => b.champ - a.champ);
  let runId = job.outlook_run_id;
  if (job.status !== "superseded" && !job.asked_only) {
    if (runId == null) {
      const [r] = await db()<{ id: number }[]>`
        insert into outlook_runs (run_at, scoring_period, seasons, results, trigger, status, updated_at)
        values (${job.read_at}, ${job.scoring_period}, ${base.seasons}, ${db().json(results as never)},
          ${job.trigger}, ${done ? "final" : "running"}, now())
        returning id
      `;
      runId = r!.id;
    } else {
      await db()`
        update outlook_runs set seasons = ${base.seasons}, results = ${db().json(results as never)},
          status = ${done ? "final" : "running"}, updated_at = now()
        where id = ${runId}
      `;
    }
    const value: DeepChecks = {
      jobId,
      rosterKey: job.roster_key ?? "",
      waiverFingerprint: job.waiver_fingerprint ?? "",
      seasons: base.seasons,
      base,
      effects,
      final: done,
      at: new Date().toISOString(),
    };
    await writeView(DEEP_KEY, job.waiver_fingerprint ?? "", value, 0);
  }
  if (job.status !== "superseded") {
    // An asked job's numbers so far, for the trades' simulate buttons only (no Outlook).
    if (job.asked_only)
      await writeView(ASKED_KEY, "", { jobId, rosterKey: job.roster_key ?? "", effects }, 0);
    // Each move's settled numbers, kept while later checks run (every move once the job's done,
    // for the final P(best)).
    await storeSettled(
      jobId,
      job.roster_key ?? "",
      effects.filter((e) => e.seasons > 0 && (done || settled.has(e.key))),
    );
  }
  await db()`
    update sim_jobs set outlook_run_id = ${runId}, refreshed_at = now(),
      status = ${done ? "done" : job.status === "queued" ? "running" : job.status},
      updated_at = now(),
      outlook_at = coalesce(outlook_at, case when ${base.seasons >= MIN_BASE_SEASONS} then now() end),
      done_at = case when ${done} then coalesce(done_at, now()) else done_at end
    where id = ${jobId}
  `;
  return { done };
}

/** When this instance last looked for quiet jobs (ms). */
let quietCheckedAt = 0;

/**
 * Close jobs whose runners went quiet with what they have: a runner that died holding chunks
 * would otherwise leave its job running until the next one replaces it (its Outlook never
 * final, P(best) never computed). Callers already have the database awake (the gameday and
 * nightly jobs, the Moves poll); at most every `everyMs` per instance. Returns how many
 * live jobs have had no runner at all for 15 minutes (the worker isn't starting).
 */
export async function closeQuietJobs(everyMs = 0): Promise<{ closed: number; unstarted: number }> {
  if (!dbConfigured() || Date.now() - quietCheckedAt < everyMs) return { closed: 0, unstarted: 0 };
  quietCheckedAt = Date.now();
  const quiet = await db()<{ id: number }[]>`
    select id from sim_jobs where status = 'running'
      and coalesce(last_worker_at, created_at) < now() - ${`${STALE_MS / 1000} seconds`}::interval
      and not exists (
        select 1 from sim_jobs o
        where o.last_worker_at > now() - ${`${STALE_MS / 1000} seconds`}::interval
      )
  `;
  for (const j of quiet) await refreshJob(j.id, true);
  const [u] = await db()<{ n: number }[]>`
    select count(*)::int as n from sim_jobs
    where status = 'queued' and created_at < now() - interval '15 minutes'
  `;
  return { closed: quiet.length, unstarted: u?.n ?? 0 };
}

/** Add a worker request's Vercel CPU to its job (what the worker costs Vercel per job). */
export async function addJobCpu(jobId: number, since: NodeJS.CpuUsage): Promise<void> {
  const u = process.cpuUsage(since);
  const ms = Math.round((u.user + u.system) / 1000);
  await db()`update sim_jobs set vercel_cpu_ms = vercel_cpu_ms + ${ms} where id = ${jobId}`.catch(
    () => {},
  );
}

/**
 * Delete jobs older than two days and their chunks (nightly), keeping the last finished one,
 * and moves' results not settled in two weeks.
 */
export async function pruneSimJobs(): Promise<number> {
  if (!dbConfigured()) return 0;
  // Their timings are kept (Settings → Performance) as they go.
  const rows = await db()`
    with gone as (
      delete from sim_jobs where created_at < now() - interval '2 days'
        and id <> coalesce((select max(id) from sim_jobs where status = 'done' and not asked_only), 0)
      returning id, created_at, status, trigger, read_at, started_at, outlook_at, done_at,
        n_moves, asked_only, vercel_cpu_ms
    )
    insert into sim_job_history
      select id, created_at, status, trigger, read_at, started_at, outlook_at, done_at, n_moves,
        asked_only, vercel_cpu_ms
      from gone
    on conflict (id) do nothing
    returning id
  `;
  // CPU measurements are kept for 30 days (Vercel's window).
  await db()`delete from cpu_log where ran_at < now() - interval '30 days'`;
  // Moves not checked in two weeks (gone from every list; the Free agents tab reads them all).
  await db()`delete from move_results where settled_at < now() - interval '14 days'`;
  return rows.length;
}

/** Store moves' settled results (a newer job's result is never replaced by an older one's). */
async function storeSettled(jobId: number, rosterKey: string, effects: DeepEffect[]) {
  if (!effects.length) return;
  await db()`
    insert into move_results ${db()(
      effects.map((e) => ({
        key: e.key,
        job_id: jobId,
        roster_key: rosterKey,
        effect: db().json(e as never),
      })),
    )}
    on conflict (key) do update set job_id = excluded.job_id, roster_key = excluded.roster_key,
      effect = excluded.effect, settled_at = now()
    where move_results.job_id <= excluded.job_id
  `;
}

/**
 * The latest worker job, with its results when the stored deep checks are this job's. Asked
 * jobs only with `withAsked` (the simulate buttons): the pages follow the full job.
 */
/**
 * A deep-checks row cut in the database (Neon transfer, Nov 16): the job id, only the effects
 * for these move keys (or these adds' moves), and how many effects have settled.
 */
async function deepRow(
  viewKey: string,
  only?: { keys?: string[]; adds?: string[] },
): Promise<{ jobId: number; effects: DeepEffect[]; settled: number } | null> {
  if (!only) {
    const v = await readView<Pick<DeepChecks, "jobId" | "effects">>(viewKey);
    if (!v) return null;
    const effects = v.value.effects;
    return { jobId: v.value.jobId, effects, settled: effects.filter((e) => !e.active).length };
  }
  const match = only.keys
    ? db()`e->>'key' = any(${only.keys})`
    : db()`split_part(e->>'key', ':', 1) = any(${only.adds ?? []})`;
  const [r] = await db()<{ job_id: number; effects: DeepEffect[]; settled: number }[]>`
    select (value->>'jobId')::int as job_id,
      coalesce((select jsonb_agg(e) from jsonb_array_elements(value->'effects') e
        where ${match}), '[]'::jsonb) as effects,
      (select count(*) from jsonb_array_elements(value->'effects') e
        where (e->>'active') is distinct from 'true')::int as settled
    from view_cache where key = ${viewKey}
  `;
  return r ? { jobId: r.job_id, effects: r.effects, settled: r.settled } : null;
}

/**
 * The latest job and its deep checks. `only`: just these move keys (or adds), cut in the
 * database; polls and cards pass it (the full row is ~100 KB).
 */
export async function liveJob(
  withAsked = false,
  only?: { keys?: string[]; adds?: string[] },
): Promise<
  | (LiveJob & {
      trigger: string | null;
      createdAt: Date;
      settled: number;
      total: number;
      version: string;
    })
  | null
> {
  if (!dbConfigured()) return null;
  const [[j], deep, asked] = await Promise.all([
    db()<
      {
        id: number;
        status: string;
        trigger: string | null;
        roster_key: string | null;
        created_at: Date;
        refreshed_at: Date | null;
      }[]
    >`
      select id, status, trigger, roster_key, created_at, refreshed_at from sim_jobs
      where status <> 'superseded' and (${withAsked} or not asked_only) order by id desc limit 1
    `,
    deepRow(DEEP_KEY, only),
    withAsked ? deepRow(ASKED_KEY, only).catch(() => null) : null,
  ]);
  if (!j) return null;
  // As numbers: the job's id comes back as a string, a cut row's as a number.
  const mine = [deep, asked].find((d) => d != null && Number(d.jobId) === Number(j.id)) ?? null;
  const effects = mine ? new Map(mine.effects.map((e) => [e.key, e])) : null;
  const keys = await db()<{ n: number }[]>`
    select coalesce(sum(cardinality(keys)), 0)::int as n from sim_groups where job_id = ${j.id}
  `;
  return {
    id: j.id,
    rosterKey: j.roster_key ?? "",
    live: j.status === "queued" || j.status === "running",
    final: j.status === "done",
    effects,
    trigger: j.trigger,
    createdAt: j.created_at,
    settled: mine?.settled ?? 0,
    total: keys[0]?.n ?? 0,
    version: versionOf(j),
  };
}

/** What a page's deep checks were read at: the latest job and when it last refreshed. */
const versionOf = (j: { id: number; status: string; refreshed_at: Date | null }) =>
  `${j.id}:${j.status}:${j.refreshed_at?.getTime() ?? 0}`;

/**
 * The deep checks' version now (one small row): a poll whose page already has it skips the
 * numbers (database transfer, Nov 16).
 */
export async function deepVersion(): Promise<string | null> {
  if (!dbConfigured()) return null;
  const [j] = await db()<{ id: number; status: string; refreshed_at: Date | null }[]>`
    select id, status, refreshed_at from sim_jobs
    where status <> 'superseded' and not asked_only order by id desc limit 1
  `;
  return j ? versionOf(j) : null;
}

/**
 * Each add's best checked move for the Free agents tab (its card's pick, else the most title
 * odds): from the settled results and the job under way, chosen as on Moves
 * (lib/nba/move-shown.ts).
 */
export async function bestChecksByAdd(
  addIds: number[],
  rosterNow: string,
): Promise<{
  byAdd: Map<number, { key: string; state: ShownState; effect: DeepEffect }>;
  live: boolean;
}> {
  const byAdd = new Map<number, { key: string; state: ShownState; effect: DeepEffect }>();
  if (!dbConfigured() || !addIds.length) return { byAdd, live: false };
  const ids = new Set(addIds.map(String));
  const [job, rows] = await Promise.all([
    liveJob(false, { adds: [...ids] }),
    db()<{ key: string; roster_key: string; effect: DeepEffect }[]>`
      select key, roster_key, effect from move_results
      where split_part(key, ':', 1) = any(${[...ids]})
    `,
  ]);
  const last = new Map(rows.map((r) => [r.key, { rosterKey: r.roster_key, effect: r.effect }]));
  const keys = new Set([
    ...last.keys(),
    ...[...(job?.effects?.keys() ?? [])].filter((k) => ids.has(k.split(":")[0]!)),
  ]);
  for (const key of keys) {
    const s = chooseShown(key, job, last.get(key) ?? null, rosterNow);
    if (!s.effect || s.effect.seasons <= 0) continue;
    const add = Number(key.split(":")[0]);
    const cur = byAdd.get(add);
    // The card's pick first (lib/nba/deep-check.ts pickDrop), then the most title odds.
    const rank = (e: DeepEffect) => [Number(e.pick ?? false), e.title.d] as const;
    const [p, t] = rank(s.effect);
    if (!cur || p > rank(cur.effect)[0] || (p === rank(cur.effect)[0] && t > rank(cur.effect)[1]))
      byAdd.set(add, { key, state: s.state, effect: s.effect });
  }
  return { byAdd, live: job?.live ?? false };
}

/** Deep checks for these move keys as a page shows them (lib/nba/move-shown.ts). */
export async function deepChecksFor(keys: string[], rosterNow: string): Promise<DeepView> {
  const [job, last] = await Promise.all([liveJob(false, { keys }), settledResults(keys)]);
  return deepView(keys, job, last, rosterNow);
}

/**
 * The season simulation of an IR return's other cuts (ADR-080), each against the planned cut,
 * and the outlook that makes it. Undefined when no one on IR can play now; no effects before a
 * job has checked them.
 */
export async function cutChecks(
  plan: ReturnPlan[],
  data: Pick<Awaited<ReturnType<typeof outlookSetup>>["data"], "injuries"> & {
    ahead: { me: { id: number; roster: Parameters<typeof rosterKeyOf>[0] } };
  },
): Promise<CutSims | undefined> {
  const cuts = cutsToCheck(plan);
  if (!cuts.length || !dbConfigured()) return undefined;
  const { me } = data.ahead;
  const [{ sims }, outlook] = await Promise.all([
    deepChecksFor(cuts.map(cutKey), rosterKeyOf(me.roster, data.injuries)),
    latestOutlook(),
  ]);
  const o = outlook?.results.find((r) => r.teamId === me.id);
  return {
    effects: new Map(cuts.flatMap((c) => (sims[cutKey(c)] ? [[c.drop, sims[cutKey(c)]!]] : []))),
    outlook: o ? { title: o.champ, wins: o.expWins } : null,
  };
}

/** Moves' last settled results, by key. */
export async function settledResults(keys: string[]): Promise<Map<string, SettledResult>> {
  if (!dbConfigured() || !keys.length) return new Map();
  const rows = await db()<{ key: string; roster_key: string; effect: DeepEffect }[]>`
    select key, roster_key, effect from move_results where key = any(${keys})
  `;
  return new Map(rows.map((r) => [r.key, { rosterKey: r.roster_key, effect: r.effect }]));
}

/**
 * Jack asked for a deep check of one move (a drop he picked): the job under way has it, or a
 * new job puts it first.
 */
export async function requestMoveCheck(key: string): Promise<number | null> {
  if (!dbConfigured()) return null;
  const [live] = await db()<{ id: number; has: boolean }[]>`
    select id,
      exists (select 1 from sim_groups g where g.job_id = j.id and ${key} = any(g.keys)) as has
    from sim_jobs j where status in ('queued', 'running') and not asked_only
    order by id desc limit 1
  `;
  // Already in the live job: make sure a runner is on it (e.g. after one failed to start).
  if (live?.has) {
    await startWorker();
    return live.id;
  }
  return enqueueSimJob("You asked for a deep check of a move", [key]);
}

/**
 * Jack asked to simulate these trades (the first of each ask to the top tier): the job under
 * way already has them all, or a small job of only the asked trades checks them (the Moves and
 * League numbers keep their job; the asks stay until they're settled).
 */
export async function requestTradeChecks(
  trades: { spec: TradeSpec; top: boolean }[],
  label: string,
): Promise<number | null> {
  if (!dbConfigured() || !trades.length) return null;
  const keys = await addAskedTrades(trades);
  const [live] = await db()<{ id: number; has: number }[]>`
    select id, (
      select count(distinct k)::int from sim_groups g, unnest(g.keys) k
      where g.job_id = j.id and k = any(${keys})
    ) as has
    from sim_jobs j where status in ('queued', 'running')
    order by id desc limit 1
  `;
  if (live && live.has === keys.length) {
    await startWorker();
    return live.id;
  }
  return enqueueSimJob(label, [], undefined, true);
}
