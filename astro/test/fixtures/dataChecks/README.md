The 2026 results of sportsdataverse-py's play-by-play checks, captured December 25, 2026 from sportsdataverse-data's
`espn_cfb_qa` and `espn_nfl_qa` releases.

- `cfb.json`, `nfl.json`: `espn_{league}_qa_2026_summary.json`, as published.
- `failed.json`: the same seasons counted from the per-game results (`espn_{league}_qa_2026.parquet`): games, games whose
  `ok` is true, and the games each rule failed (`failed_rule_ids`, so no warnings).
