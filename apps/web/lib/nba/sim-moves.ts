// The moves a worker job checks (ADR-058), most important first, and each built as a patch on
// the season as it stands: only Jack's roster and the free-agent pool change. Pure.

import type { RosterPlayer } from "@fantasy-copilot/espn";
import type { SimPlayer, WireInput, WireMove } from "@fantasy-copilot/fantasy-core";
import { LAST_SCORING_PERIOD } from "./calendar";
import type { Tier } from "./deep-check";
import type { CutCheck } from "./il-plan";
import { SIM_FREE_AGENTS, simFreeAgents, simRoster } from "./outlook";
import { valueContext, type RankWeights, type ValueContext } from "./trade";
import { absences } from "./availability";
import {
  shownMoves,
  waiverAnalysis,
  waiverCandidates,
  type StreamOption,
  type WaiverInputs,
} from "./waivers";

/** Moves played together on the same chunks of seasons (one base run per chunk). */
export const GROUP_SIZE = 12;
/** Best moves by the points estimate checked first, whatever the page shows. */
const TOP_MOVES = 15;
/** Drops checked per add that the Moves page doesn't show (the Free agents tab's column). */
const OTHER_DROPS = 3;

export const moveKey = (o: Pick<StreamOption, "add" | "drop" | "il">) =>
  `${o.add.player.id}:${o.drop?.id ?? ""}:${o.il?.id ?? ""}`;

/**
 * Every move worth a deep check, in the order they get seasons:
 * 1. each Moves card's opening drop (the Interested list's too; the streams behind "Show
 *    more" to the rest tier), and the best by the points estimate;
 * 2. every other drop of the adds on Moves;
 * 3. for the other evaluated adds (the Free agents tab), their best few drops.
 * `first`: moves asked for by key, ahead of all of these. `leading`: how many are in 1;
 * `top`: how many of those are checked to the top precision (asked for, and the cards' opening
 * moves; ADR-060); `others`: where 3 starts (trade ideas go before it). `streamsTop: false`
 * checks the this-week streams' opening moves to the rest tier instead (the CPU saver).
 */
export function jobMoveOptions(
  a: Pick<ReturnType<typeof waiverAnalysis>, "best" | "thisWeek" | "dropOptions"> & {
    watched?: StreamOption[];
  },
  first: string[] = [],
  streamsTop = true,
): { options: StreamOption[]; leading: number; top: number; others: number } {
  const all = [...a.dropOptions.values()].flat();
  const byKey = new Map(all.map((o) => [moveKey(o), o]));
  const { best, streams, moreStreams } = shownMoves(a);
  const shown = [...best, ...streams, ...(a.watched ?? [])];
  // The streams behind "Show more": checked to the rest tier, after the cards always shown.
  const onPage = [...shown, ...moreStreams];
  const shownIds = new Set(onPage.map((o) => o.add.player.id));
  const seen = new Set<string>();
  const unique = (list: StreamOption[]) =>
    list.filter((o) => {
      const k = moveKey(o);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  const top = unique([
    ...first.flatMap((k) => byKey.get(k) ?? []),
    ...(streamsTop ? shown : [...best, ...(a.watched ?? [])]),
  ]);
  const opening = [
    ...top,
    ...unique(streamsTop ? [] : streams),
    ...unique(moreStreams),
    ...unique([...all].sort((x, y) => y.netWins - x.netWins).slice(0, TOP_MOVES)),
  ];
  const rest = unique(onPage.flatMap((o) => a.dropOptions.get(o.add.player.id) ?? []));
  const others = unique(
    [...a.dropOptions]
      .filter(([id]) => !shownIds.has(id))
      .flatMap(([, options]) => options.slice(0, OTHER_DROPS)),
  );
  return {
    options: [...opening, ...rest, ...others],
    leading: opening.length,
    top: top.length,
    others: opening.length + rest.length,
  };
}

/**
 * Split keys, in order, into groups of GROUP_SIZE; the first `top` keys (the top tier) never
 * share a group with the rest, since a group is checked to one precision.
 */
export function groupsOf(keys: string[], top = 0): string[][] {
  const out: string[][] = [];
  for (const part of [keys.slice(0, top), keys.slice(top)])
    for (let i = 0; i < part.length; i += GROUP_SIZE) out.push(part.slice(i, i + GROUP_SIZE));
  return out;
}

export interface MoveBuildArgs {
  /** The base season as the worker plays it. */
  base: WireInput;
  teamId: number;
  roster: RosterPlayer[];
  /** Every free agent (before the pool is cut to the best SIM_FREE_AGENTS). */
  freeAgents: RosterPlayer[];
  games: Parameters<typeof valueContext>[0];
  slotCounts: Record<string, number>;
  fromDay: number;
  regularWeeks: number;
  /** Known absences, including the candidate adds'. */
  injured: Map<number, { outUntil: number }>;
  /** Each add's first day on the roster (waiverCandidates); absent = `fromDay`. */
  availableFrom?: Map<number, number>;
  /** Jack's Never drop list: an IR return on his roster never cuts them. */
  noDrop?: ReadonlySet<number>;
  /** What each week counts for Jack's own cuts (ADR-083). */
  rank?: RankWeights;
}

const moveContext = (a: MoveBuildArgs): ValueContext => ({
  ...valueContext(a.games, a.slotCounts, a.fromDay, LAST_SCORING_PERIOD, a.regularWeeks, a.injured),
  rank: a.rank,
});

/**
 * Each option as a WireMove: Jack's roster with it (and whom an IR return would then cut),
 * and the free agents it takes out of or puts into the base pool. A move whose add joins after
 * the season's first day (a claim before the lock, or one clearing later) keeps the roster as it
 * is until then and swaps on that day (SimTeam.next): the dropped player still plays meanwhile.
 * One that moves a player to IR instead stays immediate, the add out until his day.
 */
export function buildWireMoves(a: MoveBuildArgs, options: StreamOption[]): WireMove[] {
  const ctx = moveContext(a);
  const pool = simFreeAgents(a.freeAgents, a.injured);
  const inBase = new Set(a.base.freeAgents.map((p) => p.id));
  let current: ReturnType<typeof simRoster> | undefined;
  return options.map((o) => {
    const roster = [
      ...a.roster
        .filter((p) => p.id !== o.drop?.id)
        .map((p) => (p.id === o.il?.id ? { ...p, slot: "IR" } : p)),
      { ...o.add.player, slot: "BE" },
    ];
    // A move worth more made just after a day's first tip swaps the day after.
    const from = Math.max(
      a.availableFrom?.get(o.add.player.id) ?? a.fromDay,
      o.timing === "afterTip" ? (o.waitDay ?? a.fromDay) + 1 : a.fromDay,
    );
    const later = from > a.fromDay;
    let injured = a.injured;
    if (later && o.il) {
      const known = a.injured.get(o.add.player.id)?.outUntil ?? 0;
      injured = new Map(a.injured).set(o.add.player.id, { outUntil: Math.max(known, from) });
    }
    let team: Omit<NonNullable<WireMove["teams"]>[number], "id"> = simRoster(
      roster,
      ctx,
      injured,
      a.noDrop,
    );
    if (later && !o.il) {
      current ??= simRoster(a.roster, ctx, a.injured, a.noDrop);
      const add = team.roster.find((p) => p.id === o.add.player.id)!;
      team = {
        ...current,
        next: {
          day: from,
          ...(o.drop ? { drop: o.drop.id } : {}),
          add,
          ...(team.irCut != null ? { irCut: team.irCut } : {}),
        },
      };
    }
    // The pool without the add and with the dropped player (from his day, when it's later: the
    // simulation puts him in then), cut to the best again.
    const dropped = o.drop && !team.next ? simFreeAgents([o.drop], a.injured) : [];
    const next = [...pool.filter((p) => p.id !== o.add.player.id), ...dropped]
      .sort((x, y) => y.fppg - x.fppg)
      .slice(0, SIM_FREE_AGENTS);
    const nextIds = new Set(next.map((p) => p.id));
    const faIn: SimPlayer[] = next.filter((p) => !inBase.has(p.id));
    return {
      key: moveKey(o),
      teams: [{ id: a.teamId, ...team }],
      faOut: [...inBase].filter((id) => !nextIds.has(id)),
      faIn,
    };
  });
}

/** A group's state in a job (sim_groups). prio 0: asked for; 1: opening moves; 2: the rest. */
export interface SimGroup {
  grp: number;
  prio: number;
  /** How many of its moves still get seasons. */
  n_active: number;
  next_chunk: number;
  posted: number;
  /** Its tier's season limits, in chunks (ADR-060). */
  min_chunks: number;
  max_chunks: number;
}

/** Can this group take more chunks? Group 0 also carries the base run to its minimum. */
export const hasChunksLeft = (g: SimGroup, minBaseChunks: number) =>
  g.next_chunk < g.max_chunks && (g.n_active > 0 || (g.grp === 0 && g.next_chunk < minBaseChunks));

/** A group as racing reads it (sim_groups). */
export interface GroupKeys {
  grp: number;
  keys: string[];
  active: string[];
  next_chunk: number;
  max_seasons: number;
  /** A racing group (made by a promotion). */
  promoted: boolean;
}

/** A new group's row (without its job). */
export interface NewGroup {
  grp: number;
  prio: number;
  keys: string[];
  active: string[];
  next_chunk: number;
  posted: number;
  target_2se: number;
  min_seasons: number;
  max_seasons: number;
  promoted: true;
}

/**
 * Racing (ADR-063): moves promoted to a deeper tier leave their groups. Each joins a racing
 * group of that tier with room (fewer than GROUP_SIZE moves, chunks left, and not behind his old
 * group's chunks), or else a new one (up to GROUP_SIZE moves, starting after the latest of their
 * old groups' chunks). Either way no move gets a chunk number twice and every move stays paired
 * with the base and the others; pooling them saves re-simulating the base for a group of one
 * (Nov 16: one group per refresh made a job of 2,152 chunks). A move already in a group at least
 * that deep stays (another refresh promoted it first).
 */
export function promoteGroups(
  groups: GroupKeys[],
  promo: Map<string, Tier>,
  chunkSeasons: number,
): { update: { grp: number; keys: string[]; active: string[] }[]; add: NewGroup[] } {
  const home = new Map(groups.flatMap((g) => g.keys.map((k) => [k, g])));
  const moving = [...promo].filter(([k, t]) => {
    const g = home.get(k);
    return g != null && g.max_seasons < t.maxSeasons;
  });
  const gone = new Set(moving.map(([k]) => k));
  const joined = new Map<number, string[]>();
  const fresh: [string, Tier][] = [];
  for (const [k, t] of moving) {
    const from = home.get(k)!;
    const into = groups.find(
      (g) =>
        g.promoted &&
        g.max_seasons === t.maxSeasons &&
        g.keys.filter((x) => !gone.has(x)).length + (joined.get(g.grp)?.length ?? 0) < GROUP_SIZE &&
        g.next_chunk >= from.next_chunk &&
        g.next_chunk < g.max_seasons / chunkSeasons,
    );
    if (into) joined.set(into.grp, [...(joined.get(into.grp) ?? []), k]);
    else fresh.push([k, t]);
  }
  const update = groups
    .filter((g) => g.keys.some((k) => gone.has(k)) || joined.has(g.grp))
    .map((g) => ({
      grp: g.grp,
      keys: [...g.keys.filter((k) => !gone.has(k)), ...(joined.get(g.grp) ?? [])],
      active: [...g.active.filter((k) => !gone.has(k)), ...(joined.get(g.grp) ?? [])],
    }));
  const byTier = new Map<number, [string, Tier][]>();
  for (const m of fresh) byTier.set(m[1].maxSeasons, [...(byTier.get(m[1].maxSeasons) ?? []), m]);
  let grp = Math.max(-1, ...groups.map((g) => g.grp)) + 1;
  const add: NewGroup[] = [];
  for (const list of byTier.values())
    for (let i = 0; i < list.length; i += GROUP_SIZE) {
      const part = list.slice(i, i + GROUP_SIZE);
      const tier = part[0]![1];
      const keys = part.map(([k]) => k);
      const start = Math.max(...keys.map((k) => home.get(k)!.next_chunk));
      add.push({
        grp: grp++,
        prio: 1,
        keys,
        active: keys,
        next_chunk: start,
        // Counted from chunk 0, as every group's is: the chunks before its start are "back".
        posted: start,
        target_2se: tier.target2se,
        min_seasons: tier.minSeasons,
        max_seasons: tier.maxSeasons,
        promoted: true,
      });
    }
  return { update, add };
}

/** Chunks other groups may have out before their first results come back. */
const AHEAD_OTHER = 6;
const AHEAD_MAX = 32;

/**
 * The group a runner's next chunks go to: the most important one under its limit of chunks
 * out before results come back. That limit is enough for a first estimate (its tier's minimum for
 * the opening moves, which go straight to the minimum seasons), then grows with what it has
 * posted, so seasons follow the moves still close. When every group is at its limit, the most
 * important one takes more (idle runners help nobody).
 */
export function pickGroup<G extends SimGroup>(groups: G[], minBaseChunks: number): G | null {
  const open = groups
    .filter((g) => hasChunksLeft(g, minBaseChunks))
    .sort((a, b) => a.prio - b.prio || a.grp - b.grp);
  const limit = (g: G) =>
    Math.min(AHEAD_MAX, Math.max(g.prio <= 1 ? g.min_chunks : AHEAD_OTHER, g.posted));
  return open.find((g) => g.next_chunk - g.posted < limit(g)) ?? open[0] ?? null;
}

/** A trade idea's key among the moves (sorted ids, so the same trade has one key). */
export const tradeKey = (partnerId: number, give: number[], get: number[]) =>
  `trade:${partnerId}:${[...give].sort((a, b) => a - b).join(".")}:${[...get].sort((a, b) => a - b).join(".")}`;

/** Trade ideas the worker checks (the best by the search's score). */
export const TRADE_MOVES = 15;

/** A stored trade idea's players (lib/nba/trade-task.ts StoredIdea). */
export interface TradeSpec {
  partnerId: number;
  give: number[];
  get: number[];
  moves: {
    mine: { dropped: number[]; added: number[]; toIL: number[] };
    theirs: { dropped: number[]; added: number[]; toIL: number[] };
  };
}

/**
 * Each trade idea as a WireMove: both rosters after it (with the same drops, pickups and IL
 * moves the trade search made), and the free agents it takes or frees. Ideas whose players
 * have moved since are skipped.
 */
export function buildTradeMoves(
  a: MoveBuildArgs & { teams: { id: number; roster: RosterPlayer[] }[] },
  ideas: TradeSpec[],
): WireMove[] {
  const ctx = moveContext(a);
  const pool = simFreeAgents(a.freeAgents, a.injured);
  const inBase = new Set(a.base.freeAgents.map((p) => p.id));
  const freeById = new Map(a.freeAgents.map((p) => [p.id, p]));
  const out: WireMove[] = [];
  for (const idea of ideas) {
    const partner = a.teams.find((t) => t.id === idea.partnerId);
    if (!partner) continue;
    const mineById = new Map(a.roster.map((p) => [p.id, p]));
    const theirsById = new Map(partner.roster.map((p) => [p.id, p]));
    // As applyTrade made it: the roster without who goes, the incoming players (on IR or the
    // bench), without the players it cut, plus its free-agent pickups on the bench.
    const side = (
      roster: RosterPlayer[],
      out: number[],
      incoming: (RosterPlayer | undefined)[],
      m: TradeSpec["moves"]["mine"],
    ): RosterPlayer[] | null => {
      const added = m.added.map((id) => freeById.get(id));
      if (incoming.some((p) => !p) || added.some((p) => !p)) return null;
      const gone = new Set(out);
      const cut = new Set(m.dropped);
      const toIL = new Set(m.toIL);
      return [
        ...roster.filter((p) => !gone.has(p.id)),
        ...(incoming as RosterPlayer[]).map((p) => ({ ...p, slot: toIL.has(p.id) ? "IR" : "BE" })),
      ]
        .filter((p) => !cut.has(p.id))
        .concat((added as RosterPlayer[]).map((p) => ({ ...p, slot: "BE" })));
    };
    const mine = side(
      a.roster,
      idea.give,
      idea.get.map((id) => theirsById.get(id)),
      idea.moves.mine,
    );
    const theirs = side(
      partner.roster,
      idea.get,
      idea.give.map((id) => mineById.get(id)),
      idea.moves.theirs,
    );
    if (!mine || !theirs) continue;
    const taken = new Set([...idea.moves.mine.added, ...idea.moves.theirs.added]);
    const freed = [...idea.moves.mine.dropped, ...idea.moves.theirs.dropped]
      .map((id) => mineById.get(id) ?? theirsById.get(id))
      .filter((p): p is RosterPlayer => p != null);
    const next = [...pool.filter((p) => !taken.has(p.id)), ...simFreeAgents(freed, a.injured)]
      .sort((x, y) => y.fppg - x.fppg)
      .slice(0, SIM_FREE_AGENTS);
    const nextIds = new Set(next.map((p) => p.id));
    out.push({
      key: tradeKey(idea.partnerId, idea.give, idea.get),
      teams: [
        { id: a.teamId, ...simRoster(mine, ctx, a.injured, a.noDrop) },
        { id: idea.partnerId, ...simRoster(theirs, ctx, a.injured) },
      ],
      faOut: [...inBase].filter((id) => !nextIds.has(id)),
      faIn: next.filter((p) => !inBase.has(p.id)),
    });
  }
  return out;
}

/**
 * A cut's key among the moves: who comes off IR, who goes, and the planned cut it's measured
 * against (the numbers mean nothing once the plan changes).
 */
export const cutKey = (c: CutCheck) => `cut:${c.back}:${c.drop}:${c.plan}`;

/**
 * Each cut as a WireMove (ADR-080): the player off IR and on the active roster now, the cut one
 * in the free-agent pool. The base season makes the planned cut itself, so each is measured
 * against the plan. A player "cut" for himself stays on IL: no one goes, and he never plays.
 */
export function buildCutMoves(a: MoveBuildArgs, cuts: CutCheck[]): WireMove[] {
  if (!cuts.length) return [];
  const ctx = moveContext(a);
  const pool = simFreeAgents(a.freeAgents, a.injured);
  const inBase = new Set(a.base.freeAgents.map((p) => p.id));
  return cuts.flatMap((c) => {
    const drop = a.roster.find((p) => p.id === c.drop);
    if (!drop || !a.roster.some((p) => p.id === c.back)) return [];
    const roster = a.roster
      .filter((p) => p !== drop)
      .map((p) => (p.id === c.back ? { ...p, slot: "BE" } : p));
    const freed = c.drop === c.back ? [] : simFreeAgents([drop], a.injured);
    const next = [...pool, ...freed].sort((x, y) => y.fppg - x.fppg).slice(0, SIM_FREE_AGENTS);
    const nextIds = new Set(next.map((p) => p.id));
    return [
      {
        key: cutKey(c),
        teams: [{ id: a.teamId, ...simRoster(roster, ctx, a.injured, a.noDrop) }],
        faOut: [...inBase].filter((id) => !nextIds.has(id)),
        faIn: next.filter((p) => !inBase.has(p.id)),
      },
    ];
  });
}

/** Everything a simulation job's moves are built from (the worker's sim-build task input). */
export interface SimBuildInput extends Omit<MoveBuildArgs, "injured"> {
  /** The add-and-drop analysis' inputs (lib/nba/waivers-view.ts). */
  waiver: WaiverInputs;
  /** Moves asked for, ahead of the rest. */
  extraKeys: string[];
  /** Streams' opening moves at the top tier (false under the CPU saver); absent = true. */
  streamsTop?: boolean;
  /** Known absences (the season setup's), and the injury feed for the adds' own. */
  injured: Map<number, { outUntil: number }>;
  injuries: Parameters<typeof absences>[1];
  teams: { id: number; roster: RosterPlayer[] }[];
  ideas: TradeSpec[];
  /**
   * Trades Jack asked to check (lib/nba/asked-trades.ts): the top ones join the top tier
   * (ADR-060), the rest go with the trade ideas.
   */
  asked?: { top: TradeSpec[]; rest: TradeSpec[] };
  /** Cuts to compare for a player who can come off IR now (top tier). */
  cuts?: CutCheck[];
}

/**
 * A job's moves, in order: run the add-and-drop analysis, pick the moves to check
 * (jobMoveOptions), then build each as a patch, trade ideas before the Free agents tab's moves.
 */
export function buildSimMoves(i: SimBuildInput): {
  moves: WireMove[];
  leading: number;
  top: number;
  others: number;
} {
  const analysis = waiverAnalysis(i.waiver);
  const { availableFrom } = waiverCandidates(i.waiver);
  const { options, leading, top, others } = jobMoveOptions(
    analysis,
    i.extraKeys,
    i.streamsTop ?? true,
  );
  // The adds' own absences (they're not on a roster, so not in the setup's).
  const injured = new Map(i.injured);
  const adds = options.map((o) => o.add.player);
  for (const [id, a] of absences(adds, i.injuries, i.fromDay)) injured.set(id, a);
  const args: MoveBuildArgs = {
    base: i.base,
    teamId: i.teamId,
    roster: i.roster,
    freeAgents: i.freeAgents,
    games: i.games,
    slotCounts: i.slotCounts,
    fromDay: i.fromDay,
    regularWeeks: i.regularWeeks,
    injured,
    noDrop: i.waiver.noDrop,
    rank: i.rank,
  };
  const waiver = buildWireMoves({ ...args, availableFrom }, options);
  const withTeams = { ...args, teams: i.teams };
  // Asked-for trades join the top tier, after the waiver moves in it.
  const askedTop = buildTradeMoves(withTeams, i.asked?.top ?? []);
  // So do the cuts for a player who can come off IR now: a decision he faces today.
  const cuts = buildCutMoves(args, i.cuts ?? []);
  const seen = new Set(askedTop.map((m) => m.key));
  const trades = buildTradeMoves(withTeams, [...(i.asked?.rest ?? []), ...i.ideas]).filter(
    (m) => !seen.has(m.key) && seen.add(m.key),
  );
  return {
    moves: [
      ...waiver.slice(0, top),
      ...askedTop,
      ...cuts,
      ...waiver.slice(top, others),
      ...trades,
      ...waiver.slice(others),
    ],
    leading: leading + askedTop.length + cuts.length,
    top: top + askedTop.length + cuts.length,
    others: others + askedTop.length + cuts.length,
  };
}

/**
 * Only the trades Jack asked to check, for a job of their own (sim-asked): his roster, the
 * free agents and the other teams as the full job sees them, but no waiver moves or trade ideas,
 * so the Moves and League numbers keep their job.
 */
export function buildAskedMoves(
  i: Pick<
    SimBuildInput,
    | "base"
    | "teamId"
    | "roster"
    | "freeAgents"
    | "games"
    | "slotCounts"
    | "fromDay"
    | "regularWeeks"
    | "injured"
    | "teams"
    | "asked"
    | "rank"
  > & { waiver?: Pick<WaiverInputs, "noDrop"> },
): {
  moves: WireMove[];
  leading: number;
  top: number;
  others: number;
} {
  const withTeams = {
    base: i.base,
    teamId: i.teamId,
    roster: i.roster,
    freeAgents: i.freeAgents,
    games: i.games,
    slotCounts: i.slotCounts,
    fromDay: i.fromDay,
    regularWeeks: i.regularWeeks,
    injured: i.injured,
    // As the base season plays Jack's IR returns.
    noDrop: i.waiver?.noDrop,
    rank: i.rank,
    teams: i.teams,
  };
  const top = buildTradeMoves(withTeams, i.asked?.top ?? []);
  const seen = new Set(top.map((m) => m.key));
  const rest = buildTradeMoves(withTeams, i.asked?.rest ?? []).filter(
    (m) => !seen.has(m.key) && seen.add(m.key),
  );
  const moves = [...top, ...rest];
  return { moves, leading: moves.length, top: top.length, others: moves.length };
}
