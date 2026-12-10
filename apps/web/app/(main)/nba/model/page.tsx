import { Callout, PageHeader, SectionTitle } from "@/components/fc/bits";
import { ErrorNotice } from "@/components/setup-notice";
import { dbConfigured } from "@/lib/db";
import {
  blendSetting,
  currentAccuracy,
  darkoSetting,
  type SourceAccuracy,
} from "@/lib/nba/accuracy";
import { gameDate } from "@/lib/nba/calendar";
import { CHECK_DAY, CHECK_END, type Interval } from "@/lib/nba/context-check";

export const dynamic = "force-dynamic";

const LABEL: Record<SourceAccuracy["source"], string> = {
  ours: "Our model",
  vegas: "Vegas (props)",
  blend: "Blend (shown)",
  espn: "ESPN preseason",
  darko: "DARKO",
};

const cell = (w: { games: number; mae: number | null }) =>
  w.mae == null ? "—" : `${w.mae.toFixed(2)} (${w.games.toLocaleString("en-US")})`;

const signed = (x: number, d = 3) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}`;
/** "−0.012 [−0.030, +0.006] (4,210 games, 310 players)" */
const interval = (i: Interval | null) =>
  i
    ? `${signed(i.mean)} [${signed(i.lo)}, ${signed(i.hi)}] (${i.games.toLocaleString("en-US")} games, ${i.players} players)`
    : "—";

/** Pre-registered tests and where they stand (details in docs/MODEL_CARD.md). */
const TESTS = [
  ["15-game blend toward this season", "Shipped (baseline)"],
  ["Minutes trend", "Shipped: held-out −0.052 FP/game"],
  ["Vegas game environment (team totals)", "Shipped: held-out −0.028 FP/game"],
  ["Minutes × per-minute rate", "Shipped: held-out −0.038 FP/game"],
  ["Opponent defense by position", "Shipped: held-out −0.010 FP/game"],
  ["Minutes × rate for players ESPN didn't project", "Shipped: held-out −0.463 FP/game"],
  ["Opponent defense per stat", "Not shipped: held-out +0.004 FP/game (worse)"],
  ["Teammate absences (boost, then minutes)", "Not shipped: worse even in exploration"],
  [
    "Teammate absences by impact (context model)",
    "Shipped: held-out −0.014 FP/game (2010-17); forward check Jan 15 (below)",
  ],
  [
    "Context model: last season's games; returns only; opponents' absences",
    "Not shipped: failed on 2003-10 (squared error worse); shadow test on this season",
  ],
  ["DARKO in the blend", "Judged nightly on logged games (below)"],
  [
    "Win probability: variance model",
    "Did not ship (Brier 0.0831 vs 0.0778); recalibration after week 13",
  ],
];

export default async function ModelPage() {
  if (!dbConfigured()) {
    return <ErrorNotice title="Model accuracy needs the database" message="Set DATABASE_URL." />;
  }
  const [accuracy, blend, darko] = await Promise.all([
    currentAccuracy(gameDate()),
    blendSetting(),
    darkoSetting(),
  ]);
  const ctx = accuracy.context;
  const e = blend?.evaluation ?? null;
  const d = darko?.evaluation ?? null;
  return (
    <>
      <PageHeader
        title="Model accuracy"
        subtitle="How far each projection has missed, game by game, this season"
      />

      <section className="space-y-1.5">
        <SectionTitle aside="Average miss in fantasy points per game (games scored)">
          Projection sources
        </SectionTitle>
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-3 py-2.5 text-left font-medium">Source</th>
                <th className="px-3 py-2.5 text-right font-medium">Last 7 days</th>
                <th className="px-3 py-2.5 text-right font-medium">Last 30 days</th>
                <th className="px-3 py-2.5 text-right font-medium">Season</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {accuracy.sources.map((a) => (
                <tr key={a.source}>
                  <td className="px-3 py-2.5 font-medium">{LABEL[a.source]}</td>
                  <td className="px-3 py-2.5 text-right">{cell(a.last7)}</td>
                  <td className="px-3 py-2.5 text-right">{cell(a.last30)}</td>
                  <td className="px-3 py-2.5 text-right">{cell(a.season)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          Lower is better. Every evening before tip, the app logs our projection, ESPN&apos;s and
          the Vegas-implied one for every player with a game; the next morning&apos;s box scores
          score them. Vegas only covers players with posted props, so compare it to ours on the
          blend test below (same games). DARKO is its free daily projection, as of the morning.
        </p>
        <p className="px-1 text-xs text-muted-foreground">
          DARKO blend test (same rules as Vegas&apos;):{" "}
          {darko
            ? d
              ? `${d.ships ? "passed" : "did not pass"}: weight ${d.weight}, held-out days ${d.test.blend.mae.toFixed(2)} vs ours ${d.test.model.mae.toFixed(2)} (${d.test.games} games).`
              : `collecting, ${darko.collected.games} games over ${darko.collected.days} days so far.`
            : "waiting for the first nightly check."}
        </p>
      </section>

      <section className="space-y-1.5">
        <SectionTitle>The number under each score</SectionTitle>
        <Callout tone="info">
          {d?.ships
            ? `For players DARKO projects, the app shows and uses ${(100 - d.weight * 100).toFixed(0)}% our model + ${(d.weight * 100).toFixed(0)}% DARKO, the weight its nightly test picks while it passes; if it stops passing, our model alone (ADR-076). DARKO is a morning number, so late news reaches only our part.`
            : "DARKO's share applies only while its nightly test passes; right now it doesn't, so DARKO isn't mixed in."}
        </Callout>
        {blend?.ships ? (
          <Callout tone="info">
            The props blend passed its pre-registered test: for players with Vegas lines the app
            shows and uses {(100 - blend.weight * 100).toFixed(0)}% our model +{" "}
            {(blend.weight * 100).toFixed(0)}% Vegas (refit nightly).
            {e && (
              <>
                {" "}
                On the held-out days it missed by {e.test.blend.mae.toFixed(2)} vs ours{" "}
                {e.test.model.mae.toFixed(2)} ({e.test.games} games).
              </>
            )}
          </Callout>
        ) : (
          <Callout tone="info">
            Our model, until the Vegas blend passes its pre-registered test (7 game days and 800
            games with props; weight fitted on the first half, judged on the second).{" "}
            {blend
              ? `So far: ${blend.collected.games} games over ${blend.collected.days} days${
                  e
                    ? `; last check: ${e.ships ? "passed" : "did not pass"} (weight ${e.weight})`
                    : ""
                }.`
              : "Waiting for the first nightly check."}
          </Callout>
        )}
      </section>

      <section className="space-y-1.5">
        <SectionTitle aside={ctx?.final ? "Judged" : "Interim: decides nothing"}>
          Who&apos;s-missing model: forward check
        </SectionTitle>
        <div className="divide-y overflow-hidden rounded-xl border bg-card text-sm">
          {[
            ["Model − without it (the test)", interval(ctx?.comparison ?? null)],
            ["Games with a teammate boost", interval(ctx?.described.factorAbove1 ?? null)],
            [
              "Games changed only by earlier games",
              interval(ctx?.described.deinflationOnly ?? null),
            ],
            [
              "Average signed miss: with → without",
              ctx?.described.signed.model != null && ctx.described.signed.contextFree != null
                ? `${signed(ctx.described.signed.model, 2)} → ${signed(ctx.described.signed.contextFree, 2)}`
                : "—",
            ],
          ].map(([name, value]) => (
            <div key={name} className="flex items-baseline justify-between gap-3 px-3 py-2.5">
              <span className="font-medium">{name}</span>
              <span className="text-right text-xs tabular-nums text-muted-foreground">{value}</span>
            </div>
          ))}
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          Each player&apos;s average of |projection − actual| with the model minus without it, over
          games from {ctx?.start ?? "the first day it was attached"} to {CHECK_END}; it passes if
          the whole 95% interval is below 0.{" "}
          {ctx?.final
            ? "This is the registered result."
            : `Judged once on ${CHECK_DAY}; until then this is an interim read. Any change to the model, either way, waits for Jack's approval.`}
        </p>
        <p className="px-1 text-xs text-muted-foreground">
          Shadow test (logged, not used; looks on {CHECK_DAY} and after the season):{" "}
          {ctx?.shadow.from
            ? `since ${ctx.shadow.from}, last season's games changed ${ctx.shadow.prior.toLocaleString("en-US")} projections, returns only ${ctx.shadow.returns.toLocaleString("en-US")}; `
            : "last season's games aren't in a scored game yet; "}
          opponents&apos; absences changed {(ctx?.shadow.opp ?? 0).toLocaleString("en-US")}. Results
          stay hidden until each look.
        </p>
      </section>

      <section className="space-y-1.5">
        <SectionTitle>Pre-registered tests</SectionTitle>
        <div className="divide-y overflow-hidden rounded-xl border bg-card text-sm">
          {TESTS.map(([name, status]) => (
            <div key={name} className="flex items-baseline justify-between gap-3 px-3 py-2.5">
              <span className="font-medium">{name}</span>
              <span className="text-right text-xs text-muted-foreground">{status}</span>
            </div>
          ))}
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          A change to the model ships only after it beats the current one on data it wasn&apos;t
          tuned on, with the rule written down before the test runs (docs/MODEL_CARD.md).
        </p>
      </section>
    </>
  );
}
