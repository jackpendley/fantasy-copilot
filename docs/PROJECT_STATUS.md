# Project status (2026-12-10)

## Where things stand

**Live** at **https://fantasycopilot.vercel.app** (Vercel Pro until Jack downgrades to Hobby, audited safe Dec 10; Neon Launch, Free planned). Production runs main.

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

- **Plans (Dec 10):** Vercel Pro → Hobby today (the Dec 10 – Jan 10 cycle wasn't invoiced yet; cancel if the dialog asks to move or delete the database). Neon Launch → Free a few days later, outside game time.
- **Phone data:** use the home-screen app as usual; Settings → Performance now shows its page speed apart.

0. **Injury tests (Dec 11):**
   - **Run Part L of test 5a.** It reads the database, prints aggregates only and is read-only. Put `DATABASE_URL` in `apps/web/.env.local`, then:
     `cd apps/web && LIVE=1 node --env-file=.env.local --conditions=react-server --import tsx scripts/backtest-absence-length.ts`
   - **Approve shipping 5b** (passed; MODEL_CARD).
   - Jack wants the app, not a manual flag, to conclude long absences. ADR-075's flag stays only as an override.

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

0. **Injury inputs (pre-registered #248; results in MODEL_CARD; harnesses in #250).**
   - **5a, Part H: passes.** The official report's reason with games already missed beats games-missed alone on 2025-26 (squared −0.78, absolute −0.20; both intervals below 0). The model is frozen in `lib/nba/models/absence-length.json`.
   - **5a, Part L:** against ESPN's dates on the 2026-27 log. It decides shipping. Waiting on Jack's run (see above); its code path was checked on a local synthetic database.
   - **5b: passes.** Today's projection × f for the first games back after missing 15+ (f fit 2003-17: 0.633, 0.864, 0.947). On 2018-26: squared −6.69, absolute −0.54. Regulars: 22.7 actual vs 25.1 projected.
   - **Ship 5b after approval:**
     - refit f on all seasons;
     - apply it to a player's first 10 games back in the week projection, `teamValue`, the simulator and the card. Each place counts games since the return.
   - **Still to do:**
     - 5b's comparison with ESPN's preseason projection, where `projection_snapshots` saved one (needs the database);
     - a longer-horizon question: 5a's model covers the next 10 games. Concluding "out for the season" (Porzingis) needs evidence over the rest of the season: how often a player out 30+ games for personal reasons returns at all. Pre-register it first.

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
