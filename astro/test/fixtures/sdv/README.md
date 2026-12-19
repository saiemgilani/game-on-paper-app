# SportsDataverse response captures

Captured on 2026-12-18 from `https://data.sportsdataverse.org/v1/`. The fixtures contain response bodies only. The larger bodies are gzip-compressed. The metadata fixture retains just the two relevant dataset stamps.

| File | GET path under /v1/ | Status |
| --- | --- | --- |
| cfb-2026.json.gz | `cfb/percentiles?season=2026` | 200 |
| cfb-2027.json | `cfb/percentiles?season=2027` | 200, empty at capture time |
| cfb-medians.json.gz | `cfb/percentiles?pctile=0.5` | 200 |
| nfl-2025.json.gz | `nfl/percentiles?season=2025` | 200 |
| cfb-projected.json | `cfb/percentiles?season=2026&select=season,GEI&limit=1` | 200 |
| cfb-invalid.json | `cfb/percentiles?season=invalid` | 422 |
| cfb-qa-2026.json | `cfb/qa?season=2026` | 404, unknown table |
| player-4433971.json | `cfb/players/4433971` | 200 |
| player-4837248.json | `cfb/players/4837248` | 200 |
| meta.json | `meta` | 200 |

[sdvResponse.test.ts](../../sdvResponse.test.ts) replays the 422 body as both an HTTP error and a malformed success. It also sends the projected row, identity and another season's ladder to a full-ladder reader, removes or repeats captured points, and simulates truncation by dropping the final byte of the serialized CFB response. The QA test pairs a real unknown-table response with the empty table from the percentile capture. Those are deliberate test faults. No malformed 200 from the production ladder endpoint was observed.

`qa-401856682.json` is a processor row, separate from the live HTTP captures. It comes from `GameReport.to_row()` after processing the committed CFB ESPN summary for game 401856682 with the offline validation test helper in `sdv-py` at `4daf42e7426`. The test wraps that row in a table and also replays it with a single rule string in place of the list. Player tests remove the seasons field or stringify its entries to exercise rejection.

The rendering check uses the box score in the existing `game-401729745.json.gz` fixture to verify the caption and absence of rankings. [sdvCacheVersion.test.ts](../../sdvCacheVersion.test.ts) selects each season's row from the captured medians when exercising the cache key.
