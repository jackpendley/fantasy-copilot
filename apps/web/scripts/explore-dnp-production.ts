// Exploration (MODEL_CARD, Dec 17, not a test): who doesn't play, from production's records.
// Every pregame-logged player in a finished game, with his status as recorded before the
// snapshot (ESPN injuries and fantasy status, NBA.com's lineups, the official report) and what
// happened (box score: played, dressed but didn't play and why, or not listed). Our accuracy
// numbers grade games played only, so a player who sits scores nothing that's ever graded.
// Read-only; the historical version (scripts/explore-dnp.ts, 2010-13) couldn't tell a coach's
// decision from an injury.
//
//   node --env-file=.env.local --conditions=react-server --import tsx scripts/explore-dnp-production.ts

import postgres from "postgres";
import { mean } from "./teammate-context";

type Flag = "ruled out" | "questionable" | "no flag";
type Outcome = "played" | "coach's DNP" | "other DNP" | "not listed";

interface Row {
  player: number;
  day: string;
  ours: number;
  context: number | null;
  flag: Flag;
  outcome: Outcome;
  fp: number;
  /** Dressed games before this one: how many, and how many he didn't play (last 10 dressed). */
  dressed10: number;
  dnp10: number;
  /** His minutes a game over his last 10 played. */
  min10: number | null;
}

async function load(): Promise<Row[]> {
  const db = postgres(process.env.DATABASE_URL!, { max: 1 });
  // Neon's pooler ignores startup options, so read-only is set on the transaction.
  const [rows, hist] = await db.begin(
    "read only",
    async (sql) =>
      [
        await sql<
          {
            player_id: number;
            game_id: string;
            day: string;
            model_fppg: number;
            context_factor: number | null;
            played: boolean | null;
            reason: string | null;
            fp: number | null;
            out: boolean;
            q: boolean;
          }[]
        >`
    select p.player_id, p.game_id, to_char(p.tip at time zone 'America/New_York', 'YYYY-MM-DD') as day,
      p.model_fppg, p.context_factor, gp.played, gp.reason, r.fp,
      exists (select 1 from status_events e where e.player_id = p.player_id
        and e.game_date = (p.tip at time zone 'America/New_York')::date and e.observed_at < p.captured_at
        and e.status in ('OUT', 'INACTIVE', 'SUSPENSION'))
      or exists (select 1 from official_status o where o.player_id = p.player_id
        and o.game_id = p.game_id and o.observed_at < p.captured_at and o.status = 'Out') as out,
      exists (select 1 from status_events e where e.player_id = p.player_id
        and e.game_date = (p.tip at time zone 'America/New_York')::date and e.observed_at < p.captured_at
        and e.status = 'DAY_TO_DAY')
      or exists (select 1 from official_status o where o.player_id = p.player_id
        and o.game_id = p.game_id and o.observed_at < p.captured_at
        and o.status in ('Questionable', 'Doubtful')) as q
    from pregame_projections p
    left join game_participation gp using (game_id, player_id)
    left join game_results r using (game_id, player_id)
    where p.snapshot = 'pregame' and p.model_fppg is not null
      and exists (select 1 from game_participation x where x.game_id = p.game_id)
  `,
        // Each player's dressed games, for his recent DNP rate (game ids rise with the schedule).
        await sql<{ player_id: number; game_id: string; played: boolean; min: number }[]>`
    select player_id, game_id, played, coalesce(minutes, 0) as min from game_participation
  `,
      ] as const,
  );
  await db.end();
  const by = new Map<number, { game: number; played: boolean; min: number }[]>();
  for (const h of hist)
    by.set(h.player_id, [
      ...(by.get(h.player_id) ?? []),
      { game: Number(h.game_id), played: h.played, min: h.min },
    ]);
  for (const l of by.values()) l.sort((a, b) => a.game - b.game);
  return rows.map((r) => {
    const before = (by.get(r.player_id) ?? []).filter((h) => h.game < Number(r.game_id));
    const last = before.slice(-10);
    const played = before.filter((h) => h.played).slice(-10);
    return {
      player: r.player_id,
      day: r.day,
      ours: r.model_fppg,
      context: r.context_factor,
      flag: r.out ? "ruled out" : r.q ? "questionable" : "no flag",
      outcome:
        r.played == null
          ? "not listed"
          : r.played
            ? "played"
            : /COACH/i.test(r.reason ?? "")
              ? "coach's DNP"
              : "other DNP",
      fp: r.played ? (r.fp ?? 0) : 0,
      dressed10: last.length,
      dnp10: last.filter((h) => !h.played).length,
      min10: played.length ? mean(played.map((h) => h.min)) : null,
    };
  });
}

function table(title: string, groups: [string, Row[]][]) {
  console.log(`\n${title}`);
  console.log("                              n      played  coach's DNP  other DNP  not listed");
  for (const [name, rs] of groups) {
    if (!rs.length) continue;
    const pct = (o: Outcome) =>
      `${((100 * rs.filter((r) => r.outcome === o).length) / rs.length).toFixed(1)}%`;
    console.log(
      `${name.padEnd(30)}${String(rs.length).padEnd(7)}${pct("played").padEnd(8)}` +
        `${pct("coach's DNP").padEnd(13)}${pct("other DNP").padEnd(11)}${pct("not listed")}`,
    );
  }
}

/** Per-player means of d, with a normal 95% interval. */
function judge(rows: Row[], d: (r: Row) => number) {
  const by = new Map<number, number[]>();
  for (const r of rows) by.set(r.player, [...(by.get(r.player) ?? []), d(r)]);
  const per = [...by.values()].map(mean);
  const m = mean(per);
  const half = (1.96 * Math.sqrt(mean(per.map((x) => (x - m) ** 2)))) / Math.sqrt(per.length);
  return `${m >= 0 ? "+" : ""}${m.toFixed(2)} [${(m - half).toFixed(2)}, ${(m + half).toFixed(2)}]`;
}

async function main() {
  const rows = await load();
  const days = [...new Set(rows.map((r) => r.day))].sort();
  console.log(
    `${rows.length} pregame-logged players in finished games, ${days[0]} to ${days.at(-1)}`,
  );
  table("By status before the snapshot", [
    ["ruled out", rows.filter((r) => r.flag === "ruled out")],
    ["questionable / day-to-day", rows.filter((r) => r.flag === "questionable")],
    ["no flag", rows.filter((r) => r.flag === "no flag")],
  ]);

  const clear = rows.filter((r) => r.flag === "no flag");
  const mins = (lo: number, hi: number) =>
    clear.filter((r) => r.min10 != null && r.min10 >= lo && r.min10 < hi);
  table("No flag, by his minutes (last 10 played)", [
    ["no games yet", clear.filter((r) => r.min10 == null)],
    ["under 10", mins(0, 10)],
    ["10–15", mins(10, 15)],
    ["15–20", mins(15, 20)],
    ["20–25", mins(20, 25)],
    ["25–30", mins(25, 30)],
    ["30+", mins(30, Infinity)],
  ]);
  table("No flag, by his DNPs in his last 10 dressed games", [
    ["0", clear.filter((r) => r.dressed10 >= 3 && r.dnp10 === 0)],
    ["1–2", clear.filter((r) => r.dressed10 >= 3 && r.dnp10 >= 1 && r.dnp10 <= 2)],
    ["3–5", clear.filter((r) => r.dressed10 >= 3 && r.dnp10 >= 3 && r.dnp10 <= 5)],
    ["6+", clear.filter((r) => r.dressed10 >= 3 && r.dnp10 >= 6)],
  ]);
  const low = clear.filter((r) => r.min10 != null && r.min10 < 20);
  table("No flag, under 20 minutes: a teammate out tonight?", [
    ["context factor > 1", low.filter((r) => (r.context ?? 1) > 1)],
    ["none", low.filter((r) => (r.context ?? 1) === 1)],
  ]);

  // Points lost: what we projected for unflagged players who then scored nothing.
  const zero = clear.filter((r) => r.outcome !== "played");
  console.log(
    `\nNo flag but didn't play: ${zero.length} of ${clear.length}; we projected ` +
      `${mean(zero.map((r) => r.ours)).toFixed(1)} FP for them on average ` +
      `(${mean(clear.filter((r) => r.outcome === "played").map((r) => r.ours)).toFixed(1)} for those who played)`,
  );

  // Expected points with his DNP risk: (1 − p) × ours, p his DNP share of his last 10 dressed
  // games shrunk by k games, against ours, on every unflagged player (one who sits scores 0).
  console.log(
    "\nExpected FP with his recent DNP risk vs ours (squared error; unflagged players, sitting = 0)",
  );
  const fit = clear.filter((r) => r.dressed10 >= 3);
  for (const k of [0, 5, 10, 20]) {
    const p = (r: Row) => r.dnp10 / (r.dressed10 + k);
    console.log(
      `  k ${String(k).padEnd(3)} ${judge(fit, (r) => ((1 - p(r)) * r.ours - r.fp) ** 2 - (r.ours - r.fp) ** 2)}` +
        `  (${fit.filter((r) => r.dnp10 > 0).length} of ${fit.length} with a recent DNP)`,
    );
  }
}

main();
