-- The context model's shadow test (MODEL_CARD, pre-registration 2026-12-07): each logged
-- projection's three candidates, computed at the same moment and used by nothing else.
-- prior_fppg: last season's games in the windows (1); returns_fppg: only to divide earlier games
-- (1R); opp_factor: the opponents' absences factor (2), whose projection is model_fppg × it.
alter table pregame_projections add column prior_fppg double precision;
alter table pregame_projections add column returns_fppg double precision;
alter table pregame_projections add column opp_factor double precision;
