// Explorations (MODEL_CARD, Dec 10, not tests): three ideas for projecting around absences, each
// read against the shipped stack (scripts/shipped-stack.ts) on the exploration seasons only
// (2017-18, 2018-19, 2025-26), so the test seasons stay unseen. Read-only; league scoring from
// the anonymized fixture.
//
//   A. Blowouts: does a big spread move starters' and bench players' points apart?
//   B. His own history: when a teammate sat before this season, did he gain more or less than
//      the context model gives, and does that carry to tonight?
//   C. Stat overlap: does he gain more when the absent player's stats (rebounds, assists, ...)
//      are the ones he scores with?
//
//   node --conditions=react-server --import tsx scripts/explore-absence-ideas.ts

import { readdirSync, readFileSync } from "node:fs";
import { parseSettings } from "@fantasy-copilot/espn";
import { fantasyPoints, withDerived, type ScoringMap } from "@fantasy-copilot/fantasy-core";
import type { GameLogEntry } from "@fantasy-copilot/nba-data";
import { contextFactor } from "../lib/nba/context";
import { counted, load, stack, type Season } from "./shipped-stack";
import { mean, predict } from "./teammate-context";

const CACHE = new URL("../data/local/backtest/", import.meta.url);
const EXPLORE = [2018, 2019, 2026];
const STATS = ["PTS", "REB", "AST", "STL", "BLK", "3PM", "FGM", "FGA", "FTM", "FTA", "TO"];

const sign = (x: number, d = 3) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;

/** Mean of per-player-season means, with a normal 95% interval. */
function judge(keys: string[], xs: number[]) {
  const by = new Map<string, number[]>();
  keys.forEach((k, i) => by.set(k, [...(by.get(k) ?? []), xs[i]!]));
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const half = (1.96 * Math.sqrt(mean(per.map((x) => (x - m) ** 2)))) / Math.sqrt(per.length);
  return `${sign(m)} [${sign(m - half)}, ${sign(m + half)}] (n ${xs.length})`;
}

/** Least-squares slope of y on x through the origin. */
const slope = (x: number[], y: number[]) =>
  x.reduce((a, v, i) => a + v * y[i]!, 0) / (x.reduce((a, v) => a + v * v, 0) || 1);

interface Data {
  end: number;
  s: Season;
  base: number[];
  ctx: number[];
  fs: number[];
  /** Raw logs by player (time-ordered, with side keys), and each side's summed stat line. */
  logs: Map<number, { side: string; t: number; line: Record<string, number> }[]>;
  sideLine: Map<string, Record<string, number>>;
}

function data(end: number, scoring: ScoringMap): Data {
  const s = load(end, scoring, CACHE);
  const raw = s.rows.map(predict);
  const base = stack(s, raw);
  // The stack's multiplier, so the context model's own parts can be compared on its scale.
  const ctx = base;
  const fs = s.rows.map((r, i) => base[i]! / contextFactor(r.absent, r.group));
  const logs = new Map<number, { side: string; t: number; line: Record<string, number> }[]>();
  const sideLine = new Map<string, Record<string, number>>();
  for (const f of readdirSync(CACHE).filter((x) => x.endsWith(`-${end}.json`) && /^\d+-/.test(x))) {
    const id = Number(f.split("-")[0]);
    const gs = (JSON.parse(readFileSync(new URL(f, CACHE), "utf8")) as GameLogEntry[])
      .filter((g) => g.part === "regular" && (g.line.MIN ?? 0) > 0)
      .map((g) => ({
        side: `${g.gameId}:${g.home ? "H" : "A"}`,
        t: Date.parse(g.date),
        line: g.line as Record<string, number>,
      }))
      .sort((a, b) => a.t - b.t);
    logs.set(id, gs);
    for (const g of gs) {
      const tot = sideLine.get(g.side) ?? {};
      for (const k of STATS) tot[k] = (tot[k] ?? 0) + (g.line[k] ?? 0);
      sideLine.set(g.side, tot);
    }
  }
  return { end, s, base, ctx, fs, logs, sideLine };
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
  const all = EXPLORE.map((end) => data(end, scoring));
  const keyOf = (d: Data, i: number) => `${d.end}:${d.s.rows[i]!.player}`;

  // A. Blowouts (2018-19 and 2025-26 have lines). Actual − shipped by expected margin and role.
  console.log("A. Blowouts: mean actual − shipped stack, by |spread| and full-strength minutes");
  const buckets = [
    [0, 4],
    [4, 8],
    [8, 12],
    [12, 99],
  ] as const;
  const roles = [
    ["<20", 0, 20],
    ["20–30", 20, 30],
    ["30+", 30, 99],
  ] as const;
  console.log(`|spread|  ${roles.map(([n]) => n.padEnd(22)).join("")}`);
  const ax: number[] = [];
  const ay: number[] = [];
  const ak: string[] = [];
  const aBase: number[] = [];
  const aFp: number[] = [];
  for (const [lo, hi] of buckets) {
    const cells = roles.map(([, mlo, mhi]) => {
      const res: number[] = [];
      for (const d of all)
        d.s.rows.forEach((r, i) => {
          const o = d.s.odds[i];
          const m = d.s.hMin[i]!;
          if (!o || Math.abs(o.spread) < lo || Math.abs(o.spread) >= hi || m < mlo || m >= mhi)
            return;
          res.push(r.fp - d.base[i]!);
        });
      return res.length ? `${sign(mean(res), 2)} (${res.length})`.padEnd(22) : "—".padEnd(22);
    });
    console.log(`${`${lo}–${hi === 99 ? "" : hi}`.padEnd(9)} ${cells.join("")}`);
  }
  // In-sample size of the effect: shipped × (1 + c × x), x = (|spread| − 6)+ ÷ 10 × (24 − his
  // full-strength minutes) ÷ 10, c by least squares on the relative miss.
  for (const d of all)
    d.s.rows.forEach((r, i) => {
      const o = d.s.odds[i];
      if (!o || !(d.base[i]! > 0)) return;
      ax.push((Math.max(0, Math.abs(o.spread) - 6) / 10) * ((24 - d.s.hMin[i]!) / 10));
      ay.push(r.fp / d.base[i]! - 1);
      ak.push(keyOf(d, i));
      aBase.push(d.base[i]!);
      aFp.push(r.fp);
    });
  const c = slope(ax, ay);
  console.log(
    `In-sample c ${c.toFixed(3)}: squared ${judge(
      ak,
      ax.map((x, i) => (aBase[i]! * (1 + c * x) - aFp[i]!) ** 2 - (aBase[i]! - aFp[i]!) ** 2),
    )}; affected (|spread| > 6) ${judge(
      ak.filter((_, i) => ax[i] !== 0),
      ax
        .map((x, i) => (aBase[i]! * (1 + c * x) - aFp[i]!) ** 2 - (aBase[i]! - aFp[i]!) ** 2)
        .filter((_, i) => ax[i] !== 0),
    )}`,
  );

  // The same, added rather than scaled, for players under 24 minutes only (the table's shape):
  // + a × (|spread| − 6)+ ÷ 10 × (24 − his minutes)+ ÷ 10, a by least squares on the miss.
  const bx2 = ax.map((x) => Math.max(0, x));
  const a = slope(
    bx2,
    aFp.map((f, i) => f - aBase[i]!),
  );
  const add = bx2.map((x, i) => (aBase[i]! + a * x - aFp[i]!) ** 2 - (aBase[i]! - aFp[i]!) ** 2);
  console.log(
    `Added, bench only: in-sample a ${a.toFixed(2)}: squared ${judge(ak, add)}; affected ${judge(
      ak.filter((_, i) => bx2[i]! > 0),
      add.filter((_, i) => bx2[i]! > 0),
    )}`,
  );

  // B. His own history with the absent teammate: his earlier games this season with that
  //    teammate out vs in, against what the context model expects for him.
  console.log("\nB. His own history without the absent teammate (rows with ≥2 earlier such games)");
  const bRows: { k: string; ctx: number; fs: number; fp: number; diff: number; n: number }[] = [];
  for (const d of all)
    d.s.rows.forEach((r, i) => {
      const main = r.absent.filter(counted).sort((a, b) => b.share - a.share)[0];
      if (main?.id == null) return;
      const without = r.past.filter((g) => g.absent.some((a) => a.id === main.id));
      const withHim = r.past.filter((g) => !g.absent.some((a) => a.id === main.id));
      if (without.length < 2 || withHim.length < 3) return;
      bRows.push({
        k: keyOf(d, i),
        ctx: d.ctx[i]!,
        fs: d.fs[i]!,
        fp: r.fp,
        diff: mean(without.slice(-10).map((g) => g.fp)) - mean(withHim.slice(-10).map((g) => g.fp)),
        n: without.length,
      });
    });
  // Does (his own past gain − the model's boost tonight) predict tonight's miss?
  const bx = bRows.map((b) => b.diff - (b.ctx - b.fs));
  const by = bRows.map((b) => b.fp - b.ctx);
  console.log(
    `${bRows.length} player-games; slope of tonight's miss on (own past gain − model boost): ${slope(bx, by).toFixed(3)}`,
  );
  for (const k of [3, 6, 12]) {
    const preds = bRows.map((b, i) => b.ctx + (b.n / (b.n + k)) * bx[i]!);
    const lam = slope(
      bRows.map((b, i) => (b.n / (b.n + k)) * bx[i]!),
      by,
    );
    const shrunk = bRows.map((b, i) => b.ctx + lam * (b.n / (b.n + k)) * bx[i]!);
    console.log(
      `k ${k}: full weight squared ${judge(
        bRows.map((b) => b.k),
        preds.map((p, i) => (p - bRows[i]!.fp) ** 2 - (bRows[i]!.ctx - bRows[i]!.fp) ** 2),
      )}; fitted λ ${lam.toFixed(2)} squared ${judge(
        bRows.map((b) => b.k),
        shrunk.map((p, i) => (p - bRows[i]!.fp) ** 2 - (bRows[i]!.ctx - bRows[i]!.fp) ** 2),
      )}`,
    );
  }

  // C. Stat overlap: the share of his fantasy points that comes from stats the absent player
  //    took a big part of, beyond the absent player's share of the team's fantasy points.
  console.log("\nC. Stat overlap with the absent player (counted absences)");
  const fpOf = (s: string, v: number) => fantasyPoints(withDerived({ [s]: v }), scoring);
  const cx: number[] = [];
  const cy: number[] = [];
  const ck: string[] = [];
  const cBase: number[] = [];
  const cFp: number[] = [];
  for (const d of all)
    d.s.rows.forEach((r, i) => {
      const abs = r.absent.filter((a) => counted(a) && a.id != null);
      if (!abs.length) return;
      // His stat profile: per-game stats over his last 10 games, each stat's FP share.
      const mine =
        d.logs
          .get(r.player)
          ?.filter((g) => g.t < r.t)
          .slice(-10) ?? [];
      if (mine.length < 5) return;
      const myFp = STATS.map((s) => fpOf(s, mean(mine.map((g) => g.line[s] ?? 0))));
      const total = myFp.reduce((a, b) => a + Math.max(0, b), 0);
      if (!(total > 0)) return;
      let x = 0;
      for (const a of abs) {
        const his =
          d.logs
            .get(a.id!)
            ?.filter((g) => g.t < r.t)
            .slice(-10) ?? [];
        if (his.length < 5) continue;
        // His share of each team stat over his last 10 games, weighted by my FP from that stat.
        const overlap = STATS.reduce((acc, s, j) => {
          const team = mean(his.map((g) => d.sideLine.get(g.side)?.[s] ?? 0));
          const share = team > 0 ? mean(his.map((g) => g.line[s] ?? 0)) / team : 0;
          return acc + (share * Math.max(0, myFp[j]!)) / total;
        }, 0);
        x += overlap - a.share;
      }
      cx.push(x);
      cy.push(r.fp / d.ctx[i]! - 1);
      ck.push(keyOf(d, i));
      cBase.push(d.ctx[i]!);
      cFp.push(r.fp);
    });
  const g = slope(cx, cy);
  const q = [0.1, 0.5, 0.9].map((p) => [...cx].sort((a, b) => a - b)[Math.floor(p * cx.length)]!);
  console.log(
    `${cx.length} player-games; overlap − FP share: 10th/50th/90th percentile ${q.map((v) => sign(v)).join(" / ")}; in-sample slope ${g.toFixed(3)}: squared ${judge(
      ck,
      cx.map((x, i) => (cBase[i]! * (1 + g * x) - cFp[i]!) ** 2 - (cBase[i]! - cFp[i]!) ** 2),
    )}`,
  );
  // By tercile of overlap: tonight's relative miss.
  const sorted = cx.map((x, i) => [x, cy[i]!] as const).sort((a, b) => a[0] - b[0]);
  const third = Math.floor(sorted.length / 3);
  [sorted.slice(0, third), sorted.slice(third, 2 * third), sorted.slice(2 * third)].forEach(
    (part, j) =>
      console.log(
        `  tercile ${j + 1}: overlap − share ${sign(mean(part.map((p) => p[0])))}, actual ÷ shipped − 1 ${sign(mean(part.map((p) => p[1])))}`,
      ),
  );
}

main();
