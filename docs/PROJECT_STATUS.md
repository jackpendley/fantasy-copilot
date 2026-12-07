# Project status (2026-12-07)

## Where things stand

**Live** at **https://fantasycopilot.vercel.app** (Vercel Pro; Neon Postgres). Production runs main at #226.

**Production health (Dec 7, from Settings):**

- **Neon** since the Nov 30 period start: 0.29 GB and 12.2 CU-hours. A month at this rate is 1.3 GB and 55 CU-hours, inside the budget of 2 GB and 60 (docs/COMPUTE.md §10).
- **Box scores:** the nightly's `results` step has nothing left to catch up (`left: 0`). The `context` step runs nightly (Dec 7: 431 players, 2,447 adjusted games, 30 teams).
- **Failing:**
  - `pbp-players` was timing out (last ok Dec 5). Another session merged its fix (#223) today; check tomorrow's nightly.
  - `official-report` last logged a failure on Dec 5, 12:30 PM ("fetch failed"). Not looked into yet.

**Projection, as shipped:** minutes × rate, minutes trend, game environment, opponent defense by position, and the context model (who's missing, ADR-069, since Nov 20). For players with props, the app shows and uses 30% ours + 70% Vegas (the props blend passed).

## This session (Nov 19 – Dec 7)

| PR   | What                                                                                                                                                                                                                                                             |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #214 | The gameday store catches up unrecorded games (60 a time) and computes the context when done, so the backfill finished the same evening (Nov 19).                                                                                                                |
| #220 | Player card: what says each teammate is out (NBA.com > official report > ESPN, with ESPN's return date); "+0%" kept (Jack: a complete report); "Not counted: …, and why"; the player-games behind the defense factor. Cards outside the league read NBA.com too. |
| #221 | Tests on 2019-25: last season's games (test 1) and opponents' absences (test 2). Both passed on absolute error. Test 2 got worse on squared error. Test 1's gain came from returns, not boosts. **Neither shipped (Jack, Dec 7).**                               |
| #224 | Pre-registration: the two changes plus "returns only" (1R), tested further on 2003-10 and as a 2026-27 shadow test. Passing now needs absolute **and** squared error below 0.                                                                                    |
| #225 | **2003-10 result: none passes.** 1 +0.000; 1R −0.006 on absolute error but squared error +0.142; 2 −0.004 but +0.078. In both eras the gains are a downward shift.                                                                                               |
| #226 | The shadow test in production: the nightly fetches last season's logs once per player (two nights), and the pregame snapshot logs `prior_fppg`, `returns_fppg` and `opp_factor` (migration 0036). Nothing uses them. Model page: the forward check (interim).    |

## Interim reads (Dec 7; decide nothing)

- **Context model forward check** (Model page; judged once on Jan 15): +0.011 [−0.017, +0.038] over 1,894 games and 355 players since Nov 20.
  - **Not separable from 0.** The interval is wider than the backtest effects (−0.014 to −0.045), so it can't confirm or rule them out yet.
  - The model cuts the average under-projection: signed −0.30 without it, −0.13 with it.
- **DARKO's blend test has passed:** weight 0.6, 9.46 vs ours 9.59 on 2,521 held-out games.
  - Per MODEL_CARD candidate D, wiring it into projections is its own PR. **Waiting on Jack.**

## Waiting on Jack

1. **DARKO in the blend:** wire it in per its passed test, or not yet. Note that the test re-runs nightly, so "passed" is the latest of many looks.
2. **The `official-report` failure:** look into it?

## Next tasks

1. **Shadow test start.** After the nightlies of Dec 8 and 9, the Model page's shadow line should change from "still being fetched" to "since <date>". Settings → `context` logs `shadow: {fetched, left, complete}`. Report the window's start date in MODEL_CARD.
2. **Jan 15, 2027:**
   - Judge the context model's forward check (the Model page shows the registered result from that day).
   - Look 1 of the shadow test: a script reading `pregame_projections` (prior/returns/opp against `model_fppg`, per-player 97.5% intervals, absolute then squared error), built before then, with counts checked first.
3. **After Apr 20, 2027:**
   - Shadow look 2 for any candidate that hasn't passed.
   - Teammate returns test 3 part 2 and test 4's forward check (MODEL_CARD).
   - All of these feed the between-seasons refit; nothing is pulled mid-season (Jack, Nov 17).
4. **Still open:** PR 7 (the worker writes Neon directly); draft accuracy numbers; the return-date test; win-probability recalibration after week 13; props coverage for free agents.
5. **Roadmap** (`docs/ROADMAP.md`): own projection models, manager profiles, a playoff-schedule planner, NFL and MLB.

## Background

- **Nov 17:** models change deliberately, from history and new data between seasons. They aren't pulled on a schedule (Jack).
- **Nov 16:** the ± on Moves is simulation noise only (ADR-063).
- **Nov 10:** the Moves card's weekly win chance assumes both teams set their best lineup daily.
- **Scheduling** stays on cron-job.org.
- **Other sessions** work in their own worktrees (`tiered-jobs` holds a WIP migration `0034_sim_jobs_tiers.sql`, which must be renumbered past 0036 before it merges).

## Renewals

- `GITHUB_DISPATCH_TOKEN` expires **Nov 1, 2027**.
