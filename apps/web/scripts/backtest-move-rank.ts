// Ranking pickups and IL-return cuts by the weeks that decide the title (MODEL_CARD
// pre-registration 2027-01-02). Read-only. Everything it writes goes to the gitignored
// data/local/move-rank/.
//
//   node --env-file=.env.local --env-file=.env.readonly.local --conditions=react-server \
//     --import tsx scripts/backtest-move-rank.ts <step>
//   snap <team>     freeze the league as that team sees it (ESPN_TEAM_ID overridden)
//   draw            draw the tuning and held-out pickups and the returns
//   sim <set> i n   simulate shard i of n ("tune", "held", "cuts" or "best")
//   tune            score the pickup rules on the tuning moves
//   best <rule>     the 8 best held-out adds under A and under the chosen rule
//   held <rule>     the one held-out evaluation of the pickups (rule: "B", "C:r" or "D:r")
//   cutsheld        the one held-out evaluation of the cuts

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deserialize, serialize } from "node:v8";
import type { RosterPlayer } from "@fantasy-copilot/espn";
import { runChunk, type WireInput, type WireMove } from "@fantasy-copilot/fantasy-core";
import { LAST_SCORING_PERIOD } from "../lib/nba/calendar";
import { simRoster } from "../lib/nba/outlook";
import { latestOutlook, outlookSetup } from "../lib/nba/outlook-run";
import { simBuildOf } from "../lib/nba/sim-jobs";
import { buildWireMoves, moveKey } from "../lib/nba/sim-moves";
import { rawValue, teamValue, valueContext, type TeamValue } from "../lib/nba/trade";
import { absences } from "../lib/nba/availability";
import { loadWaiverInputs } from "../lib/nba/waivers-view";
import { waiverAnalysis, waiverCandidates, type StreamOption } from "../lib/nba/waivers";

const DIR = new URL("../data/local/move-rank/", import.meta.url);
const file = (n: string) => new URL(n, DIR);
mkdirSync(DIR, { recursive: true });
const CHUNK = 500;
const CHUNKS = 20;
const GRID = [0, 0.05, 0.1, 0.2, 0.3];

interface Snap {
  w: Awaited<ReturnType<typeof loadWaiverInputs>>;
  s: Awaited<ReturnType<typeof outlookSetup>>;
  odds: { teamId: number; bye: number; playoffs: number }[];
}
/** One move to simulate, with the quick score's parts. */
interface Row {
  team: number;
  /** The add (pickups) or the return's number (cuts). */
  group: number;
  win: number;
  perPoint: number;
  reg: number;
  wk20: number;
  rest: number;
  base: string;
  move: WireMove;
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
  const [a, b] = [ranks(x), ranks(y)];
  const [ma, mb] = [mean(a), mean(b)];
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  a.forEach((v, i) => {
    sab += (v - ma) * (b[i]! - mb);
    saa += (v - ma) ** 2;
    sbb += (b[i]! - mb) ** 2;
  });
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}

const [step, ...args] = process.argv.slice(2);
if (step === "snap") {
  const team = Number(args[0]);
  process.env.ESPN_TEAM_ID = String(team);
  const [w, s, o] = [await loadWaiverInputs(), await outlookSetup(), await latestOutlook()];
  const odds = o!.results.map((r) => ({ teamId: r.teamId, bye: r.bye!, playoffs: r.playoffs }));
  writeFileSync(file(`snap${team}.bin`), serialize({ w, s, odds } satisfies Snap));
  console.log("team", team, "day", w.sp, "sim from", s.fromDay, "locked", w.rosterLocked);
  process.exit(0);
}

const JACK = Number(process.env.ESPN_TEAM_ID);
const snap = (team: number) => deserialize(readFileSync(file(`snap${team}.bin`))) as Snap;
const { odds } = snap(JACK);
const nearest = (b: number, not: number[]) =>
  odds
    .filter((o) => !not.includes(o.teamId) && o.playoffs >= 0.9)
    .sort((x, y) => Math.abs(x.bye - b) - Math.abs(y.bye - b))[0]!.teamId;
const half = nearest(0.5, [JACK]);
const quarter = nearest(0.25, [JACK, half]);
const qOf = (id: number) => {
  const o = odds.find((x) => x.teamId === id)!;
  return 1 - o.bye / o.playoffs;
};

type Rule = { u: number; r: number; q: (team: number) => number };
const A: Rule = { u: 1, r: 0.5, q: () => 1 };
const ruleOf = (name: string): Rule => {
  const r = Number(name.split(":")[1]);
  if (name === "A") return A;
  if (name === "B") return { u: 1, r: 0.5, q: qOf };
  return { u: name[0] === "C" ? 2 * r : 1, r, q: qOf };
};
const scoreOf = (t: Rule) => (d: Omit<Row, "move" | "base" | "group">) =>
  t.u * d.win + d.perPoint * 2 * (t.r * d.reg + t.q(d.team) * d.wk20 + d.rest);

/** Every evaluated pickup with its quick score's parts. */
function pickups(team: number) {
  const { w, s } = snap(team);
  const a = waiverAnalysis(w.inputs);
  const rows = [...a.dropOptions].flatMap(([group, options]) =>
    options
      .filter((o) => !o.il)
      .map((o) => ({
        team,
        group,
        o,
        win: o.deltaWin ?? 0,
        perPoint: a.winsPerPoint,
        reg: o.later!.regular,
        wk20: o.later!.round1,
        rest: o.later!.playoffs - o.later!.round1,
      })),
  );
  const { build } = simBuildOf(s, w, { extraKeys: [], ideas: [], streamsTop: true });
  const wire = (os: StreamOption[]) => {
    const injured = new Map(s.injured);
    for (const [id, x] of absences(
      os.map((o) => o.add.player),
      s.data.injuries,
      s.fromDay,
    ))
      injured.set(id, x);
    return buildWireMoves(
      {
        ...build,
        injured,
        availableFrom: waiverCandidates(w.inputs).availableFrom,
        noDrop: w.inputs.noDrop,
      },
      os,
    );
  };
  return { rows, wire, base: build.base };
}
type Pick = ReturnType<typeof pickups>["rows"][number];
const topBy = <T>(xs: T[], n: number, f: (x: T) => number) =>
  [...xs].sort((a, b) => f(b) - f(a)).slice(0, n);
const byAdd = (rows: Pick[]) =>
  [...new Set(rows.map((r) => r.group))].map((g) => rows.filter((r) => r.group === g));
const store = (set: string, parts: { base: string; wire: WireInput; rows: Row[] }[]) =>
  writeFileSync(
    file(`${set}.json`),
    JSON.stringify({
      bases: Object.fromEntries(parts.map((p) => [p.base, p.wire])),
      rows: parts.flatMap((p) => p.rows),
    }),
  );
const read = (set: string): { bases: Record<string, WireInput>; rows: Row[] } =>
  JSON.parse(readFileSync(file(`${set}.json`), "utf8"));
const truthOf = (set: string, n: number) => {
  const sum = new Array<number>(n).fill(0);
  const seen = new Array<number>(n).fill(0);
  for (let i = 0; existsSync(file(`${set}.sim${i}.json`)); i++)
    for (const [k, s, c] of JSON.parse(readFileSync(file(`${set}.sim${i}.json`), "utf8"))) {
      sum[k]! += s;
      seen[k]! += c;
    }
  return sum.map((s, k) => {
    if (seen[k] !== CHUNK * CHUNKS) throw new Error(`move ${k} has ${seen[k]} seasons`);
    return (100 * s) / seen[k]!;
  });
};
const strip = ({ team, group, win, perPoint, reg, wk20, rest }: Pick) => ({
  team,
  group,
  win,
  perPoint,
  reg,
  wk20,
  rest,
});
/** The held-out half of a team's adds. */
const split = (rows: Pick[]) => {
  const adds = shuffle(
    byAdd(rows).map((g) => g[0]!.group),
    rng(21),
  );
  const first = new Set(adds.slice(0, Math.ceil(adds.length / 2)));
  return [rows.filter((r) => first.has(r.group)), rows.filter((r) => !first.has(r.group))] as const;
};

if (step === "draw") {
  const part = (
    team: number,
    rows: Pick[],
    p: ReturnType<typeof pickups>,
    n: number,
    s: number,
  ) => {
    const rules = [A, ruleOf("B"), ruleOf("C:0")];
    const pool = byAdd(rows).flatMap((g) => [
      ...new Set(rules.flatMap((t) => topBy(g, 3, scoreOf(t)))),
    ]);
    const picked = shuffle(pool, rng(s)).slice(0, n);
    const moves = p.wire(picked.map((x) => x.o));
    return {
      base: String(team),
      wire: p.base,
      rows: picked.map((x, i) => ({ ...strip(x), base: String(team), move: moves[i]! })),
    };
  };
  const [j, h, q] = [pickups(JACK), pickups(half), pickups(quarter)];
  const [first, second] = split(j.rows);
  store("tune", [part(JACK, first, j, 60, 31), part(half, h.rows, h, 40, 32)]);
  store("held", [part(JACK, second, j, 80, 33), part(quarter, q.rows, q, 40, 34)]);

  // Made-up IL returns (synthetic, for this test only).
  const rand = rng(41);
  const returns = (team: number, n: number, from: number) => {
    const { w, s } = snap(team);
    const { data } = s;
    const { build } = simBuildOf(s, w, { extraKeys: [], ideas: [], streamsTop: true });
    const context = (day: number, injured: Map<number, { outUntil: number }>) =>
      valueContext(
        data.games,
        data.settings.slotCounts,
        day,
        LAST_SCORING_PERIOD,
        data.settings.regularSeasonWeeks,
        injured,
      );
    const now = context(s.fromDay, s.injured);
    const best = (ps: RosterPlayer[]) => topBy(ps, ps.length, (p) => rawValue([p], now));
    const healthy = (p: RosterPlayer) => !s.injured.has(p.id);
    const free = best(s.freeAgents.filter(healthy)).slice(0, 10);
    // The one real return already looked at is not one of them.
    const real = data.me.roster.find((p) => p.slot === "IR" && healthy(p));
    const pool = best(data.me.roster.filter((p) => healthy(p) && p !== real)).slice(0, 8);
    return shuffle(pool, rand)
      .concat(shuffle(pool, rand))
      .slice(0, n)
      .map((back, i) => {
        const group = from + i;
        const day = s.fromDay + [0, 7, 21][Math.floor(rand() * 3)]!;
        const active = data.me.roster
          .filter((p) => p !== back && (p.slot !== "IR" || p === real))
          .map((p) => ({ ...p, slot: "BE" }));
        const fill = shuffle(free, rand);
        while (active.length < now.rosterLimit) active.push({ ...fill.pop()!, slot: "BE" });
        const injured = new Map(s.injured);
        if (day > s.fromDay)
          injured.set(back.id, { outUntil: day, returnDate: null, season: false });
        else injured.delete(back.id);
        const roster = [...active, { ...back, slot: "IR" }];
        const ctx = context(day, injured);
        const open = [...active, { ...back, slot: "BE" }];
        const values = active.map((p) => {
          const v: TeamValue = teamValue(
            open.filter((x) => x.id !== p.id),
            ctx,
          );
          return {
            p,
            team,
            win: 0,
            perPoint: 1,
            reg: v.regular,
            wk20: v.round1,
            rest: v.playoffs - v.round1,
          };
        });
        const near = [...new Set([A, ruleOf("C:0")].flatMap((t) => topBy(values, 4, scoreOf(t))))];
        const sim = simRoster(roster, context(s.fromDay, injured), injured);
        const taken = new Set(active.map((p) => p.id));
        const base: WireInput = {
          ...build.base,
          teams: build.base.teams.map((t) =>
            t.id === team ? { ...t, roster: sim.roster, irCut: near[0]!.p.id } : t,
          ),
          freeAgents: build.base.freeAgents.filter((p) => !taken.has(p.id)),
        };
        return {
          base: `r${group}`,
          wire: base,
          rows: near.map(({ p, ...x }) => ({
            ...x,
            group,
            base: `r${group}`,
            move: {
              key: `${group}:${p.id}`,
              teams: [{ id: team, roster: sim.roster, irCut: p.id }],
            } satisfies WireMove,
          })),
        };
      });
  };
  store("cuts", [...returns(JACK, 10, 0), ...returns(quarter, 8, 10)]);
  for (const set of ["tune", "held", "cuts"]) console.log(set, read(set).rows.length, "moves");
  console.log("teams", { half, quarter }, "q", [JACK, half, quarter].map(qOf));
} else if (step === "sim") {
  const [set, i, n] = [args[0]!, Number(args[1]), Number(args[2])];
  const { bases, rows } = read(set);
  // Tuning and held-out moves never share seasons.
  const first = set === "tune" ? 5000 : set === "cuts" ? 7000 : 6000;
  const out = rows.map((_, k) => [k, 0, 0]);
  for (let c = 0; c < CHUNKS; c++) {
    if (c % n !== i) continue;
    for (const [name, base] of Object.entries(bases)) {
      const at = rows.flatMap((r, k) => (r.base === name ? [k] : []));
      const moves = at.map((k) => ({ ...rows[k]!.move, key: String(k) }));
      const res = runChunk(base, rows[at[0]!]!.team, moves, first + c, CHUNK, 10);
      for (const k of at) {
        out[k]![1]! += res.moves[String(k)]!.title.sum;
        out[k]![2]! += CHUNK;
      }
    }
  }
  writeFileSync(file(`${set}.sim${i}.json`), JSON.stringify(out));
} else if (step === "tune") {
  const { rows } = read("tune");
  const truth = truthOf("tune", rows.length);
  const names = ["A", "B", ...GRID.map((r) => `C:${r}`), ...GRID.map((r) => `D:${r}`)];
  console.table(
    names.map((name) => {
      const rho = [JACK, half].map((t) => {
        const at = rows.flatMap((r, k) => (r.team === t ? [k] : []));
        return spearman(
          at.map((k) => scoreOf(ruleOf(name))(rows[k]!)),
          at.map((k) => truth[k]!),
        );
      });
      return {
        name,
        jack: rho[0]!.toFixed(3),
        half: rho[1]!.toFixed(3),
        mean: mean(rho).toFixed(3),
      };
    }),
  );
} else if (step === "best") {
  const p = pickups(JACK);
  const [, second] = split(p.rows);
  const list = (t: Rule) =>
    topBy(
      byAdd(second).map((g) => topBy(g, 1, scoreOf(t))[0]!),
      8,
      scoreOf(t),
    );
  const picked = [...list(A), ...list(ruleOf(args[0]!))];
  const moves = p.wire(picked.map((x) => x.o));
  store("best", [
    {
      base: String(JACK),
      wire: p.base,
      rows: picked.map((x, i) => ({ ...strip(x), base: String(JACK), move: moves[i]! })),
    },
  ]);
  for (const x of picked)
    console.log(moveKey(x.o), x.o.add.player.name, "for", x.o.drop?.name ?? "nobody");
} else if (step === "held") {
  const t = ruleOf(args[0]!);
  const { rows } = read("held");
  const truth = truthOf("held", rows.length);
  for (const team of [JACK, quarter]) {
    const at = rows.flatMap((r, k) => (r.team === team ? [k] : []));
    const rho = (ix: number[]) =>
      [A, t].map((x) =>
        spearman(
          ix.map((k) => scoreOf(x)(rows[k]!)),
          ix.map((k) => truth[k]!),
        ),
      );
    const rand = rng(7);
    const boot = Array.from({ length: 5000 }, () => {
      const [a, b] = rho(at.map(() => at[Math.floor(rand() * at.length)]!));
      return b! - a!;
    }).sort((x, y) => x - y);
    const [a, b] = rho(at);
    console.log(
      team === JACK ? "Jack" : "other team",
      `A ${a!.toFixed(3)} new ${b!.toFixed(3)} diff ${(b! - a!).toFixed(3)}`,
      `95% ${boot[125]!.toFixed(3)} to ${boot[4874]!.toFixed(3)}`,
    );
  }
  const best = truthOf("best", 16);
  console.log(
    "best 8 adds, mean title points: A",
    mean(best.slice(0, 8)).toFixed(2),
    "new",
    mean(best.slice(8)).toFixed(2),
  );
} else if (step === "cutsheld") {
  const { rows } = read("cuts");
  const truth = truthOf("cuts", rows.length);
  const groups = [...new Set(rows.map((r) => r.group))].map((g) =>
    rows.flatMap((r, k) => (r.group === g ? [k] : [])),
  );
  const one = (at: number[]) => {
    const of = (t: Rule) => ({
      pick: truth[topBy(at, 1, (k) => scoreOf(t)(rows[k]!))[0]!]!,
      rho: spearman(
        at.map((k) => scoreOf(t)(rows[k]!)),
        at.map((k) => truth[k]!),
      ),
    });
    return {
      team: rows[at[0]!]!.team,
      a: of(A),
      b: of(ruleOf("C:0")),
      top: Math.max(...at.map((k) => truth[k]!)),
    };
  };
  const all = groups.map(one);
  for (const [name, xs] of [
    ["all", all],
    ["Jack", all.filter((x) => x.team === JACK)],
    ["other team", all.filter((x) => x.team !== JACK)],
  ] as const) {
    const rand = rng(7);
    const gain = xs.map((x) => x.b.pick - x.a.pick);
    const boot = Array.from({ length: 5000 }, () =>
      mean(gain.map(() => gain[Math.floor(rand() * gain.length)]!)),
    ).sort((x, y) => x - y);
    console.log(
      name,
      `picks differ ${gain.filter((g) => g !== 0).length}/${xs.length}`,
      `gain ${mean(gain).toFixed(3)} (95% ${boot[125]!.toFixed(3)} to ${boot[4874]!.toFixed(3)})`,
      `short of the best cut: A ${mean(xs.map((x) => x.top - x.a.pick)).toFixed(2)} new ${mean(xs.map((x) => x.top - x.b.pick)).toFixed(2)}`,
      `correlation: A ${mean(xs.map((x) => x.a.rho)).toFixed(3)} new ${mean(xs.map((x) => x.b.rho)).toFixed(3)}`,
    );
  }
}
