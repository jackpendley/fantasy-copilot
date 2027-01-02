# Project status (2027-01-02)

## Where things stand

**Live** at **https://fantasycopilot.vercel.app** (Vercel Hobby since Dec 10, audited after the switch: COMPUTE §16; Neon Launch, Free planned). Production runs main.

**Projection, as shipped:**

- **Ours:** minutes × rate, game environment, opponent defense by position, the context model (who's missing, ADR-069) and the return ramp (ADR-077, working from Dec 18; see below).
- **The minutes trend** (Oct 20) has never applied in production; see "Found Dec 17".
- **Shown and used:** 0.4 × ours + 0.6 × DARKO wherever DARKO projects the player (ADR-076, since Dec 10), then the Vegas props blend for games with props, which passes now (weight 0.7 on Dec 17).

**Production health (Dec 17):**

- Every job ok.
- Neon this period: 0.73 GB and 34.6 CU-hours (budget 2 GB / 60, COMPUTE §10).

**Database access from the dev machine (Dec 17):**

- `fantasy-copilot-avail/apps/web/.env.local` holds `DATABASE_URL` (Jack pasted it from Neon; Vercel marks DB variables Sensitive, so `vercel env pull` gives "[SENSITIVE]").
- Scripts must read inside `sql.begin("read only", …)`: Neon's pooler ignores the `default_transaction_read_only` startup option.

## Found Dec 17: ESPN's roster entries don't carry a player's season games

`RosterPlayer.games` holds at most the requested day. Three features read it and were silently broken:

| Feature                | What production did                                                                                                                                                                                                           | Now                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Return ramp (ADR-077)  | Backwards. Every Out player got ×0.69 for his first games back (Kuzma, Pritchard, McBride, none missed). Real returns got nothing (Duren ×1.00 after 17 missed). Dec 11's "Duren shows ×0.69" was this bug: he was still Out. | **#269:** the nightly context stores games played from box scores (`ContextPayload.played`). No ramps until tonight's nightly stores it; then as tested. Checked on production cards. |
| Shadow test 2 (#258)   | Logged nothing Dec 10–17.                                                                                                                                                                                                     | **#266:** reads recorded box scores; MODEL_CARD amendment (window starts Dec 17's pregame snapshot).                                                                                  |
| Minutes trend (Oct 20) | Never applied: needs 8 games.                                                                                                                                                                                                 | **Left as it has run.** Out of sample on this season's 4,399 affected games it adds nothing (squared −0.07 [−0.98, 0.85]). Jack decides: turn it on or retire it.                     |

## Jan 2: the IL card, and bye-aware cuts

- **IL card (ADR-082, #283, merged):** under the IL slot on Today and Matchup, whole-team totals for each cut, and the pick follows title odds. One line at the top, and a push before the first tip, when a move is due.
- **Jack's IL cuts count the weeks he'll play (ADR-083, branch `playoff-weeks-moves`):** passed its held-out check with a small gain. Waits for Jack's approval.
- **Pickups:** no week weighting worked in tuning, so the pickup score is unchanged. **Next:** find out why ruled-out adds disagree (the quick score treats a stash as free, the simulation has it costing 1 to 6 title points), then pre-register a new test.

## Jan 1: trade ideas ranked by the weeks that decide the title (ADR-081, #282, merged)

- **The order** now follows weeks 21–22, plus week 20 as often as Jack plays it (bye odds 98%, so about never). Regular-season points are shown but don't rank.
- **Tested first:** passed its pre-registered held-out check (MODEL_CARD 2027-01-01).

## Jan 1: healed IR players (ADR-080, #281, merged)

- **Fixed:** Today and the Matchup no longer take a healed player off IR onto a full roster. The Matchup's days ahead drop the cut player instead of benching him, and the IL plan note names the cut.
- **New:** the note compares cuts for Jack's team (starts, regular season, playoffs), with title odds from the worker once its next job has run.

## Jack's Dec 17 app notes: all merged Dec 17

| PR   | Branch                       | What                                                                                                                                                                                                                                                                                                                            |
| ---- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #272 | `trade-availability`         | **ADR-078.** Trade fill-ins skip players ruled out for long. Allowed: back within 14 days, not out for the season, no ramp, not 0 GP after 15+ team games. Rest-of-season value counts only games a player can play. Live check: 55 stored ideas added Lively ×38; the new rule makes 58 ideas, none adding a ruled-out player. |
| #278 | `ir-returns` (reopened #273) | **ADR-079.** An IR return moves a still-Out teammate to IR before cutting anyone (season value, sim, IL plan). The week projection plays only legal rosters: the Matchup no longer adds Duren as an extra player. The Matchup shows both teams' IL plans. Sim goldens re-recorded (every team moved ≤ 0.6 points).              |
| #274 | `draft-tab`                  | Hindsight: a player Jack drafted is available later only while ESPN's ADP had him going later (Tatum, ADP 8.35, no longer offered in round 5). Jack's picks highlighted. Filters without a reload.                                                                                                                              |
| #275 | `smooth-ui`                  | Filters keep the scroll position. Pull-to-refresh rebuilt iOS-style: the page follows the finger, an 8 s cap ends the endless spin. The Matchup dropdown animates.                                                                                                                                                              |
| #276 | `trim-text`                  | The Week chart's redundant aside is removed; method notes are behind ⓘ (`SectionTitle info`, `InfoNote`). Draft tab's notes: #279.                                                                                                                                                                                              |

## Model sessions (Dec 10 – Dec 17)

| PR         | What                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #245       | **ADR-076:** DARKO in the projection shown and used (Jack approved Dec 10).                                                                             |
| #247, #249 | Bench-minutes test. Passed 2019-25 (squared −1.67) and failed 1993-2003 (+0.01), so it doesn't ship. The era differs in rotations; this season decides. |
| #252       | Explorations: blowouts, own history, stat overlap, historical DNPs.                                                                                     |
| #258       | Shadow test 2: bench minutes, same group only, own history (migration 0042).                                                                            |
| #266       | Shadow test 2 fix (see above).                                                                                                                          |
| #268       | Explorations of the DARKO mix and of who doesn't play. Pre-registered tests 6 and 7 (below).                                                            |
| #269       | Return ramp fix; minutes trend check (see above).                                                                                                       |

**What the Dec 17 explorations found** (MODEL_CARD):

- **DARKO weight:** by squared error the best is about 0.40. The shipped 0.6 was chosen by absolute error (the nightly test predates Jack's Dec 10 measure). Out of sample, 0.4 and 0.6 can't be told apart.
- **Mixing helps:** the mix beats both sources alone, and ours alone already edges DARKO alone.
- **Less DARKO when the two disagree by 25%+** is the most promising adaptive rule.
- **Who doesn't play:** 9.5% of unflagged players sit, almost all coach's decisions, by role (47% under 10 minutes, under 1% at 25+). Recent DNPs predict it. A teammate out doesn't change it.

## Jack's decisions

- **Dec 10, model changes:** a change, either way, can be made mid-season, but only after Jack approves it with the evidence in front of him.
- **Dec 10, absences:** model who gains by role and minutes, not one boost for every teammate. Confirm it with data and tests.
- **Dec 10, measure:** squared error decides projection tests; absolute error is reported.
- **Dec 17, unavailable players:** trade fill-ins skip anyone ruled out for long, but a player out briefly is still considered, valued from his return. Rest-of-season value is availability-aware everywhere (ADR-078).
- **Dec 17, IR returns:** projections never hold an extra player. A still-Out teammate moves to IR first, else someone is cut (ADR-079).
- **Jan 1, IR cuts:** choose by the whole lineup (positions, schedule clashes), playoff weeks and title odds, not by points alone (ADR-080).
- **Dec 17, UI:** highlight Jack's draft rows; trim text and tuck explanations behind ⓘ.

## Waiting on Jack

0. **Test the Dec 17 changes on production:**
   - pull-to-refresh on a real phone;
   - the trimmed text (the list is in #276);
   - Trades (no ruled-out pickups once the stored ideas refresh) and the Matchup's IL plans.
1. **Minutes trend:** turn it on, or retire it? It has never applied and shows no gain this season. Recommendation: retire it, which matches production.
2. **DARKO weight:** keep 0.6 until test 6 decides (recommended), or switch the nightly choice to squared error now (about 0.4).
3. **Plans:** Vercel Pro's $20 for Dec 10 – Jan 9 was charged after the switch to Hobby (invoice JAZ1COAX-0004); Jack asks Vercel Billing for a refund. Neon Launch → Free a few days later, outside game time.

## Next tasks

- **Cut title odds (#281):** check that the IL plan note shows them once an IR player can play (they run only then; Tatum is next).
- **The double-count rule elsewhere:** test the same week weights for waiver pickups and for IL-return cuts, each pre-registered, before changing either.

0. **Dec 18 morning:** confirm the nightly stored `played` (the context step), that Duren's card shows his ramp, and that the Dec 17 pregame snapshot logged `bench_fppg` / `own_fppg`.
1. **Jan 15, 2027 (after games on Jan 14):**
   - the context model's forward check;
   - shadow test 1, look 1;
   - shadow test 2, look 1;
   - tests 6 and 7, look 1.
   - Build their scripts before then, with counts checked first.
2. **After Apr 20, 2027:**
   - second looks;
   - teammate returns test 3 part 2;
   - test 4's forward check.
3. **Toward our own model competitive with DARKO** (Jack's long-term goal):
   - **Where DARKO beats us:** our higher projections.
   - **Idea:** a recency-weighted rate and a minutes projection (DNP risk, absences, rotation) from the recorded box scores, tested on the historical seasons first.
4. **Grading gap:** the accuracy numbers grade games played only; players who sit are never graded. Test 7 covers part of it.
5. **Injury inputs (another session):**
   - 5b shipped (ADR-077), working from Dec 18;
   - 5a Part L and 5c failed.
   - Possible next: 2021-23 official reports for the personal group.
6. **Speed:** after a week of device data, compare the home-screen app with Speed Insights. Then shrink the largest pages' HTML (Moves 342 KB, Trends 266 KB, Free agents 197 KB).
7. **Still open:**
   - PR 7 (the worker writes Neon directly);
   - draft accuracy;
   - win-probability recalibration after week 13;
   - props coverage for free agents.

## Background

- **Nov 16:** the ± on Moves is simulation noise only (ADR-063).
- **Nov 10:** the Moves card's weekly win chance assumes both teams set their best lineup daily.
- **Scheduling** stays on cron-job.org.
- **Other sessions** work in their own worktrees. `tiered-jobs` holds a WIP migration `0034_sim_jobs_tiers.sql`, which must be renumbered past 0042 before it merges.
- **`wip-test-5d`** (local branch, main checkout): another session's test-5d WIP commit from Dec 17, kept when the IR PR was merged. It was never pushed.

## Renewals

- `GITHUB_DISPATCH_TOKEN` expires **Nov 1, 2027**.
