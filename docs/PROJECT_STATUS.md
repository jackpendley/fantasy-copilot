# Project status (2026-12-10)

## Where things stand

**Live** at **https://fantasycopilot.vercel.app** (Vercel Pro; Neon Postgres). Production runs main.

**Production health (Dec 10, from Settings):**

- **Neon** since the Nov 30 period start: 0.38 GB and 15.4 CU-hours. A month at this rate is 1.2 GB and 48 CU-hours, inside the budget of 2 GB and 60 (docs/COMPUTE.md §10).
- **Jobs:**
  - every nightly step is ok on Dec 10;
  - `pbp-players` is fixed (#223);
  - `context` ran with the shadow fetch complete (518 players);
  - `results` has nothing left to catch up.
- **`official-report`:** one network failure in 30 days (Dec 5), and the source and parser are fine. #236 makes the row show the latest outcome; reads that worked never logged before.

**Projection, as shipped:** minutes × rate, minutes trend, game environment, opponent defense by position, and the context model (who's missing, ADR-069, since Nov 20).

- The app shows **our model alone**. The Vegas props blend hasn't passed (last check weight 0.7, did not pass). The Dec 7 status said it had shipped; it hadn't.
- DARKO isn't wired in.

## This session (Nov 19 – Dec 10)

| PR   | What                                                                                                                                               |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| #214 | The backfill finished the same evening (Nov 19).                                                                                                   |
| #220 | Player card: each teammate out shows its source and ESPN's return date; "+0%" is kept; "Not counted: … and why"; the defense factor's sample size. |
| #221 | Tests on 2019-25: last season's games (1) and opponents' absences (2). Neither shipped.                                                            |
| #224 | Pre-registration: further tests on 2003-10 and a 2026-27 shadow test. Passing needs both absolute and squared error below 0.                       |
| #225 | 2003-10: none of 1, 1R and 2 passes. All are downward shifts.                                                                                      |
| #226 | The shadow test runs in production (migration 0036); the forward check is on the Model page.                                                       |
| #227 | PROJECT_STATUS and the first interim read.                                                                                                         |
| #236 | Official report health; Model page wording (approval rule, shadow line).                                                                           |
| this | Exploration of who gains when a regular sits, by role (MODEL_CARD, Dec 10).                                                                        |

## Jack's decisions (Dec 10)

- **Model changes:** a change, either way, can be made mid-season, but only after Jack approves it with the evidence in front of him. This replaces the Nov 17 "nothing pulled mid-season" rule.
- **Main goal for absences:** model who gains by role and minutes, not one boost for every teammate. Confirm it with data and tests.

## Waiting on Jack

1. **DARKO in the blend:**
   - Its test still passes: weight 0.6, 9.42 vs 9.55 on 2,545 games.
   - Wiring it in means the shown and used projection becomes 0.4 × ours + 0.6 × DARKO wherever DARKO projects the player.
2. **The error measure for the next absence test:**
   - squared error (the mean, which is what lineup and trade decisions add up);
   - absolute error (the median, what we've used);
   - or both.
   - The Dec 10 exploration shows the bench-minutes term helps the first and slightly hurts the second.

## Next tasks

1. **After Jack decides the measure:** pre-register the bench-minutes test (the context model + room-scaled minutes), with β, S and cap frozen from the exploration seasons.
   - Data: 1993-2003 box-score seasons, which no context test has evaluated, then a 2026-27 shadow.
2. **Shadow test:** the first scored game with `prior_fppg` sets its start date (the Model page shows it). Record it in MODEL_CARD.
3. **Jan 15, 2027:**
   - Judge the context model's forward check.
   - Shadow look 1. Build its script before then, with counts checked first.
4. **After Apr 20, 2027:** shadow look 2; teammate returns test 3 part 2; test 4's forward check.
5. **Still open:**
   - PR 7 (the worker writes Neon directly);
   - draft accuracy;
   - the return-date test;
   - win-probability recalibration after week 13;
   - props coverage for free agents.

## Background

- **Nov 16:** the ± on Moves is simulation noise only (ADR-063).
- **Nov 10:** the Moves card's weekly win chance assumes both teams set their best lineup daily.
- **Scheduling** stays on cron-job.org.
- **Other sessions** work in their own worktrees. `tiered-jobs` holds a WIP migration `0034_sim_jobs_tiers.sql`, which must be renumbered past 0036 before it merges.

## Renewals

- `GITHUB_DISPATCH_TOKEN` expires **Nov 1, 2027**.
