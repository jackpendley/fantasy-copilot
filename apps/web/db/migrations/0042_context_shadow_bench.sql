-- The Dec 10 shadow test (MODEL_CARD, pre-registration 2026-12-10): each logged projection's
-- three candidates, computed at the same moment and used by nothing else. bench_fppg: minutes
-- for teammates with room when a regular is out; bench_same_fppg: from same-group regulars only;
-- own_fppg: his own split without the biggest regular out, shrunk.
alter table pregame_projections add column bench_fppg double precision;
alter table pregame_projections add column bench_same_fppg double precision;
alter table pregame_projections add column own_fppg double precision;
