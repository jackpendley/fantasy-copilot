-- Jack's call that a ruled-out player won't be back this season (ADR-075). Applies only while
-- ESPN's injury feed lists him out; ESPN's own return date is still logged as it is.
alter table player_prefs add column out_season boolean not null default false;
