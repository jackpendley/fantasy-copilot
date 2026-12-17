# Project status (2026-12-10)

## Where things stand

**Live** at **https://fantasycopilot.vercel.app** (Vercel Hobby since Dec 10, audited after the switch: COMPUTE §16; Neon Launch, Free planned). Production runs main.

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

## Moves fixes (Jack's session, Dec 7–10)

Jack saw add suggestions for players who won't play: Butler, Jalen Williams and Mark Williams (out for the season), Porzingis (stepped away; ESPN says Jan 2) and Pippen Jr. Plan: `~/.claude/plans/pasted-content-id-b5e2-i-m-considering-quiet-torvalds.md`.

| PR   | What                                                                                                                                                                                                                          |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #235 | **ADR-072:** the quick estimate's "rest of season" comes from the season value alone. Subtracting the week projection's points gave "drop Green, add anyone" about +48 phantom points whenever an IR return fell in the week. |
| #238 | **ADR-073:** Never drop covers the cut an IR return makes (Moves had said "you'd drop Wilson"), on Jack's roster only.                                                                                                        |
| #240 | **ADR-074:** Best Moves keeps an add only when the deep check backs a drop (≥ 80% title chance, or wins clearly up with title ≥ 50%). The rest fold into "Checked: no clear gain".                                            |
| #243 | **ADR-075:** "Treat as out for the season" on a ruled-out player's card (migration 0038). Labeled "(your call)". ESPN's fields and the status log are untouched.                                                              |

**Checked on production (Dec 10):**

- Best Moves shows Nembhard and Gillespie, with Ighodaro folded (34%).
- None of the five players above appears.
- No card cuts a protected player.
- Duren's estimate slid again, to Dec 16.

## Speed work (Dec 10, docs/COMPUTE.md §16)

Jack asked for the plan audit, a baseline and the improvements, merging the clear ones.

| PR               | What                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| #231, #254       | Page-speed reports kept by the browser until stored (none lost), with their device (home-screen app, phone browser, desktop) |
| #230             | Season value 2× faster, same numbers (Moves, trade search)                                                                   |
| #246             | Bug: Moves' roster fit undercounted open days when an IR return forces a cut                                                 |
| #232, #233, #234 | League, Matchup and player card reads run together                                                                           |
| #237             | Chart library only where charts are                                                                                          |
| #241             | Model page 20× faster cold; index for the nightly DARKO check                                                                |

**Production (desktop, warm):** Moves 3.0 → ~1.9 s, Matchup 1.1 → ~0.4 s, Free agents 0.94 → 0.29 s, Model up to 1.9 → ~0.35 s.

## Jack's decisions (Dec 10)

- **Model changes:** a change, either way, can be made mid-season, but only after Jack approves it with the evidence in front of him. This replaces the Nov 17 "nothing pulled mid-season" rule.
- **Main goal for absences:** model who gains by role and minutes, not one boost for every teammate. Confirm it with data and tests.

## Waiting on Jack

- **Plans:** Vercel is on Hobby since Dec 10, but Pro's $20 for Dec 10 – Jan 9 was still charged (invoice JAZ1COAX-0004, paid Dec 11; COMPUTE §16). Vercel approved a $20 refund on Dec 17, returned to the card within 5–10 working days. Neon Launch → Free a few days later, outside game time.
- **Phone data:** use the home-screen app as usual; Settings → Performance now shows its page speed apart.

0. **Injury tests:** all done (see Next tasks 0). Porzingis is marked out for the season as Jack's call (set Dec 11 on his card, at Jack's request). It ends when ESPN lists him able to play.
1. **DARKO in the blend:**
   - Its test still passes: weight 0.6, 9.42 vs 9.55 on 2,545 games.
   - Wiring it in means the shown and used projection becomes 0.4 × ours + 0.6 × DARKO wherever DARKO projects the player.
2. **The error measure for the next absence test:**
   - squared error (the mean, which is what lineup and trade decisions add up);
   - absolute error (the median, what we've used);
   - or both.
   - The Dec 10 exploration shows the bench-minutes term helps the first and slightly hurts the second.

## Next tasks

- **Speed (after a week of device data):** compare the home-screen app's LCP and INP with Speed Insights; then shrink the largest pages' HTML (Moves 342 KB, Trends 266 KB, Free agents 197 KB), the main cost left on a phone. A small one: the player page repaints its injury note after it becomes interactive (it was so before Dec 10 too).

0. **Injury inputs: done Dec 11.** Each was pre-registered (#248, #256) and evaluated once; results are in MODEL_CARD.
   - **5b passed and shipped (ADR-077, #261):** a player's first 10 games after missing 15+ are projected at 0.689 (games 1–2), 0.909 (3–5) and 0.976 (6–10), through `factorOn`. Live: Duren's card shows ×0.69.
     - **Open question:** the DARKO share of the blend (ADR-076) isn't ramped. Not tested; leave unless a test says otherwise.
   - **5a:**
     - Part H passed: the official reason adds information beyond games missed.
     - Part L failed: ESPN's return dates beat the historical model on 2026-27 (run 1 was invalid, from a harness bug; run 2 decides). `absenceOf` is unchanged.
     - Part L runs in production via `GET /api/model/absence-length`, because the dev machine has no `DATABASE_URL`.
   - **5c failed:** the app doesn't conclude "out for the season" by itself. Personal absences were too few and too variable (2025-26's ran much longer than 2023-25's).
     - Season-out calls were 91% precise, but nearly all were major injuries.
     - Jack's call (ADR-075) remains.
   - **Possible next:** fetch 2021-22 and 2022-23 official reports to size the personal group, then a new pre-registration.
   - **Not run:** 5b's comparison with ESPN's preseason projection (`projection_snapshots`). It could run through the same production-endpoint route.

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
