# Game story fixtures

Copied 2026-11-26 from sportsdataverse-py's `tests/fixtures/game_story/` (released play-by-play of real games; its
README there has the provenance):

- `espn_cfb_pbp_games.parquet`: three 2024 college games (`espn_cfb_pbp` release), projected to the columns the
  football game story reads.
- `espn_nfl_pbp_games.parquet`: three 2024 NFL games and the 2025 GB 40, DAL 40 tie (`espn_nfl_pbp` release).
- `nba_401810169_{pbp,team_box,player_box}.parquet`: one 2025-26 NBA game from the hoopR-nba-data releases.

## CFB final and play coverage

`cfb_story_headers.json` projects competition ID, completion status, team
IDs, sides and scores from the ESPN college-football summary endpoint for
302450005, 272580024 and 401628333, read December 27, 2026 (Eastern).
`cfb_story_controls.parquet` contains the matching SDV /v1/cfb/pbp plays
in game_play_number order, limited to the SDK story inputs. The 118,
87 and 169 plays stop at 28–26 in Q3, 9–0 in Q2 and 34–27 in overtime.
The independently retrieved /v1/cfb/schedule finals match ESPN at 31–32,
37–0 and 34–27. See test_cfb_story_final.py.
