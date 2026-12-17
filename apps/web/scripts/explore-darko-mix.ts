// Exploration (MODEL_CARD, Dec 17, not a test): how much DARKO to mix into our projection, and
// whether the weight should move with the situation. Production's pregame log (games played,
// Oct 21 on): our projection before the mix (`model_fppg`), DARKO's latest line captured before
// tip (as the nightly check scores it), and the result. Squared error decides (Jack, Dec 10).
// Read-only (a read-only transaction); league scoring from the anonymized fixture.
//
//   node --env-file=.env.local --conditions=react-server --import tsx scripts/explore-darko-mix.ts

import { readFileSync } from "node:fs";
import postgres from "postgres";
import { parseSettings } from "@fantasy-copilot/espn";
import { fantasyPoints, withDerived } from "@fantasy-copilot/fantasy-core";
import { mean } from "./teammate-context";

interface Row {
  player: number;
  day: string;
  ours: number;
  morning: number | null;
  darko: number;
  vegas: number | null;
  context: number | null;
  actual: number;
  /** His games recorded this season before this one. */
  gp: number;
}

const SHIPPED = 0.6;
const GRID = Array.from({ length: 21 }, (_, i) => i / 20);

/** Per-player means of d, with a normal 95% interval (as `judge`). */
function judge(rows: Row[], d: (r: Row) => number) {
  const by = new Map<number, number[]>();
  for (const r of rows) by.set(r.player, [...(by.get(r.player) ?? []), d(r)]);
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const half = (1.96 * Math.sqrt(mean(per.map((x) => (x - m) ** 2)))) / Math.sqrt(per.length);
  return `${m >= 0 ? "+" : ""}${m.toFixed(2)} [${(m - half).toFixed(2)}, ${(m + half).toFixed(2)}]`;
}

const mix = (r: Row, w: number) => (1 - w) * r.ours + w * r.darko;
const se = (r: Row, w: number) => (mix(r, w) - r.actual) ** 2;
/** The squared-error-best weight on DARKO, unclipped: Σ(o−a)(o−d) / Σ(o−d)². */
function bestW(rows: Row[]) {
  let num = 0;
  let den = 0;
  for (const r of rows) {
    num += (r.ours - r.actual) * (r.ours - r.darko);
    den += (r.ours - r.darko) ** 2;
  }
  return Math.min(1, Math.max(0, num / den));
}

async function load(): Promise<Row[]> {
  const scoring = parseSettings(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/espn/test/fixtures/league.json", import.meta.url),
        "utf8",
      ),
    ),
  ).scoring;
  const db = postgres(process.env.DATABASE_URL!, { max: 1 });
  // Neon's pooler ignores startup options, so read-only is set on the transaction.
  const rows = await db.begin(
    "read only",
    (sql) => sql<
      {
        player_id: number;
        day: string;
        model_fppg: number;
        morning: number | null;
        vegas_fppg: number | null;
        context_factor: number | null;
        fp: number;
        gp: number;
        darko_line: Record<string, number> | null;
      }[]
    >`
    select p.player_id, to_char(p.tip at time zone 'America/New_York', 'YYYY-MM-DD') as day,
      p.model_fppg, m.model_fppg as morning, p.vegas_fppg, p.context_factor, r.fp,
      (select count(*)::int from game_results r2
        where r2.player_id = p.player_id and r2.game_id < p.game_id) as gp,
      (select s.payload->'perGame' from projection_snapshots s
        where s.source = 'darko' and s.player_id = p.player_id and s.captured_at < p.tip
          and s.as_of >= (p.tip at time zone 'America/New_York')::date - 2
        order by s.as_of desc limit 1) as darko_line
    from pregame_projections p
    join game_results r using (game_id, player_id)
    left join pregame_projections m
      on m.game_id = p.game_id and m.player_id = p.player_id and m.snapshot = 'morning'
    where p.snapshot = 'pregame' and p.model_fppg is not null
  `,
  );
  await db.end();
  return rows
    .filter((r) => r.darko_line)
    .map((r) => ({
      player: r.player_id,
      day: r.day,
      ours: r.model_fppg,
      morning: r.morning,
      darko: fantasyPoints(withDerived(r.darko_line!), scoring),
      vegas: r.vegas_fppg,
      context: r.context_factor,
      actual: r.fp,
      gp: r.gp,
    }));
}

function segment(name: string, rows: Row[], early: Set<string>) {
  if (rows.length < 200) return console.log(`${name.padEnd(34)} n ${rows.length} (too few)`);
  const fit = rows.filter((r) => early.has(r.day));
  const test = rows.filter((r) => !early.has(r.day));
  const w = bestW(rows);
  const wFit = fit.length >= 100 ? bestW(fit) : SHIPPED;
  console.log(
    [
      name.padEnd(34),
      `n ${String(rows.length).padEnd(5)}`,
      `ours ${mean(rows.map((r) => se(r, 0)))
        .toFixed(1)
        .padEnd(6)}`,
      `DARKO ${mean(rows.map((r) => se(r, 1)))
        .toFixed(1)
        .padEnd(6)}`,
      `DARKO−ours ${judge(rows, (r) => se(r, 1) - se(r, 0)).padEnd(23)}`,
      `best w ${w.toFixed(2)} (1st half ${wFit.toFixed(2)})`,
      `2nd half, its w vs 0.6: ${test.length >= 100 ? judge(test, (r) => se(r, wFit) - se(r, SHIPPED)) : "—"}`,
    ].join("  "),
  );
}

async function main() {
  const rows = await load();
  const days = [...new Set(rows.map((r) => r.day))].sort();
  const early = new Set(days.slice(0, Math.floor(days.length / 2)));
  console.log(
    `${rows.length} games played with ours and DARKO, ${days[0]} to ${days.at(-1)}; ` +
      `first half ends ${[...early].at(-1)}\n`,
  );

  console.log("Fixed weight on DARKO: mean squared error (all games)");
  for (const w of GRID.filter((_, i) => i % 2 === 0))
    console.log(`  w ${w.toFixed(1)}  ${mean(rows.map((r) => se(r, w))).toFixed(2)}`);
  const w = bestW(rows);
  console.log(`  best w ${w.toFixed(3)}; vs 0.6: ${judge(rows, (r) => se(r, w) - se(r, SHIPPED))}`);
  const fitW = bestW(rows.filter((r) => early.has(r.day)));
  const test = rows.filter((r) => !early.has(r.day));
  console.log(
    `  1st-half best ${fitW.toFixed(3)}; on the 2nd half vs 0.6: ` +
      judge(test, (r) => se(r, fitW) - se(r, SHIPPED)),
  );
  console.log(
    `  2nd half, 0.6 vs ours alone: ${judge(test, (r) => se(r, SHIPPED) - se(r, 0))}; ` +
      `vs DARKO alone: ${judge(test, (r) => se(r, SHIPPED) - se(r, 1))}`,
  );

  console.log(
    "\nBy situation (squared error; DARKO−ours < 0 means DARKO is better; best w on DARKO)",
  );
  const lateNews = (r: Row) =>
    r.morning != null && r.morning > 0 && Math.abs(r.ours / r.morning - 1) >= 0.05;
  segment("all", rows, early);
  segment("our number moved 5%+ since morning", rows.filter(lateNews), early);
  segment(
    "  didn't",
    rows.filter((r) => !lateNews(r)),
    early,
  );
  segment(
    "teammate out tonight (context ≠ 1)",
    rows.filter((r) => (r.context ?? 1) !== 1),
    early,
  );
  segment(
    "  none",
    rows.filter((r) => (r.context ?? 1) === 1),
    early,
  );
  segment(
    "context boost 10%+",
    rows.filter((r) => (r.context ?? 1) >= 1.1),
    early,
  );
  segment(
    "fewer than 10 games so far",
    rows.filter((r) => r.gp < 10),
    early,
  );
  segment(
    "10–24 games",
    rows.filter((r) => r.gp >= 10 && r.gp < 25),
    early,
  );
  segment(
    "25+ games",
    rows.filter((r) => r.gp >= 25),
    early,
  );
  const q = [...rows].map((r) => r.ours).sort((a, b) => a - b);
  const t1 = q[Math.floor(q.length / 3)]!;
  const t2 = q[Math.floor((2 * q.length) / 3)]!;
  segment(
    `ours < ${t1.toFixed(0)} FP`,
    rows.filter((r) => r.ours < t1),
    early,
  );
  segment(
    `ours ${t1.toFixed(0)}–${t2.toFixed(0)}`,
    rows.filter((r) => r.ours >= t1 && r.ours < t2),
    early,
  );
  segment(
    `ours ${t2.toFixed(0)}+`,
    rows.filter((r) => r.ours >= t2),
    early,
  );
  const gap = (r: Row) => Math.abs(r.darko - r.ours) / Math.max(1, r.ours);
  segment(
    "DARKO and ours within 10%",
    rows.filter((r) => gap(r) < 0.1),
    early,
  );
  segment(
    "10–25% apart",
    rows.filter((r) => gap(r) >= 0.1 && gap(r) < 0.25),
    early,
  );
  segment(
    "25%+ apart",
    rows.filter((r) => gap(r) >= 0.25),
    early,
  );
  segment(
    "DARKO above ours",
    rows.filter((r) => r.darko > r.ours),
    early,
  );
  segment(
    "DARKO below ours",
    rows.filter((r) => r.darko <= r.ours),
    early,
  );
  segment(
    "with Vegas props",
    rows.filter((r) => r.vegas != null),
    early,
  );
  segment(
    "without",
    rows.filter((r) => r.vegas == null),
    early,
  );
}

main();
