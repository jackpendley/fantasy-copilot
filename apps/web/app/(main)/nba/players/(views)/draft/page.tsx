// Players → Draft: the draft in hindsight. Our pre-draft rankings (uploaded in Settings) next to
// ESPN's draft and this season so far, how accurate our preseason projection was, and the draft
// Jack's picks would have been knowing what we know now (lib/nba/draft-review.ts).

import Link from "next/link";
import { Callout, SectionTitle } from "@/components/fc/bits";
import { InfoNote } from "@/components/fc/info-note";
import { DraftTable, type DraftTableRow } from "@/components/fc/draft-table";
import { PlayerCardButton } from "@/components/fc/player-card";
import { ErrorNotice, SetupNotice } from "@/components/setup-notice";
import { DRAFT_FILTERS, DRAFT_SORTS, type DraftFilter, type DraftSort } from "@/lib/draft-table";
import { SetupError } from "@/lib/env";
import { fmtDayTime, fmtPts } from "@/lib/format";
import { MIN_GAMES_JUDGED } from "@/lib/nba/draft-review";
import { loadDraftReview } from "@/lib/nba/draft-view";
import { cn } from "@/lib/utils";

const signed = (n: number) => `${n >= 0 ? "+" : ""}${fmtPts(n)}`;

export default async function DraftPage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; show?: string }>;
}) {
  const params = await searchParams;
  const sort = (DRAFT_SORTS as readonly string[]).includes(params.sort ?? "")
    ? (params.sort as DraftSort)
    : "ours";
  const show = (DRAFT_FILTERS as readonly string[]).includes(params.show ?? "")
    ? (params.show as DraftFilter)
    : "top";
  let v;
  try {
    v = await loadDraftReview();
  } catch (e) {
    if (e instanceof SetupError) return <SetupNotice message={e.message} />;
    return <ErrorNotice title="Couldn't load the draft" message={(e as Error).message} />;
  }
  const name = (id: number) => v.players.get(id)?.player.name ?? `#${id}`;
  // Every row once (the table filters and sorts in the browser), with only what it shows.
  const rows: DraftTableRow[] = v.rows.map((r) => ({
    id: r.entry.player.id,
    name: r.entry.player.name,
    positions: r.entry.player.positions,
    pickedBy: r.pickedBy,
    mine: r.pick?.teamId === v.me,
    oursRank: r.ours?.rank ?? null,
    oursFppg: r.ours?.fppg ?? null,
    pick: r.pick?.overall ?? null,
    actual: r.actual,
    games: r.games,
    now: r.now,
    fppgRank: r.fppgRank,
    redraftRank: r.redraftRank,
  }));
  const a = v.accuracy;

  return (
    <>
      <p className="px-1 text-sm text-muted-foreground">
        Our rankings, ESPN&apos;s draft and the season so far
        {v.rankingsAt ? ` · rankings imported ${fmtDayTime(v.rankingsAt)}` : ""}
      </p>
      {!v.rankingsAt && (
        <Callout tone="info">
          Import your pre-draft rankings in{" "}
          <Link href="/settings" className="underline">
            Settings
          </Link>{" "}
          to compare them with the draft and the season.
        </Callout>
      )}

      {v.rankingsAt && !a && (
        <Callout tone="info">
          How our projection held up appears once ranked players have {MIN_GAMES_JUDGED}+ games.
        </Callout>
      )}

      {a && (
        <section className="space-y-1.5">
          <SectionTitle aside={`${a.n} ranked players with ${MIN_GAMES_JUDGED}+ games`}>
            How our projection held up
          </SectionTitle>
          <div className="space-y-3 rounded-xl border bg-card p-3 text-sm">
            <p>
              Our preseason FP/G was off by <b className="tabular-nums">{fmtPts(a.mae)}</b> a game
              on average.
              {a.baseline && (
                <>
                  {" "}
                  On the {a.baseline.n} who also played 20+ games last season, ours missed by{" "}
                  <b className="tabular-nums">{fmtPts(a.baseline.oursOnSame)}</b>; simply carrying
                  over last season&apos;s FP/G (this season&apos;s scoring) missed by{" "}
                  <b className="tabular-nums">{fmtPts(a.baseline.mae)}</b>.
                </>
              )}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                { title: "Better than we projected", list: a.over },
                { title: "Worse than we projected", list: a.under },
              ].map(({ title, list }) => (
                <div key={title} className="space-y-1">
                  <div className="text-xs font-medium">{title}</div>
                  {list.map((m) => (
                    <PlayerCardButton
                      key={m.playerId}
                      id={m.playerId}
                      className="flex w-full justify-between gap-2 text-xs hover:underline"
                    >
                      <span className="truncate">{m.name}</span>
                      <span className="shrink-0 tabular-nums">
                        {fmtPts(m.pre)} → {fmtPts(m.actual)}{" "}
                        <span className={m.actual > m.pre ? "text-success" : "text-danger"}>
                          ({signed(m.actual - m.pre)})
                        </span>
                      </span>
                    </PlayerCardButton>
                  ))}
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              ESPN&apos;s own preseason projections aren&apos;t kept (ESPN updates them in place),
              so last season is the comparison.
            </p>
          </div>
        </section>
      )}

      <section className="space-y-1.5">
        <SectionTitle
          info={
            <>
              Full-season value: points so far as a starter, plus the rest. Every other team&apos;s
              picks stay as they were. At each of your picks it takes the available player who adds
              the most to the team built so far: points so far (counted at the share of games
              he&apos;d start for you) plus his projected starting points for the rest of the
              season, playoff weeks weighted, positions and roster slots included. A player it takes
              before another team did leaves that team&apos;s pick empty. A player you drafted is
              available after your real pick only while ESPN&apos;s average draft position (else its
              preseason rank) had him going later.
            </>
          }
        >
          Your draft in hindsight
        </SectionTitle>
        {v.hindsight ? (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr className="border-b">
                  <th className="px-3 py-2 text-left font-medium">Pick</th>
                  <th className="px-3 py-2 text-left font-medium">You took</th>
                  <th className="px-3 py-2 text-left font-medium">Knowing what we know now</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {v.hindsight.actual.map((p, i) => {
                  const h = v.hindsight!.hindsight[i];
                  return (
                    <tr key={p.overall}>
                      <td className="px-3 py-1.5 text-muted-foreground tabular-nums">
                        R{p.round} · {p.overall}
                      </td>
                      <td className="px-3 py-1.5">
                        <PlayerCardButton id={p.playerId} className="hover:underline">
                          {name(p.playerId)}
                        </PlayerCardButton>{" "}
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {Math.round(p.value)}
                        </span>
                      </td>
                      <td className="px-3 py-1.5">
                        {h && (
                          <>
                            <PlayerCardButton
                              id={h.playerId}
                              className={cn(
                                "hover:underline",
                                h.playerId === p.playerId && "text-muted-foreground",
                              )}
                            >
                              {name(h.playerId)}
                            </PlayerCardButton>{" "}
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {Math.round(h.value)}
                            </span>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t text-xs">
                <tr>
                  <td className="px-3 py-2 text-muted-foreground">Team</td>
                  <td className="px-3 py-2 font-semibold tabular-nums">
                    {Math.round(v.hindsight.actualValue).toLocaleString("en-US")}
                  </td>
                  <td className="px-3 py-2 font-semibold tabular-nums">
                    {Math.round(v.hindsight.hindsightValue).toLocaleString("en-US")}{" "}
                    <span
                      className={cn(
                        "font-normal",
                        v.hindsight.hindsightValue >= v.hindsight.actualValue
                          ? "text-success"
                          : "text-danger",
                      )}
                    >
                      ({v.hindsight.hindsightValue >= v.hindsight.actualValue ? "+" : "−"}
                      {Math.abs(
                        Math.round(v.hindsight.hindsightValue - v.hindsight.actualValue),
                      ).toLocaleString("en-US")}
                      )
                    </span>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <Callout tone="info">
            Working out the hindsight draft (a minute or so after this visit). Refresh to see it.
          </Callout>
        )}
        {v.hindsight && !v.hindsightFresh && (
          <p className="px-1 text-xs text-muted-foreground">
            From yesterday; today&apos;s is being worked out.
          </p>
        )}
      </section>

      <section className="space-y-1.5">
        <SectionTitle>Rankings vs the season</SectionTitle>
        <DraftTable
          rows={rows}
          initialShow={show}
          initialSort={sort}
          minGamesJudged={MIN_GAMES_JUDGED}
        />
        <InfoNote label="About these columns">
          Ours: our pre-draft rank and projected FP/G. Pick: where ESPN&apos;s draft took him. Now:
          today&apos;s projection. FP/G rk: this season (5+ games). Redraft: by projected points for
          the rest of the season, if the league drafted today.
        </InfoNote>
      </section>
    </>
  );
}
