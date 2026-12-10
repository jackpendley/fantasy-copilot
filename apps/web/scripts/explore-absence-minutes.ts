// Exploration (MODEL_CARD, Dec 10, not a test): when a regular sits, which teammates gain, and is
// it minutes or points per minute? Jack's hypothesis: the gain follows the minutes each teammate
// picks up, so bench players with room gain most and starters near their cap gain little, where
// the shipped context model (ADR-069) gives every teammate the same boost by the absent
// player's share (twice for his position group). Exploration seasons only (2017-18, 2018-19,
// 2025-26), so the test seasons stay unseen. Read-only; league scoring from the anonymized
// fixture.
//
//   node --conditions=react-server --import tsx scripts/explore-absence-minutes.ts

import { readFileSync } from "node:fs";
import { parseSettings } from "@fantasy-copilot/espn";
import type { GameLogEntry } from "@fantasy-copilot/nba-data";
import { contextFactor, FLOOR, REGULAR_MIN, type Absent } from "../lib/nba/context";
import { mean, playerGames, predict, type PlayerGame } from "./teammate-context";

const CACHE = new URL("../data/local/backtest/", import.meta.url);
const EXPLORE = [2018, 2019, 2026];
/** Minutes buckets by his full-strength minutes (healthy-team games). */
const BUCKETS = [0, 15, 22, 28, 33, Infinity];

/** An absence the context model counts. */
const counted = (a: Absent) => a.min10 >= REGULAR_MIN && a.share > FLOOR;

interface Row {
  season: number;
  player: number;
  side: string;
  group: string | null;
  /** Tonight: minutes, fantasy points. */
  min: number;
  fp: number;
  /** Full strength: minutes and FP/min over his last 10 games without a counted absence. */
  hMin: number;
  hRate: number;
  /** The context model's full-strength projection, and with tonight's factor. */
  fs: number;
  ctx: number;
  absent: Absent[];
}

function load(season: number, scoring: ReturnType<typeof parseSettings>["scoring"]): Row[] {
  const rows = playerGames(season, scoring, CACHE);
  // Tonight's minutes, which PlayerGame doesn't carry.
  const minutes = new Map<string, number>();
  for (const id of new Set(rows.map((r) => r.player))) {
    const gs: GameLogEntry[] = JSON.parse(
      readFileSync(new URL(`${id}-${season}.json`, CACHE), "utf8"),
    );
    for (const g of gs) minutes.set(`${id}:${g.gameId}`, g.line.MIN ?? 0);
  }
  return rows.flatMap((r: PlayerGame) => {
    const last = r.past.slice(-10);
    const healthy = last.filter((g) => !g.absent.some(counted));
    const h = healthy.length >= 3 ? healthy : last;
    const hMin = mean(h.map((g) => g.min));
    const sumMin = h.reduce((a, g) => a + g.min, 0);
    if (!(hMin > 0) || !(sumMin > 0)) return [];
    const ctx = predict(r);
    return [
      {
        season,
        player: r.player,
        side: `${r.gameId}:${r.home ? "H" : "A"}`,
        group: r.group,
        min: minutes.get(`${r.player}:${r.gameId}`) ?? 0,
        fp: r.fp,
        hMin,
        hRate: h.reduce((a, g) => a + g.fp, 0) / sumMin,
        fs: ctx / contextFactor(r.absent, r.group),
        ctx,
        absent: r.absent,
      },
    ];
  });
}

const sign = (x: number, d = 2) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;
const bucketOf = (m: number) => BUCKETS.findIndex((b, i) => m >= b && m < BUCKETS[i + 1]!);
const bucketName = (i: number) =>
  BUCKETS[i + 1] === Infinity ? `${BUCKETS[i]}+` : `${BUCKETS[i]}–${BUCKETS[i + 1]}`;

/** Mean of per-player-season means, with a normal 95% interval. */
function judge(rs: Row[], d: (r: Row) => number) {
  const by = new Map<string, number[]>();
  for (const r of rs) {
    const k = `${r.season}:${r.player}`;
    by.set(k, [...(by.get(k) ?? []), d(r)]);
  }
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const half = (1.96 * Math.sqrt(mean(per.map((x) => (x - m) ** 2)))) / Math.sqrt(per.length);
  return `${sign(m, 3)} [${sign(m - half, 3)}, ${sign(m + half, 3)}]`;
}

/**
 * The minutes rule: each counted absence's minutes (× rho) go to his teammates tonight in
 * proportion to their room under `cap` (× `same` for his position group); a teammate's
 * projection scales with his minutes, his rate unchanged.
 */
function minutesRule(side: Row[], rho: number, same: number, cap: number): Map<Row, number> {
  const gain = new Map<Row, number>(side.map((r) => [r, 0]));
  for (const a of side[0]!.absent.filter(counted)) {
    const w = side.map((r) => Math.max(0, cap - r.hMin) * (r.group === a.group ? same : 1));
    const tot = w.reduce((x, y) => x + y, 0);
    if (!tot) continue;
    side.forEach((r, i) => gain.set(r, gain.get(r)! + (rho * a.min10 * w[i]!) / tot));
  }
  return new Map(
    side.map((r) => [r, r.fs * (Math.min(cap, r.hMin + gain.get(r)!) / r.hMin)] as const),
  );
}

function main() {
  const scoring = parseSettings(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/espn/test/fixtures/league.json", import.meta.url),
        "utf8",
      ),
    ),
  ).scoring;
  const rows = EXPLORE.flatMap((s) => load(s, scoring));
  const out = rows.filter((r) => r.absent.some(counted));
  const control = rows.filter((r) => !r.absent.some(counted));
  console.log(
    `${rows.length} player-games (${EXPLORE.join(", ")}); ${out.length} with a counted absence, ${control.length} without`,
  );

  // 1. By full-strength minutes and position group: minutes and FP over full strength, the
  //    part of the FP that minutes explain, and what the context model added.
  console.log(
    "\n1. Teammates of a counted absence, over their full-strength numbers (control: no absence)",
  );
  console.log(
    "bucket   rel    n       Δmin   ctl Δmin   ΔFP    ctl ΔFP  ΔFP from min  from rate  model added",
  );
  for (let b = 0; b < BUCKETS.length - 1; b++) {
    const ctl = control.filter((r) => bucketOf(r.hMin) === b);
    const cMin = mean(ctl.map((r) => r.min - r.hMin));
    const cFp = mean(ctl.map((r) => r.fp - r.hMin * r.hRate));
    for (const rel of ["same", "other"] as const) {
      const rs = out.filter(
        (r) =>
          bucketOf(r.hMin) === b &&
          r.absent.some((a) => counted(a) && a.group === r.group) === (rel === "same"),
      );
      if (rs.length < 50) continue;
      const dMin = mean(rs.map((r) => r.min - r.hMin));
      const dFp = mean(rs.map((r) => r.fp - r.hMin * r.hRate));
      const fromMin = mean(rs.map((r) => (r.min - r.hMin) * r.hRate));
      console.log(
        [
          bucketName(b).padEnd(8),
          rel.padEnd(6),
          String(rs.length).padEnd(7),
          sign(dMin).padEnd(7),
          sign(cMin).padEnd(10),
          sign(dFp).padEnd(7),
          sign(cFp).padEnd(8),
          sign(fromMin).padEnd(13),
          sign(dFp - fromMin).padEnd(10),
          sign(mean(rs.map((r) => r.ctx - r.fs))),
        ].join(" "),
      );
    }
  }

  // 2. One counted absence: how much of his minutes the scored teammates took, and how often the
  //    biggest gainer is the one with the most room in his group.
  const sides = new Map<string, Row[]>();
  for (const r of rows)
    sides.set(`${r.season}:${r.side}`, [...(sides.get(`${r.season}:${r.side}`) ?? []), r]);
  let n = 0;
  let taken = 0;
  let top = 0;
  let hit = 0;
  let chance = 0;
  for (const side of sides.values()) {
    const a = side[0]!.absent.filter(counted);
    if (a.length !== 1 || side.length < 6) continue;
    n++;
    const gains = side.map((r) => r.min - r.hMin);
    const pos = gains.filter((g) => g > 0).reduce((x, y) => x + y, 0);
    taken += gains.reduce((x, y) => x + y, 0) / a[0]!.min10;
    const best = gains.indexOf(Math.max(...gains));
    top += pos ? Math.max(...gains) / pos : 0;
    const w = side.map((r) => Math.max(0, 36 - r.hMin) * (r.group === a[0]!.group ? 2 : 1));
    if (w.indexOf(Math.max(...w)) === best) hit++;
    chance += 1 / side.length;
  }
  console.log(
    `\n2. ${n} team-games with one counted absence: scored teammates took ${(100 * (taken / n)).toFixed(0)}% of his minutes (net); the top gainer took ${(100 * (top / n)).toFixed(0)}% of the gains; the most room in his group (×2) picked the top gainer ${(100 * (hit / n)).toFixed(0)}% of the time (chance ${(100 * (chance / n)).toFixed(0)}%)`,
  );

  // 3. Feasibility, in-sample (not a test): the minutes rule in place of tonight's factor, on
  //    games with a counted absence, against the context model. Differences per player-season.
  console.log("\n3. Minutes rule vs the context model, games with a counted absence (in-sample)");
  console.log("rho  same cap   |abs| diff                   squared diff");
  for (const rho of [0.5, 0.75, 1])
    for (const same of [1, 2, 4])
      for (const cap of [36, 40]) {
        const pred = new Map<Row, number>();
        for (const side of sides.values())
          if (side[0]!.absent.some(counted))
            for (const [r, p] of minutesRule(side, rho, same, cap)) pred.set(r, p);
        const rs = out.filter((r) => pred.has(r));
        console.log(
          `${rho.toFixed(2)} ${same}    ${cap}    ${judge(rs, (r) => Math.abs(pred.get(r)! - r.fp) - Math.abs(r.ctx - r.fp)).padEnd(28)} ${judge(rs, (r) => (pred.get(r)! - r.fp) ** 2 - (r.ctx - r.fp) ** 2)}`,
        );
      }
  console.log(
    `context model vs no boost (fs): |abs| ${judge(out, (r) => Math.abs(r.ctx - r.fp) - Math.abs(r.fs - r.fp))}, squared ${judge(out, (r) => (r.ctx - r.fp) ** 2 - (r.fs - r.fp) ** 2)}`,
  );

  // 4. Feasibility, in-sample (not a test): room-scaled minutes. Each counted absence adds
  //    beta × (his minutes ÷ 30) × (same if his group) × room minutes, room = max(0, cap − his
  //    full-strength minutes); those minutes score at his full-strength rate × (1 + gamma).
  console.log(
    "\n4. Room-scaled minutes vs the context model, games with a counted absence (in-sample)",
  );
  console.log("beta same gamma  |abs| diff                   squared diff");
  const room = (r: Row, beta: number, same: number, cap: number) =>
    r.absent
      .filter(counted)
      .reduce(
        (t, a) =>
          t + beta * (a.min10 / 30) * (a.group === r.group ? same : 1) * Math.max(0, cap - r.hMin),
        0,
      );
  // 5. The model's own misses by role (actual − projection): does it under-project the bench
  //    when a regular sits, beyond how it misses them with everyone playing?
  console.log("\n5. Mean actual − projection (median in brackets)");
  console.log(
    "bucket   control (no absence)   same: ctx / no boost          other: ctx / no boost",
  );
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
  const cell = (rs: Row[], f: (r: Row) => number) =>
    `${sign(mean(rs.map(f)))} (${sign(med(rs.map(f)))})`;
  for (let b = 0; b < BUCKETS.length - 1; b++) {
    const ctl = control.filter((r) => bucketOf(r.hMin) === b);
    const of = (same: boolean) =>
      out.filter(
        (r) =>
          bucketOf(r.hMin) === b &&
          r.absent.some((a) => counted(a) && a.group === r.group) === same,
      );
    const s = of(true);
    const o = of(false);
    console.log(
      [
        bucketName(b).padEnd(8),
        cell(ctl, (r) => r.fp - r.fs).padEnd(22),
        `${cell(s, (r) => r.fp - r.ctx)} / ${cell(s, (r) => r.fp - r.fs)}`.padEnd(29),
        `${cell(o, (r) => r.fp - r.ctx)} / ${cell(o, (r) => r.fp - r.fs)}`,
      ].join(" "),
    );
  }

  // 6. Feasibility, in-sample (not a test): the context model plus room-scaled minutes, so
  //    starters keep the shipped boost and players with room get minutes on top.
  console.log("\n6. Context model + room-scaled minutes vs the context model (in-sample)");
  console.log(
    "beta same cap  |abs| diff                   squared diff                 signed (ctx → +room)",
  );
  for (const beta of [0.02, 0.04, 0.06, 0.08])
    for (const same of [2, 3])
      for (const cap of [30, 36]) {
        const p = (r: Row) => r.ctx + room(r, beta, same, cap) * r.hRate;
        console.log(
          `${beta.toFixed(2)} ${same}    ${cap}   ${judge(out, (r) => Math.abs(p(r) - r.fp) - Math.abs(r.ctx - r.fp)).padEnd(28)} ${judge(out, (r) => (p(r) - r.fp) ** 2 - (r.ctx - r.fp) ** 2).padEnd(28)} ${sign(mean(out.map((r) => r.ctx - r.fp)))} → ${sign(mean(out.map((r) => p(r) - r.fp)))}`,
        );
      }

  console.log("\n4. (continued)");
  for (const beta of [0.05, 0.1, 0.15])
    for (const same of [2, 3])
      for (const gamma of [0, 0.25]) {
        const p = (r: Row) => r.fs + room(r, beta, same, 36) * r.hRate * (1 + gamma);
        console.log(
          `${beta.toFixed(2)} ${same}    ${gamma.toFixed(2)}   ${judge(out, (r) => Math.abs(p(r) - r.fp) - Math.abs(r.ctx - r.fp)).padEnd(28)} ${judge(out, (r) => (p(r) - r.fp) ** 2 - (r.ctx - r.fp) ** 2)}`,
        );
      }
}

main();
