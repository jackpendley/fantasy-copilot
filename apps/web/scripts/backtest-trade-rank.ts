// Ranking trade ideas by the weeks that decide the title (MODEL_CARD pre-registration
// 2027-01-01): which quick score orders trades most like their simulated title odds?
// Read-only. Everything it writes (the league snapshot, deals, results) goes to the gitignored
// data/local/trade-rank/.
//
//   node --env-file=.env.local --env-file=.env.readonly.local --conditions=react-server \
//     --import tsx scripts/backtest-trade-rank.ts <step>
//   snap            freeze the league
//   draw            draw the tuning and held-out deals
//   sim <set> i n   simulate shard i of n ("tune", "held", "list" or "page")
//   tune            score the rankings on the tuning deals
//   list r k        the held-out partners' top 15 under A and under the chosen ranking
//   page r k        the same with every partner: the page before and after
//   held r k        the one held-out evaluation (r a constant, or k with "-" for r)

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { deserialize, serialize } from "node:v8";
import type { RosterPlayer } from "@fantasy-copilot/espn";
import { simulateSeason } from "@fantasy-copilot/fantasy-core";
import { scoringPeriodsOf } from "../lib/nba/calendar";
import { loadLeagueView } from "../lib/nba/league-view";
import { marketValue } from "../lib/nba/market";
import { buildOutlookInput } from "../lib/nba/outlook";
import { latestOutlook, outlookSetup } from "../lib/nba/outlook-run";
import {
  applyTrade,
  evaluateTrade,
  findTradeTargets,
  teamValue,
  type TradeSide,
  type ValueContext,
} from "../lib/nba/trade";

const DIR = new URL("../data/local/trade-rank/", import.meta.url);
const file = (n: string) => new URL(n, DIR);
mkdirSync(DIR, { recursive: true });
const SEASONS = 2000;
const GRID = [0, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5];

type View = Awaited<ReturnType<typeof loadLeagueView>>;
type Setup = Awaited<ReturnType<typeof outlookSetup>>;
interface Snap {
  v: View;
  s: Setup;
  odds: { teamId: number; bye: number; playoffs: number }[];
}
interface Deal {
  set: "tune" | "held" | "list";
  me: number;
  partner: number;
  give: number[];
  get: number[];
  /** Change in the team's points: regular season, then weeks 20, 21 and 22. */
  reg: number;
  wk: number[];
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = <T>(xs: T[], rand: () => number) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};
const ranks = (xs: number[]) => {
  const order = xs.map((_, i) => i).sort((a, b) => xs[a]! - xs[b]!);
  const r = new Array<number>(xs.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && xs[order[j + 1]!] === xs[order[i]!]) j++;
    for (let k = i; k <= j; k++) r[order[k]!] = (i + j) / 2;
    i = j + 1;
  }
  return r;
};
function spearman(x: number[], y: number[]) {
  const a = ranks(x);
  const b = ranks(y);
  const ma = mean(a);
  const mb = mean(b);
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  a.forEach((v, i) => {
    sab += (v - ma) * (b[i]! - mb);
    saa += (v - ma) ** 2;
    sbb += (b[i]! - mb) ** 2;
  });
  return sab / Math.sqrt(saa * sbb);
}

const [step, ...args] = process.argv.slice(2);
if (step === "snap") {
  const [v, s, o] = [await loadLeagueView(), await outlookSetup(), await latestOutlook()];
  const odds = o!.results.map((r) => ({ teamId: r.teamId, bye: r.bye!, playoffs: r.playoffs }));
  writeFileSync(file("snap.bin"), serialize({ v, s, odds } satisfies Snap));
  console.log("day", v.sp, "sim from", s.fromDay);
  process.exit(0);
}

const { v, s, odds } = deserialize(readFileSync(file("snap.bin"))) as Snap;
const jack = v.data.me.id;
const oddsOf = (id: number) => odds.find((o) => o.teamId === id)!;
const nearest = (b: number, not: number[]) =>
  odds
    .filter((o) => !not.includes(o.teamId))
    .sort((x, y) => Math.abs(x.bye - b) - Math.abs(y.bye - b))[0]!.teamId;
const half = nearest(0.5, [jack]);
const quarter = nearest(0.25, [jack, half]);
const others = shuffle(
  v.data.teams.map((t) => t.id).filter((id) => id !== jack),
  rng(1),
);
const heldPartners = others.slice(6);
const teamOf = (id: number) => v.data.teams.find((t) => t.id === id)!;
const side = (id: number): TradeSide => ({
  teamId: id,
  roster: teamOf(id).roster,
  ...(id === jack ? { noTrade: [...v.prefs.noTrade], noDrop: [...v.prefs.noDrop] } : {}),
});
const weekDays = [1, 2, 3].map((k) => scoringPeriodsOf(v.data.settings.regularSeasonWeeks + k));
/** The season's points split: the same rosters and cuts, only the days outside a week dropped. */
function parts(roster: RosterPlayer[], keep?: ReadonlySet<number>) {
  const all = teamValue(roster, v.ctx, keep);
  const upTo = (d: number) =>
    teamValue(roster, { ...v.ctx, untilDay: d } as ValueContext, keep).early.playoffs;
  const a = upTo(weekDays[0]!.at(-1)!);
  const b = upTo(weekDays[1]!.at(-1)!);
  return { reg: all.regular, wk: [a, b - a, all.playoffs - b] };
}
const scoreOf = (r: number, q: number) => (d: Deal) =>
  r * d.reg + q * d.wk[0]! + d.wk[1]! + d.wk[2]!;
const qOf = (id: number) => 1 - oddsOf(id).bye / oddsOf(id).playoffs;
const dWeight = (k: number, id: number) => k * 4 * oddsOf(id).bye * (1 - oddsOf(id).bye);

function dealOf(
  set: Deal["set"],
  me: number,
  partner: number,
  give: RosterPlayer[],
  get: RosterPlayer[],
): Deal {
  const keep = new Set(side(me).noDrop);
  const base = parts(teamOf(me).roster, keep);
  const next = applyTrade(
    teamOf(me).roster,
    give,
    get,
    v.ctx,
    v.freeAgents,
    new Set(),
    "exact",
    keep,
  );
  const after = parts(next.roster, keep);
  return {
    set,
    me,
    partner,
    give: give.map((p) => p.id),
    get: get.map((p) => p.id),
    reg: after.reg - base.reg,
    wk: after.wk.map((x, i) => x - base.wk[i]!),
  };
}

function draw(set: Deal["set"], me: number, partners: number[], n: number, seed: number): Deal[] {
  const rand = rng(seed);
  const $ = (ps: RosterPlayer[]) => ps.reduce((a, p) => a + marketValue(p, v.market), 0);
  const pool = (id: number) => {
    const no = new Set(side(id).noTrade);
    return teamOf(id)
      .roster.filter((p) => !p.tradeLocked && !no.has(p.id))
      .sort((a, b) => $([b]) - $([a]))
      .slice(0, 10);
  };
  const some = (ps: RosterPlayer[]) => shuffle(ps, rand).slice(0, 1 + Math.floor(rand() * 3));
  const out: Deal[] = [];
  const seen = new Set<string>();
  while (out.length < n) {
    const partner = partners[Math.floor(rand() * partners.length)]!;
    const give = some(pool(me));
    const get = some(pool(partner));
    const key = [partner, ...[...give, ...get].map((p) => p.id).sort()].join();
    if (seen.has(key)) continue;
    seen.add(key);
    if ($(give) < 0.95 * $(get) || $(give) > 1.25 * $(get) + 2) continue;
    // The 12 deals already looked at.
    if (
      me === jack &&
      give.some((p) => p.name === "Jarrett Allen") &&
      give.length <= 2 &&
      get.length === 2
    )
      continue;
    const e = evaluateTrade(side(me), side(partner), give, get, v.ctx, {
      freeAgents: v.freeAgents,
      market: v.market,
    });
    if (!e.fits || e.acceptance?.realism === "long shot") continue;
    const d = dealOf(set, me, partner, give, get);
    if (scoreOf(0.5, 1)(d) <= 0 && d.wk[1]! + d.wk[2]! <= 0) continue;
    out.push(d);
  }
  return out;
}

const readDeals = (set: string): Deal[] => JSON.parse(readFileSync(file(`${set}.json`), "utf8"));
const readSims = (set: string, n: number) => {
  const out = new Array<number>(n);
  for (let i = 0; existsSync(file(`${set}.sim${i}.json`)); i++)
    for (const [k, x] of JSON.parse(readFileSync(file(`${set}.sim${i}.json`), "utf8"))) out[k] = x;
  for (let k = 0; k < n; k++) if (out[k] === undefined) throw new Error(`deal ${k} not simulated`);
  return out;
};

/** Title shares per season for `me`, with these rosters. */
function titles(me: number, teams: View["data"]["teams"], free: RosterPlayer[], seed: number) {
  const { input } = buildOutlookInput({
    teams,
    previousTeams: s.previousTeams,
    freeAgents: free,
    games: s.data.games,
    matchups: s.data.matchups,
    slotCounts: s.data.settings.slotCounts,
    addCapPerWeek: s.data.settings.addsPerWeek ?? 3,
    regularWeeks: s.data.settings.regularSeasonWeeks,
    fromDay: s.fromDay,
    bankedNow: s.bankedNow,
    injured: s.injured,
    protect: s.protect,
    seasons: SEASONS,
  });
  const at = input.teams.findIndex((t) => t.id === me);
  const out: number[] = [];
  simulateSeason({
    ...input,
    seed,
    playoffReplays: 10,
    inspect: (_, r) => out.push(r.titleShares[at]!),
  });
  return mean(out);
}

function simDeal(d: Deal, seed: number, base: number) {
  const pick = (id: number, ids: number[]) =>
    ids.map((x) => teamOf(id).roster.find((p) => p.id === x)!);
  const [give, get] = [pick(d.me, d.give), pick(d.partner, d.get)];
  const taken = new Set<number>();
  const sideAfter = (id: number, out: RosterPlayer[], into: RosterPlayer[]) =>
    applyTrade(
      teamOf(id).roster,
      out,
      into,
      v.ctx,
      v.freeAgents,
      taken,
      "exact",
      new Set(side(id).noDrop),
    );
  const mine = sideAfter(d.me, give, get);
  const theirs = sideAfter(d.partner, get, give);
  const added = new Set([...mine.moves.added, ...theirs.moves.added].map((p) => p.id));
  const teams = v.data.teams.map((t) =>
    t.id === d.me
      ? { ...t, roster: mine.roster }
      : t.id === d.partner
        ? { ...t, roster: theirs.roster }
        : t,
  );
  const free = [
    ...s.freeAgents.filter((p) => !added.has(p.id)),
    ...mine.moves.dropped,
    ...theirs.moves.dropped,
  ];
  return 100 * (titles(d.me, teams, free, seed) - base);
}

/** The ranking under test: a constant r, or k scaled by how open the bye is. */
const chosen = () => {
  const [r, k] = args;
  return (me: number) => (r === "-" ? dWeight(Number(k), me) : Number(r));
};

if (step === "draw") {
  const tune = [
    ...draw("tune", jack, others.slice(0, 6), 60, 11),
    ...draw(
      "tune",
      half,
      v.data.teams.map((t) => t.id).filter((x) => x !== half),
      40,
      12,
    ),
  ];
  const held = [
    ...draw("held", jack, heldPartners, 80, 13),
    ...draw(
      "held",
      quarter,
      v.data.teams.map((t) => t.id).filter((x) => x !== quarter),
      40,
      14,
    ),
  ];
  writeFileSync(file("tune.json"), JSON.stringify(tune));
  writeFileSync(file("held.json"), JSON.stringify(held));
  console.log(
    "bye odds",
    [jack, half, quarter].map((id) => oddsOf(id)).map((o) => [o.bye, o.playoffs]),
  );
} else if (step === "sim") {
  const [set, i, n] = [args[0]!, Number(args[1]), Number(args[2])];
  const seed = set === "tune" ? 101 : 202;
  const base = new Map<number, number>();
  const out: [number, number][] = [];
  readDeals(set).forEach((d, k) => {
    if (k % n !== i) return;
    if (!base.has(d.me)) base.set(d.me, titles(d.me, v.data.teams, s.freeAgents, seed));
    out.push([k, simDeal(d, seed, base.get(d.me)!)]);
  });
  writeFileSync(file(`${set}.sim${i}.json`), JSON.stringify(out));
} else if (step === "tune") {
  const deals = readDeals("tune");
  const truth = readSims("tune", deals.length);
  const rho = (r: (me: number) => number, q: (me: number) => number) =>
    [jack, half].map((me) => {
      const at = deals.flatMap((d, i) => (d.me === me ? [i] : []));
      return spearman(
        at.map((i) => scoreOf(r(me), q(me))(deals[i]!)),
        at.map((i) => truth[i]!),
      );
    });
  const row = (name: string, x: number[]) => ({
    name,
    jack: x[0]!.toFixed(3),
    half: x[1]!.toFixed(3),
    mean: mean(x).toFixed(3),
  });
  console.table([
    row(
      "A",
      rho(
        () => 0.5,
        () => 1,
      ),
    ),
    row(
      "B",
      rho(() => 0.5, qOf),
    ),
    ...GRID.map((r) =>
      row(
        `C ${r}`,
        rho(() => r, qOf),
      ),
    ),
    ...GRID.map((k) =>
      row(
        `D ${k}`,
        rho((me) => dWeight(k, me), qOf),
      ),
    ),
  ]);
} else if (step === "list" || step === "page") {
  // The search as it runs on the page, under each rule.
  const top = (rank?: ValueContext["rank"]) =>
    findTradeTargets(
      side(jack),
      (step === "page" ? others : heldPartners).map(side),
      { ...v.ctx, rank },
      v.market,
      v.freeAgents,
    ).slice(0, 15);
  const rows = [top(), top({ regular: chosen()(jack), round1: qOf(jack) })].map((ideas) =>
    ideas.map((i) => dealOf("list", jack, i.partnerId, i.give, i.get)),
  );
  writeFileSync(file(`${step}.json`), JSON.stringify(rows.flat()));
  console.log(
    "listed",
    rows.map((x) => x.length),
  );
} else if (step === "held") {
  const deals = readDeals("held");
  const truth = readSims("held", deals.length);
  const rOf = chosen();
  for (const me of [jack, quarter]) {
    const at = deals.flatMap((d, i) => (d.me === me ? [i] : []));
    const diff = (ix: number[]) => {
      const t = ix.map((i) => truth[i]!);
      const a = spearman(
        ix.map((i) => scoreOf(0.5, 1)(deals[i]!)),
        t,
      );
      const b = spearman(
        ix.map((i) => scoreOf(rOf(me), qOf(me))(deals[i]!)),
        t,
      );
      return [a, b, b - a] as const;
    };
    const rand = rng(7);
    const boot = Array.from(
      { length: 5000 },
      () => diff(at.map(() => at[Math.floor(rand() * at.length)]!))[2],
    ).sort((x, y) => x - y);
    const [a, b, d] = diff(at);
    console.log(
      me === jack ? "Jack" : "other team",
      "A",
      a.toFixed(3),
      "new",
      b.toFixed(3),
      "diff",
      d.toFixed(3),
      "95%",
      boot[125]!.toFixed(3),
      boot[4874]!.toFixed(3),
    );
  }
  const list = readSims("list", 30);
  console.log(
    "top 15, mean title points: A",
    mean(list.slice(0, 15)).toFixed(2),
    "new",
    mean(list.slice(15)).toFixed(2),
  );
}
