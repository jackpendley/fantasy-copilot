import Link from "next/link";
import { DateNav, PageHeader, SectionTitle } from "@/components/fc/bits";
import { TeamTabs } from "@/components/fc/team-tabs";
import { MatchupDays, type MatchupDay } from "@/components/fc/matchup-days";
import { PendingMovesNote } from "@/components/fc/pending-moves";
import { IlReadyNotice } from "@/components/fc/il-return";
import { IlSlotPlans } from "@/components/fc/il-slot-plans";
import { ilReturnPlan, returnView } from "@/lib/nba/il-plan";
import { cutChecks } from "@/lib/nba/sim-jobs";
import { loadPrefs } from "@/lib/nba/prefs";
import { LiveRefresh } from "@/components/live-refresh";
import { minimalOn } from "@/lib/cpu-saver";
import { WinChart } from "@/components/win-chart";
import { dayWindows } from "@/lib/chart-axes";
import { ExpandCard } from "@/components/fc/expand-card";
import { recordOf, weekSide, type WeekSide } from "@/lib/nba/week-summary";
import { PlayerAvatar } from "@/components/fc/player-avatar";
import { Pill, StatusPill } from "@/components/fc/status-pill";
import { TeamLogo } from "@/components/fc/team-logo";
import { ErrorNotice, SetupNotice } from "@/components/setup-notice";
import {
  LAST_SCORING_PERIOD,
  dateForScoringPeriod,
  matchupPeriodOf,
  scoringPeriodForDate,
  scoringPeriodsOf,
  shortDay,
  gameDate,
  nowMs,
} from "@/lib/nba/calendar";
import {
  loadFinalScoreboard,
  loadLeague,
  loadLiveRosters,
  loadOnCourt,
  loadPlayersById,
} from "@/lib/nba/data";
import { dbConfigured } from "@/lib/db";
import {
  cellFromFinal,
  pastOut,
  cellFromLive,
  cellsAhead,
  dayProjection,
  dayTotal,
  gameOn,
  withFinalScore,
  pairBySlot,
  startingSlots,
  type Placed,
} from "@/lib/nba/h2h";
import { outOnDays } from "@/lib/nba/past-status";
import { countsAsStart, liveRows, outToday, trendOf } from "@/lib/nba/live";
import { absences } from "@/lib/nba/availability";
import { perGameProjection } from "@/lib/nba/projection";
import {
  matchupSnapshotsTimed,
  matchupStatesTimed,
  matchupTimeline,
} from "@/lib/nba/matchup-snapshots";
import { SetupError } from "@/lib/env";
import { fmtPts, fmtTip } from "@/lib/format";
import { bestPerGame } from "@/lib/nba/best";
import { asTeam, leagueMatchups, matchupView, type LeagueMatchup } from "@/lib/nba/matchup";
import { placesOn, winChanceLabel } from "@/lib/nba/week";
import { factorOn } from "@/lib/nba/context";
import { cn } from "@/lib/utils";
import { PRO_TEAM_BY_ID, type FantasyTeam, type RosterPlayer } from "@fantasy-copilot/espn";

const STARTING_SLOTS = 9;

/** The score at the top: points so far (big), projected finals, and the win chance. */
type Mode = "past" | "now" | "later";

function Scoreboard({
  me,
  opp,
  myRecord,
  oppRecord,
  sides,
  myBanked,
  oppBanked,
  myFinal,
  oppFinal,
  pWin,
  live,
  decided,
  mode,
}: {
  me: string;
  opp: string;
  /** "5-2 · 3rd". */
  myRecord: string;
  oppRecord: string;
  /** Starts and points per start, so far and still to come (the details). */
  sides: [WeekSide, WeekSide];
  myBanked: number;
  oppBanked: number;
  myFinal: number;
  oppFinal: number;
  pWin: number;
  live: boolean;
  /** Nothing left to play this week. */
  decided: boolean;
  /** A past week shows its final; a later week its projection. */
  mode: Mode;
}) {
  const side = (name: string, record: string, pts: number, final: number, right: boolean) => (
    <div className={cn("min-w-0", right && "text-right")}>
      <div className="text-xs font-medium break-words text-muted-foreground sm:text-sm">{name}</div>
      <div className="text-[11px] text-muted-foreground tabular-nums sm:text-xs">{record}</div>
      <div className="text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl">
        {fmtPts(mode === "later" ? final : pts)}
      </div>
      <div className="text-xs text-muted-foreground tabular-nums sm:text-sm">
        {mode === "now" ? `proj ${fmtPts(final)}` : mode === "past" ? "final" : "projected"}
      </div>
    </div>
  );
  const result = (p: number) => (p > 0.5 ? "Won" : p < 0.5 ? "Lost" : "Tied");
  const fmt = (n: number | null) => (n == null ? "–" : n.toFixed(1));
  type Row = [string, (s: WeekSide, final: number) => string];
  const soFar: Row[] = [
    ["Starts so far", (s) => String(s.startsSoFar)],
    ["Points per start so far", (s) => fmt(s.perStartSoFar)],
  ];
  const left: Row[] = [
    ["Projected starts left", (s) => String(s.startsLeft)],
    ["Projected points per start left", (s) => fmt(s.perStartLeft)],
  ];
  const rows: Row[] = [
    ...(mode !== "later" ? soFar : []),
    ...(mode !== "past" ? left : []),
    ["Starts this week", (s) => String(s.startsSoFar + s.startsLeft)],
    [mode === "past" ? "Final" : "Projected final", (_, final) => fmtPts(final)],
  ];
  const finals = [mode === "past" ? myBanked : myFinal, mode === "past" ? oppBanked : oppFinal];
  const details = (
    <div className="space-y-3">
      <table className="w-full text-sm tabular-nums">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="py-1 text-left font-medium" />
            <th className="max-w-24 truncate py-1 text-right font-medium" title={me}>
              {me}
            </th>
            <th className="max-w-24 truncate py-1 text-right font-medium" title={opp}>
              {opp}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map(([label, value]) => (
            <tr key={label}>
              <td className="py-1.5 pr-2 text-xs text-muted-foreground">{label}</td>
              <td className="py-1.5 text-right font-medium">{value(sides[0], finals[0]!)}</td>
              <td className="py-1.5 text-right font-medium">{value(sides[1], finals[1]!)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        {mode === "past"
          ? "Final scores."
          : mode === "later"
            ? "Projected from today's rosters: each team's best lineup every day, injured players back from their estimated returns. The win chance uses 2025-26 weekly volatility."
            : `Big numbers are points so far${live ? ` (updating every ${minimalOn() ? "5 minutes" : "minute"})` : ""}. Projected finals assume both teams set their best lineup every day; the win chance uses 2025-26 weekly volatility.`}
      </p>
    </div>
  );
  return (
    <ExpandCard details={details} label="Matchup details">
      {/* A long team name wraps rather than shrinking; the scores line up along the bottom. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-3">
        {side(me, myRecord, myBanked, myFinal, false)}
        <div className="flex flex-col items-center gap-1 self-center">
          <span className="text-xs font-semibold text-muted-foreground">VS</span>
          {live && <Pill tone="success">Live</Pill>}
        </div>
        {side(opp, oppRecord, oppBanked, oppFinal, true)}
      </div>
      <div className="mt-4">
        <div className="mb-1.5 flex justify-between text-xs font-semibold tabular-nums sm:text-sm">
          <span className="text-primary">
            {mode === "past" ? result(pWin) : `${winChanceLabel(pWin, decided)} to win`}
          </span>
          <span className="text-muted-foreground">
            {mode === "past" ? result(1 - pWin) : winChanceLabel(1 - pWin, decided)}
          </span>
        </div>
        <div className="flex h-2.5 overflow-hidden rounded-full bg-muted">
          <div className="bg-primary" style={{ width: `${pWin * 100}%` }} />
        </div>
      </div>
    </ExpandCard>
  );
}

/** Every matchup of the week: score (or projection) and win chance; tap one to open it. */
function LeagueStrip({
  matchups,
  names,
  viewed,
  mode,
  href,
  jack,
}: {
  matchups: LeagueMatchup[];
  names: Map<number, string>;
  viewed: number;
  mode: Mode;
  href: (teamId: number) => string;
  /** Jack's team: his matchup always opens from his side. */
  jack: number;
}) {
  // Which side a matchup opens from: Jack's, else the team being viewed, else the home team.
  const side = (m: LeagueMatchup) =>
    [jack, viewed].find((id) => id === m.homeId || id === m.awayId) ?? m.homeId;
  const isOpen = (m: LeagueMatchup) => m.homeId === viewed || m.awayId === viewed;
  const isJacks = (m: LeagueMatchup) => m.homeId === jack || m.awayId === jack;
  /** A finished matchup's score: the winner's in green, the loser's in red (names stay plain). */
  const result = (won: boolean | null) => (won == null ? "" : won ? "text-success" : "text-danger");
  // One fixed layout per team line, whatever the name's length: the name takes the room left
  // (cut with "…"), the score and win chance keep fixed columns, so every box lines up.
  const line = (id: number, pts: number, final: number, p: number | null, won: boolean | null) => (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-2">
      <span
        className={cn("truncate text-xs leading-5", won ? "font-semibold" : "font-medium")}
        title={names.get(id) ?? `Team ${id}`}
      >
        {names.get(id) ?? `Team ${id}`}
      </span>
      <span className={cn("w-12 text-right text-xs font-semibold tabular-nums", result(won))}>
        {fmtPts(mode === "later" ? final : pts)}
      </span>
      <span className="w-8 text-right text-[11px] text-muted-foreground tabular-nums">
        {mode !== "past" && p != null ? winChanceLabel(p, false) : ""}
      </span>
    </div>
  );
  return (
    <section className="space-y-1.5">
      <SectionTitle
        aside={mode === "past" ? "Finals" : mode === "later" ? "Projected" : "Score · win chance"}
      >
        League matchups
      </SectionTitle>
      {/* A swipeable row on phones (Jack's matchup first), a grid from tablet width. */}
      <div className="-mx-3 flex snap-x gap-1.5 overflow-x-auto px-3 pb-1 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:px-0 sm:pb-0">
        {[...matchups]
          .sort((a, b) => Number(isJacks(b)) - Number(isJacks(a)))
          .map((m) => {
            const open = isOpen(m);
            const final = mode === "past" || (mode === "now" && m.decided);
            const decided = final && m.home !== m.away;
            const homeWon = decided ? m.home > m.away : null;
            const awayWon = decided ? m.away > m.home : null;
            // Jack's team on top in his own matchup.
            const jackAway = m.awayId === jack;
            const home = line(m.homeId, m.home, m.homeFinal, m.pHome, homeWon);
            const away = line(
              m.awayId,
              m.away,
              m.awayFinal,
              m.pHome == null ? null : 1 - m.pHome,
              awayWon,
            );
            return (
              <Link
                key={m.id}
                href={href(side(m))}
                aria-current={open ? "true" : undefined}
                className={cn(
                  "w-52 shrink-0 snap-start space-y-0.5 rounded-lg border bg-card px-2.5 py-2 transition-colors sm:w-auto",
                  open ? "border-primary ring-1 ring-primary" : "hover:bg-muted/50",
                )}
              >
                {jackAway ? away : home}
                {jackAway ? home : away}
              </Link>
            );
          })}
      </div>
    </section>
  );
}

/** One team's games this week, highlighted where it starts (projected, or actual for a past week). */
function ScheduleTable({
  rows,
  startsByDay,
  days,
  sp,
  dim,
  statusOf,
  opponentOf,
}: {
  rows: RosterPlayer[];
  startsByDay: Map<number, Set<number>>;
  days: { sp: number; date: string }[];
  sp: number;
  /** Fade days already played (this week only). */
  dim: boolean;
  statusOf: (p: RosterPlayer) => string;
  opponentOf: (proTeamId: number, day: number) => { abbr: string; home: boolean } | null;
}) {
  const starts = (id: number) => [...startsByDay.values()].filter((s) => s.has(id)).length;
  const sorted = [...rows].sort((a, b) => starts(b.id) - starts(a.id));
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b text-xs text-muted-foreground">
            <th className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-medium">Player</th>
            {days.map((d) => (
              <th
                key={d.sp}
                className={cn("px-1 py-2 text-center font-medium", d.sp === sp && "text-primary")}
              >
                {shortDay(d.date).split(" ")[0]}
              </th>
            ))}
            <th className="px-3 py-2 text-right font-medium">Starts</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {sorted.map((p) => (
            <tr key={p.id}>
              <td className="sticky left-0 z-10 bg-card px-3 py-2">
                <div className="flex items-center gap-2">
                  <PlayerAvatar id={p.id} name={p.name} size={28} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1">
                      <span className="max-w-32 font-medium break-words sm:max-w-none">
                        {p.name}
                      </span>
                      <StatusPill status={statusOf(p)} />
                    </div>
                    <div className="text-[11px] text-muted-foreground">{p.positions.join("/")}</div>
                  </div>
                </div>
              </td>
              {days.map((d) => {
                const o = opponentOf(p.proTeamId, d.sp);
                const starting = startsByDay.get(d.sp)?.has(p.id);
                return (
                  <td
                    key={d.sp}
                    className={cn("px-1 py-1.5 text-center", dim && d.sp < sp && "opacity-40")}
                  >
                    {o && (
                      <span
                        className={cn(
                          "inline-flex flex-col items-center gap-0.5 rounded-md px-1 py-0.5 text-[10px] font-medium",
                          starting ? "bg-primary/15 text-foreground" : "text-muted-foreground",
                        )}
                      >
                        <TeamLogo abbr={o.abbr} size={16} />
                        {o.home ? "" : "@"}
                        {o.abbr}
                      </span>
                    )}
                  </td>
                );
              })}
              <td className="px-3 py-2 text-right font-semibold tabular-nums">{starts(p.id)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function WeekPage({
  searchParams,
}: {
  searchParams: Promise<{ day?: string; week?: string; team?: string }>;
}) {
  const today = gameDate();
  const sp = Math.min(Math.max(scoringPeriodForDate(today), 1), LAST_SCORING_PERIOD);
  const thisWeek = matchupPeriodOf(sp);

  let league;
  try {
    league = await loadLeague(sp, today);
  } catch (e) {
    if (e instanceof SetupError) return <SetupNotice message={e.message} />;
    return <ErrorNotice title="Couldn't load the league" message={(e as Error).message} />;
  }
  const params = await searchParams;

  // ?week= any matchup week (past: finals; later: projected); ?team= any team in it.
  const scheduled = league.matchups.filter((m) => m.awayTeamId != null);
  const lastWeek = Math.max(thisWeek, ...scheduled.map((m) => m.period));
  const mp = Math.min(Math.max(Number(params.week) || thisWeek, 1), lastWeek);
  const mode: Mode = mp < thisWeek ? "past" : mp > thisWeek ? "later" : "now";
  const periods = scoringPeriodsOf(mp);
  const inWeek = (id: number) =>
    league.matchups.some((m) => m.period === mp && (m.homeTeamId === id || m.awayTeamId === id));
  const viewedId =
    [Number(params.team), league.me.id].find(inWeek) ??
    scheduled.find((m) => m.period === mp)?.homeTeamId ??
    league.me.id;
  const mineIsJack = viewedId === league.me.id;
  // The league as the viewed team sees it: it's "me" below (Jack's own team by default).
  const data = asTeam(league, viewedId);
  const href = (week: number, team = viewedId) => {
    const q = new URLSearchParams();
    if (week !== thisWeek) q.set("week", String(week));
    if (team !== league.me.id) q.set("team", String(team));
    return `/nba/week${q.size ? `?${q}` : ""}`;
  };

  // Reads that need only the week and teams start now, together (each was waited for in turn).
  const pastDays = periods.filter((d) => d < sp);
  const pastFinalsRead = Promise.all(
    pastDays.map(async (d) => [d, await loadLiveRosters(d, mp, true).catch(() => null)] as const),
  );
  // Past days' final scores, for each game line.
  const pastBoardsRead = Promise.all(
    pastDays.map(async (d) => [d, await loadFinalScoreboard(d)] as const),
  );
  const liveRead =
    mode === "now" ? loadLiveRosters(sp, mp).catch(() => null) : Promise.resolve(null);

  // Jack's Never drop list: an IR return on his roster never cuts them (as on Today).
  const prefsRead =
    mineIsJack && dbConfigured() ? loadPrefs().catch(() => null) : Promise.resolve(null);
  // The props blend for players with Vegas lines, once it has passed its test (else ours).
  const perGame = await bestPerGame([...data.teams.flatMap((t) => t.roster)], data, sp);
  const noDrop = (await prefsRead)?.noDrop;
  const {
    opp,
    myBanked,
    oppBanked,
    myToday,
    oppToday,
    mine,
    theirs,
    pWin,
    myPending,
    oppPending,
    myWeekRoster,
    oppWeekRoster,
    myPlan,
    oppPlan,
  } = matchupView(data, sp, perGame, mp, noDrop);
  const ilPlan =
    mode === "past" ? [] : ilReturnPlan({ roster: myWeekRoster }, data, sp, noDrop, mineIsJack);
  const cutSims = mineIsJack ? await cutChecks(ilPlan, data).catch(() => undefined) : undefined;
  const weekMatchups = leagueMatchups(league, sp, mp, perGame);
  const names = new Map(league.teams.map((t) => [t.id, t.name]));
  const matchup = data.matchups.find(
    (m) => m.period === mp && (m.homeTeamId === data.me.id || m.awayTeamId === data.me.id),
  );
  const iAmHome = matchup?.homeTeamId === data.me.id;
  // Win chances through the week, seen from the viewed team: before each day's games (Jack's
  // own snapshots for his matchups, the league-wide morning log for the rest) and every 15
  // minutes while games are on (matchup_timeline).
  const jackPlays =
    matchup && (matchup.homeTeamId === league.me.id || matchup.awayTeamId === league.me.id);
  const loadHistory = async (): Promise<{ t: number; p: number }[]> => {
    if (!dbConfigured() || !matchup || mode === "later") return [];
    const homeView = (p: number) => (iAmHome ? p : 1 - p);
    const [mornings, through] = await Promise.all([
      jackPlays
        ? matchupSnapshotsTimed(mp).then((rows) =>
            rows.map((h) => ({ t: h.taken_at.getTime(), p: mineIsJack ? h.p_win : 1 - h.p_win })),
          )
        : matchupStatesTimed(mp, matchup.homeTeamId).then((rows) =>
            rows.map((h) => ({ t: h.taken_at.getTime(), p: homeView(h.p_home) })),
          ),
      matchupTimeline(mp, matchup.homeTeamId).then((rows) =>
        rows.map((h) => ({ t: h.taken_at.getTime(), p: homeView(h.p_home) })),
      ),
    ]);
    return [...mornings, ...through].sort((a, b) => a.t - b.t);
  };
  const [live, history] = await Promise.all([liveRead, loadHistory().catch(() => [])]);
  const myLive = liveRows(myToday, live?.get(data.me.id), data.scoreboard);
  const oppLive = opp && oppToday ? liveRows(oppToday, live?.get(opp.id), data.scoreboard) : null;
  const gamesLive = [...myLive, ...(oppLive ?? [])].some((r) => r.row.game?.state === "in");
  const liveGameIds = [
    ...new Set(
      [...myLive, ...(oppLive ?? [])]
        .filter((r) => r.row.game?.state === "in")
        .map((r) => r.row.game!.gameId),
    ),
  ];
  const onCourt = liveGameIds.length
    ? await loadOnCourt(liveGameIds).catch(() => new Map<number, boolean>())
    : new Map<number, boolean>();
  const weekStart = Date.parse(`${dateForScoringPeriod(periods[0]!)}T07:00:00Z`); // Arizona midnight
  const winPoints = [
    ...history.map((h) => ({ t: h.t, pWin: h.p })),
    // "Now" is always the headline number (before today's tips the last logged point is the
    // morning's, and news since can move it).
    ...(pWin != null && mode === "now" ? [{ t: nowMs(), pWin }] : []),
    // A finished week ends at its result.
    ...(pWin != null && mode === "past"
      ? [{ t: weekStart + periods.length * 86_400_000 - 3_600_000, pWin }]
      : []),
  ];

  const days = periods.map((p) => ({ sp: p, date: dateForScoringPeriod(p) }));
  // The chart's days: each one's tips, and its last logged point (a long game's end).
  const dayOf = (t: number) => Math.floor((t - weekStart) / 86_400_000);
  const winWindows = dayWindows(
    weekStart,
    periods.length,
    periods.map((p) => data.games.filter((g) => g.scoringPeriodId === p).map((g) => g.date)),
    periods.map((_, i) => {
      const ts = winPoints.filter((w) => dayOf(w.t) === i).map((w) => w.t);
      return ts.length ? Math.max(...ts) : null;
    }),
  );

  // Every day of the week head to head, rendered together so switching days is instant:
  // past days from ESPN's finals, today live, days ahead projected. ?day= picks the first one.
  const initialDay = periods.includes(Number(params.day))
    ? Number(params.day)
    : mode === "now"
      ? sp
      : periods[0]!;
  const statusOf = new Map(data.injuries.map((i) => [i.playerId, i]));
  const statusFor = (p: { id: number; injuryStatus?: string | null }) =>
    statusOf.get(p.id)?.status ?? p.injuryStatus ?? "ACTIVE";
  const oppAhead = opp ? data.ahead.teams.find((t) => t.id === opp.id) : undefined;
  const people = new Map(
    [...data.teams, ...data.ahead.teams].flatMap((t) => t.roster).map((p) => [p.id, p]),
  );
  const pastFinals = new Map(await pastFinalsRead);
  const pastBoards = new Map(await pastBoardsRead);
  const notRostered = [
    ...new Set(
      [...pastFinals.values()]
        .flatMap((byTeam) => [...(byTeam?.values() ?? [])].flat())
        .map((e) => e.playerId)
        .filter((id) => !people.has(id)),
    ),
  ];
  // Who was ruled out on each past day (no projection shown for them).
  const pastIds = [
    ...new Set(
      [...pastFinals.values()].flatMap((byTeam) =>
        [...(byTeam?.values() ?? [])].flat().map((e) => e.playerId),
      ),
    ),
  ];
  const [dropped, outPast] = await Promise.all([
    loadPlayersById(notRostered, sp).catch(() => new Map<number, never>()),
    outOnDays(
      pastIds,
      pastDays.map((d) => dateForScoringPeriod(d)),
    ).catch(() => new Set<string>()),
  ]);
  // Ruled-out players: out until ESPN's estimated return, then back.
  const out = absences([...data.ahead.me.roster, ...(oppAhead?.roster ?? [])], data.injuries, sp);
  const slots = startingSlots(data.settings.slotCounts);
  const labeled = (placed: Placed[]): Placed[] =>
    placed.map((x) =>
      x.cell.game
        ? {
            ...x,
            cell: {
              ...x.cell,
              game: {
                ...x.cell.game,
                when:
                  x.cell.game.state === "pre"
                    ? fmtTip(x.cell.game.tip)
                    : x.cell.game.state === "post"
                      ? "Final"
                      : x.cell.game.detail || "Live",
              },
            },
          }
        : x,
    );
  const placedFor = (day: number): [Placed[], Placed[]] => {
    if (day === sp) {
      // While a game is on: on the court or on the bench (from ESPN's play-by-play).
      const withCourt = (x: Placed): Placed =>
        x.cell.game?.state === "in" && onCourt.has(x.cell.player.id)
          ? { ...x, cell: { ...x.cell, onCourt: onCourt.get(x.cell.player.id)! } }
          : x;
      return [
        myLive.map(cellFromLive).map(withCourt),
        (oppLive ?? []).map(cellFromLive).map(withCourt),
      ];
    }
    if (day < sp) {
      const past = pastFinals.get(day);
      const final = (teamId: number) =>
        (past?.get(teamId) ?? []).map((e) => {
          // A player dropped since is on no roster now: look him up, or use the day's entry.
          const p = people.get(e.playerId) ?? dropped.get(e.playerId) ?? e.player ?? undefined;
          return cellFromFinal(
            e,
            p,
            p
              ? withFinalScore(
                  gameOn(data.games, p.proTeamId, day, "post"),
                  pastBoards.get(day) ?? [],
                  p.proTeamId,
                )
              : null,
            p ? perGameProjection(p, day).fppg : 0,
            pastOut(e, outPast.has(`${e.playerId}|${dateForScoringPeriod(day)}`)),
          );
        });
      return [final(data.me.id), opp ? final(opp.id) : []];
    }
    const outThatDay = (p: { id: number }) => (out.get(p.id)?.outUntil ?? 0) > day;
    const projAhead = (p: Parameters<typeof perGameProjection>[0]) =>
      outThatDay(p) ? 0 : perGameProjection(p, sp).fppg * factorOn(p, day);
    // A later week shows only who's ruled out: today's day-to-day tags don't reach it.
    const statusAhead = (p: Parameters<typeof perGameProjection>[0]) =>
      outThatDay(p) ? "OUT" : out.has(p.id) || mode === "later" ? "ACTIVE" : statusFor(p);
    // The roster as the projection has it that day (IR returns planned): a returning player is
    // off IR, and whoever he replaces is gone, not on the bench (ADR-080).
    const ahead = (
      roster: typeof data.me.roster,
      plan: typeof myPlan,
      slotOf: Map<number, string> | undefined,
    ) => {
      const placeOf = placesOn(plan, sp);
      const then = roster.flatMap((p) => {
        const place = placeOf(p, day);
        return place === "cut" ? [] : [{ ...p, slot: place === "IR" ? "IR" : "BE" }];
      });
      return cellsAhead(then, slotOf, data.games, day, projAhead, statusAhead, slots);
    };
    return [
      ahead(data.ahead.me.roster, myPlan, mine.slotsByDay.get(day)),
      oppAhead && theirs ? ahead(oppAhead.roster, oppPlan, theirs.slotsByDay.get(day)) : [],
    ];
  };
  const dayBoards: MatchupDay[] = days.map((d) => {
    const [minePlaced, theirsPlaced] = placedFor(d.sp);
    const b = pairBySlot(slots, labeled(minePlaced), labeled(theirsPlaced));
    const ahead = d.sp > sp;
    const totals = {
      mine: dayTotal(b.rows, "mine", ahead),
      theirs: dayTotal(b.rows, "theirs", ahead),
    };
    // Under each total: how the day was projected before tip (past days, and today once every
    // game is over) or, while today's games are on, the live projection.
    const starters = b.rows.flatMap((r) => [r.mine, r.theirs]).filter((c) => c?.game);
    const tipped = starters.some((c) => c!.game!.state !== "pre");
    const over = tipped && starters.every((c) => c!.game!.state === "post");
    const kind = d.sp < sp || over ? "pregame" : "live";
    const proj = ahead
      ? null
      : {
          mine: dayProjection(b.rows, "mine", kind),
          theirs: dayProjection(b.rows, "theirs", kind),
        };
    // Tab scores: ESPN's per-day totals for past days, live today, projected ahead.
    const by = (home: boolean) =>
      (home ? matchup?.homeByPeriod : matchup?.awayByPeriod)?.[d.sp] ?? 0;
    const score =
      d.sp > sp
        ? {
            mine: mine.projectedByDay.get(d.sp) ?? 0,
            theirs: theirs?.projectedByDay.get(d.sp) ?? 0,
          }
        : d.sp === sp
          ? tipped
            ? totals
            : proj! // before tip: the day's projection, as later days show theirs
          : { mine: by(iAmHome), theirs: by(!iAmHome) };
    // ▲/▼ on a tab once its games have started: well above or below the pregame projection, by
    // the same bar as a player's (5+ points and 20%+).
    const pregame = (side: "mine" | "theirs") => dayProjection(b.rows, side, "pregame");
    const trend =
      d.sp < sp || (d.sp === sp && tipped)
        ? {
            mine: trendOf(pregame("mine"), d.sp < sp || over ? score.mine : proj!.mine),
            theirs: trendOf(pregame("theirs"), d.sp < sp || over ? score.theirs : proj!.theirs),
          }
        : null;
    return {
      sp: d.sp,
      label: d.sp === sp ? "Today" : shortDay(d.date).split(" ")[0]!,
      today: d.sp === sp,
      score,
      trend,
      board: { ...b, totals, ahead, proj },
      note:
        d.sp < sp
          ? "Final ESPN fantasy points in each slot. Under the points: his pregame projection, with ▲/▼ when he finished well above or below it."
          : d.sp > sp
            ? "Projected lineups (the best lineup each team can set that day), from rosters after pending moves. The number in each slot is his projection."
            : "ESPN fantasy points in each slot. Under the points: his projection (live: points so far plus the rest of his projection). ▲/▼ = 5+ points and 20%+ off. While his game is on, a green box with a green edge means he's on the court; greyed players don't play today. Tap a player for his card.",
    };
  });
  const opponentOf = (proTeamId: number, p: number) => {
    const g = data.games.find(
      (x) =>
        x.scoringPeriodId === p && (x.homeProTeamId === proTeamId || x.awayProTeamId === proTeamId),
    );
    if (!g) return null;
    const home = g.homeProTeamId === proTeamId;
    return { abbr: PRO_TEAM_BY_ID[home ? g.awayProTeamId : g.homeProTeamId] ?? "?", home };
  };
  // Each side's schedule: everyone who plays for it this week (moves that take effect tomorrow
  // included) and its projected starts; a past week's actual lineups and starts.
  const played = (team: FantasyTeam | undefined) => {
    const rows = new Map<number, RosterPlayer>();
    const startsByDay = new Map<number, Set<number>>();
    for (const [day, byTeam] of pastFinals) {
      const started = new Set<number>();
      for (const e of (team && byTeam?.get(team.id)) ?? []) {
        const p = people.get(e.playerId) ?? dropped.get(e.playerId) ?? e.player ?? undefined;
        if (!p) continue;
        rows.set(p.id, p);
        const wasOut = pastOut(e, outPast.has(`${e.playerId}|${dateForScoringPeriod(day)}`));
        if (countsAsStart(e.slot, opponentOf(p.proTeamId, day) != null, wasOut)) started.add(p.id);
      }
      startsByDay.set(day, started);
    }
    return { rows: [...rows.values()], startsByDay };
  };
  const schedules = [
    mode === "past"
      ? { team: data.me, ...played(data.me) }
      : { team: data.me, rows: myWeekRoster, startsByDay: mine.startsByDay },
    ...(opp
      ? [
          mode === "past"
            ? { team: opp, ...played(opp) }
            : {
                team: opp,
                rows: oppWeekRoster ?? [],
                startsByDay: theirs?.startsByDay ?? new Map(),
              },
        ]
      : []),
  ];
  // Badges: today's statuses this week; a later week only who's ruled out when it starts; none
  // for a past week (today's injuries say nothing about then).
  const scheduleStatus = (p: RosterPlayer) =>
    mode === "now"
      ? statusFor(p)
      : mode === "later" && (out.get(p.id)?.outUntil ?? 0) > periods[0]!
        ? "OUT"
        : "ACTIVE";
  const startsOn = (side: number, day: number) => schedules[side]?.startsByDay.get(day)?.size ?? 0;
  const totalStarts = periods.reduce((a, d) => a + startsOn(0, d), 0);

  // The scoreboard's details: starts and points per start, so far and still to come. Past days
  // count each lineup's actual starts; today splits at each game's tip; days ahead are projected.
  const sideOf = (
    team: FantasyTeam | undefined,
    week: typeof mine | null | undefined,
    today: ReturnType<typeof liveRows> | null,
    banked: number,
  ): WeekSide => {
    const actual = team ? played(team).startsByDay : new Map<number, Set<number>>();
    const sum = (days: number[], by: Map<number, Set<number>> | undefined) =>
      days.reduce((a, d) => a + (by?.get(d)?.size ?? 0), 0);
    const state = new Map((today ?? []).map((r) => [r.row.player.id, r.row.game?.state]));
    const isNow = mode === "now";
    return weekSide({
      pastStarts: sum(
        periods.filter((d) => mode === "past" || (isNow && d < sp)),
        actual,
      ),
      todayStarted: isNow
        ? (today ?? []).filter(
            (r) =>
              r.row.game?.state !== "pre" && countsAsStart(r.slot, r.row.game != null, outToday(r)),
          ).length
        : 0,
      todayLeft: isNow
        ? [...(week?.startsByDay.get(sp) ?? [])].filter((id) => state.get(id) === "pre").length
        : 0,
      aheadStarts: sum(
        periods.filter((d) => mode === "later" || (isNow && d > sp)),
        week?.startsByDay,
      ),
      banked: mode === "later" ? 0 : banked,
      remaining: mode === "past" ? 0 : (week?.remaining ?? 0),
    });
  };
  const sides: [WeekSide, WeekSide] = [
    sideOf(data.me, mine, myLive, myBanked),
    sideOf(opp, theirs, oppLive, oppBanked),
  ];

  return (
    <>
      <PageHeader
        title={`Week ${mp}`}
        subtitle={`${shortDay(days[0]!.date)} – ${shortDay(days.at(-1)!.date)}${opp ? "" : " · no matchup (bye week)"}`}
      >
        <DateNav
          unit="week"
          todayLabel="This week"
          prev={mp > 1 ? href(mp - 1) : undefined}
          next={mp < lastWeek ? href(mp + 1) : undefined}
          today={mode === "now" ? undefined : href(thisWeek)}
        />
      </PageHeader>

      {opp && theirs && pWin != null && (
        <Scoreboard
          me={data.me.name}
          opp={opp.name}
          myRecord={recordOf(data.me, league.teams)}
          oppRecord={recordOf(opp, league.teams)}
          sides={sides}
          myBanked={myBanked}
          oppBanked={oppBanked}
          myFinal={myBanked + mine.remaining}
          oppFinal={oppBanked + theirs.remaining}
          pWin={pWin}
          live={gamesLive}
          decided={mode === "past" || (mode === "now" && mine.remaining + theirs.remaining < 0.5)}
          mode={mode}
        />
      )}

      {/* Right under the headline win chance: the two belong together. */}
      {winPoints.length > 1 && (
        <section className="space-y-1.5">
          <SectionTitle>
            {mode === "now" ? "Win chance this week" : "Win chance during the week"}
          </SectionTitle>
          <div className="rounded-xl border bg-card p-3">
            <WinChart points={winPoints} windows={winWindows} />
          </div>
        </section>
      )}

      {mode === "now" && mineIsJack && (
        <PendingMovesNote mine={myPending} theirs={oppPending} opponent={opp?.name} />
      )}

      {mode === "now" && (
        <IlReadyNotice views={ilPlan.flatMap((r) => returnView(r, cutSims) ?? [])} />
      )}

      {/* Minimal mode (lib/cpu-saver.ts): every 5 minutes; pull to refresh anytime. */}
      <LiveRefresh active={gamesLive} seconds={minimalOn() ? 300 : 60} />

      {opp && (
        <MatchupDays
          days={dayBoards}
          initial={initialDay}
          benchSlots={data.settings.slotCounts.BE ?? 0}
          irSlots={data.settings.slotCounts.IR ?? 0}
          ilPlans={
            // The IL returns the projection assumes: a cut or a move to IL, never an extra player.
            mode !== "past" && (
              <>
                <IlSlotPlans
                  plan={ilPlan}
                  sims={cutSims}
                  who={mineIsJack ? "you'd" : "they'd"}
                  label={mineIsJack ? undefined : data.me.name}
                />
                {oppWeekRoster && (
                  <IlSlotPlans
                    plan={ilReturnPlan({ roster: oppWeekRoster }, data, sp)}
                    who="they'd"
                    label={opp.name}
                  />
                )}
              </>
            )
          }
        />
      )}

      {weekMatchups.length > 1 && (
        <LeagueStrip
          matchups={weekMatchups}
          names={names}
          viewed={viewedId}
          mode={mode}
          href={(team) => href(mp, team)}
          jack={league.me.id}
        />
      )}

      <section className="space-y-1.5">
        <SectionTitle aside={`${totalStarts} ${mode === "past" ? "starts" : "projected starts"}`}>
          Starts by day
        </SectionTitle>
        <div
          className="grid gap-1.5"
          style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
        >
          {days.map((d) => {
            // This week's played days fade; a past week shows each day's actual starts.
            const past = mode === "now" && d.sp < sp;
            const done = mode === "past";
            const games = mine.gamesByDay.get(d.sp)?.size ?? 0;
            const s = startsOn(0, d.sp);
            const crunch = !done && games > STARTING_SLOTS;
            const open = !past && !done && s < STARTING_SLOTS;
            return (
              <div
                key={d.sp}
                className={cn(
                  "rounded-lg border bg-card px-1 py-2 text-center",
                  d.sp === sp && "ring-2 ring-primary",
                  past && "opacity-45",
                )}
              >
                <div className="text-[11px] font-medium text-muted-foreground">
                  {shortDay(d.date).split(" ")[0]}
                </div>
                <div className="text-lg font-semibold tabular-nums">{past ? "–" : s}</div>
                {opp && !past && (
                  <div className="text-[10px] text-muted-foreground tabular-nums">
                    opp {startsOn(1, d.sp)}
                  </div>
                )}
                <div
                  className={cn(
                    "text-[10px] font-medium",
                    crunch ? "text-warning" : open ? "text-info" : "text-muted-foreground",
                  )}
                >
                  {past || done
                    ? ""
                    : crunch
                      ? `${games - STARTING_SLOTS} sit`
                      : open
                        ? `${STARTING_SLOTS - s} open`
                        : "full"}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="space-y-1.5">
        <SectionTitle>Schedule</SectionTitle>
        <TeamTabs
          tabs={schedules.map((x) => ({
            label: x.team.id === league.me.id ? "Your team" : x.team.name,
            content: (
              <ScheduleTable
                rows={x.rows}
                startsByDay={x.startsByDay}
                days={days}
                sp={sp}
                dim={mode === "now"}
                statusOf={scheduleStatus}
                opponentOf={opponentOf}
              />
            ),
          }))}
        />
        <p className="px-1 text-xs text-muted-foreground">
          {mode === "past"
            ? "Highlighted = started that day."
            : "Highlighted = projected to start. “Sit” days have more players playing than slots; “open” days have empty slots a streamer could fill."}
        </p>
      </section>
    </>
  );
}
