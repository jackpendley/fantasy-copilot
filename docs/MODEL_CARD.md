# Model card: per-game fantasy-point projection

The number behind daily lineups, the week projection, waivers and trades
(`apps/web/lib/nba/projection.ts`). It starts from ESPN's league-scored preseason projection and
blends in this season's results.

**Rule (CLAUDE.md):** a change ships only after it beats the current model and a simple baseline
on a pre-registered, walk-forward test.

## Backtest setup (`apps/web/scripts/backtest-projection.ts`)

- **Players:** everyone rostered in the league on Oct 20, 2026, plus the top 250 free agents. Players need 20+ games in both the prior season and the test season.
- **Point-in-time:** each game is predicted only from what was known before tip:
  - the player's previous-season per-game average (the prior);
  - his earlier games this season.
  - ESPN's past-season projections are not used, because ESPN may have revised them during the season.
- **Scoring:** this league's current scoring settings applied to ESPN box scores.
- **Metric:** mean absolute error (MAE) per game played. Each variant is compared on the same games, with a 95% interval across players.

## Exploration: 2025-26 (prior 2024-25), 283 players, 17,608 games

Several variants were tried on this season, so it is **not** a clean test.

| Predictor                                            |   MAE | vs current (95% CI)     |
| ---------------------------------------------------- | ----: | ----------------------- |
| 10-game blend + minutes trend                        | 10.20 | −0.114 [−0.139, −0.088] |
| **15-game blend + minutes trend (registered below)** | 10.23 | −0.087 [−0.109, −0.065] |
| Recency-weighted blend (k=10, half-life 15)          | 10.25 | −0.067 [−0.087, −0.047] |
| **15-game blend (current)**                          | 10.31 | baseline                |
| Season-to-date only                                  | 10.41 | +0.101 [0.046, 0.155]   |
| Prior only (last season's average)                   | 10.91 | +0.607 [0.485, 0.728]   |

**Reading:**

- Single games are noisy: every reasonable predictor misses by about 10 fantasy points.
- The current blend already beats both simple baselines.
- Recent minutes carry a small but consistent signal.

## Pre-registration (2026-10-20, written before the held-out test was run)

- **Candidate:** the current blend (`PRIOR_GAMES` = 15) × minutes trend.
  - Trend = 1 + 0.5 × (clip(last-5-game minutes ÷ season minutes, 0.6, 1.4) − 1).
  - Applied once a player has 8+ games.
  - The prior stays at 15 games: the live prior is ESPN's projection, probably stronger than a last-season average, so the shorter prior that won in exploration isn't justified.
- **Held-out test:** 2024-25 (prior 2023-24), same setup.
- **Ships if** its per-player mean error difference vs the current blend has a 95% interval entirely below 0.

## Held-out result: 2024-25 (prior 2023-24), 255 players, 15,800 games

| Predictor                                      |       MAE | vs current (95% CI)         |
| ---------------------------------------------- | --------: | --------------------------- |
| **15-game blend + minutes trend (registered)** | **10.53** | **−0.052 [−0.077, −0.027]** |
| 15-game blend (current)                        |     10.58 | baseline                    |
| Season-to-date only                            |     10.72 | +0.137 [0.086, 0.189]       |
| Prior only (previous season's average)         |     10.95 | +0.361 [0.270, 0.453]       |

**Decision (2026-10-20): ships.**

- The interval is entirely below 0, so it beats the current model. It also beats both simple baselines.
- Effect: about 0.5% lower error per game.
- It mainly helps when a player's role changes, which shows in his minutes before his season average catches up.
- Code: `minutesTrend` in `projection.ts`. It uses only games before the as-of day, so pregame projections stay fixed.

**Caveat:** in production, "season minutes" come from the per-game entries ESPN sends with each player. If ESPN only sends recent games, the trend compares the last 5 games with that window, not the whole season. Check once players have 15+ games.

## Next candidates (not shipped)

- **Availability model:** who plays at all.
  - Probably the bigger lever: a missed game costs a full projection, while per-game error is about 10 points.
  - Ingredients: ESPN injury notes, NBA.com inactive lists, back-to-back rest.
  - Needs `status_events` history: logging started in Phase 2b.
- **DARKO** (darko.app, free daily player ratings, CSV download, no stated terms):
  - Can't be backtested historically, because only today's snapshot is published.
  - Plan: with Jack's OK, and after confirming reuse is allowed, save one snapshot a day, then test after 3–4 weeks of games.
- **NBA.com stats** (`nba_api`): usage rate and minutes. Blocks cloud IPs, so it would run locally or in GitHub Actions.
- **Paid, only with Jack's approval:**
  - balldontlie ALL-STAR $9.99/mo (game stats, injuries) and GOAT $39.99/mo (lineups, advanced stats, player props);
  - betting-line player props, the strongest single-game signal.

## Game environment from Vegas lines

### Exploration: 2025-26 (284 players, 17,669 games, written 2026-10-21)

- **Idea:** scale each game's projection by his team's implied points from the closing line, relative to the league average: (team ÷ league)^β.
  - Team total = (total − home spread) ÷ 2 for the home team, (total + spread) ÷ 2 for the visitors.
  - League average = the mean implied team total over the earlier days of that season. There's no adjustment until 40 team-games have lines.
  - Lines come from ESPN's odds endpoint per game (closing, pregame). 1,237 of 1,241 games have one.
- **Baseline:** the current model (15-game blend + minutes trend).

| β on top of the current model |   MAE | vs current (95% CI)     |
| ----------------------------- | ----: | ----------------------- |
| 0.75                          | 10.19 | −0.022 [−0.035, −0.008] |
| 1                             | 10.19 | −0.021 [−0.038, −0.003] |
| 0.5                           | 10.19 | −0.018 [−0.028, −0.009] |
| 0.25                          | 10.20 | −0.011 [−0.016, −0.006] |
| 1.5                           | 10.20 | −0.006 [−0.032, 0.020]  |
| current model                 | 10.21 | baseline                |

### Pre-registration (2026-10-21, before the held-out run)

- **Candidate:** current model × (team implied total ÷ league average)^0.75.
- **Held-out test:** 2024-25 (prior 2023-24), same setup.
  - 2024-25 was already the held-out season for the minutes trend. This is a separate hypothesis, but it's the second test on that season. So the bar stays the same: the interval must be entirely below 0.
- **Ships if** its per-player mean error difference vs the current model has a 95% interval entirely below 0. Then it applies to daily and weekly projections for games with a posted line.

### Held-out result: 2024-25 (256 players, 15,859 games, 1,239 of 1,240 games with lines)

| Predictor                                     |       MAE | vs current (95% CI)         |
| --------------------------------------------- | --------: | --------------------------- |
| **current model + game environment (β 0.75)** | **10.49** | **−0.028 [−0.047, −0.008]** |
| current model (15-game blend + minutes trend) |     10.52 | baseline                    |
| Season-to-date only                           |     10.71 | +0.191 [0.136, 0.245]       |
| Prior only (previous season's average)        |     10.94 | +0.411 [0.315, 0.508]       |

**Decision (2026-10-21): ships.**

- The interval is entirely below 0. The effect is small, about 0.3% lower error per game.
- **In production:** daily lineups and today's part of the week projection use the posted line from ESPN's scoreboard. Days without a line yet are unchanged.
- **League average:** fixed at 115.3, 2025-26's average implied team total; 2024-25's was 113.3. A fixed value scales every game alike, so start/sit choices and head-to-head odds barely depend on it. Replace it with this season's collected average (`game_lines`) once there are a few weeks of lines.

## Pre-registration: sportsbook props (2026-10-21, before any data)

- **Data:** for every player with DraftKings props, the `pregame` snapshot (22:00Z cron) stores two projections in `pregame_projections`:
  - our projection: current model + game environment, before play probability;
  - the props-implied one (`lib/nba/vegas.ts`).
- **Scoring:** the next morning's job stores box scores in `game_results`, scored with league settings including bonuses. Only games the player actually played count.
- **When:** first evaluation once there are ≥7 game days and ≥800 player-games (`GET /api/model/props`, `lib/nba/props-eval.ts`).
- **Walk-forward:**
  - choose the blend weight w (0, 0.1, …, 1) on the first half of the game days by MAE;
  - judge (1 − w)·ours + w·Vegas on the second half.
- **Ships if** w > 0 and the blend's per-player mean error difference vs our model has a 95% interval entirely below 0.
  - Then today's lineups, live projections and this week's odds use the blend for players with props.
  - The weight is refit as data grows, re-checked on the most recent half each time.

## Fallback fix: players without an ESPN projection (2026-10-27)

- **Problem:** ESPN doesn't project some players (deep free agents, late signings). Before, they were projected at their raw season average, so after one game Mo Bamba was "38.5 FP/G".
- **Fix:** they now blend toward 15 FP/G with the same 15-game prior weight as everyone else. 15 FP/G is the median ESPN projection among the 180 projected free agents on Oct 27.
- **Scope:** this is a fallback, not a model change. It only affects players with no ESPN projection, which the walk-forward backtest (built on rostered players' priors) doesn't cover. Revisit if logged accuracy (PR 5) shows a bias for these players.

## Weekly win probability

### Pre-registration (2026-10-27, before any fitting)

- **Problem:** `winProbability` uses a margin spread of 0.14 × points still to come for each side. That shrinks linearly as the week runs out, but random game-to-game noise shrinks only with the square root of the games left. Week 1 showed 99% with four days left and 100% before Sunday's games.
- **Data:** this league's 2025-26 regular season (ESPN, same league id): per-day points for both teams in every matchup.
  - At the start of each day: margin so far, expected points still to come for each team, and the final margin.
  - Expected points still to come = the team's points per NBA game on the slate in earlier weeks × NBA games left that week (point in time; week 1 skipped).
- **Candidate:** variance of the rest-of-week margin = a·(E₁ + E₂) + b·(E₁² + E₂²), where E is each team's expected points still to come.
  - The first term is game-to-game noise; the second is shared surprises like injuries, rest and lineup misses.
  - a and b are fitted by maximum likelihood on weeks 2–10.
- **Test:** weeks 11–19, every matchup-day.
  - Brier score of P(win) for the candidate vs the current model, plus a reliability table.
  - The same comparison restricted to the last two days of a week.
- **Ships if** the candidate's Brier score is lower on weeks 11–19. Separately, the app never shows 100% or 0% until no games are left.

### Result (2026-10-27): the candidate did not ship

Fitted on weeks 2–10: a = 19, b = 0.012. Tested on weeks 11–19 (420 matchup-days):

| Model                        | Brier (test) | Brier, last 2 days |
| ---------------------------- | -----------: | -----------------: |
| **current (0.14 × to come)** |   **0.0778** |         **0.0461** |
| candidate (a·E + b·E²)       |       0.0831 |             0.0490 |

Reliability on the test weeks, P(home wins) bucket → actual:

| Predicted | current: n, actual | candidate: n, actual |
| --------- | -----------------: | -------------------: |
| 0–5%      |            125, 0% |              101, 0% |
| 5–20%     |             34, 0% |               45, 0% |
| 20–40%    |            30, 23% |              38, 16% |
| 40–60%    |            33, 64% |              46, 57% |
| 60–80%    |            47, 77% |              51, 82% |
| 80–95%    |            23, 87% |              56, 89% |
| 95–100%   |           128, 93% |              83, 95% |

**Reading:**

- The current model is mildly overconfident at the top: "95–100%" won 93% of the time.
- The candidate overcorrects. Its stand-in for points still to come (a team's points per NBA game × games left) is noisier than the app's lineup projection, and the fit absorbed that noise as extra variance.
- The rule said ship only on a lower Brier score, so it doesn't ship.
- What did change: the app never shows 100% or 0% while points are still to come (">99%" / "<1%"), and every matchup's state is now logged each morning with the app's own projections (`matchup_states`, migration 0008).
- The league's earlier seasons aren't accessible (ESPN 401), so a fresh test has to come from this season.

### Pre-registration 2 (2026-10-27): recalibrate on this season's logged states

- **Data:** `matchup_states` (every matchup, each morning, with the app's own remaining projections and P(win)); finals from ESPN.
- **Candidates**, fitted on weeks 2–7:
  - (A) logistic recalibration of the current probability: σ(α + β·logit p);
  - (B) the variance form a·E + b·E², refit on these states.
- **Test:** weeks 8–13.
- **Ships:** whichever candidate has the lower Brier score than the current model on the test weeks (if both, the lower). Report its reliability table.

### Pre-registration 3 (2026-11-01): candidate C, each remaining start's own spread

- **Problem:** on Nov 1 (the last day of week 2) Jack led by 72.5 with 78 points to come against 111: a projected margin of +39.5 with 3 starters against 5. The current model's spread is 0.14 × points to come per side (±19), so it showed 98%. One game swings far more than 14%.
- **Exploration** (2024-25 and 2025-26 player game logs, 29,700 games at a projection of 10+; no matchup results used): a player's fantasy points around his previous-20-game average have an SD of 11.5 at a 10–12.5 average, 13.2 at 20–22.5, 15.4 at 30–32.5 and about 20 at 45+. A weighted line: **SD = 8.8 + 0.22 × projection** (`scripts/fit-start-sd.ts`).
  - For Nov 1 that gives ±40 for the margin and about 84%, not 98%.
- **Candidate C** (no parameter fitted on matchups):
  - each side's variance still to come = Σ over its projected starts of (8.8 + 0.22 × the start's projection)²;
  - today's starters come from the day board; a game in progress counts its variance × the share of the game left;
  - P(home wins) = Φ((margin so far + home to come − away to come) ÷ √(home variance + away variance)), with the same points to come as the current model.
- **Logging:** `matchup_states.home_start_var` / `away_start_var` (migration 0015), each morning from Nov 2, beside the current model's `p_home`.
- **Test:** every logged matchup-morning of weeks 3–7 (Nov 2 – Dec 6); finals from ESPN. Evaluated **once**, after week 7's finals.
- **Ships if** candidate C's Brier score is lower than the current model's on those rows. Also reported: Brier on the last two days of each week, and the reliability table.
- If C ships, Pre-registration 2 (weeks 8–13) compares its candidates against C instead of the 0.14 model.

### Pre-registration 3b (2026-11-01, before any matchup data is read): candidate C on 2025-26, rebuilt

The forward test above waits for this season's logs. Last season can be tested now: ESPN still serves this league's 2025-26 rosters for every day (lineup slots and each day's points), and projections can be rebuilt from game logs.

- **Data:** every regular-season matchup of 2025-26 (weeks 1–19), each morning of each matchup week. Weeks 11–19 were the test weeks of the first comparison (above); candidate C was never fitted or tried on them.
- **Rebuilt each morning, point in time, the same for both models:**
  - **margin so far:** the two teams' daily points before that day (ESPN);
  - **roster:** each team's roster that day (ESPN); IR-slot players don't play;
  - **projection:** a player's average league fantasy points over his last 20 games before that day (2025-26 games, filled with 2024-25 games while he has fewer than 20), scored with the league's 2025-26 settings;
  - **out:** a player whose team has played 2+ games since his last game is out for the rest of that week;
  - **points to come:** for each remaining day of the week, the best lineup (the app's optimizer, the league's slots) among his roster's players with a game; the sum of the starters' projections;
  - **candidate C's variance:** the same starters, Σ (a + b × projection)², with a and b refit by `scripts/fit-start-sd.ts` on **2024-25 game logs only**, so the test season's games don't shape it.
- **Models:** current, P = Φ(mean ÷ (0.14 × √(E_home² + E_away²))); candidate C, P = Φ(mean ÷ √(V_home + V_away)); mean = margin so far + E_home − E_away for both. Ties are dropped.
- **Gate:** C ships if its Brier score is lower **and** the 95% interval of the Brier difference (mean of per-matchup-week differences ± 1.96 SE, matchup-weeks as the unit) is entirely below 0.
- **Also reported:** Brier on the last two days of each week; the reliability table for both models.
- **If it passes:** the app's win chance uses candidate C (the line fitted on both seasons, as in the code). The weeks 3–7 forward test still runs, as a check. **If it fails:** nothing changes, and the forward test decides on Dec 6.
- **Script:** `scripts/backtest-win-prob.ts`.

### Result 3b (2026-11-01): candidate C does not pass on 2025-26

Per-start SD refit on 2024-25 only: 8.16 + 0.247 × projection (14,108 games). 2025-26: 139 days of rosters, 226 players, **834 matchup-mornings in 114 matchup-weeks**.

| Model                    |  Brier | Brier, last 2 days |
| ------------------------ | -----: | -----------------: |
| current (0.14 × to come) | 0.0872 |             0.0516 |
| candidate C              | 0.0865 |             0.0493 |

C − current, by matchup-week: **−0.0005 [−0.0028, +0.0017]**. The interval includes 0, so **C doesn't ship.**

Reliability, P(home wins) bucket → actual:

| Predicted | current: n, actual | candidate C: n, actual |
| --------- | -----------------: | ---------------------: |
| 0–5%      |            234, 0% |                259, 1% |
| 5–20%     |             84, 7% |                 72, 8% |
| 20–40%    |            49, 29% |                40, 43% |
| 40–60%    |            52, 58% |                45, 49% |
| 60–80%    |            81, 79% |                63, 84% |
| 80–95%    |            98, 84% |                86, 81% |
| 95–100%   |           236, 94% |               269, 92% |

**Reading:**

- C is a little better, mostly on the last two days (0.0493 vs 0.0516), but too little to tell apart from noise over 114 matchup-weeks.
- Both models are overconfident at the top: "95–100%" won 92–94% of the time. A leader the app shows at 95%+ has lost about 1 time in 15.
- C doesn't fix that. Per-start noise alone misses the shared surprises (late scratches, a manager's lineup misses), so C is too narrow early in a week, even as it widens the last days.
- The weeks 3–7 forward test (Pre-registration 3) still runs and decides on Dec 6; Pre-registration 2 (weeks 8–13) still includes the variance form a·E + b·E², which has a shared term.

## Teammate role boost (2026-10-27): no gain, not shipped

- **Hypothesis:** when regular teammates sit, the remaining players get more minutes and shots. The minutes trend only catches that after a few games.
- **Feature, point in time:** minutes vacated by absent regulars. A regular averaged 20+ minutes over his last 10 games, the last of them for this team within 10 days; he's absent when he has no entry in his team's game.
  - In the backtest that's who didn't play; in production it would be the injury report. Inactive lists are out about an hour before tip.
- **Model:** current × (1 + k × vacated ÷ 240), optionally scaled by his own minutes, or counting only absent teammates who share a position.
- **Exploration, 2025-26** (271 players, 16,756 games), vs the current model (blend + minutes trend + game environment):

| Variant                     | k = 0.25               | k = 0.5                | k = 1                 |
| --------------------------- | ---------------------- | ---------------------- | --------------------- |
| any absent regular          | +0.005 [−0.006, 0.017] | +0.045 [0.020, 0.070]  | +0.220 [0.165, 0.274] |
| … scaled by his minutes     | +0.008 [−0.003, 0.019] | +0.046 [0.022, 0.069]  | +0.206 [0.152, 0.261] |
| same-position absences only | −0.003 [−0.009, 0.004] | +0.002 [−0.010, 0.014] | +0.038 [0.012, 0.063] |

**Reading:**

- No variant beats the current model even on the season it was explored on, so there's nothing to pre-register for a held-out test. **Not shipped.**
- Role changes still reach the projection through the blend toward this season's games and the minutes trend (both tested).
- **Possible later:** a minutes-share model by position once the injury-report history (`status_events`, with return dates since Oct 27) covers enough games to know absences before tip.

## Season simulator: IR-return roster bug (fixed 2026-10-29)

When a player came back from the IR slot, the simulator dropped the player picked at season start as his fill-in. If streaming had already dropped that player, nobody was cut and the roster grew by one for the rest of the simulated season.

- **Size of the bug:** with real league inputs on Oct 29, 61% of simulated team-seasons ended over the 13-man limit (14–19 players).
- **Who it favored:** teams with an injured, low-value player, who is usually the first streamed away.
- **Fix:** the fill-in goes if he's still on the roster, otherwise the roster's lowest-projected player. A test checks that no simulated roster ever exceeds the league limit. It fails on the old code.

It showed up in a real decision. Jack dropped the injured Egor Demin (out until Nov 7) for Collin Gillespie, and the Outlook's odds fell.

Same draws, 2,000 seasons, two seeds:

|                                   | Title        | #1 seed  | Playoffs | Expected wins |
| --------------------------------- | ------------ | -------- | -------- | ------------- |
| Before the fix: Demin → Gillespie | −3.5 pts     | −4.4 pts | −3.5 pts | −0.44         |
| After the fix: Demin → Gillespie  | −0.5 (noise) | +1.0     | +0.4     | +0.05         |

The move was about neutral, not harmful. The Waivers page had said +0.31 wins: Waivers values a roster as fixed, while the simulator also lets the team stream that spot. Making recommendations agree with the simulator is the next change (ADR-033).

## Pre-registration: minutes-aware early-season projection (2026-10-29, before any run)

**Question:** do hot starts deserve more weight? Jack noticed guards starting well, such as Ja'Kobe Walter: 27.1 FP/G over 4 games, projected 16.5 by the current 15-game blend.

**Hypothesis:** breakouts are mostly minutes. Fantasy points per minute are stable, so a role change should move the projection faster than a scoring streak.

**Candidate "minutes × rate":**

- **Minutes:** his prior-season minutes blended with this season's at `kMin` prior games.
- **Rate:** fantasy points per minute: prior-season rate blended with this season's at `kRate` prior minutes-equivalent games.
- **Prediction:** minutes × rate, then the shipped minutes trend and game environment.

**Procedure:**

- Grid `kMin` ∈ {2, 4, 8} × `kRate` ∈ {15, 30}, explored on 2025-26 (prior 2024-25). The best by overall MAE is chosen there.
- That one candidate is then run once on held-out 2024-25 (prior 2023-24) against the current model.

**Ships if** its per-player mean error difference vs the current model has a 95% CI entirely below 0 on the held-out season. It is also reported for games 1–20, where it should help most.

### Result (2026-10-29): passed, shipped

The pre-registration above was committed (3b6b805) before either run.

**Exploration, 2025-26** (270 players, 16,652 games): the error difference vs the current model, mean per player with 95% CI.

| kMin \ kRate | 15                          | 30                      |
| ------------ | --------------------------- | ----------------------- |
| 2            | **−0.072 [−0.103, −0.041]** | −0.058 [−0.090, −0.026] |
| 4            | −0.062                      | −0.046                  |
| 8            | −0.038                      | −0.021                  |

kMin 2, kRate 15 was chosen.

**Held out, 2024-25** (242 players, 14,951 games), chosen candidate only:

| Predictor                                      |   MAE | Games 1–20 | Games 21+ | vs current (95% CI, by player) |
| ---------------------------------------------- | ----: | ---------: | --------: | ------------------------------ |
| minutes × rate (kMin 2, kRate 15)              | 10.49 |      10.15 |     10.65 | −0.038 [−0.065, −0.010]        |
| current model (blend 15 + trend + environment) | 10.51 |      10.22 |     10.66 | baseline                       |

The CI is entirely below 0, so it ships. In production the prior is ESPN's preseason projection: its minutes and its points per minute. Players without minutes data fall back to the old blend.

**Early-season examples, Oct 29:**

- Christian Braun: 35.8 minutes against 27.5 projected, 18.0 → 20.5.
- Jalen Suggs: 33.3 against 26.3, 20.6 → 23.2.
- Scotty Pippen Jr.: 16.8 against 25.1, 20.4 → 16.8.

**Not covered yet:** players ESPN didn't project, such as Pelle Larsson (30.8 minutes, 21.5 FP/G). They keep the 15 FP/G prior blend. A minutes-aware prior for them is the next candidate.

## Pre-registration: teammate absences and opponent defense (2026-10-29, before any run)

The baseline is the shipped model: minutes × rate, minutes trend, game environment. The harness is the same walk-forward backtest, with the same pool and prior seasons.

**A. Teammate absences as minutes.** The blanket points boost failed (ADR-031). This candidate moves minutes only: expected minutes += kSame × minutes usually played by absent same-position regulars, plus kOther × minutes of other absent regulars, capped at 40. His per-minute rate is unchanged. Absences are point in time: a regular (20+ minutes over his last 10 games, for this team within 10 days) who didn't play.

- Grid: kSame ∈ {0.1, 0.2, 0.3} × kOther ∈ {0, 0.05}.

**B. Opponent defense against each position.** For each opponent and each player's first listed position: actual fantasy points over our baseline projection, summed over the opponent's earlier games only (point in time). The factor is f = (n·r + k) / (n + k), where n is the number of player-games so far and r is that ratio. Prediction × f.

- Grid: k ∈ {100, 200, 400}.

**Procedure:** each family's best setting by overall MAE on 2025-26 (prior 2024-25) is then judged once on held-out 2024-25 (prior 2023-24). A family ships only if its per-player error difference against the shipped model has a 95% CI entirely below 0 there.

Vegas player props already price tonight's absences, so A matters most for the days ahead (Matchup, Waivers, Outlook). Vegas totals already price overall defense, so B tests only the positional part on top.

### Results (2026-10-29)

**A. Teammate absences as minutes: failed at exploration (2025-26).** Every setting was worse than the shipped model, so per the rule it was not run on the held-out season.

| Setting             | vs shipped (95% CI, by player) |
| ------------------- | ------------------------------ |
| kSame 0.1, kOther 0 | +0.025 [+0.003, +0.048]        |
| kSame 0.2, kOther 0 | +0.148 [+0.103, +0.193]        |
| kSame 0.3, kOther 0 | +0.316 [+0.252, +0.380]        |

The kOther 0.05 settings were worse again. This is the second form of the idea to fail (after ADR-031). Two reasons it may fail:

- The minutes model already moves minutes quickly once a role changes.
- Absences are inferred from the player pool (~380 players), so some are missed.

Sportsbook props price tonight's absences directly once they're known, and the props blend is the route for that.

**B. Opponent defense by position: passed, shipped.**

- Exploration (2025-26): k 100 −0.009, **k 200 −0.010 [−0.017, −0.002]**, k 400 −0.007.
- Held out (2024-25), k 200: **−0.010 FP/game, 95% CI [−0.017, −0.002]**. MAE 10.48 → 10.47.

The gain is small and grows through the season as each opponent's sample grows; early on the factors sit near 1.

**In production:**

- **Nightly:** `lib/nba/defense.ts` rebuilds the table from every logged pregame projection and its result, with the factor itself divided back out (`pregame_projections.matchup_factor`, migration 0013), so it never feeds on its own output.
- **Where it applies:** today's and this week's projections (Today, Matchup, Waivers this week, logged projections, the player card, which names it). Not the rest-of-season values, where opponents average out.

## Pre-registration: three candidates (2026-10-29, before any run)

All three are judged against what ships today: minutes × rate (kMin 2, kRate 15), minutes trend, game environment and opponent defense by position (k 200). The walk-forward harness is `apps/web/scripts/backtest-projection.ts`. Each test reports per-player mean error differences with a 95% interval; a candidate **ships only if that interval is entirely below 0** on its judging data.

### C. A minutes-aware prior for players ESPN didn't project

**Today:** these players (Pelle Larsson-type) blend their season average toward a flat 15.0 FP/G at 15 prior games, ignoring minutes.

**Candidate:** minutes × rate with generic priors:

- prior minutes M0 = 22.8 (the median ESPN-projected minutes among the 178 projected free agents, Oct 29);
- prior rate R0 = 15.0 / 22.8 = 0.658 FP per minute, so a player with no games still projects to 15.0, as today;
- kMin 2, kRate ∈ {5, 15}.

The trend, environment and defense layers are applied to both, as in production.

**Pool:** players in the harness pool with fewer than 20 games in the prior season (no real prior: rookies and fringe players) and 20+ in the test season. Each is projected as if ESPN hadn't projected him.

**Procedure:** pick kRate on 2025-26 (prior 2024-25); judge that one setting once on held-out 2024-25. If the held-out pool has fewer than 30 players, the result is reported as inconclusive and nothing ships.

### D. DARKO in the blend (forward test on logged data)

DARKO can't be backtested: only today's projection is published. The daily snapshot (`projection_snapshots`, source `darko`) has been saved since the morning job started logging it.

**Data:**

- For each logged pregame projection with a result, DARKO's projection is its latest snapshot captured before tip and dated within 2 days of the game.
- That projection's per-game box score is scored with the league's settings.

**Protocol:** the same as the props test (`lib/nba/props-eval.ts`):

- the first evaluation runs once there are ≥7 game days and ≥800 player-games with both projections;
- the weight w ∈ {0, 0.1, …, 1} is chosen on the first half of the game days;
- (1 − w)·ours + w·DARKO is judged on the second half.

**Ships if** w > 0 and the interval is entirely below 0. It is evaluated nightly and shown on `/nba/model`. Passing it would then be wired into projections in its own PR.

**Wired in (2026-12-10, Jack approved, ADR-076):** the test passed (weight 0.6, held-out 9.42 vs ours 9.55, 2,545 games). The shown and used projection follows the nightly weight while the test passes, and returns to ours alone if it stops passing.

### E. Opponent defense per stat

**Today:** one factor per opponent and position scales the whole projection.

**Candidate:** one factor per opponent, position and counting stat (FGM, FGA, FTM, FTA, 3PM, REB, AST, STL, BLK, TO).

- His expected count of each stat is the baseline projection × his prior-season count per fantasy point (point in time).
- f = (n·r + k) / (n + k) from the opponent's earlier games against that position, where r = actual count ÷ expected count.
- The prediction adds, for each stat, (fantasy value of one unit) × expected count × (f − 1) to the baseline.
- The baseline here is minutes × rate + trend + environment, with no position factor.
- k ∈ {100, 200, 400}.

**Procedure:** pick k on 2025-26 against the shipped overall factor (k 200); judge that one k once on held-out 2024-25 against it.

### Results (2026-10-29)

The pre-registration above was committed (710e033) before any run. Exploration picked kRate 15 for C and k 200 for E (by overall MAE).

**C. Unprojected players' minutes: passed, shipped.**

| Season                 | Pool                        | Fallback MAE | Candidate MAE | vs fallback (95% CI, by player) |
| ---------------------- | --------------------------- | -----------: | ------------: | ------------------------------- |
| 2025-26 (exploration)  | 47 players, 2,781 games     |        9.470 |         9.066 | −0.536 [−0.779, −0.293]         |
| **2024-25 (held out)** | **52 players, 2,849 games** |    **9.459** |     **9.140** | **−0.463 [−0.689, −0.238]**     |

- The gain is large because the flat 15.0 FP/G pull ignores a young player's role.
- **In production:** ESPN gives season minutes for 52 of the 72 unprojected players with a season on Oct 29. They now get minutes × rate from the generic priors; the other 20 keep the flat blend.
- **Caveat:** the backtest pool (players without a real prior, mostly rookies) stands in for "ESPN didn't project him". Players who reach 20 games are survivors, but both predictors are judged on the same players.

**E. Opponent defense per stat: failed, not shipped.**

| Season                | k 200 vs shipped overall factor (95% CI) |
| --------------------- | ---------------------------------------- |
| 2025-26 (exploration) | +0.002 [−0.000, +0.005]                  |
| 2024-25 (held out)    | +0.004 [+0.002, +0.007]                  |

The per-stat version is slightly worse. Ten factors per opponent and position spread the same sample thin, and the overall factor already captures most of it.

**D. DARKO in the blend: collecting.**

- The nightly morning job now scores DARKO's snapshot for every logged game and runs the props test's rules on it (`model_settings` `darko_blend`).
- `/nba/model` shows DARKO's accuracy and the test's status.
- The first verdict comes once there are 7 game days and 800 games with both projections.

## Pre-registration: availability (2026-10-29, before any outcome was looked at)

**Question:** how likely is a listed player to play? Today the app takes ESPN's injury feed, which only says "Out" or "Day-To-Day", and plays a day-to-day player with probability 0.75 (`fantasy-core` `playProbability`). The finer priors in that table (probable 0.93, questionable 0.5, doubtful 0.12) are guesses and never see those statuses from ESPN.

**Data:** the NBA's official injury report, a PDF the league publishes through each game day (hourly at :30 until late 2025, every 15 minutes since) and archives. Each report prints its own publish time, so it is point in time. Parsed with `packages/nba-data/src/injury-report.ts`; the harness is `apps/web/scripts/backtest-availability.ts`.

- **Snapshots** for each game: **midday**, the latest report published at or before min(1 PM ET, tip − 3 h); **pre-tip**, the latest at or before tip − 1 h. Reports are searched up to 3 hours back from the cutoff; a game without one in that window has no row for that snapshot.
- **Rows:** every listed player (Available, Probable, Questionable, Doubtful, Out) in the projection harness's pool (today's rostered players and top free agents), matched by name and team, in regular-season games. Player-seasons with no logged games are left out, because a failed game-log fetch looks the same.
- **Label:** he played (minutes > 0 in that game, from his ESPN game log).
- **Point-in-time features:** games his team has played before this one that he missed in a row (team schedules come from the logged games of every pool player's opponents).

**Baselines:**

- **B0, today's app:** Out 0; Probable, Questionable and Doubtful 0.75 (ESPN shows them as day-to-day); Available 1.
- **B1, the status priors:** Probable 0.93, Questionable 0.5, Doubtful 0.12, Out 0, Available 1.

**Candidates** (each cell's play rate on the fit season, smoothed toward its parent with 10 pseudo-rows):

- **A1:** status × snapshot, smoothed toward B1.
- **A2:** A1 split by whether he played his team's previous game (no previous game counts as played), smoothed toward A1.
- **A3:** A1 split by games missed in a row (0, 1–2, 3+), smoothed toward A1.

**Procedure:**

- Walk forward: exploration fits on 2024-25 and scores 2025-26. It picks one of A1–A3 by mean Brier score.
- That one candidate is judged once on held-out 2024-25, fit on 2023-24.
- The metric is the per-player mean Brier difference with a 95% interval.
- **Ships only if** the held-out interval is entirely below 0 against **both** B0 and B1. If the held-out season has fewer than 2,000 non-Out rows, the result is inconclusive and nothing ships.

**If it ships:**

- The table is refit on 2025-26 with the same smoothing and hard-coded.
- The app reads the latest official report in the 5-minute job, logs it to `status_events` (source `nba_injury_report`), and uses the fitted chance for players it lists for that game.
- A report published 3+ hours before tip uses the midday table; a later one uses the pre-tip table.
- Players it doesn't list keep today's ESPN-based chance.
- The NBA.com inactive list stays final.
- Chances for days ahead (week projections) are unchanged; that's a separate candidate.

### Result (2026-10-30): failed, not shipped

The pre-registration above was committed before any outcome was looked at: the first commit of PR #44 (7060fc0 on the PR branch; the run happened after it). Later harness changes only fixed fetching: the hourly-to-quarter-hourly switch date, retrying network errors, and the All-Star break gap.

**Data:**

- The official reports came from the league's archive.
- Of 776–803 tip-time groups per season, 96–99% had a midday report and 99% a pre-tip report.
- About 55% of listed players are in the pool; the rest are mostly two-way and G League players.
- Reports switched from hourly to quarter-hourly on 2025-12-22.

Exploration (fit 2024-25, score 2025-26; 14,939 rows, 323 players) picked **A3** by mean Brier (0.0399; A2 0.0401, A1 0.0407).

| Held out: 2024-25, fit on 2023-24 (13,390 rows, 297 players) |      Brier | vs B0 (95% CI, by player)      | vs B1 (95% CI, by player)      |
| ------------------------------------------------------------ | ---------: | ------------------------------ | ------------------------------ |
| B0 today (ESPN day-to-day = 0.75)                            |     0.0768 |                                | +0.0249 [+0.0188, +0.0309]     |
| B1 status priors                                             |     0.0546 | −0.0249 [−0.0309, −0.0188]     |                                |
| **A3 (chosen)**                                              | **0.0546** | **−0.0251 [−0.0297, −0.0206]** | **−0.0003 [−0.0027, +0.0022]** |

A3 beats B0 but not B1, so it fails the gate.

**What the test found:**

- Almost all of the gain comes from the official report's finer statuses. Fitting the chances adds nothing measurable over the priors already in `fantasy-core`.
- On both seasons, players actually played at these rates (2024-25 / 2025-26):
  - questionable: 53–63%;
  - probable: 93–98%;
  - doubtful: 0–5%;
  - Available (listed, then cleared): 90–95%.
- Today the app treats every ESPN day-to-day player as 0.75 to play.

**Not shipped:** B1 on official statuses was not a pre-registered candidate, and both seasons have now been seen. It is tested forward instead (below).

## Pre-registration: official statuses, forward test (2026-10-30, before any data)

**Candidate:**

- For a player on the latest official report, his chance to play comes from his listed status, using the existing priors (probable 0.93, questionable 0.5, doubtful 0.12, out 0, available 1).
- Players not listed keep today's ESPN-based chance.

**Baseline:** today's app, ESPN's injury-feed status at the same moment (day-to-day 0.75, out 0, not listed 1).

**Data (logged from this PR's deploy on):**

- The 5-minute job reads each new official report from 9 AM ET on game days. It stores every status change for listed players it can match to an ESPN player (league rosters and ESPN's injury feed), along with the report's printed time.
- It also logs ESPN's injury feed for every listed player from 9 AM.

**Rows:**

- For each listed player and game, two snapshots: midday, the latest report at or before min(1 PM ET, tip − 3 h), and pre-tip, the latest at or before tip − 1 h.
- The baseline uses ESPN's latest status for that game day observed before the same cutoff. A row without an ESPN observation that day before the cutoff is left out.
- The label is whether he played (a box score line in `game_results`).

**Metric:** per-player mean Brier difference, candidate − baseline, with a 95% interval.

**Ships only if** the interval is entirely below 0. The first evaluation runs once there are ≥1,500 non-Out rows; one evaluation, no peeking before then.

**Note (2026-11-05, no rows evaluated yet):** to save Vercel CPU (docs/COMPUTE.md), Jack approved logging every 10 minutes before the game window opens (90 min before the first tip); it stays every 5 minutes in the window.

- **Official reports** come every 15 minutes, and each carries its printed time, so every report is still read and placed by that time.
- **The pre-tip cutoff** (tip − 1 h) is inside the window, so it's unchanged.
- **The only effect:** the midday cutoff's ESPN observation can be up to 10 minutes old instead of 5. This works slightly against the baseline, and is recorded here before any evaluation.

**Note (2026-11-06, no rows evaluated yet):** under the CPU saver (Nov 6 to Nov 22, docs/COMPUTE.md), logging runs every 30 minutes before the game window and every 10 minutes in it.

**Note (2026-11-09, no rows evaluated yet):** in minimal mode (Nov 9 to Nov 21) logging runs every 30 minutes throughout, and the saver's cadence then holds until Nov 29. Official reports come every 15 minutes, so a status may be logged up to ~30 minutes after it appeared.

- **In the window,** every 15-minute report is still read, and the pre-tip cutoff is unchanged.
- **Before the window,** about half the official reports are not read. The midday row then uses the latest report read before its cutoff (up to 30 minutes older), and ESPN's observation can be up to 30 minutes old. Both sides lose freshness. Rows from these days are kept and evaluated with the rest, as registered.

**Note (2026-11-16, no rows evaluated yet):** to let Neon sleep (docs/COMPUTE.md §10), the 5-minute job remembers per server instance which statuses it has stored and skips the query when nothing changed. Cadence and the rows logged are unchanged: a status that's new to the table is still inserted at the run that first sees it. (Saver and minimal mode ended Nov 10; the cadence is back to every 10 minutes before the window and every 5 in it.)

## Pre-registration: day-to-day players on later days (2026-11-02, before any run)

**Question:** how likely is a player listed day-to-day today to play his team's games on the next few days?

**Today's rule (week projections and the season simulation):**

- A day-to-day player (ESPN shows the official report's probable, questionable and doubtful all as day-to-day) plays with probability 0.75 today and tomorrow, then 1.
- Ruled-out players are unchanged by this test: they sit until ESPN's estimated return date, which historical reports don't carry.

**Data:**

- The NBA's official injury reports for 2023-24, 2024-25 and 2025-26 (cached by `scripts/backtest-availability.ts`).
- The harness is a new mode of that script (`DAYS_AHEAD=1`).

**Rows:**

- For each day D with games, the latest report published at or before 1 PM ET.
- Every listed player with status Probable, Questionable or Doubtful, matched to an ESPN player in the projection pool.
- One row per game his listed team plays on days D+1 to D+6.
- **Label:** he played (minutes > 0 in his ESPN game log).
- Player-seasons with no logged games are left out.

**Baseline B0 (today):** 0.75 for a game on D+1, 1 for later days.

**Candidate C1 (the only one):** the play rate by days ahead (1, 2, 3, 4–6) on the fit season, smoothed toward B0 with 10 pseudo-rows.

**Procedure:**

- **Exploration:** fit on 2023-24, score 2024-25 (reported, not a gate).
- **Held out, judged once:** fit on 2024-25, score 2025-26.
- **Metric:** per-player mean Brier difference (C1 − B0) with a 95% interval.
- **Ships only if** the held-out interval is entirely below 0, with at least 2,000 rows.

**If it ships:**

- `playChance` in `lib/nba/week.ts` uses the table refit on 2025-26 for day-to-day players on later days (today unchanged).
- The season simulator's injury chain is not changed by this test.

### Result (2026-11-02): passed, shipped

The pre-registration above was committed (6ce7d6b) before the harness existed. Exploration ran first, then the held-out season once.

**Exploration:** fit 2023-24 (4,406 rows), score 2024-25 (5,411 rows, 273 players). C1 − B0 = −0.0602 [−0.0729, −0.0475].

| Held out: 2025-26, fit on 2024-25 (4,946 rows, 297 players) |      Brier | vs B0 (95% CI, by player)      |
| ----------------------------------------------------------- | ---------: | ------------------------------ |
| B0 today (0.75 tomorrow, then 1)                            |     0.2662 |                                |
| **C1 play rate by days ahead**                              | **0.1992** | **−0.0564 [−0.0716, −0.0412]** |

| Days ahead |  Rows | Played (2025-26) |   B0 | C1 (fit on 2024-25) |
| ---------- | ----: | ---------------: | ---: | ------------------: |
| 1          |   391 |            0.586 | 0.75 |               0.627 |
| 2          | 1,142 |            0.722 | 1.00 |               0.704 |
| 3          |   842 |            0.702 | 1.00 |               0.727 |
| 4–6        | 2,571 |            0.750 | 1.00 |               0.725 |

**What it found:**

- A player listed probable, questionable or doubtful at 1 PM plays only about 59% of his team's games the next day, and about 70–75% over the following five days.
- The app assumed 75% tomorrow and 100% after that.
- Week projections and the Matchup win chance were too high for banged-up rosters.

**Shipped:** `playChance` (`lib/nba/week.ts`) uses the table refit on 2025-26:

- 1 day 0.59; 2 days 0.725; 3 days 0.705; 4–6 days 0.751;
- today unchanged; 7+ days counts as healthy (untested).

## Pre-registration: manager activity from lineups (2026-11-02, before any run)

**Question:** how should the season simulation estimate how often a manager sets a lineup (`act`)?

**Today:**

- `act` is ESPN's count of moves to an active slot ÷ (2.5 moves × days so far).
- It's blended with last season's count when the same ESPN owner returns (new owners start at 0.7, 21-day prior weight).
- A deep, healthy roster needs few moves and can look inactive.

**Target:** what `act` means in the simulator, the share of days a manager's lineup is set.

- A **set day** for a team: no bench player with a game that day sat while a starting slot he could fill was empty or held by a player without a game.
- The realized share of set days in a later window is the truth to predict.

**Data:**

- 2025-26 (this league): each team's roster and lineup slots on every day (cached by `scripts/backtest-win-prob.ts`, `data/local/winprob-2026/`).
- Games from the cached ESPN game logs (a player "had a game" if his team played).
- **Moves to active** are counted from day-to-day slot changes (bench or IR to a starting slot), as ESPN counts them.

**Predictions:** at the end of each regular-season week k = 2–18, for each team, predict its set-day share in weeks k+1 to k+3:

- **A (today):** the move-count formula on weeks 1..k (2.5 moves per active day, capped at 1). The prior is the neutral 0.7 with 21-day weight (last season's counts aren't in the cache).
- **B (candidate):** the set-day share in weeks 1..k, shrunk toward the league's share in weeks 1..k with 14 pseudo-days.
- **C (candidate):** everyone 1.0.

**Metric:** mean absolute error, clustered by team: each team's mean |error| over its k, then a mean ± 95% interval over the 12 teams of B − A and of C − A.

**Ships:**

- The better of B and C, only if its interval is entirely below 0 against A.
- If neither passes, `act` stays as it is.

**If B ships:**

- `act` comes from this season's set days (nightly, from ESPN's daily lineups), with the same shrinkage.
- Last season is no longer used.
- The Outlook's "Active" column shows it as "Lineups set".

### Result (2026-11-02): neither candidate passes; `act` unchanged

The pre-registration above was committed (6ce7d6b) before the harness existed (`scripts/backtest-activity.ts`, one run).

**Data:** 2025-26, 139 days of all 12 teams' lineups. Predictions were made at the end of weeks 2–18.

| Estimate of act                      | MAE (mean of 12 teams) | vs A (95% CI, by team, t with 11 df) |
| ------------------------------------ | ---------------------: | ------------------------------------ |
| A today (move counts, neutral prior) |                 0.1438 |                                      |
| B set-day share, shrunk              |                 0.1068 | −0.0370 [−0.0978, +0.0238]           |
| C everyone 1.0                       |                 0.2005 | +0.0567 [−0.0802, +0.1935]           |

**What it found:**

- Managers really differ: season set-day shares were 0.42, 0.58, 0.61, 0.70, 0.80, 0.90, 0.91, 0.94, 0.99, 0.99, 0.99 and 1.00.
- "Everyone 100%" is the worst of the three.
- The lineup-based share was closer on average, but with 12 teams its interval includes 0, so it doesn't ship.
- A forward retest on this season's lineups needs its own pre-registration.

## Pre-registration: ESPN's estimated return dates (2026-11-06, before any look at the data)

**Question:** ESPN's injury feed gives a return date for nearly every ruled-out player. Season-long values (trades, waivers, the Outlook, the simulator) count a player from that date (`lib/nba/availability.ts absenceOf`). Often the date is when he'll be **re-evaluated** ("re-evaluated in two weeks"), not when he returns. Do players come back later than ESPN's date, and by how much?

**Today's rule (baseline):** out until ESPN's estimated return date, or 7 days when there's none.

**Candidate:** ESPN's date plus the median lag observed in training, by type:

- notes saying "re-evaluated";
- every other note with a date.

**Data:**

- `status_events` rows with a `return_date` (logged since Oct 27, 2026);
- `game_results` for the first game played after the absence began.
- An absence counts once it has ended (he played again) or the season is over.
- Rows are matched by ESPN player id.

**Split:** absences that began on even ISO weeks train, odd weeks test.

**Metric:** mean absolute error in team games missed, candidate vs baseline, on the test half, with a 95% bootstrap interval of the difference.

**Ships only if** the interval is entirely below 0. Then the lag goes into `absenceOf`, with an ADR.

**When:** first evaluation once ≥60 absences have ended; one evaluation, no peeking before then.

**Not part of this test:** how long day-to-day players sit (the day-to-day test, 2026-11-02).

## Pre-registration: position-aware streaming in the season simulator (2026-11-16, before any run)

**Question:** in the season simulator (`packages/fantasy-core/src/sim.ts`), every manager streams and makes IR pickups by raw value: the roster player with the lowest `fppg x games left this week + 3 x fppg` goes for the free agent with the highest. Position isn't considered, so a simulated team can stream its third guard away for a sixth center. Jack asked for the simulation to respect roster construction. Does a position-aware rule keep the simulator's calibration, and does it stream to fit?

**Today's rule (baseline):** the raw value above.

**Candidate:** the same rule, but each value counts lineup points:

- **This week:** what the player adds to the team's lineups on its remaining days. A free agent counts his points where an open slot takes him, otherwise his gain over the weakest starter whose slot he fits. A roster player counts what the lineup loses without him: his points minus the best bench player who could fill his slot.
- **Later:** `3 x fppg`, scaled by the share of this week's games he'd start (1 with none left).
- Lineups use each day's healthy players as of today.
- Only the 5 best free agents by today's raw value are scored.
- The same threshold applies (+8), with the same add budget.
- IR pickups use the same value.

**Data:** the league as it stands on the run day (ESPN reads only; nothing is written). Both rules run 4,000 seasons with the same seed (common random numbers), plus one synthetic roster.

**Checks (all must pass):**

1. **Fit (synthetic):** a team with two guards for three guard-only slots (PG, SG, G) and six centers, and one free agent of each kind at equal points. The candidate streams the guard in at least 90% of its streams; the baseline is reported alongside.
2. **Add volume:** for every team with `addsPerWeek >= 0.25`, the candidate's simulated adds per week are within ±15% (or ±0.15 adds, whichever is larger) of the baseline's. The baseline is calibrated to managers' real add counts, and the candidate must not undo that.
3. **Weekly scoring spread:** for every team with `act >= 0.7`, the coefficient of variation of weekly points is within ±0.01 of the baseline's (calibrated to ~0.13).
4. **Points:** the league's mean weekly points under the candidate are at least the baseline's minus 0.5%. A smarter streamer shouldn't score less.
5. **Cost:** CPU per simulated season is at most 20% above the baseline's, on the same machine.

**Reported, not pass/fail:** each team's title odds before and after, and the Nov 16 Paul Reed moves (dropping Naz Reid or Kris Dunn).

**Ships only if** all five checks pass. Then the candidate becomes the default, with an ADR; otherwise the rule stays and the result is written here.

**When:** one evaluation, run once the candidate is implemented (`apps/web/scripts/experiment-fit-streams.ts`), with no tuning between runs. A failed check isn't re-run with changed thresholds.

### Result (2026-11-16): failed checks 1 and 5, not shipped

One evaluation. The code is kept on the unmerged branch `experiment/fit-streams` (d07ab7c): the `fitStreams` flag, the per-season adds and pickups it was measured by, the check-1 test, and `scripts/experiment-fit-streams.ts`. League setup: day 28 (week 5), 15 regular weeks left, 4,000 seasons per rule.

| Check                    | Result                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 1. Fit (synthetic)       | **Fail.** The guard was 0.556 of the candidate's pickups of the two (n = 417; raw rule 0.480, n = 515). The bar was 0.90. |
| 2. Add volume            | Pass for all 11 teams with ≥ 0.25 adds per week. The largest change was −0.08 a week.                                     |
| 3. Weekly scoring spread | Pass for all 9 teams with act ≥ 0.7. Every CV moved by 0.003 or less.                                                     |
| 4. League points         | Pass: 847.7 → 861.5 a week (+1.6%).                                                                                       |
| 5. Cost                  | **Fail:** 3.6 → 8.9 ms per season (+147%). The bar was +20%.                                                              |

- **A disclosure on check 1:** the first harness measured a proxy, which of the two free agents was on the final roster: 0.773 vs raw 0.503. The pre-registration says "its streams", so the pickups themselves were then counted once, and that count is the result above. The bar wasn't changed.
- **Why check 1 failed (diagnosis after the result):** at 1.5 adds a week, the synthetic team usually adds **both** free agents over a season. The center also adds lineup points: UTIL slots held by 19–20-point forwards. So the share of pickups can't show which one the rule prefers when it has to choose. A revised check would need to measure the first choice between them. That needs a new pre-registration, and a cheaper candidate, given check 5.
- **Reported (4,000 seasons, noisy):** Jack's title odds with Reed for Naz Reid: raw +0.2, fit +0.6. With Reed for Kris Dunn: raw +0.8, fit +0.9. Production's racing deep check that day settled at Reid +0.4±0.1 and Dunn +0.3±0.1 (160,000 seasons).
- **Note on check 3:** CVs were pooled over seasons and weeks (about 0.29, which includes between-season spread), not the within-season ~0.13 of the calibration. Both rules were measured the same way.

## Pre-registration: position-aware streaming, attempt 2 (2026-11-16, before any run)

**Why again:** the first attempt failed two checks (above). Check 1 was confounded: over a season the synthetic team adds both free agents, so the share of pickups can't show which one the rule prefers. Check 5 failed on cost: lineups were re-solved for each day of the week at every stream check.

**Candidate (attempt 2):**

- **Same values as attempt 1:** lineup points this week (positions, schedule, current absences), plus `3 x fppg` scaled by the share of games started.
- **Cached lineups:** each team's lineups for the week, with every roster player who plays that day, are solved once per team per week and roster, then reused at every check. A player's own availability still counts his current absence.
- **Fewer scored:** only the 5 weakest roster players by raw value are scored as drops (5 best free agents, as before).
- Branch `experiment/fit-streams-2`.

**Checks (all must pass):**

1. **First choice (synthetic, same roster and free agents as attempt 1):** in each season where team 1 picks up either free agent, the first one picked is the guard in ≥ 90% of seasons. The raw rule is reported alongside.
2. **Add volume:** as in attempt 1 (±15% or ±0.15 adds a week of the raw rule, teams with ≥ 0.25 adds a week).
3. **Weekly scoring spread:** as in attempt 1 (±0.01 CV, teams with act ≥ 0.7).
4. **League points:** as in attempt 1 (≥ the raw rule's − 0.5%).
5. **Cost:** CPU per simulated season ≤ +20% over the raw rule, same machine, same run.

**Data and run:** the league as it stands on the run day; 4,000 seasons per rule, same seed (`scripts/experiment-fit-streams.ts`); check 1 as a test, 200 seasons. One evaluation, no tuning between runs.

**Ships only if** all five pass (then `fitStreams` becomes the default, with an ADR). Otherwise the result is written here and the raw rule stays.

### Result (2026-11-16): failed check 5 (cost), not shipped

One evaluation (pre-registration on main at f038550; code on the unmerged branch `experiment/fit-streams-2`, 1768146). Setup: day 28 (week 5), 4,000 seasons per rule.

| Check                       | Result                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------- |
| 1. First choice (synthetic) | Pass: the guard was the first pickup in 1.000 of seasons (n = 200; raw rule 0.070). |
| 2. Add volume               | Pass for all 11 teams; the largest change was −0.09 a week.                         |
| 3. Weekly scoring spread    | Pass for all 9 active teams; every CV moved by 0.003 or less.                       |
| 4. League points            | Pass: 847.3 → 861.2 a week (+1.6%).                                                 |
| 5. Cost                     | **Fail:** 3.7 → 7.7 ms per season (+108%; the bar was +20%).                        |

- **Reading:** the rule does what it should: it picks the player the lineup is missing, and it keeps the sim's calibration. But it doubles the simulation's cost even with the week's lineups cached, so every job would take about twice as long.
- **Before an attempt 3:** profile where the time goes. One candidate is roster changes clearing the lineup caches, and the per-check scoring. Any new attempt needs its own pre-registration.
- **Reported (4,000 seasons, noisy):** Reed for Naz Reid: raw −1.0, fit +0.3. Reed for Kris Dunn: raw +0.4, fit +1.3.

### Attempt 3: profiling, no test run (2026-11-16)

Branch `experiment/fit-streams-3` (not merged). `scripts/profile-sim.ts` there snapshots the league's simulation input to `data/local/` and times or profiles either rule offline (a plain esbuild bundle under `node --cpu-prof`; through tsx every frame reads as line 1). One machine, 1,000 seasons, profiling seed 20261116.

**Where attempt 2's extra time went** (fit 7.8 ms vs raw 4.0 ms per season, self time over 1,000 seasons):

| Cost                           | Extra   | Cause                                                                                  |
| ------------------------------ | ------- | -------------------------------------------------------------------------------------- |
| `topFree`                      | +0.75 s | re-sorted its shortlist on every insert while scanning every free agent                |
| `weekOf` and its lineup solves | +1.1 s  | the week's lineups solved again after every roster change and at each new week         |
| `lastSlots`                    | +0.54 s | copying lineup slots, also on the raw path (so the measured baseline was inflated too) |
| drop pool, closures, GC        | +0.6 s  | copy-and-sort of the roster each check, closures built per check                       |

**The rewrite:** slots only on the fit path; week lineups from today on; fixed-size shortlists; scoring hoisted out of per-check closures. It makes **identical decisions** (same seed: the same 73,021 adds and the same title odds for all 12 teams as attempt 2). The cost went from **7.8 to 5.1 ms per season**, against a raw rule of **3.1 ms** in the same bundle: **+65%**, short of check 5's +20%.

**What's left is the design, not waste:** per 1,000 seasons, 424k fit checks, 60% of which rebuild the week's lineups (each team's first check of a week, and every check after a roster change). That's 1.37M extra lineup solves on top of the raw rule's 1.57M, plus the scoring itself. Getting to +20% needs a cheaper model of positional need, for example room counts by position without solving lineups, or today's room only. That would be a different candidate with its own pre-registration. So **no attempt-3 run was made**: it would fail check 5 for certain.

### Attempt 4: an exact cheaper rewrite, no test run (2026-11-16)

Jack asked (Nov 16) for the cheaper version. Branch `experiment/fit-streams-4` (6d7cc7b, not merged); the values are attempt 2's, unchanged.

- **A gate was tried first and dropped:** letting the raw rule decide whether to stream and lineup values only whom saves nothing, because the raw rule wants a stream at 70% of checks with budget (294k of 419k per 1,000 seasons).
- **Day lineups without solving:** the best lineup from a subset of players keeps every full-roster starter in that subset (greedy on a matroid). So each day's lineup starts from the standing lineup's starters who play and adds the others who play, best first, by the solver's augmenting paths. Checked equal to a full solve on all 1.64M day lineups of 1,000 seasons.
- **The standing lineup follows each stream:** without the dropped player it refills his slot from the bench; the pickup takes a slot by an augmenting path or replaces the weakest starter whose removal lets him in. Equal to a full solve on all 194k swaps checked.
- **Free agents ranked once a day** for every team's check (values change only daily), and a healthy free agent whose raw value can't beat the best so far isn't scored (his lineup value can't exceed it). Identical pickups with and without.
- **Slot assignment** can differ from a full solve's (same players), which changes some scores: 240,625 pickups vs 240,910 on the profiling seed.

**Cost** (profiling seed 20261116, one machine, 2,000 seasons, six alternating raw/fit pairs): fit/raw **1.19–1.25, median +22%** (attempt 3: +65%; attempt 2: +108%). Scoring 3 candidates a side instead of 5 measured +11% to +19%, within run-to-run noise of the default, so it isn't proposed.

**No pre-registered run:** at +22% check 5's +20% bar would likely fail narrowly. Whether to keep that bar or set another before an attempt-4 run is Jack's call; checks 1–4 would stay as in attempt 2.

## Pre-registration: position-aware streaming, attempt 4 (2026-11-17, before any run of checks 1–4)

**Goal (unchanged since attempt 1):** the season simulator behind every title-odds number (Moves, trades, the Outlook) has each team stream by raw value, ignoring position, so a simulated team can drop its third guard for a sixth center. That makes simulated rivals, and Jack's own simulated streaming, play worse than real managers who fill lineups, and it can mis-rank adds and drops that change roster construction (Jack asked Nov 16 for the simulation to respect it). The candidate values streams by the lineup points they add this week.

**Candidate:** attempt 2's values exactly, computed as in attempt 4 above (`experiment/fit-streams-4`, 6d7cc7b): day lineups patched from the standing lineup, the standing lineup carried through each swap, free agents ranked once a day.

**Checks 1–4:** as in attempt 2 (first choice ≥ 90% in the synthetic test; add volume ±15% or ±0.15 a week; weekly CV ±0.01; league points ≥ raw − 0.5%).

**Check 5, cost: ≤ +25%** CPU per simulated season over the raw rule, same machine, same run (attempts 1–3 used +20%). **Why the change, decided before any attempt-4 run of checks 1–4 (Jack, Nov 17: "continue"):** simulations run on GitHub's free runners, so the cost is time, not money. A move check's job takes ~9 min now against ADR-063's 12-minute budget; +25% on its simulation time keeps it inside. Attempt 4 measured +22% (median; 1.19–1.25) on the profiling seed.

**Run:** `scripts/experiment-fit-streams.ts` on the branch, the league as it stands on the run day, 4,000 seasons per rule with the simulator's default seed (not the profiling seed), check 1 as the branch's test. One evaluation, no tuning.

**Ships only if** all five pass: `fitStreams` becomes the default, with an ADR, and job times are watched on Settings. Otherwise the result is written here and the raw rule stays.

### Result (2026-11-17): checks 1–4 passed, check 5 (cost) failed; not shipped

One evaluation (pre-registration on main at fc09d44; branch `experiment/fit-streams-4` at 906a252). Setup: day 29 (week 5), 15 regular weeks left, 4,000 seasons per rule.

| Check                       | Result                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------- |
| 1. First choice (synthetic) | Pass: the guard was the first pickup in 1.000 of seasons (n = 200; raw rule 0.070). |
| 2. Add volume               | Pass for all 11 teams; the largest change −0.11 a week (team 11, 2.33 → 2.22).      |
| 3. Weekly scoring spread    | Pass for all 9 active teams; every CV moved by 0.003 or less.                       |
| 4. League points            | Pass: 847.5 → 860.8 a week (+1.6%).                                                 |
| 5. Cost                     | **Fail:** 2.9 → 4.0 ms per season (**+38%**; the bar was +25%).                     |

- **The cost estimate didn't hold:** the profiling bundle had measured +22% (median of six pairs). The pre-registered harness (unbundled, the live setup, one pair) measured +38%. The result is the harness's.
- **What it means:** the rule does what it should and keeps the simulator calibrated (as in attempt 2); only its time fails. At +38%, a ~9-minute move-check job would take ~12.5 minutes, just past ADR-063's 12-minute budget. Whether that time is worth it is Jack's call, not a re-run with a new bar.
- **Reported:** title odds under each rule (Jack 16.2% → 18.2%, within the noise of 4,000 seasons). The Reed moves were skipped (Reed is no longer a free agent).
- **Shipped on Jack's decision (2026-11-17, ADR-065):** checks 1–4 are the quality checks and passed; check 5 was a time budget, and Jack accepts the time ("time is not much of a factor for the overnight calculations"), with triggered updates made fast by job design instead. Shipped as tested, plus one fix: a change day (ADR-064's `SimPlayer.change`) now also clears the standing lineup and week the rule caches (found merging with main; a temporary exactness check over 100 seasons found 119 of 38,955 week lineups stale without it, 0 of 41,168 with it).

## Pre-registration: projections after a teammate returns (2026-11-16, before any run)

**Question:** a player who filled in while a regular teammate was out keeps his inflated numbers in every rest-of-season value: trades, Moves, the season simulator. Example, Nov 16: Paul Reed played all 12 of his games without Jalen Duren (out since Oct 23). Ours projects 27.1 FP/G, ESPN preseason 17.6, for all 60 games left, though Duren's estimated return is Nov 24. Does projecting from the games the teammate **played** predict the player better once the teammate is back?

**How this differs from ADR-031/ADR-036 (failed):** those boosted the **next game** for minutes vacated by absent teammates, and the minutes trend already catches a role change within a few games. This one is about the games **after a known return**, judged as of the return day, before the trend can see anything. That's what rest-of-season values need, since they're decided days or weeks ahead.

**Today's rule (baseline):** `perGameProjection` as shipped: minutes × per-minute rate blended with the prior, plus the minutes trend. Its inputs are the player's games so far this season.

**Candidate:** the same function with the same prior, given only his games this season in which the teammate also played. With few or none (Reed), it falls back toward the prior through the existing blend.

**Data:** the cached public ESPN game logs (`apps/web/data/local/backtest/`, ~420 players a season).

- **Seasons:** 2025-26 (prior 2024-25) and 2024-25 (prior 2023-24). The prior stands in for ESPN's preseason projection, as in `scripts/backtest-projection.ts`.
- **Team games:** a team's games are its players' (game id, side). A player's team is the team of his latest game.
- **Event:** a regular teammate T (20+ minutes a game over his last 10) misses ≥ 5 straight team games, then plays again for the same team (game R).
- **Affected player P:** on that team at R, with ≥ 3 games during the absence and ≥ 10 games before R this season.
- **As of:** R's day (only games before R count).
- **Target:** P's mean FP over his next 10 games from R. An event needs at least 5.

**Metric:** absolute error per (P, event), candidate minus baseline. Mean with a 95% bootstrap interval (2,000 resamples, clustered by player). Both seasons pooled; each also reported, along with the subset where P's minutes moved ≥ 4 during the absence.

**Ships only if** the pooled interval is entirely below 0. Then rest-of-season values switch at each injured teammate's estimated return (the simulator, `teamValue`, the week projection, trades), with an ADR. Otherwise the cards only note when a player's games overlap a teammate's absence (facts, not a model).

**When:** one evaluation, run once the harness exists (`scripts/backtest-teammate-return.ts`). There's nothing to tune.

**Not part of this test:** a teammate newly out long-term (the mirror case). There are no "without him" games to project from at that point; that needs a minutes-share model.

### Result (2026-11-16): failed, not shipped

One evaluation (`scripts/backtest-teammate-return.ts`, pre-registration on main at d3d1f51). The harness was first checked with `DRY=1`, which prints event counts only, no outcomes.

| Events                               | n                   | MAE today | MAE candidate | Candidate − today | 95% CI (by player) |
| ------------------------------------ | ------------------- | --------- | ------------- | ----------------- | ------------------ |
| **Pooled (the test)**                | 2,120 (611 players) | 4.32      | 4.75          | +0.427            | [0.299, 0.560]     |
| 2025-26                              | 1,183 (322 players) | 4.20      | 4.59          | +0.381            | [0.195, 0.573]     |
| 2024-25                              | 937 (289 players)   | 4.47      | 4.96          | +0.486            | [0.287, 0.686]     |
| Minutes moved ≥ 4 during the absence | 818 (377 players)   | 4.42      | 5.19          | +0.764            | [0.511, 1.018]     |

Projecting from only the games the teammate played is clearly worse, so today's projection stays.

**Exploration, after the evaluation (not a test):** today's projection's signed error, by how much the player's minutes moved while the teammate was out:

| Minutes while he was out | n     | Today − actual | Candidate − actual |
| ------------------------ | ----- | -------------- | ------------------ |
| up ≥ 6                   | 425   | −0.65          | −4.16              |
| up 3–6                   | 377   | +0.68          | −1.32              |
| within ±3                | 1,085 | +0.09          | −0.09              |
| down ≥ 3                 | 233   | −0.20          | +1.71              |

- **Reading:** a fill-in's bigger role mostly sticks over the 10 games after the teammate returns. Returning players often come back on limited minutes, and coaches keep what worked. Today's projection is about unbiased for them; the biggest fill-ins even beat it slightly.
- **So** Paul Reed's 27.1 isn't shown to be inflated for the coming weeks.
- **Not tested:** horizons beyond 10 games, and direct same-position backups specifically. Either needs its own pre-registration, judged forward on this season's later returns, since these two seasons have now been looked at.

## Pre-registration: teammate returns, test 2 — rest of season and same-position backups (2026-11-16, before any run)

**Question:** test 1 (above) judged the next 10 games after a regular teammate returns. Rest-of-season values (the card's projected points, `teamValue` in trades and Moves, the simulator) hold one per-game number for every game left. Does a fill-in's projection over **the rest of the season** improve if it reverts, fully or partly, to how he played with the teammate? And is the answer different for a **direct same-position backup** (Paul Reed behind Jalen Duren)?

**Why older seasons:** 2024-25 and 2025-26 were looked at in test 1. Jack chose (Nov 16) to test now on **2021-22, 2022-23 and 2023-24**, which no test has evaluated for this question (2023-24's logs were only a prior in test 1), rather than wait for this season's returns.

**Data:** ESPN's public season pool lists every player who played each season and his default position; each one's public game log is cached (`scripts/fetch-history.ts`, `data/local/backtest/`). The prior is his previous season (2020-21 for 2021-22, and so on), as in test 1.

**Events and affected players:** exactly as test 1 (`scripts/backtest-teammate-return.ts`): T averages 20+ minutes over his last 10 games, misses ≥ 5 straight team games, and plays again for the same team (game R). P is on that team at R, with ≥ 3 games during the absence and ≥ 10 before R. As of R's day.

**Target:** P's mean FP over **all his remaining regular-season games** from R (at least 10).

**Today's rule (baseline):** `perGameProjection` from all his games so far.

**Candidates** (each the shipped function with the same prior):

- **A, full revert:** from only his games this season in which T played.
- **B, revert after 10:** today's projection for the team's next 10 games, A after; the predicted mean weights them by the team's remaining games (known on the day).
- **C, halfway:** the mean of today's projection and A, for every remaining game.

**Event sets:**

1. All affected teammates.
2. **Same-position backups:** P's default position group equals T's (guards PG/SG, forwards SF/PF, centers C), and P's minutes during the absence exceed his minutes before it by ≥ 4.

**Metric:** per (P, event), |candidate − actual| − |today − actual|; the mean, with a bootstrap interval (4,000 resamples, clustered by player). Three candidates × two sets = six comparisons, so each uses a **99.17% interval** (Bonferroni for 95% overall).

**Ships only if** a comparison's interval is entirely below 0.

- A pass in set 1 applies to every player whose teammate returns; a pass only in set 2 applies only to same-position backups whose minutes rose ≥ 4.
- If more than one candidate passes in a set, the lowest MAE ships.
- Shipping means rest-of-season values change on T's estimated return day (simulator, `teamValue`, week projection, trades, the card's "after T returns" number), with an ADR. If none passes, nothing changes, and the cards' rest-of-season values stay as they are.

**When:** `DRY=1` first (event counts only, no outcomes), then one evaluation. Nothing to tune; thresholds are fixed above.

**Not part of this test:** the mirror case (a teammate newly out long-term), and horizons between 10 games and the rest of the season.

### Result (2026-11-16): failed, not shipped

One evaluation (`scripts/backtest-teammate-return-2.ts`, pre-registration on main at 1746c87). `scripts/fetch-history.ts` cached every player who played in 2020-21 to 2023-24 (533, 579, 502 and 536; no failed fetch). `DRY=1` first: 1,224, 906 and 798 player-events (2021-22, 2022-23, 2023-24), 429 of them same-position backups, none without a position.

| Set                                      | Candidate         | n                     | MAE today | MAE candidate | Candidate − today | 99.17% CI (by player) |
| ---------------------------------------- | ----------------- | --------------------- | --------- | ------------- | ----------------- | --------------------- |
| 1. All affected teammates                | A, full revert    | 2,928 (1,054 players) | 3.63      | 4.01          | +0.385            | [0.242, 0.533]        |
| 1. All affected teammates                | B, after 10 games | 2,928 (1,054 players) | 3.63      | 3.75          | +0.121            | [0.015, 0.231]        |
| 1. All affected teammates                | C, halfway        | 2,928 (1,054 players) | 3.63      | 3.65          | +0.024            | [−0.055, 0.102]       |
| 2. Same-position backups, minutes up ≥ 4 | A, full revert    | 429 (315 players)     | 3.87      | 4.25          | +0.380            | [−0.091, 0.887]       |
| 2. Same-position backups, minutes up ≥ 4 | B, after 10 games | 429 (315 players)     | 3.87      | 3.82          | −0.051            | [−0.408, 0.340]       |
| 2. Same-position backups, minutes up ≥ 4 | C, halfway        | 429 (315 players)     | 3.87      | 3.73          | −0.144            | [−0.406, 0.147]       |

No interval lies below 0, so today's projection stays for the rest of the season too. Over all affected teammates, reverting is worse (A, B) or no better (C). For same-position backups, B and C lean better but are well within noise.

**Exploration, after the evaluation (not a test):** backup centers whose minutes rose ≥ 6 during the absence (Paul Reed's case), signed error over the rest of the season, n = 31: today **+2.02** FP/G, A −3.72, B −1.99, C −0.85.

- **Reading:** across all fill-ins, today's projection holds up for the rest of the season as it did for 10 games. The one hint is the narrowest group: big-minute backup centers ran about 2 FP/G below today's projection over the rest of the season, and halfway came closest. With 31 events and the subgroup chosen after the fact, that's a lead, not a finding.
- **For Reed:** no tested rule says to change his 27.1. If the hint holds, his rest-of-season value is nearer 25 than 27 once Duren is back.
- **Next, if wanted:** pre-register "halfway for same-position backups whose minutes rose ≥ 6" and judge it forward on this season's returns.

## Pre-registration: teammate returns, test 3 — halfway for big-minute same-position backups (2026-11-17, before any run)

**Question:** test 2's exploration (above, not a test) found that backup centers whose minutes rose ≥ 6 ran about 2 FP/G below today's projection after the starter returned, and halfway (C) came closest. Jack chose (Nov 16) to keep exploring it and to pre-register it. One hypothesis, judged twice:

> For a **same-position backup whose minutes rose ≥ 6** while a regular teammate was out, the **halfway rule** (C: the mean of today's projection and the one from only games with the teammate) predicts his rest-of-season FP/G better than today's projection.

**Same as test 2, unchanged:** events, affected players, target (mean FP over all remaining regular-season games from the return, at least 10), today's rule, candidate C, the position groups, and the code (`scripts/teammate-return-events.ts`, moved out of test 2's script; re-running test 2 reproduces its table exactly).

**The set:** P's default position group equals T's, and P's minutes during the absence exceed his minutes before it by **≥ 6**. Every group (guards, forwards, centers); the threshold of 6 comes from the exploration.

**Part 1, historical (run now):** **2017-18, 2018-19, 2019-20 and 2020-21**, none of them evaluated for this question (2020-21 was only test 2's prior). Priors are each previous season. ESPN's public season pool starts at 2017-18, so 2016-17's logs are fetched for 2017-18's players. 2019-20's hiatus and bubble and 2020-21's protocol absences stay in: missed games are counted as team games, as before.

**Part 2, forward (this season):** returns on or after **Nov 17, 2026**, with the same rules; 2025-26 is the prior. It's evaluated **once, after the regular season** (the script refuses before Apr 20, 2027), when every event's rest of the season is known. It will be small (test 2 found about 140 same-position backups a season at ≥ 4 minutes, so fewer at ≥ 6, and only from Nov 17), so it may not have the power to pass alone.

**Amendment (2026-11-17, Jack; before any part 2 data):** part 2 judges **clean events only**: a teammate is in only if he has games before the absence and games with the returning player (see the erratum under test 4). The rest of part 2 is unchanged. Without those games his minutes rise and the "with him" projection are undefined, and production no longer adjusts him. No 2026-27 game log had been fetched when this was written (`data/local/backtest` held none), so no part 2 outcome had been seen. The script applies it (`FORWARD=1` reads clean events; part 1 keeps the recorded rule).

**Metric:** per (P, event), |halfway − actual| − |today − actual|; the mean with a bootstrap interval (4,000 resamples, clustered by player; seed 20261118 for part 1, 20270420 for part 2). Two comparisons (one per part), so each uses a **97.5% interval** (Bonferroni for 95% overall). A part passes if its interval lies entirely below 0.

**Ships:**

- **Part 1 passes:** ship now, in its own PR with an ADR. When a regular's estimated return date is known, his same-position backups whose minutes rose ≥ 6 change on that day to halfway, for the rest of the season (simulator, `teamValue` in trades and Moves, the week projection, and the card's "after T returns" number). Part 2 then checks it: if its mean difference is ≥ 0 (no better than today), the rule comes out.
- **Part 1 fails:** nothing changes now. Ship only if part 2 passes.

**Described, not tested** (both parts): the set's signed error for today and halfway, and the centers within the set (MAE and signed error).

**When:** `DRY=1` first (event counts only, no outcomes), then one evaluation of part 1. Nothing is tuned; nothing is re-run with other thresholds.

### Result, part 1 (2026-11-17): failed, nothing changes

One evaluation (`scripts/backtest-teammate-return-3.ts`, pre-registration on main at 308b42f). `scripts/fetch-history.ts` cached every player who played in 2017-18, 2018-19 and 2019-20 (534, 528 and 487), and 2016-17's logs for 2017-18's 534 players; no failed fetch. `DRY=1` first: 660, 736, 800 and 866 player-events (2017-18 to 2020-21), 314 of them in the set (66, 68, 81 and 99), none without a position. As a harness check (counts only), test 2's seasons give 308 in the same set.

| Set                                   | n                 | MAE today | MAE halfway | Halfway − today | 97.5% CI (by player) |
| ------------------------------------- | ----------------- | --------- | ----------- | --------------- | -------------------- |
| Same-position backups, minutes up ≥ 6 | 314 (238 players) | 3.80      | 3.95        | +0.148          | [−0.134, 0.442]      |

The interval isn't below 0, so halfway doesn't ship now; per the pre-registration it ships only if part 2 (this season, judged after Apr 20, 2027) passes.

**Described, not tested:**

- **The whole set:** signed error (predicted − actual) today **+0.07**, halfway **−1.63**. Today's projection is close to unbiased for big-minute backups overall; halfway takes too much away.
- **Centers in the set, n = 12:** today **+3.19**, halfway −0.65; MAE today 5.89, halfway 3.14.

**Reading:** the hypothesis as registered (every position group) fails, and its sign is the wrong way. The center pattern from test 2's exploration appears again in seasons it wasn't drawn from: 43 events across seven seasons, today too high by 2–3 FP/G each time. But 12 events can't carry a test, and the subgroup was found by looking. **For Reed:** nothing changes; his 27.1 stays. The center lead is still a lead.

## Exploration: what happens to a fill-in when the regular returns (2026-11-17, not a test)

Jack (Nov 17): a borderline starter whose position-mate, a star, returns from injury should lose production; does the data show it, and does the model account for it? `scripts/explore-teammate-returns.ts`, every season tests 2 and 3 used (2017-18 to 2023-24), same events. FP/G in this league's scoring; "today" is the projection on the return day; intervals 95%, clustered by player.

| Group                               | n     | FP/G before | during | after | today's projection | minutes before → during → after | today − actual       |
| ----------------------------------- | ----- | ----------- | ------ | ----- | ------------------ | ------------------------------- | -------------------- |
| Every affected teammate             | 5,990 | 16.0        | 18.2   | 17.6  | 17.3               | 22.8 → 25.4 → 24.2              | −0.32 [−0.52, −0.12] |
| Other positions, minutes up ≥ 6     | 783   | 10.5        | 18.0   | 15.0  | 15.0               | 16.2 → 25.8 → 22.2              | −0.05 [−0.47, +0.37] |
| Same position, minutes up ≥ 6       | 622   | 9.9         | 17.4   | 14.0  | 14.5               | 16.5 → 26.8 → 22.0              | +0.43 [−0.05, +0.90] |
| — guards                            | 358   | 9.3         | 16.6   | 13.4  | 13.9               | 17.2 → 27.5 → 22.6              | +0.54 [−0.02, +1.13] |
| — forwards                          | 221   | 10.0        | 17.2   | 14.4  | 14.3               | 15.7 → 26.0 → 21.7              | −0.10 [−0.97, +0.70] |
| — centers                           | 43    | 14.3        | 25.0   | 17.6  | 19.9               | 14.8 → 25.4 → 18.1              | +2.35 [+0.41, +4.29] |
| — returning player in the top third | 208   | 10.2        | 18.0   | 14.1  | 14.8               | 15.9 → 26.5 → 20.9              | +0.69 [−0.06, +1.38] |
| — top third, centers                | 29    | 14.4        | 24.9   | 17.5  | 20.0               | 15.1 → 25.5 → 18.2              | +2.51 [+0.45, +4.55] |

- **The drop is real:** big-minute same-position backups fall from 17.4 to 14.0 FP/G after the return (minutes 26.8 → 22.0). They keep about half the surge: among the 477 whose FP/G rose ≥ 3, 51% of it remained.
- **Today's projection already expects most of it:** on the return day it carried 55% of the surge (it blends last season and the whole season so far, not the hot stretch), so for guards and forwards it lands close. That is why reverting rules (tests 1–3) came out too low.
- **Centers are where it falls short:** there is one center spot, so a returning starting center takes his minutes back almost entirely (25.4 → 18.1, nearly the 14.8 before). Today's projection ran 2.35 FP/G too high; a star's return makes little difference beyond position.
- **Paul Reed (2026-27, described):** 18.4 FP/G in 13.8 min last season behind Duren; 25.4 over his 12 games this season, all but two without Duren. Centers' history (≈30% of the surge kept) would put him near 20 after Duren returns, not 27.1.

## Pre-registration: teammate returns, test 4 — how much each position keeps (2026-11-17, before any run)

**Model:** on the day a regular returns, a same-position teammate whose minutes rose ≥ 6 while he was out gets `today − λ_g × (today − with-him)`, where "with-him" is the projection from only games the regular played (test 1's A) and λ_g is the least-squares share for his position group (guards, forwards, centers), clipped to [0, 1]. λ = 0 is today's projection; test 3's halfway was λ = 0.5 for everyone.

**Walk-forward:** each tested season (2018-19 to 2023-24) uses λs fitted only on earlier seasons (from 2017-18, which trains only). Events, target (rest-of-season FP/G) and today's rule as tests 2 and 3 (`scripts/backtest-teammate-return-4.ts`).

**Disclosure:** these seasons were already explored (tests 2 and 3 and the table above), including the center pattern that motivates position-specific shares. A pass here is weaker evidence than one on unseen data; the forward check below is the unseen part.

**Comparisons:** (1) all same-position backups with minutes up ≥ 6; (2) the centers among them. Per event, |model − actual| − |today − actual|; 4,000 resamples clustered by player (seed 20261119); **97.5% intervals** (Bonferroni over two). Signed errors are reported alongside.

**Ships if** (1) or (2) passes: the λs refitted on all seven seasons, applied (centers only if only (2) passes) from the regular's estimated return day, for the rest of the season, in the simulator, `teamValue`, the week projection and the card ("27.1 now · ~X after Duren returns"), with an ADR. **Forward check:** this season's returns from Nov 17, judged once after Apr 20, 2027 with test 3 part 2's data; if the model's MAE is worse than today's there, it comes out.

**When:** `DRY=1` (counts only), then one evaluation.

### Result (2026-11-17): passed (all big-minute same-position backups); ships

One evaluation (pre-registration on main at fc09d44). `DRY=1` first: guards/forwards/centers per season 30/34/2 (2017-18, trains only), 36/29/3, 44/32/5, 65/32/2, 90/34/15, 47/35/6, 46/25/10.

| Tested season | λ guards | λ forwards | λ centers (fitted on earlier seasons) |
| ------------- | -------- | ---------- | ------------------------------------- |
| 2018-19       | 0.00     | 0.24       | 0.90                                  |
| 2019-20       | 0.11     | 0.00       | 0.43                                  |
| 2020-21       | 0.13     | 0.00       | 0.54                                  |
| 2021-22       | 0.12     | 0.00       | 0.54                                  |
| 2022-23       | 0.13     | 0.00       | 0.53                                  |
| 2023-24       | 0.16     | 0.05       | 0.51                                  |

| Set                                      | n                 | MAE today | MAE model | Model − today | 97.5% CI (by player) | Signed error today → model |
| ---------------------------------------- | ----------------- | --------- | --------- | ------------- | -------------------- | -------------------------- |
| 1. Same-position backups, minutes up ≥ 6 | 556 (423 players) | 3.90      | 3.80      | −0.103        | [−0.214, −0.000]     | +0.49 → −0.03              |
| 2. Centers among them                    | 41 (38 players)   | 5.65      | 4.47      | −1.188        | [−2.389, +0.065]     | +2.16 → −1.22              |

- **Set 1 passes, barely** (the interval's top is just below 0), so the model ships for every big-minute same-position backup, with the shares refitted on all seven seasons: **guards 0.23, forwards 0.07, centers 0.49**. Centers alone don't pass (41 events), but they carry most of the gain.
- **Reading:** Jack's logic holds: the fill-in loses production when the regular returns. Today's projection already expected most of it for guards and forwards; for centers it expected too little, and the fitted share takes about half of the gap between today's projection and his projection from games with the regular.
- **Forward check:** this season's returns from Nov 17, judged once after Apr 20, 2027; if the model's MAE is worse than today's there, it comes out.
- **Consequence revised (2026-11-17, Jack; before any forward data):** no model is pulled mid-season or after it on a schedule. The forward check still runs once after Apr 20, 2027, as registered; its result feeds the between-seasons refit of the shares and position grouping (with the history), not a removal. The test itself is unchanged.
- **Amendment (2026-11-17, Jack; before any forward data):** the forward check judges **clean events only**: the teammate has games before the absence and games with the returning player (see the erratum below). These are the events production adjusts. Everything else is as registered. No 2026-27 game log had been fetched when this was written.

### Erratum (2026-11-17): events with undefined values; test 4 doesn't pass without them

**The defect.** `scripts/teammate-return-events.ts` (tests 2–5) kept teammates whose values are undefined:

- **No games before the absence** (a call-up, rookie or player traded in): `minShift` subtracted 0, so all his minutes counted as a rise, and he entered every "minutes up ≥ 4/6" set.
- **No games with the returning player:** the "with him" projection (A) came from no games: last season's average, or 0 without one. Every candidate built on A (B, C, test 4's model) used that value.

The same two cases were in production (`lib/nba/teammate-return.ts`, ADR-064). The cached logs hold no games outside their season (checked: 0 of ~279,000), so the point-in-time concern raised in review did not occur.

**Measured.** The shared module now leaves both cases out. Every recorded script passes `includeUndefined` and reproduces its recorded numbers exactly. With the clean events (fixture scoring, identical to `LEAGUE.md`):

| Test                         | Recorded                                   | Clean events                                   | Verdict changes |
| ---------------------------- | ------------------------------------------ | ---------------------------------------------- | --------------- |
| 2 (six comparisons)          | none passed (n 2,928 / 429)                | none passed (n 2,841 / 414)                    | no              |
| 3 part 1                     | +0.148 [−0.134, +0.442], n 314             | +0.107 [−0.188, +0.399], n 296                 | no              |
| **4, set 1**                 | **−0.103 [−0.214, −0.000], n 556: passed** | **−0.097 [−0.214, +0.014], n 528: not passed** | **yes**         |
| 4, set 2 (centers)           | −1.188 [−2.389, +0.065], n 41              | −1.047 [−2.250, +0.176], n 38                  | no              |
| 5                            | not passed [−0.049, +0.138]                | not passed [−0.047, +0.143]                    | no              |
| Shares, seven seasons        | G 0.23, F 0.07, C 0.49                     | G 0.25, F 0.09, C 0.48                         | —               |
| Shares, nine (in production) | G 0.22, F 0.06, C 0.34                     | G 0.25, F 0.09, C 0.33                         | —               |

Test 4's set 1 held 30 such events (18 without games before the absence, all of which also had none with the returning player); 28 fall in tested seasons. Without them the estimate barely moves (−0.103 → −0.097) and the shares barely change, but the interval's top crosses zero: **under its pre-registered rule, test 4 does not pass on clean events.**

**Done now (a bug fix, not a model change):** production no longer adjusts a teammate in either undefined case; he keeps today's projection. The shares and every other part of test 4's model are unchanged.

**For Jack to decide:**

1. Whether test 4's model stays shipped. It was shipped on a pass that depended on these events; CLAUDE.md requires a passed pre-registered test. Your Nov 17 decision not to pull models mid-season predates this finding.
2. ~~Whether to amend test 3 part 2 and test 4's forward check to clean events.~~ **Decided (Jack, Nov 17): amended**, before any of their data existed; see the amendments under each.

## Exploration: positions for teammate returns, both directions (2026-11-17, not a test)

Jack (Nov 17): make sure a PF/C isn't treated like a backup center when he's really a forward, and that a PF/C who does back up at center isn't missed. Test 4 groups by ESPN's primary position for the season, so a PF/C listed PF is a forward. That means he gets the forward share, and he is never paired with a returning center. `scripts/explore-teammate-positions.ts` covers the same seasons and events as test 4 (2017-18 to 2023-24), for fill-ins whose minutes rose ≥ 6. It adds each season's ESPN eligibility (`eligible-{season}.json`, now saved by `fetch-history.ts`; it is season-specific: Jokic is PF/C in 2018-19, C only from 2019-20) and rebounds plus blocks per 36. Columns are as in the exploration above, plus the least-squares share of the gap the return takes back (λ).

| Returning player → fill-in                     | n   | FP/G before → during → after | today − actual (95% CI) | λ   |
| ---------------------------------------------- | --- | ---------------------------- | ----------------------- | --- |
| C → C (test 4's centers)                       | 43  | 14.3 → 25.0 → 17.6           | +2.35 [+0.41, +4.29]    | 49% |
| C → PF/C (primary PF, C-eligible)              | 16  | 11.5 → 23.3 → 16.4           | +3.09 [+0.25, +5.30]    | 48% |
| C → forward, not C-eligible                    | 71  | 8.9 → 17.7 → 13.3            | +0.38 [−0.70, +1.49]    | 12% |
| PF/C → C                                       | 19  | 11.0 → 22.1 → 16.3           | +1.30 [−1.08, +3.95]    | 46% |
| PF/C → forward, not C-eligible                 | 45  | 9.4 → 18.2 → 15.1            | −0.48 [−2.01, +1.23]    | 0%  |
| Forward (not C-eligible) → PF/C                | 16  | 18.4 → 23.3 → 22.6           | −1.47 [−6.17, +2.93]    | 0%  |
| Both C-eligible                                | 87  | 12.8 → 23.5 → 17.2           | +1.81 [+0.55, +3.09]    | 45% |
| Big by stats → big (top third, reb + blk / 36) | 197 | 11.5 → 21.5 → 16.1           | +1.36 [+0.49, +2.22]    | 36% |

- **Under-applying is real:** when a center returns, a PF/C fill-in loses his surge like a backup center (λ 48%, today +3.09 too high). Test 4's grouping misses him, and also misses the center behind a returning PF/C (the Davis or Sabonis type).
- **Over-applying doesn't show:** a forward who isn't C-eligible keeps most of his surge when a center returns (λ 12%), and nothing changes when a PF/C returns ahead of a pure forward (λ 0%). Grouping by C-eligibility puts each of these cells on the right side.
- **Stats-based bigs separate less cleanly** than ESPN's eligibility (λ 36%, a weaker signal).
- **Small cells, found by looking:** this motivates test 5 and is not evidence for it.

## Pre-registration: teammate returns, test 5 — centers by eligibility (2026-11-17, before any run)

**Candidate:** test 4's model with one change. A player's group is **C if he is C-eligible** in ESPN that season; otherwise it is his primary-position group (guards, forwards). A teammate is adjusted when his group equals the returning regular's. Shares λ_G, λ_F, λ_C are fitted for this grouping. Everything else is as test 4: events, minutes up ≥ 6, the least-squares share clipped to [0, 1], the target (rest-of-season FP/G) and today's rule.

**Baseline:** **test 4's model as shipped** (primary-position groups), with its shares fitted on the same training seasons.

**Data:**

- **Training:** both models fit their shares on 2017-18 to 2023-24.
- **Judged on 2024-25 and 2025-26** (priors 2023-24 and 2024-25; `fetch-history.ts 2025 2026`).
- **Disclosure:** test 1 used these two seasons for its own question (every teammate, next 10 games, the with-him projection), and nothing was broken out by position. They are the only complete seasons not used by tests 2–4 or by the exploration above.

**Comparison (one):** on every event either model adjusts, per event |candidate − actual| − |test 4's model − actual|. The bootstrap uses 4,000 resamples clustered by player (seed 20261120) and a **95% interval**.

- **Passes** if the whole interval is below 0.
- **Described, not tested:** events the two pair differently, the candidate's centers, and each model against today's projection.

**Ships if it passes:** production groups by C-eligibility (`groupOf` in `lib/nba/teammate-return.ts`, from the player's eligible positions), with the shares refitted on all nine seasons, and an ADR-064 amendment. **If it fails,** test 4's model stays as shipped. The between-seasons refit uses the forward data, as ADR-064 says.

**When:** `DRY=1` (counts only), then one evaluation.

### Result (2026-11-17): not passed; test 4's model stays

One evaluation (pre-registration on main at c77fef9). `DRY=1` first:

- **Training:** 658 events.
- **2024-25:** 133 events (test 4's grouping G/F/C 62/50/13, candidate 62/38/21).
- **2025-26:** 124 events (47/55/12 and 47/45/22).
- 40 test events are paired differently; no event lacks eligibility.

Shares fitted on 2017-18 to 2023-24: test 4's grouping G 0.23, F 0.07, C 0.49; candidate G 0.23, F 0.13, C 0.45.

| Set                                         | n                 | MAE today | MAE test 4's model | MAE candidate | Candidate − test 4's model | 95% CI (by player) | Signed error today → test 4 → candidate |
| ------------------------------------------- | ----------------- | --------- | ------------------ | ------------- | -------------------------- | ------------------ | --------------------------------------- |
| Every event either model adjusts (the test) | 257 (191 players) | 4.05      | 4.03               | 4.07          | +0.041                     | [−0.049, +0.138]   | −0.76 → −1.42 → −1.62                   |
| — paired differently by the two             | 40 (32 players)   | 4.15      | 4.12               | 4.49          | +0.372                     | [−0.187, +0.969]   | −1.20 → −1.32 → −2.36                   |
| — candidate's centers                       | 43 (39 players)   | 4.55      | 4.78               | 5.05          | +0.262                     | [−0.284, +0.814]   | −0.12 → −1.75 → −2.68                   |

- **Not passed:** grouping centers by eligibility predicts no better than test 4's grouping, and leans worse. The PF/C pattern in the exploration did not carry over to fresh seasons.
- **Described, and important:** on these two seasons **test 4's model itself is no better than today's projection**: −0.023 [−0.179, +0.129]. The candidate's is +0.019 [−0.158, +0.197].
  - In 2024-25 and 2025-26, fill-ins kept _more_ of their surge than today's projection expected (signed error −0.76).
  - So taking some away made the centers worse there: MAE 4.55 → 4.78, signed error −0.12 → −1.75, over 25 test-4 center events.
- **Shares on all nine seasons** (2017-18 to 2025-26): test 4's grouping G 0.22, F 0.06, **C 0.34** (from 0.49); candidate G 0.22, F 0.11, C 0.31.
- **Per the pre-registration,** test 4's model stays as shipped. Whether to refit its shares on all nine seasons now is Jack's call (ADR-064). The between-seasons refit uses this season's forward data.
- **Refitted (Jack, Nov 17):** production now uses test 4's model with the nine-season shares (G 0.22, F 0.06, C 0.34; ADR-064). Same model and fitting rule, more history; not a new test.

## Pre-registration: teammate returns, test 6 — backup bigs on unseen seasons (2026-11-17, before any data)

**Why:** Jack holds that a backup big loses production when the big ahead of him returns. Test 4's center result (−1.05 FP/G, 38 clean events) is too small a sample, and it came from seasons already explored. Every season from 2017-18 on has been explored for this question, so this test uses **1994-95 to 2016-17**, which nobody has evaluated. When this was written, **no game log, box score or outcome from those seasons had been fetched**: only metadata (schedules, positions, stat-field names, counts) was checked.

**Who is a big (point-in-time):** ESPN gives past seasons only today's position labels: its core API, rosters and old box scores all carry the current label. Checked on 2017-18, 7 of the 26 players ESPN now calls C weren't centers that season. So a big is defined by his own stats before the game: **rebounds + blocks per 36 minutes ≥ 11.5**. The cutoff best reproduces ESPN's season-specific C label on 2017-18 to 2025-26 (3,242 player-seasons with 500+ minutes: 90.6% agreement, 73% of those flagged were centers, 64% of centers found). It was set from positions and box-score totals only, no outcomes.

**Events:** as test 4, with clean events (the erratum under test 4: the teammate has games before the absence and games with the returning player). The returning regular (T, 20+ minutes over his last 10 games, 5+ straight team games missed) is a big over his last 10 games before the absence. The teammate (P) is a big over his games before the return, and his minutes during the absence exceed his minutes before it by ≥ 6. Positions play no part. Target, today's rule and priors as in tests 2–5 (`scripts/teammate-return-events.ts`): the prior is the previous season's average from the same data.

**Model (minutes only):** today's projection is minutes × rate × trend. The model keeps the rate and moves only the minutes: `pred = today × (m − λ (m − m_with)) / m`. Here m is today's minutes estimate (the projection's minutes × the recent-minutes trend) and m_with is the same from only the games P played with T. **λ = 0.33, frozen**: the least-squares share for the minutes gap, fitted on the explored clean bigs events of 2017-18 to 2025-26 (52 events). It's not refitted on the test seasons. An event without a minutes estimate is left out and counted.

**Training numbers (2017-26, in-sample, optimistic):** 52 events, FP/G improvement −0.514 per event, per-event SD 2.13. Power at 135 events: about 80% if that holds, about 29% at half of it.

**Data:** ESPN's public box scores (site API `summary`) for every regular-season game of 1993-94 to 2016-17, from each team's schedule. Per-player logs are built from them and cached apart from the 2017-26 cache (`data/local/backtest-boxscores/`, gitignored). League scoring: the anonymized fixture's settings (identical to `docs/LEAGUE.md`). Public, no cookies; at most four requests at a time, with pauses.

**Gate (counts only, before any outcome):** `DRY=1` reports events per season. **Evaluate only if there are ≥ 110 events** (about 70% power at the training effect). Otherwise stop: no outcome is computed, and the seasons stay unseen.

**Comparison (one):** per event |model − actual| − |today − actual|; the mean, with a **95% interval** from 4,000 resamples clustered by player-season (seed 20261121). **Passes** if the interval lies entirely below 0.

**Described, not tested:** by era (1994-95 to 2002-03, 2003-04 to 2009-10, 2010-11 to 2016-17); signed errors; minutes MAE; the same events limited to pairs ESPN labels C today (look-ahead, disclosed).

**Consequence (Jack, Nov 17):**

- **Passes:** production adjusts only bigs (by this stats rule, from the regular's estimated return), in minutes, by λ = 0.33. The guard and forward shares go to 0: no test supports them. This needs rebounds and blocks in production's game logs, and an ADR-064 amendment.
- **Fails:** test 4's adjustment is turned off for everyone (ADR-064 amendment). Fill-ins keep today's projection.
- Either way, the 2026-27 forward checks still run as amended.

**When:** pushed before any fetch. Then fetch, then `DRY=1`, then (if the gate passes) one evaluation. Nothing is tuned or re-run.

### Result (2026-11-17): gate not met (48 events); not evaluated, nothing changes

**Data.** `scripts/fetch-history-boxscores.ts` cached every regular-season box score of 1993-94 to 2016-17 (28,329 records). Validation (team names, dates, which fields are present; never outcomes) found three problems in ESPN's data. Each was handled by a rule decided before any event count, and pushed first (52f15ba, 2ddf4dd):

- **Empty records:** some games exist again under a second id with no players (86 in 1999-00, 50 in 1998-99, a few elsewhere). Dropped. After this, 1998-99 has exactly 725 games, 50 per team.
- **No minutes from 2012-13:** every game involving Chicago or New Orleans has "--" for minutes on both sides. In 51 player-games, a player with stats lacks minutes beside teammates who have them. The event code counts a game as played only with minutes, so such a player would look absent. A side where any player with stats lacks minutes is treated as missing; a missing game can't create an absence. Chicago and New Orleans are therefore absent for 2012-13 to 2016-17, and the other teams keep 75–77 of 82 games.
- **Coverage elsewhere:** a few games have no box score (1993-94 and 1995-96 to 1999-00, at most 27 games a season). 2000-01 to 2011-12 are complete.

**Gate (`DRY=1`, counts only).** 11 events (1994-95 to 2002-03), 19 (2003-04 to 2009-10) and 18 (2010-11 to 2016-17): **48, below the gate of 110.** As registered, the test stops. **No outcome was computed**, so these seasons remain unseen for outcomes.

**Why so few (counts only):**

| Per season         | Regulars back from 5+ missed games | Of them bigs | Big-for-big events | Minutes up ≥ 6 |
| ------------------ | ---------------------------------- | ------------ | ------------------ | -------------- |
| 1994-95 to 2002-03 | 62                                 | 7.9          | 5.7                | 1.2            |
| 2003-04 to 2009-10 | 80                                 | 8.9          | 5.1                | 2.7            |
| 2010-11 to 2016-17 | 63                                 | 7.4          | 6.4                | 2.6            |
| 2017-18 to 2025-26 | 121                                | 17.1         | 13.2               | 5.8            |

Long absences were about half as common before 2017, and a backup big's minutes rose ≥ 6 less often.

**Broader sets, checked on the explored 2017-26 seasons only:** dropping the minutes condition gives ~131 events in these seasons, but the training effect shrinks (−0.33 FP/G, effect/SD 0.19). Power would be about 58% if it held and 19% at half. No design these data allow reaches useful power, so none is pre-registered.

**Consequence:** the pre-registration covers a pass and a fail, not a gate miss. No test supports a teammate-return adjustment: test 4 doesn't pass on clean events (erratum), and test 6 couldn't be run. Whether test 4's model stays in production is Jack's decision.

- **Decided (Jack, Nov 19):** test 4's adjustment is turned off for everyone (ADR-064). Fill-ins keep today's projection. The 2026-27 forward checks still run as amended.

## Pre-registration: teammate returns, test 7 — every big beside a returning big, next 10 games (2026-11-19, before any outcome)

**Why another test:** Jack (Nov 19) still holds that a returning big costs the bigs behind him, even if the effect is small, and asked whether the approach itself could be better. A review of tests 1–6 found that their designs threw away most of the evidence:

- **Too narrow:** "minutes up ≥ 6" kept 48 of the 132 big-for-big events in the unseen seasons. The minutes model doesn't need that filter: its correction is λ × (today's minutes − minutes with him), which is near 0 when his minutes didn't move.
- **Too long a horizon:** rest-of-season FP/G averages the return's effect with everything after it. The live projection's minutes trend catches the drop within a few games, so the error to correct is concentrated right after the return.
- **Too long an absence:** 5+ missed games was test 1's choice, never compared; 3+ games still shifts the projection.
- **Kept:** clean events, bigs by their own stats (no look-ahead labels), the minutes-only model, and λ = 0.33 frozen (test 6), so nothing is refitted.

**How the design was chosen (explored seasons only, disclosed):** on 2017-18 to 2025-26, already explored, about ten variants were compared (absence 3/4/5+ games, regular 15/20+ minutes, minutes-rise filter or none, next 10 games or rest of season, FP or minutes). This one had the highest effect per unit of noise. Choosing the best of ten flatters it, so the training numbers below are optimistic.

- **Training (2017-26, explored, optimistic):** 184 events. Per event, FP/G over the next 10 games: model − today **−0.382**, effect/SD 0.28; minutes −0.439, effect/SD 0.32. Today's projection ran **+1.85 FP/G high** for these bigs.
- **Not uniform:** the gain comes from 2017-18 to 2022-23. In 2023-24 to 2025-26 it is about zero (+0.09, +0.14, −0.18 FP/G by season), as test 5 also found.
- **Counts on the unseen seasons:** while comparing variants, event counts were read from the 1994-2017 box scores (counts only; no outcome computed or printed): about 215 for this design. The exact count comes from `DRY=1` after this is pushed.
- **Power at ~215 events:** about 98% if the training effect holds, about 54% at half of it.

**Events (`scripts/teammate-return-events.ts` with `minMissed: 3`, clean events):**

- **The returning regular (T):** 20+ minutes over his last 10 games; misses **3+** straight team games; plays again for the same team (game R). A big over his last 10 games before the absence: rebounds + blocks per 36 ≥ 11.5 (test 6's cutoff).
- **The teammate (P):** on T's team at R; 10+ games before R this season, 3+ during the absence, 10+ after. Has games before the absence and games with T. A big over his games before R. **No minutes-rise condition.**
- **As of R's day:** only games before R count. An event without a minutes estimate is left out and counted.

**Target:** P's mean over his **next 10 games** from R: FP/G (league scoring from the anonymized fixture, identical to `LEAGUE.md`), and minutes.

**Today's rule (baseline):** `perGameProjection` from all his games so far, the previous season as prior. This is production now that test 4's adjustment is off. It's an adjustment, not a full projection model, so ESPN's projection isn't a baseline (CLAUDE.md).

**Model:** test 6's, unchanged: `pred = today × (m − λ (m − m_with)) / m`, with m his minutes estimate (projection minutes × minutes trend), m_with the same from only games with T, and **λ = 0.33**.

**Data:** 1994-95 to 2016-17, the box scores test 6 cached and cleaned (no test has computed an outcome from them). 1993-94 is only a prior.

**Comparisons, in a fixed sequence (each at 95%, which keeps the overall error at 5%):**

1. **FP/G over the next 10 games** decides shipping. Per event |model − actual| − |today − actual|; the mean, with a 95% interval from 4,000 resamples clustered by player-season (seed 20261122). Passes if the interval lies entirely below 0.
2. **Minutes over the next 10 games,** tested only if 1 passes, the same way: does the mechanism hold, not just the points?

**Described, not tested:** by era (as test 6); absences of 5+ games only; minutes up ≥ 6 only; pairs ESPN labels C today (look-ahead, disclosed); the rest-of-season horizon; signed errors.

**Consequence:**

- **1 passes:** the adjustment comes back in this form, in its own PR with an ADR-064 amendment. When a big regular's estimated return is known, each big teammate (by this stats rule) has his minutes moved by λ = 0.33 toward his minutes with the regular, at his current rate, for his next 10 games from the return; after that, today's projection. It applies in the simulator, `teamValue`, the week projection and the card. Guards and forwards get nothing. It needs rebounds and blocks in production's game logs.
- **1 fails:** the adjustment stays off, and these seasons are used up for this question. What's left is forward data (about 20 such events a season from 2026-27), judged between seasons.

**When:** pushed before anything else is run. Then `DRY=1` (counts only), then one evaluation. Nothing is tuned or re-run.

### Result (2026-11-19): not passed (just); the adjustment stays off

One evaluation (`scripts/backtest-teammate-return-7.ts`, pre-registration pushed at 948a1dd). `DRY=1` first: 79, 59 and 77 events (by era), **215** in all (183 player-seasons), none without a minutes estimate.

| Comparison             | n         | MAE today | MAE model | Model − today | 95% CI (by player-season) |
| ---------------------- | --------- | --------- | --------- | ------------- | ------------------------- |
| 1. FP/G, next 10 games | 215 (183) | 5.09      | 4.94      | −0.145        | [−0.306, +0.004]          |

The interval's top is just above 0, so **1 does not pass**, and 2 (minutes) is not tested. Per the pre-registration, the adjustment stays off and these seasons are used up for this question.

**Described, not tested:**

| Events                                 | n   | FP: model − today | Minutes: model − today | Signed FP today → model | Signed minutes today → model |
| -------------------------------------- | --- | ----------------- | ---------------------- | ----------------------- | ---------------------------- |
| All                                    | 215 | −0.145            | −0.261                 | +0.80 → +0.09           | +1.17 → +0.26                |
| 1994-95 to 2002-03                     | 79  | +0.031            | −0.075                 | +1.38 → +0.90           | +1.00 → +0.36                |
| 2003-04 to 2009-10                     | 59  | −0.273            | −0.241                 | +0.43 → −0.42           | +1.33 → +0.19                |
| 2010-11 to 2016-17                     | 77  | −0.227            | −0.466                 | +0.49 → −0.35           | +1.21 → +0.21                |
| Absences of 5+ games                   | 132 | −0.144            | −0.323                 | +1.31 → +0.51           | +1.56 → +0.56                |
| Minutes up ≥ 6 during the absence      | 83  | −0.365            | −0.528                 | +0.40 → −0.89           | +0.97 → −0.68                |
| Pairs ESPN labels C today (look-ahead) | 89  | −0.379            | −0.514                 | +0.46 → −0.46           | +1.48 → +0.32                |
| Rest of season instead of next 10      | 215 | −0.142            | —                      | +0.48 → −0.23           | —                            |

- **The mechanism shows up:** in every era, today's projection overstated these bigs' minutes over the next 10 games by 1.0–1.3 a game, and the model removed most of that. This matches 2017-26.
- **The points gain is small:** −0.145 FP/G per affected big (MAE 5.09 → 4.94, 3%), about 40% of the explored seasons' effect, which the pre-registration flagged as optimistic. Part of the minutes drop doesn't reach points: these bigs score a little more per minute when they play less.
- **What it means:** the direction Jack expects holds in 32 seasons of data, but the size is about 0.15 FP/G for one or two players on a team, for 10 games. That's too small for this test to confirm at 95%, and too small to change a decision. No unseen seasons are left; the 2026-27 forward checks continue.

## Pre-registration: teammate absences by impact — a projection that knows who's missing (2026-11-19, before any held-out run)

**Jack's theory (Nov 19):** when a player misses games, from 1 game to the whole season, his teammates produce more, and more so when he's a star (Curry, LeBron, Duren) than a role player. The return is the mirror image. Modern seasons are preferred, since the game has changed.

**Why this isn't a repeat of what failed:** ADR-031 and the Oct 29 test A boosted tonight's projection for absent teammates' minutes, and both failed even in exploration. Tests 1–7 looked only at long absences and the games after. This candidate differs in three ways:

- **Impact, not minutes:** an absent teammate counts by his share of the team's fantasy points, and only the part above a floor. Stars carry most of the weight; role players carry little or none.
- **Regulars only:** players who left the rotation or the team no longer count as "absent" for the rest of the season, as they did in the exploration's first try.
- **Both directions in one model:** each of the player's earlier games is divided by its own context factor, so his projection is built from full-strength games. Tonight's factor then multiplies it. A long absence is no longer counted twice: once in his inflated recent games and again in the boost. After the star returns, the factor is 1, so the inflated games are discounted (the Paul Reed case).

**Model (`scripts/teammate-context.ts`, `scripts/backtest-teammate-context.ts`):**

- **Context factor of a game for player P:** 1 + k × min(0.6, Σ over absent regulars T of max(0, share_T − floor) × (s if T is in P's position group, else 1)).
- **Absent regular T:** 20+ minutes a game over his last 10 (5+ games this season), his latest game for this team, didn't play. A teammate whose next game is for another team was traded; in production the roster says so.
- **share_T:** T's FP/G over his last 10 games ÷ the team's FP per game over its last 10.
- **Prediction:** `perGameProjection` from P's earlier games, each game's FP and minutes divided by its factor, then × tonight's factor.
- **Settings, frozen:** k 0.75, floor 0.10, s 2.

**Baseline:** `perGameProjection` from his games as they were (minutes × rate, prior, minutes trend), as in tests 1–7. Game environment and opponent defense multiply the model and the baseline alike, so both leave them out. For an adjustment, CLAUDE.md's baseline is the production rule it changes.

**Exploration (2017-18, 2018-19, 2025-26; disclosed):**

- 2025-26 was already the Oct 27/29 exploration season for teammate absences.
- About 40 settings were compared: boost only vs de-inflate and boost; FP only vs FP and minutes; all absences vs regulars only; floors 0 to 0.12; k 0.25 to 1.5; s 1 or 2. The lowest MAE was chosen. The grid was flat near the choice (−0.015 to −0.020), but choosing among 40 still flatters it.
- What the exploration showed (actual − today's projection, FP): nobody out −0.4; a star's first game out (share ≥ 0.18) +2.7 (+19%), +3.8 for the same position; a star out 11+ games still +1.9. It rises with the absent player's share: under 12% 0.0, 12–16% +1.0, 16–20% +1.8, 20–25% +1.9, over 25% +3.0.
- **The chosen model on the exploration seasons:** MAE −0.020 [−0.030, −0.010] per player-game; squared error −1.02 [−1.26, −0.78]; after a star's return −0.076 [−0.101, −0.052]. By season: −0.001, −0.020, −0.035.

**Held out: 2019-20 to 2024-25** (priors 2018-19 to 2023-24, from the cache `fetch-history.ts` built).

- **Disclosure:** tests 2–5 used these seasons for return events (a fill-in's rest-of-season FP/G). The Nov 17 exploration described fill-ins' FP/G during long absences in aggregate. 2024-25 was the held-out season of the Oct 29 projection tests (other questions).
- **Never computed on them:** any game-by-game comparison of an absence-aware projection with today's.

**Point in time:** past absences come from box scores. Tonight's absences come from who didn't play; production would read the injury report, which misses late scratches, so this is an upper bound. The "already ongoing" variant below, which counts only absences known the day before, is the lower bound.

**Comparisons, in a fixed sequence, each at 95% (overall error 5%):** per player-season, the mean of model − today; the mean of those, with a normal 95% interval. A comparison passes if the whole interval is below 0, and a later one is tested only if every earlier one passed.

1. **Absolute error, every player-game.** This decides shipping, as in every projection test.
2. **Squared error, every player-game:** weekly totals and the simulator use the projection as a mean.
3. **Absolute error, games after a star's return:** a teammate with share ≥ 0.18 missed 3+ of P's last 10 games and plays tonight. This is Jack's original question.

**Described, not tested:** by season; a star's games 1–3 out, and 4+; star out, same position group; no regular out; only absences already ongoing; centers after a star's return; signed errors throughout.

**Power:** about 3,000 player-seasons give an interval of about ±0.007. At the exploration effect (−0.020) it passes almost surely; at half of it, about 80%.

**Consequence:**

- **1 passes:** the projection becomes context-aware, in its own PR with an ADR (superseding ADR-031's "no teammate role boost"). Each player's past games are de-inflated by who was out. Today's and future games get the factor from the injury report: OUT players, through their estimated return. This applies to Today, Matchup, the week projection, `teamValue` and the simulator. It needs every team's game logs nightly, to know who was out in each past game. Test 4/7's event model stays off; this replaces it.
- **1 fails:** nothing ships, and these seasons are used up for this question.

**When:** pushed before anything else is run. Then `DRY=1` (counts only), then one evaluation. Nothing is tuned or re-run.

### Result (2026-11-19): passed, all three; ships

One evaluation (`scripts/backtest-teammate-context.ts`, pre-registration pushed at 43bcdc9). `DRY=1` first: 19,580 to 23,455 player-games a season (463–521 players), 132,968 in all. A star was out in 25,073 of them, and a star had just returned in 15,260.

| Comparison                                     | n (player-seasons) | Model − today | 95% CI           |
| ---------------------------------------------- | ------------------ | ------------- | ---------------- |
| 1. Absolute error, every player-game           | 132,968 (2,998)    | −0.036        | [−0.044, −0.029] |
| 2. Squared error, every player-game            | 132,968 (2,998)    | −1.388        | [−1.616, −1.160] |
| 3. Absolute error, games after a star's return | 15,260 (1,677)     | −0.097        | [−0.114, −0.081] |

All three intervals lie below 0. **The context-aware projection ships**, per the pre-registration.

**Described, not tested:**

| Games                                            | n      | MAE: model − today (95% CI) | Signed error today → model (FP) |
| ------------------------------------------------ | ------ | --------------------------- | ------------------------------- |
| 2019-20                                          | 19,580 | −0.028 [−0.043, −0.013]     | −0.49 → −0.35                   |
| 2020-21                                          | 20,294 | −0.023 [−0.040, −0.006]     | −0.56 → −0.36                   |
| 2021-22                                          | 23,160 | −0.045 [−0.064, −0.027]     | −0.52 → −0.34                   |
| 2022-23                                          | 23,053 | −0.048 [−0.065, −0.030]     | −0.47 → −0.32                   |
| 2023-24                                          | 23,426 | −0.020 [−0.042, +0.003]     | −0.59 → −0.36                   |
| 2024-25                                          | 23,455 | −0.052 [−0.072, −0.032]     | −0.50 → −0.31                   |
| Star out, his games 1–3                          | 13,799 | −0.033 [−0.078, +0.011]     | −2.57 → −1.06                   |
| Star out, games 4+                               | 12,213 | −0.019 [−0.062, +0.024]     | −1.75 → −0.82                   |
| Star out, same position group                    | 8,173  | −0.128 [−0.209, −0.047]     | −3.14 → −1.49                   |
| No regular out                                   | 32,612 | −0.066 [−0.074, −0.057]     | +0.76 → +0.50                   |
| Only absences already ongoing (known day before) | 84,748 | −0.031 [−0.041, −0.021]     | −0.96 → −0.64                   |
| Centers after a star's return                    | 2,378  | −0.186 [−0.232, −0.140]     | +0.73 → +0.22                   |

- **Jack's theory holds:** with a star out, teammates beat today's projection by 2.6 FP in his first three games out (3.1 at his position). Today's projection misses it, and the model takes away more than half of the miss. After the star returns, today's projection runs high, most of all for centers (+0.73). The model brings that to +0.22.
- **Held up out of sample:** the held-out effect (−0.036) is larger than the exploration's (−0.020), and every season improves (5 of 6 intervals below 0).
- **Size:** about as large as minutes × rate (−0.038 on its held-out season), the biggest projection change shipped so far; opponent defense gained −0.010. Most of it comes from games where it matters: stars out, stars back, full-strength nights.
- **Still conservative:** the model removes about half of the bias in star-out games. A stronger factor might do better, but that would be a new test; nothing here is retuned.
- **Production:** the lower bound (absences already known the day before) still gains −0.031, so most of the benefit doesn't depend on late scratches.

### Pre-registration: re-run on the full shipped stack, on unseen seasons (2026-11-20, before any run on them)

**Why:** two of Jack's caveats on the result above (Nov 19).

- **The layers were left out:** game environment and opponent defense multiplied neither side. They might already capture part of what the context model does. A star's absence lowers his team's implied total and changes how opponents' defenses look, so the gain could shrink once both sides carry them.
- **Fresh seasons:** tests 2–5 had used 2019-20 to 2024-25 for other questions.

Jack chose (Nov 19) to decide on unseen seasons now, and to confirm on 2026-27 once the model ships.

**Data: 2010-11 to 2016-17**, the box scores test 6 cached and cleaned (`backtest-boxscores`).

- **Never used for a game-level comparison.** Test 7 used their big-for-big return events (77 events, bigs' next 10 games) and test 6 counted events. Both are disclosed.
- **CHI and NO** are absent from 2012-13 on (no minutes in ESPN's box scores; test 6's rule).
- **The prior** is each player's previous season from the same data, as in #208.
- **Positions** are ESPN's current labels, guard/forward/center only (as in test 6). The context model's position groups and the defense table both use them; production keys defense by five positions.
- **An older game** than 2019-25: slower pace, fewer threes, fewer rest days. Jack accepted the era.

**Game lines:** ESPN's core API, the median closing line over the books it lists (`parseGameOdds`, which now skips the opening line, consensus and in-game books), fetched by `scripts/fetch-history-odds.ts`. ESPN has no lines for 2010-11 or 2011-12, so environment is 1 on both sides there. Coverage by season is reported with the result. Lines are pregame inputs, not outcomes.

**Both sides carry the shipped layers (`scripts/backtest-teammate-context-2.ts`):**

- **Environment:** (team's implied total ÷ the mean implied team total of earlier days)^0.75. The mean counts once 40+ team-games have a line. A game without a line gets 1.
- **Opponent defense:** per opponent and position group, f = (n·r + 200) / (n + 200), where r = actual ÷ predicted-before-defense over earlier days' player-games. Same-day games don't see each other, and it starts at 1 each season.
  - **Each side learns its own table from its own predictions:** today's from today's, the model's from the model's. That's how production would run once the model ships, since the nightly table divides only `matchup_factor` out of the logged projection.
- **Not included:** the props blend (no player-prop history for these seasons) and DARKO (not wired into projections).

**Model:** unchanged from the test above: k 0.75, floor 0.10, same position ×2, cap 0.6, regulars 20+ minutes. The code moved into `scripts/teammate-context.ts` and reproduces #208 exactly: the recorded script, and the new harness with no layers on 2019-25 (`CHECK=1`: −0.036 [−0.044, −0.029]).

**Gate (counts only):** ≥ 60,000 player-games, or nothing is evaluated.

**Comparisons, fixed sequence, each at 95%:** per player-season, the mean of model − today; the mean of those, with a normal 95% interval.

1. **Absolute error, every player-game**, environment and defense on both sides. This decides.
2. **Squared error,** the same.
3. **Absolute error, games after a star's return,** the same.

**Described, not tested:**

- 2010-17 with no layers, environment only, and defense only;
- by season, and games with a line;
- star out (games 1–3), and same position group;
- no regular out;
- only absences already ongoing;
- centers after a star's return;
- 2019-25 under every set of layers (#208's seasons, already used).

**Consequence (Jack, Nov 19):**

- **1 passes:** the context-aware projection ships with its switch on, after the participation tracking (plan Phase 2) is in. The 2026-27 forward check is then pre-registered on logged pregame projections and real pregame statuses, judged once on Jan 15, 2027.
- **1 fails:** it isn't switched on. The result goes to Jack. The participation tracking ships anyway.

**When:** pushed before any run on 2010-17. Then `DRY=1` (counts only), then one evaluation. Nothing is tuned or re-run.

#### Result (2026-11-20): passed, all three; the model ships with its switch on

One evaluation (`scripts/backtest-teammate-context-2.ts`, pre-registration pushed at e921194).

**Game lines** (`fetch-history-odds.ts`, counts only, before the run): ESPN has none for 2010-11 or 2011-12. It has one for 100% of games in 2012-13 to 2016-17, and 93–100% in 2019-20 to 2024-25.

**`DRY=1`:** 18,307 to 22,803 player-games a season, **141,303** in all (gate met), 100,193 of them with a line.

| Comparison (2010-11 to 2016-17, environment + defense on both sides) | n (player-seasons) | Model − today | 95% CI           |
| -------------------------------------------------------------------- | ------------------ | ------------- | ---------------- |
| 1. Absolute error, every player-game                                 | 141,303 (3,018)    | −0.014        | [−0.019, −0.010] |
| 2. Squared error, every player-game                                  | 141,303 (3,018)    | −0.539        | [−0.641, −0.436] |
| 3. Absolute error, games after a star's return                       | 10,242 (1,268)     | −0.061        | [−0.077, −0.045] |

All three intervals lie below 0. **Per the pre-registration, the context-aware projection ships with its switch on**, after the participation tracking (#210, merged Nov 20).

**Described, not tested:**

| Games                                             | n       | MAE: model − today (95% CI)                            | Signed error today → model |
| ------------------------------------------------- | ------- | ------------------------------------------------------ | -------------------------- |
| 2010-17, no layers                                | 141,303 | −0.010 [−0.015, −0.006]                                | −0.26 → −0.15              |
| 2010-17, environment only                         | 141,303 | −0.012 [−0.017, −0.007]                                | −0.17 → −0.07              |
| 2010-17, defense only                             | 141,303 | −0.012 [−0.017, −0.008]                                | −0.24 → −0.17              |
| 2010-17, both (the test)                          | 141,303 | −0.014 [−0.019, −0.010]                                | −0.17 → −0.10              |
| By season, 2010-11 … 2016-17                      | 18–23k  | −0.016, −0.007, −0.008, −0.009, −0.017, −0.021, −0.024 | —                          |
| Star out, his games 1–3                           | 9,194   | +0.005 [−0.038, +0.048]                                | −2.08 → −0.84              |
| Star out, same position group                     | 5,495   | −0.039 [−0.124, +0.046]                                | −2.68 → −1.39              |
| No regular out                                    | 57,488  | −0.037 [−0.042, −0.032]                                | +0.65 → +0.49              |
| Only absences already known the day before        | 68,929  | −0.006 [−0.017, +0.004]                                | −0.74 → −0.53              |
| Centers after a star's return                     | 1,759   | −0.082 [−0.116, −0.048]                                | −0.57 → −0.94              |
| 2019-25 (#208's seasons), no layers               | 132,968 | −0.036 [−0.044, −0.029]                                | −0.52 → −0.34              |
| 2019-25, both layers                              | 132,968 | −0.045 [−0.053, −0.038]                                | −0.34 → −0.22              |
| 2019-25, both layers, games after a star's return | 15,260  | −0.119 [−0.136, −0.102]                                | +0.65 → +0.15              |

- **The layers don't absorb it:** environment and defense make the gain larger, on both sets of seasons (2010-17 −0.010 → −0.014; 2019-25 −0.036 → −0.045). A likely reason: a star's absence lowers his team's implied total, which pulls everyone's projection down, while the context model moves the teammates who take on his role back up.
- **Smaller in the older game:** −0.014 against −0.045 in 2019-25. Possibly fewer rest days and different rotations then, the era difference Jack expected. Every 2010-17 season leans the same way (four of seven intervals below 0).
- **Star-out games:** the model halves today's bias (−2.08 → −0.84), but per-game MAE there doesn't move in 2010-17. Most of the gain is in the full-strength games and the returns: no regular out −0.037, a star back −0.061.
- **Known the day before only:** −0.006, not separable from 0 in 2010-17 (−0.031 in 2019-25). In the older game most of the gain needs tonight's actual absences, so the participation tracking and NBA.com's inactive list (#210) matter.
- **Centers after a star's return:** better on MAE, but the signed error goes from −0.57 to −0.94. The model takes back too much from centers in that era. That's for the between-seasons refit, not a change now.
- **Forward check:** pre-registered at ship on 2026-27's logged pregame projections (real pregame statuses), judged once on Jan 15, 2027.

### Pre-registration: forward check on 2026-27 (2026-11-20, at ship, before any 2026-27 outcome)

**Why:** both tests above used past seasons, box scores for who sat, and last season as the prior. This check uses production as it runs: ESPN's preseason projection as the prior, ESPN and NBA.com statuses as known at each snapshot, and the live environment and defense. No 2026-27 outcome had been compared when this was written: the context model wasn't attached to any player yet (ADR-069; it waits for the season's box scores).

**Data:** `pregame_projections`, snapshot `pregame` (22:00 UTC), with `game_results` for the players who played.

- **Window:** every game from the first day a logged row has `context_factor` (the first nightly with the season's box scores; the date is reported) through games played Jan 14, 2027.
- **Both projections at the same moment:** `model_fppg` (with the model) and `context_free_fppg` (the same projection without de-inflation or factor).
- **Players:** league-rostered players and the free agents the snapshot logs (as the props test).

**Comparison (one):** per player, the mean of |model − actual| − |context-free − actual| over his games. The mean of those, with a normal 95% interval. **Passes** if the whole interval is below 0.

**Described, not tested:**

- games with a factor above 1;
- games where the two differ only by de-inflation (factor 1);
- signed errors;
- the late-scratch count over the window (Settings' "Who played").

**When:** judged once, on Jan 15, 2027. The evaluation reads production's tables, so it's built as a Model-page job before then, with this comparison unchanged.

**Consequence (Jack, Nov 17):** the result feeds the between-seasons refit of k, floor and same-position weight (with 2026-27 added to the history). The model isn't pulled mid-season. If it fails, Jack is told, with the described rows.

## Pre-registration: the context model, last season's games and opponents' absences (2026-11-20, before any run)

**Why:** two gaps Jack found on Paul Reed's card (Nov 19).

- **Last season's games.** Jalen Duren has played about one game this season. A teammate counts only after 5 games, so the model ignores him completely:
  - no boost for Reed while Duren is out;
  - Reed's past games aren't de-inflated;
  - no drop when Duren returns.

  Jack: use last season's data for players like him.

- **Opponents' absences.** Kawhi Leonard or Scottie Barnes sitting changes nothing for Toronto's opponents. A missing opposing star might raise a player's output (a weaker opponent) or lower it (a slower game).

Two tests, each deciding only its own change.

**Data: 2019-20 to 2024-25** (Jack, Nov 19: the best data without the era bias of 2003-10).

- **Disclosure:**
  - these seasons judged the current model (#208 held out, #211 described);
  - the current model was chosen on the exploration seasons next to them (2017-18, 2018-19, 2025-26);
  - tests 2–5 used them for return events.
- **Neither question has been computed on any season.** Each compares the change with the current model on the same games.
- **Priors:** last season's logs from the same cache (2018-19 to 2023-24).
- **Lines and the rest:** game lines `odds-2020..2025.json`; positions `positions-{season}.json`; league scoring from the anonymized fixture.

**Baseline for both: the shipped stack**, i.e. the context model as frozen × environment × opponent defense, each side learning its own defense table from its own predictions (#211's harness). New script: `scripts/backtest-teammate-context-3.ts`.

**Harness check (done before this was pushed):** with neither change, the script reproduces #208 on 2019-25 with no layers (−0.036) and #211's described row with both layers (−0.045). Those are recorded results, not the new questions.

### Test 1: last season's games

**The change:** a player's last-10 window (his share, his minutes, the 5-game minimum) reaches back into his last-season games **for the same team** (`gamesBefore` in `lib/nba/context.ts`). Everything else is unchanged:

- k 0.75, floor 0.10, same position ×2, cap 0.6, rotation 10+ minutes, regulars 20+;
- the team side: 5+ team games this season, and the team's last 10 this season;
- **nothing is fitted.**

**Point in time:**

- Last season's games are before every game.
- Who counts uses the box scores' future roster information only as the current model already does: a teammate whose next game is for another team was traded. A player with no game yet this season appears only if he plays for the team later in the season.
- **Disclosed:** production uses ESPN's roster instead, so it also counts players out for the whole season, whom the backtest can't see.

**Affected player-games:** where the change moves the raw projection (tonight's factor, or an earlier game's).

**Gate (`DRY=1`, counts only):** ≥ 10,000 affected player-games, or it isn't evaluated.

**Comparisons, fixed sequence, each at 95%:** per player-season, the mean of change − shipped; the mean of those, with a normal 95% interval.

1. **Absolute error, affected player-games** (environment and defense on both sides). This decides.
2. **Squared error,** the same.

**Described, not tested:**

- every player-game;
- games where tonight's factor changes;
- games where only earlier games change (de-inflation, and the returns);
- his first 10 games of the season;
- same position group tonight;
- by season.

### Test 2: opponents' absences

**The change:** the projection × `1 + k × min(0.6, Σ over the opponent's regulars out of max(0, share − 0.10) × (s if in his position group, else 1))`.

- The opponent's regulars and absences use the same rules and code as teammates' (`absencesByGame`, the opponent's side).
- **k may be negative.**

**Fitted before the test, on the exploration seasons only** (2017-18, 2018-19, 2025-26; `FIT=1`):

- **Grid:** k from −0.50 to +0.50 in steps of 0.05; s 1 or 2.
- **Measure:** the overall MAE of the shipped stack × the factor, each grid point learning its own defense table.
- **Choice:** the lowest MAE, then frozen.
- **The full grid is recorded** with the result, before `DRY=1`. If the best k is 0, test 2 is recorded as "no effect found" and not evaluated.

**Affected player-games:** an opponent's regular above the floor (20+ minutes, share over 0.10) is out.

**Gate (`DRY=1`, counts only):** ≥ 20,000 affected player-games.

**Comparisons, fixed sequence, each at 95%:**

1. **Absolute error, affected player-games.** This decides.
2. **Squared error,** the same.

**Described, not tested:**

- every player-game;
- an opposing star out (share ≥ 0.18);
- an opposing regular in his group out;
- by season;
- both changes together, every player-game.

### Consequences (Jack, Nov 19)

- **A test passes** (its comparison 1): the change ships behind the context model, with production's own data:
  - **test 1:** last season's game logs for players with fewer than 10 games this season, fetched by the nightly;
  - **test 2:** the opponent's regulars and statuses, already loaded.

  The 2026-27 forward check gains it as a described row, written before any 2026-27 outcome is computed for it.

- **A test fails:** that change doesn't ship. The card keeps saying why a player isn't counted (#220). Jack is told, with the described rows.

**When:** this is pushed first. Then the test 2 fit (exploration seasons), recorded. Then `DRY=1` (counts only). Then one evaluation. Nothing is tuned or re-run on 2019-25.

### Test 2 fit (2026-11-20, exploration seasons only; pre-registration pushed at c2bf67c)

`FIT=1` on 2017-18, 2018-19 and 2025-26: 67,109 player-games, shipped stack × the opponent factor. MAE against k = 0 (9.2468):

| k     | s = 1   | s = 2   |
| ----- | ------- | ------- |
| −0.50 | +0.0113 | +0.0217 |
| −0.30 | +0.0029 | +0.0064 |
| −0.20 | +0.0006 | +0.0019 |
| −0.15 | −0.0001 | +0.0005 |
| −0.10 | −0.0004 | −0.0002 |
| −0.05 | −0.0004 | −0.0004 |
| 0     | 0       | 0       |
| +0.05 | +0.0006 | +0.0008 |
| +0.10 | +0.0014 | +0.0020 |
| +0.20 | +0.0038 | +0.0059 |
| +0.30 | +0.0072 | +0.0115 |
| +0.50 | +0.0171 | +0.0280 |

(Every 0.05 step was run; the rows left out lie between their neighbours.)

**Frozen: k = −0.10, s = 1.**

- **The sign:** an opposing regular sitting slightly lowers a player's output; a slower or less competitive game outweighs the weaker opponent.
- **The size:** the best gain over k = 0 is −0.0004 FP/game, so the grid is nearly flat around 0. The test runs as registered.

**Order slip:** `DRY=1` ran right after the fit, before this record was committed (a failed edit). The fit had already printed, and DRY's counts don't depend on k or s (affected = an opposing regular out). So the counts couldn't have informed the fit, nor the fit the counts.

**`DRY=1` (counts only):**

| Season  | Player-games | Test 1 affected (tonight's factor changes) | Test 2 affected (opposing star out) |
| ------- | ------------ | ------------------------------------------ | ----------------------------------- |
| 2019-20 | 19,580       | 11,668 (7,085)                             | 10,419 (3,301)                      |
| 2020-21 | 20,294       | 13,001 (8,289)                             | 12,681 (4,045)                      |
| 2021-22 | 23,160       | 16,402 (8,146)                             | 13,850 (5,365)                      |
| 2022-23 | 23,053       | 17,664 (8,130)                             | 13,449 (4,861)                      |
| 2023-24 | 23,426       | 17,076 (6,939)                             | 13,932 (4,523)                      |
| 2024-25 | 23,455       | 17,523 (9,543)                             | 14,570 (4,344)                      |

Test 1: **93,334** affected (gate 10,000: met). Test 2: **78,901** (gate 20,000: met).

- **Why test 1 touches so many games:** its window reaches into last season for every player with fewer than 10 games this season, so nearly every game in the first weeks moves a little, plus every game of a team with a long-injured regular.

### Result (2026-11-20): both pass comparison 1; test 2 fails comparison 2

One evaluation (`K_OPP=-0.1 S_OPP=1`, after 465f9df).

| Comparison (2019-20 to 2024-25, environment + defense on both sides) | n (player-seasons) | Change − shipped | 95% CI                                 |
| -------------------------------------------------------------------- | ------------------ | ---------------- | -------------------------------------- |
| **Test 1, last season's games:** 1. absolute error, affected         | 93,334 (1,957)     | −0.003           | [−0.005, −0.000] (upper bound below 0) |
| Test 1: 2. squared error, affected                                   | 93,334 (1,957)     | −0.020           | [−0.082, +0.043]                       |
| **Test 2, opponents' absences:** 1. absolute error, affected         | 78,901 (2,984)     | −0.004           | [−0.005, −0.002]                       |
| Test 2: 2. squared error, affected                                   | 78,901 (2,984)     | **+0.159**       | [+0.113, +0.205]                       |

- **Test 1:** comparison 1 passes, just: the upper bound is below 0 but rounds to −0.000. Comparison 2 is not separable from 0.
- **Test 2:** comparison 1 passes. Comparison 2 is **worse**, with its whole interval above 0.

**Described, not tested** (MAE: change − shipped, 95% CI; signed error shipped → change):

| Games                                        | n       | MAE                                            | Signed        |
| -------------------------------------------- | ------- | ---------------------------------------------- | ------------- |
| Test 1, every player-game                    | 132,968 | −0.002 [−0.004, −0.000]                        | −0.22 → −0.24 |
| Test 1, tonight's factor changes             | 48,132  | +0.005 [−0.001, +0.010]                        | −0.31 → −0.29 |
| Test 1, only earlier games change (returns)  | 55,838  | −0.010 [−0.014, −0.005]                        | −0.14 → −0.20 |
| Test 1, his first 10 games                   | 8,661   | +0.013 [−0.000, +0.027]                        | −0.09 → +0.14 |
| Test 1, same position group tonight          | 36,392  | +0.008 [+0.002, +0.013]                        | −0.52 → −0.49 |
| Test 1 by season, 2019-20 … 2024-25          | 12–18k  | −0.003, −0.005, −0.001, −0.006, +0.002, −0.003 | —             |
| Test 2, every player-game                    | 132,968 | −0.001 [−0.002, −0.000]                        | −0.22 → −0.29 |
| Test 2, an opposing star out                 | 26,439  | −0.004 [−0.008, −0.001]                        | −0.73 → −0.98 |
| Test 2, an opposing regular in his group out | 40,368  | −0.003 [−0.006, −0.000]                        | −0.63 → −0.78 |
| Test 2 by season                             | 10–15k  | −0.008, −0.004, −0.001, −0.005, −0.003, −0.002 | —             |
| Both changes together, every player-game     | 132,968 | −0.003 [−0.005, −0.002]                        | −0.22 → −0.31 |

**Reading:**

- **Test 1's gain is in the returns, not the boosts.**
  - **Returns:** games where only earlier games change, i.e. a long-absent regular back and his teammates' past games de-inflated, are −0.010.
  - **Boosts:** games where tonight's factor changes, i.e. a Duren-type regular out, are not better (+0.005). In the same position group they are slightly worse (+0.008).
  - So for players like Duren, the data supports "his teammates drop when he returns", not "they rise while he's out". A likely reason: a team long without a regular has already reshaped its rotation, and last season's share overstates what his absence frees up now.
- **Test 2 looks like a shift, not a signal.**
  - k is negative, so it lowers projections when an opposing regular sits. Fantasy points are skewed right, so lowering projections can cut absolute error while adding bias.
  - That's what happened: squared error is clearly worse (+0.159), and the signed error grows from −0.73 to −0.98 for an opposing star out.
  - The exploration grid was also almost flat (−0.0004 at best).

**Consequence:** as registered, a test passes on comparison 1. Comparison 2 failing for test 2, and the boost side of test 1 not helping, are new information, so the decision goes to Jack before anything ships (pre-registered consequence: "Jack is told, with the described rows"). Not shipping is always allowed under CLAUDE.md's rule.

**Decided (Jack, Dec 7):** neither ships now. Both are tested further: on 2026-27 in the background, and on 2003-04 to 2009-10 (below).

## Pre-registration: the context model's two changes, tested further (2026-12-07, before any run or log)

**Why:** the Nov 20 result left two questions. Test 2 passed on absolute error but got worse on squared error, which looks like a downward shift. Test 1's gain came from the returns, not the boosts. Every modern season has now been used for these questions: 2019-25 judged them, and 2017-19 plus 2025-26 fitted test 2. So both tests need data neither change has seen.

**Three candidates**, each deciding only itself. The baseline for each is the shipped stack: the context model as frozen × environment × opponent defense.

- **1. Last season's games,** exactly as tested on Nov 20 (`gamesBefore`, `prior`).
- **1R. Returns only (new).** Last season's games are used only to divide a player's earlier games by their factor, which is the part that helped on Nov 20. Tonight's factor stays as shipped (no prior windows).
  - **Disclosure:** 1R was defined after seeing the Nov 20 described rows. This is its first test.
- **2. Opponents' absences,** frozen at k −0.10, s 1 (the Nov 20 fit). Nothing is refitted.

**Passing, for every candidate:** comparison 1 (absolute error) **and** comparison 2 (squared error) both have their whole interval below 0. Squared error is now required, so a shift down can't pass on absolute error alone.

### A. Replication on 2003-04 to 2009-10 (box-score seasons)

**Data:**

- Seasons by end year: 2004–2010, with priors 2002-03 to 2008-09.
- Source: `data/local/backtest-boxscores/` (`scripts/fetch-history-boxscores.ts`). No game-level comparison of any model has used these seasons.
- Positions: `positions-{season}.json`.
- ESPN has no game lines for them, so **environment is off on both sides**. Defense is learned day by day per side, as #211.

**Affected player-games:**

- 1 and 1R: the candidate's raw projection differs from the shipped one.
- 2: an opponent's regular above the floor is out.

**Gates (`DRY=1`, counts only):** 1 and 1R need 10,000 affected player-games; 2 needs 20,000.

**Comparisons, per candidate, fixed sequence, each at 95%:** per player-season, the mean of candidate − shipped; the mean of those, with a normal interval.

1. Absolute error, affected player-games.
2. Squared error, affected player-games.

**Described, not tested:**

- every player-game, and by season;
- for 1: tonight's factor changes, only earlier games change, the first 10 games, same position group tonight;
- for 2: an opposing star out, an opposing regular in his group out;
- signed errors.

**The question this adds:** there are no lines here, so the environment factor can't carry an opposing star's absence. Test 2 is judged where Vegas can't already price it in.

**Weight (Jack, Nov 20: the older era is an early read, not the decider):** this replication doesn't ship anything by itself. Its result is reported with B.

**Script:** `scripts/backtest-teammate-context-3.ts` with `SEASONS=boxscores`. This PR adds that switch (environment off) and candidate 1R.

**Harness check, before any run on 2003-10:** on 2010-17 from the same cache, it must reproduce #211's recorded rows, "no layers" −0.010 and "defense only" −0.012. No candidate is computed on 2003-10 before this is on main.

### B. Shadow test on 2026-27 (production, logged before tip)

**What runs:** production computes each candidate every day but uses none of them.

- Each pregame snapshot (`pregame_projections`) logs, next to `model_fppg`, at the same moment and with the same environment and matchup:
  - `prior_fppg` (1);
  - `returns_fppg` (1R);
  - `opp_factor` (2), so 2's projection is `model_fppg × opp_factor`.
- Statuses are the real ones at the snapshot, as for the shipped model: NBA.com inactive > official report Out > ESPN.

**Last season's games in production:** a nightly step fetches each player's 2025-26 game log from ESPN, at most once per player. The team for each game comes from the 2025-26 schedule.

- **Who:** every player with a game this season, plus every player in the league's pool.
- **Window start:** the first pregame snapshot after every such player has been fetched. The date is reported. Before it, 1 and 1R would run on partial priors, so those rows aren't judged.

**Data:** snapshot `pregame` rows with a result in `game_results`. Players: those the snapshot logs (rostered, plus logged free agents).

**Affected player-games:**

- 1 and 1R: the candidate differs from `model_fppg` by more than 0.001 FP.
- 2: `opp_factor` ≠ 1.

**Two looks, 97.5% intervals at each,** so the two together stay at 95%:

- **Look 1:** games through Jan 14, 2027, judged Jan 15 with the context model's forward check.
- **Look 2,** only for a candidate that didn't pass look 1: games through the regular season's last day, judged once after Apr 20, 2027.

**Gate at each look (counts only):** 1,000 affected player-games per candidate, or that candidate isn't judged at that look.

**Comparisons, per candidate, fixed sequence:** as in A (absolute error, then squared error, on affected player-games), on per-player means.

**Described, not tested:**

- every logged player-game;
- signed errors;
- for 1: games where tonight's factor changes;
- for 2: an opposing star out.

**Power, disclosed before any data:**

- The Nov 20 gains were 0.003–0.010 FP a game.
- At about 120 logged player-games a day, look 1 can only find effects several times larger. Even the full season likely can't confirm gains that small.
- So "not separable from 0" is the likely outcome at both looks. What the shadow adds even then is whether production's direction and size match the backtests, with real pregame statuses.

**Consequence (Jack, Dec 7):**

- **A candidate passes B at look 1:** it ships for the rest of 2026-27, in its own PR with an ADR-069 amendment.
- **It passes at look 2:** it ships for 2027-28, with the between-seasons refit.
- **No pass:** it doesn't ship. The card keeps saying who isn't counted and why (#220).
- **Either way,** Jack is told with A's result and the described rows.

**Order:**

1. This is pushed first.
2. Then A's harness check, `DRY=1` (counts only) and one evaluation, recorded.
3. Then B's production code. No 2026-27 outcome is computed for any candidate before look 1.

### Result A (2026-12-07): none of the three passes on 2003-10

One evaluation (`SEASONS=boxscores K_OPP=-0.1 S_OPP=1`, pre-registration merged at 7ed425c).

- **Harness check (before it):** −0.010 and −0.012, as recorded for #211's 2010-17 rows. The 2019-25 check still gives −0.036 and −0.045.
- **`DRY=1`:** 21,728 to 22,638 player-games a season, 156,721 in all. Affected: test 1 **85,983**, 1R **84,910**, test 2 **65,548**. Every gate is met.

| Comparison (2003-04 to 2009-10, defense on both sides, no environment) | n (player-seasons) | Change − shipped | 95% CI           |
| ---------------------------------------------------------------------- | ------------------ | ---------------- | ---------------- |
| **1. Last season's games:** 1. absolute error, affected                | 85,983 (1,609)     | +0.000           | [−0.003, +0.004] |
| **1R. Returns only:** 1. absolute error, affected                      | 84,910 (1,606)     | −0.006           | [−0.009, −0.002] |
| 1R: 2. squared error, affected                                         | 84,910 (1,606)     | **+0.142**       | [+0.044, +0.240] |
| **2. Opponents' absences:** 1. absolute error, affected                | 65,548 (2,987)     | −0.004           | [−0.006, −0.003] |
| 2: 2. squared error, affected                                          | 65,548 (2,987)     | **+0.078**       | [+0.045, +0.111] |

**None passes:**

- 1 fails comparison 1, so 2 isn't tested.
- 1R and 2 pass comparison 1 but get worse on comparison 2, with the whole interval above 0.

**Described, not tested** (MAE: change − shipped, 95% CI; signed error shipped → change):

| Games                                    | n       | MAE                                                    | Signed        |
| ---------------------------------------- | ------- | ------------------------------------------------------ | ------------- |
| 1, every player-game                     | 156,721 | +0.000 [−0.002, +0.002]                                | −0.15 → −0.16 |
| 1, tonight's factor changes              | 50,753  | +0.010 [+0.004, +0.017]                                | −0.11 → −0.07 |
| 1, only earlier games change (returns)   | 53,950  | −0.018 [−0.026, −0.010]                                | −0.17 → −0.25 |
| 1, his first 10 games                    | 7,061   | +0.030 [+0.013, +0.046]                                | +0.30 → +0.59 |
| 1, same position group tonight           | 32,485  | +0.012 [+0.004, +0.020]                                | −0.36 → −0.31 |
| 1 by season, 2003-04 … 2009-10           | 8–15k   | −0.004, +0.002, −0.001, −0.004, +0.015, +0.001, −0.006 | —             |
| 1R, every player-game                    | 156,721 | −0.001 [−0.003, +0.000]                                | −0.15 → −0.20 |
| 1R by season                             | 8–15k   | −0.010, +0.003, +0.003, −0.003, −0.011, −0.008, −0.008 | —             |
| 2, every player-game                     | 156,721 | −0.002 [−0.002, −0.001]                                | −0.15 → −0.19 |
| 2, an opposing star out                  | 24,135  | −0.009 [−0.012, −0.005]                                | −0.54 → −0.73 |
| 2, an opposing regular in his group out  | 28,469  | −0.005 [−0.007, −0.003]                                | −0.44 → −0.56 |
| 2 by season                              | 7–11k   | −0.008, −0.006, −0.006, −0.004, −0.002, −0.004, −0.003 | —             |
| Both changes together, every player-game | 156,721 | −0.001 [−0.004, +0.001]                                | −0.15 → −0.20 |

**Reading:**

- **The same pattern as Nov 20, in a different era.** Every gain on absolute error comes with projections moved down: the signed error gets more negative, and squared error gets worse.
  - **Why this happens:** fantasy points are skewed right, so a lower projection lands nearer the typical game and cuts absolute error. It also misses the big games by more. That's a shift, not better information about who plays more.
  - **Squared error,** now required, catches it.
- **The boosts don't help in either era.** For players like Duren, tonight's factor from last season's games is worse:
  - 2003-10: +0.010, and +0.012 in the same position group;
  - 2019-25: +0.005 and +0.008.
  - And it's clearly worse in a player's first 10 games (+0.030).
- **The returns improve absolute error in both eras** (2003-10 −0.018; 2019-25 −0.010), but as a shift down: −0.17 → −0.25.
- **Opponents' absences:** with no game lines to absorb them, the effect is about the size it was on 2019-25 (opposing star out: −0.009 here, −0.004 there). It is again a shift: −0.54 → −0.73.

**Consequence:** as registered, A ships nothing by itself. B, the shadow test on 2026-27, still runs and decides, with A reported alongside.

### Interim reads of the context model's forward check (amendment, 2026-12-07)

Jack (Dec 7) asked to re-evaluate the shipped changes now. The Model page shows the forward check's comparison as games accumulate, labeled interim.

- **Unchanged:** the comparison, the window (through games on Jan 14) and the single judgment on Jan 15.
- **No decision is taken from an interim read.** The model isn't pulled mid-season (Jack, Nov 17).
- **Window start, made exact:** the first day the context was attached to a logged projection, i.e. a row where `model_fppg` differs from `context_free_fppg`. This is the registered "first nightly with the season's box scores".
- **B's candidates:** the page shows only their counts until each look.
- **First interim read (Dec 7, after #226 deployed):** window from 2026-11-20. Model − without it: +0.011 [−0.017, +0.038] (1,894 games, 355 players).
  - Games with a boost: +0.022 [−0.045, +0.089] (987).
  - Changed only by earlier games: −0.008 [−0.035, +0.019] (728).
  - Signed error: −0.13 with the model, −0.30 without.
  - Not separable from 0, and not a result.
- **Dec 10 read:** +0.018 [−0.008, +0.043] (2,015 games, 359 players). Boost games +0.030 [−0.036, +0.096]; changed only by earlier games −0.012 [−0.036, +0.013]. Signed error −0.03 with the model, −0.19 without. Not a result.
- **Amended (Jack, Dec 10):** a model change, either way, can be made mid-season, but only with Jack's approval after the evidence is presented. This replaces "the model isn't pulled mid-season" above. The Jan 15 judgment is unchanged.

## Exploration: who gains when a regular sits, by role (2026-12-10, not a test)

**Question (Jack, Dec 10):** the context model gives every teammate the same boost for an absence, by the absent player's share (twice for his position group). Jack's hypothesis: the gain follows the minutes each teammate picks up. Bench players with room should gain most, and starters near their minutes cap little.

**Data:** the exploration seasons only (2017-18, 2018-19, 2025-26), so the test seasons stay unseen. Script: `apps/web/scripts/explore-absence-minutes.ts`.

- 67,109 player-games: 35,185 with an absence the model counts, 31,924 without (the control).
- **Full-strength minutes:** his last 10 games without a counted absence (all 10 if fewer than 3).
- **Limit:** the logs hold only games a player played. A bench player kept on the bench (a DNP) is missing, so the gain from absences cutting DNPs isn't measured. The likely bias makes bench gains here too small.

**1. The shipped model's misses (actual − projection), by full-strength minutes**

Mean (median in brackets). "Same" means a counted absence in his position group. "No boost" is the model's full-strength projection without tonight's factor.

| Minutes | Control       | Same: model   | Same: no boost | Other: model  | Other: no boost |
| ------- | ------------- | ------------- | -------------- | ------------- | --------------- |
| 0–15    | −0.63 (−2.09) | +1.73 (−0.41) | +2.56 (+0.29)  | +0.50 (−1.30) | +0.91 (−0.92)   |
| 15–22   | −0.49 (−1.81) | +1.91 (+0.46) | +3.22 (+1.55)  | +0.36 (−0.92) | +0.99 (−0.32)   |
| 22–28   | +0.33 (−0.58) | +1.04 (+0.07) | +2.79 (+1.76)  | +0.65 (−0.44) | +1.50 (+0.33)   |
| 28–33   | +0.37 (−0.41) | +0.64 (−0.54) | +2.55 (+1.45)  | +0.32 (−0.31) | +1.34 (+0.64)   |
| 33+     | −0.01 (−0.72) | +0.04 (−0.71) | +2.28 (+1.52)  | −0.31 (−1.26) | +0.94 (−0.01)   |

**Reading:**

- **Starters (28+ minutes):** the shipped boost is about right; misses match the control. Their gain comes from the rate, not minutes: they gain about 0.2 minutes or fewer.
- **Bench players in the absent player's group:** under 22 minutes, they're under-projected by about 2.3 points against the control, in both the mean and the median. Jack's hypothesis holds for them.
- **Other groups:** a smaller gap, about 1 point for bench players.

**2. Minutes, against full strength minus the control's drift.** Same group: 0–15 +4.9, 15–22 +3.5, 22–28 +1.8, 28–33 +0.8, 33+ +0.7. Other groups: about 40% of that. The gain is roughly proportional to his room under 36 minutes.

**3. Replacing tonight's factor with minutes alone is worse, in-sample:**

- **Pure redistribution** (the absent player's minutes shared by room): |abs| +0.29 to +1.16; squared error also worse.
- **Room-scaled minutes at his rate:** |abs| +0.08 or worse.
- **Why:** starters lose the boost they need.

**4. The shipped model plus room-scaled minutes for teammates (in-sample, not a test).**

- **Form:** projection + β × (his minutes ÷ 30) × (S if same group) × max(0, cap − full-strength minutes) × his rate.
- **β 0.02, S 2, cap 30:**
  - |abs| +0.020 [+0.008, +0.033];
  - squared −0.744 [−1.052, −0.436];
  - signed error −0.80 → −0.56.
- **β 0.04, S 2, cap 36:** |abs| +0.100, squared −0.831, signed −0.03.
- **The same split as before:** the mean gets better and the average miss gets slightly worse. Bench players' fantasy points in these games are skewed: a few big nights, many ordinary ones. The average miss is lowest at the median, which sits below the mean. Squared error is lowest at the mean.

**Not a result.** It's fitted and read on the same seasons. A test needs a pre-registration, including which error measure decides (a choice put to Jack, Dec 10).

## Pre-registration: bench minutes on top of the context model (2026-12-10, before any run on the test seasons)

**Jack's decisions (Dec 10):**

- Run this test.
- **Squared error decides projection tests from now on,** because the mean is what weekly totals and start/sit add up. Absolute error is reported, not decisive.

**The change.** On top of the shipped stack (the context model × environment × opponent defense), each absence the context model counts adds:

> β × (absent's minutes ÷ 30) × (S if same position group) × max(0, cap − his full-strength minutes) × his full-strength FP per minute

- **Full strength:** his last 10 games without a counted absence, or all 10 if fewer than 3 qualify.
- Point in time throughout, like the context model.
- Script: `apps/web/scripts/backtest-bench-minutes.ts`. Its stack is #221's, copied.

**Fit (exploration seasons only: 2017-18, 2018-19, 2025-26; FIT=1).**

- **Grid:** β ∈ {0.01 … 0.06} × S ∈ {1, 2, 3} × cap ∈ {30, 33, 36}, on affected player-games, by mean squared-error difference.
- **Chosen and frozen: β 0.04, S 2, cap 30.**
  - Squared error −1.183 [−1.810, −0.556]; absolute +0.057 (26,929 player-games).
  - The surface is flat from β 0.02 to 0.05, so nearby settings fit about as well.
  - The full grid's output is in the PR.

**Test data, each judged once:**

- **A. 2019-20 to 2024-25** (environment + defense). No bench-minutes term has been computed on these seasons. They judged the context model itself (#208, #221), which is disclosed.
- **B. 1993-94 to 2002-03** (box scores; defense, no lines). No context-model test has evaluated them.
  - **Era caveat:** rotations and pace differ, which is why B is required as well as A.

**Gate:** at least 10,000 affected player-games in each data set (DRY=1, counts only). Affected means a counted absence and room under the cap.

**Decides:** squared error on affected player-games. Each data set needs the whole 95% interval below 0 (per player-season mean differences, normal interval).

- **Passes only if both A and B pass.**
- **If it passes:** it goes to Jack for approval. Next is a 2026-27 shadow test logged before tip, like the Dec 7 one, so production confirms it before it changes what he sees, unless Jack chooses otherwise.
- **If it fails:** nothing changes, and the result is recorded here.

**Described, not decisive:**

- absolute error;
- signed error before and after;
- split by under 22 and 22+ full-strength minutes;
- same position group;
- every player-game.

**Limit:** the logs hold only games played. DNPs are invisible, which is likely to understate the bench effect. This is studied separately (idea 2).

### Result (2026-12-10): passes on 2019-25, not on 1993-2003, so it does not pass; nothing changes

The pre-registration was merged at #247 before these runs. DRY counts: A has 56,941 affected player-games of 132,968, and B has 48,207 of 205,462. Both gates were met.

| Squared error (decides), affected | Change − shipped | 95% CI           | n (player-seasons) |
| --------------------------------- | ---------------- | ---------------- | ------------------ |
| **A. 2019-25**                    | **−1.674**       | [−2.115, −1.232] | 56,941 (2,701)     |
| **B. 1993-2003**                  | **+0.013**       | [−0.218, +0.244] | 48,207 (3,226)     |

**Described (squared; absolute; signed error shipped → change):**

| Rows                | A. 2019-25                                     | B. 1993-2003                                   |
| ------------------- | ---------------------------------------------- | ---------------------------------------------- |
| Under 22 minutes    | −2.604 [−3.202, −2.006]; +0.039; −1.14 → −0.22 | −0.190 [−0.501, +0.121]; +0.093; −0.59 → +0.01 |
| 22+ minutes         | −0.656 [−0.915, −0.398]; −0.008; −0.79 → −0.64 | −0.312 [−0.469, −0.156]; +0.002; −0.55 → −0.42 |
| Same position group | −4.408 [−5.298, −3.518]; −0.020; −1.71 → −0.78 | −1.044 [−1.592, −0.495]; +0.071; −1.19 → −0.53 |
| Every player-game   | −0.889 [−1.222, −0.555]; +0.027; −0.22 → −0.01 | +0.202 [+0.098, +0.305]; +0.035; −0.05 → +0.03 |

**Reading:**

- **Modern seasons:** the change is clearly better on the mean. Same-group players are the largest gain, and the shipped stack under-projects affected games by 1.0 point, down to 0.4 with the change.
- **1993-2003:** same-group players still gain (−1.04), but other-group bench players don't. Overall it's neutral on affected games and worse on every game.
- **Likely reason, not tested:** rotations of that era were shorter, and bench minutes didn't move to other positions the same way.
- **As registered, both were needed, so it does not pass.** Nothing changes.
- **A forward test on 2026-27 would be new data in the modern era.** Starting one is Jack's call, put to him Dec 10. A same-group-only variant could be declared before any 2026-27 outcome, but it can't be judged on A or B, which have now been seen.

## Explorations: blowouts, a player's own history, stat overlap, DNPs (2026-12-10, not tests)

Jack (Dec 10) asked to explore every idea for absences. Each is read against the shipped stack on exploration data only. The fits are in-sample, so a gain here is an upper bound, not a result.

- **Scripts:**
  - `apps/web/scripts/explore-absence-ideas.ts` (A–C; 2017-18, 2018-19, 2025-26);
  - `apps/web/scripts/explore-dnp.ts` (D; box scores 2010-11 to 2012-13, not used for this question before).
- **Shared stack:** `scripts/shipped-stack.ts`, moved out of the bench-minutes script. The bench-minutes test re-run gives the same numbers.

**A. Blowouts (2018-19 and 2025-26, with lines).** Mean actual − shipped:

| \|spread\| | under 20 min | 20–30 | 30+   |
| ---------- | ------------ | ----- | ----- |
| 0–4        | −0.07        | +0.63 | +0.00 |
| 4–8        | +0.22        | +0.41 | +0.37 |
| 8–12       | +0.63        | +0.50 | −0.18 |
| 12+        | **+1.28**    | +0.25 | −0.05 |

- Bench players gain in big spreads and starters lose a little.
- **Neither correction helped,** even fitted in-sample:
  - scaled by role: squared +0.503 [+0.197, +0.809];
  - added for bench players only: +0.132 [−0.045, +0.309].
- The effect is real, but too noisy per game to improve squared error. **Not pursued.**

**B. His own history without that teammate (27,474 player-games with 2+ earlier such games).**

- **Inputs:** his earlier FP with the main absent teammate out minus with him in, less the context model's boost tonight. The data falls in two groups: games the teammate sat and games he played.
- **Full weight is much worse** (squared +2.9 to +13.7). Single seasons' with/without splits are noisy.
- **Heavily shrunk:** λ 0.15–0.24 with k 3–12 games gives squared −0.53 to −0.61 (in-sample).
- A small signal: about a fifth of a player's own split carries over. It's worth a test only on top of a passing absence model, and it can't be tested on the seasons above. **Candidate for the 2026-27 forward data.**

**C. Stat overlap (35,185 player-games with a counted absence).**

- **Inputs:** the share of his FP that comes from stats the absent player took a big share of, beyond the absent player's FP share.
- **Terciles** of overlap (low to high): actual ÷ shipped − 1 = +0.100, +0.079, +0.118. Not monotonic, no signal; the in-sample fit is worse (+0.386).
- **Not pursued** (like opponent defense per stat, candidate E).

**D. DNPs (players who dressed and didn't play; 76,070 dressed player-games).**

| Minutes when playing | Under 10 | 10–15 | 15–20 | 20–25 | 25–30 | 30+   |
| -------------------- | -------- | ----- | ----- | ----- | ----- | ----- |
| DNP rate             | 47.8%    | 27.3% | 16.6% | 14.1% | 12.8% | 11.1% |

- **Historical box scores mix injury DNPs with coach's decisions.** That's why starters show 11%: in production, a ruled-out player is known before tip.
- **A key teammate out doesn't lower bench DNP rates here** (0–10 min: 45.0% vs 50.4%; 10–15: 29.7% vs 25.0%). Rest nights and tanking teams confound it.
- **What production adds:** `game_participation` records ESPN's DNP reason ("COACH'S DECISION" vs injury) and starters. The question can be answered properly on 2026-27, which needs database access (requested Dec 10).
- **Grading gap:** `game_results` and every accuracy number score only games played. A bench player who sits in Jack's lineup scores 0, and no test sees it.

## Pre-registration: shadow test 2 — bench minutes, same group only, own history (2026-12-10, before any value is logged)

**Why (Jack, Dec 10):**

- The bench-minutes change passed on 2019-25 and failed on 1993-2003.
- Jack asked whether the old era is a fair judge. It isn't fully: the change acts on rotations, and those differ by era (the old seasons' other-group bench players didn't gain).
- So this season's games, the modern era and new data, decide.
- Jack approved this shadow test, with the own-history adjustment added.

**Candidates.** Each is added to the logged `model_fppg` (ours alone, before the DARKO mix). All are frozen and used by nothing.

| Column            | Candidate                                                       | Settings                                                                |
| ----------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `bench_fppg`      | the bench-minutes change, as #247                               | β 0.04, S 2, cap 30; the added minutes go through environment × defense |
| `bench_same_fppg` | the same, from same-group regulars only                         | as above; declared now, before any 2026-27 value                        |
| `own_fppg`        | the exploration's own-history term (#252), on the shipped model | λ 0.18, k 6                                                             |

- **Code:** `benchCandidates` in `lib/nba/context.ts`, logged at the pregame snapshot (`pregame_projections`, migration 0042).
- **Who's out:** regulars from the stored context with tonight's out status (NBA.com > official report > ESPN), as the shipped context reads them.
- **Full strength:** his last 10 games without a context adjustment.
- **Own history:** a teammate is "without" in his team's games after that teammate's first game this season that the teammate didn't play. This approximates the backtest's absence rule.

**Window:** from the first pregame snapshot with these columns through the regular season.

**Two looks, the same as the Dec 7 shadow test:**

- after games on 2027-01-14 (judged Jan 15);
- after the regular season (after Apr 20).

**Gate:** 1,000 affected player-games per candidate per look. Affected means the candidate differs from `model_fppg`.

**Decides (Jack, Dec 10): squared error.**

- **Measure:** (candidate − actual)² − (model − actual)² on affected games, per-player means, normal interval at 97.5% (two looks).
- **A candidate passes at a look if the whole interval is below 0.** A candidate that passes at look 1 isn't judged again.
- **Described:**
  - absolute error;
  - signed error;
  - under 22 / 22+ full-strength minutes;
  - bench and bench-same against each other.
- **Multiplicity:** three candidates at two looks, each at 97.5%, disclosed. A single pass is weaker evidence than two passing together.

**Power:**

- **Look 1 is unlikely to separate.** 2019-25 needed 57,000 games for an interval of ±0.44, and a month of 2026-27 is about 3,000 affected games.
- **The season-end look** should have roughly 15,000 affected games.

**Not graded:** DNPs (production scores only games played; MODEL_CARD Dec 10, D).

**Consequences:** a pass goes to Jack with the evidence; it ships only if he approves (Dec 10). A fail changes nothing.

**Amendment (2026-12-17): nothing was logged Dec 10-17; fixed before any value existed.**

- **What happened:** `benchCandidates` read each player's games from ESPN's roster entries. Those don't carry his season's games, so every candidate was null (0 of 8,873 pregame rows).
- **Fix:** the candidates now read his games, and the teammate's played days for own history, from the recorded box scores before today. These are the same `game_participation` and `game_results` the shipped context reads.
- **Nothing else changes:** settings, candidates, gate, looks and decision rule are as registered.
- **Window:** it starts at the first pregame snapshot after this fix deploys.
- **Check before deploying,** read-only on the stored context of Dec 17:
  - 172 of 373 regulars get a bench value and 143 an own-history value (0 of 373 before);
  - no outcome was computed.

## Pre-registration: test 5a — how long a ruled-out player stays out (2026-12-11, before any outcome)

**Why (Jack, Dec 7 and Dec 11):** ESPN listed Porzingis "Expected return: Jan 2" after he stepped away from basketball, and the season simulation rated adding him the top move. Jack read the news and judged he won't be back this season. "You should be able to make this conclusion": the app should read the same signals, and only with evidence that it does better than ESPN's date. This extends the Nov 6 pre-registration (ESPN's dates plus a lag), which stays as registered and is reported alongside.

**Question:** for a player ruled out for a game, how many of his team's next games will he miss? Does the official report's reason, together with how long he has already been out, predict that better than ESPN's estimated return date?

**Unit:**

- A player-game: the player is listed **Out** for his team's game on the latest official injury report published at or before one hour before tip (the pre-tip snapshot of the availability test).
- **Left out:** reasons that aren't absences a fantasy manager plans around: "G League", "Trade Pending", "Ineligible To Play".

**Outcome:** `M`, his team's games from this one on that he misses before he next plays (minutes > 0). Truncated at **H = 10** games and at the end of the regular season.

**Reason groups** (from the report's reason text, first match wins; case-insensitive):

1. **personal:** "Personal Reasons", "Not With Team".
2. **suspension:** contains "Suspension".
3. **recondition:** starts with "Return to Competition".
4. **concussion:** starts with "Concussion".
5. **rest:** starts with "Rest" or "Coach's Decision", or contains "Injury Management".
6. **illness:** the injury type (after ";") contains "illness".
7. **major:** the injury type contains surgery, surgical, repair, tear, torn, rupture, ACL, PCL, dislocation, thrombosis or fracture.
8. **other injury:** everything else.

**Already out:** `g`, his team's games he missed in a row before this one. Bins: 0, 1–2, 3–6, 7–14, 15–29, 30+.

**Models (fitted on the fit data only):**

- **Duration-only:** the mean of `M` by `g` bin.
- **Reason × duration:** the mean of `M` by (group, `g` bin), shrunk toward the group's mean with 20 pseudo-rows, which is shrunk toward the duration-only mean with 20 pseudo-rows.
- **Prediction:** the shrunk mean, a number of games (0–10).

### Part H: does the reason add information? (official reports 2023-24 to 2025-26, local)

- **Fit:** 2023-24 and 2024-25. **Test:** 2025-26.
- **Compared:** reason × duration against duration-only.
- **Metric:** mean squared error and mean absolute error of `M`. Each is a per-player mean difference (candidate − baseline), with a normal 95% interval over players.
- **Passes if:** both intervals lie entirely below 0.
- **Use:** Part L uses reason × duration if Part H passes, otherwise duration-only. Part H alone ships nothing.
- **Harness:** `apps/web/scripts/backtest-absence-length.ts`, with game logs from `data/local/backtest/`.

### Part H result (2026-12-11): passes

One evaluation, after the pre-registration merged (#248).

- **Data:**
  - Reasons from the cached official reports. Outcomes from ESPN game logs of the 373 players in the current league's pool, so players who have since left the league are missing. Coverage: 2,471 of 2,474 test-season team games had a pre-tip report.
  - Units, matched to a pool player:
    - 2023-24: 3,231;
    - 2024-25: 4,637;
    - 2025-26: 5,440 (291 players).

| Test 2025-26   | Duration-only | Reason × duration | Difference (95%, by player) |
| -------------- | ------------: | ----------------: | --------------------------- |
| Squared error  |        11.156 |            10.364 | −0.778 [−1.173, −0.382]     |
| Absolute error |         2.962 |             2.744 | −0.199 [−0.261, −0.137]     |

- **The groups that move it (test season, mean games missed of the next 10):**

  | Group    | Actual | Duration-only | Reason × duration |
  | -------- | -----: | ------------: | ----------------: |
  | Major    |   8.41 |          7.05 |              8.21 |
  | Illness  |   2.28 |          4.29 |              2.27 |
  | Rest     |   3.33 |          4.51 |              2.72 |
  | Personal |   5.87 |          5.68 |              3.75 |

  Personal is the one the model got wrong: 2025-26's personal absences ran longer than the two fit seasons' (145 units).

- **Games already missed** carries most of the signal on its own. A player who missed none so far missed 3.0 of the next 10; after 30 or more, 8.1.
- **Part L's model:** frozen as `apps/web/lib/nba/models/absence-length.json`, refitted on all three seasons. Personal is then 4.73 on average.

### Part L: does it beat ESPN's date? (2026-27 live log; the decision)

- **Data:**
  - `official_status`: Out and reason, the latest row published at or before an hour before tip.
  - `status_events` (source `espn_injuries`): ESPN's status and `return_date`, the latest observed before tip.
  - `game_participation`: who played.
  - ESPN's schedule.
- **Units:** games from Oct 27, 2026 whose outcome is complete at the run: either 10 of his team's games have been played since, or he has played again.
- **Model:** Part H's chosen model, refitted on all three historical seasons and frozen before the run.
- **Baseline (today's rule, `absenceOf`):** his team's games before ESPN's return date. With no date, 7 days; with a date that has passed, back tomorrow. Truncated at 10.
- **C1, later of:** the larger of the baseline and the model.
- **C2, model only:** the model's prediction, ignoring ESPN.
- **Metric:** as in Part H (squared and absolute error, per-player mean differences). Two candidates, so each interval is **97.5%** (Bonferroni).
- **Ships only if** a candidate has both intervals entirely below 0. If both pass, the one with the lower squared error ships.
  - It then sets the expected return in `absenceOf`: his team's next games, with an ADR.
  - It replaces the manual "out for the season (your call)" flag (ADR-075) as the default. The flag stays as an override.
  - Per the Dec 10 rule, Jack approves before it ships.
- **When:** one evaluation, on the first run with at least 60 players among the units. With fewer, it's counts only, re-checked weekly.
- **Harness:** `apps/web/scripts/backtest-absence-length.ts` with `LIVE=1` (reads the database; Jack runs it).
- **Reported, not pass/fail:**
  - results by group;
  - units whose ESPN note mentions "indefinitely", "stepped away", "no timetable", "personal" or "out for the season";
  - the same comparison at H = 20 on the units it allows;
  - the Nov 6 lag candidate.

### Part L, run 1 (2026-12-11): invalid, a harness bug; recorded before run 2

- **Run through** `GET /api/model/absence-length` in production (the database isn't reachable from the dev machine).
- **Coverage:** listedOut 1,670, kept 1,617, **noTeam 463**, incomplete 377; units 777 from 192 players.
- **As computed:**
  - C1 squared −0.93 [−1.64, −0.22], absolute +0.20 [+0.07, +0.33];
  - C2 squared +3.41 [+1.10, +5.71], absolute +0.77 [+0.46, +1.08];
  - neither passes.
- **The bug, found from the group counts (681 of 777 units were "illness", against about 3% historically), not from which way the results leaned:**
  - 2026-27's official reports dropped the ";" between body part and injury type ("Injury/Illness - Left Calf Strain"). The grouping then read every injury as an illness.
  - Separately, 463 units had no team: players with no box-score row this season (out since opening night) couldn't be placed. That drops the long absences.
- **Fixes (#259):**
  - With no ";", the type is everything after "Injury/Illness - ". The old format parses as before.
  - A player with no box-score row takes his current ESPN team.
  - The frozen model was refitted with the fixed grouping. Part H is unchanged in substance: squared −0.778 [−1.174, −0.383], absolute −0.200 [−0.262, −0.138].
- **Run 2** is the evaluation. Run 1's numbers stay here.

### Part L, run 2 (2026-12-11): neither candidate passes; ESPN's dates stay

Run with the fixed harness (#259) through `GET /api/model/absence-length`.

- **Coverage:** listedOut 1,671, kept 1,618, noTeam 216, incomplete 506.
- **Units:** 896 from 205 players.
- **Groups:** other injury 532, major 208, rest 89, illness 45, personal 12, suspension 4, concussion 4, recondition 2.

| Candidate (97.5%) | MSE ESPN | MSE cand. | Δ squared            | MAE ESPN | MAE cand. | Δ absolute           |
| ----------------- | -------: | --------: | -------------------- | -------: | --------: | -------------------- |
| C1 later of       |    10.81 |      7.71 | +1.14 [−0.97, +3.25] |     1.98 |      2.10 | +0.87 [+0.59, +1.15] |
| C2 model only     |    10.81 |      9.46 | +2.09 [−0.08, +4.25] |     1.98 |      2.62 | +1.15 [+0.86, +1.43] |

- **Reading:**
  - Per player, ESPN's dates beat the historical model on this season's absences: absolute error is clearly worse for both candidates. Pooled squared error is lower for both, from a few long absences.
  - The app keeps ESPN's dates (`absenceOf` unchanged).
  - The 216 units still without a team are players ESPN no longer lists, or whose team changed.
  - The "personal" group had only 12 units, too few to say anything.

## Pre-registration: test 5c — out for the rest of the season? (2026-12-11, before any outcome)

**Why (Jack, Dec 11):** test 5a looks 10 games ahead, so it can push a return back but can't conclude "out for the season". Jack: Porzingis "is out indefinitely", so "this is just assumed". The app should reach that conclusion from the same signals, backed by evidence.

**Question:** for a player listed Out, how many of his team's **remaining regular-season games** will he miss? Can a long-horizon model say when that's essentially all of them?

**Unit:** as in 5a (Out on the pre-tip official report; same groups, same exclusions).

**Outcome:** `M_R`, his team's games from this one to the end of the regular season that he misses before he next plays. `R` is the team's games left, this one included. Missing all of them gives `M_R = R`. The season's end isn't censoring here: it's the quantity season value counts.

**Model (fitted on the fit data only):**

- `S(k)` is the share of units still out k games later.
- For each (group, games-missed bin) cell it's estimated by Kaplan–Meier, with a unit censored when the season ends. If a cell has fewer than 30 units it falls back to the group, then to the duration bin.
- Prediction: Σ over k = 1..R of `S(k − 1)`, i.e. the expected games missed of the `R`.

**Baseline:** test 5a's model (`lib/nba/models/absence-length.json` form, fitted on the same fit data), whose prediction is at most 10 games, then back.

**Data:** fit 2023-24 and 2024-25; test 2025-26 (official reports and game logs, as in 5a Part H).

**Metric:** squared and absolute error of `M_R`, as per-player mean differences (candidate − baseline) with a normal 95% interval.

**Passes if** both intervals lie entirely below 0.

**Season-out call (also pre-registered):** the model calls a player "out for the season" when its prediction is at least 90% of `R` and `R` ≥ 10. Its **precision** on the test season is the share of those calls where he missed at least 90% of `R`. Reported, and used below.

**Ships (with the Dec 11 approval Jack gave in advance for passing tests):**

- If 5a Part L passes, its chosen combination with ESPN's date (C1 or C2) uses this model's prediction in place of the 10-game one.
- If Part L passes neither, but this test passes **and** the season-out precision is at least 90%, only the season-out call ships: ESPN's date everywhere, except a player the model calls out for the season counts out for the season.
- Then the manual flag (ADR-075) stays only as an override.

**When:** one evaluation. **Harness:** `apps/web/scripts/backtest-absence-length.ts` with `SEASON_OUT=1`.

**Reported:**

- results by group;
- for production: which group the ESPN note maps to when the player isn't on that day's official report. "indefinitely", "stepped away", "away from the team" and "personal" map to `personal`, chosen here and untested, since history has no ESPN notes.

### Test 5c result (2026-12-11): does not pass; nothing ships

One evaluation, after the pre-registration merged (#256). Fit: 7,868 units. Test: 5,440 units, 291 players (2025-26).

| Test 2025-26   | 5a's model (≤ 10, then back) | Season model (Kaplan–Meier) | Δ (95%, by player)    |
| -------------- | ---------------------------: | --------------------------: | --------------------- |
| Squared error  |                       187.39 |                      138.31 | +8.10 [−8.13, +24.33] |
| Absolute error |                         7.57 |                        7.75 | +1.58 [+1.16, +2.01]  |

- **Pooled squared error improves** (long absences predicted far better), but per player it doesn't. The expected value over a heavy tail raises predictions for the many short absences, so absolute error gets worse.
- **Season-out calls:** 77 units, 22 players; **precision 0.909** (70 of 77). All but 6 were major injuries (surgery, tears, fractures).
- **The personal group:** 2025-26's personal absences missed 16.0 of their remaining games on average. The season model predicted 4.8 and 5a 3.7: the fit seasons' personal absences were much shorter. With 145 units from few players, the history can't yet say how long a "personal" absence lasts.
- **Consequence:**
  - The app doesn't conclude "out for the season" by itself. ESPN's date stays.
  - For Porzingis, Jack's call (out indefinitely, stepped away) is applied as the labeled override (ADR-075). It ends once ESPN lists him able to play.
- **Next, if pursued:** more seasons of official reports (2021-22 and 2022-23 are in the NBA's archive) to size the personal group before any new pre-registration.

## Pre-registration: test 5b — the level after a long absence (2026-12-11, before any outcome)

**Why:** Jack, Dec 11: a player back from a long or vague absence (Porzingis) "wouldn't … be the Porzingis he's always been." Today a player's first games back are projected like any other games. A player with no games this season gets ESPN's preseason projection: Porzingis is at 28.4 FP/G against 22.5 last season and DARKO's 14.4.

**Question:** in his first 10 games after missing at least 15 of his team's games in a row, does a player score below today's projection, by a stable factor?

**Units:**

- Games 1–10 after such an absence, within one regular season.
- **Kinds:** a mid-season absence, or a season-opening one (he missed his team's first 15 or more games).

**Baseline:** today's shipped projection, as the historical harness rebuilds it (`scripts/teammate-context.ts predict`):

- the context model on minutes × rate;
- last season's per-game line standing in for ESPN's preseason projection;
- game environment and opponent defense left out. They multiply on top, so they don't interact with a factor.

**Candidate:** the baseline × `f(j)`, where `j` is the game number since the return (buckets 1–2, 3–5, 6–10).

- `f` per bucket = Σ fantasy points ÷ Σ baseline on the fit seasons. Both kinds pool.

**Seasons:**

- **Fit:** 2003-04 to 2016-17 (box-score cache).
- **Test:** 2018-19 to 2025-26 (ESPN game logs).
- League scoring from the anonymized fixture.

**Metric:** squared and absolute error of fantasy points per game. Per player-season mean differences (candidate − baseline), with a normal 95% interval.

**Ships only if** both intervals lie entirely below 0.

- `f` is refitted on all seasons and applied in `perGameProjection`'s callers for a player's first 10 games after such an absence (an ADR).
- Jack approves before it ships.

**Reported, not pass/fail:**

- each kind separately;
- a simple baseline (last season's FP/G);
- the zero-games-this-season case against ESPN's preseason projection where `projection_snapshots` saved one (2026-27). That's the one place ESPN's projection exists, and CLAUDE.md asks for it.

**When:** one evaluation. `f` is printed from the fit seasons before the test seasons are read.

**Harness:** `apps/web/scripts/backtest-return-level.ts`.

### Test 5b result (2026-12-11): passes

One evaluation, after the pre-registration merged (#248). `f` was printed from the fit seasons before the test seasons were read:

- games 1–2: **0.633**;
- games 3–5: **0.864**;
- games 6–10: **0.947**.

Fit: 12,330 games, 1,563 returns. Test: 10,017 games, 1,297 returns (2018-19 to 2025-26).

| Test units                         |  Games | Returns | Actual | Baseline | Δ squared (95%)          | Δ absolute (95%)            |
| ---------------------------------- | -----: | ------: | -----: | -------: | ------------------------ | --------------------------- |
| **All (the decision)**             | 10,017 |   1,297 |  10.86 |    11.79 | **−6.69 [−8.88, −4.50]** | **−0.535 [−0.620, −0.450]** |
| Mid-season                         |  6,276 |     830 |  11.55 |    12.27 | −5.16 [−8.07, −2.25]     | −0.457 [−0.569, −0.345]     |
| Season-opening                     |  3,741 |     568 |   9.71 |    10.98 | −10.72 [−13.97, −7.47]   | −0.760 [−0.899, −0.620]     |
| Games 1–2                          |  2,617 |   1,295 |   8.61 |    11.59 | −19.47 [−25.56, −13.38]  | −1.196 [−1.402, −0.989]     |
| Games 3–5                          |  3,339 |   1,150 |  10.89 |    11.41 | −0.42 [−2.28, 1.44]      | −0.234 [−0.299, −0.169]     |
| Games 6–10                         |  4,061 |     914 |  12.30 |    12.23 | +0.11 [−0.70, 0.91]      | −0.048 [−0.075, −0.021]     |
| Last season ≥ 20 FP/G (added*)     |  1,434 |     160 |  22.66 |    25.10 | −14.48 [−27.04, −1.92]   | −0.695 [−1.095, −0.295]     |
| ≥ 20 FP/G, season-opening (added*) |    296 |      33 |  19.24 |    22.38 | −28.79 [−52.68, −4.91]   | −0.977 [−1.790, −0.164]     |

- **\* Added after the pre-registration and before the test was judged, reported only.** The edit adding these two rows failed on the first run, which printed every other row. A second run, identical on all the rows above, printed them.
- **The simple baseline** (last season's FP/G) is much worse than today's projection: squared +19.47 [15.37, 23.57].
- **Reading:**
  - The drop is real and mostly in the first two games back. The test seasons' own ratios are 0.743, 0.954 and 1.006, so the older fit seasons overstate it a little in games 3–10.
  - As registered, `f` is refitted on all seasons before shipping.
  - Regulars and season-opening absences show it as clearly as everyone.
- **ESPN's projection** isn't in these seasons. The 2026-27 comparison where `projection_snapshots` saved one is still to run (it needs the database).
- **Harness:** `apps/web/scripts/backtest-return-level.ts`. `scripts/teammate-context.ts playerGames` gained an optional `minSo` (default 5, unchanged elsewhere) so that a return's first games count.

## Explorations: the DARKO mix, where DARKO beats us, who doesn't play (2026-12-17, not tests)

**Data:** production's pregame log, Oct 21 to Dec 16, read-only. Squared error is per-player means with 95% intervals; negative means the first-named is better.

**A. The DARKO mix** (`scripts/explore-darko-mix.ts`): 6,174 games played with ours (`model_fppg`, before the mix) and DARKO's line captured before tip.

- **Mean squared error by weight on DARKO:**

  | Weight | 0     | 0.2   | 0.4   | 0.6   | 0.8   | 1     |
  | ------ | ----- | ----- | ----- | ----- | ----- | ----- |
  | MSE    | 154.9 | 153.5 | 153.1 | 153.6 | 155.0 | 157.4 |

- **Mixing works:** on the second half of the days, 0.6 beats ours alone (−2.83 [−5.37, −0.29]) and DARKO alone (−3.40 [−5.64, −1.16]).
- **Ours alone already edges DARKO alone** on pooled squared error (154.9 vs 157.4). The per-player mean differences are close to even.
- **Why the shipped weight is 0.6:** the nightly test picks its weight by absolute error (registered Nov, before Jack chose squared error on Dec 10). By squared error the best weight is about 0.40 (0.38 on the first half).
- **0.4 vs 0.6 can't be told apart yet:** the first-half weight on the second half, against 0.6, gives −0.07 [−1.07, 0.93].
- **Adaptive weights** (best weight by situation; first-half weight judged on the second half against 0.6):
  - **When ours and DARKO disagree by 25%+** (1,411 games): DARKO is much worse (+28.0 [7.1, 48.9]). Best weight 0.31; on the second half −5.94 [−12.81, 0.93]. This is the most promising rule.
  - **DARKO above ours:** best weight 0.81, but its first-half weight (1.00) loses on the second half, +1.33 [0.11, 2.55]. **DARKO below ours:** 0.33 (−1.31 [−3.16, 0.53]).
  - **A teammate out tonight** (context ≠ 1, 1,444 games): ours is better than DARKO, +3.62 [−2.31, 9.55]; best weight 0.36.
  - **Games played so far** (under 10, 10–24) and **with or without Vegas props:** best weights 0.36–0.43; nothing separates.
  - **Late news** (our number moved 5%+ between the morning and pregame snapshots): only 92 games, too few.
- **Where DARKO beats us:** per player, on our top third of projections (21+ FP), −14.5 [−25.3, −3.6]. Pooled squared error there still slightly favors ours (212.6 vs 214.7), so DARKO's edge is in players with few such games. Ours is better where the two disagree most, and (not significantly) where a teammate is out.

**B. Who doesn't play** (`scripts/explore-dnp-production.ts`): 8,873 pregame-logged players in finished games, with status flags recorded before the snapshot.

| Status before the snapshot | n     | Played | Coach's DNP | Other DNP | Not listed |
| -------------------------- | ----- | ------ | ----------- | --------- | ---------- |
| Ruled out                  | 1,423 | 6.0%   | 2.3%        | 3.5%      | 88.1%      |
| Questionable / day-to-day  | 378   | 64.0%  | 5.3%        | 4.0%      | 26.7%      |
| No flag                    | 7,072 | 90.5%  | 6.9%        | 0.1%      | 2.5%       |

- **Unflagged players who sit are almost all coach's decisions, by role:**
  - under 10 minutes a game: 47% sit;
  - 10–15: 20%;
  - 15–20: 8%;
  - 20–25: 3%;
  - 25+: under 1%.
- **His recent DNPs predict it.** With 0 DNPs in his last 10 dressed games, 1.7% sit; 1–2, 14%; 3–5, 40%; 6+, 53%.
- **A teammate out doesn't change it:** under 20 minutes, 20.5% sit with a teammate out and 21.2% without. The extra minutes go to the players already in the rotation.
- **Expected points with his DNP risk,** (1 − p) × ours with p = his DNPs ÷ (dressed games + k) over his last 10 dressed, against ours on unflagged players (sitting = 0):
  - k 0: −2.21 [−4.15, −0.28];
  - k 5: −2.40 [−3.73, −1.08];
  - k 10: −2.05 [−3.06, −1.04];
  - k 20: −1.51 [−2.20, −0.82].
  - These are in-sample; k 5 is chosen here.
- **Grading gap:** our accuracy numbers score games played only, so 674 unflagged players who sat (projected 9.4 FP on average) are never graded.

## Pre-registration: test 6 — the DARKO weight by squared error, and less DARKO when they disagree (2026-12-17, before any outcome)

**Why:** exploration A. The shipped 0.6 was chosen by absolute error. Squared error decides (Jack, Dec 10), and it points to about 0.4. Where ours and DARKO disagree by 25%+, ours is closer.

**Data:**

- **Rows:** pregame snapshots with ours (`model_fppg`), DARKO scored as the nightly check scores it (latest line captured before tip, within 2 days, league scoring), and the game played.
- **Window:** games from 2026-12-18 (ET).

**Baseline:** a fixed DARKO weight of 0.6, the mix as shipped, before the props blend.

**Candidates** (frozen now, from Oct 21 to Dec 16):

- **6A:** weight 0.40 on every game.
- **6B:** weight 0.30 when |DARKO − ours| ≥ 25% of max(1, ours); 0.6 otherwise.

**Rule:**

- **Measure:** squared error, candidate − baseline, on affected games (6A: all; 6B: the 25%+ games), per-player means, normal interval at 97.5%.
- **Looks:** after games on 2027-01-14 and after the regular season.
- **Pass:** the whole interval below 0. Gate: 1,000 affected games. Each candidate is judged alone.
- **Described:** absolute error; with the props blend applied after; late news (ours moved 5%+ since the morning snapshot) once it has 200+ games.

**Consequences:** a pass goes to Jack with the evidence and ships only if he approves. A fail changes nothing, and the nightly test keeps choosing as registered.

## Pre-registration: test 7 — expected points with the risk he doesn't play (2026-12-17, before any outcome)

**Why:** exploration B. An unflagged bench player sits often, and his recent DNPs say how often. A projection that assumes he plays overstates what he's worth tonight.

**Rows:**

- pregame-logged players in finished games, from 2026-12-18 (ET);
- no flag recorded before the snapshot (no ESPN or NBA.com Out, Inactive, Suspension or Day-to-day; no official Out, Questionable or Doubtful);
- 3+ dressed games before this one.

**Outcome:** his fantasy points, 0 if he didn't play (coach's DNP, other DNP, or not listed).

**Baseline:** ours (`model_fppg`).

**Candidate** (k 5 frozen from exploration B, in-sample, disclosed): (1 − p) × ours, with p = his DNPs in his last 10 dressed games ÷ (those games + 5).

**Rule:**

- **Affected:** p > 0.
- **Measure:** squared error, per-player means, 97.5% interval.
- **Looks:** the same two as test 6. Gate: 1,000 affected games.
- **Pass:** the whole interval below 0.
- **Described:** by minutes (under 15, 15–25, 25+); absolute error.

**What it would change:** projections become expected points, including the chance he sits. That matters for streaming and bench choices; regulars barely move.

**Consequences:** a pass goes to Jack with the evidence. If he approves, the card would show both numbers (if he plays, and expected).

## Check: the minutes trend never applied in production (2026-12-17)

**What:** `minutesTrend` (passed Oct 20, shipped) needs 8 of his games, and it reads them from ESPN's roster entries. Those don't carry a player's season's games, so it returned 1 for everyone, all season. The same gap broke the return ramp (ADR-077 amendment) and shadow test 2 (amended above). Every forward number this season measures production without the trend.

**Would it have helped?** (`scripts/check-minutes-trend.ts`) Its settings are frozen (Oct 20), so this season is out of sample.

- **Method:** each logged pregame projection × the trend from his recorded games before that day (each divided by its stored context factor, as production does), on games played.
- **Result:** the trend moves 4,399 of 6,726 games, mean factor 1.009 (14% below 0.95, 20% above 1.05). With it − without, per-player means, 95%:

| Games            | Squared error       | Absolute error      |
| ---------------- | ------------------- | ------------------- |
| All it moves     | −0.07 [−0.98, 0.85] | +0.01 [−0.03, 0.05] |
| Trend under 0.95 | +0.59 [−3.29, 4.46] |                     |
| 0.95–1.05        | +0.09 [−0.46, 0.63] |                     |
| Trend over 1.05  | +2.07 [−0.97, 5.12] |                     |

- **Reading:** no measurable gain this season on top of today's model, which since added the context model, environment, defense and DARKO. So it stays as production has run it (off in practice), and turning it on or retiring it is Jack's call.

## Draft-day projection accuracy (baseline for the projection-model work; method set 2026-11-06)

**What:** our pre-draft FP/G projections (`apps/draft-nba/dist/rankings.csv`, uploaded in Settings, stored privately) against this season's actual FP/G. The comparison is shown live on Players → Draft.

- **Judged:** ranked players with ≥10 games.
- **Metric:** mean absolute error.
- **Simple baseline:** last season's FP/G re-scored with this season's rules (the league changed its scoring), on the players with 20+ games last season. Both are reported on that same set.
- **ESPN's preseason projection:** not available, since ESPN overwrites its projections in place and none were saved.

**Status:** no numbers yet; they need the upload. The first numbers get recorded here, with the date and n, as the baseline any projection model must beat. This is a descriptive check, not a ship test: no model ships from it.

## Pre-registration: ranking trade ideas by the weeks that decide the title (2027-01-01, before any run)

**Question:** trade ideas are ranked by regular-season points + 2 × playoff-week points, with the three playoff weeks counted alike. Jack has a first-round bye in 98% of simulated seasons, so he almost never plays week 20. Does a ranking that knows this order trades closer to their simulated title odds?

**Already seen (the reason for the test):** 12 trades, all including one player. Rank correlation with simulated title odds: 0.11 for today's rule, 0.56 with week 20 scaled by the chance of playing it, 0.79 without regular-season points too. Those 12 deals are left out of the held-out set.

**Rankings:** score = r × regular + q × week 20 + week 21 + week 22.

- **A, today's rule:** r = 0.5, q = 1 (the same order as regular + 2 × playoffs).
- **B:** r = 0.5, q = 1 − (bye odds ÷ playoff odds), from the latest outlook: how often a playoff season has to play week 20.
- **C:** the same q, and one constant r from {0, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5}.
- **D:** the same q, and r = k × 4b(1 − b), where b is the bye odds and k is from the same list. Regular-season points then count most when the bye is in doubt.

Weeks 21 and 22 count the same: winning the title takes both.

**Truth:** the change in the team's title odds, from 2,000 paired seasons with 10 playoff replays each (`simulateSeason`, the live setup, both rosters after the deal).

**Trades:** drawn at random from up-to-3-for-3 deals that the search's own market rule allows, that fit both rosters, that aren't a "long shot", and that gain points under A or in weeks 21–22. One frozen snapshot of the league.

- **Tuning:** Jack with 6 partner teams (60 deals), and the team with bye odds nearest 50%, with everyone (40).
- **Held out, a different simulation seed:** Jack with his other 5 partners (80), and the team with bye odds nearest 25%, with everyone (40).

**Choosing:** the highest mean Spearman correlation over the two tuning sets. C and D each pick their number there. D is chosen over C only if it's at least 0.03 better, and C over B on the same terms (the simpler rule wins a near tie).

**Ships if, in one held-out evaluation, the chosen ranking:**

1. correlates better than A on Jack's held-out deals, with the whole 95% bootstrap interval of the difference above 0;
2. is not worse than A on the other team's deals (point estimate);
3. lists better trades: the search run against the 5 held-out partners, the top 15 under the new ranking gain more title odds on average than the top 15 under A.

**Limits:** the truth is our simulator, not real seasons, so a pass means the quick ranking agrees better with the full check. Projections for March and April are in both. Only the order of trade ideas would change: waiver pickups, cuts and IL returns keep today's rule until tested separately.

### Result (2027-01-01): passes, ships pending Jack's approval

The pre-registration was committed (0b1a8f7) before any run. Harness: `scripts/backtest-trade-rank.ts`.

**Tuning** (Spearman with simulated title odds; other r and k values fell in between):

| Ranking         | Jack  | Team with 51% bye odds | Mean      |
| --------------- | ----- | ---------------------- | --------- |
| A, today's rule | 0.306 | 0.294                  | 0.300     |
| B               | 0.560 | 0.313                  | 0.437     |
| **C, r = 0**    | 0.899 | 0.618                  | **0.758** |
| C, r = 0.05     | 0.911 | 0.568                  | 0.739     |
| D, k = 0.02     | 0.901 | 0.583                  | 0.742     |

Chosen: C with r = 0. Regular-season points don't count, and week 20 counts as often as it's played.

**Held out** (one evaluation):

| Check                                             | A     | New       | Difference            |
| ------------------------------------------------- | ----- | --------- | --------------------- |
| 1. Jack's 80 deals, 5 unseen partners             | 0.252 | **0.807** | +0.555 [0.363, 0.759] |
| 2. The team with 27% bye odds, 40 deals           | 0.772 | **0.854** | +0.082 [0.006, 0.175] |
| 3. Top 15 listed, mean title odds gained (points) | 6.14  | **9.54**  | +3.40                 |

- **With all 11 partners** (the page's own list, after the decision): 6.99 → 10.23. No idea is on both lists.
- **Tested range:** teams with playoff odds of 93% and up. Below 90%, or without an outlook, the app keeps rule A.
- **Why regular-season points add so little:** trades change a season's wins only slightly, while the last two weeks decide the title directly. This is the simulator's view: it takes the March and April schedule and today's projections as they stand.

## Pre-registration: pickups and IL-return cuts by the weeks that decide the title (2027-01-02, before any run)

**Question:** trade ideas now count the playoff weeks a team will likely play (ADR-081). Pickups and the cut an IL return needs still count all three playoff weeks double. Does the same rule order them closer to their simulated title odds?

**Already seen:** the live check of one return (Tatum, Jan 2). Cutting Nembhard gains 0.27 ± 0.16 title points over the cut the current rule plans. That return is left out of the test.

**Score for the rest of the season:** S(r, q) = 2 × (r × regular + q × week 20 + week 21 + week 22), points after this week. The current rule is r = 0.5, q = 1. ADR-081 is r = 0, q = 1 − (bye odds ÷ playoff odds).

**Pickups:** score = u × (change in this week's win chance) + wins per point × S.

- **A, the current rule:** u = 1, r = 0.5, q = 1.
- **B:** u = 1, r = 0.5, q from the odds.
- **C:** u = 2r, q from the odds, r from {0, 0.05, 0.1, 0.2, 0.3}. This week counts as much as any other regular-season week.
- **D:** u = 1, q from the odds, r from the same list. This week always counts in full.

**Cuts:** A against the ADR-081 rule as it is. Nothing is tuned.

**Truth:** the change in the team's title odds over 10,000 paired seasons with 10 playoff replays each (`runChunk`, the live setup). One frozen snapshot of the league.

**Pickups tested:** every add the Moves page evaluates, each with its three best drops under A, B, and C with r = 0. Adds are split at random in two halves.

- **Tuning:** 60 random moves for Jack from the first half, and 40 for the team with bye odds nearest 50%.
- **Held out, different seasons:** 80 random moves for Jack from the second half, and 40 for the team with bye odds nearest 25%.
- **Choosing:** the highest mean Spearman correlation over the two tuning sets. A rule with more to set is chosen only if it's at least 0.03 better (order of simplicity: B, C, D).

**Cuts tested:** made-up IL returns on real rosters. A random player from the team's best eight is on IL and back in 0, 7 or 21 days; if that leaves the active roster short, one of the ten best free agents fills it. The cuts compared are the four cheapest under each rule. 10 returns for Jack and 8 for the team with bye odds nearest 25%, all held out.

**Pickups ship if, in one held-out evaluation, the chosen rule:**

1. correlates better than A on Jack's moves, with the whole 95% bootstrap interval of the difference above 0;
2. is not worse than A on the other team's moves (point estimate);
3. lists better adds: the best 8 held-out adds under it, each with its best drop, gain more title odds on average than A's best 8.

**The cut rule ships if:**

1. the cuts it picks give more title odds on average than A's picks, and the 95% bootstrap interval over returns stays above −0.1 points;
2. its mean correlation within a return, over all returns, is higher than A's.

**Limits:** the truth is our simulator. The moves are small (most change the title odds by less than 2 points), so single moves are noisy. Made-up returns are synthetic, and are used only for this test.

### Result (2027-01-02): cuts pass and ship pending Jack's approval; pickups stopped at tuning

The pre-registration was committed (e498fff) before any run. Harness: `scripts/backtest-move-rank.ts`.

**Cuts** (one held-out evaluation, 18 made-up returns):

| Check                                                  | A     | New       | Difference            |
| ------------------------------------------------------ | ----- | --------- | --------------------- |
| 1. Title odds of the cut picked (points, new − A)      |       |           | +0.010 [0.000, 0.026] |
| 2. Mean correlation with title odds, within a return   | 0.089 | **0.333** | +0.244                |
| Jack's 10 returns: correlation                         | 0.120 | **0.890** | +0.770                |
| The other team's 8 returns (27% bye odds): correlation | 0.050 | −0.362    | −0.412                |

- **The gain is small.** The two rules pick the same cut in 15 of 18 returns. In the other 3, all Jack's, the new pick is ahead by 0.02 to 0.13 points.
- **What it fixes is the order:** which cuts sit next to the best one, and so which get simulated.
- **Jack's returns aren't independent:** the same four or five cuts come up in all ten, so 0.89 says less than ten separate cases would.
- **The other team is a caution:** its cuts are nearly even (most within 0.3 points), and the same player goes under both rules, but the new order of the rest is worse. The rule is applied to Jack's roster only.

**Pickups: no rule chosen, and the held-out moves were not evaluated.** Tuning (Spearman with simulated title odds):

| Ranking                  | Jack  | Team with 51% bye odds | Mean   |
| ------------------------ | ----- | ---------------------- | ------ |
| A, the current rule      | 0.201 | −0.442                 | −0.121 |
| B                        | 0.216 | −0.428                 | −0.106 |
| C and D, best (r = 0.05) | 0.353 | −0.464                 | −0.056 |

No rule orders pickups usefully, so picking the least bad would mean nothing. The tuning moves show why:

- **Most are not real moves that day.** Both teams had a player ready to come off IL, so most adds would be cut for him at once: the quick score gives dozens of them the same value, and their simulated effects are noise (under 0.5 points).
- **Ruled-out adds disagree.** The quick score treats stashing one as free; the simulation has it costing 1 to 6 title points. Which is right has to be settled first.

A new test needs its own pre-registration, and new moves.
