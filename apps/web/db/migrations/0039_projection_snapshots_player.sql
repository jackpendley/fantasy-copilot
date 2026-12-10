-- A player's latest snapshot from a source (Dec 10): the nightly DARKO check looks one up for
-- every scored game (lib/nba/accuracy.ts scoredGames), and the primary key (source, as_of,
-- player_id) made each lookup scan every player's newer rows. On 12,500 synthetic games it
-- took 3.2 s; with this index, 81 ms.
create index projection_snapshots_player on projection_snapshots (source, player_id, as_of desc);
