# Decisions

## ADR-001: one monorepo, NBA first (2026-10-18)

- **Why:** the draft tools, the webapp and later sports share the ESPN client, league scoring, the lineup optimizer and valuation. Separate repos had already drifted (the hoops draft tool is a fork of the football one).
- **Order:** NBA is built until it is complete. Then NFL (import `espn-draft-copilot` with history, plus a companion app), then MLB (import `Fantasy-Baseball-Insight-Tool` with history).
- **Deployments stay separate:** the baseball app keeps its own deployment and password, because a co-manager uses it.
- **Gate:** the baseball repo is private today, so its history gets a secret scan and Jack's approval before it becomes public.

## ADR-002: web stack = the baseball app's (2026-10-18)

- Next.js 16 App Router, React 19, Tailwind v4, shadcn/ui, recharts.
- Supabase Postgres, accessed through the service role from the server only. RLS is enabled with no policies.
- Shared-password session auth, deployed on Vercel.
- **Why:** proven in Jack's baseball app, and the fastest path to a working app before opening night.

## ADR-003: scheduling with Supabase pg_cron (2026-10-18). Superseded by ADR-010

- **Why:** Vercel Hobby crons run once a day, which is too slow for late scratches.
- **How:** `pg_cron` + `pg_net` call `/api/cron/[job]` (bearer `CRON_SECRET`):
  - every 5 minutes from 90 minutes before the first tip until the last tip;
  - hourly otherwise.
- Nightly Python jobs run on GitHub Actions (free on a public repo). Vercel's daily cron is a fallback.

## ADR-004: ESPN writes are "suggest, then one-click apply" (2026-10-18)

- **Default:** the app computes the moves. Jack confirms, then the app submits them. Only players whose games haven't started are moved, and every write is audited.
- **Autopilot** (unattended writes) is a later, opt-in feature with a kill switch.

## ADR-005: free data first; measure before paying (2026-10-18)

- **Core sources:**
  - ESPN fantasy API;
  - ESPN site API (scoreboard, injuries, game summaries with shot coordinates and DraftKings lines);
  - NBA.com daily lineups JSON;
  - NBA official injury report PDFs.
- **Blocked:** stats.nba.com/stats and cdn.nba.com block datacenter IPs.
- **Paid candidates:** The Odds API player props, BALLDONTLIE, RotoWire, SportsDataIO. They're considered only after `news_latency` and model ablations show they would win points.

## ADR-006: ML in Python, served in TypeScript (2026-10-18)

- **Training:** `apps/nba-ml` (Python 3.11, polars, LightGBM, scikit-learn, psycopg) trains with walk-forward splits and pre-registered gates, following MarketScope's ADR-025 pattern.
- **Serving:** nightly predictions go to Postgres. For intraday late news, LightGBM models are exported as JSON and evaluated by a TypeScript tree evaluator, with a parity test against Python.

## ADR-007: lineup optimizer = exact assignment (2026-10-18)

- Every rostered player is assigned a slot (starting, bench or IR) by the Hungarian algorithm.
- The objective is projected points first, then the fewest moves.
- Locked players have only their current slot.
- **Why:** greedy matching is optimal for points, but not for minimizing moves, locks and IR together. The exact solver handles all of them, and at this size it takes microseconds.

## ADR-008: Phase 1 pages read live sources; the database comes with history (2026-10-18)

- **How:** `/today` and `/week` call ESPN (league, NBA schedule, scoreboard, injuries) on each request. That's a handful of parallel fetches at ~100–300 ms each, with the NBA schedule cached in memory for 6 hours.
- **Why:** the app works on opening night as soon as the ESPN cookies are set, with no schema or sync jobs to break.
- **Next:** Supabase arrives in Phase 2, where history is needed: write audit, alerts, `news_latency`, then the warehouse.
- **Dev override:** `ESPN_LEAGUE_FILE` renders the pages from a saved league JSON, for checks without cookies.

## ADR-009: ESPN write safety (2026-10-18)

- **Verified on basketball:** a two-item `ROSTER`/`LINEUP` transaction swapped two players on scoring period 1, and a second one restored them. Both returned `EXECUTED`, and a re-read confirmed each.
- **Server-side checks:** `/api/lineup/apply` reloads ESPN and recomputes the moves, then **refuses (409 "stale") unless they equal what the user confirmed**. The client never dictates moves.
- **Audit:** writes require an audit sink. That's Supabase `espn_actions`, or a local JSONL file in development. Production without Supabase refuses writes.
- **Disabled modes:** writes are disabled while `ESPN_LEAGUE_FILE` is set.
- **No blind retries:** ESPN has no idempotency key. On a lost response, the UI refreshes and shows what ESPN actually has.
  - **Nov 16:** a write waits 30 seconds for ESPN. With no answer (a timeout, a dropped connection) it returns `NO_RESPONSE` instead of throwing, so the attempt is audited like any other write; the page says the outcome is unknown and refreshes. Before, the route failed with a 500 and nothing was logged.
- **Reads time out (Nov 16):** every ESPN and feed read gives up after 15 seconds (`READ_TIMEOUT_MS` in `packages/espn` and `packages/nba-data`), and the worker dispatch after 10. A request that hung held its page or job until Vercel's 300-second limit.
  - **Dec 7:** one exception. PBP Stats sends a whole season at once (2–3 MB), and every 4 AM nightly read hit the 15 seconds from Nov 18, so the player cards' PBP numbers stopped updating. That read now waits 60 seconds; only the nightly and the card's background fill make it. Last season's numbers are final, so they're read once, not every night.
- **Unverified:** whether ESPN accepts changes for future days. Football rejects non-current periods (`TRAN_INVALID_SCORINGPERIOD_NOT_CURRENT`). The UI surfaces ESPN's code if so.

## ADR-010: plain Postgres (Neon free) + an external scheduler; supersedes ADR-003 (2026-10-19)

- **Why not Supabase:** its free plan allows 2 active projects across all organizations Jack owns, and MarketScope and Pokemon-TCGP-DB use both. Jack rejected sharing either project's database and paying for Pro for a few tables.
- **Database:** any Postgres reached through `DATABASE_URL` with the `postgres` client (`prepare: false` for poolers). In production that's **Neon's free plan**, created from Vercel → Storage.
  - Schema: `apps/web/db/migrations/*.sql`, applied by `pnpm db:migrate` (a `schema_migrations` table records what ran).
  - Only server code connects, so there is no RLS layer.
- **Scheduling:** Neon scales to zero and has no pg_cron. Timed jobs are called by a free external scheduler (cron-job.org) at `/api/cron/[job]` with `Authorization: Bearer CRON_SECRET`, every 5 minutes in game windows. Vercel's daily cron remains a fallback. cron-job.org gives up after 30 seconds, so `gameday` answers `{accepted: true}` at once and runs in `after()` within the route's 300-second budget (`?wait=1` waits for the result, for debugging).
- **Size:** big ML data (box scores, shots) lives in local Parquet files (MarketScope pattern). Only small app tables go in Postgres, well under Neon's 0.5 GB.

## ADR-011: one web app with a section per sport (2026-10-19)

- **What:** `apps/nba-manager` became **`apps/web` ("Fantasy Copilot")**. NBA pages live under `/nba/*`, and NFL and MLB will be sibling sections sharing login, alerts, the database and the league switcher.
- **Back-compat:** `/today` and `/week` redirect, so existing bookmarks and the phone home-screen icon keep working.
- **Code layout:** shared code lives in `lib/`, sport code in `lib/<sport>/`, and sport-agnostic logic moves into `packages/*`. No generic sport-plugin layer until a second sport exists.
- **Draft tools:** they stay per-sport extensions (`apps/draft-nba`; later `apps/draft-nfl`). Shared draft modules move to `packages/draft-core` when NFL arrives.
- **Repo history:** the original `~/Projects/espn-hoops-copilot` folder (no git history) is archived after Chrome loads the monorepo copy.

## ADR-012: migrations run on production deploys (2026-10-19)

- **How:** `apps/web`'s `build` runs `scripts/migrate.ts --production-only` before `next build`. It applies pending `db/migrations/*.sql` only when `VERCEL_ENV=production`.
  - Local, CI and preview builds skip it, so unmerged branches never touch the live database.
- **Why:** the schema always matches the deployed code, and the Neon connection string never has to leave Vercel.
- **Database:** the Neon `fantasy-copilot` database (Free, Washington D.C. iad1) is connected to the Vercel project as `DATABASE_URL` for Production and Preview. Previews share it, which is fine because previews never migrate.

## ADR-013: season outlook = the v3 sim in TypeScript, nightly (2026-10-19)

- **Code:** `packages/fantasy-core/src/sim.ts` ports the calibrated v3 sim and is driven by live inputs (`apps/web/lib/nba/outlook.ts`).
- **Parity:** on the draft-day files it reproduces the scratch sim within Monte Carlo noise. Jack: 12.7 wins, 90% playoffs, 24.6% title, against 12.7, 91% and 22.8% originally.
- **Actual results:** completed weeks keep ESPN's actual winner. The current week starts from the points already scored, and only the remaining days are simulated.
- **Manager activity:** this season's `transactionCounter` (lineup moves, adds), blended with last season's for the same owner. The prior weighs 21 days; new owners get a neutral prior (0.7, 0.6/wk). It's read from ESPN, so nothing private goes in git.
- **Schedule:** Vercel cron runs `/api/cron/nightly` at 11:00 UTC (4 AM in Arizona, before games). The page also has a "Run now" button. Runs are stored in `outlook_runs` for the odds-over-time chart. 800 seasons take ~11 s.

## ADR-014: waivers & streaming = re-run the week with the swap (2026-10-19)

- **Method:** for each shortlisted free agent (top 45 by fppg × games this week, plus the top 10 by rest-of-season value) and each drop candidate (the 5 lowest rest-of-season values among droppable players, or none with an open spot), re-run the week projection, i.e. the daily lineup optimizer for every remaining day.
  - The change in projected points becomes a change in P(win this week), using the same model and baseline as `/nba/week` (`lib/nba/matchup.ts`).
- **Timing:** a waiver player counts only from the day his claim processes. A player whose game already tipped today counts from tomorrow. Players in a game in progress are never dropped.
- **Two lists:**
  - **This week**: raises P(win), with the drop that helps most now.
  - **Long term**: rest-of-season gain above 50 points, with the drop that keeps the most value, and this week's cost shown.
- **Writes:** `/api/waivers/add` re-checks against fresh ESPN data before writing:
  - the player is still available, with the same free-agent/waiver status;
  - the drop is still rostered and not locked;
  - an add is left (free agents only).
  - It then sends a `FREEAGENT` add or a `WAIVER` claim, audited as `add-drop` or `waiver-claim`.
  - There's no zero-impact test for adds (a drop can't be undone), so **Jack's first real claim or add is the live test of this path**.

## ADR-015: players & trends from free ESPN sources (2026-10-19)

- **Game logs:** ESPN's public athlete game log (`site.web.api.espn.com/.../athletes/{id}/gamelog`), no cookies. Athlete ids match fantasy ids.
  - Each game is scored with the league's own scoring map, so player pages show _league_ fantasy points.
  - Season averages are regular season only. "Last 5" includes playoffs.
  - Before a player's first regular-season game, the page shows last season's log and says so.
- **Trends:**
  - **Hot & cold:** ESPN's last-7-day average vs projection, with at least 2 games in the window.
  - **Free agents being added:** ESPN ownership change.
  - **Minutes opening up:** a rule, not a model. For each NBA team with a projected 28+ FP/G player ruled out, list the healthy free agents on that team who share a position group (G/F/C).
- **Usage rate is not shown.** The free game log doesn't include it, and it won't be estimated. It comes later with the data warehouse.

## ADR-016: live matchup from ESPN's own live scoring (2026-10-19)

- **Scores come from ESPN:**
  - **Week totals:** `totalPointsLive`, falling back to `totalPoints`.
  - **Today's per-player points and slots:** the `mBoxscore` view (`rosterForCurrentScoringPeriod`).
  - Box scores aren't re-scored. ESPN's numbers are what decide the matchup.
- **Projection during games:**
  - Banked points already include the part of each game played.
  - A starter in a game in progress adds `value × (1 − share of regulation played)`, from the scoreboard's quarter and clock. Overtime counts as finished.
  - Players who haven't tipped add the best-lineup projection, as before.
  - This fixes Week and Waivers too: they previously used `totalPoints` and ignored games in progress.
- **Odds through the week:** the nightly job (11:00 UTC, before games) writes a row to `matchup_snapshots` (migration 0003). The chart shows those, plus "now" once today's games start.
- **Refresh:** the page re-renders every 60 s while a game is live and the tab is visible. No push or websocket.
- **Nav:** "Week" is now labeled **Matchup** (same URL, `/nba/week`), to keep the phone tab bar at 6 tabs.

## ADR-017: trades judged by starting-lineup points, then simulated (2026-10-19)

- **Team value:** projected starting-lineup points for the rest of the season. For every remaining day, take the best lineup from the players with a game, each worth `fppg × min(1, projected games / 82)`.
  - Regular season and playoff weeks are kept separate.
  - Each distinct set of players playing is solved once (memoized), so a team value takes about 5 ms.
  - This captures what raw totals miss: positional fit, schedule overlap, and bench players who never start.
- **Analyzer:** shows the change in starting points for both sides, plus the raw rest-of-season gap (what most managers look at).
  - **"Simulate"** runs the season simulator with and without the trade: 500 seasons each, same seed. It's read-only and runs on demand (~10–30 s).
  - Changes under ~2 points are noise, and the page says so.
- **Target finder:** every 1-for-1 deal with every team (~1,600 pairs, ~5 s, streamed into the page). A deal must:
  1. raise Jack's starting points, ranked by regular-season points plus playoff-week points counted twice;
  2. send the partner at least 95% of the raw season points they give up;
  3. not cost the partner's lineup more than 50 points.
- **Power rankings** order teams by starting points per remaining regular-season week. Playoff and title odds come from the latest nightly outlook run.
- **Navigation:** a League tab (standings → team → trades). On phones, Settings moved to a header gear, so the tab bar stays at 6.
- **Not yet:** 2-for-1 targets, or manager tendencies (who accepts trades, what they value).

## ADR-018: live stat lines and a fixed pregame projection (2026-10-20)

- **Box scores:** each player's box score comes from ESPN's `mBoxscore` view (`stats` entry: source 0, split 5, keyed `"05"+gameId`). It's the same source as the live points, so the two always agree.
- **Fixed pregame projection:** `perGameProjection(p, asOf)` ignores games from the `asOf` scoring period on. ESPN folds a game into the season line as soon as it's played; without this, a player's "projection" would chase his own game.
  - The day board and the week projection pass today's period.
  - Example: Tatum scored 8 on opening night, and his pregame projection stayed 34.0.
- **Updated projection while live:** points so far + pregame × unplayed share of regulation. Once final, the pregame projection is shown under the final score.
- **Arrows (▲/▼):** shown when the updated (or final) number is at least 5 points **and** 20% away from the pregame projection. Small projections need the 5 points; big ones need the 20%.
- **Assumption, to confirm during a live game:** ESPN's season line already includes a game in progress. If it doesn't, the pregame projection only dips during that game and is right again at the final.

## ADR-019: trades v2: market value for the partner, lineup points for Jack, up to 3-for-3 (2026-10-20)

- **Why:** v1 judged fairness with the same projections it optimized. In this league's scoring, ESPN projects Jaylen Brown (24.0 FP/G) below John Collins (24.6), so v1 called Collins-for-Brown fair. No manager would take it: Brown is ADP 34 / $20, Collins ADP 113 / $2.
- **Market value** (`lib/nba/market.ts`), in auction dollars:
  - **Preseason:** the average of ESPN's average auction price, ESPN's own dollar value, and this league's draft slot converted to dollars on the ESPN price curve.
  - **In-season:** shifts toward the player's in-season rank: ESPN's when published, else by FP/G with 3+ games. Weight = games / (games + 20).
  - Dollars are convex, which prices stars correctly.
- **Acceptance:**
  - The partner must get ≥95% of the market value they send.
  - +10% when they give up the deal's best player for more players (consolidation premium).
  - Realism tiers: **likely** (≥105% and their lineup gains), **fair**, **long shot**.
  - Targets show likely and fair only.
- **Jack's side:**
  - Starting-lineup points, regular season + 2× playoff weeks, as before.
  - Jack never sends more than ~125% of the market value he gets. When market and projection disagree that much, the projection may be the one that's wrong.
  - Example: the market prices Tatum like a top-10 player, while ESPN's projection in this scoring is 34 FP/G.
- **Uneven trades** (`applyTrade`): the side getting more players drops its lowest rest-of-season values. The side getting fewer adds the best free agents (never the same one twice). The simulator uses the same balancing.
- **Search:**
  - Each roster's top 10 by market value; every subset pair up to 3-for-3 that could pass the market check.
  - A quick estimate (each player's marginal lineup value), then the exact evaluation of the best 40 per size and partner.
  - Filters: drop deals where anyone cuts a player they just received; merge deals that differ only by throw-ins (<$3); at most 2 ideas per size built on the same outgoing star; 8 per size.
- **Speed:** lineups use the exact greedy (transversal matroid) from the simulator (`greedyStarters`, tested equal to the Hungarian optimizer). The whole search takes ~1.5 s, so it runs live, streamed into the page. This replaces the planned nightly table and second cron.

## ADR-020: steadier outlook: common random numbers, 2,000 seasons, "What changed" (2026-10-20)

- **Why:** Jack's title odds fell from 20% to 15% overnight (Oct 19→20) before any game. Diagnosis:
  - ESPN projections and statuses were unchanged.
  - Two rivals improved through waivers: one filled an empty roster spot (+1,385 projected points), another added two players.
  - The rest was simulation noise: 800 seasons gives about ±1.5 points per run. Worse, any roster change shifted the single random stream for everyone.
- **Common random numbers:** each draw is a hash of (seed, season, player or team, day or week, purpose) via `keyedUniform`, not the next number in a stream.
  - Test: adding a player who never plays leaves every team's odds exactly unchanged.
  - On live data, swapping one bench player moved other teams by at most 0.7 points.
- **2,000 seasons** (about ±0.9 points): ~29 s locally for the simulation, ~32 s for a full run. It fits the 300 s nightly budget.
- **"What changed" on Outlook:** teams whose title odds moved ≥1 point, next to the roster moves between the two runs (`mTransactions2`: waivers, free agents, trades), each valued in rest-of-season points.

## ADR-021: two rosters per team: today's and tomorrow's (2026-10-20)

- **Why:** on opening night Jack moved Lively (OUT) to IL and added Day'Ron Sharpe, and nothing in the app changed.
  - This league's `rosterLocktimeType` is `FIRSTGAME_SCORINGPERIOD`: after the day's first tip, adds, drops and IL moves take effect the next day. Lineup slots still lock per game (`INDIVIDUAL_GAME`).
  - ESPN therefore had Sharpe only on the Oct 21 roster, and every page read the Oct 20 roster.
- **Change:** `loadLeague` also reads `mRoster` for tomorrow and returns it as `ahead` (one more ESPN request).
  - **Today's roster:** the day board and live points.
  - **Tomorrow's:** everything forward-looking: the rest of the week (Matchup, Waivers), League, Trades, Outlook, player pages.
  - **The week projection** plays tomorrow's roster from tomorrow on. New players count from tomorrow (`availableFrom`). Players dropped after the lock still count today (`availableUntil`).
- **Waivers:**
  - Once the roster has locked, an add counts from tomorrow and anyone can be dropped (the drop takes effect tomorrow).
  - If a ruled-out player could move to a free IL slot, that's offered instead of a drop. The app doesn't write the IL move: Jack does it in ESPN, then adds.
- **Parsing fixes:**
  - A player's health comes from the player record. The roster entry's "NORMAL"/"FUTURE_TO_IR" is about the slot, and was hiding OUT and day-to-day statuses for rostered players.
  - `parseTransactions` keeps executed moves with no `processDate` yet (adds made after the lock), dated by `proposedDate`.
- **Effect on opening night:** this week's win chance went from 61.5% to 72.8% once the move counted. Title odds went from 17% to ~28%.

## ADR-022: the outlook re-runs on roster moves (2026-10-20)

- **Why:** Jack wants the odds current after any move, not at 4 AM.
- **Triggers:**
  1. **After a free-agent add made in the app:** `after()` runs it once the response is sent. Claims are caught by the watch once they process.
  2. **Roster watch in `/api/cron/gameday`:** reads ESPN's transaction log for today and tomorrow. Only when a move is under 15 minutes old does it read the last run time, so the database stays asleep otherwise. It needs an external 5-minute scheduler calling the cron route (not set up yet; Jack's call).
  3. **Opening `/nba/outlook`:** if a move is newer than the last run, it starts a run in the background and the page refreshes itself until it's done.
- **One run at a time:** `job_locks` row, expires after 5 minutes (migration 0004).
- **Labels:** each run stores its trigger ("Team X added Player Y") and is stamped with the time its data was read.
- **Mid-day runs:**
  - start tomorrow, on tomorrow's rosters;
  - this week banks every team's live points plus the expected rest of today (the same `remainingToday` logic as the matchup).
- **CPU:** the simulator runs in ~25 ms slices (`simulateSeasonAsync`, same results as `simulateSeason`). Locally, pages took ~1.2 s during a run instead of 34 s.
- **Time:** a run takes ~35 s locally and ~80 s on Vercel, so every route that starts one in the background gets `maxDuration = 300`.

## ADR-023: collect Vegas lines and DARKO for the model (2026-10-21)

- **Why:** Jack wants market data (sportsbooks) and DARKO to train and improve the projections. ESPN's public odds feed drops player props once a season ends, so props can't be backtested historically. They must be collected from now on.
- **Sources** (free, no cookies):
  - **Player props:** ESPN core API `…/events/{id}/competitions/{id}/odds/100/propBets` (DraftKings): points, rebounds, assists, threes, steals, blocks.
    - Each prop is two unlabeled prices. The first is the over: its price matched the one-sided "X+" milestone at the same threshold in 107 of 112 props on opening night.
  - **Game lines:** spread and total from the scoreboard (`fetchScoreboard`). ESPN keeps these for past seasons, so the game-environment model can be backtested.
  - **DARKO:** `darko.app/projections/__data.json` (SvelteKit devalue): per-100 rates, minutes, pace, `asOf`.
    - No stated terms; one request a day.
    - Not yet updated for 2026-27 (as of Jul 26).
- **Storage** (migration 0005): `prop_lines`, `game_lines` and `projection_snapshots`, every row stamped with `captured_at` and tip.
  - Lines are only captured before tip (point in time).
  - Snapshots: `morning` (nightly, 11:00Z), `pregame` (new Vercel cron, 22:00Z) and `close` (re-captured every 5 minutes inside 90 minutes of tip by the gameday job, once a 5-minute scheduler exists). **Nov 16:** inside 20 minutes of tip. Each capture overwrites the last, and the extra captures kept Neon awake (docs/COMPUTE.md §10).
- **Vegas projection** (`lib/nba/vegas.ts`):
  - Remove the bookmaker margin from each over/under, then solve for the mean: normal with variance 2.5×/1.3×/1.35× the mean for PTS/REB/AST, Poisson for 3PM/STL/BLK.
  - This league scores makes, misses and free throws rather than points, so the points line scales the model's shooting volume.
  - The model's per-game box score is ESPN's projected line scaled to our FP/G. Stats without a prop (turnovers) keep the model's number. A points line is required.
- **Use for now:** shown next to our projection (Today rows, player pages) and stored. Lineups, waivers and odds keep using our projection until a pre-registered walk-forward test shows the blend beats it (plan item 5, after 7 game days).

## ADR-024: trades of every size, with the roster moves they force (2026-10-21)

- **Why:** the trades page never showed a 2-for-1, 3-for-1 or 3-for-2. Jack asked for every shape, with the cut (1-for-2) or the free-agent pickup (2-for-1) accounted for.
  - The search ranked candidates by a quick estimate that ignored the free agent Jack would add on a 2-for-1 and the player he'd cut on a 1-for-2. So it discarded every deal sending more than it received before the exact evaluation.
  - Evaluated exactly, 105 realistic, improving 2-for-1s existed on opening night. The earlier explanation ("2-for-1s don't help your thin bench") was wrong.
- **Quick estimate:** adds what the best k free agents bring to Jack's lineup for each open spot. Subtracts the cheapest k cuts (by lineup value) when he receives more.
- **Cuts** (`applyTrade`):
  - the player the lineup misses least, measured on the roster after the trade, with fewer raw points breaking ties. The search uses each player's value before the trade for speed, then re-evaluates its finalists exactly;
  - never a player just received, never one on IR. A deal that would need that is dropped (`fits`).
- **IL:** an incoming player who's ruled out takes a free IL slot instead of an active spot. His value still counts, since he comes back.
- **Free-agent fills:** the best available, shared between the two sides. The analyzer warns when Jack has no adds left this week; the numbers assume the pickup happens now.
- **Page:** a chip for every size with its count, a "no realistic X-for-Y" note for empty ones, and each idea's moves in the list.
- **Speed:** ~1.6 s locally for the full search.

## ADR-025: game environment ships; props are tracked for a walk-forward test (2026-10-21)

- **Game environment** (MODEL_CARD.md): projection × (team's implied points ÷ league average)^0.75. Pre-registered on 2025-26, held out on 2024-25: −0.028 FP/game [−0.047, −0.008].
  - Applied wherever a line is posted: today's day board (lineups, live projections) and today's part of the week.
  - League average fixed at 115.3 (2025-26) until this season's lines are collected.
- **Props:** Jack wants Vegas to train the model, not just sit beside it.
  - Each pregame snapshot stores our projection and the props-implied one per player. Next morning's box scores are stored to score them (migration 0006).
  - The pre-registered test runs at `/api/model/props` once there are 7 game days and 800 games. A blend ships only if it beats our model on the later half of the days.
- **Box scores:** ESPN summary per finished game (`parseBoxScore`), one request per game per day.

## ADR-026: injury timelines and IL returns in every season-long number (2026-10-27)

- **Why:** ESPN's season projection never changes after the preseason (Jalen Williams is still at 70 games), so trades, league strength, waivers and the Outlook ignored injuries. Jack's Duren is on IL with a ~2-week timeline.
- **Data:** ESPN's injury feed estimates a return date for nearly every ruled-out player (`details.returnDate`: Duren Nov 9, Edwards Dec 21, Jalen Williams Mar 2). It is parsed in `parseInjuries`, and logged with each status (`status_events.return_date`, migration 0007) so the estimates can be checked later.
  - Status logging now also runs in the morning and pregame jobs, since the 5-minute job has no scheduler yet.
- **Availability** (`lib/nba/availability.ts`):
  - A ruled-out player is out until his estimated return; day-to-day players are handled by the daily play chances.
  - No date: assume a week (re-read daily). A passed date while still out: tomorrow.
  - A return after the fantasy season counts as out for the season.
- **teamValue:** each player counts from his return day.
  - A player returning from the IR slot to a full roster costs the player who'd add the fewest lineup points from that day on. Someone out for the season is the natural cut.
  - Every team follows the same rule. The resulting `activations` are shown as an "IL return plan" on Today, Waivers and team pages.
- **Week projection:** a ruled-out player is out until his date, then back (no longer "OUT for the whole week").
- **Simulator:**
  - `outUntil` sets a known injury's length in team games; `reserve` starts a player in the IR slot, coming back in place of the roster's weakest player.
  - **Bug fixed:** players moved to the IR slot never healed (their injury only counted down while on the active roster), so they never came back.
- **Effect** (Oct 27, 1,000 seasons): the team with the longest injuries went from 18.0% to 10.5% for the title. Jack went from 16.3% to 17.1%.
- **Speed:**
  - `teamValue` now uses per-day bitmasks and cached per-game values.
  - The trade search evaluates the top 20 candidates per size and partner instead of 40: the same top 20 ideas on the live league, in about 2.4 s.

## ADR-027: waivers by lineup fit, ranked in expected wins (2026-10-27)

- **Why:**
  - Every suggestion dropped the same player (Egor Demin), and the top adds were more centers for a roster that already had six.
  - Season value was raw FP/G × games, so a center who'd never start counted in full. Drop candidates were the five lowest raw values.
- **Season value of a move** = change in `teamValue` (rest-of-season starting-lineup points, playoff weeks ×2) with the add in place of the drop. That counts positions, every player's schedule, injuries and IL returns (ADR-026). Waiver claims count from when they clear.
- **Drops:** every droppable player is tried for every add. Ties (bench players who'd start nothing either way) keep the better depth piece.
- **One currency, expected wins:**
  - net = this week's change in win chance + (rest-of-season points − this week's) × wins per point;
  - wins per point = the slope of a week's win probability at an even matchup of a typical week (`pointsToWins`, ~0.24 wins per 100 points).
  - Each add gets the drop that maximizes net. "Best moves" ranks by it.
  - Streams that help now but cost more later sit in a folded "this-week-only" list, with the cost shown.
- **Explanations** come from the same lineups: "Starts ~59 of his 68 games left for you · Robinson would have started 59".
- **Also fixed:** a player ESPN didn't project (deep free agents) was projected at his raw season average. After one game, Mo Bamba was "38.5 FP/G" and the top suggestion. Such players now blend toward 15 FP/G (the median ESPN projection among projected free agents), with the same 15-game weight as everyone else.

## ADR-028: win probability: keep the model, never show certainty early, log every matchup (2026-10-27)

- **Why:** week 1 showed 99% on Thursday and 100% before Sunday's games.
- **Test** (pre-registered, MODEL_CARD.md): a variance model a·E + b·E², fitted on this league's 2025-26 weeks 2–10 and tested on weeks 11–19. Brier 0.0831 vs the current 0.0778, so it didn't ship. The current model is mildly overconfident at the top (95–100% → 93% actual).
- **Changed:** `winChanceLabel` shows ">99%" / "<1%" until nothing is left to play (Matchup scoreboard, Waivers).
- **Logging:** the nightly job logs every league matchup's state (`matchup_states`, migration 0008) for a pre-registered recalibration on this season's data (fit weeks 2–7, test 8–13).
- **Script:** `scripts/calibrate-win-prob.ts` reproduces the 2025-26 test.

## ADR-029: Today & Matchup in the ESPN-mobile style, with player cards (2026-10-27)

- **Rows** (Today `PlayerRow`, Matchup `H2HBoard`):
  - fixed height (76 px);
  - 44 px photo (30 px on phones in the two-team board);
  - name with team logo; position and game state; a one-line stat summary once he plays.
  - Under the points: one unlabeled number, the most accurate projection source (our model until the Vegas blend passes; see the plan's PR 5). Before tip and after the final it's the pregame number; while live, points so far plus the rest of it. ▲/▼ as before.
  - A ruled-out player whose team plays shows nothing (was "0.0").
- **Matchup days:**
  - All days of the week are rendered with the page (past days from ESPN finals, loaded in parallel; today live; days ahead projected). A client component switches days instantly and keeps `?day=` in the URL with `history.replaceState`.
  - Days ahead fill empty starting slots with idle players, as ESPN does.
  - Bench and IL rows are padded to the week's largest count (this league's bench is unlimited), so the board is the same height every day.
- **Player card:** tap any player on Today, Matchup, Waivers, Players or team pages.
  - Display: a dialog on desktop, a bottom sheet on phones. Data loads from `/api/players/[id]/card` (`lib/nba/player-card.ts`), prefetched on hover and cached for the visit.
  - Sections:
    - next-game projection: ours, Vegas and ESPN, plus tonight's prop lines;
    - key numbers;
    - last 10 games with a sparkline;
    - per-stat contributions in this league's scoring;
    - rest of season: games left (injury-aware), points, starts on the owner's lineup, market value, ownership;
    - schedule.
  - It replaces the tap-to-expand box score. The Trades page keeps its checkboxes (a tap there toggles the pick).
- **Client-safe helpers:** `fmtPts`, `slotRank` and `shortName` moved to `lib/display.ts`. `lib/format.ts`, which needs the server-only env, re-exports them. Game-time labels are formatted on the server.

## ADR-030: the most accurate projection: tracked, blended only through the test (2026-10-27)

- **Jack's call:** one number under each score, chosen by measured accuracy (not the highest), while our own model keeps being improved.
- **Logging** (migration 0009):
  - The pregame snapshot now stores our projection for **every** player with a game, plus ESPN's preseason one as a baseline, and Vegas' where posted. Before, only players with props were logged.
  - Morning box scores (`game_results`) score them.
- **Blend:**
  - Each morning, after recording results, `refreshBlend` re-runs the pre-registered props test (`lib/nba/props-eval.ts`) on everything logged and stores the outcome (`model_settings.props_blend`).
  - The weight stays 0 unless the test passes; it's refit nightly and judged each time on the later half of the days.
  - `bestPerGame` (`lib/nba/best.ts`) turns it into today's projections. Today, Matchup (and its win odds) and the player card use them. It adds nothing while the weight is 0.
- **Accuracy page** (`/nba/model`, linked from Settings and the card): average miss per source over the last 7 and 30 days and the season, the blend's status, and every pre-registered test with its result.

## ADR-031: no teammate role boost (2026-10-27)

- A per-game boost for minutes vacated by absent regular teammates was tried in three forms (any absence, scaled by role, same position) on 2025-26.
- None beat the current model even in exploration (best: −0.003 FP/game, CI [−0.009, 0.004]), so it isn't pre-registered or shipped (MODEL_CARD.md).
- Role changes keep coming through the blend toward this season's games and the minutes trend.
- `scripts/backtest-projection.ts` keeps the variants for a later retry with real pregame absences (`status_events`).

## ADR-032: the simulator's roster never grows; golden results guard it (2026-10-29)

- **Fix:** an IR return drops the fill-in, or the weakest player if the fill-in was already streamed away (MODEL_CARD, "IR-return roster bug").
- **Guard:** the simulator's results on a synthetic league are recorded in `test/sim.test.ts`. A speed change must match them to the last bit; the 5× rewrite did. They are re-recorded only for a deliberate model change, as here.
- **Test:** no roster ever exceeds the league limit.

## ADR-033: waiver moves are checked with the season simulation, title odds first (2026-10-29)

- **Context:**
  - The quick Waivers ranking values a roster as fixed for the rest of the season.
  - The Outlook simulates streaming, injuries and the playoffs.
  - The two disagreed: Demin → Gillespie was "+0.31 wins" on Waivers and about neutral in the simulator (after ADR-032).
- **Decision:** the top 4 quick moves are simulated against the current roster (`lib/nba/move-sim.ts`): 800 seasons, the same random draws, paired season by season for standard errors.
  - A title change larger than twice its error decides (Jack's choice: title odds first).
  - Otherwise a clear change in expected wins decides.
  - Otherwise the move is "about even".
  - Checked moves show the simulator's verdict and lead the list; the quick estimate stays as a breakdown.
- **Budget:** Vercel Hobby includes 4 active CPU-hours a month (exceeding pauses functions for up to 30 days).
  - A check costs ~40 s on Vercel. It runs in the background (`view_cache` "move-checks") after roster-move refreshes, nightly, and when a visit finds it stale.
  - It skips when nothing relevant changed, with a 30-minute cooldown for short-list churn when Jack's roster is unchanged.
- **Precision:** at 800 seasons a title change is ±~3.3 points (2 SE) and expected wins ±~0.14. Most single waiver moves fall inside that, so they show as even. That is the honest answer: the simulator says the difference is smaller than the noise.

## ADR-034: projections are minutes × rate (2026-10-29)

**Decision:** a role change shows up in minutes before anything else, so the projection now believes this season's minutes quickly (2 prior games) and his fantasy points per minute slowly (15 prior games).

**Evidence:** it passed the pre-registered walk-forward test on held-out 2024-25: −0.038 FP/game, CI [−0.065, −0.010], with the biggest gain in games 1–20 (MODEL_CARD).

**Why it mattered:** it answers whether hot starters were better adds. Minutes gains count fast; a per-minute scoring streak counts slowly, because that part is mostly noise.

## ADR-035: player card v2 (2026-10-29)

**Tabs:** "Live"/"Final" while his game is on today (otherwise "Next game"), and "Season" (this season against last).

**Game state:** comes from today's scoreboard, so a game that has tipped is never "upcoming". ESPN's game log can trail a game by hours, so yesterday's and today's finished games are read from the box score when the log hasn't added them (the Austin Reaves card that still showed last night's game as "tonight").

**Freshness:**

- The client keeps a card 60 s (15 s live), refreshes every 20 s while open during a game, and refetches when the app returns to the foreground.
- The API sends `no-store` while live.

**Sources (free):**

- ESPN: PER, TS%, eFG%, AST/TO ratios, +/-. ESPN leaves usage, VORP and rebound rate at 0, so they aren't shown from it.
- PBP Stats: usage, shot quality, shot zones. The league-wide pull takes 3–4.5 s, so the nightly job stores it in `pbp_players` (migration 0012); the first card fills it once if empty.
- DARKO: daily projection, scored with league settings. Its data endpoint has no DPM.

**Bars:** FG and FT are one net bar each.

## ADR-036: opponent defense by position ships; teammate-absence minutes don't (2026-10-29)

- **Opponent defense by position:** passed the pre-registered held-out test (MODEL_CARD).
  - The factor (opponent × the player's first listed position, shrunk by 200 player-games) multiplies the daily and weekly projections next to the Vegas game environment.
  - It is rebuilt nightly. The logged projection records the factor, and the table is computed with it divided back out (no feedback).
- **Teammate absences as minutes:** worse at every setting on 2025-26, so not shipped. Sportsbook props handle tonight's absences once the blend passes its test.

## ADR-037: unprojected players get minutes × rate; per-stat defense doesn't ship; DARKO is tested forward (2026-10-29)

- **Unprojected players:** players ESPN doesn't project but who have season minutes now use minutes × rate.
  - Generic priors: 22.8 minutes, the median projected free agent; 0.658 FP per minute, so 15.0 FP/G before he plays.
  - Held out −0.46 FP/game (MODEL_CARD C).
- **Opponent defense per stat:** worse than the overall factor on both seasons, so not shipped (MODEL_CARD E).
- **DARKO:** can't be backtested, so it is judged forward on logged games with the props test's rules. That reuses `evaluateProps`: DARKO's number goes in the rows' `vegas` slot.
  - The evaluation runs nightly but changes nothing by itself.
  - If it passes, wiring DARKO into projections is a separate PR.

## ADR-038: availability: fitted chances fail; official statuses are tested forward (2026-10-30)

- **Fitted play chances fail.** They were fitted from the league's official injury reports (status × time before tip × games missed in a row). On held-out 2024-25 they beat today's app (ESPN "day-to-day" = 0.75) by a wide margin, but did not beat simple fixed chances per official status. They don't ship (MODEL_CARD).
- **The gain is in the data source, not the fit.** ESPN's feed only says Out or Day-To-Day; the official report separates probable (~95% play), questionable (~55%) and doubtful (~2%).
- **Next: a forward test.** Using the official statuses with the existing priors wasn't pre-registered, and both past seasons are now seen. It is pre-registered as a forward test on logged 2026-27 data against ESPN's actual statuses at the same moments.
- **Reading the reports politely.**
  - The parser lives in `packages/nba-data` (`unpdf`).
  - A first backfill burst (~16,000 guessed file names) got this machine refused by the league's CDN for about an hour.
  - The harness now requests only files that should exist, one every 2 seconds, and never caches a miss.
  - The live job reads at most one new report per 15 minutes.

## ADR-039: win probability: log each start's spread for a quicker test; matchup rows fit their content on phones (2026-11-01)

- **Why:** the last day of week 2 showed 98% for a +39.5 projected margin with 3 starters against 5. The model's spread (0.14 × points to come) suits a whole week but is far too narrow for one day: one game swings ±11–20 points.
- **Candidate C** (MODEL_CARD.md, Pre-registration 3): each projected start contributes (8.8 + 0.22 × projection)² of variance, a line fitted on two seasons of player game logs, not on matchup results. With no parameter to fit on matchups, it can be tested on weeks 3–7 (evaluated once, after Dec 6) instead of waiting for weeks 8–13.
- **Logging:** `projectTeamWeek` returns `startVar`; `remainingTodayVar` covers today's board (games in progress by the share left). `matchup_states` gains `home_start_var` / `away_start_var` (migration 0015). The app still shows the current model until C passes.
- **Matchup rows on phones:** a row is as tall as its taller side (`min-h-[52px]`), not a fixed 92 px, so short blocks have no empty space under them. Both sides share the row, so they stay level. From `sm` up rows keep their fixed 76 px.

## ADR-040: phone matchup rows: fixed 58 px, every line on one line (2026-11-01)

- **Why:** Jack wants every box the same size with no space below, and the stats on one line (replaces ADR-039's content-height rows).
- **Layout** (phones in portrait, below `sm`):
  - three single lines: name with logo, positions and pill; the game; the stats;
  - the score sits in the corner beside the name and game, so the stats line gets the cell's full width;
  - stats in phone form, `compactStatSummary`: "24p 5r 2a 1s 1b 2 3pm".
- **Room for names:** the slot column is 26 px (was 30), the board is wider than the page gutter by 8 px a side (was 4), the name line's gaps are 2 px, an empty status pill takes no gap, and names are 12 px.
- **Measured** on week 2's boards (181 player cells a width):

  | Width      | Names cut         | Game or stats cut |
  | ---------- | ----------------- | ----------------- |
  | 320 px     | 104               | 0                 |
  | 360 px     | 28                | 0                 |
  | 375 px     | 8                 | 0                 |
  | 390–414 px | 1 (T. Murphy III) | 0                 |
  | 430 px     | 0                 | 0                 |

  Every row is 58 px (59 with its divider).

## ADR-041: win probability: candidate C tested on 2025-26 now, not shipped (2026-11-01)

- **Why now:** C needs each remaining day's projected starters. They weren't logged last season, but ESPN still serves this league's 2025-26 rosters for every day. So the test was rebuilt instead of waiting for this season's logs (MODEL_CARD Pre-registration 3b, committed before the run; `scripts/backtest-win-prob.ts`).
- **Result:**
  - 834 matchup-mornings: Brier 0.0865 (C) vs 0.0872 (current); last two days 0.0493 vs 0.0516.
  - Difference by matchup-week −0.0005 [−0.0028, +0.0017].
  - **Not shipped.** The app keeps the current model.
- **Both models are overconfident at the top:** 95%+ won 92–94% of the time. The weeks 3–7 forward test of C and Pre-registration 2 (which has a shared-surprise term) still run.

## ADR-042: one-line text shrinks to fit instead of being cut (Today and Matchup) (2026-11-01)

- **Why:** Jack wants the full stat labels ("24 PTS 5 REB 2 AST"), not ADR-040's one-letter forms, and nothing cut off on any phone. A fixed font can't do both: the longest stat line needs about 200 px at 10.5 px, and a phone cell has 131–160 px.
- **`FitText`** (`components/fc/fit-text.tsx`): a one-line span that, when its text is wider than its space, shrinks its font until it fits. It re-fits when the space changes (rotation, resizing).
- **Used for:**
  - **Matchup phone cells:** name, game, stats;
  - **Today rows:** name, game line, injury note;
  - **Matchup scoreboard:** team names.
- **More room on narrow phones:**
  - **Matchup:** the board is 4 px from the screen edges; cell padding 2 px; stat labels drawn at 85% of the numbers; tight letter spacing on stats; ESPN's short status badges (O, D, Q, DTD, P).
  - **Today:** short badges on phones ("Start"/"Exp", O/D/Q); a 48 px points column. Under 390 px the photo is 32 px, with a narrower slot chip and tighter gaps; under 340 px there's no photo.
- **Measured** (week 2's Matchup days, Today on Nov 1):
  - **Cut text:** none at 320–932 px.
  - **Today:** everything stays at full size from 320 px up.
  - **Matchup, 375 px and up:** names ≥ 9 px; game and stats ≥ 9.8 px.
  - **Matchup, 360 px:** one name at 7.7 px.
  - **Matchup, 320 px:** long names and stat lines go down to 4–8 px.

## ADR-043: one text scale per board, not per line (2026-11-01)

- **Why:** with ADR-042, each line shrank on its own, so one long name came out smaller than every other name. Jack wants every row to look the same: if one line must shrink, the rest match.
- **`FitGroup`** (`components/fc/fit-text.tsx`):
  - it finds the single scale at which every `FitText` inside it fits, and sets it as `--fit`;
  - the group's phone font sizes are `calc(Npx * var(--fit, 1))`, so names, positions, badges, game and stat lines, scores and slot labels shrink together.
  - **Matchup:** one group covers all seven days (the days not shown are laid out invisibly, `inert`, phones only), so switching days never changes the scale.
  - **Today:** one group covers all rows.
- **Less shrinking needed:**
  - short names drop generational suffixes ("T. Murphy III" → "T. Murphy"; the card keeps the full name);
  - on phone Matchup cells, the status badge leads the game line at the outer edge instead of sitting on the name line;
  - the score's two numbers sit level with the name and game lines.
- **Scoreboard:** a long team name wraps to a second line instead of shrinking; both scores line up along the bottom.
- **Measured** (week 2):

  | Width         | Matchup scale | Today scale |
  | ------------- | ------------- | ----------- |
  | 412 px and up | 100%          | 100%        |
  | 390 px        | 98%           | 100%        |
  | 375 px        | 94%           | 100%        |
  | 360 px        | 90%           | 100%        |
  | 320 px        | 70%           | 100%        |

  No cut text, overlaps or horizontal scroll at 320–932 px; slot labels stay inside their column.

## ADR-044: full short names, badges on the name line, "7:00 PM" (2026-11-01)

- **Jack's call, replacing two parts of ADR-043:**
  - short names keep generational suffixes ("T. Murphy III");
  - the status badge goes back on the name line (short form on phones);
  - tip times read "7:00 PM", not "7:00p" (`compactClock`).
- **Cost:** the tightest Matchup line is again a long name with a badge. The board's one scale is 100% from 412 px, 87% at 390 px, 75% at 375 px, 65% at 360 px and 34% at 320 px. Nothing is cut or overlapping at 320–932 px. Today stays at 100% at every width.
- **Side notes fit alone:** a long injury note on Today (landscape and desktop) shrinks on its own (`FitText alone`) instead of shrinking every row. Today's desktop sizes are on the shared scale too, so a too-long name there shrinks all rows rather than being cut.

## ADR-045: the game day follows Jack's clock; past days name dropped players (2026-11-01)

- **Bug:** at 9:15 PM in Arizona during daylight time (12:15 AM ET), Matchup moved "Today" to the next day and showed that night's live games as Final. Every "today" came from `etDate()`, which turns over at midnight ET (9 PM in Arizona in summer, 10 PM in winter). The 5-minute job did the same, so live scoring and alerts after midnight ET looked at the wrong day.
- **Fix:**
  - `gameDate()` (`lib/nba/calendar.ts`) is the game day in progress: Jack's own date (`HOME_TZ`, Arizona; `DISPLAY_TZ` overrides it), but never past the ET date of three hours ago, so late games stay today until they're over.
  - Pages, jobs and views use it.
  - `etDate()` remains for turning a tip time into its ET game date.
- **Dropped players on past days** showed as "Player 5203685": they're on no roster now.
  - ESPN sends each player with that day's roster entry (`LiveEntry.player`).
  - Matchup looks such players up by id (`loadPlayersById`) for their positions and projection, and falls back to the entry's player.

## ADR-046: Waivers shows exact numbers; any drop can be chosen (2026-11-02)

- **Jack's call:** no "about even" or "≈ even" words. Each recommended add shows a table: title, playoffs, #1 seed and expected wins "Now → With move → Change ± margin", plus this week's matchup win chance.
- **"Now" is the latest Outlook** (2,000 seasons, the Outlook page's numbers). "With move" adds the season simulation's paired change (same random draws with and without the move), so the two pages agree. ± is two standard errors of that change.
- **Ranking is unchanged:** a clear title change first, then a clear expected-wins change (ADR-033). Only the words went.
- **Any drop:** the points estimate already tried every possible drop for each add. It now keeps all of them (`waiverAnalysis().dropOptions`), and the card's drop menu shows each one's numbers. The add button uses the chosen drop; the server re-checks it as before.
- **Labels:**
  - "Quick estimate" → "Points estimate".
  - "Later" → "rest of season". Its points now use the same playoff-weighted points its wins come from; before, the label printed unweighted points beside weighted wins.
  - A "How to read these numbers" disclosure replaces hover-only tooltips, which iPhones never show.
- **Free agents table:** G and F filters (any guard, any forward) and sorting by every column, all in the browser over the 250-player pool. `?pos=` and `?sort=` stay in the URL.

## ADR-047: playoff replays and batches for more precise simulations (2026-11-02)

- **Jack's call:** precision first, with speed and CPU still weighed (Vercel Hobby includes 4 CPU-hours a month).
- **Where the noise was:** at 800 plain seasons a move's title change was ±3.2 points (two standard errors), mostly playoff luck. A 3-week, 6-team bracket decides the title even when the regular season ends the same way.
- **Playoff replays** (`SimInput.playoffReplays`):
  - Each simulated season's playoffs are replayed K times from where its regular season ended (state saved and restored; fresh draws per replay).
  - Title and final odds count each replay as a share. The expected value is the same and the noise is much lower.
  - The first replay is the season's own playoffs, so K = 1 is exactly the old simulation (the recorded-results test still passes).
- **Measured on Nov 2's top three moves** (`scripts/measure-move-precision.ts`, local CPU for base + 3 moves):

  | Seasons × replays |    CPU | Title ± (2 SE) | Expected wins ± |
  | ----------------- | -----: | -------------: | --------------: |
  | 800 × 1 (before)  | 11.6 s |            3.2 |            0.14 |
  | 2,400 × 1         | 34.8 s |            1.8 |            0.08 |
  | 400 × 10          | 14.0 s |            1.9 |            0.20 |
  | 800 × 10          | 27.4 s |            1.3 |            0.14 |
  | 400 × 20          | 22.5 s |            1.7 |            0.20 |

  Title precision per CPU second is ~2.4× plain seasons at K = 10; K = 20 adds little. The means agree with plain seasons within error.

- **Move checks:**
  - Batches of 400 seasons × 10 replays, each batch with its own seed. A move whose title change is still within its margin gets a second batch (800 seasons, ~±1.3), while the day's move-check CPU is under 2 minutes (`DAILY_CPU_BUDGET_S`; one batch costs about what 800 plain seasons did, so routine checks cost about the same as before).
  - The base run is cached by setup, so a swapped drop checked on request (`POST /api/waivers/check`) costs one run.
- **Trade simulations:** 400 seasons × 10 replays (was 500 plain).
- **The Outlook is unchanged (2,000 plain seasons):** its playoffs and #1-seed odds need seasons, not replays. Revisit once Settings → Simulation CPU shows the monthly budget has room.
- **Every simulation logs its CPU seconds** (`refresh_log`: move-sim, outlook-sim, trade-sim). Settings shows the last 30 days.

## ADR-048: four tabs: Players (Waivers + Players) and League (Outlook + League) (2026-11-02)

- **Jack's call, after weighing pros and cons:** merge both pairs.
- **Players** (`/nba/players`) has three views, each its own route so only the open one loads its data:
  - **Moves** (default; was Waivers): best adds and drops, checked with the season simulation.
  - **Free agents** (`/free-agents`): the sortable pool.
  - **Trends** (`/trends`): hot and cold, minutes opening up, free agents being added, your roster, and `?q=` search results.
  - Search as you type sits on top of all three.
- **League** (`/nba/league`):
  - your odds tiles, what changed and the odds chart (was Outlook);
  - one table of every team's record, points, strength (pts/wk and power), expected wins, playoff, #1-seed, final and title odds, and activity;
  - Trades and team pages are unchanged.
  - The two pages' near-duplicate tables became one.
- **Bottom bar:** 4 tabs instead of 6.
- **Old links redirect:**
  - `/nba/waivers` → Moves (with `?pos=`/`?sort=` → Free agents);
  - `/nba/outlook` → League;
  - old `/nba/players?q=` → Trends.
- No computation changed.

## ADR-049: one IR-return rule for the simulation and Waivers (2026-11-02)

- **Disagreement:** when a player came back from the IR slot to a full roster:
  - the season simulation cut the lowest per-game projection;
  - the quick ranking (`teamValue`) and the IR plan note cut whoever would add the fewest lineup points from his return on (playoff days ×2).
  - On Nov 1 that split them on Isaiah Jackson (Robinson vs Collins).
- **Rule kept: fewest lineup points.**
  - It sees positions and schedules.
  - A low-projection guard who starts every night is worth more than a fifth center who never plays.
- **How:** `buildOutlookInput` decides each team's cut with `teamValue` and passes it to the simulator (`SimTeam.irCut`). The simulator falls back to the lowest projection only if that player has already been streamed away.
- **Tests:**
  - the builder picks the benched center, not the starting guard;
  - the simulator cuts the designated player.

## ADR-050: this season's league team total in the game-environment factor (2026-11-02)

- **Mismatch:** the tested game-environment model (MODEL_CARD) divided each team's implied total by the league's average implied team total from games before that day, once 40 team-games were in. The app used the fixed 2025-26 value, 115.3.
- **Now:** `leagueTeamTotal()` (`lib/nba/league-total.ts`) averages this season's stored lines (`game_lines`; closing line first) for games before the day, cached 3 hours. `loadLeague` and the market-data capture attach it to every game line (`GameLine.leagueTotal`). Below 40 team-games, 115.3 stands in.
- **Effect today:**
  - ESPN's closing lines for the season's first 92 games average 115.42.
  - Projections change by under 0.1%; start/sit choices and head-to-head odds don't move.
  - It keeps the factor right if league scoring drifts during the season.

## ADR-051: the quick ranking stays as is; the simulation checks 6 moves (2026-11-02)

- **Question:** should the quick Waivers ranking (the points estimate) add the value of streaming free agents, as the season simulation does?
- **Test first** (`scripts/experiment-quick-vs-sim.ts`, Nov 2):
  - The top 15 quick-ranked moves (any add, any drop) were simulated, 800 seasons × 10 playoff replays each.
  - Rank agreement with the simulation: Spearman −0.18 for expected wins, −0.01 for title odds.
  - The simulation's best move by wins was 10th by the quick estimate; by title, 12th.
  - Nearly every move's simulated change was within its margin (title ±1.2–1.5, wins ±0.10–0.15).
- **Reading:** among close calls the quick estimate's order isn't meaningful, with or without streaming.
  - A streaming credit would add several made-up knobs (replacement value, add budget, which slots) that one day's data can't validate. Not built.
  - The simulation is what decides. Checked moves are already ranked by it (ADR-033, ADR-046).
- **Change:** the simulation checks the top 6 moves instead of 4, so a move the quick estimate undersells has more chance to be checked.
  - Cost: two more single-batch runs per refresh (~8 s each on Vercel).
  - Any drop can still be simulated on request.

## ADR-052: CPU diet on Vercel; one win chance everywhere (2026-11-02)

- **Measured (Vercel Usage, Nov 2):** the team used 2 h 27 m of Hobby's 4 CPU-hours in 30 days, 2 h 16 m of it this app. Since Oct 30 it's been 15–23 minutes a day, about a week from the cap.
  - **Last 12 h by route:**
    - cron 5 min: Outlook reruns, trade refreshes and move checks after every league move;
    - Moves 3 min: page visits started move simulations;
    - player cards 2 min;
    - every other page seconds.
- **Changes:**
  - Other teams' moves re-run the Outlook at most every 30 minutes; moves in between ride along, and League says so. Jack's own adds still re-run at once.
  - Move checks no longer run after every league move or on page visits; the nightly job runs them. Moves marks results that predate a roster or injury change and offers "Simulate this drop".
  - The parsed league (15 s) and free-agent pool (60 s) are remembered per server instance (`memoAsync`), so pages, cards and jobs share one parse. `forgetResponses()` clears them after a write or a league move.
- **Win chance:**
  - Matchup blended today's games with Vegas props; Moves and the morning snapshots didn't (63% vs 61% on Nov 2).
  - Now Moves (rostered players and free agents), the snapshots and every what-if use the same blend for today (`WeekInputs.todayValues`).
- **Next:** heavy simulations move off Vercel to a GitHub Actions worker (ADR-053).

## ADR-053: season simulations on a GitHub Actions worker; deep move checks (2026-11-02)

- **Why:**
  - Jack wants the add/drop recommendations as accurate as possible; 400–800 seasons (±1.3–3.2 title points) isn't enough.
  - Vercel Hobby's 4 CPU-hours a month can't pay for more (ADR-052).
  - GitHub-hosted runners are free and unlimited for public repositories.
- **How:**
  - Vercel builds a job: the season as it stands, as plain JSON (fantasy-core `WireInput`: rosters as projections, schedule, matchups, banked points), plus the top 15 moves by the points estimate and any Jack asked for (`WireMove`). It stores it in `sim_jobs` and starts `.github/workflows/simulate.yml`.
  - Eight runners take 200-season chunks (`/api/worker/next`, atomic and never overlapping) and play the base and every move on the same seasons with 10 playoff replays (`runChunk`). They post paired sums (`/api/worker/result`).
  - Each post updates the Outlook (`outlook_runs`) and the deep Moves checks (`view_cache` "move-checks-deep").
  - **Stopping:**
    - a move stops once its title change is known to ±0.5 points (two standard errors), with at least 4,000 seasons, or at 20,000;
    - a move clearly worse than doing nothing on both title and wins stops early;
    - the base run gets at least 8,000 seasons.
  - **Shown per move:**
    - the change ± margin;
    - the chance it raises the title odds (normal approximation);
    - the chance it's the best of the moves checked (resampling the chunks all contenders share).
- **Secrets:** the worker holds only `WORKER_SECRET`. ESPN cookies and the database stay on Vercel.
- **Starting the worker:** `GITHUB_DISPATCH_TOKEN` (repo-scoped) on Vercel starts it the moment rosters change. A schedule every 15 minutes is the fallback (each check wakes the database, so not more often). Without `WORKER_SECRET` the app keeps simulating on Vercel; if a job sits unstarted for 15 minutes, Vercel runs the Outlook itself.
- **Measured locally** (14 cores, Nov 2):
  - a 15-move job finished in 88 s;
  - every move reached ±0.5 or stopped early, with the Outlook at 8,400 seasons;
  - about 20 CPU-minutes, none on Vercel.
  - The top move came out +0.83 ±0.42 title points, with a 93% chance of being the best.
- **The honest limit:** more seasons remove the simulation's randomness, not the projections' error. That is what the pre-registered model tests address.

## ADR-054: league percentiles on advanced stats; one look for game results (2026-11-02)

- **Why:** Jack wants every advanced stat ranked against the league, with elite numbers in green and concerning ones in red, everywhere that's relevant. He also wants the game log's colors on the card, and a player page with last season too.
- **Stats:** PBP Stats' season totals, now also stored raw per player in `pbp_players.stats` (nightly; migration 0018). `lib/nba/pbp-metrics.ts` turns them into 17 metrics in five groups:
  - Scoring: usage, true shooting, eFG, points/36, fouls drawn/36.
  - Playmaking: assists/36, turnovers/36.
  - Rebounding & defense: rebounds, offensive rebounds, steals, blocks, fouls per 36.
  - Impact: on-court net rating, +/- per 36.
  - Style: 3-point rate, unassisted points, shot quality.
- **Percentiles:**
  - Each one ranks against that season's **regulars**: at least 10 minutes a game, and 5 games (or 40% of the most anyone has, early in the season).
  - A player who isn't a regular himself gets no percentile; a few minutes say little.
  - Percentiles are oriented so higher is better: turnovers and fouls are inverted.
  - **Colors:** green at the 80th percentile or better, red at the 20th or worse.
  - Style stats get a grey percentile and no color. They describe how he plays, not how well; shot quality is low for 3-point shooters.
- **FP/G percentiles** rank against this league's rostered players, the players a pickup competes with for a spot. They show on the card (actual FP/G, this season), on Free agents and on Trends (projected FP/G).
- **Game results** look the same everywhere (`fpTone`): 25%+ above his average is green, 40%+ below is red, and a game he didn't play is neither. This covers the card's recent games, the player page's log and `FpChart`'s bars. The chart also draws his season average and today's projection.
- **Card:** one fixed height for every tab, so switching tabs never resizes it. It closes when a link inside it changes the page.
- **Player page:** the card's sections plus every game, for this season or last (`?season=last`).

## ADR-055: first-round byes in the simulation; sortable standings (2026-11-02)

- **Why:** the top 2 seeds skip the quarterfinal. Jack wants the bye chance beside the #1 seed chance (he chose to show both), how much a bye is worth for the title, and standings he can sort by any column.
- **Simulator:** `SimTeamResult` gains `bye` (a top-2 seed) and `champBye` (title and bye in the same season, playoff replays counted as shares).
  - Every existing number is unchanged to the last bit; the golden test records the new ones.
  - A test checks that byes sum to exactly 2 a season.
  - The worker's chunks carry them too.
- **What a bye is worth**, from each run's own seasons:
  - League-wide: title given a bye = Σ champBye / 2; title as a 3-6 seed = (1 − Σ champBye) / 4. Every season has 2 byes and 4 other playoff teams, and every title goes to one of them.
  - Jack's own split shows only when each side has 200+ seasons behind it.
  - On Nov 3 (2,000 seasons): 27% with a bye vs 12% as a 3-6 seed (2.3×). For Jack, 24% vs 10%: 70% of his title odds come with a bye.
- **Standings:** a client table (`components/fc/standings-table.tsx`), sortable by every column, with phone cards and a sort menu. `?sort=` is kept in the URL.
- Runs from before this change have no bye numbers and show "—" until the next run.

## ADR-056: roster move history with impact; injury games missed (2026-11-02)

- **Why:** Jack wants each team's roster moves with the analytics behind them: what a move did to the projections then, what it's done since, and which moves mattered most. He also wants injuries that hurt a team.
- **Storage:** `league_transactions` (migration 0019) keeps every executed move from ESPN's `mTransactions2`; a trade is one row per team.
  - The first sync reads every scoring period; later syncs read the last two, at most every 5 minutes per instance.
  - Syncs run when a team or League page is opened, and nightly.
- **Per move:**
  - **At the time:** the team's title, playoff and expected-wins change from the last final Outlook run before the move to the first after it. Runs read the league at `run_at`, and use common random numbers, so the difference is mostly real.
    - Marked ≈ when another league move fell between those runs, or they're more than 3 hours apart (games, results).
    - "Most impactful moves" on League ranks only the clean ones.
  - **Since:** fantasy points (league scoring, ESPN game logs timed by the NBA schedule) in games after the move. An added player counts only until this team drops him again; minus what the dropped players scored.
  - **Rest of season:** the projected points in minus out, from today (`rawValue`).
- **Injuries:** for each current player, his NBA team's games since he joined this roster (last add, or the start of the season) that aren't in his game log as played (matched by game id), times his projection.
  - It counts rest and coach's decisions too, and a traded NBA player counts his current team's games. The page says so.
- **Odds over time** per team (`outlookHistory`), as on the League page.
- **Not attempted:** separating a move's effect from same-day news when runs are far apart. Those moves stay marked ≈ rather than guessed.

## ADR-057: an IR return cuts the player the lineup would miss least (2026-11-03)

- **Refines ADR-049.**
  - "Fewest lineup points from his return on" counted a player's own starter points. It ignored who would fill in for him.
  - On a roster where everyone starts sometimes, that cut a player with no one like him behind him, ahead of one whose backup is nearly as good.
- **Case (Nov 3):** in the world with Jalen Smith added and Collins dropped, Duren's return cut Isaiah Jackson. That made the move's rest of season −75 points and the deep check neutral. Smith for Sharpe kept Collins as the cut and showed +87.
- **Rule now:** cut whoever's loss costs the fewest lineup points from that day on (playoff days ×2): the lineup with him minus the lineup without him, each day. Ties go to the lower projection.
  - A player who wouldn't start at all costs nothing, so the search stops there.
  - Otherwise every candidate is checked: ~0.5 ms per `teamValue` with a bench player, ~1.7 ms in the worst case (synthetic 14-man roster, 160 days).
- **Same rule everywhere:** the quick ranking, the IR plan note, the Outlook's `irCut` for every team, and the deep checks.
- **Moves shows the cut per drop option** ("when Duren is back from IL, you'd drop X"), because it drives the rest-of-season number.
- **Test:** the only point guard (fewest own starter points) stays, and the center whose backup covers his games goes.

## ADR-058: deep checks of every move, in groups, most important first (2026-11-05)

- **Refines ADR-053.**
  - A job used to check only the top 15 moves. Anything else needed "Simulate this drop".
  - Jack wants every number there without a click, kept current after any roster move.
- **Moves in a job, in order:**
  1. each Moves card's opening drop and the top 15 by the points estimate;
  2. every other drop of the adds on Moves;
  3. for the other evaluated adds (up to 45, the Free agents tab), their best 3 drops.

  That's about 150–300 moves, and moves Jack asks for come first.

- **Groups:** the moves are split into groups of 12. Each group has its own chunk counter and active set (`sim_groups`).
  - A group's chunk replays the base on that chunk's seed, so every move stays paired with the base. This costs about 1/12 extra.
  - A group may have a limited number of chunks out before its results come back:
    - the opening groups go straight to the 4,000-season minimum;
    - the others start with 6 chunks;
    - later the limit grows with what a group has posted (at most 32).
  - When every group is at its limit, the most important one takes more, so runners never sit idle.
- **Earlier stop:** a move 4 SE worse than doing nothing on both title and wins stops after 1,000 seasons. This is most drops of a starter.
  - The 2-SE rule still applies from 4,000 seasons, and close moves still run to ±0.5 title points or 20,000 seasons.
- **P(best)** is computed among the moves within 3 SE of the leader (at most 12), paired by chunk number across groups. The rest get 0.
- **Lean moves:** a move carries only the rosters it changes, plus the free agents it takes out of or puts into the base pool.
  - It's built by patching the base: Jack's roster, his IR cut, and the pool. A full rebuild cost ~20 ms per move.
  - A test checks the patch equals the full rebuild.
  - Jobs from before still play, because `runChunk` also accepts the old shape.
- **Vercel CPU and the database:**
  - Each chunk's per-move sums are rows (`sim_move_sums`), and the base run's are in `sim_chunks`. The app sums them in SQL instead of reloading every chunk on every post.
  - Runners post once per round.
  - The checks are recomputed at most every 4 s, and whenever every chunk out is back.
  - Jobs older than 2 days are deleted nightly.
- **Runners:** 16 (from 8). Standard runners are free for a public repo, and GitHub Free allows 20 jobs at once.

## ADR-059: the worker runs tasks besides simulations; the trade search moves there (2026-11-05)

- **Why:** Vercel Hobby's 4 h of Active CPU per 30 days was at 3 h 6 m.
  - Profiling (`scripts/profile-cpu.ts`, docs/COMPUTE.md) put the trade idea search at ~7.5 s of CPU per run. It ran after every league move and news change.
  - Reloading the league costs ~0.1 s.
- **`worker_tasks`** (migration 0022): one row per kind and input fingerprint. A repeated request reuses the live task, and a newer input supersedes a queued one of the same kind.
  - Runners claim tasks with a 5-minute lease (`for update skip locked`), and a quiet task is handed out again, up to 3 tries.
  - Results go where the pages read them (`view_cache`).
- **Runner:** a `tasks` job in `simulate.yml` bundles `apps/web/worker/tasks.ts` with the app's own pure code (`lib/nba/trade-task.ts`).
  - It needs only `WORKER_SECRET`: no ESPN cookies, no database.
  - It stays up while simulations run, since a roster move usually brings both, and leaves after 2 idle minutes.
- **Trade ideas:**
  - Vercel builds the search input (~0.2 s) and queues it.
  - Other teams' moves, news and page visits refresh them at most every 15 min. On Vercel (no worker) the limit stays 3 h.
  - Jack's own moves and the nightly run refresh right away.
- **Test:** the search from its JSON input gives exactly the same ideas as in-process (an injury included).
- **Addendum (Nov 5): simulation jobs are built on the worker too.**
  - The add-and-drop analysis was ~88% of a roster move's Vercel cost (~3.5 s of ~5.3 s).
  - Vercel now gathers the analysis' inputs (`loadWaiverInputs`) and the season setup, and queues a `sim-build` task. Maps and Sets cross as tagged JSON (`lib/wire-json.ts`).
  - The worker runs `buildSimMoves`: the analysis, the move list and the patches.
  - The job is stored when the moves come back, unless a newer build was asked for.
  - The simulation runners wait up to 3 min while a task is under way.
  - A finished task keeps only the small part its result still needs.
  - **Test:** the analysis from its JSON input equals the in-process one.

## ADR-060: protected players and precision tiers (2026-11-06)

- **Why:** Jack wants some players never suggested as drops or offered in trades. He also wants the moves he acts on known more precisely (±0.35 title points) than ones he only browses (±1.0).
- **Protected players** (`player_prefs`, migration 0024; `lib/nba/prefs.ts`; `POST /api/prefs`):
  - **"Never drop"** (Moves) takes the player out of every drop the add-and-drop analysis considers. That covers Moves, the simulations, the Free agents tab, and the cuts a trade makes for Jack (`applyTrade`'s `keep`), suggested or custom.
  - **"Not for trade"** (Trades) takes the player out of the search's give side. A trade Jack builds himself can still include him.
  - The trade search's fingerprint includes both lists, so a change re-runs it.
  - A change also queues a simulation job ("You changed your protected players"). Moves that no longer exist leave the page at once, since the page's analysis reads the prefs.
  - Nothing goes to ESPN.
- **Precision tiers** (`lib/nba/deep-check.ts`; stored per group: `target_2se`, `min_seasons`, `max_seasons`; superseded by ADR-063, Nov 16):

  | Tier     | Moves                                                                                              | Target (2 SE)      | Seasons      |
  | -------- | -------------------------------------------------------------------------------------------------- | ------------------ | ------------ |
  | **Top**  | moves Jack asked for; each Moves card's opening move; streams' opening moves; later his watch list | ±0.35 title points | 4,000–40,000 |
  | **Rest** | other drops, the best-by-estimate extras, trade ideas, the Free agents tab                         | ±1.0               | 1,000–6,000  |
  - Clearly worse moves still stop at 1,000 seasons.
  - A group holds one tier (`groupsOf` splits at the boundary), and each group stops at its own maximum.
  - Group 0 also carries the base run to 8,000 seasons.
  - Jobs stored before this keep the old rule (±0.5, 4,000–20,000) through the column defaults.

- **Expected cost:** the top moves get ~2× the seasons. The ~280 other moves need far fewer (most settle at 1,000–2,000 instead of ≥4,000). The full job should finish sooner for about the same Vercel CPU, since requests scale with the seasons simulated. This is measured on the first jobs (docs/COMPUTE.md).
- **Tests:**
  - the stop rule per tier;
  - groups never mix tiers, and each is capped at its own limit;
  - the cards' openings are top tier;
  - never-drop players are never a drop, never cut in a trade;
  - not-for-trade players are never offered;
  - the trade fingerprint changes with the prefs.
- **Addendum (Nov 6): the Interested list (ESPN's watch list).**
  - `parseTeams` reads `watchList`. ESPN sends it only for the team whose cookies make the request, so other managers' lists are never seen.
  - **Watched free agents** are always evaluated (outside the analysis' top 45 too). Their best drop is a top-tier move, their other drops are checked like the cards'. They show as Moves cards under "Interested".
  - **Watched players on other teams:**
    - A `trade-for` worker task (`runTradeFor`) runs with the trade search. It finds the best 3 packages that get each one, by the same rules (market check, lineup gain, no protected players). Results are stored under `trade-for` in `view_cache`.
    - Each player's best package is a top-tier simulated move, and the next two join the trade ideas.
    - New packages queue a job ("New trade packages for your watch list").
  - **A new watch list** changes the trade fingerprint, so the search re-runs. Jobs store `watch_key` (migration 0025), and the 5-minute check queues a job when the list changes ("You changed your watch list").

## ADR-061: one 7-level percentile scale (2026-11-06)

- **Why:** percentiles showed three ways (green 80th+, red 20th or below, grey otherwise), so "62nd" and "79th" looked the same. Jack asked for one scale with light shades: at least 7 levels.
- **Scale** (`lib/percentile.ts pctLevel`): ≥90 dark green, 75–89 green, 60–74 light green, 41–59 neutral, 26–40 light red, 11–25 red, ≤10 dark red. Percentiles are rounded first.
  - "Lower is better" stats flip (the advanced metrics are already oriented, `pbp-metrics.ts`).
  - Style stats (3-point rate...) stay neutral.
- **Where:**
  - **Stat grids are shaded boxes** (`StatTile`): the card's Advanced tab.
  - **Badges use the level's fill** (`PercentileBadge`): the card's FP/G tile, Compare.
  - **Dense tables color the value's text** (`PercentileText`) with a neutral ordinal beside it: Free agents, Trends.
  - The level is always written ("94th"), never color alone.
- **Colors** (`globals.css --pct-*`, light and dark): checked with a contrast and CVD script.
  - Every ink passes ≥4.5:1, on its fill and on the card.
  - Adjacent fills are ≥8 ΔE (OKLab ×100) apart for normal vision.
  - The weakest steps are dark mode's reds under protanopia (3–6). They're legal because the ordinal is always shown.

## ADR-062: phone Matchup squares give the score its own column (2026-11-13)

- **Why:** Jack wants each square's score and projection centered top to bottom, and never touching the name, game or stats lines.
  - Until now, the score sat beside the name and game lines, and the stats line ran under it.
  - With a stats line, the score sat high.
- **Layout** (`components/fc/h2h-board.tsx`, phones only):
  - **Two columns:** the text lines, and a 34 px score column that is empty without a score. Both are centered top to bottom.
  - Everything else is as before: one text scale for the board (ADR-043), 58 px rows, one-line stats in the full format.
  - The phone position labels are smaller: 8 px base instead of 9.
- **Trade-off Jack accepted:** stats lines no longer borrow the space under the score.
  - When a stats line, not a name, is the board's longest line, every line shrinks more than before. In a week without a long name, a mockup came out at 72% instead of 91%.
  - When a long name sets the scale (Nov 13: N. Alexander-Walker, 63%), nothing changes.
- **Rejected** after mockups on real boards:
  - shorter stat labels;
  - taller squares or two-line stats;
  - lines cut with "…", or one line shrinking on its own;
  - layouts that spread the name and stats above and below a centered score.

## ADR-063: racing deep checks and head-to-head picks (2026-11-16)

- **Why:** the Paul Reed card opened on dropping Kris Dunn.
  - Dunn's drop, at the rest tier (6,000 seasons): title +0.5±0.5, wins +0.14.
  - Naz Reid's drop, at the top tier (40,000 seasons): title +0.5±0.2, wins +0.17. It was also better on #1 seed, this week (+12.8 vs +9.2) and rest-of-season lineup points (+7 vs −209).
  - The card opened on the highest title number, however imprecise.
  - Jack wants each card to open on the best move, checked most precisely. He also wants more precision than ±0.2 for the best moves: the better a move looks, the deeper it's checked.
- **Tiers** (`lib/nba/deep-check.ts`, all 2 SE of the title change):

  | Tier         | Moves                                                               | Target | Seasons       |
  | ------------ | ------------------------------------------------------------------- | ------ | ------------- |
  | **Decision** | Jack's best move (most title odds, gaining some) and up to 3 rivals | ±0.1   | 4,000–160,000 |
  | **Top**      | each card's opening move, and its best drop plus up to 3 rivals     | ±0.2   | 4,000–40,000  |
  | **Rest**     | everything else                                                     | ±1.0   | 1,000–6,000   |
  - A **rival** is a move not clearly behind the leader: not 2 SE behind it head to head (`beats`).
  - Clearly worse moves still stop at 1,000 seasons (ADR-058).

- **Racing** (`promotions`, applied in `refreshJob`):
  - Each refresh, a move that should be deeper leaves its group for a new group at that tier (`promoteGroups`: up to 12 moves, one tier per group).
  - The new group's chunks continue after its moves' old groups, so no move repeats a chunk number and every move stays paired.
  - Tiers only go up within a job.
  - An advisory lock per job keeps two refreshes from moving the same move.
  - No promotions happen while a quiet job is being closed.
- **Head to head** (`pairedDiff`): two moves' difference over the chunks they share. Chunk numbers are the same seasons for every move, so the noise they share cancels.
  - It needs 8 shared chunks. With fewer, each move's own margin is used, which keeps close moves racing.
- **The pick** (`pickDrop`, marked as `pick` on each add's chosen effect):
  - the most title odds;
  - among drops within the noise of the leader, the most expected wins;
  - then this week's win chance (on the page);
  - then title.

  The Moves cards open on it (streams still open on the drop that made them a stream). The Free agents tab shows it, and the cards rank by it. The drop list shows each title change with its ±.

- **Cost:** to be measured on the first jobs (docs/COMPUTE.md). Budget: 12 min per job (about 6.6 before) and 2 s of Vercel CPU (0.8 before). Over budget, the decision tier's cap drops to 72,000 seasons (±0.15).
- **Note:** the ± is simulation noise only. The model's own error (projections, the sim's assumptions) is larger, and no number of seasons removes it.
- **Addendum (Nov 16, after the first production job):**
  - **The first racing job** (built 11:20 AM MT) took 19 min and 948 chunks; earlier jobs were about 6.6 min and ~190 chunks. Promoted groups hold only a few moves, so their chunks are cheaper.
  - **Half the runners left at minute 5:** they asked for work while none was ready. The promotions then ran on 8 runners. **#159:** runners wait, rather than leave, while a running job has chunks out.
  - **Result:** the Paul Reed card settled on Naz Reid +0.4±0.1 and Kris Dunn +0.3±0.1, both at 160,000 seasons. The deeper groups also extend the base run, so the Outlook now reads 160,000 seasons.
  - **Still to measure:** the next full job's time with every runner kept.
- **Roster fit on the cards (#157, #160):**
  - `teamValue` counts the lineup's **room** each day for the rest of the season: how many more guards, forwards or centers would still start (`greedyLineup`, by augmenting paths from the finished lineup, where an open UTIL counts for every kind).
  - Each card shows the kinds the move changes by 2 or more days, and both players' games in the playoff weeks.
  - **Why room and not "empty slots by kind" (#157's first version):** a swingman decides which slot is "the" empty one, so a center add read "guard 136 → 130".
- **Not shipped:** position-aware streaming in the season sim. It failed its pre-registered checks (MODEL_CARD, Nov 16). The sim's in-season streams stay raw-value, while its lineups are position-aware.
- **Addendum (Nov 16, evening): same precision, less compute (#163).**
  - **The problem:** the next full job kept all 16 runners and still took 18.7 min and 2,152 chunks. Each refresh's promotions made their own group, so a ±0.1 move could sit alone in a group running up to 320 chunks and re-simulating the base each chunk. Rivals also raced on after clearly losing.
  - **Pooling:** a promoted move joins a racing group of its tier with room (`sim_groups.promoted`, migration 0029). That needs fewer than 12 moves, chunks left, and not behind his old group's chunks. A new group is made only when none fits.
  - **Elimination (`racingTargets`):** a promoted move clearly behind (2 SE, head to head) the leader of the race that promoted it stops needing that race's precision. Out of the best-move race, it still gets a card's ±0.2 unless its card's best drop also beats it. Out of a card's race, it stops. The leaders run to their targets.
  - **Runners:** 16 → 18. GitHub Free runs 20 jobs at once, and the task runner and the peek take the rest. (The peek and the workflow's schedule were removed Nov 16, docs/COMPUTE.md §10.)
  - **Playoff replays stay at 10.** Measured with `scripts/measure-move-precision.ts` on three moves, title variance × CPU (lower is better): 1 replay ~110, 10 replays ~45, 20 replays ~60.

## ADR-064: a fill-in's projection once the regular he replaced returns (2026-11-17)

- **Context:** Jack (Nov 16–17): a borderline starter whose position-mate returns from injury should lose production, and the model should know it (Paul Reed while Jalen Duren is out). Tests 1–3 found no rule that beat today's projection; the exploration (MODEL_CARD, Nov 17) showed why: the drop is real, but today's projection already expects most of it, except for centers. Test 4 (pre-registered, walk-forward 2018-19 to 2023-24) passed for every big-minute same-position backup.
- **Decision:** `lib/nba/teammate-return.ts`. When a regular (20+ minutes) misses 5+ straight team games, a teammate in his position group (guards, forwards, centers, by ESPN's primary position) whose minutes rose 6+ meanwhile (10+ games, 3+ during it) gets `today − λ × (today − with-him)` from the regular's estimated return, or from today once he's back: λ guards 0.23, forwards 0.07, centers 0.49. "With-him" is his projection from only the games the regular played.
- **Where it applies:** the season simulator (`SimPlayer.change`: a player's FP/G changes on a day; lineups re-solve), `teamValue` (trades, waivers, team strength), the week projection, and the card's projected points ("27.4/g now · 25.2/g once Duren is back (Nov 24)"). Not the daily start/sit values, which only look at today.
- **How:** the nightly job (step `teammate-returns`, before the simulation job) fetches ESPN's public game logs for regulars who have missed 5+ team games and their position-mates (~150 logs on Nov 17), stores the effects in `view_cache` (`teammate-returns`), and clears the in-memory league so the simulations reload it. The league and free-agent loaders attach `teammateReturn: { day, shift, teammate }` to each affected player.
- **Departures from the test, small and stated:** a regular with fewer than 5 games before his absence counts by ESPN's projected minutes (the test used this season's games only; Duren played 2); a completed absence keeps applying with current data, so the gap closes as the fill-in plays with the regular again; a player lifted by two returns takes the larger drop; an absence for the season changes nothing.
- **Check:** MODEL_CARD's forward check (this season's returns, after Apr 20, 2027). Revised Nov 17 (Jack): its result feeds the between-seasons refit, not a mid- or post-season removal; models change deliberately from history and new data, not on a schedule.
- **Shares refitted (Nov 17, Jack approved):** after test 5 (MODEL_CARD), the same model's shares fitted on all nine seasons, 2017-18 to 2025-26: guards 0.22, forwards 0.06, **centers 0.34** (from 0.49). On 2024-25 and 2025-26 backup centers kept more of their surge than the seven older seasons implied. Stored effects take the current shares when attached.
- **Freshness:** the nightly computes the effects; a gameday run computes them when none are stored or they're over 26 hours old (the first day after a deploy, or a failed nightly), once per instance a day.
- **Turned off (Nov 19, Jack):** no passed test supports the adjustment. Test 4 doesn't pass on clean events (MODEL_CARD erratum), and test 6 stopped at its gate. `ADJUSTING = false` in `lib/nba/teammate-return.ts`: the nightly and gameday runs don't compute effects, stored ones aren't attached, and every fill-in keeps today's projection (the card shows no "once … is back" line). The code and the 2026-27 forward checks stay; a later pre-registered test that passes can turn it back on.

## ADR-065: the season simulator streams by lineup fit (2026-11-17)

- **Context:** every title-odds number comes from the season simulator, where each team streamed the free agent with the most raw points, ignoring positions: a team short of guards would add a sixth center who sits on the bench. Simulated streaming (rivals' and Jack's) added less than a real manager's, and moves that change roster construction could rank wrong. Streaming attempt 4 (MODEL_CARD) passed every quality check (first choice, add volume, scoring spread, league points) and failed only its time budget: +38% CPU per season against +25%.
- **Decision (Jack, Nov 17):** ship it. Simulation time costs nothing (free GitHub runners) and overnight time doesn't matter; what matters is how fast triggered updates (roster moves, injury news, tip-off) arrive, which is handled by job design (right-sized, prioritized jobs) rather than by a cheaper, less accurate rule.
- **How:** `buildOutlookInput` sets `SimInput.fitStreams`; the wire input carries it to the workers (jobs built before this run the raw rule). A change day clears the rule's cached standing lineup and week as well as the day lineups.
- **Watch:** job times per trigger on Settings and in the worker logs.

## ADR-066: a simulation job always finishes; runners retry (2026-11-17)

- **Why:** a job is done when every chunk handed out is back. A runner that died holding chunks left its job `running` until the next job replaced it: the Outlook row never became final, P(best) was never computed, and the other runners waited 3 minutes for chunks that weren't coming. `closeQuietJobs` was written for this in ADR-053 but nothing called it. A runner died on any single failed request.
- **Closing:** `closeQuietJobs` closes a running job with what it has once no runner has taken chunks for 4 minutes. It runs where the database is already awake (docs/COMPUTE.md §10):
  - the gameday job, on runs that queried anyway;
  - the nightly job, before it queues the new job;
  - the Moves poll, at most every 2 minutes per instance (the page polls only while a job is live).
  - A quiet job with chunks still to hand out isn't closed: `ensureWorker` starts a run for it.
- **Runners retry:** each request to the app is tried again after 2, 8 and 20 seconds (`retrying`, fantasy-core).
- **A chunk posted twice counts once:** `sim_posts` (migration 0031) records each group's posted chunks, and `sim_groups.posted` rises only for new ones. Sums were already idempotent.
- **A job is stored in one transaction** (the replaced jobs, the job, its groups): a job without groups was never handed out.
- **Tests:** against Postgres (`apps/web/test/db/queue.test.ts`).

## ADR-067: login: a constant-time check and a lockout per address (2026-11-17)

- **Why:** `/api/login` compared the password with `!==` and allowed unlimited tries. The site is public, and its session cookie authorizes ESPN writes.
- **How** (`lib/login-guard.ts`, `login_attempts`, migration 0032):
  - Both passwords are hashed (SHA-256) and compared with `timingSafeEqual`.
  - After **10 wrong passwords from one address within 15 minutes**, that address gets 429 (with `Retry-After`) until the oldest of them is 15 minutes old. It's checked before the password, so a refused address learns nothing from its guesses. A right password clears the address's count.
  - **Per address, not global:** a global lockout would let anyone lock Jack out by guessing. On Vercel the address is the first `x-forwarded-for` entry, which Vercel overwrites.
  - **Fails open:** if the database can't be reached, the password is still checked but attempts aren't counted, so an outage never locks Jack out.
  - Rows older than a day are deleted as new failures come in.
- **Not changed:** the session cookie is still one fixed HMAC valid for a year. Rotating `SESSION_SECRET` signs every device out; a per-device session table would allow signing out one device. Jack's call if wanted.

## ADR-068: who played, per game, and who's active tonight (2026-11-20)

- **Why:** the app had no record of who was active per game. `game_results` holds only players who played, only yesterday's games, with no retry, and a missing row can't be told from a failed fetch. Tonight's status came from ESPN plus NBA.com's inactive list, and only page loads fetched it. The context-aware projection (MODEL_CARD, teammate absences by impact) needs who was out in every past game of every team and who's out tonight, late scratches included.
- **Who played** (`game_participation`, migration 0034):
  - **What:** every player ESPN lists in a finished game's box score. Played, or dressed and didn't (DNP, with ESPN's reason). Inactive players aren't listed, so a team's regular missing from a recorded game was inactive.
  - **Written with `game_results`** by `recordResults` / `recordFinished` (`lib/nba/market-data.ts`):
    - the gameday runs record tonight's finished games at the half-hourly store (the database is awake then anyway);
    - the nightly's new `results` step catches up any finished game this season without rows (at most 120 a night, oldest first; this also backfills 2026-27). It runs before the simulations and the defense table.
    - **Amended Nov 19:** the gameday runs also catch up earlier games, at most 60 per store, until none are left on that instance. The batch that finishes then computes the context right away. The 2026-27 backfill finishes the night of the deploy instead of over two nightlies.
  - `collectToday` no longer records results.
- **NBA.com's lineups for every player** (`lineup_log`, `lib/nba/lineup-log.ts`):
  - **What:** each state a player-game is seen in (active or inactive, starter, confirmed), with NBA.com's timestamp and when we saw it. Rows use NBA ids and names; they are matched to ESPN players when read.
  - **When:** held by every gameday run that loads the league on a game day, and stored with the other held logs.
  - **Late scratch:** listed active first, then inactive.
- **Who's active tonight** (`lib/nba/active.ts`, pure), strongest first:
  1. NBA.com's inactive list;
  2. the official report's Out, read by the gameday instance;
  3. ESPN's status.
  - Only a definite Out overrides ESPN; the report's finer statuses still wait for their forward test (ADR-038).
  - Used by the day board: Today, alerts, lineup apply. The official report reaches only the gameday board, which reads it.
- **Settings:** a "Who played" card shows games recorded, DNPs, NBA.com inactives and late scratches over the last 7 days.
- **Not changed:**
  - play probabilities;
  - `status_events` (its dedupe and forward tests stay as registered);
  - the official report's read rate (one file per quarter hour).

## ADR-069: the projection knows who's missing (2026-11-20)

- **Why:**
  - Jack's theory: when a player misses games, from one game to the whole season, his teammates produce more, the more so when he's a star. When he returns, they produce less.
  - The test: "teammate absences by impact" passed on 2019-20 to 2024-25 (−0.036 FP/game [−0.044, −0.029]). It passed again on the unseen 2010-11 to 2016-17 with game environment and opponent defense on both sides (−0.014 [−0.019, −0.010]; after a star's return −0.061). See MODEL_CARD.
  - Supersedes ADR-031's "no teammate role boost". ADR-064's event model stays off.
- **The model** (`lib/nba/context.ts`, pure; the backtest uses the same code):
  - **Factor:** a game's factor for a player is 1 + 0.75 × min(0.6, Σ over regulars out of max(0, share − 0.10) × (2 in his position group, else 1)).
  - **Regular out:** 20+ minutes a game over his last 10. His share is his FP/G over his last 10 ÷ the team's FP per game over its last 10.
  - **De-inflation:** each of his earlier games is divided by its factor (FP and minutes), so his projection is built from full-strength games.
  - **Each game:** the projection is multiplied by that game's factor.
- **Nightly** (`lib/nba/context-run.ts`, step `context`, after `results`, before the simulations):
  - **Reads:** this season's box scores (ADR-068).
  - **Stores (gzipped `view_cache` row `context`):**
    - for each player, every game with a factor above 1: its id, day, factor, and the FP and minutes it loses at full strength;
    - for each team, its regulars now, with their shares and names.
  - **Waits** until no more than 2% of finished games are missing, so the first nights after deploy, while the catch-up fills the season, change nothing.
  - **Gameday fallback:** a gameday run computes the context when none is stored or it's over 26 hours old.
- **Attached** as players load (`lib/nba/data.ts`: league, free agents, players by id), as `RosterPlayer.context`:
  - **`adj`:** the earlier games' losses;
  - **`days`:** his factor from each day on.
  - **Who's out:** each regular counts until his estimated return (`absenceOf`: ESPN ruled out; the whole season if not back), or for today when NBA.com lists him inactive.
- **Used everywhere a projection is:**
  - **Inside `perGameProjection`:** the season line minus the earlier games' losses, and the minutes trend on full-strength minutes. That covers every consumer, the worker included (it's JSON on the player).
  - **Per game:** × `factorOn(p, day)` in the day board (Today, alerts, lineup apply), the week projection and week page, best/props, logged projections, the player card, and Waivers' rest-of-season games.
  - **Season-long:**
    - `teamValue`: lineups keyed by how many change days have passed, so any number of changes is fine;
    - the simulator: `SimPlayer.change` is now `changes`, a list.
  - **The card:** "+45% with Duren out", and "X/g now · Y/g once Duren is back (date)".
- **Logged:** `pregame_projections` gets `context_factor` and `context_free_fppg` (migration 0035), the whole projection without the model, for the forward check. Defense keeps dividing out only `matchup_factor`: its table learns from the model's own predictions, as in the re-run.
- **Switch:** `CONTEXT_ON` in `lib/nba/context-run.ts`. Off means no player carries a context; the nightly still computes it.
- **Forward check:** 2026-27's logged pregame projections, judged once on Jan 15, 2027 (MODEL_CARD). Its result feeds the between-seasons refit, not a mid-season removal (Jack, Nov 17).
- **Amended Nov 19 (the card says why; no model change):**
  - **Who's out uses the Today board's order:** NBA.com inactive, then the official report's Out, then ESPN (`lib/nba/active.ts`).
    - Today's sources carry a regular to tomorrow at least; ESPN's estimate carries him beyond.
    - Cards outside the league (search, Free agents, players by id) now read NBA.com's lineups too (the same 5-minute cache).
    - **Limitation, as on the Today board:** the official report's statuses live in the memory of the server instance that read it.
  - **The card names each teammate with what says he's out**, e.g. "+0%: Duncan Robinson out, ESPN estimates back Nov 27". A 0% effect is still listed (Jack: a complete report).
  - **"Not counted":** teammates ESPN rules out who don't move the factor, with why: under 20 minutes a game, 10% or less of the team's points, fewer than 5 games this season, or no game for the team yet. The context stores each team's other players for this (`others`).
  - **Defense:** the card shows the player-games behind the opponent factor (`DefenseSetting.games`), since early in the season the 200-game shrinkage keeps factors near 1.
- **Amended Dec 7 (a shadow test; no model change):** three candidates are logged beside each pregame projection and used by nothing else (MODEL_CARD, pre-registration 2026-12-07; migration 0036):
  - `prior_fppg`: last season's games in the windows;
  - `returns_fppg`: those games used only to divide earlier games;
  - `opp_factor`: opponents' absences.
  - **How it runs:**
    - The nightly context step fetches each player's last-season game log once (`lib/nba/context-prior.ts`).
    - Once every player's are in, it stores a second context (`context-shadow`). Only last season's games for the team a player is on now count (ESPN's roster, `priorOnTeam`), so a player who moved isn't a regular of his old team.
    - A failure in the shadow part leaves the shipped context as stored.
    - The pregame snapshot computes the candidates with the same statuses as the model (`shadowCandidates` in `lib/nba/context.ts`).
  - **What decides:** the looks on Jan 15 and after Apr 20, 2027. Their 2003-10 replication passed none of the three.
  - **The Model page** shows the forward check as an interim read (it decides nothing before Jan 15), and only the candidates' counts until each look.

## ADR-070: simulation runners on arm64, staying until the work is done (2026-11-19)

- **Why:**
  - Jack (Nov 19): "27-45 minutes is far too long", and he asked for speed without losing accuracy.
  - The Neon follow-up: Nov 19 read 9.0 CU-hours. Since the #203 reading (3.6–3.7, Nov 17 5:10 PM) the pace is about 81 a month, against a budget of 60. Nights and game windows are short wakes now. The days aren't: a simulation job keeps the database awake for its whole run, because runners post every couple of minutes. Simulate runs were about 3.5 of the ~8 awake hours in the 24 hours to Nov 19, 5:17 PM.
  - Jobs are bound by compute: about 3 million move-seasons each, at 1,500–2,100 a second across 18 x64 runners.
- **Measured** (a synthetic league shaped like production's, simulator as of #213):

  | Machine                                          | Seasons per second, all cores |
  | ------------------------------------------------ | ----------------------------: |
  | `ubuntu-latest` (EPYC 7763, 2 cores × 2 threads) |                        83–116 |
  | `ubuntu-24.04-arm` (Neoverse-N2, 4 cores)        |                           152 |
  - **The same numbers, to the last bit or so:**
    - In the benchmark, the same chunk's results hashed identically on x64, arm64 and a Mac (`18395254d659d605`).
    - Not in general (corrected Nov 19, night): V8's `Math.log`, `exp` and `cos` differ in the last bit between x64 and arm64 for some inputs, and `log` between Node 22.14 and 22.23. That moves a result by about 1 part in 10^16, far below any decision.
    - Within a job every chunk now comes from arm64 runners, so moves are compared on the same platform.
  - **Free:** arm64 runners are free for public repositories, like x64.

- **Changes:**
  - **`simulate.yml`:** both jobs run on `ubuntu-24.04-arm`. The simulate job's timeout goes from 30 to 120 minutes.
  - **`worker.ts`:** a runner's deadline goes from 25 to 110 minutes. It still leaves as soon as the app has no work for it (204, or "wait" past 3 minutes).
  - **Before:** jobs averaged 55 minutes and crossed 25-minute boundaries. At each boundary, runners finished 1,511–1,737 s in, and the next run waited for the slowest and then set up again.
- **Expected:** jobs 1.3–1.8× faster, and the database awake that much less during them.
- **Checks:**
  - the next job's worker logs show arm runners;
  - Settings' "all checks" by trigger;
  - the Neon pace at the next reading.
- **Next, if needed:**
  - play each chunk's base season once per runner instead of once per group (same numbers; at most ~1.12× by the database's row counts, held Nov 19);
  - profile-guided simulator work, checked by an identical result hash.
- **Addendum (Nov 19, evening): concurrency per runner slot.**
  - **The problem:** the whole run shared one concurrency group. A new trigger's run, and with it the task runner that builds its job, waited for the run before it to end. That was at most 25 minutes before this ADR, and up to the whole job after it.
  - **The fix:** each simulate runner slot (`simulate-1` to `simulate-18`) and the task runner (`simulate-tasks`) queue on their own. A new build starts at once, and runners already up take the new job when they next ask. Task claims are atomic (`for update skip locked`).
- **Addendum (Nov 19, night): the simulator, 1.18× faster with the same numbers.**
  - **Guard:** `test/sim-golden.test.ts` fixes the output (a SHA-256 of `runChunk`'s result, numbers to 10 significant digits) on a synthetic league that takes every path. It passes on x64 and arm64. A change to any number beyond last-bit platform noise fails CI.
  - **Locally:** three real-league chunks hashed identically before and after, and so did a copy with a third of players' points changing mid-season.
  - **Changes**, from a line-level profile:
    - each roster is ranked once by points (a stable insertion sort), and each lineup takes its players in that order instead of sorting them (the sort was 11% of the time);
    - no snapshot and restore around each placement: a failed augmenting path assigns no slot;
    - the day's team order uses an insertion sort, stable like the sort it replaces;
    - a manager who doesn't check that day plays the standing lineup by per-player marks instead of a new `Set`.
  - **Measured:** new/old time 0.82–0.88 (median 0.85) on the real league, alternating runs in the same window.
  - **Left as is:**
    - the random draws (13%), since a different formula changes the numbers;
    - re-solving only the teams whose players' points changed. The golden test caught that it changes results with fit streaming, because `restand` (the standing lineup after a stream) isn't always what a full solve gives, though its comment says it is. A full solve after each change re-syncs it. That's a model detail of the pre-registered fit streaming, kept as tested.

## ADR-071: performance history and Settings → Performance (2026-12-07)

- **Why:** Jack (Dec 7) wants to see the app's performance and the database's usage over time, color-coded. Settings only showed live snapshots, and their sources are pruned: `sim_jobs` after 2 days, `cpu_log` after 30, `refresh_log` after 60. Storage, awake hours and page speed had no history at all. The pbp-players failure (#223) ran for weeks before anyone saw the streak.
- **Kept** (migration 0037), each written from a job that already has the database awake, so keeping it never wakes Neon:
  - `usage_samples`: Neon's cumulative CU-hours, transfer and awake hours with the database's size and largest tables, whenever the nightly and pregame read Neon's API. Backfilled with the CU-hours and GB of the last 60 days of `refresh_log`.
  - `sim_job_history`: each job's timings, copied as the nightly prunes it.
  - `cpu_daily`: background Vercel CPU per day and source, from `cpu_log`. Backfilled with its last 30 days.
  - `runner_daily`: the simulation workflow's runs per day by outcome, and the longest, from GitHub's API with the dispatch token (it can read Actions).
  - `web_vitals`: page loads as the browser measured them (TTFB, FCP, LCP, INP, CLS), kept 60 days.
- **Page speed, two ways** (Jack: "use both to validate the data"):
  - **Our own:** `components/web-vitals.tsx` sends a page's measurements once, as the tab is hidden. `/api/vitals` holds them per server instance and stores them within 4 minutes of that instance's last query, or after 15 minutes of holding (`lib/vitals.ts`).
  - **Vercel Speed Insights** on its free tier (included with Pro and Hobby). It collects only after Jack enables it for the project.
- **Not in the app:** Vercel's own usage and bill. Jack chose a link to Vercel → Usage over a new token.
- **The page** (Dec 7): Settings gets tabs, General and Performance (`/settings/performance`, 7, 30 or 90 days).
  - **Tiles:** Neon's pace against the budget and Free, the database's size, trigger to all checks, failed simulation runs, page LCP and TTFB. Each is rated good, watch or act by icon, word and color (`lib/perf-series.ts`: budgets, the 85% alert, the 20-minute target, Web Vitals' thresholds).
  - **Charts:** database compute and transfer per whole day colored by rating, the month so far against the budget and alert lines, awake hours, size, simulation speed by trigger, runners by outcome, background CPU, page speed by route, and a grid of every logged job's days (red for a failure, tap for why).
  - Each chart has "Show numbers". Every series is aggregated in SQL (`lib/perf-metrics.ts`).
- **Dec 10: the browser keeps its reports.** In the first three days, 11 reports reached `/api/vitals` and 3 page loads were stored: the rest were held by server instances that were recycled before the database woke. Now:
  - The browser keeps each page load's report (localStorage, up to 50) as the tab is hidden, and offers what it kept 10 seconds into its next visit.
  - The route stores them only within 4 minutes of that instance's last query (204: the browser forgets them), else answers 202 and the browser keeps them. A report that has waited a day is stored anyway, so at most one wake a day.
  - A load is named by when it started (`at`, the browser's clock), and is stored once however often it's offered (migration 0040). Without storage, the report goes as a beacon and is stored only if the database is awake.
  - Each report says where the page ran (migration 0041): the home-screen app (standalone display mode, Jack's phone), a phone's browser, or a desktop. Settings → Performance lists page speed by page and device. Safari reports TTFB, FCP and, from Safari 26.2, LCP and INP; it never reports CLS.

## ADR-072: the quick estimate's "rest of season" comes from the season value alone (2026-12-10)

- **Why (Jack, Dec 7):** Moves suggested players who won't play: Jimmy Butler, Jalen Williams and Mark Williams ("Starts ~0 of his 0 games left"), and Scotty Pippen Jr. Each showed "this week −65 · rest of season +48 · ≈+0.11 wins".
- **Cause:** ADR-027's `laterPts = seasonScore − deltaPts` subtracted this week's points from the week projection (`projectTeamWeek`) out of the season value (`teamValue`). The two models count this week differently:
  - The week projection never applies an IR-return cut. Duren is back Dec 10 and the plan cuts Green, yet the week projection kept Green starting all week (−65). The season value counted his one start before the cut (about −17). The 48-point gap became phantom "later" value for any "drop Green" move.
  - The week projection doesn't discount for expected missed games (`perGameValue`'s games share); the season value does.
  - On the NBA Cup bye week the matchup counts nothing, so the phantom was the whole score. The deep check put these moves at about zero, but they were already on the list.
- **Decision:** `teamValue` also totals the days up to `ctx.untilDay` (`TeamValue.early`). `laterPts` = the weighted season change minus its own part through this week. This week still counts once, through `deltaWin` from the week projection.
- **Test:** `test/waivers.test.ts`, "an IR return during this week". A season-out add that drops the player the return cuts showed +51.6 later points before the fix and shows 0 now. It no longer reaches `best`.
- **Not changed:** `seasonScore` and `rosDelta` (long-term list, drop order). The week projection still keeps an IR-return cut player all week (Matchup's projection); that's a separate accuracy question.

## ADR-073: Never drop covers the cut an IR return makes (2026-12-10)

- **Why:** ADR-060 promised that "Never drop" keeps a player out of every drop the app suggests, the simulations included. The cut an IR return makes (`teamValue`'s activations, ADR-026) ignored it. On Nov 19 the Moves card for Nembhard said "when Duren is back from IL, you'd drop Wilson", and the season simulation played that cut (`simRoster`'s `irCut`).
- **Decision:** `teamValue(roster, ctx, keep)` never cuts a player in `keep` for an IR return. If everyone left is protected, it cuts anyway, so the roster never grows (ADR-032).
- **Scope:** Jack's list applies only to Jack's roster, never to a rival's:
  - the add-and-drop analysis;
  - the season simulation (the Outlook via `outlookSetup().protect`; moves and trades via `MoveBuildArgs.noDrop`);
  - the IL return plan (Today, Players);
  - his team page;
  - his player cards;
  - his side of trade evaluation and the trade search.
- **Test:** `test/trade.test.ts`, "never cuts a Never drop player for an IR return". The simulator's golden results are unchanged (the synthetic league has no protected players).

## ADR-074: Best Moves keeps only the adds the deep check backs (2026-12-10)

- **Why (Jack, Dec 7):** "I just don't want players that are clearly out for the season or not returning anytime soon being incorrectly suggested."
  - Best Moves listed the top 8 adds by the quick estimate. It ordered them by the season simulation but never removed one the simulation didn't back.
  - On Dec 7 Jalen Williams sat there at title −0.1 ± 0.2, a 28% chance of raising the title odds. The simulation is meant to decide (ADR-033, ADR-051).
- **Decision:** an add stays on Best Moves when the deep check backs one of its drops (`lib/nba/backed.ts`):
  - at least an 80% chance it raises the title odds (Jack's plan approval, Dec 7); or
  - with the title not leaning down (≥ 50%), expected wins up by more than two standard errors (ADR-033's order).
  - A move stopped early as clearly worse is never backed.
- **The rest:** adds whose drops all have numbers and none is backed fold into "Checked: no clear gain (n)", collapsed, with every number intact (ADR-046).
- **Still checking:** an add with a drop still loading, refining or unchecked shows as before.
- **Where:** grouping happens in the browser (`components/fc/best-moves.tsx`, from the live deep view), so cards regroup as a running check's numbers arrive.
- **Without the worker** (quick checks on Vercel), nothing changes.
- **Not changed:** the quick estimate still picks the candidates, and the order (title change first) stays.

## ADR-075: "Out for the season" by Jack's call (2026-12-10)

- **Why (Jack, Dec 7):** "Porzingis will not play this season unless new news comes out." ESPN lists his return as Jan 2. With that date and a preseason projection of 28.4 FP/G, the season simulation rated adding him the top move (+0.5 title).
  - Better return dates and the level after a long absence are model work (pre-registered tests 5a and 5b, next).
  - Until they land, Jack's own judgment can override the date, plainly labeled as his.
- **Decision:**
  - **Storage:** `player_prefs.out_season` (migration 0038).
  - **Setter:** the player card's "Treat as out for the season", shown only while the player is ruled out (Out, IR or suspended). It saves at once and nothing goes to ESPN.
  - **The loader:** `safeInjuries` attaches `outSeason` to that player's injury report (`withJacksCalls`).
  - **The effect:** `absenceOf` then counts him out for the rest of the fantasy season everywhere injuries reach:
    - Moves and the quick estimate;
    - the season simulation and the Outlook;
    - trades and the IL plan;
    - the teammate context (his teammates are projected with him out).
  - **It stops applying once ESPN lists him able to play** (day-to-day or active). Normal handling then resumes.
  - **Labels:** "Out for the season (your call)" wherever the return label shows.
- **Data honesty:**
  - ESPN's own fields are never changed. The status log keeps recording ESPN's return date, and the roster key adds the call only for a player who has one.
  - Setting or lifting it queues a simulation job ("You marked a player out for the season").
- **Test:** `test/availability.test.ts`, "Jack's call: out for the season".

## ADR-076: DARKO in the projection shown and used (2026-12-10)

- **Why:** DARKO's pre-registered blend test (MODEL_CARD candidate D) passes on the logged games. On Dec 10: weight 0.6, held-out days 9.42 vs ours 9.55 (2,545 games). Jack approved wiring it in (Dec 10).
- **Decision:** for players DARKO projects, the projection shown and used is (1 − w) × ours + w × DARKO.
  - **The weight:** w is the nightly test's weight while it passes, and 0 when it doesn't (`darkoWeight`). This is the same rule as the props blend.
  - **The mix that passed:** our full projection (context, environment, defense) with DARKO's latest daily run, scored with the league's settings (`darkoToday`, read from `projection_snapshots`).
  - **Where:**
    - `bestPerGame` (Today, Week, Waivers, matchup snapshots);
    - the player card's next-game and live pregame numbers.
  - **Where not, yet:** the season simulation and rest-of-season values keep our model. The test covers single games; extending further is its own change.
  - **The props blend:** if it later passes, it applies on top of the DARKO mix. That combination has never been tested together and needs its own test first.
- **Late news:** DARKO is a morning number. A teammate ruled out at 5 PM moves only our share (40% at w 0.6). A dynamic mix that shifts weight toward ours after late news is a separate pre-registered test.
- **Logging is unchanged:** `pregame_projections.model_fppg` stays our model alone, so the accuracy table and every test keep grading ours, DARKO and the mix separately.
- **Cost:** one small read of DARKO's saved run per server instance per hour, and only while w > 0. The weight is read once after each nightly run.
- **Test:** `test/accuracy.test.ts`, "mixes in DARKO …".

## ADR-077: a player's first games after a long absence are projected lower (2026-12-11)

- **Why:**
  - Jack (Dec 11): a player back from a long absence "wouldn't … be the Porzingis he's always been."
  - Test 5b (MODEL_CARD, pre-registered #248) passed. On 2018-19 to 2025-26 (1,297 returns, held out), scaling today's projection cut squared error −6.69 [−8.88, −4.50] and absolute error −0.54 [−0.62, −0.45]. Regulars (20+ FP/G last season) scored 22.7 against 25.1 projected.
  - Jack approved shipping it (Dec 11).
- **Decision:** after he misses 15 or more of his team's games in a row, his next 10 games are projected at f of today's projection. f was refitted on all 22 seasons, as registered:

  | Games since the return |     f |
  | ---------------------- | ----: |
  | 1–2                    | 0.689 |
  | 3–5                    | 0.909 |
  | 6–10                   | 0.976 |

- **When it applies:**
  - **Out now:** if the games he has missed, plus those until his expected return (ESPN's date, or Jack's out-for-the-season call), make 15 or more, it applies to his first 10 team games from that return.
  - **Already back:** it applies to the rest of his 10.
- **How:**
  - `lib/nba/return-ramp.ts` attaches day steps (`RosterPlayer.returnRamp`) when the league and free agents load.
  - `factorOn` multiplies them in, so the week projection, season value (Moves, trades), the simulator (its change days include them) and the card all count it.
  - The card's explanation names it ("×0.69 …").
- **Not changed:** players whose absence ended 10 or more games ago; anyone who never missed 15 in a row.
- **Related tests, not shipped:**
  - 5a Part L: ESPN's return dates beat the historical model this season.
  - 5c: the app doesn't conclude "out for the season" by itself; personal absences were too few and too variable.
  - Jack's out-for-the-season call (ADR-075) remains the way to say so.
- **Amendment (2026-12-17): it ran backwards in production until now.**
  - **The bug:** the ramp counted a player's games from ESPN's roster entries (`RosterPlayer.games`), which don't carry his season's games. So every player listed Out looked like he had missed every team game. Kuzma, Pritchard and McBride, Out with none missed yet, were projected at ×0.69 for their first games back. Players actually back from 15+ games got nothing: Duren, back Dec 16 after 17, showed ×1.00.
  - **The fix:** the nightly context stores the scoring periods each player has played, from the recorded box scores (`ContextPayload.played`). The ramp reads those.
  - **Until a context with them is stored** (the first nightly after the deploy), no ramps apply.
  - **Not changed:** the ramp's rule and factors, as tested and approved.
  - **The same gap** left the minutes trend (Oct 20) inactive all season. It stays as it has run, off in practice, pending Jack's call (MODEL_CARD, Dec 17).

## ADR-078: rest-of-season points count only the games a player can play; trade fill-ins can play (2026-12-17)

- **Why (Jack, Dec 17):** trade ideas assumed Jack or his partner would pick up players out all season, such as Dereck Lively II and Kristaps Porzingis.
  - On Dec 17, 38 of the 55 stored trade ideas filled an open roster spot with Lively.
  - Porzingis already had Jack's out-for-the-season call (ADR-075). The app knew it and still listed him as the pickup.
- **Cause:** `rawValue` (raw rest-of-season points) multiplied FP/G by every remaining team game and ignored `ctx.outUntil`.
  - `applyTrade` and the trade search's quick fill estimate chose fill-ins by it.
  - `teamValue` already counted injured players from their return, so a season-out pickup added 0 lineup points while the idea still showed him.
- **Decision (Jack approved, Dec 17):**
  - **`rawValue` counts only the games from a player's estimated return**, and none for a player out for the season.
    - It is used for: trade fill-in and cut order, the trade raw gap, Draft → Redraft rank and the hindsight draft's candidates, the team page's "season" points, League → What changed, and roster-move history.
    - League → What changed now reads injuries for this (`loadInjuries`).
  - **Fill-ins (`fillInEligible`):** anyone not ruled out can fill an open spot, day-to-day included. A ruled-out free agent can only for a short absence:
    - back within 14 days by ESPN's estimate (a week when it gives none);
    - not out for the season (ESPN's date or Jack's call);
    - not in a long absence:
      - 15+ team games in a row, i.e. his return ramp (ADR-077); or
      - no games this season while his team has played 15+. This covers the days before the played games are stored.
  - **Jack's nuance:** "an elite player who's Out but projected to return soon" is still considered. Eligible fill-ins are ranked by the games they can play, so a star out two days comes ahead of a healthy weaker player.
- **Not changed:** projections, the season simulation's own streaming (it already skips absent free agents, `fitStreams`), and ESPN's dates.
- **Checked on live data (read-only, Dec 17):**
  - The rebuilt search added Jeremiah Fears (40) and Collin Gillespie (11), and no ruled-out player.
  - Lively: out until day 64, ineligible (0 games). Porzingis: 0 rest-of-season points.
- **Test:** `test/trade.test.ts`, "free-agent fill-ins and availability (ADR-078)".

## ADR-079: an IR return never adds a player the roster can't hold (2026-12-17)

- **Why (Jack, Dec 17):** the Matchup projection activated Duren from the IR slot without cutting anyone or moving another Out player to IR. That inflated the week with an extra player.
  - `projectTeamWeek` had no roster limit.
  - With ESPN's date passed and Duren still Out ("back tomorrow"), he was added for most of each week. ADR-072 had noted this.
- **Decision:**
  - **One activation rule (`teamValue`), refining ADR-057:**
    - When the return finds a full roster, a teammate still ruled out (ESPN status allowed on IR) and out past that day takes the freed IR slot, the one out longest first.
    - That teammate's own return is handled the same way later.
    - Only when no such teammate exists is the least-missed player cut.
  - **The week projection follows the plan** (`rosterPlan` → `projectTeamWeek(…, plan)`):
    - an IR-slot player counts only from his planned activation, and never without a plan;
    - the cut player counts until the day before;
    - a player moved to IR doesn't count until his own return.
    - This applies to Matchup (both teams), Waivers' baseline, and each what-if (with that move's own plan).
  - **The season simulation:** a returning IR player first swaps with a teammate out more than 5 days, the same threshold as its IR pickups. Otherwise the designated cut goes, as before.
    - The sim goldens were re-recorded.
    - On Dec 17's live Outlook (4,000 seasons) every team's odds moved 0.6 points or less (Jack 24.4% → 24.6% title).
  - **The Matchup page** shows each side's IL return plan.
- **Effect on logs:** matchup snapshots (the win-probability test's log) use the corrected projection from this deploy on.
- **Tests:**
  - `test/week-ir.test.ts`;
  - `test/trade.test.ts` (IR swap cases);
  - `packages/fantasy-core` sim goldens.

## ADR-080: a healed IR player needs a cut before he can play, and the app says which (2027-01-01)

- **Why (Jack, Jan 1):** Quickley was on IR and no longer ruled out (Day-To-Day), with 12 active players and no one else allowed on IR. The Matchup showed him activated with a teammate simply moved to the bench. ESPN needs a cut.
- **What was wrong:**
  - **Today's lineup** (`optimizeLineup`) forced a healed player off IR, with no roster limit: 13 active. The same moves went into the lineup that "Apply" sends.
  - **The days ahead** did cut someone (ADR-079), but silently: the IL plan note listed only players still ruled out, and the board drew the cut player on the bench.
  - **The returning player himself** was never a candidate to go.
- **Decision (refines ADR-057 and ADR-079):**
  - **Today is played with the roster as it stands.** A healed player stays on IR until there is an open spot, or a teammate allowed on IR takes his slot in the same move.
  - **The week projection counts a return from tomorrow at the earliest** (`placesOn`), with the cut player gone from that day.
  - **The Matchup's days ahead** show that roster: the cut player isn't on the bench.
  - **The IL plan note** covers players who can play now, on Today, Matchup, Players and the team pages.
  - **The returning player is a candidate** for the cut, for every team. Jack's Never drop list still protects him.
  - **The cut is compared with its alternatives** (`cutOptions`), for Jack's team: the lineup's starts, regular-season points and playoff points without each player. A Never drop player shows only when he'd cost less than the plan.
- **Title odds of each alternative** come from the worker's season simulation (`cut:` moves in the same job as the Moves checks), for a player who can come off IR now. They show after the next job; they inform the choice and don't change the planned cut.
  - **Why they matter:** the points rule weighs the three playoff weeks equally, but a team with a first-round bye doesn't need week 20, and the final is week 22.
  - **Jan 1 (10,000 paired seasons, against cutting Nembhard):** Wilson +0.0 ±0.4, Reed −0.1 ±0.4, Murray-Boyles −0.4 ±0.4, Duren −0.6 ±0.4, Hartenstein −2.5 ±0.4, Quickley −2.7 ±0.4, Sharpe −2.9 ±0.4. Jarrett Allen +1.5 ±0.4 with 0.25 fewer wins: his team plays twice in week 22 and four times in week 20.
- **How the cut is chosen (unchanged, ADR-057):** the best legal lineup on every day left, without each player. Positions, schedule clashes and injuries are all in it, and playoff weeks count double.
- **Tests:** `packages/fantasy-core/test/lineup.test.ts`, `test/week-ir.test.ts` ("an IR player who can already play"), `test/trade.test.ts`, `test/sim-moves.test.ts` ("cuts for a player who can come off IR").

## ADR-081: trade ideas are ranked by the playoff weeks Jack will play (2027-01-01)

- **Why (Jan 1):** the ranking counted all three playoff weeks double. Jack gets a first-round bye in 98% of simulated seasons, so week 20 almost never matters to him. It made players with a full week 20 and a thin week 22 look too valuable to keep.
- **Options:** two rankings side by side, switching once the bye is clinched, or one ranking weighted by the odds. Jack chose the last, tested first.
- **Decision (refines ADR-017's ranking):** score = weeks 21 + 22 + week 20 × (1 − bye odds ÷ playoff odds), from the latest outlook, in steps of 5% (`tradeRank`, `rankScore`). Regular-season points don't count in the order; the page still shows them.
  - Weeks 21 and 22 count the same, because the title takes both wins.
  - If the bye slips, week 20 comes back by itself.
  - Without an outlook, or with playoff odds under 90% (outside the tested range), the double-count rule stays.
- **Evidence:** pre-registered (MODEL_CARD 2027-01-01). On held-out trades the order's correlation with simulated title odds went from 0.25 to 0.81, and the top 15 ideas' average gain from 6.1 to 9.5 title points.
- **Not changed:** which deals count as realistic, the cuts a trade makes, waiver pickups, IL returns. They keep the double-count rule until tested separately.
- **Tests:** `test/trade.test.ts` ("ranking ideas by the playoff weeks a team plays"), `test/trade-view.test.ts` (the fingerprint).

## ADR-082: the IL card recommends by title odds, and sits under the IL slot (2027-01-02)

- **Why (Jan 2):** the IL return plan filled the top of Today, and its numbers were hard to read: the planned cut showed the team's totals, the others showed differences from it. It also named the quick estimate's cut (Wilson) while its own title odds column favored Nembhard (+0.27 ± 0.16 points, 40,000 seasons).
- **Decision (refines ADR-080):**
  - **The pick:** the cut with the best simulated title odds, when the simulation can tell it from the planned one (two standard errors). Among cuts it can't separate, the one the lineup loses least with. The plan until then. Never a Never drop player (`bestCut`).
  - **The numbers:** every cut shows the whole team's title odds, wins, starts, regular-season and playoff points, each with its change from leaving him on IL. "Leave him on IL" is now simulated too (the returning player as his own cut).
  - **The place:** under the IL slot on Today and Matchup, one line that opens (`IlReturn`). When a move is due, one line at the top of Today, Matchup and Players links to it (`IlReadyNotice`), and a push goes out before the day's first tip, once a week per player (`irReadyAlert`).
  - A cut's key carries the planned cut it was measured against, so its numbers never show against a different plan.
- **Not changed:** projections still make the quick estimate's cut until Jack makes a move; the card says so when the two differ. Nothing is written to ESPN.
- **Tests:** `test/week-ir.test.ts` ("the cut it recommends, and its card"), `test/sim-moves.test.ts`.

## ADR-083: Jack's IL cuts count the playoff weeks he'll play (2027-01-02)

- **Why:** ADR-081 stopped counting week 20 for trade ideas, which Jack's bye skips in 98% of simulated seasons. The cut an IL return makes still counted it double. On Jan 2 that planned Wilson's cut over Nembhard's, which loses 12 more points in week 20 but 17 fewer in weeks 21 and 22.
- **Decision (extends ADR-081, refines ADR-057):** Jack's cut is the one that costs least in the weeks he'll play (`compareLost`). When two are even there, the double-count rule decides, so regular-season points still break ties. It applies wherever the cut is made: the IL card, the Matchup projection, the season simulation, the pickup analysis and the player card.
  - **Jack's roster only.** Every other team keeps the double-count rule.
  - The weights come with every league load (`storedRank`, from the latest outlook, read once after each nightly run). Without an outlook, or with playoff odds under 90%, the double-count rule stays.
- **Evidence:** pre-registered (MODEL_CARD 2027-01-02). Passes, with a small gain: the same cut in 15 of 18 returns, and a better order of the alternatives for Jack (correlation 0.12 → 0.89).
- **Not changed:** the pickup score. No week weighting ordered pickups usefully in tuning (MODEL_CARD), and Best Moves follows the simulated title odds once they're in. The cuts a trade makes also keep their rule.
- **Also fixed:** an asked trade's simulation ignored Jack's Never drop list when his IL return made a cut.
- **Tests:** `test/week-ir.test.ts` ("Jack's cut counts the weeks he'll play").
